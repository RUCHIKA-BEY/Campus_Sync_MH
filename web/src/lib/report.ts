// Event-wise and admin Excel reports (genuine .xlsx via exceljs).
// The DATA comes from event_report() / admin_overview_report(), which
// decide what the caller's role may see; this file only lays it out.
// buildEventWorkbook() is pure (no network), so tests can open the result.
import type ExcelJSNS from 'exceljs';
import { requireSupabase } from './supabase';

type ExcelJS = typeof ExcelJSNS;
type Row = Record<string, unknown>;
export interface EventReport {
  meta: { generated_at: string; role: 'organizer' | 'dsa' | 'admin'; od_detail: boolean };
  summary: Row & { title: string; event_id: string };
  budget: (Row & { items: Row[] }) | null;
  registrations: Row[]; attendance: Row[]; volunteers: Row[]; od: Row[]; approvals: Row[];
}
export interface OverviewReport { meta: { generated_at: string; from: string; to: string }; events: Row[]; applications: Row[] }

const IST = 330 * 60e3;
// Indian grouping (₹1,25,000.00) in Excel's own number format. Literal
// commas are quoted because exceljs drops backslash escapes when writing.
export const INR_FMT = '[>=10000000]"₹"##","##","##","##0.00;[>=100000]"₹"##","##","##0.00;"₹"#,##0.00';
const DATE_FMT = 'dd-mmm-yyyy';
const STAMP_FMT = 'dd-mmm-yyyy hh:mm AM/PM';
const TIME_FMT = 'hh:mm AM/PM';
const ROLE_LABEL = { organizer: 'Organizer copy', dsa: 'DSA copy', admin: 'Admin copy' } as const;

/** User text is always text: values that a spreadsheet could treat as a formula get a leading apostrophe. */
export function safeText(v: unknown): string {
  const s = v == null ? '' : String(v);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}
/** An instant as an Excel date showing campus (IST) wall-clock time. */
const istCell = (iso: unknown) => (typeof iso === 'string' && iso ? new Date(Date.parse(iso) + IST) : null);
const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
const label = (v: unknown) => (v == null ? '' : String(v).replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()));

interface Col { header: string; width: number; get: (r: Row) => unknown; fmt?: string; text?: boolean }

function sheet(wb: ExcelJSNS.Workbook, name: string, title: string, subtitle: string, cols: Col[], rows: Row[],
  totals?: Array<{ col: number; label?: string } | null>) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 4 }] });
  ws.columns = cols.map(c => ({ width: c.width }));
  const last = cols.length;
  ws.mergeCells(1, 1, 1, last); ws.mergeCells(2, 1, 2, last);
  ws.getCell(1, 1).value = title; ws.getCell(1, 1).font = { bold: true, size: 14, color: { argb: 'FF4A2E35' } };
  ws.getCell(2, 1).value = subtitle; ws.getCell(2, 1).font = { italic: true, size: 10, color: { argb: 'FF75565F' } };
  const head = ws.getRow(4);
  cols.forEach((c, i) => {
    const cell = head.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: 'FFFAF6F0' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4A2E35' } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  head.height = 22;
  rows.forEach((r, ri) => {
    const row = ws.getRow(5 + ri);
    cols.forEach((c, ci) => {
      const cell = row.getCell(ci + 1);
      const v = c.get(r);
      cell.value = c.text || typeof v === 'string' ? safeText(v) : (v as ExcelJSNS.CellValue);
      if (c.fmt) cell.numFmt = c.fmt;
    });
  });
  if (rows.length === 0) {
    ws.getCell(5, 1).value = 'No records';
    ws.getCell(5, 1).font = { italic: true, color: { argb: 'FF91717A' } };
  }
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: last } };
  if (totals && rows.length) {
    const r = ws.getRow(5 + rows.length);
    totals.forEach((t, i) => {
      if (!t) return;
      const cell = r.getCell(i + 1);
      if (t.label) cell.value = t.label;
      else {
        const L = ws.getColumn(i + 1).letter;
        const result = rows.reduce((s, row) => s + (Number(cols[i]!.get(row)) || 0), 0);
        cell.value = { formula: `SUM(${L}5:${L}${4 + rows.length})`, result: Math.round(result * 100) / 100 };
        if (cols[i]!.fmt) cell.numFmt = cols[i]!.fmt!;
      }
      cell.font = { bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7F3EC' } };
    });
  }
  return ws;
}

