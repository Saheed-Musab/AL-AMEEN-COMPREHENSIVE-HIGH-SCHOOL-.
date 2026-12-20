-- Al-Ameen Comprehensive High School
-- Migration 009: Cross-Instance Atomic Administrator Role & Status Protection RPCs
--
-- Purpose:
-- Provides concurrency-safe, cross-instance atomic PostgreSQL RPC functions for
-- administrator role and account-status changes, supports multiple Super Admin
-- accounts securely (explicit active Super Admin promotion with strict invariants),
-- eliminates race conditions across multiple serverless application instances, and
-- closes direct `service_role` bypasses of role/status/delete controls and the
-- last-active Super Administrator safeguard.
--
-- Note on Migration Numbering:
--   - Migration 009 is dedicated strictly to this security hardening phase.
--   - The future administrator invitation feature is deferred to Migration 010.
--
-- Super Admin Promotion Policy (explicitly documented):
--   - `public.update_user_role_safe()` ALLOWS promoting an ACTIVE non-student account
--     to `super_admin` ONLY when the caller is an active `super_admin`.
--   - Ordinary `admin`, `principal`, `teacher`, `parent`, `student`, and inactive
--     `super_admin` callers CANNOT assign `admin` or `super_admin` or modify any
--     existing `admin`/`super_admin` account (raises SQLSTATE 42501).
--   - Promoting a `pending` or `suspended` account to `super_admin` is blocked
--     (raises SQLSTATE 22023).
--   - Self-role-change, self-suspension, and student reassignment are always blocked.
--   - Demoting, suspending, or deleting an active `super_admin` is strictly blocked
--     if fewer than ONE other active `super_admin` would remain (SQLSTATE P0001).
--
-- New RPC Signatures (service_role ONLY):
--   1. public.update_user_status_safe(p_actor_id UUID, p_target_id UUID, p_new_status TEXT) RETURNS JSONB
--   2. public.update_user_role_safe(p_actor_id UUID, p_target_id UUID, p_new_role TEXT) RETURNS JSONB
--
-- Trigger & Privilege Hardening:
--   3. public.guard_profile_update() — enforces last-active Super Admin check unconditionally
--      even when auth.uid() IS NULL (e.g., direct service_role / postgres UPDATE statements).
--   4. public.guard_profile_delete() — enforces last-active Super Admin check unconditionally
--      even when auth.uid() IS NULL (e.g., direct service_role / postgres DELETE statements).
--   5. public.assert_super_admin_count_valid(UUID) — revokes unnecessary direct EXECUTE
--      from PUBLIC, anon, and authenticated (Migration 003 granted EXECUTE to authenticated).
--   6. public.profiles table grants for service_role — revokes table-wide UPDATE and DELETE
--      and grants column-level UPDATE ONLY on non-privileged columns
--      (email, reg_number, full_name, phone, must_change_password, updated_at), preventing
--      direct PostgREST/SQL service_role writes to `profiles.role`, `profiles.status`, or deletes.
--      All role/status mutations must go through `update_user_role_safe`,
--      `update_user_status_safe`, or `complete_super_admin_bootstrap` (SECURITY DEFINER
--      owned by `postgres`).
--
-- Lock Ordering Note:
--   - Both RPCs acquire `pg_advisory_xact_lock(hashtext('al_ameen_super_admin_protection'))`
--     FIRST, then lock actor/target rows ordered by `id ASC FOR UPDATE`, matching
--     Migration 003's exact advisory-lock key. PostgreSQL advisory locks are re-entrant
--     within the same transaction, so nested trigger execution inside the RPC does not
--     deadlock.
--   - If a direct `postgres` SQL UPDATE/DELETE bypasses the RPCs, PostgreSQL takes the
--     row lock before firing the BEFORE trigger (which then acquires the advisory lock).
--     A concurrent RPC + direct `postgres` UPDATE on the same row could encounter a
--     deadlock abort (SQLSTATE 40P01), which safely rolls back one transaction and can
--     NEVER violate the last-active Super Admin invariant.
--
-- Security & Safety Guarantees:
--   - Forward-only, transactional (`BEGIN ... COMMIT`), and idempotent.
--   - Does NOT modify existing user accounts, profiles, RLS policies, or completed bootstrap state.
--   - Does NOT use `CASCADE`.
--   - Pins `OWNER TO postgres`, `SECURITY DEFINER`, and `SET search_path = ''` on all
--     created/replaced functions.
--   - Triggers PostgREST schema-cache reload (`NOTIFY pgrst, 'reload schema';`).
--   - Do NOT execute automatically; apply manually as `postgres` in Supabase SQL Editor.
--
-- ============================================================================
-- PRE-APPLICATION READ-ONLY SNAPSHOT (Run manually before applying)
-- ============================================================================
-- 1. Confirm a recent Supabase backup / PITR restore point exists.
-- 2. Verify active administrator accounts before applying:
--      SELECT id, email, full_name, role, status, updated_at
--      FROM public.profiles
--      WHERE role IN ('super_admin', 'admin')
--      ORDER BY role, created_at ASC;
-- 3. Snapshot existing service_role grants on public.profiles:
--      SELECT grantee, table_name, column_name, privilege_type
--      FROM information_schema.column_privileges
--      WHERE table_schema = 'public'
--        AND table_name = 'profiles'
--        AND grantee = 'service_role'
--      ORDER BY privilege_type, column_name;
--      SELECT grantee, table_name, privilege_type
--      FROM information_schema.role_table_grants
--      WHERE table_schema = 'public'
--        AND table_name = 'profiles'
--        AND grantee = 'service_role'
--      ORDER BY privilege_type;
-- 4. Confirm no conflicting overloads exist for the new RPC names:
--      SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
--      FROM pg_proc p
--      JOIN pg_namespace n ON n.oid = p.pronamespace
--      WHERE n.nspname = 'public'
--        AND p.proname IN ('update_user_status_safe', 'update_user_role_safe');
-- 5. Confirm Migration 003 and Migration 007 prerequisites exist:
--      SELECT to_regprocedure('public.assert_super_admin_count_valid(uuid)'),
--             to_regprocedure('public.complete_super_admin_bootstrap(uuid,text,text,text,text,integer)');

