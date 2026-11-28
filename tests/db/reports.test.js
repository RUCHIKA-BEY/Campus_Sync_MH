// Migration 20: report data. Feature 9 tests 17–18 (+16, 19).
// (web/src/lib/report.test.ts checks the generated .xlsx itself.)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, isolated, expectFail, one, makeUser, makeEvent, makeClubLead, refIds, asUser } from './harness.js';

let db, ids;
before(async () => { db = await freshDb(); ids = await refIds(db); });
after(async () => { await db?.close(); });

const H = 3600e3, D = 24 * H;
const istDate = new Date(Date.now() - 2 * D + 330 * 60e3).toISOString().slice(0, 10);
const isoDow = ((new Date(`${istDate}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
const at = t => `${istDate}T${t}:00+05:30`;
const as = (u, s, p) => asUser(db, u, async () => (await one(db, s, p)).r);

async function scenario() {
  const org = await makeUser(db, 'organizer'); await makeClubLead(db, org, ids.club);
  const dsa = await makeUser(db, 'dsa'), admin = await makeUser(db, 'admin');
  const venue = (await one(db, `insert into public.venues (name, capacity) values ('Report Hall', 300) returning id`)).id;
  const ev = await makeEvent(db, ids, org, {
    venue_id: venue, starts_at: at('11:00'), ends_at: at('14:00'), capacity: 100, od_eligible: true,
    registration_opens_at: new Date(Date.parse(at('11:00')) - 5 * D).toISOString(), registration_closes_at: at('11:00'),
    status: 'published', submitted_at: new Date(Date.parse(at('11:00')) - 6 * D).toISOString(), reviewed_by: dsa,
    reviewed_at: new Date(Date.parse(at('11:00')) - 5 * D).toISOString(), published_at: new Date(Date.parse(at('11:00')) - 5 * D).toISOString(),
  });
  // Budget (approved snapshot written directly; the workflow itself is tested in event_budgets.test.js).
  await db.query(`insert into public.event_budgets (event_id, sponsorship_amount, club_funds_available, university_amount_requested, status, approved_university_amount)
                  values ($1, 15000, 5000, 22300, 'approved_reduced', 19300)`, [ev]);
  await db.query(`insert into public.event_budget_items (event_id, category, description, quantity, unit_cost, approved_amount) values
                  ($1, 'guest_speakers', '=HYPERLINK("http://evil")', 3, 6000, 15000), ($1, 'food_refreshments', 'Snacks', 75, 180, 13500)`, [ev]);
  // Two students: one attended and claimed OD, one registered only.
  const term = (await one(db, `select id from public.academic_terms where $1::date between starts_on and ends_on`, [istDate]))?.id
    ?? (await one(db, `insert into public.academic_terms (name, starts_on, ends_on) values ('Report term', $1, $1) returning id`, [istDate])).id;
  const s1 = await makeUser(db, 'student', { full_name: 'Aarav Mehta' }), s2 = await makeUser(db, 'student', { full_name: 'Diya Nair' });
  await db.query(`update public.profiles set phone_number = '+91 98765 43210' where id = $1`, [s1]);
  await db.query(`insert into public.timetable_slots (student_id, term_id, subject_name, course_code, day_of_week, start_time, end_time) values ($1,$2,'DBMS','CSE202',$3,'11:00','12:00')`, [s1, term, isoDow]);
  const regs = [];
  for (const s of [s1, s2]) regs.push((await one(db, `insert into public.event_registrations (event_id, student_id, conflict_status) values ($1,$2,'partial_conflict') returning id`, [ev, s])).id);
  await db.query(`insert into public.attendance_records (registration_id, event_id, student_id, method, recorded_by, checked_in_at, checked_out_at) values ($1,$2,$3,'manual',$4,$5,$6)`,
    [regs[0], ev, s1, org, at('10:58'), at('14:02')]);
  const opts = await as(s1, 'select public.od_claim_options($1) as r', [ev]);
  await as(s1, `select public.submit_od_claim($1, $2, 'Presented at the stall all afternoon.', true) as r`,
    [ev, JSON.stringify(opts.classes.map(c => ({ slot_id: c.slot_id, class_date: c.class_date, declaration: 'missed' })))]);
  return { org, dsa, admin, ev, s1, s2 };
}
const report = (u, ev) => as(u, 'select public.event_report($1) as r', [ev]);

test('17: the event report has the right rows and totals for the organizer; OD as counts only', async () => {
  await isolated(db, async () => {
    const x = await scenario();
    const r = await report(x.org, x.ev);
    assert.equal(r.meta.role, 'organizer');
    assert.equal(r.meta.od_detail, false);
    assert.equal(r.summary.title, 'Test Event Title');
    assert.equal(r.summary.venue, 'Report Hall');
    assert.deepEqual([Number(r.summary.registered), Number(r.summary.attended)], [2, 1]);
    assert.equal(r.budget.items.length, 2);
    assert.equal(r.budget.items.reduce((s, i) => s + Number(i.line_total), 0), 31500);
    assert.equal(Number(r.budget.approved_university_amount), 19300);
    assert.equal(r.registrations.length, 2);
    assert.deepEqual(r.attendance.map(a => [a.name, a.verification_status, a.verified_minutes]), [['Aarav Mehta', 'verified', 180], ['Diya Nair', 'not attended', null]]);
    assert.deepEqual(Object.keys(r.od[0]).sort(), ['basis', 'claim_status', 'name', 'periods_approved', 'periods_claimed', 'reference', 'registration_number']);
    assert.ok(!JSON.stringify(r).includes('DBMS'), 'organizers never see subjects');
  });
});

test('18: role permissions: other clubs and students refused; DSA and admins get class-level OD; no e-mail or phone anywhere', async () => {
  await isolated(db, async () => {
    const x = await scenario();
    const other = await makeUser(db, 'organizer'); await makeClubLead(db, other, ids.club2);
    await asUser(db, other, () => expectFail(db, 'select public.event_report($1)', [x.ev], 'Only this event'));
    await asUser(db, x.s1, () => expectFail(db, 'select public.event_report($1)', [x.ev], 'Only this event'));
    await asUser(db, null, () => expectFail(db, 'select public.event_report($1)', [x.ev], 'permission denied'));
    for (const u of [x.dsa, x.admin]) {
      const r = await report(u, x.ev);
      assert.equal(r.meta.od_detail, true);
      assert.deepEqual(r.od.map(o => [o.subject, o.course_code, o.decision]), [['DBMS', 'CSE202', 'pending']]);
      const text = JSON.stringify(r);
      assert.ok(!text.includes('@test.campussync.dev'), 'no e-mail addresses');
      assert.ok(!text.includes('98765'), 'no phone numbers');
    }
  });
});

test('19: every download is audited; the admin overview is admin-only and has no class details', async () => {
  await isolated(db, async () => {
    const x = await scenario();
    await report(x.org, x.ev);
    const log = await one(db, `select actor_id, metadata from public.audit_logs where action = 'report.event_export' and entity_id = $1`, [x.ev]);
    assert.deepEqual([log.actor_id, log.metadata.role], [x.org, 'organizer']);
    await asUser(db, x.dsa, () => expectFail(db, 'select public.admin_overview_report($1, $2)', ['2026-01-01', '2026-12-31'], 'Only administrators'));
    await asUser(db, x.admin, () => expectFail(db, 'select public.admin_overview_report($1, $2)', ['2025-01-01', '2026-12-31'], 'at most one year'));
    const from = new Date(Date.now() - 30 * D).toISOString().slice(0, 10), to = new Date(Date.now() + 30 * D).toISOString().slice(0, 10);
    const r = await as(x.admin, 'select public.admin_overview_report($1, $2) as r', [from, to]);
    const row = r.events.find(e => e.title === 'Test Event Title');
    assert.deepEqual([Number(row.registered), Number(row.attended), Number(row.od_claims)], [2, 1, 1]);
    assert.ok(!JSON.stringify(r).includes('DBMS'));
    assert.equal((await one(db, `select count(*)::int n from public.audit_logs where action = 'report.admin_export'`)).n, 1);
  });
});
