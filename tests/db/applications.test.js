// Migration 15: role requests, club applications, documents, appointments.
// Feature 9 tests 1–6, 16 and 19.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, isolated, expectFail, one, makeUser, refIds, asUser } from './harness.js';

let db, ids, dept;
before(async () => {
  db = await freshDb(); ids = await refIds(db);
  dept = (await one(db, `select id from public.departments order by code limit 1`)).id;
});
after(async () => { await db?.close(); });

const STATEMENT = 'I was elected workshop coordinator at the general body meeting and need access to run events.';
async function student(role = 'student') {
  const id = await makeUser(db, role);
  await db.query('update public.profiles set department_id = $2 where id = $1', [id, dept]);
  return id;
}
const as = (u, sql, params) => asUser(db, u, async () => (await one(db, sql, params)));
const draftRole = (u, membership = 'coordinator', club = ids.club) =>
  as(u, `select public.save_role_request(null, $1, $2, 'Workshop coordinator', $3) as id`, [club, membership, STATEMENT]).then(r => r.id);
const audit = async (action, id) => (await one(db, `select count(*)::int n from public.audit_logs where action = $1 and entity_id = $2`, [action, id])).n;

// ------------------------------------------------------------- role requests
test('1–2: student requests organizer responsibility; admin approves → role + membership + audit + notice', async () => {
  await isolated(db, async () => {
    const s = await student(), admin = await makeUser(db, 'admin');
    const id = await draftRole(s);
    const { ref } = await as(s, `select public.submit_role_request($1, true) as ref`, [id]);
    assert.match(ref, /^CS-RR-\d{4}-\d{5}$/);
    const snap = await one(db, `select applicant_name, role_at_submission::text r, registration_or_employee_no, status::text from public.role_requests where id = $1`, [id]);
    assert.equal(snap.r, 'student'); assert.equal(snap.status, 'submitted'); assert.ok(snap.registration_or_employee_no);
    assert.equal((await one(db, `select count(*)::int n from public.notifications where recipient_id = $1 and type = 'role_request_submitted'`, [admin])).n, 1);

    await asUser(db, admin, () => db.query(`select public.start_role_request_review($1)`, [id]));
    await asUser(db, admin, () => db.query(`select public.decide_role_request($1, 'approve')`, [id]));
    assert.equal((await one(db, `select role::text from public.profiles where id = $1`, [s])).role, 'organizer');
    const m = await one(db, `select membership_role::text r from public.club_members where club_id = $1 and user_id = $2`, [ids.club, s]);
    assert.equal(m.r, 'coordinator');
    assert.equal(await audit('role_request.approve', id), 1);
    assert.equal(await audit('role.change', s), 1);
    assert.equal((await one(db, `select count(*)::int n from public.notifications where recipient_id = $1 and type = 'role_request_approved'`, [s])).n, 1);
    // The new organizer now manages the club.
    assert.equal((await asUser(db, s, () => one(db, `select public.is_club_manager($1) ok`, [ids.club]))).ok, true);
  });
});

test('2: rejection and "request changes" need remarks; rejected request grants nothing; resubmit works', async () => {
  await isolated(db, async () => {
    const s = await student(), admin = await makeUser(db, 'admin');
    const id = await draftRole(s);
    await as(s, `select public.submit_role_request($1, true)`, [id]);
    await asUser(db, admin, () => expectFail(db, `select public.decide_role_request($1, 'reject', 'no')`, [id], 'at least 10'));
    await asUser(db, admin, () => db.query(`select public.decide_role_request($1, 'request_changes', 'Attach the signed GBM minutes, please.')`, [id]));
    await asUser(db, s, () => db.query(`select public.save_role_request($1, $2, 'lead', 'Club lead', $3)`, [id, ids.club, STATEMENT]));
    const again = await as(s, `select public.submit_role_request($1, true) as ref`, [id]);
    assert.match(again.ref, /^CS-RR-/);
    await asUser(db, admin, () => db.query(`select public.decide_role_request($1, 'reject', 'The club already has a lead this term.')`, [id]));
    assert.equal((await one(db, `select role::text from public.profiles where id = $1`, [s])).role, 'student');
    assert.equal((await one(db, `select count(*)::int n from public.club_members where user_id = $1`, [s])).n, 0);
    // Final: can't be decided again or withdrawn.
    await asUser(db, admin, () => expectFail(db, `select public.decide_role_request($1, 'approve')`, [id], "can't be decided"));
    await asUser(db, s, () => expectFail(db, `select public.withdraw_role_request($1)`, [id], 'already rejected'));
  });
});