BEGIN;

-- ============================================================================
-- 1. FAIL-CLOSED PRE-CHECK: Confirm required helpers from Migrations 003 & 007
-- ============================================================================

DO $$
BEGIN
  IF pg_catalog.to_regprocedure('public.assert_super_admin_count_valid(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Migration 009 prerequisite missing: public.assert_super_admin_count_valid(uuid) from Migration 003 is required.';
  END IF;

  IF pg_catalog.to_regprocedure('public.complete_super_admin_bootstrap(uuid,text,text,text,text,integer)') IS NULL THEN
    RAISE EXCEPTION 'Migration 009 prerequisite missing: public.complete_super_admin_bootstrap(uuid,text,text,text,text,integer) from Migration 007 is required before restricting service_role UPDATE on public.profiles.';
  END IF;

  IF pg_catalog.to_regprocedure('public.get_my_role()') IS NULL THEN
    RAISE EXCEPTION 'Migration 009 prerequisite missing: public.get_my_role() from Migration 003 is required.';
  END IF;
END $$;

-- ============================================================================
-- 2. HARDEN PROFILE TRIGGERS SO NO CALLER CAN REMOVE LAST ACTIVE SUPER ADMIN
-- ============================================================================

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

    IF v_auth_uid = OLD.id AND NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'Access denied: Users cannot alter their own active account role.';
    END IF;
  END IF;

  -- Unconditional cross-instance safeguard (applies to ALL callers, including service_role & postgres)
  IF OLD.role = 'super_admin'::public.user_role
     AND OLD.status = 'active'::public.account_status
     AND (NEW.role IS DISTINCT FROM 'super_admin'::public.user_role
          OR NEW.status IS DISTINCT FROM 'active'::public.account_status) THEN
    PERFORM public.assert_super_admin_count_valid(OLD.id);
  END IF;

  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;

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
    END IF;

    IF v_auth_uid = OLD.id THEN
      RAISE EXCEPTION 'Access denied: Administrators cannot delete their own active account.';
    END IF;
  END IF;

  -- Unconditional cross-instance safeguard (applies to ALL callers, including service_role & postgres)
  IF OLD.role = 'super_admin'::public.user_role
     AND OLD.status = 'active'::public.account_status THEN
    PERFORM public.assert_super_admin_count_valid(OLD.id);
  END IF;

  RETURN OLD;
END;
$$;

-- Ensure trigger bindings exist and point to the hardened functions (idempotent, no CASCADE)
DROP TRIGGER IF EXISTS trg_guard_profile_update ON public.profiles;
CREATE TRIGGER trg_guard_profile_update
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_update();

DROP TRIGGER IF EXISTS trg_guard_profile_delete ON public.profiles;
CREATE TRIGGER trg_guard_profile_delete
  BEFORE DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_delete();

ALTER FUNCTION public.guard_profile_update() OWNER TO postgres;
ALTER FUNCTION public.guard_profile_delete() OWNER TO postgres;

REVOKE ALL ON FUNCTION public.guard_profile_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_profile_delete() FROM PUBLIC, anon, authenticated;

-- Close unnecessary direct EXECUTE granted to `authenticated` in Migration 003
REVOKE ALL ON FUNCTION public.assert_super_admin_count_valid(UUID) FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 3. ATOMIC RPC: public.update_user_status_safe(UUID, UUID, TEXT)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.update_user_status_safe(
  p_actor_id UUID,
  p_target_id UUID,
  p_new_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_status TEXT;
  v_actor RECORD;
  v_target RECORD;
  v_other_active_count INTEGER;
  v_teacher_notified BOOLEAN := FALSE;
BEGIN
  IF p_actor_id IS NULL OR p_target_id IS NULL THEN
    RAISE EXCEPTION 'Actor and target user identifiers are required.'
      USING ERRCODE = '22023';
  END IF;

  -- Prevent caller spoofing if ever invoked under an authenticated JWT context
  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Only active administrators can update account status.'
      USING ERRCODE = '42501';
  END IF;

  v_clean_status := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_new_status, '')));
  IF v_clean_status NOT IN ('active', 'pending', 'suspended') THEN
    RAISE EXCEPTION 'Invalid status.'
      USING ERRCODE = '22023';
  END IF;

  -- Transaction-level advisory lock shared with assert_super_admin_count_valid()
  -- Serializes all admin status/role mutations across every serverless instance
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('al_ameen_super_admin_protection'));

  -- Lock actor and target rows in deterministic UUID order to prevent row-lock deadlocks
  PERFORM 1
  FROM public.profiles
  WHERE id IN (p_actor_id, p_target_id)
  ORDER BY id ASC
  FOR UPDATE;

  SELECT id, full_name, role, status
  INTO v_actor
  FROM public.profiles
  WHERE id = p_actor_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_actor.status IS DISTINCT FROM 'active'::public.account_status
     OR v_actor.role NOT IN ('super_admin'::public.user_role, 'admin'::public.user_role) THEN
    RAISE EXCEPTION 'Only active administrators can update account status.'
      USING ERRCODE = '42501';
  END IF;

  SELECT id, full_name, role, status
  INTO v_target
  FROM public.profiles
  WHERE id = p_target_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_target.role IN ('super_admin'::public.user_role, 'admin'::public.user_role)
     AND v_actor.role IS DISTINCT FROM 'super_admin'::public.user_role THEN
    RAISE EXCEPTION 'Only a Super Administrator can modify Administrator or Super Administrator accounts.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.id = v_actor.id AND v_clean_status <> 'active' THEN
    RAISE EXCEPTION 'You cannot suspend your own active administrator account.'
      USING ERRCODE = '22023';
  END IF;

  IF v_target.role = 'super_admin'::public.user_role
     AND v_target.status = 'active'::public.account_status
     AND v_clean_status <> 'active' THEN
    -- Row-lock all remaining active super admins before counting
    PERFORM 1
    FROM public.profiles
    WHERE role = 'super_admin'::public.user_role
      AND status = 'active'::public.account_status
      AND id <> v_target.id
    ORDER BY id ASC
    FOR UPDATE;

    SELECT pg_catalog.count(*)::integer INTO v_other_active_count
    FROM public.profiles
    WHERE role = 'super_admin'::public.user_role
      AND status = 'active'::public.account_status
      AND id <> v_target.id;

    IF v_other_active_count < 1 THEN
      RAISE EXCEPTION 'Action denied: Al-Ameen Comprehensive High School must retain at least one active Super Administrator.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE public.profiles
  SET status = v_clean_status::public.account_status,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_target.id;

  IF v_clean_status = 'active'
     AND v_target.role = 'teacher'::public.user_role
     AND v_target.status IS DISTINCT FROM 'active'::public.account_status THEN
    INSERT INTO public.notifications (user_id, title, message)
    VALUES (
      v_target.id,
      'Teacher Account Approved',
      'Your Al-Ameen Comprehensive High School teacher portal account has been approved.'
    );
    v_teacher_notified := TRUE;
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
    'UPDATE_USER_STATUS',
    'user',
    v_target.id::text,
    v_target.full_name || ' set to ' || v_clean_status
  );

  RETURN pg_catalog.jsonb_build_object(
    'id', v_target.id,
    'full_name', v_target.full_name,
    'role', v_target.role::text,
    'previous_status', v_target.status::text,
    'new_status', v_clean_status,
    'actor_role', v_actor.role::text,
    'teacher_notified', v_teacher_notified
  );
