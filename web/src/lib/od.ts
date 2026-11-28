// On-Duty requests and attendance. Every rule lives in the database
// functions of migration 10; these hooks only call them and refresh views.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { requireSupabase, supabase } from './supabase';
import { useAuth } from '../auth/AuthProvider';
import type { ConflictItem } from './registration';

export type OdStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';

export interface MyOdRequest {
  request_id: string; event_id: string; event_title: string; status: OdStatus; reason: string;
  review_note: string | null; requested_at: string; reviewed_at: string | null; conflict_snapshot: ConflictItem[];
}
export interface OdQueueRow extends Omit<MyOdRequest, 'request_id'> {
  request_id: string; student_name: string; registration_number: string | null; department_code: string | null;
  starts_at: string; ends_at: string; club_name: string;
}
export interface AttendanceRow {
  registration_id: string; full_name: string; registration_number: string | null; department_code: string | null;
  registration_status: 'registered' | 'cancelled'; checked_in_at: string | null; method: 'qr' | 'manual' | null;
  verification_status: 'verified' | 'revoked' | null; open_session_id: string | null; session_closes_at: string | null;
  checked_out_at: string | null; participation_confirmed_until: string | null; verified_minutes: number | null;
}
export interface MyAttendance { event_id: string; event_title: string; starts_at: string; checked_in_at: string; method: 'qr' | 'manual'; verification_status: string }

const rpc = async <T>(fn: string, args: Record<string, unknown> = {}): Promise<T> => {
  const { data, error } = await requireSupabase().rpc(fn, args);
  if (error) throw error;
  return data as T;
};

function useRefresh() {
  const qc = useQueryClient();
  return () => { for (const k of ['my-od', 'my-od-claims', 'od-claim-options', 'od-queue', 'od-review', 'od-summary', 'dsa-od', 'attendance', 'my-attendance', 'admin-stats', 'audit']) qc.invalidateQueries({ queryKey: [k] }); };
}

// ---------------------------------------------------------------- OD
export function useMyOdRequests() {
  const { session } = useAuth();
  return useQuery({ queryKey: ['my-od', session?.user.id], enabled: Boolean(supabase && session), queryFn: () => rpc<MyOdRequest[]>('my_od_requests') });
}
export function useWithdrawOd() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (id: string) => rpc<void>('withdraw_od', { p_request_id: id }), onSettled: refresh });
}
export function useOdQueue(status: OdStatus | null) {
  return useQuery({ queryKey: ['od-queue', status], enabled: Boolean(supabase), queryFn: () => rpc<OdQueueRow[]>('get_od_queue', { p_status: status }) });
}
export function useDecideOd() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id: string; decision: 'approve' | 'reject'; note?: string }) => rpc<void>('decide_od', { p_request_id: v.id, p_decision: v.decision, p_note: v.note ?? null }),
    onSettled: refresh,
  });
}

// --------------------------------------------------------- attendance
export function useEventAttendance(eventId: string | undefined, live = false) {
  return useQuery({
    queryKey: ['attendance', eventId], enabled: Boolean(supabase && eventId),
    queryFn: () => rpc<AttendanceRow[]>('get_event_attendance', { p_event_id: eventId }),
    refetchInterval: live ? 5000 : false, // keep the roster fresh while check-in is open
  });
}
export function useMyAttendance() {
  const { session } = useAuth();
  return useQuery({ queryKey: ['my-attendance', session?.user.id], enabled: Boolean(supabase && session), queryFn: () => rpc<MyAttendance[]>('my_attendance') });
}
export function useOpenSession() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (v: { eventId: string; minutes: number }) => rpc('open_attendance_session', { p_event_id: v.eventId, p_minutes: v.minutes }), onSettled: refresh });
}
export function useCloseSession() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (id: string) => rpc<void>('close_attendance_session', { p_session_id: id }), onSettled: refresh });
}
export function useCheckIn() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { eventId: string; code: string }) => rpc<{ student_name: string; registration_number: string | null; checked_in_at: string }>('check_in', { p_event_id: v.eventId, p_pass_code: v.code }),
    onSettled: refresh,
  });
}
export function useMarkManual() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (registrationId: string) => rpc<void>('mark_attendance_manual', { p_registration_id: registrationId }), onSettled: refresh });
}
export function useRevokeAttendance() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (v: { registrationId: string; reason: string }) => rpc<void>('revoke_attendance', { p_registration_id: v.registrationId, p_reason: v.reason }), onSettled: refresh });
}

export const OD_LABEL: Record<OdStatus, string> = { pending: 'OD pending', approved: 'OD approved', rejected: 'OD not approved', withdrawn: 'OD withdrawn' };

// --------------------------------------------------------- check-out (migration 18)
export function useCheckOut() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { eventId: string; code: string }) => rpc<{ student_name: string; registration_number: string | null; checked_out_at: string }>('check_out', { p_event_id: v.eventId, p_pass_code: v.code }),
    onSettled: refresh,
  });
}
export function useConfirmParticipation() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { eventId: string; registrationIds: string[]; until: string }) =>
      rpc<number>('confirm_participation', { p_event_id: v.eventId, p_registration_ids: v.registrationIds, p_until: v.until }),
    onSettled: refresh,
  });
}

