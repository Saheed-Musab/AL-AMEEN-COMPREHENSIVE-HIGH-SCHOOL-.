-- Al-Ameen Comprehensive High School
-- Migration 010: Atomic Profile Insert Security Hardening, Provenance Protection & Atomic Student Registration (Option A)
--
-- Purpose:
-- 1. Eliminates direct `service_role` INSERT access to `public.profiles` so privileged
--    profiles (`admin`, `super_admin`, `principal`, or pre-approved active `teacher`)
--    can NEVER be created via direct PostgREST or SQL INSERT calls bypassing database
--    authorization and audit logging.
-- 2. Enforces unforgeable Auth-trigger stub provenance (`public.auth_profile_stubs` +
--    `public.handle_new_user()`) so ONLY genuinely new, untouched default stubs created
--    by `on_auth_user_created` can be promoted by protected profile RPCs — never existing
--    pending students or previously registered accounts.
-- 3. Replaces the multi-step student registration flow with one atomic SECURITY DEFINER
--    RPC (`public.register_student_safe`) covering `profiles`, `student_profiles`,
--    `student_enrollments`, `student_subjects`, and `REGISTER_STUDENT` audit logging.
--
-- Migration Numbering:
--   - Migration 009: Cross-instance atomic role/status protection (update_user_status_safe,
--     update_user_role_safe, trigger hardening, service_role UPDATE/DELETE confinement).
--   - Migration 010: Profile insertion security hardening, stub provenance & atomic
--     student registration (this migration).
--   - Migration 011+: Administrator invitation workflow (deferred; NOT included here).
--
-- Protected RPC Signatures (service_role ONLY):
--   1. public.create_staff_profile_safe(
--        p_actor_id UUID,
--        p_new_user_id UUID,
--        p_email TEXT,
--        p_full_name TEXT,
--        p_phone TEXT,
--        p_role TEXT
--      ) RETURNS JSONB
--   2. public.register_student_safe(
--        p_actor_id UUID,
--        p_new_user_id UUID,
--        p_reg_number TEXT,
--        p_full_name TEXT,
--        p_gender TEXT,
--        p_date_of_birth TEXT,
--        p_parent_name TEXT,
--        p_parent_phone TEXT,
--        p_parent_email TEXT,
--        p_admission_date TEXT,
--        p_photo_url TEXT,
--        p_session_id TEXT,
--        p_class_id TEXT,
--        p_department_id TEXT,
--        p_subject_ids TEXT[]
--      ) RETURNS JSONB
--   3. public.register_teacher_profile_safe(
--        p_new_user_id UUID,
--        p_email TEXT,
--        p_full_name TEXT,
--        p_phone TEXT
--      ) RETURNS JSONB
--   4. public.complete_super_admin_bootstrap(
--        p_user_id UUID,
--        p_email TEXT,
--        p_full_name TEXT,
--        p_claim_token TEXT,
--        p_phone TEXT DEFAULT NULL,
--        p_lease_seconds INTEGER DEFAULT 120
--      ) RETURNS JSONB
--
-- Authorization & Concurrency Guarantees:
--   - `REVOKE INSERT ON TABLE public.profiles FROM service_role;` removes direct
--     profile insertion from `service_role` completely (not spoofable via session GUCs).
--   - `public.auth_profile_stubs` has RLS enabled and ZERO privileges for `PUBLIC`,
--     `anon`, `authenticated`, or `service_role`; only `postgres`-owned SECURITY DEFINER
--     triggers/RPCs can record or consume stub provenance.
--   - `create_staff_profile_safe` and `register_student_safe` acquire
--     `pg_advisory_xact_lock(hashtext('al_ameen_super_admin_protection'))` (exact same lock
--     key as Migrations 003 and 009) and lock the actor row `FOR UPDATE`, preventing
--     concurrent actor suspension/demotion from racing with staff or student registration.
--   - `register_student_safe` preserves exact existing `POST /api/portal/students`
--     permissions: active `super_admin`, `admin`, or `teacher` (with verified
--     `teacher_assignments` row for `p_class_id`). `principal` is intentionally NOT allowed.
--   - Preserves Migration 009 column-level `UPDATE` and revoked `DELETE` on `public.profiles`.
--   - Does NOT use `CASCADE`.
--   - Do NOT execute automatically; apply manually as `postgres` in Supabase SQL Editor.
--
-- ============================================================================
-- PRE-APPLICATION READ-ONLY SNAPSHOT (Run manually before applying)
-- ============================================================================
-- 1. Confirm a recent Supabase backup / PITR restore point exists.
-- 2. Confirm Migrations 003, 007, 008, and 009 are already applied:
--      SELECT to_regprocedure('public.assert_super_admin_count_valid(uuid)'),
--             to_regprocedure('public.complete_super_admin_bootstrap(uuid,text,text,text,text,integer)'),
--             to_regprocedure('public.update_user_status_safe(uuid,uuid,text)'),
--             to_regprocedure('public.update_user_role_safe(uuid,uuid,text)');
-- 3. Snapshot current service_role grants on public.profiles:
--      SELECT grantee, table_name, column_name, privilege_type
--      FROM information_schema.column_privileges
--      WHERE table_schema = 'public'
--        AND table_name = 'profiles'
--        AND grantee = 'service_role'
--      ORDER BY privilege_type, column_name;

BEGIN;

-- ============================================================================
-- 1. FAIL-CLOSED PRE-CHECK: Confirm Migrations 003, 007 & 009 are installed
-- ============================================================================

