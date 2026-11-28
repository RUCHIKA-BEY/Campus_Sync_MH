// "Download Excel report" buttons. What the file contains is decided by the
// database for the signed-in user's role; the workbook is built here.
import { useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { Button, Card, Field, Input } from '../../components/ui';
import { useToast } from '../../components/Toaster';
import { friendlyError } from '../../lib/errors';
import { campusDate } from '../../lib/time';

export function EventReportButton({ eventId, size = 'sm', variant = 'ghost' }: { eventId: string; size?: 'sm' | 'md'; variant?: 'ghost' | 'secondary' }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button size={size} variant={variant} loading={busy} loadingLabel="Preparing…" onClick={async () => {
      setBusy(true);
      try { const { downloadEventReport } = await import('../../lib/report'); await downloadEventReport(eventId); }
      catch (e) { toast(friendlyError(e), 'error'); }
      finally { setBusy(false); }
    }}><FileSpreadsheet className="size-4" />Excel report</Button>
  );
}

export function OverviewReportCard() {
  const toast = useToast();
  const today = campusDate();
  const [from, setFrom] = useState(`${today.slice(0, 4)}-${today.slice(5, 7) >= '08' ? '08' : '01'}-01`);
  const [to, setTo] = useState(today);
  const [busy, setBusy] = useState(false);
  return (
    <Card className="grid gap-3 p-4">
      <h2 className="text-lg">Overview report</h2>
      <p className="text-sm text-plum-soft">Every event in a date range (registrations, attendance, volunteers, On-Duty counts, budgets) and all applications, as an Excel workbook. No student class details.</p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="From"><Input type="date" value={from} onChange={e => setFrom(e.target.value)} className="h-10 min-h-0" /></Field>
        <Field label="To"><Input type="date" value={to} onChange={e => setTo(e.target.value)} className="h-10 min-h-0" /></Field>
        <Button loading={busy} loadingLabel="Preparing…" onClick={async () => {
          setBusy(true);
          try { const { downloadOverviewReport } = await import('../../lib/report'); await downloadOverviewReport(from, to); }
          catch (e) { toast(friendlyError(e), 'error'); }
          finally { setBusy(false); }
        }}><FileSpreadsheet className="size-4" />Download overview</Button>
      </div>
    </Card>
  );
}
