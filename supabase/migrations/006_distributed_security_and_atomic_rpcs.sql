-- Al-Ameen Comprehensive High School
-- Migration 006: Distributed Security Controls & Atomic Server RPCs
--
-- Purpose:
-- 1. Atomic Super Admin Bootstrap Lock (`public.system_bootstrap_lock` +
--    `claim_super_admin_bootstrap`, `complete_super_admin_bootstrap`, `release_super_admin_bootstrap`):
--    Eliminates TOCTOU race conditions during concurrent initial bootstrap attempts
--    across serverless/Vercel function invocations while preserving existing accounts.
-- 2. Distributed Persistent Rate Limiting (`public.rate_limit_buckets` + `consume_rate_limit`):
--    Replaces per-instance in-memory rate limiting with atomic PostgreSQL counters
--    locked down to service_role only (zero anon/authenticated access).
-- 3. Atomic Grading Scale Replacement (`replace_grading_scales`):
--    Validates grade bands and replaces `public.grading_scales` inside a single
--    PostgreSQL transaction so invalid inputs or write failures cannot wipe existing scales.
--
-- Safety:
-- - Forward-only, idempotent, non-destructive.
-- - Preserves all existing profiles, grading scales, and user data.
-- - Locks down all new tables and SECURITY DEFINER functions with `SET search_path = ''`
--   and `service_role`-only execution grants.

BEGIN;

-- ============================================================================
-- 1. ATOMIC SUPER ADMIN BOOTSTRAP LOCK
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.system_bootstrap_lock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'completed')),
  claimed_at TIMESTAMPTZ,
  claim_token_hash TEXT,
  completed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);

ALTER TABLE public.system_bootstrap_lock ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.system_bootstrap_lock FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.system_bootstrap_lock TO service_role;

-- Initialize singleton row accurately based on existing active administrators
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
  END;

CREATE OR REPLACE FUNCTION public.claim_super_admin_bootstrap(p_lease_seconds INTEGER DEFAULT 120)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_lock RECORD;
  v_has_admin BOOLEAN;
  v_raw_token TEXT;
  v_token_hash TEXT;
  v_lease_secs INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('al_ameen_super_admin_bootstrap'));

  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE role IN ('super_admin'::public.user_role, 'admin'::public.user_role)
      AND status = 'active'::public.account_status
  ) INTO v_has_admin;

  IF v_has_admin THEN
    INSERT INTO public.system_bootstrap_lock (id, status, claimed_at, claim_token_hash)
    VALUES (1, 'completed', NOW(), NULL)
    ON CONFLICT (id) DO UPDATE SET status = 'completed', claimed_at = COALESCE(public.system_bootstrap_lock.claimed_at, NOW()), claim_token_hash = NULL;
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
     AND v_lock.claimed_at > NOW() - make_interval(secs => v_lease_secs) THEN
    RETURN NULL;
  END IF;

  v_raw_token := encode(gen_random_bytes(32), 'hex');
  v_token_hash := encode(digest(v_raw_token, 'sha256'), 'hex');

  UPDATE public.system_bootstrap_lock
  SET status = 'in_progress',
      claimed_at = NOW(),
      claim_token_hash = v_token_hash,
      completed_by = NULL
  WHERE id = 1;

  RETURN v_raw_token;
