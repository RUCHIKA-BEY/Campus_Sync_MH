// Student → My volunteering: invitations to answer, upcoming duties and
// confirmed duty (which can support an On-Duty claim).
import { HandHeart } from 'lucide-react';
import { Badge, Button, Card, EmptyState, FormStatus, PageHeader, Skeleton } from '../../components/ui';
import { useToast } from '../../components/Toaster';
import { friendlyError } from '../../lib/errors';
import { isConfigured } from '../../lib/env';
import {
  VOLUNTEER_ROLE_LABEL, VOLUNTEER_STATUS_LABEL, VOLUNTEER_STATUS_TONE, istWindow, useMyVolunteering, useRespondInvite, type MyAssignment,
} from '../../lib/volunteers';

function AssignmentCard({ a }: { a: MyAssignment }) {
  const respond = useRespondInvite();
  const toast = useToast();
  const open = a.status === 'invited' && Date.parse(a.duty_ends_at) > Date.now();
  return (
    <Card className="grid gap-2 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0"><h3 className="text-base">{a.event_title}</h3><p className="text-xs text-plum-soft">{a.club_name}{a.venue_name && ` · ${a.venue_name}`}</p></div>
        <Badge tone={VOLUNTEER_STATUS_TONE[a.status]}>{VOLUNTEER_STATUS_LABEL[a.status]}</Badge>
      </div>
      <p className="text-sm"><strong>{VOLUNTEER_ROLE_LABEL[a.responsibility]}</strong> · duty {istWindow(a.duty_starts_at, a.duty_ends_at)}</p>
      {a.duty_notes && <p className="text-sm text-plum-soft">“{a.duty_notes}”</p>}
      {a.status === 'completed' && a.verified_starts_at && a.verified_ends_at && (
        <p className="rounded-xl bg-sage-bg px-3 py-2 text-sm text-sage">Duty confirmed: {istWindow(a.verified_starts_at, a.verified_ends_at)}. You can claim On-Duty for classes you missed in that time.</p>
      )}
      {open && <>
        <p className="rounded-xl bg-amber-bg px-3 py-2 text-xs text-amber">Volunteering doesn’t give On-Duty by itself. After the event, if the organizer confirms your duty, you can claim OD for the classes you missed.</p>
        <div className="flex gap-2">
          <Button size="sm" loading={respond.isPending} onClick={() => respond.mutate({ id: a.id, accept: true }, { onSuccess: () => toast('Accepted. Thank you!', 'success'), onError: e => toast(friendlyError(e), 'error') })}>Accept</Button>
          <Button size="sm" variant="secondary" disabled={respond.isPending} onClick={() => respond.mutate({ id: a.id, accept: false }, { onSuccess: () => toast('Declined.', 'info'), onError: e => toast(friendlyError(e), 'error') })}>Decline</Button>
        </div>
      </>}
    </Card>
  );
}

export function MyVolunteeringPage() {
  const q = useMyVolunteering();
  const rows = q.data ?? [];
  const now = Date.now();
  const invites = rows.filter(a => a.status === 'invited' && Date.parse(a.duty_ends_at) > now);
  const upcoming = rows.filter(a => a.status === 'accepted');
  const past = rows.filter(a => !invites.includes(a) && !upcoming.includes(a));
  const section = (title: string, list: MyAssignment[]) => list.length > 0 && (
    <section className="grid gap-3"><h2 className="text-lg">{title}</h2>{list.map(a => <AssignmentCard key={a.id} a={a} />)}</section>
  );
  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
      <PageHeader kicker="Volunteering" title="My volunteer assignments">Duties organizers have invited you to, and the duty they confirmed afterwards.</PageHeader>
      {!isConfigured && <FormStatus kind="error">Volunteer assignments need the backend. Connect Supabase to use them.</FormStatus>}
      {q.isError && <FormStatus kind="error">{friendlyError(q.error)}</FormStatus>}
      {isConfigured && !q.isError && (!q.data ? <Skeleton className="h-40" /> : rows.length === 0
        ? <EmptyState icon={<HandHeart className="size-6" />} title="No volunteer assignments">When a club invites you to help at an event, it appears here.</EmptyState>
        : <div className="grid gap-8">{section('Invitations', invites)}{section('Upcoming duties', upcoming)}{section('History', past)}</div>)}
    </div>
  );
}
