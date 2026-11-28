-- =====================================================================
-- CampusSync migration 16: event budgets (Budget & Resources)
-- =====================================================================
-- Design: docs/EVENT_BUDGET_AND_VOLUNTEER_DESIGN.md, part 1 (decision D2).
--
-- * A proposal can carry a budget: itemized expenses (the DATABASE
--   computes every line total), sponsorship, club funds, and the amount
--   asked from the university.
-- * Budget figures live in their own tables, NOT on public.events,
--   because published events are readable by everyone and budgets are
--   not public. Readable by the event's managers, DSA and admins.
-- * The DSA decides the budget (as asked, or reduced per item) before
--   approving the event; approving without a budget decision is refused.
--   Above platform_settings.budget_dsa_limit_inr the budget waits for a
--   finance sign-off that an admin records (no new role).
-- * On approval an immutable snapshot is stored. Afterwards the budget
--   is frozen: changes go through a revision that the DSA must approve;
--   until then the previous approved figures stay in force.
-- Depends on migrations 1–15.
-- =====================================================================

create type public.budget_category as enum (
  'venue_equipment', 'food_refreshments', 'printing_publicity', 'materials_supplies',
  'prizes_certificates', 'guest_speakers', 'miscellaneous'
);

-- One row per event that has (or had) a budget.
create table public.event_budgets (
  event_id                    uuid primary key references public.events (id) on delete cascade,
  revision_no                 integer not null default 0 check (revision_no >= 0),   -- the revision in force
  sponsorship_amount          numeric(14,2) not null default 0 check (sponsorship_amount >= 0),
  club_funds_available        numeric(14,2) not null default 0 check (club_funds_available >= 0),
  university_amount_requested numeric(14,2) not null default 0 check (university_amount_requested >= 0),
  funding_source_note         text check (length(funding_source_note) <= 500),
  budget_justification        text check (length(budget_justification) <= 3000),
  additional_resources        text check (length(additional_resources) <= 1000),
  status                      text not null default 'draft' check (status in
                                ('draft', 'not_required', 'proposed', 'approved', 'approved_reduced', 'awaiting_finance', 'rejected')),
  approved_university_amount  numeric(14,2) check (approved_university_amount >= 0),
  decided_by                  uuid references public.profiles (id) on delete set null,
  decided_at                  timestamptz,
  decision_note               text,
  finance_reference           text,
  finance_decided_by          uuid references public.profiles (id) on delete set null,
  finance_decided_at          timestamptz,
  updated_at                  timestamptz not null default now()
);

create table public.event_budget_items (
  id              uuid primary key default gen_random_uuid(),
  event_id        uuid not null references public.event_budgets (event_id) on delete cascade,
  revision_no     integer not null default 0 check (revision_no >= 0),
  category        public.budget_category not null,
  description     text not null check (length(trim(description)) between 2 and 200),
  quantity        numeric(10,2) not null check (quantity > 0),
  unit_cost       numeric(12,2) not null check (unit_cost >= 0),
  -- Computed by the database; a value sent by a browser is never used.
  line_total      numeric(14,2) generated always as (round(quantity * unit_cost, 2)) stored,
  approved_amount numeric(14,2) check (approved_amount >= 0),
  sort_order      smallint not null default 0,
  constraint event_budget_items_approved_within check (approved_amount is null or approved_amount <= round(quantity * unit_cost, 2))
);
create index event_budget_items_event_idx on public.event_budget_items (event_id, revision_no, sort_order);

-- Requests to change an APPROVED budget.
create table public.event_budget_revisions (
  id                          uuid primary key default gen_random_uuid(),
  event_id                    uuid not null references public.event_budgets (event_id) on delete cascade,
  revision_no                 integer not null check (revision_no > 0),
  reason                      text not null check (length(trim(reason)) >= 20),
  university_amount_requested numeric(14,2) not null check (university_amount_requested >= 0),
  status                      text not null default 'submitted' check (status in ('submitted', 'approved', 'rejected', 'withdrawn')),
  requested_by                uuid not null references public.profiles (id) on delete restrict,
  requested_at                timestamptz not null default now(),
  decided_by                  uuid references public.profiles (id) on delete set null,
  decided_at                  timestamptz,
  remarks                     text,
  unique (event_id, revision_no)
);
create unique index event_budget_revisions_one_open on public.event_budget_revisions (event_id) where status = 'submitted';

