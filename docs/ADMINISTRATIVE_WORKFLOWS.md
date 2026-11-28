# Administrative workflows — overview (Phase A design)

Status: **approved and implemented locally (Phase C), not yet applied to the hosted database.**
Decisions D1–D8 were accepted as recommended. Migrations 15–20 are in
`supabase/migrations/`; apply them in order after review, then run
`supabase/verify_setup.sql`.

Companion documents:

| Document | Covers |
|---|---|
| [ROLE_AND_CLUB_APPROVAL_DESIGN.md](ROLE_AND_CLUB_APPROVAL_DESIGN.md) | Feature 1 (role requests), Feature 2 (new club applications) |
| [EVENT_BUDGET_AND_VOLUNTEER_DESIGN.md](EVENT_BUDGET_AND_VOLUNTEER_DESIGN.md) | Feature 3 (event budgets), Feature 4 (volunteers) |
| [CLASS_SPECIFIC_OD_DESIGN.md](CLASS_SPECIFIC_OD_DESIGN.md) | Feature 5 (verified participation → per-class OD) |
| [EVENT_EXCEL_REPORTING_DESIGN.md](EVENT_EXCEL_REPORTING_DESIGN.md) | Feature 6 (event-wise and admin `.xlsx` reports) |
| [previews/administrative-workflows.html](previews/administrative-workflows.html) | Phase B: form, document and workbook previews |

---

## 1. The idea in plain language

CampusSync already handles the *middle* of an event's life: a club proposes
an event, the DSA approves it, students register, organizers scan QR passes,
and students ask for On-Duty (OD).

What is missing is the paperwork **before** and **after** that middle part —
the things a real university office asks for:

```
 Before                                   During                         After
 ───────────────────────────────────────  ─────────────────────────────  ──────────────────────────────────
 "I want to be a club lead"   (F1)        Event approved WITH a budget    Attendance verified (check-in AND
 "We want to start a club"    (F2)          (F3)                          check-out, or duty confirmed)
                                          Volunteers assigned (F4)        Student claims OD for the exact
                                                                            classes they missed (F5)
                                                                          DSA decides class by class
                                                                          Everything downloadable as Excel (F6)
```

Three rules hold everything together:

1. **Nobody gives themselves power.** A form only *asks*. Roles, clubs and
   budgets change only inside database functions that check who is calling
   (the same pattern CampusSync already uses for `review_event` and
   `decide_od`). The browser never writes a role, a club or an approval
   directly.
2. **Evidence before credit.** OD is no longer requested before an event for
   the whole clash. It is claimed **after** the event, only for the time the
   student was verifiably there (or on duty), and only for classes the
   student declares they missed.
3. **Everything leaves a trail.** Each submission gets a reference number,
   each decision a reviewer, a time and a reason, and each change an entry in
   the existing append-only `audit_logs` table.

---

## 2. What already exists and will be reused

Audited from `supabase/migrations/` (14 migrations) and `web/src/`.

| Existing piece | Where | Reused for |
|---|---|---|
| `app_role` enum (`student`, `organizer`, `dsa`, `admin`) | migration 1 | Role requests grant `organizer` only; no new roles |
| `admin_set_user_role()` — admin-only, audited, notifies | migration 5 | Called internally when a role request is approved; still the only path to `dsa`/`admin` |
| `club_members` (`lead` / `coordinator` / `member`) + `is_club_manager()` | migrations 2, 5, 12 | Approved organizer request adds the membership; approved club application creates the lead |
| Admin "Club leads" tab (direct insert into `club_members`) | `AdminPage.tsx` | Kept; role-request approval does the same thing through a function |
| Event lifecycle `draft → submitted → under_review → changes_requested/approved/rejected → published → completed` with `review_event()` | migrations 6, 12 | Budget is reviewed *inside* this lifecycle, not in a second one |
| DSA head rule, no self-review, review notes ≥ 10 chars | migrations 2, 12 | Same rules for budgets, applications and OD items |
| `attendance_sessions`, `attendance_records`, `check_in()` (QR), `mark_attendance_manual()` | migration 9 | Extended with check-out so a single scan is not treated as full attendance |
| `od_requests`, `request_od()`, `decide_od()`, `can_review_od()`, `platform_settings.od_reviewer_roles` | migration 9 | Extended to per-class items; reviewer roles setting kept |
| `_timetable_conflict()` (IST, half-open intervals, lunch excluded) + shared fixture tests | migrations 8, 13, 14 | Finds the classes that overlap the *verified* participation window |
| `write_audit()`, `notify()` (deduplicated, internal only) | migration 5 | All new workflows |
| Private-by-default RLS + explicit column grants | migrations 6, 7 | Same approach for every new table |
| Storage bucket pattern with per-path policies | migration 12 (`event-media`) | New **private** bucket for supporting documents |
| PGlite DB test harness, security audit test (pins callable functions) | `tests/db/` | Every new function is added to the pinned list deliberately |

