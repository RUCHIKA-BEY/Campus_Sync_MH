-- =====================================================================
-- CampusSync migration 19: class-specific On-Duty after verified participation
-- =====================================================================
-- Design: docs/CLASS_SPECIFIC_OD_DESIGN.md (decisions D1, D3, D4, D6).
--
-- * OD is claimed AFTER the event, only for the VERIFIED time a student
--   was there (check-in + check-out / confirmed-until, migration 18) or
--   on confirmed volunteer duty (migration 17). Both → their union.
-- * Only classes overlapping that time are offered (same rules as the
--   clash check: campus time, half-open intervals, lunch is never a class).
-- * The student declares each class Missed or Attended. Only Missed
--   classes are claimed. CampusSync has no official class attendance,
--   so every claim is marked 'student_declared' for the reviewer.
-- * The reviewer decides EACH class period. The same class (student,
--   date, start time) can be claimed once across all events, so it can
--   never be approved twice (attendee + volunteer, or two events).
-- * The pre-event request_od() is retired (D1): pending legacy requests
--   stay decidable with decide_od(); new calls are refused.
-- * Organizers see only counts (organizer_od_summary), never subjects or
--   times. Notifications carry no class details.
-- Depends on migrations 1–18.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Schema
-- ---------------------------------------------------------------------
alter table public.od_requests alter column registration_id drop not null;
alter table public.od_requests
  add column kind text not null default 'legacy' check (kind in ('legacy', 'class_specific')),
  add column reference text unique,
  add column basis text check (basis in ('participant', 'volunteer', 'both')),
  add column volunteer_id uuid references public.event_volunteers (id) on delete set null,
  add column verified_starts_at timestamptz,
  add column verified_ends_at timestamptz,
  add column declaration_accepted boolean not null default false,
  add column attendance_evidence text not null default 'student_declared' check (attendance_evidence in ('student_declared', 'official_record')),
  add constraint od_requests_legacy_has_registration check (kind <> 'legacy' or registration_id is not null),
  add constraint od_requests_claim_complete check (
    kind <> 'class_specific'
    or (reference is not null and basis is not null and declaration_accepted
        and verified_starts_at is not null and verified_ends_at > verified_starts_at
        and (registration_id is not null or volunteer_id is not null)));
-- One active claim per student and event.
create unique index od_requests_one_active_claim on public.od_requests (student_id, event_id)
  where kind = 'class_specific' and status in ('pending', 'approved');

create sequence public.od_claim_ref_seq;

create table public.od_request_items (
  id                  uuid primary key default gen_random_uuid(),
  od_request_id       uuid not null references public.od_requests (id) on delete cascade,
  student_id          uuid not null references public.profiles (id) on delete cascade,
  timetable_slot_id   uuid references public.timetable_slots (id) on delete set null,
  -- Snapshot: the timetable may be edited later.
  subject_name        text not null,
  course_code         text,
  room                text,
  class_date          date not null,
  class_starts_at     timestamptz not null,
  class_ends_at       timestamptz not null,
  overlap_starts_at   timestamptz not null,
  overlap_ends_at     timestamptz not null,
  overlap_minutes     integer not null check (overlap_minutes > 0),
  student_declaration text not null check (student_declaration in ('missed', 'attended')),
  decision            text not null default 'pending' check (decision in ('pending', 'approved', 'rejected', 'not_claimed', 'withdrawn')),
  decided_by          uuid references public.profiles (id) on delete set null,
  decided_at          timestamptz,
  decision_note       text,
  constraint od_request_items_attended_never_claimed check (student_declaration = 'missed' or decision = 'not_claimed'),
  constraint od_request_items_no_self_decision check (decided_by is null or decided_by <> student_id),
  constraint od_request_items_rejection_note check (decision <> 'rejected' or length(trim(coalesce(decision_note, ''))) >= 10)
);
create index od_request_items_request_idx on public.od_request_items (od_request_id);
-- The same class period can be claimed only once, whatever the event.
create unique index od_request_items_one_claim_per_class on public.od_request_items (student_id, class_date, class_starts_at)
  where student_declaration = 'missed' and decision in ('pending', 'approved');

