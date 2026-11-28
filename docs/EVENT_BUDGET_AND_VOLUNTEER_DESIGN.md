# Event budgets and volunteers (Features 3 & 4)

Status: **design for review — not built.** Overview and shared rules:
[ADMINISTRATIVE_WORKFLOWS.md](ADMINISTRATIVE_WORKFLOWS.md).

---

# Part 1 — Budget & Resources

## 1. In plain language

When a club proposes an event, it will also say **what it will cost and who
pays**: a list of items (category, description, quantity × unit cost), where
the money comes from (sponsors, club funds) and how much it asks the
university for. The database does the arithmetic, so a total can't be
"adjusted" in the browser. The DSA sees the budget next to the proposal and
can approve it as asked, approve a smaller amount, or send it back.

Once approved, the budget is **frozen**. If the club later needs more money
or changes items, it files a *revision*; the approved figures stay in force
until the revision is approved too.

## 2. Reused vs new

| Need | Reuse | New |
|---|---|---|
| Proposal lifecycle and who reviews | `events.status`, `submit_event`, `start_event_review`, `review_event`, DSA-head rule, no self-review | Budget checks added inside those functions |
| Editing only while the proposal is editable | Existing column grants + RLS for events in `draft` / `changes_requested` | Same rule for budget rows |
| Audit / notify | `write_audit`, `notify` | — |
| Documents | — | Quotations attached through the private document bucket (migration 15) |

## 3. Data model (migration 16)

```
budget_category enum:
  venue_equipment | food_refreshments | printing_publicity | materials_supplies
  | prizes_certificates | guest_speakers | miscellaneous

event_budget_items
  id, event_id → events (cascade)
  revision_no       int  default 0           -- 0 = original proposal
  category          budget_category
  description       text (2–200)
  quantity          numeric(10,2) > 0
  unit_cost         numeric(12,2) ≥ 0        -- INR
  line_total        numeric(14,2) generated always as (round(quantity * unit_cost, 2)) stored
  approved_amount   numeric(14,2) null       -- set only by the reviewer; ≤ line_total
  sort_order        smallint

events (new columns)
  sponsorship_amount        numeric(14,2) default 0 ≥ 0
  club_funds_available      numeric(14,2) default 0 ≥ 0
  university_amount_requested numeric(14,2) default 0 ≥ 0
  funding_source_note       text
  budget_justification      text
  additional_resources      text              -- AV, furniture, security, transport…
  budget_status             text check in ('not_required','proposed','approved',
                             'approved_reduced','awaiting_finance','rejected')
  approved_university_amount numeric(14,2)     -- reviewer only
  budget_approved_by, budget_approved_at

event_budget_snapshots                      -- immutable, insert-only (trigger blocks update/delete)
  id, event_id, revision_no, items jsonb, totals jsonb, decision text,
  approved_university_amount, decided_by, decided_at, remarks, finance_reference

event_budget_revisions
  id, event_id, revision_no, reason text (≥ 20), status (submitted|approved|rejected),
  requested_by, requested_at, decided_by, decided_at, remarks
```

**Derived totals** (view `event_budget_totals`, never stored from the browser):

| Figure | Formula |
|---|---|
| Estimated total cost | Σ `line_total` of the current revision |
| External funding | `sponsorship_amount` + `club_funds_available` |
| Requested from university | `university_amount_requested` |
| **Check** | requested ≤ max(estimated total − external funding, 0) — enforced at submit |
| Approved total | Σ `approved_amount` (or `approved_university_amount`) |

All money is `numeric` (never floating point) and shown with Indian grouping:
`₹1,25,000.00` (`Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`).

## 4. Rules in the workflow

| Step | Rule |
|---|---|
| `submit_event` | If `university_amount_requested > 0` there must be ≥ 1 item and a justification of ≥ 30 chars; the requested-amount check above must pass. `budget_status` becomes `proposed` (or `not_required` when nothing is asked). |
| `review_event(..., 'approve')` | Requires a budget decision when one was proposed: approve as asked, or approve with per-item `approved_amount`s (status `approved_reduced`). A snapshot row is written. If the approved university amount > `platform_settings.budget_dsa_limit_inr`, status becomes `awaiting_finance` (decision D2); the event can still be approved, but the budget panel and report show it isn't final. |
| `admin_record_finance_signoff(event, reference, decision)` | Admin records the finance office's reference number and decision → `approved` / `rejected`. Audited. |
| After approval | Budget items, sponsorship and requested amount become read-only (RLS + trigger). Changes need `request_budget_revision(event, reason, items)` → new `revision_no`, DSA decides → new snapshot. Until then, the previous approved snapshot is the one in force. |
| `reopen_event` (existing) | A rejected / changes-requested proposal can be edited including its budget, as today. |

## 5. UI