DO $$
BEGIN
  IF pg_catalog.to_regprocedure('public.assert_super_admin_count_valid(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Migration 010 prerequisite missing: public.assert_super_admin_count_valid(uuid) from Migration 003 is required.';
  END IF;

  IF pg_catalog.to_regprocedure('public.get_my_role()') IS NULL THEN
    RAISE EXCEPTION 'Migration 010 prerequisite missing: public.get_my_role() from Migration 003 is required.';
  END IF;

  IF pg_catalog.to_regprocedure('public.complete_super_admin_bootstrap(uuid,text,text,text,text,integer)') IS NULL THEN
    RAISE EXCEPTION 'Migration 010 prerequisite missing: public.complete_super_admin_bootstrap(uuid,text,text,text,text,integer) from Migration 007 is required.';
  END IF;

  IF pg_catalog.to_regprocedure('public.update_user_status_safe(uuid,uuid,text)') IS NULL
     OR pg_catalog.to_regprocedure('public.update_user_role_safe(uuid,uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'Migration 010 prerequisite missing: Migration 009 RPCs (update_user_status_safe, update_user_role_safe) must be applied first.';
  END IF;

  IF pg_catalog.has_column_privilege('service_role', 'public.profiles', 'role', 'UPDATE')
     OR pg_catalog.has_column_privilege('service_role', 'public.profiles', 'status', 'UPDATE')
     OR pg_catalog.has_table_privilege('service_role', 'public.profiles', 'DELETE') THEN
    RAISE EXCEPTION 'Migration 010 prerequisite missing: apply Migration 009 service_role UPDATE/DELETE confinement on public.profiles first.';
  END IF;
END $$;

-- ============================================================================
-- 1b. UNFORGEABLE AUTH-TRIGGER STUB PROVENANCE & BOOTSTRAP COMPATIBILITY
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.auth_profile_stubs (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

ALTER TABLE public.auth_profile_stubs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auth_profile_stubs FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_inserted INTEGER := 0;
BEGIN
  INSERT INTO public.profiles (id, email, full_name, role, status)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(
      NULLIF(pg_catalog.btrim(COALESCE(NEW.raw_user_meta_data->>'full_name', '')), ''),
      NULLIF(pg_catalog.split_part(COALESCE(NEW.email, ''), '@', 1), ''),
      'Pending User'
    ),
    'student'::public.user_role,
    'pending'::public.account_status
  )
  ON CONFLICT (id) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 1 THEN
    INSERT INTO public.auth_profile_stubs (user_id)
    VALUES (NEW.id)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.handle_new_user() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Ensure complete_super_admin_bootstrap enforces stub provenance even if Migration 007
-- was applied earlier prior to the provenance update.
DO $$
DECLARE
  v_pgcrypto_schema TEXT;
  v_digest_expr     TEXT;
BEGIN
  SELECT n.nspname
  INTO v_pgcrypto_schema
  FROM pg_catalog.pg_extension e
  JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pgcrypto';

  IF v_pgcrypto_schema IS NULL THEN
    RAISE EXCEPTION 'Required extension "pgcrypto" is not installed.';
  END IF;

  v_digest_expr := pg_catalog.format('%I.digest', v_pgcrypto_schema);

  EXECUTE pg_catalog.format($fn$
    CREATE OR REPLACE FUNCTION public.complete_super_admin_bootstrap(
      p_user_id UUID,
      p_email TEXT,
      p_full_name TEXT,
      p_claim_token TEXT,
      p_phone TEXT DEFAULT NULL,
      p_lease_seconds INTEGER DEFAULT 120
    )
    RETURNS JSONB
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = ''
    AS $body$
    DECLARE
      v_lock RECORD;
      v_other_admin BOOLEAN;
      v_auth_email TEXT;
      v_existing_role public.user_role;
      v_existing_status public.account_status;
      v_existing_reg TEXT;
      v_existing_phone TEXT;
      v_existing_mcp BOOLEAN;
      v_stub_user_id UUID;
      v_profile public.profiles%%ROWTYPE;
      v_provided_hash TEXT;
      v_lease_secs INTEGER;
    BEGIN
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('al_ameen_super_admin_bootstrap'));

      IF p_user_id IS NULL
         OR pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_email, ''))) < 3
         OR pg_catalog.strpos(pg_catalog.btrim(COALESCE(p_email, '')), '@') <= 1
         OR pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_full_name, ''))) < 3
         OR p_claim_token IS NULL
         OR pg_catalog.char_length(pg_catalog.btrim(p_claim_token)) = 0 THEN
        RAISE EXCEPTION 'Valid administrator ID, email, full name, and claim token are required.'
          USING ERRCODE = '22023';
      END IF;

      SELECT * INTO v_lock
      FROM public.system_bootstrap_lock
      WHERE id = 1
      FOR UPDATE;

      IF NOT FOUND OR v_lock.status IS DISTINCT FROM 'in_progress' THEN
        RAISE EXCEPTION 'Initial administrator bootstrap lock is not active or has already completed.';
      END IF;

      v_provided_hash := pg_catalog.encode(%s(pg_catalog.btrim(p_claim_token), 'sha256'::text), 'hex');
      IF v_lock.claim_token_hash IS DISTINCT FROM v_provided_hash THEN
        RAISE EXCEPTION 'Invalid or superseded bootstrap claim token.';
      END IF;

      v_lease_secs := GREATEST(10, COALESCE(p_lease_seconds, 120));
      IF v_lock.claimed_at IS NULL OR v_lock.claimed_at < pg_catalog.clock_timestamp() - pg_catalog.make_interval(secs => v_lease_secs) THEN
        RAISE EXCEPTION 'Bootstrap claim lease has expired.';
      END IF;

      SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id <> p_user_id
          AND role IN ('super_admin'::public.user_role, 'admin'::public.user_role)
          AND status = 'active'::public.account_status
      ) INTO v_other_admin;

      IF v_other_admin THEN
        RAISE EXCEPTION 'Initial administrator has already been configured.';
      END IF;

      SELECT pg_catalog.lower(pg_catalog.btrim(COALESCE(u.email, ''))) INTO v_auth_email
      FROM auth.users u
      WHERE u.id = p_user_id;

      IF NOT FOUND OR v_auth_email = '' OR v_auth_email IS DISTINCT FROM pg_catalog.lower(pg_catalog.btrim(COALESCE(p_email, ''))) THEN
        RAISE EXCEPTION 'Supabase Auth user ID and email do not match the intended account.';
      END IF;

      SELECT p.role, p.status, p.reg_number, p.phone, p.must_change_password
      INTO v_existing_role, v_existing_status, v_existing_reg, v_existing_phone, v_existing_mcp
      FROM public.profiles p
      WHERE p.id = p_user_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Existing or unverified Auth accounts cannot be promoted during initial administrator bootstrap: missing profile stub.'
          USING ERRCODE = '23505';
      END IF;

      IF v_existing_role IS DISTINCT FROM 'student'::public.user_role
         OR v_existing_status IS DISTINCT FROM 'pending'::public.account_status
         OR v_existing_reg IS NOT NULL
         OR v_existing_phone IS NOT NULL
         OR v_existing_mcp IS TRUE
         OR EXISTS (SELECT 1 FROM public.student_profiles sp WHERE sp.user_id = p_user_id)
         OR EXISTS (SELECT 1 FROM public.teacher_assignments ta WHERE ta.teacher_user_id = p_user_id)
         OR EXISTS (SELECT 1 FROM public.parent_links pl WHERE pl.parent_user_id = p_user_id) THEN
        RAISE EXCEPTION 'Existing user accounts cannot be promoted during initial administrator bootstrap.'
          USING ERRCODE = '23505';
      END IF;

      DELETE FROM public.auth_profile_stubs s
      WHERE s.user_id = p_user_id
      RETURNING s.user_id INTO v_stub_user_id;

      IF v_stub_user_id IS NULL THEN
        RAISE EXCEPTION 'Existing user accounts cannot be promoted during initial administrator bootstrap: missing Auth-trigger stub provenance.'
          USING ERRCODE = '23505';
      END IF;

      UPDATE public.profiles
      SET email = pg_catalog.lower(pg_catalog.btrim(p_email)),
          full_name = pg_catalog.btrim(p_full_name),
          phone = NULLIF(pg_catalog.btrim(COALESCE(p_phone, '')), ''),
          role = 'super_admin'::public.user_role,
          status = 'active'::public.account_status,
          must_change_password = FALSE,
          updated_at = pg_catalog.clock_timestamp()
      WHERE id = p_user_id
      RETURNING * INTO v_profile;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Existing or unverified Auth accounts cannot be promoted during initial administrator bootstrap.'
          USING ERRCODE = '23505';
      END IF;

      INSERT INTO public.system_bootstrap_lock (id, status, claimed_at, claim_token_hash, completed_by)
      VALUES (1, 'completed', pg_catalog.clock_timestamp(), NULL, p_user_id)
      ON CONFLICT (id) DO UPDATE SET
        status = 'completed',
        claimed_at = pg_catalog.clock_timestamp(),
        claim_token_hash = NULL,
        completed_by = p_user_id;

      RETURN pg_catalog.jsonb_build_object(
        'id', v_profile.id,
        'email', v_profile.email,
        'reg_number', v_profile.reg_number,
        'full_name', v_profile.full_name,
        'phone', v_profile.phone,
        'role', v_profile.role,
        'status', v_profile.status,
        'must_change_password', v_profile.must_change_password
      );
    END;
    $body$;
  $fn$, v_digest_expr);
