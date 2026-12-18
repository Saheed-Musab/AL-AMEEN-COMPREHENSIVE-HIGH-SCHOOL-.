import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './media.ts';

export interface SupabaseRuntimeConfig {
  url: string;
  publishableKey: string;
  secretKey: string;
  isConfigured: boolean;
}

export const PUBLIC_MEDIA_BUCKET = 'school-media';
export const PRIVATE_STUDENT_BUCKET = 'student-documents';
export const AL_AMEEN_SUPABASE_PROJECT_REF = 'ypixzeopszaibwgwyhjk';

export function isProductionEnvironment(): boolean {
  return Boolean(
    process.env.VERCEL === '1' ||
      process.env.VERCEL_ENV ||
      process.env.NODE_ENV === 'production'
  );
}

export function getSupabaseProjectRef(url: string): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.hostname.split('.')[0] || null;
  } catch {
    return null;
  }
}

export function getSupabaseConfig(): SupabaseRuntimeConfig {
  const url = (
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    ''
  ).trim();

  const publishableKey = (
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();

  const secretKey = (
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ''
  ).trim();

  return {
    url,
    publishableKey,
    secretKey,
    isConfigured: Boolean(url && secretKey),
  };
}

export function assertSupabaseProjectMatches(cfg: SupabaseRuntimeConfig): void {
  if (!cfg.url) return;
  const projectRef = getSupabaseProjectRef(cfg.url);
  if (!projectRef) {
    throw new HttpError(503, 'Configured SUPABASE_URL is invalid.');
  }
  if (
    projectRef !== AL_AMEEN_SUPABASE_PROJECT_REF &&
    process.env.ALLOW_CUSTOM_SUPABASE_PROJECT !== 'true'
  ) {
    throw new HttpError(
      503,
      `Configured Supabase project (${projectRef}) does not match the Al-Ameen project (${AL_AMEEN_SUPABASE_PROJECT_REF}).`
    );
  }
}

export function getSupabaseKeyRoleHint(key: string): 'publishable' | 'secret' | 'anon_jwt' | 'service_role_jwt' | 'unknown' {
  const trimmed = key.trim();
  if (!trimmed) return 'unknown';
  if (trimmed.startsWith('sb_publishable_')) return 'publishable';
  if (trimmed.startsWith('sb_secret_')) return 'secret';
  const parts = trimmed.split('.');
  if (parts.length === 3) {
    try {
      const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
      const payload = JSON.parse(payloadJson) as { role?: unknown };
      if (payload.role === 'anon') return 'anon_jwt';
      if (payload.role === 'service_role') return 'service_role_jwt';
    } catch {
      return 'unknown';
    }
  }
  return 'unknown';
}

export function assertValidSupabaseSecretKey(cfg: SupabaseRuntimeConfig): void {
  if (!cfg.secretKey) return;
  const roleHint = getSupabaseKeyRoleHint(cfg.secretKey);
  if (roleHint === 'publishable' || roleHint === 'anon_jwt') {
    throw new HttpError(
      503,
      'SUPABASE_SECRET_KEY is misconfigured with a public/anon key instead of the server-only secret/service_role key. Update SUPABASE_SECRET_KEY in your environment variables.'
    );
  }
  if (cfg.publishableKey && cfg.secretKey === cfg.publishableKey) {
    throw new HttpError(
      503,
      'SUPABASE_SECRET_KEY matches SUPABASE_PUBLISHABLE_KEY. Configure SUPABASE_SECRET_KEY with your server-only secret/service_role key.'
    );
  }
}

let cachedAdminClient: SupabaseClient | null = null;
let cachedKeyFingerprint = '';
let bucketsInitialized = false;

export function getSupabaseAdmin(): SupabaseClient {
  const cfg = getSupabaseConfig();
  if (!cfg.isConfigured) {
    throw new HttpError(503, 'Supabase credentials (SUPABASE_URL and SUPABASE_SECRET_KEY) are not configured.');
  }
  assertSupabaseProjectMatches(cfg);
  assertValidSupabaseSecretKey(cfg);
  const fingerprint = `${cfg.url}::${cfg.secretKey}`;
  if (!cachedAdminClient || cachedKeyFingerprint !== fingerprint) {
    cachedAdminClient = createClient(cfg.url, cfg.secretKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
    cachedKeyFingerprint = fingerprint;
    bucketsInitialized = false;
  }
  return cachedAdminClient;
}

export function createSupabaseAuthClient(): SupabaseClient {
  const cfg = getSupabaseConfig();
  if (!cfg.url || (!cfg.publishableKey && !cfg.secretKey)) {
    throw new HttpError(503, 'Supabase URL and API key are required for authentication.');
  }
  assertSupabaseProjectMatches(cfg);
  return createClient(cfg.url, cfg.publishableKey || cfg.secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export async function ensureSupabaseStorageBuckets(): Promise<void> {
  if (bucketsInitialized) return;
  const admin = getSupabaseAdmin();
  try {
    const { data: buckets } = await admin.storage.listBuckets();
    const existing = new Set((buckets || []).map((b) => b.id));

    if (!existing.has(PUBLIC_MEDIA_BUCKET)) {
      await admin.storage.createBucket(PUBLIC_MEDIA_BUCKET, {
        public: true,
        fileSizeLimit: 4 * 1024 * 1024,
        allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
      });
    }
    if (!existing.has(PRIVATE_STUDENT_BUCKET)) {
      await admin.storage.createBucket(PRIVATE_STUDENT_BUCKET, {
        public: false,
        fileSizeLimit: 4 * 1024 * 1024,
        allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
      });
    }
    bucketsInitialized = true;
  } catch {
    // Buckets may already be provisioned via SQL migration or restricted; defer errors to actual upload calls
  }
}

export function toSyntheticStudentEmail(regNumber: string): string {
  const normalized = regNumber.trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
  return `reg_${normalized}@students.alameen.internal`;
}
