// Admin console → Role requests / Club applications.
// Decisions call decide_role_request / decide_club_application, which
// re-check the caller is an admin (and not the applicant) in the database.
import { useMemo, useState } from 'react';
import { AlertTriangle, FileSignature } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Field, FormStatus, Select, Skeleton, cx } from '../../components/ui';
import { Modal } from '../../components/Modal';
import { PrintButton } from '../../components/FormalDocument';
import { useToast } from '../../components/Toaster';
import { friendlyError } from '../../lib/errors';
import { useClubs } from '../../lib/queries';
import {
  MEMBERSHIP_LABEL, STATUS_LABEL, STATUS_TONE, isOpen, istDate, istStamp, useAppDocuments, useApplicationHistory,
  useClubApplications, useDecideClubApplication, useDecideRoleRequest, useRoleRequests, useStartReview,
  type ApplicationKind, type ApplicationStatus, type ClubApplication, type Decision, type Membership, type RoleRequest,
} from '../../lib/applications';
import { ClubApplicationDocument, RoleRequestDocument } from '../applications/ApplicationDocs';
import { DocumentsPanel } from '../applications/DocumentsPanel';

type Filter = 'open' | 'all' | ApplicationStatus;
const FILTERS: Array<[Filter, string]> = [['open', 'Waiting for a decision'], ['all', 'All'], ['changes_requested', 'Changes requested'],
  ['approved', 'Approved'], ['rejected', 'Rejected'], ['withdrawn', 'Withdrawn']];
const textarea = 'w-full rounded-xl border border-line bg-field px-3.5 py-2.5 text-sm text-plum focus:border-plum focus:bg-surface focus:outline-none';
const matches = (f: Filter, s: ApplicationStatus) => f === 'all' ? s !== 'draft' : f === 'open' ? isOpen(s) : s === f;

const ACTION_LABEL: Record<string, string> = {
  submit: 'Submitted', withdraw: 'Withdrawn by applicant', review: 'Review started', approve: 'Approved', reject: 'Rejected', request_changes: 'Changes requested',
};

function History({ kind, id }: { kind: ApplicationKind; id: string }) {
  const h = useApplicationHistory(kind, id, true);
  if (!h.data?.length) return null;
  return (
    <ol className="grid gap-2 border-l-2 border-line pl-4 text-sm">
      {h.data.map(e => (
        <li key={e.id} className="relative before:absolute before:top-1.5 before:-left-[21px] before:size-2.5 before:rounded-full before:bg-terracotta">
          <strong>{ACTION_LABEL[e.action.split('.')[1] ?? ''] ?? e.action}</strong>{e.actor && ` by ${e.actor.full_name}`}
          <span className="block text-xs text-plum-muted">{istStamp(e.created_at)}{typeof e.metadata.remarks === 'string' && ` · “${e.metadata.remarks}”`}</span>
        </li>
      ))}
    </ol>
  );
}

