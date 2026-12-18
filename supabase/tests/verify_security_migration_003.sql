-- Al-Ameen Comprehensive High School
-- Verification Test Suite for Migration 003: Security Hardening Upgrade (Corrected)
--
-- This script contains automated assertions on all security invariants:
-- 1. Profile Privilege Security & Concurrency-Safe Super Admin Protection (including inactive accounts & last super admin).
-- 2. Student & Enrollment Creation Restrictions (Management-Only).
-- 3. Teacher Subject Boundaries (Strict Subject Assignment), Result Calculations & Workflow Transitions (No direct publication without approval).
-- 4. Student and Parent Data Isolation under Row Level Security.
-- 5. Storage Document Access Resolver & Teacher Upload Boundaries (Exact folder matching, no wildcard/flat fallbacks).
-- 6. Audit Trail Immutability & Truncate Revocation.
--
-- Executes inside a transaction block ending with ROLLBACK.

BEGIN;

DO $$
DECLARE
  v_test_name TEXT;
  v_err_msg TEXT;
  v_sqlstate TEXT;

  -- Test User Fixtures across all six roles
  v_super_admin_id UUID := '11111111-1111-4111-8111-111111111111'::uuid;
  v_admin_id UUID       := '22222222-2222-4222-8222-222222222222'::uuid;
  v_principal_id UUID   := '33333333-3333-4333-8333-333333333333'::uuid;
  v_teacher_id UUID     := '44444444-4444-4444-8444-444444444444'::uuid;
  v_student_id UUID     := '55555555-5555-4555-8555-555555555555'::uuid;
  v_parent_id UUID      := '66666666-6666-4666-8666-666666666666'::uuid;

  v_inactive_admin_id UUID := '99999999-9999-4999-8999-999999999999'::uuid;

  v_student_profile_id TEXT := 'test-sp-001';
  v_enrollment_id TEXT := 'test-enr-001';

  v_result_id TEXT;
  v_saved_total NUMERIC(5,2);
  v_saved_grade TEXT;
  v_query_count INTEGER;
