-- Al-Ameen Comprehensive High School
-- Migration 007: Forward-Only Reconciliation of Bootstrap RPC Signatures & Claim-Token Schema
--
-- Purpose:
-- Safely reconciles the live Supabase database (which currently runs the pre-claim-token
-- versions of `complete_super_admin_bootstrap` and `release_super_admin_bootstrap`) with
-- the corrected application code in `server/store/supabaseStore.ts` and the canonical
-- Migration 006 source (`006_distributed_security_and_atomic_rpcs.sql`).
--
-- Old live signatures -> New canonical signatures:
--   1. public.claim_super_admin_bootstrap(integer)                         [DROPPED (RESTRICT) & RECREATED -> RETURNS TEXT; handles 42P13 return-type mismatch]
--   2. public.complete_super_admin_bootstrap(uuid, text, text, text)       [DROPPED (RESTRICT)]
--      -> public.complete_super_admin_bootstrap(uuid, text, text, text, text, integer)
--   3. public.release_super_admin_bootstrap()                              [DROPPED (RESTRICT)]
--      -> public.release_super_admin_bootstrap(text, integer)
--   4. public.consume_rate_limit(text, integer, integer)                   [UNCHANGED; privileges re-asserted]
--   5. public.replace_grading_scales(jsonb)                                [UNCHANGED; privileges re-asserted]
--
-- Security & Safety Guarantees:
--   - Forward-only, transactional (`BEGIN ... COMMIT`), and idempotent.
--   - Preserves `public.profiles`, `auth.users`, existing Super Administrator accounts,
--     and `public.system_bootstrap_lock` completed state (`status = 'completed'`, `completed_by`).
--   - Adds `claim_token_hash TEXT` column if missing (non-destructive).
--   - Resolves the actual installed schema of `pgcrypto` dynamically from `pg_extension`
--     while keeping `SET search_path = ''` on all SECURITY DEFINER bootstrap functions.
--   - Checks `pg_depend` for unexpected dependent objects BEFORE dropping old overloads
--     (uses RESTRICT semantics, never CASCADE).
--   - Asserts exactly ONE overload exists per RPC name in `public` before committing.
--   - Explicitly revokes all privileges from PUBLIC, anon, and authenticated and grants
--     EXECUTE exclusively to `service_role` on all five RPCs.
--   - Triggers PostgREST schema-cache reload (`NOTIFY pgrst, 'reload schema';`).
--
-- ============================================================================
-- PRE-APPLICATION BACKUP & READ-ONLY INSPECTION CHECKLIST (Run manually first!)
-- ============================================================================
-- 1. Confirm a recent Supabase automated backup / Point-in-Time Recovery (PITR)
--    restore point is available in the Supabase Dashboard (Database -> Backups).
-- 2. Save the current live definitions, return types, and privileges for rollback reference:
--      SELECT p.proname,
--             pg_get_function_identity_arguments(p.oid) AS args,
--             pg_get_function_result(p.oid) AS return_type,
--             pg_get_userbyid(p.proowner) AS owner,
--             pg_get_functiondef(p.oid) AS definition
--      FROM pg_proc p
--      JOIN pg_namespace n ON n.oid = p.pronamespace
--      WHERE n.nspname = 'public'
--        AND p.proname IN (
--          'claim_super_admin_bootstrap',
--          'complete_super_admin_bootstrap',
--          'release_super_admin_bootstrap',
--          'consume_rate_limit',
--          'replace_grading_scales'
--        )
--      ORDER BY p.proname, args;
-- 3. Snapshot the singleton bootstrap lock row and confirm admin count:
--      SELECT * FROM public.system_bootstrap_lock;
--      SELECT id, role, status, created_at
--      FROM public.profiles
--      WHERE role IN ('super_admin', 'admin')
--      ORDER BY created_at ASC;
-- 4. Verify `pgcrypto` installed schema:
--      SELECT e.extname, n.nspname AS schema_name
--      FROM pg_extension e
--      JOIN pg_namespace n ON n.oid = e.extnamespace
--      WHERE e.extname = 'pgcrypto';
-- 5. Confirm zero unexpected dependencies on the bootstrap RPC signatures being dropped:
--      SELECT pg_describe_object(d.classid, d.objid, d.objsubid) AS dependent_object,
--             d.refobjid::regprocedure AS target_function,
--             d.deptype
--      FROM pg_depend d
--      WHERE d.refclassid = 'pg_proc'::regclass
--        AND d.refobjid IN (
--          to_regprocedure('public.claim_super_admin_bootstrap(integer)'),
--          to_regprocedure('public.complete_super_admin_bootstrap(uuid,text,text,text)'),
--          to_regprocedure('public.release_super_admin_bootstrap()')
--        )
--        AND d.deptype IN ('n', 'a', 'i')
--        AND d.classid <> 'pg_extension'::regclass;
-- 6. Do NOT apply automatically. Run manually as database owner (`postgres`) in
--    Supabase SQL Editor only after verifying steps 1-5 above.