function DecisionPanel({ status, onDecide, busy, extra }: {
  kind: ApplicationKind; status: ApplicationStatus; busy: boolean; extra?: React.ReactNode;
  onDecide: (d: Decision, remarks: string) => void;
}) {
  const [remarks, setRemarks] = useState('');
  if (!isOpen(status)) return null;
  const needs = remarks.trim().length < 10;
  return (
    <Card className="grid gap-3 p-4">
      <h3 className="text-base">Decision</h3>
      {extra}
      <Field label="Remarks" hint="Required (10+ characters) to reject or ask for changes. Shown to the applicant.">
        <textarea className={textarea} rows={3} maxLength={1000} value={remarks} onChange={e => setRemarks(e.target.value)} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" loading={busy} onClick={() => onDecide('approve', remarks)}>Approve</Button>
        <Button size="sm" variant="secondary" disabled={needs || busy} onClick={() => onDecide('request_changes', remarks)}>Request changes</Button>
        <Button size="sm" variant="ghost" className="text-terracotta-deep" disabled={needs || busy} onClick={() => onDecide('reject', remarks)}>Reject</Button>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ role requests
function RoleDetail({ r, onClose }: { r: RoleRequest; onClose: () => void }) {
  const docs = useAppDocuments('role_request', r.id);
  const decide = useDecideRoleRequest();
  const start = useStartReview();
  const toast = useToast();
  const [granted, setGranted] = useState<Membership>(r.requested_membership);
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
      <div className="print-area min-w-0"><RoleRequestDocument r={r} docs={docs.data} /></div>
      <div className="no-print grid content-start gap-4">
        <div className="flex flex-wrap gap-2">
          <PrintButton />
          {r.status === 'submitted' && <Button variant="secondary" size="sm" loading={start.isPending}
            onClick={() => start.mutate({ kind: 'role_request', id: r.id }, { onError: e => toast(friendlyError(e), 'error') })}>Mark under review</Button>}
        </div>
        <div className="grid gap-2"><h3 className="text-base">Documents</h3><DocumentsPanel kind="role_request" id={r.id} canEdit={false} /></div>
        <DecisionPanel kind="role_request" status={r.status} busy={decide.isPending}
          extra={<Field label="Grant">
            <Select value={granted} onChange={e => setGranted(e.target.value as Membership)}>
              <option value={r.requested_membership}>{MEMBERSHIP_LABEL[r.requested_membership]}, {r.club?.name} (as requested)</option>
              {r.requested_membership === 'lead' && <option value="coordinator">Coordinator instead</option>}
              <option value="member">Member only (no organizer access)</option>
            </Select>
          </Field>}
          onDecide={(decision, remarks) => decide.mutate({ id: r.id, decision, remarks, granted }, {
            onSuccess: () => { toast(decision === 'approve' ? 'Approved: role and club access granted.' : decision === 'reject' ? 'Request rejected.' : 'Changes requested.', 'success'); onClose(); },
            onError: e => toast(friendlyError(e), 'error'),
          })} />
        <div className="grid gap-2"><h3 className="text-base">History</h3><History kind="role_request" id={r.id} /></div>
      </div>
    </div>
  );
}

export function RoleRequestsTab() {
  const list = useRoleRequests('all');
  const [filter, setFilter] = useState<Filter>('open');
  const [openId, setOpenId] = useState<string | null>(null);
  const rows = (list.data ?? []).filter(r => matches(filter, r.status));
  const current = list.data?.find(r => r.id === openId) ?? null;
  return (
    <ReviewList title="Role requests" filter={filter} setFilter={setFilter} loading={!list.data} error={list.error}
      empty={filter === 'open' ? 'No role requests are waiting.' : 'Nothing here.'}
      items={rows.map(r => (
        <Row key={r.id} onClick={() => setOpenId(r.id)} title={r.applicant_name ?? 'Applicant'}
             sub={`${r.registration_or_employee_no ?? ''}${r.department ? ` · ${r.department.code}` : ''}`}
             what={`${MEMBERSHIP_LABEL[r.requested_membership]}, ${r.club?.name ?? ''}`} reference={r.reference} at={r.submitted_at} status={r.status} />
      ))}
      modal={<Modal open={Boolean(current)} onOpenChange={o => !o && setOpenId(null)} title={current?.reference ?? 'Role request'} description="Application for Responsibility" wide>
        {current && <RoleDetail r={current} onClose={() => setOpenId(null)} />}
      </Modal>} />
  );
}

// ------------------------------------------------------------------ club applications
function similar(a: string, b: string) {
  const n = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\b(club|society|the|of|and)\b/g, '').trim();
  const x = n(a), y = n(b);
  return Boolean(x && y && (x === y || x.includes(y) || y.includes(x)));
}

