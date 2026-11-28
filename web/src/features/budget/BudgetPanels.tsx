// Budget & Resources: organizer editor (proposal or revision), DSA review
// panel, and the queues for revisions (DSA) and finance sign-offs (admin).
import { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, Wallet } from 'lucide-react';
import { Modal } from '../../components/Modal';
import { Badge, Button, Card, Field, FormStatus, Input, Select, Skeleton } from '../../components/ui';
import { useToast } from '../../components/Toaster';
import { friendlyError } from '../../lib/errors';
import { inr } from '../../lib/applications';
import {
  BUDGET_STATUS_LABEL, BUDGET_STATUS_TONE, CATEGORY_LABEL, previewTotals, useBudgetQueue, useDecideRevision, useEventBudget,
  useFinanceSignoff, useRequestRevision, useSaveBudget, type BudgetCategory, type BudgetItem, type FundingDraft, type ItemDraft,
} from '../../lib/budget';

const textarea = 'w-full rounded-xl border border-line bg-field px-3.5 py-2.5 text-sm text-plum focus:border-plum focus:bg-surface focus:outline-none';
const cell = 'h-10 min-h-0 rounded-lg px-2.5 text-sm';
const EMPTY_FUNDING: FundingDraft = { sponsorship_amount: '0', club_funds_available: '0', university_amount_requested: '0', funding_source_note: '', budget_justification: '', additional_resources: '' };
const blankItem = (): ItemDraft => ({ category: 'miscellaneous', description: '', quantity: '1', unit_cost: '0' });

export function BudgetChip({ eventId }: { eventId: string }) {
  const b = useEventBudget(eventId);
  const s = b.data?.budget?.status;
  if (!s || s === 'draft' && !b.data?.items.length) return null;
  return <Badge tone={BUDGET_STATUS_TONE[s]} icon={<Wallet className="size-3" aria-hidden />}>{BUDGET_STATUS_LABEL[s]}{b.data?.budget?.approved_university_amount != null && (s.startsWith('approved') || s === 'awaiting_finance') ? ` · ${inr(b.data.budget.approved_university_amount)}` : ''}</Badge>;
}

function Totals({ t, approved }: { t: ReturnType<typeof previewTotals>; approved?: number | null }) {
  const box = (label: string, v: string, tone = '') => <div className="rounded-xl bg-cream px-3 py-2"><span className="block text-xs text-plum-soft">{label}</span><b className={`font-display text-base tabular-nums ${tone}`}>{v}</b></div>;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {box('Estimated total cost', inr(t.total))}
      {box('Sponsorship + club funds', inr(t.external))}
      {box('Gap to fund', inr(t.gap))}
      {box(approved != null ? 'Approved from university' : 'Requested from university', inr(approved ?? t.requested), !t.ok && approved == null ? 'text-terracotta-deep' : '')}
    </div>
  );
}

