-- =====================================================================
-- CampusSync migration 17: event volunteers
-- =====================================================================
-- Design: docs/EVENT_BUDGET_AND_VOLUNTEER_DESIGN.md, part 2 (decision D6).
--
-- * Organizers of an APPROVED (or published) event invite students for a
--   responsibility and a duty window (setup/cleanup allowed within limits
--   set in platform_settings; never a whole day).
-- * Only the invited student can accept or decline.
-- * After the duty, a manager who is NOT the volunteer confirms the duty
--   actually done (or marks a no-show). Only that confirmed window can
--   later support an OD claim (migration 19). Inviting or accepting gives
--   no OD by itself.
-- * A student can't hold overlapping duties; every change is audited.
-- Depends on migrations 1–16.
-- =====================================================================

create type public.volunteer_role as enum (
  'registration_desk', 'technical_support', 'stage_management', 'hospitality',
  'venue_coordination', 'logistics', 'photography_media', 'event_support'
);
create type public.volunteer_status as enum ('invited', 'accepted', 'declined', 'removed', 'completed', 'no_show');

create table public.event_volunteers (
  id                 uuid primary key default gen_random_uuid(),
  event_id           uuid not null references public.events (id) on delete cascade,
  student_id         uuid not null references public.profiles (id) on delete cascade,
  responsibility     public.volunteer_role not null,
  duty_notes         text check (length(duty_notes) <= 500),
  duty_starts_at     timestamptz not null,
  duty_ends_at       timestamptz not null,
  status             public.volunteer_status not null default 'invited',
  invited_by         uuid not null references public.profiles (id) on delete restrict,
  invited_at         timestamptz not null default now(),
  responded_at       timestamptz,
  removed_by         uuid references public.profiles (id) on delete set null,
  removed_at         timestamptz,
  removal_reason     text,
  verified_starts_at timestamptz,
  verified_ends_at   timestamptz,
  verified_by        uuid references public.profiles (id) on delete set null,
  verified_at        timestamptz,
  constraint event_volunteers_duty_order check (duty_ends_at > duty_starts_at),
  constraint event_volunteers_verified_inside check (
    verified_starts_at is null
    or (verified_ends_at > verified_starts_at and verified_starts_at >= duty_starts_at and verified_ends_at <= duty_ends_at)),
  constraint event_volunteers_completed_verified check (status <> 'completed' or (verified_by is not null and verified_starts_at is not null)),
  constraint event_volunteers_no_self_verify check (verified_by is null or verified_by <> student_id),
  constraint event_volunteers_removal_reason check (status <> 'removed' or length(trim(coalesce(removal_reason, ''))) >= 10),
  -- One student can't be in two places at once.
  constraint event_volunteers_no_overlap exclude using gist (
    student_id with =, tstzrange(duty_starts_at, duty_ends_at, '[)') with &&
  ) where (status in ('invited', 'accepted', 'completed'))
);
create unique index event_volunteers_one_active on public.event_volunteers (event_id, student_id)
  where status in ('invited', 'accepted', 'completed');
create index event_volunteers_event_idx on public.event_volunteers (event_id);
create index event_volunteers_student_idx on public.event_volunteers (student_id);

alter table public.event_volunteers enable row level security;
create policy "event_volunteers: the volunteer, event managers, DSA, admin" on public.event_volunteers
  for select to authenticated using (student_id = auth.uid() or public.manages_event(event_id) or public.has_role('dsa', 'admin'));
grant select on public.event_volunteers to authenticated;
grant select, insert, update, delete on public.event_volunteers to service_role;

insert into public.platform_settings (key, value, description) values
  ('volunteer_setup_hours', '4', 'How long before an event a volunteer duty may start.'),
  ('volunteer_cleanup_hours', '3', 'How long after an event a volunteer duty may end.'),
  ('volunteer_max_duty_hours', '12', 'Longest single volunteer duty.')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------