BEGIN;

-- ============================================================================
-- 1. ENSURE `system_bootstrap_lock` SCHEMA SUPPORTS CLAIM-TOKEN HASHING
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.system_bootstrap_lock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'completed')),
  claimed_at TIMESTAMPTZ,
  claim_token_hash TEXT,
  completed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);

-- Non-destructive addition for databases created by the earlier Migration 006 revision
ALTER TABLE public.system_bootstrap_lock
  ADD COLUMN IF NOT EXISTS claim_token_hash TEXT;

ALTER TABLE public.system_bootstrap_lock ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.system_bootstrap_lock FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.system_bootstrap_lock TO service_role;

-- 1b. Unforgeable Auth-Trigger Stub Provenance Registry
-- Records ONLY freshly inserted Auth-trigger default profile stubs (`handle_new_user`).
-- No privileges are granted to PUBLIC, anon, authenticated, or service_role so
-- application callers cannot forge stub provenance for existing pending accounts.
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

-- Preserve existing completed state; mark completed only if an active admin already exists
INSERT INTO public.system_bootstrap_lock (id, status, claimed_at, claim_token_hash, completed_by)
SELECT
  1,
  CASE
    WHEN EXISTS (
      SELECT 1 FROM public.profiles
      WHERE role IN ('super_admin'::public.user_role, 'admin'::public.user_role)
        AND status = 'active'::public.account_status
    ) THEN 'completed'
    ELSE 'open'
  END,
  CASE
    WHEN EXISTS (
      SELECT 1 FROM public.profiles
      WHERE role IN ('super_admin'::public.user_role, 'admin'::public.user_role)
        AND status = 'active'::public.account_status
    ) THEN NOW()
    ELSE NULL
  END,
  NULL,
  (
    SELECT p.id FROM public.profiles p
    WHERE p.role IN ('super_admin'::public.user_role, 'admin'::public.user_role)
      AND p.status = 'active'::public.account_status
    ORDER BY p.created_at ASC
    LIMIT 1
  )
ON CONFLICT (id) DO UPDATE SET
  status = CASE
    WHEN EXISTS (
      SELECT 1 FROM public.profiles
      WHERE role IN ('super_admin'::public.user_role, 'admin'::public.user_role)
        AND status = 'active'::public.account_status
    ) THEN 'completed'
    ELSE public.system_bootstrap_lock.status
  END,
  claim_token_hash = CASE
    WHEN EXISTS (
      SELECT 1 FROM public.profiles
      WHERE role IN ('super_admin'::public.user_role, 'admin'::public.user_role)
        AND status = 'active'::public.account_status
    ) THEN NULL
    ELSE public.system_bootstrap_lock.claim_token_hash
  END,
  completed_by = COALESCE(public.system_bootstrap_lock.completed_by, EXCLUDED.completed_by);

-- ============================================================================
-- 2. DEPENDENCY GUARD & SAFE REMOVAL OF OLD / RETURN-TYPE-INCOMPATIBLE RPCS
-- ============================================================================

DO $$
DECLARE
  v_old_claim    REGPROCEDURE := to_regprocedure('public.claim_super_admin_bootstrap(integer)');
  v_old_complete REGPROCEDURE := to_regprocedure('public.complete_super_admin_bootstrap(uuid,text,text,text)');
  v_old_release  REGPROCEDURE := to_regprocedure('public.release_super_admin_bootstrap()');
  v_dep_count    INTEGER := 0;
  v_dep_summary  TEXT;
