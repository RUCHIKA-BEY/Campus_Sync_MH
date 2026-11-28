// Migrations 18–19: check-out, verified participation and class-specific OD.
// Feature 9 tests 11–16 (+19). The worked example from the requirement:
//   09–10 Mathematics · 10–11 Data Structures · 11–12 DBMS · 12–13 Lunch · 13–14 Computer Networks
//   verified participation 11:00–14:00 → only DBMS and Computer Networks are offered.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, isolated, expectFail, one, makeUser, makeEvent, makeClubLead, refIds, asUser } from './harness.js';

let db, ids;
before(async () => { db = await freshDb(); ids = await refIds(db); });
after(async () => { await db?.close(); });

const H = 3600e3, D = 24 * H;
// Two days ago, in campus time (so the claim window of 7 days is open).
const istDate = new Date(Date.now() - 2 * D + 330 * 60e3).toISOString().slice(0, 10);
const isoDow = ((new Date(`${istDate}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
const at = t => `${istDate}T${t}:00+05:30`;
const as = (u, s, p) => asUser(db, u, async () => (await one(db, s, p)).r);
let venueNo = 0;

async function termId() {
  const t = await one(db, `select id from public.academic_terms where $1::date between starts_on and ends_on`, [istDate]);
  if (t) return t.id;
  return (await one(db, `insert into public.academic_terms (name, starts_on, ends_on) values ('OD claim test term', $1, $1) returning id`, [istDate])).id;
}
async function weekFor(student) {
  const term = await termId();
  for (const [subject, code, s, e] of [['Mathematics', 'MAT101', '09:00', '10:00'], ['Data Structures', 'CSE201', '10:00', '11:00'],
                                       ['DBMS', 'CSE202', '11:00', '12:00'], ['Lunch', null, '12:00', '13:00'], ['Computer Networks', 'CSE203', '13:00', '14:00']]) {
    await db.query(`insert into public.timetable_slots (student_id, term_id, subject_name, course_code, day_of_week, start_time, end_time) values ($1,$2,$3,$4,$5,$6,$7)`,
      [student, term, subject, code, isoDow, s, e]);
  }
}
async function ctx() {
  const org = await makeUser(db, 'organizer'); await makeClubLead(db, org, ids.club);
  const dsa = await makeUser(db, 'dsa');
  return { org, dsa };
}
/** A finished event on istDate (published), with its own venue. */
async function pastEvent(c, start = '11:00', end = '14:00', extra = {}) {
  venueNo += 1;
  const venue = (await one(db, `insert into public.venues (name, capacity) values ($1, 500) returning id`, [`OD Claim Venue ${venueNo}`])).id;
  return makeEvent(db, ids, c.org, {
    venue_id: venue, starts_at: at(start), ends_at: at(end), capacity: 100, od_eligible: true,
    registration_opens_at: new Date(Date.parse(at(start)) - 5 * D).toISOString(), registration_closes_at: at(start),
    status: 'published', submitted_at: new Date(Date.parse(at(start)) - 6 * D).toISOString(), reviewed_by: c.dsa,
    reviewed_at: new Date(Date.parse(at(start)) - 5 * D).toISOString(), published_at: new Date(Date.parse(at(start)) - 5 * D).toISOString(), ...extra,
  });
}
/** Registered + checked in at `inAt` (manual), as it would have happened on the day. */
async function attended(c, ev, s, inAt = '10:58') {
  const reg = (await one(db, `insert into public.event_registrations (event_id, student_id, conflict_status, conflict_minutes) values ($1,$2,'partial_conflict',120) returning id`, [ev, s])).id;
  await db.query(`insert into public.attendance_records (registration_id, event_id, student_id, method, recorded_by, checked_in_at) values ($1,$2,$3,'manual',$4,$5)`, [reg, ev, s, c.org, at(inAt)]);
  return reg;
}
const options = (s, ev) => as(s, 'select public.od_claim_options($1) as r', [ev]);
const items = (opts, decl = {}) => opts.classes.map(k => ({ slot_id: k.slot_id, class_date: k.class_date, declaration: decl[k.subject] ?? 'missed' }));
const submit = (s, ev, its, reason = 'Presented our project at the expo stall.') => as(s, 'select public.submit_od_claim($1, $2, $3, true) as r', [ev, JSON.stringify(its), reason]);

test('11: no claim before participation is verified (check-in alone is not enough); revoked attendance never counts', async () => {
  await isolated(db, async () => {
    const c = await ctx(), s = await makeUser(db); await weekFor(s);
    const ev = await pastEvent(c);
    const reg = await attended(c, ev, s);
    let o = await options(s, ev);
    assert.equal(o.can_claim, false);
    assert.match(o.reason, /check-out wasn’t recorded/);
    await asUser(db, s, () => expectFail(db, `select public.submit_od_claim($1, '[]', 'Presented our project.', true)`, [ev], 'check-out'));
    // A student can't confirm their own participation.
    await asUser(db, s, () => expectFail(db, `select public.confirm_participation($1, $2, $3)`, [ev, [reg], at('14:00')], "club’s organizers"));
    await as(c.org, `select public.confirm_participation($1, $2, $3) as r`, [ev, [reg], at('14:00')]);
    o = await options(s, ev);
    assert.equal(o.can_claim, true);
    await db.query(`update public.attendance_records set verification_status = 'revoked' where registration_id = $1`, [reg]);
    o = await options(s, ev);
    assert.equal(o.can_claim, false);
    assert.match(o.reason, /revoked/);
  });
});

test('12–13: the worked example: only DBMS and Computer Networks; attended classes are never claimed', async () => {
  await isolated(db, async () => {
    const c = await ctx(), s = await makeUser(db); await weekFor(s);
    const ev = await pastEvent(c);
    await attended(c, ev, s);
    await db.query(`update public.attendance_records set checked_out_at = $2 where event_id = $1`, [ev, at('14:04')]);
    const o = await options(s, ev);
    assert.deepEqual(o.classes.map(k => [k.subject, k.overlap_minutes]), [['DBMS', 60], ['Computer Networks', 60]]);
    assert.deepEqual(o.windows.map(w => [w.starts_at.slice(11, 16), w.ends_at.slice(11, 16)]), [[new Date(at('11:00')).toISOString().slice(11, 16), new Date(at('14:00')).toISOString().slice(11, 16)]]);
    // A class outside the verified window can't be smuggled in.
    const maths = (await one(db, `select id from public.timetable_slots where student_id = $1 and subject_name = 'Mathematics'`, [s])).id;
    await asUser(db, s, () => expectFail(db, `select public.submit_od_claim($1, $2, 'Presented our project at the stall.', true)`, [ev, JSON.stringify([{ slot_id: maths, class_date: istDate, declaration: 'missed' }])], 'inside your verified'));
    // All attended → nothing to claim.
    await asUser(db, s, () => expectFail(db, `select public.submit_od_claim($1, $2, 'Presented our project at the stall.', true)`, [ev, JSON.stringify(items(o, { DBMS: 'attended', 'Computer Networks': 'attended' }))], 'at least one class as missed'));
    const ref = await submit(s, ev, items(o, { 'Computer Networks': 'attended' }));
    assert.match(ref, /^CS-OD-\d{4}-\d{5}$/);
    const rows = (await db.query(`select subject_name, student_declaration, decision from public.od_request_items where student_id = $1 order by class_starts_at`, [s])).rows;
    assert.deepEqual(rows.map(r => [r.subject_name, r.student_declaration, r.decision]), [['DBMS', 'missed', 'pending'], ['Computer Networks', 'attended', 'not_claimed']]);
    const req = await one(db, `select kind, basis, attendance_evidence, verified_starts_at, verified_ends_at from public.od_requests where reference = $1`, [ref]);
    assert.deepEqual([req.kind, req.basis, req.attendance_evidence], ['class_specific', 'participant', 'student_declared']);
    // An attended class can never become a claim.
    await expectFail(db, `update public.od_request_items set decision = 'approved' where student_declaration = 'attended' and student_id = $1`, [s], 'od_request_items_attended_never_claimed');
  });
});

test('15: partial overlaps are listed with the real minutes; full overlaps with the full class', async () => {
  await isolated(db, async () => {
    const c = await ctx(), s = await makeUser(db); await weekFor(s);
    const ev = await pastEvent(c);
    const reg = await attended(c, ev, s, '11:20');
    await as(c.org, `select public.confirm_participation($1, $2, $3) as r`, [ev, [reg], at('13:30')]);
    const o = await options(s, ev);
    assert.deepEqual(o.classes.map(k => [k.subject, k.overlap_minutes, k.class_minutes]), [['DBMS', 40, 60], ['Computer Networks', 30, 60]]);
  });
});

test('14: the same class can\'t be claimed twice: second event, or attendee + volunteer; withdrawing releases it', async () => {
  await isolated(db, async () => {
    const c = await ctx(), s = await makeUser(db); await weekFor(s);
    const a = await pastEvent(c);
    await attended(c, a, s);
    await db.query(`update public.attendance_records set checked_out_at = $2 where event_id = $1`, [a, at('14:00')]);
    const oa = await options(s, a);
    const ref = await submit(s, a, items(oa));
    // Same event again.
    const again = await options(s, a);
    assert.equal(again.can_claim, false);
    assert.match(again.reason, new RegExp(ref));
    // A second event the same morning where the student volunteered (not OD-eligible: volunteers still qualify).
    const b = await pastEvent(c, '10:30', '12:00', { od_eligible: false });
    await db.query(`insert into public.event_volunteers (event_id, student_id, responsibility, duty_starts_at, duty_ends_at, status, invited_by, verified_starts_at, verified_ends_at, verified_by, verified_at)
                    values ($1,$2,'logistics',$3,$4,'completed',$5,$3,$4,$5,now())`, [b, s, at('10:30'), at('12:00'), c.org]);
    const ob = await options(s, b);
    assert.equal(ob.basis, 'volunteer');
    assert.deepEqual(ob.classes.map(k => [k.subject, k.already_claimed]), [['Data Structures', false], ['DBMS', true]]);
    // Claiming DBMS again is refused by the unique index even if the browser tries.
    await asUser(db, s, () => expectFail(db, `select public.submit_od_claim($1, $2, 'Logistics duty at the second event.', true)`, [b, JSON.stringify(items(ob))], 'already claimed'));
    // Data Structures alone is fine.
    await submit(s, b, items(ob, { DBMS: 'attended' }), 'Logistics duty at the second event.');
    // Withdrawing the first claim releases its periods.
    const first = (await one(db, `select id from public.od_requests where reference = $1`, [ref])).id;
    await asUser(db, s, () => db.query(`select public.withdraw_od($1)`, [first]));
    assert.equal((await one(db, `select count(*)::int n from public.od_request_items where od_request_id = $1 and decision = 'withdrawn'`, [first])).n, 2);
  });
});

test('14, 16, 19: reviewers decide each class period; no duplicates; organizers see counts only; audited', async () => {
  await isolated(db, async () => {
    const c = await ctx(), s = await makeUser(db), other = await makeUser(db); await weekFor(s);
    const ev = await pastEvent(c);
    await attended(c, ev, s);
    await db.query(`update public.attendance_records set checked_out_at = $2 where event_id = $1`, [ev, at('14:00')]);
    const ref = await submit(s, ev, items(await options(s, ev)));
    const id = (await one(db, `select id from public.od_requests where reference = $1`, [ref])).id;
    const its = (await db.query(`select id, subject_name from public.od_request_items where od_request_id = $1 order by class_starts_at`, [id])).rows;
    const [dbms, cn] = its.map(i => i.id);
    // Notification to reviewers carries no subject.
    const n = await one(db, `select message from public.notifications where recipient_id = $1 and type = 'od_requested'`, [c.dsa]);
    assert.ok(!/DBMS|Networks/.test(n.message));

    for (const u of [s, other, c.org]) await asUser(db, u, () => expectFail(db, `select public.decide_od_items($1, $2)`, [id, { [dbms]: 'approve' }], 'not an authorised'));
    await asUser(db, c.dsa, () => expectFail(db, `select public.decide_od($1, 'approve')`, [id], 'class by class'));
    await asUser(db, c.dsa, () => expectFail(db, `select public.decide_od_items($1, $2)`, [id, { [cn]: 'reject' }], '10 characters'));
    let r = await as(c.dsa, `select public.decide_od_items($1, $2) as r`, [id, { [dbms]: 'approve' }]);
    assert.deepEqual(r, { approved: 1, rejected: 0, pending: 1 });
    await asUser(db, c.dsa, () => expectFail(db, `select public.decide_od_items($1, $2)`, [id, { [dbms]: 'approve' }], 'already approved'));
    r = await as(c.dsa, `select public.decide_od_items($1, $2, $3) as r`, [id, { [cn]: 'reject' }, 'Networks lab attendance is compulsory.']);
    assert.deepEqual(r, { approved: 1, rejected: 1, pending: 0 });
    assert.equal((await one(db, `select status from public.od_requests where id = $1`, [id])).status, 'approved');
    assert.equal((await one(db, `select count(*)::int n from public.audit_logs where entity_id = $1 and action like 'od.item_%'`, [id])).n, 2);
    assert.match((await one(db, `select message from public.notifications where recipient_id = $1 and type = 'od_approved'`, [s])).message, /1 of 2/);

    // Organizer: counts only; can't read the class items.
    const sum = (await asUser(db, c.org, () => db.query(`select * from public.organizer_od_summary($1)`, [ev]))).rows;
    assert.deepEqual(Object.keys(sum[0]).sort(), ['basis', 'full_name', 'periods_approved', 'periods_claimed', 'periods_rejected', 'reference', 'registration_number', 'status']);
    assert.deepEqual([sum[0].periods_claimed, sum[0].periods_approved], [2, 1]);
    assert.equal((await asUser(db, c.org, () => one(db, `select count(*)::int n from public.od_request_items`))).n, 0);
    await asUser(db, c.org, () => expectFail(db, `select public.get_od_review($1)`, [id], 'not an authorised'));
    // Reviewer evidence view.
    const review = await as(c.dsa, `select public.get_od_review($1) as r`, [id]);
    assert.equal(review.attendance.method, 'manual');
    assert.equal(review.items.length, 2);
    assert.equal(review.event_approval.status, 'published');
  });
});

test('eligibility: participants need an OD-eligible event; no timetable → asked to add it; nothing overlapping → none needed', async () => {
  await isolated(db, async () => {
    const c = await ctx(), s = await makeUser(db), noTt = await makeUser(db), free = await makeUser(db);
    await weekFor(s);
    const notOd = await pastEvent(c, '11:00', '14:00', { od_eligible: false });
    await attended(c, notOd, s);
    await db.query(`update public.attendance_records set checked_out_at = $2 where event_id = $1`, [notOd, at('14:00')]);
    assert.match((await options(s, notOd)).reason, /isn’t OD-eligible/);
    const ev = await pastEvent(c);
    for (const u of [noTt, free]) await attended(c, ev, u);
    await db.query(`update public.attendance_records set checked_out_at = $2 where event_id = $1`, [ev, at('14:00')]);
    assert.match((await options(noTt, ev)).reason, /Add your timetable/);
    // A timetable with only an evening class that day.
    await db.query(`insert into public.timetable_slots (student_id, term_id, subject_name, day_of_week, start_time, end_time) values ($1,$2,'Evening Lab',$3,'16:00','17:00')`, [free, await termId(), isoDow]);
    assert.match((await options(free, ev)).reason, /No classes overlap/);
  });
});

test('check-out: needs an open session and a prior check-in; never by the student; recorded on attendance', async () => {
  await isolated(db, async () => {
    const c = await ctx(), s = await makeUser(db), stranger = await makeUser(db);
    const start = Date.now() - H, end = Date.now() + 2 * H;
    venueNo += 1;
    const venue = (await one(db, `insert into public.venues (name, capacity) values ($1, 500) returning id`, [`Live Venue ${venueNo}`])).id;
    const ev = await makeEvent(db, ids, c.org, {
      venue_id: venue, starts_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString(), capacity: 50,
      registration_opens_at: new Date(start - 3 * D).toISOString(), registration_closes_at: new Date(start).toISOString(),
      status: 'published', submitted_at: new Date(start - 4 * D).toISOString(), reviewed_by: c.dsa, reviewed_at: new Date(start - 3 * D).toISOString(), published_at: new Date(start - 3 * D).toISOString(),
    });
    const reg = (await one(db, `insert into public.event_registrations (event_id, student_id, conflict_status) values ($1,$2,'no_conflict') returning id, pass_code`, [ev, s]));
    const reg2 = (await one(db, `insert into public.event_registrations (event_id, student_id, conflict_status) values ($1,$2,'no_conflict') returning id, pass_code`, [ev, stranger]));
    await asUser(db, c.org, () => expectFail(db, `select public.check_out($1, $2)`, [ev, reg.pass_code], 'Open an attendance session'));
    await asUser(db, c.org, () => db.query(`select public.open_attendance_session($1, 120)`, [ev]));
    await asUser(db, c.org, () => expectFail(db, `select public.check_out($1, $2)`, [ev, reg2.pass_code], 'never checked in'));
    await asUser(db, c.org, () => db.query(`select public.check_in($1, $2)`, [ev, reg.pass_code]));
    // Backdate the check-in a little so check-out is strictly later.
    await db.query(`update public.attendance_records set checked_in_at = now() - interval '30 minutes' where registration_id = $1`, [reg.id]);
    await asUser(db, s, () => expectFail(db, `select public.check_out($1, $2)`, [ev, reg.pass_code], "club’s organizers"));
    const out = await as(c.org, `select public.check_out($1, $2) as r`, [ev, reg.pass_code]);
    assert.ok(out.checked_out_at);
    await asUser(db, c.org, () => expectFail(db, `select public.check_out($1, $2)`, [ev, reg.pass_code], 'Already checked out'));
    const att = (await asUser(db, c.org, () => db.query(`select registration_id, checked_out_at, verified_minutes from public.get_event_attendance($1)`, [ev]))).rows.find(r => r.registration_id === reg.id);
    assert.ok(att.checked_out_at);
    assert.ok(att.verified_minutes >= 29);
  });
});
