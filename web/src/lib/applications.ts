// Formal applications (migration 15): role requests and new-club proposals.
// Every rule lives in the database functions; these hooks only call them.
// Tables are read directly (RLS: your own rows, or everything for admins).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { requireSupabase, supabase } from './supabase';
import { useAuth } from '../auth/AuthProvider';
import type { AppRole } from './types';

export type ApplicationStatus = 'draft' | 'submitted' | 'under_review' | 'changes_requested' | 'approved' | 'rejected' | 'withdrawn';
export type Membership = 'lead' | 'coordinator' | 'member';
export type ApplicationKind = 'role_request' | 'club_application';

export const STATUS_LABEL: Record<ApplicationStatus, string> = {
  draft: 'Draft', submitted: 'Submitted', under_review: 'Under review', changes_requested: 'Changes requested',
  approved: 'Approved', rejected: 'Rejected', withdrawn: 'Withdrawn',
};
export const STATUS_TONE: Record<ApplicationStatus, 'muted' | 'neutral' | 'amber' | 'sage' | 'terracotta'> = {
  draft: 'muted', submitted: 'neutral', under_review: 'amber', changes_requested: 'amber',
  approved: 'sage', rejected: 'terracotta', withdrawn: 'muted',
};
export const MEMBERSHIP_LABEL: Record<Membership, string> = { lead: 'Club lead', coordinator: 'Coordinator', member: 'Member' };
export const editable = (s: ApplicationStatus) => s === 'draft' || s === 'changes_requested';
export const isOpen = (s: ApplicationStatus) => s === 'submitted' || s === 'under_review';

export interface RoleRequest {
  id: string; reference: string | null; applicant_id: string; applicant_name: string | null; applicant_email: string | null;
  registration_or_employee_no: string | null; department_id: string | null; role_at_submission: AppRole | null;
  requested_role: AppRole; club_id: string; requested_membership: Membership; proposed_responsibility: string;
  statement_of_purpose: string; supporting_info: string | null; declaration_accepted: boolean; status: ApplicationStatus;
  submitted_at: string | null; reviewed_by: string | null; reviewed_at: string | null; decision_remarks: string | null;
  granted_membership: Membership | null; created_at: string; updated_at: string;
  club: { name: string; short_name: string } | null;
  department: { code: string; name: string } | null;
  reviewer: { full_name: string } | null;
}

export interface FoundingMember { student_id: string; role_in_club: string; student: { full_name: string; registration_number: string | null } | null }
export interface ClubApplication {
  id: string; reference: string | null; applicant_id: string; applicant_name: string | null;
  proposed_name: string; proposed_short_name: string; category_id: string | null; department_id: string | null;
  purpose_and_objectives: string; planned_activities: string; annual_activity_plan: string | null;
  proposed_lead_id: string; faculty_mentor_name: string | null; faculty_mentor_department: string | null; faculty_mentor_email: string | null;
  estimated_initial_budget: number; declaration_accepted: boolean; status: ApplicationStatus;
  submitted_at: string | null; reviewed_by: string | null; reviewed_at: string | null; decision_remarks: string | null;
  created_club_id: string | null; created_at: string; updated_at: string;
  category: { name: string } | null; department: { code: string; name: string } | null;
  lead: { full_name: string; registration_number: string | null } | null;
  reviewer: { full_name: string } | null;
  members: FoundingMember[];
}

export interface AppDocument { id: string; application_kind: ApplicationKind; application_id: string; storage_path: string; file_name: string; mime_type: string; size_bytes: number; uploaded_at: string }
export interface StudentMatch { id: string; full_name: string; registration_number: string; department_code: string | null }
export interface AuditEntry { id: number; action: string; created_at: string; metadata: Record<string, unknown>; actor: { full_name: string } | null }

const ROLE_SELECT = '*, club:clubs(name, short_name), department:departments(code, name), reviewer:profiles!role_requests_reviewed_by_fkey(full_name)';
const CLUB_SELECT = '*, category:categories(name), department:departments(code, name), ' +
  'lead:profiles!club_applications_proposed_lead_id_fkey(full_name, registration_number), reviewer:profiles!club_applications_reviewed_by_fkey(full_name), ' +
  'members:club_application_members(student_id, role_in_club, student:profiles(full_name, registration_number))';

const rpc = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
  const { data, error } = await requireSupabase().rpc(fn, args);
  if (error) throw error;
  return data as T;
};

function useRefresh() {
  const qc = useQueryClient();
  return () => { for (const k of ['role-requests', 'club-applications', 'app-docs', 'app-history', 'admin-users', 'admin-clubs', 'admin-stats', 'audit', 'clubs']) qc.invalidateQueries({ queryKey: [k] }); };
}

