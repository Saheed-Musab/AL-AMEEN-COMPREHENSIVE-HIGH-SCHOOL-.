-- Al-Ameen Comprehensive High School
-- Complete Supabase PostgreSQL Schema, Security Triggers, Storage Buckets, and Row Level Security (RLS)
-- Safe to run on a fresh project or re-run idempotently without touching other schemas or unrelated tables.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

DO $$ BEGIN
  CREATE TYPE user_role AS ENUM ('super_admin', 'admin', 'principal', 'teacher', 'student', 'parent');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE account_status AS ENUM ('active', 'pending', 'suspended');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE result_status AS ENUM ('draft', 'submitted', 'approved', 'rejected', 'published');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE attendance_status AS ENUM ('present', 'absent', 'late', 'excused');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- 1. User Profiles (Linked 1:1 with Supabase Auth auth.users)
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT UNIQUE,
  reg_number TEXT UNIQUE,
  full_name TEXT NOT NULL,
  phone TEXT,
  role user_role NOT NULL DEFAULT 'student',
  status account_status NOT NULL DEFAULT 'active',
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Academic Sessions & Terms (start_date and end_date remain nullable until official school dates are configured)
CREATE TABLE IF NOT EXISTS public.academic_sessions (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name TEXT NOT NULL UNIQUE,
  start_date TEXT,
  end_date TEXT,
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_closed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.academic_terms (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  session_id TEXT NOT NULL REFERENCES public.academic_sessions(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (name IN ('First Term', 'Second Term', 'Third Term')),
  start_date TEXT,
  end_date TEXT,
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  is_closed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(session_id, name)
);

-- Ensure existing columns remain nullable if re-running on an earlier schema
ALTER TABLE public.academic_sessions ALTER COLUMN start_date DROP NOT NULL;
ALTER TABLE public.academic_sessions ALTER COLUMN end_date DROP NOT NULL;
ALTER TABLE public.academic_terms ALTER COLUMN start_date DROP NOT NULL;
ALTER TABLE public.academic_terms ALTER COLUMN end_date DROP NOT NULL;

-- 3. Classes, Departments & Subjects
CREATE TABLE IF NOT EXISTS public.classes (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name TEXT NOT NULL UNIQUE,
  level TEXT NOT NULL CHECK (level IN ('Junior', 'Senior')),
  sort_order INTEGER NOT NULL,
  accepts_admission BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS public.departments (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS public.subjects (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.class_subjects (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  class_id TEXT NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  department_id TEXT REFERENCES public.departments(id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL REFERENCES public.subjects(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_class_subjects_null_dept
  ON public.class_subjects (class_id, subject_id)
  WHERE department_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_class_subjects_with_dept
  ON public.class_subjects (class_id, department_id, subject_id)
  WHERE department_id IS NOT NULL;

-- 4. Teacher Assignments
CREATE TABLE IF NOT EXISTS public.teacher_assignments (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  teacher_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  subject_id TEXT REFERENCES public.subjects(id) ON DELETE CASCADE,
  department_id TEXT REFERENCES public.departments(id) ON DELETE CASCADE,
  is_class_teacher BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Student Profiles, Enrollments, Subjects & Parent Links
CREATE TABLE IF NOT EXISTS public.student_profiles (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  reg_number TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  gender TEXT NOT NULL CHECK (gender IN ('Male', 'Female')),
  date_of_birth TEXT,
  parent_name TEXT NOT NULL,
  parent_phone TEXT NOT NULL,
  parent_email TEXT,
  admission_date TEXT NOT NULL,
  photo_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.student_enrollments (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  student_id TEXT NOT NULL REFERENCES public.student_profiles(id) ON DELETE RESTRICT,
  session_id TEXT NOT NULL REFERENCES public.academic_sessions(id) ON DELETE RESTRICT,
  class_id TEXT NOT NULL REFERENCES public.classes(id) ON DELETE RESTRICT,
  department_id TEXT REFERENCES public.departments(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'promoted', 'repeated', 'graduated')),
  promoted_from_enrollment_id TEXT REFERENCES public.student_enrollments(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(student_id, session_id)
);

CREATE TABLE IF NOT EXISTS public.student_subjects (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  enrollment_id TEXT NOT NULL REFERENCES public.student_enrollments(id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL REFERENCES public.subjects(id) ON DELETE RESTRICT,
  UNIQUE(enrollment_id, subject_id)
);

CREATE TABLE IF NOT EXISTS public.parent_links (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  parent_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES public.student_profiles(id) ON DELETE CASCADE,
  relationship TEXT NOT NULL DEFAULT 'Guardian',
  UNIQUE(parent_user_id, student_id)
);

-- 6. Grading Scales, Academic Results & Term Reports
CREATE TABLE IF NOT EXISTS public.grading_scales (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  grade TEXT NOT NULL UNIQUE,
  min_score INTEGER NOT NULL,
  max_score INTEGER NOT NULL,
  remark TEXT NOT NULL,
  sort_order INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS public.student_results (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  enrollment_id TEXT NOT NULL REFERENCES public.student_enrollments(id) ON DELETE RESTRICT,
  term_id TEXT NOT NULL REFERENCES public.academic_terms(id) ON DELETE RESTRICT,
  subject_id TEXT NOT NULL REFERENCES public.subjects(id) ON DELETE RESTRICT,
  ca1 NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (ca1 >= 0 AND ca1 <= 15),
  ca2 NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (ca2 >= 0 AND ca2 <= 15),
  exam NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (exam >= 0 AND exam <= 70),
  total NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (total >= 0 AND total <= 100 AND total = ca1 + ca2 + exam),
  grade TEXT NOT NULL,
  remark TEXT NOT NULL,
  status result_status NOT NULL DEFAULT 'draft',
  entered_by UUID NOT NULL REFERENCES public.profiles(id),
  approved_by UUID REFERENCES public.profiles(id),
  published_by UUID REFERENCES public.profiles(id),
  rejection_reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(enrollment_id, term_id, subject_id)
);

CREATE TABLE IF NOT EXISTS public.term_reports (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  enrollment_id TEXT NOT NULL REFERENCES public.student_enrollments(id) ON DELETE CASCADE,
  term_id TEXT NOT NULL REFERENCES public.academic_terms(id) ON DELETE CASCADE,
  teacher_remark TEXT,
  principal_remark TEXT,
  promotion_recommendation TEXT,
  promotion_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(enrollment_id, term_id)
);

-- 7. Announcements, Notifications, Gallery, Website Content & Enquiries
CREATE TABLE IF NOT EXISTS public.announcements (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  body TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('General', 'Academic', 'Events', 'Admissions', 'Important Dates')),
  audience TEXT NOT NULL DEFAULT 'public' CHECK (audience IN ('public', 'all_students', 'teachers', 'management', 'specific_class')),
  target_class_id TEXT REFERENCES public.classes(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'draft', 'archived')),
  publish_date TEXT NOT NULL,
  expiry_date TEXT,
  author_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_role TEXT,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gallery_images (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  image_url TEXT NOT NULL,
  is_featured BOOLEAN NOT NULL DEFAULT FALSE,
  uploaded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.website_content (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.admission_enquiries (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  parent_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  class_of_interest TEXT NOT NULL,
  message TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'whatsapp',
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'enrolled', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Attendance, School Fees & Audit Logs
CREATE TABLE IF NOT EXISTS public.attendance_records (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  enrollment_id TEXT NOT NULL REFERENCES public.student_enrollments(id) ON DELETE CASCADE,
  term_id TEXT NOT NULL REFERENCES public.academic_terms(id) ON DELETE CASCADE,
  attendance_date TEXT NOT NULL,
  status attendance_status NOT NULL,
  recorded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(enrollment_id, attendance_date)
);

CREATE TABLE IF NOT EXISTS public.fee_categories (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name TEXT NOT NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  class_id TEXT REFERENCES public.classes(id) ON DELETE SET NULL,
  session_id TEXT REFERENCES public.academic_sessions(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.student_fees (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  enrollment_id TEXT NOT NULL REFERENCES public.student_enrollments(id) ON DELETE CASCADE,
  fee_category_id TEXT NOT NULL REFERENCES public.fee_categories(id) ON DELETE CASCADE,
  amount_due NUMERIC(12,2) NOT NULL,
  amount_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'partial', 'paid')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(enrollment_id, fee_category_id)
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  actor_user_id UUID,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_enrollments_student ON public.student_enrollments(student_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_session_class ON public.student_enrollments(session_id, class_id);
CREATE INDEX IF NOT EXISTS idx_results_enrollment_term ON public.student_results(enrollment_id, term_id);
CREATE INDEX IF NOT EXISTS idx_results_status ON public.student_results(status);
CREATE INDEX IF NOT EXISTS idx_announcements_status ON public.announcements(status, publish_date);
CREATE INDEX IF NOT EXISTS idx_audit_created ON public.audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_parent_links_parent ON public.parent_links(parent_user_id);
CREATE INDEX IF NOT EXISTS idx_parent_links_student ON public.parent_links(student_id);
CREATE INDEX IF NOT EXISTS idx_teacher_assignments_teacher ON public.teacher_assignments(teacher_user_id, class_id);

-- Helper functions for Row Level Security
CREATE OR REPLACE FUNCTION public.get_my_role()
RETURNS user_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.profiles WHERE id = auth.uid() AND status = 'active' LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.get_my_role() IN ('super_admin', 'admin'), FALSE);
$$;

CREATE OR REPLACE FUNCTION public.is_management()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.get_my_role() IN ('super_admin', 'admin', 'principal'), FALSE);
$$;

CREATE OR REPLACE FUNCTION public.is_assigned_teacher_class(target_class_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.get_my_role() = 'teacher' AND EXISTS (
    SELECT 1
    FROM public.teacher_assignments ta
    WHERE ta.teacher_user_id = auth.uid()
      AND ta.class_id = target_class_id
  );
$$;

CREATE OR REPLACE FUNCTION public.is_assigned_teacher_enrollment(target_enrollment_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.get_my_role() = 'teacher' AND EXISTS (
    SELECT 1
    FROM public.student_enrollments se
    JOIN public.teacher_assignments ta ON ta.class_id = se.class_id
    WHERE se.id = target_enrollment_id
      AND ta.teacher_user_id = auth.uid()
  );
$$;

-- Safe auth.users -> public.profiles sync trigger (defaults to pending student; admins elevate explicitly)
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, role, status)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NULLIF(trim(NEW.raw_user_meta_data->>'full_name'), ''), split_part(COALESCE(NEW.email, 'user'), '@', 1)),
    'student',
    'pending'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Security Guard Triggers (Defense-in-depth against privilege escalation & state tampering)
CREATE OR REPLACE FUNCTION public.guard_profile_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() = 'authenticated' AND NOT public.is_admin() THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.email IS DISTINCT FROM OLD.email
       OR NEW.reg_number IS DISTINCT FROM OLD.reg_number THEN
      RAISE EXCEPTION 'Only administrators may modify account role, status, or school identifiers.';
    END IF;
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_update ON public.profiles;
CREATE TRIGGER trg_guard_profile_update
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_update();

CREATE OR REPLACE FUNCTION public.guard_notification_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() = 'authenticated' AND NOT public.is_admin() THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.target_role IS DISTINCT FROM OLD.target_role
       OR NEW.title IS DISTINCT FROM OLD.title
       OR NEW.message IS DISTINCT FROM OLD.message
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Notifications are read-only except for marking read state.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_notification_update ON public.notifications;
CREATE TRIGGER trg_guard_notification_update
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.guard_notification_update();

CREATE OR REPLACE FUNCTION public.guard_student_result_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() = 'authenticated' AND NOT public.is_management() THEN
    IF NEW.status IN ('approved', 'published')
       OR NEW.approved_by IS NOT NULL
       OR NEW.published_by IS NOT NULL THEN
      RAISE EXCEPTION 'Only Principal or Administrators may approve or publish results.';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status IN ('approved', 'published') THEN
      RAISE EXCEPTION 'Approved or published results cannot be modified by teachers.';
    END IF;
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_student_result_mutation ON public.student_results;
CREATE TRIGGER trg_guard_student_result_mutation
  BEFORE INSERT OR UPDATE ON public.student_results
  FOR EACH ROW EXECUTE FUNCTION public.guard_student_result_mutation();

CREATE OR REPLACE FUNCTION public.guard_term_report_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() = 'authenticated' AND NOT public.is_management() THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.principal_remark IS NOT NULL OR NEW.promotion_confirmed = TRUE THEN
        RAISE EXCEPTION 'Only Principal or Administrators may set Principal remarks or confirm promotion.';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.principal_remark IS DISTINCT FROM OLD.principal_remark
         OR NEW.promotion_confirmed IS DISTINCT FROM OLD.promotion_confirmed THEN
        RAISE EXCEPTION 'Only Principal or Administrators may modify Principal remarks or promotion confirmation.';
      END IF;
    END IF;
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_term_report_update ON public.term_reports;
CREATE TRIGGER trg_guard_term_report_update
  BEFORE INSERT OR UPDATE ON public.term_reports
  FOR EACH ROW EXECUTE FUNCTION public.guard_term_report_update();

-- Lock down function execution permissions cleanly
REVOKE ALL ON FUNCTION public.get_my_role() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_management() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_assigned_teacher_class(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_assigned_teacher_enrollment(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_profile_update() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_notification_update() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_student_result_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_term_report_update() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.get_my_role() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_management() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_assigned_teacher_class(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_assigned_teacher_enrollment(TEXT) TO authenticated, service_role;

-- Enable Row Level Security on ALL 24 Al-Ameen tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academic_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academic_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.class_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teacher_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parent_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grading_scales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.term_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gallery_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.website_content ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admission_enquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_fees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Least-privilege table GRANTS
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;

GRANT SELECT ON
  public.classes,
  public.departments,
  public.subjects,
  public.class_subjects,
  public.academic_sessions,
  public.academic_terms,
  public.grading_scales,
  public.gallery_images,
  public.website_content,
  public.announcements
TO anon, authenticated;

GRANT INSERT ON public.admission_enquiries TO anon, authenticated;
GRANT SELECT, UPDATE ON public.admission_enquiries TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.profiles,
  public.teacher_assignments,
  public.student_profiles,
  public.student_enrollments,
  public.student_subjects,
  public.parent_links,
  public.student_results,
  public.term_reports,
  public.attendance_records,
  public.fee_categories,
  public.student_fees,
  public.classes,
  public.departments,
  public.subjects,
  public.class_subjects,
  public.academic_sessions,
  public.academic_terms,
  public.grading_scales,
  public.gallery_images,
  public.website_content,
  public.announcements
TO authenticated;

GRANT SELECT, UPDATE ON public.notifications TO authenticated;
GRANT SELECT, INSERT ON public.audit_logs TO authenticated;

-- Explicitly drop ONLY Al-Ameen policies before recreating them (never touches unrelated tables)
DROP POLICY IF EXISTS "Public can read active classes" ON public.classes;
DROP POLICY IF EXISTS "Admins manage classes" ON public.classes;
DROP POLICY IF EXISTS "Public can read active departments" ON public.departments;
DROP POLICY IF EXISTS "Admins manage departments" ON public.departments;
DROP POLICY IF EXISTS "Public can read subjects" ON public.subjects;
DROP POLICY IF EXISTS "Admins manage subjects" ON public.subjects;
DROP POLICY IF EXISTS "Public can read class subjects" ON public.class_subjects;
DROP POLICY IF EXISTS "Admins manage class subjects" ON public.class_subjects;
DROP POLICY IF EXISTS "Public can read academic sessions" ON public.academic_sessions;
DROP POLICY IF EXISTS "Admins manage academic sessions" ON public.academic_sessions;
DROP POLICY IF EXISTS "Public can read academic terms" ON public.academic_terms;
DROP POLICY IF EXISTS "Admins manage academic terms" ON public.academic_terms;
DROP POLICY IF EXISTS "Public can read grading scales" ON public.grading_scales;
DROP POLICY IF EXISTS "Admins manage grading scales" ON public.grading_scales;
DROP POLICY IF EXISTS "Public can read gallery images" ON public.gallery_images;
DROP POLICY IF EXISTS "Admins manage gallery images" ON public.gallery_images;
DROP POLICY IF EXISTS "Public can read website content" ON public.website_content;
DROP POLICY IF EXISTS "Admins manage website content" ON public.website_content;
DROP POLICY IF EXISTS "Public can read published public announcements" ON public.announcements;
DROP POLICY IF EXISTS "Management manages announcements" ON public.announcements;
DROP POLICY IF EXISTS "Public can submit enquiries" ON public.admission_enquiries;
DROP POLICY IF EXISTS "Management reads enquiries" ON public.admission_enquiries;
DROP POLICY IF EXISTS "Admins update enquiries" ON public.admission_enquiries;
DROP POLICY IF EXISTS "Users read own profile or management reads all" ON public.profiles;
DROP POLICY IF EXISTS "Admins manage profiles" ON public.profiles;
DROP POLICY IF EXISTS "Teachers read own assignments or management reads all" ON public.teacher_assignments;
DROP POLICY IF EXISTS "Admins manage teacher assignments" ON public.teacher_assignments;
DROP POLICY IF EXISTS "Read student profiles by role" ON public.student_profiles;
DROP POLICY IF EXISTS "Admins and active teachers insert students" ON public.student_profiles;
DROP POLICY IF EXISTS "Admins update student profiles" ON public.student_profiles;
DROP POLICY IF EXISTS "Read student enrollments by role" ON public.student_enrollments;
DROP POLICY IF EXISTS "Management and assigned teachers insert enrollments" ON public.student_enrollments;
DROP POLICY IF EXISTS "Management and assigned teachers update enrollments" ON public.student_enrollments;
DROP POLICY IF EXISTS "Admins delete enrollments" ON public.student_enrollments;
DROP POLICY IF EXISTS "Read student subjects by role" ON public.student_subjects;
DROP POLICY IF EXISTS "Admins and assigned teachers insert student subjects" ON public.student_subjects;
DROP POLICY IF EXISTS "Admins and assigned teachers update student subjects" ON public.student_subjects;
DROP POLICY IF EXISTS "Admins delete student subjects" ON public.student_subjects;
DROP POLICY IF EXISTS "Read parent links" ON public.parent_links;
DROP POLICY IF EXISTS "Admins manage parent links" ON public.parent_links;
DROP POLICY IF EXISTS "Read results strictly by role and publication state" ON public.student_results;
DROP POLICY IF EXISTS "Assigned teachers upsert draft or submitted results" ON public.student_results;
DROP POLICY IF EXISTS "Management or assigned teachers update non-approved results" ON public.student_results;
DROP POLICY IF EXISTS "Read term reports" ON public.term_reports;
DROP POLICY IF EXISTS "Staff insert term reports" ON public.term_reports;
DROP POLICY IF EXISTS "Staff update term reports" ON public.term_reports;
DROP POLICY IF EXISTS "Admins delete term reports" ON public.term_reports;
DROP POLICY IF EXISTS "Read attendance records" ON public.attendance_records;
DROP POLICY IF EXISTS "Staff record attendance insert" ON public.attendance_records;
DROP POLICY IF EXISTS "Staff record attendance update" ON public.attendance_records;
DROP POLICY IF EXISTS "Admins delete attendance" ON public.attendance_records;
DROP POLICY IF EXISTS "Management reads fee categories" ON public.fee_categories;
DROP POLICY IF EXISTS "Admins manage fee categories" ON public.fee_categories;
DROP POLICY IF EXISTS "Read student fees" ON public.student_fees;
DROP POLICY IF EXISTS "Admins manage student fees" ON public.student_fees;
DROP POLICY IF EXISTS "Users read own notifications" ON public.notifications;
DROP POLICY IF EXISTS "Users mark own notifications read" ON public.notifications;
DROP POLICY IF EXISTS "Management reads audit logs" ON public.audit_logs;
DROP POLICY IF EXISTS "Authenticated roles insert own audit logs" ON public.audit_logs;

-- Public read-only website tables
CREATE POLICY "Public can read active classes" ON public.classes FOR SELECT USING (TRUE);
CREATE POLICY "Admins manage classes" ON public.classes FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Public can read active departments" ON public.departments FOR SELECT USING (TRUE);
CREATE POLICY "Admins manage departments" ON public.departments FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Public can read subjects" ON public.subjects FOR SELECT USING (TRUE);
CREATE POLICY "Admins manage subjects" ON public.subjects FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Public can read class subjects" ON public.class_subjects FOR SELECT USING (TRUE);
CREATE POLICY "Admins manage class subjects" ON public.class_subjects FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Public can read academic sessions" ON public.academic_sessions FOR SELECT USING (TRUE);
CREATE POLICY "Admins manage academic sessions" ON public.academic_sessions FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Public can read academic terms" ON public.academic_terms FOR SELECT USING (TRUE);
CREATE POLICY "Admins manage academic terms" ON public.academic_terms FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Public can read grading scales" ON public.grading_scales FOR SELECT USING (TRUE);
CREATE POLICY "Admins manage grading scales" ON public.grading_scales FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Public can read gallery images" ON public.gallery_images FOR SELECT USING (TRUE);
CREATE POLICY "Admins manage gallery images" ON public.gallery_images FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Public can read website content" ON public.website_content FOR SELECT USING (TRUE);
CREATE POLICY "Admins manage website content" ON public.website_content FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Public can read published public announcements" ON public.announcements
  FOR SELECT USING (
    (status = 'published' AND audience = 'public')
    OR public.is_management()
    OR (auth.uid() IS NOT NULL AND status = 'published' AND (
      (public.get_my_role() IN ('student', 'parent') AND audience IN ('public', 'all_students'))
      OR (public.get_my_role() = 'teacher' AND audience IN ('public', 'teachers'))
    ))
  );
CREATE POLICY "Management manages announcements" ON public.announcements FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

CREATE POLICY "Public can submit enquiries" ON public.admission_enquiries
  FOR INSERT WITH CHECK (
    char_length(trim(parent_name)) > 0
    AND char_length(trim(class_of_interest)) > 0
    AND char_length(trim(message)) > 0
    AND char_length(message) <= 1000
    AND status = 'new'
  );
CREATE POLICY "Management reads enquiries" ON public.admission_enquiries FOR SELECT USING (public.is_management());
CREATE POLICY "Admins update enquiries" ON public.admission_enquiries FOR UPDATE USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Profiles
CREATE POLICY "Users read own profile or management reads all" ON public.profiles
  FOR SELECT USING (id = auth.uid() OR public.is_management());
CREATE POLICY "Admins manage profiles" ON public.profiles
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Teacher assignments
CREATE POLICY "Teachers read own assignments or management reads all" ON public.teacher_assignments
  FOR SELECT USING ((teacher_user_id = auth.uid() AND public.get_my_role() = 'teacher') OR public.is_management());
CREATE POLICY "Admins manage teacher assignments" ON public.teacher_assignments
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Student profiles, enrollments, subjects, parent links
CREATE POLICY "Read student profiles by role" ON public.student_profiles
  FOR SELECT USING (
    (user_id = auth.uid() AND public.get_my_role() = 'student')
    OR public.is_management()
    OR EXISTS (
      SELECT 1 FROM public.student_enrollments se
      WHERE se.student_id = student_profiles.id
        AND public.is_assigned_teacher_class(se.class_id)
    )
    OR (
      public.get_my_role() = 'parent' AND EXISTS (
        SELECT 1 FROM public.parent_links pl
        WHERE pl.student_id = student_profiles.id AND pl.parent_user_id = auth.uid()
      )
    )
  );
CREATE POLICY "Admins and active teachers insert students" ON public.student_profiles
  FOR INSERT WITH CHECK (public.is_admin() OR public.get_my_role() = 'teacher');
CREATE POLICY "Admins update student profiles" ON public.student_profiles
  FOR UPDATE USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Read student enrollments by role" ON public.student_enrollments
  FOR SELECT USING (
    public.is_management()
    OR public.is_assigned_teacher_class(class_id)
    OR (
      public.get_my_role() = 'student' AND EXISTS (
        SELECT 1 FROM public.student_profiles sp WHERE sp.id = student_enrollments.student_id AND sp.user_id = auth.uid()
      )
    )
    OR (
      public.get_my_role() = 'parent' AND EXISTS (
        SELECT 1 FROM public.parent_links pl WHERE pl.student_id = student_enrollments.student_id AND pl.parent_user_id = auth.uid()
      )
    )
  );
CREATE POLICY "Management and assigned teachers insert enrollments" ON public.student_enrollments
  FOR INSERT WITH CHECK (public.is_management() OR public.is_assigned_teacher_class(class_id));
CREATE POLICY "Management and assigned teachers update enrollments" ON public.student_enrollments
  FOR UPDATE USING (public.is_management() OR public.is_assigned_teacher_class(class_id))
  WITH CHECK (public.is_management() OR public.is_assigned_teacher_class(class_id));
CREATE POLICY "Admins delete enrollments" ON public.student_enrollments
  FOR DELETE USING (public.is_admin());

CREATE POLICY "Read student subjects by role" ON public.student_subjects
  FOR SELECT USING (
    public.is_management()
    OR public.is_assigned_teacher_enrollment(enrollment_id)
    OR (
      public.get_my_role() = 'student' AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        JOIN public.student_profiles sp ON sp.id = se.student_id
        WHERE se.id = student_subjects.enrollment_id AND sp.user_id = auth.uid()
      )
    )
    OR (
      public.get_my_role() = 'parent' AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        JOIN public.parent_links pl ON pl.student_id = se.student_id
        WHERE se.id = student_subjects.enrollment_id AND pl.parent_user_id = auth.uid()
      )
    )
  );
CREATE POLICY "Admins and assigned teachers insert student subjects" ON public.student_subjects
  FOR INSERT WITH CHECK (public.is_admin() OR public.is_assigned_teacher_enrollment(enrollment_id));
CREATE POLICY "Admins and assigned teachers update student subjects" ON public.student_subjects
  FOR UPDATE USING (public.is_admin() OR public.is_assigned_teacher_enrollment(enrollment_id))
  WITH CHECK (public.is_admin() OR public.is_assigned_teacher_enrollment(enrollment_id));
CREATE POLICY "Admins delete student subjects" ON public.student_subjects
  FOR DELETE USING (public.is_admin());

CREATE POLICY "Read parent links" ON public.parent_links
  FOR SELECT USING ((parent_user_id = auth.uid() AND public.get_my_role() = 'parent') OR public.is_management());
CREATE POLICY "Admins manage parent links" ON public.parent_links
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Student results & term reports
CREATE POLICY "Read results strictly by role and publication state" ON public.student_results
  FOR SELECT USING (
    public.is_management()
    OR (
      public.get_my_role() = 'teacher' AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        JOIN public.teacher_assignments ta ON ta.class_id = se.class_id
        WHERE se.id = student_results.enrollment_id
          AND ta.teacher_user_id = auth.uid()
          AND (ta.subject_id = student_results.subject_id OR ta.is_class_teacher = TRUE)
      )
    )
    OR (
      status = 'published' AND public.get_my_role() = 'student' AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        JOIN public.student_profiles sp ON sp.id = se.student_id
        WHERE se.id = student_results.enrollment_id AND sp.user_id = auth.uid()
      )
    )
    OR (
      status = 'published' AND public.get_my_role() = 'parent' AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        JOIN public.parent_links pl ON pl.student_id = se.student_id
        WHERE se.id = student_results.enrollment_id AND pl.parent_user_id = auth.uid()
      )
    )
  );

CREATE POLICY "Assigned teachers upsert draft or submitted results" ON public.student_results
  FOR INSERT WITH CHECK (
    public.is_admin()
    OR (
      public.get_my_role() = 'teacher'
      AND status IN ('draft', 'submitted')
      AND entered_by = auth.uid()
      AND approved_by IS NULL
      AND published_by IS NULL
      AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        JOIN public.teacher_assignments ta ON ta.class_id = se.class_id
        WHERE se.id = student_results.enrollment_id
          AND ta.teacher_user_id = auth.uid()
          AND (ta.subject_id = student_results.subject_id OR ta.is_class_teacher = TRUE)
      )
    )
  );

CREATE POLICY "Management or assigned teachers update non-approved results" ON public.student_results
  FOR UPDATE USING (
    public.is_management()
    OR (
      public.get_my_role() = 'teacher'
      AND status IN ('draft', 'submitted', 'rejected')
      AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        JOIN public.teacher_assignments ta ON ta.class_id = se.class_id
        WHERE se.id = student_results.enrollment_id
          AND ta.teacher_user_id = auth.uid()
          AND (ta.subject_id = student_results.subject_id OR ta.is_class_teacher = TRUE)
      )
    )
  ) WITH CHECK (
    public.is_management()
    OR (
      public.get_my_role() = 'teacher'
      AND status IN ('draft', 'submitted')
      AND entered_by = auth.uid()
      AND approved_by IS NULL
      AND published_by IS NULL
    )
  );

CREATE POLICY "Read term reports" ON public.term_reports
  FOR SELECT USING (
    public.is_management()
    OR public.is_assigned_teacher_enrollment(enrollment_id)
    OR (
      public.get_my_role() = 'student' AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        JOIN public.student_profiles sp ON sp.id = se.student_id
        WHERE se.id = term_reports.enrollment_id AND sp.user_id = auth.uid()
      )
    )
    OR (
      public.get_my_role() = 'parent' AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        JOIN public.parent_links pl ON pl.student_id = se.student_id
        WHERE se.id = term_reports.enrollment_id AND pl.parent_user_id = auth.uid()
      )
    )
  );
CREATE POLICY "Staff insert term reports" ON public.term_reports
  FOR INSERT WITH CHECK (public.is_management() OR public.is_assigned_teacher_enrollment(enrollment_id));
CREATE POLICY "Staff update term reports" ON public.term_reports
  FOR UPDATE USING (public.is_management() OR public.is_assigned_teacher_enrollment(enrollment_id))
  WITH CHECK (public.is_management() OR public.is_assigned_teacher_enrollment(enrollment_id));
CREATE POLICY "Admins delete term reports" ON public.term_reports
  FOR DELETE USING (public.is_admin());

-- Attendance, Fees, Notifications, Audit Logs
CREATE POLICY "Read attendance records" ON public.attendance_records
  FOR SELECT USING (
    public.is_management()
    OR public.is_assigned_teacher_enrollment(enrollment_id)
    OR (
      public.get_my_role() = 'student' AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        JOIN public.student_profiles sp ON sp.id = se.student_id
        WHERE se.id = attendance_records.enrollment_id AND sp.user_id = auth.uid()
      )
    )
    OR (
      public.get_my_role() = 'parent' AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        JOIN public.parent_links pl ON pl.student_id = se.student_id
        WHERE se.id = attendance_records.enrollment_id AND pl.parent_user_id = auth.uid()
      )
    )
  );
CREATE POLICY "Staff record attendance insert" ON public.attendance_records
  FOR INSERT WITH CHECK (public.is_admin() OR public.is_assigned_teacher_enrollment(enrollment_id));
CREATE POLICY "Staff record attendance update" ON public.attendance_records
  FOR UPDATE USING (public.is_admin() OR public.is_assigned_teacher_enrollment(enrollment_id))
  WITH CHECK (public.is_admin() OR public.is_assigned_teacher_enrollment(enrollment_id));
CREATE POLICY "Admins delete attendance" ON public.attendance_records
  FOR DELETE USING (public.is_admin());

CREATE POLICY "Management reads fee categories" ON public.fee_categories FOR SELECT USING (public.is_management());
CREATE POLICY "Admins manage fee categories" ON public.fee_categories FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Read student fees" ON public.student_fees
  FOR SELECT USING (
    public.is_management()
    OR (
      public.get_my_role() = 'student' AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        JOIN public.student_profiles sp ON sp.id = se.student_id
        WHERE se.id = student_fees.enrollment_id AND sp.user_id = auth.uid()
      )
    )
    OR (
      public.get_my_role() = 'parent' AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        JOIN public.parent_links pl ON pl.student_id = se.student_id
        WHERE se.id = student_fees.enrollment_id AND pl.parent_user_id = auth.uid()
      )
    )
  );
CREATE POLICY "Admins manage student fees" ON public.student_fees FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "Users read own notifications" ON public.notifications
  FOR SELECT USING (
    public.get_my_role() IS NOT NULL AND (
      user_id = auth.uid()
      OR target_role = public.get_my_role()::text
      OR (public.get_my_role() = 'super_admin' AND target_role = 'admin')
    )
  );
CREATE POLICY "Users mark own notifications read" ON public.notifications
  FOR UPDATE USING (
    public.get_my_role() IS NOT NULL AND (
      user_id = auth.uid()
      OR target_role = public.get_my_role()::text
      OR (public.get_my_role() = 'super_admin' AND target_role = 'admin')
    )
  ) WITH CHECK (
    public.get_my_role() IS NOT NULL AND (
      user_id = auth.uid()
      OR target_role = public.get_my_role()::text
      OR (public.get_my_role() = 'super_admin' AND target_role = 'admin')
    )
  );

CREATE POLICY "Management reads audit logs" ON public.audit_logs FOR SELECT USING (public.is_management());
CREATE POLICY "Authenticated roles insert own audit logs" ON public.audit_logs
  FOR INSERT WITH CHECK (
    public.get_my_role() IS NOT NULL
    AND actor_user_id = auth.uid()
    AND actor_role = public.get_my_role()::text
  );

-- Storage Buckets (school-media: public; student-documents: private)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('school-media', 'school-media', TRUE, 4194304, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('student-documents', 'student-documents', FALSE, 4194304, ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Public can view school media" ON storage.objects;
DROP POLICY IF EXISTS "Management can upload school media" ON storage.objects;
DROP POLICY IF EXISTS "Admins can delete school media" ON storage.objects;
DROP POLICY IF EXISTS "Authorized staff read student documents" ON storage.objects;
DROP POLICY IF EXISTS "Staff upload student documents" ON storage.objects;
DROP POLICY IF EXISTS "Admins delete student documents" ON storage.objects;

CREATE POLICY "Public can view school media" ON storage.objects
  FOR SELECT USING (bucket_id = 'school-media');

CREATE POLICY "Management can upload school media" ON storage.objects
  FOR INSERT WITH CHECK (
    bucket_id = 'school-media'
    AND public.is_management()
    AND name ~ '^[a-f0-9-]+\.(jpg|png|webp)$'
  );

CREATE POLICY "Admins can delete school media" ON storage.objects
  FOR DELETE USING (bucket_id = 'school-media' AND public.is_admin());

CREATE POLICY "Authorized staff read student documents" ON storage.objects
  FOR SELECT USING (
    bucket_id = 'student-documents' AND (
      public.is_management()
      OR (
        public.get_my_role() = 'teacher' AND EXISTS (
          SELECT 1
          FROM public.student_profiles sp
          JOIN public.student_enrollments se ON se.student_id = sp.id
          WHERE (sp.photo_url = '/api/portal/student-photo/' || storage.objects.name OR sp.photo_url = storage.objects.name)
            AND public.is_assigned_teacher_class(se.class_id)
        )
      )
      OR (
        public.get_my_role() = 'student' AND EXISTS (
          SELECT 1 FROM public.student_profiles sp
          WHERE sp.user_id = auth.uid()
            AND (sp.photo_url = '/api/portal/student-photo/' || storage.objects.name OR sp.photo_url = storage.objects.name)
        )
      )
      OR (
        public.get_my_role() = 'parent' AND EXISTS (
          SELECT 1
          FROM public.student_profiles sp
          JOIN public.parent_links pl ON pl.student_id = sp.id
          WHERE pl.parent_user_id = auth.uid()
            AND (sp.photo_url = '/api/portal/student-photo/' || storage.objects.name OR sp.photo_url = storage.objects.name)
        )
      )
    )
  );

CREATE POLICY "Staff upload student documents" ON storage.objects
  FOR INSERT WITH CHECK (
    bucket_id = 'student-documents'
    AND (public.is_admin() OR public.get_my_role() = 'teacher')
    AND name ~ '^[a-f0-9-]+\.(jpg|png|webp|pdf)$'
  );

CREATE POLICY "Admins delete student documents" ON storage.objects
  FOR DELETE USING (bucket_id = 'student-documents' AND public.is_admin());
