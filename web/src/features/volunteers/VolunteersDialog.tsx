// Organizer console → event → Volunteers: roster, invite, remove, and
// (after the duty) confirm what was actually done or record a no-show.
import { useState } from 'react';
import { CheckCircle2, Search, UserPlus } from 'lucide-react';
import { Modal } from '../../components/Modal';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Badge, Button, Field, FormStatus, Input, Select, Skeleton } from '../../components/ui';
import { useToast } from '../../components/Toaster';
import { friendlyError } from '../../lib/errors';
import { lookupStudent, type StudentMatch } from '../../lib/applications';
import { isoFromIstInput, istInputFromIso } from '../../lib/time';
import {
  VOLUNTEER_ROLE_LABEL, VOLUNTEER_STATUS_LABEL, VOLUNTEER_STATUS_TONE, istTime, istWindow, useConfirmDuty, useEventVolunteers,
  useInviteVolunteer, useNoShow, useRemoveVolunteer, type RosterRow, type VolunteerRole,
} from '../../lib/volunteers';

interface Ev { id: string; title: string; starts_at: string; ends_at: string; status: string }
const HOUR = 3600e3;

function InviteForm({ event, onDone }: { event: Ev; onDone: () => void }) {
  const invite = useInviteVolunteer();
  const toast = useToast();
  const [reg, setReg] = useState('');
  const [student, setStudent] = useState<StudentMatch | null>(null);
  const [role, setRole] = useState<VolunteerRole>('event_support');
  const [start, setStart] = useState(istInputFromIso(event.starts_at));
  const [end, setEnd] = useState(istInputFromIso(event.ends_at));
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const preset = (before: number, after: number) => {
    setStart(istInputFromIso(new Date(Date.parse(event.starts_at) - before * HOUR).toISOString()));
    setEnd(istInputFromIso(new Date(Date.parse(event.ends_at) + after * HOUR).toISOString()));
  };
  const find = async () => {
    setError(null);
    try { const s = await lookupStudent(reg); if (s) setStudent(s); else setError('No active student with that registration number.'); }
    catch (e) { setError(friendlyError(e)); }
  };
  const send = () => {
    setError(null);
    if (!student) return setError('Find the student first.');
    let s: string, e: string;
    try { s = isoFromIstInput(start); e = isoFromIstInput(end); } catch { return setError('Enter the duty start and end.'); }
    invite.mutate({ eventId: event.id, studentId: student.id, role, start: s, end: e, notes }, {
      onSuccess: () => { toast(`${student.full_name} was invited.`, 'success'); onDone(); },
      onError: err => setError(friendlyError(err)),
    });
  };
  return (
    <div className="grid gap-3 rounded-2xl border border-line bg-cream/60 p-4">
      <h3 className="text-base">Invite a volunteer</h3>
      <div className="flex gap-2">
        <Input aria-label="Student registration number" placeholder="Registration number" value={reg} onChange={e => { setReg(e.target.value); setStudent(null); }}
               onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); find(); } }} />
        <Button type="button" variant="secondary" onClick={find} disabled={!reg.trim()}><Search className="size-4" />Find</Button>
      </div>
      {student && <p className="rounded-xl bg-surface px-3 py-2 text-sm"><strong>{student.full_name}</strong> · {student.registration_number}{student.department_code && ` · ${student.department_code}`}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Responsibility">
          <Select value={role} onChange={e => setRole(e.target.value as VolunteerRole)}>
            {(Object.keys(VOLUNTEER_ROLE_LABEL) as VolunteerRole[]).map(r => <option key={r} value={r}>{VOLUNTEER_ROLE_LABEL[r]}</option>)}
          </Select>
        </Field>
        <Field label="Notes for the volunteer (optional)"><Input value={notes} maxLength={500} onChange={e => setNotes(e.target.value)} /></Field>
        <Field label="Duty starts (IST)"><Input type="datetime-local" value={start} onChange={e => setStart(e.target.value)} /></Field>
        <Field label="Duty ends (IST)"><Input type="datetime-local" value={end} onChange={e => setEnd(e.target.value)} /></Field>
      </div>
      <div className="flex flex-wrap gap-2 text-xs">
        <span className="self-center text-plum-muted">Presets:</span>
        <Button type="button" size="sm" variant="ghost" onClick={() => preset(0, 0)}>Event only</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => preset(1, 0)}>Setup (1 h) + event</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => preset(1, 1)}>Setup + event + cleanup</Button>
      </div>
      <p className="text-xs text-plum-muted">Duties may start up to 4 h before the event and end up to 3 h after it. Volunteering gives no On-Duty by itself: only duty you confirm afterwards can support an OD claim.</p>
      <FormStatus kind="error">{error}</FormStatus>
      <div><Button type="button" onClick={send} loading={invite.isPending} disabled={!student}><UserPlus className="size-4" />Send invitation</Button></div>
    </div>
  );
}

function ConfirmDialog({ row, onClose }: { row: RosterRow; onClose: () => void }) {
  const confirm = useConfirmDuty();
  const toast = useToast();
  const [start, setStart] = useState(istInputFromIso(row.duty_starts_at));
  const [end, setEnd] = useState(istInputFromIso(Date.parse(row.duty_ends_at) <= Date.now() ? row.duty_ends_at : new Date().toISOString()));
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal open onOpenChange={o => !o && onClose()} title={`Confirm duty: ${row.full_name}`} description={`Planned ${istWindow(row.duty_starts_at, row.duty_ends_at)}. Record the time actually worked.`}>
      <div className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Worked from (IST)"><Input type="datetime-local" value={start} onChange={e => setStart(e.target.value)} /></Field>
          <Field label="Worked until (IST)"><Input type="datetime-local" value={end} onChange={e => setEnd(e.target.value)} /></Field>
        </div>
        <FormStatus kind="error">{error}</FormStatus>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={confirm.isPending} onClick={() => {
            setError(null);
            try {
              confirm.mutate({ id: row.id, start: isoFromIstInput(start), end: isoFromIstInput(end) }, {
                onSuccess: () => { toast('Duty confirmed.', 'success'); onClose(); }, onError: e => setError(friendlyError(e)),
              });
            } catch { setError('Enter both times.'); }
          }}>Confirm duty</Button>
        </div>
      </div>
    </Modal>
  );
}