alter table public.od_request_items enable row level security;
create policy "od_request_items: the student, OD reviewers, admins" on public.od_request_items
  for select to authenticated using (student_id = auth.uid() or public.can_review_od() or public.has_role('admin'));
grant select on public.od_request_items to authenticated;
grant select, insert, update, delete on public.od_request_items to service_role;

insert into public.platform_settings (key, value, description) values
  ('od_claim_days', '7', 'Days after an event (or volunteer duty) during which On-Duty can be claimed.')
on conflict (key) do nothing;

-- Withdrawing a claim releases its class periods.
create or replace function public._od_release_items()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.status = 'withdrawn' and old.status is distinct from 'withdrawn' then
    update public.od_request_items set decision = 'withdrawn' where od_request_id = new.id and decision = 'pending';
  end if;
  return new;
end;
$$;
create trigger od_requests_release_items after update of status on public.od_requests
  for each row execute function public._od_release_items();

-- ---------------------------------------------------------------------
-- 2. Which classes fall inside a time window (same rules as the clash check)
-- ---------------------------------------------------------------------
create or replace function public._classes_in_window(p_student uuid, p_start timestamptz, p_end timestamptz)
returns table (slot_id uuid, subject_name text, course_code text, room text, class_date date,
               class_starts_at timestamptz, class_ends_at timestamptz,
               overlap_starts_at timestamptz, overlap_ends_at timestamptz, overlap_minutes integer)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  tz text := public._campus_tz();
  d date := (p_start at time zone tz)::date;
  last_day date := ((p_end - interval '1 microsecond') at time zone tz)::date;
  win_s timestamptz;
  win_e timestamptz;
  v_term uuid;
begin
  while d <= last_day loop
    win_s := greatest(p_start, d::timestamp at time zone tz);
    win_e := least(p_end, (d + 1)::timestamp at time zone tz);
    select t.id into v_term from public.academic_terms t where d between t.starts_on and t.ends_on;
    if v_term is not null then
      return query
        select s.id, s.subject_name, s.course_code, s.room, d,
               (d + s.start_time) at time zone tz, (d + s.end_time) at time zone tz,
               greatest(win_s, (d + s.start_time) at time zone tz), least(win_e, (d + s.end_time) at time zone tz),
               round(extract(epoch from (least(win_e, (d + s.end_time) at time zone tz) - greatest(win_s, (d + s.start_time) at time zone tz))) / 60)::int
        from public.timetable_slots s
        where s.student_id = p_student and s.term_id = v_term
          and s.day_of_week = extract(isodow from d)
          and not public._is_lunch(s.subject_name)
          and win_s < (d + s.end_time) at time zone tz
          and win_e > (d + s.start_time) at time zone tz
        order by s.start_time;
    end if;
    d := d + 1;
  end loop;
end;
$$;

-- Does the student have a timetable for every campus day in the window?
create or replace function public._timetable_covers(p_student uuid, p_start timestamptz, p_end timestamptz)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select bool_and(exists (
           select 1 from public.academic_terms t join public.timetable_slots s on s.term_id = t.id and s.student_id = p_student
           where g.d::date between t.starts_on and t.ends_on))
  from generate_series((p_start at time zone public._campus_tz())::date,
                       ((p_end - interval '1 microsecond') at time zone public._campus_tz())::date, interval '1 day') g(d)
$$;

