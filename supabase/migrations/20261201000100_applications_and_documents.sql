-- =====================================================================
-- CampusSync migration 15: formal applications (role requests, new clubs)
-- =====================================================================
-- Design: docs/ROLE_AND_CLUB_APPROVAL_DESIGN.md (approved Phase C, D1–D8).
--
-- 1. Role requests: a user ASKS to become an organizer for an existing
--    club (lead or coordinator). Only an admin's decision, inside
--    decide_role_request(), changes the role and adds the membership.
--    DSA and Admin can never be requested (CHECK constraint).
-- 2. Club applications: students propose a new club. Approval creates
--    the club, its lead and its founding members in ONE transaction and
--    records created_club_id, so a club can't be created twice. A
--    rejected proposal creates nothing.
-- 3. Supporting documents in a PRIVATE Storage bucket 'application-docs'
--    at '<uploader id>/<application id>/<file>'. Applicant and admins only.
-- 4. DSA / Admin appointments now need a reason and an appointment
--    reference (office order no.): admin_appoint_role(). The old
--    admin_set_user_role() keeps working for student/organizer only.
--
-- Browsers get SELECT on the new tables (RLS: own rows, or admin);
-- every write goes through the SECURITY DEFINER functions below.
-- Depends on migrations 1–14.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Types, reference numbers
-- ---------------------------------------------------------------------
create type public.application_status as enum (
  'draft', 'submitted', 'under_review', 'changes_requested', 'approved', 'rejected', 'withdrawn'
);

create sequence public.role_request_ref_seq;
create sequence public.club_application_ref_seq;

-- 'CS-RR-2026-00042'. Year in campus time.
create or replace function public._application_reference(p_prefix text, p_seq regclass)
returns text
language sql volatile security definer
set search_path = ''
as $$
  select format('CS-%s-%s-%s', p_prefix,
                to_char(now() at time zone public._campus_tz(), 'YYYY'),
                lpad(nextval(p_seq)::text, 5, '0'))
$$;

-- Allowed status moves (decision functions are the only writers; this
-- trigger is a second line of defence against any direct table write).
create or replace function public.enforce_application_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status and not (
       (old.status = 'draft'             and new.status in ('submitted', 'withdrawn'))
    or (old.status = 'submitted'         and new.status in ('under_review', 'approved', 'rejected', 'changes_requested', 'withdrawn'))
    or (old.status = 'under_review'      and new.status in ('approved', 'rejected', 'changes_requested', 'withdrawn'))
    or (old.status = 'changes_requested' and new.status in ('submitted', 'withdrawn'))
  ) then
    raise exception 'An application can''t move from % to %.', old.status, new.status using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------
create table public.role_requests (
  id                          uuid primary key default gen_random_uuid(),
  reference                   text unique,
  applicant_id                uuid not null references public.profiles (id) on delete cascade,
  -- Snapshot of the applicant at submission (the profile may change later).
  applicant_name              text,
  applicant_email             text,
  registration_or_employee_no text,
  department_id               uuid references public.departments (id) on delete set null,
  role_at_submission          public.app_role,
  requested_role              public.app_role not null default 'organizer'
                              constraint role_requests_only_organizer check (requested_role = 'organizer'),
  club_id                     uuid not null references public.clubs (id) on delete restrict,
  requested_membership        public.membership_role not null
                              check (requested_membership in ('lead', 'coordinator')),
  proposed_responsibility     text not null check (length(trim(proposed_responsibility)) between 2 and 200),
  statement_of_purpose        text not null check (length(statement_of_purpose) <= 3000),
  supporting_info             text check (length(supporting_info) <= 2000),
  declaration_accepted        boolean not null default false,
  status                      public.application_status not null default 'draft',
  submitted_at                timestamptz,
  reviewed_by                 uuid references public.profiles (id) on delete set null,
  reviewed_at                 timestamptz,
  decision_remarks            text,
  granted_membership          public.membership_role,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),
  constraint role_requests_no_self_review check (reviewed_by is null or reviewed_by <> applicant_id),
  constraint role_requests_submitted_recorded check (status in ('draft', 'withdrawn') or (submitted_at is not null and reference is not null)),
  constraint role_requests_decision_recorded check (status not in ('approved', 'rejected') or (reviewed_by is not null and reviewed_at is not null)),
  constraint role_requests_remarks_required check (
    status not in ('rejected', 'changes_requested') or length(trim(coalesce(decision_remarks, ''))) >= 10)
);
create index role_requests_applicant_idx on public.role_requests (applicant_id);
create index role_requests_status_idx on public.role_requests (status, submitted_at);
-- One open request per person per club.
create unique index role_requests_one_open on public.role_requests (applicant_id, club_id)
  where status in ('draft', 'submitted', 'under_review', 'changes_requested');