// ----------------------------------------------------------- reads
/** Mine (students) or every one (admins: RLS decides). */
export function useRoleRequests(scope: 'mine' | 'all') {
  const { session } = useAuth();
  return useQuery({
    queryKey: ['role-requests', scope, session?.user.id],
    enabled: Boolean(supabase && session),
    queryFn: async (): Promise<RoleRequest[]> => {
      let q = requireSupabase().from('role_requests').select(ROLE_SELECT).order('updated_at', { ascending: false }).limit(300);
      if (scope === 'mine') q = q.eq('applicant_id', session!.user.id);
      const { data, error } = await q;
      if (error) throw error;
      return data as unknown as RoleRequest[];
    },
  });
}

export function useRoleRequest(id: string | undefined) {
  return useQuery({
    queryKey: ['role-requests', 'one', id],
    enabled: Boolean(supabase && id),
    queryFn: async (): Promise<RoleRequest | null> => {
      const { data, error } = await requireSupabase().from('role_requests').select(ROLE_SELECT).eq('id', id!).maybeSingle();
      if (error) throw error;
      return data as unknown as RoleRequest | null;
    },
  });
}

export function useClubApplications(scope: 'mine' | 'all') {
  const { session } = useAuth();
  return useQuery({
    queryKey: ['club-applications', scope, session?.user.id],
    enabled: Boolean(supabase && session),
    queryFn: async (): Promise<ClubApplication[]> => {
      let q = requireSupabase().from('club_applications').select(CLUB_SELECT).order('updated_at', { ascending: false }).limit(300);
      if (scope === 'mine') q = q.eq('applicant_id', session!.user.id);
      const { data, error } = await q;
      if (error) throw error;
      return data as unknown as ClubApplication[];
    },
  });
}

export function useClubApplication(id: string | undefined) {
  return useQuery({
    queryKey: ['club-applications', 'one', id],
    enabled: Boolean(supabase && id),
    queryFn: async (): Promise<ClubApplication | null> => {
      const { data, error } = await requireSupabase().from('club_applications').select(CLUB_SELECT).eq('id', id!).maybeSingle();
      if (error) throw error;
      return data as unknown as ClubApplication | null;
    },
  });
}

export function useAppDocuments(kind: ApplicationKind, id: string | undefined) {
  return useQuery({
    queryKey: ['app-docs', kind, id],
    enabled: Boolean(supabase && id),
    queryFn: async (): Promise<AppDocument[]> => {
      const { data, error } = await requireSupabase().from('application_documents').select('*')
        .eq('application_kind', kind).eq('application_id', id!).order('uploaded_at');
      if (error) throw error;
      return data as AppDocument[];
    },
  });
}

/** Decision history from the audit log (admins see it; RLS hides it from others). */
export function useApplicationHistory(kind: ApplicationKind, id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['app-history', kind, id],
    enabled: Boolean(supabase && id && enabled),
    queryFn: async (): Promise<AuditEntry[]> => {
      const { data, error } = await requireSupabase().from('audit_logs')
        .select('id, action, created_at, metadata, actor:profiles(full_name)')
        .eq('entity_type', kind).eq('entity_id', id!).order('created_at');
      if (error) throw error;
      return data as unknown as AuditEntry[];
    },
  });
}

export async function lookupStudent(registrationNumber: string): Promise<StudentMatch | null> {
  const rows = await rpc<StudentMatch[]>('lookup_student', { p_registration_number: registrationNumber });
  return rows[0] ?? null;
}

// ----------------------------------------------------------- applicant actions
export interface RoleDraft { club_id: string; membership: Membership; responsibility: string; statement: string; supporting_info: string }

export function useSaveRoleRequest() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id?: string } & RoleDraft) => rpc<string>('save_role_request', {
      p_id: v.id ?? null, p_club_id: v.club_id, p_membership: v.membership,
      p_responsibility: v.responsibility, p_statement: v.statement, p_supporting_info: v.supporting_info || null,
    }),
    onSettled: refresh,
  });
}

export interface ClubDraft {
  proposed_name: string; proposed_short_name: string; category_id: string; department_id: string;
  purpose_and_objectives: string; planned_activities: string; annual_activity_plan: string;
  proposed_lead_id: string; faculty_mentor_name: string; faculty_mentor_department: string; faculty_mentor_email: string;
  estimated_initial_budget: string; founding_members: Array<{ student_id: string; role_in_club: string }>;
}

