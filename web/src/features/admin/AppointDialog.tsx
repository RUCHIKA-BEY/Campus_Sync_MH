// DSA and Admin are institutional appointments (and so is removing one):
// the admin records a reason and the appointment reference (office order
// no.); admin_appoint_role() checks both and writes them to the audit log.
import { useEffect, useState } from 'react';
import { Modal } from '../../components/Modal';
import { Button, Field, FormStatus, Input } from '../../components/ui';
import { useToast } from '../../components/Toaster';
import { friendlyError } from '../../lib/errors';
import { ROLE_LABELS, type AppRole } from '../../lib/types';
import { useAppointRole } from '../../lib/applications';

export function AppointDialog({ target, onClose }: {
  target: { user: { id: string; full_name: string; role: AppRole }; role: AppRole } | null; onClose: () => void;
}) {
  const appoint = useAppointRole();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setReason(''); setReference(''); setError(null); }, [target]);
  if (!target) return null;
  const needsRef = target.role === 'dsa' || target.role === 'admin';
  const title = needsRef ? `Appoint as ${ROLE_LABELS[target.role]}` : `Change role to ${ROLE_LABELS[target.role]}`;

  return (
    <Modal open onOpenChange={o => !o && onClose()} title={title}
           description={`${target.user.full_name} is currently ${ROLE_LABELS[target.user.role]}. This is recorded in the audit log.`}>
      <form className="grid gap-4" onSubmit={e => {
        e.preventDefault(); setError(null);
        appoint.mutate({ userId: target.user.id, role: target.role, reason, reference }, {
          onSuccess: () => { toast(`${target.user.full_name} is now ${ROLE_LABELS[target.role]}.`, 'success'); onClose(); },
          onError: err => setError(friendlyError(err)),
        });
      }}>
        <Field label="Reason" hint="At least 10 characters.">
          <Input value={reason} onChange={e => setReason(e.target.value)} maxLength={300} required minLength={10} />
        </Field>
        <Field label={needsRef ? 'Appointment reference (office order no.)' : 'Reference (optional)'}>
          <Input value={reference} onChange={e => setReference(e.target.value)} maxLength={80} required={needsRef} placeholder="e.g. OO/DSA/2026/114" />
        </Field>
        <FormStatus kind="error">{error}</FormStatus>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={appoint.isPending}>{needsRef ? 'Appoint' : 'Change role'}</Button>
        </div>
      </form>
    </Modal>
  );
}