export function buildEventWorkbook(ExcelJS: ExcelJS, d: EventReport): ExcelJSNS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'CampusSync';
  wb.created = new Date(d.meta.generated_at);
  const s = d.summary;
  const sub = `${s.title} · generated ${new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(d.meta.generated_at))} IST · ${ROLE_LABEL[d.meta.role]}`;
  const T = (t: string) => `CampusSync event report: ${t}`;

  // 1 Summary
  const pairs: Array<[string, unknown, string?]> = [
    ['Event ID', s.event_id], ['Title', s.title], ['Organizing club', s.club], ['Organizers', s.organizers], ['Category · type', `${s.category ?? ''} · ${label(s.event_type)}`],
    ['Starts', istCell(s.starts_at), STAMP_FMT], ['Ends', istCell(s.ends_at), STAMP_FMT], ['Venue', s.venue], ['Status', label(s.status)],
    ['Approved by', s.reviewed_by], ['Approved on', istCell(s.reviewed_at), STAMP_FMT], ['OD-eligible', s.od_eligible ? 'Yes' : 'No'],
    ['Capacity', num(s.capacity)], ['Registered (expected)', num(s.registered)], ['Attended (verified)', num(s.attended)],
    ['Volunteers (duty confirmed)', num(s.volunteers_confirmed)], ['OD class periods approved', num(s.od_periods_approved)],
    ['Budget status', label(s.budget_status ?? 'none')], ['Approved university amount', num(s.approved_university_amount), INR_FMT],
  ];
  sheet(wb, 'Summary', T('Summary'), sub, [
    { header: 'Field', width: 30, get: r => r.k, text: true },
    { header: 'Value', width: 54, get: r => r.v },
  ], pairs.map(([k, v]) => ({ k, v }))).eachRow((row, i) => { if (i >= 5) { const f = pairs[i - 5]?.[2]; if (f) row.getCell(2).numFmt = f; } });

  // 2 Budget
  const b = d.budget;
  const bws = sheet(wb, 'Budget', T('Budget'), sub, [
    { header: '#', width: 5, get: r => r.n },
    { header: 'Category', width: 24, get: r => label(r.category) },
    { header: 'Description', width: 40, get: r => r.description, text: true },
    { header: 'Qty', width: 8, get: r => num(r.quantity) },
    { header: 'Unit cost (₹)', width: 16, get: r => num(r.unit_cost), fmt: INR_FMT },
    { header: 'Line total (₹)', width: 17, get: r => num(r.line_total), fmt: INR_FMT },
    { header: 'Approved (₹)', width: 17, get: r => num(r.approved_amount), fmt: INR_FMT },
  ], (b?.items ?? []).map((r, i) => ({ ...r, n: i + 1 })), [null, { col: 1, label: 'Total' }, null, null, null, { col: 5 }, { col: 6 }]);
  if (b) {
    const start = 7 + b.items.length;
    const lines: Array<[string, unknown, string?]> = [
      ['Sponsorship', num(b.sponsorship_amount), INR_FMT], ['Club funds available', num(b.club_funds_available), INR_FMT],
      ['Requested from university', num(b.university_amount_requested), INR_FMT], ['Approved university amount', num(b.approved_university_amount), INR_FMT],
      ['Decision status', label(b.status)], ['Revision', num(b.revision_no)], ['Finance reference', b.finance_reference], ['Decision note', b.decision_note],
    ];
    lines.forEach(([k, v, f], i) => {
      const row = bws.getRow(start + i);
      row.getCell(2).value = k; row.getCell(2).font = { bold: true };
      row.getCell(6).value = typeof v === 'string' ? safeText(v) : (v as ExcelJSNS.CellValue);
      if (f) row.getCell(6).numFmt = f;
    });
  }

  // 3 Registrations
  sheet(wb, 'Registrations', T('Registrations'), sub, [
    { header: 'Reg. no.', width: 14, get: r => r.registration_number, text: true },
    { header: 'Name', width: 26, get: r => r.name, text: true },
    { header: 'Department', width: 12, get: r => r.department, text: true },
    { header: 'Year', width: 7, get: r => num(r.year) },
    { header: 'Status', width: 13, get: r => label(r.status) },
    { header: 'Registered at', width: 21, get: r => istCell(r.registered_at), fmt: STAMP_FMT },
    { header: 'Cancelled at', width: 21, get: r => istCell(r.cancelled_at), fmt: STAMP_FMT },
    { header: 'Clash at registration', width: 20, get: r => label(r.conflict_status) },
    { header: 'Clash (min)', width: 12, get: r => num(r.conflict_minutes) },
  ], d.registrations);

  // 4 Attendance
  sheet(wb, 'Attendance', T('Attendance'), sub, [
    { header: 'Reg. no.', width: 14, get: r => r.registration_number, text: true },
    { header: 'Name', width: 26, get: r => r.name, text: true },
    { header: 'Checked in', width: 21, get: r => istCell(r.checked_in_at), fmt: STAMP_FMT },
    { header: 'Method', width: 10, get: r => (r.method ? String(r.method).toUpperCase() : '') },
    { header: 'Checked out', width: 21, get: r => istCell(r.checked_out_at), fmt: STAMP_FMT },
    { header: 'Confirmed until', width: 21, get: r => istCell(r.confirmed_until), fmt: STAMP_FMT },
    { header: 'Verified (min)', width: 14, get: r => num(r.verified_minutes) },
    { header: 'Status', width: 16, get: r => label(r.verification_status) },
  ], d.attendance);

  // 5 Volunteers
  sheet(wb, 'Volunteers', T('Volunteers'), sub, [
    { header: 'Reg. no.', width: 14, get: r => r.registration_number, text: true },
    { header: 'Name', width: 26, get: r => r.name, text: true },
    { header: 'Responsibility', width: 20, get: r => label(r.responsibility) },
    { header: 'Planned start', width: 21, get: r => istCell(r.duty_starts_at), fmt: STAMP_FMT },
    { header: 'Planned end', width: 21, get: r => istCell(r.duty_ends_at), fmt: STAMP_FMT },
    { header: 'Status', width: 14, get: r => label(r.status) },
    { header: 'Verified start', width: 21, get: r => istCell(r.verified_starts_at), fmt: STAMP_FMT },
    { header: 'Verified end', width: 21, get: r => istCell(r.verified_ends_at), fmt: STAMP_FMT },
    { header: 'Verified by', width: 20, get: r => r.verified_by, text: true },
  ], d.volunteers);

  // 6 OD Requests (class-level only for reviewers / admins)
  if (d.meta.od_detail) {
    sheet(wb, 'OD Requests', T('On-Duty requests'), sub, [
      { header: 'Reference', width: 18, get: r => r.reference ?? 'earlier request', text: true },
      { header: 'Reg. no.', width: 14, get: r => r.registration_number, text: true },
      { header: 'Name', width: 24, get: r => r.name, text: true },
      { header: 'Basis', width: 12, get: r => label(r.basis) },
      { header: 'Subject', width: 26, get: r => r.subject, text: true },
      { header: 'Code', width: 10, get: r => r.course_code, text: true },
      { header: 'Class date', width: 13, get: r => (r.class_date ? new Date(`${r.class_date}T00:00:00Z`) : null), fmt: DATE_FMT },
      { header: 'Class start', width: 12, get: r => istCell(r.class_starts_at), fmt: TIME_FMT },
      { header: 'Class end', width: 12, get: r => istCell(r.class_ends_at), fmt: TIME_FMT },
      { header: 'Overlap (min)', width: 13, get: r => num(r.overlap_minutes) },
      { header: 'Student says', width: 13, get: r => label(r.declaration) },
      { header: 'Verification', width: 18, get: r => (r.evidence === 'official_record' ? 'Official record' : 'Student-declared') },
      { header: 'Decision', width: 13, get: r => label(r.decision) },
      { header: 'Reviewer', width: 20, get: r => r.reviewer, text: true },
      { header: 'Remarks', width: 36, get: r => r.remarks, text: true },
    ], d.od);
  } else {
    sheet(wb, 'OD Requests', T('On-Duty requests'), `${sub} · class details are visible to the DSA only`, [
      { header: 'Reference', width: 18, get: r => r.reference ?? 'earlier request', text: true },
      { header: 'Reg. no.', width: 14, get: r => r.registration_number, text: true },
      { header: 'Name', width: 26, get: r => r.name, text: true },
      { header: 'Basis', width: 12, get: r => label(r.basis) },
      { header: 'Periods claimed', width: 16, get: r => num(r.periods_claimed) },
      { header: 'Periods approved', width: 17, get: r => num(r.periods_approved) },
      { header: 'Status', width: 13, get: r => label(r.claim_status) },
    ], d.od, [null, null, { col: 2, label: 'Total' }, null, { col: 4 }, { col: 5 }, null]);
  }

  // 7 Approvals
  sheet(wb, 'Approvals', T('Approval history'), sub, [
    { header: 'When', width: 21, get: r => istCell(r.at), fmt: STAMP_FMT },
    { header: 'Action', width: 34, get: r => label(String(r.action ?? '').replace('.', ': ')) },
    { header: 'By', width: 24, get: r => r.by, text: true },
    { header: 'Note', width: 50, get: r => r.note, text: true },
  ], d.approvals);
  return wb;
}

