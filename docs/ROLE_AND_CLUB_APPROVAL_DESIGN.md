# Role requests and new-club applications (Features 1 & 2)

Status: **design for review — not built.** Overview and shared rules:
[ADMINISTRATIVE_WORKFLOWS.md](ADMINISTRATIVE_WORKFLOWS.md).

## 1. In plain language

Everyone who signs up is a **student**. That is deliberate: nobody can sign up
as an organizer. Today the only way to become an organizer is for an admin to
change your role and add you to a club, and the admin has no record of *why*.

This feature adds two formal forms, like the paper forms a university office
uses:

* **Application for Responsibility** — "Please make me the coordinator of the
  Coding Club." An admin reads it and approves or rejects it. Approving it does
  two things at once, inside the database: sets the role to `organizer` and adds
  the club membership.
* **Application to Establish a New Club** — "We want to start a Robotics
  Club." An admin approves it, and only then does a real club appear, with the
  proposed lead already in charge.

Both forms get a reference number (for example `CS-RR-2026-00042`), can be
printed or saved as PDF, and keep their whole history.

## 2. Reused vs new

| Need | Reuse | New |
|---|---|---|
| Change a user's role | `admin_set_user_role()` logic (audited, notifies, blocks self-change) | Internal helper `_grant_organizer()` called by the decision function, so the same audit entry `role.change` is written |
| Make someone a club lead/coordinator | `club_members` + `is_club_manager()` | Inserted by the decision function, not by the browser |
| Create a club | `clubs` table (admin-only RLS) | Created by `decide_club_application()` |
| Audit + notify | `write_audit()`, `notify()` | — |
| Appoint DSA/Admin | Existing Users & roles tab | Mandatory **appointment reference** (office order no.) + reason, stored in the audit metadata |

## 3. Data model (migration 15)

```
application_status enum:
  draft | submitted | under_review | changes_requested | approved | rejected | withdrawn

role_requests
  id                    uuid pk
  reference             text unique  -- 'CS-RR-' || year || '-' || lpad(seq, 5, '0'), set on first submit
  applicant_id          uuid → profiles           (always auth.uid(); never from the form)
  -- snapshot of applicant details AT SUBMISSION (the profile may change later)
  applicant_name        text
  applicant_email       text      -- must be the account's email
  registration_or_employee_no text
  department_id         uuid → departments
  role_at_submission    app_role  -- copied from the profile by the database ("current_role" is a reserved word)
  requested_role        app_role  check (requested_role = 'organizer')   ← DSA/Admin impossible
  club_id               uuid → clubs (active)
  requested_membership  membership_role check in ('lead', 'coordinator')
  proposed_responsibility text  (2–200)
  statement_of_purpose  text  (50–3000)
  supporting_info       text  (≤ 2000)
  declaration_accepted  boolean  -- must be true to submit
  status                application_status default 'draft'
  submitted_at, reviewed_by, reviewed_at, decision_remarks
  granted_membership    membership_role  -- what the admin actually gave (may be lower)
  created_at, updated_at

role_request_documents / club_application_documents
  id, application_id, storage_path, file_name, mime_type, size_bytes, uploaded_at

club_applications
  id, reference ('CS-CA-…'), applicant_id
  proposed_name         text   -- unique (case-insensitive) among clubs AND open applications
  proposed_short_name   text   check ~ '^[A-Z0-9]{1,4}$' (same rule as clubs)
  category_id, department_id
  purpose_and_objectives, planned_activities, annual_activity_plan  text
  proposed_lead_id      uuid → profiles (student or organizer)
  faculty_mentor_name, faculty_mentor_email, faculty_mentor_department   (optional by setting)
  estimated_initial_budget numeric(12,2) ≥ 0
  declaration_accepted, status, submitted_at, reviewed_by, reviewed_at, decision_remarks
  created_club_id       uuid unique → clubs   -- set exactly once, on approval

club_application_members
  application_id, student_id, role_in_club text, confirmed_at   -- founding members
```

Privacy: applicants read their own rows; admins read all; nobody else.
Browsers get `insert`/`update` only on the content columns while the row is
`draft` or `changes_requested` (RLS `with check`). Status, reviewer, remarks,
`created_club_id` and `reference` have **no** update grant.

## 4. Functions