// ------------------------------------------------------------------ organizer
export function BudgetDialog({ event, mode, onClose }: { event: { id: string; title: string }; mode: 'edit' | 'revision'; onClose: () => void }) {
  const data = useEventBudget(event.id);
  const save = useSaveBudget();
  const revise = useRequestRevision();
  const toast = useToast();
  const [items, setItems] = useState<ItemDraft[]>([blankItem()]);
  const [f, setF] = useState<FundingDraft>(EMPTY_FUNDING);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!data.data || loaded) return;
    const b = data.data.budget;
    if (data.data.items.length) setItems(data.data.items.map(i => ({ category: i.category, description: i.description, quantity: String(i.quantity), unit_cost: String(i.unit_cost) })));
    if (b) setF({
      sponsorship_amount: String(b.sponsorship_amount), club_funds_available: String(b.club_funds_available), university_amount_requested: String(b.university_amount_requested),
      funding_source_note: b.funding_source_note ?? '', budget_justification: b.budget_justification ?? '', additional_resources: b.additional_resources ?? '',
    });
    setLoaded(true);
  }, [data.data, loaded]);

  const t = previewTotals(items, f);
  const setItem = (i: number, patch: Partial<ItemDraft>) => setItems(xs => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const setFund = (k: keyof FundingDraft, v: string) => setF(x => ({ ...x, [k]: v }));
  const clean = items.filter(i => i.description.trim() || Number(i.unit_cost) > 0);

  const onSave = () => {
    setError(null);
    if (clean.some(i => i.description.trim().length < 2 || !(Number(i.quantity) > 0) || Number(i.unit_cost) < 0)) return setError('Each item needs a description, a quantity above 0 and a unit cost.');
    if (mode === 'revision') {
      if (reason.trim().length < 20) return setError('Explain the revision in at least 20 characters.');
      revise.mutate({ eventId: event.id, reason, items: clean, requested: Number(f.university_amount_requested) || 0 }, {
        onSuccess: () => { toast('Revision sent to the DSA. The approved budget stays in force until they decide.', 'success'); onClose(); },
        onError: e => setError(friendlyError(e)),
      });
      return;
    }
    save.mutate({ eventId: event.id, items: clean, funding: f }, {
      onSuccess: () => { toast('Budget saved. It is checked again when you submit the proposal.', 'success'); onClose(); },
      onError: e => setError(friendlyError(e)),
    });
  };

  return (
    <Modal wide open onOpenChange={o => !o && onClose()} title={mode === 'revision' ? 'Request a budget revision' : 'Budget & Resources'}
           description={`${event.title}. Amounts in Indian rupees. Totals are recalculated by the database when you save.`}>
      {!data.data ? <Skeleton className="h-64" /> : (
        <div className="grid gap-4">
          {mode === 'revision' && data.data.budget && (
            <p className="rounded-xl bg-sage-bg px-3 py-2 text-sm text-sage">Approved now: <strong>{inr(data.data.budget.approved_university_amount)}</strong> from the university ({BUDGET_STATUS_LABEL[data.data.budget.status]}). This stays in force until the DSA approves your revision.</p>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead><tr className="text-left text-[11px] tracking-wide text-plum-muted uppercase">
                <th className="pb-2 font-bold">Category</th><th className="pb-2 font-bold">Description</th><th className="pb-2 text-right font-bold">Qty</th>
                <th className="pb-2 text-right font-bold">Unit cost (₹)</th><th className="pb-2 text-right font-bold">Line total</th><th />
              </tr></thead>
              <tbody>
                {items.map((it, i) => (
                  <tr key={i} className="align-top">
                    <td className="py-1 pr-2"><Select aria-label={`Item ${i + 1} category`} className={cell} value={it.category} onChange={e => setItem(i, { category: e.target.value as BudgetCategory })}>
                      {(Object.keys(CATEGORY_LABEL) as BudgetCategory[]).map(c => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
                    </Select></td>
                    <td className="py-1 pr-2"><Input aria-label={`Item ${i + 1} description`} className={cell} value={it.description} maxLength={200} onChange={e => setItem(i, { description: e.target.value })} /></td>
                    <td className="w-20 py-1 pr-2"><Input aria-label={`Item ${i + 1} quantity`} className={`${cell} text-right`} type="number" min={0} step="0.01" inputMode="decimal" value={it.quantity} onChange={e => setItem(i, { quantity: e.target.value })} /></td>
                    <td className="w-28 py-1 pr-2"><Input aria-label={`Item ${i + 1} unit cost`} className={`${cell} text-right`} type="number" min={0} step="0.01" inputMode="decimal" value={it.unit_cost} onChange={e => setItem(i, { unit_cost: e.target.value })} /></td>
                    <td className="w-28 py-3 text-right font-semibold tabular-nums">{inr(t.lines[i])}</td>
                    <td className="w-10 py-1 pl-1"><Button type="button" variant="ghost" size="sm" aria-label={`Remove item ${i + 1}`} onClick={() => setItems(xs => xs.length > 1 ? xs.filter((_, j) => j !== i) : [blankItem()])}><Trash2 className="size-4" /></Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div><Button type="button" variant="secondary" size="sm" onClick={() => setItems(xs => [...xs, blankItem()])}><Plus className="size-4" />Add item</Button></div>
          <div className="grid gap-3 sm:grid-cols-3">
            {mode === 'edit' && <>
              <Field label="Sponsorship (₹)"><Input type="number" min={0} step="0.01" value={f.sponsorship_amount} onChange={e => setFund('sponsorship_amount', e.target.value)} /></Field>
              <Field label="Club funds available (₹)"><Input type="number" min={0} step="0.01" value={f.club_funds_available} onChange={e => setFund('club_funds_available', e.target.value)} /></Field>
            </>}
            <Field label="Requested from university (₹)"><Input type="number" min={0} step="0.01" value={f.university_amount_requested} onChange={e => setFund('university_amount_requested', e.target.value)} /></Field>
          </div>
          <Totals t={t} />
          {!t.ok && <FormStatus kind="error">{`The request is ${inr(t.requested - t.gap)} more than the cost left after sponsorship and club funds. It can’t be submitted until it fits.`}</FormStatus>}
          {mode === 'edit' ? <>
            <Field label="Funding source"><Input value={f.funding_source_note} maxLength={500} onChange={e => setFund('funding_source_note', e.target.value)} placeholder="e.g. Sponsor: Northstar Ventures (letter attached)" /></Field>
            <Field label="Budget justification" hint="Required (30+ characters) when you ask the university for money.">
              <textarea className={textarea} rows={3} maxLength={3000} value={f.budget_justification} onChange={e => setFund('budget_justification', e.target.value)} />
            </Field>
            <Field label="Additional resources"><Input value={f.additional_resources} maxLength={1000} onChange={e => setFund('additional_resources', e.target.value)} placeholder="AV, furniture, security, transport…" /></Field>
          </> : (
            <Field label="Reason for the revision" hint="At least 20 characters.">
              <textarea className={textarea} rows={3} maxLength={2000} value={reason} onChange={e => setReason(e.target.value)} />
            </Field>
          )}
          <FormStatus kind="error">{error}</FormStatus>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="button" onClick={onSave} loading={save.isPending || revise.isPending}>{mode === 'revision' ? 'Send revision' : 'Save budget'}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ DSA review
/** Item table with per-item approved amounts. `amounts` holds only reduced items. */
export function BudgetReview({ items, amounts, setAmounts, sponsorship, clubFunds, requested }: {
  items: BudgetItem[]; amounts: Record<string, string>; setAmounts: (a: Record<string, string>) => void;
  sponsorship: number; clubFunds: number; requested: number;
}) {
  const approvedTotal = items.reduce((s, i) => s + (amounts[i.id] != null && amounts[i.id] !== '' ? Number(amounts[i.id]) : i.line_total), 0);
  const total = items.reduce((s, i) => s + i.line_total, 0);
  const univ = Math.min(Math.max(approvedTotal - sponsorship - clubFunds, 0), requested);
  return (
    <div className="grid gap-3">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm">
          <thead><tr className="text-left text-[11px] tracking-wide text-plum-muted uppercase"><th className="pb-2">Item</th><th className="pb-2 text-right">Requested</th><th className="pb-2 text-right">Approve (₹)</th></tr></thead>
          <tbody className="divide-y divide-line">
            {items.map(i => (
              <tr key={i.id}>
                <td className="py-2 pr-2"><span className="font-semibold">{i.description}</span><span className="block text-xs text-plum-muted">{CATEGORY_LABEL[i.category]} · {i.quantity} × {inr(i.unit_cost)}</span></td>
                <td className="py-2 text-right tabular-nums">{inr(i.line_total)}</td>
                <td className="w-32 py-1.5 pl-2"><Input aria-label={`Approved amount for ${i.description}`} className="h-9 min-h-0 text-right text-sm" type="number" min={0} max={i.line_total} step="0.01"
                  value={amounts[i.id] ?? String(i.line_total)} onChange={e => setAmounts({ ...amounts, [i.id]: e.target.value })} /></td>
              </tr>
            ))}
            <tr className="font-bold"><td className="py-2">Total cost</td><td className="py-2 text-right tabular-nums">{inr(total)}</td><td className="py-2 text-right tabular-nums">{inr(approvedTotal)}</td></tr>
          </tbody>
        </table>
      </div>
      <p className="text-xs text-plum-soft">Approved cost {inr(approvedTotal)} − sponsorship and club funds {inr(sponsorship + clubFunds)} = <strong>{inr(univ)}</strong> from the university (asked: {inr(requested)}). Explain any reduction in the note.</p>
    </div>
  );
}

/** Amounts to send: only items the reviewer changed. */
export const changedAmounts = (items: BudgetItem[], amounts: Record<string, string>) =>
  Object.fromEntries(items.filter(i => amounts[i.id] != null && amounts[i.id] !== '' && Number(amounts[i.id]) !== i.line_total).map(i => [i.id, Number(amounts[i.id])]));

// ------------------------------------------------------------------ queues
export function RevisionQueue() {
  const q = useBudgetQueue('revisions', true);
  const [open, setOpen] = useState<string | null>(null);
  if (!q.data?.length) return null;
  const current = q.data.find(r => r.revision?.id === open);
  return (
    <Card className="mb-6 p-4">
      <h2 className="text-lg">Budget revisions waiting ({q.data.length})</h2>
      <ul className="mt-2 divide-y divide-line">
        {q.data.map(r => (
          <li key={r.revision!.id} className="flex flex-wrap items-center gap-3 py-2.5">
            <span className="min-w-0 flex-1 basis-60"><strong>{r.title}</strong><span className="block truncate text-xs text-plum-soft">{r.club} · revision {r.revision!.revision_no} · {r.detail}</span></span>
            <Button size="sm" variant="secondary" onClick={() => setOpen(r.revision!.id)}>Review</Button>
          </li>
        ))}
      </ul>
      {current?.revision && <RevisionDialog eventId={current.event_id} title={current.title} revisionId={current.revision.id} onClose={() => setOpen(null)} />}
    </Card>
  );
}

function RevisionDialog({ eventId, title, revisionId, onClose }: { eventId: string; title: string; revisionId: string; onClose: () => void }) {
  const data = useEventBudget(eventId);
  const decide = useDecideRevision();
  const toast = useToast();
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const rev = data.data?.revisions.find(r => r.id === revisionId);
  const go = (decision: 'approve' | 'reject') => {
    setError(null);
    decide.mutate({ revisionId, decision, amounts: decision === 'approve' ? changedAmounts(data.data!.pendingItems, amounts) : undefined, note }, {
      onSuccess: () => { toast(decision === 'approve' ? 'Revision approved. The new figures are in force.' : 'Revision rejected.', 'success'); onClose(); },
      onError: e => setError(friendlyError(e)),
    });
  };
  return (
    <Modal wide open onOpenChange={o => !o && onClose()} title={`Budget revision: ${title}`} description={rev ? `Revision ${rev.revision_no}: ${rev.reason}` : undefined}>
      {!data.data || !rev ? <Skeleton className="h-48" /> : (
        <div className="grid gap-4">
          <p className="text-sm text-plum-soft">In force now: {inr(data.data.budget?.approved_university_amount)}. Asked in this revision: <strong>{inr(rev.university_amount_requested)}</strong>.</p>
          <BudgetReview items={data.data.pendingItems} amounts={amounts} setAmounts={setAmounts} sponsorship={data.data.budget?.sponsorship_amount ?? 0} clubFunds={data.data.budget?.club_funds_available ?? 0} requested={Number(rev.university_amount_requested)} />
          <Field label="Note" hint="Required to reject or reduce (10+ characters)."><textarea className={textarea} rows={2} value={note} onChange={e => setNote(e.target.value)} /></Field>
          <FormStatus kind="error">{error}</FormStatus>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" className="text-terracotta-deep" disabled={decide.isPending} onClick={() => go('reject')}>Reject</Button>
            <Button loading={decide.isPending} onClick={() => go('approve')}>Approve revision</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

export function FinanceQueue() {
  const q = useBudgetQueue('finance', true);
  const sign = useFinanceSignoff();
  const toast = useToast();
  const [form, setForm] = useState<Record<string, { reference: string; note: string }>>({});
  const rows = useMemo(() => q.data ?? [], [q.data]);
  return (
    <Card className="p-4">
      <h2 className="text-lg">Finance sign-offs</h2>
      <p className="mt-1 text-sm text-plum-soft">Budgets above the DSA’s limit wait here until you record the finance office’s decision and reference number.</p>
      {rows.length === 0 ? <p className="mt-3 text-sm text-plum-muted">Nothing is waiting.</p> : (
        <ul className="mt-3 grid gap-3">
          {rows.map(r => {
            const v = form[r.event_id] ?? { reference: '', note: '' };
            const set = (patch: Partial<typeof v>) => setForm(x => ({ ...x, [r.event_id]: { ...v, ...patch } }));
            const act = (decision: 'approve' | 'reject') => sign.mutate({ eventId: r.event_id, decision, reference: v.reference, note: v.note }, {
              onSuccess: () => toast(decision === 'approve' ? 'Finance approval recorded.' : 'Finance rejection recorded.', 'success'),
              onError: e => toast(friendlyError(e), 'error'),
            });
            return (
              <li key={r.event_id} className="grid gap-2 rounded-2xl border border-line p-3">
                <p><strong>{r.title}</strong> <span className="text-xs text-plum-soft">· {r.club} · {r.detail.replace(/[\d.]+$/, m => inr(Number(m)))}</span></p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input aria-label="Finance reference" placeholder="Finance reference (e.g. FIN/2026/88)" value={v.reference} onChange={e => set({ reference: e.target.value })} />
                  <Input aria-label="Note" placeholder="Note (required to reject)" value={v.note} onChange={e => set({ note: e.target.value })} />
                </div>
                <div className="flex gap-2"><Button size="sm" loading={sign.isPending} onClick={() => act('approve')}>Record approval</Button><Button size="sm" variant="ghost" className="text-terracotta-deep" onClick={() => act('reject')}>Record rejection</Button></div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
