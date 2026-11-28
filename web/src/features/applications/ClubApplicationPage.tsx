// Application to Establish a New Club.
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowLeft, Search, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Button, Card, Field, FormStatus, Input, Kicker, Select, Skeleton } from '../../components/ui';
import { PrintButton } from '../../components/FormalDocument';
import { useToast } from '../../components/Toaster';
import { friendlyError } from '../../lib/errors';
import { isConfigured } from '../../lib/env';
import { useCategories, useDepartments } from '../../lib/queries';
import {
  STATUS_LABEL, STATUS_TONE, editable, lookupStudent, useAppDocuments, useClubApplication, useSaveClubApplication,
  useSubmitApplication, useWithdrawApplication, type ClubDraft, type StudentMatch,
} from '../../lib/applications';
import { CLUB_DECLARATION, ClubApplicationDocument } from './ApplicationDocs';
import { DocumentsPanel } from './DocumentsPanel';

const textarea = 'w-full rounded-xl border border-line bg-field px-3.5 py-2.5 text-base text-plum placeholder:text-plum-muted focus:border-plum focus:bg-surface focus:outline-none focus:ring-3 focus:ring-plum/10';
const EMPTY: ClubDraft = {
  proposed_name: '', proposed_short_name: '', category_id: '', department_id: '', purpose_and_objectives: '', planned_activities: '',
  annual_activity_plan: '', proposed_lead_id: '', faculty_mentor_name: '', faculty_mentor_department: '', faculty_mentor_email: '',
  estimated_initial_budget: '0', founding_members: [],
};
interface Person { id: string; name: string; reg: string | null }

/** Find a student by registration number. */
function StudentPicker({ label, onPick }: { label: string; onPick: (s: StudentMatch) => void }) {
  const [reg, setReg] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const find = async () => {
    setMsg(null); setBusy(true);
    try {
      const s = await lookupStudent(reg);
      if (s) { onPick(s); setReg(''); } else setMsg('No active student with that registration number.');
    } catch (e) { setMsg(friendlyError(e)); } finally { setBusy(false); }
  };
  return (
    <div className="grid gap-1.5">
      <span className="text-[13px] font-semibold text-plum-soft">{label}</span>
      <div className="flex gap-2">
        <Input aria-label={`${label}: registration number`} placeholder="Registration number" value={reg} onChange={e => setReg(e.target.value)}
               onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (reg.trim()) find(); } }} />
        <Button type="button" variant="secondary" onClick={find} disabled={!reg.trim()} loading={busy}><Search className="size-4" />Find</Button>
      </div>
      {msg && <span className="text-xs text-terracotta-deep">{msg}</span>}
    </div>
  );
}

