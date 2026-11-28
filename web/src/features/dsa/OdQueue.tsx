// DSA desk → On-Duty. Class-specific claims are reviewed with their
// evidence and decided class by class (decide_od_items). Older whole-event
// requests filed before the change keep the simple Approve / Reject.
import { useState } from 'react';
import { CheckCircle2, ClipboardCheck, XCircle } from 'lucide-react';
import { Badge, Button, Card, EmptyState, FormStatus, Skeleton, cx } from '../../components/ui';
import { Modal } from '../../components/Modal';
import { ReasonDialog } from '../../components/ReasonDialog';
import { PrintButton } from '../../components/FormalDocument';
import { useToast } from '../../components/Toaster';
import { friendlyError } from '../../lib/errors';
import { istDate } from '../../lib/applications';
import { BASIS_LABEL, OD_LABEL, useDecideOd, useDecideOdItems, useOdReview, useOdReviewQueue, type OdClaim } from '../../lib/od';
import { OdClaimDocument } from '../od/OdClaimDocument';

const t = (iso: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

export function OdQueue() {
  const [showDecided, setShowDecided] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const q = useOdReviewQueue(showDecided ? null : 'pending');
  if (q.isError) return <FormStatus kind="error">{friendlyError(q.error)}</FormStatus>;
  return (
    <div className="grid gap-3">
      <label className="flex items-center gap-2 justify-self-end text-sm font-semibold text-plum-soft">
        <input type="checkbox" checked={showDecided} onChange={e => setShowDecided(e.target.checked)} className="size-4 accent-terracotta" />
        Show decided claims too
      </label>
      {q.isPending ? <Skeleton className="h-40" />
        : !q.data.length ? (
          <EmptyState icon={<ClipboardCheck className="size-6" />} title={showDecided ? 'No On-Duty claims yet' : 'No pending On-Duty claims'}>
            After an event, students claim OD for the specific classes they missed during their verified participation or volunteer duty.
          </EmptyState>
        ) : q.data.map(c => c.kind === 'class_specific' ? <ClaimRow key={c.id} c={c} onOpen={() => setOpen(c.id)} /> : <LegacyRow key={c.id} c={c} />)}
      {open && <ReviewDialog id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ClaimRow({ c, onOpen }: { c: OdClaim; onOpen: () => void }) {
  return (
    <Card className="flex flex-wrap items-center gap-3 p-4">
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={c.status === 'approved' ? 'sage' : c.status === 'pending' ? 'amber' : 'muted'}>{OD_LABEL[c.status]}</Badge>
          {c.attendance_evidence === 'student_declared' && <Badge tone="muted">Student-declared</Badge>}
          <span className="text-xs text-plum-soft">{c.reference} · {c.basis ? BASIS_LABEL[c.basis] : ''}</span>
        </div>
        <p className="mt-1.5 font-semibold">{c.student?.name} <span className="text-xs font-normal text-plum-soft">{[c.student?.registration_number, c.student?.department].filter(Boolean).join(' · ')}</span></p>
        <p className="text-xs text-plum-soft">{c.event.title} · {istDate(c.event.starts_at)} · {c.periods_claimed} period{c.periods_claimed === 1 ? '' : 's'} claimed{c.periods_approved + c.periods_rejected > 0 ? ` · ${c.periods_approved} approved, ${c.periods_rejected} rejected` : ''}</p>
      </div>
      <Button size="sm" variant={c.status === 'pending' ? 'primary' : 'secondary'} onClick={onOpen}>{c.status === 'pending' ? 'Review' : 'View'}</Button>
    </Card>
  );
}

function ReviewDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const r = useOdReview(id);
  const decide = useDecideOdItems();
  const toast = useToast();
  const [choice, setChoice] = useState<Record<string, 'approve' | 'reject'>>({});
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const d = r.data;
  const pending = (d?.items ?? []).filter(i => i.decision === 'pending');
  const anyReject = Object.values(choice).includes('reject');

  const save = () => {
    setError(null);
    if (!Object.keys(choice).length) return setError('Choose Approve or Reject for at least one class.');
    if (anyReject && note.trim().length < 10) return setError('Give a reason of at least 10 characters for rejected classes.');
    decide.mutate({ id, decisions: choice, note }, {
      onSuccess: res => { toast(res.pending ? `Saved. ${res.pending} class${res.pending === 1 ? '' : 'es'} still pending.` : 'Claim decided. The student was notified.', 'success'); setChoice({}); if (!res.pending) onClose(); },
      onError: e => setError(friendlyError(e)),
    });
  };

  return (
    <Modal wide open onOpenChange={o => !o && onClose()} title={d?.reference ?? 'On-Duty claim'} description="Check the evidence, then decide each class period. Every decision is audited.">
      {!d ? (r.isError ? <FormStatus kind="error">{friendlyError(r.error)}</FormStatus> : <Skeleton className="h-64" />) : (
        <div className="grid gap-5">
          <div className="no-print grid gap-2 rounded-2xl bg-cream p-4 text-sm sm:grid-cols-2">
            <p><span className="block text-xs text-plum-muted">Event approval</span><strong>{d.event_approval?.status}</strong>{d.event_approval?.reviewed_by && ` by ${d.event_approval.reviewed_by}`}{d.event_approval && !d.event_approval.od_eligible && d.basis === 'volunteer' && ' · volunteers only'}</p>
            <p><span className="block text-xs text-plum-muted">Registration</span><strong>{d.registration ? `${d.registration.status} · ${istDate(d.registration.registered_at)}` : 'Not registered'}</strong></p>
            <p><span className="block text-xs text-plum-muted">Attendance evidence</span><strong>{d.attendance ? `In ${t(d.attendance.checked_in_at)} (${d.attendance.method})${d.attendance.checked_out_at ? ` · out ${t(d.attendance.checked_out_at)}` : ''}${d.attendance.confirmed_until ? ` · confirmed until ${t(d.attendance.confirmed_until)}` : ''}` : '—'}</strong></p>
            <p><span className="block text-xs text-plum-muted">Volunteer duty</span><strong>{d.volunteer ? `${d.volunteer.responsibility.replace(/_/g, ' ')} · ${t(d.volunteer.verified_starts_at)}–${t(d.volunteer.verified_ends_at)}${d.volunteer.verified_by ? ` · by ${d.volunteer.verified_by}` : ''}` : '—'}</strong></p>
            <p><span className="block text-xs text-plum-muted">Class attendance</span><strong className="text-amber">{d.attendance_evidence === 'official_record' ? 'Official record' : 'Student-declared, not verified'}</strong></p>
            <p><span className="block text-xs text-plum-muted">Earlier OD for these classes</span><strong>{d.previous.length ? d.previous.map(p => `${p.subject} ${istDate(p.class_date)} (${p.reference ?? 'legacy'}: ${p.decision})`).join('; ') : 'None'}</strong></p>
          </div>

          {pending.length > 0 && (
            <div className="no-print grid gap-2">
              <h3 className="text-base">Decide each class</h3>
              {pending.map(i => (
                <div key={i.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-line p-3 text-sm">
                  <span className="min-w-0 flex-1 basis-56"><strong>{i.subject}</strong> {i.course_code}<span className="block text-xs text-plum-soft">{istDate(i.class_starts_at)} · {t(i.class_starts_at)} – {t(i.class_ends_at)} · overlap {i.overlap_minutes} min</span></span>
                  <div role="group" aria-label={`Decision for ${i.subject}`} className="inline-flex overflow-hidden rounded-lg border border-mauve-strong text-xs font-bold">
                    {(['approve', 'reject'] as const).map(v => (
                      <button key={v} type="button" aria-pressed={choice[i.id] === v} onClick={() => setChoice(c => ({ ...c, [i.id]: v }))}
                              className={cx('px-3 py-1.5', choice[i.id] === v ? (v === 'approve' ? 'bg-sage text-white' : 'bg-terracotta-deep text-white') : 'bg-surface text-plum-soft')}>
                        {v === 'approve' ? 'Approve' : 'Reject'}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="ghost" onClick={() => setChoice(Object.fromEntries(pending.map(i => [i.id, 'approve'])))}>Approve all listed</Button>
              </div>
              <label className="grid gap-1 text-[13px] font-semibold text-plum-soft">Note to the student <span className="font-normal text-plum-muted">(required to reject)</span>
                <textarea rows={2} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} className="w-full rounded-xl border border-line bg-field px-3 py-2 text-sm text-plum focus:border-plum focus:bg-surface focus:outline-none" />
              </label>
              <FormStatus kind="error">{error}</FormStatus>
              <div className="flex justify-end"><Button loading={decide.isPending} onClick={save}>Save decisions</Button></div>
            </div>
          )}
          <div className="flex justify-end no-print"><PrintButton /></div>
          <div className="print-area"><OdClaimDocument c={d} evidence={d} /></div>
        </div>
      )}
    </Modal>
  );
}

// Requests filed before class-specific OD (whole-event, pre-event).
function LegacyRow({ c }: { c: OdClaim }) {
  const decide = useDecideOd();
  const toast = useToast();
  const [rejecting, setRejecting] = useState(false);
  return (
    <Card className="flex flex-wrap items-center gap-3 p-4">
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex flex-wrap items-center gap-2"><Badge tone={c.status === 'approved' ? 'sage' : c.status === 'pending' ? 'amber' : 'muted'}>{OD_LABEL[c.status]}</Badge><Badge tone="muted">Earlier whole-event request</Badge></div>
        <p className="mt-1.5 font-semibold">{c.student?.name} <span className="text-xs font-normal text-plum-soft">{c.student?.registration_number}</span></p>
        <p className="text-xs text-plum-soft">{c.event.title} · {istDate(c.event.starts_at)} · {(c.legacy_conflicts ?? []).map(k => k.subject).join(', ') || 'no classes recorded'}</p>
        <p className="mt-1 text-sm text-plum-soft">“{c.reason}”</p>
      </div>
      {c.status === 'pending' && (
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" className="text-terracotta-deep" onClick={() => setRejecting(true)}><XCircle className="size-4" />Reject</Button>
          <Button size="sm" loading={decide.isPending} onClick={() => decide.mutate({ id: c.id, decision: 'approve' }, { onSuccess: () => toast('OD approved.', 'success'), onError: e => toast(friendlyError(e), 'error') })}><CheckCircle2 className="size-4" />Approve</Button>
        </div>
      )}
      {rejecting && (
        <ReasonDialog title="Reject On-Duty request" label="Reason (shown to the student)" confirmLabel="Reject" onClose={() => setRejecting(false)}
          onConfirm={async reason => { try { await decide.mutateAsync({ id: c.id, decision: 'reject', note: reason }); toast('OD rejected.'); } catch (e) { throw new Error(friendlyError(e)); } }} />
      )}
    </Card>
  );
}