BEGIN
  IF v_old_claim IS NOT NULL OR v_old_complete IS NOT NULL OR v_old_release IS NOT NULL THEN
    SELECT count(*), string_agg(pg_describe_object(d.classid, d.objid, d.objsubid), ', ')
    INTO v_dep_count, v_dep_summary
    FROM pg_depend d
    WHERE d.refclassid = 'pg_proc'::regclass
      AND d.refobjid IN (v_old_claim, v_old_complete, v_old_release)
      AND d.deptype IN ('n', 'a', 'i')
      AND d.classid <> 'pg_extension'::regclass;

    IF v_dep_count > 0 THEN
      RAISE EXCEPTION
        'Aborting Migration 007: found % dependent object(s) referencing bootstrap RPC signatures to be dropped (%). Resolve manually before dropping.',
        v_dep_count, v_dep_summary;
    END IF;
  END IF;
END;
$$;

-- Never use CASCADE so PostgreSQL enforces dependency safety at drop time as well.
-- Dropping claim_super_admin_bootstrap(INTEGER) first avoids PostgreSQL error 42P13
-- when the existing live function has a different return type than RETURNS TEXT.
DROP FUNCTION IF EXISTS public.claim_super_admin_bootstrap(INTEGER);
DROP FUNCTION IF EXISTS public.complete_super_admin_bootstrap(UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.release_super_admin_bootstrap();

-- ============================================================================
-- 3. CREATE CANONICAL BOOTSTRAP RPCS WITH DYNAMIC `pgcrypto` QUALIFICATION
--    AND STRICT `SET search_path = ''`
-- ============================================================================

DO $$
DECLARE
  v_pgcrypto_schema TEXT;
  v_gen_bytes_expr  TEXT;
  v_digest_expr     TEXT;
BEGIN
  SELECT n.nspname
  INTO v_pgcrypto_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pgcrypto';

  IF v_pgcrypto_schema IS NULL THEN
    RAISE EXCEPTION
      'Required extension "pgcrypto" is not installed. Enable pgcrypto before applying Migration 007.';
  END IF;

  v_gen_bytes_expr := format('%I.gen_random_bytes(32)', v_pgcrypto_schema);
  v_digest_expr := format('%I.digest', v_pgcrypto_schema);

  -- 3a. claim_super_admin_bootstrap(INTEGER) -> TEXT
  EXECUTE format($fn$
    CREATE OR REPLACE FUNCTION public.claim_super_admin_bootstrap(p_lease_seconds INTEGER DEFAULT 120)
    RETURNS TEXT
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = ''
    AS $body$
    DECLARE
      v_lock RECORD;
      v_has_admin BOOLEAN;
      v_raw_token TEXT;
      v_token_hash TEXT;
      v_lease_secs INTEGER;
    BEGIN
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('al_ameen_super_admin_bootstrap'));

      SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE role IN ('super_admin'::public.user_role, 'admin'::public.user_role)
          AND status = 'active'::public.account_status
      ) INTO v_has_admin;

      IF v_has_admin THEN
        INSERT INTO public.system_bootstrap_lock (id, status, claimed_at, claim_token_hash)
        VALUES (1, 'completed', pg_catalog.clock_timestamp(), NULL)
        ON CONFLICT (id) DO UPDATE SET
          status = 'completed',
          claimed_at = COALESCE(public.system_bootstrap_lock.claimed_at, pg_catalog.clock_timestamp()),
          claim_token_hash = NULL;
        RETURN NULL;
      END IF;

      INSERT INTO public.system_bootstrap_lock (id, status)
      VALUES (1, 'open')
      ON CONFLICT (id) DO NOTHING;

      SELECT * INTO v_lock
      FROM public.system_bootstrap_lock
      WHERE id = 1
      FOR UPDATE;

      IF v_lock.status = 'completed' THEN
        RETURN NULL;
      END IF;

      v_lease_secs := GREATEST(10, COALESCE(p_lease_seconds, 120));

      IF v_lock.status = 'in_progress'
         AND v_lock.claimed_at IS NOT NULL
         AND v_lock.claimed_at > pg_catalog.clock_timestamp() - pg_catalog.make_interval(secs => v_lease_secs) THEN
        RETURN NULL;
      END IF;

      v_raw_token := pg_catalog.encode(%s, 'hex');
      v_token_hash := pg_catalog.encode(%s(v_raw_token, 'sha256'::text), 'hex');

      UPDATE public.system_bootstrap_lock
      SET status = 'in_progress',
          claimed_at = pg_catalog.clock_timestamp(),
          claim_token_hash = v_token_hash,
          completed_by = NULL
      WHERE id = 1;

      RETURN v_raw_token;
    END;
    $body$;
  $fn$, v_gen_bytes_expr, v_digest_expr);

  -- 3b. complete_super_admin_bootstrap(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER) -> JSONB
  EXECUTE format($fn$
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

  -- 3c. release_super_admin_bootstrap(TEXT, INTEGER) -> VOID
  EXECUTE format($fn$
    CREATE OR REPLACE FUNCTION public.release_super_admin_bootstrap(
      p_claim_token TEXT,
      p_lease_seconds INTEGER DEFAULT 120
    )
    RETURNS VOID
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = ''
    AS $body$
    DECLARE
      v_lock RECORD;
      v_has_admin BOOLEAN;
      v_provided_hash TEXT;
      v_lease_secs INTEGER;
    BEGIN
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('al_ameen_super_admin_bootstrap'));

      IF p_claim_token IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_claim_token)) = 0 THEN
        RETURN;
      END IF;

      SELECT * INTO v_lock
      FROM public.system_bootstrap_lock
      WHERE id = 1
      FOR UPDATE;

      IF NOT FOUND OR v_lock.status IS DISTINCT FROM 'in_progress' THEN
        RETURN;
      END IF;

      v_provided_hash := pg_catalog.encode(%s(pg_catalog.btrim(p_claim_token), 'sha256'::text), 'hex');
      IF v_lock.claim_token_hash IS DISTINCT FROM v_provided_hash THEN
        RETURN;
      END IF;

      v_lease_secs := GREATEST(10, COALESCE(p_lease_seconds, 120));
      IF v_lock.claimed_at IS NULL OR v_lock.claimed_at < pg_catalog.clock_timestamp() - pg_catalog.make_interval(secs => v_lease_secs) THEN
        -- Lease missing or expired; do not release active ownership belonging to a newer claimant
        RETURN;
      END IF;

      SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE role IN ('super_admin'::public.user_role, 'admin'::public.user_role)
          AND status = 'active'::public.account_status
      ) INTO v_has_admin;

      IF NOT v_has_admin THEN
        UPDATE public.system_bootstrap_lock
        SET status = 'open',
            claimed_at = NULL,
            claim_token_hash = NULL,
            completed_by = NULL
        WHERE id = 1
          AND status = 'in_progress'
          AND claim_token_hash = v_provided_hash;
      END IF;
    END;
    $body$;
  $fn$, v_digest_expr);
