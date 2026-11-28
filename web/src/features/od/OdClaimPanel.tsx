// On-Duty on the event page, AFTER the event: the database lists only the
// classes that overlap the student's VERIFIED time there; the student marks
// each one Missed or Attended and declares it. Nothing is approved here.
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { BadgeCheck, FileText } from 'lucide-react';
import { Badge, Button, FormStatus, Skeleton, cx } from '../../components/ui';
import { useToast } from '../../components/Toaster';
import { friendlyError } from '../../lib/errors';
import { istDate } from '../../lib/applications';
import { BASIS_LABEL, OD_LABEL, useClaimOptions, useMyOdClaims, useSubmitOdClaim, type ClaimClass } from '../../lib/od';
import { OD_DECLARATION } from './OdClaimDocument';

const t = (iso: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
type Decl = 'missed' | 'attended';

function ClassRow({ c, value, onChange }: { c: ClaimClass; value: Decl; onChange: (d: Decl) => void }) {
  const pct = Math.min(100, Math.round((c.overlap_minutes / c.class_minutes) * 100));
  const off = c.already_claimed;
  return (
    <div className={cx('grid gap-2 rounded-xl border border-line bg-surface p-3', (off || value === 'attended') && 'opacity-70')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold">{c.subject} {c.course_code && <span className="text-xs font-normal text-plum-muted">{c.course_code}</span>}</p>
          <p className="text-xs text-plum-soft">{istDate(c.class_starts_at)} · {t(c.class_starts_at)} – {t(c.class_ends_at)} · overlap {c.overlap_minutes} of {c.class_minutes} min</p>
        </div>
        {off ? <Badge tone="muted">Already claimed</Badge> : (
          <div role="group" aria-label={`Did you attend ${c.subject}?`} className="inline-flex overflow-hidden rounded-lg border border-mauve-strong text-xs font-bold">
            {(['missed', 'attended'] as const).map(d => (
              <button key={d} type="button" aria-pressed={value === d} onClick={() => onChange(d)}
                      className={cx('px-3 py-1.5', value === d ? 'bg-plum text-ivory' : 'bg-surface text-plum-soft')}>{d === 'missed' ? 'Missed' : 'Attended'}</button>
            ))}
          </div>
        )}
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-mauve" aria-hidden><div className="h-full rounded-full bg-terracotta" style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

export function OdClaimPanel({ eventId, eventTitle }: { eventId: string; eventTitle: string }) {
  const opts = useClaimOptions(eventId);
  const mine = useMyOdClaims();
  const submit = useSubmitOdClaim();
  const toast = useToast();
  const [decl, setDecl] = useState<Record<string, Decl>>({});
  const [reason, setReason] = useState('');
  const [declared, setDeclared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const o = opts.data;
  const claims = (mine.data ?? []).filter(c => c.event.id === eventId);
  const latest = claims.find(c => c.status === 'pending' || c.status === 'approved') ?? claims[0];
  const classes = (o?.classes ?? []).filter(c => !c.already_claimed);
  const key = (c: ClaimClass) => `${c.slot_id}|${c.class_date}`;
  useEffect(() => { setDecl({}); }, [o?.classes?.length]);
  const missed = classes.filter(c => (decl[key(c)] ?? 'missed') === 'missed');

  if (opts.isPending) return <Skeleton className="mt-4 h-24" />;
  if (opts.isError) return <FormStatus kind="error">{friendlyError(opts.error)}</FormStatus>;
  // Nothing at all to show: not registered/volunteering and no claim.
  if (!o?.basis && !latest && !o?.event_od_eligible) return null;

  return (
    <div className="mt-4 grid gap-3 rounded-2xl border border-terracotta/20 bg-peach/60 p-4 text-sm">
      <p className="flex items-center gap-2 font-bold text-plum"><BadgeCheck className="size-4 text-terracotta" aria-hidden />On-Duty for missed classes</p>
      {latest && (
        <div className="grid gap-1.5">
          <Badge tone={latest.status === 'approved' ? 'sage' : latest.status === 'pending' ? 'amber' : 'muted'} className="justify-self-start">
            {latest.kind === 'class_specific' ? `${latest.reference} · ${OD_LABEL[latest.status]} · ${latest.periods_approved}/${latest.periods_claimed} periods approved` : OD_LABEL[latest.status]}
          </Badge>
          {latest.review_note && <p className="text-plum-soft"><strong className="text-plum">Reviewer:</strong> {latest.review_note}</p>}
          {latest.kind === 'class_specific' && <Link to={`/od/${latest.id}`} className="inline-flex items-center gap-1 justify-self-start font-semibold text-terracotta-deep hover:underline"><FileText className="size-4" />View application</Link>}
        </div>
      )}
      {o && !o.can_claim && o.reason && !(latest && latest.status !== 'withdrawn' && /already submitted/.test(o.reason)) && <p className="text-plum-soft">{o.reason}</p>}
      {o?.can_claim && (
        <form className="grid gap-3" onSubmit={e => {
          e.preventDefault(); setError(null);
          if (reason.trim().length < 10) return setError('Explain your claim in at least 10 characters.');
          submit.mutate({ eventId, reason, items: classes.map(c => ({ slot_id: c.slot_id, class_date: c.class_date, declaration: decl[key(c)] ?? 'missed' })) }, {
            onSuccess: ref => { toast(`Claim ${ref} sent for review.`, 'success'); setReason(''); setDeclared(false); },
            onError: err => setError(friendlyError(err)),
          });
        }}>
          <p className="text-plum-soft">
            Verified {o.basis && BASIS_LABEL[o.basis].toLowerCase()} time: {o.windows?.map(w => `${t(w.starts_at)} – ${t(w.ends_at)}`).join(', ')}.
            Only classes in that time are listed. Mark the ones you actually missed. Claims close {o.claim_until && istDate(o.claim_until)}.
          </p>
          {classes.map(c => <ClassRow key={key(c)} c={c} value={decl[key(c)] ?? 'missed'} onChange={d => setDecl(x => ({ ...x, [key(c)]: d }))} />)}
          <label className="grid gap-1 font-semibold text-plum-soft">Reason
            <textarea rows={2} maxLength={1000} value={reason} onChange={e => setReason(e.target.value)} placeholder={`e.g. Presented our project at “${eventTitle}”.`}
              className="w-full rounded-xl border border-line bg-field px-3 py-2 text-sm font-normal text-plum focus:border-plum focus:bg-surface focus:outline-none" />
          </label>
          <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5 size-4 accent-terracotta" checked={declared} onChange={e => setDeclared(e.target.checked)} /><span>{OD_DECLARATION}</span></label>
          <p className="rounded-xl bg-amber-bg px-3 py-2 text-xs text-amber">CampusSync has no official class-attendance records, so your claim is marked <strong>student-declared, not verified</strong> for the reviewer.</p>
          <FormStatus kind="error">{error}</FormStatus>
          <Button type="submit" size="sm" className="justify-self-start" disabled={!declared || missed.length === 0} loading={submit.isPending}>
            Submit OD claim ({missed.length} period{missed.length === 1 ? '' : 's'})
          </Button>
        </form>
      )}
    </div>
  );
}
