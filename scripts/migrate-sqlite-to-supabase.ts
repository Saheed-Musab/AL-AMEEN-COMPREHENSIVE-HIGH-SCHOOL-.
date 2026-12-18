import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mimeTypeFromFilename } from '../server/media.ts';
import {
  AL_AMEEN_SUPABASE_PROJECT_REF,
  ensureSupabaseStorageBuckets,
  getSupabaseAdmin,
  getSupabaseConfig,
  getSupabaseProjectRef,
  PRIVATE_STUDENT_BUCKET,
  PUBLIC_MEDIA_BUCKET,
  toSyntheticStudentEmail,
} from '../server/supabase.ts';

function toBool(v: unknown): boolean {
  return v === 1 || v === true || v === '1';
}

function toIsoTimestamp(v: unknown): string {
  if (typeof v !== 'string' || !v.trim()) return new Date().toISOString();
  if (v.includes('T')) return v;
  return `${v.replace(' ', 'T')}Z`;
}

function rewritePublicMediaUrls(value: unknown, urlMap: Map<string, string>): unknown {
  if (typeof value === 'string') {
    return urlMap.get(value) || value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => rewritePublicMediaUrls(item, urlMap));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = rewritePublicMediaUrls(v, urlMap);
    }
    return out;
  }
  return value;
}