export function ClubApplicationPage() {
  const { id: param } = useParams();
  const isNew = param === 'new';
  const id = isNew ? undefined : param;
  const navigate = useNavigate();
  const toast = useToast();
  const { profile } = useAuth();
  const categories = useCategories();
  const departments = useDepartments();
  const app = useClubApplication(id);
  const docs = useAppDocuments('club_application', id);
  const save = useSaveClubApplication();
  const submit = useSubmitApplication();
  const withdraw = useWithdrawApplication();
  const a = app.data;

  const [form, setForm] = useState<ClubDraft>(EMPTY);
  const [lead, setLead] = useState<Person | null>(null);
  const [members, setMembers] = useState<Person[]>([]);
  const [declared, setDeclared] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (a) {
      setForm({
        proposed_name: a.proposed_name, proposed_short_name: a.proposed_short_name, category_id: a.category_id ?? '', department_id: a.department_id ?? '',
        purpose_and_objectives: a.purpose_and_objectives, planned_activities: a.planned_activities, annual_activity_plan: a.annual_activity_plan ?? '',
        proposed_lead_id: a.proposed_lead_id, faculty_mentor_name: a.faculty_mentor_name ?? '', faculty_mentor_department: a.faculty_mentor_department ?? '',
        faculty_mentor_email: a.faculty_mentor_email ?? '', estimated_initial_budget: String(a.estimated_initial_budget), founding_members: [],
      });
      setLead({ id: a.proposed_lead_id, name: a.lead?.full_name ?? 'Proposed lead', reg: a.lead?.registration_number ?? null });
      setMembers(a.members.map(m => ({ id: m.student_id, name: m.student?.full_name ?? 'Student', reg: m.student?.registration_number ?? null })));
    } else if (isNew && profile && !lead) {
      setLead({ id: profile.id, name: profile.full_name, reg: profile.registration_number });
    }
  }, [a, isNew, profile]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!isNew && app.isPending) return <div className="mx-auto max-w-5xl px-4 py-10"><Skeleton className="h-96" /></div>;
  if (!isNew && !a) return <div className="mx-auto max-w-5xl px-4 py-10"><FormStatus kind="error">{app.error ? friendlyError(app.error) : 'Application not found.'}</FormStatus></div>;

  const canEdit = isNew || (a ? editable(a.status) && a.applicant_id === profile?.id : false);
  const set = <K extends keyof ClubDraft>(k: K, v: ClubDraft[K]) => setForm(f => ({ ...f, [k]: v }));
  const data = (): ClubDraft => ({ ...form, proposed_lead_id: lead?.id ?? '', founding_members: members.map(m => ({ student_id: m.id, role_in_club: 'Founding member' })) });

  const saveDraft = async (): Promise<string | null> => {
    setError(null);
    if (form.proposed_name.trim().length < 2) { setError('Enter the proposed club name.'); return null; }
    if (!/^[A-Z0-9]{1,4}$/.test(form.proposed_short_name)) { setError('Short name: 1–4 capital letters or digits.'); return null; }
    if (!lead) { setError('Choose the proposed lead.'); return null; }
    try {
      const saved = await save.mutateAsync({ id, data: data() });
      if (isNew) navigate(`/applications/club/${saved}`, { replace: true });
      return saved;
    } catch (e) { setError(friendlyError(e)); return null; }
  };
  const onSave = async (e: FormEvent) => { e.preventDefault(); if (await saveDraft()) toast('Draft saved.', 'success'); };
  const onSubmit = async () => {
    const saved = await saveDraft();
    if (!saved) return;
    try {
      const ref = await submit.mutateAsync({ kind: 'club_application', id: saved });
      toast(`Submitted. Your reference is ${ref}.`, 'success');
      setDeclared(false);
    } catch (e) { setError(friendlyError(e)); }
  };
  const addMember = (s: StudentMatch) => {
    if (members.some(m => m.id === s.id)) return;
    setMembers(ms => [...ms, { id: s.id, name: s.full_name, reg: s.registration_number }]);
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
      <Link to="/applications" className="no-print mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-plum-soft hover:text-plum"><ArrowLeft className="size-4" />My applications</Link>
      <div className="no-print mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <Kicker className="mb-2">Application to Establish a New Club</Kicker>
          <h1 className="text-[clamp(1.7rem,3.5vw,2.4rem)] leading-tight font-extrabold">{isNew ? 'Propose a new club' : a?.reference ?? 'Draft proposal'}</h1>
        </div>
        {a && <Badge tone={STATUS_TONE[a.status]}>{STATUS_LABEL[a.status]}</Badge>}
      </div>

      {!isConfigured && <div className="no-print mb-4"><FormStatus kind="error">Applications are saved to your account, so they need the backend. Connect Supabase to submit one.</FormStatus></div>}
      <div className="grid gap-6 lg:grid-cols-2">
        {canEdit ? (
          <form onSubmit={onSave} className="no-print grid content-start gap-4">
            {a?.status === 'changes_requested' && a.decision_remarks && (
              <p className="rounded-2xl border border-amber/25 bg-amber-bg p-4 text-sm text-amber"><strong>Changes requested:</strong> {a.decision_remarks}</p>
            )}
            <Card className="grid gap-4 p-5">
              <h2 className="text-lg">Proposed club</h2>
              <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
                <Field label="Club name"><Input value={form.proposed_name} maxLength={120} onChange={e => set('proposed_name', e.target.value)} required /></Field>
                <Field label="Short name" hint="Up to 4 capitals">
                  <Input value={form.proposed_short_name} maxLength={4} onChange={e => set('proposed_short_name', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} required />
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Category">
                  <Select value={form.category_id} onChange={e => set('category_id', e.target.value)}>
                    <option value="">Choose…</option>{(categories.data ?? []).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </Select>
                </Field>
                <Field label="Affiliation">
                  <Select value={form.department_id} onChange={e => set('department_id', e.target.value)}>
                    <option value="">University-wide</option>{(departments.data ?? []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </Select>
                </Field>
              </div>
              <Field label="Purpose and objectives" hint="At least 50 characters">
                <textarea className={textarea} rows={4} maxLength={3000} value={form.purpose_and_objectives} onChange={e => set('purpose_and_objectives', e.target.value)} />
              </Field>
              <Field label="Planned activities" hint="At least 50 characters">
                <textarea className={textarea} rows={4} maxLength={3000} value={form.planned_activities} onChange={e => set('planned_activities', e.target.value)} />
              </Field>
              <Field label="Annual activity plan (optional)" hint="For example: Aug: orientation · Oct: workshop · Feb: contest">
                <textarea className={textarea} rows={3} maxLength={3000} value={form.annual_activity_plan} onChange={e => set('annual_activity_plan', e.target.value)} />
              </Field>
              <Field label="Estimated initial budget (₹)">
                <Input type="number" min={0} step="0.01" inputMode="decimal" value={form.estimated_initial_budget} onChange={e => set('estimated_initial_budget', e.target.value)} />
              </Field>
            </Card>

            <Card className="grid gap-4 p-5">
              <h2 className="text-lg">People</h2>
              <div className="grid gap-1">
                <span className="text-[13px] font-semibold text-plum-soft">Proposed lead</span>
                {lead && <p className="rounded-xl bg-cream px-3 py-2 text-sm"><strong>{lead.name}</strong>{lead.reg && ` · ${lead.reg}`}</p>}
              </div>
              <StudentPicker label="Change the proposed lead" onPick={s => setLead({ id: s.id, name: s.full_name, reg: s.registration_number })} />
              <div className="grid gap-2">
                <span className="text-[13px] font-semibold text-plum-soft">Founding members ({members.length}, at least 3)</span>
                {members.map(m => (
                  <p key={m.id} className="flex items-center justify-between gap-2 rounded-xl bg-cream px-3 py-2 text-sm">
                    <span><strong>{m.name}</strong>{m.reg && ` · ${m.reg}`}</span>
                    <button type="button" aria-label={`Remove ${m.name}`} className="rounded-lg p-1 text-plum-soft hover:bg-mauve" onClick={() => setMembers(ms => ms.filter(x => x.id !== m.id))}><X className="size-4" /></button>
                  </p>
                ))}
                <StudentPicker label="Add a founding member" onPick={addMember} />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Faculty mentor (optional)"><Input value={form.faculty_mentor_name} maxLength={120} onChange={e => set('faculty_mentor_name', e.target.value)} /></Field>
                <Field label="Mentor’s department"><Input value={form.faculty_mentor_department} maxLength={120} onChange={e => set('faculty_mentor_department', e.target.value)} /></Field>
              </div>
              <Field label="Mentor’s email"><Input type="email" value={form.faculty_mentor_email} onChange={e => set('faculty_mentor_email', e.target.value)} /></Field>
            </Card>

            <Card className="grid gap-3 p-5">
              <span className="text-[13px] font-semibold text-plum-soft">Supporting documents (optional): constitution, mentor’s consent</span>
              {id ? <DocumentsPanel kind="club_application" id={id} canEdit /> : <p className="text-sm text-plum-muted">Save the draft first, then attach documents.</p>}
              <label className="mt-2 flex items-start gap-3 text-sm">
                <input type="checkbox" className="mt-1 size-4 accent-terracotta" checked={declared} onChange={e => setDeclared(e.target.checked)} />
                <span>{CLUB_DECLARATION}</span>
              </label>
              <FormStatus kind="error">{error}</FormStatus>
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={onSubmit} disabled={!declared} loading={submit.isPending} loadingLabel="Submitting…">Submit application</Button>
                <Button type="submit" variant="secondary" loading={save.isPending && !submit.isPending}>Save draft</Button>
                {a && <Button type="button" variant="ghost" onClick={() => withdraw.mutate({ kind: 'club_application', id: a.id }, { onSuccess: () => toast('Application withdrawn.', 'info'), onError: e => toast(friendlyError(e), 'error') })}>Withdraw</Button>}
              </div>
            </Card>
          </form>
        ) : a && (
          <div className="no-print grid content-start gap-4">
            <Card className="grid gap-3 p-5 text-sm">
              <p><strong>Status:</strong> {STATUS_LABEL[a.status]}</p>
              {a.decision_remarks && <p><strong>Remarks:</strong> {a.decision_remarks}</p>}
              {a.created_club_id && <p><Link to="/clubs" className="font-semibold text-terracotta-deep underline">{a.proposed_name}</Link> is now an official club.</p>}
              <div className="grid gap-2"><strong>Documents</strong><DocumentsPanel kind="club_application" id={a.id} canEdit={false} /></div>
              <div className="flex flex-wrap gap-2">
                <PrintButton />
                {(a.status === 'submitted' || a.status === 'under_review') && a.applicant_id === profile?.id && (
                  <Button variant="ghost" size="sm" loading={withdraw.isPending}
                          onClick={() => withdraw.mutate({ kind: 'club_application', id: a.id }, { onSuccess: () => toast('Application withdrawn.', 'info'), onError: e => toast(friendlyError(e), 'error') })}>Withdraw</Button>
                )}
              </div>
            </Card>
          </div>
        )}
        <div className="print-area min-w-0">
          {a ? <ClubApplicationDocument a={a} docs={docs.data} />
             : <p className="no-print rounded-2xl border border-dashed border-mauve-strong p-6 text-center text-sm text-plum-soft">Save a draft to see the formal application here.</p>}
        </div>
      </div>
    </div>
  );
}