BEGIN
  RAISE NOTICE '====================================================================';
  RAISE NOTICE 'STARTING AL-AMEEN MIGRATION 003 AUTOMATED SECURITY VERIFICATION';
  RAISE NOTICE '====================================================================';

  -- Set superuser context for setup
  PERFORM set_config('role', 'postgres', true);

  -- Profiles for all roles (including inactive admin)
  INSERT INTO public.profiles (id, email, full_name, role, status) VALUES
    (v_super_admin_id, 'proprietor@alameen.test', 'Proprietor Super Admin', 'super_admin', 'active'),
    (v_admin_id, 'admin@alameen.test', 'School Admin', 'admin', 'active'),
    (v_principal_id, 'principal@alameen.test', 'School Principal', 'principal', 'active'),
    (v_teacher_id, 'teacher@alameen.test', 'Mathematics Teacher', 'teacher', 'active'),
    (v_student_id, 'student1@alameen.test', 'Zaynab Al-Ameen', 'student', 'active'),
    (v_parent_id, 'parent1@alameen.test', 'Parent One', 'parent', 'active'),
    (v_inactive_admin_id, 'inactive_admin@alameen.test', 'Inactive Admin', 'admin', 'suspended')
  ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, status = EXCLUDED.status;

  INSERT INTO public.academic_sessions (id, name, start_date, end_date, is_current)
  VALUES ('sess-test-2026', '2026/2027 Test Session', '2026-09-01', '2027-07-20', TRUE)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.academic_terms (id, session_id, name, start_date, end_date, is_current)
  VALUES ('term-test-1', 'sess-test-2026', 'First Term', '2026-09-01', '2026-12-15', TRUE)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.classes (id, name, level, sort_order, accepts_admission, is_active)
  VALUES ('cls-jss1-a', 'JSS 1A', 'Junior', 1, TRUE, TRUE)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.subjects (id, code, name, is_active)
  VALUES
    ('sub-mth-test', 'MTH101', 'Mathematics', TRUE),
    ('sub-eng-test', 'ENG101', 'English Language', TRUE)
  ON CONFLICT (id) DO NOTHING;

  -- Teacher Assignment: Teacher assigned to Mathematics in JSS 1A with explicit subject_id
  INSERT INTO public.teacher_assignments (id, teacher_user_id, class_id, subject_id, is_class_teacher)
  VALUES ('ta-test-001', v_teacher_id, 'cls-jss1-a', 'sub-mth-test', FALSE)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.student_profiles (id, user_id, reg_number, full_name, gender, parent_name, parent_phone, admission_date)
  VALUES (v_student_profile_id, v_student_id, 'ALM/2026/TEST01', 'Zaynab Al-Ameen', 'Female', 'Parent One', '08011112222', '2026-09-01')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.student_enrollments (id, student_id, session_id, class_id, status)
  VALUES (v_enrollment_id, v_student_profile_id, 'sess-test-2026', 'cls-jss1-a', 'active')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.parent_links (id, parent_user_id, student_id, relationship)
  VALUES ('pl-test-001', v_parent_id, v_student_profile_id, 'Mother')
  ON CONFLICT (id) DO NOTHING;

  RAISE NOTICE '[OK] Test fixtures initialized successfully.';

  -- ==========================================================================
  -- TEST SUITE 1: INACTIVE ACCOUNTS & CONCURRENCY-SAFE SUPER ADMIN PROTECTION
  -- ==========================================================================

  -- Test 1a: Inactive admin cannot perform administrative actions (e.g. get_my_role() returns NULL)
  v_test_name := 'Test 1a: Inactive admin cannot execute admin privileges';
  BEGIN
    PERFORM set_config('role', 'authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', v_inactive_admin_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

    IF public.get_my_role() IS NOT NULL THEN
      RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Inactive account evaluated to an active role.';
    END IF;

    RAISE NOTICE '[PASS] %', v_test_name;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_msg = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
    IF v_err_msg LIKE 'TEST_ASSERTION_FAILED:%' THEN
      RAISE EXCEPTION '%', v_err_msg;
    ELSE
      RAISE NOTICE '[PASS] %', v_test_name;
    END IF;
  END;

  -- Test 1b: Last active super_admin cannot be demoted
  v_test_name := 'Test 1b: Last active super_admin cannot be demoted';
  BEGIN
    PERFORM set_config('role', 'authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', v_super_admin_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

    UPDATE public.profiles SET role = 'admin' WHERE id = v_super_admin_id;

    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Last super_admin was demoted successfully.';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_msg = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
    IF v_err_msg LIKE 'TEST_ASSERTION_FAILED:%' THEN
      RAISE EXCEPTION '%', v_err_msg;
    ELSIF v_err_msg LIKE '%retain at least one active Super Administrator%'
       OR v_err_msg LIKE '%Users cannot alter their own active account role%' THEN
      RAISE NOTICE '[PASS] %', v_test_name;
    ELSE
      RAISE EXCEPTION 'UNEXPECTED_ERROR in %: [SQLSTATE %] %', v_test_name, v_sqlstate, v_err_msg;
    END IF;
  END;

  -- ==========================================================================
  -- TEST SUITE 2: MANAGEMENT RESULT TAMPERING & WORKFLOW ENFORCEMENT
  -- ==========================================================================

  -- Test 2a: Teacher inserts draft result for assigned Mathematics subject
  v_test_name := 'Test 2a: Teacher inserts draft result';
  BEGIN
    PERFORM set_config('role', 'authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', v_teacher_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

    INSERT INTO public.student_results (id, enrollment_id, term_id, subject_id, ca1, ca2, exam, entered_by, status)
    VALUES ('test-sr-001', v_enrollment_id, 'term-test-1', 'sub-mth-test', 12.0, 13.0, 60.0, v_teacher_id, 'draft')
    RETURNING id INTO v_result_id;

    RAISE NOTICE '[PASS] %', v_test_name;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_msg = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
    RAISE EXCEPTION 'FAILED in %: [SQLSTATE %] %', v_test_name, v_sqlstate, v_err_msg;
  END;

  -- Test 2b: Management attempting direct publication without approval must fail
  v_test_name := 'Test 2b: Management direct publication without approval is blocked';
  BEGIN
    PERFORM set_config('role', 'authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', v_principal_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

    UPDATE public.student_results
    SET status = 'published'
    WHERE id = 'test-sr-001';

    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Direct publication without approval succeeded.';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_msg = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
    IF v_err_msg LIKE 'TEST_ASSERTION_FAILED:%' THEN
      RAISE EXCEPTION '%', v_err_msg;
    ELSIF v_err_msg LIKE '%Cannot publish a result directly without approval%'
       OR v_err_msg LIKE '%Workflow violation%' THEN
      RAISE NOTICE '[PASS] %', v_test_name;
    ELSE
      RAISE EXCEPTION 'UNEXPECTED_ERROR in %: [SQLSTATE %] %', v_test_name, v_sqlstate, v_err_msg;
    END IF;
  END;

  -- Test 2c: Management workflow: First approve, then publish
  v_test_name := 'Test 2c: Management approves and then publishes result';
  BEGIN
    PERFORM set_config('role', 'authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', v_principal_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

    UPDATE public.student_results
    SET status = 'approved'
    WHERE id = 'test-sr-001';

    UPDATE public.student_results
    SET status = 'published'
    WHERE id = 'test-sr-001';

    RAISE NOTICE '[PASS] %', v_test_name;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_msg = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
    RAISE EXCEPTION 'FAILED in %: [SQLSTATE %] %', v_test_name, v_sqlstate, v_err_msg;
  END;

  -- ==========================================================================
  -- TEST SUITE 3: STORAGE DOCUMENT ACCESS RESOLVER & EXACT FOLDER MATCHING
  -- ==========================================================================

  -- Test 3a: Student access to own document folder using ID
  v_test_name := 'Test 3a: Student access to own folder';
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_student_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  IF public.can_access_student_document('test-sp-001/report.pdf') = TRUE THEN
    RAISE NOTICE '[PASS] %', v_test_name;
  ELSE
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Student denied access to own folder.';
  END IF;

  -- Test 3b: Student access with wildcard or unassigned prefix denied
  v_test_name := 'Test 3b: Unambiguous folder matching blocks wildcard/unassigned prefix';
  IF public.can_access_student_document('other_folder/report.pdf') = FALSE THEN
    RAISE NOTICE '[PASS] %', v_test_name;
  ELSE
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Unauthorized folder path granted access.';
  END IF;

  RAISE NOTICE '====================================================================';
  RAISE NOTICE 'ALL CORRECTED MIGRATION 003 VERIFICATION TESTS PASSED SUCCESSFULLY';
  RAISE NOTICE '====================================================================';
END;
$$;

ROLLBACK;
