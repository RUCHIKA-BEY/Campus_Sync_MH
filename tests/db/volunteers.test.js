// Migration 17: event volunteers. Feature 9 tests 9–10 (+16, 19).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, isolated, expectFail, one, makeUser, makeEvent, makeClubLead, refIds, asUser } from './harness.js';

let db, ids;
before(async () => { db = await freshDb(); ids = await refIds(db); });
after(async () => { await db?.close(); });

const H = 3600e3, D = 24 * H;
const iso = ms => new Date(Date.now() + ms).toISOString();
const q = (fn, n) => `select public.${fn}(${Array.from({ length: n }, (_, i) => `$${i + 1}`).join(', ')}) as r`;
const as = (u, s, p) => asUser(db, u, async () => (await one(db, s, p)).r);

/** An event in `status`, starting `startDays` from now, 3 h long. */
async function eventFor(org, status = 'published', startDays = 10, club = ids.club, venue = ids.venue) {
  const dsa = await makeUser(db, 'dsa');
  const s = startDays * D;
  const reviewed = ['approved', 'published', 'completed'].includes(status);
  return makeEvent(db, ids, org, {
    club_id: club, venue_id: venue, starts_at: iso(s), ends_at: iso(s + 3 * H), registration_opens_at: iso(s - 9 * D), registration_closes_at: iso(s - H),
    ...(status === 'draft' ? {} : { status, submitted_at: iso(s - 8 * D) }),
    ...(reviewed ? { reviewed_by: dsa, reviewed_at: iso(s - 7 * D) } : {}),
    ...(['published', 'completed'].includes(status) ? { published_at: iso(s - 6 * D) } : {}),
  });
}
const times = async ev => one(db, `select starts_at, ends_at from public.events where id = $1`, [ev]);
async function lead(club = ids.club) { const o = await makeUser(db, 'organizer'); await makeClubLead(db, o, club); return o; }

test('9: only managers of THAT club invite, only for approved/published events, within the duty limits', async () => {
  await isolated(db, async () => {
    const org = await lead(), other = await lead(ids.club2), s = await makeUser(db), stranger = await makeUser(db);
    const ev = await eventFor(org);
    const { starts_at: st, ends_at: en } = await times(ev);
    const setup = new Date(st.getTime() - 2 * H).toISOString();
    const id = await as(org, q('invite_volunteer', 6), [ev, s, 'registration_desk', setup, en.toISOString(), 'Desk at the entrance']);
    assert.ok(id);
    assert.equal((await one(db, `select count(*)::int n from public.notifications where recipient_id = $1 and type = 'volunteer_invited'`, [s])).n, 1);
    for (const u of [other, s, stranger]) {
      await asUser(db, u, () => expectFail(db, q('invite_volunteer', 6), [ev, stranger, 'logistics', setup, en.toISOString(), null], "club's organizers"));
    }
    // Not for drafts or unapproved proposals.
    const draft = await eventFor(org, 'draft', 12);
    const d = await times(draft);
    await asUser(db, org, () => expectFail(db, q('invite_volunteer', 6), [draft, stranger, 'logistics', d.starts_at.toISOString(), d.ends_at.toISOString(), null], 'only for approved'));
    // Never a whole day; never far outside the event.
    await asUser(db, org, () => expectFail(db, q('invite_volunteer', 6), [ev, stranger, 'logistics', new Date(st.getTime() - 10 * H).toISOString(), en.toISOString(), null], 'must fit the event'));
    // No duplicate assignment for the same event.
    await asUser(db, org, () => expectFail(db, q('invite_volunteer', 6), [ev, s, 'logistics', st.toISOString(), en.toISOString(), null], 'already has an assignment'));
    // Organizers can't invite themselves.
    await asUser(db, org, () => expectFail(db, q('invite_volunteer', 6), [ev, org, 'logistics', st.toISOString(), en.toISOString(), null], 'invite yourself'));
  });
});

test('9: a student can\'t hold overlapping duties at two events', async () => {
  await isolated(db, async () => {
    const org = await lead(), org2 = await lead(ids.club2), s = await makeUser(db);
    const a = await eventFor(org, 'published', 10), b = await eventFor(org2, 'approved', 10, ids.club2, ids.venue2);
    const ta = await times(a), tb = await times(b);
    await as(org, q('invite_volunteer', 6), [a, s, 'stage_management', ta.starts_at.toISOString(), ta.ends_at.toISOString(), null]);
    await asUser(db, org2, () => expectFail(db, q('invite_volunteer', 6), [b, s, 'hospitality', tb.starts_at.toISOString(), tb.ends_at.toISOString(), null], 'overlapping time'));
  });
});

