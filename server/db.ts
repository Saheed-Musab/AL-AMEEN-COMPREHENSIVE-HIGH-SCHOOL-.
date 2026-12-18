import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { enrichFacilitiesContent, NEW_LAB_FACILITY_GALLERY_ITEMS } from './schoolMedia.ts';

const require = createRequire(import.meta.url);
let dbInstance: DatabaseSyncType | null = null;

export function getSqliteDb(): DatabaseSyncType {
  if (!dbInstance) {
    const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
    const dbPath = path.resolve(process.cwd(), process.env.DATABASE_PATH || './data/al_ameen.db');
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    dbInstance = new DatabaseSync(dbPath);
    dbInstance.exec('PRAGMA journal_mode = WAL;');
    dbInstance.exec('PRAGMA foreign_keys = ON;');
  }
  return dbInstance;
}

export const db: DatabaseSyncType = new Proxy({} as DatabaseSyncType, {
  get(_target, prop) {
    const instance = getSqliteDb();
    const val = Reflect.get(instance, prop, instance);
    return typeof val === 'function' ? val.bind(instance) : val;
  },
});

export function initDatabase(): void {
  getSqliteDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE,
      reg_number TEXT UNIQUE,
      full_name TEXT NOT NULL,
      phone TEXT,
      role TEXT NOT NULL CHECK(role IN ('super_admin', 'admin', 'principal', 'teacher', 'student', 'parent')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'pending', 'suspended')),
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      must_change_password INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS revoked_tokens (
      jti TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS academic_sessions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      start_date TEXT,
      end_date TEXT,
      is_current INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_closed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS academic_terms (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES academic_sessions(id) ON DELETE CASCADE,
      name TEXT NOT NULL CHECK(name IN ('First Term', 'Second Term', 'Third Term')),
      start_date TEXT,
      end_date TEXT,
      is_current INTEGER NOT NULL DEFAULT 0,
      is_closed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(session_id, name)
    );

    CREATE TABLE IF NOT EXISTS classes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      level TEXT NOT NULL CHECK(level IN ('Junior', 'Senior')),
      sort_order INTEGER NOT NULL,
      accepts_admission INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS departments (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS subjects (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS class_subjects (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      department_id TEXT REFERENCES departments(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      UNIQUE(class_id, department_id, subject_id)
    );

    CREATE TABLE IF NOT EXISTS teacher_assignments (
      id TEXT PRIMARY KEY,
      teacher_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      subject_id TEXT REFERENCES subjects(id) ON DELETE CASCADE,
      department_id TEXT REFERENCES departments(id) ON DELETE CASCADE,
      is_class_teacher INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS student_profiles (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      reg_number TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      gender TEXT NOT NULL CHECK(gender IN ('Male', 'Female')),
      date_of_birth TEXT,
      parent_name TEXT NOT NULL,
      parent_phone TEXT NOT NULL,
      parent_email TEXT,
      admission_date TEXT NOT NULL,
      photo_url TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS student_enrollments (
      id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL REFERENCES student_profiles(id) ON DELETE RESTRICT,
      session_id TEXT NOT NULL REFERENCES academic_sessions(id) ON DELETE RESTRICT,
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE RESTRICT,
      department_id TEXT REFERENCES departments(id) ON DELETE RESTRICT,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'promoted', 'repeated', 'graduated')),
      promoted_from_enrollment_id TEXT REFERENCES student_enrollments(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(student_id, session_id)
    );

    CREATE TABLE IF NOT EXISTS student_subjects (
      id TEXT PRIMARY KEY,
      enrollment_id TEXT NOT NULL REFERENCES student_enrollments(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
      UNIQUE(enrollment_id, subject_id)
    );

    CREATE TABLE IF NOT EXISTS parent_links (
      id TEXT PRIMARY KEY,
      parent_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      student_id TEXT NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
      relationship TEXT NOT NULL DEFAULT 'Guardian',
      UNIQUE(parent_user_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS grading_scales (
      id TEXT PRIMARY KEY,
      grade TEXT NOT NULL UNIQUE,
      min_score INTEGER NOT NULL,
      max_score INTEGER NOT NULL,
      remark TEXT NOT NULL,
      sort_order INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS student_results (
      id TEXT PRIMARY KEY,
      enrollment_id TEXT NOT NULL REFERENCES student_enrollments(id) ON DELETE RESTRICT,
      term_id TEXT NOT NULL REFERENCES academic_terms(id) ON DELETE RESTRICT,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
      ca1 REAL NOT NULL DEFAULT 0 CHECK(ca1 >= 0 AND ca1 <= 15),
      ca2 REAL NOT NULL DEFAULT 0 CHECK(ca2 >= 0 AND ca2 <= 15),
      exam REAL NOT NULL DEFAULT 0 CHECK(exam >= 0 AND exam <= 70),
      total REAL NOT NULL DEFAULT 0 CHECK(total >= 0 AND total <= 100),
      grade TEXT NOT NULL,
      remark TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'submitted', 'approved', 'rejected', 'published')),
      entered_by TEXT NOT NULL REFERENCES users(id),
      approved_by TEXT REFERENCES users(id),
      published_by TEXT REFERENCES users(id),
      rejection_reason TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(enrollment_id, term_id, subject_id)
    );

    CREATE TABLE IF NOT EXISTS term_reports (
      id TEXT PRIMARY KEY,
      enrollment_id TEXT NOT NULL REFERENCES student_enrollments(id) ON DELETE CASCADE,
      term_id TEXT NOT NULL REFERENCES academic_terms(id) ON DELETE CASCADE,
      teacher_remark TEXT,
      principal_remark TEXT,
      promotion_recommendation TEXT,
      promotion_confirmed INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(enrollment_id, term_id)
    );

    CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      body TEXT NOT NULL,
      category TEXT NOT NULL CHECK(category IN ('General', 'Academic', 'Events', 'Admissions', 'Important Dates')),
      audience TEXT NOT NULL DEFAULT 'public' CHECK(audience IN ('public', 'all_students', 'teachers', 'management', 'specific_class')),
      target_class_id TEXT REFERENCES classes(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('published', 'draft', 'archived')),
      publish_date TEXT NOT NULL,
      expiry_date TEXT,
      author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      target_role TEXT,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS gallery_images (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL,
      image_url TEXT NOT NULL,
      is_featured INTEGER NOT NULL DEFAULT 0,
      uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS website_content (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS admission_enquiries (
      id TEXT PRIMARY KEY,
      parent_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      class_of_interest TEXT NOT NULL,
      message TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'whatsapp',
      status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new', 'contacted', 'enrolled', 'archived')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS attendance_records (
      id TEXT PRIMARY KEY,
      enrollment_id TEXT NOT NULL REFERENCES student_enrollments(id) ON DELETE CASCADE,
      term_id TEXT NOT NULL REFERENCES academic_terms(id) ON DELETE CASCADE,
      attendance_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('present', 'absent', 'late', 'excused')),
      recorded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(enrollment_id, attendance_date)
    );

    CREATE TABLE IF NOT EXISTS fee_categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      amount REAL NOT NULL CHECK(amount >= 0),
      class_id TEXT REFERENCES classes(id) ON DELETE SET NULL,
      session_id TEXT REFERENCES academic_sessions(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS student_fees (
      id TEXT PRIMARY KEY,
      enrollment_id TEXT NOT NULL REFERENCES student_enrollments(id) ON DELETE CASCADE,
      fee_category_id TEXT NOT NULL REFERENCES fee_categories(id) ON DELETE CASCADE,
      amount_due REAL NOT NULL,
      amount_paid REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'unpaid' CHECK(status IN ('unpaid', 'partial', 'paid')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(enrollment_id, fee_category_id)
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS rate_limit_buckets (
      bucket_key TEXT PRIMARY KEY,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      window_started_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_enrollments_student ON student_enrollments(student_id);
    CREATE INDEX IF NOT EXISTS idx_enrollments_session_class ON student_enrollments(session_id, class_id);
    CREATE INDEX IF NOT EXISTS idx_results_enrollment_term ON student_results(enrollment_id, term_id);
    CREATE INDEX IF NOT EXISTS idx_results_status ON student_results(status);
    CREATE INDEX IF NOT EXISTS idx_announcements_status ON announcements(status, publish_date);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_rate_limit_expires ON rate_limit_buckets(expires_at);
  `);

  seedInitialData();
}

function seedInitialData(): void {
  const classCount = (db.prepare('SELECT COUNT(*) AS c FROM classes').get() as { c: number }).c;
  if (classCount === 0) {
    const classes = [
      { id: 'cls-jss1', name: 'JSS1', level: 'Junior', sort_order: 1, accepts_admission: 1 },
      { id: 'cls-jss2', name: 'JSS2', level: 'Junior', sort_order: 2, accepts_admission: 1 },
      { id: 'cls-jss3', name: 'JSS3', level: 'Junior', sort_order: 3, accepts_admission: 0 },
      { id: 'cls-ss1', name: 'SS1', level: 'Senior', sort_order: 4, accepts_admission: 1 },
      { id: 'cls-ss2', name: 'SS2', level: 'Senior', sort_order: 5, accepts_admission: 1 },
      { id: 'cls-ss3', name: 'SS3', level: 'Senior', sort_order: 6, accepts_admission: 0 },
    ];
    const insertCls = db.prepare(
      'INSERT INTO classes (id, name, level, sort_order, accepts_admission, is_active) VALUES (?, ?, ?, ?, ?, 1)'
    );
    for (const c of classes) {
      insertCls.run(c.id, c.name, c.level, c.sort_order, c.accepts_admission);
    }
  }

  const deptCount = (db.prepare('SELECT COUNT(*) AS c FROM departments').get() as { c: number }).c;
  if (deptCount === 0) {
    const depts = [
      {
        id: 'dept-science',
        name: 'Science',
        description: 'Pure and applied sciences including Physics, Chemistry, Biology, Mathematics, and ICT/Data Processing.',
      },
      {
        id: 'dept-commercial',
        name: 'Commercial',
        description: 'Business, Financial Accounting, Commerce, Economics, and Quantitative Studies.',
      },
      {
        id: 'dept-arts',
        name: 'Arts',
        description: 'Humanities, Literature-in-English, Government, History, Islamic Religious Studies, and Languages.',
      },
    ];
    const insertDept = db.prepare(
      'INSERT INTO departments (id, name, description, is_active) VALUES (?, ?, ?, 1)'
    );
    for (const d of depts) {
      insertDept.run(d.id, d.name, d.description);
    }
  }

  const subjectCount = (db.prepare('SELECT COUNT(*) AS c FROM subjects').get() as { c: number }).c;
  if (subjectCount === 0) {
    const subjects = [
      { id: 'sub-mth', code: 'MTH', name: 'Mathematics', scope: 'all' },
      { id: 'sub-eng', code: 'ENG', name: 'English Language', scope: 'all' },
      { id: 'sub-bsc', code: 'BSC', name: 'Basic Science', scope: 'junior' },
      { id: 'sub-bth', code: 'BTH', name: 'Basic Technology', scope: 'junior' },
      { id: 'sub-sos', code: 'SOS', name: 'Social Studies', scope: 'junior' },
      { id: 'sub-bst', code: 'BST', name: 'Business Studies', scope: 'junior' },
      { id: 'sub-cve', code: 'CVE', name: 'Civic Education', scope: 'all' },
      { id: 'sub-irs', code: 'IRS', name: 'Islamic Religious Studies', scope: 'all' },
      { id: 'sub-yor', code: 'YOR', name: 'Yoruba Language', scope: 'all' },
      { id: 'sub-ict', code: 'ICT', name: 'Computer Studies / ICT', scope: 'junior' },
      { id: 'sub-agr', code: 'AGR', name: 'Agricultural Science', scope: 'junior_sci' },
      { id: 'sub-dpg', code: 'DPG', name: 'Data Processing', scope: 'senior_all' },
      { id: 'sub-phy', code: 'PHY', name: 'Physics', scope: 'senior_sci' },
      { id: 'sub-chm', code: 'CHM', name: 'Chemistry', scope: 'senior_sci' },
      { id: 'sub-bio', code: 'BIO', name: 'Biology', scope: 'senior_sci_core' },
      { id: 'sub-acc', code: 'ACC', name: 'Financial Accounting', scope: 'senior_com' },
      { id: 'sub-com', code: 'COM', name: 'Commerce', scope: 'senior_com' },
      { id: 'sub-eco', code: 'ECO', name: 'Economics', scope: 'senior_com_art' },
      { id: 'sub-gov', code: 'GOV', name: 'Government', scope: 'senior_art' },
      { id: 'sub-lit', code: 'LIT', name: 'Literature-in-English', scope: 'senior_art' },
    ];
    const insertSub = db.prepare('INSERT INTO subjects (id, code, name, is_active) VALUES (?, ?, ?, 1)');
    const insertMap = db.prepare(
      'INSERT OR IGNORE INTO class_subjects (id, class_id, department_id, subject_id) VALUES (?, ?, ?, ?)'
    );

    const juniorIds = ['cls-jss1', 'cls-jss2', 'cls-jss3'];
    const seniorIds = ['cls-ss1', 'cls-ss2', 'cls-ss3'];
    const deptIds = ['dept-science', 'dept-commercial', 'dept-arts'];

    for (const s of subjects) {
      insertSub.run(s.id, s.code, s.name);
      if (s.scope === 'all' || s.scope === 'junior' || s.scope === 'junior_sci') {
        for (const cid of juniorIds) {
          insertMap.run(crypto.randomUUID(), cid, null, s.id);
        }
      }
      if (s.scope === 'all' || s.scope === 'senior_all') {
        for (const cid of seniorIds) {
          for (const did of deptIds) {
            insertMap.run(crypto.randomUUID(), cid, did, s.id);
          }
        }
      }
      if (s.scope === 'senior_sci' || s.scope === 'junior_sci' || s.scope === 'senior_sci_core') {
        for (const cid of seniorIds) {
          insertMap.run(crypto.randomUUID(), cid, 'dept-science', s.id);
        }
      }
      if (s.scope === 'senior_com' || s.scope === 'senior_com_art') {
        for (const cid of seniorIds) {
          insertMap.run(crypto.randomUUID(), cid, 'dept-commercial', s.id);
        }
      }
      if (s.scope === 'senior_art' || s.scope === 'senior_com_art') {
        for (const cid of seniorIds) {
          insertMap.run(crypto.randomUUID(), cid, 'dept-arts', s.id);
        }
      }
    }
  }

  const gradeCount = (db.prepare('SELECT COUNT(*) AS c FROM grading_scales').get() as { c: number }).c;
  if (gradeCount === 0) {
    const scales = [
      { id: 'grd-a1', grade: 'A1', min: 75, max: 100, remark: 'Excellent', order: 1 },
      { id: 'grd-b2', grade: 'B2', min: 70, max: 74, remark: 'Very Good', order: 2 },
      { id: 'grd-b3', grade: 'B3', min: 65, max: 69, remark: 'Good', order: 3 },
      { id: 'grd-c4', grade: 'C4', min: 60, max: 64, remark: 'Credit', order: 4 },
      { id: 'grd-c5', grade: 'C5', min: 55, max: 59, remark: 'Credit', order: 5 },
      { id: 'grd-c6', grade: 'C6', min: 50, max: 54, remark: 'Credit', order: 6 },
      { id: 'grd-d7', grade: 'D7', min: 45, max: 49, remark: 'Pass', order: 7 },
      { id: 'grd-e8', grade: 'E8', min: 40, max: 44, remark: 'Pass', order: 8 },
      { id: 'grd-f9', grade: 'F9', min: 0, max: 39, remark: 'Needs Improvement', order: 9 },
    ];
    const stmt = db.prepare(
      'INSERT INTO grading_scales (id, grade, min_score, max_score, remark, sort_order) VALUES (?, ?, ?, ?, ?, ?)'
    );
    for (const g of scales) {
      stmt.run(g.id, g.grade, g.min, g.max, g.remark, g.order);
    }
  }

  const sessionCount = (db.prepare('SELECT COUNT(*) AS c FROM academic_sessions').get() as { c: number }).c;
  if (sessionCount === 0) {
    const sessId = 'sess-2026-2027';
    db.prepare(
      'INSERT INTO academic_sessions (id, name, start_date, end_date, is_current, is_active, is_closed) VALUES (?, ?, ?, ?, 1, 1, 0)'
    ).run(sessId, '2026/2027', null, null);

    const terms = [
      { id: 'term-2627-1', name: 'First Term', start: null, end: null, current: 0 },
      { id: 'term-2627-2', name: 'Second Term', start: null, end: null, current: 0 },
      { id: 'term-2627-3', name: 'Third Term', start: null, end: null, current: 0 },
    ];
    const insertTerm = db.prepare(
      'INSERT INTO academic_terms (id, session_id, name, start_date, end_date, is_current, is_closed) VALUES (?, ?, ?, ?, ?, ?, 0)'
    );
    for (const t of terms) {
      insertTerm.run(t.id, sessId, t.name, t.start, t.end, t.current);
    }
  }

  const galleryCount = (db.prepare('SELECT COUNT(*) AS c FROM gallery_images').get() as { c: number }).c;
  if (galleryCount === 0) {
    const photos = [
      {
        id: 'gal-school-building',
        title: 'Main School Building & Green House Parade',
        description:
          'Two-storey classroom block and school compound during the Al-Ameen inter-house parade at Agbogangan Area, Oyo.',
        category: 'School Buildings and Environment',
        image_url: '/assets/aistudio/471571484_1145155980548330_6812021025783415484_n_ca1eb8ed.jpg',
        is_featured: 1,
      },
      {
        id: 'gal-ict-lab-practical',
        title: 'ICT Laboratory Practical Session',
        description:
          'Students engaged in guided hands-on computer studies at individual workstations inside the Al-Ameen ICT Laboratory.',
        category: 'Classrooms and Learning Facilities',
        image_url: '/assets/aistudio/474706407_1872459209828425_4015111645827904537_n_2d7a8c57.jpg',
        is_featured: 1,
      },
      {
        id: 'gal-cbt-classroom',
        title: 'Data Processing & CBT Examination Class',
        description:
          'Students completing timed Computer-Based Testing (CBT) and Data Processing exercises under faculty supervision.',
        category: 'Classrooms and Learning Facilities',
        image_url: '/assets/aistudio/474744930_1872459179828428_1766095789902425177_n_91f325cd.jpg',
        is_featured: 1,
      },
      {
        id: 'gal-stadium-outing',
        title: 'Inter-School Cultural & Sports Stadium Outing',
        description:
          'Al-Ameen students and supervising staff seated in the stadium stands during a civic and extracurricular outing.',
        category: 'School Activities and Events',
        image_url: '/assets/aistudio/474889429_1873476743060005_5075269126133314470_n_0c5787a1.jpg',
        is_featured: 1,
      },
      {
        id: 'gal-childrens-day',
        title: "Children's Day Celebration — Al-Ameen Comprehensive High School",
        description:
          "Students and staff representing Al-Ameen Comprehensive High School, Agbogangan, Oyo during the Children's Day programme.",
        category: 'School Activities and Events',
        image_url: '/assets/aistudio/482216136_629971889638111_4624388583602739601_n_e270fbcc.jpg',
        is_featured: 1,
      },
    ];
    const stmt = db.prepare(
      'INSERT INTO gallery_images (id, title, description, category, image_url, is_featured) VALUES (?, ?, ?, ?, ?, ?)'
    );
    for (const p of photos) {
      stmt.run(p.id, p.title, p.description, p.category, p.image_url, p.is_featured);
    }
  }

  const contentCount = (db.prepare('SELECT COUNT(*) AS c FROM website_content').get() as { c: number }).c;
  if (contentCount === 0) {
    const defaults: Record<string, unknown> = {
      school_profile: {
        name: 'Al-Ameen Comprehensive High School',
        location: 'Agbogangan Area, Oyo, Oyo State, Nigeria',
        motto: 'Knowledge and Creativity',
        welcome_headline: 'Nurturing Disciplined Scholars in Knowledge and Creativity',
        welcome_message:
          'Located in the Agbogangan Area of Oyo, Oyo State, Al-Ameen Comprehensive High School provides structured Junior and Senior Secondary education grounded in academic excellence, moral discipline, practical ICT readiness, and creative growth.',
        hero_image_url: '/assets/aistudio/471571484_1145155980548330_6812021025783415484_n_ca1eb8ed.jpg',
        hero_image_caption: 'Al-Ameen Comprehensive High School main two-storey classroom block and school compound, Agbogangan, Oyo.',
      },
      about_content: {
        history:
          'Al-Ameen Comprehensive High School serves families across Agbogangan Area and the wider Oyo community, offering a structured six-year secondary curriculum spanning Junior Secondary (JSS1–JSS3) and Senior Secondary (SS1–SS3) across Science, Commercial, and Arts departments.',
        philosophy:
          'Our educational philosophy unites rigorous classroom instruction, practical technology literacy, character formation, and respectful discipline so every learner builds lasting competence.',
        mission:
          'To deliver accessible, high-standard secondary education that equips students with sound knowledge, moral integrity, and creative problem-solving skills.',
        vision:
          'To stand as a trusted centre of secondary learning in Oyo State, producing disciplined, confident, and well-rounded graduates.',
        values: ['Academic Integrity', 'Discipline & Respect', 'Practical Creativity', 'Moral Responsibility'],
        academic_standards:
          'Continuous evaluation combines two 15-mark Continuous Assessments (CA1 and CA2) with a 70-mark termly Examination, supported by Computer-Based Testing (CBT) practice in our ICT laboratory.',
        discipline_policy:
          'Students observe neat uniform standards, punctuality, respectful conduct toward peers and staff, and conscientious care for school classrooms and laboratories.',
        extracurricular:
          'Inter-house sports parades, civic and Children’s Day celebrations, literary and debating activities, and supervised educational excursions enrich student life beyond classroom walls.',
      },
      management_profiles: [
        {
          role: 'Proprietor',
          name: 'Alhaji Proprietor',
          qualifications: 'Proprietor, Al-Ameen Comprehensive High School',
          message:
            'Welcome to Al-Ameen Comprehensive High School, Agbogangan, Oyo. We are committed to fostering academic excellence, sound moral discipline, and creative development in every student.',
          photo_url: '/assets/aistudio/WhatsApp_Image_2026-07-19_at_1.04.33_PM_17c8bbbd.jpg',
        },
        {
          role: 'Principal',
          name: 'To be updated by School Administration',
          qualifications: 'Academic Head & Chief Administrator',
          message:
            'Education is the passport to the future, for tomorrow belongs to those who prepare for it today. Committed to fostering academic excellence, integrity, and lifelong learning.',
          photo_url: '/assets/aistudio/IMG-20261208-WA0003_a1ea03cc.jpg',
        },
        {
          role: 'Vice Principal',
          name: 'To be updated by School Administration',
          qualifications: 'Academic Operations & Student Welfare',
          message:
            'Discipline is the bridge between goals and accomplishment. Dedicated to cultivating sound moral character, diligence, and holistic student development.',
          photo_url: '/assets/aistudio/FB_IMG_1796882621251_a63fb461.jpg',
        },
      ],
      facilities: [
        {
          id: 'fac-admin-block',
          title: 'School Administrative Block',
          description:
            'Dedicated green-and-white Administrative Block housing leadership, admissions, and academic coordination offices at the heart of the compound.',
          image_url: '/assets/aistudio/32847925_411421969267231_7101994372605935616_n_e1fadeb6.jpg',
          category: 'Administrative Block',
        },
        {
          id: 'fac-building',
          title: 'Main Classroom Block & Compound',
          description:
            'Purpose-built two-storey classroom building and open assembly/parade grounds supporting daily learning and inter-house activities.',
          image_url: '/assets/aistudio/471571484_1145155980548330_6812021025783415484_n_ca1eb8ed.jpg',
          category: 'School Buildings and Environment',
        },
        {
          id: 'fac-ict',
          title: 'ICT & Computer Laboratory',
          description:
            'Dedicated wooden carrel workstations equipped with laptops for Computer Studies, Data Processing, and digital literacy instruction.',
          image_url: '/assets/aistudio/474706407_1872459209828425_4015111645827904537_n_2d7a8c57.jpg',
          category: 'Classrooms and Learning Facilities',
        },
        {
          id: 'fac-cbt',
          title: 'Data Processing & CBT Testing Room',
          description:
            'Structured classroom setup supporting timed Computer-Based Testing (CBT) practice and Data Processing coursework.',
          image_url: '/assets/aistudio/474744930_1872459179828428_1766095789902425177_n_91f325cd.jpg',
          category: 'Classrooms and Learning Facilities',
        },
        {
          id: 'fac-science',
          title: 'Science Laboratory',
          description:
            'Supports practical instruction for Basic Science, Physics, Chemistry, Biology, and Agricultural Science. Official laboratory photograph can be uploaded from the Admin Dashboard.',
          image_url: '',
          category: 'Other School Facilities',
        },
      ],
      contact_info: {
        address: 'Agbogangan Area, Oyo, Oyo State, Nigeria',
        phone: '09150669306',
        email: '',
        whatsapp_number: '',
        facebook_url: 'https://www.facebook.com/profile.php?id=61567707095355',
        map_url: 'https://maps.app.goo.gl/mL9on3KP9MDHkeBa6',
        map_query: 'Agbogangan Area, Oyo, Oyo State, Nigeria',
      },
      academic_settings: {
        promotion_threshold: 50,
        show_class_average_on_report: true,
        attendance_enabled: true,
        ca1_max: 15,
        ca2_max: 15,
        exam_max: 70,
      },
    };

    const insertContent = db.prepare('INSERT INTO website_content (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(defaults)) {
      insertContent.run(k, JSON.stringify(v));
    }
  }

  const annCount = (db.prepare('SELECT COUNT(*) AS c FROM announcements').get() as { c: number }).c;
  if (annCount === 0) {
    const anns = [
      {
        id: 'ann-admissions',
        title: 'Admissions Open for JSS1, JSS2, SS1, and SS2',
        summary:
          'Prospective parents and guardians may submit admission enquiries for JSS1, JSS2, SS1, and SS2 directly via the school admission enquiry channel.',
        body: 'Al-Ameen Comprehensive High School, Agbogangan Area, Oyo is accepting new admission enquiries for JSS1, JSS2, SS1, and SS2. Note that JSS3 and SS3 are non-entry examination classes. Use the Apply for Admission button to reach the School Administration with your class of interest.',
        category: 'Admissions',
        audience: 'public',
        publish_date: '2026-09-01',
      },
      {
        id: 'ann-ict-cbt',
        title: 'ICT Laboratory & Computer-Based Testing (CBT) Readiness',
        summary:
          'Students across Junior and Senior Secondary classes continue weekly practical ICT and CBT assessments in the school computer laboratory.',
        body: 'Our ICT Laboratory supports Data Processing, Microsoft Excel, Database fundamentals, and timed CBT examination practice so students build confidence ahead of external assessments.',
        category: 'Academic',
        audience: 'public',
        publish_date: '2026-10-12',
      },
      {
        id: 'ann-facebook-connect',
        title: 'Follow Official School Updates on Facebook',
        summary:
          'Visit our verified Facebook page for school event photos, community notices, and celebration highlights.',
        body: 'Parents, students, and alumni can stay connected with Al-Ameen Comprehensive High School through our official Facebook page linked in the contact section and website footer.',
        category: 'Events',
        audience: 'public',
        publish_date: '2026-11-05',
      },
    ];
    const insertAnn = db.prepare(
      'INSERT INTO announcements (id, title, summary, body, category, audience, status, publish_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (const a of anns) {
      insertAnn.run(a.id, a.title, a.summary, a.body, a.category, a.audience, 'published', a.publish_date);
    }
  }

  syncSchoolMediaCatalog();
}

function syncSchoolMediaCatalog(): void {
  // Align existing seeded gallery entries with the updated 5-category taxonomy
  const categoryUpdates: Array<[string, string]> = [
    ['gal-school-building', 'School Buildings and Environment'],
    ['gal-ict-lab-practical', 'Classrooms and Learning Facilities'],
    ['gal-cbt-classroom', 'Classrooms and Learning Facilities'],
    ['gal-stadium-outing', 'School Activities and Events'],
    ['gal-childrens-day', 'School Activities and Events'],
  ];
  const updCat = db.prepare('UPDATE gallery_images SET category = ? WHERE id = ?');
  for (const [id, cat] of categoryUpdates) {
    updCat.run(cat, id);
  }

  // Insert newly uploaded school photographs idempotently (no duplicates)
  const newGalleryItems = [
    {
      id: 'gal-admin-block',
      title: 'School Administrative Block',
      description:
        'The green-and-white Administrative Block with arched front veranda, tiled walkway, and school administrative offices.',
      category: 'Administrative Block',
      image_url: '/assets/aistudio/32847925_411421969267231_7101994372605935616_n_e1fadeb6.jpg',
      is_featured: 1,
    },
    {
      id: 'gal-school-gate',
      title: 'Main School Gate & Entrance Compound',
      description:
        'Students arriving through the gated entrance flanked by the school gatehouse and perimeter classroom buildings.',
      category: 'School Buildings and Environment',
      image_url: '/assets/aistudio/33207256_412793532463408_5112272789012742144_n_c9965cc7.jpg',
      is_featured: 1,
    },
    {
      id: 'gal-assembly-compound',
      title: 'Assembly Ground & Administrative Block Overview',
      description:
        'Female students in white hijabs and green uniforms gathered on the school assembly ground in front of the Administrative Block.',
      category: 'School Buildings and Environment',
      image_url: '/assets/aistudio/33216205_412475765828518_8071485134034960384_n_0513bda4.jpg',
      is_featured: 1,
    },
    {
      id: 'gal-assembly-girls',
      title: 'Morning Assembly — Girls Formation & Classroom Block',
      description:
        'Students standing in orderly assembly lines before the classroom block featuring educational wall illustrations.',
      category: 'School Activities and Events',
      image_url: '/assets/aistudio/32944418_411421652600596_3748611799130308608_n_8dba0319.jpg',
      is_featured: 1,
    },
    {
      id: 'gal-assembly-boys',
      title: 'Morning Assembly — Boys Formation',
      description:
        'Male students in green vests and white shirts lined up on the school compound during morning assembly.',
      category: 'School Activities and Events',
      image_url: '/assets/aistudio/33197390_412475795828515_8851175402253582336_n_6f66b7d7.jpg',
      is_featured: 1,
    },
    {
      id: 'gal-school-crest',
      title: 'Official School Crest & Emblem',
      description:
        'Official crest of Al-Ameen Group of Schools, Owode, Oyo showing the crescent and star, open book, pencil, and motto "Knowledge & Creativity".',
      category: 'Other School Facilities',
      image_url: '/assets/aistudio/images_3061cf35.jpg',
      is_featured: 0,
    },
  ];

  const existsStmt = db.prepare('SELECT 1 FROM gallery_images WHERE id = ? OR image_url = ? LIMIT 1');
  const insStmt = db.prepare(
    'INSERT INTO gallery_images (id, title, description, category, image_url, is_featured) VALUES (?, ?, ?, ?, ?, ?)'
  );
  for (const item of newGalleryItems) {
    if (!existsStmt.get(item.id, item.image_url)) {
      insStmt.run(item.id, item.title, item.description, item.category, item.image_url, item.is_featured);
    }
  }

  // Respect any canonical gallery items intentionally removed by administrators
  const dismissedRow = db.prepare("SELECT value FROM website_content WHERE key = 'dismissed_gallery_ids'").get() as
    | { value: string }
    | undefined;
  let dismissedSet = new Set<string>();
  if (dismissedRow?.value) {
    try {
      const parsed = JSON.parse(dismissedRow.value);
      if (Array.isArray(parsed)) {
        dismissedSet = new Set(parsed.map((x) => String(x)));
      }
    } catch {
      // ignore malformed json
    }
  }

  const labInsStmt = db.prepare(
    'INSERT INTO gallery_images (id, title, description, category, image_url, is_featured, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  for (const item of NEW_LAB_FACILITY_GALLERY_ITEMS) {
    if (dismissedSet.has(item.id)) continue;
    if (!existsStmt.get(item.id, item.image_url)) {
      labInsStmt.run(item.id, item.title, item.description, item.category, item.image_url, item.is_featured, item.created_at);
    }
  }

  // Ensure Administrative Block and Laboratory photographs are present in facilities content when unpopulated
  const facRow = db.prepare("SELECT value FROM website_content WHERE key = 'facilities'").get() as
    | { value: string }
    | undefined;
  if (facRow) {
    try {
      let parsed = JSON.parse(facRow.value) as Array<{
        id: string;
        title: string;
        description: string;
        image_url: string;
        category: string;
      }>;
      if (Array.isArray(parsed)) {
        let changed = false;
        if (!parsed.some((f) => f.id === 'fac-admin-block')) {
          parsed = [
            {
              id: 'fac-admin-block',
              title: 'School Administrative Block',
              description:
                'Dedicated green-and-white Administrative Block housing leadership, admissions, and academic coordination offices at the heart of the compound.',
              image_url: '/assets/aistudio/32847925_411421969267231_7101994372605935616_n_e1fadeb6.jpg',
              category: 'Administrative Block',
            },
            ...parsed,
          ];
          changed = true;
        }
        const enriched = enrichFacilitiesContent(parsed);
        if (JSON.stringify(enriched) !== JSON.stringify(parsed)) {
          parsed = enriched;
          changed = true;
        }
        if (changed) {
          db.prepare("UPDATE website_content SET value = ?, updated_at = datetime('now') WHERE key = 'facilities'").run(
            JSON.stringify(parsed)
          );
        }
      }
    } catch {
      // ignore malformed json
    }
  }
}

export function getWebsiteContentMap(): Record<string, unknown> {
  const rows = db.prepare('SELECT key, value FROM website_content').all() as Array<{ key: string; value: string }>;
  const out: Record<string, unknown> = {};
  for (const r of rows) {
    try {
      out[r.key] = JSON.parse(r.value);
    } catch {
      out[r.key] = r.value;
    }
  }
  delete out.dismissed_gallery_ids;
  if (Array.isArray(out.facilities)) {
    out.facilities = enrichFacilitiesContent(out.facilities);
  }
  if (Array.isArray(out.management_profiles)) {
    out.management_profiles = (out.management_profiles as Array<Record<string, unknown>>).map((mp) => {
      if (mp && mp.role === 'Proprietor' && (!mp.photo_url || String(mp.photo_url).trim() === '')) {
        return {
          ...mp,
          name:
            !mp.name || String(mp.name) === 'To be updated by School Administration'
              ? 'Alhaji Proprietor'
              : mp.name,
          qualifications:
            !mp.qualifications || String(mp.qualifications) === 'School Leadership & Governance'
              ? 'Proprietor, Al-Ameen Comprehensive High School'
              : mp.qualifications,
          photo_url: '/assets/aistudio/WhatsApp_Image_2026-07-19_at_1.04.33_PM_17c8bbbd.jpg',
        };
      }
      if (mp && mp.role === 'Principal') {
        const currentMsg = typeof mp.message === 'string' ? mp.message.trim() : '';
        const defaultMsg = 'Education is the passport to the future, for tomorrow belongs to those who prepare for it today. Committed to fostering academic excellence, integrity, and lifelong learning.';
        const currentPhoto = typeof mp.photo_url === 'string' ? mp.photo_url.trim() : '';
        return {
          ...mp,
          message: !currentMsg || currentMsg.includes('uploaded directly') || currentMsg.includes('Official') ? defaultMsg : mp.message,
          photo_url: currentPhoto || '/assets/aistudio/IMG-20261208-WA0003_a1ea03cc.jpg',
        };
      }
      if (mp && mp.role === 'Vice Principal') {
        const currentMsg = typeof mp.message === 'string' ? mp.message.trim() : '';
        const defaultMsg = 'Discipline is the bridge between goals and accomplishment. Dedicated to cultivating sound moral character, diligence, and holistic student development.';
        const currentPhoto = typeof mp.photo_url === 'string' ? mp.photo_url.trim() : '';
        return {
          ...mp,
          message: !currentMsg || currentMsg.includes('uploaded directly') || currentMsg.includes('Official') ? defaultMsg : mp.message,
          photo_url: currentPhoto || '/assets/aistudio/FB_IMG_1796882621251_a63fb461.jpg',
        };
      }
      return mp;
    });
  }
  if (out.contact_info && typeof out.contact_info === 'object' && !Array.isArray(out.contact_info)) {
    const ci = out.contact_info as Record<string, unknown>;
    if (!ci.phone || String(ci.phone).trim() === '') {
      out.contact_info = { ...ci, phone: '09150669306' };
    }
  }
  return out;
}

export function recordAuditLog(params: {
  actorUserId?: string | null;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  details?: string | null;
}): void {
  db.prepare(
    'INSERT INTO audit_logs (id, actor_user_id, actor_name, actor_role, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    crypto.randomUUID(),
    params.actorUserId ?? null,
    params.actorName,
    params.actorRole,
    params.action,
    params.entityType,
    params.entityId ?? null,
    params.details ?? null
  );
}

export function consumeSqliteRateLimit(
  bucketKey: string,
  limit: number,
  windowSeconds: number,
  nowMs = Date.now()
): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  getSqliteDb();
  const windowMs = windowSeconds * 1000;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM rate_limit_buckets WHERE expires_at < ?').run(nowMs - 300_000);
    const existing = db
      .prepare('SELECT attempt_count, expires_at FROM rate_limit_buckets WHERE bucket_key = ?')
      .get(bucketKey) as { attempt_count: number; expires_at: number } | undefined;

    let count = 1;
    let expiresAt = nowMs + windowMs;
    if (!existing || existing.expires_at <= nowMs) {
      db.prepare(
        `INSERT INTO rate_limit_buckets (bucket_key, attempt_count, window_started_at, expires_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET
           attempt_count = 1,
           window_started_at = excluded.window_started_at,
           expires_at = excluded.expires_at`
      ).run(bucketKey, nowMs, expiresAt);
    } else {
      count = existing.attempt_count + 1;
      expiresAt = existing.expires_at;
      db.prepare('UPDATE rate_limit_buckets SET attempt_count = ? WHERE bucket_key = ?').run(count, bucketKey);
    }
    db.exec('COMMIT');

    const allowed = count <= limit;
    const remaining = Math.max(0, limit - count);
    const retryAfterSeconds = allowed ? 0 : Math.max(1, Math.ceil((expiresAt - nowMs) / 1000));
    return { allowed, remaining, retryAfterSeconds };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
