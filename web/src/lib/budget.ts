// Event budgets (migration 16). The database computes every total and
// enforces every rule; the browser only previews arithmetic while typing.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { requireSupabase, supabase } from './supabase';

export type BudgetCategory = 'venue_equipment' | 'food_refreshments' | 'printing_publicity' | 'materials_supplies' | 'prizes_certificates' | 'guest_speakers' | 'miscellaneous';
export const CATEGORY_LABEL: Record<BudgetCategory, string> = {
  venue_equipment: 'Venue and equipment', food_refreshments: 'Food and refreshments', printing_publicity: 'Printing and publicity',
  materials_supplies: 'Materials and supplies', prizes_certificates: 'Prizes and certificates', guest_speakers: 'Guest speakers',
  miscellaneous: 'Miscellaneous',
};
export type BudgetStatus = 'draft' | 'not_required' | 'proposed' | 'approved' | 'approved_reduced' | 'awaiting_finance' | 'rejected';
export const BUDGET_STATUS_LABEL: Record<BudgetStatus, string> = {
  draft: 'Budget draft', not_required: 'No funding asked', proposed: 'Budget proposed', approved: 'Budget approved',
  approved_reduced: 'Budget approved, reduced', awaiting_finance: 'Awaiting finance sign-off', rejected: 'Budget rejected',
};
export const BUDGET_STATUS_TONE: Record<BudgetStatus, 'muted' | 'neutral' | 'amber' | 'sage' | 'terracotta'> = {
  draft: 'muted', not_required: 'muted', proposed: 'neutral', approved: 'sage', approved_reduced: 'sage', awaiting_finance: 'amber', rejected: 'terracotta',
};

export interface BudgetItem {
  id: string; revision_no: number; category: BudgetCategory; description: string; quantity: number; unit_cost: number;
  line_total: number; approved_amount: number | null; sort_order: number;
}
export interface EventBudget {
  event_id: string; revision_no: number; sponsorship_amount: number; club_funds_available: number; university_amount_requested: number;
  funding_source_note: string | null; budget_justification: string | null; additional_resources: string | null; status: BudgetStatus;
  approved_university_amount: number | null; decided_at: string | null; decision_note: string | null; finance_reference: string | null;
}
export interface BudgetRevision { id: string; event_id: string; revision_no: number; reason: string; university_amount_requested: number; status: string; requested_at: string; remarks: string | null }
export interface BudgetData { budget: EventBudget | null; items: BudgetItem[]; pendingItems: BudgetItem[]; revisions: BudgetRevision[] }

/** What the organizer types. Numbers as strings so inputs can be empty. */
export interface ItemDraft { category: BudgetCategory; description: string; quantity: string; unit_cost: string }
export interface FundingDraft {
  sponsorship_amount: string; club_funds_available: string; university_amount_requested: string;
  funding_source_note: string; budget_justification: string; additional_resources: string;
}

const num = (v: unknown) => Number(v ?? 0);
const normItem = (i: Record<string, unknown>): BudgetItem => ({ ...(i as unknown as BudgetItem), quantity: num(i.quantity), unit_cost: num(i.unit_cost), line_total: num(i.line_total), approved_amount: i.approved_amount == null ? null : num(i.approved_amount) });

export function useEventBudget(eventId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['budget', eventId],
    enabled: Boolean(supabase && eventId && enabled),
    queryFn: async (): Promise<BudgetData> => {
      const db = requireSupabase();
      const [b, items, revs] = await Promise.all([
        db.from('event_budgets').select('*').eq('event_id', eventId!).maybeSingle(),
        db.from('event_budget_items').select('*').eq('event_id', eventId!).order('revision_no').order('sort_order'),
        db.from('event_budget_revisions').select('*').eq('event_id', eventId!).order('revision_no'),
      ]);
      for (const r of [b, items, revs]) if (r.error) throw r.error;
      const budget = b.data ? { ...(b.data as EventBudget), sponsorship_amount: num(b.data.sponsorship_amount), club_funds_available: num(b.data.club_funds_available),
        university_amount_requested: num(b.data.university_amount_requested), approved_university_amount: b.data.approved_university_amount == null ? null : num(b.data.approved_university_amount) } : null;
      const all = (items.data ?? []).map(normItem);
      const revisions = (revs.data ?? []) as BudgetRevision[];
      const open = revisions.find(r => r.status === 'submitted');
      return {
        budget, revisions,
        items: all.filter(i => i.revision_no === (budget?.revision_no ?? 0)),
        pendingItems: open ? all.filter(i => i.revision_no === open.revision_no) : [],
      };
    },
  });
}