* **Organizer proposal form** — a new "Budget & Resources" step: an editable
  item table (category select, description, qty, unit cost, live line total
  shown as a *preview* — the saved value comes from the database), funding
  fields, justification, extra resources, quotation upload, and a summary
  box (estimated total / external funding / requested / gap).
* **DSA review** — a budget panel beside the proposal: items, totals,
  requested contribution, documents; per-item "approved amount" inputs
  pre-filled with the request; the decision buttons are the existing ones.
* **Organizer event card** — budget status chip (Proposed, Approved,
  Approved – reduced, Awaiting finance, Rejected) and "Request budget revision".

---

# Part 2 — Event volunteers

## 6. In plain language

Volunteers are students who **work** at an event (registration desk, stage,
photography…), sometimes before it starts and after it ends. They are not the
same as attendees, but they may also miss classes.

An organizer invites a student for a specific job and a specific **duty
window** (for example 1:30–6:00 PM for setup, the event, and cleanup). The
student accepts or declines. After the event, the organizer **confirms the
duty actually done** (it may be shorter than planned). Only that confirmed
window can later support an OD claim — being invited, or even accepting,
gives no OD by itself.

## 7. Data model (migration 17)

```
volunteer_role enum:
  registration_desk | technical_support | stage_management | hospitality
  | venue_coordination | logistics | photography_media | event_support

volunteer_status enum:
  invited | accepted | declined | removed | completed | no_show

event_volunteers
  id, event_id → events, student_id → profiles
  responsibility      volunteer_role
  duty_notes          text (≤ 500)
  duty_starts_at, duty_ends_at   timestamptz
  status              volunteer_status default 'invited'
  invited_by, invited_at, responded_at, removed_by, removed_at, removal_reason
  verified_starts_at, verified_ends_at   -- set by confirm_volunteer_duty
  verified_by, verified_at
  constraint duty window inside [event.starts_at − setup_buffer, event.ends_at + cleanup_buffer]
     (settings volunteer_setup_hours = 4, volunteer_cleanup_hours = 3; never a whole day)
  constraint duty length ≤ setting volunteer_max_duty_hours (default 12)
  unique (event_id, student_id) where status in ('invited','accepted','completed')
  exclude using gist (student_id with =, tstzrange(duty_starts_at, duty_ends_at) with &&)
     where status in ('invited','accepted','completed')   -- no double-booked volunteers
```

## 8. Functions

| Function | Who | Rule |
|---|---|---|
| `invite_volunteer(event, student, role, start, end, notes)` | `manages_event(event)` | Event must be `approved` or `published` and not ended; student must be an active student account; window within the buffers; manager can't invite themselves. Notifies the student. |
| `respond_volunteer_invite(id, accept bool)` | the invited student only | Only from `invited`. |
| `update_volunteer_duty(id, start, end, role)` | manager | Only before the duty starts; the student must accept again if the window grows. |
| `remove_volunteer(id, reason)` | manager | Reason ≥ 10 chars; notifies. |
| `confirm_volunteer_duty(id, verified_start, verified_end)` | manager who is **not** the volunteer | After the duty ends; verified window inside the planned window; status → `completed`. Or `mark_volunteer_no_show(id)`. |
| `my_volunteer_assignments()` | student | Own rows with event title, role, windows, status. |

Every change is audited (`volunteer.invite`, `.accept`, `.decline`,
`.update`, `.remove`, `.confirm`, `.no_show`).

## 9. Volunteer + attendee

A student may hold both a registration and a volunteer assignment for the same
event (decision D6). The OD design uses the **union** of their verified
windows, and each class can be claimed only once, so there is no double credit.

## 10. UI

* **Organizer console → event → Volunteers tab**: roster table (name, reg. no.,
  responsibility, planned window, status chip, verified window), *Invite volunteer*
  dialog (search student, role, window presets "Setup + event", "Event only",
  "Event + cleanup"), bulk *Confirm duty as planned*, per-row adjust / no-show / remove.
* **Student → My volunteer assignments**: cards with event, role, window,
  Accept / Decline, and after the event the verified window and "OD claim available".

## 11. Tests (tests/db/event_budgets.test.js, volunteers.test.js)

* Line totals and summary figures are computed by the database (including
  fractional quantities, rounding to paise); a browser-supplied `line_total` is rejected.
* Requested amount larger than (total − external funding) blocks submission.
* After approval, item updates/deletes fail; a revision is required; the old
  snapshot stays the one in force until the revision is approved.
* Above the DSA limit the budget is `awaiting_finance`; only an admin can record sign-off.
* Volunteers: only managers of *that* event's club can invite; not for draft/rejected/
  completed events; only the student can accept; overlapping duties for one student
  rejected; a window outside the buffers rejected; confirmation by the volunteer
  themself rejected; all steps audited.
