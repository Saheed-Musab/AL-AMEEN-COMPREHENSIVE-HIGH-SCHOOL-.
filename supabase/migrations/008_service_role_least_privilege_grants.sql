-- Al-Ameen Comprehensive High School
-- Migration 008: Least-Privilege service_role Schema & Table Grants
--
-- Purpose:
-- Grants the exact minimum PostgreSQL schema and table privileges required by
-- `server/store/supabaseStore.ts` (`SupabaseStore` via `getSupabaseAdmin()`) to
-- the `service_role` role for the 22 Al-Ameen public tables confirmed missing
-- privileges on the live database.
--
-- Tables intentionally NOT modified (already have live grants):
--   - public.admission_enquiries   (SELECT, INSERT, UPDATE via Migration 005)
--   - public.profiles              (SELECT, INSERT, UPDATE, DELETE)
--   - public.rate_limit_buckets    (SELECT, INSERT, UPDATE, DELETE via Migration 006)
--   - public.system_bootstrap_lock (SELECT, INSERT, UPDATE, DELETE via Migrations 006/007)
--
-- Sequence check:
--   All 26 Al-Ameen tables across Migrations 001 and 006 use TEXT UUID defaults
--   (`gen_random_uuid()::text`), TEXT natural keys (`key`, `bucket_key`),
--   UUID keys (`auth.users.id`), or fixed singleton `INTEGER CHECK (id = 1)`.
--   No SERIAL, BIGSERIAL, IDENTITY, or custom CREATE SEQUENCE objects are used,
--   so no sequence GRANT statements are needed.
--
-- Note on one-time CLI scripts:
--   Grants below are scoped strictly to the runtime `SupabaseStore` backend.
--   `scripts/migrate-sqlite-to-supabase.ts` uses `.upsert(..., { onConflict: 'id' })`
--   (DO UPDATE) on several reference tables and is an operator-only one-time tool,
--   not part of the runtime backend.
--
-- Safety Guarantees:
--   - Forward-only, transactional (`BEGIN ... COMMIT`), and idempotent.
--   - Does NOT touch `anon`, `authenticated`, or `PUBLIC` privileges.
--   - Does NOT disable RLS or create, alter, or drop any RLS policies.
--   - Does NOT modify table structures, existing rows, user accounts, or RPCs.
--   - Does NOT grant UPDATE or DELETE on append-only `public.audit_logs`.
--   - Do NOT execute automatically; apply manually as `postgres` in Supabase SQL Editor.
--
-- ============================================================================
-- PRE-APPLICATION READ-ONLY SNAPSHOT (Run manually before applying)
-- ============================================================================
-- 1. Save current grants for `service_role`, `anon`, and `authenticated`:
--      SELECT grantee, table_name, privilege_type
--      FROM information_schema.role_table_grants
--      WHERE table_schema = 'public'
--        AND grantee IN ('service_role', 'anon', 'authenticated')
--      ORDER BY table_name, grantee, privilege_type;
-- 2. Confirm whether any unexpected custom sequences exist in `public`:
--      SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' ORDER BY sequencename;
-- 3. Confirm RLS is enabled on all Al-Ameen tables:
--      SELECT tablename, rowsecurity
--      FROM pg_tables
--      WHERE schemaname = 'public'
--      ORDER BY tablename;

BEGIN;

-- ============================================================================
-- 1. SCHEMA USAGE (idempotent)
-- ============================================================================

GRANT USAGE ON SCHEMA public TO service_role;

-- ============================================================================
-- 2. LEAST-PRIVILEGE TABLE GRANTS FOR `service_role` (22 tables)
--    Each grant matches the exact operations in `server/store/supabaseStore.ts`.
-- ============================================================================

-- 2a. SELECT only (read-only reference tables & embedded PostgREST joins)
GRANT SELECT ON TABLE
  public.classes,
  public.departments
TO service_role;

-- 2b. SELECT, INSERT (append-only audit logs, student profiles, fee categories,
--     and student_subjects where upserts use `ignoreDuplicates: true` / DO NOTHING)
GRANT SELECT, INSERT ON TABLE
  public.audit_logs,
  public.fee_categories,
  public.student_profiles,
  public.student_subjects
TO service_role;

-- 2c. SELECT, INSERT, UPDATE (no DELETE called by SupabaseStore; includes
--     `attendance_records` and `website_content` which use DO UPDATE upserts,
--     and `student_fees` which uses DO NOTHING upsert + UPDATE)
GRANT SELECT, INSERT, UPDATE ON TABLE
  public.academic_sessions,
  public.academic_terms,
  public.announcements,
  public.attendance_records,
  public.notifications,
  public.student_enrollments,
  public.student_fees,
  public.student_results,
  public.subjects,
  public.term_reports,
  public.website_content
TO service_role;

-- 2d. SELECT, INSERT, DELETE (mapping/assignment tables replaced via delete+insert,
--     and `grading_scales` pre-006 fallback path which uses select+delete+insert;
--     no UPDATE called by SupabaseStore)
GRANT SELECT, INSERT, DELETE ON TABLE
  public.class_subjects,
  public.grading_scales,
  public.parent_links,
  public.teacher_assignments
TO service_role;

-- 2e. SELECT, INSERT, UPDATE, DELETE (full CRUD + DO UPDATE upsert)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.gallery_images
TO service_role;

-- ============================================================================
-- 3. TRANSACTIONAL VERIFICATION ASSERTIONS (fail-closed if anything is missing)
-- ============================================================================