END;
$$;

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
AS $$
DECLARE
  v_lock RECORD;
  v_other_admin BOOLEAN;
  v_auth_email TEXT;
  v_existing_role public.user_role;
  v_existing_status public.account_status;
  v_profile public.profiles%ROWTYPE;
  v_provided_hash TEXT;
  v_lease_secs INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('al_ameen_super_admin_bootstrap'));

  IF p_user_id IS NULL
     OR char_length(trim(COALESCE(p_email, ''))) < 3
     OR position('@' IN trim(p_email)) <= 1
     OR char_length(trim(COALESCE(p_full_name, ''))) < 3
     OR p_claim_token IS NULL
     OR char_length(trim(p_claim_token)) = 0 THEN
    RAISE EXCEPTION 'Valid administrator ID, email, full name, and claim token are required.';
  END IF;

  SELECT * INTO v_lock
  FROM public.system_bootstrap_lock
  WHERE id = 1
  FOR UPDATE;

  IF NOT FOUND OR v_lock.status IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'Initial administrator bootstrap lock is not active or has already completed.';
  END IF;

  v_provided_hash := encode(digest(trim(p_claim_token), 'sha256'), 'hex');
  IF v_lock.claim_token_hash IS DISTINCT FROM v_provided_hash THEN
    RAISE EXCEPTION 'Invalid or superseded bootstrap claim token.';
  END IF;

  v_lease_secs := GREATEST(10, COALESCE(p_lease_seconds, 120));
  IF v_lock.claimed_at IS NOT NULL AND v_lock.claimed_at < NOW() - make_interval(secs => v_lease_secs) THEN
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

  SELECT lower(trim(COALESCE(u.email, ''))) INTO v_auth_email
  FROM auth.users u
  WHERE u.id = p_user_id;

  IF NOT FOUND OR v_auth_email = '' OR v_auth_email IS DISTINCT FROM lower(trim(COALESCE(p_email, ''))) THEN
    RAISE EXCEPTION 'Supabase Auth user ID and email do not match the intended account.';
  END IF;

  SELECT p.role, p.status INTO v_existing_role, v_existing_status
  FROM public.profiles p
  WHERE p.id = p_user_id
  FOR UPDATE;

  IF FOUND AND (
    v_existing_role IS DISTINCT FROM 'student'::public.user_role
    OR v_existing_status IS DISTINCT FROM 'pending'::public.account_status
  ) THEN
    RAISE EXCEPTION 'Existing user accounts cannot be promoted during initial administrator bootstrap.';
  END IF;

  INSERT INTO public.profiles (
    id,
    email,
    full_name,
    phone,
    role,
    status,
    must_change_password
  )
  VALUES (
    p_user_id,
    lower(trim(p_email)),
    trim(p_full_name),
    NULLIF(trim(COALESCE(p_phone, '')), ''),
    'super_admin'::public.user_role,
    'active'::public.account_status,
    FALSE
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    full_name = EXCLUDED.full_name,
    phone = EXCLUDED.phone,
    role = 'super_admin'::public.user_role,
    status = 'active'::public.account_status,
    must_change_password = FALSE,
    updated_at = NOW()
  RETURNING * INTO v_profile;

  INSERT INTO public.system_bootstrap_lock (id, status, claimed_at, claim_token_hash, completed_by)
  VALUES (1, 'completed', NOW(), NULL, p_user_id)
  ON CONFLICT (id) DO UPDATE SET
    status = 'completed',
    claimed_at = NOW(),
    claim_token_hash = NULL,
    completed_by = p_user_id;

  RETURN jsonb_build_object(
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
$$;

CREATE OR REPLACE FUNCTION public.release_super_admin_bootstrap(
  p_claim_token TEXT,
  p_lease_seconds INTEGER DEFAULT 120
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_lock RECORD;
  v_has_admin BOOLEAN;
  v_provided_hash TEXT;
  v_lease_secs INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('al_ameen_super_admin_bootstrap'));

  IF p_claim_token IS NULL OR char_length(trim(p_claim_token)) = 0 THEN
    RETURN;
  END IF;

  SELECT * INTO v_lock
  FROM public.system_bootstrap_lock
  WHERE id = 1
  FOR UPDATE;

  IF NOT FOUND OR v_lock.status IS DISTINCT FROM 'in_progress' THEN
    RETURN;
  END IF;

  v_provided_hash := encode(digest(trim(p_claim_token), 'sha256'), 'hex');
  IF v_lock.claim_token_hash IS DISTINCT FROM v_provided_hash THEN
    RETURN;
  END IF;

  v_lease_secs := GREATEST(10, COALESCE(p_lease_seconds, 120));
  IF v_lock.claimed_at IS NOT NULL AND v_lock.claimed_at < NOW() - make_interval(secs => v_lease_secs) THEN
    -- Lease expired; do not release active ownership belonging to a newer claimant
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
$$;

-- ============================================================================
-- 2. DISTRIBUTED PERSISTENT RATE LIMITING
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
  bucket_key TEXT PRIMARY KEY CHECK (char_length(bucket_key) BETWEEN 1 AND 128),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_expires
  ON public.rate_limit_buckets (expires_at);

ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rate_limit_buckets FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.rate_limit_buckets TO service_role;

CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_bucket_key TEXT,
  p_limit INTEGER,
  p_window_seconds INTEGER
)
RETURNS TABLE(allowed BOOLEAN, remaining INTEGER, retry_after_seconds INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_count INTEGER;
  v_expires TIMESTAMPTZ;
BEGIN
  IF p_bucket_key IS NULL
     OR char_length(trim(p_bucket_key)) = 0
     OR char_length(p_bucket_key) > 128
     OR p_bucket_key !~ '^[A-Za-z0-9:_-]+$' THEN
    RAISE EXCEPTION 'Rate limit bucket key must be a valid bounded identifier (1-128 safe characters).';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'Rate limit must be between 1 and 1000.';
  END IF;
  IF p_window_seconds IS NULL OR p_window_seconds < 1 OR p_window_seconds > 86400 THEN
    RAISE EXCEPTION 'Rate limit window must be between 1 and 86400 seconds.';
  END IF;

  -- Clean up stale buckets opportunistically so the table stays bounded
  DELETE FROM public.rate_limit_buckets
  WHERE expires_at < v_now - INTERVAL '5 minutes';

  INSERT INTO public.rate_limit_buckets (bucket_key, attempt_count, window_started_at, expires_at)
  VALUES (p_bucket_key, 1, v_now, v_now + make_interval(secs => p_window_seconds))
  ON CONFLICT (bucket_key) DO UPDATE SET
    attempt_count = CASE
      WHEN public.rate_limit_buckets.expires_at <= v_now THEN 1
      ELSE public.rate_limit_buckets.attempt_count + 1
    END,
    window_started_at = CASE
      WHEN public.rate_limit_buckets.expires_at <= v_now THEN v_now
      ELSE public.rate_limit_buckets.window_started_at
    END,
    expires_at = CASE
      WHEN public.rate_limit_buckets.expires_at <= v_now THEN v_now + make_interval(secs => p_window_seconds)
      ELSE public.rate_limit_buckets.expires_at
    END
  RETURNING attempt_count, expires_at INTO v_count, v_expires;

  allowed := v_count <= p_limit;
  remaining := GREATEST(0, p_limit - v_count);
  retry_after_seconds := CASE
    WHEN v_count <= p_limit THEN 0
    ELSE GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_expires - v_now)))::INTEGER)
  END;
  RETURN NEXT;