-- ---------------------------------------------------------------------
-- 3. What can this student claim for this event?
-- ---------------------------------------------------------------------
create or replace function public._od_claim_options(p_event_id uuid, p_student uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  e public.events;
  reg public.event_registrations;
  att public.attendance_records;
  vol public.event_volunteers;
  part_w tstzrange;
  vol_w tstzrange;
  ranges tstzmultirange := '{}';
  w tstzrange;
  basis text;
  win_end timestamptz;
  deadline timestamptz;
  windows jsonb := '[]'::jsonb;
  classes jsonb := '[]'::jsonb;
  existing record;
  covered boolean := true;
  reason text;
begin
  select * into e from public.events where id = p_event_id;
  if not found or e.status not in ('published', 'completed') then
    return jsonb_build_object('can_claim', false, 'reason', 'On-Duty can be claimed only for events that took place.');
  end if;
  select * into reg from public.event_registrations where event_id = e.id and student_id = p_student and status = 'registered';
  select * into att from public.attendance_records where event_id = e.id and student_id = p_student;
  select * into vol from public.event_volunteers where event_id = e.id and student_id = p_student and status = 'completed';

  if e.od_eligible and reg.id is not null then part_w := public._participation_window(e.id, p_student); end if;
  if vol.id is not null then vol_w := tstzrange(vol.verified_starts_at, vol.verified_ends_at, '[)'); end if;
  basis := case when part_w is not null and vol_w is not null then 'both' when part_w is not null then 'participant' when vol_w is not null then 'volunteer' end;

  select o.id, o.reference, o.status into existing from public.od_requests o
  where o.student_id = p_student and o.event_id = e.id and o.kind = 'class_specific' and o.status in ('pending', 'approved') limit 1;

  if basis is null then
    reason := case
      when vol.id is null and reg.id is null then 'You weren’t registered for or volunteering at this event.'
      when vol.id is null and not e.od_eligible then 'This event isn’t OD-eligible for participants.'
      when vol.id is null and att.id is null then 'Your attendance wasn’t recorded at this event.'
      when vol.id is null and att.verification_status <> 'verified' then 'Your attendance at this event was revoked.'
      when vol.id is null then 'Your check-out wasn’t recorded, so the time you were there isn’t verified. Ask the organizer to confirm your participation.'
      else 'No verified participation.' end;
    return jsonb_build_object('can_claim', false, 'reason', reason, 'basis', null, 'event_od_eligible', e.od_eligible);
  end if;

  if part_w is not null then ranges := ranges + tstzmultirange(part_w); end if;
  if vol_w is not null then ranges := ranges + tstzmultirange(vol_w); end if;
  win_end := upper(ranges);
  deadline := greatest(win_end, e.ends_at) + make_interval(days => public._setting_num('od_claim_days', 7)::int);

  for w in select unnest(ranges) loop
    windows := windows || jsonb_build_object('starts_at', lower(w), 'ends_at', upper(w));
    covered := covered and coalesce(public._timetable_covers(p_student, lower(w), upper(w)), false);
  end loop;

  -- Classes across the (disjoint) windows, merged per class.
  select coalesce(jsonb_agg(c order by c->>'class_starts_at'), '[]'::jsonb) into classes from (
    select jsonb_build_object(
      'slot_id', x.slot_id, 'subject', x.subject_name, 'course_code', x.course_code, 'room', x.room, 'class_date', x.class_date,
      'class_starts_at', x.class_starts_at, 'class_ends_at', x.class_ends_at,
      'overlap_starts_at', min(x.overlap_starts_at), 'overlap_ends_at', max(x.overlap_ends_at),
      'overlap_minutes', sum(x.overlap_minutes)::int,
      'class_minutes', round(extract(epoch from (x.class_ends_at - x.class_starts_at)) / 60)::int,
      'already_claimed', exists (select 1 from public.od_request_items i where i.student_id = p_student and i.class_date = x.class_date
                                   and i.class_starts_at = x.class_starts_at and i.student_declaration = 'missed' and i.decision in ('pending', 'approved'))) as c
    from (select k.* from unnest(ranges) r, public._classes_in_window(p_student, lower(r), upper(r)) k) x
    group by x.slot_id, x.subject_name, x.course_code, x.room, x.class_date, x.class_starts_at, x.class_ends_at
  ) q;

  reason := case
    when existing.id is not null then format('You already submitted claim %s for this event.', existing.reference)
    when now() < greatest(win_end, e.ends_at) then 'Claims open after the event (and your duty) ends.'
    when now() > deadline then format('The claim window closed on %s.', to_char(deadline at time zone public._campus_tz(), 'DD Mon YYYY'))
    when jsonb_array_length(classes) = 0 and not covered then 'Add your timetable for that term so your classes can be listed.'
    when jsonb_array_length(classes) = 0 then 'No classes overlap your verified time, so no On-Duty is needed.'
    when not exists (select 1 from jsonb_array_elements(classes) c where not (c->>'already_claimed')::boolean) then 'Every overlapping class is already claimed in another On-Duty request.'
  end;

  return jsonb_build_object(
    'can_claim', reason is null, 'reason', reason, 'basis', basis, 'event_od_eligible', e.od_eligible,
    'windows', windows, 'claim_until', deadline, 'timetable_complete', covered,
    'registration_id', reg.id, 'volunteer_id', vol.id,
    'existing_request_id', existing.id, 'existing_reference', existing.reference,
    'classes', classes);
end;
$$;

create or replace function public.od_claim_options(p_event_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  return public._od_claim_options(p_event_id, auth.uid());
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Submit / decide
-- ---------------------------------------------------------------------
-- p_items: [{"slot_id": "...", "class_date": "YYYY-MM-DD", "declaration": "missed" | "attended"}]
create or replace function public.submit_od_claim(p_event_id uuid, p_items jsonb, p_reason text, p_declaration boolean)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  opts jsonb;
  e public.events := public._lock_event(p_event_id);
  it jsonb;
  cls jsonb;
  ref text;
  req_id uuid;
  missed int := 0;
  seen text[] := '{}';
  key text;
  reason text := trim(coalesce(p_reason, ''));
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  opts := public._od_claim_options(e.id, auth.uid());
  if not (opts->>'can_claim')::boolean then
    raise exception '%', opts->>'reason' using errcode = 'P0001';
  end if;
  if not coalesce(p_declaration, false) then
    raise exception 'Please accept the declaration.' using errcode = 'P0001';
  end if;
  if length(reason) < 10 then
    raise exception 'Explain your claim in at least 10 characters.' using errcode = 'P0001';
  end if;
  if jsonb_typeof(coalesce(p_items, 'null'::jsonb)) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Choose the classes you missed.' using errcode = 'P0001';
  end if;

  ref := public._application_reference('OD', 'public.od_claim_ref_seq');
  insert into public.od_requests (kind, reference, registration_id, student_id, event_id, reason, conflict_snapshot, basis, volunteer_id,
                                  verified_starts_at, verified_ends_at, declaration_accepted)
  values ('class_specific', ref, nullif(opts->>'registration_id', '')::uuid, auth.uid(), e.id, reason, opts->'classes', opts->>'basis',
          nullif(opts->>'volunteer_id', '')::uuid,
          (select min((w->>'starts_at')::timestamptz) from jsonb_array_elements(opts->'windows') w),
          (select max((w->>'ends_at')::timestamptz) from jsonb_array_elements(opts->'windows') w), true)
  returning id into req_id;

  for it in select * from jsonb_array_elements(p_items) loop
    key := coalesce(it->>'slot_id', '') || '|' || coalesce(it->>'class_date', '');
    if key = any(seen) then raise exception 'Each class can be listed once.' using errcode = '22023'; end if;
    seen := seen || key;
    if coalesce(it->>'declaration', '') not in ('missed', 'attended') then
      raise exception 'Mark each class as missed or attended.' using errcode = '22023';
    end if;
    -- Only classes the DATABASE found inside the verified window are accepted.
    select c into cls from jsonb_array_elements(opts->'classes') c
    where c->>'slot_id' = it->>'slot_id' and c->>'class_date' = it->>'class_date';
    if cls is null then
      raise exception 'One of the classes isn''t inside your verified participation time.' using errcode = 'P0001';
    end if;
    if it->>'declaration' = 'missed' then missed := missed + 1; end if;
    begin
      insert into public.od_request_items (od_request_id, student_id, timetable_slot_id, subject_name, course_code, room, class_date,
        class_starts_at, class_ends_at, overlap_starts_at, overlap_ends_at, overlap_minutes, student_declaration, decision)
      values (req_id, auth.uid(), (cls->>'slot_id')::uuid, cls->>'subject', cls->>'course_code', cls->>'room', (cls->>'class_date')::date,
        (cls->>'class_starts_at')::timestamptz, (cls->>'class_ends_at')::timestamptz, (cls->>'overlap_starts_at')::timestamptz,
        (cls->>'overlap_ends_at')::timestamptz, (cls->>'overlap_minutes')::int, it->>'declaration',
        case when it->>'declaration' = 'missed' then 'pending' else 'not_claimed' end);
    exception when unique_violation then
      raise exception '% on % is already claimed in another On-Duty request.', cls->>'subject', cls->>'class_date' using errcode = '23505';
    end;
    cls := null;
  end loop;
  if missed = 0 then
    raise exception 'Mark at least one class as missed. Classes you attended can''t be claimed.' using errcode = 'P0001';
  end if;

  perform public.write_audit('od.claim_submit', 'od_request', req_id, jsonb_build_object('reference', ref, 'event_id', e.id, 'periods', missed, 'basis', opts->>'basis'));
  perform public.notify(p.id, 'od_requested', 'New On-Duty claim',
                        format('%s: an On-Duty claim for "%s" (%s class period%s) needs review.', ref, e.title, missed, case when missed = 1 then '' else 's' end),
                        'od_request', req_id, format('od:%s:requested', req_id))
  from public.profiles p
  where p.is_active and p.id <> auth.uid() and p.role::text in (
    select jsonb_array_elements_text(s.value) from public.platform_settings s where s.key = 'od_reviewer_roles');
  return ref;
end;
$$;

-- p_decisions: {"<item id>": "approve" | "reject", ...}. Items not listed stay pending.
create or replace function public.decide_od_items(p_request_id uuid, p_decisions jsonb, p_note text default null)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  o public.od_requests;
  note text := nullif(trim(coalesce(p_note, '')), '');
  k text;
  v text;
  it public.od_request_items;
  approved int;
  rejected int;
  pending int;
  title text;
begin
  if not public.can_review_od() then
    raise exception 'You are not an authorised On-Duty reviewer.' using errcode = '42501';
  end if;
  select * into o from public.od_requests where id = p_request_id for update;
  if not found then raise exception 'Request not found' using errcode = 'P0002'; end if;
  if o.student_id = auth.uid() then
    raise exception 'You cannot decide your own request.' using errcode = '42501';
  end if;
  if o.kind <> 'class_specific' then
    raise exception 'This is an older whole-event request; decide it with Approve / Reject.' using errcode = 'P0001';
  end if;
  if o.status <> 'pending' then
    raise exception 'This claim has already been %.', o.status using errcode = 'P0001';
  end if;
  for k, v in select * from jsonb_each_text(coalesce(p_decisions, '{}'::jsonb)) loop
    select * into it from public.od_request_items where id = k::uuid and od_request_id = o.id for update;
    if not found then raise exception 'That class isn''t part of this claim.' using errcode = 'P0002'; end if;
    if it.decision <> 'pending' then raise exception '% is already %.', it.subject_name, it.decision using errcode = 'P0001'; end if;
    if v not in ('approve', 'reject') then raise exception 'Unknown decision "%".', v using errcode = '22023'; end if;
    if v = 'reject' and length(coalesce(note, '')) < 10 then
      raise exception 'Give a reason of at least 10 characters to reject a class period.' using errcode = 'P0001';
    end if;
    update public.od_request_items
       set decision = case v when 'approve' then 'approved' else 'rejected' end, decided_by = auth.uid(), decided_at = now(), decision_note = note
     where id = it.id;
    perform public.write_audit('od.item_' || v, 'od_request', o.id,
      jsonb_build_object('item_id', it.id, 'class_date', it.class_date, 'class_starts_at', it.class_starts_at, 'note', note));
  end loop;

  select count(*) filter (where decision = 'approved'), count(*) filter (where decision = 'rejected'), count(*) filter (where decision = 'pending')
    into approved, rejected, pending
  from public.od_request_items where od_request_id = o.id and student_declaration = 'missed';

  if pending = 0 then
    update public.od_requests
       set status = case when approved > 0 then 'approved'::public.od_status else 'rejected'::public.od_status end,
           reviewed_by = auth.uid(), reviewed_at = now(), review_note = coalesce(note, case when approved = 0 then 'All class periods were rejected.' end)
     where id = o.id;
    select e.title into title from public.events e where e.id = o.event_id;
    perform public.notify(o.student_id, case when approved > 0 then 'od_approved' else 'od_rejected' end,
      case when approved > 0 then 'On-Duty decided' else 'On-Duty not approved' end,
      format('%s ("%s"): %s of %s class period%s approved.', o.reference, title, approved, approved + rejected, case when approved + rejected = 1 then '' else 's' end),
      'od_request', o.id, format('od:%s:decided', o.id));
  end if;
  return jsonb_build_object('approved', approved, 'rejected', rejected, 'pending', pending);
end;
$$;

-- Legacy whole-event requests: unchanged behaviour, but class-specific
-- claims must be decided per class.
create or replace function public.decide_od(p_request_id uuid, p_decision text, p_note text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  o public.od_requests;
  note text := nullif(trim(coalesce(p_note, '')), '');
  title text;
  new_status public.od_status;
begin
  if not public.can_review_od() then
    raise exception 'You are not an authorised On-Duty reviewer.' using errcode = '42501';
  end if;
  select * into o from public.od_requests where id = p_request_id for update;
  if not found then
    raise exception 'Request not found' using errcode = 'P0002';
  end if;
  if o.student_id = auth.uid() then
    raise exception 'You cannot decide your own request.' using errcode = '42501';
  end if;
  if o.kind = 'class_specific' then
    raise exception 'Decide this claim class by class.' using errcode = 'P0001';
  end if;
  if o.status <> 'pending' then
    raise exception 'This request has already been %.', o.status using errcode = 'P0001';
  end if;
  new_status := case p_decision when 'approve' then 'approved'::public.od_status when 'reject' then 'rejected'::public.od_status end;
  if new_status is null then
    raise exception 'Unknown decision "%".', p_decision using errcode = '22023';
  end if;
  if new_status = 'rejected' and length(coalesce(note, '')) < 10 then
    raise exception 'Please give a reason of at least 10 characters.' using errcode = 'P0001';
  end if;
  update public.od_requests
     set status = new_status, reviewed_by = auth.uid(), reviewed_at = now(), review_note = note
   where id = o.id;
  select e.title into title from public.events e where e.id = o.event_id;
  perform public.write_audit('od.' || p_decision, 'od_request', o.id, jsonb_build_object('note', note, 'event_id', o.event_id));
  perform public.notify(o.student_id, 'od_' || new_status::text,
    case new_status when 'approved' then 'On-Duty approved' else 'On-Duty not approved' end,
    case when note is null then format('Your OD request for "%s" was %s.', title, new_status)
         else format('"%s": %s', title, note) end,
    'od_request', o.id, format('od:%s:%s', o.id, new_status));
end;
$$;

-- The pre-event, whole-clash request is retired (decision D1).
create or replace function public.request_od(p_event_id uuid, p_reason text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
begin
  raise exception 'On-Duty is now claimed after the event, for the specific classes you missed during your verified participation.' using errcode = 'P0001';
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Reads
-- ---------------------------------------------------------------------
create or replace function public._od_claim_json(o public.od_requests, p_with_items boolean)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', o.id, 'kind', o.kind, 'reference', o.reference, 'status', o.status, 'basis', o.basis, 'reason', o.reason,
    'requested_at', o.requested_at, 'reviewed_at', o.reviewed_at, 'review_note', o.review_note,
    'verified_starts_at', o.verified_starts_at, 'verified_ends_at', o.verified_ends_at, 'attendance_evidence', o.attendance_evidence,
    'event', (select jsonb_build_object('id', e.id, 'title', e.title, 'starts_at', e.starts_at, 'ends_at', e.ends_at, 'club', c.name, 'venue', v.name)
              from public.events e join public.clubs c on c.id = e.club_id left join public.venues v on v.id = e.venue_id where e.id = o.event_id),
    'periods_claimed', (select count(*) from public.od_request_items i where i.od_request_id = o.id and i.student_declaration = 'missed'),
    'periods_approved', (select count(*) from public.od_request_items i where i.od_request_id = o.id and i.decision = 'approved'),
    'periods_rejected', (select count(*) from public.od_request_items i where i.od_request_id = o.id and i.decision = 'rejected'),
    'legacy_conflicts', case when o.kind = 'legacy' then o.conflict_snapshot end,
    'items', case when p_with_items then (select coalesce(jsonb_agg(jsonb_build_object(
        'id', i.id, 'subject', i.subject_name, 'course_code', i.course_code, 'room', i.room, 'class_date', i.class_date,
        'class_starts_at', i.class_starts_at, 'class_ends_at', i.class_ends_at, 'overlap_minutes', i.overlap_minutes,
        'declaration', i.student_declaration, 'decision', i.decision, 'decision_note', i.decision_note, 'decided_at', i.decided_at)
        order by i.class_starts_at), '[]'::jsonb) from public.od_request_items i where i.od_request_id = o.id) end)
$$;

create or replace function public.my_od_claims()
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(public._od_claim_json(o, true) order by o.requested_at desc), '[]'::jsonb)
  from public.od_requests o where o.student_id = auth.uid()
$$;

-- Reviewer queue: both kinds, with counts.
create or replace function public.od_review_queue(p_status public.od_status default 'pending')
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not (public.can_review_od() or public.has_role('admin')) then
    raise exception 'You are not an authorised On-Duty reviewer.' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(public._od_claim_json(o, false)
            || jsonb_build_object('student', jsonb_build_object('name', p.full_name, 'registration_number', p.registration_number, 'department', d.code))
            order by o.requested_at), '[]'::jsonb)
          from public.od_requests o join public.profiles p on p.id = o.student_id left join public.departments d on d.id = p.department_id
          where p_status is null or o.status = p_status);
