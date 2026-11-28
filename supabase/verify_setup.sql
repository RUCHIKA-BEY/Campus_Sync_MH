-- =====================================================================
-- CampusSync — setup checklist. Read-only: changes nothing.
-- Paste into Supabase → SQL Editor → Run. Every row should say ✅.
--
-- Rows marked [m7] need migration 20261124000100 (explicit grants);
-- rows marked [m8] need 20261124000200 (event lifecycle, Stage 5);
-- rows marked [m9] need 20261124000300 (registration & conflicts, Stage 6);
-- rows marked [m10] need 20261124000400 (OD & attendance, Stage 7);
-- rows marked [m11] need 20261124000500 (dashboards & recommendations, Stage 8);
-- rows marked [m12] need 20261125000100 (DSA events, venue requests, event media);
-- rows marked [m13] need 20261126000100 (lunch entries are not class clashes).
-- rows marked [m14] need 20261128000100 (timetable check for sample events).
-- rows marked [m15] need 20261201000100 (role requests, club applications, documents).
-- rows marked [m16] need 20261201000200 (event budgets).
-- rows marked [m17] need 20261201000300 (event volunteers).
-- rows marked [m18] need 20261201000400 (check-out, verified participation).
-- rows marked [m19] need 20261201000500 (class-specific On-Duty).
-- rows marked [m20] need 20261201000600 (Excel report data).
-- The last two rows read the Supabase CLI's migration history table
-- (supabase_migrations.schema_migrations); before you run
-- `supabase migration repair` they show "no history table yet".
-- =====================================================================
with history as (
  select case
           when to_regclass('supabase_migrations.schema_migrations') is null then null
           -- query_to_xml runs the query dynamically, so this file still
           -- works on a project where the history table doesn't exist yet.
           else (xpath('/row/n/text()', query_to_xml(
                  'select count(*) as n from supabase_migrations.schema_migrations', false, true, '')))[1]::text
         end as applied_count,
         case
           when to_regclass('supabase_migrations.schema_migrations') is null then null
           else (xpath('/row/v/text()', query_to_xml(
                  'select max(version) as v from supabase_migrations.schema_migrations', false, true, '')))[1]::text
         end as latest_version
),
checks(check_name, expected, actual, passed) as (
  values
  ('btree_gist extension installed', '1',
     (select count(*)::text from pg_extension where extname = 'btree_gist'), null::boolean),
  ('public tables', '31',
     (select count(*)::text from pg_tables where schemaname = 'public'), null),
  ('tables WITHOUT row level security', '0',
     (select count(*)::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity), null),
  ('tables with NO policy', '0',
     (select count(*)::text from pg_tables t where t.schemaname = 'public'
        and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.tablename)), null),
  ('RLS policies', '85',
     (select count(*)::text from pg_policies where schemaname = 'public'), null),
  ('signup trigger on auth.users', '1',
     (select count(*)::text from pg_trigger where tgname = 'on_auth_user_created' and not tgisinternal), null),
  ('email-sync trigger on auth.users', '1',
     (select count(*)::text from pg_trigger where tgname = 'on_auth_user_email_changed' and not tgisinternal), null),
  ('venue double-booking constraint', '1',
     (select count(*)::text from pg_constraint where conname = 'events_no_venue_double_booking'), null),
  ('SECURITY DEFINER functions without pinned search_path', '0',
     (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosecdef
        and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')), null),
  ('browser role can UPDATE profiles.role', 'false',
     (select has_column_privilege('authenticated', 'public.profiles', 'role', 'UPDATE')::text), null),
  ('browser role can UPDATE events.status', 'false',
     (select has_column_privilege('authenticated', 'public.events', 'status', 'UPDATE')::text), null),
  ('[m7] visitors can read categories', 'true',
     (select has_table_privilege('anon', 'public.categories', 'SELECT')::text), null),
  ('[m7] visitors can read profiles', 'false',
     (select has_table_privilege('anon', 'public.profiles', 'SELECT')::text), null),
  ('[m7] logged-in users can read their registrations', 'true',
     (select has_table_privilege('authenticated', 'public.event_registrations', 'SELECT')::text), null),
  ('[m7] logged-in users can INSERT registrations directly', 'false',
     (select has_table_privilege('authenticated', 'public.event_registrations', 'INSERT')::text), null),
  ('[m7] tables the server role cannot read', '0',
     (select count(*)::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and not has_table_privilege('service_role', c.oid, 'SELECT')), null),
  ('[m8] event status-transition trigger', '1',
     (select count(*)::text from pg_trigger where tgname = 'events_enforce_transition' and not tgisinternal), null),
  ('[m8] lifecycle functions callable by logged-in users', '7',
     (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname in ('submit_event','reopen_event','start_event_review','review_event','publish_event','complete_event','cancel_event')
        and has_function_privilege('authenticated', p.oid, 'EXECUTE')), null),
  ('[m8] internal helpers callable by logged-in users', '0',
     (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname like '\_%'
        and has_function_privilege('authenticated', p.oid, 'EXECUTE')), null),
  ('[m9] registration & scheduling functions for logged-in users', '5',
     (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname in ('check_timetable_conflict','register_for_event','cancel_registration','event_scheduling_warnings','get_event_registrants')
        and has_function_privilege('authenticated', p.oid, 'EXECUTE')), null),
  ('[m9] visitors can read seat counts (numbers only)', 'true',
     (select coalesce(bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')), false)::text
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'get_event_seats'), null),
  ('[m10] OD & attendance functions for logged-in users', '12',
     (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname in ('request_od','withdraw_od','decide_od','get_od_queue','my_od_requests','open_attendance_session',
                          'close_attendance_session','check_in','mark_attendance_manual','revoke_attendance','get_event_attendance','my_attendance')
        and has_function_privilege('authenticated', p.oid, 'EXECUTE')), null),
  ('[m10] visitors can call check_in (must be false)', 'false',
     (select coalesce(bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')), false)::text
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'check_in'), null),
  ('[m11] dashboard & recommendation functions for logged-in users', '5',
     (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname in ('student_dashboard','organizer_dashboard','dsa_dashboard','admin_dashboard','get_recommendations')
        and has_function_privilege('authenticated', p.oid, 'EXECUTE')), null),
  ('[m11] visitors can call admin_dashboard (must be false)', 'false',
     (select coalesce(bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')), false)::text
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'admin_dashboard'), null),
  ('[m12] events have banner and venue-request columns', '4',
     (select count(*)::text from information_schema.columns where table_schema = 'public' and table_name = 'events'
      and column_name in ('banner_url','requested_venue_name','requested_venue_building','requested_venue_capacity')), null),
  ('[m12] Office of the DSA host club', '1', (select count(*)::text from public.clubs where is_dsa_office), null),
  ('[m12] DSA head e-mail configured', 'yes',
     (select case when count(*) = 1 then 'yes' else 'no' end from public.platform_settings where key = 'dsa_head_email'), null),
  ('[m12] public event-media bucket (2 MB, images only)', 'true / 2097152',
     (select public::text || ' / ' || file_size_limit::text from storage.buckets where id = 'event-media'), null),
  ('[m12] DSA-head functions for logged-in users', '2',
     (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname in ('is_dsa_head','can_review_event')
        and has_function_privilege('authenticated', p.oid, 'EXECUTE')), null),
  ('[m13] lunch helper exists and is private', 'yes / no',
     (select case when count(*) = 1 then 'yes' else 'no' end
             || ' / ' || case when bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) then 'yes' else 'no' end
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = '_is_lunch'), null),
  ('[m14] window check: logged-in yes / visitors no', 'yes / no',
     (select case when bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) then 'yes' else 'no' end
             || ' / ' || case when bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')) then 'yes' else 'no' end
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'check_timetable_window'), null),
  ('[m15] application tables (role requests, club applications, members, documents)', '4',
     (select count(*)::text from pg_tables where schemaname = 'public'
        and tablename in ('role_requests', 'club_applications', 'club_application_members', 'application_documents')), null),
  ('[m15] application documents bucket is private', 'private',
     coalesce((select case when public then 'PUBLIC' else 'private' end from storage.buckets where id = 'application-docs'), 'missing'), null),
  ('[m15] decide_role_request: logged-in yes / visitors no', 'yes / no',
     (select case when bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) then 'yes' else 'no' end
             || ' / ' || case when bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')) then 'yes' else 'no' end
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'decide_role_request'), null),
  ('[m16] budget tables (budgets, items, revisions, snapshots)', '4',
     (select count(*)::text from pg_tables where schemaname = 'public'
        and tablename in ('event_budgets', 'event_budget_items', 'event_budget_revisions', 'event_budget_snapshots')), null),
  ('[m16] decide_event_budget: logged-in yes / visitors no', 'yes / no',
     (select case when bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) then 'yes' else 'no' end
             || ' / ' || case when bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')) then 'yes' else 'no' end
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'decide_event_budget'), null),
  ('[m17] volunteers table', '1', (select count(*)::text from pg_tables where schemaname = 'public' and tablename = 'event_volunteers'), null),
  ('[m17] invite_volunteer: logged-in yes / visitors no', 'yes / no',
     (select case when bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) then 'yes' else 'no' end
             || ' / ' || case when bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')) then 'yes' else 'no' end
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'invite_volunteer'), null),
  ('[m18] attendance has check-out columns', '2',
     (select count(*)::text from information_schema.columns where table_schema = 'public' and table_name = 'attendance_records'
        and column_name in ('checked_out_at', 'participation_confirmed_until')), null),
  ('[m18] check_out: logged-in yes / visitors no', 'yes / no',
     (select case when bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) then 'yes' else 'no' end
             || ' / ' || case when bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')) then 'yes' else 'no' end
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'check_out'), null),
  ('[m19] per-class OD items table', '1', (select count(*)::text from pg_tables where schemaname = 'public' and tablename = 'od_request_items'), null),
  ('[m19] submit_od_claim: logged-in yes / visitors no', 'yes / no',
     (select case when bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) then 'yes' else 'no' end
             || ' / ' || case when bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')) then 'yes' else 'no' end
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'submit_od_claim'), null),
  ('[m20] event_report: logged-in yes / visitors no', 'yes / no',
     (select case when bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) then 'yes' else 'no' end
             || ' / ' || case when bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')) then 'yes' else 'no' end
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'event_report'), null),
  ('categories (migration data)', '8',  (select count(*)::text from public.categories), null),
  ('platform settings (migration data)', '13', (select count(*)::text from public.platform_settings), null),
  ('departments (seed, at least 1)', '≥ 1', (select count(*)::text from public.departments),
     (select count(*) > 0 from public.departments)),
  ('venues (seed, at least 1)', '≥ 1', (select count(*)::text from public.venues),
     (select count(*) > 0 from public.venues)),
  ('clubs (seed, at least 1)', '≥ 1', (select count(*)::text from public.clubs),
     (select count(*) > 0 from public.clubs)),
  ('academic terms (seed, at least 1)', '≥ 1', (select count(*)::text from public.academic_terms),
     (select count(*) > 0 from public.academic_terms)),
  ('migration history: versions recorded', '20',
     coalesce((select applied_count from history), 'no history table yet'), null),
  ('migration history: latest version', '20261201000600',
     coalesce((select latest_version from history), 'no history table yet'), null)
)
select case when coalesce(passed, expected = actual) then '✅' else '❌' end as ok,
       check_name, expected, actual
from checks;
