// The formal, printable version of each application, rendered from the
// stored record (never from what is currently typed in a form).
import { DocDeclaration, DocFields, DocOfficeUse, DocSection, DocText, FormalDocument } from '../../components/FormalDocument';
import { ROLE_LABELS } from '../../lib/types';
import {
  MEMBERSHIP_LABEL, STATUS_LABEL, inr, istDate, istStamp,
  type AppDocument, type ClubApplication, type RoleRequest,
} from '../../lib/applications';

export const ROLE_DECLARATION =
  'I declare that the information above is true, that I hold or have been chosen for this responsibility in the club, ' +
  'and that I will use organizer access only for the club’s official activities.';
export const CLUB_DECLARATION =
  'We declare that the information is true, that the founding members have agreed to join, and that the club will follow ' +
  'the university’s student-activity guidelines.';

const decided = (s: string) => s === 'approved' || s === 'rejected';

export function RoleRequestDocument({ r, docs }: { r: RoleRequest; docs?: AppDocument[] }) {
  const submitted = Boolean(r.submitted_at);
  return (
    <FormalDocument title="Application for Responsibility" subtitle="Request for Organizer access: club responsibility"
      refs={[['Reference', r.reference ?? 'Not yet submitted'], ['Submitted', istStamp(r.submitted_at)], ['Status', STATUS_LABEL[r.status]]]}
      footer={r.reference ?? 'Draft'}>
      <DocSection n={1} title="Applicant">
        <DocFields rows={[
          ['Full name', r.applicant_name ?? '(filled in at submission)'],
          ['Registration / employee no.', r.registration_or_employee_no],
          ['Department', r.department ? `${r.department.name} (${r.department.code})` : null],
          ['University email', r.applicant_email],
          ['Role at submission', r.role_at_submission ? ROLE_LABELS[r.role_at_submission] : null],
        ]} />
      </DocSection>
      <DocSection n={2} title="Requested responsibility">
        <DocFields rows={[
          ['Requested role', ROLE_LABELS[r.requested_role]],
          ['Club', r.club ? `${r.club.name} (${r.club.short_name})` : null],
          ['Position', MEMBERSHIP_LABEL[r.requested_membership]],
          ['Responsibility', r.proposed_responsibility],
        ]} />
      </DocSection>
      <DocSection n={3} title="Statement of purpose">
        <DocText>{r.statement_of_purpose || '—'}</DocText>
        {r.supporting_info && <><p className="doc-muted mt-2 text-xs font-bold">Supporting information</p><DocText>{r.supporting_info}</DocText></>}
        {docs && docs.length > 0 && <p className="doc-muted mt-2 text-xs">Attachments: {docs.map(d => d.file_name).join(', ')}</p>}
      </DocSection>
      <DocSection n={4} title="Declaration">
        {submitted
          ? <DocDeclaration text={ROLE_DECLARATION} by={r.applicant_name} at={istStamp(r.submitted_at)} />
          : <p className="doc-muted italic">To be declared when the application is submitted.</p>}
      </DocSection>
      <DocOfficeUse fields={[
        ['Decision', decided(r.status) ? STATUS_LABEL[r.status] : null],
        ['Access granted', r.status === 'approved' && r.granted_membership ? `${MEMBERSHIP_LABEL[r.granted_membership]}, ${r.club?.name ?? ''}` : null],
        ['Reviewed by', decided(r.status) ? r.reviewer?.full_name ?? 'Administrator' : null],
        ['Date', decided(r.status) ? istDate(r.reviewed_at) : null],
      ]} remarks={r.decision_remarks} />
    </FormalDocument>
  );
}

export function ClubApplicationDocument({ a, docs }: { a: ClubApplication; docs?: AppDocument[] }) {
  const submitted = Boolean(a.submitted_at);
  return (
    <FormalDocument title="Application to Establish a New Club" subtitle="Student club registration proposal"
      refs={[['Reference', a.reference ?? 'Not yet submitted'], ['Submitted', istStamp(a.submitted_at)],
             [decided(a.status) ? 'Decided' : 'Status', decided(a.status) ? istStamp(a.reviewed_at) : STATUS_LABEL[a.status]]]}
      footer={a.reference ?? 'Draft'}>
      <DocSection n={1} title="Proposed club">
        <DocFields rows={[
          ['Name', `${a.proposed_name} (${a.proposed_short_name})`],
          ['Category', a.category?.name],
          ['Affiliation', a.department ? `${a.department.name} (${a.department.code})` : 'University-wide'],
        ]} />
      </DocSection>
      <DocSection n={2} title="Applicant and proposed lead">
        <DocFields rows={[
          ['Applicant', a.applicant_name ?? '(filled in at submission)'],
          ['Proposed lead', a.lead ? `${a.lead.full_name}${a.lead.registration_number ? ` · ${a.lead.registration_number}` : ''}` : null],
          ['Founding members', a.members.length ? a.members.map(m => `${m.student?.full_name ?? 'Student'}${m.role_in_club !== 'Founding member' ? ` (${m.role_in_club})` : ''}`).join(', ') : null],
          ['Faculty mentor', a.faculty_mentor_name ? [a.faculty_mentor_name, a.faculty_mentor_department, a.faculty_mentor_email].filter(Boolean).join(' · ') : null],
        ]} />
      </DocSection>
      <DocSection n={3} title="Purpose and objectives"><DocText>{a.purpose_and_objectives || '—'}</DocText></DocSection>
      <DocSection n={4} title="Proposed activities">
        <DocText>{a.planned_activities || '—'}</DocText>
        {a.annual_activity_plan && <><p className="doc-muted mt-2 text-xs font-bold">Annual activity plan</p><DocText>{a.annual_activity_plan}</DocText></>}
      </DocSection>
      <DocSection n={5} title="Budget estimate">
        <DocFields rows={[['Estimated initial budget', inr(a.estimated_initial_budget)]]} />
        {docs && docs.length > 0 && <p className="doc-muted mt-2 text-xs">Attachments: {docs.map(d => d.file_name).join(', ')}</p>}
      </DocSection>
      <DocSection n={6} title="Declaration">
        {submitted
          ? <DocDeclaration text={CLUB_DECLARATION} by={a.applicant_name} at={istStamp(a.submitted_at)} />
          : <p className="doc-muted italic">To be declared when the application is submitted.</p>}
      </DocSection>
      <DocOfficeUse fields={[
        ['Decision', decided(a.status) ? STATUS_LABEL[a.status] : null],
        ['Club record', a.created_club_id ? `${a.proposed_short_name}, created ${istDate(a.reviewed_at)}` : null],
        ['Reviewed by', decided(a.status) ? a.reviewer?.full_name ?? 'Administrator' : null],
        ['Date', decided(a.status) ? istDate(a.reviewed_at) : null],
        ['Faculty mentor signature', null],
        ['Dean / DSA signature', null],
      ]} remarks={a.decision_remarks} />
    </FormalDocument>
  );
}
