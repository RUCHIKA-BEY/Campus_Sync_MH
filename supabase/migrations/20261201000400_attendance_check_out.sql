-- =====================================================================
-- CampusSync migration 18: check-out and verified participation windows
-- =====================================================================
-- Design: docs/CLASS_SPECIFIC_OD_DESIGN.md §3 (decision D5).
--
-- A single QR scan at the door is not proof that someone stayed. Now:
-- * check_out(event, pass): second QR scan in an open attendance session.
-- * confirm_participation(event, registrations[], until): an organizer
--   (not the student) confirms a group stayed until a given time.
-- * _participation_window(event, student): [max(check-in, start),
--   min(check-out or confirmed-until, end)). No check-out and no
--   confirmation → no window → no OD claim (migration 19).
-- get_event_attendance() now also returns the check-out columns.
-- Depends on migrations 1–17.
-- =====================================================================

alter table public.attendance_records
  add column checked_out_at timestamptz,
  add column check_out_method public.check_in_method,
  add column check_out_recorded_by uuid references public.profiles (id) on delete set null,
  add column participation_confirmed_until timestamptz,
  add column confirmed_by uuid references public.profiles (id) on delete set null,
  add column confirmed_at timestamptz,
  add constraint attendance_records_out_after_in check (checked_out_at is null or checked_out_at > checked_in_at),
  add constraint attendance_records_confirmed_after_in check (participation_confirmed_until is null or participation_confirmed_until > checked_in_at),
  add constraint attendance_records_no_self_confirm check (confirmed_by is null or confirmed_by <> student_id),
  add constraint attendance_records_no_self_checkout check (check_out_recorded_by is null or check_out_recorded_by <> student_id);

-- The verified time a registered attendee was at the event (null = none).
create or replace function public._participation_window(p_event_id uuid, p_student uuid)
returns tstzrange
language sql stable security definer
set search_path = ''
as $$
  -- (least/greatest skip NULLs, so "no check-out" must be tested explicitly.)
  select case when e is not null and s < e then tstzrange(s, e, '[)') end
  from (
    select greatest(a.checked_in_at, ev.starts_at) as s,
           case when coalesce(a.checked_out_at, a.participation_confirmed_until) is not null
                then least(greatest(a.checked_out_at, a.participation_confirmed_until), ev.ends_at) end as e
    from public.attendance_records a
    join public.events ev on ev.id = a.event_id
    where a.event_id = p_event_id and a.student_id = p_student and a.verification_status = 'verified'
  ) w
$$;