end;
$$;

-- Everything a reviewer needs to decide one claim.
create or replace function public.get_od_review(p_request_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  o public.od_requests;
begin
  if not (public.can_review_od() or public.has_role('admin')) then
    raise exception 'You are not an authorised On-Duty reviewer.' using errcode = '42501';
  end if;
  select * into o from public.od_requests where id = p_request_id;
  if not found then raise exception 'Request not found' using errcode = 'P0002'; end if;
  return public._od_claim_json(o, true) || jsonb_build_object(
    'student', (select jsonb_build_object('name', p.full_name, 'registration_number', p.registration_number, 'department', d.name,
                                          'academic_year', p.academic_year)
                from public.profiles p left join public.departments d on d.id = p.department_id where p.id = o.student_id),
    'event_approval', (select jsonb_build_object('status', e.status, 'od_eligible', e.od_eligible, 'reviewed_at', e.reviewed_at, 'reviewed_by', r.full_name)
                       from public.events e left join public.profiles r on r.id = e.reviewed_by where e.id = o.event_id),
    'registration', (select jsonb_build_object('status', g.status, 'registered_at', g.registered_at)
                     from public.event_registrations g where g.event_id = o.event_id and g.student_id = o.student_id order by g.registered_at desc limit 1),
    'attendance', (select jsonb_build_object('checked_in_at', a.checked_in_at, 'method', a.method, 'checked_out_at', a.checked_out_at,
                                             'confirmed_until', a.participation_confirmed_until, 'verification_status', a.verification_status)
                   from public.attendance_records a where a.event_id = o.event_id and a.student_id = o.student_id),
    'volunteer', (select jsonb_build_object('responsibility', v.responsibility, 'verified_starts_at', v.verified_starts_at,
                                            'verified_ends_at', v.verified_ends_at, 'verified_by', vb.full_name)
                  from public.event_volunteers v left join public.profiles vb on vb.id = v.verified_by
                  where v.event_id = o.event_id and v.student_id = o.student_id and v.status = 'completed'),
    'previous', (select coalesce(jsonb_agg(jsonb_build_object('reference', po.reference, 'status', po.status, 'subject', pi.subject_name,
                                                              'class_date', pi.class_date, 'decision', pi.decision)), '[]'::jsonb)
                 from public.od_request_items pi join public.od_requests po on po.id = pi.od_request_id
                 join public.od_request_items mine on mine.od_request_id = o.id and mine.class_date = pi.class_date and mine.class_starts_at = pi.class_starts_at
                 where pi.student_id = o.student_id and pi.od_request_id <> o.id));
end;
$$;

-- Organizers: status and COUNTS only, never subjects or class times.
create or replace function public.organizer_od_summary(p_event_id uuid)
returns table (reference text, full_name text, registration_number text, basis text, status public.od_status,
               periods_claimed integer, periods_approved integer, periods_rejected integer)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not (public.manages_event(p_event_id) or public.has_role('dsa', 'admin')) then
    raise exception 'Only this event''s organizers can see its On-Duty summary.' using errcode = '42501';
  end if;
  return query
    select o.reference, p.full_name, p.registration_number, coalesce(o.basis, 'participant'), o.status,
           (select count(*)::int from public.od_request_items i where i.od_request_id = o.id and i.student_declaration = 'missed'),
           (select count(*)::int from public.od_request_items i where i.od_request_id = o.id and i.decision = 'approved'),
           (select count(*)::int from public.od_request_items i where i.od_request_id = o.id and i.decision = 'rejected')
    from public.od_requests o join public.profiles p on p.id = o.student_id
    where o.event_id = p_event_id
    order by p.full_name;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Privileges
-- ---------------------------------------------------------------------
revoke execute on function public._od_release_items() from public, anon, authenticated;
revoke execute on function public._classes_in_window(uuid, timestamptz, timestamptz) from public, anon, authenticated;
revoke execute on function public._timetable_covers(uuid, timestamptz, timestamptz) from public, anon, authenticated;
revoke execute on function public._od_claim_options(uuid, uuid) from public, anon, authenticated;
revoke execute on function public._od_claim_json(public.od_requests, boolean) from public, anon, authenticated;
revoke execute on function public.od_claim_options(uuid) from public, anon;
revoke execute on function public.submit_od_claim(uuid, jsonb, text, boolean) from public, anon;
revoke execute on function public.decide_od_items(uuid, jsonb, text) from public, anon;
revoke execute on function public.my_od_claims() from public, anon;
revoke execute on function public.od_review_queue(public.od_status) from public, anon;
revoke execute on function public.get_od_review(uuid) from public, anon;
revoke execute on function public.organizer_od_summary(uuid) from public, anon;
grant execute on function public.od_claim_options(uuid) to authenticated;
grant execute on function public.submit_od_claim(uuid, jsonb, text, boolean) to authenticated;
grant execute on function public.decide_od_items(uuid, jsonb, text) to authenticated;
grant execute on function public.my_od_claims() to authenticated;
grant execute on function public.od_review_queue(public.od_status) to authenticated;
grant execute on function public.get_od_review(uuid) to authenticated;
grant execute on function public.organizer_od_summary(uuid) to authenticated;
