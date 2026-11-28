// Migration 16: event budgets. Feature 9 tests 7–8 (+16, 19).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, isolated, expectFail, one, makeUser, makeEvent, makeClubLead, refIds, asUser } from './harness.js';

let db, ids;
before(async () => { db = await freshDb(); ids = await refIds(db); });
after(async () => { await db?.close(); });

const H = 3600e3, D = 24 * H;
const iso = ms => new Date(Date.now() + ms).toISOString();
const future = (days = 10) => ({ starts_at: iso(days * D), ends_at: iso(days * D + 3 * H), registration_opens_at: iso(-D), registration_closes_at: iso(days * D - 2 * H) });
const sql = (fn, n) => `select public.${fn}(${Array.from({ length: n }, (_, i) => `$${i + 1}`).join(', ')}) as r`;
const as = (u, q, p) => asUser(db, u, async () => (await one(db, q, p)).r);

const ITEMS = [
  { category: 'guest_speakers', description: 'Investor panel honoraria (3)', quantity: 3, unit_cost: 6000 },
  { category: 'food_refreshments', description: 'Snacks and tea, 75 participants', quantity: 75, unit_cost: 180 },
  { category: 'printing_publicity', description: 'Term-sheet workbooks', quantity: 75, unit_cost: 80 },
  { category: 'prizes_certificates', description: 'Trophies and certificates', quantity: 1, unit_cost: 4800 },
  { category: 'venue_equipment', description: 'Extra cordless mics (hire)', quantity: 2, unit_cost: 1250 },
];   // total 44,800
const FUNDING = { sponsorship_amount: 15000, club_funds_available: 5000, university_amount_requested: 22300,
  budget_justification: 'Investor honoraria are the main cost; refreshments for 75 people over three hours.' };

async function setup() {
  const org = await makeUser(db, 'organizer'); await makeClubLead(db, org, ids.club);
  const dsa = await makeUser(db, 'dsa');
  const ev = await makeEvent(db, ids, org, future());
  return { org, dsa, ev };
}
const items = async ev => (await db.query(`select id, description, line_total::float8 lt, approved_amount::float8 ap from public.event_budget_items where event_id = $1 and revision_no = (select revision_no from public.event_budgets where event_id = $1) order by sort_order`, [ev])).rows;

test('7: totals are computed by the database (line totals, gap, requested), with paise rounding', async () => {
  await isolated(db, async () => {
    const { org, ev } = await setup();
    const t = await as(org, sql('save_event_budget', 3), [ev, JSON.stringify(ITEMS), FUNDING]);
    assert.equal(Number(t.estimated_total), 44800);
    assert.equal(Number(t.external_funding), 20000);
    assert.equal(Number(t.gap), 24800);
    assert.equal(Number(t.requested), 22300);
    assert.deepEqual((await items(ev)).map(i => i.lt), [18000, 13500, 6000, 4800, 2500]);
    // Fractional quantities round to paise; a browser can't supply line_total.
    const t2 = await as(org, sql('save_event_budget', 3), [ev, JSON.stringify([{ category: 'materials_supplies', description: 'Rope (metres)', quantity: 2.5, unit_cost: 33.33 }]), {}]);
    assert.equal(Number(t2.estimated_total), 83.33);
    await expectFail(db, `update public.event_budget_items set line_total = 1 where event_id = $1`, [ev], '428C9');
  });
});

test('7: submission checks the budget: items, justification, request within the gap', async () => {
  await isolated(db, async () => {
    const { org, ev } = await setup();
    await as(org, sql('save_event_budget', 3), [ev, '[]', FUNDING]);
    await asUser(db, org, () => expectFail(db, sql('submit_event', 1), [ev], 'itemized expenses'));
    await as(org, sql('save_event_budget', 3), [ev, JSON.stringify(ITEMS), { ...FUNDING, budget_justification: 'short' }]);
    await asUser(db, org, () => expectFail(db, sql('submit_event', 1), [ev], '30 characters'));
    await as(org, sql('save_event_budget', 3), [ev, JSON.stringify(ITEMS), { ...FUNDING, university_amount_requested: 30000 }]);
    await asUser(db, org, () => expectFail(db, sql('submit_event', 1), [ev], 'only 24800'));
    await as(org, sql('save_event_budget', 3), [ev, JSON.stringify(ITEMS), FUNDING]);
    await asUser(db, org, () => db.query(sql('submit_event', 1), [ev]));
    assert.equal((await one(db, `select status from public.event_budgets where event_id = $1`, [ev])).status, 'proposed');
  });
});