test('3: nobody but an admin grants roles; DSA/Admin cannot be requested; no self-decision; no direct writes', async () => {
  await isolated(db, async () => {
    const s = await student(), other = await student(), dsa = await makeUser(db, 'dsa'), org = await makeUser(db, 'organizer');
    const id = await draftRole(s);
    await as(s, `select public.submit_role_request($1, true)`, [id]);
    for (const u of [s, other, dsa, org]) {
      await asUser(db, u, () => expectFail(db, `select public.decide_role_request($1, 'approve')`, [id], 'Only administrators'));
    }
    // The table refuses any requested role but organizer.
    await expectFail(db, `update public.role_requests set requested_role = 'admin' where id = $1`, [id], 'role_requests_only_organizer');
    // Browsers can't write the table at all.
    await asUser(db, s, () => expectFail(db, `update public.role_requests set status = 'approved' where id = $1`, [id], '42501'));
    await asUser(db, s, () => expectFail(db, `insert into public.club_members (club_id, user_id, membership_role) values ($1, $2, 'lead')`, [ids.club, s], '42501'));
    // An admin who applies can't approve their own request.
    const admin = await makeUser(db, 'admin');
    await db.query('update public.profiles set department_id = $2 where id = $1', [admin, dept]);
    await db.query(`update public.profiles set registration_number = 'EMP0001' where id = $1`, [admin]);
    const own = await draftRole(admin, 'lead', ids.club2);
    await as(admin, `select public.submit_role_request($1, true)`, [own]);
    await asUser(db, admin, () => expectFail(db, `select public.decide_role_request($1, 'approve')`, [own], 'your own'));
  });
});

test('3: approving never lowers a DSA/admin; trigger blocks illegal status jumps; one open request per club', async () => {
  await isolated(db, async () => {
    const dsa = await makeUser(db, 'dsa'), admin = await makeUser(db, 'admin');
    await db.query(`update public.profiles set department_id = $2, registration_number = 'EMP0002' where id = $1`, [dsa, dept]);
    const id = await draftRole(dsa, 'lead');
    await asUser(db, dsa, () => expectFail(db, `select public.save_role_request(null, $1, 'lead', 'x again', $2)`, [ids.club, STATEMENT], 'open request'));
    await as(dsa, `select public.submit_role_request($1, true)`, [id]);
    await asUser(db, admin, () => db.query(`select public.decide_role_request($1, 'approve')`, [id]));
    assert.equal((await one(db, `select role::text from public.profiles where id = $1`, [dsa])).role, 'dsa');
    await expectFail(db, `update public.role_requests set status = 'draft' where id = $1`, [id], "can't move");
  });
});

test('3: submission needs a declaration, a complete profile and a real statement', async () => {
  await isolated(db, async () => {
    const s = await makeUser(db);   // no department
    const id = await draftRole(s);
    await asUser(db, s, () => expectFail(db, `select public.submit_role_request($1, false)`, [id], 'declaration'));
    await asUser(db, s, () => expectFail(db, `select public.submit_role_request($1, true)`, [id], 'Complete your profile'));
    await db.query('update public.profiles set department_id = $2 where id = $1', [s, dept]);
    await asUser(db, s, () => db.query(`select public.save_role_request($1, $2, 'lead', 'Lead', 'too short')`, [id, ids.club]));
    await asUser(db, s, () => expectFail(db, `select public.submit_role_request($1, true)`, [id], '50 characters'));
  });
});

test('16: applicants see only their own requests; admins see all', async () => {
  await isolated(db, async () => {
    const a = await student(), b = await student(), admin = await makeUser(db, 'admin'), org = await makeUser(db, 'organizer');
    await draftRole(a); await draftRole(b);
    const seen = async u => (await asUser(db, u, () => one(db, `select count(*)::int n from public.role_requests`))).n;
    assert.equal(await seen(a), 1);
    assert.equal(await seen(b), 1);
    assert.equal(await seen(org), 0);
    assert.equal(await seen(admin), 2);
  });
});