END $$;

-- ============================================================================
-- 2. ATOMIC RPC: public.create_staff_profile_safe(...)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.create_staff_profile_safe(
  p_actor_id UUID,
  p_new_user_id UUID,
  p_email TEXT,
  p_full_name TEXT,
  p_phone TEXT,
  p_role TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_email TEXT;
  v_clean_name TEXT;
  v_clean_phone TEXT;
  v_clean_role TEXT;
  v_actor RECORD;
  v_auth_email TEXT;
  v_existing_role public.user_role;
  v_existing_status public.account_status;
  v_existing_reg TEXT;
  v_existing_phone TEXT;
  v_existing_mcp BOOLEAN;
  v_stub_user_id UUID;
  v_email_taken BOOLEAN;
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF p_actor_id IS NULL OR p_new_user_id IS NULL THEN
    RAISE EXCEPTION 'Actor and new user identifiers are required.'
      USING ERRCODE = '22023';
  END IF;

  -- Prevent caller spoofing if ever invoked under an authenticated JWT context
  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Only active administrators can create staff accounts.'
      USING ERRCODE = '42501';
  END IF;

  v_clean_email := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_email, '')));
  v_clean_name := pg_catalog.btrim(COALESCE(p_full_name, ''));
  v_clean_phone := NULLIF(pg_catalog.btrim(COALESCE(p_phone, '')), '');
  v_clean_role := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_role, '')));

  IF pg_catalog.char_length(v_clean_name) < 3
     OR pg_catalog.char_length(v_clean_email) < 3
     OR pg_catalog.strpos(v_clean_email, '@') <= 1 THEN
    RAISE EXCEPTION 'Valid name, email address, role, and password (min 8 chars) are required.'
      USING ERRCODE = '22023';
  END IF;

  -- Shared transaction-level advisory lock with Migration 003 & Migration 009
  -- Serializes actor suspension/demotion against concurrent staff/admin creation
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('al_ameen_super_admin_protection'));

  SELECT id, full_name, role, status
  INTO v_actor
  FROM public.profiles
  WHERE id = p_actor_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_actor.status IS DISTINCT FROM 'active'::public.account_status
     OR v_actor.role NOT IN ('super_admin'::public.user_role, 'admin'::public.user_role) THEN
    RAISE EXCEPTION 'Only active administrators can create staff accounts.'
      USING ERRCODE = '42501';
  END IF;

  IF v_clean_role IN ('super_admin', 'admin')
     AND v_actor.role IS DISTINCT FROM 'super_admin'::public.user_role THEN
    RAISE EXCEPTION 'Only a Super Administrator can create Administrator accounts.'
      USING ERRCODE = '42501';
  END IF;

  IF v_clean_role NOT IN ('super_admin', 'admin', 'principal', 'teacher', 'parent') THEN
    RAISE EXCEPTION 'Role must be super_admin, admin, principal, teacher, or parent.'
      USING ERRCODE = '22023';
  END IF;

  -- Verify target Auth account exists and matches the intended normalized email
  SELECT pg_catalog.lower(pg_catalog.btrim(COALESCE(u.email, '')))
  INTO v_auth_email
  FROM auth.users u
  WHERE u.id = p_new_user_id;

  IF NOT FOUND OR v_auth_email = '' OR v_auth_email IS DISTINCT FROM v_clean_email THEN
    RAISE EXCEPTION 'Auth user ID and email do not match the intended account.'
      USING ERRCODE = '22023';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id <> p_new_user_id
      AND pg_catalog.lower(COALESCE(p.email, '')) = v_clean_email
  ) INTO v_email_taken;

  IF v_email_taken THEN
    RAISE EXCEPTION 'Email already registered.'
      USING ERRCODE = '23505';
  END IF;

  -- Require a genuinely new, untouched Auth-trigger stub carrying valid provenance
  SELECT p.role, p.status, p.reg_number, p.phone, p.must_change_password
  INTO v_existing_role, v_existing_status, v_existing_reg, v_existing_phone, v_existing_mcp
  FROM public.profiles p
  WHERE p.id = p_new_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Existing or unverified Auth account cannot be overwritten during staff account creation: missing profile stub.'
      USING ERRCODE = '23505';
  END IF;

  IF v_existing_role IS DISTINCT FROM 'student'::public.user_role
     OR v_existing_status IS DISTINCT FROM 'pending'::public.account_status
     OR v_existing_reg IS NOT NULL
     OR v_existing_phone IS NOT NULL
     OR v_existing_mcp IS TRUE
     OR EXISTS (SELECT 1 FROM public.student_profiles sp WHERE sp.user_id = p_new_user_id)
     OR EXISTS (SELECT 1 FROM public.teacher_assignments ta WHERE ta.teacher_user_id = p_new_user_id)
     OR EXISTS (SELECT 1 FROM public.parent_links pl WHERE pl.parent_user_id = p_new_user_id) THEN
    RAISE EXCEPTION 'Existing user account cannot be overwritten during staff account creation.'
      USING ERRCODE = '23505';
  END IF;

  DELETE FROM public.auth_profile_stubs s
  WHERE s.user_id = p_new_user_id
  RETURNING s.user_id INTO v_stub_user_id;

  IF v_stub_user_id IS NULL THEN
    RAISE EXCEPTION 'Existing user account cannot be overwritten during staff account creation: missing Auth-trigger stub provenance.'
      USING ERRCODE = '23505';
  END IF;

  UPDATE public.profiles
  SET email = v_clean_email,
      full_name = v_clean_name,
      phone = v_clean_phone,
      role = v_clean_role::public.user_role,
      status = 'active'::public.account_status,
      must_change_password = FALSE,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = p_new_user_id
  RETURNING * INTO v_profile;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Existing user account cannot be overwritten during staff account creation.'
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_name,
    actor_role,
    action,
    entity_type,
    entity_id,
    details
  )
  VALUES (
    v_actor.id,
    v_actor.full_name,
    v_actor.role::text,
    'CREATE_STAFF_USER',
    'user',
    v_profile.id::text,
    'Created ' || v_clean_role || ': ' || v_clean_name
  );

  RETURN pg_catalog.jsonb_build_object(
    'id', v_profile.id,
    'email', v_profile.email,
    'full_name', v_profile.full_name,
    'role', v_profile.role::text,
    'status', v_profile.status::text,
    'actor_role', v_actor.role::text
  );
