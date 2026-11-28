-- =====================================================================
-- CampusSync migration 20: data for the Excel reports
-- =====================================================================
-- Design: docs/EVENT_EXCEL_REPORTING_DESIGN.md (decision D7).
--
-- The browser builds the .xlsx; these functions decide WHAT it may
-- contain, from current committed rows, for the CALLER's role:
-- * event_report(event): the event's organizers, DSA, admins.
--   Organizers get On-Duty as status + counts only (no subjects/times);
--   DSA (OD reviewers) and admins get the class-level OD rows.
--   No e-mail addresses or phone numbers for anyone.
-- * admin_overview_report(from, to): admins only, across events,
--   with no student class details.
-- Each export is written to the audit log (who, which event, which role).
-- Depends on migrations 1–19.
-- =====================================================================

create or replace function public.event_report(p_event_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  e public.events;
  role text;
  od_detail boolean;
  b public.event_budgets;
begin
  select * into e from public.events where id = p_event_id;
  if not found then raise exception 'Event not found' using errcode = 'P0002'; end if;
  role := case when public.has_role('admin') then 'admin'
               when public.has_role('dsa') then 'dsa'
               when public.manages_event(e.id) then 'organizer' end;
  if role is null then
    raise exception 'Only this event''s organizers, the DSA or admins can download its report.' using errcode = '42501';
  end if;
  od_detail := role = 'admin' or public.can_review_od();
  select * into b from public.event_budgets where event_id = e.id;

  perform public.write_audit('report.event_export', 'event', e.id, jsonb_build_object('role', role));

  return jsonb_build_object(
    'meta', jsonb_build_object('generated_at', now(), 'role', role, 'od_detail', od_detail),
    'summary', (select jsonb_build_object(
        'event_id', e.id, 'title', e.title, 'club', c.name, 'category', cat.name, 'event_type', e.event_type, 'scope', e.scope,
        'starts_at', e.starts_at, 'ends_at', e.ends_at, 'venue', v.name, 'status', e.status, 'od_eligible', e.od_eligible,
        'capacity', e.capacity, 'reviewed_by', rv.full_name, 'reviewed_at', e.reviewed_at, 'published_at', e.published_at,
        'organizers', (select string_agg(p.full_name || ' (' || m.membership_role || ')', ', ' order by p.full_name)
                       from public.club_members m join public.profiles p on p.id = m.user_id
                       where m.club_id = e.club_id and m.membership_status = 'active' and m.membership_role in ('lead', 'coordinator')),
        'registered', (select count(*) from public.event_registrations r where r.event_id = e.id and r.status = 'registered'),
        'attended', (select count(*) from public.attendance_records a where a.event_id = e.id and a.verification_status = 'verified'),
        'volunteers_confirmed', (select count(*) from public.event_volunteers ev where ev.event_id = e.id and ev.status = 'completed'),
        'od_periods_approved', (select count(*) from public.od_request_items i join public.od_requests o on o.id = i.od_request_id
                                where o.event_id = e.id and i.decision = 'approved'),
        'budget_status', b.status, 'approved_university_amount', b.approved_university_amount)
      from public.clubs c
      join public.categories cat on cat.id = e.category_id
      left join public.venues v on v.id = e.venue_id
      left join public.profiles rv on rv.id = e.reviewed_by
      where c.id = e.club_id),
    'budget', case when b.event_id is null then null else jsonb_build_object(
        'status', b.status, 'revision_no', b.revision_no,
        'sponsorship_amount', b.sponsorship_amount, 'club_funds_available', b.club_funds_available,
        'university_amount_requested', b.university_amount_requested, 'approved_university_amount', b.approved_university_amount,
        'funding_source_note', b.funding_source_note, 'justification', b.budget_justification, 'finance_reference', b.finance_reference,
        'decision_note', b.decision_note,
        'items', (select coalesce(jsonb_agg(jsonb_build_object('category', i.category, 'description', i.description, 'quantity', i.quantity,
                    'unit_cost', i.unit_cost, 'line_total', i.line_total, 'approved_amount', i.approved_amount) order by i.sort_order), '[]'::jsonb)
                  from public.event_budget_items i where i.event_id = e.id and i.revision_no = b.revision_no)) end,
    'registrations', (select coalesce(jsonb_agg(jsonb_build_object(
        'registration_number', p.registration_number, 'name', p.full_name, 'department', d.code, 'year', p.academic_year,
        'status', r.status, 'registered_at', r.registered_at, 'cancelled_at', r.cancelled_at,
        'conflict_status', r.conflict_status, 'conflict_minutes', r.conflict_minutes) order by p.full_name), '[]'::jsonb)
      from public.event_registrations r join public.profiles p on p.id = r.student_id left join public.departments d on d.id = p.department_id
      where r.event_id = e.id),
    'attendance', (select coalesce(jsonb_agg(jsonb_build_object(
        'registration_number', p.registration_number, 'name', p.full_name,
        'checked_in_at', a.checked_in_at, 'method', a.method, 'checked_out_at', a.checked_out_at,
        'confirmed_until', a.participation_confirmed_until, 'verification_status', coalesce(a.verification_status, 'not attended'),
        'verified_minutes', (select round(extract(epoch from (upper(w) - lower(w))) / 60)::int from (select public._participation_window(e.id, r.student_id) w) x))
        order by p.full_name), '[]'::jsonb)
      from public.event_registrations r join public.profiles p on p.id = r.student_id
      left join public.attendance_records a on a.registration_id = r.id
      where r.event_id = e.id and r.status = 'registered'),
    'volunteers', (select coalesce(jsonb_agg(jsonb_build_object(
        'registration_number', p.registration_number, 'name', p.full_name, 'responsibility', v.responsibility,
        'duty_starts_at', v.duty_starts_at, 'duty_ends_at', v.duty_ends_at, 'status', v.status,
        'verified_starts_at', v.verified_starts_at, 'verified_ends_at', v.verified_ends_at, 'verified_by', vb.full_name)
        order by v.duty_starts_at, p.full_name), '[]'::jsonb)
      from public.event_volunteers v join public.profiles p on p.id = v.student_id left join public.profiles vb on vb.id = v.verified_by
      where v.event_id = e.id),
    'od', case when od_detail then
        (select coalesce(jsonb_agg(jsonb_build_object(
            'reference', o.reference, 'registration_number', p.registration_number, 'name', p.full_name, 'basis', coalesce(o.basis, 'participant'),
            'kind', o.kind, 'subject', i.subject_name, 'course_code', i.course_code, 'class_date', i.class_date,
            'class_starts_at', i.class_starts_at, 'class_ends_at', i.class_ends_at, 'overlap_minutes', i.overlap_minutes,
            'declaration', i.student_declaration, 'evidence', o.attendance_evidence, 'decision', coalesce(i.decision, o.status::text),
            'claim_status', o.status, 'reviewer', rv.full_name, 'remarks', coalesce(i.decision_note, o.review_note))
            order by p.full_name, i.class_starts_at), '[]'::jsonb)
         from public.od_requests o join public.profiles p on p.id = o.student_id
         left join public.od_request_items i on i.od_request_id = o.id
         left join public.profiles rv on rv.id = coalesce(i.decided_by, o.reviewed_by)
         where o.event_id = e.id)
      else
        (select coalesce(jsonb_agg(jsonb_build_object(
            'reference', o.reference, 'registration_number', p.registration_number, 'name', p.full_name, 'basis', coalesce(o.basis, 'participant'),
            'periods_claimed', (select count(*) from public.od_request_items i where i.od_request_id = o.id and i.student_declaration = 'missed'),
            'periods_approved', (select count(*) from public.od_request_items i where i.od_request_id = o.id and i.decision = 'approved'),
            'claim_status', o.status) order by p.full_name), '[]'::jsonb)
         from public.od_requests o join public.profiles p on p.id = o.student_id where o.event_id = e.id)
      end,
    'approvals', (select coalesce(jsonb_agg(jsonb_build_object('at', l.created_at, 'action', l.action, 'by', p.full_name,
                     'note', coalesce(l.metadata->>'note', l.metadata->>'remarks', l.metadata->>'reason'))
                     order by l.created_at), '[]'::jsonb)
      from public.audit_logs l left join public.profiles p on p.id = l.actor_id
      where (l.entity_type = 'event' and l.entity_id = e.id and l.action not like 'report.%')
         or (od_detail and l.entity_type = 'od_request' and l.entity_id in (select o.id from public.od_requests o where o.event_id = e.id))));
end;
$$;

create or replace function public.admin_overview_report(p_from date, p_to date)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  tz text := public._campus_tz();
begin
  if not public.has_role('admin') then
    raise exception 'Only administrators can download the overview report.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'Choose a date range of at most one year.' using errcode = '22023';
  end if;
  perform public.write_audit('report.admin_export', 'report', null, jsonb_build_object('from', p_from, 'to', p_to));
  return jsonb_build_object(
    'meta', jsonb_build_object('generated_at', now(), 'from', p_from, 'to', p_to),
    'events', (select coalesce(jsonb_agg(jsonb_build_object(
        'title', e.title, 'club', c.name, 'starts_at', e.starts_at, 'status', e.status, 'od_eligible', e.od_eligible,
        'registered', (select count(*) from public.event_registrations r where r.event_id = e.id and r.status = 'registered'),
        'attended', (select count(*) from public.attendance_records a where a.event_id = e.id and a.verification_status = 'verified'),
        'volunteers_confirmed', (select count(*) from public.event_volunteers v where v.event_id = e.id and v.status = 'completed'),
        'od_claims', (select count(*) from public.od_requests o where o.event_id = e.id and o.status <> 'withdrawn'),
        'od_periods_approved', (select count(*) from public.od_request_items i join public.od_requests o on o.id = i.od_request_id where o.event_id = e.id and i.decision = 'approved'),
        'od_periods_rejected', (select count(*) from public.od_request_items i join public.od_requests o on o.id = i.od_request_id where o.event_id = e.id and i.decision = 'rejected'),
        'budget_status', b.status, 'university_requested', b.university_amount_requested, 'university_approved', b.approved_university_amount)
        order by e.starts_at), '[]'::jsonb)
      from public.events e join public.clubs c on c.id = e.club_id left join public.event_budgets b on b.event_id = e.id
      where (e.starts_at at time zone tz)::date between p_from and p_to),
    'applications', (select coalesce(jsonb_agg(x order by x->>'submitted_at'), '[]'::jsonb) from (
        select jsonb_build_object('type', 'Role request', 'reference', r.reference, 'applicant', r.applicant_name, 'subject',
               r.requested_membership || ', ' || c.name, 'status', r.status, 'submitted_at', r.submitted_at, 'decided_at', r.reviewed_at) x
        from public.role_requests r join public.clubs c on c.id = r.club_id
        where r.submitted_at is not null and (r.submitted_at at time zone tz)::date between p_from and p_to
        union all
        select jsonb_build_object('type', 'New club', 'reference', a.reference, 'applicant', a.applicant_name, 'subject', a.proposed_name,
               'status', a.status, 'submitted_at', a.submitted_at, 'decided_at', a.reviewed_at)
        from public.club_applications a
        where a.submitted_at is not null and (a.submitted_at at time zone tz)::date between p_from and p_to) q));
end;
$$;

revoke execute on function public.event_report(uuid) from public, anon;
revoke execute on function public.admin_overview_report(date, date) from public, anon;
grant execute on function public.event_report(uuid) to authenticated;
grant execute on function public.admin_overview_report(date, date) to authenticated;