async function main(): Promise<void> {
  const cfg = getSupabaseConfig();
  if (!cfg.isConfigured) {
    console.error('Supabase migration cannot run: SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) are required.');
    console.error('Set your Al-Ameen Supabase environment variables before running npm run migrate:supabase.');
    process.exit(1);
  }

  const projectRef = getSupabaseProjectRef(cfg.url);
  if (projectRef !== AL_AMEEN_SUPABASE_PROJECT_REF && process.env.ALLOW_CUSTOM_SUPABASE_PROJECT !== 'true') {
    console.error(
      `Refusing to migrate: configured SUPABASE_URL project ref (${projectRef || 'unknown'}) does not match the official Al-Ameen project (${AL_AMEEN_SUPABASE_PROJECT_REF}).`
    );
    console.error('Update SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SECRET_KEY to your Al-Ameen credentials first.');
    process.exit(1);
  }

  const dbPath = path.resolve(process.cwd(), process.env.DATABASE_PATH || './data/al_ameen.db');
  if (!fs.existsSync(dbPath)) {
    console.error(`Local SQLite database not found at ${dbPath}. Nothing to migrate.`);
    process.exit(1);
  }

  console.log(`Opening SQLite database (read-only): ${dbPath}`);
  const sqlite = new DatabaseSync(dbPath, { readOnly: true });
  const admin = getSupabaseAdmin();

  // Verify schema exists in Supabase
  const { error: schemaCheckError } = await admin.from('classes').select('id').limit(1);
  if (schemaCheckError) {
    console.error('Supabase schema check failed:', schemaCheckError.message);
    console.error('Run supabase/migrations/001_initial_schema.sql in the Supabase SQL Editor before running this script.');
    process.exit(1);
  }

  await ensureSupabaseStorageBuckets();

  // 1. Upload local public media -> school-media bucket
  const publicDir = path.resolve(process.cwd(), 'data', 'uploads', 'public');
  const publicUrlMap = new Map<string, string>();
  let publicUploaded = 0;
  if (fs.existsSync(publicDir)) {
    const files = fs.readdirSync(publicDir).filter((f) => /\.(jpg|jpeg|png|webp)$/i.test(f));
    for (const filename of files) {
      const fullPath = path.join(publicDir, filename);
      const buffer = fs.readFileSync(fullPath);
      const { error } = await admin.storage.from(PUBLIC_MEDIA_BUCKET).upload(filename, buffer, {
        contentType: mimeTypeFromFilename(filename),
        upsert: true,
      });
      if (error) throw new Error(`Failed uploading public asset ${filename}: ${error.message}`);
      const { data } = admin.storage.from(PUBLIC_MEDIA_BUCKET).getPublicUrl(filename);
      publicUrlMap.set(`/uploads/${filename}`, data.publicUrl);
      publicUploaded += 1;
    }
  }

  // 2. Upload local private student photos -> student-documents bucket
  const privateDir = path.resolve(process.cwd(), 'data', 'uploads', 'private');
  let privateUploaded = 0;
  if (fs.existsSync(privateDir)) {
    const files = fs.readdirSync(privateDir).filter((f) => /\.(jpg|jpeg|png|webp|pdf)$/i.test(f));
    for (const filename of files) {
      const fullPath = path.join(privateDir, filename);
      const buffer = fs.readFileSync(fullPath);
      const { error } = await admin.storage.from(PRIVATE_STUDENT_BUCKET).upload(filename, buffer, {
        contentType: filename.endsWith('.pdf') ? 'application/pdf' : mimeTypeFromFilename(filename),
        upsert: true,
      });
      if (error) throw new Error(`Failed uploading private student file ${filename}: ${error.message}`);
      privateUploaded += 1;
    }
  }

  // 3. Migrate users -> Supabase Auth + public.profiles
  const sqliteUsers = sqlite.prepare('SELECT * FROM users ORDER BY created_at ASC').all() as Array<Record<string, unknown>>;
  let usersMigrated = 0;
  for (const u of sqliteUsers) {
    const userId = String(u.id);
    const email = u.email ? String(u.email).trim().toLowerCase() : null;
    const regNumber = u.reg_number ? String(u.reg_number).trim().toUpperCase() : null;
    const authEmail = email || (regNumber ? toSyntheticStudentEmail(regNumber) : `user_${userId}@alameen.internal`);

    const { data: existingProfile } = await admin.from('profiles').select('id').eq('id', userId).maybeSingle();
    if (!existingProfile) {
      const tempPassword = `ACHS#${crypto.randomBytes(12).toString('hex')}`;
      const { error: authErr } = await admin.auth.admin.createUser({
        id: userId,
        email: authEmail,
        password: tempPassword,
        email_confirm: true,
        user_metadata: {
          full_name: String(u.full_name),
          role: String(u.role),
          migrated_from_sqlite: true,
        },
      });
      if (authErr && !authErr.message.toLowerCase().includes('already')) {
        throw new Error(`Failed migrating Auth user ${authEmail}: ${authErr.message}`);
      }
    }

    const { error: profErr } = await admin.from('profiles').upsert(
      {
        id: userId,
        email,
        reg_number: regNumber,
        full_name: String(u.full_name),
        phone: u.phone ? String(u.phone) : null,
        role: String(u.role),
        status: String(u.status || 'active'),
        must_change_password: true,
        created_at: toIsoTimestamp(u.created_at),
        updated_at: toIsoTimestamp(u.updated_at),
      },
      { onConflict: 'id' }
    );
    if (profErr) throw new Error(`Failed upserting profile ${userId}: ${profErr.message}`);
    usersMigrated += 1;
  }

  const counts: Record<string, number> = {
    public_media_files: publicUploaded,
    private_student_files: privateUploaded,
    users_and_profiles: usersMigrated,
  };

  async function upsertTable(
    table: string,
    rows: Array<Record<string, unknown>>,
    onConflict = 'id'
  ): Promise<void> {
    if (rows.length === 0) {
      counts[table] = 0;
      return;
    }
    const { error } = await admin.from(table).upsert(rows, { onConflict });
    if (error) throw new Error(`Failed upserting ${table}: ${error.message}`);
    counts[table] = rows.length;
  }

  // 4. Academic metadata & curriculum
  const sessions = sqlite.prepare('SELECT * FROM academic_sessions').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'academic_sessions',
    sessions.map((r) => ({
      id: r.id,
      name: r.name,
      start_date: r.start_date,
      end_date: r.end_date,
      is_current: toBool(r.is_current),
      is_active: toBool(r.is_active),
      is_closed: toBool(r.is_closed),
      created_at: toIsoTimestamp(r.created_at),
    }))
  );

  const terms = sqlite.prepare('SELECT * FROM academic_terms').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'academic_terms',
    terms.map((r) => ({
      id: r.id,
      session_id: r.session_id,
      name: r.name,
      start_date: r.start_date,
      end_date: r.end_date,
      is_current: toBool(r.is_current),
      is_closed: toBool(r.is_closed),
      created_at: toIsoTimestamp(r.created_at),
    }))
  );

  const classes = sqlite.prepare('SELECT * FROM classes').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'classes',
    classes.map((r) => ({
      id: r.id,
      name: r.name,
      level: r.level,
      sort_order: Number(r.sort_order),
      accepts_admission: toBool(r.accepts_admission),
      is_active: toBool(r.is_active),
    }))
  );

  const departments = sqlite.prepare('SELECT * FROM departments').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'departments',
    departments.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      is_active: toBool(r.is_active),
    }))
  );

  const subjects = sqlite.prepare('SELECT * FROM subjects').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'subjects',
    subjects.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      is_active: toBool(r.is_active),
      created_at: toIsoTimestamp(r.created_at),
    }))
  );

  // class_subjects uses partial unique indexes in PostgreSQL, so deduplicate cleanly
  const classSubjects = sqlite.prepare('SELECT * FROM class_subjects').all() as Array<Record<string, unknown>>;
  const { data: existingCs } = await admin.from('class_subjects').select('id, class_id, department_id, subject_id');
  const csKeySet = new Set(
    (existingCs || []).map((c) => `${c.class_id}::${c.department_id || ''}::${c.subject_id}`)
  );
  const newCs = classSubjects.filter(
    (cs) => !csKeySet.has(`${cs.class_id}::${cs.department_id || ''}::${cs.subject_id}`)
  );
  if (newCs.length > 0) {
    const { error } = await admin.from('class_subjects').upsert(newCs, { onConflict: 'id' });
    if (error) throw new Error(`Failed upserting class_subjects: ${error.message}`);
  }
  counts.class_subjects = classSubjects.length;

  const gradingScales = sqlite.prepare('SELECT * FROM grading_scales').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'grading_scales',
    gradingScales.map((r) => ({
      id: r.id,
      grade: r.grade,
      min_score: Number(r.min_score),
      max_score: Number(r.max_score),
      remark: r.remark,
      sort_order: Number(r.sort_order),
    }))
  );

  // 5. Public website content & gallery (preserving all 11 school photos & branding)
  const gallery = sqlite.prepare('SELECT * FROM gallery_images').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'gallery_images',
    gallery.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      category: r.category,
      image_url: publicUrlMap.get(String(r.image_url)) || String(r.image_url),
      is_featured: toBool(r.is_featured),
      uploaded_by: r.uploaded_by || null,
      created_at: toIsoTimestamp(r.created_at),
    }))
  );

  const webContent = sqlite.prepare('SELECT * FROM website_content').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'website_content',
    webContent.map((r) => {
      let parsed: unknown = r.value;
      if (typeof r.value === 'string') {
        try {
          parsed = JSON.parse(r.value);
        } catch {
          parsed = r.value;
        }
      }
      return {
        key: r.key,
        value: rewritePublicMediaUrls(parsed, publicUrlMap),
        updated_at: toIsoTimestamp(r.updated_at),
      };
    }),
    'key'
  );

  const announcements = sqlite.prepare('SELECT * FROM announcements').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'announcements',
    announcements.map((r) => ({
      id: r.id,
      title: r.title,
      summary: r.summary,
      body: r.body,
      category: r.category,
      audience: r.audience,
      target_class_id: r.target_class_id || null,
      status: r.status,
      publish_date: r.publish_date,
      expiry_date: r.expiry_date || null,
      author_id: r.author_id || null,
      created_at: toIsoTimestamp(r.created_at),
      updated_at: toIsoTimestamp(r.updated_at),
    }))
  );

  // 6. Operational staff, student, academic, attendance, fee, enquiry & log records
  const teacherAssignments = sqlite.prepare('SELECT * FROM teacher_assignments').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'teacher_assignments',
    teacherAssignments.map((r) => ({
      id: r.id,
      teacher_user_id: r.teacher_user_id,
      class_id: r.class_id,
      subject_id: r.subject_id || null,
      department_id: r.department_id || null,
      is_class_teacher: toBool(r.is_class_teacher),
      created_at: toIsoTimestamp(r.created_at),
    }))
  );

  const studentProfiles = sqlite.prepare('SELECT * FROM student_profiles').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'student_profiles',
    studentProfiles.map((r) => ({
      id: r.id,
      user_id: r.user_id,
      reg_number: r.reg_number,
      full_name: r.full_name,
      gender: r.gender,
      date_of_birth: r.date_of_birth || null,
      parent_name: r.parent_name,
      parent_phone: r.parent_phone,
      parent_email: r.parent_email || null,
      admission_date: r.admission_date,
      photo_url: r.photo_url || null,
      created_at: toIsoTimestamp(r.created_at),
    }))
  );

  const enrollments = sqlite.prepare('SELECT * FROM student_enrollments').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'student_enrollments',
    enrollments.map((r) => ({
      id: r.id,
      student_id: r.student_id,
      session_id: r.session_id,
      class_id: r.class_id,
      department_id: r.department_id || null,
      status: r.status,
      promoted_from_enrollment_id: r.promoted_from_enrollment_id || null,
      created_at: toIsoTimestamp(r.created_at),
    }))
  );

  const studentSubjects = sqlite.prepare('SELECT * FROM student_subjects').all() as Array<Record<string, unknown>>;
  await upsertTable('student_subjects', studentSubjects);

  const parentLinks = sqlite.prepare('SELECT * FROM parent_links').all() as Array<Record<string, unknown>>;
  await upsertTable('parent_links', parentLinks);

  const studentResults = sqlite.prepare('SELECT * FROM student_results').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'student_results',
    studentResults.map((r) => ({
      id: r.id,
      enrollment_id: r.enrollment_id,
      term_id: r.term_id,
      subject_id: r.subject_id,
      ca1: Number(r.ca1),
      ca2: Number(r.ca2),
      exam: Number(r.exam),
      total: Number(r.total),
      grade: r.grade,
      remark: r.remark,
      status: r.status,
      entered_by: r.entered_by,
      approved_by: r.approved_by || null,
      published_by: r.published_by || null,
      rejection_reason: r.rejection_reason || null,
      updated_at: toIsoTimestamp(r.updated_at),
    }))
  );

  const termReports = sqlite.prepare('SELECT * FROM term_reports').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'term_reports',
    termReports.map((r) => ({
      id: r.id,
      enrollment_id: r.enrollment_id,
      term_id: r.term_id,
      teacher_remark: r.teacher_remark || null,
      principal_remark: r.principal_remark || null,
      promotion_recommendation: r.promotion_recommendation || null,
      promotion_confirmed: toBool(r.promotion_confirmed),
      updated_at: toIsoTimestamp(r.updated_at),
    }))
  );

  const attendance = sqlite.prepare('SELECT * FROM attendance_records').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'attendance_records',
    attendance.map((r) => ({
      id: r.id,
      enrollment_id: r.enrollment_id,
      term_id: r.term_id,
      attendance_date: r.attendance_date,
      status: r.status,
      recorded_by: r.recorded_by || null,
      created_at: toIsoTimestamp(r.created_at),
    }))
  );

  const feeCategories = sqlite.prepare('SELECT * FROM fee_categories').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'fee_categories',
    feeCategories.map((r) => ({
      id: r.id,
      name: r.name,
      amount: Number(r.amount),
      class_id: r.class_id || null,
      session_id: r.session_id || null,
      created_at: toIsoTimestamp(r.created_at),
    }))
  );

  const studentFees = sqlite.prepare('SELECT * FROM student_fees').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'student_fees',
    studentFees.map((r) => ({
      id: r.id,
      enrollment_id: r.enrollment_id,
      fee_category_id: r.fee_category_id,
      amount_due: Number(r.amount_due),
      amount_paid: Number(r.amount_paid),
      status: r.status,
      updated_at: toIsoTimestamp(r.updated_at),
    }))
  );

  const enquiries = sqlite.prepare('SELECT * FROM admission_enquiries').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'admission_enquiries',
    enquiries.map((r) => ({
      id: r.id,
      parent_name: r.parent_name,
      phone: r.phone,
      class_of_interest: r.class_of_interest,
      message: r.message,
      channel: r.channel,
      status: r.status,
      created_at: toIsoTimestamp(r.created_at),
    }))
  );

  const notifications = sqlite.prepare('SELECT * FROM notifications').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'notifications',
    notifications.map((r) => ({
      id: r.id,
      user_id: r.user_id || null,
      target_role: r.target_role || null,
      title: r.title,
      message: r.message,
      is_read: toBool(r.is_read),
      created_at: toIsoTimestamp(r.created_at),
    }))
  );

  const auditLogs = sqlite.prepare('SELECT * FROM audit_logs').all() as Array<Record<string, unknown>>;
  await upsertTable(
    'audit_logs',
    auditLogs.map((r) => ({
      id: r.id,
      actor_user_id: r.actor_user_id || null,
      actor_name: r.actor_name,
      actor_role: r.actor_role,
      action: r.action,
      entity_type: r.entity_type,
      entity_id: r.entity_id || null,
      details: r.details || null,
      created_at: toIsoTimestamp(r.created_at),
    }))
  );

  console.log('\nMigration completed without modifying local SQLite data.');
  console.table(counts);
  if (usersMigrated > 0) {
    console.log(
      'Note: Migrated SQLite accounts received randomized temporary passwords in Supabase Auth because local scrypt hashes cannot be reversed. Use Supabase Auth password reset or recreate accounts as needed.'
    );
  }
}

main().catch((err) => {
  console.error('Migration failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
