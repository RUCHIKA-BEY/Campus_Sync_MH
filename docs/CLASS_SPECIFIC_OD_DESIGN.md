# Class-specific On-Duty after verified participation (Feature 5)

Status: **design for review — not built.** Overview and shared rules:
[ADMINISTRATIVE_WORKFLOWS.md](ADMINISTRATIVE_WORKFLOWS.md).

## 1. In plain language

**Today:** a student asks for OD *before* the event. The request covers
every class the event clashes with, as one yes/no decision.

**Proposed:** OD is about **classes actually missed because of verified
participation**.

1. The student takes part (registered attendee) or works (volunteer).
2. The organizer verifies it: QR **check-in and check-out**, or a group
   "confirm participation until 5:00 PM", or confirmed volunteer duty.
3. After the event (or duty) ends, an **OD claim** opens for that student.
4. CampusSync lists only the student's classes that overlap the *verified*
   window — not the whole day, not the whole event.
5. The student ticks the classes they actually missed and declares it.
6. The DSA approves or rejects **each class period** separately.

Nothing is approved automatically, and attending an event never turns into a
full-day OD.

## 2. Worked example (from the requirement)

```
Timetable (Tuesday)                         Verified participation 11:00 → 14:00
 09:00–10:00  Mathematics        ──────     no overlap → not listed
 10:00–11:00  Data Structures    ──────     touches at 11:00, half-open → not listed
 11:00–12:00  DBMS               ██████     overlap 60 min → listed
 12:00–13:00  Lunch              ░░░░░░     lunch is never a class (migration 13) → not listed
 13:00–14:00  Computer Networks  ██████     overlap 60 min → listed
```

The claim form lists **DBMS** and **Computer Networks** only. If the student
says they still attended DBMS, they untick it (or mark "attended") and it is
not claimed. The result is at most 2 periods, never a full day.

Overlap uses the existing `_timetable_conflict` rule (IST, half-open
intervals `start < class_end AND end > class_start`, lunch excluded,
term-aware), now applied to the verified window instead of the advertised
event time. It is already covered by the shared fixture tests, which will gain
these cases.

## 3. What counts as "verified participation"

| Basis | Window used | Source |
|---|---|---|
| Attendee | `[max(check-in, event start), min(check-out or confirmed-until, event end))` | `attendance_records` (+ new columns) |
| Volunteer | `[verified_starts_at, verified_ends_at)` | `event_volunteers` after `confirm_volunteer_duty` |
| Both | union of the two windows | — |
| Check-in only, no check-out, no confirmation | **none** → no claim | A single scan is not proof of staying |
| Attendance revoked / volunteer no-show | none | existing `revoke_attendance` / new no-show |

Migration 18 adds to `attendance_records`:
`checked_out_at`, `check_out_method`, `participation_confirmed_until`,
`confirmed_by` — with checks (check-out after check-in, inside the event,
confirmer ≠ student). New functions: `check_out(event, pass)` (QR, needs an
open session like check-in) and `confirm_participation(event, registration_ids[], until)`
for managers.

## 4. Data model (migration 19)

Extends, rather than replaces, `od_requests`:

```
od_requests (new columns)
  reference              text unique  'CS-OD-YYYY-NNNNN'
  basis                  text check in ('participant','volunteer','both','legacy')
  volunteer_id           uuid → event_volunteers (nullable)
  verified_starts_at, verified_ends_at   timestamptz   -- snapshot at claim time
  declaration_accepted   boolean
  attendance_evidence    text check in ('student_declared','official_record')  default 'student_declared'
  submitted_at
  (status keeps od_status; a new value 'draft' is added; 'partially_approved' derived from items)

od_request_items
  id, od_request_id → od_requests (cascade)
  student_id                                  -- copied, for the uniqueness rule below
  timetable_slot_id → timetable_slots (set null)
  subject_name, course_code, room             -- snapshot: the timetable may be edited later
  class_date date, class_starts_at, class_ends_at timestamptz
  overlap_starts_at, overlap_ends_at, overlap_minutes
  student_declaration  text check in ('missed','attended')   -- only 'missed' rows are claimed
  decision             text check in ('pending','approved','rejected') default 'pending'
  decided_by, decided_at, decision_note

  unique (student_id, class_date, class_starts_at)
    where student_declaration = 'missed' and decision in ('pending','approved')
  -- the same class can't be claimed twice: not via two events, not as attendee + volunteer
```