What does **not** exist yet: any export/Excel code, any upload of documents,
any check-out, any budget data, any volunteer data, any application tables.
There are no Edge Functions; all server logic is in Postgres functions.

---

## 3. Permission matrix

✅ allowed · 🔸 own / own club only · ❌ never · 📄 summary only (no class details)

| Action | Student | Organizer (club lead/coord.) | DSA | DSA head | Admin |
|---|---|---|---|---|---|
| Submit role request (organizer for an existing club) | ✅ | ✅ (for another club) | ❌ | ❌ | ❌ |
| Request DSA / Admin role through the form | ❌ | ❌ | ❌ | ❌ | ❌ |
| Decide role requests | ❌ | ❌ | ❌ | ❌ | ✅ (not own) |
| Appoint DSA / Admin (existing Users & roles tab, now with a mandatory appointment reference) | ❌ | ❌ | ❌ | ❌ | ✅ |
| Submit new-club application | ✅ | ✅ | ❌ | ❌ | ❌ |
| Decide club applications / create the club | ❌ | ❌ | ❌ | ❌ | ✅ |
| Enter event budget | ❌ | 🔸 while draft / changes requested | 🔸 DSA-office events | 🔸 | ❌ |
| Approve event + budget (up to the DSA limit) | ❌ | ❌ | ✅ (not own) | ✅ | ❌ |
| Record finance sign-off above the DSA limit | ❌ | ❌ | ❌ | ❌ | ✅ (see open decision D2) |
| Invite / remove volunteers | ❌ | 🔸 approved/published events | 🔸 DSA-office events | 🔸 | ❌ |
| Accept / decline a volunteer invitation | 🔸 own | 🔸 own | ❌ | ❌ | ❌ |
| Confirm volunteer duty actually done | ❌ | 🔸 | 🔸 | 🔸 | ❌ |
| Check in / check out attendees | ❌ | 🔸 | 🔸 | 🔸 | ❌ |
| Start an OD claim and pick missed classes | 🔸 own, after verification | 🔸 own | ❌ | ❌ | ❌ |
| See a student's class list inside an OD claim | 🔸 own | ❌ | ✅ (OD reviewer) | ✅ | ✅ (read) |
| See OD status for own event's students | ❌ | 📄 count + status | ✅ | ✅ | ✅ |
| Decide OD, class by class | ❌ | ❌ | ✅ (not own) | ✅ | ❌ (unless added to `od_reviewer_roles`) |
| Download event Excel report | ❌ | 🔸 own club's events, 📄 OD sheet | ✅ all events | ✅ | ✅ |
| Download admin cross-event overview | ❌ | ❌ | ❌ | ❌ | ✅ |
| Read supporting documents | 🔸 own | 🔸 own uploads | ✅ for events they review | ✅ | ✅ applications |

---

## 4. Status vocabulary (shared by all applications)

One new enum, `application_status`, used by role requests and club
applications so the screens and filters behave the same way:

```
          ┌──────────────── withdraw (applicant) ───────────────┐
          │                                                     ▼
 draft ──submit──► submitted ──open──► under_review ──┬─approve─► approved   (final)
   ▲                  │                    │          ├─reject──► rejected   (final, reason required)
   │                  └──withdraw──────────┤          └─ask─────► changes_requested
   └───────────── resubmit after editing ◄─┘                         │
                                           ◄────── resubmit ─────────┘
                                                   withdrawn  (final)
```

