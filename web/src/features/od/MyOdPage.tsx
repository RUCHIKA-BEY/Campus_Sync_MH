// Student → My On-Duty: pending claims, history, and each claim's
// printable application (/od/:id).
import { Link, useParams } from 'react-router';
import { ArrowLeft, BadgeCheck } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Card, EmptyState, FormStatus, PageHeader, Skeleton } from '../../components/ui';
import { PrintButton } from '../../components/FormalDocument';
import { friendlyError } from '../../lib/errors';
import { isConfigured } from '../../lib/env';
import { istDate } from '../../lib/applications';
import { useDepartments } from '../../lib/queries';
import { BASIS_LABEL, OD_LABEL, useMyOdClaims, type OdClaim } from '../../lib/od';
import { OdClaimDocument } from './OdClaimDocument';

const tone = (s: OdClaim['status']) => (s === 'approved' ? 'sage' : s === 'pending' ? 'amber' : 'muted');

export function MyOdPage() {
  const q = useMyOdClaims();
  const rows = q.data ?? [];
  const pending = rows.filter(c => c.status === 'pending');
  const history = rows.filter(c => c.status !== 'pending');
  const list = (title: string, items: OdClaim[]) => items.length > 0 && (
    <section className="grid gap-3">
      <h2 className="text-lg">{title}</h2>
      <Card className="overflow-hidden"><ul className="divide-y divide-line">
        {items.map(c => (
          <li key={c.id}>
            <Link to={c.kind === 'class_specific' ? `/od/${c.id}` : `/events/${c.event.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-cream/60">
              <span className="min-w-0 flex-1 basis-56">
                <span className="block truncate font-semibold">{c.event.title}</span>
                <span className="block text-xs text-plum-soft">
                  {c.kind === 'class_specific' ? `${c.reference} · ${c.basis ? BASIS_LABEL[c.basis] : ''} · ${c.periods_claimed} period${c.periods_claimed === 1 ? '' : 's'} claimed` : 'Earlier whole-event request'} · {istDate(c.requested_at)}
                </span>
              </span>
              {c.kind === 'class_specific' && c.status !== 'withdrawn' && (c.periods_approved > 0 || c.periods_rejected > 0) && (
                <span className="text-xs font-semibold text-plum-soft">{c.periods_approved} approved · {c.periods_rejected} rejected</span>
              )}
              <Badge tone={tone(c.status)}>{OD_LABEL[c.status]}</Badge>
            </Link>
          </li>
        ))}
      </ul></Card>
    </section>
  );
  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
      <PageHeader kicker="Academic" title="My On-Duty">Claims for classes you missed while taking part in, or volunteering at, an event. Open a claim from the event page after the event.</PageHeader>
      {!isConfigured && <FormStatus kind="error">On-Duty needs the backend. Connect Supabase to use it.</FormStatus>}
      {q.isError && <FormStatus kind="error">{friendlyError(q.error)}</FormStatus>}
      {isConfigured && !q.isError && (!q.data ? <Skeleton className="h-40" /> : rows.length === 0
        ? <EmptyState icon={<BadgeCheck className="size-6" />} title="No On-Duty claims">After an event you attended (checked in and out) or volunteered at, claim OD for the classes you missed from that event’s page.</EmptyState>
        : <div className="grid gap-8">{list('Waiting for a decision', pending)}{list('History', history)}</div>)}
    </div>
  );
}

export function OdClaimPage() {
  const { id } = useParams();
  const q = useMyOdClaims();
  const { profile } = useAuth();
  const departments = useDepartments();
  const c = q.data?.find(x => x.id === id);
  if (q.isPending) return <div className="mx-auto max-w-4xl px-4 py-10"><Skeleton className="h-96" /></div>;
  if (!c) return <div className="mx-auto max-w-4xl px-4 py-10"><FormStatus kind="error">{q.error ? friendlyError(q.error) : 'Claim not found.'}</FormStatus></div>;
  const dept = departments.data?.find(d => d.id === profile?.department_id)?.name ?? null;
  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-3">
        <Link to="/od" className="inline-flex items-center gap-1.5 text-sm font-semibold text-plum-soft hover:text-plum"><ArrowLeft className="size-4" />My On-Duty</Link>
        <div className="flex items-center gap-2"><Badge tone={tone(c.status)}>{OD_LABEL[c.status]}</Badge><PrintButton /></div>
      </div>
      <div className="print-area">
        <OdClaimDocument c={c} student={{ name: profile?.full_name ?? '', registration_number: profile?.registration_number ?? null, department: dept, academic_year: profile?.academic_year }} />
      </div>
    </div>
  );
}
