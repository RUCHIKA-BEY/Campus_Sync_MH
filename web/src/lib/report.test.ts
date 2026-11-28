// Feature 9 test 17: the generated file is a real .xlsx with the right
// sheets, headers, frozen panes, filters, formats, formulas and safe text.
import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { INR_FMT, buildEventWorkbook, buildOverviewWorkbook, safeText, type EventReport } from './report';

const fixture = (odDetail: boolean): EventReport => ({
  meta: { generated_at: '2026-12-16T03:35:00Z', role: odDetail ? 'dsa' : 'organizer', od_detail: odDetail },
  summary: { event_id: 'e1', title: 'VentureForge', club: 'E-Cell', starts_at: '2026-12-15T08:30:00Z', ends_at: '2026-12-15T11:30:00Z',
             venue: 'Seminar Hall 1', status: 'completed', capacity: 75, registered: 2, attended: 1, approved_university_amount: '19300.00' },
  budget: { status: 'approved_reduced', revision_no: 0, sponsorship_amount: '15000', club_funds_available: '5000', university_amount_requested: '22300',
            approved_university_amount: '19300', items: [
              { category: 'guest_speakers', description: '=HYPERLINK("http://evil","x")', quantity: '3', unit_cost: '6000', line_total: '18000.00', approved_amount: '15000.00' },
              { category: 'food_refreshments', description: 'Snacks', quantity: '75', unit_cost: '180', line_total: '13500.00', approved_amount: '13500.00' },
            ] },
  registrations: [
    { registration_number: '230905142', name: 'Aarav Mehta', department: 'CSE', year: 2, status: 'registered', registered_at: '2026-12-03T04:44:00Z', conflict_status: 'partial_conflict', conflict_minutes: 125 },
    { registration_number: '230911067', name: '@Diya Nair', department: 'ECE', year: 2, status: 'registered', registered_at: '2026-12-03T05:32:00Z', conflict_status: 'no_conflict', conflict_minutes: 0 },
  ],
  attendance: [{ registration_number: '230905142', name: 'Aarav Mehta', checked_in_at: '2026-12-15T08:28:00Z', method: 'qr', checked_out_at: '2026-12-15T11:32:00Z', verification_status: 'verified', verified_minutes: 180 }],
  volunteers: [],
  od: odDetail
    ? [{ reference: 'CS-OD-2026-00113', registration_number: '230905142', name: 'Aarav Mehta', basis: 'participant', subject: 'DBMS', course_code: 'CSE202', class_date: '2026-12-15',
         class_starts_at: '2026-12-15T05:30:00Z', class_ends_at: '2026-12-15T06:30:00Z', overlap_minutes: 60, declaration: 'missed', evidence: 'student_declared', decision: 'approved', reviewer: 'Dr. R', remarks: null }]
    : [{ reference: 'CS-OD-2026-00113', registration_number: '230905142', name: 'Aarav Mehta', basis: 'participant', periods_claimed: 2, periods_approved: 1, claim_status: 'approved' }],
  approvals: [{ at: '2026-12-02T09:40:00Z', action: 'event.approve', by: 'Dr. R', note: null }],
});

async function roundTrip(wb: ExcelJS.Workbook) {
  const buf = await wb.xlsx.writeBuffer();
  expect(new Uint8Array(buf as ArrayBuffer).slice(0, 2)).toEqual(new Uint8Array([0x50, 0x4b]));   // a real zip (xlsx), not CSV
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(buf as ArrayBuffer);
  return back;
}