END;
$$;

-- ============================================================================
-- 3. REPLACE NARROW STUDENT PROFILE RPC WITH ATOMIC public.register_student_safe(...)
-- ============================================================================
-- Safely remove any prior narrow create_student_profile_safe without CASCADE.

DO $$
DECLARE
  v_old_fn REGPROCEDURE := pg_catalog.to_regprocedure('public.create_student_profile_safe(uuid,uuid,text,text,text,text)');
  v_dep_count INTEGER := 0;
  v_dep_summary TEXT;
BEGIN
  IF v_old_fn IS NOT NULL THEN
    SELECT pg_catalog.count(*)::integer, pg_catalog.string_agg(pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid), ', ')
    INTO v_dep_count, v_dep_summary
    FROM pg_catalog.pg_depend d
    WHERE d.refclassid = 'pg_catalog.pg_proc'::regclass
      AND d.refobjid = v_old_fn
      AND d.deptype IN ('n', 'a', 'i')
      AND d.classid <> 'pg_catalog.pg_extension'::regclass;

    IF v_dep_count > 0 THEN
      RAISE EXCEPTION 'Aborting Migration 010: found % dependent object(s) on public.create_student_profile_safe (%).', v_dep_count, v_dep_summary;
    END IF;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.create_student_profile_safe(UUID, UUID, TEXT, TEXT, TEXT, TEXT) RESTRICT;