test('10: only the invited student accepts or declines; changes that grow the duty need acceptance again', async () => {
  await isolated(db, async () => {
    const org = await lead(), s = await makeUser(db), other = await makeUser(db);
    const ev = await eventFor(org);
    const t = await times(ev);
    const id = await as(org, q('invite_volunteer', 6), [ev, s, 'photography_media', t.starts_at.toISOString(), t.ends_at.toISOString(), null]);
    await asUser(db, other, () => expectFail(db, q('respond_volunteer_invite', 2), [id, true], 'Only the invited student'));
    await asUser(db, org, () => expectFail(db, q('respond_volunteer_invite', 2), [id, true], 'Only the invited student'));
    await as(s, q('respond_volunteer_invite', 2), [id, true]);
    assert.equal((await one(db, `select status from public.event_volunteers where id = $1`, [id])).status, 'accepted');
    await asUser(db, s, () => expectFail(db, q('respond_volunteer_invite', 2), [id, false], 'already accepted'));
    // Longer duty → back to invited.
    await as(org, q('update_volunteer_duty', 5), [id, 'photography_media', new Date(t.starts_at.getTime() - H).toISOString(), t.ends_at.toISOString(), null]);
    assert.equal((await one(db, `select status from public.event_volunteers where id = $1`, [id])).status, 'invited');
    // The student sees it in their list (even if the event isn't public).
    const mine = await asUser(db, s, () => db.query(`select * from public.my_volunteer_assignments()`));
    assert.equal(mine.rows.length, 1);
    assert.equal(mine.rows[0].event_title, 'Test Event Title');
  });
});

test('10: duty is confirmed after it happens, by another manager, inside the planned window; no-show possible', async () => {
  await isolated(db, async () => {
    const org = await lead(), s = await makeUser(db), s2 = await makeUser(db);
    const ev = await eventFor(org, 'completed', -2);
    const t = await times(ev);
    // Time has passed: accepted duties recorded directly (invite refuses past windows).
    const ins = async (stu) => (await one(db, `insert into public.event_volunteers (event_id, student_id, responsibility, duty_starts_at, duty_ends_at, status, invited_by)
                                               values ($1, $2, 'registration_desk', $3, $4, 'accepted', $5) returning id`, [ev, stu, t.starts_at, t.ends_at, org])).id;
    const v1 = await ins(s), v2 = await ins(s2);
    await asUser(db, s, () => expectFail(db, q('confirm_volunteer_duty', 3), [v1, null, null], "club's organizers"));
    await asUser(db, org, () => expectFail(db, q('confirm_volunteer_duty', 3), [v1, new Date(t.starts_at.getTime() - H).toISOString(), t.ends_at.toISOString()], 'inside the planned'));
    const shorter = new Date(t.ends_at.getTime() - H).toISOString();
    await as(org, q('confirm_volunteer_duty', 3), [v1, t.starts_at.toISOString(), shorter]);
    const row = await one(db, `select status, verified_ends_at from public.event_volunteers where id = $1`, [v1]);
    assert.equal(row.status, 'completed');
    assert.equal(row.verified_ends_at.toISOString(), shorter);
    await as(org, q('mark_volunteer_no_show', 1), [v2]);
    assert.equal((await one(db, `select status from public.event_volunteers where id = $1`, [v2])).status, 'no_show');
    // A manager who is the volunteer can't confirm themself (constraint as a second line).
    await expectFail(db, `update public.event_volunteers set verified_by = student_id where id = $1`, [v1], 'event_volunteers_no_self_verify');
    const n = (await one(db, `select count(*)::int n from public.audit_logs where entity_id in ($1, $2) and action in ('volunteer.confirm', 'volunteer.no_show')`, [v1, v2])).n;
    assert.equal(n, 2);
  });
});

test('16: rosters are private to the event\'s managers, DSA and admins; removal needs a reason', async () => {
  await isolated(db, async () => {
    const org = await lead(), other = await lead(ids.club2), s = await makeUser(db), s2 = await makeUser(db), dsa = await makeUser(db, 'dsa');
    const ev = await eventFor(org);
    const t = await times(ev);
    const id = await as(org, q('invite_volunteer', 6), [ev, s, 'logistics', t.starts_at.toISOString(), t.ends_at.toISOString(), null]);
    assert.equal((await asUser(db, org, () => db.query(`select * from public.get_event_volunteers($1)`, [ev]))).rows.length, 1);
    assert.equal((await asUser(db, dsa, () => db.query(`select * from public.get_event_volunteers($1)`, [ev]))).rows.length, 1);
    await asUser(db, other, () => expectFail(db, `select * from public.get_event_volunteers($1)`, [ev], "event's organizers"));
    assert.equal((await asUser(db, s2, () => one(db, `select count(*)::int n from public.event_volunteers`))).n, 0);
    assert.equal((await asUser(db, other, () => one(db, `select count(*)::int n from public.event_volunteers`))).n, 0);
    await asUser(db, org, () => expectFail(db, q('remove_volunteer', 2), [id, 'no'], '10 characters'));
    await as(org, q('remove_volunteer', 2), [id, 'Replaced by a second-year volunteer.']);
    // A removed student can be invited again later.
    await as(org, q('invite_volunteer', 6), [ev, s, 'logistics', t.starts_at.toISOString(), t.ends_at.toISOString(), null]);
    // Browsers can't write the table.
    await asUser(db, org, () => expectFail(db, `update public.event_volunteers set status = 'completed' where id = $1`, [id], '42501'));
  });
});