describe('event workbook', () => {
  it('has the seven named sheets with frozen, filterable header rows', async () => {
    const wb = await roundTrip(buildEventWorkbook(ExcelJS, fixture(false)));
    expect(wb.worksheets.map(w => w.name)).toEqual(['Summary', 'Budget', 'Registrations', 'Attendance', 'Volunteers', 'OD Requests', 'Approvals']);
    for (const ws of wb.worksheets) {
      expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 4 });
      expect(ws.autoFilter).toBeTruthy();
      expect(ws.getRow(4).getCell(1).font?.bold).toBe(true);
    }
    expect(wb.getWorksheet('Registrations')!.getRow(4).values).toEqual([undefined, 'Reg. no.', 'Name', 'Department', 'Year', 'Status', 'Registered at', 'Cancelled at', 'Clash at registration', 'Clash (min)']);
  });

  it('budget: INR format, SUM formulas with correct cached totals, no fabricated rows', async () => {
    const ws = (await roundTrip(buildEventWorkbook(ExcelJS, fixture(false)))).getWorksheet('Budget')!;
    expect(ws.getCell('F5').value).toBe(18000);
    expect(ws.getCell('F5').numFmt).toBe(INR_FMT);
    expect(ws.getCell('F7').value).toMatchObject({ formula: 'SUM(F5:F6)', result: 31500 });
    expect(ws.getCell('G7').value).toMatchObject({ formula: 'SUM(G5:G6)', result: 28500 });
    expect(ws.getCell('B7').value).toBe('Total');
    expect(ws.actualRowCount).toBeLessThan(20);
  });

  it('user text that looks like a formula is stored as text', async () => {
    const wb = await roundTrip(buildEventWorkbook(ExcelJS, fixture(false)));
    const evil = wb.getWorksheet('Budget')!.getCell('C5');
    expect(evil.type).toBe(ExcelJS.ValueType.String);
    expect(evil.value).toBe(`'=HYPERLINK("http://evil","x")`);
    expect(wb.getWorksheet('Registrations')!.getCell('B6').value).toBe("'@Diya Nair");
    expect(safeText('Plain')).toBe('Plain');
    expect(safeText('-1')).toBe("'-1");
  });

  it('dates are real Excel dates showing campus time', async () => {
    const ws = (await roundTrip(buildEventWorkbook(ExcelJS, fixture(false)))).getWorksheet('Attendance')!;
    const v = ws.getCell('C5').value as Date;
    expect(v).toBeInstanceOf(Date);
    expect(v.toISOString().slice(11, 16)).toBe('13:58');   // 08:28 UTC = 1:58 PM IST
    expect(ws.getCell('C5').numFmt).toBe('dd-mmm-yyyy hh:mm AM/PM');
  });

  it('organizer copy: OD as counts only, with totals; DSA copy: class-level rows', async () => {
    const org = (await roundTrip(buildEventWorkbook(ExcelJS, fixture(false)))).getWorksheet('OD Requests')!;
    expect(org.getRow(4).values).toEqual([undefined, 'Reference', 'Reg. no.', 'Name', 'Basis', 'Periods claimed', 'Periods approved', 'Status']);
    expect(org.getCell('E6').value).toMatchObject({ formula: 'SUM(E5:E5)', result: 2 });
    const dsa = (await roundTrip(buildEventWorkbook(ExcelJS, fixture(true)))).getWorksheet('OD Requests')!;
    expect(dsa.getCell('E5').value).toBe('DBMS');
    expect(dsa.getCell('M5').value).toBe('Approved');
  });

  it('empty sheets say "No records" instead of inventing rows', async () => {
    const ws = (await roundTrip(buildEventWorkbook(ExcelJS, fixture(false)))).getWorksheet('Volunteers')!;
    expect(ws.getCell('A5').value).toBe('No records');
    expect(ws.getCell('A6').value).toBeNull();
  });
});

describe('admin overview workbook', () => {
  it('has events and applications sheets with totals', async () => {
    const wb = await roundTrip(buildOverviewWorkbook(ExcelJS, {
      meta: { generated_at: '2026-12-16T03:35:00Z', from: '2026-12-01', to: '2026-12-31' },
      events: [{ title: 'A', club: 'X', starts_at: '2026-12-15T08:30:00Z', status: 'completed', registered: 10, attended: 8, volunteers_confirmed: 2, od_claims: 3, od_periods_approved: 4, od_periods_rejected: 1, university_requested: '1000', university_approved: '800' },
               { title: 'B', club: 'Y', starts_at: '2026-12-18T08:30:00Z', status: 'published', registered: 5, attended: 0, volunteers_confirmed: 0, od_claims: 0, od_periods_approved: 0, od_periods_rejected: 0, university_requested: null, university_approved: null }],
      applications: [],
    }));
    expect(wb.worksheets.map(w => w.name)).toEqual(['Events', 'Applications']);
    expect(wb.getWorksheet('Events')!.getCell('E7').value).toMatchObject({ formula: 'SUM(E5:E6)', result: 15 });
    expect(wb.getWorksheet('Applications')!.getCell('A5').value).toBe('No records');
  });
});