export function buildOverviewWorkbook(ExcelJS: ExcelJS, d: OverviewReport): ExcelJSNS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'CampusSync';
  const sub = `${d.meta.from} to ${d.meta.to} · generated ${new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(d.meta.generated_at))} IST · Admin copy`;
  sheet(wb, 'Events', 'CampusSync overview: events', sub, [
    { header: 'Event', width: 36, get: r => r.title, text: true }, { header: 'Club', width: 24, get: r => r.club, text: true },
    { header: 'Date', width: 20, get: r => istCell(r.starts_at), fmt: STAMP_FMT }, { header: 'Status', width: 13, get: r => label(r.status) },
    { header: 'Registered', width: 12, get: r => num(r.registered) }, { header: 'Attended', width: 11, get: r => num(r.attended) },
    { header: 'Volunteers', width: 12, get: r => num(r.volunteers_confirmed) }, { header: 'OD claims', width: 11, get: r => num(r.od_claims) },
    { header: 'OD periods approved', width: 19, get: r => num(r.od_periods_approved) }, { header: 'OD periods rejected', width: 19, get: r => num(r.od_periods_rejected) },
    { header: 'Budget status', width: 18, get: r => label(r.budget_status ?? 'none') },
    { header: 'Requested (₹)', width: 16, get: r => num(r.university_requested), fmt: INR_FMT }, { header: 'Approved (₹)', width: 16, get: r => num(r.university_approved), fmt: INR_FMT },
  ], d.events, [{ col: 0, label: 'Total' }, null, null, null, { col: 4 }, { col: 5 }, { col: 6 }, { col: 7 }, { col: 8 }, { col: 9 }, null, { col: 11 }, { col: 12 }]);
  sheet(wb, 'Applications', 'CampusSync overview: applications', sub, [
    { header: 'Type', width: 14, get: r => r.type }, { header: 'Reference', width: 18, get: r => r.reference, text: true },
    { header: 'Applicant', width: 24, get: r => r.applicant, text: true }, { header: 'Subject', width: 36, get: r => label(r.subject), text: true },
    { header: 'Status', width: 18, get: r => label(r.status) }, { header: 'Submitted', width: 20, get: r => istCell(r.submitted_at), fmt: STAMP_FMT },
    { header: 'Decided', width: 20, get: r => istCell(r.decided_at), fmt: STAMP_FMT },
  ], d.applications);
  return wb;
}