export function useSaveClubApplication() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id?: string; data: ClubDraft }) => rpc<string>('save_club_application', { p_id: v.id ?? null, p_data: v.data }),
    onSettled: refresh,
  });
}

export function useSubmitApplication() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ kind, id }: { kind: ApplicationKind; id: string }) =>
      rpc<string>(kind === 'role_request' ? 'submit_role_request' : 'submit_club_application', { p_id: id, p_declaration: true }),
    onSettled: refresh,
  });
}

export function useWithdrawApplication() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ kind, id }: { kind: ApplicationKind; id: string }) =>
      rpc<void>(kind === 'role_request' ? 'withdraw_role_request' : 'withdraw_club_application', { p_id: id }),
    onSettled: refresh,
  });
}

// ----------------------------------------------------------- documents
export const DOC_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
export const DOC_MAX_BYTES = 5 * 1024 * 1024;
export const DOC_MAX_COUNT = 3;
const BUCKET = 'application-docs';

export function useUploadDocument() {
  const qc = useQueryClient();
  const { session } = useAuth();
  return useMutation({
    mutationFn: async ({ kind, id, file }: { kind: ApplicationKind; id: string; file: File }) => {
      if (!DOC_TYPES.includes(file.type)) throw new Error('Only PDF, JPG or PNG files can be attached.');
      if (file.size > DOC_MAX_BYTES) throw new Error('Each file must be 5 MB or smaller.');
      const safe = file.name.replace(/[^\w.-]+/g, '_').slice(-80) || 'document';
      const path = `${session!.user.id}/${id}/${Date.now()}-${safe}`;
      const db = requireSupabase();
      const up = await db.storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
      if (up.error) throw up.error;
      const { error } = await db.rpc('attach_application_document', {
        p_kind: kind, p_application_id: id, p_storage_path: path, p_file_name: file.name.slice(0, 160), p_mime: file.type, p_size: file.size,
      });
      if (error) { await db.storage.from(BUCKET).remove([path]); throw error; }
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['app-docs'] }),
  });
}

export function useRemoveDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (docId: string) => {
      const db = requireSupabase();
      const path = await rpc<string>('remove_application_document', { p_id: docId });
      await db.storage.from(BUCKET).remove([path]);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['app-docs'] }),
  });
}

/** Short-lived link to a private document (owner or admin only; Storage RLS decides). */
export async function openDocument(path: string) {
  const { data, error } = await requireSupabase().storage.from(BUCKET).createSignedUrl(path, 120);
  if (error) throw error;
  window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
}

// ----------------------------------------------------------- admin actions
export type Decision = 'approve' | 'reject' | 'request_changes';

export function useStartReview() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ kind, id }: { kind: ApplicationKind; id: string }) =>
      rpc<void>(kind === 'role_request' ? 'start_role_request_review' : 'start_club_application_review', { p_id: id }),
    onSettled: refresh,
  });
}

export function useDecideRoleRequest() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id: string; decision: Decision; remarks: string; granted?: Membership }) =>
      rpc<void>('decide_role_request', { p_id: v.id, p_decision: v.decision, p_remarks: v.remarks || null, p_granted: v.granted ?? null }),
    onSettled: refresh,
  });
}

export function useDecideClubApplication() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id: string; decision: Decision; remarks: string }) =>
      rpc<string | null>('decide_club_application', { p_id: v.id, p_decision: v.decision, p_remarks: v.remarks || null }),
    onSettled: refresh,
  });
}

export function useAppointRole() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { userId: string; role: AppRole; reason: string; reference: string }) =>
      rpc<void>('admin_appoint_role', { p_user_id: v.userId, p_role: v.role, p_reason: v.reason, p_appointment_reference: v.reference }),
    onSettled: refresh,
  });
}

// ----------------------------------------------------------- formatting
export const inr = (n: number | string | null | undefined) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(Number(n ?? 0));

export const istStamp = (iso: string | null | undefined) => iso
  ? new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)) + ' IST'
  : '—';
export const istDate = (iso: string | null | undefined) => iso
  ? new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso))
  : '—';

/** Active clubs a person can ask to help run (the DSA office is appointment-only). */
export function useApplicableClubs() {
  return useQuery({
    queryKey: ['clubs', 'applicable'],
    enabled: Boolean(supabase),
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<Array<{ id: string; name: string; short_name: string }>> => {
      const { data, error } = await requireSupabase().from('clubs').select('id, name, short_name')
        .eq('status', 'active').eq('is_dsa_office', false).order('name');
      if (error) throw error;
      return data;
    },
  });
}