test('7–8: DSA must decide the budget before approving; reduced approval; snapshot; frozen afterwards', async () => {
  await isolated(db, async () => {
    const { org, dsa, ev } = await setup();
    await as(org, sql('save_event_budget', 3), [ev, JSON.stringify(ITEMS), FUNDING]);
    await asUser(db, org, () => db.query(sql('submit_event', 1), [ev]));
    await asUser(db, dsa, () => expectFail(db, `select public.review_event($1, 'approve')`, [ev], 'Decide the budget'));
    const [honoraria, , , , mics] = await items(ev);
    // Reductions need a note.
    await asUser(db, dsa, () => expectFail(db, sql('decide_event_budget', 3), [ev, { [honoraria.id]: 15000, [mics.id]: 0 }, null], 'Explain the reduction'));
    const s = await as(dsa, sql('decide_event_budget', 3), [ev, { [honoraria.id]: 15000, [mics.id]: 0 }, 'Honoraria capped at 5,000 per investor.']);
    assert.equal(s.status, 'approved_reduced');
    assert.equal(Number(s.approved_university_amount), 19300);   // 39,300 approved − 20,000 external
    await asUser(db, dsa, () => db.query(`select public.review_event($1, 'approve')`, [ev]));
    const snap = await one(db, `select status, approved_university_amount::float8 a, jsonb_array_length(items) n from public.event_budget_snapshots where event_id = $1`, [ev]);
    assert.deepEqual([snap.status, snap.a, snap.n], ['approved_reduced', 19300, 5]);
    // Frozen: the organizer can no longer edit the budget, and nobody can edit a snapshot.
    await asUser(db, org, () => expectFail(db, sql('save_event_budget', 3), [ev, JSON.stringify(ITEMS), FUNDING], 'request a budget revision'));
    await expectFail(db, `update public.event_budget_snapshots set approved_university_amount = 99999 where event_id = $1`, [ev], 'permanent');
    assert.equal((await one(db, `select count(*)::int n from public.audit_logs where action = 'budget.decide' and entity_id = $1`, [ev])).n, 1);
  });
});

test('8: a revision of an approved budget needs DSA approval; old figures stay in force until then', async () => {
  await isolated(db, async () => {
    const { org, dsa, ev } = await setup();
    await as(org, sql('save_event_budget', 3), [ev, JSON.stringify(ITEMS), FUNDING]);
    await asUser(db, org, () => db.query(sql('submit_event', 1), [ev]));
    await as(dsa, sql('decide_event_budget', 3), [ev, null, null]);
    await asUser(db, dsa, () => db.query(`select public.review_event($1, 'approve')`, [ev]));
    assert.equal((await one(db, `select approved_university_amount::float8 a from public.event_budgets where event_id = $1`, [ev])).a, 22300);

    const more = [...ITEMS, { category: 'miscellaneous', description: 'Extra security staff', quantity: 2, unit_cost: 1500 }];
    const rev = await as(org, sql('request_budget_revision', 4), [ev, 'Campus security asked for two extra guards at the entrance.', JSON.stringify(more), 25300]);
    // Still the old approved figures.
    const before = await one(db, `select revision_no, approved_university_amount::float8 a from public.event_budgets where event_id = $1`, [ev]);
    assert.deepEqual([before.revision_no, before.a], [0, 22300]);
    await asUser(db, org, () => expectFail(db, sql('request_budget_revision', 4), [ev, 'Another change request for the budget please.', JSON.stringify(more), 1000], 'already waiting'));
    await asUser(db, org, () => expectFail(db, `select public.decide_budget_revision($1, 'approve')`, [rev], 'Only a DSA reviewer'));
    await asUser(db, dsa, () => db.query(`select public.decide_budget_revision($1, 'approve')`, [rev]));
    const after = await one(db, `select revision_no, approved_university_amount::float8 a, status from public.event_budgets where event_id = $1`, [ev]);
    assert.deepEqual([after.revision_no, after.a, after.status], [1, 25300, 'approved']);
    assert.equal((await one(db, `select count(*)::int n from public.event_budget_snapshots where event_id = $1`, [ev])).n, 2);
  });
});