DO $$
DECLARE
  v_req RECORD;
  v_priv TEXT;
  v_rls_enabled BOOLEAN;
BEGIN
  IF NOT has_schema_privilege('service_role', 'public', 'USAGE') THEN
    RAISE EXCEPTION 'Verification failed: service_role lacks USAGE on schema public.';
  END IF;

  FOR v_req IN
    SELECT *
    FROM (VALUES
      ('academic_sessions',   ARRAY['SELECT', 'INSERT', 'UPDATE']),
      ('academic_terms',      ARRAY['SELECT', 'INSERT', 'UPDATE']),
      ('announcements',       ARRAY['SELECT', 'INSERT', 'UPDATE']),
      ('attendance_records',  ARRAY['SELECT', 'INSERT', 'UPDATE']),
      ('audit_logs',          ARRAY['SELECT', 'INSERT']),
      ('class_subjects',      ARRAY['SELECT', 'INSERT', 'DELETE']),
      ('classes',             ARRAY['SELECT']),
      ('departments',         ARRAY['SELECT']),
      ('fee_categories',      ARRAY['SELECT', 'INSERT']),
      ('gallery_images',      ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']),
      ('grading_scales',      ARRAY['SELECT', 'INSERT', 'DELETE']),
      ('notifications',       ARRAY['SELECT', 'INSERT', 'UPDATE']),
      ('parent_links',        ARRAY['SELECT', 'INSERT', 'DELETE']),
      ('student_enrollments', ARRAY['SELECT', 'INSERT', 'UPDATE']),
      ('student_fees',        ARRAY['SELECT', 'INSERT', 'UPDATE']),
      ('student_profiles',    ARRAY['SELECT', 'INSERT']),
      ('student_results',     ARRAY['SELECT', 'INSERT', 'UPDATE']),
      ('student_subjects',    ARRAY['SELECT', 'INSERT']),
      ('subjects',            ARRAY['SELECT', 'INSERT', 'UPDATE']),
      ('teacher_assignments', ARRAY['SELECT', 'INSERT', 'DELETE']),
      ('term_reports',        ARRAY['SELECT', 'INSERT', 'UPDATE']),
      ('website_content',     ARRAY['SELECT', 'INSERT', 'UPDATE'])
    ) AS t(table_name, privs)
  LOOP
    SELECT c.relrowsecurity
    INTO v_rls_enabled
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = v_req.table_name
      AND c.relkind = 'r';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Verification failed: expected table public.% does not exist.', v_req.table_name;
    END IF;

    IF v_rls_enabled IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'Verification failed: RLS is not enabled on public.%.', v_req.table_name;
    END IF;

    FOREACH v_priv IN ARRAY v_req.privs
    LOOP
      IF NOT has_table_privilege('service_role', format('public.%I', v_req.table_name), v_priv) THEN
        RAISE EXCEPTION 'Verification failed: service_role lacks % on public.%.', v_priv, v_req.table_name;
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

COMMIT;

-- ============================================================================
-- POST-APPLICATION READ-ONLY VERIFICATION QUERIES (Run manually after applying)
-- ============================================================================
-- 1. Confirm exact `service_role` privileges on all 26 Al-Ameen tables:
--      SELECT t.tablename,
--             has_table_privilege('service_role', format('%I.%I', t.schemaname, t.tablename), 'SELECT') AS can_select,
--             has_table_privilege('service_role', format('%I.%I', t.schemaname, t.tablename), 'INSERT') AS can_insert,
--             has_table_privilege('service_role', format('%I.%I', t.schemaname, t.tablename), 'UPDATE') AS can_update,
--             has_table_privilege('service_role', format('%I.%I', t.schemaname, t.tablename), 'DELETE') AS can_delete,
--             t.rowsecurity AS rls_enabled
--      FROM pg_tables t
--      WHERE t.schemaname = 'public'
--      ORDER BY t.tablename;
--
-- 2. Confirm `anon` and `authenticated` privileges match your pre-application snapshot:
--      SELECT grantee, table_name, privilege_type
--      FROM information_schema.role_table_grants
--      WHERE table_schema = 'public'
--        AND grantee IN ('anon', 'authenticated')
--      ORDER BY table_name, grantee, privilege_type;
--
-- ============================================================================
-- ROLLBACK GUIDANCE (Only revoke grants newly added by this migration)
-- ============================================================================
-- Compare against your pre-application snapshot first. Do NOT revoke privileges
-- on `admission_enquiries`, `profiles`, `rate_limit_buckets`, or
-- `system_bootstrap_lock`, and do NOT modify `anon`, `authenticated`, or RLS.
-- Example (only for privileges confirmed absent before Migration 008):
--   REVOKE SELECT ON TABLE public.classes, public.departments FROM service_role;
--   REVOKE SELECT, INSERT ON TABLE public.audit_logs, public.fee_categories, public.student_profiles, public.student_subjects FROM service_role;
--   REVOKE SELECT, INSERT, UPDATE ON TABLE public.academic_sessions, public.academic_terms, public.announcements, public.attendance_records, public.notifications, public.student_enrollments, public.student_fees, public.student_results, public.subjects, public.term_reports, public.website_content FROM service_role;
--   REVOKE SELECT, INSERT, DELETE ON TABLE public.class_subjects, public.grading_scales, public.parent_links, public.teacher_assignments FROM service_role;
--   REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE public.gallery_images FROM service_role;
