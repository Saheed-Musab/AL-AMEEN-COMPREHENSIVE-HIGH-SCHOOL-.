import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import {
  AL_AMEEN_SUPABASE_PROJECT_REF,
  assertValidSupabaseSecretKey,
  createSupabaseAuthClient,
  getSupabaseAdmin,
  getSupabaseConfig,
  getSupabaseKeyRoleHint,
  getSupabaseProjectRef,
  PRIVATE_STUDENT_BUCKET,
  PUBLIC_MEDIA_BUCKET,
} from '../server/supabase.ts';

const ALL_TABLES = [
  'profiles',
  'academic_sessions',
  'academic_terms',
  'classes',
  'departments',
  'subjects',
  'class_subjects',
  'teacher_assignments',
  'student_profiles',
  'student_enrollments',
  'student_subjects',
  'parent_links',
  'grading_scales',
  'student_results',
  'term_reports',
  'announcements',
  'notifications',
  'gallery_images',
  'website_content',
  'admission_enquiries',
  'attendance_records',
  'fee_categories',
  'student_fees',
  'audit_logs',
] as const;

const PROTECTED_ANON_TABLES = [
  'profiles',
  'student_profiles',
  'student_results',
  'student_fees',
  'audit_logs',
] as const;

async function main(): Promise<void> {
  const cfg = getSupabaseConfig();
  console.log('DATABASE_PATH (local dev only):', process.env.DATABASE_PATH || './data/al_ameen.db');

  if (!cfg.isConfigured) {
    console.log('Mode: Local SQLite fallback (SUPABASE_URL / SUPABASE_SECRET_KEY not configured in this shell).');
    process.exit(0);
  }

  const projectRef = getSupabaseProjectRef(cfg.url);
  const matchesAlAmeen = projectRef === AL_AMEEN_SUPABASE_PROJECT_REF;
  console.log('Configured Supabase URL:', cfg.url);
  console.log('Project ref matches official Al-Ameen project:', matchesAlAmeen);

  if (!matchesAlAmeen) {
    console.error(
      `WARNING: Configured Supabase project (${projectRef || 'unknown'}) does NOT match Al-Ameen (${AL_AMEEN_SUPABASE_PROJECT_REF}).`
    );
    process.exit(1);
  }

  console.log('Secret key role classification:', getSupabaseKeyRoleHint(cfg.secretKey));
  assertValidSupabaseSecretKey(cfg);

  const admin = getSupabaseAdmin();
  const authClient = createSupabaseAuthClient();

  const { error: authErr } = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });
  console.log('Secret key Auth check:', authErr ? `FAILED (${authErr.message})` : 'OK');

  const pubCheck = await authClient.from('classes').select('id', { count: 'exact' }).limit(1);
  console.log('Publishable key REST check (classes):', pubCheck.error ? pubCheck.error.message : 'OK');

  const wcPubCheck = await authClient.from('website_content').select('key').limit(1);
  console.log('Publishable key REST check (website_content):', wcPubCheck.error ? wcPubCheck.error.message : 'OK');

  const { data: buckets, error: bucketErr } = await admin.storage.listBuckets();
  if (bucketErr) {
    console.log('Storage check:', `FAILED (${bucketErr.message})`);
  } else {
    const publicBucket = (buckets || []).find((b) => b.id === PUBLIC_MEDIA_BUCKET);
    const privateBucket = (buckets || []).find((b) => b.id === PRIVATE_STUDENT_BUCKET);
    console.log('Storage buckets present:', (buckets || []).map((b) => b.id));
    console.log(
      'Required buckets ready (school-media public, student-documents private):',
      Boolean(publicBucket && publicBucket.public === true && privateBucket && privateBucket.public === false)
    );
  }

  let schemaReadyCount = 0;
  for (const t of ALL_TABLES) {
    const res = await admin.from(t).select('*', { count: 'exact', head: true });
    if (res.error) {
      console.log(`Table ${t}: NOT INITIALIZED (${res.error.message})`);
    } else {
      schemaReadyCount += 1;
      console.log(`Table ${t}: READY (${res.count ?? 0} rows)`);
    }
  }

  if (schemaReadyCount === ALL_TABLES.length && cfg.publishableKey) {
    let rlsBreach = false;
    for (const t of PROTECTED_ANON_TABLES) {
      const anonRes = await authClient.from(t).select('id').limit(1);
      if (!anonRes.error && anonRes.data && anonRes.data.length > 0) {
        console.error(`RLS SECURITY FAILURE: Unauthenticated anon key read rows from ${t}!`);
        rlsBreach = true;
      } else {
        console.log(`Anon RLS protection (${t}): ENFORCED`);
      }
    }
    if (rlsBreach) {
      process.exit(1);
    }

    const { data: galleryRows } = await admin.from('gallery_images').select('id, image_url');
    if (galleryRows) {
      let missingAssets = 0;
      for (const row of galleryRows) {
        const url = String(row.image_url || '');
        if (url.startsWith('/assets/aistudio/')) {
          const localFile = path.resolve(process.cwd(), 'public', url.replace(/^\//, ''));
          if (!fs.existsSync(localFile)) {
            console.warn(`Missing local static asset referenced in gallery_images: ${url}`);
            missingAssets += 1;
          }
        }
      }
      console.log(`Gallery image assets check: ${galleryRows.length} rows, ${missingAssets} missing local files.`);
    }
    const { data: wcRow } = await admin
      .from('website_content')
      .select('value')
      .eq('key', 'management_profiles')
      .maybeSingle();
    if (wcRow && Array.isArray(wcRow.value)) {
      const proprietor = (wcRow.value as Array<Record<string, unknown>>).find((m) => m?.role === 'Proprietor');
      console.log(
        'Website management_profiles Proprietor photo configured:',
        Boolean(proprietor && typeof proprietor.photo_url === 'string' && proprietor.photo_url.trim().length > 0)
      );
    }
  } else {
    console.log(
      `Schema summary: ${schemaReadyCount}/${ALL_TABLES.length} tables initialized. Run supabase/migrations/001_initial_schema.sql through 004_public_website_permissions.sql in the Supabase SQL Editor if tables are not initialized.`
    );
  }
}

main().catch((err) => {
  console.error('Verification error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