create table public.club_applications (
  id                         uuid primary key default gen_random_uuid(),
  reference                  text unique,
  applicant_id               uuid not null references public.profiles (id) on delete cascade,
  applicant_name             text,
  proposed_name              text not null check (length(trim(proposed_name)) between 2 and 120),
  proposed_short_name        text not null check (proposed_short_name ~ '^[A-Z0-9]{1,4}$'),
  category_id                uuid references public.categories (id) on delete set null,
  department_id              uuid references public.departments (id) on delete set null,
  purpose_and_objectives     text not null check (length(purpose_and_objectives) <= 3000),
  planned_activities         text not null check (length(planned_activities) <= 3000),
  annual_activity_plan       text check (length(annual_activity_plan) <= 3000),
  proposed_lead_id           uuid not null references public.profiles (id) on delete restrict,
  faculty_mentor_name        text check (length(faculty_mentor_name) <= 120),
  faculty_mentor_department  text check (length(faculty_mentor_department) <= 120),
  faculty_mentor_email       text check (faculty_mentor_email is null or faculty_mentor_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  estimated_initial_budget   numeric(12,2) not null default 0 check (estimated_initial_budget between 0 and 10000000),
  declaration_accepted       boolean not null default false,
  status                     public.application_status not null default 'draft',
  submitted_at               timestamptz,
  reviewed_by                uuid references public.profiles (id) on delete set null,
  reviewed_at                timestamptz,
  decision_remarks           text,
  created_club_id            uuid unique references public.clubs (id) on delete set null,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now(),
  constraint club_applications_no_self_review check (reviewed_by is null or reviewed_by <> applicant_id),
  constraint club_applications_submitted_recorded check (status in ('draft', 'withdrawn') or (submitted_at is not null and reference is not null)),
  constraint club_applications_decision_recorded check (status not in ('approved', 'rejected') or (reviewed_by is not null and reviewed_at is not null)),
  constraint club_applications_remarks_required check (
    status not in ('rejected', 'changes_requested') or length(trim(coalesce(decision_remarks, ''))) >= 10),
  constraint club_applications_club_only_when_approved check ((created_club_id is null) or status = 'approved')
);
create index club_applications_applicant_idx on public.club_applications (applicant_id);
create index club_applications_status_idx on public.club_applications (status, submitted_at);
-- Two open proposals can't claim the same name.
create unique index club_applications_open_name on public.club_applications (lower(trim(proposed_name)))
  where status in ('submitted', 'under_review', 'changes_requested');

create table public.club_application_members (
  application_id uuid not null references public.club_applications (id) on delete cascade,
  student_id     uuid not null references public.profiles (id) on delete cascade,
  role_in_club   text not null default 'Founding member' check (length(trim(role_in_club)) between 2 and 60),
  primary key (application_id, student_id)
);
create index club_application_members_student_idx on public.club_application_members (student_id);

create table public.application_documents (
  id               uuid primary key default gen_random_uuid(),
  application_kind text not null check (application_kind in ('role_request', 'club_application')),
  application_id   uuid not null,
  owner_id         uuid not null references public.profiles (id) on delete cascade,
  storage_path     text not null unique,
  file_name        text not null check (length(trim(file_name)) between 1 and 160),
  mime_type        text not null check (mime_type in ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes       integer not null check (size_bytes between 1 and 5242880),
  uploaded_at      timestamptz not null default now()
);
create index application_documents_app_idx on public.application_documents (application_kind, application_id);

create trigger role_requests_updated_at before update on public.role_requests
  for each row execute function public.set_updated_at();
create trigger club_applications_updated_at before update on public.club_applications
  for each row execute function public.set_updated_at();
create trigger role_requests_transition before update of status on public.role_requests
  for each row execute function public.enforce_application_transition();
create trigger club_applications_transition before update of status on public.club_applications
  for each row execute function public.enforce_application_transition();

-- ---------------------------------------------------------------------
-- 3. Row level security + grants (read only; writes via functions)
-- ---------------------------------------------------------------------
alter table public.role_requests            enable row level security;
alter table public.club_applications        enable row level security;
alter table public.club_application_members enable row level security;
alter table public.application_documents    enable row level security;

create policy "role_requests: own or admin" on public.role_requests
  for select to authenticated using (applicant_id = auth.uid() or public.has_role('admin'));
-- (The applications policy must not look at the members table: that
-- policy looks back at applications, which would recurse.)
create policy "club_applications: applicant, proposed lead, or admin" on public.club_applications
  for select to authenticated using (
    applicant_id = auth.uid() or proposed_lead_id = auth.uid() or public.has_role('admin'));
create policy "club_application_members: applicant, the member, or admin" on public.club_application_members
  for select to authenticated using (
    student_id = auth.uid() or public.has_role('admin')
    or application_id in (select a.id from public.club_applications a where a.applicant_id = auth.uid()));
create policy "application_documents: owner or admin" on public.application_documents
  for select to authenticated using (owner_id = auth.uid() or public.has_role('admin'));

grant select on public.role_requests, public.club_applications,
                public.club_application_members, public.application_documents to authenticated;
grant select, insert, update, delete on public.role_requests, public.club_applications,
                public.club_application_members, public.application_documents to service_role;

-- ---------------------------------------------------------------------
-- 4. Shared helpers (internal)
-- ---------------------------------------------------------------------
-- Make someone an organizer if they are a student. Never lowers DSA/admin.
create or replace function public._grant_organizer(p_user uuid, p_because text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare v_old public.app_role;
begin
  select role into v_old from public.profiles where id = p_user for update;
  if v_old = 'student' then
    update public.profiles set role = 'organizer' where id = p_user;
    perform public.write_audit('role.change', 'profile', p_user,
      jsonb_build_object('old_role', v_old, 'new_role', 'organizer', 'because', p_because));
  end if;
end;
$$;

-- Add or upgrade a club membership (never downgrades lead → coordinator).
create or replace function public._grant_membership(p_club uuid, p_user uuid, p_role public.membership_role)
returns void
language sql security definer
set search_path = ''
as $$
  insert into public.club_members as cm (club_id, user_id, membership_role, membership_status)
  values (p_club, p_user, p_role, 'active')
  on conflict on constraint club_members_one_row_per_user do update
    set membership_status = 'active',
        membership_role = case
          when cm.membership_role = 'lead' or excluded.membership_role = 'lead' then 'lead'::public.membership_role
          when cm.membership_role = 'coordinator' or excluded.membership_role = 'coordinator' then 'coordinator'::public.membership_role
          else 'member'::public.membership_role end
$$;

create or replace function public._notify_admins(p_type text, p_title text, p_message text, p_entity text, p_id uuid, p_key text)
returns void
language sql security definer
set search_path = ''
as $$
  select public.notify(p.id, p_type, p_title, p_message, p_entity, p_id, p_key)
  from public.profiles p where p.role = 'admin' and p.is_active
$$;

create or replace function public._profile_complete(p public.profiles)
returns boolean
language sql immutable
set search_path = ''
as $$
  select length(trim(coalesce(p.full_name, ''))) >= 2
     and p.registration_number is not null
     and p.department_id is not null
$$;

-- Find an active student by registration number (for naming a club lead,
-- founding members or volunteers). Returns only name and department.
create or replace function public.lookup_student(p_registration_number text)
returns table (id uuid, full_name text, registration_number text, department_code text)
language sql stable security definer
set search_path = ''
as $$
  select p.id, p.full_name, p.registration_number, d.code
  from public.profiles p left join public.departments d on d.id = p.department_id
  where auth.uid() is not null and p.is_active
    and p.role in ('student', 'organizer')
    and upper(p.registration_number) = upper(trim(coalesce(p_registration_number, '')))
$$;

-- ---------------------------------------------------------------------
-- 5. Role requests
-- ---------------------------------------------------------------------
create or replace function public.save_role_request(
  p_id uuid, p_club_id uuid, p_membership public.membership_role,
  p_responsibility text, p_statement text, p_supporting_info text default null)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  r public.role_requests;
  new_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.clubs c where c.id = p_club_id and c.status = 'active' and not c.is_dsa_office) then
    raise exception 'Choose an active club.' using errcode = 'P0001';
  end if;
  if p_membership not in ('lead', 'coordinator') then
    raise exception 'Choose Club lead or Coordinator.' using errcode = '22023';
  end if;
  if p_id is null then
    if exists (select 1 from public.club_members m where m.club_id = p_club_id and m.user_id = auth.uid()
               and m.membership_status = 'active' and m.membership_role in ('lead', 'coordinator')) then
      raise exception 'You already manage this club.' using errcode = 'P0001';
    end if;
    begin
      insert into public.role_requests (applicant_id, club_id, requested_membership, proposed_responsibility, statement_of_purpose, supporting_info)
      values (auth.uid(), p_club_id, p_membership, trim(coalesce(p_responsibility, '')), coalesce(p_statement, ''), nullif(trim(coalesce(p_supporting_info, '')), ''))
      returning id into new_id;
    exception when unique_violation then
      raise exception 'You already have an open request for this club.' using errcode = '23505';
    end;
    return new_id;
  end if;

  select * into r from public.role_requests where id = p_id for update;
  if not found or r.applicant_id <> auth.uid() then
    raise exception 'Request not found' using errcode = 'P0002';
  end if;
  if r.status not in ('draft', 'changes_requested') then
    raise exception 'This request can no longer be edited (it is %).', r.status using errcode = 'P0001';
  end if;
  update public.role_requests
     set club_id = p_club_id, requested_membership = p_membership,
         proposed_responsibility = trim(coalesce(p_responsibility, '')),
         statement_of_purpose = coalesce(p_statement, ''),
         supporting_info = nullif(trim(coalesce(p_supporting_info, '')), '')
   where id = r.id;
  return r.id;
end;
$$;

create or replace function public.submit_role_request(p_id uuid, p_declaration boolean)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  r public.role_requests;
  me public.profiles;
  ref text;
  club_name text;
begin
  select * into r from public.role_requests where id = p_id for update;
  if not found or r.applicant_id is distinct from auth.uid() then
    raise exception 'Request not found' using errcode = 'P0002';
  end if;
  if r.status not in ('draft', 'changes_requested') then
    raise exception 'This request has already been submitted.' using errcode = 'P0001';
  end if;
  if not coalesce(p_declaration, false) then
    raise exception 'Please accept the declaration.' using errcode = 'P0001';
  end if;
  select * into me from public.profiles where id = auth.uid();
  if not public._profile_complete(me) then
    raise exception 'Complete your profile first (name, registration or employee number, department).' using errcode = 'P0001';
  end if;
  if length(trim(r.statement_of_purpose)) < 50 then
    raise exception 'Explain your reason in at least 50 characters.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.clubs c where c.id = r.club_id and c.status = 'active') then
    raise exception 'That club is no longer active.' using errcode = 'P0001';
  end if;

  ref := coalesce(r.reference, public._application_reference('RR', 'public.role_request_ref_seq'));
  update public.role_requests
     set status = 'submitted', submitted_at = now(), reference = ref, declaration_accepted = true,
         applicant_name = me.full_name, applicant_email = me.email,
         registration_or_employee_no = me.registration_number, department_id = me.department_id,
         role_at_submission = me.role,
         reviewed_by = null, reviewed_at = null
   where id = r.id;

  select name into club_name from public.clubs where id = r.club_id;
  perform public.write_audit('role_request.submit', 'role_request', r.id, jsonb_build_object('reference', ref, 'club_id', r.club_id));
  perform public._notify_admins('role_request_submitted', 'New role request',
    format('%s (%s) asks to be %s of %s.', me.full_name, ref, r.requested_membership, club_name),
    'role_request', r.id, format('role_request:%s:submitted:%s', r.id, extract(epoch from now())::bigint));
  return ref;
end;
$$;

create or replace function public.withdraw_role_request(p_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare r public.role_requests;
begin
  select * into r from public.role_requests where id = p_id for update;
  if not found or r.applicant_id is distinct from auth.uid() then
    raise exception 'Request not found' using errcode = 'P0002';
  end if;
  if r.status in ('approved', 'rejected', 'withdrawn') then
    raise exception 'This request is already %.', r.status using errcode = 'P0001';
  end if;
  update public.role_requests set status = 'withdrawn' where id = r.id;
  perform public.write_audit('role_request.withdraw', 'role_request', r.id, '{}'::jsonb);
end;
$$;

create or replace function public.start_role_request_review(p_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare r public.role_requests;
begin
  if not public.has_role('admin') then
    raise exception 'Only administrators review role requests.' using errcode = '42501';
  end if;
  select * into r from public.role_requests where id = p_id for update;
  if not found then raise exception 'Request not found' using errcode = 'P0002'; end if;
  if r.applicant_id = auth.uid() then
    raise exception 'You cannot review your own request.' using errcode = '42501';
  end if;
  if r.status <> 'submitted' then
    raise exception 'Only submitted requests can be opened for review (this one is %).', r.status using errcode = 'P0001';
  end if;
  update public.role_requests set status = 'under_review' where id = r.id;
  perform public.write_audit('role_request.review', 'role_request', r.id, '{}'::jsonb);
end;
$$;

-- p_decision: 'approve' | 'reject' | 'request_changes'.
-- p_granted: what to give on approval (default: as requested; may be lower).
create or replace function public.decide_role_request(
  p_id uuid, p_decision text, p_remarks text default null, p_granted public.membership_role default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  r public.role_requests;
  remarks text := nullif(trim(coalesce(p_remarks, '')), '');
  granted public.membership_role;
  new_status public.application_status;
  club_name text;
begin
  if not public.has_role('admin') then
    raise exception 'Only administrators decide role requests.' using errcode = '42501';
  end if;
  select * into r from public.role_requests where id = p_id for update;
  if not found then raise exception 'Request not found' using errcode = 'P0002'; end if;
  if r.applicant_id = auth.uid() then
    raise exception 'You cannot decide your own request.' using errcode = '42501';
  end if;
  if r.status not in ('submitted', 'under_review') then
    raise exception 'This request is % and can''t be decided now.', r.status using errcode = 'P0001';
  end if;
  new_status := case p_decision when 'approve' then 'approved' when 'reject' then 'rejected'
                                when 'request_changes' then 'changes_requested' end;
  if new_status is null then
    raise exception 'Unknown decision "%".', p_decision using errcode = '22023';
  end if;
  if new_status <> 'approved' and length(coalesce(remarks, '')) < 10 then
    raise exception 'Please give remarks of at least 10 characters.' using errcode = 'P0001';
  end if;

  select name into club_name from public.clubs where id = r.club_id;
  if new_status = 'approved' then
    granted := coalesce(p_granted, r.requested_membership);
    if not exists (select 1 from public.clubs c where c.id = r.club_id and c.status = 'active') then
      raise exception 'That club is no longer active.' using errcode = 'P0001';
    end if;
    if granted = 'member' then
      perform public._grant_membership(r.club_id, r.applicant_id, 'member');
    else
      perform public._grant_organizer(r.applicant_id, coalesce(r.reference, r.id::text));
      perform public._grant_membership(r.club_id, r.applicant_id, granted);
    end if;
  end if;

  update public.role_requests
     set status = new_status, reviewed_by = auth.uid(), reviewed_at = now(),
         decision_remarks = remarks, granted_membership = granted
   where id = r.id;

  perform public.write_audit('role_request.' || p_decision, 'role_request', r.id,
    jsonb_build_object('reference', r.reference, 'granted', granted, 'club_id', r.club_id, 'remarks', remarks));
  perform public.notify(r.applicant_id, 'role_request_' || new_status::text,
    case new_status when 'approved' then 'Role request approved'
                    when 'rejected' then 'Role request not approved'
                    else 'Changes requested on your role request' end,
    case new_status when 'approved' then format('%s: you are now %s of %s.', r.reference, granted, club_name)
                    else format('%s: %s', r.reference, remarks) end,
    'role_request', r.id, format('role_request:%s:%s:%s', r.id, new_status, extract(epoch from now())::bigint));
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Club applications
-- ---------------------------------------------------------------------
-- p_data keys: proposed_name, proposed_short_name, category_id, department_id,
-- purpose_and_objectives, planned_activities, annual_activity_plan,
-- proposed_lead_id, faculty_mentor_name, faculty_mentor_department,
-- faculty_mentor_email, estimated_initial_budget,
-- founding_members: [{student_id, role_in_club}]
create or replace function public.save_club_application(p_id uuid, p_data jsonb)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  a public.club_applications;
  d jsonb := coalesce(p_data, '{}'::jsonb);
  app_id uuid;
  m jsonb;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if p_id is not null then
    select * into a from public.club_applications where id = p_id for update;
    if not found or a.applicant_id <> auth.uid() then
      raise exception 'Application not found' using errcode = 'P0002';
    end if;
    if a.status not in ('draft', 'changes_requested') then
      raise exception 'This application can no longer be edited (it is %).', a.status using errcode = 'P0001';
    end if;
  end if;
  if (d->>'proposed_lead_id') is null or not exists (
       select 1 from public.profiles p where p.id = (d->>'proposed_lead_id')::uuid and p.is_active and p.role in ('student', 'organizer')) then
    raise exception 'Choose an active student as the proposed lead.' using errcode = 'P0001';
  end if;

  if p_id is null then
    insert into public.club_applications (applicant_id, proposed_name, proposed_short_name, category_id, department_id,
      purpose_and_objectives, planned_activities, annual_activity_plan, proposed_lead_id,
      faculty_mentor_name, faculty_mentor_department, faculty_mentor_email, estimated_initial_budget)
    values (auth.uid(), trim(coalesce(d->>'proposed_name', '')), upper(trim(coalesce(d->>'proposed_short_name', ''))),
      nullif(d->>'category_id', '')::uuid, nullif(d->>'department_id', '')::uuid,
      coalesce(d->>'purpose_and_objectives', ''), coalesce(d->>'planned_activities', ''), nullif(trim(coalesce(d->>'annual_activity_plan', '')), ''),
      (d->>'proposed_lead_id')::uuid,
      nullif(trim(coalesce(d->>'faculty_mentor_name', '')), ''), nullif(trim(coalesce(d->>'faculty_mentor_department', '')), ''),
      nullif(trim(coalesce(d->>'faculty_mentor_email', '')), ''), coalesce(nullif(d->>'estimated_initial_budget', '')::numeric, 0))
    returning id into app_id;
  else
    app_id := a.id;
    update public.club_applications set
      proposed_name = trim(coalesce(d->>'proposed_name', '')),
      proposed_short_name = upper(trim(coalesce(d->>'proposed_short_name', ''))),
      category_id = nullif(d->>'category_id', '')::uuid, department_id = nullif(d->>'department_id', '')::uuid,
      purpose_and_objectives = coalesce(d->>'purpose_and_objectives', ''),
      planned_activities = coalesce(d->>'planned_activities', ''),
      annual_activity_plan = nullif(trim(coalesce(d->>'annual_activity_plan', '')), ''),
      proposed_lead_id = (d->>'proposed_lead_id')::uuid,
      faculty_mentor_name = nullif(trim(coalesce(d->>'faculty_mentor_name', '')), ''),
      faculty_mentor_department = nullif(trim(coalesce(d->>'faculty_mentor_department', '')), ''),
      faculty_mentor_email = nullif(trim(coalesce(d->>'faculty_mentor_email', '')), ''),
      estimated_initial_budget = coalesce(nullif(d->>'estimated_initial_budget', '')::numeric, 0)
    where id = app_id;
  end if;

  if d ? 'founding_members' then
    delete from public.club_application_members where application_id = app_id;
    for m in select * from jsonb_array_elements(coalesce(d->'founding_members', '[]'::jsonb)) loop
      if not exists (select 1 from public.profiles p where p.id = (m->>'student_id')::uuid and p.is_active and p.role in ('student', 'organizer')) then
        raise exception 'Every founding member must be an active student.' using errcode = 'P0001';
      end if;
      insert into public.club_application_members (application_id, student_id, role_in_club)
      values (app_id, (m->>'student_id')::uuid, coalesce(nullif(trim(m->>'role_in_club'), ''), 'Founding member'))
      on conflict do nothing;
    end loop;
  end if;
  return app_id;
end;
$$;

create or replace function public._club_name_taken(p_name text, p_except uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.clubs c where lower(trim(c.name)) = lower(trim(p_name)))
      or exists (select 1 from public.club_applications a
                 where lower(trim(a.proposed_name)) = lower(trim(p_name)) and a.id <> p_except
                   and a.status in ('submitted', 'under_review', 'changes_requested'))
$$;

create or replace function public.submit_club_application(p_id uuid, p_declaration boolean)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  a public.club_applications;
  me public.profiles;
  ref text;
  min_founders int := coalesce((select (value #>> '{}')::int from public.platform_settings where key = 'club_min_founders'), 3);
begin
  select * into a from public.club_applications where id = p_id for update;
  if not found or a.applicant_id is distinct from auth.uid() then
    raise exception 'Application not found' using errcode = 'P0002';
  end if;
  if a.status not in ('draft', 'changes_requested') then
    raise exception 'This application has already been submitted.' using errcode = 'P0001';
  end if;
  if not coalesce(p_declaration, false) then
    raise exception 'Please accept the declaration.' using errcode = 'P0001';
  end if;
  select * into me from public.profiles where id = auth.uid();
  if not public._profile_complete(me) then
    raise exception 'Complete your profile first (name, registration number, department).' using errcode = 'P0001';
  end if;
  if length(trim(a.purpose_and_objectives)) < 50 or length(trim(a.planned_activities)) < 50 then
    raise exception 'Describe the objectives and planned activities in at least 50 characters each.' using errcode = 'P0001';
  end if;
  if a.category_id is null then
    raise exception 'Choose a category.' using errcode = 'P0001';
  end if;
  if (select count(*) from public.club_application_members m where m.application_id = a.id) < min_founders then
    raise exception 'Add at least % founding members.', min_founders using errcode = 'P0001';
  end if;
  if public._club_name_taken(a.proposed_name, a.id) then
    raise exception 'A club or open application named "%" already exists.', a.proposed_name using errcode = '23505';
  end if;

  ref := coalesce(a.reference, public._application_reference('CA', 'public.club_application_ref_seq'));
  begin
    update public.club_applications
       set status = 'submitted', submitted_at = now(), reference = ref, declaration_accepted = true,
           applicant_name = me.full_name, reviewed_by = null, reviewed_at = null
     where id = a.id;
  exception when unique_violation then
    raise exception 'A club or open application named "%" already exists.', a.proposed_name using errcode = '23505';
  end;
  perform public.write_audit('club_application.submit', 'club_application', a.id, jsonb_build_object('reference', ref, 'name', a.proposed_name));
  perform public._notify_admins('club_application_submitted', 'New club application',
    format('%s proposes "%s" (%s).', me.full_name, a.proposed_name, ref),
    'club_application', a.id, format('club_application:%s:submitted:%s', a.id, extract(epoch from now())::bigint));
  return ref;
end;
$$;

create or replace function public.withdraw_club_application(p_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare a public.club_applications;
begin
  select * into a from public.club_applications where id = p_id for update;
  if not found or a.applicant_id is distinct from auth.uid() then
    raise exception 'Application not found' using errcode = 'P0002';
  end if;
  if a.status in ('approved', 'rejected', 'withdrawn') then
    raise exception 'This application is already %.', a.status using errcode = 'P0001';
  end if;
  update public.club_applications set status = 'withdrawn' where id = a.id;
  perform public.write_audit('club_application.withdraw', 'club_application', a.id, '{}'::jsonb);
end;
$$;

create or replace function public.start_club_application_review(p_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare a public.club_applications;
begin
  if not public.has_role('admin') then
    raise exception 'Only administrators review club applications.' using errcode = '42501';
  end if;
  select * into a from public.club_applications where id = p_id for update;
  if not found then raise exception 'Application not found' using errcode = 'P0002'; end if;
  if a.applicant_id = auth.uid() then
    raise exception 'You cannot review your own application.' using errcode = '42501';
  end if;
  if a.status <> 'submitted' then
    raise exception 'Only submitted applications can be opened for review (this one is %).', a.status using errcode = 'P0001';
  end if;
  update public.club_applications set status = 'under_review' where id = a.id;
  perform public.write_audit('club_application.review', 'club_application', a.id, '{}'::jsonb);
end;
$$;

-- Approve: creates the club, lead and founding members in this one
-- transaction. The row lock + status check make a second approval
-- impossible, so a club is never created twice.
create or replace function public.decide_club_application(p_id uuid, p_decision text, p_remarks text default null)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  a public.club_applications;
  remarks text := nullif(trim(coalesce(p_remarks, '')), '');
  new_status public.application_status;
  club uuid;
begin
  if not public.has_role('admin') then
    raise exception 'Only administrators decide club applications.' using errcode = '42501';
  end if;
  select * into a from public.club_applications where id = p_id for update;
  if not found then raise exception 'Application not found' using errcode = 'P0002'; end if;
  if a.applicant_id = auth.uid() then
    raise exception 'You cannot decide your own application.' using errcode = '42501';
  end if;
  if a.status not in ('submitted', 'under_review') then
    raise exception 'This application is % and can''t be decided now.', a.status using errcode = 'P0001';
  end if;
  new_status := case p_decision when 'approve' then 'approved' when 'reject' then 'rejected'
                                when 'request_changes' then 'changes_requested' end;
  if new_status is null then
    raise exception 'Unknown decision "%".', p_decision using errcode = '22023';
  end if;
  if new_status <> 'approved' and length(coalesce(remarks, '')) < 10 then
    raise exception 'Please give remarks of at least 10 characters.' using errcode = 'P0001';
  end if;

  if new_status = 'approved' then
    if exists (select 1 from public.clubs c where lower(trim(c.name)) = lower(trim(a.proposed_name))) then
      raise exception 'A club named "%" already exists.', a.proposed_name using errcode = '23505';
    end if;
    insert into public.clubs (name, short_name, description, category_id, department_id, status)
    values (trim(a.proposed_name), a.proposed_short_name, a.purpose_and_objectives, a.category_id, a.department_id, 'active')
    returning id into club;
    perform public._grant_organizer(a.proposed_lead_id, coalesce(a.reference, a.id::text));
    perform public._grant_membership(club, a.proposed_lead_id, 'lead');
    perform public._grant_membership(club, m.student_id, 'member')
      from public.club_application_members m where m.application_id = a.id and m.student_id <> a.proposed_lead_id;
  end if;

  update public.club_applications
     set status = new_status, reviewed_by = auth.uid(), reviewed_at = now(),
         decision_remarks = remarks, created_club_id = club
   where id = a.id;

  perform public.write_audit('club_application.' || p_decision, 'club_application', a.id,
    jsonb_build_object('reference', a.reference, 'club_id', club, 'remarks', remarks));
  perform public.notify(a.applicant_id, 'club_application_' || new_status::text,
    case new_status when 'approved' then 'Club application approved'
                    when 'rejected' then 'Club application not approved'
                    else 'Changes requested on your club application' end,
    case new_status when 'approved' then format('%s: "%s" is now an official club.', a.reference, a.proposed_name)
                    else format('%s: %s', a.reference, remarks) end,
    'club_application', a.id, format('club_application:%s:%s:%s', a.id, new_status, extract(epoch from now())::bigint));
  if new_status = 'approved' and a.proposed_lead_id <> a.applicant_id then
    perform public.notify(a.proposed_lead_id, 'club_lead_appointed', 'You lead a new club',
      format('You are the lead of "%s".', a.proposed_name), 'club', club, format('club:%s:lead', club));
  end if;
  return club;
end;
$$;

-- ---------------------------------------------------------------------
-- 7. Supporting documents (private bucket)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('application-docs', 'application-docs', false, 5242880, array['application/pdf', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Path '<uploader id>/<application id>/<file>' and the application must be
-- the caller's own, still editable.
create or replace function public.can_upload_application_doc(p_object_name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select auth.uid() is not null
     and split_part(p_object_name, '/', 1) = auth.uid()::text
     and split_part(p_object_name, '/', 2) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and (exists (select 1 from public.role_requests r where r.id = split_part(p_object_name, '/', 2)::uuid
                  and r.applicant_id = auth.uid() and r.status in ('draft', 'changes_requested'))
       or exists (select 1 from public.club_applications a where a.id = split_part(p_object_name, '/', 2)::uuid
                  and a.applicant_id = auth.uid() and a.status in ('draft', 'changes_requested')))
$$;

drop policy if exists "application-docs: owner uploads" on storage.objects;
drop policy if exists "application-docs: owner or admin reads" on storage.objects;
drop policy if exists "application-docs: owner deletes" on storage.objects;
create policy "application-docs: owner uploads" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'application-docs' and public.can_upload_application_doc(name));
create policy "application-docs: owner or admin reads" on storage.objects
  for select to authenticated
  using (bucket_id = 'application-docs'
         and (split_part(name, '/', 1) = auth.uid()::text or public.has_role('admin')));
create policy "application-docs: owner deletes" on storage.objects
  for delete to authenticated
  using (bucket_id = 'application-docs' and public.can_upload_application_doc(name));

create or replace function public.attach_application_document(
  p_kind text, p_application_id uuid, p_storage_path text, p_file_name text, p_mime text, p_size integer)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare new_id uuid;
begin
  if p_kind not in ('role_request', 'club_application') then
    raise exception 'Unknown application type.' using errcode = '22023';
  end if;
  if split_part(coalesce(p_storage_path, ''), '/', 2) <> p_application_id::text
     or not public.can_upload_application_doc(p_storage_path) then
    raise exception 'Documents can only be added to your own application while it is a draft or needs changes.' using errcode = '42501';
  end if;
  if (select count(*) from public.application_documents d where d.application_kind = p_kind and d.application_id = p_application_id) >= 3 then
    raise exception 'At most 3 documents per application.' using errcode = 'P0001';
  end if;
  insert into public.application_documents (application_kind, application_id, owner_id, storage_path, file_name, mime_type, size_bytes)
  values (p_kind, p_application_id, auth.uid(), p_storage_path, trim(p_file_name), p_mime, p_size)
  returning id into new_id;
  return new_id;
end;
$$;

create or replace function public.remove_application_document(p_id uuid)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare d public.application_documents;
begin
  select * into d from public.application_documents where id = p_id for update;
  if not found or d.owner_id <> auth.uid() or not public.can_upload_application_doc(d.storage_path) then
    raise exception 'Document not found or no longer editable.' using errcode = 'P0002';
  end if;
  delete from public.application_documents where id = d.id;
  return d.storage_path;   -- the browser then deletes the Storage object
end;
$$;

-- ---------------------------------------------------------------------
-- 8. DSA / Admin appointments need a reason and a reference
-- ---------------------------------------------------------------------
create or replace function public.admin_appoint_role(
  p_user_id uuid, p_role public.app_role, p_reason text, p_appointment_reference text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_old public.app_role;
  reason text := trim(coalesce(p_reason, ''));
  ref text := trim(coalesce(p_appointment_reference, ''));
begin
  if not public.has_role('admin') then
    raise exception 'Only administrators can change roles' using errcode = '42501';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'Administrators cannot change their own role' using errcode = '42501';
  end if;
  if length(reason) < 10 then
    raise exception 'Give a reason of at least 10 characters.' using errcode = 'P0001';
  end if;
  if p_role in ('dsa', 'admin') and length(ref) < 3 then
    raise exception 'DSA and Admin are institutional appointments: enter the appointment reference (office order no.).' using errcode = 'P0001';
  end if;
  select role into v_old from public.profiles where id = p_user_id for update;
  if not found then raise exception 'User not found' using errcode = 'P0002'; end if;
  if v_old = p_role then return; end if;

  update public.profiles set role = p_role where id = p_user_id;
  perform public.write_audit('role.change', 'profile', p_user_id,
    jsonb_build_object('old_role', v_old, 'new_role', p_role, 'reason', reason, 'appointment_reference', nullif(ref, '')));
  perform public.notify(p_user_id, 'role_changed', 'Your access has changed',
    format('Your CampusSync role is now %s.', p_role), 'profile', p_user_id,
    format('role:%s:%s', p_role, extract(epoch from now())::bigint));
end;
$$;

-- The quick role switch stays for student ↔ organizer only.
create or replace function public.admin_set_user_role(p_user_id uuid, p_role public.app_role)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_old public.app_role;
begin
  if not public.has_role('admin') then
    raise exception 'Only administrators can change roles' using errcode = '42501';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'Administrators cannot change their own role' using errcode = '42501';
  end if;
  select role into v_old from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'User not found' using errcode = 'P0002';
  end if;
  if v_old = p_role then
    return;
  end if;
  if p_role in ('dsa', 'admin') or v_old in ('dsa', 'admin') then
    raise exception 'DSA and Admin are institutional appointments: use Appoint, with a reason and the appointment reference.' using errcode = 'P0001';
  end if;

  update public.profiles set role = p_role where id = p_user_id;

  perform public.write_audit('role.change', 'profile', p_user_id,
    jsonb_build_object('old_role', v_old, 'new_role', p_role));
  perform public.notify(p_user_id, 'role_changed', 'Your access has changed',
    format('Your CampusSync role is now %s.', p_role), 'profile', p_user_id,
    format('role:%s:%s', p_role, extract(epoch from now())::bigint));
end;
$$;

insert into public.platform_settings (key, value, description) values
  ('club_min_founders', '3', 'Founding members a new-club application needs (besides the applicant).')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- 9. Function privileges
-- ---------------------------------------------------------------------
revoke execute on function public._application_reference(text, regclass)          from public, anon, authenticated;
revoke execute on function public._grant_organizer(uuid, text)                     from public, anon, authenticated;
revoke execute on function public._grant_membership(uuid, uuid, public.membership_role) from public, anon, authenticated;
revoke execute on function public._notify_admins(text, text, text, text, uuid, text) from public, anon, authenticated;
revoke execute on function public._profile_complete(public.profiles)               from public, anon, authenticated;
revoke execute on function public._club_name_taken(text, uuid)                     from public, anon, authenticated;
-- Used inside Storage policies, so signed-in users must be able to run it.
revoke execute on function public.can_upload_application_doc(text) from public, anon;
grant  execute on function public.can_upload_application_doc(text) to authenticated;
revoke execute on function public.enforce_application_transition()                from public, anon, authenticated;

revoke execute on function public.lookup_student(text) from public, anon;
revoke execute on function public.save_role_request(uuid, uuid, public.membership_role, text, text, text) from public, anon;
revoke execute on function public.submit_role_request(uuid, boolean) from public, anon;
revoke execute on function public.withdraw_role_request(uuid) from public, anon;
revoke execute on function public.start_role_request_review(uuid) from public, anon;
revoke execute on function public.decide_role_request(uuid, text, text, public.membership_role) from public, anon;
revoke execute on function public.save_club_application(uuid, jsonb) from public, anon;
revoke execute on function public.submit_club_application(uuid, boolean) from public, anon;
revoke execute on function public.withdraw_club_application(uuid) from public, anon;
revoke execute on function public.start_club_application_review(uuid) from public, anon;
revoke execute on function public.decide_club_application(uuid, text, text) from public, anon;
revoke execute on function public.attach_application_document(text, uuid, text, text, text, integer) from public, anon;
revoke execute on function public.remove_application_document(uuid) from public, anon;
revoke execute on function public.admin_appoint_role(uuid, public.app_role, text, text) from public, anon;

grant execute on function public.lookup_student(text) to authenticated;
grant execute on function public.save_role_request(uuid, uuid, public.membership_role, text, text, text) to authenticated;
grant execute on function public.submit_role_request(uuid, boolean) to authenticated;
grant execute on function public.withdraw_role_request(uuid) to authenticated;
grant execute on function public.start_role_request_review(uuid) to authenticated;
grant execute on function public.decide_role_request(uuid, text, text, public.membership_role) to authenticated;
grant execute on function public.save_club_application(uuid, jsonb) to authenticated;
grant execute on function public.submit_club_application(uuid, boolean) to authenticated;
grant execute on function public.withdraw_club_application(uuid) to authenticated;
grant execute on function public.start_club_application_review(uuid) to authenticated;
grant execute on function public.decide_club_application(uuid, text, text) to authenticated;
grant execute on function public.attach_application_document(text, uuid, text, text, text, integer) to authenticated;
grant execute on function public.remove_application_document(uuid) to authenticated;
grant execute on function public.admin_appoint_role(uuid, public.app_role, text, text) to authenticated;