test('above the DSA limit the budget waits for finance; only an admin records the sign-off', async () => {
  await isolated(db, async () => {
    const { org, dsa, ev } = await setup();
    const big = [{ category: 'venue_equipment', description: 'Stage, lights and sound', quantity: 1, unit_cost: 90000 }];
    await as(org, sql('save_event_budget', 3), [ev, JSON.stringify(big), { university_amount_requested: 90000, budget_justification: 'Annual fest main stage with professional lights and sound.' }]);
    await asUser(db, org, () => db.query(sql('submit_event', 1), [ev]));
    const s = await as(dsa, sql('decide_event_budget', 3), [ev, null, null]);
    assert.equal(s.status, 'awaiting_finance');
    await asUser(db, dsa, () => db.query(`select public.review_event($1, 'approve')`, [ev]));   // event may go ahead
    await asUser(db, dsa, () => expectFail(db, `select public.admin_record_finance_signoff($1, 'approve', 'FIN/2026/88')`, [ev], 'Only administrators'));
    const admin = await makeUser(db, 'admin');
    await asUser(db, admin, () => expectFail(db, `select public.admin_record_finance_signoff($1, 'approve', '')`, [ev], 'reference'));
    await asUser(db, admin, () => db.query(`select public.admin_record_finance_signoff($1, 'approve', 'FIN/2026/88')`, [ev]));
    const b = await one(db, `select status, finance_reference from public.event_budgets where event_id = $1`, [ev]);
    assert.deepEqual([b.status, b.finance_reference], ['approved', 'FIN/2026/88']);
  });
});

test('16: budgets are private: other clubs\' organizers and students see nothing; DSA and admins do', async () => {
  await isolated(db, async () => {
    const { org, dsa, ev } = await setup();
    await as(org, sql('save_event_budget', 3), [ev, JSON.stringify(ITEMS), FUNDING]);
    const other = await makeUser(db, 'organizer'); await makeClubLead(db, other, ids.club2);
    const s = await makeUser(db);
    const seen = async u => (await asUser(db, u, () => one(db, `select count(*)::int n from public.event_budget_items where event_id = $1`, [ev]))).n;
    assert.equal(await seen(org), 5);
    assert.equal(await seen(dsa), 5);
    assert.equal(await seen(other), 0);
    assert.equal(await seen(s), 0);
    await asUser(db, other, () => expectFail(db, sql('save_event_budget', 3), [ev, '[]', {}], 'Only organizers'));
    await asUser(db, other, () => expectFail(db, sql('event_budget_summary', 1), [ev], "can't see"));
    // Browsers can't write budget tables directly.
    await asUser(db, org, () => expectFail(db, `update public.event_budgets set approved_university_amount = 1 where event_id = $1`, [ev], '42501'));
  });
});

test('rejection records a rejected budget; changes requested reopens it for editing', async () => {
  await isolated(db, async () => {
    const { org, dsa, ev } = await setup();
    await as(org, sql('save_event_budget', 3), [ev, JSON.stringify(ITEMS), FUNDING]);
    await asUser(db, org, () => db.query(sql('submit_event', 1), [ev]));
    await asUser(db, dsa, () => db.query(`select public.review_event($1, 'request_changes', 'Please split the honoraria per speaker.')`, [ev]));
    assert.equal((await one(db, `select status from public.event_budgets where event_id = $1`, [ev])).status, 'draft');
    await as(org, sql('save_event_budget', 3), [ev, JSON.stringify(ITEMS), FUNDING]);
    await asUser(db, org, () => db.query(sql('submit_event', 1), [ev]));
    await asUser(db, dsa, () => db.query(`select public.review_event($1, 'reject', 'The same event already ran this month.')`, [ev]));
    assert.equal((await one(db, `select status from public.event_budgets where event_id = $1`, [ev])).status, 'rejected');
  });
});

test('events with no budget behave exactly as before', async () => {
  await isolated(db, async () => {
    const { org, dsa, ev } = await setup();
    await asUser(db, org, () => db.query(sql('submit_event', 1), [ev]));
    await asUser(db, dsa, () => db.query(`select public.review_event($1, 'approve')`, [ev]));
    assert.equal((await one(db, `select status from public.events where id = $1`, [ev])).status, 'approved');
  });
});