create or replace function public._setting_num(p_key text, p_default numeric)
returns numeric
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select (value #>> '{}')::numeric from public.platform_settings where key = p_key), p_default)
$$;

create or replace function public._assert_duty_window(e public.events, p_start timestamptz, p_end timestamptz)
returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_start is null or p_end is null or p_end <= p_start then
    raise exception 'The duty must end after it starts.' using errcode = '22023';
  end if;
  if p_start < e.starts_at - make_interval(hours => public._setting_num('volunteer_setup_hours', 4)::int)
     or p_end > e.ends_at + make_interval(hours => public._setting_num('volunteer_cleanup_hours', 3)::int) then
    raise exception 'The duty must fit the event: at most % h before it starts and % h after it ends.',
      public._setting_num('volunteer_setup_hours', 4), public._setting_num('volunteer_cleanup_hours', 3) using errcode = 'P0001';
  end if;
  if p_end - p_start > make_interval(hours => public._setting_num('volunteer_max_duty_hours', 12)::int) then
    raise exception 'A single duty can last at most % hours.', public._setting_num('volunteer_max_duty_hours', 12) using errcode = 'P0001';
  end if;
end;
$$;

create or replace function public._lock_volunteer(p_id uuid)
returns public.event_volunteers
language plpgsql security definer
set search_path = ''
as $$
declare v public.event_volunteers;
begin
  select * into v from public.event_volunteers where id = p_id for update;
  if not found then raise exception 'Volunteer assignment not found' using errcode = 'P0002'; end if;
  return v;
end;
$$;

create or replace function public._role_label(r public.volunteer_role)
returns text
language sql immutable
set search_path = ''
as $$ select initcap(replace(r::text, '_', ' ')) $$;

-- ---------------------------------------------------------------------
-- Organizer actions
-- ---------------------------------------------------------------------
create or replace function public.invite_volunteer(
  p_event_id uuid, p_student_id uuid, p_responsibility public.volunteer_role,
  p_duty_starts_at timestamptz, p_duty_ends_at timestamptz, p_notes text default null)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  e public.events;
  new_id uuid;
begin
  select * into e from public.events where id = p_event_id;
  if not found then raise exception 'Event not found' using errcode = 'P0002'; end if;
  if not public.is_club_manager(e.club_id) then
    raise exception 'Only this club''s organizers can invite volunteers.' using errcode = '42501';
  end if;
  if e.status not in ('approved', 'published') then
    raise exception 'Volunteers can be invited only for approved events (this one is %).', e.status using errcode = 'P0001';
  end if;
  if p_student_id = auth.uid() then
    raise exception 'You can''t invite yourself.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_student_id and p.is_active and p.role in ('student', 'organizer')) then
    raise exception 'Volunteers must be active students.' using errcode = 'P0001';
  end if;
  perform public._assert_duty_window(e, p_duty_starts_at, p_duty_ends_at);
  if p_duty_ends_at <= now() then
    raise exception 'That duty window is already over.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.event_volunteers v where v.event_id = e.id and v.student_id = p_student_id
             and v.status in ('invited', 'accepted', 'completed')) then
    raise exception 'This student already has an assignment for this event.' using errcode = '23505';
  end if;
  begin
    insert into public.event_volunteers (event_id, student_id, responsibility, duty_notes, duty_starts_at, duty_ends_at, invited_by)
    values (e.id, p_student_id, p_responsibility, nullif(trim(coalesce(p_notes, '')), ''), p_duty_starts_at, p_duty_ends_at, auth.uid())
    returning id into new_id;
  exception
    when unique_violation then raise exception 'This student already has an assignment for this event.' using errcode = '23505';
    when exclusion_violation then raise exception 'This student already has a volunteer duty at an overlapping time.' using errcode = '23P01';
  end;
  perform public.write_audit('volunteer.invite', 'event_volunteer', new_id,
    jsonb_build_object('event_id', e.id, 'student_id', p_student_id, 'responsibility', p_responsibility, 'from', p_duty_starts_at, 'to', p_duty_ends_at));
  perform public.notify(p_student_id, 'volunteer_invited', 'Volunteer invitation',
    format('You are invited to help at "%s" (%s). Accept or decline in My volunteering.', e.title, public._role_label(p_responsibility)),
    'event_volunteer', new_id, format('volunteer:%s:invited', new_id));
  return new_id;