// --------------------------------------------------------- class-specific OD (migration 19)
export interface ClaimClass {
  slot_id: string; subject: string; course_code: string | null; room: string | null; class_date: string;
  class_starts_at: string; class_ends_at: string; overlap_starts_at: string; overlap_ends_at: string;
  overlap_minutes: number; class_minutes: number; already_claimed: boolean;
}
export interface ClaimOptions {
  can_claim: boolean; reason: string | null; basis: 'participant' | 'volunteer' | 'both' | null; event_od_eligible?: boolean;
  windows?: Array<{ starts_at: string; ends_at: string }>; claim_until?: string; timetable_complete?: boolean;
  existing_request_id?: string | null; existing_reference?: string | null; classes?: ClaimClass[];
}
export interface ClaimItem {
  id: string; subject: string; course_code: string | null; room: string | null; class_date: string; class_starts_at: string; class_ends_at: string;
  overlap_minutes: number; declaration: 'missed' | 'attended'; decision: 'pending' | 'approved' | 'rejected' | 'not_claimed' | 'withdrawn';
  decision_note: string | null; decided_at: string | null;
}
export interface OdClaim {
  id: string; kind: 'legacy' | 'class_specific'; reference: string | null; status: OdStatus; basis: 'participant' | 'volunteer' | 'both' | null;
  reason: string; requested_at: string; reviewed_at: string | null; review_note: string | null;
  verified_starts_at: string | null; verified_ends_at: string | null; attendance_evidence: 'student_declared' | 'official_record';
  event: { id: string; title: string; starts_at: string; ends_at: string; club: string; venue: string | null };
  periods_claimed: number; periods_approved: number; periods_rejected: number;
  legacy_conflicts: ConflictItem[] | null; items: ClaimItem[] | null;
  student?: { name: string; registration_number: string | null; department: string | null; academic_year?: number | null };
}
export interface OdReview extends OdClaim {
  event_approval: { status: string; od_eligible: boolean; reviewed_at: string | null; reviewed_by: string | null } | null;
  registration: { status: string; registered_at: string } | null;
  attendance: { checked_in_at: string; method: 'qr' | 'manual'; checked_out_at: string | null; confirmed_until: string | null; verification_status: string } | null;
  volunteer: { responsibility: string; verified_starts_at: string; verified_ends_at: string; verified_by: string | null } | null;
  previous: Array<{ reference: string | null; status: string; subject: string; class_date: string; decision: string }>;
}
export interface OdSummaryRow { reference: string | null; full_name: string; registration_number: string | null; basis: string; status: OdStatus; periods_claimed: number; periods_approved: number; periods_rejected: number }

export function useClaimOptions(eventId: string | undefined, enabled = true) {
  const { session } = useAuth();
  return useQuery({ queryKey: ['od-claim-options', eventId, session?.user.id], enabled: Boolean(supabase && session && eventId && enabled), queryFn: () => rpc<ClaimOptions>('od_claim_options', { p_event_id: eventId }) });
}
export function useMyOdClaims() {
  const { session } = useAuth();
  return useQuery({ queryKey: ['my-od-claims', session?.user.id], enabled: Boolean(supabase && session), queryFn: () => rpc<OdClaim[]>('my_od_claims') });
}
export function useSubmitOdClaim() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { eventId: string; items: Array<{ slot_id: string; class_date: string; declaration: 'missed' | 'attended' }>; reason: string }) =>
      rpc<string>('submit_od_claim', { p_event_id: v.eventId, p_items: v.items, p_reason: v.reason, p_declaration: true }),
    onSettled: refresh,
  });
}
export function useOdReviewQueue(status: OdStatus | null) {
  return useQuery({ queryKey: ['od-queue', 'claims', status], enabled: Boolean(supabase), queryFn: () => rpc<OdClaim[]>('od_review_queue', { p_status: status }) });
}
export function useOdReview(id: string | null) {
  return useQuery({ queryKey: ['od-review', id], enabled: Boolean(supabase && id), queryFn: () => rpc<OdReview>('get_od_review', { p_request_id: id }) });
}
export function useDecideOdItems() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id: string; decisions: Record<string, 'approve' | 'reject'>; note: string }) =>
      rpc<{ approved: number; rejected: number; pending: number }>('decide_od_items', { p_request_id: v.id, p_decisions: v.decisions, p_note: v.note || null }),
    onSettled: refresh,
  });
}
export function useOrganizerOdSummary(eventId: string, enabled: boolean) {
  return useQuery({ queryKey: ['od-summary', eventId], enabled: Boolean(supabase && enabled), queryFn: () => rpc<OdSummaryRow[]>('organizer_od_summary', { p_event_id: eventId }) });
}
export const BASIS_LABEL = { participant: 'Participant', volunteer: 'Volunteer', both: 'Participant and volunteer' } as const;
