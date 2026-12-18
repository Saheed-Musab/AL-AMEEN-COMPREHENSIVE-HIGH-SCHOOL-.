-- Al-Ameen Comprehensive High School
-- Migration 005: Admission Enquiry Direct-Insert Lockdown & Server-Mediated Submission
--
-- Purpose:
-- 1. Removes anonymous and authenticated direct-table INSERT privileges on
--    public.admission_enquiries so all public enquiry submissions must pass through
--    the Express backend (/api/public/enquiries) with rate limiting, strict schema
--    validation, anti-spam honeypot checks, and server-controlled initial status ('new').
-- 2. Drops the permissive "Public can submit enquiries" (WITH CHECK (TRUE)) policy
--    from Migration 003.
-- 3. Preserves all existing enquiry rows, existing RLS protections, and management
--    SELECT / UPDATE workflows ("Management reads enquiries" and "Management updates enquiries").
--
-- Safety:
-- - Forward-only, idempotent, non-destructive.
-- - Does NOT delete or alter any existing rows.
-- - Does NOT disable Row Level Security on any table.
-- - Do NOT run automatically without explicit operator approval.

BEGIN;

-- 1. Revoke direct INSERT privileges from anon and authenticated roles
--    (Backend server routes use service_role after rate limiting & input validation)
REVOKE INSERT ON public.admission_enquiries FROM PUBLIC, anon, authenticated;

-- Preserve management SELECT and UPDATE privileges explicitly
GRANT SELECT, UPDATE ON public.admission_enquiries TO authenticated;

-- Grant explicit minimum schema & table privileges needed by server-mediated routes
-- (createPublicEnquiry -> INSERT; getAdminOverview/listEnquiries -> SELECT; updateEnquiryStatus -> UPDATE)
-- Note: public.admission_enquiries uses id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text (no sequences used)
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.admission_enquiries TO service_role;

-- 2. Drop overly permissive WITH CHECK (TRUE) insert policy from Migration 003
DROP POLICY IF EXISTS "Public can submit enquiries" ON public.admission_enquiries;

-- 3. Enforce RLS remains enabled and server-controlled default/check constraints remain intact
ALTER TABLE public.admission_enquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admission_enquiries ALTER COLUMN status SET DEFAULT 'new';

-- Re-assert management-only read/update policies cleanly
DROP POLICY IF EXISTS "Management reads enquiries" ON public.admission_enquiries;
CREATE POLICY "Management reads enquiries" ON public.admission_enquiries
  FOR SELECT USING (public.is_management());

DROP POLICY IF EXISTS "Management updates enquiries" ON public.admission_enquiries;
CREATE POLICY "Management updates enquiries" ON public.admission_enquiries
  FOR UPDATE USING (public.is_management()) WITH CHECK (public.is_management());

COMMIT;

-- Verification query (read-only; run manually in SQL Editor to confirm after applying):
-- SELECT grantee, privilege_type
-- FROM information_schema.role_table_grants
-- WHERE table_schema = 'public' AND table_name = 'admission_enquiries'
-- ORDER BY grantee, privilege_type;
--
-- Expected:
-- - anon: (no rows)
-- - authenticated: SELECT, UPDATE
-- - service_role: INSERT, SELECT, UPDATE (or existing super/all grants)
-- - RLS enabled: TRUE; policies: "Management reads enquiries", "Management updates enquiries"