Event proposals keep their existing `event_status` lifecycle; the budget
travels with the proposal (see the budget document). OD claims keep
`od_status` at the claim level and gain a per-class decision.

---

## 5. Notifications (what is and isn't sent)

| Trigger | Recipient | Message contains |
|---|---|---|
| Role request / club application submitted | all admins | reference number, applicant name, requested responsibility |
| Decision or "changes requested" on an application | applicant | reference, decision, reviewer remarks |
| Budget approved / reduced / needs finance sign-off | event managers | event title, approved total |
| Volunteer invited / removed / duty confirmed | the volunteer | event, responsibility, duty window |
| OD claim available (after verification) | the student | event title only |
| OD claim decided | the student | event title, number of periods approved / rejected |
| OD claim submitted | OD reviewers | event title, reference — **no subjects or class times** |

Timetable details (subjects, times) never appear in notifications.

---

## 6. Security risks and how the design closes them

| Risk | Control |
|---|---|
| Unauthorized role assignment | Applications tables have no UPDATE grant on `status`/decision columns; only `decide_role_request()` (admin, not own) changes them and calls the existing audited role change. `dsa`/`admin` are not in the requestable list (CHECK constraint, not just UI). |
| Club ownership hijack | Club application approval creates the club and lead membership in one transaction, `for update` lock on the application, unique `created_club_id`; case-insensitive unique club names. |
| Duplicate clubs | Unique index on `lower(trim(name))` for clubs *and* for open applications; approval re-checks under lock. |
| Budget tampering | Budget rows are writable only while the event is `draft`/`changes_requested`; totals computed by the database (generated columns), never trusted from the browser; approved budget frozen as an immutable snapshot; later changes create a new revision needing approval. |
| Volunteer impersonation | Only event managers invite; only the invited student can accept (`auth.uid()` check); duty confirmation only by a manager who is not the volunteer. |
| Fake attendance | Check-in already needs an open session and a valid pass; new check-out uses the same rules; organizers cannot verify themselves; revocation already exists and is audited. |
| Single scan treated as full attendance | Participation window = check-in → check-out (or manager-confirmed end), clipped to the event. No check-out and no confirmation ⇒ no OD claim. |
| Duplicate OD | Unique index on (student, class date, class start) across **all** active OD items, so the same class can't be claimed twice through two events or as both attendee and volunteer. |
| OD for attended classes | Student must declare each selected class was missed; claims are flagged **unverified** because CampusSync has no official class-attendance data; reviewers decide each period. |
| Cross-club data access | All reads go through RLS / `manages_event()`; report RPCs re-check the caller per event. |
| Excessive export | Report data comes from one SECURITY DEFINER function per report that returns only the columns the caller's role may see. No service-role key in the browser. |
| Spreadsheet formula injection | Every user-supplied text cell is written as a string; values starting with `= + - @` tab or CR are prefixed with `'`. |
| Malicious uploads | Private bucket, PDF/JPG/PNG only, 5 MB limit, path must start with the uploader's id, signed URLs only for authorized readers. |
| Audit gaps | Every decision function writes `audit_logs` (already append-only by trigger). |

---

## 7. Migration plan (each one small and separately testable)

All new; **no existing migration file is edited.** Numbering continues from 14.

| # | File (proposed) | Contents | Depends on |
|---|---|---|---|
| 15 | `20261201000100_applications_and_documents.sql` | `application_status` enum, `role_requests`, `club_applications`, `club_application_members`, reference numbers, private `application-docs` bucket, submit / withdraw / decide functions, admin appointment reference | 1–14 |
| 16 | `20261201000200_event_budgets.sql` | `event_budget_items`, budget columns on events, `event_budget_revisions`, budget checks inside `submit_event` / `review_event`, finance threshold setting | 15 (doc bucket) |
| 17 | `20261201000300_event_volunteers.sql` | `volunteer_role` enum, `event_volunteers`, invite / respond / remove / confirm-duty functions, overlap exclusion | 16 |
| 18 | `20261201000400_attendance_check_out.sql` | `checked_out_at`, `participation_confirmed_until`, check-out function, participation-window helper | 17 |
| 19 | `20261201000500_class_specific_od.sql` | OD claim columns, `od_request_items`, start/submit/decide-per-item functions, retirement of pre-event `request_od` | 18 |
| 20 | `20261201000600_reports.sql` | `event_report(event_id)` and `admin_overview_report(from, to)` | 15–19 |

