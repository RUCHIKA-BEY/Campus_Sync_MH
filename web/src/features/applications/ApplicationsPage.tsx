// "My applications": the signed-in user's role requests and club proposals.
import { Link } from 'react-router';
import { Building2, FileSignature, Plus } from 'lucide-react';
import { Badge, ButtonLink, Card, EmptyState, FormStatus, PageHeader, Skeleton } from '../../components/ui';
import { friendlyError } from '../../lib/errors';
import { isConfigured } from '../../lib/env';
import {
  MEMBERSHIP_LABEL, STATUS_LABEL, STATUS_TONE, istDate, useClubApplications, useRoleRequests,
} from '../../lib/applications';

export function ApplicationsPage() {
  const roles = useRoleRequests('mine');
  const clubs = useClubApplications('mine');
  const loading = !roles.data || !clubs.data;
  const error = roles.error ?? clubs.error;
  const items = [
    ...(roles.data ?? []).map(r => ({
      key: `r-${r.id}`, to: `/applications/role/${r.id}`, icon: FileSignature, kind: 'Role request',
      title: `${MEMBERSHIP_LABEL[r.requested_membership]}, ${r.club?.name ?? 'club'}`, reference: r.reference, status: r.status, at: r.submitted_at ?? r.updated_at,
    })),
    ...(clubs.data ?? []).map(a => ({
      key: `c-${a.id}`, to: `/applications/club/${a.id}`, icon: Building2, kind: 'New club',
      title: a.proposed_name || 'Untitled club', reference: a.reference, status: a.status, at: a.submitted_at ?? a.updated_at,
    })),
  ].sort((x, y) => y.at.localeCompare(x.at));

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
      <PageHeader kicker="Formal applications" title="My applications"
        actions={<div className="flex flex-wrap gap-2">
          <ButtonLink to="/applications/role/new" variant="secondary"><Plus className="size-4" />Request a role</ButtonLink>
          <ButtonLink to="/applications/club/new"><Plus className="size-4" />Apply to create a club</ButtonLink>
        </div>}>
        Ask for organizer responsibility in a club, or propose a new club. Administrators review each application; nothing changes until they approve it.
      </PageHeader>

      {!isConfigured && <FormStatus kind="error">Applications are saved to your account, so they need the backend. Connect Supabase to use them.</FormStatus>}
      {error && <FormStatus kind="error">{friendlyError(error)}</FormStatus>}
      {isConfigured && !error && (loading ? <div className="grid gap-3">{[0, 1].map(i => <Skeleton key={i} className="h-20" />)}</div>
        : items.length === 0
          ? <EmptyState icon={<FileSignature className="size-6" />} title="No applications yet">
              Want to help run a club’s events? Request the organizer role for it. Starting something new? Apply to create a club.
            </EmptyState>
          : (
            <Card className="overflow-hidden">
              <ul className="divide-y divide-line">
                {items.map(i => (
                  <li key={i.key}>
                    <Link to={i.to} className="flex flex-wrap items-center gap-3 px-4 py-3.5 hover:bg-cream/60">
                      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-peach text-terracotta-deep"><i.icon className="size-5" aria-hidden /></span>
                      <span className="min-w-0 flex-1 basis-52">
                        <span className="block truncate font-semibold">{i.title}</span>
                        <span className="block text-xs text-plum-soft">{i.kind} · {i.reference ?? 'Draft'} · {istDate(i.at)}</span>
                      </span>
                      <Badge tone={STATUS_TONE[i.status]}>{STATUS_LABEL[i.status]}</Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          ))}

      <p className="mt-6 rounded-2xl border border-line bg-surface p-4 text-sm text-plum-soft">
        <strong className="text-plum">DSA and Admin access</strong> are institutional appointments made by the university, not requests.
        Contact the Office of the DSA if you have been appointed.
      </p>
    </div>
  );
}
