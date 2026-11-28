// Event volunteers (migration 17). Rules live in the database functions.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { requireSupabase, supabase } from './supabase';
import { useAuth } from '../auth/AuthProvider';

export type VolunteerRole = 'registration_desk' | 'technical_support' | 'stage_management' | 'hospitality' | 'venue_coordination' | 'logistics' | 'photography_media' | 'event_support';
export type VolunteerStatus = 'invited' | 'accepted' | 'declined' | 'removed' | 'completed' | 'no_show';
export const VOLUNTEER_ROLE_LABEL: Record<VolunteerRole, string> = {
  registration_desk: 'Registration desk', technical_support: 'Technical support', stage_management: 'Stage management', hospitality: 'Hospitality',
  venue_coordination: 'Venue coordination', logistics: 'Logistics', photography_media: 'Photography & media', event_support: 'Event support',
};
export const VOLUNTEER_STATUS_LABEL: Record<VolunteerStatus, string> = {
  invited: 'Invited', accepted: 'Accepted', declined: 'Declined', removed: 'Removed', completed: 'Duty confirmed', no_show: 'No-show',
};
export const VOLUNTEER_STATUS_TONE: Record<VolunteerStatus, 'muted' | 'neutral' | 'amber' | 'sage' | 'terracotta'> = {
  invited: 'amber', accepted: 'sage', declined: 'muted', removed: 'muted', completed: 'sage', no_show: 'terracotta',
};

export interface RosterRow {
  id: string; student_id: string; full_name: string; registration_number: string | null; department_code: string | null;
  responsibility: VolunteerRole; duty_notes: string | null; duty_starts_at: string; duty_ends_at: string; status: VolunteerStatus;
  responded_at: string | null; verified_starts_at: string | null; verified_ends_at: string | null; verified_by_name: string | null; removal_reason: string | null;
}
export interface MyAssignment {
  id: string; event_id: string; event_title: string; club_name: string; venue_name: string | null; event_starts_at: string; event_ends_at: string;
  responsibility: VolunteerRole; duty_notes: string | null; duty_starts_at: string; duty_ends_at: string; status: VolunteerStatus;
  verified_starts_at: string | null; verified_ends_at: string | null; invited_at: string;
}

const rpc = async <T>(fn: string, args: Record<string, unknown> = {}): Promise<T> => {
  const { data, error } = await requireSupabase().rpc(fn, args);
  if (error) throw error;
  return data as T;
};
function useRefresh() {
  const qc = useQueryClient();
  return () => { for (const k of ['volunteers', 'my-volunteering', 'audit']) qc.invalidateQueries({ queryKey: [k] }); };
}

export function useEventVolunteers(eventId: string) {
  return useQuery({ queryKey: ['volunteers', eventId], enabled: Boolean(supabase), queryFn: () => rpc<RosterRow[]>('get_event_volunteers', { p_event_id: eventId }) });
}
export function useMyVolunteering() {
  const { session } = useAuth();
  return useQuery({ queryKey: ['my-volunteering', session?.user.id], enabled: Boolean(supabase && session), queryFn: () => rpc<MyAssignment[]>('my_volunteer_assignments') });
}

export function useInviteVolunteer() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { eventId: string; studentId: string; role: VolunteerRole; start: string; end: string; notes: string }) =>
      rpc('invite_volunteer', { p_event_id: v.eventId, p_student_id: v.studentId, p_responsibility: v.role, p_duty_starts_at: v.start, p_duty_ends_at: v.end, p_notes: v.notes || null }),
    onSettled: refresh,
  });
}
export function useRemoveVolunteer() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (v: { id: string; reason: string }) => rpc('remove_volunteer', { p_id: v.id, p_reason: v.reason }), onSettled: refresh });
}
export function useConfirmDuty() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id: string; start?: string; end?: string }) => rpc('confirm_volunteer_duty', { p_id: v.id, p_verified_starts_at: v.start ?? null, p_verified_ends_at: v.end ?? null }),
    onSettled: refresh,
  });
}
export function useNoShow() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (id: string) => rpc('mark_volunteer_no_show', { p_id: id }), onSettled: refresh });
}
export function useRespondInvite() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (v: { id: string; accept: boolean }) => rpc('respond_volunteer_invite', { p_id: v.id, p_accept: v.accept }), onSettled: refresh });
}

export const istTime = (iso: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
export const istDay = (iso: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso));
export const istWindow = (a: string, b: string) => `${istDay(a)} · ${istTime(a)} – ${istTime(b)}`;