END;
$$;

-- ============================================================================
-- 4. ATOMIC RPC: public.update_user_role_safe(UUID, UUID, TEXT)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.update_user_role_safe(
  p_actor_id UUID,
  p_target_id UUID,
  p_new_role TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_role TEXT;
  v_actor RECORD;
  v_target RECORD;
  v_other_active_count INTEGER;
BEGIN
  IF p_actor_id IS NULL OR p_target_id IS NULL THEN
    RAISE EXCEPTION 'Actor and target user identifiers are required.'
      USING ERRCODE = '22023';
  END IF;

  -- Prevent caller spoofing if ever invoked under an authenticated JWT context
  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Only active administrators can update account roles.'
      USING ERRCODE = '42501';
  END IF;

  v_clean_role := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_new_role, '')));

  -- Transaction-level advisory lock shared with assert_super_admin_count_valid()
  -- Serializes all admin status/role mutations across every serverless instance
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('al_ameen_super_admin_protection'));

  -- Lock actor and target rows in deterministic UUID order to prevent row-lock deadlocks
  PERFORM 1
  FROM public.profiles
  WHERE id IN (p_actor_id, p_target_id)
  ORDER BY id ASC
  FOR UPDATE;

  SELECT id, full_name, role, status
  INTO v_actor
  FROM public.profiles
  WHERE id = p_actor_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_actor.status IS DISTINCT FROM 'active'::public.account_status
     OR v_actor.role NOT IN ('super_admin'::public.user_role, 'admin'::public.user_role) THEN
    RAISE EXCEPTION 'Only active administrators can update account roles.'
      USING ERRCODE = '42501';
  END IF;

  IF v_clean_role IN ('admin', 'super_admin')
     AND v_actor.role IS DISTINCT FROM 'super_admin'::public.user_role THEN
    RAISE EXCEPTION 'Only a Super Administrator can assign or modify Administrator roles.'
      USING ERRCODE = '42501';
  END IF;

  IF v_clean_role NOT IN ('super_admin', 'admin', 'principal', 'teacher', 'parent') THEN
    RAISE EXCEPTION 'Role must be super_admin, admin, principal, teacher, or parent.'
      USING ERRCODE = '22023';
  END IF;

  SELECT id, full_name, role, status
  INTO v_target
  FROM public.profiles
  WHERE id = p_target_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_target.id = v_actor.id THEN
    RAISE EXCEPTION 'You cannot change your own active account role.'
      USING ERRCODE = '22023';
  END IF;

  IF (v_target.role IN ('super_admin'::public.user_role, 'admin'::public.user_role)
      OR v_clean_role IN ('admin', 'super_admin'))
     AND v_actor.role IS DISTINCT FROM 'super_admin'::public.user_role THEN
    RAISE EXCEPTION 'Only a Super Administrator can assign or modify Administrator roles.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role = 'student'::public.user_role THEN
    RAISE EXCEPTION 'Student accounts cannot be reassigned to staff/parent roles.'
      USING ERRCODE = '22023';
  END IF;

  -- Prevent promoting pending/suspended accounts to Super Administrator
  IF v_clean_role = 'super_admin'
     AND v_target.role IS DISTINCT FROM 'super_admin'::public.user_role
     AND v_target.status IS DISTINCT FROM 'active'::public.account_status THEN
    RAISE EXCEPTION 'Only active accounts can be promoted to Super Administrator.'
      USING ERRCODE = '22023';
  END IF;

  IF v_target.role = 'super_admin'::public.user_role
     AND v_target.status = 'active'::public.account_status
     AND v_clean_role <> 'super_admin' THEN
    -- Row-lock all remaining active super admins before counting
    PERFORM 1
    FROM public.profiles
    WHERE role = 'super_admin'::public.user_role
      AND status = 'active'::public.account_status
      AND id <> v_target.id
    ORDER BY id ASC
    FOR UPDATE;

    SELECT pg_catalog.count(*)::integer INTO v_other_active_count
    FROM public.profiles
    WHERE role = 'super_admin'::public.user_role
      AND status = 'active'::public.account_status
      AND id <> v_target.id;

    IF v_other_active_count < 1 THEN
      RAISE EXCEPTION 'Action denied: Al-Ameen Comprehensive High School must retain at least one active Super Administrator.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE public.profiles
  SET role = v_clean_role::public.user_role,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_target.id;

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
    'UPDATE_USER_ROLE',
    'user',
    v_target.id::text,
    v_target.full_name || ' role changed from ' || v_target.role::text || ' to ' || v_clean_role
  );

  RETURN pg_catalog.jsonb_build_object(
    'id', v_target.id,
    'full_name', v_target.full_name,
    'previous_role', v_target.role::text,
    'new_role', v_clean_role,
    'status', v_target.status::text,
    'actor_role', v_actor.role::text
  );