function ClubDetail({ a, all, onClose }: { a: ClubApplication; all: ClubApplication[]; onClose: () => void }) {
  const docs = useAppDocuments('club_application', a.id);
  const decide = useDecideClubApplication();
  const start = useStartReview();
  const clubs = useClubs();
  const toast = useToast();
  const dupes = useMemo(() => [
    ...(clubs.data ?? []).filter(c => similar(c.name, a.proposed_name)).map(c => `Club: ${c.name}`),
    ...all.filter(o => o.id !== a.id && o.status !== 'draft' && o.status !== 'withdrawn' && similar(o.proposed_name, a.proposed_name))
      .map(o => `Application ${o.reference ?? ''}: ${o.proposed_name} (${STATUS_LABEL[o.status]})`),
  ], [clubs.data, all, a]);
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
      <div className="print-area min-w-0"><ClubApplicationDocument a={a} docs={docs.data} /></div>
      <div className="no-print grid content-start gap-4">
        <div className="flex flex-wrap gap-2">
          <PrintButton />
          {a.status === 'submitted' && <Button variant="secondary" size="sm" loading={start.isPending}
            onClick={() => start.mutate({ kind: 'club_application', id: a.id }, { onError: e => toast(friendlyError(e), 'error') })}>Mark under review</Button>}
        </div>
        <div className={cx('rounded-2xl border p-3 text-sm', dupes.length ? 'border-amber/25 bg-amber-bg text-amber' : 'border-sage/25 bg-sage-bg text-sage')}>
          <p className="flex items-center gap-1.5 font-bold">{dupes.length ? <><AlertTriangle className="size-4" />Possible duplicates</> : 'No similar club names found'}</p>
          {dupes.length > 0 && <ul className="mt-1 list-disc pl-5">{dupes.map(d => <li key={d}>{d}</li>)}</ul>}
        </div>
        <div className="grid gap-2"><h3 className="text-base">Documents</h3><DocumentsPanel kind="club_application" id={a.id} canEdit={false} /></div>
        <DecisionPanel kind="club_application" status={a.status} busy={decide.isPending}
          extra={<p className="text-xs text-plum-soft">Approving creates the club <strong>{a.proposed_name}</strong>, makes {a.lead?.full_name ?? 'the proposed lead'} its lead (Organizer role), and adds the {a.members.length} founding members.</p>}
          onDecide={(decision, remarks) => decide.mutate({ id: a.id, decision, remarks }, {
            onSuccess: () => { toast(decision === 'approve' ? `${a.proposed_name} is now an official club.` : decision === 'reject' ? 'Application rejected.' : 'Changes requested.', 'success'); onClose(); },
            onError: e => toast(friendlyError(e), 'error'),
          })} />
        <div className="grid gap-2"><h3 className="text-base">History</h3><History kind="club_application" id={a.id} /></div>
      </div>
    </div>
  );
}

export function ClubApplicationsTab() {
  const list = useClubApplications('all');
  const [filter, setFilter] = useState<Filter>('open');
  const [openId, setOpenId] = useState<string | null>(null);
  const rows = (list.data ?? []).filter(a => matches(filter, a.status));
  const current = list.data?.find(a => a.id === openId) ?? null;
  return (
    <ReviewList title="Club applications" filter={filter} setFilter={setFilter} loading={!list.data} error={list.error}
      empty={filter === 'open' ? 'No club applications are waiting.' : 'Nothing here.'}
      items={rows.map(a => (
        <Row key={a.id} onClick={() => setOpenId(a.id)} title={a.proposed_name} sub={`by ${a.applicant_name ?? 'applicant'} · ${a.members.length} founders`}
             what={a.category?.name ?? ''} reference={a.reference} at={a.submitted_at} status={a.status} />
      ))}
      modal={<Modal open={Boolean(current)} onOpenChange={o => !o && setOpenId(null)} title={current?.reference ?? 'Club application'} description="Application to Establish a New Club" wide>
        {current && <ClubDetail a={current} all={list.data ?? []} onClose={() => setOpenId(null)} />}
      </Modal>} />
  );
}

// ------------------------------------------------------------------ shared list pieces
function ReviewList({ title, filter, setFilter, loading, error, empty, items, modal }: {
  title: string; filter: Filter; setFilter: (f: Filter) => void; loading: boolean; error: unknown; empty: string;
  items: React.ReactNode[]; modal: React.ReactNode;
}) {
  if (error) return <FormStatus kind="error">{friendlyError(error)}</FormStatus>;
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b border-line p-4">
        <h2 className="mr-auto text-lg">{title}</h2>
        <Select aria-label={`Filter ${title.toLowerCase()}`} value={filter} onChange={e => setFilter(e.target.value as Filter)} className="h-10 min-h-0 w-auto text-sm">
          {FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>
      </div>
      {loading ? <div className="grid gap-2 p-4">{[0, 1, 2].map(i => <Skeleton key={i} className="h-14" />)}</div>
        : items.length === 0 ? <div className="p-4"><EmptyState icon={<FileSignature className="size-6" />} title={empty} /></div>
        : <ul className="divide-y divide-line">{items}</ul>}
      {modal}
    </Card>
  );
}

function Row({ onClick, title, sub, what, reference, at, status }: {
  onClick: () => void; title: string; sub: string; what: string; reference: string | null; at: string | null; status: ApplicationStatus;
}) {
  return (
    <li>
      <button type="button" onClick={onClick} className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-cream/60">
        <span className="min-w-0 flex-1 basis-48"><span className="block truncate font-semibold">{title}</span><span className="block truncate text-xs text-plum-soft">{sub}</span></span>
        <span className="min-w-0 flex-1 basis-40 text-sm">{what}<span className="block text-xs text-plum-muted">{reference} · {istDate(at)}</span></span>
        <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>
      </button>
    </li>
  );
}
