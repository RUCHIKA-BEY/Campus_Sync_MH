// The formal "Event Participation / On-Duty Application", rendered from the
// stored claim (subjects and times are the snapshot taken at submission).
import { DocDeclaration, DocFields, DocOfficeUse, DocSection, FormalDocument } from '../../components/FormalDocument';
import { istDate, istStamp } from '../../lib/applications';
import { BASIS_LABEL, type OdClaim, type OdReview } from '../../lib/od';

export const OD_DECLARATION =
  'I declare that I did not attend the classes marked “Missed”, that I was taking part in this event at that time, and that ' +
  'I understand a false claim is a disciplinary matter.';

const t = (iso: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
const DECISION: Record<string, string> = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected', not_claimed: 'Not claimed (attended)', withdrawn: 'Withdrawn' };

export function OdClaimDocument({ c, student, evidence }: {
  c: OdClaim; student?: { name: string; registration_number: string | null; department: string | null; academic_year?: number | null };
  evidence?: Pick<OdReview, 'attendance' | 'volunteer' | 'event_approval'>;
}) {
  const items = c.items ?? [];
  const claimed = items.filter(i => i.declaration === 'missed');
  const decided = c.status === 'approved' || c.status === 'rejected';
  const s = student ?? c.student;
  const method = evidence?.attendance
    ? `${evidence.attendance.method === 'qr' ? 'QR' : 'Manual'} check-in ${t(evidence.attendance.checked_in_at)}` +
      (evidence.attendance.checked_out_at ? ` · QR check-out ${t(evidence.attendance.checked_out_at)}` : '') +
      (evidence.attendance.confirmed_until ? ` · confirmed by organizer until ${t(evidence.attendance.confirmed_until)}` : '')
    : evidence?.volunteer ? `Volunteer duty confirmed by ${evidence.volunteer.verified_by ?? 'the organizer'}` : 'Verified by the organizer';

  return (
    <FormalDocument title="Event Participation / On-Duty Application" subtitle="Claim for class periods missed due to verified participation"
      office="Office of the Dean of Student Affairs · Academic On-Duty record"
      refs={[['Reference', c.reference ?? '—'], ['Submitted', istStamp(c.requested_at)], ['Basis', c.basis ? BASIS_LABEL[c.basis] : '—']]}
      footer={c.reference ?? ''}>
      <DocSection n={1} title="Student">
        <DocFields rows={[
          ['Full name', s?.name ?? '(your name)'],
          ['Registration no.', s?.registration_number],
          ['Department · year', [s?.department, s?.academic_year ? `Year ${s.academic_year}` : null].filter(Boolean).join(' · ') || null],
        ]} />
      </DocSection>
      <DocSection n={2} title="Event">
        <DocFields rows={[
          ['Event', c.event.title],
          ['Organizing club', c.event.club],
          ['Date · venue', `${istDate(c.event.starts_at)}${c.event.venue ? ` · ${c.event.venue}` : ''}`],
          ...(evidence?.event_approval ? [['DSA approval', `${evidence.event_approval.status === 'completed' || evidence.event_approval.status === 'published' ? 'Approved' : evidence.event_approval.status}${evidence.event_approval.reviewed_at ? ` ${istDate(evidence.event_approval.reviewed_at)}` : ''}`] as [string, string]] : []),
        ]} />
      </DocSection>
      <DocSection n={3} title="Verified participation">
        <DocFields rows={[
          ['Window', c.verified_starts_at && c.verified_ends_at ? `${t(c.verified_starts_at)} – ${t(c.verified_ends_at)} IST` : null],
          ['Participation', c.basis ? BASIS_LABEL[c.basis] : null],
          ['Evidence', method],
        ]} />
      </DocSection>
      <DocSection n={4} title="Classes">
        <div className="overflow-x-auto">
          <table className="min-w-[520px]">
            <thead><tr><th>Subject</th><th>Code</th><th>Date</th><th>Scheduled</th><th>Overlap</th><th>Student says</th><th>Decision</th></tr></thead>
            <tbody>
              {items.map(i => (
                <tr key={i.id}>
                  <td>{i.subject}</td><td>{i.course_code ?? '—'}</td><td>{istDate(i.class_starts_at)}</td>
                  <td>{t(i.class_starts_at)} – {t(i.class_ends_at)}</td><td>{i.overlap_minutes} min</td>
                  <td>{i.declaration === 'missed' ? 'Missed' : 'Attended'}</td><td><b>{DECISION[i.decision]}</b>{i.decision_note ? ` · ${i.decision_note}` : ''}</td>
                </tr>
              ))}
              <tr><th colSpan={4}>Total OD class periods requested</th><th colSpan={3}>{claimed.length}</th></tr>
            </tbody>
          </table>
        </div>
        <p className="mt-2"><b>Reason:</b> {c.reason}</p>
      </DocSection>
      <DocSection n={5} title="Declaration">
        <DocDeclaration text={OD_DECLARATION} by={s?.name ?? 'the student'} at={istStamp(c.requested_at)} />
        <p className="mt-1">Evidence of class absence: <b>{c.attendance_evidence === 'official_record' ? 'official attendance record' : 'student-declared, not verified against class attendance'}</b></p>
      </DocSection>
      <DocOfficeUse title="Academic / DSA decision" fields={[
        ['Periods approved', decided || c.periods_approved || c.periods_rejected ? `${c.periods_approved} of ${c.periods_claimed}` : null],
        ['Status', decided ? (c.status === 'approved' ? 'Decided' : 'Rejected') : c.status === 'withdrawn' ? 'Withdrawn' : null],
        ['Date', decided ? istDate(c.reviewed_at) : null],
      ]} remarks={c.review_note} />
    </FormalDocument>
  );
}
