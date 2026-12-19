import type { AuthUser, UserRole } from '../auth.ts';

export interface VerifiedSession {
  user: AuthUser;
  tokenJti?: string;
  tokenExp?: number;
}

export interface SchoolStore {
  readonly mode: 'supabase' | 'sqlite';

  // Public
  getPublicBootstrap(): Promise<Record<string, unknown>>;
  getPublicVersion(): Promise<{ version: string; updatedAt: string }>;
  createPublicEnquiry(payload: {
    parent_name?: string;
    phone?: string;
    class_of_interest?: string;
    message?: string;
    channel?: string;
    website?: string;
  }): Promise<{ id: string; message: string }>;

  // Auth
  getAuthStatus(): Promise<{
    needsAdminSetup: boolean;
    requiresBootstrapPasscode: boolean;
    bootstrapCompleted?: boolean;
    mode: 'supabase' | 'sqlite';
  }>;
  bootstrapAdmin(payload: {
    full_name?: string;
    email?: string;
    phone?: string;
    password?: string;
    bootstrap_passcode?: string;
  }): Promise<{ token: string; user: AuthUser }>;
  login(identifier: string, password: string): Promise<{ token: string; user: AuthUser }>;
  registerTeacherRequest(payload: {
    full_name?: string;
    email?: string;
    phone?: string;
    password?: string;
  }): Promise<{ message: string }>;
  verifyRequestToken(token: string): Promise<VerifiedSession | null>;
  logout(token: string, tokenJti?: string, tokenExp?: number): Promise<void>;
  getCurrentUserExtras(user: AuthUser): Promise<Record<string, unknown>>;
  changePassword(user: AuthUser, currentPassword: string, newPassword: string): Promise<void>;

  // Media
  initUploadImage(
    actor: AuthUser,
    payload: { mime_type?: unknown; size_bytes?: unknown; scope?: unknown }
  ): Promise<
    | { mode: 'direct' }
    | {
        mode: 'signed';
        signedUrl: string;
        token: string;
        path: string;
        bucket: string;
        filename: string;
        scope: 'public' | 'student';
      }
  >;
  completeUploadImage(
    actor: AuthUser,
    payload: { filename?: unknown; scope?: unknown; expected_mime?: unknown }
  ): Promise<{ url: string; filename: string }>;
  uploadImage(actor: AuthUser, payload: { data_url?: unknown; scope?: unknown }): Promise<{ url: string; filename: string }>;
  getStudentPhoto(actor: AuthUser, filename: string): Promise<{ buffer: Buffer; contentType: string }>;
  getStudentPhotoSignedUrl?(actor: AuthUser, filename: string): Promise<{ url: string; expiresIn: number }>;

  // Notifications & Meta
  getNotifications(actor: AuthUser): Promise<Array<Record<string, unknown>>>;
  markNotificationsRead(actor: AuthUser): Promise<void>;
  getAcademicsMeta(): Promise<Record<string, unknown>>;
  getAdminOverview(): Promise<Record<string, unknown>>;

  // Users & Teachers
  listUsers(filter: { role: string; status: string; q: string }): Promise<Array<Record<string, unknown>>>;
  createStaffUser(
    actor: AuthUser,
    payload: { full_name?: string; email?: string; phone?: string; role?: string; password?: string }
  ): Promise<{ id: string }>;
  updateUserStatus(actor: AuthUser, targetId: string, status: string): Promise<void>;
  updateUserRole(actor: AuthUser, targetId: string, role: string): Promise<void>;
  listParentLinks(): Promise<Array<Record<string, unknown>>>;
  createParentLink(
    actor: AuthUser,
    payload: { parent_user_id?: string; student_id?: string; relationship?: string }
  ): Promise<{ id: string }>;
  deleteParentLink(actor: AuthUser, id: string): Promise<void>;
  listTeacherAssignments(actor: AuthUser): Promise<Array<Record<string, unknown>>>;
  createTeacherAssignment(
    actor: AuthUser,
    payload: {
      teacher_user_id?: string;
      class_id?: string;
      subject_id?: string | null;
      department_id?: string | null;
      is_class_teacher?: boolean;
    }
  ): Promise<{ id: string }>;
  deleteTeacherAssignment(actor: AuthUser, id: string): Promise<void>;

