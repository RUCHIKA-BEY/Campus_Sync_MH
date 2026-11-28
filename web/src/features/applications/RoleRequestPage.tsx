// Application for Responsibility: create / edit while a draft or when
// changes were requested; afterwards, the formal document and its status.
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Button, Card, Field, FormStatus, Input, Kicker, Select, Skeleton } from '../../components/ui';
import { PrintButton } from '../../components/FormalDocument';
import { useToast } from '../../components/Toaster';
import { friendlyError } from '../../lib/errors';
import { isConfigured } from '../../lib/env';
import { useDepartments } from '../../lib/queries';
import { ROLE_LABELS } from '../../lib/types';
import {
  STATUS_LABEL, STATUS_TONE, editable, useAppDocuments, useApplicableClubs, useRoleRequest, useSaveRoleRequest,
  useSubmitApplication, useWithdrawApplication, type Membership, type RoleDraft,
} from '../../lib/applications';
import { ROLE_DECLARATION, RoleRequestDocument } from './ApplicationDocs';
import { DocumentsPanel } from './DocumentsPanel';

const textarea = 'w-full rounded-xl border border-line bg-field px-3.5 py-2.5 text-base text-plum placeholder:text-plum-muted focus:border-plum focus:bg-surface focus:outline-none focus:ring-3 focus:ring-plum/10';

