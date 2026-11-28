// Organizer view of On-Duty for their event: status and COUNTS only.
// Subjects, class times and timetables are never shown to organizers.
import { Modal } from '../../components/Modal';
import { Badge, FormStatus, Skeleton } from '../../components/ui';
import { friendlyError } from '../../lib/errors';
import { BASIS_LABEL, OD_LABEL, useOrganizerOdSummary } from '../../lib/od';

export function OdSummaryDialog({ eventId, title, onClose }: { eventId: string; title: string; onClose: () => void }) {
  const q = useOrganizerOdSummary(eventId, true);
  return (
    <Modal wide open onOpenChange={o => !o && onClose()} title={`On-Duty: ${title}`}
           description="Claims by participants and volunteers. You see the status and number of class periods only; the DSA sees the classes.">
      {q.isError ? <FormStatus kind="error">{friendlyError(q.error)}</FormStatus> : !q.data ? <Skeleton className="h-32" /> : q.data.length === 0
        ? <p className="rounded-2xl border border-dashed border-mauve-strong p-6 text-center text-sm text-plum-soft">No On-Duty claims for this event.</p>
        : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead><tr className="border-b border-line text-left text-[11px] tracking-wide text-plum-muted uppercase">
                <th className="py-2">Student</th><th className="py-2">Basis</th><th className="py-2 text-right">Periods claimed</th><th className="py-2 text-right">Approved</th><th className="py-2">Status</th>
              </tr></thead>
              <tbody className="divide-y divide-line">
                {q.data.map((r, i) => (
                  <tr key={r.reference ?? i}>
                    <td className="py-2"><strong>{r.full_name}</strong><span className="block text-xs text-plum-muted">{r.registration_number} · {r.reference ?? 'earlier request'}</span></td>
                    <td className="py-2">{BASIS_LABEL[r.basis as keyof typeof BASIS_LABEL] ?? r.basis}</td>
                    <td className="py-2 text-right tabular-nums">{r.periods_claimed}</td>
                    <td className="py-2 text-right tabular-nums">{r.periods_approved}</td>
                    <td className="py-2"><Badge tone={r.status === 'approved' ? 'sage' : r.status === 'pending' ? 'amber' : 'muted'}>{OD_LABEL[r.status]}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </Modal>
  );
}