| Function | Who | What it does |
|---|---|---|
| `submit_role_request(id)` | applicant | Validates fields, checks declaration, re-copies name/email/role from the profile, rejects if an open request for the same club already exists, assigns the reference, `status = submitted`, notifies admins, audits `role_request.submit` |
| `withdraw_role_request(id)` | applicant | Only from `draft/submitted/under_review/changes_requested` |
| `start_role_request_review(id)` | admin | `submitted → under_review` |
| `decide_role_request(id, decision, remarks, granted_membership)` | admin, not the applicant | `approve`: locks the row, checks the club is still active, sets the role to `organizer` if it isn't already (never *lowers* a DSA/admin), inserts or upgrades the `club_members` row, records `granted_membership`; `reject` and `request_changes` need remarks ≥ 10 chars. Audits + notifies. |
| `submit_club_application(id)` etc. | applicant | Same pattern; duplicate-name check against clubs and other open applications |
| `decide_club_application(id, decision, remarks, short_name?)` | admin | `approve` in **one transaction**: lock the application, re-check the name is free, insert the club (`status = 'active'`), make the proposed lead `organizer` + `lead` member, add founding members as `member`, set `created_club_id`. A second approval attempt finds `status = approved` and stops, so a club can never be created twice. `reject`/`request_changes` create nothing. |
| `admin_set_user_role(...)` (changed signature, old one kept as a wrapper during transition) | admin | Requires `p_reason` and, for `dsa`/`admin`, `p_appointment_reference` |

## 5. Status transitions

| From | Action | To | By |
|---|---|---|---|
| draft | submit | submitted | applicant |
| submitted | open | under_review | admin |
| submitted / under_review | approve · reject · request changes | approved · rejected · changes_requested | admin |
| changes_requested | edit + resubmit | submitted | applicant |
| draft / submitted / under_review / changes_requested | withdraw | withdrawn | applicant |
| approved / rejected / withdrawn | — | final | — |

Enforced by a trigger (like the existing `enforce_event_transition`), so even an
admin's direct table write can't skip a step.

## 6. Form fields

### Application for Responsibility (role request)

| Section | Field | Source | Rule |
|---|---|---|---|
| Applicant | Full name, university email, registration / employee no., department | profile (read-only on the form; "Edit profile" link) | must be complete to submit |
| | Current role | profile | read-only |
| Responsibility | Requested role | fixed: **Organizer** | DSA/Admin not offered — note explains appointment process |
| | Club | active clubs list | required |
| | Position | Club lead · Coordinator | required |
| | Proposed responsibility | text | 2–200 chars |
| Statement | Reason for requesting access | textarea | 50–3000 chars |
| | Supporting information | textarea | optional, ≤ 2000 |
| | Documents | upload | optional, ≤ 3 files, PDF/JPG/PNG, ≤ 5 MB each |
| Declaration | "I confirm the information is true and that I hold this responsibility in the club…" | checkbox | required |
| System | Reference no., submission timestamp, decision, reviewer, remarks | database | read-only |

### Application to Establish a New Club

| Section | Field | Rule |
|---|---|---|
| Proposed club | Name, short name (≤ 4 capitals), category, department/campus affiliation | name unique (case-insensitive) |
| Purpose | Objectives, planned activities, annual activity plan (by month/term) | 50–3000 chars each |
| People | Proposed student lead (search by reg. no.), founding members (≥ 3 by setting `club_min_founders`), faculty mentor (name, department, email) | lead must be an active account |
| Budget | Estimated initial budget (INR) | ≥ 0, ≤ setting limit |
| Documents | Constitution / mentor consent letter | as above |
| Declaration | checkbox | required |

## 7. Printable document

Both use one shared layout (see the preview): CampusSync banner, document
title, reference and dates block, numbered sections, the statement, the
declaration with the applicant's name and timestamp, and an **"For office
use"** box with Decision, Reviewer, Date and Remarks — filled from the
database once decided, ruled lines while pending. A print stylesheet hides the
app chrome; *Print / Save as PDF* uses the browser's print dialog, so the PDF
is always the submitted record, not a separate template.

## 8. Admin console

New tabs **Role requests** and **Club applications**: filter by status,
open an application (full document view + documents + history timeline),
buttons *Start review*, *Approve*, *Request changes*, *Reject* (remarks
required for the last two). For club applications the panel also shows
**possible duplicates** (similar existing club names and other open
applications).

## 9. Tests (tests/db/role_requests.test.js, club_applications.test.js)

* Student submits an organizer request → admin approves → role is `organizer`,
  membership exists, audit `role_request.approve` + `role.change`, applicant notified.
* Requesting `dsa`/`admin` fails at the table (CHECK), not only in the UI.
* A student, organizer or DSA calling `decide_role_request` → 42501.
* Admin can't decide their own request; direct `update ... set status` → permission denied.
* Approving for an inactive club fails; approving twice fails.
* Approving never lowers a DSA/admin's role.
* Club application approval creates exactly one club + lead; second approve fails;
  rejection creates none; duplicate name (different case) blocked at submit and at approval.
* Applicant can't read another applicant's application or documents.
