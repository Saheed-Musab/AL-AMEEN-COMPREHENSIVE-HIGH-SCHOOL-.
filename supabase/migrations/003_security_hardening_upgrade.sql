-- Al-Ameen Comprehensive High School
-- Migration 003: Comprehensive Security Hardening Upgrade (Production Ready - Corrected)
--
-- Security Enhancements:
-- 1. PROFILE PRIVILEGE SECURITY & CONCURRENCY-SAFE SUPER ADMIN PROTECTION:
--    - Profile BEFORE INSERT trigger blocks ordinary admins from creating admin or super_admin accounts.
--    - Profile BEFORE UPDATE trigger blocks ordinary admins from promoting any account to admin or super_admin.
--    - Profile BEFORE DELETE trigger protects super_admin and peer admin accounts from ordinary admin deletion.
--    - Only an active Super Administrator can grant, modify, or revoke super_admin privileges.
--    - Deletion, demotion, suspension, or status modification of the last active super_admin is serialized
--      with advisory transaction locks and row-level locks on remaining active super administrators.
--    - Inactive accounts cannot act as active roles.
--
-- 2. MANAGEMENT-ONLY STUDENT & ENROLLMENT CREATION:
--    - Dropped all obsolete permissive policies from Migration 001 that allowed teachers to insert students or enrollments.
--    - Student creation, profile updating, and class enrollment placement are restricted strictly to management (is_management()).
--
-- 3. RESULT SECURITY, WORKFLOW ENFORCEMENT & CONFIGURED SCORE LIMITS:
--    - CA1, CA2, Exam, and Total scores are strictly validated against schema check constraints (0-15, 0-15, 0-70, 0-100).
--    - Results identity fields (enrollment_id, subject_id, term_id, entered_by) are immutable after creation for ALL roles (including management).
--    - Teachers are strictly limited to their explicitly assigned subject and class (blanket class teacher exceptions removed).
--    - Enforces valid status transitions: draft <-> submitted; rejected -> draft/submitted; approved -> published. Direct publication without approval is prevented.
--
-- 4. HARDENED SECURITY DEFINER FUNCTIONS (SET search_path = ''):
--    - Every SECURITY DEFINER function pins an empty search path with fully-qualified object names to prevent CWE-426.
--    - Public execution privileges are revoked and granted strictly to intended database roles.
--    - Uses valid PostgreSQL COALESCE, TRIM, and EXISTS syntax without invalid schema qualifications.
--
-- 5. COMPREHENSIVE RLS CLEANUP & RECURSION PREVENTION ACROSS ALL 24 TABLES:
--    - Exhaustively drops all pre-existing policies on all 24 application tables and storage.objects before recreating hardened policies.
--
-- 6. PRIVATE STUDENT DOCUMENT STORAGE AUTHORIZATION:
--    - Unambiguous folder-based ownership resolution (`<student_id>/filename` or `<reg_number>/filename`). Wildcards removed.
--    - Teacher document upload restricted to assigned students with verified folder structure and NULL-safe role checks.
--
-- 7. AUDIT TRAIL IMMUTABILITY & TRUNCATE REVOCATION:
--    - Trigger prevents any UPDATE or DELETE operations on public.audit_logs. TRUNCATE revoked from authenticated roles.

-- ============================================================================
-- SECTION 1: ROLE & PERMISSION HELPER FUNCTIONS (SET search_path = '')
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_my_role()
RETURNS public.user_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p.role
  FROM public.profiles p
  WHERE p.id = auth.uid()
    AND p.status = 'active'::public.account_status
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(public.get_my_role() = 'super_admin'::public.user_role, FALSE);
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(public.get_my_role() IN ('super_admin'::public.user_role, 'admin'::public.user_role), FALSE);
$$;

CREATE OR REPLACE FUNCTION public.is_management()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(public.get_my_role() IN ('super_admin'::public.user_role, 'admin'::public.user_role, 'principal'::public.user_role), FALSE);
$$;