/** Same arithmetic as the database (2-decimal rounding), for a live preview. */
export function previewTotals(items: ItemDraft[], f: Pick<FundingDraft, 'sponsorship_amount' | 'club_funds_available' | 'university_amount_requested'>) {
  const lines = items.map(i => Math.round(num(i.quantity) * num(i.unit_cost) * 100) / 100);
  const total = Math.round(lines.reduce((a, b) => a + b, 0) * 100) / 100;
  const external = num(f.sponsorship_amount) + num(f.club_funds_available);
  const gap = Math.max(total - external, 0);
  const requested = num(f.university_amount_requested);
  return { lines, total, external, gap, requested, ok: requested <= gap };
}

const toItems = (items: ItemDraft[]) => items.map(i => ({ category: i.category, description: i.description.trim(), quantity: num(i.quantity), unit_cost: num(i.unit_cost) }));

function useRefresh() {
  const qc = useQueryClient();
  return () => { for (const k of ['budget', 'club-events', 'dsa-proposals', 'budget-queue', 'audit']) qc.invalidateQueries({ queryKey: [k] }); };
}
const rpc = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
  const { data, error } = await requireSupabase().rpc(fn, args);
  if (error) throw error;
  return data as T;
};

export function useSaveBudget() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { eventId: string; items: ItemDraft[]; funding: FundingDraft }) =>
      rpc('save_event_budget', { p_event_id: v.eventId, p_items: toItems(v.items), p_funding: v.funding }),
    onSettled: refresh,
  });
}
export function useRequestRevision() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { eventId: string; reason: string; items: ItemDraft[]; requested: number }) =>
      rpc('request_budget_revision', { p_event_id: v.eventId, p_reason: v.reason, p_items: toItems(v.items), p_university_amount: v.requested }),
    onSettled: refresh,
  });
}
export function useDecideBudget() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { eventId: string; amounts: Record<string, number>; note: string }) =>
      rpc('decide_event_budget', { p_event_id: v.eventId, p_amounts: v.amounts, p_note: v.note || null }),
    onSettled: refresh,
  });
}
export function useDecideRevision() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { revisionId: string; decision: 'approve' | 'reject'; amounts?: Record<string, number>; note: string }) =>
      rpc('decide_budget_revision', { p_revision_id: v.revisionId, p_decision: v.decision, p_amounts: v.amounts ?? null, p_note: v.note || null }),
    onSettled: refresh,
  });
}
export function useFinanceSignoff() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { eventId: string; decision: 'approve' | 'reject'; reference: string; note: string }) =>
      rpc('admin_record_finance_signoff', { p_event_id: v.eventId, p_decision: v.decision, p_reference: v.reference, p_note: v.note || null }),
    onSettled: refresh,
  });
}

/** Budgets needing action: open revisions (DSA) or finance sign-offs (admin). RLS limits rows. */
export function useBudgetQueue(kind: 'revisions' | 'finance', enabled: boolean) {
  return useQuery({
    queryKey: ['budget-queue', kind],
    enabled: Boolean(supabase && enabled),
    queryFn: async (): Promise<Array<{ event_id: string; title: string; club: string; detail: string; revision?: BudgetRevision }>> => {
      const db = requireSupabase();
      if (kind === 'revisions') {
        const { data, error } = await db.from('event_budget_revisions').select('*, event:events(title, club:clubs(name))').eq('status', 'submitted').order('requested_at');
        if (error) throw error;
        return (data ?? []).map((r: any) => ({ event_id: r.event_id, title: r.event?.title ?? 'Event', club: r.event?.club?.name ?? '', detail: r.reason, revision: r }));
      }
      const { data, error } = await db.from('event_budgets').select('event_id, approved_university_amount, event:events(title, club:clubs(name))').eq('status', 'awaiting_finance');
      if (error) throw error;
      return (data ?? []).map((b: any) => ({ event_id: b.event_id, title: b.event?.title ?? 'Event', club: b.event?.club?.name ?? '', detail: `Approved by DSA: ${b.approved_university_amount}` }));
    },
  });
}
