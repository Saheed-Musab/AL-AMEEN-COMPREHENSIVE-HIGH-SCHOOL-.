import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, getWebsiteContentMap, initDatabase, recordAuditLog } from '../db.ts';
import {
  hasConfiguredAdmin,
  hashPassword,
  issueSessionToken,
  revokeToken,
  verifyPassword,
  verifySessionToken,
  type AuthUser,
} from '../auth.ts';
import { bumpInProcessVersion, getInProcessVersionCounter } from '../realtime.ts';
import { HttpError, MAX_DIRECT_JSON_IMAGE_BYTES, MAX_IMAGE_BYTES, mimeTypeFromFilename, normalizeDeclaredImageMime, validateImagePayload } from '../media.ts';
import { isProductionEnvironment } from '../supabase.ts';
import { dispatchEnquiryEmail } from '../enquiryEmail.ts';
import {
  isValidEmailAddress,
  normalizeEmail,
  timingSafeEqualStrings,
  validateGradingScales,
  validatePublicEnquiryPayload,
  validateSubjectInput,
} from '../validation.ts';
import type { SchoolStore, VerifiedSession } from './types.ts';
import { CANONICAL_GALLERY_ID_SET } from '../schoolMedia.ts';

let localBootstrapMutex: Promise<void> = Promise.resolve();
async function withBootstrapMutex<T>(fn: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prev = localBootstrapMutex;
  localBootstrapMutex = next;
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

const publicUploadsDir = path.resolve(process.cwd(), 'data', 'uploads', 'public');
const privateUploadsDir = path.resolve(process.cwd(), 'data', 'uploads', 'private');

let sqliteReady = false;
function ensureSqlite(): void {
  if (!sqliteReady) {
    initDatabase();
    fs.mkdirSync(publicUploadsDir, { recursive: true });
    fs.mkdirSync(privateUploadsDir, { recursive: true });
    sqliteReady = true;
  }
}

function computeGradeFromScales(total: number): { grade: string; remark: string } {
  const scales = db
    .prepare('SELECT grade, min_score, max_score, remark FROM grading_scales ORDER BY min_score DESC')
    .all() as Array<{ grade: string; min_score: number; max_score: number; remark: string }>;

  const rounded = Math.round(total);
  for (const s of scales) {
    if (rounded >= s.min_score && rounded <= s.max_score) {
      return { grade: s.grade, remark: s.remark };
    }
  }
  return { grade: 'F9', remark: 'Needs Improvement' };
}

const TERM_ORDER: Record<string, number> = {
  'First Term': 1,
  'Second Term': 2,
  'Third Term': 3,
};

function sortSessionsDesc<T extends { is_current?: unknown; start_date?: unknown; name?: unknown }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const curDiff = Number(Boolean(b.is_current)) - Number(Boolean(a.is_current));
    if (curDiff !== 0) return curDiff;
    const dateDiff = String(b.start_date || '').localeCompare(String(a.start_date || ''));
    if (dateDiff !== 0) return dateDiff;
    return String(b.name || '').localeCompare(String(a.name || ''));
  });
}

function sortTermsCanonical<T extends { name?: unknown; start_date?: unknown }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const oa = TERM_ORDER[String(a.name || '')] ?? 99;
    const ob = TERM_ORDER[String(b.name || '')] ?? 99;
    if (oa !== ob) return oa - ob;
    return String(a.start_date || '').localeCompare(String(b.start_date || ''));
  });
}

function isValidIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

function isTeacherAssigned(teacherUserId: string, classId: string, subjectId?: string): boolean {
  if (subjectId) {
    const row = db
      .prepare(
        `SELECT 1 FROM teacher_assignments
         WHERE teacher_user_id = ? AND class_id = ? AND (subject_id = ? OR is_class_teacher = 1)
         LIMIT 1`
      )
      .get(teacherUserId, classId, subjectId);
    return Boolean(row);
  }
  const row = db
    .prepare('SELECT 1 FROM teacher_assignments WHERE teacher_user_id = ? AND class_id = ? LIMIT 1')
    .get(teacherUserId, classId);
  return Boolean(row);
}

export class SqliteStore implements SchoolStore {
  readonly mode = 'sqlite' as const;

  constructor() {
    ensureSqlite();
  }

  async getPublicBootstrap(): Promise<Record<string, unknown>> {
    ensureSqlite();
    const content = getWebsiteContentMap();
    const today = new Date().toISOString().slice(0, 10);

    const announcements = db
      .prepare(
        `SELECT a.id, a.title, a.summary, a.body, a.category, a.audience, a.publish_date, a.expiry_date, a.created_at
         FROM announcements a
         WHERE a.status = 'published'
           AND a.audience = 'public'
           AND (a.expiry_date IS NULL OR a.expiry_date = '' OR a.expiry_date >= ?)
         ORDER BY a.publish_date DESC, a.created_at DESC`
      )
      .all(today);

    const gallery = db
      .prepare(
        'SELECT id, title, description, category, image_url, is_featured, created_at FROM gallery_images ORDER BY is_featured DESC, created_at DESC'
      )
      .all();

    const classes = db
      .prepare('SELECT id, name, level, sort_order, accepts_admission FROM classes WHERE is_active = 1 ORDER BY sort_order ASC')
      .all();

    const departments = db
      .prepare('SELECT id, name, description FROM departments WHERE is_active = 1 ORDER BY name ASC')
      .all();

    const classSubjects = db
      .prepare(
        `SELECT cs.class_id, cs.department_id, s.id AS subject_id, s.code, s.name AS subject_name
         FROM class_subjects cs
         JOIN subjects s ON s.id = cs.subject_id
         WHERE s.is_active = 1
         ORDER BY s.name ASC`
      )
      .all();

    const currentSession = db
      .prepare('SELECT id, name, start_date, end_date FROM academic_sessions WHERE is_current = 1 LIMIT 1')
      .get();
    const currentTerm = db
      .prepare('SELECT id, name, start_date, end_date FROM academic_terms WHERE is_current = 1 LIMIT 1')
      .get();

    return {
      content,
      announcements,
      gallery,
      classes,
      departments,
      classSubjects,
      currentSession: currentSession || null,
      currentTerm: currentTerm || null,
      needsAdminSetup: !hasConfiguredAdmin(),
    };
  }

  async getPublicVersion(): Promise<{ version: string; updatedAt: string }> {
    ensureSqlite();
    const wcRow = db.prepare("SELECT COALESCE(MAX(updated_at), '') AS ts, COUNT(*) AS cnt FROM website_content").get() as { ts: string; cnt: number };
    const annRow = db.prepare("SELECT COALESCE(MAX(updated_at), '') AS ts, COUNT(*) AS cnt FROM announcements WHERE status = 'published' AND audience = 'public'").get() as { ts: string; cnt: number };
    const galRow = db.prepare("SELECT COALESCE(MAX(created_at), '') AS ts, COUNT(*) AS cnt FROM gallery_images").get() as { ts: string; cnt: number };
    const raw = [wcRow.ts, wcRow.cnt, annRow.ts, annRow.cnt, galRow.ts, galRow.cnt, getInProcessVersionCounter()].join('|');
    const version = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
    const updatedAt = [wcRow.ts, annRow.ts, galRow.ts].filter(Boolean).sort().pop() || new Date().toISOString();
    return { version, updatedAt };
  }

  async createPublicEnquiry(payload: {
    parent_name?: string;
    phone?: string;
    class_of_interest?: string;
    message?: string;
    channel?: string;
    website?: string;
  }): Promise<{ id: string; message: string }> {
    ensureSqlite();
    const validated = validatePublicEnquiryPayload(payload);

    const id = crypto.randomUUID();
    db.prepare(
      'INSERT INTO admission_enquiries (id, parent_name, phone, class_of_interest, message, channel, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(
      id,
      validated.parent_name,
      validated.phone,
      validated.class_of_interest,
      validated.message,
      validated.channel,
      'new'
    );

    db.prepare('INSERT INTO notifications (id, target_role, title, message) VALUES (?, ?, ?, ?)').run(
      crypto.randomUUID(),
      'admin',
      'New Admission / School Enquiry',
      `${validated.parent_name} submitted an enquiry regarding ${validated.class_of_interest}.`
    );

    recordAuditLog({
      actorName: validated.parent_name,
      actorRole: 'public',
      action: 'CREATE_ENQUIRY',
      entityType: 'admission_enquiry',
      entityId: id,
      details: `Class/Topic: ${validated.class_of_interest}`,
    });

    await dispatchEnquiryEmail({
      id,
      parent_name: validated.parent_name,
      phone: validated.phone,
      class_of_interest: validated.class_of_interest,
      message: validated.message,
      channel: validated.channel,
    });

    return { id, message: 'Enquiry recorded successfully.' };
  }

  async getAuthStatus(): Promise<{
    needsAdminSetup: boolean;
    requiresBootstrapPasscode: boolean;
    bootstrapCompleted: boolean;
    mode: 'supabase' | 'sqlite';
  }> {
    ensureSqlite();
    const configuredPasscode = (process.env.ADMIN_BOOTSTRAP_PASSCODE || '').trim();
    const configured = hasConfiguredAdmin();
    return {
      needsAdminSetup: !configured,
      requiresBootstrapPasscode: configuredPasscode.length > 0 || isProductionEnvironment(),
      bootstrapCompleted: configured,
      mode: 'sqlite',
    };
  }