END;
$$;

-- ============================================================================
-- 5. STRICT OWNERSHIP, RPC EXECUTE GRANTS & service_role COLUMN CONFINEMENT
-- ============================================================================

ALTER FUNCTION public.update_user_status_safe(UUID, UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.update_user_role_safe(UUID, UUID, TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.update_user_status_safe(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_user_status_safe(UUID, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.update_user_role_safe(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_user_role_safe(UUID, UUID, TEXT) TO service_role;

-- Prevent direct service_role UPDATE of `role`/`status` or DELETE on `public.profiles`.
-- In PostgreSQL, revoking a column privilege does NOT subtract from a table-level UPDATE grant,
-- so we revoke table-level UPDATE/DELETE first and grant UPDATE strictly on non-privileged columns.
REVOKE UPDATE, DELETE ON TABLE public.profiles FROM service_role;
GRANT UPDATE (email, reg_number, full_name, phone, must_change_password, updated_at)
  ON TABLE public.profiles TO service_role;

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
  FOREACH v_fn IN ARRAY ARRAY['update_user_status_safe', 'update_user_role_safe']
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
    'public.update_user_status_safe(uuid,text)',
    'public.update_user_role_safe(uuid,text)'
  ]
  LOOP
    -- Guard against accidental leftover 2-arg signatures
    IF pg_catalog.to_regprocedure(v_sig) IS NOT NULL THEN
      RAISE EXCEPTION 'Verification failed: unexpected overload % detected.', v_sig;
    END IF;
  END LOOP;

  -- Verify function ownership is strictly `postgres`
  FOREACH v_sig IN ARRAY ARRAY[
    'public.guard_profile_update()',
    'public.guard_profile_delete()',
    'public.update_user_status_safe(uuid,uuid,text)',
    'public.update_user_role_safe(uuid,uuid,text)'
  ]
  LOOP
    SELECT pg_catalog.pg_get_userbyid(p.proowner) INTO v_owner
    FROM pg_catalog.pg_proc p
    WHERE p.oid = pg_catalog.to_regprocedure(v_sig);

    IF v_owner IS DISTINCT FROM 'postgres' THEN
      RAISE EXCEPTION 'Verification failed: % must be owned by postgres (found %).', v_sig, v_owner;
    END IF;
  END LOOP;

  -- Verify strict EXECUTE privileges on both RPCs (including no PUBLIC ACL grant)
  FOREACH v_sig IN ARRAY ARRAY[
    'public.update_user_status_safe(uuid,uuid,text)',
    'public.update_user_role_safe(uuid,uuid,text)'
  ]
  LOOP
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

  -- Verify Migration 003's helper is no longer executable by PUBLIC, anon, or authenticated
  v_sig := 'public.assert_super_admin_count_valid(uuid)';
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
  IF pg_catalog.has_function_privilege('anon', v_sig, 'EXECUTE') THEN
    RAISE EXCEPTION 'Verification failed: anon must NOT have EXECUTE on %.', v_sig;
  END IF;
  IF pg_catalog.has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
    RAISE EXCEPTION 'Verification failed: authenticated must NOT have EXECUTE on %.', v_sig;
  END IF;

  -- Verify profile guard triggers exist and are enabled
  FOREACH v_fn IN ARRAY ARRAY['trg_guard_profile_update', 'trg_guard_profile_delete']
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

  -- Verify service_role cannot UPDATE profiles.role/status or DELETE profiles directly
  IF NOT pg_catalog.has_table_privilege('service_role', 'public.profiles', 'SELECT') THEN
    RAISE EXCEPTION 'Verification failed: service_role lacks SELECT on public.profiles.';
  END IF;
  IF NOT pg_catalog.has_table_privilege('service_role', 'public.profiles', 'INSERT') THEN
    RAISE EXCEPTION 'Verification failed: service_role lacks INSERT on public.profiles.';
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

-- Reload PostgREST schema cache so the new RPCs are immediately discoverable
NOTIFY pgrst, 'reload schema';

COMMIT;

-- ============================================================================
-- ROLLBACK NOTES (Manual only — do NOT run unless intentionally reverting)
-- ============================================================================
-- To revert the two new RPC functions (only AFTER reverting application code
-- so SupabaseStore no longer calls them):
--   BEGIN;
--   DROP FUNCTION IF EXISTS public.update_user_status_safe(UUID, UUID, TEXT) RESTRICT;
--   DROP FUNCTION IF EXISTS public.update_user_role_safe(UUID, UUID, TEXT) RESTRICT;
--   -- Only restore table-wide UPDATE/DELETE on public.profiles if intentionally
--   -- reverting to pre-009 grants (NOT recommended while in production):
--   -- GRANT UPDATE, DELETE ON TABLE public.profiles TO service_role;
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
--
-- Note: Do NOT revert the hardened guard_profile_update()/guard_profile_delete()
-- unconditional last-active Super Admin check or the REVOKE on
-- assert_super_admin_count_valid(UUID) unless restoring Migration 003 deliberately.