-- Permanent record of each decision (insert-only).
create table public.event_budget_snapshots (
  id                         uuid primary key default gen_random_uuid(),
  event_id                   uuid not null references public.events (id) on delete cascade,
  revision_no                integer not null,
  status                     text not null,
  items                      jsonb not null,
  totals                     jsonb not null,
  approved_university_amount numeric(14,2),
  decided_by                 uuid references public.profiles (id) on delete set null,
  decision_note              text,
  finance_reference          text,
  created_at                 timestamptz not null default now()
);
create index event_budget_snapshots_event_idx on public.event_budget_snapshots (event_id, created_at);

create or replace function public.prevent_snapshot_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Budget snapshots are permanent records and cannot be changed.' using errcode = '42501';
end;
$$;
create trigger event_budget_snapshots_immutable before update or delete on public.event_budget_snapshots
  for each row execute function public.prevent_snapshot_change();
create trigger event_budgets_updated_at before update on public.event_budgets
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- RLS: managers of the event, DSA, admins. All writes via functions.
-- ---------------------------------------------------------------------
create or replace function public.can_see_event_budget(p_event_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select public.has_role('dsa', 'admin') or public.manages_event(p_event_id)
$$;

alter table public.event_budgets          enable row level security;
alter table public.event_budget_items     enable row level security;
alter table public.event_budget_revisions enable row level security;
alter table public.event_budget_snapshots enable row level security;
create policy "event_budgets: managers, DSA, admin" on public.event_budgets
  for select to authenticated using (public.can_see_event_budget(event_id));
create policy "event_budget_items: managers, DSA, admin" on public.event_budget_items
  for select to authenticated using (public.can_see_event_budget(event_id));
create policy "event_budget_revisions: managers, DSA, admin" on public.event_budget_revisions
  for select to authenticated using (public.can_see_event_budget(event_id));
create policy "event_budget_snapshots: managers, DSA, admin" on public.event_budget_snapshots
  for select to authenticated using (public.can_see_event_budget(event_id));
grant select on public.event_budgets, public.event_budget_items, public.event_budget_revisions, public.event_budget_snapshots to authenticated;
grant select, insert, update, delete on public.event_budgets, public.event_budget_items, public.event_budget_revisions, public.event_budget_snapshots to service_role;

insert into public.platform_settings (key, value, description) values
  ('budget_dsa_limit_inr', '50000', 'Largest university contribution (INR) the DSA can approve alone; above it an admin records the finance office''s sign-off.')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- Totals (one place, used by every function and the reports)
-- ---------------------------------------------------------------------
create or replace function public._budget_totals(p_event_id uuid, p_revision integer)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'estimated_total', coalesce(sum(i.line_total), 0),
    'approved_total', coalesce(sum(coalesce(i.approved_amount, i.line_total)) filter (where b.status <> 'proposed'), null),
    'external_funding', b.sponsorship_amount + b.club_funds_available,
    'gap', greatest(coalesce(sum(i.line_total), 0) - b.sponsorship_amount - b.club_funds_available, 0),
    'requested', b.university_amount_requested,
    'item_count', count(i.id))
  from public.event_budgets b
  left join public.event_budget_items i on i.event_id = b.event_id and i.revision_no = p_revision
  where b.event_id = p_event_id
  group by b.event_id, b.sponsorship_amount, b.club_funds_available, b.university_amount_requested, b.status
$$;

