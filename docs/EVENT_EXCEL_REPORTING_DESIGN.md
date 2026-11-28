# Event-wise Excel reports (Feature 6)

Status: **design for review — not built.** Overview and shared rules:
[ADMINISTRATIVE_WORKFLOWS.md](ADMINISTRATIVE_WORKFLOWS.md).

## 1. In plain language

On each event, authorized people get a **Download Excel report** button. It
produces a real Excel workbook (`.xlsx`) with one sheet per topic — summary,
budget, registrations, attendance, volunteers, OD, approvals — built from the
live database at the moment of download. Admins also get one overview
workbook across all events.

What a person sees in the file depends on who they are, and that is decided
by the database, not by the button.

## 2. How it works

```
 Browser                                        Postgres (Supabase)
 ─────────────────────────────                  ─────────────────────────────────────────
 Click "Download Excel"  ──rpc('event_report', {event_id})──►  SECURITY DEFINER function
                                                               • who is calling? (auth.uid())
                                                               • manages_event / DSA / admin?
                                                               • builds JSON with only the
                                                                 sheets + columns allowed
 ◄──────────────── JSON (rows) ─────────────────────────────
 import('exceljs') (loaded only now)
 build workbook: styles, widths, filters, freeze, formulas
 save as CampusSync-<event>-<date>.xlsx
```

* **No service-role key** in the browser — the user's own session calls the function.
* **Library:** `exceljs` (MIT, writes genuine Office Open XML with styles,
  number formats, auto-filters, frozen panes and formulas). Loaded with a
  dynamic `import()` so it doesn't slow down normal pages. Alternative
  considered: SheetJS Community Edition — its npm package is outdated and
  current releases are distributed from its own CDN, so it is not recommended
  here.
* The JSON → workbook step is a pure function (`web/src/lib/report.ts`), so a
  Vitest test can build a workbook, read it back and check every cell.

## 3. Who gets what

| Sheet | Event's organizers | DSA (OD reviewer) | Admin |
|---|---|---|---|
| 1 Event summary | ✅ | ✅ | ✅ |
| 2 Budget | ✅ | ✅ | ✅ |
| 3 Registrations | ✅ name, reg. no., department, year, status, times | ✅ | ✅ |
| 4 Attendance | ✅ | ✅ | ✅ |
| 5 Volunteers | ✅ | ✅ | ✅ |
| 6 OD requests | 📄 reference, student, status, **number** of periods | ✅ incl. subject, class date and time, decisions | ✅ |
| 7 Approvals | ✅ event + budget decisions (reviewer name), OD counts | ✅ | ✅ |

Not included for anyone: e-mail addresses and phone numbers (not needed for
the purpose), timetable rows that were not claimed, other events' data.
Organizers of club A calling `event_report` for club B's event → 42501.

## 4. Workbook layout

Common formatting on every sheet:

* Row 1: sheet title (bold, merged), row 2: "Generated <date time IST> by <role> · CampusSync"; header row 4 in plum with ivory text.
* **Frozen** panes below the header row; **auto-filter** on the header row.
* Column widths set per column (readable, no `#####`).
* Dates `dd-mmm-yyyy`, times `hh:mm AM/PM`, timestamps `dd-mmm-yyyy hh:mm` — written as real Excel dates in IST.
* Money: `[$₹-4009] #,##,##0.00` (Indian grouping).
* Totals rows use **formulas** (e.g. `=SUM(G5:G18)`), so edits in Excel recalculate.
* Sheet names: `Summary`, `Budget`, `Registrations`, `Attendance`, `Volunteers`, `OD Requests`, `Approvals`.
* Empty sheets still have headers and a "No records" line — never invented rows.

### Sheet columns

| Sheet | Columns |
|---|---|
| Summary | Field / Value pairs: Event ID, Title, Club, Organizer(s), Category, Date, Time, Venue, Status, Approved by / on, Capacity, Registered, Attended (verified), Volunteers (completed), OD periods approved, Budget status, Approved university amount |
| Budget | # · Category · Description · Qty · Unit cost (₹) · Line total (₹) · Approved (₹) · Revision; then Estimated total, Sponsorship, Club funds, Requested from university, Approved, Finance reference — totals as formulas |
| Registrations | Reg. no. · Name · Department · Year · Status · Registered at · Cancelled at · Clash at registration · Clash minutes |
| Attendance | Reg. no. · Name · Checked in · Check-in method · Checked out · Confirmed until · Verified window (min) · Status (verified / revoked / not attended) |
| Volunteers | Reg. no. · Name · Responsibility · Planned start · Planned end · Status · Verified start · Verified end · Verified by |
| OD Requests | Reference · Reg. no. · Name · Basis · Subject · Code · Class date · Class time · Overlap (min) · Declaration · Evidence · Decision · Reviewer · Remarks *(organizer copy: Reference · Reg. no. · Name · Basis · Periods claimed · Periods approved · Status)* |
| Approvals | When · Action (event submitted / approved / budget approved / finance sign-off / OD decided …) · By · Note — from `audit_logs` for this event and its OD/budget rows |

### Admin overview workbook

`admin_overview_report(from, to)` → sheets **Events** (one row per event with
counts and money), **Budgets** (requested vs approved per club),
**Applications** (role and club applications with status and dates),
**OD summary** (per event: claims, periods approved/rejected — no student
class details).

## 5. Safety rules

* **Formula injection:** every value from users (titles, names, notes,
  descriptions) is written as a string cell; if it begins with `=`, `+`, `-`,
  `@`, tab or carriage return it is prefixed with `'`. Only our own totals
  are formulas.
* **Current data only:** no caching; the function reads committed rows at call time.
* **Audit:** each download writes `report.event_export` / `report.admin_export`
  with the event id and the caller's role (not the content).
* **Size:** limited to one event (or a date range ≤ 1 year for admins).

## 6. Tests

* `tests/db/reports.test.js`: organizer of the event gets sheets 1–7 with the
  summary OD sheet; organizer of another club → 42501; student → 42501; DSA
  gets class-level OD; no e-mail/phone fields anywhere; counts match the
  tables; download is audited.
* `web/src/lib/report.test.ts`: build a workbook from a fixture JSON, re-open
  it with `exceljs`, and check sheet names, header row, frozen pane, filter
  range, number formats, `SUM` formulas and their cached results, and that a
  name like `=HYPERLINK(...)` is stored as text.