-- Preserves exact existing `POST /api/portal/students` authorization rules:
--   active `super_admin`, `admin`, or `teacher` (assigned to `p_class_id`).
-- `principal` is intentionally NOT permitted.
CREATE OR REPLACE FUNCTION public.register_student_safe(
  p_actor_id UUID,
  p_new_user_id UUID,
  p_reg_number TEXT,
  p_full_name TEXT,
  p_gender TEXT,
  p_date_of_birth TEXT,
  p_parent_name TEXT,
  p_parent_phone TEXT,
  p_parent_email TEXT,
  p_admission_date TEXT,
  p_photo_url TEXT,
  p_session_id TEXT,
  p_class_id TEXT,
  p_department_id TEXT,
  p_subject_ids TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_reg TEXT;
  v_clean_name TEXT;
  v_clean_gender TEXT;
  v_clean_dob TEXT;
  v_clean_parent_name TEXT;
  v_clean_parent_phone TEXT;
  v_clean_parent_email TEXT;
  v_clean_adm_date TEXT;
  v_clean_photo_url TEXT;
  v_clean_session_id TEXT;
  v_clean_class_id TEXT;
  v_clean_dept_id TEXT;
  v_resolved_dept_id TEXT;
  v_expected_auth_email TEXT;
  v_auth_email TEXT;
  v_actor RECORD;
  v_class_level TEXT;
  v_is_assigned BOOLEAN;
  v_dedup_subjects TEXT[];
  v_found_subject_count INTEGER := 0;
  v_existing_role public.user_role;
  v_existing_status public.account_status;
  v_existing_reg TEXT;
  v_existing_phone TEXT;
  v_existing_mcp BOOLEAN;
  v_stub_user_id UUID;
  v_reg_taken BOOLEAN;
  v_student_id TEXT;
  v_enrollment_id TEXT;
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF p_actor_id IS NULL OR p_new_user_id IS NULL THEN
    RAISE EXCEPTION 'Actor and student user identifiers are required.'
      USING ERRCODE = '22023';
  END IF;

  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Only authorized staff members can register students.'
      USING ERRCODE = '42501';
  END IF;

  v_clean_reg := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_reg_number, '')));
  v_clean_name := pg_catalog.btrim(COALESCE(p_full_name, ''));
  v_clean_gender := pg_catalog.btrim(COALESCE(p_gender, ''));
  v_clean_dob := NULLIF(pg_catalog.btrim(COALESCE(p_date_of_birth, '')), '');
  v_clean_parent_name := pg_catalog.btrim(COALESCE(p_parent_name, ''));
  v_clean_parent_phone := pg_catalog.btrim(COALESCE(p_parent_phone, ''));
  v_clean_parent_email := NULLIF(pg_catalog.btrim(COALESCE(p_parent_email, '')), '');
  v_clean_adm_date := COALESCE(
    NULLIF(pg_catalog.btrim(COALESCE(p_admission_date, '')), ''),
    pg_catalog.to_char(pg_catalog.clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD')
  );
  v_clean_photo_url := NULLIF(pg_catalog.btrim(COALESCE(p_photo_url, '')), '');
  v_clean_session_id := pg_catalog.btrim(COALESCE(p_session_id, ''));
  v_clean_class_id := pg_catalog.btrim(COALESCE(p_class_id, ''));
  v_clean_dept_id := NULLIF(pg_catalog.btrim(COALESCE(p_department_id, '')), '');

  IF v_clean_name = ''
     OR v_clean_gender NOT IN ('Male', 'Female')
     OR v_clean_parent_name = ''
     OR v_clean_parent_phone = ''
     OR v_clean_session_id = ''
     OR v_clean_class_id = '' THEN
    RAISE EXCEPTION 'Full name, gender, parent contact, session, and class are required.'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_reg !~ '^[A-Z0-9/_-]{3,32}$' THEN
    RAISE EXCEPTION 'Registration number must be 3–32 characters using letters, numbers, /, _, or -.'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_photo_url IS NOT NULL
     AND v_clean_photo_url !~* '^/api/portal/student-photo/[a-f0-9-]+\.(jpg|png|webp)$' THEN
    RAISE EXCEPTION 'Invalid student photo URL.'
      USING ERRCODE = '22023';
  END IF;

  -- Shared transaction-level advisory lock with Migrations 003 & 009
  -- Serializes concurrent actor suspension/role-change against student registration
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('al_ameen_super_admin_protection'));

  SELECT id, full_name, role, status
  INTO v_actor
  FROM public.profiles
  WHERE id = p_actor_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_actor.status IS DISTINCT FROM 'active'::public.account_status
     OR v_actor.role NOT IN ('super_admin'::public.user_role, 'admin'::public.user_role, 'teacher'::public.user_role) THEN
    RAISE EXCEPTION 'Only authorized staff members can register students.'
      USING ERRCODE = '42501';
  END IF;

  IF v_actor.role = 'teacher'::public.user_role THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.teacher_assignments ta
      WHERE ta.teacher_user_id = v_actor.id
        AND ta.class_id = v_clean_class_id
    ) INTO v_is_assigned;

    IF NOT v_is_assigned THEN
      RAISE EXCEPTION 'Teachers can only register students into their assigned classes.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Validate academic session, class, department, and subject relationships
  PERFORM 1 FROM public.academic_sessions s WHERE s.id = v_clean_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid academic session selected.'
      USING ERRCODE = '22023';
  END IF;

  SELECT c.level INTO v_class_level
  FROM public.classes c
  WHERE c.id = v_clean_class_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid class selected.'
      USING ERRCODE = '22023';
  END IF;

  IF v_class_level = 'Senior' AND v_clean_dept_id IS NULL THEN
    RAISE EXCEPTION 'Senior Secondary students must be assigned to a department (Science, Commercial, or Arts).'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_dept_id IS NOT NULL THEN
    PERFORM 1 FROM public.departments d WHERE d.id = v_clean_dept_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invalid department selected.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  v_resolved_dept_id := CASE WHEN v_class_level = 'Senior' THEN v_clean_dept_id ELSE NULL END;

  v_dedup_subjects := ARRAY(
    SELECT DISTINCT pg_catalog.btrim(sid)
    FROM pg_catalog.unnest(COALESCE(p_subject_ids, ARRAY[]::TEXT[])) AS sid
    WHERE NULLIF(pg_catalog.btrim(sid), '') IS NOT NULL
  );

  IF COALESCE(pg_catalog.array_length(v_dedup_subjects, 1), 0) > 0 THEN
    SELECT pg_catalog.count(*)::integer INTO v_found_subject_count
    FROM public.subjects sub
    WHERE sub.id = ANY(v_dedup_subjects);

    IF v_found_subject_count <> pg_catalog.array_length(v_dedup_subjects, 1) THEN
      RAISE EXCEPTION 'One or more selected subjects do not exist.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Verify target Auth account exists and matches expected synthetic student email
  v_expected_auth_email :=
    'reg_' || pg_catalog.regexp_replace(pg_catalog.lower(v_clean_reg), '[^a-z0-9]', '_', 'g') || '@students.alameen.internal';

  SELECT pg_catalog.lower(pg_catalog.btrim(COALESCE(u.email, '')))
  INTO v_auth_email
  FROM auth.users u
  WHERE u.id = p_new_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student Auth account does not exist.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_auth_email IS DISTINCT FROM v_expected_auth_email THEN
    RAISE EXCEPTION 'Student Auth account email does not match registration number %.', v_clean_reg
      USING ERRCODE = '22023';
  END IF;

  -- Check registration number uniqueness across both profiles and student_profiles
  SELECT (
    EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id <> p_new_user_id
        AND pg_catalog.upper(COALESCE(p.reg_number, '')) = v_clean_reg
    )
    OR EXISTS (
      SELECT 1
      FROM public.student_profiles sp
      WHERE pg_catalog.upper(sp.reg_number) = v_clean_reg
    )
  ) INTO v_reg_taken;

  IF v_reg_taken THEN
    RAISE EXCEPTION 'Registration number % already exists.', v_clean_reg
      USING ERRCODE = '23505';
  END IF;

  IF EXISTS (SELECT 1 FROM public.student_profiles sp WHERE sp.user_id = p_new_user_id) THEN
    RAISE EXCEPTION 'Existing user account cannot be overwritten during student registration.'
      USING ERRCODE = '23505';
  END IF;

  -- Require a genuinely new, untouched Auth-trigger stub carrying valid provenance
  SELECT p.role, p.status, p.reg_number, p.phone, p.must_change_password
  INTO v_existing_role, v_existing_status, v_existing_reg, v_existing_phone, v_existing_mcp
  FROM public.profiles p
  WHERE p.id = p_new_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Existing or unverified Auth account cannot be overwritten during student registration: missing profile stub.'
      USING ERRCODE = '23505';
  END IF;

  IF v_existing_role IS DISTINCT FROM 'student'::public.user_role
     OR v_existing_status IS DISTINCT FROM 'pending'::public.account_status
     OR v_existing_reg IS NOT NULL
     OR v_existing_phone IS NOT NULL
     OR v_existing_mcp IS TRUE
     OR EXISTS (SELECT 1 FROM public.teacher_assignments ta WHERE ta.teacher_user_id = p_new_user_id)
     OR EXISTS (SELECT 1 FROM public.parent_links pl WHERE pl.parent_user_id = p_new_user_id) THEN
    RAISE EXCEPTION 'Existing user account cannot be overwritten during student registration.'
      USING ERRCODE = '23505';
  END IF;

  DELETE FROM public.auth_profile_stubs s
  WHERE s.user_id = p_new_user_id
  RETURNING s.user_id INTO v_stub_user_id;

  IF v_stub_user_id IS NULL THEN
    RAISE EXCEPTION 'Existing user account cannot be overwritten during student registration: missing Auth-trigger stub provenance.'
      USING ERRCODE = '23505';
  END IF;

  UPDATE public.profiles
  SET email = NULL,
      reg_number = v_clean_reg,
      full_name = v_clean_name,
      phone = v_clean_parent_phone,
      role = 'student'::public.user_role,
      status = 'active'::public.account_status,
      must_change_password = TRUE,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = p_new_user_id
  RETURNING * INTO v_profile;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Existing user account cannot be overwritten during student registration.'
      USING ERRCODE = '23505';
  END IF;

  v_student_id := pg_catalog.gen_random_uuid()::text;
  v_enrollment_id := pg_catalog.gen_random_uuid()::text;

  INSERT INTO public.student_profiles (
    id,
    user_id,
    reg_number,
    full_name,
    gender,
    date_of_birth,
    parent_name,
    parent_phone,
    parent_email,
    admission_date,
    photo_url
  )
  VALUES (
    v_student_id,
    p_new_user_id,
    v_clean_reg,
    v_clean_name,
    v_clean_gender,
    v_clean_dob,
    v_clean_parent_name,
    v_clean_parent_phone,
    v_clean_parent_email,
    v_clean_adm_date,
    v_clean_photo_url
  );

  INSERT INTO public.student_enrollments (
    id,
    student_id,
    session_id,
    class_id,
    department_id,
    status
  )
  VALUES (
    v_enrollment_id,
    v_student_id,
    v_clean_session_id,
    v_clean_class_id,
    v_resolved_dept_id,
    'active'
  );

  IF COALESCE(pg_catalog.array_length(v_dedup_subjects, 1), 0) > 0 THEN
    INSERT INTO public.student_subjects (id, enrollment_id, subject_id)
    SELECT pg_catalog.gen_random_uuid()::text, v_enrollment_id, sid
    FROM pg_catalog.unnest(v_dedup_subjects) AS sid
    ON CONFLICT (enrollment_id, subject_id) DO NOTHING;
  END IF;

  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_name,
    actor_role,
    action,
    entity_type,
    entity_id,
    details
  )
  VALUES (
    v_actor.id,
    v_actor.full_name,
    v_actor.role::text,
    'REGISTER_STUDENT',
    'student',
    v_student_id,
    v_clean_name || ' (' || v_clean_reg || ')'
  );

  RETURN pg_catalog.jsonb_build_object(
    'student_id', v_student_id,
    'enrollment_id', v_enrollment_id,
    'reg_number', v_clean_reg
  );