Each migration gets its own `tests/db/*.test.js` file and a row in
`supabase/verify_setup.sql`, and is applied to the hosted database **only
after you review it**.

---

## 8. Frontend changes (summary)

| Area | Change |
|---|---|
| Student home / new **My applications** page | Request role, Apply to create club, list of own applications with status, printable copy |
| Student home | My volunteer assignments (accept/decline), OD claims ready to file, OD history |
| Organizer console | Budget & Resources step in the proposal form; budget status; Volunteers tab per event; check-out + "confirm participation"; Download Excel |
| DSA desk | Budget panel in proposal review; per-class OD review with evidence; Download Excel |
| Admin console | New tabs: Role requests, Club applications; Reports (overview workbook); appointment reference when giving DSA/Admin |
| Printable documents | One shared `FormalDocument` layout with a print stylesheet; "Print / Save as PDF" uses the browser's print dialog (no PDF library) |
| Excel | `exceljs` loaded only when a download is clicked |

---

## 9. Testing plan (maps to Feature 9)

| # | Requirement | Test file (proposed) |
|---|---|---|
| 1–3 | Role requests, admin decision, unauthorized grants blocked | `tests/db/role_requests.test.js` |
| 4–6 | Club proposals, approval creates exactly one club, rejection creates none | `tests/db/club_applications.test.js` |
| 7–8 | Budget totals, approved budget frozen, revision needs approval | `tests/db/event_budgets.test.js` |
| 9–10 | Volunteers only on authorized events, acceptance | `tests/db/volunteers.test.js` |
| 11–15 | Verification gates OD, per-class claims, declared-attended classes excluded, duplicate approvals blocked, partial/full overlaps | `tests/db/class_od.test.js` (+ shared fixture cases) |
| 16 | Organizers can't read unrelated student records | each file + `auth_rls.test.js` |
| 17–18 | Workbook rows/totals and role-restricted content | `tests/db/reports.test.js` + `web/src/lib/report.test.ts` (opens the generated `.xlsx` and checks cells) |
| 19 | Audit entries | each file |
| 20 | Existing registration, auth, QR | existing suites must stay green; `security_audit.test.js` updated deliberately |

Plus browser checks on desktop and phone width. Sample-mode screens are
labelled as demos and are **not** counted as proof that database operations
work — only the PGlite DB tests and real signed-in checks are.

---

## 10. Decisions I need from you before Phase C

| # | Question | My recommendation |
|---|---|---|
| D1 | The current OD flow is filed **before** the event for the whole clash. The new flow is filed **after** verified attendance, per class. Replace the old flow? | **Yes, replace.** Existing pending requests stay valid and reviewable as "legacy" until decided; new requests use the new flow only. |
| D2 | There is no finance role. Who approves large budgets? | A setting `budget_dsa_limit_inr` (e.g. ₹50,000). Up to it, DSA approval is final. Above it, the event can be approved but the budget shows **"Awaiting finance sign-off"** until an admin records the finance office's reference number. No new role. |
| D3 | Who reviews OD? | Keep `od_reviewer_roles` (today: DSA). No faculty role is added. |
| D4 | Official class attendance isn't available. | Treat every claim as **student-declared, unverified**; reviewers see that flag. The tables leave room to import official attendance later. |
| D5 | How is full participation proven when there's only a check-in scan? | Add **QR check-out** (second scan) and a manager action **"confirm participation until …"** for a group. No check-out and no confirmation ⇒ no OD claim. |
| D6 | Can a student be a volunteer on an event they also registered for? | Yes. OD is computed from the union of both verified windows; each class can be claimed once. |
| D7 | Excel generation | **Client-side `exceljs`**, lazy-loaded, fed by role-checked database functions. No server key in the browser. |
| D8 | Supporting documents | Private Storage bucket, PDF/JPG/PNG, max 5 MB, max 3 files per application. |