export function RoleRequestPage() {
  const { id: param } = useParams();
  const isNew = param === 'new';
  const id = isNew ? undefined : param;
  const navigate = useNavigate();
  const toast = useToast();
  const { profile } = useAuth();
  const departments = useDepartments();
  const clubs = useApplicableClubs();
  const request = useRoleRequest(id);
  const docs = useAppDocuments('role_request', id);
  const save = useSaveRoleRequest();
  const submit = useSubmitApplication();
  const withdraw = useWithdrawApplication();
  const r = request.data;

  const [form, setForm] = useState<RoleDraft>({ club_id: '', membership: 'coordinator', responsibility: '', statement: '', supporting_info: '' });
  const [declared, setDeclared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (r) setForm({ club_id: r.club_id, membership: r.requested_membership, responsibility: r.proposed_responsibility, statement: r.statement_of_purpose, supporting_info: r.supporting_info ?? '' });
  }, [r]);

  if (!isNew && request.isPending) return <div className="mx-auto max-w-5xl px-4 py-10"><Skeleton className="h-96" /></div>;
  if (!isNew && !r) return <div className="mx-auto max-w-5xl px-4 py-10"><FormStatus kind="error">{request.error ? friendlyError(request.error) : 'Application not found.'}</FormStatus></div>;

  const canEdit = isNew || (r ? editable(r.status) && r.applicant_id === profile?.id : false);
  const dept = departments.data?.find(d => d.id === profile?.department_id);
  const profileComplete = Boolean(profile?.full_name && profile.registration_number && profile.department_id);
  const set = <K extends keyof RoleDraft>(k: K, v: RoleDraft[K]) => setForm(f => ({ ...f, [k]: v }));

  const saveDraft = async (): Promise<string | null> => {
    setError(null);
    if (!form.club_id) { setError('Choose a club.'); return null; }
    if (form.responsibility.trim().length < 2) { setError('Describe the responsibility.'); return null; }
    try {
      const saved = await save.mutateAsync({ id, ...form });
      if (isNew) navigate(`/applications/role/${saved}`, { replace: true });
      return saved;
    } catch (e) { setError(friendlyError(e)); return null; }
  };
  const onSave = async (e: FormEvent) => { e.preventDefault(); if (await saveDraft()) toast('Draft saved.', 'success'); };
  const onSubmit = async () => {
    if (form.statement.trim().length < 50) { setError('Explain your reason in at least 50 characters.'); return; }
    const saved = await saveDraft();
    if (!saved) return;
    try {
      const ref = await submit.mutateAsync({ kind: 'role_request', id: saved });
      toast(`Submitted. Your reference is ${ref}.`, 'success');
      setDeclared(false);
    } catch (e) { setError(friendlyError(e)); }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
      <Link to="/applications" className="no-print mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-plum-soft hover:text-plum"><ArrowLeft className="size-4" />My applications</Link>
      <div className="no-print mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <Kicker className="mb-2">Application for Responsibility</Kicker>
          <h1 className="text-[clamp(1.7rem,3.5vw,2.4rem)] leading-tight font-extrabold">{isNew ? 'Request a role' : r?.reference ?? 'Draft request'}</h1>
        </div>
        {r && <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>}
      </div>

      {!isConfigured && <div className="no-print mb-4"><FormStatus kind="error">Applications are saved to your account, so they need the backend. Connect Supabase to submit one.</FormStatus></div>}
      <div className="grid gap-6 lg:grid-cols-2">
        {canEdit ? (
          <form onSubmit={onSave} className="no-print grid content-start gap-4">
            {r?.status === 'changes_requested' && r.decision_remarks && (
              <p className="rounded-2xl border border-amber/25 bg-amber-bg p-4 text-sm text-amber"><strong>Changes requested:</strong> {r.decision_remarks}</p>
            )}
            <Card className="grid gap-4 p-5">
              <h2 className="text-lg">Applicant</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Full name"><Input readOnly value={profile?.full_name ?? ''} /></Field>
                <Field label="University email"><Input readOnly value={profile?.email ?? ''} /></Field>
                <Field label="Registration / employee no."><Input readOnly value={profile?.registration_number ?? 'Missing'} /></Field>
                <Field label="Department"><Input readOnly value={dept ? `${dept.name}` : 'Missing'} /></Field>
                <Field label="Current role"><Input readOnly value={profile ? ROLE_LABELS[profile.role] : ''} /></Field>
                <Field label="Requested role"><Input readOnly value="Organizer" /></Field>
              </div>
              <p className="text-xs text-plum-muted">Taken from your profile when you submit. {!profileComplete && <Link to="/profile" className="font-semibold text-terracotta-deep underline">Complete your profile</Link>}</p>
            </Card>
            <Card className="grid gap-4 p-5">
              <h2 className="text-lg">Responsibility</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Club">
                  <Select value={form.club_id} onChange={e => set('club_id', e.target.value)} required>
                    <option value="">Choose a club…</option>
                    {(clubs.data ?? []).map(c => <option key={c.id} value={c.id}>{c.name} ({c.short_name})</option>)}
                  </Select>
                </Field>
                <Field label="Position">
                  <Select value={form.membership} onChange={e => set('membership', e.target.value as Membership)}>
                    <option value="coordinator">Coordinator</option><option value="lead">Club lead</option>
                  </Select>
                </Field>
              </div>
              <Field label="Proposed responsibility" hint="For example: Workshop coordinator, plan and run monthly sessions.">
                <Input value={form.responsibility} maxLength={200} onChange={e => set('responsibility', e.target.value)} required />
              </Field>
              <Field label="Reason for requesting access" hint={`${form.statement.trim().length} / 50–3000 characters`}>
                <textarea className={textarea} rows={5} maxLength={3000} value={form.statement} onChange={e => set('statement', e.target.value)} />
              </Field>
              <Field label="Supporting information (optional)">
                <textarea className={textarea} rows={3} maxLength={2000} value={form.supporting_info} onChange={e => set('supporting_info', e.target.value)} />
              </Field>
              <div className="grid gap-2">
                <span className="text-[13px] font-semibold text-plum-soft">Supporting documents (optional)</span>
                {id ? <DocumentsPanel kind="role_request" id={id} canEdit /> : <p className="text-sm text-plum-muted">Save the draft first, then attach documents.</p>}
              </div>
              <p className="rounded-xl bg-cream p-3 text-xs text-plum-soft">DSA and Admin are institutional appointments, not requests.</p>
            </Card>
            <Card className="grid gap-3 p-5">
              <label className="flex items-start gap-3 text-sm">
                <input type="checkbox" className="mt-1 size-4 accent-terracotta" checked={declared} onChange={e => setDeclared(e.target.checked)} />
                <span>{ROLE_DECLARATION}</span>
              </label>
              <FormStatus kind="error">{error}</FormStatus>
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={onSubmit} disabled={!declared || !profileComplete} loading={submit.isPending} loadingLabel="Submitting…">Submit application</Button>
                <Button type="submit" variant="secondary" loading={save.isPending && !submit.isPending}>Save draft</Button>
                {r && <Button type="button" variant="ghost" onClick={() => withdraw.mutate({ kind: 'role_request', id: r.id }, { onSuccess: () => toast('Request withdrawn.', 'info'), onError: e => toast(friendlyError(e), 'error') })}>Withdraw</Button>}
              </div>
            </Card>
          </form>
        ) : r && (
          <div className="no-print grid content-start gap-4">
            <Card className="grid gap-3 p-5 text-sm">
              <p><strong>Status:</strong> {STATUS_LABEL[r.status]}{r.status === 'submitted' && ' · waiting for an administrator'}{r.status === 'under_review' && ' · an administrator is reviewing it'}</p>
              {r.decision_remarks && <p><strong>Remarks:</strong> {r.decision_remarks}</p>}
              <div className="grid gap-2"><strong>Documents</strong><DocumentsPanel kind="role_request" id={r.id} canEdit={false} /></div>
              <div className="flex flex-wrap gap-2">
                <PrintButton />
                {(r.status === 'submitted' || r.status === 'under_review') && r.applicant_id === profile?.id && (
                  <Button variant="ghost" size="sm" loading={withdraw.isPending}
                          onClick={() => withdraw.mutate({ kind: 'role_request', id: r.id }, { onSuccess: () => toast('Request withdrawn.', 'info'), onError: e => toast(friendlyError(e), 'error') })}>Withdraw</Button>
                )}
              </div>
            </Card>
          </div>
        )}
        <div className="print-area min-w-0">
          {r ? <RoleRequestDocument r={r} docs={docs.data} />
             : <p className="no-print rounded-2xl border border-dashed border-mauve-strong p-6 text-center text-sm text-plum-soft">Save a draft to see the formal application here.</p>}
        </div>
      </div>
    </div>
  );
}