END;
$$;

-- ============================================================================
-- 4. ATOMIC RPC: public.register_teacher_profile_safe(...)
-- ============================================================================
-- Public self-registration request: strictly forces role='teacher', status='pending'.

CREATE OR REPLACE FUNCTION public.register_teacher_profile_safe(
  p_new_user_id UUID,
  p_email TEXT,
  p_full_name TEXT,
  p_phone TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_email TEXT;
  v_clean_name TEXT;
  v_clean_phone TEXT;
  v_auth_email TEXT;
  v_existing_role public.user_role;
  v_existing_status public.account_status;
  v_existing_reg TEXT;
  v_existing_phone TEXT;
  v_existing_mcp BOOLEAN;
  v_stub_user_id UUID;
  v_email_taken BOOLEAN;
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF p_new_user_id IS NULL THEN
    RAISE EXCEPTION 'New user identifier is required.'
      USING ERRCODE = '22023';
  END IF;

  v_clean_email := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_email, '')));
  v_clean_name := pg_catalog.btrim(COALESCE(p_full_name, ''));
  v_clean_phone := pg_catalog.btrim(COALESCE(p_phone, ''));

  IF pg_catalog.char_length(v_clean_name) < 3
     OR pg_catalog.char_length(v_clean_email) < 3
     OR pg_catalog.strpos(v_clean_email, '@') <= 1
     OR pg_catalog.char_length(v_clean_phone) < 7 THEN
    RAISE EXCEPTION 'Please enter your full name, valid email address, phone number, and a password of at least 8 characters.'
      USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.lower(pg_catalog.btrim(COALESCE(u.email, '')))
  INTO v_auth_email
  FROM auth.users u
  WHERE u.id = p_new_user_id;

  IF NOT FOUND OR v_auth_email = '' OR v_auth_email IS DISTINCT FROM v_clean_email THEN
    RAISE EXCEPTION 'Auth user ID and email do not match the teacher registration account.'
      USING ERRCODE = '22023';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id <> p_new_user_id
      AND pg_catalog.lower(COALESCE(p.email, '')) = v_clean_email
  ) INTO v_email_taken;

  IF v_email_taken THEN
    RAISE EXCEPTION 'An account with this email address already exists.'
      USING ERRCODE = '23505';
  END IF;

  -- Require a genuinely new, untouched Auth-trigger stub carrying valid provenance
  SELECT p.role, p.status, p.reg_number, p.phone, p.must_change_password
  INTO v_existing_role, v_existing_status, v_existing_reg, v_existing_phone, v_existing_mcp
  FROM public.profiles p
  WHERE p.id = p_new_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Existing or unverified Auth account cannot be converted during teacher registration: missing profile stub.'
      USING ERRCODE = '23505';
  END IF;

  IF v_existing_role IS DISTINCT FROM 'student'::public.user_role
     OR v_existing_status IS DISTINCT FROM 'pending'::public.account_status
     OR v_existing_reg IS NOT NULL
     OR v_existing_phone IS NOT NULL
     OR v_existing_mcp IS TRUE
     OR EXISTS (SELECT 1 FROM public.student_profiles sp WHERE sp.user_id = p_new_user_id)
     OR EXISTS (SELECT 1 FROM public.teacher_assignments ta WHERE ta.teacher_user_id = p_new_user_id)
     OR EXISTS (SELECT 1 FROM public.parent_links pl WHERE pl.parent_user_id = p_new_user_id) THEN
    RAISE EXCEPTION 'An account with this email address already exists.'
      USING ERRCODE = '23505';
  END IF;

  DELETE FROM public.auth_profile_stubs s
  WHERE s.user_id = p_new_user_id
  RETURNING s.user_id INTO v_stub_user_id;

  IF v_stub_user_id IS NULL THEN
    RAISE EXCEPTION 'Existing or unverified Auth account cannot be converted during teacher registration: missing Auth-trigger stub provenance.'
      USING ERRCODE = '23505';
  END IF;

  UPDATE public.profiles
  SET email = v_clean_email,
      full_name = v_clean_name,
      phone = v_clean_phone,
      role = 'teacher'::public.user_role,
      status = 'pending'::public.account_status,
      must_change_password = FALSE,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = p_new_user_id
  RETURNING * INTO v_profile;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'An account with this email address already exists.'
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.notifications (target_role, title, message)
  VALUES (
    'admin',
    'Pending Teacher Registration',
    v_clean_name || ' (' || v_clean_email || ') requested a teacher portal account.'
  );

  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_name,
    actor_role,
    action,
    entity_type,
    entity_id,
    details
  )
  VALUES (
    v_profile.id,
    v_clean_name,
    'teacher',
    'TEACHER_REQUEST_ACCOUNT',
    'user',
    v_profile.id::text,
    'Teacher account pending administrator approval'
  );

  RETURN pg_catalog.jsonb_build_object(
    'id', v_profile.id,
    'email', v_profile.email,
    'full_name', v_profile.full_name,
    'role', v_profile.role::text,
    'status', v_profile.status::text
  );