// ------------------------------------------------------------- appointments
test('DSA/Admin appointments need a reason and an appointment reference; quick switch refuses them', async () => {
  await isolated(db, async () => {
    const s = await student(), admin = await makeUser(db, 'admin');
    await asUser(db, admin, () => expectFail(db, `select public.admin_set_user_role($1, 'dsa')`, [s], 'institutional appointments'));
    await asUser(db, admin, () => expectFail(db, `select public.admin_appoint_role($1, 'dsa', 'New DSA member for 2026-27', '')`, [s], 'appointment reference'));
    await asUser(db, admin, () => db.query(`select public.admin_appoint_role($1, 'dsa', 'New DSA member for 2026-27', 'OO/DSA/2026/114')`, [s]));
    assert.equal((await one(db, `select role::text from public.profiles where id = $1`, [s])).role, 'dsa');
    const log = await one(db, `select metadata from public.audit_logs where action = 'role.change' and entity_id = $1`, [s]);
    assert.equal(log.metadata.appointment_reference, 'OO/DSA/2026/114');
    await asUser(db, s, () => expectFail(db, `select public.admin_appoint_role($1, 'admin', 'Trying to promote myself', 'X/1')`, [s], 'Only administrators'));
  });
});

// ------------------------------------------------------------- club applications
async function clubDraft(applicant, extra = {}) {
  const lead = extra.lead ?? applicant;
  const founders = extra.founders ?? [await student(), await student(), await student()];
  const data = {
    proposed_name: extra.name ?? 'Robotics & Automation Society', proposed_short_name: 'RAS', category_id: ids.category,
    purpose_and_objectives: 'Give students hands-on experience building autonomous robots for competitions.',
    planned_activities: 'Weekly build nights, two workshops per term and an annual line-follower contest.',
    proposed_lead_id: lead, estimated_initial_budget: '45000.50',
    founding_members: founders.map(id => ({ student_id: id })),
  };
  return (await as(applicant, `select public.save_club_application(null, $1) as id`, [data])).id;
}

test('4–5: student proposes a club; approval creates exactly one club, lead and founders', async () => {
  await isolated(db, async () => {
    const s = await student(), admin = await makeUser(db, 'admin');
    const id = await clubDraft(s);
    const { ref } = await as(s, `select public.submit_club_application($1, true) as ref`, [id]);
    assert.match(ref, /^CS-CA-\d{4}-\d{5}$/);
    const { club } = await as(admin, `select public.decide_club_application($1, 'approve') as club`, [id]);
    const c = await one(db, `select name, short_name, status from public.clubs where id = $1`, [club]);
    assert.deepEqual([c.name, c.short_name, c.status], ['Robotics & Automation Society', 'RAS', 'active']);
    const members = (await db.query(`select membership_role::text r, count(*)::int n from public.club_members where club_id = $1 group by 1 order by 1`, [club])).rows;
    assert.deepEqual(members, [{ r: 'lead', n: 1 }, { r: 'member', n: 3 }]);
    assert.equal((await one(db, `select role::text from public.profiles where id = $1`, [s])).role, 'organizer');
    assert.equal((await one(db, `select created_club_id from public.club_applications where id = $1`, [id])).created_club_id, club);
    // A second approval can't create a second club.
    await asUser(db, admin, () => expectFail(db, `select public.decide_club_application($1, 'approve')`, [id], "can't be decided"));
    assert.equal((await one(db, `select count(*)::int n from public.clubs where lower(name) = lower('Robotics & Automation Society')`)).n, 1);
    assert.equal(await audit('club_application.approve', id), 1);
  });
});

test('6: rejected or withdrawn proposals create no club', async () => {
  await isolated(db, async () => {
    const s = await student(), admin = await makeUser(db, 'admin');
    const before = (await one(db, `select count(*)::int n from public.clubs`)).n;
    const id = await clubDraft(s);
    await as(s, `select public.submit_club_application($1, true)`, [id]);
    await asUser(db, admin, () => db.query(`select public.decide_club_application($1, 'reject', 'A similar society already runs these activities.')`, [id]));
    const id2 = await clubDraft(s, { name: 'Quiz Circle' });
    await asUser(db, s, () => db.query(`select public.withdraw_club_application($1)`, [id2]));
    assert.equal((await one(db, `select count(*)::int n from public.clubs`)).n, before);
    assert.equal((await one(db, `select role::text from public.profiles where id = $1`, [s])).role, 'student');
  });
});