async function save(wb: ExcelJSNS.Workbook, fileName: string) {
  const buf = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: fileName });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
const slug = (s: string) => s.replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'event';

/** Fetch the role-checked data, build the workbook (exceljs is loaded only now), download it. */
export async function downloadEventReport(eventId: string) {
  const [{ data, error }, mod] = await Promise.all([requireSupabase().rpc('event_report', { p_event_id: eventId }), import('exceljs')]);
  if (error) throw error;
  const d = data as EventReport;
  const ExcelJS = ((mod as unknown as { default?: ExcelJS }).default ?? mod) as ExcelJS;
  const day = new Date(Date.parse(String(d.summary.starts_at)) + IST).toISOString().slice(0, 10);
  await save(buildEventWorkbook(ExcelJS, d), `CampusSync-${slug(d.summary.title)}-${day}.xlsx`);
}

export async function downloadOverviewReport(from: string, to: string) {
  const [{ data, error }, mod] = await Promise.all([requireSupabase().rpc('admin_overview_report', { p_from: from, p_to: to }), import('exceljs')]);
  if (error) throw error;
  const ExcelJS = ((mod as unknown as { default?: ExcelJS }).default ?? mod) as ExcelJS;
  await save(buildOverviewWorkbook(ExcelJS, data as OverviewReport), `CampusSync-overview-${from}-to-${to}.xlsx`);
}