END;
$$;

-- ============================================================================
-- 5. STRICT OWNERSHIP, RPC EXECUTE GRANTS & REVOKE DIRECT service_role INSERT
-- ============================================================================

ALTER FUNCTION public.create_staff_profile_safe(UUID, UUID, TEXT, TEXT, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.register_student_safe(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[]) OWNER TO postgres;
ALTER FUNCTION public.register_teacher_profile_safe(UUID, TEXT, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.complete_super_admin_bootstrap(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.create_staff_profile_safe(UUID, UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_staff_profile_safe(UUID, UUID, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.register_student_safe(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_student_safe(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[]) TO service_role;

REVOKE ALL ON FUNCTION public.register_teacher_profile_safe(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_teacher_profile_safe(UUID, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.complete_super_admin_bootstrap(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_super_admin_bootstrap(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER) TO service_role;

-- Completely close direct service_role INSERT on public.profiles (Option A)
REVOKE INSERT ON TABLE public.profiles FROM service_role;

-- ============================================================================
-- 6. TRANSACTIONAL SELF-VERIFICATION (fail-closed if anything is misconfigured)
-- ============================================================================

DO $$
DECLARE
  v_fn TEXT;
  v_overload_count INTEGER;
  v_sig TEXT;
  v_owner TEXT;
  v_public_exec BOOLEAN;
  v_trigger_enabled CHAR;
BEGIN
  IF pg_catalog.to_regprocedure('public.create_student_profile_safe(uuid,uuid,text,text,text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'Verification failed: deprecated public.create_student_profile_safe must not remain.';
  END IF;

  FOREACH v_fn IN ARRAY ARRAY[
    'create_staff_profile_safe',
    'register_student_safe',
    'register_teacher_profile_safe',
    'complete_super_admin_bootstrap'
  ]
  LOOP
    SELECT pg_catalog.count(*)::integer INTO v_overload_count
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = v_fn;

    IF v_overload_count <> 1 THEN
      RAISE EXCEPTION 'Verification failed: expected exactly 1 overload of public.%, found %.', v_fn, v_overload_count;
    END IF;
  END LOOP;

  FOREACH v_sig IN ARRAY ARRAY[
    'public.create_staff_profile_safe(uuid,uuid,text,text,text,text)',
    'public.register_student_safe(uuid,uuid,text,text,text,text,text,text,text,text,text,text,text,text,text[])',
    'public.register_teacher_profile_safe(uuid,text,text,text)',
    'public.complete_super_admin_bootstrap(uuid,text,text,text,text,integer)'
  ]
  LOOP
    SELECT pg_catalog.pg_get_userbyid(p.proowner) INTO v_owner
    FROM pg_catalog.pg_proc p
    WHERE p.oid = pg_catalog.to_regprocedure(v_sig);

    IF v_owner IS DISTINCT FROM 'postgres' THEN
      RAISE EXCEPTION 'Verification failed: % must be owned by postgres (found %).', v_sig, v_owner;
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc p,
           pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
      WHERE p.oid = pg_catalog.to_regprocedure(v_sig)
        AND acl.grantee = 0
        AND acl.privilege_type = 'EXECUTE'
    ) INTO v_public_exec;

    IF v_public_exec THEN
      RAISE EXCEPTION 'Verification failed: PUBLIC must NOT have EXECUTE on %.', v_sig;
    END IF;
    IF NOT pg_catalog.has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Verification failed: service_role lacks EXECUTE on %.', v_sig;
    END IF;
    IF pg_catalog.has_function_privilege('anon', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Verification failed: anon must NOT have EXECUTE on %.', v_sig;
    END IF;
    IF pg_catalog.has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Verification failed: authenticated must NOT have EXECUTE on %.', v_sig;
    END IF;
  END LOOP;

  -- Verify unforgeable stub provenance registry & Auth trigger
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'auth_profile_stubs'
      AND c.relrowsecurity IS TRUE
  ) THEN
    RAISE EXCEPTION 'Verification failed: public.auth_profile_stubs must exist with RLS enabled.';
  END IF;

  IF pg_catalog.has_table_privilege('service_role', 'public.auth_profile_stubs', 'SELECT')
     OR pg_catalog.has_table_privilege('service_role', 'public.auth_profile_stubs', 'INSERT')
     OR pg_catalog.has_table_privilege('service_role', 'public.auth_profile_stubs', 'UPDATE')
     OR pg_catalog.has_table_privilege('service_role', 'public.auth_profile_stubs', 'DELETE')
     OR pg_catalog.has_table_privilege('authenticated', 'public.auth_profile_stubs', 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.auth_profile_stubs', 'INSERT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.auth_profile_stubs', 'UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', 'public.auth_profile_stubs', 'DELETE')
     OR pg_catalog.has_table_privilege('anon', 'public.auth_profile_stubs', 'SELECT')
     OR pg_catalog.has_table_privilege('anon', 'public.auth_profile_stubs', 'INSERT') THEN
    RAISE EXCEPTION 'Verification failed: public.auth_profile_stubs must not grant direct table privileges.';
  END IF;

  SELECT t.tgenabled INTO v_trigger_enabled
  FROM pg_catalog.pg_trigger t
  JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'auth'
    AND c.relname = 'users'
    AND t.tgname = 'on_auth_user_created'
    AND NOT t.tgisinternal;

  IF NOT FOUND OR v_trigger_enabled = 'D' THEN
    RAISE EXCEPTION 'Verification failed: trigger on_auth_user_created on auth.users is missing or disabled.';
  END IF;

  -- Confirm profile guard triggers remain enabled
  FOREACH v_fn IN ARRAY ARRAY['trg_guard_profile_insert', 'trg_guard_profile_update', 'trg_guard_profile_delete']
  LOOP
    SELECT t.tgenabled INTO v_trigger_enabled
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'profiles'
      AND t.tgname = v_fn
      AND NOT t.tgisinternal;

    IF NOT FOUND OR v_trigger_enabled = 'D' THEN
      RAISE EXCEPTION 'Verification failed: trigger % on public.profiles is missing or disabled.', v_fn;
    END IF;
  END LOOP;

  -- Confirm direct service_role privilege matrix on public.profiles (009 + 010)
  IF NOT pg_catalog.has_table_privilege('service_role', 'public.profiles', 'SELECT') THEN
    RAISE EXCEPTION 'Verification failed: service_role lacks SELECT on public.profiles.';
  END IF;
  IF pg_catalog.has_table_privilege('service_role', 'public.profiles', 'INSERT') THEN
    RAISE EXCEPTION 'Verification failed: service_role must NOT have INSERT on public.profiles.';
  END IF;
  IF pg_catalog.has_column_privilege('service_role', 'public.profiles', 'role', 'UPDATE') THEN
    RAISE EXCEPTION 'Verification failed: service_role must NOT have UPDATE on public.profiles.role.';
  END IF;
  IF pg_catalog.has_column_privilege('service_role', 'public.profiles', 'status', 'UPDATE') THEN
    RAISE EXCEPTION 'Verification failed: service_role must NOT have UPDATE on public.profiles.status.';
  END IF;
  IF pg_catalog.has_table_privilege('service_role', 'public.profiles', 'DELETE') THEN
    RAISE EXCEPTION 'Verification failed: service_role must NOT have DELETE on public.profiles.';
  END IF;
  IF NOT pg_catalog.has_column_privilege('service_role', 'public.profiles', 'must_change_password', 'UPDATE') THEN
    RAISE EXCEPTION 'Verification failed: service_role lacks UPDATE on public.profiles.must_change_password.';
  END IF;
  IF NOT pg_catalog.has_column_privilege('service_role', 'public.profiles', 'updated_at', 'UPDATE') THEN
    RAISE EXCEPTION 'Verification failed: service_role lacks UPDATE on public.profiles.updated_at.';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ============================================================================
-- ROLLBACK NOTES (Manual only — do NOT run unless intentionally reverting)
-- ============================================================================
-- To revert Migration 010 (ONLY after reverting application code so SupabaseStore
-- no longer calls these RPCs):
--   BEGIN;
--   DROP FUNCTION IF EXISTS public.create_staff_profile_safe(UUID, UUID, TEXT, TEXT, TEXT, TEXT) RESTRICT;
--   DROP FUNCTION IF EXISTS public.register_student_safe(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[]) RESTRICT;
--   DROP FUNCTION IF EXISTS public.register_teacher_profile_safe(UUID, TEXT, TEXT, TEXT) RESTRICT;
--   -- Only restore direct INSERT if intentionally reverting to pre-010 grants:
--   -- GRANT INSERT ON TABLE public.profiles TO service_role;
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