  // Sessions, Terms & Subjects
  createSession(
    actor: AuthUser,
    payload: { name?: string; start_date?: string | null; end_date?: string | null; set_current?: boolean }
  ): Promise<{ id: string }>;
  updateSession(
    actor: AuthUser,
    id: string,
    payload: { is_current?: boolean; is_active?: boolean; is_closed?: boolean }
  ): Promise<void>;
  updateTerm(
    actor: AuthUser,
    id: string,
    payload: { start_date?: string | null; end_date?: string | null; is_current?: boolean; is_closed?: boolean }
  ): Promise<void>;
  createSubject(actor: AuthUser, payload: { code?: string; name?: string }): Promise<{ id: string }>;
  updateSubject(
    actor: AuthUser,
    id: string,
    payload: { name?: string; code?: string; is_active?: boolean }
  ): Promise<void>;
  toggleClassSubject(
    actor: AuthUser,
    payload: { class_id?: string; department_id?: string | null; subject_id?: string; assigned?: boolean }
  ): Promise<void>;

  // Students
  listStudents(
    actor: AuthUser,
    filter: { sessionId: string; classId: string; q: string }
  ): Promise<Array<Record<string, unknown>>>;
  createStudent(actor: AuthUser, payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  promoteStudent(actor: AuthUser, studentId: string, payload: Record<string, unknown>): Promise<{ enrollment_id: string }>;

  // Results & Reports
  getResultsSheet(
    actor: AuthUser,
    query: { sessionId: string; termId: string; classId: string; subjectId: string }
  ): Promise<Array<Record<string, unknown>>>;
  saveResults(actor: AuthUser, payload: Record<string, unknown>): Promise<{ ok: boolean; count: number; status: string }>;
  bulkImportResultsCsv(actor: AuthUser, payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  getPrincipalSubmissions(termId: string): Promise<Array<Record<string, unknown>>>;
  reviewResults(actor: AuthUser, payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  overrideResult(actor: AuthUser, payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  saveTermReport(actor: AuthUser, payload: Record<string, unknown>): Promise<void>;
  getStudentDashboard(actor: AuthUser): Promise<Record<string, unknown>>;
  getParentDashboard(actor: AuthUser): Promise<Record<string, unknown>>;

  // Attendance & Fees
  getAttendance(
    actor: AuthUser,
    query: { sessionId: string; termId: string; classId: string; date: string }
  ): Promise<{ date: string; rows: Array<Record<string, unknown>> }>;
  saveAttendance(actor: AuthUser, payload: Record<string, unknown>): Promise<void>;
  getFees(sessionId: string): Promise<{ categories: Array<Record<string, unknown>>; studentFees: Array<Record<string, unknown>> }>;
  createFeeCategory(actor: AuthUser, payload: Record<string, unknown>): Promise<{ id: string }>;
  updateStudentFee(actor: AuthUser, id: string, amountPaid: unknown): Promise<{ ok: boolean; status: string }>;

  // Announcements, Gallery, Content, Settings, Enquiries & Logs
  listAllAnnouncements(): Promise<Array<Record<string, unknown>>>;
  createAnnouncement(actor: AuthUser, payload: Record<string, unknown>): Promise<{ id: string }>;
  updateAnnouncement(actor: AuthUser, id: string, payload: Record<string, unknown>): Promise<void>;
  addGalleryImage(actor: AuthUser, payload: Record<string, unknown>): Promise<{ id: string }>;
  updateGalleryImage(actor: AuthUser, id: string, payload: Record<string, unknown>): Promise<void>;
  deleteGalleryImage(id: string): Promise<void>;
  updateWebsiteContent(actor: AuthUser, key: string, value: unknown): Promise<void>;
  updateGradingScales(actor: AuthUser, scales: unknown): Promise<void>;
  listEnquiries(): Promise<Array<Record<string, unknown>>>;
  updateEnquiryStatus(id: string, status: string): Promise<void>;
  listAuditLogs(q: string): Promise<Array<Record<string, unknown>>>;

  requireRolesCheck?(actor: AuthUser, allowed: UserRole[]): boolean;
}
