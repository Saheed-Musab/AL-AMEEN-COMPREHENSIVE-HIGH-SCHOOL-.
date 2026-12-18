-- Al-Ameen Comprehensive High School
-- Migration 004: Public Website Permissions & Least-Privilege Table Grants (Finalized)
--
-- Purpose:
-- Grants precise SELECT permissions on public read-only tables to anonymous (anon)
-- and authenticated users, and grants INSERT on admission_enquiries to anonymous visitors
-- while maintaining authenticated SELECT and UPDATE privileges matching Migration 001.
--
-- Safety:
-- - Idempotent and safe to run on an initialized Supabase database.
-- - Does not alter existing RLS policies or disable RLS on any table.
-- - Strictly adheres to least-privilege principles.

BEGIN;

-- 1. Grant SELECT on public read-only website and academic reference tables to anon and authenticated
GRANT SELECT ON
  public.website_content,
  public.announcements,
  public.gallery_images,
  public.classes,
  public.departments,
  public.subjects,
  public.class_subjects,
  public.academic_sessions,
  public.academic_terms,
  public.grading_scales
TO anon, authenticated;

-- 2. Admission Enquiries Privileges:
-- - Anon: INSERT only (for public admission applications)
-- - Authenticated: SELECT, INSERT, UPDATE (matching Migration 001 governance)
REVOKE ALL ON public.admission_enquiries FROM anon;
GRANT INSERT ON public.admission_enquiries TO anon;
GRANT SELECT, INSERT, UPDATE ON public.admission_enquiries TO authenticated;

-- 3. Ensure RLS remains fully enabled on all referenced tables (RLS is never disabled)
ALTER TABLE public.website_content ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gallery_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.class_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academic_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academic_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grading_scales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admission_enquiries ENABLE ROW LEVEL SECURITY;

COMMIT;