`registration_id` on `od_requests` becomes nullable (volunteers may not be
registered); a check requires either a registration or a volunteer row.
`od_requests_one_active` stays (one active claim per registration).

## 5. Functions

| Function | Who | What it does |
|---|---|---|
| `od_claim_options(event)` | student | Returns the verified window(s) and the overlapping classes with overlap minutes, or the reason no claim is possible ("not checked out yet", "event not finished", "no overlapping classes", "timetable not configured for that date"). Reads **only the caller's** timetable. |
| `submit_od_claim(event, items[], reason, declaration)` | student | Re-computes the classes server-side (the browser's list is not trusted); accepts only slots that are in that list; each needs `missed`/`attended`; ≥ 1 `missed`; reason ≥ 10; declaration true; event `od_eligible` **or** student was a confirmed volunteer; event completed (or duty ended); claim window open for `od_claim_days` (setting, default 7). Notifies reviewers without class details. |
| `withdraw_od_claim(id)` | student | While every item is still pending. |
| `decide_od_items(id, decisions jsonb, note)` | OD reviewer, not the student | Per-item approve/reject; rejection notes ≥ 10 chars; whole-claim status derived (`approved` / `rejected` / partially). Locks the student's other active items to prevent a racing duplicate approval. Audits each item. |
| `get_od_review(id)` | OD reviewer | Claim + event approval status + registration/volunteer row + check-in/out or duty evidence + items + the student's previous OD for the same event/classes. |
| `organizer_od_summary(event)` | event manager | Per student: claim status and **number** of periods — no subjects or times. |
| `request_od` (existing) | — | Kept for already-pending legacy requests; new calls are refused with a message pointing to the new flow (decision D1). |

## 6. Attendance-of-class rule

CampusSync has **no official class attendance data**. So it never claims to
know whether a class was attended:

* The student declares, per class, *missed* or *attended*.
* Every claim is labelled **"Student-declared · not verified against class
  attendance"** for the reviewer.
* `attendance_evidence = 'official_record'` is reserved for a future import
  of official attendance; when such data exists, a class recorded as attended
  is **not selectable** at all.
* An overlap alone never marks a class as missed.

## 7. The formal OD application (printable)

Same shared document layout as the other forms:

* Header: CampusSync banner, "Event Participation / On-Duty Application", reference, dates.
* Student: full name, registration no., department, academic year.
* Event: name, reference, organizing club, date, venue, DSA approval status.
* Participation: **Participant / Volunteer / Both**, verified window, verified by (role only).
* Table of claimed classes: subject, code, date, scheduled time, overlap, declaration.
* Total requested OD class periods; reason; student declaration + timestamp.
* Organizer verification box (window and method, filled by the system).
* Academic / DSA decision box per class: Approved / Rejected, reviewer, date, remarks.

## 8. Privacy

| Who | Sees |
|---|---|
| Student | Own claims, items and decisions |
| OD reviewer (DSA by default) | Full claim incl. classes, for review |
| Admin | Read-only, for audits |
| Organizer | Only `organizer_od_summary`: status + count of periods; never subjects, times or the timetable |
| Notifications | Event title and counts only |

## 9. UI

* **Student → My events / event page**: after verification, a card
  "OD claim available until 22 Dec" → class checklist (subject, code, date,
  time, overlap bar, Missed / Attended toggle), reason, declaration, preview of
  the formal document, Submit.
* **Student home**: Pending OD claims, OD history (approved / rejected per period).
* **DSA desk → OD queue**: claim list with reference, event, basis,
  periods, "unverified" badge; detail view with evidence and per-class
  Approve / Reject + note; "Approve all listed" helper still decides each item.
* **Organizer console**: check-out scanning, "Confirm participation until…",
  OD summary counts.

## 10. Tests (tests/db/class_od.test.js + shared fixture cases)

* No claim before the event ends, without check-out/confirmation, after revocation, or for a no-show volunteer.
* The example above: exactly DBMS and Computer Networks listed; Mathematics, Data Structures and Lunch never.
* Partial overlap (class 11:30–12:30, participation until 12:00) listed with 30 minutes; full overlap listed with full length.
* Items not in the server-computed list are rejected; `attended` items are stored but never approved.
* Same class claimed through a second event, or as attendee + volunteer → 23505.
* Two reviewers approving the same class concurrently → only one succeeds.
* Reviewer can't decide own claim; student can't decide; organizer can't read items.
* Legacy pending requests remain decidable; new `request_od` calls refused.
* Audit entries for submit, withdraw, each item decision.