export function VolunteersDialog({ event, onClose }: { event: Ev; onClose: () => void }) {
  const roster = useEventVolunteers(event.id);
  const remove = useRemoveVolunteer();
  const confirm = useConfirmDuty();
  const noShow = useNoShow();
  const toast = useToast();
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<RosterRow | null>(null);
  const [confirming, setConfirming] = useState<RosterRow | null>(null);
  const canInvite = ['approved', 'published'].includes(event.status) && Date.parse(event.ends_at) > Date.now();
  const rows = roster.data ?? [];
  const now = Date.now();
  const pending = rows.filter(r => r.status === 'accepted' && Date.parse(r.duty_ends_at) <= now);

  return (
    <Modal wide open onOpenChange={o => !o && onClose()} title={`Volunteers: ${event.title}`}
           description={`Event ${istWindow(event.starts_at, event.ends_at)}. Only confirmed duty can support On-Duty.`}>
      <div className="grid gap-4">
        <div className="flex flex-wrap gap-2">
          {canInvite && !inviting && <Button size="sm" onClick={() => setInviting(true)}><UserPlus className="size-4" />Invite volunteer</Button>}
          {pending.length > 0 && (
            <Button size="sm" variant="secondary" loading={confirm.isPending}
                    onClick={async () => {
                      let ok = 0;
                      for (const r of pending) { try { await confirm.mutateAsync({ id: r.id }); ok += 1; } catch (e) { toast(`${r.full_name}: ${friendlyError(e)}`, 'error'); } }
                      if (ok) toast(`Confirmed ${ok} ${ok === 1 ? 'duty' : 'duties'} as planned.`, 'success');
                    }}><CheckCircle2 className="size-4" />Confirm {pending.length} as planned</Button>
          )}
        </div>
        {inviting && <InviteForm event={event} onDone={() => setInviting(false)} />}
        {roster.isError ? <FormStatus kind="error">{friendlyError(roster.error)}</FormStatus>
          : !roster.data ? <Skeleton className="h-32" />
          : rows.length === 0 ? <p className="rounded-2xl border border-dashed border-mauve-strong p-6 text-center text-sm text-plum-soft">No volunteers yet.</p>
          : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead><tr className="border-b border-line text-left text-[11px] tracking-wide text-plum-muted uppercase">
                  <th className="py-2">Volunteer</th><th className="py-2">Responsibility</th><th className="py-2">Planned duty</th><th className="py-2">Status</th><th className="py-2">Verified</th><th />
                </tr></thead>
                <tbody className="divide-y divide-line">
                  {rows.map(r => {
                    const started = Date.parse(r.duty_starts_at) <= now;
                    return (
                      <tr key={r.id} className="align-top">
                        <td className="py-2.5 pr-2"><strong>{r.full_name}</strong><span className="block text-xs text-plum-muted">{r.registration_number}{r.department_code && ` · ${r.department_code}`}</span></td>
                        <td className="py-2.5 pr-2">{VOLUNTEER_ROLE_LABEL[r.responsibility]}{r.duty_notes && <span className="block text-xs text-plum-muted">{r.duty_notes}</span>}</td>
                        <td className="py-2.5 pr-2 whitespace-nowrap">{istTime(r.duty_starts_at)} – {istTime(r.duty_ends_at)}</td>
                        <td className="py-2.5 pr-2"><Badge tone={VOLUNTEER_STATUS_TONE[r.status]}>{VOLUNTEER_STATUS_LABEL[r.status]}</Badge></td>
                        <td className="py-2.5 pr-2 whitespace-nowrap">{r.verified_starts_at && r.verified_ends_at ? <>{istTime(r.verified_starts_at)} – {istTime(r.verified_ends_at)}<span className="block text-xs text-plum-muted">by {r.verified_by_name}</span></> : '—'}</td>
                        <td className="py-2 text-right whitespace-nowrap">
                          {r.status === 'accepted' && started && <>
                            <Button size="sm" variant="secondary" onClick={() => setConfirming(r)}>Confirm…</Button>
                            <Button size="sm" variant="ghost" onClick={() => noShow.mutate(r.id, { onError: e => toast(friendlyError(e), 'error') })}>No-show</Button>
                          </>}
                          {(r.status === 'invited' || r.status === 'accepted') && !started && <Button size="sm" variant="ghost" onClick={() => setRemoving(r)}>Remove</Button>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
      </div>
      {removing && (
        <ReasonDialog title={`Remove ${removing.full_name}?`} label="Reason (shown to the volunteer)" confirmLabel="Remove volunteer"
          onClose={() => setRemoving(null)}
          onConfirm={async reason => {
            try { await remove.mutateAsync({ id: removing.id, reason }); toast('Volunteer removed.', 'success'); }
            catch (e) { throw new Error(friendlyError(e)); }
          }} />
      )}
      {confirming && <ConfirmDialog row={confirming} onClose={() => setConfirming(null)} />}
    </Modal>
  );
}