  async bootstrapAdmin(payload: {
    full_name?: string;
    email?: string;
    phone?: string;
    password?: string;
    bootstrap_passcode?: string;
  }): Promise<{ token: string; user: AuthUser }> {
    ensureSqlite();
    return withBootstrapMutex(async () => {
      const configuredPasscode = (process.env.ADMIN_BOOTSTRAP_PASSCODE || '').trim();
      if (isProductionEnvironment() && configuredPasscode.length === 0) {
        throw new HttpError(
          503,
          'Administrator bootstrap is disabled in production until ADMIN_BOOTSTRAP_PASSCODE is configured.'
        );
      }
      if (configuredPasscode.length > 0) {
        const provided = typeof payload.bootstrap_passcode === 'string' ? payload.bootstrap_passcode.trim() : '';
        if (!provided || !timingSafeEqualStrings(provided, configuredPasscode)) {
          throw new HttpError(403, 'Invalid administrator setup passcode.');
        }
      }

      const cleanName = typeof payload.full_name === 'string' ? payload.full_name.trim() : '';
      const cleanEmail = normalizeEmail(payload.email);
      const cleanPhone = typeof payload.phone === 'string' ? payload.phone.trim() : '';
      const rawPassword = typeof payload.password === 'string' ? payload.password : '';

      if (cleanName.length < 3 || !isValidEmailAddress(cleanEmail) || rawPassword.length < 8) {
        throw new HttpError(400, 'Provide a valid full name, email address, and password (minimum 8 characters).');
      }

      const { hash, salt } = hashPassword(rawPassword);
      const id = crypto.randomUUID();
      let user: AuthUser;

      db.exec('BEGIN IMMEDIATE');
      try {
        if (hasConfiguredAdmin()) {
          throw new HttpError(403, 'Initial administrator has already been configured.', {
            code: 'BOOTSTRAP_ALREADY_COMPLETED',
            bootstrapCompleted: true,
          });
        }
        const existing = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(cleanEmail);
        if (existing) {
          throw new HttpError(409, 'An account with this email already exists.');
        }

        db.prepare(
          `INSERT INTO users (id, email, full_name, phone, role, status, password_hash, password_salt)
           VALUES (?, ?, ?, ?, 'super_admin', 'active', ?, ?)`
        ).run(id, cleanEmail, cleanName, cleanPhone || null, hash, salt);

        user = db
          .prepare('SELECT id, email, reg_number, full_name, phone, role, status, must_change_password FROM users WHERE id = ?')
          .get(id) as unknown as AuthUser;
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      recordAuditLog({
        actorUserId: user.id,
        actorName: user.full_name,
        actorRole: user.role,
        action: 'BOOTSTRAP_ADMIN',
        entityType: 'user',
        entityId: user.id,
        details: 'Initial Super Administrator provisioned.',
      });

      return { token: issueSessionToken(user), user };
    });
  }

  async login(identifier: string, password: string): Promise<{ token: string; user: AuthUser }> {
    ensureSqlite();
    const trimmedId = identifier.trim();
    if (!trimmedId || !password) {
      throw new HttpError(400, 'Email or registration number and password are required.');
    }

    const isEmailAttempt = trimmedId.includes('@');
    const cleanId = isEmailAttempt ? normalizeEmail(trimmedId) : trimmedId;
    if (isEmailAttempt && !isValidEmailAddress(cleanId)) {
      throw new HttpError(400, 'Please enter a valid email address.');
    }

    const row = (
      isEmailAttempt
        ? db
            .prepare(
              `SELECT id, email, reg_number, full_name, phone, role, status, password_hash, password_salt, must_change_password
               FROM users
               WHERE LOWER(email) = LOWER(?)
               LIMIT 1`
            )
            .get(cleanId)
        : db
            .prepare(
              `SELECT id, email, reg_number, full_name, phone, role, status, password_hash, password_salt, must_change_password
               FROM users
               WHERE UPPER(reg_number) = UPPER(?)
               LIMIT 1`
            )
            .get(cleanId)
    ) as (AuthUser & { password_hash: string; password_salt: string }) | undefined;

    if (!row || !verifyPassword(password, row.password_hash, row.password_salt)) {
      throw new HttpError(401, 'Invalid login credentials.');
    }
    if (row.status === 'pending') {
      throw new HttpError(403, 'Your teacher account request is awaiting administrator approval.');
    }
    if (row.status === 'suspended') {
      throw new HttpError(403, 'This account has been suspended. Contact the School Administrator.');
    }

    const user: AuthUser = {
      id: row.id,
      email: row.email,
      reg_number: row.reg_number,
      full_name: row.full_name,
      phone: row.phone,
      role: row.role,
      status: row.status,
      must_change_password: row.must_change_password,
    };

    recordAuditLog({
      actorUserId: user.id,
      actorName: user.full_name,
      actorRole: user.role,
      action: 'LOGIN',
      entityType: 'user',
      entityId: user.id,
      details: 'Portal sign-in',
    });

    return { token: issueSessionToken(user), user };
  }

  async registerTeacherRequest(payload: {
    full_name?: string;
    email?: string;
    phone?: string;
    password?: string;
  }): Promise<{ message: string }> {
    ensureSqlite();
    const cleanName = typeof payload.full_name === 'string' ? payload.full_name.trim() : '';
    const cleanEmail = normalizeEmail(payload.email);
    const cleanPhone = typeof payload.phone === 'string' ? payload.phone.trim() : '';
    const rawPassword = typeof payload.password === 'string' ? payload.password : '';

    if (cleanName.length < 3 || !isValidEmailAddress(cleanEmail) || cleanPhone.length < 7 || rawPassword.length < 8) {
      throw new HttpError(
        400,
        'Please enter your full name, valid email address, phone number, and a password of at least 8 characters.'
      );
    }

    const existing = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(cleanEmail);
    if (existing) {
      throw new HttpError(409, 'An account with this email address already exists.');
    }

    const { hash, salt } = hashPassword(rawPassword);
    const id = crypto.randomUUID();
    db.exec('BEGIN IMMEDIATE');
    try {
      const dup = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(cleanEmail);
      if (dup) {
        throw new HttpError(409, 'An account with this email address already exists.');
      }

      db.prepare(
        `INSERT INTO users (id, email, full_name, phone, role, status, password_hash, password_salt)
         VALUES (?, ?, ?, ?, 'teacher', 'pending', ?, ?)`
      ).run(id, cleanEmail, cleanName, cleanPhone, hash, salt);

      db.prepare('INSERT INTO notifications (id, target_role, title, message) VALUES (?, ?, ?, ?)').run(
        crypto.randomUUID(),
        'admin',
        'Pending Teacher Registration',
        `${cleanName} (${cleanEmail}) requested a teacher portal account.`
      );

      recordAuditLog({
        actorUserId: id,
        actorName: cleanName,
        actorRole: 'teacher',
        action: 'TEACHER_REQUEST_ACCOUNT',
        entityType: 'user',
        entityId: id,
        details: 'Teacher account pending administrator approval',
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return {
      message: 'Teacher account request submitted. You can sign in once the School Administrator approves your account.',
    };
  }

  async verifyRequestToken(token: string): Promise<VerifiedSession | null> {
    ensureSqlite();
    const payload = verifySessionToken(token);
    if (!payload) return null;

    const user = db
      .prepare('SELECT id, email, reg_number, full_name, phone, role, status, must_change_password FROM users WHERE id = ?')
      .get(payload.sub) as AuthUser | undefined;

    if (!user || user.status !== 'active') return null;
    return { user, tokenJti: payload.jti, tokenExp: payload.exp };
  }

  async logout(_token: string, tokenJti?: string, tokenExp?: number): Promise<void> {
    ensureSqlite();
    if (tokenJti && tokenExp) {
      revokeToken(tokenJti, tokenExp);
    }
  }

  async getCurrentUserExtras(user: AuthUser): Promise<Record<string, unknown>> {
    ensureSqlite();
    if (user.role === 'student') {
      const profile = db
        .prepare('SELECT * FROM student_profiles WHERE user_id = ?')
        .get(user.id) as Record<string, unknown> | undefined;
      if (profile) {
        const currentEnrollment = db
          .prepare(
            `SELECT se.*, s.name AS session_name, c.name AS class_name, d.name AS department_name
             FROM student_enrollments se
             JOIN academic_sessions s ON s.id = se.session_id
             JOIN classes c ON c.id = se.class_id
             LEFT JOIN departments d ON d.id = se.department_id
             WHERE se.student_id = ?
             ORDER BY s.start_date DESC
             LIMIT 1`
          )
          .get(String(profile.id));
        return { studentProfile: profile, currentEnrollment: currentEnrollment || null };
      }
    } else if (user.role === 'teacher') {
      const assignments = db
        .prepare(
          `SELECT ta.*, c.name AS class_name, sub.name AS subject_name, sub.code AS subject_code, d.name AS department_name
           FROM teacher_assignments ta
           JOIN classes c ON c.id = ta.class_id
           LEFT JOIN subjects sub ON sub.id = ta.subject_id
           LEFT JOIN departments d ON d.id = ta.department_id
           WHERE ta.teacher_user_id = ?
           ORDER BY c.sort_order ASC`
        )
        .all(user.id);
      return { assignments };
    } else if (user.role === 'parent') {
      const linkedStudents = db
        .prepare(
          `SELECT pl.id AS link_id, pl.relationship, sp.id AS student_id, sp.reg_number, sp.full_name
           FROM parent_links pl
           JOIN student_profiles sp ON sp.id = pl.student_id
           WHERE pl.parent_user_id = ?
           ORDER BY sp.full_name ASC`
        )
        .all(user.id);
      return { linkedStudents };
    }
    return {};
  }

  async changePassword(user: AuthUser, currentPassword: string, newPassword: string): Promise<void> {
    ensureSqlite();
    if (!currentPassword || !newPassword || newPassword.length < 8) {
      throw new HttpError(400, 'Current password and new password (minimum 8 characters) are required.');
    }

    const row = db
      .prepare('SELECT password_hash, password_salt FROM users WHERE id = ?')
      .get(user.id) as { password_hash: string; password_salt: string } | undefined;

    if (!row || !verifyPassword(currentPassword, row.password_hash, row.password_salt)) {
      throw new HttpError(401, 'Current password is incorrect.');
    }

    const { hash, salt } = hashPassword(newPassword);
    db.prepare(
      "UPDATE users SET password_hash = ?, password_salt = ?, must_change_password = 0, updated_at = datetime('now') WHERE id = ?"
    ).run(hash, salt, user.id);

    recordAuditLog({
      actorUserId: user.id,
      actorName: user.full_name,
      actorRole: user.role,
      action: 'CHANGE_PASSWORD',
      entityType: 'user',
      entityId: user.id,
      details: 'User updated account password',
    });
  }

  async initUploadImage(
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
  > {
    ensureSqlite();
    const isPrivate = payload.scope === 'student';
    if (!isPrivate && !['super_admin', 'admin', 'principal'].includes(actor.role)) {
      throw new HttpError(403, 'Only administrators or the principal can upload public school media.');
    }
    const normalizedMime = normalizeDeclaredImageMime(payload.mime_type);
    if (!normalizedMime) {
      throw new HttpError(400, 'Invalid image format. Upload a JPEG, PNG, or WebP image.');
    }
    const sizeBytes = Number(payload.size_bytes);
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_IMAGE_BYTES) {
      throw new HttpError(400, 'Image file size must be greater than 0 bytes and at most 4MB.');
    }
    return { mode: 'direct' };
  }

  async completeUploadImage(
    _actor: AuthUser,
    _payload: { filename?: unknown; scope?: unknown; expected_mime?: unknown }
  ): Promise<{ url: string; filename: string }> {
    throw new HttpError(400, 'Signed upload completion is only used in Supabase Storage mode.');
  }

  async uploadImage(actor: AuthUser, payload: { data_url?: unknown; scope?: unknown }): Promise<{ url: string; filename: string }> {
    ensureSqlite();
    const parsed = validateImagePayload(payload.data_url, MAX_DIRECT_JSON_IMAGE_BYTES);
    if (!parsed) {
      throw new HttpError(400, 'Invalid image file or payload exceeds 3MB limit. Upload a valid JPEG, PNG, or WebP image.');
    }

    const isPrivate = payload.scope === 'student';
    if (!isPrivate && !['super_admin', 'admin', 'principal'].includes(actor.role)) {
      throw new HttpError(403, 'Only administrators or the principal can upload public school media.');
    }

    const filename = `${crypto.randomUUID()}.${parsed.ext}`;
    const targetDir = isPrivate ? privateUploadsDir : publicUploadsDir;
    const resolved = path.resolve(targetDir, filename);
    if (!resolved.startsWith(targetDir + path.sep)) {
      throw new HttpError(400, 'Invalid upload destination.');
    }

    fs.writeFileSync(resolved, parsed.buffer);
    const url = isPrivate ? `/api/portal/student-photo/${filename}` : `/uploads/${filename}`;

    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPLOAD_IMAGE',
      entityType: isPrivate ? 'student_photo' : 'public_media',
      entityId: filename,
      details: `Uploaded ${parsed.ext.toUpperCase()} image (${Math.round(parsed.buffer.length / 1024)} KB)`,
    });

    return { url, filename };
  }

  async getStudentPhoto(actor: AuthUser, filename: string): Promise<{ buffer: Buffer; contentType: string }> {
    ensureSqlite();
    if (!/^[a-f0-9-]+\.(jpg|png|webp)$/i.test(filename)) {
      throw new HttpError(400, 'Invalid filename.');
    }

    const expectedUrl = `/api/portal/student-photo/${filename}`;
    if (actor.role === 'student') {
      const own = db
        .prepare('SELECT 1 FROM student_profiles WHERE user_id = ? AND photo_url = ?')
        .get(actor.id, expectedUrl);
      if (!own) {
        throw new HttpError(403, 'Access denied.');
      }
    } else if (actor.role === 'parent') {
      const linked = db
        .prepare(
          `SELECT 1 FROM parent_links pl
           JOIN student_profiles sp ON sp.id = pl.student_id
           WHERE pl.parent_user_id = ? AND sp.photo_url = ?
           LIMIT 1`
        )
        .get(actor.id, expectedUrl);
      if (!linked) {
        throw new HttpError(403, 'Access denied.');
      }
    } else if (actor.role === 'teacher') {
      const assignedStudent = db
        .prepare(
          `SELECT 1 FROM student_profiles sp
           JOIN student_enrollments se ON se.student_id = sp.id
           JOIN teacher_assignments ta ON ta.class_id = se.class_id
           WHERE sp.photo_url = ? AND ta.teacher_user_id = ?
           LIMIT 1`
        )
        .get(expectedUrl, actor.id);
      if (!assignedStudent) {
        throw new HttpError(403, 'Access denied.');
      }
    } else if (!['super_admin', 'admin', 'principal'].includes(actor.role)) {
      throw new HttpError(403, 'Access denied.');
    }

    const resolved = path.resolve(privateUploadsDir, filename);
    if (!resolved.startsWith(privateUploadsDir + path.sep) || !fs.existsSync(resolved)) {
      throw new HttpError(404, 'Photo not found.');
    }
    return { buffer: fs.readFileSync(resolved), contentType: mimeTypeFromFilename(filename) };
  }

  async getNotifications(actor: AuthUser): Promise<Array<Record<string, unknown>>> {
    ensureSqlite();
    const roleAlias = actor.role === 'super_admin' ? 'admin' : actor.role;
    return db
      .prepare(
        `SELECT id, title, message, is_read, created_at
         FROM notifications
         WHERE user_id = ? OR target_role = ? OR target_role = ?
         ORDER BY created_at DESC
         LIMIT 30`
      )
      .all(actor.id, actor.role, roleAlias) as Array<Record<string, unknown>>;
  }

  async markNotificationsRead(actor: AuthUser): Promise<void> {
    ensureSqlite();
    const roleAlias = actor.role === 'super_admin' ? 'admin' : actor.role;
    db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ? OR target_role = ? OR target_role = ?').run(
      actor.id,
      actor.role,
      roleAlias
    );
  }

  async getAcademicsMeta(): Promise<Record<string, unknown>> {
    ensureSqlite();
    const sessions = sortSessionsDesc(
      db.prepare('SELECT * FROM academic_sessions').all() as Array<Record<string, unknown>>
    );
    const terms = sortTermsCanonical(
      db.prepare('SELECT * FROM academic_terms').all() as Array<Record<string, unknown>>
    );
    const classes = db.prepare('SELECT * FROM classes ORDER BY sort_order ASC').all();
    const departments = db.prepare('SELECT * FROM departments ORDER BY name ASC').all();
    const subjects = db.prepare('SELECT * FROM subjects ORDER BY name ASC').all();
    const classSubjects = db.prepare('SELECT * FROM class_subjects').all();
    const gradingScales = db.prepare('SELECT * FROM grading_scales ORDER BY sort_order ASC').all();
    const content = getWebsiteContentMap();
    return {
      sessions,
      terms,
      classes,
      departments,
      subjects,
      classSubjects,
      gradingScales,
      academicSettings: content.academic_settings || {},
    };
  }

  async getAdminOverview(): Promise<Record<string, unknown>> {
    ensureSqlite();
    const totalStudents = (db.prepare('SELECT COUNT(*) AS c FROM student_profiles').get() as { c: number }).c;
    const totalTeachers = (db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'teacher' AND status = 'active'").get() as { c: number }).c;
    const pendingTeachers = (db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'teacher' AND status = 'pending'").get() as { c: number }).c;
    const activeClasses = (db.prepare('SELECT COUNT(*) AS c FROM classes WHERE is_active = 1').get() as { c: number }).c;
    const activeSubjects = (db.prepare('SELECT COUNT(*) AS c FROM subjects WHERE is_active = 1').get() as { c: number }).c;
    const pendingSubmissions = (db.prepare("SELECT COUNT(*) AS c FROM student_results WHERE status = 'submitted'").get() as { c: number }).c;
    const approvedResults = (db.prepare("SELECT COUNT(*) AS c FROM student_results WHERE status = 'approved'").get() as { c: number }).c;
    const publishedResults = (db.prepare("SELECT COUNT(*) AS c FROM student_results WHERE status = 'published'").get() as { c: number }).c;
    const currentSession = db.prepare('SELECT * FROM academic_sessions WHERE is_current = 1 LIMIT 1').get();
    const currentTerm = db.prepare('SELECT * FROM academic_terms WHERE is_current = 1 LIMIT 1').get();
    const recentAnnouncements = db
      .prepare('SELECT id, title, category, status, publish_date FROM announcements ORDER BY created_at DESC LIMIT 5')
      .all();
    const recentLogs = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 8').all();
    const newEnquiries = (db.prepare("SELECT COUNT(*) AS c FROM admission_enquiries WHERE status = 'new'").get() as { c: number }).c;

    return {
      metrics: {
        totalStudents,
        totalTeachers,
        pendingTeachers,
        activeClasses,
        activeSubjects,
        pendingSubmissions,
        approvedResults,
        publishedResults,
        newEnquiries,
      },
      currentSession: currentSession || null,
      currentTerm: currentTerm || null,
      recentAnnouncements,
      recentLogs,
    };
  }

  async listUsers(filter: { role: string; status: string; q: string }): Promise<Array<Record<string, unknown>>> {
    ensureSqlite();
    let sql = 'SELECT id, email, reg_number, full_name, phone, role, status, created_at FROM users WHERE 1=1';
    const args: string[] = [];
    if (filter.role) {
      sql += ' AND role = ?';
      args.push(filter.role);
    }
    if (filter.status) {
      sql += ' AND status = ?';
      args.push(filter.status);
    }
    if (filter.q) {
      sql += ' AND (LOWER(full_name) LIKE LOWER(?) OR LOWER(email) LIKE LOWER(?) OR UPPER(reg_number) LIKE UPPER(?))';
      args.push(`%${filter.q}%`, `%${filter.q}%`, `%${filter.q}%`);
    }
    sql += ' ORDER BY created_at DESC LIMIT 200';
    return db.prepare(sql).all(...args) as Array<Record<string, unknown>>;
  }

  async createStaffUser(
    actor: AuthUser,
    payload: { full_name?: string; email?: string; phone?: string; role?: string; password?: string }
  ): Promise<{ id: string }> {
    ensureSqlite();
    if (actor.status !== 'active' || (actor.role !== 'super_admin' && actor.role !== 'admin')) {
      throw new HttpError(403, 'Only active administrators can create staff accounts.');
    }
    const cleanRole = typeof payload.role === 'string' ? payload.role.trim().toLowerCase() : '';
    if ((cleanRole === 'admin' || cleanRole === 'super_admin') && actor.role !== 'super_admin') {
      throw new HttpError(403, 'Only a Super Administrator can create Administrator accounts.');
    }

    const cleanName = typeof payload.full_name === 'string' ? payload.full_name.trim() : '';
    const cleanEmail = normalizeEmail(payload.email);
    const cleanPhone = typeof payload.phone === 'string' ? payload.phone.trim() : '';
    const allowedRoles = ['super_admin', 'admin', 'principal', 'teacher', 'parent'];

    if (
      cleanName.length < 3 ||
      !isValidEmailAddress(cleanEmail) ||
      !cleanRole ||
      !allowedRoles.includes(cleanRole) ||
      typeof payload.password !== 'string' ||
      payload.password.length < 8
    ) {
      throw new HttpError(400, 'Valid name, email address, role, and password (min 8 chars) are required.');
    }

    const { hash, salt } = hashPassword(payload.password);
    const id = crypto.randomUUID();

    db.exec('BEGIN IMMEDIATE');
    try {
      const actorRow = db.prepare('SELECT id, full_name, role, status FROM users WHERE id = ?').get(actor.id) as
        | { id: string; full_name: string; role: string; status: string }
        | undefined;
      if (!actorRow || actorRow.status !== 'active' || (actorRow.role !== 'super_admin' && actorRow.role !== 'admin')) {
        throw new HttpError(403, 'Only active administrators can create staff accounts.');
      }
      if ((cleanRole === 'admin' || cleanRole === 'super_admin') && actorRow.role !== 'super_admin') {
        throw new HttpError(403, 'Only a Super Administrator can create Administrator accounts.');
      }

      const existing = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(cleanEmail);
      if (existing) {
        throw new HttpError(409, 'Email already registered.');
      }

      db.prepare(
        `INSERT INTO users (id, email, full_name, phone, role, status, password_hash, password_salt)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`
      ).run(id, cleanEmail, cleanName, cleanPhone || null, cleanRole, hash, salt);

      recordAuditLog({
        actorUserId: actorRow.id,
        actorName: actorRow.full_name,
        actorRole: actorRow.role,
        action: 'CREATE_STAFF_USER',
        entityType: 'user',
        entityId: id,
        details: `Created ${cleanRole}: ${cleanName}`,
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return { id };
  }

  async updateUserStatus(actor: AuthUser, targetId: string, status: string): Promise<void> {
    ensureSqlite();
    if (actor.status !== 'active' || (actor.role !== 'super_admin' && actor.role !== 'admin')) {
      throw new HttpError(403, 'Only active administrators can update account status.');
    }
    const cleanStatus = typeof status === 'string' ? status.trim().toLowerCase() : '';
    if (!['active', 'pending', 'suspended'].includes(cleanStatus)) {
      throw new HttpError(400, 'Invalid status.');
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const actorRow = db.prepare('SELECT id, full_name, role, status FROM users WHERE id = ?').get(actor.id) as
        | { id: string; full_name: string; role: string; status: string }
        | undefined;
      if (!actorRow || actorRow.status !== 'active' || (actorRow.role !== 'super_admin' && actorRow.role !== 'admin')) {
        throw new HttpError(403, 'Only active administrators can update account status.');
      }

      const target = db.prepare('SELECT id, full_name, role, status FROM users WHERE id = ?').get(targetId) as
        | { id: string; full_name: string; role: string; status: string }
        | undefined;
      if (!target) {
        throw new HttpError(404, 'User not found.');
      }

      if ((target.role === 'super_admin' || target.role === 'admin') && actorRow.role !== 'super_admin') {
        throw new HttpError(403, 'Only a Super Administrator can modify Administrator or Super Administrator accounts.');
      }
      if (target.id === actor.id && cleanStatus !== 'active') {
        throw new HttpError(400, 'You cannot suspend your own active administrator account.');
      }

      if (target.role === 'super_admin' && target.status === 'active' && cleanStatus !== 'active') {
        const other = db
          .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'super_admin' AND status = 'active' AND id != ?")
          .get(target.id) as { cnt: number };
        if (other.cnt < 1) {
          throw new HttpError(
            400,
            'Action denied: Al-Ameen Comprehensive High School must retain at least one active Super Administrator.'
          );
        }
      }

      db.prepare("UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?").run(cleanStatus, target.id);
      if (cleanStatus === 'active' && target.role === 'teacher' && target.status !== 'active') {
        db.prepare('INSERT INTO notifications (id, user_id, title, message) VALUES (?, ?, ?, ?)').run(
          crypto.randomUUID(),
          target.id,
          'Teacher Account Approved',
          'Your Al-Ameen Comprehensive High School teacher portal account has been approved.'
        );
      }

      recordAuditLog({
        actorUserId: actorRow.id,
        actorName: actorRow.full_name,
        actorRole: actorRow.role,
        action: 'UPDATE_USER_STATUS',
        entityType: 'user',
        entityId: target.id,
        details: `${target.full_name} set to ${cleanStatus}`,
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  async updateUserRole(actor: AuthUser, targetId: string, role: string): Promise<void> {
    ensureSqlite();
    if (actor.status !== 'active' || (actor.role !== 'super_admin' && actor.role !== 'admin')) {
      throw new HttpError(403, 'Only active administrators can update account roles.');
    }
    const cleanRole = typeof role === 'string' ? role.trim().toLowerCase() : '';
    if ((cleanRole === 'admin' || cleanRole === 'super_admin') && actor.role !== 'super_admin') {
      throw new HttpError(403, 'Only a Super Administrator can assign or modify Administrator roles.');
    }
    if (!['super_admin', 'admin', 'principal', 'teacher', 'parent'].includes(cleanRole)) {
      throw new HttpError(400, 'Role must be super_admin, admin, principal, teacher, or parent.');
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const actorRow = db.prepare('SELECT id, full_name, role, status FROM users WHERE id = ?').get(actor.id) as
        | { id: string; full_name: string; role: string; status: string }
        | undefined;
      if (!actorRow || actorRow.status !== 'active' || (actorRow.role !== 'super_admin' && actorRow.role !== 'admin')) {
        throw new HttpError(403, 'Only active administrators can update account roles.');
      }

      const target = db.prepare('SELECT id, full_name, role, status FROM users WHERE id = ?').get(targetId) as
        | { id: string; full_name: string; role: string; status: string }
        | undefined;
      if (!target) {
        throw new HttpError(404, 'User not found.');
      }

      if (target.id === actor.id) {
        throw new HttpError(400, 'You cannot change your own active account role.');
      }
      if (
        (target.role === 'super_admin' || target.role === 'admin' || cleanRole === 'admin' || cleanRole === 'super_admin') &&
        actorRow.role !== 'super_admin'
      ) {
        throw new HttpError(403, 'Only a Super Administrator can assign or modify Administrator roles.');
      }
      if (target.role === 'student') {
        throw new HttpError(400, 'Student accounts cannot be reassigned to staff/parent roles.');
      }
      if (cleanRole === 'super_admin' && target.role !== 'super_admin' && target.status !== 'active') {
        throw new HttpError(400, 'Only active accounts can be promoted to Super Administrator.');
      }

      if (target.role === 'super_admin' && target.status === 'active' && cleanRole !== 'super_admin') {
        const other = db
          .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'super_admin' AND status = 'active' AND id != ?")
          .get(target.id) as { cnt: number };
        if (other.cnt < 1) {
          throw new HttpError(
            400,
            'Action denied: Al-Ameen Comprehensive High School must retain at least one active Super Administrator.'
          );
        }
      }

      db.prepare("UPDATE users SET role = ?, updated_at = datetime('now') WHERE id = ?").run(cleanRole, target.id);

      recordAuditLog({
        actorUserId: actorRow.id,
        actorName: actorRow.full_name,
        actorRole: actorRow.role,
        action: 'UPDATE_USER_ROLE',
        entityType: 'user',
        entityId: target.id,
        details: `${target.full_name} role changed from ${target.role} to ${cleanRole}`,
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  async listParentLinks(): Promise<Array<Record<string, unknown>>> {
    ensureSqlite();
    return db
      .prepare(
        `SELECT pl.id, pl.parent_user_id, pl.student_id, pl.relationship,
                u.full_name AS parent_name, u.email AS parent_email, u.phone AS parent_phone,
                sp.full_name AS student_name, sp.reg_number AS student_reg_number
         FROM parent_links pl
         JOIN users u ON u.id = pl.parent_user_id
         JOIN student_profiles sp ON sp.id = pl.student_id
         ORDER BY u.full_name ASC, sp.full_name ASC`
      )
      .all() as Array<Record<string, unknown>>;
  }

  async createParentLink(
    actor: AuthUser,
    payload: { parent_user_id?: string; student_id?: string; relationship?: string }
  ): Promise<{ id: string }> {
    ensureSqlite();
    const parentUserId = typeof payload.parent_user_id === 'string' ? payload.parent_user_id.trim() : '';
    const studentId = typeof payload.student_id === 'string' ? payload.student_id.trim() : '';
    const relationship = typeof payload.relationship === 'string' && payload.relationship.trim()
      ? payload.relationship.trim().slice(0, 40)
      : 'Guardian';

    if (!parentUserId || !studentId) {
      throw new HttpError(400, 'Parent user and student are required.');
    }
    const parentUser = db.prepare('SELECT id, full_name, role FROM users WHERE id = ?').get(parentUserId) as
      | { id: string; full_name: string; role: string }
      | undefined;
    if (!parentUser || parentUser.role !== 'parent') {
      throw new HttpError(400, 'Selected user must have the Parent / Guardian role.');
    }
    const student = db.prepare('SELECT id, full_name, reg_number FROM student_profiles WHERE id = ?').get(studentId) as
      | { id: string; full_name: string; reg_number: string }
      | undefined;
    if (!student) {
      throw new HttpError(404, 'Student not found.');
    }
    const dup = db
      .prepare('SELECT id FROM parent_links WHERE parent_user_id = ? AND student_id = ?')
      .get(parentUserId, studentId);
    if (dup) {
      throw new HttpError(409, 'This parent/guardian is already linked to that student.');
    }

    const id = crypto.randomUUID();
    db.prepare('INSERT INTO parent_links (id, parent_user_id, student_id, relationship) VALUES (?, ?, ?, ?)').run(
      id,
      parentUserId,
      studentId,
      relationship
    );
    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'CREATE_PARENT_LINK',
      entityType: 'parent_link',
      entityId: id,
      details: `Linked parent ${parentUser.full_name} to ${student.full_name} (${student.reg_number})`,
    });
    return { id };
  }

  async deleteParentLink(actor: AuthUser, id: string): Promise<void> {
    ensureSqlite();
    db.prepare('DELETE FROM parent_links WHERE id = ?').run(id);
    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'DELETE_PARENT_LINK',
      entityType: 'parent_link',
      entityId: id,
    });
  }

  async listTeacherAssignments(actor: AuthUser): Promise<Array<Record<string, unknown>>> {
    ensureSqlite();
    if (actor.role === 'teacher') {
      return db
        .prepare(
          `SELECT ta.*, u.full_name AS teacher_name, c.name AS class_name, sub.name AS subject_name, sub.code AS subject_code, d.name AS department_name
           FROM teacher_assignments ta
           JOIN users u ON u.id = ta.teacher_user_id
           JOIN classes c ON c.id = ta.class_id
           LEFT JOIN subjects sub ON sub.id = ta.subject_id
           LEFT JOIN departments d ON d.id = ta.department_id
           WHERE ta.teacher_user_id = ?
           ORDER BY c.sort_order ASC`
        )
        .all(actor.id) as Array<Record<string, unknown>>;
    }
    return db
      .prepare(
        `SELECT ta.*, u.full_name AS teacher_name, u.email AS teacher_email, c.name AS class_name, sub.name AS subject_name, sub.code AS subject_code, d.name AS department_name
         FROM teacher_assignments ta
         JOIN users u ON u.id = ta.teacher_user_id
         JOIN classes c ON c.id = ta.class_id
         LEFT JOIN subjects sub ON sub.id = ta.subject_id
         LEFT JOIN departments d ON d.id = ta.department_id
         ORDER BY u.full_name ASC, c.sort_order ASC`
      )
      .all() as Array<Record<string, unknown>>;
  }

  async createTeacherAssignment(
    actor: AuthUser,
    payload: {
      teacher_user_id?: string;
      class_id?: string;
      subject_id?: string | null;
      department_id?: string | null;
      is_class_teacher?: boolean;
    }
  ): Promise<{ id: string }> {
    ensureSqlite();
    if (!payload.teacher_user_id || !payload.class_id) {
      throw new HttpError(400, 'Teacher and class are required.');
    }
    const id = crypto.randomUUID();
    db.prepare(
      'INSERT INTO teacher_assignments (id, teacher_user_id, class_id, subject_id, department_id, is_class_teacher) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      id,
      payload.teacher_user_id,
      payload.class_id,
      payload.subject_id || null,
      payload.department_id || null,
      payload.is_class_teacher ? 1 : 0
    );

    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'ASSIGN_TEACHER',
      entityType: 'teacher_assignment',
      entityId: id,
      details: `Assigned class ${payload.class_id}${payload.subject_id ? ` / subject ${payload.subject_id}` : ''}`,
    });

    return { id };
  }

  async deleteTeacherAssignment(actor: AuthUser, id: string): Promise<void> {
    ensureSqlite();
    db.prepare('DELETE FROM teacher_assignments WHERE id = ?').run(id);
    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'REMOVE_TEACHER_ASSIGNMENT',
      entityType: 'teacher_assignment',
      entityId: id,
    });
  }

  async createSession(
    actor: AuthUser,
    payload: { name?: string; start_date?: string | null; end_date?: string | null; set_current?: boolean }
  ): Promise<{ id: string }> {
    ensureSqlite();
    const cleanName = typeof payload.name === 'string' ? payload.name.trim() : '';
    if (!cleanName) {
      throw new HttpError(400, 'Session name is required (e.g. 2026/2027).');
    }
    const startDate = payload.start_date && String(payload.start_date).trim() ? String(payload.start_date).trim() : null;
    const endDate = payload.end_date && String(payload.end_date).trim() ? String(payload.end_date).trim() : null;
    if ((startDate && !isValidIsoDate(startDate)) || (endDate && !isValidIsoDate(endDate))) {
      throw new HttpError(400, 'Session dates must follow YYYY-MM-DD format when provided.');
    }
    if (startDate && endDate && endDate < startDate) {
      throw new HttpError(400, 'Session end date cannot precede start date.');
    }
    const existing = db.prepare('SELECT id FROM academic_sessions WHERE LOWER(name) = LOWER(?)').get(cleanName);
    if (existing) {
      throw new HttpError(409, 'An academic session with that name already exists.');
    }

    const sessId = crypto.randomUUID();
    db.exec('BEGIN');
    try {
      if (payload.set_current) {
        db.prepare('UPDATE academic_sessions SET is_current = 0').run();
      }
      db.prepare(
        'INSERT INTO academic_sessions (id, name, start_date, end_date, is_current, is_active, is_closed) VALUES (?, ?, ?, ?, ?, 1, 0)'
      ).run(sessId, cleanName, startDate, endDate, payload.set_current ? 1 : 0);

      const insertTerm = db.prepare(
        'INSERT INTO academic_terms (id, session_id, name, start_date, end_date, is_current, is_closed) VALUES (?, ?, ?, ?, ?, ?, 0)'
      );
      ['First Term', 'Second Term', 'Third Term'].forEach((tn) => {
        insertTerm.run(crypto.randomUUID(), sessId, tn, null, null, 0);
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'CREATE_SESSION',
      entityType: 'academic_session',
      entityId: sessId,
      details: cleanName,
    });
    return { id: sessId };
  }

  async updateSession(
    actor: AuthUser,
    id: string,
    payload: { is_current?: boolean; is_active?: boolean; is_closed?: boolean }
  ): Promise<void> {
    ensureSqlite();
    db.exec('BEGIN');
    try {
      if (payload.is_current === true) {
        db.prepare('UPDATE academic_sessions SET is_current = 0').run();
        db.prepare('UPDATE academic_sessions SET is_current = 1, is_active = 1 WHERE id = ?').run(id);
      }
      if (typeof payload.is_active === 'boolean') {
        db.prepare('UPDATE academic_sessions SET is_active = ? WHERE id = ?').run(payload.is_active ? 1 : 0, id);
      }
      if (typeof payload.is_closed === 'boolean') {
        db.prepare('UPDATE academic_sessions SET is_closed = ? WHERE id = ?').run(payload.is_closed ? 1 : 0, id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_SESSION',
      entityType: 'academic_session',
      entityId: id,
    });
  }

  async updateTerm(
    actor: AuthUser,
    id: string,
    payload: { start_date?: string | null; end_date?: string | null; is_current?: boolean; is_closed?: boolean }
  ): Promise<void> {
    ensureSqlite();
    const term = db.prepare('SELECT * FROM academic_terms WHERE id = ?').get(id) as
      | { id: string; session_id: string; name: string; start_date: string | null; end_date: string | null }
      | undefined;
    if (!term) {
      throw new HttpError(404, 'Term not found.');
    }

    const nextStart =
      payload.start_date === undefined
        ? term.start_date
        : payload.start_date && String(payload.start_date).trim()
        ? String(payload.start_date).trim()
        : null;
    const nextEnd =
      payload.end_date === undefined
        ? term.end_date
        : payload.end_date && String(payload.end_date).trim()
        ? String(payload.end_date).trim()
        : null;

    if ((nextStart && !isValidIsoDate(nextStart)) || (nextEnd && !isValidIsoDate(nextEnd))) {
      throw new HttpError(400, 'Term dates must follow YYYY-MM-DD format.');
    }
    if (nextStart && nextEnd && nextEnd < nextStart) {
      throw new HttpError(400, 'Term end date cannot precede start date.');
    }

    db.exec('BEGIN');
    try {
      if (payload.is_current === true) {
        db.prepare('UPDATE academic_terms SET is_current = 0').run();
        db.prepare('UPDATE academic_terms SET is_current = 1 WHERE id = ?').run(term.id);
        db.prepare('UPDATE academic_sessions SET is_current = 0').run();
        db.prepare('UPDATE academic_sessions SET is_current = 1, is_active = 1 WHERE id = ?').run(term.session_id);
      } else if (payload.is_current === false) {
        db.prepare('UPDATE academic_terms SET is_current = 0 WHERE id = ?').run(term.id);
      }
      if (payload.start_date !== undefined || payload.end_date !== undefined) {
        db.prepare('UPDATE academic_terms SET start_date = ?, end_date = ? WHERE id = ?').run(
          nextStart,
          nextEnd,
          term.id
        );
      }
      if (typeof payload.is_closed === 'boolean') {
        db.prepare('UPDATE academic_terms SET is_closed = ? WHERE id = ?').run(payload.is_closed ? 1 : 0, term.id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_TERM',
      entityType: 'academic_term',
      entityId: term.id,
      details: term.name,
    });
  }

  async createSubject(actor: AuthUser, payload: { code?: string; name?: string }): Promise<{ id: string }> {
    ensureSqlite();
    const { code: cleanCode, name: cleanName } = validateSubjectInput(payload.code, payload.name);
    const dup = db
      .prepare('SELECT id FROM subjects WHERE UPPER(code) = ? OR LOWER(name) = LOWER(?)')
      .get(cleanCode, cleanName);
    if (dup) {
      throw new HttpError(409, 'Subject code or name already exists.');
    }
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO subjects (id, code, name, is_active) VALUES (?, ?, ?, 1)').run(id, cleanCode, cleanName);
    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'CREATE_SUBJECT',
      entityType: 'subject',
      entityId: id,
      details: `${cleanCode} - ${cleanName}`,
    });
    return { id };
  }

  async updateSubject(
    _actor: AuthUser,
    id: string,
    payload: { name?: string; code?: string; is_active?: boolean }
  ): Promise<void> {
    ensureSqlite();
    const existing = db.prepare('SELECT * FROM subjects WHERE id = ?').get(id) as
      | { id: string; code: string; name: string; is_active: number }
      | undefined;
    if (!existing) {
      throw new HttpError(404, 'Subject not found.');
    }
    const nextCodeRaw = payload.code !== undefined ? payload.code : existing.code;
    const nextNameRaw = payload.name !== undefined ? payload.name : existing.name;
    const validated = validateSubjectInput(nextCodeRaw, nextNameRaw);

    const dup = db
      .prepare('SELECT id FROM subjects WHERE id != ? AND (UPPER(code) = ? OR LOWER(name) = LOWER(?))')
      .get(existing.id, validated.code, validated.name);
    if (dup) {
      throw new HttpError(409, 'Another subject already uses that code or name.');
    }

    db.prepare('UPDATE subjects SET code = ?, name = ?, is_active = ? WHERE id = ?').run(
      validated.code,
      validated.name,
      typeof payload.is_active === 'boolean' ? (payload.is_active ? 1 : 0) : existing.is_active,
      existing.id
    );
  }

  async toggleClassSubject(
    _actor: AuthUser,
    payload: { class_id?: string; department_id?: string | null; subject_id?: string; assigned?: boolean }
  ): Promise<void> {
    ensureSqlite();
    if (!payload.class_id || !payload.subject_id) {
      throw new HttpError(400, 'Class and subject are required.');
    }
    if (payload.assigned) {
      const existing = payload.department_id
        ? db
            .prepare('SELECT id FROM class_subjects WHERE class_id = ? AND department_id = ? AND subject_id = ?')
            .get(payload.class_id, payload.department_id, payload.subject_id)
        : db
            .prepare('SELECT id FROM class_subjects WHERE class_id = ? AND department_id IS NULL AND subject_id = ?')
            .get(payload.class_id, payload.subject_id);
      if (!existing) {
        db.prepare('INSERT INTO class_subjects (id, class_id, department_id, subject_id) VALUES (?, ?, ?, ?)').run(
          crypto.randomUUID(),
          payload.class_id,
          payload.department_id || null,
          payload.subject_id
        );
      }
    } else if (payload.department_id) {
      db.prepare('DELETE FROM class_subjects WHERE class_id = ? AND department_id = ? AND subject_id = ?').run(
        payload.class_id,
        payload.department_id,
        payload.subject_id
      );
    } else {
      db.prepare('DELETE FROM class_subjects WHERE class_id = ? AND department_id IS NULL AND subject_id = ?').run(
        payload.class_id,
        payload.subject_id
      );
    }
  }

  async listStudents(
    actor: AuthUser,
    filter: { sessionId: string; classId: string; q: string }
  ): Promise<Array<Record<string, unknown>>> {
    ensureSqlite();
    let sql = `
      SELECT sp.id AS student_id, sp.reg_number, sp.full_name, sp.gender, sp.date_of_birth,
             sp.parent_name, sp.parent_phone, sp.parent_email, sp.admission_date, sp.photo_url,
             se.id AS enrollment_id, se.session_id, s.name AS session_name,
             se.class_id, c.name AS class_name, se.department_id, d.name AS department_name, se.status AS enrollment_status
      FROM student_profiles sp
      JOIN student_enrollments se ON se.student_id = sp.id
      JOIN academic_sessions s ON s.id = se.session_id
      JOIN classes c ON c.id = se.class_id
      LEFT JOIN departments d ON d.id = se.department_id
      WHERE 1=1
    `;
    const args: string[] = [];

    if (filter.sessionId) {
      sql += ' AND se.session_id = ?';
      args.push(filter.sessionId);
    }
    if (filter.classId) {
      sql += ' AND se.class_id = ?';
      args.push(filter.classId);
    }
    if (actor.role === 'teacher') {
      sql += ' AND se.class_id IN (SELECT DISTINCT class_id FROM teacher_assignments WHERE teacher_user_id = ?)';
      args.push(actor.id);
    }
    if (filter.q) {
      sql += ' AND (LOWER(sp.full_name) LIKE LOWER(?) OR UPPER(sp.reg_number) LIKE UPPER(?))';
      args.push(`%${filter.q}%`, `%${filter.q}%`);
    }

    sql += ' ORDER BY c.sort_order ASC, sp.full_name ASC LIMIT 300';
    const rows = db.prepare(sql).all(...args) as Array<Record<string, unknown>>;

    const getSubs = db.prepare(
      `SELECT ss.subject_id, sub.name, sub.code
       FROM student_subjects ss
       JOIN subjects sub ON sub.id = ss.subject_id
       WHERE ss.enrollment_id = ?
       ORDER BY sub.name ASC`
    );
    return rows.map((r) => ({
      ...r,
      subjects: getSubs.all(String(r.enrollment_id)),
    }));
  }

  async createStudent(actor: AuthUser, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    ensureSqlite();
    if (actor.status !== 'active' || !['super_admin', 'admin', 'teacher'].includes(actor.role)) {
      throw new HttpError(403, 'Only authorized staff members can register students.');
    }

    const {
      full_name,
      gender,
      date_of_birth,
      parent_name,
      parent_phone,
      parent_email,
      reg_number,
      admission_date,
      session_id,
      class_id,
      department_id,
      subject_ids,
      photo_url,
      initial_password,
    } = payload;

    const classIdStr = typeof class_id === 'string' ? class_id.trim() : '';
    const sessionIdStr = typeof session_id === 'string' ? session_id.trim() : '';

    if (actor.role === 'teacher' && !isTeacherAssigned(actor.id, classIdStr)) {
      throw new HttpError(403, 'Teachers can only register students into their assigned classes.');
    }

    const cleanName = typeof full_name === 'string' ? full_name.trim() : '';
    const cleanParent = typeof parent_name === 'string' ? parent_name.trim() : '';
    const cleanPhone = typeof parent_phone === 'string' ? parent_phone.trim() : '';
    const genderStr = typeof gender === 'string' ? gender.trim() : '';
    if (!cleanName || !['Male', 'Female'].includes(genderStr) || !cleanParent || !cleanPhone || !sessionIdStr || !classIdStr) {
      throw new HttpError(400, 'Full name, gender, parent contact, session, and class are required.');
    }

    const deptIdStr = typeof department_id === 'string' && department_id.trim() ? department_id.trim() : null;
    const cleanPhotoUrl = typeof photo_url === 'string' ? photo_url.trim() : '';
    if (cleanPhotoUrl && !/^\/api\/portal\/student-photo\/[a-f0-9-]+\.(jpg|png|webp)$/i.test(cleanPhotoUrl)) {
      throw new HttpError(400, 'Invalid student photo URL.');
    }

    const explicitReg = typeof reg_number === 'string' ? reg_number.trim().toUpperCase() : '';
    if (explicitReg && !/^[A-Z0-9/_-]{3,32}$/.test(explicitReg)) {
      throw new HttpError(400, 'Registration number must be 3–32 characters using letters, numbers, /, _, or -.');
    }

    const rawPass = typeof initial_password === 'string' && initial_password.length >= 6 ? initial_password : '';
    if (!rawPass) {
      throw new HttpError(400, 'Please assign an initial student portal password (minimum 6 characters).');
    }

    const validSubjectIds = Array.isArray(subject_ids)
      ? Array.from(new Set(subject_ids.filter((sid): sid is string => typeof sid === 'string' && sid.trim().length > 0).map((sid) => sid.trim())))
      : [];

    const { hash, salt } = hashPassword(rawPass);
    const userId = crypto.randomUUID();
    const studentId = crypto.randomUUID();
    const enrollmentId = crypto.randomUUID();
    const admDate = typeof admission_date === 'string' && admission_date.trim() ? admission_date.trim() : new Date().toISOString().slice(0, 10);
    let finalReg = explicitReg;

    db.exec('BEGIN IMMEDIATE');
    try {
      const actorRow = db.prepare('SELECT id, full_name, role, status FROM users WHERE id = ?').get(actor.id) as
        | { id: string; full_name: string; role: string; status: string }
        | undefined;
      if (!actorRow || actorRow.status !== 'active' || !['super_admin', 'admin', 'teacher'].includes(actorRow.role)) {
        throw new HttpError(403, 'Only authorized staff members can register students.');
      }
      if (actorRow.role === 'teacher' && !isTeacherAssigned(actorRow.id, classIdStr)) {
        throw new HttpError(403, 'Teachers can only register students into their assigned classes.');
      }

      const sess = db.prepare('SELECT id FROM academic_sessions WHERE id = ?').get(sessionIdStr);
      if (!sess) {
        throw new HttpError(400, 'Invalid academic session selected.');
      }
      const cls = db.prepare('SELECT level FROM classes WHERE id = ?').get(classIdStr) as { level: string } | undefined;
      if (!cls) {
        throw new HttpError(400, 'Invalid class selected.');
      }
      if (cls.level === 'Senior' && !deptIdStr) {
        throw new HttpError(400, 'Senior Secondary students must be assigned to a department (Science, Commercial, or Arts).');
      }
      if (deptIdStr && !db.prepare('SELECT id FROM departments WHERE id = ?').get(deptIdStr)) {
        throw new HttpError(400, 'Invalid department selected.');
      }

      if (validSubjectIds.length > 0) {
        const checkSub = db.prepare('SELECT 1 FROM subjects WHERE id = ?');
        for (const sid of validSubjectIds) {
          if (!checkSub.get(sid)) {
            throw new HttpError(400, 'One or more selected subjects do not exist.');
          }
        }
      }

      if (!finalReg) {
        const year = new Date().getUTCFullYear();
        const pattern = new RegExp(`^ACHS/${year}/(\\d+)$`, 'i');
        let maxSeq = 0;
        const spRegs = db.prepare('SELECT reg_number FROM student_profiles').all() as Array<{ reg_number: string }>;
        const userRegs = db
          .prepare('SELECT reg_number FROM users WHERE reg_number IS NOT NULL')
          .all() as Array<{ reg_number: string }>;
        for (const r of [...spRegs, ...userRegs]) {
          const m = pattern.exec(String(r.reg_number || '').trim());
          if (m) {
            const n = Number.parseInt(m[1], 10);
            if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
          }
        }
        let seq = maxSeq + 1;
        finalReg = `ACHS/${year}/${String(seq).padStart(4, '0')}`;
        while (
          db.prepare('SELECT 1 FROM student_profiles WHERE UPPER(reg_number) = ?').get(finalReg) ||
          db.prepare('SELECT 1 FROM users WHERE UPPER(reg_number) = ?').get(finalReg)
        ) {
          seq += 1;
          finalReg = `ACHS/${year}/${String(seq).padStart(4, '0')}`;
        }
      } else {
        const dupReg = db.prepare('SELECT 1 FROM student_profiles WHERE UPPER(reg_number) = ?').get(finalReg);
        const dupUser = db.prepare('SELECT 1 FROM users WHERE UPPER(reg_number) = ?').get(finalReg);
        if (dupReg || dupUser) {
          throw new HttpError(409, `Registration number ${finalReg} already exists.`);
        }
      }

      db.prepare(
        `INSERT INTO users (id, reg_number, full_name, phone, role, status, password_hash, password_salt, must_change_password)
         VALUES (?, ?, ?, ?, 'student', 'active', ?, ?, 1)`
      ).run(userId, finalReg, cleanName, cleanPhone, hash, salt);

      db.prepare(
        `INSERT INTO student_profiles (id, user_id, reg_number, full_name, gender, date_of_birth, parent_name, parent_phone, parent_email, admission_date, photo_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        studentId,
        userId,
        finalReg,
        cleanName,
        genderStr,
        typeof date_of_birth === 'string' && date_of_birth ? date_of_birth : null,
        cleanParent,
        cleanPhone,
        typeof parent_email === 'string' && parent_email ? parent_email : null,
        admDate,
        cleanPhotoUrl || null
      );

      db.prepare(
        `INSERT INTO student_enrollments (id, student_id, session_id, class_id, department_id, status)
         VALUES (?, ?, ?, ?, ?, 'active')`
      ).run(enrollmentId, studentId, sessionIdStr, classIdStr, cls.level === 'Senior' ? deptIdStr : null);

      if (validSubjectIds.length > 0) {
        const insSub = db.prepare('INSERT OR IGNORE INTO student_subjects (id, enrollment_id, subject_id) VALUES (?, ?, ?)');
        for (const sid of validSubjectIds) {
          insSub.run(crypto.randomUUID(), enrollmentId, sid);
        }
      }

      recordAuditLog({
        actorUserId: actorRow.id,
        actorName: actorRow.full_name,
        actorRole: actorRow.role,
        action: 'REGISTER_STUDENT',
        entityType: 'student',
        entityId: studentId,
        details: `${cleanName} (${finalReg})`,
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return { student_id: studentId, enrollment_id: enrollmentId, reg_number: finalReg };
  }

  async promoteStudent(actor: AuthUser, studentId: string, payload: Record<string, unknown>): Promise<{ enrollment_id: string }> {
    ensureSqlite();
    const targetSessionId = typeof payload.target_session_id === 'string' ? payload.target_session_id : '';
    const targetClassId = typeof payload.target_class_id === 'string' ? payload.target_class_id : '';
    const targetDeptId = typeof payload.target_department_id === 'string' && payload.target_department_id ? payload.target_department_id : null;
    const outcome = payload.outcome === 'repeated' ? 'repeated' : 'promoted';
    const subjectIds = payload.subject_ids;

    if (!targetSessionId || !targetClassId) {
      throw new HttpError(400, 'Target session and class are required.');
    }

    const student = db.prepare('SELECT id FROM student_profiles WHERE id = ?').get(studentId);
    if (!student) {
      throw new HttpError(404, 'Student not found.');
    }
    const targetSess = db.prepare('SELECT id FROM academic_sessions WHERE id = ?').get(targetSessionId);
    if (!targetSess) {
      throw new HttpError(400, 'Invalid target session.');
    }
    const targetCls = db.prepare('SELECT level FROM classes WHERE id = ?').get(targetClassId) as { level: string } | undefined;
    if (!targetCls) {
      throw new HttpError(400, 'Invalid target class.');
    }
    if (targetCls.level === 'Senior' && !targetDeptId) {
      throw new HttpError(400, 'Senior Secondary students must be assigned to a department.');
    }
    if (targetDeptId && !db.prepare('SELECT id FROM departments WHERE id = ?').get(targetDeptId)) {
      throw new HttpError(400, 'Invalid target department.');
    }

    const existingTarget = db
      .prepare('SELECT id FROM student_enrollments WHERE student_id = ? AND session_id = ?')
      .get(studentId, targetSessionId);
    if (existingTarget) {
      throw new HttpError(409, 'This student already has an enrollment in the selected target session.');
    }

    const prev = db
      .prepare(
        `SELECT se.id, se.class_id FROM student_enrollments se
         JOIN academic_sessions s ON s.id = se.session_id
         WHERE se.student_id = ?
         ORDER BY s.is_current DESC, s.start_date DESC, se.created_at DESC
         LIMIT 1`
      )
      .get(studentId) as { id: string; class_id: string } | undefined;

    const newEnrollmentId = crypto.randomUUID();
    const resolvedDeptId = targetCls.level === 'Senior' ? targetDeptId : null;

    db.exec('BEGIN');
    try {
      if (prev) {
        db.prepare('UPDATE student_enrollments SET status = ? WHERE id = ?').run(outcome, prev.id);
      }
      db.prepare(
        `INSERT INTO student_enrollments (id, student_id, session_id, class_id, department_id, status, promoted_from_enrollment_id)
         VALUES (?, ?, ?, ?, ?, 'active', ?)`
      ).run(newEnrollmentId, studentId, targetSessionId, targetClassId, resolvedDeptId, prev?.id || null);

      const insSub = db.prepare('INSERT OR IGNORE INTO student_subjects (id, enrollment_id, subject_id) VALUES (?, ?, ?)');
      if (Array.isArray(subjectIds) && subjectIds.length > 0) {
        for (const sid of subjectIds) {
          if (typeof sid === 'string' && sid) insSub.run(crypto.randomUUID(), newEnrollmentId, sid);
        }
      } else {
        const defaults = resolvedDeptId
          ? db.prepare('SELECT subject_id FROM class_subjects WHERE class_id = ? AND department_id = ?').all(targetClassId, resolvedDeptId)
          : db.prepare('SELECT subject_id FROM class_subjects WHERE class_id = ? AND department_id IS NULL').all(targetClassId);
        for (const d of defaults as Array<{ subject_id: string }>) {
          insSub.run(crypto.randomUUID(), newEnrollmentId, d.subject_id);
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'PROMOTE_STUDENT',
      entityType: 'student_enrollment',
      entityId: newEnrollmentId,
      details: `Outcome: ${outcome} -> class ${targetClassId}`,
    });

    return { enrollment_id: newEnrollmentId };
  }

  async getResultsSheet(
    actor: AuthUser,
    query: { sessionId: string; termId: string; classId: string; subjectId: string }
  ): Promise<Array<Record<string, unknown>>> {
    ensureSqlite();
    if (!query.sessionId || !query.termId || !query.classId || !query.subjectId) {
      throw new HttpError(400, 'Session, term, class, and subject are required.');
    }
    if (actor.role === 'teacher' && !isTeacherAssigned(actor.id, query.classId, query.subjectId)) {
      throw new HttpError(403, 'You are not assigned to enter scores for this class and subject.');
    }

    return db
      .prepare(
        `SELECT se.id AS enrollment_id, sp.id AS student_id, sp.reg_number, sp.full_name,
                d.name AS department_name,
                sr.id AS result_id, COALESCE(sr.ca1, 0) AS ca1, COALESCE(sr.ca2, 0) AS ca2, COALESCE(sr.exam, 0) AS exam,
                COALESCE(sr.total, 0) AS total, COALESCE(sr.grade, '-') AS grade, COALESCE(sr.remark, '') AS remark,
                COALESCE(sr.status, 'draft') AS status, sr.rejection_reason
         FROM student_enrollments se
         JOIN student_profiles sp ON sp.id = se.student_id
         LEFT JOIN departments d ON d.id = se.department_id
         JOIN student_subjects ss ON ss.enrollment_id = se.id AND ss.subject_id = ?
         LEFT JOIN student_results sr ON sr.enrollment_id = se.id AND sr.term_id = ? AND sr.subject_id = ?
         WHERE se.session_id = ? AND se.class_id = ?
         ORDER BY sp.full_name ASC`
      )
      .all(query.subjectId, query.termId, query.subjectId, query.sessionId, query.classId) as Array<Record<string, unknown>>;
  }

  async saveResults(actor: AuthUser, payload: Record<string, unknown>): Promise<{ ok: boolean; count: number; status: string }> {
    ensureSqlite();
    const { session_id, term_id, class_id, subject_id, action, entries } = payload;
    if (!session_id || !term_id || !class_id || !subject_id || !Array.isArray(entries)) {
      throw new HttpError(400, 'Invalid score submission payload.');
    }
    if (actor.role === 'teacher' && !isTeacherAssigned(actor.id, String(class_id), String(subject_id))) {
      throw new HttpError(403, 'Unauthorized class or subject.');
    }

    const term = db.prepare('SELECT id, is_closed FROM academic_terms WHERE id = ?').get(String(term_id)) as
      | { id: string; is_closed: number }
      | undefined;
    if (!term) {
      throw new HttpError(404, 'Selected academic term not found.');
    }
    if (term.is_closed) {
      throw new HttpError(400, 'The selected academic term is closed for result edits.');
    }

    const targetStatus = action === 'submit' ? 'submitted' : 'draft';
    const errors: string[] = [];

    const validEnrStmt = db.prepare(
      `SELECT 1 FROM student_enrollments se
       JOIN student_subjects ss ON ss.enrollment_id = se.id
       WHERE se.id = ? AND se.session_id = ? AND se.class_id = ? AND ss.subject_id = ?
       LIMIT 1`
    );

    for (const item of entries as Array<{ enrollment_id: string; ca1: unknown; ca2: unknown; exam: unknown }>) {
      if (!item.enrollment_id || !validEnrStmt.get(String(item.enrollment_id), String(session_id), String(class_id), String(subject_id))) {
        throw new HttpError(400, `Enrollment ${item.enrollment_id} does not belong to the selected session, class, and subject.`);
      }
      const ca1 = Number(item.ca1);
      const ca2 = Number(item.ca2);
      const exam = Number(item.exam);
      if (
        Number.isNaN(ca1) || ca1 < 0 || ca1 > 15 ||
        Number.isNaN(ca2) || ca2 < 0 || ca2 > 15 ||
        Number.isNaN(exam) || exam < 0 || exam > 70
      ) {
        errors.push(`Invalid score range for enrollment ${item.enrollment_id}: CA1/CA2 must be 0–15, Exam 0–70.`);
      }
    }
    if (errors.length > 0) {
      throw new HttpError(400, errors[0], errors);
    }

    db.exec('BEGIN');
    try {
      for (const item of entries as Array<{ enrollment_id: string; ca1: unknown; ca2: unknown; exam: unknown }>) {
        const existing = db
          .prepare('SELECT id, status FROM student_results WHERE enrollment_id = ? AND term_id = ? AND subject_id = ?')
          .get(item.enrollment_id, String(term_id), String(subject_id)) as { id: string; status: string } | undefined;

        if (existing && (existing.status === 'published' || (actor.role === 'teacher' && existing.status === 'approved'))) {
          continue;
        }

        const ca1 = Number(Number(item.ca1).toFixed(2));
        const ca2 = Number(Number(item.ca2).toFixed(2));
        const exam = Number(Number(item.exam).toFixed(2));
        const total = Number((ca1 + ca2 + exam).toFixed(2));
        const { grade, remark } = computeGradeFromScales(total);

        if (existing) {
          db.prepare(
            `UPDATE student_results
             SET ca1 = ?, ca2 = ?, exam = ?, total = ?, grade = ?, remark = ?, status = ?, entered_by = ?, rejection_reason = NULL, updated_at = datetime('now')
             WHERE id = ?`
          ).run(ca1, ca2, exam, total, grade, remark, targetStatus, actor.id, existing.id);
        } else {
          db.prepare(
            `INSERT INTO student_results (id, enrollment_id, term_id, subject_id, ca1, ca2, exam, total, grade, remark, status, entered_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            crypto.randomUUID(),
            item.enrollment_id,
            String(term_id),
            String(subject_id),
            ca1,
            ca2,
            exam,
            total,
            grade,
            remark,
            targetStatus,
            actor.id
          );
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (targetStatus === 'submitted') {
      db.prepare('INSERT INTO notifications (id, target_role, title, message) VALUES (?, ?, ?, ?)').run(
        crypto.randomUUID(),
        'principal',
        'Results Submitted for Review',
        `${actor.full_name} submitted subject scores for approval.`
      );
      bumpInProcessVersion();
    }

    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: targetStatus === 'submitted' ? 'SUBMIT_RESULTS' : 'SAVE_RESULT_DRAFTS',
      entityType: 'student_results',
      details: `Saved ${entries.length} records for class ${class_id} / subject ${subject_id}`,
    });

    return { ok: true, count: entries.length, status: targetStatus };
  }

  async bulkImportResultsCsv(actor: AuthUser, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    ensureSqlite();
    const { session_id, term_id, class_id, subject_id, csv_text } = payload;
    if (!session_id || !term_id || !class_id || !subject_id || typeof csv_text !== 'string') {
      throw new HttpError(400, 'CSV content and academic selection are required.');
    }
    if (actor.role === 'teacher' && !isTeacherAssigned(actor.id, String(class_id), String(subject_id))) {
      throw new HttpError(403, 'Unauthorized class or subject.');
    }

    const lines = csv_text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const report: Array<{ line: number; reg_number: string; status: 'imported' | 'error'; message: string }> = [];
    let imported = 0;

    db.exec('BEGIN');
    try {
      lines.forEach((line, idx) => {
        if (idx === 0 && line.toLowerCase().includes('reg')) return;
        const parts = line.split(',').map((p) => p.trim());
        if (parts.length < 4) {
          report.push({ line: idx + 1, reg_number: parts[0] || '', status: 'error', message: 'Expected: reg_number,ca1,ca2,exam' });
          return;
        }
        const [reg, ca1Str, ca2Str, examStr] = parts;
        const ca1 = Number(ca1Str);
        const ca2 = Number(ca2Str);
        const exam = Number(examStr);
        if (
          Number.isNaN(ca1) || ca1 < 0 || ca1 > 15 ||
          Number.isNaN(ca2) || ca2 < 0 || ca2 > 15 ||
          Number.isNaN(exam) || exam < 0 || exam > 70
        ) {
          report.push({ line: idx + 1, reg_number: reg, status: 'error', message: 'Scores out of range (CA1<=15, CA2<=15, Exam<=70).' });
          return;
        }

        const enrollment = db
          .prepare(
            `SELECT se.id FROM student_enrollments se
             JOIN student_profiles sp ON sp.id = se.student_id
             JOIN student_subjects ss ON ss.enrollment_id = se.id AND ss.subject_id = ?
             WHERE UPPER(sp.reg_number) = UPPER(?) AND se.session_id = ? AND se.class_id = ?`
          )
          .get(String(subject_id), reg, String(session_id), String(class_id)) as { id: string } | undefined;

        if (!enrollment) {
          report.push({ line: idx + 1, reg_number: reg, status: 'error', message: 'Student not enrolled for this class/subject.' });
          return;
        }

        const existing = db
          .prepare('SELECT id, status FROM student_results WHERE enrollment_id = ? AND term_id = ? AND subject_id = ?')
          .get(enrollment.id, String(term_id), String(subject_id)) as { id: string; status: string } | undefined;

        if (existing && (existing.status === 'published' || (actor.role === 'teacher' && existing.status === 'approved'))) {
          report.push({ line: idx + 1, reg_number: reg, status: 'error', message: `${existing.status} result is locked.` });
          return;
        }

        const total = Number((ca1 + ca2 + exam).toFixed(2));
        const { grade, remark } = computeGradeFromScales(total);
        if (existing) {
          db.prepare(
            `UPDATE student_results SET ca1 = ?, ca2 = ?, exam = ?, total = ?, grade = ?, remark = ?, status = 'draft', entered_by = ?, updated_at = datetime('now') WHERE id = ?`
          ).run(ca1, ca2, exam, total, grade, remark, actor.id, existing.id);
        } else {
          db.prepare(
            `INSERT INTO student_results (id, enrollment_id, term_id, subject_id, ca1, ca2, exam, total, grade, remark, status, entered_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`
          ).run(crypto.randomUUID(), enrollment.id, String(term_id), String(subject_id), ca1, ca2, exam, total, grade, remark, actor.id);
        }
        imported += 1;
        report.push({ line: idx + 1, reg_number: reg, status: 'imported', message: `Total ${total}/100 (${grade})` });
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'CSV_IMPORT_RESULTS',
      entityType: 'student_results',
      details: `Imported ${imported} rows for class ${class_id} / subject ${subject_id}`,
    });

    return { imported, report };
  }

  async getPrincipalSubmissions(termId: string): Promise<Array<Record<string, unknown>>> {
    ensureSqlite();
    let sql = `
      SELECT sr.term_id, t.name AS term_name, s.id AS session_id, s.name AS session_name,
             se.class_id, c.name AS class_name, sr.subject_id, sub.name AS subject_name, sub.code AS subject_code,
             sr.status, COUNT(*) AS student_count, ROUND(AVG(sr.total), 1) AS avg_score,
             MAX(sr.updated_at) AS last_updated, u.full_name AS teacher_name
      FROM student_results sr
      JOIN student_enrollments se ON se.id = sr.enrollment_id
      JOIN academic_terms t ON t.id = sr.term_id
      JOIN academic_sessions s ON s.id = t.session_id
      JOIN classes c ON c.id = se.class_id
      JOIN subjects sub ON sub.id = sr.subject_id
      LEFT JOIN users u ON u.id = sr.entered_by
      WHERE 1=1
    `;
    const args: string[] = [];
    if (termId) {
      sql += ' AND sr.term_id = ?';
      args.push(termId);
    }
    sql += ' GROUP BY sr.term_id, se.class_id, sr.subject_id, sr.status ORDER BY last_updated DESC';
    return db.prepare(sql).all(...args) as Array<Record<string, unknown>>;
  }

  async reviewResults(actor: AuthUser, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    ensureSqlite();
    const { term_id, class_id, subject_id, decision, rejection_reason } = payload;
    if (!term_id || !class_id || !subject_id || !['approve', 'reject', 'publish'].includes(String(decision))) {
      throw new HttpError(400, 'Term, class, subject, and valid decision are required.');
    }
    if (decision === 'reject' && (!rejection_reason || !String(rejection_reason).trim())) {
      throw new HttpError(400, 'Please provide a reason when rejecting submitted results.');
    }

    const newStatus = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'published';
    const allowedSource = decision === 'publish' ? "('approved', 'submitted')" : "('submitted', 'rejected')";

    const affected = db
      .prepare(
        `SELECT sr.id, sr.entered_by, sp.user_id AS student_user_id
         FROM student_results sr
         JOIN student_enrollments se ON se.id = sr.enrollment_id
         JOIN student_profiles sp ON sp.id = se.student_id
         WHERE sr.term_id = ? AND se.class_id = ? AND sr.subject_id = ? AND sr.status IN ${allowedSource}`
      )
      .all(String(term_id), String(class_id), String(subject_id)) as Array<{
      id: string;
      entered_by: string;
      student_user_id: string;
    }>;

    if (affected.length === 0) {
      throw new HttpError(400, 'No matching result records found in an eligible state for this action.');
    }

    db.exec('BEGIN');
    try {
      const upd = db.prepare(
        `UPDATE student_results
         SET status = ?,
             approved_by = CASE WHEN ? IN ('approved', 'published') THEN ? ELSE approved_by END,
             published_by = CASE WHEN ? = 'published' THEN ? ELSE published_by END,
             rejection_reason = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      );
      for (const row of affected) {
        upd.run(
          newStatus,
          newStatus,
          actor.id,
          newStatus,
          actor.id,
          decision === 'reject' ? String(rejection_reason).trim() : null,
          row.id
        );
      }

      for (const tid of Array.from(new Set(affected.map((a) => a.entered_by)))) {
        db.prepare('INSERT INTO notifications (id, user_id, title, message) VALUES (?, ?, ?, ?)').run(
          crypto.randomUUID(),
          tid,
          `Results ${newStatus.charAt(0).toUpperCase() + newStatus.slice(1)}`,
          decision === 'reject'
            ? `Your submitted scores were returned for correction: ${rejection_reason}`
            : `Your submitted scores were marked as ${newStatus}.`
        );
      }

      if (newStatus === 'published') {
        for (const sid of Array.from(new Set(affected.map((a) => a.student_user_id)))) {
          db.prepare('INSERT INTO notifications (id, user_id, title, message) VALUES (?, ?, ?, ?)').run(
            crypto.randomUUID(),
            sid,
            'New Result Published',
            'A subject result has been officially published to your student portal.'
          );
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    bumpInProcessVersion();

    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: `RESULTS_${String(decision).toUpperCase()}`,
      entityType: 'student_results',
      details: `${affected.length} records -> ${newStatus} (Class: ${class_id}, Subject: ${subject_id})`,
    });

    return { ok: true, updated: affected.length, status: newStatus };
  }

  async overrideResult(actor: AuthUser, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    ensureSqlite();
    const { result_id, ca1, ca2, exam, reason } = payload;
    if (!result_id || !reason || String(reason).trim().length < 5) {
      throw new HttpError(400, 'Result ID and an audit reason (min 5 characters) are required.');
    }
    const c1 = Number(ca1);
    const c2 = Number(ca2);
    const ex = Number(exam);
    if (Number.isNaN(c1) || c1 < 0 || c1 > 15 || Number.isNaN(c2) || c2 < 0 || c2 > 15 || Number.isNaN(ex) || ex < 0 || ex > 70) {
      throw new HttpError(400, 'Invalid scores (CA1<=15, CA2<=15, Exam<=70).');
    }
    const existingResult = db.prepare('SELECT id FROM student_results WHERE id = ?').get(String(result_id));
    if (!existingResult) {
      throw new HttpError(404, 'Result record not found.');
    }
    const total = Number((c1 + c2 + ex).toFixed(2));
    const { grade, remark } = computeGradeFromScales(total);
    db.prepare(
      "UPDATE student_results SET ca1 = ?, ca2 = ?, exam = ?, total = ?, grade = ?, remark = ?, updated_at = datetime('now') WHERE id = ?"
    ).run(c1, c2, ex, total, grade, remark, String(result_id));

    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'POST_PUBLICATION_OVERRIDE',
      entityType: 'student_result',
      entityId: String(result_id),
      details: `Updated to CA1=${c1}, CA2=${c2}, Exam=${ex}, Total=${total} (${grade}). Reason: ${reason}`,
    });

    return { ok: true, total, grade, remark };
  }

  async saveTermReport(actor: AuthUser, payload: Record<string, unknown>): Promise<void> {
    ensureSqlite();
    const { enrollment_id, term_id, teacher_remark, principal_remark, promotion_recommendation } = payload;
    if (!enrollment_id || !term_id) {
      throw new HttpError(400, 'Enrollment and term are required.');
    }

    const enrollment = db.prepare('SELECT id, class_id FROM student_enrollments WHERE id = ?').get(String(enrollment_id)) as
      | { id: string; class_id: string }
      | undefined;
    if (!enrollment) {
      throw new HttpError(404, 'Student enrollment not found.');
    }
    const term = db.prepare('SELECT id FROM academic_terms WHERE id = ?').get(String(term_id));
    if (!term) {
      throw new HttpError(404, 'Academic term not found.');
    }
    if (actor.role === 'teacher' && !isTeacherAssigned(actor.id, enrollment.class_id)) {
      throw new HttpError(403, 'You are not assigned to this student class.');
    }

    const existing = db
      .prepare('SELECT * FROM term_reports WHERE enrollment_id = ? AND term_id = ?')
      .get(String(enrollment_id), String(term_id)) as Record<string, unknown> | undefined;

    if (existing) {
      db.prepare(
        `UPDATE term_reports
         SET teacher_remark = COALESCE(?, teacher_remark),
             principal_remark = CASE WHEN ? IN ('super_admin', 'admin', 'principal') THEN COALESCE(?, principal_remark) ELSE principal_remark END,
             promotion_recommendation = COALESCE(?, promotion_recommendation),
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        typeof teacher_remark === 'string' ? teacher_remark : null,
        actor.role,
        typeof principal_remark === 'string' ? principal_remark : null,
        typeof promotion_recommendation === 'string' ? promotion_recommendation : null,
        String(existing.id)
      );
    } else {
      db.prepare(
        `INSERT INTO term_reports (id, enrollment_id, term_id, teacher_remark, principal_remark, promotion_recommendation)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        String(enrollment_id),
        String(term_id),
        typeof teacher_remark === 'string' ? teacher_remark : null,
        ['super_admin', 'admin', 'principal'].includes(actor.role) && typeof principal_remark === 'string'
          ? principal_remark
          : null,
        typeof promotion_recommendation === 'string' ? promotion_recommendation : null
      );
    }
  }

  async getStudentDashboard(actor: AuthUser): Promise<Record<string, unknown>> {
    ensureSqlite();
    const profile = db.prepare('SELECT * FROM student_profiles WHERE user_id = ?').get(actor.id) as
      | Record<string, unknown>
      | undefined;
    if (!profile) {
      throw new HttpError(404, 'Student profile not found.');
    }

    const enrollments = db
      .prepare(
        `SELECT se.*, s.name AS session_name, s.is_current AS session_is_current, s.start_date AS session_start_date,
                c.name AS class_name, d.name AS department_name
         FROM student_enrollments se
         JOIN academic_sessions s ON s.id = se.session_id
         JOIN classes c ON c.id = se.class_id
         LEFT JOIN departments d ON d.id = se.department_id
         WHERE se.student_id = ?
         ORDER BY s.is_current DESC, s.start_date DESC, se.created_at DESC`
      )
      .all(String(profile.id));

    const terms = sortTermsCanonical(db.prepare('SELECT * FROM academic_terms').all() as Array<Record<string, unknown>>);
    const content = getWebsiteContentMap();
    const academicSettings = (content.academic_settings || { promotion_threshold: 50, show_class_average_on_report: true }) as {
      promotion_threshold?: number;
      show_class_average_on_report?: boolean;
    };
    const threshold = Number(academicSettings.promotion_threshold ?? 50);

    const publishedResults = db
      .prepare(
        `SELECT sr.enrollment_id, sr.term_id, sr.subject_id, sub.name AS subject_name, sub.code AS subject_code,
                sr.ca1, sr.ca2, sr.exam, sr.total, sr.grade, sr.remark, sr.updated_at
         FROM student_results sr
         JOIN student_enrollments se ON se.id = sr.enrollment_id
         JOIN subjects sub ON sub.id = sr.subject_id
         WHERE se.student_id = ? AND sr.status = 'published'
         ORDER BY sub.name ASC`
      )
      .all(String(profile.id));

    const termReports = db
      .prepare(
        `SELECT tr.* FROM term_reports tr
         JOIN student_enrollments se ON se.id = tr.enrollment_id
         WHERE se.student_id = ?`
      )
      .all(String(profile.id));

    const attendanceSummary = db
      .prepare(
        `SELECT ar.term_id,
                SUM(CASE WHEN ar.status = 'present' THEN 1 ELSE 0 END) AS present_days,
                SUM(CASE WHEN ar.status = 'absent' THEN 1 ELSE 0 END) AS absent_days,
                SUM(CASE WHEN ar.status = 'late' THEN 1 ELSE 0 END) AS late_days,
                COUNT(*) AS total_days
         FROM attendance_records ar
         JOIN student_enrollments se ON se.id = ar.enrollment_id
         WHERE se.student_id = ?
         GROUP BY ar.term_id`
      )
      .all(String(profile.id));

    const classAverages = db
      .prepare(
        `SELECT se.class_id, se.session_id, sr.term_id, ROUND(AVG(sr.total), 1) AS class_avg
         FROM student_results sr
         JOIN student_enrollments se ON se.id = sr.enrollment_id
         WHERE sr.status = 'published'
         GROUP BY se.class_id, se.session_id, sr.term_id`
      )
      .all();

    const announcements = db
      .prepare(
        `SELECT id, title, summary, body, category, audience, publish_date
         FROM announcements
         WHERE status = 'published' AND audience IN ('public', 'all_students')
         ORDER BY publish_date DESC LIMIT 20`
      )
      .all();

    return {
      profile,
      enrollments,
      terms,
      publishedResults,
      termReports,
      attendanceSummary,
      classAverages: academicSettings.show_class_average_on_report ? classAverages : [],
      promotionThreshold: threshold,
      announcements,
      schoolProfile: content.school_profile || {},
      contactInfo: content.contact_info || {},
    };
  }

  async getParentDashboard(actor: AuthUser): Promise<Record<string, unknown>> {
    ensureSqlite();
    const links = db
      .prepare(
        `SELECT pl.id AS link_id, pl.relationship, sp.*
         FROM parent_links pl
         JOIN student_profiles sp ON sp.id = pl.student_id
         WHERE pl.parent_user_id = ?
         ORDER BY sp.full_name ASC`
      )
      .all(actor.id) as Array<Record<string, unknown>>;

    const terms = sortTermsCanonical(db.prepare('SELECT * FROM academic_terms').all() as Array<Record<string, unknown>>);
    const content = getWebsiteContentMap();
    const academicSettings = (content.academic_settings || { promotion_threshold: 50, show_class_average_on_report: true }) as {
      promotion_threshold?: number;
      show_class_average_on_report?: boolean;
    };
    const threshold = Number(academicSettings.promotion_threshold ?? 50);

    const classAverages = academicSettings.show_class_average_on_report
      ? db
          .prepare(
            `SELECT se.class_id, se.session_id, sr.term_id, ROUND(AVG(sr.total), 1) AS class_avg
             FROM student_results sr
             JOIN student_enrollments se ON se.id = sr.enrollment_id
             WHERE sr.status = 'published'
             GROUP BY se.class_id, se.session_id, sr.term_id`
          )
          .all()
      : [];

    const announcements = db
      .prepare(
        `SELECT id, title, summary, body, category, audience, publish_date
         FROM announcements
         WHERE status = 'published' AND audience IN ('public', 'all_students')
         ORDER BY publish_date DESC LIMIT 20`
      )
      .all();

    const children = links.map((child) => {
      const studentId = String(child.id);
      const enrollments = db
        .prepare(
          `SELECT se.*, s.name AS session_name, c.name AS class_name, d.name AS department_name
           FROM student_enrollments se
           JOIN academic_sessions s ON s.id = se.session_id
           JOIN classes c ON c.id = se.class_id
           LEFT JOIN departments d ON d.id = se.department_id
           WHERE se.student_id = ?
           ORDER BY s.is_current DESC, s.start_date DESC, se.created_at DESC`
        )
        .all(studentId);

      const publishedResults = db
        .prepare(
          `SELECT sr.enrollment_id, sr.term_id, sr.subject_id, sub.name AS subject_name, sub.code AS subject_code,
                  sr.ca1, sr.ca2, sr.exam, sr.total, sr.grade, sr.remark, sr.updated_at
           FROM student_results sr
           JOIN student_enrollments se ON se.id = sr.enrollment_id
           JOIN subjects sub ON sub.id = sr.subject_id
           WHERE se.student_id = ? AND sr.status = 'published'
           ORDER BY sub.name ASC`
        )
        .all(studentId);

      const termReports = db
        .prepare(
          `SELECT tr.* FROM term_reports tr
           JOIN student_enrollments se ON se.id = tr.enrollment_id
           WHERE se.student_id = ?`
        )
        .all(studentId);

      const attendanceSummary = db
        .prepare(
          `SELECT ar.term_id,
                  SUM(CASE WHEN ar.status = 'present' THEN 1 ELSE 0 END) AS present_days,
                  SUM(CASE WHEN ar.status = 'absent' THEN 1 ELSE 0 END) AS absent_days,
                  SUM(CASE WHEN ar.status = 'late' THEN 1 ELSE 0 END) AS late_days,
                  COUNT(*) AS total_days
           FROM attendance_records ar
           JOIN student_enrollments se ON se.id = ar.enrollment_id
           WHERE se.student_id = ?
           GROUP BY ar.term_id`
        )
        .all(studentId);

      const fees = db
        .prepare(
          `SELECT sf.id, sf.enrollment_id, sf.amount_due, sf.amount_paid, sf.status, sf.updated_at, fc.name AS category_name
           FROM student_fees sf
           JOIN fee_categories fc ON fc.id = sf.fee_category_id
           JOIN student_enrollments se ON se.id = sf.enrollment_id
           WHERE se.student_id = ?
           ORDER BY sf.updated_at DESC`
        )
        .all(studentId);

      return {
        relationship: child.relationship,
        profile: child,
        enrollments,
        publishedResults,
        termReports,
        attendanceSummary,
        fees,
      };
    });

    return {
      children,
      terms,
      classAverages,
      promotionThreshold: threshold,
      announcements,
      schoolProfile: content.school_profile || {},
      contactInfo: content.contact_info || {},
    };
  }

  async getAttendance(
    actor: AuthUser,
    query: { sessionId: string; termId: string; classId: string; date: string }
  ): Promise<{ date: string; rows: Array<Record<string, unknown>> }> {
    ensureSqlite();
    if (!query.sessionId || !query.termId || !query.classId) {
      throw new HttpError(400, 'Session, term, and class are required.');
    }
    if (actor.role === 'teacher' && !isTeacherAssigned(actor.id, query.classId)) {
      throw new HttpError(403, 'You are not assigned to this class.');
    }
    const rows = db
      .prepare(
        `SELECT se.id AS enrollment_id, sp.reg_number, sp.full_name,
                COALESCE(ar.status, 'present') AS status, ar.id AS record_id
         FROM student_enrollments se
         JOIN student_profiles sp ON sp.id = se.student_id
         LEFT JOIN attendance_records ar ON ar.enrollment_id = se.id AND ar.attendance_date = ?
         WHERE se.session_id = ? AND se.class_id = ?
         ORDER BY sp.full_name ASC`
      )
      .all(query.date, query.sessionId, query.classId) as Array<Record<string, unknown>>;

    return { date: query.date, rows };
  }

  async saveAttendance(actor: AuthUser, payload: Record<string, unknown>): Promise<void> {
    ensureSqlite();
    const { class_id, term_id, date, records } = payload;
    if (!class_id || !term_id || !date || !Array.isArray(records)) {
      throw new HttpError(400, 'Class, term, date, and attendance records are required.');
    }
    if (actor.role === 'teacher' && !isTeacherAssigned(actor.id, String(class_id))) {
      throw new HttpError(403, 'Unauthorized class.');
    }

    const termExists = db.prepare('SELECT id FROM academic_terms WHERE id = ?').get(String(term_id));
    if (!termExists) {
      throw new HttpError(404, 'Selected academic term not found.');
    }
    const validEnrStmt = db.prepare('SELECT 1 FROM student_enrollments WHERE id = ? AND class_id = ? LIMIT 1');
    for (const r of records as Array<{ enrollment_id: string; status: string }>) {
      if (!r.enrollment_id || !validEnrStmt.get(String(r.enrollment_id), String(class_id))) {
        throw new HttpError(400, `Enrollment ${r.enrollment_id} does not belong to the selected class.`);
      }
    }

    db.exec('BEGIN');
    try {
      const stmt = db.prepare(
        `INSERT INTO attendance_records (id, enrollment_id, term_id, attendance_date, status, recorded_by)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(enrollment_id, attendance_date) DO UPDATE SET status = excluded.status, recorded_by = excluded.recorded_by`
      );
      for (const r of records as Array<{ enrollment_id: string; status: string }>) {
        if (['present', 'absent', 'late', 'excused'].includes(r.status)) {
          stmt.run(crypto.randomUUID(), r.enrollment_id, String(term_id), String(date), r.status, actor.id);
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  async getFees(sessionId: string): Promise<{ categories: Array<Record<string, unknown>>; studentFees: Array<Record<string, unknown>> }> {
    ensureSqlite();
    const categories = sessionId
      ? db
          .prepare('SELECT fc.*, c.name AS class_name FROM fee_categories fc LEFT JOIN classes c ON c.id = fc.class_id WHERE fc.session_id = ? ORDER BY fc.created_at DESC')
          .all(sessionId)
      : db
          .prepare('SELECT fc.*, c.name AS class_name FROM fee_categories fc LEFT JOIN classes c ON c.id = fc.class_id ORDER BY fc.created_at DESC')
          .all();

    const studentFees = db
      .prepare(
        `SELECT sf.*, fc.name AS category_name, sp.full_name, sp.reg_number, c.name AS class_name
         FROM student_fees sf
         JOIN fee_categories fc ON fc.id = sf.fee_category_id
         JOIN student_enrollments se ON se.id = sf.enrollment_id
         JOIN student_profiles sp ON sp.id = se.student_id
         JOIN classes c ON c.id = se.class_id
         ORDER BY sf.updated_at DESC LIMIT 200`
      )
      .all();

    return {
      categories: categories as Array<Record<string, unknown>>,
      studentFees: studentFees as Array<Record<string, unknown>>,
    };
  }

  async createFeeCategory(actor: AuthUser, payload: Record<string, unknown>): Promise<{ id: string }> {
    ensureSqlite();
    const { name, amount, class_id, session_id } = payload;
    const numAmount = Number(amount);
    if (!name || Number.isNaN(numAmount) || numAmount < 0 || !session_id) {
      throw new HttpError(400, 'Fee name, valid amount, and session are required.');
    }
    const catId = crypto.randomUUID();
    db.exec('BEGIN');
    try {
      db.prepare('INSERT INTO fee_categories (id, name, amount, class_id, session_id) VALUES (?, ?, ?, ?, ?)').run(
        catId,
        String(name).trim(),
        numAmount,
        typeof class_id === 'string' && class_id ? class_id : null,
        String(session_id)
      );
      const enrollments = class_id
        ? db.prepare('SELECT id FROM student_enrollments WHERE session_id = ? AND class_id = ?').all(String(session_id), String(class_id))
        : db.prepare('SELECT id FROM student_enrollments WHERE session_id = ?').all(String(session_id));
      const insFee = db.prepare(
        "INSERT OR IGNORE INTO student_fees (id, enrollment_id, fee_category_id, amount_due, amount_paid, status) VALUES (?, ?, ?, ?, 0, 'unpaid')"
      );
      for (const en of enrollments as Array<{ id: string }>) {
        insFee.run(crypto.randomUUID(), en.id, catId, numAmount);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'CREATE_FEE_CATEGORY',
      entityType: 'fee_category',
      entityId: catId,
      details: `${name} - NGN ${numAmount}`,
    });
    return { id: catId };
  }

  async updateStudentFee(actor: AuthUser, id: string, amountPaid: unknown): Promise<{ ok: boolean; status: string }> {
    ensureSqlite();
    const paid = Number(amountPaid);
    const existing = db.prepare('SELECT * FROM student_fees WHERE id = ?').get(id) as
      | { id: string; amount_due: number }
      | undefined;
    if (!existing || Number.isNaN(paid) || paid < 0) {
      throw new HttpError(400, 'Invalid fee payment record.');
    }
    const status = paid >= existing.amount_due ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
    db.prepare("UPDATE student_fees SET amount_paid = ?, status = ?, updated_at = datetime('now') WHERE id = ?").run(
      paid,
      status,
      existing.id
    );
    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_FEE_PAYMENT',
      entityType: 'student_fee',
      entityId: existing.id,
      details: `Paid ${paid} (${status})`,
    });
    return { ok: true, status };
  }

  async listAllAnnouncements(): Promise<Array<Record<string, unknown>>> {
    ensureSqlite();
    return db.prepare('SELECT * FROM announcements ORDER BY publish_date DESC, created_at DESC').all() as Array<
      Record<string, unknown>
    >;
  }

  async createAnnouncement(actor: AuthUser, payload: Record<string, unknown>): Promise<{ id: string }> {
    ensureSqlite();
    const { title, summary, body, category, audience, status, publish_date, expiry_date } = payload;
    if (!title || !summary || !body) {
      throw new HttpError(400, 'Title, summary, and full body are required.');
    }
    const id = crypto.randomUUID();
    const cleanStatus = ['published', 'draft', 'archived'].includes(String(status)) ? String(status) : 'published';
    const cleanAudience = ['public', 'all_students', 'teachers', 'management'].includes(String(audience))
      ? String(audience)
      : 'public';
    const cleanCat = ['General', 'Academic', 'Events', 'Admissions', 'Important Dates'].includes(String(category))
      ? String(category)
      : 'General';

    db.prepare(
      `INSERT INTO announcements (id, title, summary, body, category, audience, status, publish_date, expiry_date, author_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      String(title).trim(),
      String(summary).trim(),
      String(body).trim(),
      cleanCat,
      cleanAudience,
      cleanStatus,
      typeof publish_date === 'string' && publish_date ? publish_date : new Date().toISOString().slice(0, 10),
      typeof expiry_date === 'string' && expiry_date ? expiry_date : null,
      actor.id
    );

    if (cleanStatus === 'published') {
      bumpInProcessVersion();
    }
    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'CREATE_ANNOUNCEMENT',
      entityType: 'announcement',
      entityId: id,
      details: String(title).trim(),
    });
    return { id };
  }

  async updateAnnouncement(_actor: AuthUser, id: string, payload: Record<string, unknown>): Promise<void> {
    ensureSqlite();
    const existing = db.prepare('SELECT * FROM announcements WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      throw new HttpError(404, 'Announcement not found.');
    }
    db.prepare(
      `UPDATE announcements
       SET title = ?, summary = ?, body = ?, category = ?, audience = ?, status = ?, publish_date = ?, expiry_date = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      (payload.title as string) ?? (existing.title as string),
      (payload.summary as string) ?? (existing.summary as string),
      (payload.body as string) ?? (existing.body as string),
      (payload.category as string) ?? (existing.category as string),
      (payload.audience as string) ?? (existing.audience as string),
      (payload.status as string) ?? (existing.status as string),
      (payload.publish_date as string) ?? (existing.publish_date as string),
      (payload.expiry_date as string | null) ?? (existing.expiry_date as string | null),
      id
    );
    bumpInProcessVersion();
  }

  async addGalleryImage(actor: AuthUser, payload: Record<string, unknown>): Promise<{ id: string }> {
    ensureSqlite();
    const { title, description, category, image_url, is_featured } = payload;
    if (!title || !description || !category || !image_url) {
      throw new HttpError(400, 'Title, description, category, and image are required.');
    }
    const id = crypto.randomUUID();
    db.prepare(
      'INSERT INTO gallery_images (id, title, description, category, image_url, is_featured, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, String(title).trim(), String(description).trim(), String(category).trim(), String(image_url).trim(), is_featured ? 1 : 0, actor.id);

    bumpInProcessVersion();
    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'ADD_GALLERY_IMAGE',
      entityType: 'gallery_image',
      entityId: id,
      details: String(title).trim(),
    });
    return { id };
  }

  async updateGalleryImage(actor: AuthUser, id: string, payload: Record<string, unknown>): Promise<void> {
    ensureSqlite();
    const existing = db.prepare('SELECT * FROM gallery_images WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      throw new HttpError(404, 'Gallery photograph not found.');
    }
    const nextTitle =
      typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim() : String(existing.title || '');
    const nextDesc =
      typeof payload.description === 'string' && payload.description.trim()
        ? payload.description.trim()
        : String(existing.description || '');
    const nextCat =
      typeof payload.category === 'string' && payload.category.trim()
        ? payload.category.trim()
        : String(existing.category || '');
    const nextUrl =
      typeof payload.image_url === 'string' && payload.image_url.trim()
        ? payload.image_url.trim()
        : String(existing.image_url || '');
    const nextFeatured =
      payload.is_featured !== undefined ? (payload.is_featured ? 1 : 0) : Number(existing.is_featured) ? 1 : 0;

    if (!nextTitle || !nextDesc || !nextCat || !nextUrl) {
      throw new HttpError(400, 'Title, description, category, and image are required.');
    }

    db.prepare(
      'UPDATE gallery_images SET title = ?, description = ?, category = ?, image_url = ?, is_featured = ? WHERE id = ?'
    ).run(nextTitle, nextDesc, nextCat, nextUrl, nextFeatured, id);

    bumpInProcessVersion();
    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_GALLERY_IMAGE',
      entityType: 'gallery_image',
      entityId: id,
      details: nextTitle,
    });
  }

  async deleteGalleryImage(id: string): Promise<void> {
    ensureSqlite();
    db.prepare('DELETE FROM gallery_images WHERE id = ?').run(id);
    if (CANONICAL_GALLERY_ID_SET.has(id)) {
      const row = db.prepare("SELECT value FROM website_content WHERE key = 'dismissed_gallery_ids'").get() as
        | { value: string }
        | undefined;
      let ids: string[] = [];
      if (row?.value) {
        try {
          const parsed = JSON.parse(row.value);
          if (Array.isArray(parsed)) ids = parsed.map((x) => String(x));
        } catch {
          // ignore
        }
      }
      if (!ids.includes(id)) {
        ids.push(id);
        db.prepare(
          `INSERT INTO website_content (key, value, updated_at) VALUES ('dismissed_gallery_ids', ?, datetime('now'))
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
        ).run(JSON.stringify(ids));
      }
    }
    bumpInProcessVersion();
  }

  async updateWebsiteContent(actor: AuthUser, key: string, value: unknown): Promise<void> {
    ensureSqlite();
    const allowedKeys = [
      'school_profile',
      'about_content',
      'management_profiles',
      'facilities',
      'contact_info',
      'academic_settings',
      'sku_ai_knowledge',
    ];
    if (!allowedKeys.includes(key)) {
      throw new HttpError(400, 'Invalid website content key.');
    }
    db.prepare(
      `INSERT INTO website_content (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).run(key, JSON.stringify(value));

    bumpInProcessVersion();
    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_WEBSITE_CONTENT',
      entityType: 'website_content',
      entityId: key,
    });
  }

  async updateGradingScales(actor: AuthUser, scales: unknown): Promise<void> {
    ensureSqlite();
    const normalized = validateGradingScales(scales);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM grading_scales').run();
      const stmt = db.prepare(
        'INSERT INTO grading_scales (id, grade, min_score, max_score, remark, sort_order) VALUES (?, ?, ?, ?, ?, ?)'
      );
      normalized.forEach((s, idx) => {
        stmt.run(crypto.randomUUID(), s.grade, s.min_score, s.max_score, s.remark, idx + 1);
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    recordAuditLog({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_GRADING_SCALE',
      entityType: 'grading_scales',
      details: `${normalized.length} grade bands configured`,
    });
  }

  async listEnquiries(): Promise<Array<Record<string, unknown>>> {
    ensureSqlite();
    return db.prepare('SELECT * FROM admission_enquiries ORDER BY created_at DESC LIMIT 200').all() as Array<
      Record<string, unknown>
    >;
  }

  async updateEnquiryStatus(id: string, status: string): Promise<void> {
    ensureSqlite();
    if (!['new', 'contacted', 'enrolled', 'archived'].includes(status)) {
      throw new HttpError(400, 'Invalid enquiry status.');
    }
    db.prepare('UPDATE admission_enquiries SET status = ? WHERE id = ?').run(status, id);
  }

  async listAuditLogs(q: string): Promise<Array<Record<string, unknown>>> {
    ensureSqlite();
    return (
      q
        ? db
            .prepare(
              'SELECT * FROM audit_logs WHERE LOWER(actor_name) LIKE LOWER(?) OR LOWER(action) LIKE LOWER(?) OR LOWER(details) LIKE LOWER(?) ORDER BY created_at DESC LIMIT 200'
            )
            .all(`%${q}%`, `%${q}%`, `%${q}%`)
        : db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200').all()
    ) as Array<Record<string, unknown>>;
  }
}