END;
$$;

-- ============================================================================
-- 3. ATOMIC GRADING SCALE REPLACEMENT
-- ============================================================================

CREATE OR REPLACE FUNCTION public.replace_grading_scales(p_scales JSONB)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item JSONB;
  v_idx INTEGER := 0;
  v_grade TEXT;
  v_remark TEXT;
  v_min INTEGER;
  v_max INTEGER;
  v_prev_max INTEGER := -1;
  v_ids TEXT[] := ARRAY[]::TEXT[];
  v_grades TEXT[] := ARRAY[]::TEXT[];
  v_mins INTEGER[] := ARRAY[]::INTEGER[];
  v_maxs INTEGER[] := ARRAY[]::INTEGER[];
  v_remarks TEXT[] := ARRAY[]::TEXT[];
  v_orders INTEGER[] := ARRAY[]::INTEGER[];
  v_seen_grades TEXT[] := ARRAY[]::TEXT[];
  v_rec RECORD;
BEGIN
  IF p_scales IS NULL OR jsonb_typeof(p_scales) <> 'array' OR jsonb_array_length(p_scales) = 0 THEN
    RAISE EXCEPTION 'At least one valid grading scale row is required.';
  END IF;

  IF jsonb_array_length(p_scales) > 20 THEN
    RAISE EXCEPTION 'Too many grading scale rows (maximum 20).';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_scales)
  LOOP
    v_idx := v_idx + 1;
    v_grade := trim(COALESCE(v_item->>'grade', ''));
    v_remark := trim(COALESCE(v_item->>'remark', ''));

    IF v_grade = '' OR char_length(v_grade) > 12 THEN
      RAISE EXCEPTION 'Invalid grade label at row %.', v_idx;
    END IF;
    IF v_remark = '' OR char_length(v_remark) > 80 THEN
      RAISE EXCEPTION 'Invalid remark at row %.', v_idx;
    END IF;

    BEGIN
      v_min := (v_item->>'min_score')::INTEGER;
      v_max := (v_item->>'max_score')::INTEGER;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Score boundaries must be whole numbers at row %.', v_idx;
    END;

    IF v_min < 0 OR v_max > 100 OR v_min > v_max THEN
      RAISE EXCEPTION 'Invalid score bounds (% to %) for grade %.', v_min, v_max, v_grade;
    END IF;

    IF lower(v_grade) = ANY(v_seen_grades) THEN
      RAISE EXCEPTION 'Duplicate grade label: %.', v_grade;
    END IF;

    v_seen_grades := array_append(v_seen_grades, lower(v_grade));
    v_ids := array_append(v_ids, gen_random_uuid()::text);
    v_grades := array_append(v_grades, v_grade);
    v_mins := array_append(v_mins, v_min);
    v_maxs := array_append(v_maxs, v_max);
    v_remarks := array_append(v_remarks, v_remark);
    v_orders := array_append(v_orders, v_idx);
  END LOOP;

  FOR v_rec IN
    SELECT g AS grade, mn AS min_score, mx AS max_score
    FROM unnest(v_grades, v_mins, v_maxs) AS t(g, mn, mx)
    ORDER BY mn ASC, mx ASC
  LOOP
    IF v_rec.min_score <= v_prev_max THEN
      RAISE EXCEPTION 'Overlapping score interval detected at grade %.', v_rec.grade;
    END IF;
    v_prev_max := v_rec.max_score;
  END LOOP;

  DELETE FROM public.grading_scales WHERE id IS NOT NULL;
  INSERT INTO public.grading_scales (id, grade, min_score, max_score, remark, sort_order)
  SELECT i, g, mn, mx, rm, ord
  FROM unnest(v_ids, v_grades, v_mins, v_maxs, v_remarks, v_orders) AS t(i, g, mn, mx, rm, ord)
  ORDER BY ord ASC;

  RETURN v_idx;
END;
$$;

-- Lock down execution of all new RPCs exclusively to service_role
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

COMMIT;

-- Verification queries (read-only; run manually in SQL Editor after applying):
-- SELECT * FROM public.system_bootstrap_lock;
-- SELECT routine_name FROM information_schema.routines
-- WHERE routine_schema = 'public'
--   AND routine_name IN (
--     'claim_super_admin_bootstrap',
--     'complete_super_admin_bootstrap',
--     'release_super_admin_bootstrap',
--     'consume_rate_limit',
--     'replace_grading_scales'
--   );