-- Non-recursive student profile resolver requiring active status
CREATE OR REPLACE FUNCTION public.get_my_student_profile_id()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT sp.id
  FROM public.student_profiles sp
  JOIN public.profiles p ON p.id = sp.user_id
  WHERE p.id = auth.uid()
    AND p.status = 'active'::public.account_status
    AND p.role = 'student'::public.user_role
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_parent_of_student(target_student_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.get_my_role() = 'parent'::public.user_role AND EXISTS (
    SELECT 1
    FROM public.parent_links pl
    WHERE pl.parent_user_id = auth.uid()
      AND pl.student_id = target_student_id
  );
$$;

CREATE OR REPLACE FUNCTION public.is_parent_of_enrollment(target_enrollment_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.get_my_role() = 'parent'::public.user_role AND EXISTS (
    SELECT 1
    FROM public.student_enrollments se
    JOIN public.parent_links pl ON pl.student_id = se.student_id
    WHERE se.id = target_enrollment_id
      AND pl.parent_user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_teacher_assigned_to_student(target_student_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.get_my_role() = 'teacher'::public.user_role AND EXISTS (
    SELECT 1
    FROM public.student_enrollments se
    JOIN public.teacher_assignments ta ON ta.class_id = se.class_id
    WHERE se.student_id = target_student_id
      AND ta.teacher_user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_assigned_teacher_class(target_class_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.get_my_role() = 'teacher'::public.user_role AND EXISTS (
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
SET search_path = ''
AS $$
  SELECT public.get_my_role() = 'teacher'::public.user_role AND EXISTS (
    SELECT 1
    FROM public.student_enrollments se
    JOIN public.teacher_assignments ta ON ta.class_id = se.class_id
    WHERE se.id = target_enrollment_id
      AND ta.teacher_user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_class_teacher_for_class(target_class_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.get_my_role() = 'teacher'::public.user_role AND EXISTS (
    SELECT 1
    FROM public.teacher_assignments ta
    WHERE ta.teacher_user_id = auth.uid()
      AND ta.class_id = target_class_id
      AND ta.is_class_teacher = TRUE
  );
$$;

CREATE OR REPLACE FUNCTION public.is_class_teacher_for_enrollment(target_enrollment_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.get_my_role() = 'teacher'::public.user_role AND EXISTS (
    SELECT 1
    FROM public.student_enrollments se
    JOIN public.teacher_assignments ta ON ta.class_id = se.class_id
    WHERE se.id = target_enrollment_id
      AND ta.teacher_user_id = auth.uid()
      AND ta.is_class_teacher = TRUE
  );
$$;

-- Strict subject assignment check (blanket class teacher exception removed for subject results)
CREATE OR REPLACE FUNCTION public.is_assigned_teacher_result(target_enrollment_id TEXT, target_subject_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.get_my_role() = 'teacher'::public.user_role AND EXISTS (
    SELECT 1
    FROM public.student_enrollments se
    JOIN public.teacher_assignments ta ON ta.class_id = se.class_id
    WHERE se.id = target_enrollment_id
      AND ta.teacher_user_id = auth.uid()
      AND ta.subject_id = target_subject_id
  );
$$;

-- Unambiguous Student Document Resolver (Exact folder / path segment matching)
CREATE OR REPLACE FUNCTION public.can_access_student_document(object_name TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  first_segment TEXT;
  target_student_id TEXT;
  path_parts TEXT[];
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN FALSE;
  END IF;

  v_role := public.get_my_role();

  IF v_role IN ('super_admin'::public.user_role, 'admin'::public.user_role, 'principal'::public.user_role) THEN
    RETURN TRUE;
  END IF;

  path_parts := string_to_array(object_name, '/');
  IF array_length(path_parts, 1) < 2 THEN
    RETURN FALSE;
  END IF;

  first_segment := path_parts[1];

  -- Exact unambiguous lookup by student ID or registration number
  SELECT sp.id INTO target_student_id
  FROM public.student_profiles sp
  WHERE sp.id = first_segment
     OR sp.reg_number = first_segment
     OR replace(sp.reg_number, '/', '_') = first_segment
     OR replace(sp.reg_number, '/', '-') = first_segment
  LIMIT 1;

  IF target_student_id IS NULL THEN
    RETURN FALSE;
  END IF;

  IF v_role = 'student'::public.user_role THEN
    RETURN EXISTS (
      SELECT 1 FROM public.student_profiles sp
      WHERE sp.id = target_student_id
        AND sp.user_id = v_uid
    );
  END IF;

  IF v_role = 'parent'::public.user_role THEN
    RETURN EXISTS (
      SELECT 1 FROM public.parent_links pl
      WHERE pl.parent_user_id = v_uid
        AND pl.student_id = target_student_id
    );
  END IF;

  IF v_role = 'teacher'::public.user_role THEN
    RETURN EXISTS (
      SELECT 1 FROM public.student_enrollments se
      JOIN public.teacher_assignments ta ON ta.class_id = se.class_id
      WHERE se.student_id = target_student_id
        AND ta.teacher_user_id = v_uid
    );
  END IF;

  RETURN FALSE;
END;
$$;

-- Teacher Upload Document Resolver with NULL-safe role check & exact folder matching
CREATE OR REPLACE FUNCTION public.can_teacher_upload_student_document(object_name TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID;
  first_segment TEXT;
  target_student_id TEXT;
  path_parts TEXT[];
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR public.get_my_role() IS DISTINCT FROM 'teacher'::public.user_role THEN
    RETURN FALSE;
  END IF;

  path_parts := string_to_array(object_name, '/');
  IF array_length(path_parts, 1) < 2 THEN
    RETURN FALSE;
  END IF;

  first_segment := path_parts[1];

  SELECT sp.id INTO target_student_id
  FROM public.student_profiles sp
  WHERE sp.id = first_segment
     OR sp.reg_number = first_segment
     OR replace(sp.reg_number, '/', '_') = first_segment
     OR replace(sp.reg_number, '/', '-') = first_segment
  LIMIT 1;

  IF target_student_id IS NOT NULL THEN
    RETURN EXISTS (
      SELECT 1 FROM public.student_enrollments se
      JOIN public.teacher_assignments ta ON ta.class_id = se.class_id
      WHERE se.student_id = target_student_id
        AND ta.teacher_user_id = v_uid
    );
  END IF;

  RETURN FALSE;
END;
$$;

-- Restrict function execution permissions cleanly
REVOKE ALL ON FUNCTION public.get_my_role() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_super_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_management() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_my_student_profile_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_parent_of_student(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_parent_of_enrollment(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_teacher_assigned_to_student(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_assigned_teacher_class(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_assigned_teacher_enrollment(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_class_teacher_for_class(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_class_teacher_for_enrollment(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_assigned_teacher_result(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.can_access_student_document(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.can_teacher_upload_student_document(TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.get_my_role() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_management() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_student_profile_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_parent_of_student(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_parent_of_enrollment(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_teacher_assigned_to_student(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_assigned_teacher_class(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_assigned_teacher_enrollment(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_class_teacher_for_class(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_class_teacher_for_enrollment(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_assigned_teacher_result(TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_access_student_document(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_teacher_upload_student_document(TEXT) TO authenticated, service_role;

-- ============================================================================
-- SECTION 2: HARDENED TRIGGERS & CONSISTENT CONCURRENCY CONTROL
-- ============================================================================

-- Helper: Concurrency-safe check ensuring at least one active super_admin remains
CREATE OR REPLACE FUNCTION public.assert_super_admin_count_valid(excluding_user_id UUID DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  -- Serialize all super-admin mutations using consistent advisory lock
  PERFORM pg_advisory_xact_lock(hashtext('al_ameen_super_admin_protection'));

  -- Row-lock other active super admins
  PERFORM 1
  FROM public.profiles
  WHERE role = 'super_admin'::public.user_role
    AND status = 'active'::public.account_status
    AND (excluding_user_id IS NULL OR id != excluding_user_id)
  FOR UPDATE;

  SELECT count(*) INTO v_count
  FROM public.profiles
  WHERE role = 'super_admin'::public.user_role
    AND status = 'active'::public.account_status
    AND (excluding_user_id IS NULL OR id != excluding_user_id);

  IF v_count < 1 THEN
    RAISE EXCEPTION 'Action denied: Al-Ameen Comprehensive High School must retain at least one active Super Administrator.';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_super_admin_count_valid(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.assert_super_admin_count_valid(UUID) TO authenticated, service_role;

-- Guard 1a: Profile Insert Security
CREATE OR REPLACE FUNCTION public.guard_profile_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_role public.user_role;
  v_auth_uid UUID;
BEGIN
  v_auth_uid := auth.uid();

  IF v_auth_uid IS NOT NULL THEN
    v_caller_role := public.get_my_role();

    IF v_caller_role IS NULL OR v_caller_role NOT IN ('super_admin'::public.user_role, 'admin'::public.user_role) THEN
      RAISE EXCEPTION 'Access denied: Only active administrators may create user profiles.';
    END IF;

    IF v_caller_role = 'admin'::public.user_role THEN
      IF NEW.role IN ('super_admin'::public.user_role, 'admin'::public.user_role) THEN
        RAISE EXCEPTION 'Access denied: Ordinary administrators cannot create admin or super_admin accounts.';
      END IF;
    END IF;

    IF NEW.role = 'super_admin'::public.user_role AND v_caller_role != 'super_admin'::public.user_role THEN
      RAISE EXCEPTION 'Access denied: Only an active Super Administrator may create a Super Administrator account.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_insert ON public.profiles;
CREATE TRIGGER trg_guard_profile_insert
  BEFORE INSERT ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_insert();

-- Guard 1b: Profile Update Security & Concurrency-Safe Super Admin Protection
CREATE OR REPLACE FUNCTION public.guard_profile_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_role public.user_role;
  v_auth_uid UUID;
BEGIN
  v_auth_uid := auth.uid();

  IF v_auth_uid IS NOT NULL THEN
    v_caller_role := public.get_my_role();

    IF v_caller_role IS NULL OR v_caller_role NOT IN ('super_admin'::public.user_role, 'admin'::public.user_role) THEN
      IF NEW.role IS DISTINCT FROM OLD.role
         OR NEW.status IS DISTINCT FROM OLD.status
         OR NEW.email IS DISTINCT FROM OLD.email
         OR NEW.reg_number IS DISTINCT FROM OLD.reg_number
         OR NEW.must_change_password IS DISTINCT FROM OLD.must_change_password THEN
        RAISE EXCEPTION 'Access denied: Only administrators may modify account role, status, credentials, or school identifiers.';
      END IF;

      IF v_auth_uid IS DISTINCT FROM OLD.id THEN
        RAISE EXCEPTION 'Access denied: Users may only update their own personal contact details.';
      END IF;
    END IF;

    IF v_caller_role = 'admin'::public.user_role THEN
      IF (NEW.role = 'super_admin'::public.user_role AND OLD.role IS DISTINCT FROM 'super_admin'::public.user_role)
         OR (NEW.role = 'admin'::public.user_role AND OLD.role IS DISTINCT FROM 'admin'::public.user_role) THEN
        RAISE EXCEPTION 'Access denied: Ordinary administrators cannot promote users to admin or super_admin.';
      END IF;

      IF OLD.role = 'super_admin'::public.user_role THEN
        RAISE EXCEPTION 'Access denied: Only a Super Administrator can modify a Super Administrator account.';
      END IF;

      IF OLD.role = 'admin'::public.user_role AND v_auth_uid IS DISTINCT FROM OLD.id THEN
        RAISE EXCEPTION 'Access denied: Ordinary administrators cannot modify peer administrator accounts.';
      END IF;
    END IF;

    IF (NEW.role = 'super_admin'::public.user_role AND OLD.role IS DISTINCT FROM 'super_admin'::public.user_role)
       OR (OLD.role = 'super_admin'::public.user_role AND NEW.role IS DISTINCT FROM 'super_admin'::public.user_role) THEN
      IF v_caller_role IS DISTINCT FROM 'super_admin'::public.user_role THEN
        RAISE EXCEPTION 'Access denied: Only an active Super Administrator may grant or revoke Super Administrator privileges.';
      END IF;
    END IF;

    -- Consistent concurrency check if existing super admin is demoted or suspended
    IF OLD.role = 'super_admin'::public.user_role THEN
      IF (NEW.role IS DISTINCT FROM 'super_admin'::public.user_role OR NEW.status IS DISTINCT FROM 'active'::public.account_status) THEN
        PERFORM public.assert_super_admin_count_valid(OLD.id);
      END IF;
    END IF;

    IF v_auth_uid = OLD.id AND NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'Access denied: Users cannot alter their own active account role.';
    END IF;
  END IF;

  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_update ON public.profiles;
CREATE TRIGGER trg_guard_profile_update
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_update();

-- Guard 1c: Profile Deletions Guard
CREATE OR REPLACE FUNCTION public.guard_profile_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_role public.user_role;
  v_auth_uid UUID;
BEGIN
  v_auth_uid := auth.uid();

  IF v_auth_uid IS NOT NULL THEN
    v_caller_role := public.get_my_role();

    IF v_caller_role IS NULL OR v_caller_role NOT IN ('super_admin'::public.user_role, 'admin'::public.user_role) THEN
      RAISE EXCEPTION 'Access denied: Only active administrators may delete user profiles.';
    END IF;

    IF v_caller_role = 'admin'::public.user_role THEN
      IF OLD.role IN ('super_admin'::public.user_role, 'admin'::public.user_role) THEN
        RAISE EXCEPTION 'Access denied: Ordinary administrators cannot delete admin or super_admin accounts.';
      END IF;
    END IF;

    IF OLD.role = 'super_admin'::public.user_role THEN
      IF v_caller_role IS DISTINCT FROM 'super_admin'::public.user_role THEN
        RAISE EXCEPTION 'Access denied: Only a Super Administrator can delete a Super Administrator account.';
      END IF;

      PERFORM public.assert_super_admin_count_valid(OLD.id);
    END IF;

    IF v_auth_uid = OLD.id THEN
      RAISE EXCEPTION 'Access denied: Administrators cannot delete their own active account.';
    END IF;
  END IF;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_delete ON public.profiles;
CREATE TRIGGER trg_guard_profile_delete
  BEFORE DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_delete();

-- Guard 2: Result Mutation, Ownership Preservation, Score Limits & Workflow Guard (Management & Teacher)
CREATE OR REPLACE FUNCTION public.guard_student_result_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_role public.user_role;
  v_auth_uid UUID;
  v_computed_total NUMERIC(5,2);
  v_computed_grade TEXT;
  v_computed_remark TEXT;
BEGIN
  v_auth_uid := auth.uid();

  -- Score boundary validations against schema check constraints
  IF NEW.ca1 < 0 OR NEW.ca1 > 15 THEN
    RAISE EXCEPTION 'Score validation failed: CA1 score % violates schema constraint (must be between 0 and 15).', NEW.ca1;
  END IF;
  IF NEW.ca2 < 0 OR NEW.ca2 > 15 THEN
    RAISE EXCEPTION 'Score validation failed: CA2 score % violates schema constraint (must be between 0 and 15).', NEW.ca2;
  END IF;
  IF NEW.exam < 0 OR NEW.exam > 70 THEN
    RAISE EXCEPTION 'Score validation failed: Exam score % violates schema constraint (must be between 0 and 70).', NEW.exam;
  END IF;

  v_computed_total := round((COALESCE(NEW.ca1, 0) + COALESCE(NEW.ca2, 0) + COALESCE(NEW.exam, 0))::numeric, 2);
  IF v_computed_total < 0 OR v_computed_total > 100 THEN
    RAISE EXCEPTION 'Score validation failed: Total score % violates schema constraint (must be between 0 and 100).', v_computed_total;
  END IF;
  NEW.total := v_computed_total;

  SELECT gs.grade, gs.remark INTO v_computed_grade, v_computed_remark
  FROM public.grading_scales gs
  WHERE v_computed_total >= gs.min_score AND v_computed_total <= gs.max_score
  ORDER BY gs.sort_order ASC
  LIMIT 1;

  IF v_computed_grade IS NOT NULL THEN
    NEW.grade := v_computed_grade;
    NEW.remark := v_computed_remark;
  END IF;

  IF v_auth_uid IS NOT NULL THEN
    v_caller_role := public.get_my_role();

    -- Immutable Identity Fields Check for ALL roles (Teachers and Management)
    IF TG_OP = 'UPDATE' THEN
      IF NEW.enrollment_id IS DISTINCT FROM OLD.enrollment_id THEN
        RAISE EXCEPTION 'Protected field: Results cannot be moved across student enrollments.';
      END IF;
      IF NEW.subject_id IS DISTINCT FROM OLD.subject_id THEN
        RAISE EXCEPTION 'Protected field: Subject cannot be altered after result creation.';
      END IF;
      IF NEW.term_id IS DISTINCT FROM OLD.term_id THEN
        RAISE EXCEPTION 'Protected field: Academic term cannot be altered after result creation.';
      END IF;
      IF NEW.entered_by IS DISTINCT FROM OLD.entered_by THEN
        RAISE EXCEPTION 'Protected field: entered_by author identifier is immutable.';
      END IF;
      NEW.entered_by := OLD.entered_by;
    END IF;

    IF NOT public.is_management() THEN
      IF v_caller_role IS DISTINCT FROM 'teacher'::public.user_role THEN
        RAISE EXCEPTION 'Access denied: Only teachers and management may record or update academic results.';
      END IF;

      IF TG_OP = 'INSERT' THEN
        IF NOT public.is_assigned_teacher_result(NEW.enrollment_id, NEW.subject_id) THEN
          RAISE EXCEPTION 'Access denied: You are not assigned to teach this subject and class.';
        END IF;

        IF NEW.status NOT IN ('draft'::public.result_status, 'submitted'::public.result_status) THEN
          RAISE EXCEPTION 'Status transition denied: Teachers may only save results as draft or submitted.';
        END IF;

        NEW.entered_by := v_auth_uid;
        NEW.approved_by := NULL;
        NEW.published_by := NULL;
        NEW.rejection_reason := NULL;

      ELSIF TG_OP = 'UPDATE' THEN
        IF NOT public.is_assigned_teacher_result(OLD.enrollment_id, OLD.subject_id)
           OR NOT public.is_assigned_teacher_result(NEW.enrollment_id, NEW.subject_id) THEN
          RAISE EXCEPTION 'Access denied: You are not authorized to update results for this enrollment and subject.';
        END IF;

        IF OLD.status IN ('approved'::public.result_status, 'published'::public.result_status) THEN
          RAISE EXCEPTION 'Locked result: Approved and published results cannot be modified by teachers.';
        END IF;

        IF OLD.status = 'draft'::public.result_status THEN
          IF NEW.status NOT IN ('draft'::public.result_status, 'submitted'::public.result_status) THEN
            RAISE EXCEPTION 'Invalid status transition: Draft results can only stay draft or be submitted.';
          END IF;
        ELSIF OLD.status = 'submitted'::public.result_status THEN
          IF NEW.status NOT IN ('draft'::public.result_status, 'submitted'::public.result_status) THEN
            RAISE EXCEPTION 'Invalid status transition: Submitted results can only stay submitted or revert to draft.';
          END IF;
        ELSIF OLD.status = 'rejected'::public.result_status THEN
          IF NEW.status NOT IN ('draft'::public.result_status, 'submitted'::public.result_status) THEN
            RAISE EXCEPTION 'Invalid status transition: Rejected results must be updated as draft or resubmitted.';
          END IF;
        END IF;

        NEW.approved_by := NULL;
        NEW.published_by := NULL;
        IF NEW.status = 'submitted'::public.result_status AND OLD.status = 'rejected'::public.result_status THEN
          NEW.rejection_reason := OLD.rejection_reason;
        END IF;
      END IF;

    ELSE
      -- MANAGEMENT MUTATION RULES
      IF TG_OP = 'INSERT' THEN
        -- Management can insert results, but cannot directly set approved/published without proper workflow
        IF NEW.status IN ('approved'::public.result_status, 'published'::public.result_status) THEN
          IF NEW.status = 'published'::public.result_status AND NEW.approved_by IS NULL THEN
            RAISE EXCEPTION 'Workflow violation: Results cannot be published without prior or concurrent approval.';
          END IF;
        END IF;
        IF NEW.entered_by IS NULL THEN
          NEW.entered_by := v_auth_uid;
        END IF;
      ELSIF TG_OP = 'UPDATE' THEN
        -- Enforce valid management status transitions and prevent direct publication without approval
        IF NEW.status = 'approved'::public.result_status AND OLD.status IS DISTINCT FROM 'approved'::public.result_status THEN
          IF NEW.approved_by IS NULL THEN
            NEW.approved_by := v_auth_uid;
          END IF;
          NEW.rejection_reason := NULL;
        ELSIF NEW.status = 'published'::public.result_status AND OLD.status IS DISTINCT FROM 'published'::public.result_status THEN
          IF OLD.status NOT IN ('approved'::public.result_status) AND NEW.approved_by IS NULL THEN
            RAISE EXCEPTION 'Workflow violation: Cannot publish a result directly without approval.';
          END IF;
          IF NEW.published_by IS NULL THEN
            NEW.published_by := v_auth_uid;
          END IF;
          IF NEW.approved_by IS NULL THEN
            NEW.approved_by := COALESCE(OLD.approved_by, v_auth_uid);
          END IF;
          NEW.rejection_reason := NULL;
        ELSIF NEW.status = 'rejected'::public.result_status AND OLD.status IS DISTINCT FROM 'rejected'::public.result_status THEN
          IF NEW.rejection_reason IS NULL OR length(trim(NEW.rejection_reason)) = 0 THEN
            RAISE EXCEPTION 'Rejection failed: A valid rejection reason must be provided by management.';
          END IF;
          NEW.approved_by := NULL;
          NEW.published_by := NULL;
        ELSIF NEW.status = 'draft'::public.result_status AND OLD.status IN ('approved'::public.result_status, 'published'::public.result_status) THEN
          NEW.approved_by := NULL;
          NEW.published_by := NULL;
        END IF;
      END IF;
    END IF;
  END IF;

  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_student_result_mutation ON public.student_results;
CREATE TRIGGER trg_guard_student_result_mutation
  BEFORE INSERT OR UPDATE ON public.student_results
  FOR EACH ROW EXECUTE FUNCTION public.guard_student_result_mutation();

-- Guard 3: Term Report Promotion & Remarks Guard
CREATE OR REPLACE FUNCTION public.guard_term_report_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_management() THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.principal_remark IS NOT NULL OR NEW.promotion_confirmed = TRUE THEN
        RAISE EXCEPTION 'Access denied: Only Principal or Administrators may enter Principal remarks or confirm promotion.';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.principal_remark IS DISTINCT FROM OLD.principal_remark
         OR NEW.promotion_confirmed IS DISTINCT FROM OLD.promotion_confirmed THEN
        RAISE EXCEPTION 'Access denied: Only Principal or Administrators may enter Principal remarks or confirm promotion.';
      END IF;
    END IF;
  END IF;

  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_term_report_update ON public.term_reports;
CREATE TRIGGER trg_guard_term_report_update
  BEFORE INSERT OR UPDATE ON public.term_reports
  FOR EACH ROW EXECUTE FUNCTION public.guard_term_report_update();

-- Guard 4: Immutable Audit Logs Guard
CREATE OR REPLACE FUNCTION public.guard_audit_log_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Audit logs are immutable: Modifications and deletions are strictly prohibited.';
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_audit_log_immutability ON public.audit_logs;
CREATE TRIGGER trg_guard_audit_log_immutability
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.guard_audit_log_immutability();

REVOKE ALL ON FUNCTION public.assert_super_admin_count_valid(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_profile_insert() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_profile_update() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_profile_delete() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_student_result_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_term_report_update() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_audit_log_immutability() FROM PUBLIC;

-- ============================================================================
-- SECTION 3: COMPREHENSIVE RLS CLEANUP & RECREATION ACROSS ALL 24 TABLES
-- ============================================================================

-- Drop ALL existing policies comprehensively across all 24 tables and storage objects
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN (
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname IN ('public', 'storage')
  ) LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I;', r.policyname, r.schemaname, r.tablename);
  END LOOP;
END $$;

-- Revoke TRUNCATE on audit logs from everyone except superuser
REVOKE TRUNCATE ON public.audit_logs FROM PUBLIC, anon, authenticated;

-- Table 1: Profiles
CREATE POLICY "Users read own profile or management reads all" ON public.profiles
  FOR SELECT USING (id = auth.uid() OR public.is_management());

CREATE POLICY "Admins insert profiles" ON public.profiles
  FOR INSERT WITH CHECK (public.is_admin());

CREATE POLICY "Authorized users update profiles" ON public.profiles
  FOR UPDATE USING (id = auth.uid() OR public.is_admin())
  WITH CHECK (id = auth.uid() OR public.is_admin());

CREATE POLICY "Admins delete profiles" ON public.profiles
  FOR DELETE USING (public.is_admin());

-- Table 2: Academic Sessions
CREATE POLICY "Public can read academic sessions" ON public.academic_sessions
  FOR SELECT USING (TRUE);

CREATE POLICY "Management manages academic sessions" ON public.academic_sessions
  FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 3: Academic Terms
CREATE POLICY "Public can read academic terms" ON public.academic_terms
  FOR SELECT USING (TRUE);

CREATE POLICY "Management manages academic terms" ON public.academic_terms
  FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 4: Classes
CREATE POLICY "Public can read active classes" ON public.classes
  FOR SELECT USING (TRUE);

CREATE POLICY "Management manages classes" ON public.classes
  FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 5: Departments
CREATE POLICY "Public can read active departments" ON public.departments
  FOR SELECT USING (TRUE);

CREATE POLICY "Management manages departments" ON public.departments
  FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 6: Subjects
CREATE POLICY "Public can read subjects" ON public.subjects
  FOR SELECT USING (TRUE);

CREATE POLICY "Management manages subjects" ON public.subjects
  FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 7: Class Subjects
CREATE POLICY "Public can read class subjects" ON public.class_subjects
  FOR SELECT USING (TRUE);

CREATE POLICY "Management manages class subjects" ON public.class_subjects
  FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 8: Teacher Assignments
CREATE POLICY "Teachers read own assignments or management reads all" ON public.teacher_assignments
  FOR SELECT USING (teacher_user_id = auth.uid() OR public.is_management());

CREATE POLICY "Management manages teacher assignments" ON public.teacher_assignments
  FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 9: Student Profiles (Management-Only Creation)
CREATE POLICY "Read student profiles by role" ON public.student_profiles
  FOR SELECT USING (
    public.is_management()
    OR id = public.get_my_student_profile_id()
    OR public.is_parent_of_student(id)
    OR public.is_teacher_assigned_to_student(id)
  );

CREATE POLICY "Management insert student profiles" ON public.student_profiles
  FOR INSERT WITH CHECK (public.is_management());

CREATE POLICY "Management update student profiles" ON public.student_profiles
  FOR UPDATE USING (public.is_management()) WITH CHECK (public.is_management());

CREATE POLICY "Management delete student profiles" ON public.student_profiles
  FOR DELETE USING (public.is_management());

-- Table 10: Student Enrollments (Management-Only Creation & Modification)
CREATE POLICY "Read student enrollments by role" ON public.student_enrollments
  FOR SELECT USING (
    public.is_management()
    OR public.is_assigned_teacher_class(class_id)
    OR student_id = public.get_my_student_profile_id()
    OR public.is_parent_of_enrollment(id)
  );

CREATE POLICY "Management insert enrollments" ON public.student_enrollments
  FOR INSERT WITH CHECK (public.is_management());

CREATE POLICY "Management update enrollments" ON public.student_enrollments
  FOR UPDATE USING (public.is_management()) WITH CHECK (public.is_management());

CREATE POLICY "Management delete enrollments" ON public.student_enrollments
  FOR DELETE USING (public.is_management());

-- Table 11: Student Subjects
CREATE POLICY "Read student subjects by role" ON public.student_subjects
  FOR SELECT USING (
    public.is_management()
    OR public.is_assigned_teacher_enrollment(enrollment_id)
    OR public.is_parent_of_enrollment(enrollment_id)
    OR EXISTS (
      SELECT 1 FROM public.student_enrollments se
      WHERE se.id = student_subjects.enrollment_id
        AND se.student_id = public.get_my_student_profile_id()
    )
  );

CREATE POLICY "Admins and assigned teachers insert student subjects" ON public.student_subjects
  FOR INSERT WITH CHECK (public.is_admin() OR public.is_assigned_teacher_enrollment(enrollment_id));

CREATE POLICY "Admins and assigned teachers update student subjects" ON public.student_subjects
  FOR UPDATE USING (public.is_admin() OR public.is_assigned_teacher_enrollment(enrollment_id))
  WITH CHECK (public.is_admin() OR public.is_assigned_teacher_enrollment(enrollment_id));

CREATE POLICY "Admins delete student subjects" ON public.student_subjects
  FOR DELETE USING (public.is_admin());

-- Table 12: Parent Links
CREATE POLICY "Read parent links" ON public.parent_links
  FOR SELECT USING (parent_user_id = auth.uid() OR public.is_management());

CREATE POLICY "Management manages parent links" ON public.parent_links
  FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 13: Grading Scales
CREATE POLICY "Public can read grading scales" ON public.grading_scales
  FOR SELECT USING (TRUE);

CREATE POLICY "Management manages grading scales" ON public.grading_scales
  FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 14: Student Results
CREATE POLICY "Read results strictly by role and publication state" ON public.student_results
  FOR SELECT USING (
    public.is_management()
    OR public.is_assigned_teacher_result(enrollment_id, subject_id)
    OR (
      status = 'published'::public.result_status
      AND public.is_parent_of_enrollment(enrollment_id)
    )
    OR (
      status = 'published'::public.result_status
      AND EXISTS (
        SELECT 1 FROM public.student_enrollments se
        WHERE se.id = student_results.enrollment_id
          AND se.student_id = public.get_my_student_profile_id()
      )
    )
  );

CREATE POLICY "Authorized staff insert results" ON public.student_results
  FOR INSERT WITH CHECK (
    public.is_management()
    OR (
      public.get_my_role() = 'teacher'::public.user_role
      AND status IN ('draft'::public.result_status, 'submitted'::public.result_status)
      AND entered_by = auth.uid()
      AND approved_by IS NULL
      AND published_by IS NULL
      AND public.is_assigned_teacher_result(enrollment_id, subject_id)
    )
  );

CREATE POLICY "Authorized staff update results" ON public.student_results
  FOR UPDATE USING (
    public.is_management()
    OR (
      public.get_my_role() = 'teacher'::public.user_role
      AND status IN ('draft'::public.result_status, 'submitted'::public.result_status, 'rejected'::public.result_status)
      AND public.is_assigned_teacher_result(enrollment_id, subject_id)
    )
  ) WITH CHECK (
    public.is_management()
    OR (
      public.get_my_role() = 'teacher'::public.user_role
      AND status IN ('draft'::public.result_status, 'submitted'::public.result_status)
      AND approved_by IS NULL
      AND published_by IS NULL
      AND public.is_assigned_teacher_result(enrollment_id, subject_id)
    )
  );

CREATE POLICY "Management delete student results" ON public.student_results
  FOR DELETE USING (public.is_management());

-- Table 15: Term Reports
CREATE POLICY "Read term reports" ON public.term_reports
  FOR SELECT USING (
    public.is_management()
    OR public.is_assigned_teacher_enrollment(enrollment_id)
    OR public.is_parent_of_enrollment(enrollment_id)
    OR EXISTS (
      SELECT 1 FROM public.student_enrollments se
      WHERE se.id = term_reports.enrollment_id
        AND se.student_id = public.get_my_student_profile_id()
    )
  );

CREATE POLICY "Staff insert term reports" ON public.term_reports
  FOR INSERT WITH CHECK (
    public.is_management()
    OR public.is_class_teacher_for_enrollment(enrollment_id)
  );

CREATE POLICY "Staff update term reports" ON public.term_reports
  FOR UPDATE USING (
    public.is_management()
    OR public.is_class_teacher_for_enrollment(enrollment_id)
  ) WITH CHECK (
    public.is_management()
    OR public.is_class_teacher_for_enrollment(enrollment_id)
  );

CREATE POLICY "Management delete term reports" ON public.term_reports
  FOR DELETE USING (public.is_management());

-- Table 16: Announcements
CREATE POLICY "Role-based announcement read" ON public.announcements
  FOR SELECT USING (
    status = 'published' AND (
      audience = 'public'
      OR (auth.role() = 'authenticated' AND (
        public.is_management()
        OR audience = public.get_my_role()::text
        OR audience = 'all_students' AND public.get_my_role() = 'student'
        OR audience = 'teachers' AND public.get_my_role() = 'teacher'
      ))
    )
  );

CREATE POLICY "Management manages announcements" ON public.announcements
  FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 17: Notifications
CREATE POLICY "Users read own notifications" ON public.notifications
  FOR SELECT USING (user_id = auth.uid() OR public.is_management());

CREATE POLICY "Users mark own notifications read" ON public.notifications
  FOR UPDATE USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

CREATE POLICY "Management inserts notifications" ON public.notifications
  FOR INSERT WITH CHECK (public.is_management() OR user_id = auth.uid());

-- Table 18: Gallery Images
CREATE POLICY "Public can read gallery images" ON public.gallery_images
  FOR SELECT USING (TRUE);

CREATE POLICY "Management manages gallery images" ON public.gallery_images
  FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 19: Website Content
CREATE POLICY "Public can read website content" ON public.website_content
  FOR SELECT USING (TRUE);

CREATE POLICY "Management manages website content" ON public.website_content
  FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 20: Admission Enquiries
CREATE POLICY "Public can submit enquiries" ON public.admission_enquiries
  FOR INSERT WITH CHECK (TRUE);

CREATE POLICY "Management reads enquiries" ON public.admission_enquiries
  FOR SELECT USING (public.is_management());

CREATE POLICY "Management updates enquiries" ON public.admission_enquiries
  FOR UPDATE USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 21: Attendance Records
CREATE POLICY "Read attendance records" ON public.attendance_records
  FOR SELECT USING (
    public.is_management()
    OR public.is_assigned_teacher_enrollment(enrollment_id)
    OR public.is_parent_of_enrollment(enrollment_id)
    OR EXISTS (
      SELECT 1 FROM public.student_enrollments se
      WHERE se.id = attendance_records.enrollment_id
        AND se.student_id = public.get_my_student_profile_id()
    )
  );

CREATE POLICY "Staff record attendance insert" ON public.attendance_records
  FOR INSERT WITH CHECK (
    public.is_management()
    OR public.is_assigned_teacher_enrollment(enrollment_id)
  );

CREATE POLICY "Staff record attendance update" ON public.attendance_records
  FOR UPDATE USING (
    public.is_management()
    OR public.is_assigned_teacher_enrollment(enrollment_id)
  ) WITH CHECK (
    public.is_management()
    OR public.is_assigned_teacher_enrollment(enrollment_id)
  );

CREATE POLICY "Management delete attendance" ON public.attendance_records
  FOR DELETE USING (public.is_management());

-- Table 22: Fee Categories
CREATE POLICY "Authenticated users read fee categories" ON public.fee_categories
  FOR SELECT USING (auth.role() = 'authenticated');

CREATE POLICY "Management manages fee categories" ON public.fee_categories
  FOR ALL USING (public.is_management()) WITH CHECK (public.is_management());

-- Table 23: Student Fees
CREATE POLICY "Read student fees" ON public.student_fees
  FOR SELECT USING (
    public.is_management()
    OR public.is_parent_of_enrollment(enrollment_id)
    OR EXISTS (
      SELECT 1 FROM public.student_enrollments se
      WHERE se.id = student_fees.enrollment_id
        AND se.student_id = public.get_my_student_profile_id()
    )
  );

CREATE POLICY "Management manage student fees" ON public.student_fees
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Table 24: Audit Logs
CREATE POLICY "Management reads audit logs" ON public.audit_logs
  FOR SELECT USING (public.is_management());

CREATE POLICY "Authenticated roles insert own audit logs" ON public.audit_logs
  FOR INSERT WITH CHECK (
    public.get_my_role() IS NOT NULL
    AND actor_user_id = auth.uid()
    AND actor_role = public.get_my_role()::text
  );

-- ============================================================================
-- SECTION 4: HARDENED STORAGE POLICIES
-- ============================================================================

-- School Media Bucket
CREATE POLICY "Public can view school media" ON storage.objects
  FOR SELECT USING (bucket_id = 'school-media');

CREATE POLICY "Management can upload school media" ON storage.objects
  FOR INSERT WITH CHECK (
    bucket_id = 'school-media'
    AND public.is_management()
    AND name ~* '^([a-zA-Z0-9_-]+/)*[a-zA-Z0-9._-]+\.(jpe?g|png|webp)$'
  );

CREATE POLICY "Admins can delete school media" ON storage.objects
  FOR DELETE USING (bucket_id = 'school-media' AND public.is_admin());

-- Student Documents Bucket
CREATE POLICY "Authorized staff read student documents" ON storage.objects
  FOR SELECT USING (
    bucket_id = 'student-documents'
    AND public.can_access_student_document(name)
  );

CREATE POLICY "Staff upload student documents" ON storage.objects
  FOR INSERT WITH CHECK (
    bucket_id = 'student-documents'
    AND public.can_teacher_upload_student_document(name)
    AND name ~* '^([a-zA-Z0-9_-]+/)*[a-zA-Z0-9._-]+\.(jpe?g|png|webp|pdf)$'
  );

CREATE POLICY "Staff update student documents" ON storage.objects
  FOR UPDATE USING (
    bucket_id = 'student-documents'
    AND public.can_teacher_upload_student_document(name)
  ) WITH CHECK (
    bucket_id = 'student-documents'
    AND public.can_teacher_upload_student_document(name)
  );

CREATE POLICY "Admins delete student documents" ON storage.objects
  FOR DELETE USING (bucket_id = 'student-documents' AND public.is_admin());