create or replace function public.check_out(p_event_id uuid, p_pass_code text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  e public.events;
  s public.attendance_sessions;
  reg public.event_registrations;
  a public.attendance_records;
  code text := lower(regexp_replace(coalesce(p_pass_code, ''), '^CAMPUSSYNC\|', '', 'i'));
  who record;
begin
  select * into e from public.events where id = p_event_id;
  if not found then raise exception 'Event not found' using errcode = 'P0002'; end if;
  if not public.is_club_manager(e.club_id) then
    raise exception 'Only this club’s organizers can check people out.' using errcode = '42501';
  end if;
  select * into s from public.attendance_sessions
  where event_id = e.id and closed_early_at is null and now() >= opens_at and now() < closes_at
  order by opens_at desc limit 1;
  if not found then
    raise exception 'Check-out is closed. Open an attendance session first.' using errcode = 'P0001';
  end if;
  if code !~ '^[0-9a-f]{32}$' then
    raise exception 'That is not a CampusSync pass.' using errcode = '22023';
  end if;
  select * into reg from public.event_registrations where pass_code = code;
  if not found or reg.event_id <> e.id then
    raise exception 'This pass is not for this event.' using errcode = 'P0001';
  end if;
  select * into a from public.attendance_records where event_id = e.id and student_id = reg.student_id for update;
  if not found or a.verification_status <> 'verified' then
    raise exception 'This person was never checked in.' using errcode = 'P0001';
  end if;
  if reg.student_id = auth.uid() then
    raise exception 'You can''t check yourself out.' using errcode = '42501';
  end if;
  if a.checked_out_at is not null then
    raise exception 'Already checked out at %.', to_char(a.checked_out_at at time zone public._campus_tz(), 'HH24:MI') using errcode = '23505';
  end if;
  update public.attendance_records set checked_out_at = now(), check_out_method = 'qr', check_out_recorded_by = auth.uid() where id = a.id;
  select p.full_name, p.registration_number into who from public.profiles p where p.id = reg.student_id;
  return jsonb_build_object('student_name', who.full_name, 'registration_number', who.registration_number,
                            'checked_in_at', a.checked_in_at, 'checked_out_at', now());
end;
$$;

-- Organizer confirms that these attendees stayed until p_until.
create or replace function public.confirm_participation(p_event_id uuid, p_registration_ids uuid[], p_until timestamptz)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  e public.events;
  n integer;
begin
  select * into e from public.events where id = p_event_id;
  if not found then raise exception 'Event not found' using errcode = 'P0002'; end if;
  if not public.is_club_manager(e.club_id) then
    raise exception 'Only this club’s organizers can confirm participation.' using errcode = '42501';
  end if;
  if e.status not in ('published', 'completed') then
    raise exception 'Participation can be confirmed only for published or completed events.' using errcode = 'P0001';
  end if;
  if p_until is null or p_until > now() or p_until > e.ends_at or p_until <= e.starts_at then
    raise exception 'Choose a time during the event that has already passed.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.event_registrations r where r.id = any(p_registration_ids) and r.student_id = auth.uid()) then
    raise exception 'You can''t confirm your own participation.' using errcode = '42501';
  end if;
  update public.attendance_records a
     set participation_confirmed_until = p_until, confirmed_by = auth.uid(), confirmed_at = now()
   where a.event_id = e.id and a.registration_id = any(p_registration_ids)
     and a.verification_status = 'verified' and a.checked_in_at < p_until;
  get diagnostics n = row_count;
  perform public.write_audit('attendance.confirm_participation', 'event', e.id,
    jsonb_build_object('until', p_until, 'count', n, 'registration_ids', to_jsonb(p_registration_ids)));
  return n;
end;
$$;

-- Same as before, plus check-out / confirmation columns.
drop function public.get_event_attendance(uuid);
create function public.get_event_attendance(p_event_id uuid)
returns table (registration_id uuid, full_name text, registration_number text, department_code text,
               registration_status public.registration_status, checked_in_at timestamptz,
               method public.check_in_method, verification_status text,
               open_session_id uuid, session_closes_at timestamptz,
               checked_out_at timestamptz, participation_confirmed_until timestamptz, verified_minutes integer)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  e public.events;
  s public.attendance_sessions;
begin
  select * into e from public.events where id = p_event_id;
  if not found then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  if not (public.is_club_manager(e.club_id) or public.has_role('dsa', 'admin')) then
    raise exception 'Only the club’s organizers, DSA or admins can see attendance.' using errcode = '42501';
  end if;
  select * into s from public.attendance_sessions
  where event_id = e.id and closed_early_at is null and now() >= opens_at and now() < closes_at
  order by opens_at desc limit 1;
  return query
  select r.id, p.full_name, p.registration_number, d.code, r.status, a.checked_in_at, a.method, a.verification_status,
         s.id, s.closes_at, a.checked_out_at, a.participation_confirmed_until,
         (select round(extract(epoch from (upper(w) - lower(w))) / 60)::int from (select public._participation_window(e.id, r.student_id) w) x)
  from public.event_registrations r
  join public.profiles p on p.id = r.student_id
  left join public.departments d on d.id = p.department_id
  left join public.attendance_records a on a.registration_id = r.id
  where r.event_id = e.id
  order by (a.checked_in_at is null), p.full_name;
end;
$$;

revoke execute on function public._participation_window(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.check_out(uuid, text) from public, anon;
revoke execute on function public.confirm_participation(uuid, uuid[], timestamptz) from public, anon;
revoke execute on function public.get_event_attendance(uuid) from public, anon;
grant execute on function public.check_out(uuid, text) to authenticated;
grant execute on function public.confirm_participation(uuid, uuid[], timestamptz) to authenticated;
grant execute on function public.get_event_attendance(uuid) to authenticated;