END;
$$;

-- ============================================================================
-- 4. VERIFY NO DUPLICATE OVERLOADS & LOCK DOWN EXECUTION ON ALL FIVE RPCS
-- ============================================================================

DO $$
DECLARE
  v_name TEXT;
  v_count INTEGER;
  v_expected_names TEXT[] := ARRAY[
    'claim_super_admin_bootstrap',
    'complete_super_admin_bootstrap',
    'release_super_admin_bootstrap',
    'consume_rate_limit',
    'replace_grading_scales'
  ];
BEGIN
  FOREACH v_name IN ARRAY v_expected_names
  LOOP
    SELECT count(*)
    INTO v_count
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = v_name;

    IF v_count <> 1 THEN
      RAISE EXCEPTION
        'Migration 007 invariant failed: expected exactly 1 overload for public.%, found %.',
        v_name, v_count;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'auth_profile_stubs'
      AND c.relrowsecurity IS TRUE
  ) THEN
    RAISE EXCEPTION 'Migration 007 invariant failed: public.auth_profile_stubs must exist with RLS enabled.';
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
    RAISE EXCEPTION 'Migration 007 invariant failed: public.auth_profile_stubs must not grant direct table privileges.';
  END IF;
END;
$$;

-- Re-assert strict least-privilege execution on every canonical RPC signature
REVOKE ALL ON FUNCTION public.claim_super_admin_bootstrap(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_super_admin_bootstrap(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_super_admin_bootstrap(TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.replace_grading_scales(JSONB) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_super_admin_bootstrap(INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_super_admin_bootstrap(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_super_admin_bootstrap(TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.replace_grading_scales(JSONB) TO service_role;

-- Confirm postgres ownership explicitly (safe when executed as postgres in Supabase SQL Editor)
ALTER FUNCTION public.claim_super_admin_bootstrap(INTEGER) OWNER TO postgres;
ALTER FUNCTION public.complete_super_admin_bootstrap(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.release_super_admin_bootstrap(TEXT, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.consume_rate_limit(TEXT, INTEGER, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.replace_grading_scales(JSONB) OWNER TO postgres;

COMMIT;

-- Refresh PostgREST schema cache so API callers immediately see the reconciled signatures
NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- POST-APPLICATION VERIFICATION QUERIES (Read-only; run manually after applying)
-- ============================================================================
-- SELECT p.proname,
--        pg_get_function_identity_arguments(p.oid) AS args,
--        pg_get_function_result(p.oid) AS return_type,
--        pg_get_userbyid(p.proowner) AS owner,
--        p.prosecdef AS security_definer,
--        p.proconfig AS function_config,
--        r.grantee,
--        r.privilege_type
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- LEFT JOIN information_schema.routine_privileges r
--   ON r.routine_schema = n.nspname
--  AND r.routine_name = p.proname
--  AND r.specific_name = p.proname || '_' || p.oid::text
-- WHERE n.nspname = 'public'
--   AND p.proname IN (
--     'claim_super_admin_bootstrap',
--     'complete_super_admin_bootstrap',
--     'release_super_admin_bootstrap',
--     'consume_rate_limit',
--     'replace_grading_scales'
--   )
-- ORDER BY p.proname, args, r.grantee;
--
-- Also confirm `claim_token_hash` column exists and existing admin lock is preserved:
-- SELECT column_name, data_type
-- FROM information_schema.columns
-- WHERE table_schema = 'public' AND table_name = 'system_bootstrap_lock';
-- SELECT * FROM public.system_bootstrap_lock;

-- ============================================================================
-- ROLLBACK STRATEGY (Manual emergency recovery ONLY; NOT executed automatically)
-- ============================================================================
-- WARNING: Rolling back removes claim-token ownership verification and will cause
-- the current `server/store/supabaseStore.ts` bootstrap RPC calls to mismatch again.
-- Use only alongside restoring the matching pre-claim-token application release or
-- restoring from the pre-application Supabase backup/PITR snapshot.
--
-- Steps to restore previous signatures manually (using the definitions saved in
-- Pre-Application Checklist step 2):
--   BEGIN;
--   DROP FUNCTION IF EXISTS public.claim_super_admin_bootstrap(INTEGER);
--   DROP FUNCTION IF EXISTS public.complete_super_admin_bootstrap(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER);
--   DROP FUNCTION IF EXISTS public.release_super_admin_bootstrap(TEXT, INTEGER);
--   -- Paste saved pg_get_functiondef() outputs for:
--   --   public.claim_super_admin_bootstrap(integer)
--   --   public.complete_super_admin_bootstrap(uuid, text, text, text)
--   --   public.release_super_admin_bootstrap()
--   REVOKE ALL ON FUNCTION public.claim_super_admin_bootstrap(INTEGER) FROM PUBLIC, anon, authenticated;
--   REVOKE ALL ON FUNCTION public.complete_super_admin_bootstrap(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
--   REVOKE ALL ON FUNCTION public.release_super_admin_bootstrap() FROM PUBLIC, anon, authenticated;
--   GRANT EXECUTE ON FUNCTION public.claim_super_admin_bootstrap(INTEGER) TO service_role;
--   GRANT EXECUTE ON FUNCTION public.complete_super_admin_bootstrap(UUID, TEXT, TEXT, TEXT) TO service_role;
--   GRANT EXECUTE ON FUNCTION public.release_super_admin_bootstrap() TO service_role;
--   ALTER FUNCTION public.claim_super_admin_bootstrap(INTEGER) OWNER TO postgres;
--   ALTER FUNCTION public.complete_super_admin_bootstrap(UUID, TEXT, TEXT, TEXT) OWNER TO postgres;
--   ALTER FUNCTION public.release_super_admin_bootstrap() OWNER TO postgres;
--   COMMIT;
--   NOTIFY pgrst, 'reload schema';
--
-- Note: Leave `public.system_bootstrap_lock.claim_token_hash` in place during rollback
-- (nullable column; non-breaking to older code and avoids destructive schema drops).