end;
$$;

create or replace function public.update_volunteer_duty(
  p_id uuid, p_responsibility public.volunteer_role, p_duty_starts_at timestamptz, p_duty_ends_at timestamptz, p_notes text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v public.event_volunteers := public._lock_volunteer(p_id);
  e public.events;
  grows boolean;
begin
  select * into e from public.events where id = v.event_id;
  if not public.is_club_manager(e.club_id) then
    raise exception 'Only this club''s organizers can change volunteer duties.' using errcode = '42501';
  end if;
  if v.status not in ('invited', 'accepted') then
    raise exception 'This assignment is % and can''t be changed.', v.status using errcode = 'P0001';
  end if;
  if now() >= v.duty_starts_at then
    raise exception 'The duty has already started; confirm what was done after it ends instead.' using errcode = 'P0001';
  end if;
  perform public._assert_duty_window(e, p_duty_starts_at, p_duty_ends_at);
  grows := p_duty_starts_at < v.duty_starts_at or p_duty_ends_at > v.duty_ends_at or p_responsibility <> v.responsibility;
  begin
    update public.event_volunteers
       set responsibility = p_responsibility, duty_starts_at = p_duty_starts_at, duty_ends_at = p_duty_ends_at,
           duty_notes = nullif(trim(coalesce(p_notes, '')), ''),
           status = case when grows then 'invited'::public.volunteer_status else status end,
           responded_at = case when grows then null else responded_at end
     where id = v.id;
  exception when exclusion_violation then
    raise exception 'This student already has a volunteer duty at an overlapping time.' using errcode = '23P01';
  end;
  perform public.write_audit('volunteer.update', 'event_volunteer', v.id,
    jsonb_build_object('from', p_duty_starts_at, 'to', p_duty_ends_at, 'responsibility', p_responsibility, 'needs_new_acceptance', grows));
  if grows then
    perform public.notify(v.student_id, 'volunteer_invited', 'Volunteer duty changed',
      format('Your duty at "%s" changed. Please accept it again.', e.title), 'event_volunteer', v.id,
      format('volunteer:%s:changed:%s', v.id, extract(epoch from now())::bigint));
  end if;
end;
$$;

create or replace function public.remove_volunteer(p_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v public.event_volunteers := public._lock_volunteer(p_id);
  e public.events;
begin
  select * into e from public.events where id = v.event_id;
  if not public.is_club_manager(e.club_id) then
    raise exception 'Only this club''s organizers can remove volunteers.' using errcode = '42501';
  end if;
  if v.status not in ('invited', 'accepted') then
    raise exception 'This assignment is % and can''t be removed.', v.status using errcode = 'P0001';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 10 then
    raise exception 'Give a reason of at least 10 characters.' using errcode = 'P0001';
  end if;
  update public.event_volunteers set status = 'removed', removed_by = auth.uid(), removed_at = now(), removal_reason = trim(p_reason) where id = v.id;
  perform public.write_audit('volunteer.remove', 'event_volunteer', v.id, jsonb_build_object('reason', trim(p_reason)));
  perform public.notify(v.student_id, 'volunteer_removed', 'Volunteer assignment removed',
    format('"%s": %s', e.title, trim(p_reason)), 'event_volunteer', v.id, format('volunteer:%s:removed', v.id));
end;
$$;

-- After the duty: record what was actually done (may be shorter than planned).
create or replace function public.confirm_volunteer_duty(p_id uuid, p_verified_starts_at timestamptz default null, p_verified_ends_at timestamptz default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v public.event_volunteers := public._lock_volunteer(p_id);
  e public.events;
  vs timestamptz := coalesce(p_verified_starts_at, v.duty_starts_at);
  ve timestamptz := coalesce(p_verified_ends_at, v.duty_ends_at);
begin
  select * into e from public.events where id = v.event_id;
  if not public.is_club_manager(e.club_id) then
    raise exception 'Only this club''s organizers can confirm volunteer duty.' using errcode = '42501';
  end if;
  if v.student_id = auth.uid() then
    raise exception 'You can''t confirm your own duty.' using errcode = '42501';
  end if;
  if v.status <> 'accepted' then
    raise exception 'Only accepted assignments can be confirmed (this one is %).', v.status using errcode = 'P0001';
  end if;
  if now() < v.duty_starts_at then
    raise exception 'The duty hasn''t started yet.' using errcode = 'P0001';
  end if;
  if ve > now() then
    raise exception 'You can confirm duty only up to the present moment.' using errcode = 'P0001';
  end if;
  if vs < v.duty_starts_at or ve > v.duty_ends_at or ve <= vs then
    raise exception 'The confirmed time must be inside the planned duty window.' using errcode = 'P0001';
  end if;
  update public.event_volunteers
     set status = 'completed', verified_starts_at = vs, verified_ends_at = ve, verified_by = auth.uid(), verified_at = now()
   where id = v.id;
  perform public.write_audit('volunteer.confirm', 'event_volunteer', v.id, jsonb_build_object('from', vs, 'to', ve));
  perform public.notify(v.student_id, 'volunteer_confirmed', 'Volunteer duty confirmed',
    format('Your duty at "%s" was confirmed.', e.title), 'event_volunteer', v.id, format('volunteer:%s:confirmed', v.id));
end;
$$;

create or replace function public.mark_volunteer_no_show(p_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v public.event_volunteers := public._lock_volunteer(p_id);
  e public.events;
begin
  select * into e from public.events where id = v.event_id;
  if not public.is_club_manager(e.club_id) or v.student_id = auth.uid() then
    raise exception 'Only this club''s other organizers can record a no-show.' using errcode = '42501';
  end if;
  if v.status <> 'accepted' or now() < v.duty_starts_at then
    raise exception 'A no-show can be recorded only for an accepted duty that has started.' using errcode = 'P0001';
  end if;
  update public.event_volunteers set status = 'no_show', verified_by = auth.uid(), verified_at = now() where id = v.id;
  perform public.write_audit('volunteer.no_show', 'event_volunteer', v.id, '{}'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------
-- Volunteer actions and reads
-- ---------------------------------------------------------------------
create or replace function public.respond_volunteer_invite(p_id uuid, p_accept boolean)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v public.event_volunteers := public._lock_volunteer(p_id);
begin
  if v.student_id is distinct from auth.uid() then
    raise exception 'Only the invited student can answer this invitation.' using errcode = '42501';
  end if;
  if v.status <> 'invited' then
    raise exception 'This invitation is already %.', v.status using errcode = 'P0001';
  end if;
  if now() >= v.duty_ends_at then
    raise exception 'This duty is already over.' using errcode = 'P0001';
  end if;
  update public.event_volunteers
     set status = case when p_accept then 'accepted'::public.volunteer_status else 'declined'::public.volunteer_status end, responded_at = now()
   where id = v.id;
  perform public.write_audit(case when p_accept then 'volunteer.accept' else 'volunteer.decline' end, 'event_volunteer', v.id, '{}'::jsonb);
  perform public.notify(v.invited_by, case when p_accept then 'volunteer_accepted' else 'volunteer_declined' end,
    case when p_accept then 'Volunteer accepted' else 'Volunteer declined' end,
    format('%s %s the invitation for "%s".', (select full_name from public.profiles where id = v.student_id),
           case when p_accept then 'accepted' else 'declined' end, (select title from public.events where id = v.event_id)),
    'event_volunteer', v.id, format('volunteer:%s:%s', v.id, case when p_accept then 'accepted' else 'declined' end));
end;
$$;

create or replace function public.my_volunteer_assignments()
returns table (
  id uuid, event_id uuid, event_title text, club_name text, venue_name text, event_starts_at timestamptz, event_ends_at timestamptz,
  responsibility public.volunteer_role, duty_notes text, duty_starts_at timestamptz, duty_ends_at timestamptz,
  status public.volunteer_status, verified_starts_at timestamptz, verified_ends_at timestamptz, invited_at timestamptz)
language sql stable security definer
set search_path = ''
as $$
  select v.id, e.id, e.title, c.name, ve.name, e.starts_at, e.ends_at, v.responsibility, v.duty_notes, v.duty_starts_at, v.duty_ends_at,
         v.status, v.verified_starts_at, v.verified_ends_at, v.invited_at
  from public.event_volunteers v
  join public.events e on e.id = v.event_id
  join public.clubs c on c.id = e.club_id
  left join public.venues ve on ve.id = e.venue_id
  where v.student_id = auth.uid()
  order by v.duty_starts_at desc
$$;

-- Roster for the event's managers (and DSA/admin): names and reg. numbers only.
create or replace function public.get_event_volunteers(p_event_id uuid)
returns table (
  id uuid, student_id uuid, full_name text, registration_number text, department_code text,
  responsibility public.volunteer_role, duty_notes text, duty_starts_at timestamptz, duty_ends_at timestamptz,
  status public.volunteer_status, responded_at timestamptz, verified_starts_at timestamptz, verified_ends_at timestamptz,
  verified_by_name text, removal_reason text)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not (public.manages_event(p_event_id) or public.has_role('dsa', 'admin')) then
    raise exception 'Only this event''s organizers can see its volunteers.' using errcode = '42501';
  end if;
  return query
    select v.id, p.id, p.full_name, p.registration_number, d.code, v.responsibility, v.duty_notes, v.duty_starts_at, v.duty_ends_at,
           v.status, v.responded_at, v.verified_starts_at, v.verified_ends_at, vb.full_name, v.removal_reason
    from public.event_volunteers v
    join public.profiles p on p.id = v.student_id
    left join public.departments d on d.id = p.department_id
    left join public.profiles vb on vb.id = v.verified_by
    where v.event_id = p_event_id
    order by v.duty_starts_at, p.full_name;
end;
$$;

-- ---------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------
revoke execute on function public._setting_num(text, numeric) from public, anon, authenticated;
revoke execute on function public._assert_duty_window(public.events, timestamptz, timestamptz) from public, anon, authenticated;
revoke execute on function public._lock_volunteer(uuid) from public, anon, authenticated;
revoke execute on function public._role_label(public.volunteer_role) from public, anon, authenticated;
revoke execute on function public.invite_volunteer(uuid, uuid, public.volunteer_role, timestamptz, timestamptz, text) from public, anon;
revoke execute on function public.update_volunteer_duty(uuid, public.volunteer_role, timestamptz, timestamptz, text) from public, anon;
revoke execute on function public.remove_volunteer(uuid, text) from public, anon;
revoke execute on function public.confirm_volunteer_duty(uuid, timestamptz, timestamptz) from public, anon;
revoke execute on function public.mark_volunteer_no_show(uuid) from public, anon;
revoke execute on function public.respond_volunteer_invite(uuid, boolean) from public, anon;
revoke execute on function public.my_volunteer_assignments() from public, anon;
revoke execute on function public.get_event_volunteers(uuid) from public, anon;
grant execute on function public.invite_volunteer(uuid, uuid, public.volunteer_role, timestamptz, timestamptz, text) to authenticated;
grant execute on function public.update_volunteer_duty(uuid, public.volunteer_role, timestamptz, timestamptz, text) to authenticated;
grant execute on function public.remove_volunteer(uuid, text) to authenticated;
grant execute on function public.confirm_volunteer_duty(uuid, timestamptz, timestamptz) to authenticated;
grant execute on function public.mark_volunteer_no_show(uuid) to authenticated;
grant execute on function public.respond_volunteer_invite(uuid, boolean) to authenticated;
grant execute on function public.my_volunteer_assignments() to authenticated;
grant execute on function public.get_event_volunteers(uuid) to authenticated;