test('duplicate club names are blocked (any case) at submission and at approval', async () => {
  await isolated(db, async () => {
    const a = await student(), b = await student(), admin = await makeUser(db, 'admin');
    const existing = (await one(db, `select name from public.clubs where id = $1`, [ids.club])).name;
    const dup = await clubDraft(a, { name: existing.toUpperCase() });
    await asUser(db, a, () => expectFail(db, `select public.submit_club_application($1, true)`, [dup], 'already exists'));
    const x = await clubDraft(a, { name: 'Astronomy Club' });
    await as(a, `select public.submit_club_application($1, true)`, [x]);
    const y = await clubDraft(b, { name: 'astronomy club' });
    await asUser(db, b, () => expectFail(db, `select public.submit_club_application($1, true)`, [y], 'already exists'));
    // A club created meanwhile (e.g. by an admin) blocks approval.
    await db.query(`insert into public.clubs (name, short_name) values ('ASTRONOMY CLUB', 'AC')`);
    await asUser(db, admin, () => expectFail(db, `select public.decide_club_application($1, 'approve')`, [x], 'already exists'));
  });
});

test('club applications: founders minimum, only admins decide, privacy', async () => {
  await isolated(db, async () => {
    const s = await student(), other = await student(), dsa = await makeUser(db, 'dsa');
    const id = await clubDraft(s, { founders: [await student()] });
    await asUser(db, s, () => expectFail(db, `select public.submit_club_application($1, true)`, [id], 'at least 3'));
    const ok = await clubDraft(s, { name: 'Film Society' });
    await as(s, `select public.submit_club_application($1, true)`, [ok]);
    for (const u of [s, other, dsa]) await asUser(db, u, () => expectFail(db, `select public.decide_club_application($1, 'approve')`, [ok], 'Only administrators'));
    assert.equal((await asUser(db, other, () => one(db, `select count(*)::int n from public.club_applications`))).n, 0);
  });
});

// ------------------------------------------------------------- documents
test('documents: own editable application only, max 3, private to owner and admins', async () => {
  await isolated(db, async () => {
    const s = await student(), other = await student(), admin = await makeUser(db, 'admin');
    const id = await draftRole(s);
    const path = n => `${s}/${id}/${n}.pdf`;
    for (let i = 1; i <= 3; i++) {
      await asUser(db, s, () => db.query(`insert into storage.objects (bucket_id, name, owner) values ('application-docs', $1, $2)`, [path(i), s]));
      await asUser(db, s, () => db.query(`select public.attach_application_document('role_request', $1, $2, $3, 'application/pdf', 1000)`, [id, path(i), `doc${i}.pdf`]));
    }
    await asUser(db, s, () => expectFail(db, `select public.attach_application_document('role_request', $1, $2, 'four.pdf', 'application/pdf', 1000)`, [id, path(4)], 'At most 3'));
    // Someone else can't upload into this application or read the files.
    await asUser(db, other, () => expectFail(db, `insert into storage.objects (bucket_id, name, owner) values ('application-docs', $1, $2)`, [path(9), other], 'row-level security'));
    assert.equal((await asUser(db, other, () => one(db, `select count(*)::int n from storage.objects where bucket_id = 'application-docs'`))).n, 0);
    assert.equal((await asUser(db, admin, () => one(db, `select count(*)::int n from storage.objects where bucket_id = 'application-docs'`))).n, 3);
    // After submission the documents are frozen.
    await as(s, `select public.submit_role_request($1, true)`, [id]);
    const doc = (await one(db, `select id from public.application_documents where application_id = $1 limit 1`, [id])).id;
    await asUser(db, s, () => expectFail(db, `select public.remove_application_document($1)`, [doc], 'no longer editable'));
  });
});

test('lookup_student returns only name, reg. no. and department, and only to signed-in users', async () => {
  await isolated(db, async () => {
    const s = await student(), viewer = await student();
    const reg = (await one(db, `select registration_number from public.profiles where id = $1`, [s])).registration_number;
    const row = await as(viewer, `select * from public.lookup_student($1)`, [reg.toLowerCase()]);
    assert.deepEqual(Object.keys(row).sort(), ['department_code', 'full_name', 'id', 'registration_number']);
    await asUser(db, null, () => expectFail(db, `select * from public.lookup_student($1)`, [reg], 'permission denied'));
  });
});