create or replace function public.event_budget_summary(p_event_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare b public.event_budgets;
begin
  if not public.can_see_event_budget(p_event_id) then
    raise exception 'You can''t see this event''s budget.' using errcode = '42501';
  end if;
  select * into b from public.event_budgets where event_id = p_event_id;
  if not found then return null; end if;
  return public._budget_totals(p_event_id, b.revision_no)
    || jsonb_build_object('status', b.status, 'revision_no', b.revision_no,
                          'approved_university_amount', b.approved_university_amount,
                          'dsa_limit', coalesce((select (value #>> '{}')::numeric from public.platform_settings where key = 'budget_dsa_limit_inr'), 50000));
end;
$$;

-- Replace the items of revision p_revision from a jsonb array.
create or replace function public._write_budget_items(p_event_id uuid, p_revision integer, p_items jsonb)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare it jsonb; n int := 0;
begin
  if jsonb_typeof(coalesce(p_items, '[]'::jsonb)) <> 'array' then
    raise exception 'Items must be a list.' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p_items, '[]'::jsonb)) > 60 then
    raise exception 'At most 60 budget items.' using errcode = 'P0001';
  end if;
  delete from public.event_budget_items where event_id = p_event_id and revision_no = p_revision;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    n := n + 1;
    insert into public.event_budget_items (event_id, revision_no, category, description, quantity, unit_cost, sort_order)
    values (p_event_id, p_revision, (it->>'category')::public.budget_category, trim(coalesce(it->>'description', '')),
            (it->>'quantity')::numeric, (it->>'unit_cost')::numeric, n);
  end loop;
exception when invalid_text_representation then
  raise exception 'Every item needs a category, a description, a quantity and a unit cost.' using errcode = '22023';
end;
$$;

-- ---------------------------------------------------------------------
-- Organizer: edit the budget while the proposal is editable
-- ---------------------------------------------------------------------
-- p_funding keys: sponsorship_amount, club_funds_available, university_amount_requested,
--                 funding_source_note, budget_justification, additional_resources
create or replace function public.save_event_budget(p_event_id uuid, p_items jsonb, p_funding jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  e public.events := public._lock_event(p_event_id);
  f jsonb := coalesce(p_funding, '{}'::jsonb);
begin
  if not public.is_club_manager(e.club_id) then
    raise exception 'Only organizers who manage this club can edit its budget.' using errcode = '42501';
  end if;
  if e.status not in ('draft', 'changes_requested') then
    raise exception 'The budget can only be edited while the proposal is a draft or needs changes. After approval, request a budget revision.' using errcode = 'P0001';
  end if;
  insert into public.event_budgets (event_id) values (e.id) on conflict (event_id) do nothing;
  update public.event_budgets set
    sponsorship_amount = coalesce(nullif(f->>'sponsorship_amount', '')::numeric, 0),
    club_funds_available = coalesce(nullif(f->>'club_funds_available', '')::numeric, 0),
    university_amount_requested = coalesce(nullif(f->>'university_amount_requested', '')::numeric, 0),
    funding_source_note = nullif(trim(coalesce(f->>'funding_source_note', '')), ''),
    budget_justification = nullif(trim(coalesce(f->>'budget_justification', '')), ''),
    additional_resources = nullif(trim(coalesce(f->>'additional_resources', '')), ''),
    status = 'draft', approved_university_amount = null, decided_by = null, decided_at = null, decision_note = null
  where event_id = e.id;
  perform public._write_budget_items(e.id, 0, p_items);
  return public._budget_totals(e.id, 0);
end;
$$;

-- ---------------------------------------------------------------------
-- DSA: decide the budget (before approving the event, or a revision)
-- ---------------------------------------------------------------------
-- p_amounts: {"<item id>": approved amount, ...}; items not listed are
-- approved as asked. Reductions need a note of 10+ characters.
create or replace function public._apply_budget_decision(p_event_id uuid, p_revision integer, p_requested numeric, p_amounts jsonb, p_note text)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  b public.event_budgets;
  reduced boolean;
  approved_total numeric;
  approved_univ numeric;
  lim numeric := coalesce((select (value #>> '{}')::numeric from public.platform_settings where key = 'budget_dsa_limit_inr'), 50000);
  st text;
begin
  select * into b from public.event_budgets where event_id = p_event_id for update;
  update public.event_budget_items i
     set approved_amount = coalesce((coalesce(p_amounts, '{}'::jsonb) ->> i.id::text)::numeric, i.line_total)
   where i.event_id = p_event_id and i.revision_no = p_revision;
  select bool_or(approved_amount < line_total), coalesce(sum(approved_amount), 0)
    into reduced, approved_total
    from public.event_budget_items where event_id = p_event_id and revision_no = p_revision;
  if coalesce(reduced, false) and length(trim(coalesce(p_note, ''))) < 10 then
    raise exception 'Explain the reduction in at least 10 characters.' using errcode = 'P0001';
  end if;
  -- The university pays what the approved cost leaves after external funding, never more than was asked.
  approved_univ := least(greatest(approved_total - b.sponsorship_amount - b.club_funds_available, 0), p_requested);
  st := case when approved_univ > lim then 'awaiting_finance'
             when coalesce(reduced, false) or approved_univ < p_requested then 'approved_reduced'
             else 'approved' end;
  update public.event_budgets
     set status = st, approved_university_amount = approved_univ, decided_by = auth.uid(), decided_at = now(),
         decision_note = nullif(trim(coalesce(p_note, '')), ''), finance_reference = null, finance_decided_by = null, finance_decided_at = null
   where event_id = p_event_id;
  return st;
end;
$$;

create or replace function public.decide_event_budget(p_event_id uuid, p_amounts jsonb default null, p_note text default null)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  e public.events := public._lock_event(p_event_id);
  b public.event_budgets;
  st text;
begin
  if not public._can_review(e) then
    raise exception 'Only a DSA reviewer who may review this proposal can decide its budget.' using errcode = '42501';
  end if;
  if e.status not in ('submitted', 'under_review') then
    raise exception 'The budget is decided while the proposal is waiting for review (it is %).', e.status using errcode = 'P0001';
  end if;
  select * into b from public.event_budgets where event_id = e.id;
  if not found or b.status in ('draft', 'not_required') then
    raise exception 'This proposal has no budget to decide.' using errcode = 'P0001';
  end if;
  st := public._apply_budget_decision(e.id, b.revision_no, b.university_amount_requested, p_amounts, p_note);
  perform public.write_audit('budget.decide', 'event', e.id, jsonb_build_object('status', st, 'note', p_note));
  return public.event_budget_summary(e.id);
end;
$$;

create or replace function public._budget_snapshot(p_event_id uuid)
returns void
language sql security definer
set search_path = ''
as $$
  insert into public.event_budget_snapshots (event_id, revision_no, status, items, totals, approved_university_amount, decided_by, decision_note, finance_reference)
  select b.event_id, b.revision_no, b.status,
         coalesce((select jsonb_agg(jsonb_build_object('category', i.category, 'description', i.description, 'quantity', i.quantity,
                                                       'unit_cost', i.unit_cost, 'line_total', i.line_total, 'approved_amount', i.approved_amount)
                                    order by i.sort_order)
                   from public.event_budget_items i where i.event_id = b.event_id and i.revision_no = b.revision_no), '[]'::jsonb),
         public._budget_totals(b.event_id, b.revision_no), b.approved_university_amount, b.decided_by, b.decision_note, b.finance_reference
  from public.event_budgets b where b.event_id = p_event_id
$$;

-- The proposal lifecycle drives the budget (no change to submit_event /
-- review_event themselves).
create or replace function public._event_budget_lifecycle()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  b public.event_budgets;
  t jsonb;
begin
  if new.status is not distinct from old.status then return new; end if;
  select * into b from public.event_budgets where event_id = new.id for update;
  if not found then return new; end if;

  if new.status = 'submitted' then
    t := public._budget_totals(new.id, b.revision_no);
    if b.university_amount_requested > 0 then
      if (t->>'item_count')::int = 0 then
        raise exception 'Add the itemized expenses for the amount you are requesting.' using errcode = 'P0001';
      end if;
      if length(trim(coalesce(b.budget_justification, ''))) < 30 then
        raise exception 'Justify the budget in at least 30 characters.' using errcode = 'P0001';
      end if;
      if b.university_amount_requested > (t->>'gap')::numeric then
        raise exception 'You are asking the university for % but the cost after sponsorship and club funds is only %.',
          b.university_amount_requested, (t->>'gap')::numeric using errcode = 'P0001';
      end if;
      update public.event_budgets set status = 'proposed' where event_id = new.id;
    else
      update public.event_budgets set status = 'not_required' where event_id = new.id;
    end if;
  elsif new.status = 'approved' then
    if b.status = 'proposed' then
      raise exception 'Decide the budget (approve as asked or with reductions) before approving the event.' using errcode = 'P0001';
    end if;
    if b.status <> 'not_required' then perform public._budget_snapshot(new.id); end if;
  elsif new.status = 'rejected' and b.status not in ('not_required', 'draft') then
    update public.event_budgets set status = 'rejected' where event_id = new.id;
    perform public._budget_snapshot(new.id);
  elsif new.status in ('changes_requested', 'draft') then
    update public.event_budgets set status = 'draft' where event_id = new.id;
  end if;
  return new;
end;
$$;
create trigger events_budget_lifecycle after update of status on public.events
  for each row execute function public._event_budget_lifecycle();

-- ---------------------------------------------------------------------
-- Admin: finance office sign-off above the DSA limit
-- ---------------------------------------------------------------------
create or replace function public.admin_record_finance_signoff(p_event_id uuid, p_decision text, p_reference text, p_note text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  b public.event_budgets;
  ref text := trim(coalesce(p_reference, ''));
begin
  if not public.has_role('admin') then
    raise exception 'Only administrators record finance sign-offs.' using errcode = '42501';
  end if;
  select * into b from public.event_budgets where event_id = p_event_id for update;
  if not found or b.status <> 'awaiting_finance' then
    raise exception 'This budget is not waiting for a finance sign-off.' using errcode = 'P0001';
  end if;
  if length(ref) < 3 then
    raise exception 'Enter the finance office''s reference number.' using errcode = 'P0001';
  end if;
  if p_decision not in ('approve', 'reject') then
    raise exception 'Unknown decision "%".', p_decision using errcode = '22023';
  end if;
  if p_decision = 'reject' and length(trim(coalesce(p_note, ''))) < 10 then
    raise exception 'Give a reason of at least 10 characters.' using errcode = 'P0001';
  end if;
  update public.event_budgets
     set status = case p_decision when 'approve' then 'approved' else 'rejected' end,
         finance_reference = ref, finance_decided_by = auth.uid(), finance_decided_at = now(),
         decision_note = coalesce(nullif(trim(coalesce(p_note, '')), ''), decision_note)
   where event_id = p_event_id;
  perform public._budget_snapshot(p_event_id);
  perform public.write_audit('budget.finance_' || p_decision, 'event', p_event_id, jsonb_build_object('reference', ref, 'note', p_note));
end;
$$;

-- ---------------------------------------------------------------------
-- Revisions of an approved budget
-- ---------------------------------------------------------------------
create or replace function public.request_budget_revision(p_event_id uuid, p_reason text, p_items jsonb, p_university_amount numeric)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  e public.events := public._lock_event(p_event_id);
  b public.event_budgets;
  rev integer;
  t jsonb;
  new_id uuid;
begin
  if not public.is_club_manager(e.club_id) then
    raise exception 'Only organizers who manage this club can request a budget revision.' using errcode = '42501';
  end if;
  if e.status not in ('approved', 'published') then
    raise exception 'Revisions are for approved events; edit the proposal instead.' using errcode = 'P0001';
  end if;
  select * into b from public.event_budgets where event_id = e.id for update;
  if not found then
    insert into public.event_budgets (event_id, status) values (e.id, 'not_required') returning * into b;
  end if;
  if exists (select 1 from public.event_budget_revisions r where r.event_id = e.id and r.status = 'submitted') then
    raise exception 'A budget revision is already waiting for a decision.' using errcode = '23505';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 20 then
    raise exception 'Explain the revision in at least 20 characters.' using errcode = 'P0001';
  end if;
  rev := coalesce((select max(revision_no) from public.event_budget_revisions where event_id = e.id), b.revision_no) + 1;
  perform public._write_budget_items(e.id, rev, p_items);
  t := public._budget_totals(e.id, rev);
  if (t->>'item_count')::int = 0 then
    raise exception 'A revision needs its itemized expenses.' using errcode = 'P0001';
  end if;
  if coalesce(p_university_amount, 0) < 0 or coalesce(p_university_amount, 0) > (t->>'gap')::numeric then
    raise exception 'The amount asked from the university must be between 0 and the cost after sponsorship and club funds (%).', (t->>'gap')::numeric using errcode = 'P0001';
  end if;
  insert into public.event_budget_revisions (event_id, revision_no, reason, university_amount_requested, requested_by)
  values (e.id, rev, trim(p_reason), coalesce(p_university_amount, 0), auth.uid())
  returning id into new_id;
  perform public.write_audit('budget.revision_request', 'event', e.id, jsonb_build_object('revision_no', rev, 'requested', p_university_amount));
  perform public.notify(p.id, 'budget_revision', 'Budget revision requested',
    format('"%s" asks to revise its approved budget.', e.title), 'event', e.id, format('budget:%s:rev:%s', e.id, rev))
  from public.profiles p where p.role = 'dsa' and p.is_active and p.id <> auth.uid();
  return new_id;
end;
$$;

create or replace function public.decide_budget_revision(p_revision_id uuid, p_decision text, p_amounts jsonb default null, p_note text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  r public.event_budget_revisions;
  e public.events;
  old_b public.event_budgets;
  st text;
begin
  select * into r from public.event_budget_revisions where id = p_revision_id for update;
  if not found then raise exception 'Revision not found' using errcode = 'P0002'; end if;
  e := public._lock_event(r.event_id);
  if not public._can_review(e) then
    raise exception 'Only a DSA reviewer who may review this event can decide its budget.' using errcode = '42501';
  end if;
  if r.requested_by = auth.uid() then
    raise exception 'You cannot decide your own revision.' using errcode = '42501';
  end if;
  if r.status <> 'submitted' then
    raise exception 'This revision is already %.', r.status using errcode = 'P0001';
  end if;
  if p_decision = 'reject' then
    if length(trim(coalesce(p_note, ''))) < 10 then
      raise exception 'Give a reason of at least 10 characters.' using errcode = 'P0001';
    end if;
    update public.event_budget_revisions set status = 'rejected', decided_by = auth.uid(), decided_at = now(), remarks = trim(p_note) where id = r.id;
  elsif p_decision = 'approve' then
    select * into old_b from public.event_budgets where event_id = r.event_id for update;
    update public.event_budgets set revision_no = r.revision_no, university_amount_requested = r.university_amount_requested where event_id = r.event_id;
    st := public._apply_budget_decision(r.event_id, r.revision_no, r.university_amount_requested, p_amounts, p_note);
    update public.event_budget_revisions set status = 'approved', decided_by = auth.uid(), decided_at = now(), remarks = nullif(trim(coalesce(p_note, '')), '') where id = r.id;
    perform public._budget_snapshot(r.event_id);
  else
    raise exception 'Unknown decision "%".', p_decision using errcode = '22023';
  end if;
  perform public.write_audit('budget.revision_' || p_decision, 'event', r.event_id, jsonb_build_object('revision_no', r.revision_no, 'note', p_note, 'status', st));
  perform public._notify_event_team(e, 'budget_revision_' || p_decision,
    case p_decision when 'approve' then 'Budget revision approved' else 'Budget revision not approved' end,
    format('"%s": revision %s %s.', e.title, r.revision_no, case p_decision when 'approve' then 'approved' else 'rejected' end),
    format('budget:%s:rev:%s:%s', e.id, r.revision_no, p_decision));
end;
$$;

-- ---------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------
revoke execute on function public.prevent_snapshot_change() from public, anon, authenticated;
revoke execute on function public._budget_totals(uuid, integer) from public, anon, authenticated;
revoke execute on function public._write_budget_items(uuid, integer, jsonb) from public, anon, authenticated;
revoke execute on function public._apply_budget_decision(uuid, integer, numeric, jsonb, text) from public, anon, authenticated;
revoke execute on function public._budget_snapshot(uuid) from public, anon, authenticated;
revoke execute on function public._event_budget_lifecycle() from public, anon, authenticated;
-- can_see_event_budget is used inside RLS policies, so signed-in users run it.
revoke execute on function public.can_see_event_budget(uuid) from public, anon;
grant  execute on function public.can_see_event_budget(uuid) to authenticated;
revoke execute on function public.event_budget_summary(uuid) from public, anon;
revoke execute on function public.save_event_budget(uuid, jsonb, jsonb) from public, anon;
revoke execute on function public.decide_event_budget(uuid, jsonb, text) from public, anon;
revoke execute on function public.admin_record_finance_signoff(uuid, text, text, text) from public, anon;
revoke execute on function public.request_budget_revision(uuid, text, jsonb, numeric) from public, anon;
revoke execute on function public.decide_budget_revision(uuid, text, jsonb, text) from public, anon;
grant execute on function public.event_budget_summary(uuid) to authenticated;
grant execute on function public.save_event_budget(uuid, jsonb, jsonb) to authenticated;
grant execute on function public.decide_event_budget(uuid, jsonb, text) to authenticated;
grant execute on function public.admin_record_finance_signoff(uuid, text, text, text) to authenticated;
grant execute on function public.request_budget_revision(uuid, text, jsonb, numeric) to authenticated;
grant execute on function public.decide_budget_revision(uuid, text, jsonb, text) to authenticated;
