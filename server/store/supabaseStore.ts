import crypto from 'node:crypto';
import type { AuthUser } from '../auth.ts';
import {
  HttpError,
  MAX_DIRECT_JSON_IMAGE_BYTES,
  MAX_IMAGE_BYTES,
  mimeTypeFromFilename,
  normalizeDeclaredImageMime,
  validateImageBuffer,
  validateImagePayload,
} from '../media.ts';
import { bumpInProcessVersion, getInProcessVersionCounter } from '../realtime.ts';
import {
  createSupabaseAuthClient,
  ensureSupabaseStorageBuckets,
  getSupabaseAdmin,
  getSupabaseConfig,
  isProductionEnvironment,
  PRIVATE_STUDENT_BUCKET,
  PUBLIC_MEDIA_BUCKET,
  toSyntheticStudentEmail,
} from '../supabase.ts';
import { dispatchEnquiryEmail } from '../enquiryEmail.ts';
import {
  escapePostgrestLike,
  isValidEmailAddress,
  normalizeEmail,
  timingSafeEqualStrings,
  validateGradingScales,
  validatePublicEnquiryPayload,
  validateSubjectInput,
} from '../validation.ts';
import type { SchoolStore, VerifiedSession } from './types.ts';
import {
  CANONICAL_GALLERY_ID_SET,
  NEW_LAB_FACILITY_GALLERY_ITEMS,
  enrichFacilitiesContent,
  mergeGalleryCatalog,
} from '../schoolMedia.ts';

let localBootstrapMutex: Promise<void> = Promise.resolve();
async function withBootstrapMutex<T>(fn: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prev = localBootstrapMutex;
  localBootstrapMutex = next;
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

function b2n(val: unknown): number {
  return val === true || val === 1 ? 1 : 0;
}

function mapProfileToAuthUser(row: Record<string, unknown>): AuthUser {
  return {
    id: String(row.id),
    email: row.email ? String(row.email) : null,
    reg_number: row.reg_number ? String(row.reg_number) : null,
    full_name: String(row.full_name),
    phone: row.phone ? String(row.phone) : null,
    role: row.role as AuthUser['role'],
    status: row.status as AuthUser['status'],
    must_change_password: b2n(row.must_change_password),
  };
}

function mapStudentPhotoFilename(photoUrl: unknown): string | null {
  if (typeof photoUrl !== 'string') return null;
  const prefix = '/api/portal/student-photo/';
  if (!photoUrl.startsWith(prefix)) return null;
  const filename = photoUrl.slice(prefix.length).trim();
  return /^[a-f0-9-]+\.(jpg|png|webp)$/i.test(filename) ? filename : null;
}

const TERM_ORDER: Record<string, number> = {
  'First Term': 1,
  'Second Term': 2,
  'Third Term': 3,
};

function sortSessionsDesc<T extends { is_current?: unknown; start_date?: unknown; name?: unknown }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const curDiff = Number(Boolean(b.is_current)) - Number(Boolean(a.is_current));
    if (curDiff !== 0) return curDiff;
    const dateDiff = String(b.start_date || '').localeCompare(String(a.start_date || ''));
    if (dateDiff !== 0) return dateDiff;
    return String(b.name || '').localeCompare(String(a.name || ''));
  });
}

function sortTermsCanonical<T extends { name?: unknown; start_date?: unknown }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const oa = TERM_ORDER[String(a.name || '')] ?? 99;
    const ob = TERM_ORDER[String(b.name || '')] ?? 99;
    if (oa !== ob) return oa - ob;
    return String(a.start_date || '').localeCompare(String(b.start_date || ''));
  });
}

function isValidIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

function formatSupabaseError(err: { message?: string; details?: string; hint?: string; code?: string } | null | undefined, fallback = 'Supabase query failed.'): string {
  if (!err) return fallback;
  const parts = [err.message, err.details, err.hint].filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
  if (parts.length > 0) return parts.join(' — ');
  if (err.code) return `Supabase error (${err.code})`;
  return fallback;
}

export class SupabaseStore implements SchoolStore {
  readonly mode = 'supabase' as const;

  private async resolveStudentPhotoUrl(photoUrl: unknown): Promise<string | null> {
    if (typeof photoUrl !== 'string' || !photoUrl) return null;
    const filename = mapStudentPhotoFilename(photoUrl);
    if (!filename) return photoUrl;
    const admin = getSupabaseAdmin();
    const { data } = await admin.storage.from(PRIVATE_STUDENT_BUCKET).createSignedUrl(filename, 3600);
    return data?.signedUrl || photoUrl;
  }

  private async recordAudit(params: {
    actorUserId?: string | null;
    actorName: string;
    actorRole: string;
    action: string;
    entityType: string;
    entityId?: string | null;
    details?: string | null;
  }): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('audit_logs').insert({
      id: crypto.randomUUID(),
      actor_user_id: params.actorUserId ?? null,
      actor_name: params.actorName,
      actor_role: params.actorRole,
      action: params.action,
      entity_type: params.entityType,
      entity_id: params.entityId ?? null,
      details: params.details ?? null,
    });
    if (error) {
      console.error('Audit log insert failed:', error.message);
    }
  }

  private getPublicClient() {
    const cfg = getSupabaseConfig();
    return cfg.publishableKey ? createSupabaseAuthClient() : getSupabaseAdmin();
  }

  private async hasConfiguredAdmin(): Promise<boolean> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('profiles')
      .select('id')
      .in('role', ['super_admin', 'admin'])
      .eq('status', 'active')
      .limit(1);
    if (error) {
      const msg = formatSupabaseError(error);
      if (msg.includes('schema cache') || error.code === 'PGRST205' || error.code === '42P01') {
        return false;
      }
      if (error.code === '42501' || msg.toLowerCase().includes('permission denied')) {
        throw new HttpError(
          503,
          'Database permission denied for table profiles on service_role. Ensure service_role has GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role in Supabase SQL Editor.'
        );
      }
      throw new HttpError(500, msg);
    }
    return (data?.length || 0) > 0;
  }

  private async isBootstrapCompleted(): Promise<boolean> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('system_bootstrap_lock')
      .select('status')
      .eq('id', 1)
      .maybeSingle();
    if (error) {
      // Pre-006 schema (table missing) or transient read restriction: defer to profiles check
      return false;
    }
    return data?.status === 'completed';
  }

  private async isAdminSetupCompleted(): Promise<boolean> {
    const [hasAdmin, lockCompleted] = await Promise.all([
      this.hasConfiguredAdmin(),
      this.isBootstrapCompleted().catch(() => false),
    ]);
    return hasAdmin || lockCompleted;
  }

  private async getWebsiteContentBundle(): Promise<{
    content: Record<string, unknown>;
    dismissedGalleryIds: string[];
  }> {
    const client = this.getPublicClient();
    const { data, error } = await client.from('website_content').select('key, value');
    if (error) {
      const msg = formatSupabaseError(error);
      if (msg.includes('schema cache') || error.code === 'PGRST205' || error.code === '42P01') {
        throw new HttpError(
          503,
          'The configured Supabase database does not have the Al-Ameen school tables initialized yet. Confirm your Secrets point to the Al-Ameen Supabase project and run the SQL schema migrations.'
        );
      }
      if (error.code === '42501' || msg.toLowerCase().includes('permission denied')) {
        throw new HttpError(
          503,
          'Database permission denied for website_content. Confirm Migration 004 has been applied and service_role/anon have SELECT privileges.'
        );
      }
      throw new HttpError(500, msg);
    }
    const out: Record<string, unknown> = {};
    for (const row of data || []) {
      out[String(row.key)] = row.value;
    }

    const dismissedGalleryIds = Array.isArray(out.dismissed_gallery_ids)
      ? out.dismissed_gallery_ids.map((item) => String(item))
      : [];
    delete out.dismissed_gallery_ids;

    if (Array.isArray(out.facilities)) {
      out.facilities = enrichFacilitiesContent(out.facilities);
    }

    // Non-destructive fallback: if Proprietor photo_url is still empty from an earlier 002 seed,
    // surface the official uploaded Proprietor portrait without overwriting customized database values.
    if (Array.isArray(out.management_profiles)) {
      const defaultProprietorMsg =
        'Welcome to Al-Ameen Comprehensive High School, Agbogangan, Oyo. We are committed to fostering academic excellence, sound moral discipline, and creative development in every student.';
      const stalePlaceholderMsg =
        'Official Proprietor biography and portrait can be uploaded directly through the Admin Dashboard under Website Content.';
      out.management_profiles = (out.management_profiles as Array<Record<string, unknown>>).map((mp) => {
        if (mp && mp.role === 'Proprietor') {
          const currentPhoto = typeof mp.photo_url === 'string' ? mp.photo_url.trim() : '';
          const resolvedPhoto =
            currentPhoto || '/assets/aistudio/WhatsApp_Image_2026-07-19_at_1.04.33_PM_17c8bbbd.jpg';
          const currentMsg = typeof mp.message === 'string' ? mp.message.trim() : '';
          return {
            ...mp,
            name:
              !mp.name || String(mp.name) === 'To be updated by School Administration'
                ? 'Alhaji Proprietor'
                : mp.name,
            qualifications:
              !mp.qualifications || String(mp.qualifications) === 'School Leadership & Governance'
                ? 'Proprietor, Al-Ameen Comprehensive High School'
                : mp.qualifications,
            message: !currentMsg || currentMsg === stalePlaceholderMsg ? defaultProprietorMsg : mp.message,
            photo_url: resolvedPhoto,
          };
        }
        if (mp && mp.role === 'Principal') {
          const currentMsg = typeof mp.message === 'string' ? mp.message.trim() : '';
          const defaultMsg = 'Education is the passport to the future, for tomorrow belongs to those who prepare for it today. Committed to fostering academic excellence, integrity, and lifelong learning.';
          const currentPhoto = typeof mp.photo_url === 'string' ? mp.photo_url.trim() : '';
          return {
            ...mp,
            message: !currentMsg || currentMsg.includes('uploaded directly') || currentMsg.includes('Official') ? defaultMsg : mp.message,
            photo_url: currentPhoto || '/assets/aistudio/IMG-20261208-WA0003_a1ea03cc.jpg',
          };
        }
        if (mp && mp.role === 'Vice Principal') {
          const currentMsg = typeof mp.message === 'string' ? mp.message.trim() : '';
          const defaultMsg = 'Discipline is the bridge between goals and accomplishment. Dedicated to cultivating sound moral character, diligence, and holistic student development.';
          const currentPhoto = typeof mp.photo_url === 'string' ? mp.photo_url.trim() : '';
          return {
            ...mp,
            message: !currentMsg || currentMsg.includes('uploaded directly') || currentMsg.includes('Official') ? defaultMsg : mp.message,
            photo_url: currentPhoto || '/assets/aistudio/FB_IMG_1796882621251_a63fb461.jpg',
          };
        }
        return mp;
      });
    }

    if (out.contact_info && typeof out.contact_info === 'object' && !Array.isArray(out.contact_info)) {
      const ci = out.contact_info as Record<string, unknown>;
      if (!ci.phone || String(ci.phone).trim() === '') {
        out.contact_info = { ...ci, phone: '09150669306' };
      }
    }

    return { content: out, dismissedGalleryIds };
  }

  private async getWebsiteContentMap(): Promise<Record<string, unknown>> {
    const bundle = await this.getWebsiteContentBundle();
    return bundle.content;
  }

  private async computeGrade(total: number): Promise<{ grade: string; remark: string }> {
    const admin = getSupabaseAdmin();
    const { data } = await admin
      .from('grading_scales')
      .select('grade, min_score, max_score, remark')
      .order('min_score', { ascending: false });
    const rounded = Math.round(total);
    for (const s of data || []) {
      if (rounded >= Number(s.min_score) && rounded <= Number(s.max_score)) {
        return { grade: String(s.grade), remark: String(s.remark) };
      }
    }
    return { grade: 'F9', remark: 'Needs Improvement' };
  }

  private async isTeacherAssigned(teacherUserId: string, classId: string, subjectId?: string): Promise<boolean> {
    const admin = getSupabaseAdmin();
    let q = admin
      .from('teacher_assignments')
      .select('id, subject_id, is_class_teacher')
      .eq('teacher_user_id', teacherUserId)
      .eq('class_id', classId);
    const { data } = await q;
    const rows = data || [];
    if (!subjectId) return rows.length > 0;
    return rows.some((r) => r.subject_id === subjectId || r.is_class_teacher === true);
  }

  async getPublicBootstrap(): Promise<Record<string, unknown>> {
    const pub = this.getPublicClient();
    const today = new Date().toISOString().slice(0, 10);

    const [contentBundle, annRes, galRes, clsRes, deptRes, csRes, sessRes, termRes, hasAdmin] = await Promise.all([
      this.getWebsiteContentBundle(),
      pub
        .from('announcements')
        .select('id, title, summary, body, category, audience, publish_date, expiry_date, created_at')
        .eq('status', 'published')
        .eq('audience', 'public')
        .order('publish_date', { ascending: false })
        .order('created_at', { ascending: false }),
      pub
        .from('gallery_images')
        .select('id, title, description, category, image_url, is_featured, created_at')
        .order('is_featured', { ascending: false })
        .order('created_at', { ascending: false }),
      pub
        .from('classes')
        .select('id, name, level, sort_order, accepts_admission')
        .eq('is_active', true)
        .order('sort_order', { ascending: true }),
      pub.from('departments').select('id, name, description').eq('is_active', true).order('name', { ascending: true }),
      pub
        .from('class_subjects')
        .select('class_id, department_id, subject_id, subjects!inner(id, code, name, is_active)')
        .eq('subjects.is_active', true),
      pub
        .from('academic_sessions')
        .select('id, name, start_date, end_date')
        .eq('is_current', true)
        .limit(1)
        .maybeSingle(),
      pub
        .from('academic_terms')
        .select('id, name, start_date, end_date')
        .eq('is_current', true)
        .limit(1)
        .maybeSingle(),
      this.isAdminSetupCompleted().catch(() => true),
    ]);

    const firstQueryErr = annRes.error || galRes.error || clsRes.error || deptRes.error || csRes.error;
    if (firstQueryErr) {
      throw new HttpError(500, formatSupabaseError(firstQueryErr));
    }

    const content = contentBundle.content;
    const announcements = (annRes.data || []).filter(
      (a) => !a.expiry_date || String(a.expiry_date) === '' || String(a.expiry_date) >= today
    );

    const dbGallery = (galRes.data || []).map((g) => ({
      ...g,
      is_featured: b2n(g.is_featured),
    }));
    const gallery = mergeGalleryCatalog(dbGallery, contentBundle.dismissedGalleryIds);

    const classes = (clsRes.data || []).map((c) => ({
      ...c,
      accepts_admission: b2n(c.accepts_admission),
    }));

    const classSubjects = (csRes.data || [])
      .map((cs) => {
        const sub = (Array.isArray(cs.subjects) ? cs.subjects[0] : cs.subjects) as
          | { id: string; code: string; name: string }
          | undefined;
        return {
          class_id: cs.class_id,
          department_id: cs.department_id,
          subject_id: cs.subject_id,
          code: sub?.code || '',
          subject_name: sub?.name || '',
        };
      })
      .sort((a, b) => a.subject_name.localeCompare(b.subject_name));

    return {
      content,
      announcements,
      gallery,
      classes,
      departments: deptRes.data || [],
      classSubjects,
      currentSession: sessRes.data || null,
      currentTerm: termRes.data || null,
      needsAdminSetup: !hasAdmin,
    };
  }

  async getPublicVersion(): Promise<{ version: string; updatedAt: string }> {
    const pub = this.getPublicClient();
    const [wcRes, annRes, galRes] = await Promise.all([
      pub.from('website_content').select('updated_at').order('updated_at', { ascending: false }).limit(1),
      pub
        .from('announcements')
        .select('updated_at')
        .eq('status', 'published')
        .eq('audience', 'public')
        .order('updated_at', { ascending: false })
        .limit(1),
      pub.from('gallery_images').select('created_at').order('created_at', { ascending: false }).limit(1),
    ]);
    const err = wcRes.error || annRes.error || galRes.error;
    if (err) {
      throw new HttpError(500, formatSupabaseError(err));
    }
    const timestamps = [
      wcRes.data?.[0]?.updated_at ? String(wcRes.data[0].updated_at) : '',
      annRes.data?.[0]?.updated_at ? String(annRes.data[0].updated_at) : '',
      galRes.data?.[0]?.created_at ? String(galRes.data[0].created_at) : '',
    ];
    const latest = timestamps.filter(Boolean).sort().pop() || new Date(0).toISOString();
    return {
      version: `${timestamps.join('|')}|${getInProcessVersionCounter()}`,
      updatedAt: latest,
    };
  }

  async createPublicEnquiry(payload: {
    parent_name?: string;
    phone?: string;
    class_of_interest?: string;
    message?: string;
    channel?: string;
    website?: string;
  }): Promise<{ id: string; message: string }> {
    const validated = validatePublicEnquiryPayload(payload);

    // Server-mediated insert exclusively via administrative client (never anonymous public fallback)
    const admin = getSupabaseAdmin();
    const id = crypto.randomUUID();
    const row = {
      id,
      parent_name: validated.parent_name,
      phone: validated.phone,
      class_of_interest: validated.class_of_interest,
      message: validated.message,
      channel: validated.channel,
      status: 'new',
    };
    const { error } = await admin.from('admission_enquiries').insert(row);
    if (error) throw new HttpError(500, formatSupabaseError(error));

    await admin
      .from('notifications')
      .insert({
        id: crypto.randomUUID(),
        target_role: 'admin',
        title: 'New Admission / School Enquiry',
        message: `${validated.parent_name} submitted an enquiry regarding ${validated.class_of_interest}.`,
      })
      .then(() => undefined, () => undefined);

    await this.recordAudit({
      actorName: validated.parent_name,
      actorRole: 'public',
      action: 'CREATE_ENQUIRY',
      entityType: 'admission_enquiry',
      entityId: id,
      details: `Class/Topic: ${validated.class_of_interest}`,
    }).catch(() => undefined);

    await dispatchEnquiryEmail({
      id,
      parent_name: validated.parent_name,
      phone: validated.phone,
      class_of_interest: validated.class_of_interest,
      message: validated.message,
      channel: validated.channel,
    });

    return { id, message: 'Enquiry recorded successfully.' };
  }

  async getAuthStatus(): Promise<{
    needsAdminSetup: boolean;
    requiresBootstrapPasscode: boolean;
    bootstrapCompleted: boolean;
    mode: 'supabase' | 'sqlite';
  }> {
    const configuredPasscode = (process.env.ADMIN_BOOTSTRAP_PASSCODE || '').trim();
    const completed = await this.isAdminSetupCompleted();
    return {
      needsAdminSetup: !completed,
      requiresBootstrapPasscode: configuredPasscode.length > 0 || isProductionEnvironment(),
      bootstrapCompleted: completed,
      mode: 'supabase',
    };
  }

  async bootstrapAdmin(payload: {
    full_name?: string;
    email?: string;
    phone?: string;
    password?: string;
    bootstrap_passcode?: string;
  }): Promise<{ token: string; user: AuthUser }> {
    const configuredPasscode = (process.env.ADMIN_BOOTSTRAP_PASSCODE || '').trim();
    if (isProductionEnvironment() && configuredPasscode.length === 0) {
      throw new HttpError(
        503,
        'Initial administrator setup is disabled in production until ADMIN_BOOTSTRAP_PASSCODE is configured.'
      );
    }
    if (configuredPasscode.length > 0) {
      const provided = typeof payload.bootstrap_passcode === 'string' ? payload.bootstrap_passcode.trim() : '';
      if (!provided || !timingSafeEqualStrings(provided, configuredPasscode)) {
        throw new HttpError(403, 'Invalid administrator setup passcode.');
      }
    }

    const cleanName = typeof payload.full_name === 'string' ? payload.full_name.trim() : '';
    const cleanEmail = normalizeEmail(payload.email);
    const cleanPhone = typeof payload.phone === 'string' ? payload.phone.trim() : '';
    const rawPassword = typeof payload.password === 'string' ? payload.password : '';

    if (cleanName.length < 3 || !isValidEmailAddress(cleanEmail) || rawPassword.length < 8) {
      throw new HttpError(400, 'Provide a valid full name, email address, and password (minimum 8 characters).');
    }

    return withBootstrapMutex(async () => {
      const admin = getSupabaseAdmin();
      let claimedViaRpc = false;

      const { data: claimTokenRes, error: lockErr } = await admin.rpc('claim_super_admin_bootstrap', {
        p_lease_seconds: 120,
      });

      let claimToken: string | null = null;
      if (!lockErr) {
        if (!claimTokenRes || typeof claimTokenRes !== 'string' || !claimTokenRes.trim()) {
          throw new HttpError(403, 'Initial administrator has already been configured.', {
            code: 'BOOTSTRAP_ALREADY_COMPLETED',
            bootstrapCompleted: true,
          });
        }
        claimToken = claimTokenRes.trim();
        claimedViaRpc = true;
      } else {
        const code = (lockErr as { code?: string }).code;
        if (code !== 'PGRST202' && code !== '42883') {
          throw new HttpError(500, formatSupabaseError(lockErr));
        }
        if (await this.hasConfiguredAdmin()) {
          throw new HttpError(403, 'Initial administrator has already been configured.', {
            code: 'BOOTSTRAP_ALREADY_COMPLETED',
            bootstrapCompleted: true,
          });
        }
      }

      let createdUserId: string | null = null;
      let completedProfile = false;
      try {
        const { data: existingProfile } = await admin
          .from('profiles')
          .select('id')
          .ilike('email', escapePostgrestLike(cleanEmail))
          .maybeSingle();
        if (existingProfile) {
          throw new HttpError(409, 'An account with this email already exists.');
        }

        const { data: createdAuth, error: authErr } = await admin.auth.admin.createUser({
          email: cleanEmail,
          password: rawPassword,
          email_confirm: true,
          user_metadata: { full_name: cleanName, role: 'super_admin' },
        });
        if (authErr || !createdAuth.user) {
          throw new HttpError(400, authErr?.message || 'Unable to create administrator account.');
        }
        createdUserId = createdAuth.user.id;
        const createdEmail = String(createdAuth.user.email || '').trim().toLowerCase();
        if (!createdEmail || createdEmail !== cleanEmail) {
          throw new HttpError(400, 'Created Supabase Auth account email verification failed.');
        }

        let user: AuthUser;
        if (claimedViaRpc && claimToken) {
          const { data: finalized, error: finErr } = await admin.rpc('complete_super_admin_bootstrap', {
            p_user_id: createdUserId,
            p_email: cleanEmail,
            p_full_name: cleanName,
            p_claim_token: claimToken,
            p_phone: cleanPhone || null,
          });
          if (finErr || !finalized) {
            const finMsg = finErr?.message || 'Failed to finalize administrator profile.';
            const alreadyDone =
              finMsg.toLowerCase().includes('already been configured') ||
              finMsg.toLowerCase().includes('already completed');
            throw new HttpError(
              403,
              finMsg,
              alreadyDone ? { code: 'BOOTSTRAP_ALREADY_COMPLETED', bootstrapCompleted: true } : undefined
            );
          }
          user = mapProfileToAuthUser(finalized as Record<string, unknown>);
        } else {
          // Fallback pre-006 check to prevent duplicate super admin creation
          if (await this.hasConfiguredAdmin()) {
            throw new HttpError(403, 'Initial administrator has already been configured.', {
              code: 'BOOTSTRAP_ALREADY_COMPLETED',
              bootstrapCompleted: true,
            });
          }
          const { data: insertedProfile, error: profErr } = await admin
            .from('profiles')
            .upsert(
              {
                id: createdUserId,
                email: cleanEmail,
                full_name: cleanName,
                phone: cleanPhone || null,
                role: 'super_admin',
                status: 'active',
                must_change_password: false,
              },
              { onConflict: 'id' }
            )
            .select('id, email, reg_number, full_name, phone, role, status, must_change_password')
            .single();
          if (profErr || !insertedProfile) {
            throw new HttpError(500, profErr?.message || 'Failed to save administrator profile.');
          }
          user = mapProfileToAuthUser(insertedProfile);
        }
        completedProfile = true;

        const authClient = createSupabaseAuthClient();
        const { data: signInData, error: signInErr } = await authClient.auth.signInWithPassword({
          email: cleanEmail,
          password: rawPassword,
        });
        if (signInErr || !signInData.session) {
          throw new HttpError(
            500,
            'Initial administrator account was created, but automatic sign-in could not complete. Please sign in using your email and password.',
            { code: 'BOOTSTRAP_SIGNIN_FAILED', bootstrapCompleted: true }
          );
        }

        await this.recordAudit({
          actorUserId: user.id,
          actorName: user.full_name,
          actorRole: user.role,
          action: 'BOOTSTRAP_ADMIN',
          entityType: 'user',
          entityId: user.id,
          details: 'Initial Super Administrator provisioned.',
        });

        return { token: signInData.session.access_token, user };
      } catch (err) {
        if (createdUserId && !completedProfile) {
          await admin.auth.admin.deleteUser(createdUserId).catch(() => undefined);
        }
        if (claimedViaRpc && !completedProfile && claimToken) {
          await admin.rpc('release_super_admin_bootstrap', { p_claim_token: claimToken }).then(() => undefined, () => undefined);
        }
        throw err;
      }
    });
  }

  async login(identifier: string, password: string): Promise<{ token: string; user: AuthUser }> {
    const trimmedId = identifier.trim();
    if (!trimmedId || !password) {
      throw new HttpError(400, 'Email or registration number and password are required.');
    }

    const isEmailAttempt = trimmedId.includes('@');
    const cleanId = isEmailAttempt ? normalizeEmail(trimmedId) : trimmedId;
    if (isEmailAttempt && !isValidEmailAddress(cleanId)) {
      throw new HttpError(400, 'Please enter a valid email address.');
    }

    const admin = getSupabaseAdmin();
    const escapedId = escapePostgrestLike(cleanId);
    let profile: {
      id: unknown;
      email: unknown;
      reg_number: unknown;
      full_name: unknown;
      phone: unknown;
      role: unknown;
      status: unknown;
      must_change_password: unknown;
    } | null = null;

    if (isEmailAttempt) {
      const { data: byEmail, error: emailLookupErr } = await admin
        .from('profiles')
        .select('id, email, reg_number, full_name, phone, role, status, must_change_password')
        .ilike('email', escapedId)
        .maybeSingle();
      if (emailLookupErr) {
        const msg = formatSupabaseError(emailLookupErr);
        if (emailLookupErr.code === '42501' || msg.toLowerCase().includes('permission denied')) {
          throw new HttpError(503, 'Database permission denied while verifying account profile.');
        }
        throw new HttpError(500, msg);
      }
      profile = byEmail;
    } else {
      const { data: byReg, error: regLookupErr } = await admin
        .from('profiles')
        .select('id, email, reg_number, full_name, phone, role, status, must_change_password')
        .ilike('reg_number', escapedId)
        .maybeSingle();
      if (regLookupErr) {
        const msg = formatSupabaseError(regLookupErr);
        if (regLookupErr.code === '42501' || msg.toLowerCase().includes('permission denied')) {
          throw new HttpError(503, 'Database permission denied while verifying account profile.');
        }
        throw new HttpError(500, msg);
      }
      profile = byReg;
    }

    if (!profile) {
      throw new HttpError(401, 'Invalid login credentials.');
    }
    if (profile.status === 'pending') {
      throw new HttpError(403, 'Your teacher account request is awaiting administrator approval.');
    }
    if (profile.status === 'suspended') {
      throw new HttpError(403, 'This account has been suspended. Contact the School Administrator.');
    }

    let authEmail = profile.email ? normalizeEmail(String(profile.email)) : '';
    if (!authEmail) {
      const { data: authUserRes, error: authUserErr } = await admin.auth.admin.getUserById(String(profile.id));
      if (authUserErr) {
        throw new HttpError(503, 'Authentication service is temporarily unavailable. Please try again.');
      }
      authEmail =
        normalizeEmail(authUserRes.user?.email) ||
        (profile.reg_number ? toSyntheticStudentEmail(String(profile.reg_number)) : '');
    }
    if (!authEmail) {
      throw new HttpError(401, 'Invalid login credentials.');
    }

    const authClient = createSupabaseAuthClient();
    const { data: sessionRes, error: signInErr } = await authClient.auth.signInWithPassword({
      email: authEmail,
      password,
    });
    if (signInErr || !sessionRes.session) {
      const rawMsg = (signInErr?.message || '').toLowerCase();
      if (rawMsg.includes('email not confirmed')) {
        throw new HttpError(403, 'This email address has not been confirmed yet. Contact the School Administrator.');
      }
      if (
        (typeof signInErr?.status === 'number' && signInErr.status >= 500) ||
        rawMsg.includes('invalid api key') ||
        rawMsg.includes('fetch failed')
      ) {
        throw new HttpError(503, 'Authentication service is temporarily unavailable. Please check Supabase configuration and try again.');
      }
      throw new HttpError(401, 'Invalid login credentials.');
    }

    const user = mapProfileToAuthUser(profile);
    await this.recordAudit({
      actorUserId: user.id,
      actorName: user.full_name,
      actorRole: user.role,
      action: 'LOGIN',
      entityType: 'user',
      entityId: user.id,
      details: 'Portal sign-in',
    });

    return { token: sessionRes.session.access_token, user };
  }

  async registerTeacherRequest(payload: {
    full_name?: string;
    email?: string;
    phone?: string;
    password?: string;
  }): Promise<{ message: string }> {
    const cleanName = typeof payload.full_name === 'string' ? payload.full_name.trim() : '';
    const cleanEmail = normalizeEmail(payload.email);
    const cleanPhone = typeof payload.phone === 'string' ? payload.phone.trim() : '';
    const rawPassword = typeof payload.password === 'string' ? payload.password : '';

    if (cleanName.length < 3 || !isValidEmailAddress(cleanEmail) || cleanPhone.length < 7 || rawPassword.length < 8) {
      throw new HttpError(
        400,
        'Please enter your full name, valid email address, phone number, and a password of at least 8 characters.'
      );
    }

    const admin = getSupabaseAdmin();
    const { data: existing } = await admin
      .from('profiles')
      .select('id')
      .ilike('email', escapePostgrestLike(cleanEmail))
      .maybeSingle();
    if (existing) {
      throw new HttpError(409, 'An account with this email address already exists.');
    }

    const { data: createdAuth, error: authErr } = await admin.auth.admin.createUser({
      email: cleanEmail,
      password: rawPassword,
      email_confirm: true,
      user_metadata: { full_name: cleanName, role: 'teacher' },
    });
    if (authErr || !createdAuth.user) {
      throw new HttpError(409, authErr?.message || 'Unable to register account.');
    }

    const userId = createdAuth.user.id;
    const { error: profErr } = await admin.from('profiles').insert({
      id: userId,
      email: cleanEmail,
      full_name: cleanName,
      phone: cleanPhone,
      role: 'teacher',
      status: 'pending',
      must_change_password: false,
    });
    if (profErr) {
      await admin.auth.admin.deleteUser(userId);
      throw new HttpError(500, profErr.message);
    }

    await admin.from('notifications').insert({
      id: crypto.randomUUID(),
      target_role: 'admin',
      title: 'Pending Teacher Registration',
      message: `${cleanName} (${cleanEmail}) requested a teacher portal account.`,
    });

    await this.recordAudit({
      actorUserId: userId,
      actorName: cleanName,
      actorRole: 'teacher',
      action: 'TEACHER_REQUEST_ACCOUNT',
      entityType: 'user',
      entityId: userId,
      details: 'Teacher account pending administrator approval',
    });

    return {
      message: 'Teacher account request submitted. You can sign in once the School Administrator approves your account.',
    };
  }

  async verifyRequestToken(token: string): Promise<VerifiedSession | null> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data.user) return null;

    const { data: profile, error: profErr } = await admin
      .from('profiles')
      .select('id, email, reg_number, full_name, phone, role, status, must_change_password')
      .eq('id', data.user.id)
      .maybeSingle();

    if (profErr) {
      throw new HttpError(503, 'Unable to verify account profile permissions.');
    }
    if (!profile || profile.status !== 'active') return null;
    return { user: mapProfileToAuthUser(profile) };
  }

  async logout(token: string): Promise<void> {
    try {
      const admin = getSupabaseAdmin();
      await admin.auth.admin.signOut(token);
    } catch {
      // Client drops token from React memory on sign-out
    }
  }

  async getCurrentUserExtras(user: AuthUser): Promise<Record<string, unknown>> {
    const admin = getSupabaseAdmin();
    if (user.role === 'student') {
      const { data: profile } = await admin.from('student_profiles').select('*').eq('user_id', user.id).maybeSingle();
      if (profile) {
        const resolvedPhoto = await this.resolveStudentPhotoUrl(profile.photo_url);
        const { data: enrollments } = await admin
          .from('student_enrollments')
          .select('*, academic_sessions(name, start_date, is_current), classes(name), departments(name)')
          .eq('student_id', profile.id);
        const sorted = (enrollments || []).sort((a, b) => {
          const sa = (Array.isArray(a.academic_sessions) ? a.academic_sessions[0] : a.academic_sessions) as {
            start_date?: string;
            is_current?: boolean;
            name?: string;
          } | null;
          const sb = (Array.isArray(b.academic_sessions) ? b.academic_sessions[0] : b.academic_sessions) as {
            start_date?: string;
            is_current?: boolean;
            name?: string;
          } | null;
          const curDiff = Number(Boolean(sb?.is_current)) - Number(Boolean(sa?.is_current));
          if (curDiff !== 0) return curDiff;
          return String(sb?.start_date || sb?.name || '').localeCompare(String(sa?.start_date || sa?.name || ''));
        });
        const first = sorted[0];
        const currentEnrollment = first
          ? {
              ...first,
              session_name: ((Array.isArray(first.academic_sessions) ? first.academic_sessions[0] : first.academic_sessions) as { name?: string } | null)?.name || '',
              class_name: ((Array.isArray(first.classes) ? first.classes[0] : first.classes) as { name?: string } | null)?.name || '',
              department_name: ((Array.isArray(first.departments) ? first.departments[0] : first.departments) as { name?: string } | null)?.name || null,
            }
          : null;
        return {
          studentProfile: { ...profile, photo_url: resolvedPhoto },
          currentEnrollment,
        };
      }
    } else if (user.role === 'teacher') {
      const { data } = await admin
        .from('teacher_assignments')
        .select('*, classes(name, sort_order), subjects(name, code), departments(name)')
        .eq('teacher_user_id', user.id);
      const assignments = (data || [])
        .map((ta) => {
          const cls = (Array.isArray(ta.classes) ? ta.classes[0] : ta.classes) as { name?: string; sort_order?: number } | null;
          const sub = (Array.isArray(ta.subjects) ? ta.subjects[0] : ta.subjects) as { name?: string; code?: string } | null;
          const dept = (Array.isArray(ta.departments) ? ta.departments[0] : ta.departments) as { name?: string } | null;
          return {
            ...ta,
            is_class_teacher: b2n(ta.is_class_teacher),
            class_name: cls?.name || '',
            subject_name: sub?.name || null,
            subject_code: sub?.code || null,
            department_name: dept?.name || null,
            _sort: cls?.sort_order ?? 99,
          };
        })
        .sort((a, b) => a._sort - b._sort);
      return { assignments };
    } else if (user.role === 'parent') {
      const { data: links } = await admin
        .from('parent_links')
        .select('id, relationship, student_profiles(id, reg_number, full_name)')
        .eq('parent_user_id', user.id);
      const linkedStudents = (links || []).map((pl) => {
        const sp = (Array.isArray(pl.student_profiles) ? pl.student_profiles[0] : pl.student_profiles) as {
          id?: string;
          reg_number?: string;
          full_name?: string;
        } | null;
        return {
          link_id: pl.id,
          relationship: pl.relationship,
          student_id: sp?.id || '',
          reg_number: sp?.reg_number || '',
          full_name: sp?.full_name || '',
        };
      });
      return { linkedStudents };
    }
    return {};
  }

  async changePassword(user: AuthUser, currentPassword: string, newPassword: string): Promise<void> {
    if (!currentPassword || !newPassword || newPassword.length < 8) {
      throw new HttpError(400, 'Current password and new password (minimum 8 characters) are required.');
    }

    const admin = getSupabaseAdmin();
    const { data: authUserRes } = await admin.auth.admin.getUserById(user.id);
    const authEmail = authUserRes.user?.email || user.email || (user.reg_number ? toSyntheticStudentEmail(user.reg_number) : '');
    if (!authEmail) {
      throw new HttpError(400, 'Unable to verify user credentials.');
    }

    const authClient = createSupabaseAuthClient();
    const { error: checkErr } = await authClient.auth.signInWithPassword({
      email: authEmail,
      password: currentPassword,
    });
    if (checkErr) {
      throw new HttpError(401, 'Current password is incorrect.');
    }

    const { error: updAuthErr } = await admin.auth.admin.updateUserById(user.id, { password: newPassword });
    if (updAuthErr) {
      throw new HttpError(500, updAuthErr.message);
    }

    await admin
      .from('profiles')
      .update({ must_change_password: false, updated_at: new Date().toISOString() })
      .eq('id', user.id);

    await this.recordAudit({
      actorUserId: user.id,
      actorName: user.full_name,
      actorRole: user.role,
      action: 'CHANGE_PASSWORD',
      entityType: 'user',
      entityId: user.id,
      details: 'User updated account password',
    });
  }

  async initUploadImage(
    actor: AuthUser,
    payload: { mime_type?: unknown; size_bytes?: unknown; scope?: unknown }
  ): Promise<
    | { mode: 'direct' }
    | {
        mode: 'signed';
        signedUrl: string;
        token: string;
        path: string;
        bucket: string;
        filename: string;
        scope: 'public' | 'student';
      }
  > {
    const isPrivate = payload.scope === 'student';
    if (!isPrivate && !['super_admin', 'admin', 'principal'].includes(actor.role)) {
      throw new HttpError(403, 'Only administrators or the principal can upload public school media.');
    }

    const normalizedMime = normalizeDeclaredImageMime(payload.mime_type);
    if (!normalizedMime) {
      throw new HttpError(400, 'Invalid image format. Upload a JPEG, PNG, or WebP image.');
    }

    const sizeBytes = Number(payload.size_bytes);
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_IMAGE_BYTES) {
      throw new HttpError(400, 'Image file size must be greater than 0 bytes and at most 4MB.');
    }

    await ensureSupabaseStorageBuckets();
    const admin = getSupabaseAdmin();
    const filename = `${crypto.randomUUID()}.${normalizedMime.ext}`;
    const bucket = isPrivate ? PRIVATE_STUDENT_BUCKET : PUBLIC_MEDIA_BUCKET;

    const { data, error } = await admin.storage.from(bucket).createSignedUploadUrl(filename);
    if (error || !data?.signedUrl || !data?.token) {
      throw new HttpError(500, `Unable to initialize upload: ${error?.message || 'signed URL missing'}`);
    }

    return {
      mode: 'signed',
      signedUrl: data.signedUrl,
      token: data.token,
      path: data.path,
      bucket,
      filename,
      scope: isPrivate ? 'student' : 'public',
    };
  }

  async completeUploadImage(
    actor: AuthUser,
    payload: { filename?: unknown; scope?: unknown; expected_mime?: unknown }
  ): Promise<{ url: string; filename: string }> {
    const filename = typeof payload.filename === 'string' ? payload.filename.trim() : '';
    if (!/^[a-f0-9-]+\.(jpg|png|webp)$/i.test(filename)) {
      throw new HttpError(400, 'Invalid uploaded filename.');
    }

    const isPrivate = payload.scope === 'student';
    if (!isPrivate && !['super_admin', 'admin', 'principal'].includes(actor.role)) {
      throw new HttpError(403, 'Only administrators or the principal can upload public school media.');
    }

    const bucket = isPrivate ? PRIVATE_STUDENT_BUCKET : PUBLIC_MEDIA_BUCKET;
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.storage.from(bucket).download(filename);
    if (error || !data) {
      throw new HttpError(400, 'Uploaded image could not be found in storage.');
    }

    const buffer = Buffer.from(await data.arrayBuffer());
    const expectedHint =
      typeof payload.expected_mime === 'string'
        ? payload.expected_mime
        : filename.split('.').pop() || undefined;
    const verified = validateImageBuffer(buffer, expectedHint);
    if (!verified) {
      // Remove invalid or oversized object immediately so unverified bytes never persist
      await admin.storage.from(bucket).remove([filename]).catch(() => undefined);
      throw new HttpError(
        400,
        'Uploaded file failed image integrity verification. Upload a valid JPEG, PNG, or WebP image under 4MB.'
      );
    }

    const url = isPrivate
      ? `/api/portal/student-photo/${filename}`
      : admin.storage.from(PUBLIC_MEDIA_BUCKET).getPublicUrl(filename).data.publicUrl;

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPLOAD_IMAGE',
      entityType: isPrivate ? 'student_photo' : 'public_media',
      entityId: filename,
      details: `Uploaded ${verified.ext.toUpperCase()} image via signed storage (${Math.round(buffer.length / 1024)} KB)`,
    });

    return { url, filename };
  }

  async uploadImage(actor: AuthUser, payload: { data_url?: unknown; scope?: unknown }): Promise<{ url: string; filename: string }> {
    const parsed = validateImagePayload(payload.data_url, MAX_DIRECT_JSON_IMAGE_BYTES);
    if (!parsed) {
      throw new HttpError(
        400,
        'Invalid image file or direct payload exceeds 3MB limit. Use a valid JPEG, PNG, or WebP image.'
      );
    }

    const isPrivate = payload.scope === 'student';
    if (!isPrivate && !['super_admin', 'admin', 'principal'].includes(actor.role)) {
      throw new HttpError(403, 'Only administrators or the principal can upload public school media.');
    }

    await ensureSupabaseStorageBuckets();
    const admin = getSupabaseAdmin();
    const filename = `${crypto.randomUUID()}.${parsed.ext}`;
    const bucket = isPrivate ? PRIVATE_STUDENT_BUCKET : PUBLIC_MEDIA_BUCKET;

    const { error } = await admin.storage.from(bucket).upload(filename, parsed.buffer, {
      contentType: parsed.mimeType,
      upsert: false,
    });
    if (error) {
      throw new HttpError(500, `Storage upload failed: ${error.message}`);
    }

    const url = isPrivate
      ? `/api/portal/student-photo/${filename}`
      : admin.storage.from(PUBLIC_MEDIA_BUCKET).getPublicUrl(filename).data.publicUrl;

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPLOAD_IMAGE',
      entityType: isPrivate ? 'student_photo' : 'public_media',
      entityId: filename,
      details: `Uploaded ${parsed.ext.toUpperCase()} image to Supabase Storage (${Math.round(parsed.buffer.length / 1024)} KB)`,
    });

    return { url, filename };
  }

  private async assertCanReadStudentPhoto(actor: AuthUser, filename: string): Promise<void> {
    if (!/^[a-f0-9-]+\.(jpg|png|webp)$/i.test(filename)) {
      throw new HttpError(400, 'Invalid filename.');
    }

    const admin = getSupabaseAdmin();
    const expectedUrl = `/api/portal/student-photo/${filename}`;
    if (actor.role === 'student') {
      const { data: own } = await admin
        .from('student_profiles')
        .select('id')
        .eq('user_id', actor.id)
        .eq('photo_url', expectedUrl)
        .maybeSingle();
      if (!own) {
        throw new HttpError(403, 'Access denied.');
      }
    } else if (actor.role === 'parent') {
      const { data: linked } = await admin
        .from('parent_links')
        .select('id, student_profiles!inner(photo_url)')
        .eq('parent_user_id', actor.id)
        .eq('student_profiles.photo_url', expectedUrl)
        .limit(1)
        .maybeSingle();
      if (!linked) {
        throw new HttpError(403, 'Access denied.');
      }
    } else if (actor.role === 'teacher') {
      const { data: taRows } = await admin
        .from('teacher_assignments')
        .select('class_id')
        .eq('teacher_user_id', actor.id);
      const classIds = Array.from(new Set((taRows || []).map((r) => String(r.class_id))));
      if (classIds.length === 0) {
        throw new HttpError(403, 'Access denied.');
      }
      const { data: enrolledStudent } = await admin
        .from('student_enrollments')
        .select('id, student_profiles!inner(photo_url)')
        .in('class_id', classIds)
        .eq('student_profiles.photo_url', expectedUrl)
        .limit(1)
        .maybeSingle();
      if (!enrolledStudent) {
        throw new HttpError(403, 'Access denied.');
      }
    } else if (!['super_admin', 'admin', 'principal'].includes(actor.role)) {
      throw new HttpError(403, 'Access denied.');
    }
  }

  async getStudentPhotoSignedUrl(actor: AuthUser, filename: string): Promise<{ url: string; expiresIn: number }> {
    await this.assertCanReadStudentPhoto(actor, filename);
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.storage.from(PRIVATE_STUDENT_BUCKET).createSignedUrl(filename, 3600);
    if (error || !data?.signedUrl) {
      throw new HttpError(404, 'Photo not found.');
    }
    return { url: data.signedUrl, expiresIn: 3600 };
  }

  async getStudentPhoto(actor: AuthUser, filename: string): Promise<{ buffer: Buffer; contentType: string }> {
    await this.assertCanReadStudentPhoto(actor, filename);
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.storage.from(PRIVATE_STUDENT_BUCKET).download(filename);
    if (error || !data) {
      throw new HttpError(404, 'Photo not found.');
    }
    const arrayBuffer = await data.arrayBuffer();
    return { buffer: Buffer.from(arrayBuffer), contentType: mimeTypeFromFilename(filename) };
  }

  async getNotifications(actor: AuthUser): Promise<Array<Record<string, unknown>>> {
    const admin = getSupabaseAdmin();
    const roleAlias = actor.role === 'super_admin' ? 'admin' : actor.role;
    const { data, error } = await admin
      .from('notifications')
      .select('id, title, message, is_read, created_at')
      .or(`user_id.eq.${actor.id},target_role.eq.${actor.role},target_role.eq.${roleAlias}`)
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) throw new HttpError(500, error.message);
    return (data || []).map((n) => ({ ...n, is_read: b2n(n.is_read) }));
  }

  async markNotificationsRead(actor: AuthUser): Promise<void> {
    const admin = getSupabaseAdmin();
    const roleAlias = actor.role === 'super_admin' ? 'admin' : actor.role;
    const { error } = await admin
      .from('notifications')
      .update({ is_read: true })
      .or(`user_id.eq.${actor.id},target_role.eq.${actor.role},target_role.eq.${roleAlias}`);
    if (error) throw new HttpError(500, error.message);
  }

  async getAcademicsMeta(): Promise<Record<string, unknown>> {
    const admin = getSupabaseAdmin();
    const [sessionsRes, termsRes, classesRes, deptsRes, subsRes, csRes, scalesRes, content] = await Promise.all([
      admin.from('academic_sessions').select('*'),
      admin.from('academic_terms').select('*'),
      admin.from('classes').select('*').order('sort_order', { ascending: true }),
      admin.from('departments').select('*').order('name', { ascending: true }),
      admin.from('subjects').select('*').order('name', { ascending: true }),
      admin.from('class_subjects').select('*'),
      admin.from('grading_scales').select('*').order('sort_order', { ascending: true }),
      this.getWebsiteContentMap(),
    ]);

    const sessions = sortSessionsDesc(
      (sessionsRes.data || []).map((s) => ({
        ...s,
        is_current: b2n(s.is_current),
        is_active: b2n(s.is_active),
        is_closed: b2n(s.is_closed),
      }))
    );

    const terms = sortTermsCanonical(
      (termsRes.data || []).map((t) => ({
        ...t,
        is_current: b2n(t.is_current),
        is_closed: b2n(t.is_closed),
      }))
    );

    return {
      sessions,
      terms,
      classes: (classesRes.data || []).map((c) => ({
        ...c,
        accepts_admission: b2n(c.accepts_admission),
        is_active: b2n(c.is_active),
      })),
      departments: (deptsRes.data || []).map((d) => ({ ...d, is_active: b2n(d.is_active) })),
      subjects: (subsRes.data || []).map((s) => ({ ...s, is_active: b2n(s.is_active) })),
      classSubjects: csRes.data || [],
      gradingScales: scalesRes.data || [],
      academicSettings: content.academic_settings || {},
    };
  }

  async getAdminOverview(): Promise<Record<string, unknown>> {
    const admin = getSupabaseAdmin();
    const [
      studentsRes,
      teachersRes,
      pendingTeachersRes,
      classesRes,
      subjectsRes,
      submittedRes,
      approvedRes,
      publishedRes,
      currSessRes,
      currTermRes,
      annRes,
      logsRes,
      enqRes,
    ] = await Promise.all([
      admin.from('student_profiles').select('id', { count: 'exact', head: true }),
      admin.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'teacher').eq('status', 'active'),
      admin.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'teacher').eq('status', 'pending'),
      admin.from('classes').select('id', { count: 'exact', head: true }).eq('is_active', true),
      admin.from('subjects').select('id', { count: 'exact', head: true }).eq('is_active', true),
      admin.from('student_results').select('id', { count: 'exact', head: true }).eq('status', 'submitted'),
      admin.from('student_results').select('id', { count: 'exact', head: true }).eq('status', 'approved'),
      admin.from('student_results').select('id', { count: 'exact', head: true }).eq('status', 'published'),
      admin.from('academic_sessions').select('*').eq('is_current', true).limit(1).maybeSingle(),
      admin.from('academic_terms').select('*').eq('is_current', true).limit(1).maybeSingle(),
      admin.from('announcements').select('id, title, category, status, publish_date').order('created_at', { ascending: false }).limit(5),
      admin.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(8),
      admin.from('admission_enquiries').select('id', { count: 'exact', head: true }).eq('status', 'new'),
    ]);

    return {
      metrics: {
        totalStudents: studentsRes.count || 0,
        totalTeachers: teachersRes.count || 0,
        pendingTeachers: pendingTeachersRes.count || 0,
        activeClasses: classesRes.count || 0,
        activeSubjects: subjectsRes.count || 0,
        pendingSubmissions: submittedRes.count || 0,
        approvedResults: approvedRes.count || 0,
        publishedResults: publishedRes.count || 0,
        newEnquiries: enqRes.count || 0,
      },
      currentSession: currSessRes.data || null,
      currentTerm: currTermRes.data || null,
      recentAnnouncements: annRes.data || [],
      recentLogs: logsRes.data || [],
    };
  }

  async listUsers(filter: { role: string; status: string; q: string }): Promise<Array<Record<string, unknown>>> {
    const admin = getSupabaseAdmin();
    let query = admin
      .from('profiles')
      .select('id, email, reg_number, full_name, phone, role, status, created_at')
      .order('created_at', { ascending: false })
      .limit(200);

    if (filter.role) query = query.eq('role', filter.role);
    if (filter.status) query = query.eq('status', filter.status);
    if (filter.q) {
      const safeQ = filter.q.replace(/[%_,()]/g, '');
      if (safeQ) {
        query = query.or(`full_name.ilike.%${safeQ}%,email.ilike.%${safeQ}%,reg_number.ilike.%${safeQ}%`);
      }
    }
    const { data, error } = await query;
    if (error) throw new HttpError(500, error.message);
    return data || [];
  }

  async createStaffUser(
    actor: AuthUser,
    payload: { full_name?: string; email?: string; phone?: string; role?: string; password?: string }
  ): Promise<{ id: string }> {
    const cleanName = typeof payload.full_name === 'string' ? payload.full_name.trim() : '';
    const cleanEmail = normalizeEmail(payload.email);
    const cleanPhone = typeof payload.phone === 'string' ? payload.phone.trim() : '';
    const allowedRoles = ['admin', 'principal', 'teacher', 'parent'];

    if (
      cleanName.length < 3 ||
      !isValidEmailAddress(cleanEmail) ||
      !payload.role ||
      !allowedRoles.includes(payload.role) ||
      typeof payload.password !== 'string' ||
      payload.password.length < 8
    ) {
      throw new HttpError(400, 'Valid name, email address, role, and password (min 8 chars) are required.');
    }

    const admin = getSupabaseAdmin();
    const { data: existing } = await admin
      .from('profiles')
      .select('id')
      .ilike('email', escapePostgrestLike(cleanEmail))
      .maybeSingle();
    if (existing) {
      throw new HttpError(409, 'Email already registered.');
    }

    const { data: authRes, error: authErr } = await admin.auth.admin.createUser({
      email: cleanEmail,
      password: payload.password,
      email_confirm: true,
      user_metadata: { full_name: cleanName, role: payload.role },
    });
    if (authErr || !authRes.user) {
      throw new HttpError(409, authErr?.message || 'Unable to create staff account.');
    }

    const id = authRes.user.id;
    const { error: profErr } = await admin.from('profiles').insert({
      id,
      email: cleanEmail,
      full_name: cleanName,
      phone: cleanPhone || null,
      role: payload.role,
      status: 'active',
      must_change_password: false,
    });
    if (profErr) {
      await admin.auth.admin.deleteUser(id);
      throw new HttpError(500, profErr.message);
    }

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'CREATE_STAFF_USER',
      entityType: 'user',
      entityId: id,
      details: `Created ${payload.role}: ${cleanName}`,
    });

    return { id };
  }

  async updateUserStatus(actor: AuthUser, targetId: string, status: string): Promise<void> {
    if (!['active', 'pending', 'suspended'].includes(status)) {
      throw new HttpError(400, 'Invalid status.');
    }
    const admin = getSupabaseAdmin();
    const { data: target } = await admin.from('profiles').select('id, full_name, role').eq('id', targetId).maybeSingle();
    if (!target) {
      throw new HttpError(404, 'User not found.');
    }
    if (target.role === 'super_admin' && actor.role !== 'super_admin') {
      throw new HttpError(403, 'Only a Super Administrator can modify another Super Administrator account.');
    }
    if (target.role === 'admin' && target.id !== actor.id && actor.role !== 'super_admin') {
      throw new HttpError(403, 'Only a Super Administrator can modify peer Administrator accounts.');
    }
    if (target.id === actor.id && status !== 'active') {
      throw new HttpError(400, 'You cannot suspend your own active administrator account.');
    }

    const { error: updErr } = await admin
      .from('profiles')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', target.id);
    if (updErr) throw new HttpError(500, updErr.message);

    if (status === 'active' && target.role === 'teacher') {
      await admin.from('notifications').insert({
        id: crypto.randomUUID(),
        user_id: target.id,
        title: 'Teacher Account Approved',
        message: 'Your Al-Ameen Comprehensive High School teacher portal account has been approved.',
      });
    }

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_USER_STATUS',
      entityType: 'user',
      entityId: String(target.id),
      details: `${target.full_name} set to ${status}`,
    });
  }

  async updateUserRole(actor: AuthUser, targetId: string, role: string): Promise<void> {
    if (!['admin', 'principal', 'teacher', 'parent'].includes(role)) {
      throw new HttpError(400, 'Role must be admin, principal, teacher, or parent.');
    }
    const admin = getSupabaseAdmin();
    const { data: target } = await admin.from('profiles').select('id, full_name, role').eq('id', targetId).maybeSingle();
    if (!target) {
      throw new HttpError(404, 'User not found.');
    }
    if (target.id === actor.id) {
      throw new HttpError(400, 'You cannot change your own active account role.');
    }
    if (target.role === 'super_admin' && actor.role !== 'super_admin') {
      throw new HttpError(403, 'Only a Super Administrator can change a Super Administrator role.');
    }
    if ((role === 'admin' || target.role === 'admin') && actor.role !== 'super_admin') {
      throw new HttpError(403, 'Only a Super Administrator may grant or revoke Administrator roles.');
    }
    if (target.role === 'student') {
      throw new HttpError(400, 'Student accounts cannot be reassigned to staff/parent roles.');
    }

    const { error: updErr } = await admin
      .from('profiles')
      .update({ role, updated_at: new Date().toISOString() })
      .eq('id', target.id);
    if (updErr) throw new HttpError(500, updErr.message);

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_USER_ROLE',
      entityType: 'user',
      entityId: String(target.id),
      details: `${target.full_name} role changed from ${target.role} to ${role}`,
    });
  }

  async listParentLinks(): Promise<Array<Record<string, unknown>>> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('parent_links')
      .select('id, parent_user_id, student_id, relationship, profiles!inner(full_name, email, phone), student_profiles!inner(full_name, reg_number)');
    if (error) throw new HttpError(500, error.message);

    return (data || [])
      .map((pl) => {
        const p = (Array.isArray(pl.profiles) ? pl.profiles[0] : pl.profiles) as {
          full_name?: string;
          email?: string;
          phone?: string;
        } | null;
        const sp = (Array.isArray(pl.student_profiles) ? pl.student_profiles[0] : pl.student_profiles) as {
          full_name?: string;
          reg_number?: string;
        } | null;
        return {
          id: pl.id,
          parent_user_id: pl.parent_user_id,
          student_id: pl.student_id,
          relationship: pl.relationship,
          parent_name: p?.full_name || '',
          parent_email: p?.email || '',
          parent_phone: p?.phone || '',
          student_name: sp?.full_name || '',
          student_reg_number: sp?.reg_number || '',
        };
      })
      .sort((a, b) => String(a.parent_name).localeCompare(String(b.parent_name)));
  }

  async createParentLink(
    actor: AuthUser,
    payload: { parent_user_id?: string; student_id?: string; relationship?: string }
  ): Promise<{ id: string }> {
    const parentUserId = typeof payload.parent_user_id === 'string' ? payload.parent_user_id.trim() : '';
    const studentId = typeof payload.student_id === 'string' ? payload.student_id.trim() : '';
    const relationship = typeof payload.relationship === 'string' && payload.relationship.trim()
      ? payload.relationship.trim().slice(0, 40)
      : 'Guardian';

    if (!parentUserId || !studentId) {
      throw new HttpError(400, 'Parent user and student are required.');
    }

    const admin = getSupabaseAdmin();
    const [{ data: parentUser }, { data: student }, { data: dup }] = await Promise.all([
      admin.from('profiles').select('id, full_name, role').eq('id', parentUserId).maybeSingle(),
      admin.from('student_profiles').select('id, full_name, reg_number').eq('id', studentId).maybeSingle(),
      admin.from('parent_links').select('id').eq('parent_user_id', parentUserId).eq('student_id', studentId).maybeSingle(),
    ]);

    if (!parentUser || parentUser.role !== 'parent') {
      throw new HttpError(400, 'Selected user must have the Parent / Guardian role.');
    }
    if (!student) {
      throw new HttpError(404, 'Student not found.');
    }
    if (dup) {
      throw new HttpError(409, 'This parent/guardian is already linked to that student.');
    }

    const id = crypto.randomUUID();
    const { error } = await admin.from('parent_links').insert({
      id,
      parent_user_id: parentUserId,
      student_id: studentId,
      relationship,
    });
    if (error) throw new HttpError(500, error.message);

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'CREATE_PARENT_LINK',
      entityType: 'parent_link',
      entityId: id,
      details: `Linked parent ${parentUser.full_name} to ${student.full_name} (${student.reg_number})`,
    });
    return { id };
  }

  async deleteParentLink(actor: AuthUser, id: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('parent_links').delete().eq('id', id);
    if (error) throw new HttpError(500, error.message);

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'DELETE_PARENT_LINK',
      entityType: 'parent_link',
      entityId: id,
    });
  }

  async listTeacherAssignments(actor: AuthUser): Promise<Array<Record<string, unknown>>> {
    const admin = getSupabaseAdmin();
    let query = admin
      .from('teacher_assignments')
      .select('*, profiles(full_name, email), classes(name, sort_order), subjects(name, code), departments(name)');

    if (actor.role === 'teacher') {
      query = query.eq('teacher_user_id', actor.id);
    }

    const { data, error } = await query;
    if (error) throw new HttpError(500, error.message);

    return (data || [])
      .map((ta) => {
        const prof = (Array.isArray(ta.profiles) ? ta.profiles[0] : ta.profiles) as { full_name?: string; email?: string } | null;
        const cls = (Array.isArray(ta.classes) ? ta.classes[0] : ta.classes) as { name?: string; sort_order?: number } | null;
        const sub = (Array.isArray(ta.subjects) ? ta.subjects[0] : ta.subjects) as { name?: string; code?: string } | null;
        const dept = (Array.isArray(ta.departments) ? ta.departments[0] : ta.departments) as { name?: string } | null;
        return {
          ...ta,
          is_class_teacher: b2n(ta.is_class_teacher),
          teacher_name: prof?.full_name || '',
          teacher_email: prof?.email || '',
          class_name: cls?.name || '',
          subject_name: sub?.name || null,
          subject_code: sub?.code || null,
          department_name: dept?.name || null,
          _sort: cls?.sort_order ?? 99,
        };
      })
      .sort((a, b) =>
        actor.role === 'teacher'
          ? a._sort - b._sort
          : a.teacher_name.localeCompare(b.teacher_name) || a._sort - b._sort
      );
  }

  async createTeacherAssignment(
    actor: AuthUser,
    payload: {
      teacher_user_id?: string;
      class_id?: string;
      subject_id?: string | null;
      department_id?: string | null;
      is_class_teacher?: boolean;
    }
  ): Promise<{ id: string }> {
    if (!payload.teacher_user_id || !payload.class_id) {
      throw new HttpError(400, 'Teacher and class are required.');
    }
    const admin = getSupabaseAdmin();
    const id = crypto.randomUUID();
    const { error } = await admin.from('teacher_assignments').insert({
      id,
      teacher_user_id: payload.teacher_user_id,
      class_id: payload.class_id,
      subject_id: payload.subject_id || null,
      department_id: payload.department_id || null,
      is_class_teacher: Boolean(payload.is_class_teacher),
    });
    if (error) throw new HttpError(500, error.message);

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'ASSIGN_TEACHER',
      entityType: 'teacher_assignment',
      entityId: id,
      details: `Assigned class ${payload.class_id}${payload.subject_id ? ` / subject ${payload.subject_id}` : ''}`,
    });

    return { id };
  }

  async deleteTeacherAssignment(actor: AuthUser, id: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('teacher_assignments').delete().eq('id', id);
    if (error) throw new HttpError(500, error.message);

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'REMOVE_TEACHER_ASSIGNMENT',
      entityType: 'teacher_assignment',
      entityId: id,
    });
  }

  async createSession(
    actor: AuthUser,
    payload: { name?: string; start_date?: string | null; end_date?: string | null; set_current?: boolean }
  ): Promise<{ id: string }> {
    const cleanName = typeof payload.name === 'string' ? payload.name.trim() : '';
    if (!cleanName) {
      throw new HttpError(400, 'Session name is required (e.g. 2026/2027).');
    }
    const startDate = payload.start_date && String(payload.start_date).trim() ? String(payload.start_date).trim() : null;
    const endDate = payload.end_date && String(payload.end_date).trim() ? String(payload.end_date).trim() : null;
    if ((startDate && !isValidIsoDate(startDate)) || (endDate && !isValidIsoDate(endDate))) {
      throw new HttpError(400, 'Session dates must follow YYYY-MM-DD format when provided.');
    }
    if (startDate && endDate && endDate < startDate) {
      throw new HttpError(400, 'Session end date cannot precede start date.');
    }

    const admin = getSupabaseAdmin();
    const { data: dup } = await admin.from('academic_sessions').select('id').ilike('name', cleanName).maybeSingle();
    if (dup) {
      throw new HttpError(409, 'An academic session with that name already exists.');
    }

    if (payload.set_current) {
      const { error: resetSessErr } = await admin.from('academic_sessions').update({ is_current: false }).neq('id', '');
      if (resetSessErr) throw new HttpError(500, resetSessErr.message);
      const { error: resetTermErr } = await admin.from('academic_terms').update({ is_current: false }).neq('id', '');
      if (resetTermErr) throw new HttpError(500, resetTermErr.message);
    }

    const sessId = crypto.randomUUID();
    const { error: sessErr } = await admin.from('academic_sessions').insert({
      id: sessId,
      name: cleanName,
      start_date: startDate,
      end_date: endDate,
      is_current: Boolean(payload.set_current),
      is_active: true,
      is_closed: false,
    });
    if (sessErr) throw new HttpError(500, sessErr.message);

    const terms = ['First Term', 'Second Term', 'Third Term'].map((tn) => ({
      id: crypto.randomUUID(),
      session_id: sessId,
      name: tn,
      start_date: null,
      end_date: null,
      is_current: false,
      is_closed: false,
    }));
    const { error: termErr } = await admin.from('academic_terms').insert(terms);
    if (termErr) throw new HttpError(500, termErr.message);

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'CREATE_SESSION',
      entityType: 'academic_session',
      entityId: sessId,
      details: cleanName,
    });

    return { id: sessId };
  }

  async updateSession(
    actor: AuthUser,
    id: string,
    payload: { is_current?: boolean; is_active?: boolean; is_closed?: boolean }
  ): Promise<void> {
    const admin = getSupabaseAdmin();
    if (payload.is_current === true) {
      const { error: e1 } = await admin.from('academic_sessions').update({ is_current: false }).neq('id', '');
      if (e1) throw new HttpError(500, e1.message);
      const { error: e2 } = await admin.from('academic_sessions').update({ is_current: true, is_active: true }).eq('id', id);
      if (e2) throw new HttpError(500, e2.message);
    }
    const patch: Record<string, unknown> = {};
    if (typeof payload.is_active === 'boolean') patch.is_active = payload.is_active;
    if (typeof payload.is_closed === 'boolean') patch.is_closed = payload.is_closed;
    if (Object.keys(patch).length > 0) {
      const { error } = await admin.from('academic_sessions').update(patch).eq('id', id);
      if (error) throw new HttpError(500, error.message);
    }

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_SESSION',
      entityType: 'academic_session',
      entityId: id,
    });
  }

  async updateTerm(
    actor: AuthUser,
    id: string,
    payload: { start_date?: string | null; end_date?: string | null; is_current?: boolean; is_closed?: boolean }
  ): Promise<void> {
    const admin = getSupabaseAdmin();
    const { data: term } = await admin.from('academic_terms').select('*').eq('id', id).maybeSingle();
    if (!term) {
      throw new HttpError(404, 'Term not found.');
    }

    const nextStart =
      payload.start_date === undefined
        ? (term.start_date as string | null)
        : payload.start_date && String(payload.start_date).trim()
        ? String(payload.start_date).trim()
        : null;
    const nextEnd =
      payload.end_date === undefined
        ? (term.end_date as string | null)
        : payload.end_date && String(payload.end_date).trim()
        ? String(payload.end_date).trim()
        : null;

    if ((nextStart && !isValidIsoDate(nextStart)) || (nextEnd && !isValidIsoDate(nextEnd))) {
      throw new HttpError(400, 'Term dates must follow YYYY-MM-DD format.');
    }
    if (nextStart && nextEnd && nextEnd < nextStart) {
      throw new HttpError(400, 'Term end date cannot precede start date.');
    }

    if (payload.is_current === true) {
      const { error: e1 } = await admin.from('academic_terms').update({ is_current: false }).neq('id', '');
      if (e1) throw new HttpError(500, e1.message);
      const { error: e2 } = await admin.from('academic_terms').update({ is_current: true }).eq('id', term.id);
      if (e2) throw new HttpError(500, e2.message);
      const { error: e3 } = await admin.from('academic_sessions').update({ is_current: false }).neq('id', '');
      if (e3) throw new HttpError(500, e3.message);
      const { error: e4 } = await admin.from('academic_sessions').update({ is_current: true, is_active: true }).eq('id', term.session_id);
      if (e4) throw new HttpError(500, e4.message);
    } else if (payload.is_current === false) {
      const { error: e5 } = await admin.from('academic_terms').update({ is_current: false }).eq('id', term.id);
      if (e5) throw new HttpError(500, e5.message);
    }

    const patch: Record<string, unknown> = {};
    if (payload.start_date !== undefined) patch.start_date = nextStart;
    if (payload.end_date !== undefined) patch.end_date = nextEnd;
    if (typeof payload.is_closed === 'boolean') patch.is_closed = payload.is_closed;
    if (Object.keys(patch).length > 0) {
      const { error } = await admin.from('academic_terms').update(patch).eq('id', term.id);
      if (error) throw new HttpError(500, error.message);
    }

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_TERM',
      entityType: 'academic_term',
      entityId: String(term.id),
      details: String(term.name),
    });
  }

  async createSubject(actor: AuthUser, payload: { code?: string; name?: string }): Promise<{ id: string }> {
    const { code: cleanCode, name: cleanName } = validateSubjectInput(payload.code, payload.name);

    const admin = getSupabaseAdmin();
    const [dupCodeRes, dupNameRes] = await Promise.all([
      admin.from('subjects').select('id').ilike('code', escapePostgrestLike(cleanCode)).limit(1).maybeSingle(),
      admin.from('subjects').select('id').ilike('name', escapePostgrestLike(cleanName)).limit(1).maybeSingle(),
    ]);
    if (dupCodeRes.error) throw new HttpError(500, formatSupabaseError(dupCodeRes.error));
    if (dupNameRes.error) throw new HttpError(500, formatSupabaseError(dupNameRes.error));
    if (dupCodeRes.data || dupNameRes.data) {
      throw new HttpError(409, 'Subject code or name already exists.');
    }

    const id = crypto.randomUUID();
    const { error } = await admin.from('subjects').insert({ id, code: cleanCode, name: cleanName, is_active: true });
    if (error) throw new HttpError(500, error.message);

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'CREATE_SUBJECT',
      entityType: 'subject',
      entityId: id,
      details: `${cleanCode} - ${cleanName}`,
    });
    return { id };
  }

  async updateSubject(
    _actor: AuthUser,
    id: string,
    payload: { name?: string; code?: string; is_active?: boolean }
  ): Promise<void> {
    const admin = getSupabaseAdmin();
    const { data: existing } = await admin.from('subjects').select('*').eq('id', id).maybeSingle();
    if (!existing) {
      throw new HttpError(404, 'Subject not found.');
    }
    const nextCode = typeof payload.code === 'string' && payload.code.trim() ? payload.code : String(existing.code);
    const nextName = typeof payload.name === 'string' && payload.name.trim() ? payload.name : String(existing.name);
    const validated = validateSubjectInput(nextCode, nextName);

    const [dupCodeRes, dupNameRes] = await Promise.all([
      admin
        .from('subjects')
        .select('id')
        .ilike('code', escapePostgrestLike(validated.code))
        .neq('id', existing.id)
        .limit(1)
        .maybeSingle(),
      admin
        .from('subjects')
        .select('id')
        .ilike('name', escapePostgrestLike(validated.name))
        .neq('id', existing.id)
        .limit(1)
        .maybeSingle(),
    ]);
    if (dupCodeRes.data || dupNameRes.data) {
      throw new HttpError(409, 'Another subject already uses that code or name.');
    }

    const { error } = await admin
      .from('subjects')
      .update({
        code: validated.code,
        name: validated.name,
        is_active: typeof payload.is_active === 'boolean' ? payload.is_active : existing.is_active,
      })
      .eq('id', existing.id);
    if (error) throw new HttpError(500, error.message);
  }

  async toggleClassSubject(
    _actor: AuthUser,
    payload: { class_id?: string; department_id?: string | null; subject_id?: string; assigned?: boolean }
  ): Promise<void> {
    if (!payload.class_id || !payload.subject_id) {
      throw new HttpError(400, 'Class and subject are required.');
    }
    const admin = getSupabaseAdmin();
    if (payload.assigned) {
      let query = admin
        .from('class_subjects')
        .select('id')
        .eq('class_id', payload.class_id)
        .eq('subject_id', payload.subject_id);
      query = payload.department_id ? query.eq('department_id', payload.department_id) : query.is('department_id', null);
      const { data: existing } = await query.maybeSingle();
      if (!existing) {
        const { error } = await admin.from('class_subjects').insert({
          id: crypto.randomUUID(),
          class_id: payload.class_id,
          department_id: payload.department_id || null,
          subject_id: payload.subject_id,
        });
        if (error) throw new HttpError(500, error.message);
      }
    } else {
      let query = admin
        .from('class_subjects')
        .delete()
        .eq('class_id', payload.class_id)
        .eq('subject_id', payload.subject_id);
      query = payload.department_id ? query.eq('department_id', payload.department_id) : query.is('department_id', null);
      const { error } = await query;
      if (error) throw new HttpError(500, error.message);
    }
  }

  async listStudents(
    actor: AuthUser,
    filter: { sessionId: string; classId: string; q: string }
  ): Promise<Array<Record<string, unknown>>> {
    const admin = getSupabaseAdmin();
    let allowedClasses: string[] | null = null;
    if (actor.role === 'teacher') {
      const { data: ta } = await admin
        .from('teacher_assignments')
        .select('class_id')
        .eq('teacher_user_id', actor.id);
      allowedClasses = Array.from(new Set((ta || []).map((x) => String(x.class_id))));
      if (allowedClasses.length === 0) return [];
    }

    let query = admin
      .from('student_enrollments')
      .select(
        `id, session_id, class_id, department_id, status,
         student_profiles!inner(id, reg_number, full_name, gender, date_of_birth, parent_name, parent_phone, parent_email, admission_date, photo_url),
         academic_sessions!inner(name),
         classes!inner(name, sort_order),
         departments(name),
         student_subjects(subject_id, subjects(name, code))`
      )
      .limit(300);

    if (filter.sessionId) query = query.eq('session_id', filter.sessionId);
    if (filter.classId) query = query.eq('class_id', filter.classId);
    if (allowedClasses) query = query.in('class_id', allowedClasses);

    const { data, error } = await query;
    if (error) throw new HttpError(500, error.message);

    const qLower = filter.q.toLowerCase();
    const mapped = await Promise.all(
      (data || [])
        .filter((r) => {
          if (!qLower) return true;
          const sp = (Array.isArray(r.student_profiles) ? r.student_profiles[0] : r.student_profiles) as {
            full_name?: string;
            reg_number?: string;
          };
          return (
            String(sp?.full_name || '').toLowerCase().includes(qLower) ||
            String(sp?.reg_number || '').toLowerCase().includes(qLower)
          );
        })
        .map(async (r) => {
          const sp = (Array.isArray(r.student_profiles) ? r.student_profiles[0] : r.student_profiles) as Record<string, unknown>;
          const sess = (Array.isArray(r.academic_sessions) ? r.academic_sessions[0] : r.academic_sessions) as { name?: string };
          const cls = (Array.isArray(r.classes) ? r.classes[0] : r.classes) as { name?: string; sort_order?: number };
          const dept = (Array.isArray(r.departments) ? r.departments[0] : r.departments) as { name?: string } | null;
          const rawSubs = (r.student_subjects || []) as Array<{
            subject_id: string;
            subjects: { name: string; code: string } | Array<{ name: string; code: string }>;
          }>;
          const subjects = rawSubs
            .map((ss) => {
              const s = Array.isArray(ss.subjects) ? ss.subjects[0] : ss.subjects;
              return { subject_id: ss.subject_id, name: s?.name || '', code: s?.code || '' };
            })
            .sort((a, b) => a.name.localeCompare(b.name));

          const resolvedPhoto = await this.resolveStudentPhotoUrl(sp.photo_url);

          return {
            student_id: sp.id,
            reg_number: sp.reg_number,
            full_name: sp.full_name,
            gender: sp.gender,
            date_of_birth: sp.date_of_birth,
            parent_name: sp.parent_name,
            parent_phone: sp.parent_phone,
            parent_email: sp.parent_email,
            admission_date: sp.admission_date,
            photo_url: resolvedPhoto,
            enrollment_id: r.id,
            session_id: r.session_id,
            session_name: sess?.name || '',
            class_id: r.class_id,
            class_name: cls?.name || '',
            department_id: r.department_id,
            department_name: dept?.name || null,
            enrollment_status: r.status,
            subjects,
            _sort: cls?.sort_order ?? 99,
          };
        })
    );

    return mapped.sort((a, b) => a._sort - b._sort || String(a.full_name).localeCompare(String(b.full_name)));
  }

  async createStudent(actor: AuthUser, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const {
      full_name,
      gender,
      date_of_birth,
      parent_name,
      parent_phone,
      parent_email,
      reg_number,
      admission_date,
      session_id,
      class_id,
      department_id,
      subject_ids,
      photo_url,
      initial_password,
    } = payload;

    const classIdStr = typeof class_id === 'string' ? class_id : '';
    const sessionIdStr = typeof session_id === 'string' ? session_id : '';

    if (actor.role === 'teacher' && !(await this.isTeacherAssigned(actor.id, classIdStr))) {
      throw new HttpError(403, 'Teachers can only register students into their assigned classes.');
    }

    const cleanName = typeof full_name === 'string' ? full_name.trim() : '';
    const cleanParent = typeof parent_name === 'string' ? parent_name.trim() : '';
    const cleanPhone = typeof parent_phone === 'string' ? parent_phone.trim() : '';
    const genderStr = typeof gender === 'string' ? gender : '';
    if (!cleanName || !['Male', 'Female'].includes(genderStr) || !cleanParent || !cleanPhone || !sessionIdStr || !classIdStr) {
      throw new HttpError(400, 'Full name, gender, parent contact, session, and class are required.');
    }

    const admin = getSupabaseAdmin();
    const [{ data: sess }, { data: cls }] = await Promise.all([
      admin.from('academic_sessions').select('id').eq('id', sessionIdStr).maybeSingle(),
      admin.from('classes').select('level').eq('id', classIdStr).maybeSingle(),
    ]);
    if (!sess) {
      throw new HttpError(400, 'Invalid academic session selected.');
    }
    if (!cls) {
      throw new HttpError(400, 'Invalid class selected.');
    }
    const deptIdStr = typeof department_id === 'string' && department_id ? department_id : null;
    if (cls.level === 'Senior' && !deptIdStr) {
      throw new HttpError(400, 'Senior Secondary students must be assigned to a department (Science, Commercial, or Arts).');
    }
    if (deptIdStr) {
      const { data: dept } = await admin.from('departments').select('id').eq('id', deptIdStr).maybeSingle();
      if (!dept) throw new HttpError(400, 'Invalid department selected.');
    }

    const cleanPhotoUrl = typeof photo_url === 'string' ? photo_url.trim() : '';
    if (cleanPhotoUrl && !/^\/api\/portal\/student-photo\/[a-f0-9-]+\.(jpg|png|webp)$/i.test(cleanPhotoUrl)) {
      throw new HttpError(400, 'Invalid student photo URL.');
    }

    let finalReg = typeof reg_number === 'string' ? reg_number.trim().toUpperCase() : '';
    if (!finalReg) {
      const year = new Date().getFullYear();
      const { count } = await admin.from('student_profiles').select('id', { count: 'exact', head: true });
      const seq = (count || 0) + 1;
      finalReg = `ACHS/${year}/${String(seq).padStart(4, '0')}`;
      while (true) {
        const { data: dup } = await admin.from('student_profiles').select('id').ilike('reg_number', finalReg).maybeSingle();
        if (!dup) break;
        const rand = Math.floor(100 + Math.random() * 900);
        finalReg = `ACHS/${year}/${String(seq + rand).padStart(4, '0')}`;
      }
    } else {
      if (!/^[A-Z0-9/_-]{3,32}$/.test(finalReg)) {
        throw new HttpError(400, 'Registration number must be 3–32 characters using letters, numbers, /, _, or -.');
      }
      const { data: dupReg } = await admin.from('student_profiles').select('id').ilike('reg_number', finalReg).maybeSingle();
      const { data: dupUser } = await admin.from('profiles').select('id').ilike('reg_number', finalReg).maybeSingle();
      if (dupReg || dupUser) {
        throw new HttpError(409, `Registration number ${finalReg} already exists.`);
      }
    }

    const rawPass = typeof initial_password === 'string' && initial_password.length >= 6 ? initial_password : '';
    if (!rawPass) {
      throw new HttpError(400, 'Please assign an initial student portal password (minimum 6 characters).');
    }

    const validSubjectIds = Array.isArray(subject_ids)
      ? Array.from(new Set(subject_ids.filter((sid): sid is string => typeof sid === 'string' && sid.length > 0)))
      : [];
    if (validSubjectIds.length > 0) {
      const { data: foundSubs } = await admin.from('subjects').select('id').in('id', validSubjectIds);
      if ((foundSubs || []).length !== validSubjectIds.length) {
        throw new HttpError(400, 'One or more selected subjects do not exist.');
      }
    }

    const authEmail = toSyntheticStudentEmail(finalReg);
    const { data: authCreated, error: authErr } = await admin.auth.admin.createUser({
      email: authEmail,
      password: rawPass,
      email_confirm: true,
      user_metadata: { full_name: cleanName, reg_number: finalReg, role: 'student' },
    });
    if (authErr || !authCreated.user) {
      throw new HttpError(409, authErr?.message || 'Unable to provision student login credentials.');
    }

    const userId = authCreated.user.id;
    const studentId = crypto.randomUUID();
    const enrollmentId = crypto.randomUUID();
    const admDate = typeof admission_date === 'string' && admission_date ? admission_date : new Date().toISOString().slice(0, 10);

    try {
      const { error: profErr } = await admin.from('profiles').insert({
        id: userId,
        reg_number: finalReg,
        full_name: cleanName,
        phone: cleanPhone,
        role: 'student',
        status: 'active',
        must_change_password: true,
      });
      if (profErr) throw profErr;

      const { error: spErr } = await admin.from('student_profiles').insert({
        id: studentId,
        user_id: userId,
        reg_number: finalReg,
        full_name: cleanName,
        gender: genderStr,
        date_of_birth: typeof date_of_birth === 'string' && date_of_birth ? date_of_birth : null,
        parent_name: cleanParent,
        parent_phone: cleanPhone,
        parent_email: typeof parent_email === 'string' && parent_email ? parent_email : null,
        admission_date: admDate,
        photo_url: cleanPhotoUrl || null,
      });
      if (spErr) throw spErr;

      const { error: enrErr } = await admin.from('student_enrollments').insert({
        id: enrollmentId,
        student_id: studentId,
        session_id: sessionIdStr,
        class_id: classIdStr,
        department_id: cls.level === 'Senior' ? deptIdStr : null,
        status: 'active',
      });
      if (enrErr) throw enrErr;

      if (validSubjectIds.length > 0) {
        const subRows = validSubjectIds.map((sid) => ({
          id: crypto.randomUUID(),
          enrollment_id: enrollmentId,
          subject_id: sid,
        }));
        const { error: ssErr } = await admin.from('student_subjects').upsert(subRows, {
          onConflict: 'enrollment_id,subject_id',
          ignoreDuplicates: true,
        });
        if (ssErr) throw ssErr;
      }
    } catch (err) {
      await admin.auth.admin.deleteUser(userId);
      throw new HttpError(500, err instanceof Error ? err.message : 'Failed to register student.');
    }

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'REGISTER_STUDENT',
      entityType: 'student',
      entityId: studentId,
      details: `${cleanName} (${finalReg})`,
    });

    return { student_id: studentId, enrollment_id: enrollmentId, reg_number: finalReg };
  }

  async promoteStudent(actor: AuthUser, studentId: string, payload: Record<string, unknown>): Promise<{ enrollment_id: string }> {
    const targetSessionId = typeof payload.target_session_id === 'string' ? payload.target_session_id : '';
    const targetClassId = typeof payload.target_class_id === 'string' ? payload.target_class_id : '';
    const targetDeptId = typeof payload.target_department_id === 'string' && payload.target_department_id ? payload.target_department_id : null;
    const outcome = payload.outcome === 'repeated' ? 'repeated' : 'promoted';
    const subjectIds = payload.subject_ids;

    if (!targetSessionId || !targetClassId) {
      throw new HttpError(400, 'Target session and class are required.');
    }

    const admin = getSupabaseAdmin();
    const [{ data: student }, { data: targetSess }, { data: targetCls }, { data: existingTarget }] = await Promise.all([
      admin.from('student_profiles').select('id').eq('id', studentId).maybeSingle(),
      admin.from('academic_sessions').select('id').eq('id', targetSessionId).maybeSingle(),
      admin.from('classes').select('level').eq('id', targetClassId).maybeSingle(),
      admin.from('student_enrollments').select('id').eq('student_id', studentId).eq('session_id', targetSessionId).maybeSingle(),
    ]);

    if (!student) throw new HttpError(404, 'Student not found.');
    if (!targetSess) throw new HttpError(400, 'Invalid target session.');
    if (!targetCls) throw new HttpError(400, 'Invalid target class.');
    if (targetCls.level === 'Senior' && !targetDeptId) {
      throw new HttpError(400, 'Senior Secondary students must be assigned to a department.');
    }
    if (targetDeptId) {
      const { data: dept } = await admin.from('departments').select('id').eq('id', targetDeptId).maybeSingle();
      if (!dept) throw new HttpError(400, 'Invalid target department.');
    }
    if (existingTarget) {
      throw new HttpError(409, 'This student already has an enrollment in the selected target session.');
    }

    const { data: prevList } = await admin
      .from('student_enrollments')
      .select('id, class_id, created_at, academic_sessions(start_date, is_current, name)')
      .eq('student_id', studentId);
    const sortedPrev = (prevList || []).sort((a, b) => {
      const sa = (Array.isArray(a.academic_sessions) ? a.academic_sessions[0] : a.academic_sessions) as {
        start_date?: string;
        is_current?: boolean;
        name?: string;
      } | null;
      const sb = (Array.isArray(b.academic_sessions) ? b.academic_sessions[0] : b.academic_sessions) as {
        start_date?: string;
        is_current?: boolean;
        name?: string;
      } | null;
      const curDiff = Number(Boolean(sb?.is_current)) - Number(Boolean(sa?.is_current));
      if (curDiff !== 0) return curDiff;
      return String(sb?.start_date || sb?.name || '').localeCompare(String(sa?.start_date || sa?.name || ''));
    });
    const prev = sortedPrev[0];

    if (prev) {
      const { error: prevErr } = await admin.from('student_enrollments').update({ status: outcome }).eq('id', prev.id);
      if (prevErr) throw new HttpError(500, prevErr.message);
    }

    const resolvedDeptId = targetCls.level === 'Senior' ? targetDeptId : null;
    const newEnrollmentId = crypto.randomUUID();
    const { error: insErr } = await admin.from('student_enrollments').insert({
      id: newEnrollmentId,
      student_id: studentId,
      session_id: targetSessionId,
      class_id: targetClassId,
      department_id: resolvedDeptId,
      status: 'active',
      promoted_from_enrollment_id: prev?.id || null,
    });
    if (insErr) throw new HttpError(500, insErr.message);

    let subIdsToAssign: string[] = [];
    if (Array.isArray(subjectIds) && subjectIds.length > 0) {
      subIdsToAssign = subjectIds.filter((s): s is string => typeof s === 'string' && s.length > 0);
    } else {
      let q = admin.from('class_subjects').select('subject_id').eq('class_id', targetClassId);
      q = resolvedDeptId ? q.eq('department_id', resolvedDeptId) : q.is('department_id', null);
      const { data: defaults } = await q;
      subIdsToAssign = (defaults || []).map((d) => String(d.subject_id));
    }

    if (subIdsToAssign.length > 0) {
      const { error: subErr } = await admin.from('student_subjects').upsert(
        subIdsToAssign.map((sid) => ({ id: crypto.randomUUID(), enrollment_id: newEnrollmentId, subject_id: sid })),
        { onConflict: 'enrollment_id,subject_id', ignoreDuplicates: true }
      );
      if (subErr) throw new HttpError(500, subErr.message);
    }

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'PROMOTE_STUDENT',
      entityType: 'student_enrollment',
      entityId: newEnrollmentId,
      details: `Outcome: ${outcome} -> class ${targetClassId}`,
    });

    return { enrollment_id: newEnrollmentId };
  }

  async getResultsSheet(
    actor: AuthUser,
    query: { sessionId: string; termId: string; classId: string; subjectId: string }
  ): Promise<Array<Record<string, unknown>>> {
    if (!query.sessionId || !query.termId || !query.classId || !query.subjectId) {
      throw new HttpError(400, 'Session, term, class, and subject are required.');
    }
    if (actor.role === 'teacher' && !(await this.isTeacherAssigned(actor.id, query.classId, query.subjectId))) {
      throw new HttpError(403, 'You are not assigned to enter scores for this class and subject.');
    }

    const admin = getSupabaseAdmin();
    const { data: enrollments, error } = await admin
      .from('student_enrollments')
      .select(
        `id,
         student_profiles!inner(id, reg_number, full_name),
         departments(name),
         student_subjects!inner(subject_id)`
      )
      .eq('session_id', query.sessionId)
      .eq('class_id', query.classId)
      .eq('student_subjects.subject_id', query.subjectId);

    if (error) throw new HttpError(500, error.message);

    const enrollmentIds = (enrollments || []).map((e) => String(e.id));
    if (enrollmentIds.length === 0) return [];

    const { data: results } = await admin
      .from('student_results')
      .select('*')
      .in('enrollment_id', enrollmentIds)
      .eq('term_id', query.termId)
      .eq('subject_id', query.subjectId);

    const resMap = new Map((results || []).map((r) => [String(r.enrollment_id), r]));

    return (enrollments || [])
      .map((e) => {
        const sp = (Array.isArray(e.student_profiles) ? e.student_profiles[0] : e.student_profiles) as {
          id: string;
          reg_number: string;
          full_name: string;
        };
        const dept = (Array.isArray(e.departments) ? e.departments[0] : e.departments) as { name?: string } | null;
        const sr = resMap.get(String(e.id));
        return {
          enrollment_id: e.id,
          student_id: sp.id,
          reg_number: sp.reg_number,
          full_name: sp.full_name,
          department_name: dept?.name || null,
          result_id: sr?.id || null,
          ca1: Number(sr?.ca1 ?? 0),
          ca2: Number(sr?.ca2 ?? 0),
          exam: Number(sr?.exam ?? 0),
          total: Number(sr?.total ?? 0),
          grade: sr?.grade || '-',
          remark: sr?.remark || '',
          status: sr?.status || 'draft',
          rejection_reason: sr?.rejection_reason || null,
        };
      })
      .sort((a, b) => a.full_name.localeCompare(b.full_name));
  }

  async saveResults(actor: AuthUser, payload: Record<string, unknown>): Promise<{ ok: boolean; count: number; status: string }> {
    const { session_id, term_id, class_id, subject_id, action, entries } = payload;
    if (!session_id || !term_id || !class_id || !subject_id || !Array.isArray(entries)) {
      throw new HttpError(400, 'Invalid score submission payload.');
    }
    if (actor.role === 'teacher' && !(await this.isTeacherAssigned(actor.id, String(class_id), String(subject_id)))) {
      throw new HttpError(403, 'Unauthorized class or subject.');
    }

    const admin = getSupabaseAdmin();
    const { data: term } = await admin.from('academic_terms').select('id, is_closed').eq('id', String(term_id)).maybeSingle();
    if (!term) {
      throw new HttpError(404, 'Selected academic term not found.');
    }
    if (term.is_closed) {
      throw new HttpError(400, 'The selected academic term is closed for result edits.');
    }

    const targetStatus = action === 'submit' ? 'submitted' : 'draft';
    const errors: string[] = [];
    for (const item of entries as Array<{ enrollment_id: string; ca1: unknown; ca2: unknown; exam: unknown }>) {
      const ca1 = Number(item.ca1);
      const ca2 = Number(item.ca2);
      const exam = Number(item.exam);
      if (
        Number.isNaN(ca1) || ca1 < 0 || ca1 > 15 ||
        Number.isNaN(ca2) || ca2 < 0 || ca2 > 15 ||
        Number.isNaN(exam) || exam < 0 || exam > 70
      ) {
        errors.push(`Invalid score range for enrollment ${item.enrollment_id}: CA1/CA2 must be 0–15, Exam 0–70.`);
      }
    }
    if (errors.length > 0) {
      throw new HttpError(400, errors[0], errors);
    }

    const enrollmentIds = (entries as Array<{ enrollment_id: string }>).map((e) => String(e.enrollment_id || ''));
    if (enrollmentIds.length > 0) {
      const { data: validEnrs, error: enrCheckErr } = await admin
        .from('student_enrollments')
        .select('id, student_subjects!inner(subject_id)')
        .in('id', enrollmentIds)
        .eq('session_id', String(session_id))
        .eq('class_id', String(class_id))
        .eq('student_subjects.subject_id', String(subject_id));
      if (enrCheckErr) throw new HttpError(500, enrCheckErr.message);
      const validSet = new Set((validEnrs || []).map((e) => String(e.id)));
      for (const eid of enrollmentIds) {
        if (!eid || !validSet.has(eid)) {
          throw new HttpError(400, `Enrollment ${eid} does not belong to the selected session, class, and subject.`);
        }
      }
    }

    const { data: existingRows } =
      enrollmentIds.length > 0
        ? await admin
            .from('student_results')
            .select('id, enrollment_id, status')
            .in('enrollment_id', enrollmentIds)
            .eq('term_id', String(term_id))
            .eq('subject_id', String(subject_id))
        : { data: [] };
    const existingMap = new Map((existingRows || []).map((r) => [String(r.enrollment_id), r]));

    for (const item of entries as Array<{ enrollment_id: string; ca1: unknown; ca2: unknown; exam: unknown }>) {
      const existing = existingMap.get(item.enrollment_id);
      if (existing && (existing.status === 'published' || (actor.role === 'teacher' && existing.status === 'approved'))) {
        continue;
      }

      const ca1 = Number(Number(item.ca1).toFixed(2));
      const ca2 = Number(Number(item.ca2).toFixed(2));
      const exam = Number(Number(item.exam).toFixed(2));
      const total = Number((ca1 + ca2 + exam).toFixed(2));
      const { grade, remark } = await this.computeGrade(total);

      if (existing) {
        const { error: updErr } = await admin
          .from('student_results')
          .update({
            ca1,
            ca2,
            exam,
            total,
            grade,
            remark,
            status: targetStatus,
            entered_by: actor.id,
            rejection_reason: null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', existing.id);
        if (updErr) throw new HttpError(500, updErr.message);
      } else {
        const { error: insErr } = await admin.from('student_results').insert({
          id: crypto.randomUUID(),
          enrollment_id: item.enrollment_id,
          term_id: String(term_id),
          subject_id: String(subject_id),
          ca1,
          ca2,
          exam,
          total,
          grade,
          remark,
          status: targetStatus,
          entered_by: actor.id,
        });
        if (insErr) throw new HttpError(500, insErr.message);
      }
    }

    if (targetStatus === 'submitted') {
      await admin.from('notifications').insert({
        id: crypto.randomUUID(),
        target_role: 'principal',
        title: 'Results Submitted for Review',
        message: `${actor.full_name} submitted subject scores for approval.`,
      });
      bumpInProcessVersion();
    }

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: targetStatus === 'submitted' ? 'SUBMIT_RESULTS' : 'SAVE_RESULT_DRAFTS',
      entityType: 'student_results',
      details: `Saved ${entries.length} records for class ${class_id} / subject ${subject_id}`,
    });

    return { ok: true, count: entries.length, status: targetStatus };
  }

  async bulkImportResultsCsv(actor: AuthUser, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { session_id, term_id, class_id, subject_id, csv_text } = payload;
    if (!session_id || !term_id || !class_id || !subject_id || typeof csv_text !== 'string') {
      throw new HttpError(400, 'CSV content and academic selection are required.');
    }
    if (actor.role === 'teacher' && !(await this.isTeacherAssigned(actor.id, String(class_id), String(subject_id)))) {
      throw new HttpError(403, 'Unauthorized class or subject.');
    }

    const admin = getSupabaseAdmin();
    const { data: enrolled } = await admin
      .from('student_enrollments')
      .select('id, student_profiles!inner(reg_number), student_subjects!inner(subject_id)')
      .eq('session_id', String(session_id))
      .eq('class_id', String(class_id))
      .eq('student_subjects.subject_id', String(subject_id));

    const regMap = new Map<string, string>();
    for (const en of enrolled || []) {
      const sp = (Array.isArray(en.student_profiles) ? en.student_profiles[0] : en.student_profiles) as { reg_number?: string };
      if (sp?.reg_number) regMap.set(String(sp.reg_number).toUpperCase(), String(en.id));
    }

    const lines = csv_text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const report: Array<{ line: number; reg_number: string; status: 'imported' | 'error'; message: string }> = [];
    let imported = 0;

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (idx === 0 && line.toLowerCase().includes('reg')) continue;
      const parts = line.split(',').map((p) => p.trim());
      if (parts.length < 4) {
        report.push({ line: idx + 1, reg_number: parts[0] || '', status: 'error', message: 'Expected: reg_number,ca1,ca2,exam' });
        continue;
      }
      const [reg, ca1Str, ca2Str, examStr] = parts;
      const ca1 = Number(ca1Str);
      const ca2 = Number(ca2Str);
      const exam = Number(examStr);
      if (
        Number.isNaN(ca1) || ca1 < 0 || ca1 > 15 ||
        Number.isNaN(ca2) || ca2 < 0 || ca2 > 15 ||
        Number.isNaN(exam) || exam < 0 || exam > 70
      ) {
        report.push({ line: idx + 1, reg_number: reg, status: 'error', message: 'Scores out of range (CA1<=15, CA2<=15, Exam<=70).' });
        continue;
      }

      const enrollmentId = regMap.get(reg.toUpperCase());
      if (!enrollmentId) {
        report.push({ line: idx + 1, reg_number: reg, status: 'error', message: 'Student not enrolled for this class/subject.' });
        continue;
      }

      const { data: existing } = await admin
        .from('student_results')
        .select('id, status')
        .eq('enrollment_id', enrollmentId)
        .eq('term_id', String(term_id))
        .eq('subject_id', String(subject_id))
        .maybeSingle();

      if (existing && (existing.status === 'published' || (actor.role === 'teacher' && existing.status === 'approved'))) {
        report.push({ line: idx + 1, reg_number: reg, status: 'error', message: `${existing.status} result is locked.` });
        continue;
      }

      const total = Number((ca1 + ca2 + exam).toFixed(2));
      const { grade, remark } = await this.computeGrade(total);

      if (existing) {
        const { error: updErr } = await admin
          .from('student_results')
          .update({
            ca1,
            ca2,
            exam,
            total,
            grade,
            remark,
            status: 'draft',
            entered_by: actor.id,
            updated_at: new Date().toISOString(),
          })
          .eq('id', existing.id);
        if (updErr) throw new HttpError(500, updErr.message);
      } else {
        const { error: insErr } = await admin.from('student_results').insert({
          id: crypto.randomUUID(),
          enrollment_id: enrollmentId,
          term_id: String(term_id),
          subject_id: String(subject_id),
          ca1,
          ca2,
          exam,
          total,
          grade,
          remark,
          status: 'draft',
          entered_by: actor.id,
        });
        if (insErr) throw new HttpError(500, insErr.message);
      }
      imported += 1;
      report.push({ line: idx + 1, reg_number: reg, status: 'imported', message: `Total ${total}/100 (${grade})` });
    }

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'CSV_IMPORT_RESULTS',
      entityType: 'student_results',
      details: `Imported ${imported} rows for class ${class_id} / subject ${subject_id}`,
    });

    return { imported, report };
  }

  async getPrincipalSubmissions(termId: string): Promise<Array<Record<string, unknown>>> {
    const admin = getSupabaseAdmin();
    let query = admin.from('student_results').select(
      `term_id, subject_id, status, total, updated_at,
       academic_terms!inner(name, session_id, academic_sessions!inner(id, name)),
       student_enrollments!inner(class_id, classes!inner(name)),
       subjects!inner(name, code),
       entered_profile:profiles!student_results_entered_by_fkey(full_name)`
    );
    if (termId) query = query.eq('term_id', termId);

    const { data, error } = await query;
    if (error) throw new HttpError(500, error.message);

    const groups = new Map<
      string,
      {
        term_id: string;
        term_name: string;
        session_id: string;
        session_name: string;
        class_id: string;
        class_name: string;
        subject_id: string;
        subject_name: string;
        subject_code: string;
        status: string;
        scores: number[];
        last_updated: string;
        teacher_name: string;
      }
    >();

    for (const r of data || []) {
      const term = (Array.isArray(r.academic_terms) ? r.academic_terms[0] : r.academic_terms) as {
        name: string;
        session_id: string;
        academic_sessions: { id: string; name: string } | Array<{ id: string; name: string }>;
      };
      const sess = Array.isArray(term.academic_sessions) ? term.academic_sessions[0] : term.academic_sessions;
      const enr = (Array.isArray(r.student_enrollments) ? r.student_enrollments[0] : r.student_enrollments) as {
        class_id: string;
        classes: { name: string } | Array<{ name: string }>;
      };
      const cls = Array.isArray(enr.classes) ? enr.classes[0] : enr.classes;
      const sub = (Array.isArray(r.subjects) ? r.subjects[0] : r.subjects) as { name: string; code: string };
      const prof = (Array.isArray(r.entered_profile) ? r.entered_profile[0] : r.entered_profile) as { full_name?: string } | null;

      const key = `${r.term_id}::${enr.class_id}::${r.subject_id}::${r.status}`;
      const existing = groups.get(key);
      if (existing) {
        existing.scores.push(Number(r.total));
        if (String(r.updated_at) > existing.last_updated) existing.last_updated = String(r.updated_at);
      } else {
        groups.set(key, {
          term_id: String(r.term_id),
          term_name: term.name,
          session_id: sess?.id || term.session_id,
          session_name: sess?.name || '',
          class_id: enr.class_id,
          class_name: cls?.name || '',
          subject_id: String(r.subject_id),
          subject_name: sub.name,
          subject_code: sub.code,
          status: String(r.status),
          scores: [Number(r.total)],
          last_updated: String(r.updated_at),
          teacher_name: prof?.full_name || '',
        });
      }
    }

    return Array.from(groups.values())
      .map((g) => ({
        term_id: g.term_id,
        term_name: g.term_name,
        session_id: g.session_id,
        session_name: g.session_name,
        class_id: g.class_id,
        class_name: g.class_name,
        subject_id: g.subject_id,
        subject_name: g.subject_name,
        subject_code: g.subject_code,
        status: g.status,
        student_count: g.scores.length,
        avg_score: Number((g.scores.reduce((acc, s) => acc + s, 0) / g.scores.length).toFixed(1)),
        last_updated: g.last_updated,
        teacher_name: g.teacher_name,
      }))
      .sort((a, b) => b.last_updated.localeCompare(a.last_updated));
  }

  async reviewResults(actor: AuthUser, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { term_id, class_id, subject_id, decision, rejection_reason } = payload;
    if (!term_id || !class_id || !subject_id || !['approve', 'reject', 'publish'].includes(String(decision))) {
      throw new HttpError(400, 'Term, class, subject, and valid decision are required.');
    }
    if (decision === 'reject' && (!rejection_reason || !String(rejection_reason).trim())) {
      throw new HttpError(400, 'Please provide a reason when rejecting submitted results.');
    }

    const newStatus = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'published';
    const allowedSource = decision === 'publish' ? ['approved', 'submitted'] : ['submitted', 'rejected'];

    const admin = getSupabaseAdmin();
    const { data: affected } = await admin
      .from('student_results')
      .select('id, entered_by, student_enrollments!inner(class_id, student_profiles!inner(user_id))')
      .eq('term_id', String(term_id))
      .eq('subject_id', String(subject_id))
      .eq('student_enrollments.class_id', String(class_id))
      .in('status', allowedSource);

    if (!affected || affected.length === 0) {
      throw new HttpError(400, 'No matching result records found in an eligible state for this action.');
    }

    const ids = affected.map((a) => String(a.id));
    const patch: Record<string, unknown> = {
      status: newStatus,
      rejection_reason: decision === 'reject' ? String(rejection_reason).trim() : null,
      updated_at: new Date().toISOString(),
    };
    if (newStatus === 'approved' || newStatus === 'published') patch.approved_by = actor.id;
    if (newStatus === 'published') patch.published_by = actor.id;

    const { error: revErr } = await admin.from('student_results').update(patch).in('id', ids);
    if (revErr) throw new HttpError(500, revErr.message);

    const teacherIds = Array.from(new Set(affected.map((a) => String(a.entered_by))));
    if (teacherIds.length > 0) {
      await admin.from('notifications').insert(
        teacherIds.map((tid) => ({
          id: crypto.randomUUID(),
          user_id: tid,
          title: `Results ${newStatus.charAt(0).toUpperCase() + newStatus.slice(1)}`,
          message:
            decision === 'reject'
              ? `Your submitted scores were returned for correction: ${rejection_reason}`
              : `Your submitted scores were marked as ${newStatus}.`,
        }))
      );
    }

    if (newStatus === 'published') {
      const studentUserIds = Array.from(
        new Set(
          affected.map((a) => {
            const enr = (Array.isArray(a.student_enrollments) ? a.student_enrollments[0] : a.student_enrollments) as {
              student_profiles: { user_id: string } | Array<{ user_id: string }>;
            };
            const sp = Array.isArray(enr.student_profiles) ? enr.student_profiles[0] : enr.student_profiles;
            return String(sp.user_id);
          })
        )
      );
      if (studentUserIds.length > 0) {
        await admin.from('notifications').insert(
          studentUserIds.map((sid) => ({
            id: crypto.randomUUID(),
            user_id: sid,
            title: 'New Result Published',
            message: 'A subject result has been officially published to your student portal.',
          }))
        );
      }
    }

    bumpInProcessVersion();

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: `RESULTS_${String(decision).toUpperCase()}`,
      entityType: 'student_results',
      details: `${affected.length} records -> ${newStatus} (Class: ${class_id}, Subject: ${subject_id})`,
    });

    return { ok: true, updated: affected.length, status: newStatus };
  }

  async overrideResult(actor: AuthUser, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { result_id, ca1, ca2, exam, reason } = payload;
    if (!result_id || !reason || String(reason).trim().length < 5) {
      throw new HttpError(400, 'Result ID and an audit reason (min 5 characters) are required.');
    }
    const c1 = Number(ca1);
    const c2 = Number(ca2);
    const ex = Number(exam);
    if (Number.isNaN(c1) || c1 < 0 || c1 > 15 || Number.isNaN(c2) || c2 < 0 || c2 > 15 || Number.isNaN(ex) || ex < 0 || ex > 70) {
      throw new HttpError(400, 'Invalid scores (CA1<=15, CA2<=15, Exam<=70).');
    }

    const admin = getSupabaseAdmin();
    const { data: existingResult } = await admin.from('student_results').select('id').eq('id', String(result_id)).maybeSingle();
    if (!existingResult) {
      throw new HttpError(404, 'Result record not found.');
    }

    const total = Number((c1 + c2 + ex).toFixed(2));
    const { grade, remark } = await this.computeGrade(total);

    const { error } = await admin
      .from('student_results')
      .update({
        ca1: c1,
        ca2: c2,
        exam: ex,
        total,
        grade,
        remark,
        updated_at: new Date().toISOString(),
      })
      .eq('id', String(result_id));
    if (error) throw new HttpError(500, error.message);

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'POST_PUBLICATION_OVERRIDE',
      entityType: 'student_result',
      entityId: String(result_id),
      details: `Updated to CA1=${c1}, CA2=${c2}, Exam=${ex}, Total=${total} (${grade}). Reason: ${reason}`,
    });

    return { ok: true, total, grade, remark };
  }

  async saveTermReport(actor: AuthUser, payload: Record<string, unknown>): Promise<void> {
    const { enrollment_id, term_id, teacher_remark, principal_remark, promotion_recommendation } = payload;
    if (!enrollment_id || !term_id) {
      throw new HttpError(400, 'Enrollment and term are required.');
    }

    const admin = getSupabaseAdmin();
    const [{ data: enrollment }, { data: term }] = await Promise.all([
      admin.from('student_enrollments').select('id, class_id').eq('id', String(enrollment_id)).maybeSingle(),
      admin.from('academic_terms').select('id').eq('id', String(term_id)).maybeSingle(),
    ]);
    if (!enrollment) throw new HttpError(404, 'Student enrollment not found.');
    if (!term) throw new HttpError(404, 'Academic term not found.');
    if (actor.role === 'teacher' && !(await this.isTeacherAssigned(actor.id, String(enrollment.class_id)))) {
      throw new HttpError(403, 'You are not assigned to this student class.');
    }

    const { data: existing } = await admin
      .from('term_reports')
      .select('*')
      .eq('enrollment_id', String(enrollment_id))
      .eq('term_id', String(term_id))
      .maybeSingle();

    const isMgmt = ['super_admin', 'admin', 'principal'].includes(actor.role);
    if (existing) {
      const { error } = await admin
        .from('term_reports')
        .update({
          teacher_remark: typeof teacher_remark === 'string' ? teacher_remark : existing.teacher_remark,
          principal_remark: isMgmt && typeof principal_remark === 'string' ? principal_remark : existing.principal_remark,
          promotion_recommendation:
            typeof promotion_recommendation === 'string' ? promotion_recommendation : existing.promotion_recommendation,
          updated_at: new Date().toISOString(),
        })
        .eq('id', existing.id);
      if (error) throw new HttpError(500, error.message);
    } else {
      const { error } = await admin.from('term_reports').insert({
        id: crypto.randomUUID(),
        enrollment_id: String(enrollment_id),
        term_id: String(term_id),
        teacher_remark: typeof teacher_remark === 'string' ? teacher_remark : null,
        principal_remark: isMgmt && typeof principal_remark === 'string' ? principal_remark : null,
        promotion_recommendation: typeof promotion_recommendation === 'string' ? promotion_recommendation : null,
      });
      if (error) throw new HttpError(500, error.message);
    }
  }

  async getStudentDashboard(actor: AuthUser): Promise<Record<string, unknown>> {
    const admin = getSupabaseAdmin();
    const { data: profile } = await admin.from('student_profiles').select('*').eq('user_id', actor.id).maybeSingle();
    if (!profile) {
      throw new HttpError(404, 'Student profile not found.');
    }

    const resolvedPhoto = await this.resolveStudentPhotoUrl(profile.photo_url);

    const [enrollRes, termsRes, content, annRes] = await Promise.all([
      admin
        .from('student_enrollments')
        .select('*, academic_sessions(name, start_date, is_current), classes(name), departments(name)')
        .eq('student_id', profile.id),
      admin.from('academic_terms').select('*'),
      this.getWebsiteContentMap(),
      admin
        .from('announcements')
        .select('id, title, summary, body, category, audience, publish_date')
        .eq('status', 'published')
        .in('audience', ['public', 'all_students'])
        .order('publish_date', { ascending: false })
        .limit(20),
    ]);

    const enrollments = (enrollRes.data || [])
      .map((se) => {
        const sess = (Array.isArray(se.academic_sessions) ? se.academic_sessions[0] : se.academic_sessions) as {
          name?: string;
          start_date?: string;
          is_current?: boolean;
        } | null;
        const cls = (Array.isArray(se.classes) ? se.classes[0] : se.classes) as { name?: string } | null;
        const dept = (Array.isArray(se.departments) ? se.departments[0] : se.departments) as { name?: string } | null;
        return {
          ...se,
          session_name: sess?.name || '',
          class_name: cls?.name || '',
          department_name: dept?.name || null,
          _cur: Number(Boolean(sess?.is_current)),
          _start: sess?.start_date || sess?.name || '',
        };
      })
      .sort((a, b) => b._cur - a._cur || b._start.localeCompare(a._start));

    const enrollmentIds = enrollments.map((e) => String(e.id));

    const [pubRes, repRes, attRes, avgRes] = await Promise.all([
      enrollmentIds.length > 0
        ? admin
            .from('student_results')
            .select('enrollment_id, term_id, subject_id, ca1, ca2, exam, total, grade, remark, updated_at, subjects(name, code)')
            .in('enrollment_id', enrollmentIds)
            .eq('status', 'published')
        : Promise.resolve({ data: [] }),
      enrollmentIds.length > 0
        ? admin.from('term_reports').select('*').in('enrollment_id', enrollmentIds)
        : Promise.resolve({ data: [] }),
      enrollmentIds.length > 0
        ? admin.from('attendance_records').select('term_id, status').in('enrollment_id', enrollmentIds)
        : Promise.resolve({ data: [] }),
      admin
        .from('student_results')
        .select('term_id, total, student_enrollments!inner(class_id, session_id)')
        .eq('status', 'published'),
    ]);

    const publishedResults = (pubRes.data || [])
      .map((sr) => {
        const sub = (Array.isArray(sr.subjects) ? sr.subjects[0] : sr.subjects) as { name?: string; code?: string } | null;
        return {
          enrollment_id: sr.enrollment_id,
          term_id: sr.term_id,
          subject_id: sr.subject_id,
          subject_name: sub?.name || '',
          subject_code: sub?.code || '',
          ca1: Number(sr.ca1),
          ca2: Number(sr.ca2),
          exam: Number(sr.exam),
          total: Number(sr.total),
          grade: sr.grade,
          remark: sr.remark,
          updated_at: sr.updated_at,
        };
      })
      .sort((a, b) => a.subject_name.localeCompare(b.subject_name));

    const attMap = new Map<string, { term_id: string; present_days: number; absent_days: number; late_days: number; total_days: number }>();
    for (const ar of attRes.data || []) {
      const tid = String(ar.term_id);
      const entry = attMap.get(tid) || { term_id: tid, present_days: 0, absent_days: 0, late_days: 0, total_days: 0 };
      entry.total_days += 1;
      if (ar.status === 'present') entry.present_days += 1;
      else if (ar.status === 'absent') entry.absent_days += 1;
      else if (ar.status === 'late') entry.late_days += 1;
      attMap.set(tid, entry);
    }

    const avgGroups = new Map<string, { class_id: string; session_id: string; term_id: string; totals: number[] }>();
    for (const r of avgRes.data || []) {
      const enr = (Array.isArray(r.student_enrollments) ? r.student_enrollments[0] : r.student_enrollments) as {
        class_id: string;
        session_id: string;
      };
      const k = `${enr.class_id}::${enr.session_id}::${r.term_id}`;
      const grp = avgGroups.get(k) || {
        class_id: enr.class_id,
        session_id: enr.session_id,
        term_id: String(r.term_id),
        totals: [],
      };
      grp.totals.push(Number(r.total));
      avgGroups.set(k, grp);
    }
    const classAverages = Array.from(avgGroups.values()).map((g) => ({
      class_id: g.class_id,
      session_id: g.session_id,
      term_id: g.term_id,
      class_avg: Number((g.totals.reduce((acc, x) => acc + x, 0) / g.totals.length).toFixed(1)),
    }));

    const academicSettings = (content.academic_settings || { promotion_threshold: 50, show_class_average_on_report: true }) as {
      promotion_threshold?: number;
      show_class_average_on_report?: boolean;
    };

    const sortedTerms = sortTermsCanonical(
      (termsRes.data || []).map((t) => ({
        ...t,
        is_current: b2n(t.is_current),
        is_closed: b2n(t.is_closed),
      }))
    );

    return {
      profile: { ...profile, photo_url: resolvedPhoto },
      enrollments,
      terms: sortedTerms,
      publishedResults,
      termReports: (repRes.data || []).map((tr) => ({
        ...tr,
        promotion_confirmed: b2n(tr.promotion_confirmed),
      })),
      attendanceSummary: Array.from(attMap.values()),
      classAverages: academicSettings.show_class_average_on_report ? classAverages : [],
      promotionThreshold: Number(academicSettings.promotion_threshold ?? 50),
      announcements: annRes.data || [],
      schoolProfile: content.school_profile || {},
      contactInfo: content.contact_info || {},
    };
  }

  async getParentDashboard(actor: AuthUser): Promise<Record<string, unknown>> {
    const admin = getSupabaseAdmin();
    const [{ data: links, error: linkErr }, termsRes, content, annRes] = await Promise.all([
      admin
        .from('parent_links')
        .select('id, relationship, student_profiles!inner(*)')
        .eq('parent_user_id', actor.id),
      admin.from('academic_terms').select('*'),
      this.getWebsiteContentMap(),
      admin
        .from('announcements')
        .select('id, title, summary, body, category, audience, publish_date')
        .eq('status', 'published')
        .in('audience', ['public', 'all_students'])
        .order('publish_date', { ascending: false })
        .limit(20),
    ]);
    if (linkErr) throw new HttpError(500, linkErr.message);

    const academicSettings = (content.academic_settings || { promotion_threshold: 50, show_class_average_on_report: true }) as {
      promotion_threshold?: number;
      show_class_average_on_report?: boolean;
    };

    let classAverages: Array<Record<string, unknown>> = [];
    if (academicSettings.show_class_average_on_report) {
      const { data: avgRes } = await admin
        .from('student_results')
        .select('term_id, total, student_enrollments!inner(class_id, session_id)')
        .eq('status', 'published');
      const avgGroups = new Map<string, { class_id: string; session_id: string; term_id: string; totals: number[] }>();
      for (const r of avgRes || []) {
        const enr = (Array.isArray(r.student_enrollments) ? r.student_enrollments[0] : r.student_enrollments) as {
          class_id: string;
          session_id: string;
        };
        const k = `${enr.class_id}::${enr.session_id}::${r.term_id}`;
        const grp = avgGroups.get(k) || {
          class_id: enr.class_id,
          session_id: enr.session_id,
          term_id: String(r.term_id),
          totals: [],
        };
        grp.totals.push(Number(r.total));
        avgGroups.set(k, grp);
      }
      classAverages = Array.from(avgGroups.values()).map((g) => ({
        class_id: g.class_id,
        session_id: g.session_id,
        term_id: g.term_id,
        class_avg: Number((g.totals.reduce((acc, x) => acc + x, 0) / g.totals.length).toFixed(1)),
      }));
    }

    const children = await Promise.all(
      (links || []).map(async (link) => {
        const sp = (Array.isArray(link.student_profiles) ? link.student_profiles[0] : link.student_profiles) as Record<string, unknown>;
        const studentId = String(sp.id);
        const resolvedPhoto = await this.resolveStudentPhotoUrl(sp.photo_url);

        const { data: enrollData } = await admin
          .from('student_enrollments')
          .select('*, academic_sessions(name, start_date, is_current), classes(name), departments(name)')
          .eq('student_id', studentId);

        const enrollments = (enrollData || [])
          .map((se) => {
            const sess = (Array.isArray(se.academic_sessions) ? se.academic_sessions[0] : se.academic_sessions) as {
              name?: string;
              start_date?: string;
              is_current?: boolean;
            } | null;
            const cls = (Array.isArray(se.classes) ? se.classes[0] : se.classes) as { name?: string } | null;
            const dept = (Array.isArray(se.departments) ? se.departments[0] : se.departments) as { name?: string } | null;
            return {
              ...se,
              session_name: sess?.name || '',
              class_name: cls?.name || '',
              department_name: dept?.name || null,
              _cur: Number(Boolean(sess?.is_current)),
              _start: sess?.start_date || sess?.name || '',
            };
          })
          .sort((a, b) => b._cur - a._cur || b._start.localeCompare(a._start));

        const enrollmentIds = enrollments.map((e) => String(e.id));
        const [pubRes, repRes, attRes, feeRes] = await Promise.all([
          enrollmentIds.length > 0
            ? admin
                .from('student_results')
                .select('enrollment_id, term_id, subject_id, ca1, ca2, exam, total, grade, remark, updated_at, subjects(name, code)')
                .in('enrollment_id', enrollmentIds)
                .eq('status', 'published')
            : Promise.resolve({ data: [] }),
          enrollmentIds.length > 0
            ? admin.from('term_reports').select('*').in('enrollment_id', enrollmentIds)
            : Promise.resolve({ data: [] }),
          enrollmentIds.length > 0
            ? admin.from('attendance_records').select('term_id, status').in('enrollment_id', enrollmentIds)
            : Promise.resolve({ data: [] }),
          enrollmentIds.length > 0
            ? admin
                .from('student_fees')
                .select('id, enrollment_id, amount_due, amount_paid, status, updated_at, fee_categories(name)')
                .in('enrollment_id', enrollmentIds)
                .order('updated_at', { ascending: false })
            : Promise.resolve({ data: [] }),
        ]);

        const publishedResults = (pubRes.data || [])
          .map((sr) => {
            const sub = (Array.isArray(sr.subjects) ? sr.subjects[0] : sr.subjects) as { name?: string; code?: string } | null;
            return {
              enrollment_id: sr.enrollment_id,
              term_id: sr.term_id,
              subject_id: sr.subject_id,
              subject_name: sub?.name || '',
              subject_code: sub?.code || '',
              ca1: Number(sr.ca1),
              ca2: Number(sr.ca2),
              exam: Number(sr.exam),
              total: Number(sr.total),
              grade: sr.grade,
              remark: sr.remark,
              updated_at: sr.updated_at,
            };
          })
          .sort((a, b) => a.subject_name.localeCompare(b.subject_name));

        const attMap = new Map<string, { term_id: string; present_days: number; absent_days: number; late_days: number; total_days: number }>();
        for (const ar of attRes.data || []) {
          const tid = String(ar.term_id);
          const entry = attMap.get(tid) || { term_id: tid, present_days: 0, absent_days: 0, late_days: 0, total_days: 0 };
          entry.total_days += 1;
          if (ar.status === 'present') entry.present_days += 1;
          else if (ar.status === 'absent') entry.absent_days += 1;
          else if (ar.status === 'late') entry.late_days += 1;
          attMap.set(tid, entry);
        }

        const fees = (feeRes.data || []).map((sf) => {
          const fc = (Array.isArray(sf.fee_categories) ? sf.fee_categories[0] : sf.fee_categories) as { name?: string } | null;
          return {
            id: sf.id,
            enrollment_id: sf.enrollment_id,
            amount_due: Number(sf.amount_due),
            amount_paid: Number(sf.amount_paid),
            status: sf.status,
            updated_at: sf.updated_at,
            category_name: fc?.name || '',
          };
        });

        return {
          relationship: link.relationship,
          profile: {
            ...sp,
            full_name: String(sp.full_name || ''),
            photo_url: resolvedPhoto,
          } as Record<string, unknown>,
          enrollments,
          publishedResults,
          termReports: (repRes.data || []).map((tr) => ({
            ...tr,
            promotion_confirmed: b2n(tr.promotion_confirmed),
          })),
          attendanceSummary: Array.from(attMap.values()),
          fees,
        };
      })
    );

    return {
      children: children.sort((a, b) =>
        String(a.profile.full_name || '').localeCompare(String(b.profile.full_name || ''))
      ),
      terms: sortTermsCanonical(
        (termsRes.data || []).map((t) => ({
          ...t,
          is_current: b2n(t.is_current),
          is_closed: b2n(t.is_closed),
        }))
      ),
      classAverages,
      promotionThreshold: Number(academicSettings.promotion_threshold ?? 50),
      announcements: annRes.data || [],
      schoolProfile: content.school_profile || {},
      contactInfo: content.contact_info || {},
    };
  }

  async getAttendance(
    actor: AuthUser,
    query: { sessionId: string; termId: string; classId: string; date: string }
  ): Promise<{ date: string; rows: Array<Record<string, unknown>> }> {
    if (!query.sessionId || !query.termId || !query.classId) {
      throw new HttpError(400, 'Session, term, and class are required.');
    }
    if (actor.role === 'teacher' && !(await this.isTeacherAssigned(actor.id, query.classId))) {
      throw new HttpError(403, 'You are not assigned to this class.');
    }

    const admin = getSupabaseAdmin();
    const { data: enrollments, error } = await admin
      .from('student_enrollments')
      .select('id, student_profiles!inner(reg_number, full_name)')
      .eq('session_id', query.sessionId)
      .eq('class_id', query.classId);
    if (error) throw new HttpError(500, error.message);

    const ids = (enrollments || []).map((e) => String(e.id));
    const { data: recs } =
      ids.length > 0
        ? await admin.from('attendance_records').select('id, enrollment_id, status').in('enrollment_id', ids).eq('attendance_date', query.date)
        : { data: [] };
    const recMap = new Map((recs || []).map((r) => [String(r.enrollment_id), r]));

    const rows = (enrollments || [])
      .map((e) => {
        const sp = (Array.isArray(e.student_profiles) ? e.student_profiles[0] : e.student_profiles) as {
          reg_number: string;
          full_name: string;
        };
        const ar = recMap.get(String(e.id));
        return {
          enrollment_id: e.id,
          reg_number: sp.reg_number,
          full_name: sp.full_name,
          status: ar?.status || 'present',
          record_id: ar?.id || null,
        };
      })
      .sort((a, b) => a.full_name.localeCompare(b.full_name));

    return { date: query.date, rows };
  }

  async saveAttendance(actor: AuthUser, payload: Record<string, unknown>): Promise<void> {
    const { class_id, term_id, date, records } = payload;
    if (!class_id || !term_id || !date || !Array.isArray(records)) {
      throw new HttpError(400, 'Class, term, date, and attendance records are required.');
    }
    if (actor.role === 'teacher' && !(await this.isTeacherAssigned(actor.id, String(class_id)))) {
      throw new HttpError(403, 'Unauthorized class.');
    }

    const admin = getSupabaseAdmin();
    const { data: termExists } = await admin.from('academic_terms').select('id').eq('id', String(term_id)).maybeSingle();
    if (!termExists) {
      throw new HttpError(404, 'Selected academic term not found.');
    }

    const recordIds = (records as Array<{ enrollment_id: string }>).map((r) => String(r.enrollment_id || ''));
    if (recordIds.length > 0) {
      const { data: validEnrs } = await admin
        .from('student_enrollments')
        .select('id')
        .in('id', recordIds)
        .eq('class_id', String(class_id));
      const validSet = new Set((validEnrs || []).map((e) => String(e.id)));
      for (const rid of recordIds) {
        if (!rid || !validSet.has(rid)) {
          throw new HttpError(400, `Enrollment ${rid} does not belong to the selected class.`);
        }
      }
    }

    const validRows = (records as Array<{ enrollment_id: string; status: string }>)
      .filter((r) => ['present', 'absent', 'late', 'excused'].includes(r.status))
      .map((r) => ({
        id: crypto.randomUUID(),
        enrollment_id: r.enrollment_id,
        term_id: String(term_id),
        attendance_date: String(date),
        status: r.status,
        recorded_by: actor.id,
      }));

    if (validRows.length > 0) {
      const { error } = await admin.from('attendance_records').upsert(validRows, { onConflict: 'enrollment_id,attendance_date' });
      if (error) throw new HttpError(500, error.message);
    }
  }

  async getFees(sessionId: string): Promise<{ categories: Array<Record<string, unknown>>; studentFees: Array<Record<string, unknown>> }> {
    const admin = getSupabaseAdmin();
    let catQuery = admin.from('fee_categories').select('*, classes(name)').order('created_at', { ascending: false });
    if (sessionId) catQuery = catQuery.eq('session_id', sessionId);

    const [catRes, sfRes] = await Promise.all([
      catQuery,
      admin
        .from('student_fees')
        .select('*, fee_categories!inner(name), student_enrollments!inner(student_profiles!inner(full_name, reg_number), classes!inner(name))')
        .order('updated_at', { ascending: false })
        .limit(200),
    ]);

    const categories = (catRes.data || []).map((fc) => {
      const cls = (Array.isArray(fc.classes) ? fc.classes[0] : fc.classes) as { name?: string } | null;
      return { ...fc, amount: Number(fc.amount), class_name: cls?.name || null };
    });

    const studentFees = (sfRes.data || []).map((sf) => {
      const fc = (Array.isArray(sf.fee_categories) ? sf.fee_categories[0] : sf.fee_categories) as { name?: string };
      const enr = (Array.isArray(sf.student_enrollments) ? sf.student_enrollments[0] : sf.student_enrollments) as {
        student_profiles: { full_name?: string; reg_number?: string } | Array<{ full_name?: string; reg_number?: string }>;
        classes: { name?: string } | Array<{ name?: string }>;
      };
      const sp = Array.isArray(enr.student_profiles) ? enr.student_profiles[0] : enr.student_profiles;
      const cls = Array.isArray(enr.classes) ? enr.classes[0] : enr.classes;
      return {
        ...sf,
        amount_due: Number(sf.amount_due),
        amount_paid: Number(sf.amount_paid),
        category_name: fc?.name || '',
        full_name: sp?.full_name || '',
        reg_number: sp?.reg_number || '',
        class_name: cls?.name || '',
      };
    });

    return { categories, studentFees };
  }

  async createFeeCategory(actor: AuthUser, payload: Record<string, unknown>): Promise<{ id: string }> {
    const { name, amount, class_id, session_id } = payload;
    const numAmount = Number(amount);
    if (!name || Number.isNaN(numAmount) || numAmount < 0 || !session_id) {
      throw new HttpError(400, 'Fee name, valid amount, and session are required.');
    }

    const admin = getSupabaseAdmin();
    const catId = crypto.randomUUID();
    const { error: catErr } = await admin.from('fee_categories').insert({
      id: catId,
      name: String(name).trim(),
      amount: numAmount,
      class_id: typeof class_id === 'string' && class_id ? class_id : null,
      session_id: String(session_id),
    });
    if (catErr) throw new HttpError(500, catErr.message);

    let enrQuery = admin.from('student_enrollments').select('id').eq('session_id', String(session_id));
    if (typeof class_id === 'string' && class_id) enrQuery = enrQuery.eq('class_id', class_id);
    const { data: enrollments } = await enrQuery;

    if (enrollments && enrollments.length > 0) {
      const { error: sfErr } = await admin.from('student_fees').upsert(
        enrollments.map((en) => ({
          id: crypto.randomUUID(),
          enrollment_id: en.id,
          fee_category_id: catId,
          amount_due: numAmount,
          amount_paid: 0,
          status: 'unpaid',
        })),
        { onConflict: 'enrollment_id,fee_category_id', ignoreDuplicates: true }
      );
      if (sfErr) throw new HttpError(500, sfErr.message);
    }

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'CREATE_FEE_CATEGORY',
      entityType: 'fee_category',
      entityId: catId,
      details: `${name} - NGN ${numAmount}`,
    });

    return { id: catId };
  }

  async updateStudentFee(actor: AuthUser, id: string, amountPaid: unknown): Promise<{ ok: boolean; status: string }> {
    const paid = Number(amountPaid);
    const admin = getSupabaseAdmin();
    const { data: existing } = await admin.from('student_fees').select('*').eq('id', id).maybeSingle();
    if (!existing || Number.isNaN(paid) || paid < 0) {
      throw new HttpError(400, 'Invalid fee payment record.');
    }

    const status = paid >= Number(existing.amount_due) ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
    const { error } = await admin
      .from('student_fees')
      .update({ amount_paid: paid, status, updated_at: new Date().toISOString() })
      .eq('id', existing.id);
    if (error) throw new HttpError(500, error.message);

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_FEE_PAYMENT',
      entityType: 'student_fee',
      entityId: String(existing.id),
      details: `Paid ${paid} (${status})`,
    });

    return { ok: true, status };
  }

  async listAllAnnouncements(): Promise<Array<Record<string, unknown>>> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('announcements')
      .select('*')
      .order('publish_date', { ascending: false })
      .order('created_at', { ascending: false });
    if (error) throw new HttpError(500, error.message);
    return data || [];
  }

  async createAnnouncement(actor: AuthUser, payload: Record<string, unknown>): Promise<{ id: string }> {
    const { title, summary, body, category, audience, status, publish_date, expiry_date } = payload;
    if (!title || !summary || !body) {
      throw new HttpError(400, 'Title, summary, and full body are required.');
    }
    const id = crypto.randomUUID();
    const cleanStatus = ['published', 'draft', 'archived'].includes(String(status)) ? String(status) : 'published';
    const cleanAudience = ['public', 'all_students', 'teachers', 'management'].includes(String(audience))
      ? String(audience)
      : 'public';
    const cleanCat = ['General', 'Academic', 'Events', 'Admissions', 'Important Dates'].includes(String(category))
      ? String(category)
      : 'General';

    const admin = getSupabaseAdmin();
    const { error } = await admin.from('announcements').insert({
      id,
      title: String(title).trim(),
      summary: String(summary).trim(),
      body: String(body).trim(),
      category: cleanCat,
      audience: cleanAudience,
      status: cleanStatus,
      publish_date: typeof publish_date === 'string' && publish_date ? publish_date : new Date().toISOString().slice(0, 10),
      expiry_date: typeof expiry_date === 'string' && expiry_date ? expiry_date : null,
      author_id: actor.id,
    });
    if (error) throw new HttpError(500, error.message);

    if (cleanStatus === 'published') {
      bumpInProcessVersion();
    }
    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'CREATE_ANNOUNCEMENT',
      entityType: 'announcement',
      entityId: id,
      details: String(title).trim(),
    });
    return { id };
  }

  async updateAnnouncement(_actor: AuthUser, id: string, payload: Record<string, unknown>): Promise<void> {
    const admin = getSupabaseAdmin();
    const { data: existing } = await admin.from('announcements').select('*').eq('id', id).maybeSingle();
    if (!existing) {
      throw new HttpError(404, 'Announcement not found.');
    }
    const { error } = await admin
      .from('announcements')
      .update({
        title: (payload.title as string) ?? existing.title,
        summary: (payload.summary as string) ?? existing.summary,
        body: (payload.body as string) ?? existing.body,
        category: (payload.category as string) ?? existing.category,
        audience: (payload.audience as string) ?? existing.audience,
        status: (payload.status as string) ?? existing.status,
        publish_date: (payload.publish_date as string) ?? existing.publish_date,
        expiry_date: (payload.expiry_date as string | null) ?? existing.expiry_date,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id);
    if (error) throw new HttpError(500, error.message);
    bumpInProcessVersion();
  }

  async addGalleryImage(actor: AuthUser, payload: Record<string, unknown>): Promise<{ id: string }> {
    const { title, description, category, image_url, is_featured } = payload;
    if (!title || !description || !category || !image_url) {
      throw new HttpError(400, 'Title, description, category, and image are required.');
    }
    const id = crypto.randomUUID();
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('gallery_images').insert({
      id,
      title: String(title).trim(),
      description: String(description).trim(),
      category: String(category).trim(),
      image_url: String(image_url).trim(),
      is_featured: Boolean(is_featured),
      uploaded_by: actor.id,
    });
    if (error) throw new HttpError(500, error.message);

    bumpInProcessVersion();
    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'ADD_GALLERY_IMAGE',
      entityType: 'gallery_image',
      entityId: id,
      details: String(title).trim(),
    });
    return { id };
  }

  async updateGalleryImage(actor: AuthUser, id: string, payload: Record<string, unknown>): Promise<void> {
    const admin = getSupabaseAdmin();
    const { data: existingRow } = await admin.from('gallery_images').select('*').eq('id', id).maybeSingle();
    const canonicalFallback = NEW_LAB_FACILITY_GALLERY_ITEMS.find((item) => item.id === id);

    if (!existingRow && !canonicalFallback) {
      throw new HttpError(404, 'Gallery photograph not found.');
    }

    const base = existingRow || canonicalFallback!;
    const nextTitle =
      typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim() : String(base.title || '');
    const nextDesc =
      typeof payload.description === 'string' && payload.description.trim()
        ? payload.description.trim()
        : String(base.description || '');
    const nextCat =
      typeof payload.category === 'string' && payload.category.trim()
        ? payload.category.trim()
        : String(base.category || '');
    const nextUrl =
      typeof payload.image_url === 'string' && payload.image_url.trim()
        ? payload.image_url.trim()
        : String(base.image_url || '');
    const nextFeatured =
      payload.is_featured !== undefined ? Boolean(payload.is_featured) : Boolean(b2n(base.is_featured));

    if (!nextTitle || !nextDesc || !nextCat || !nextUrl) {
      throw new HttpError(400, 'Title, description, category, and image are required.');
    }

    if (existingRow) {
      const oldUrl = String(existingRow.image_url || '');
      if (oldUrl && oldUrl !== nextUrl) {
        const cfg = getSupabaseConfig();
        const publicMarker = `/storage/v1/object/public/${PUBLIC_MEDIA_BUCKET}/`;
        const idx = oldUrl.indexOf(publicMarker);
        if (cfg.url && idx !== -1) {
          const objectPath = oldUrl.slice(idx + publicMarker.length);
          if (objectPath) {
            await admin.storage.from(PUBLIC_MEDIA_BUCKET).remove([objectPath]).catch(() => undefined);
          }
        }
      }
      const { error } = await admin
        .from('gallery_images')
        .update({
          title: nextTitle,
          description: nextDesc,
          category: nextCat,
          image_url: nextUrl,
          is_featured: nextFeatured,
        })
        .eq('id', id);
      if (error) throw new HttpError(500, error.message);
    } else {
      const { error } = await admin.from('gallery_images').upsert(
        {
          id,
          title: nextTitle,
          description: nextDesc,
          category: nextCat,
          image_url: nextUrl,
          is_featured: nextFeatured,
          uploaded_by: actor.id,
          created_at: canonicalFallback!.created_at,
        },
        { onConflict: 'id' }
      );
      if (error) throw new HttpError(500, error.message);
    }

    bumpInProcessVersion();
    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_GALLERY_IMAGE',
      entityType: 'gallery_image',
      entityId: id,
      details: nextTitle,
    });
  }

  async deleteGalleryImage(id: string): Promise<void> {
    const admin = getSupabaseAdmin();
    const { data: existing } = await admin.from('gallery_images').select('image_url').eq('id', id).maybeSingle();
    if (existing?.image_url) {
      const cfg = getSupabaseConfig();
      const publicMarker = `/storage/v1/object/public/${PUBLIC_MEDIA_BUCKET}/`;
      const idx = String(existing.image_url).indexOf(publicMarker);
      if (cfg.url && idx !== -1) {
        const objectPath = String(existing.image_url).slice(idx + publicMarker.length);
        if (objectPath) {
          await admin.storage.from(PUBLIC_MEDIA_BUCKET).remove([objectPath]);
        }
      }
    }
    const { error } = await admin.from('gallery_images').delete().eq('id', id);
    if (error) throw new HttpError(500, error.message);

    if (CANONICAL_GALLERY_ID_SET.has(id)) {
      const { data: existingDismissed } = await admin
        .from('website_content')
        .select('value')
        .eq('key', 'dismissed_gallery_ids')
        .maybeSingle();
      const ids = Array.isArray(existingDismissed?.value)
        ? existingDismissed.value.map((x) => String(x))
        : [];
      if (!ids.includes(id)) {
        ids.push(id);
        await admin.from('website_content').upsert(
          { key: 'dismissed_gallery_ids', value: ids, updated_at: new Date().toISOString() },
          { onConflict: 'key' }
        );
      }
    }

    bumpInProcessVersion();
  }

  async updateWebsiteContent(actor: AuthUser, key: string, value: unknown): Promise<void> {
    const allowedKeys = [
      'school_profile',
      'about_content',
      'management_profiles',
      'facilities',
      'contact_info',
      'academic_settings',
    ];
    if (!allowedKeys.includes(key)) {
      throw new HttpError(400, 'Invalid website content key.');
    }

    const admin = getSupabaseAdmin();
    const { error } = await admin.from('website_content').upsert(
      { key, value, updated_at: new Date().toISOString() },
      { onConflict: 'key' }
    );
    if (error) throw new HttpError(500, error.message);

    bumpInProcessVersion();
    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_WEBSITE_CONTENT',
      entityType: 'website_content',
      entityId: key,
    });
  }

  async updateGradingScales(actor: AuthUser, scales: unknown): Promise<void> {
    const validated = validateGradingScales(scales);
    const admin = getSupabaseAdmin();

    const { error: rpcErr } = await admin.rpc('replace_grading_scales', {
      p_scales: validated,
    });

    if (rpcErr) {
      const code = (rpcErr as { code?: string }).code;
      if (code !== 'PGRST202' && code !== '42883') {
        throw new HttpError(400, formatSupabaseError(rpcErr));
      }

      // Safe fallback with backup-and-restore guard if Migration 006 has not been applied yet
      const { data: backupRows, error: backupErr } = await admin
        .from('grading_scales')
        .select('id, grade, min_score, max_score, remark, sort_order');
      if (backupErr) {
        throw new HttpError(500, formatSupabaseError(backupErr));
      }

      const { error: delErr } = await admin.from('grading_scales').delete().neq('id', '');
      if (delErr) {
        throw new HttpError(500, formatSupabaseError(delErr));
      }

      const rows = validated.map((s, idx) => ({
        id: crypto.randomUUID(),
        grade: s.grade,
        min_score: s.min_score,
        max_score: s.max_score,
        remark: s.remark,
        sort_order: idx + 1,
      }));
      const { error: insErr } = await admin.from('grading_scales').insert(rows);
      if (insErr) {
        if (backupRows && backupRows.length > 0) {
          await admin.from('grading_scales').insert(backupRows).then(() => undefined, () => undefined);
        }
        throw new HttpError(500, formatSupabaseError(insErr));
      }
    }

    await this.recordAudit({
      actorUserId: actor.id,
      actorName: actor.full_name,
      actorRole: actor.role,
      action: 'UPDATE_GRADING_SCALE',
      entityType: 'grading_scales',
      details: `${validated.length} grade bands configured`,
    });
  }

  async listEnquiries(): Promise<Array<Record<string, unknown>>> {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('admission_enquiries')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw new HttpError(500, error.message);
    return data || [];
  }

  async updateEnquiryStatus(id: string, status: string): Promise<void> {
    if (!['new', 'contacted', 'enrolled', 'archived'].includes(status)) {
      throw new HttpError(400, 'Invalid enquiry status.');
    }
    const admin = getSupabaseAdmin();
    const { error } = await admin.from('admission_enquiries').update({ status }).eq('id', id);
    if (error) throw new HttpError(500, error.message);
  }

  async listAuditLogs(q: string): Promise<Array<Record<string, unknown>>> {
    const admin = getSupabaseAdmin();
    let query = admin.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(200);
    if (q) {
      const safeQ = q.replace(/[%_,().\\]/g, '').trim();
      if (safeQ) {
        query = query.or(`actor_name.ilike.%${safeQ}%,action.ilike.%${safeQ}%,details.ilike.%${safeQ}%`);
      }
    }
    const { data, error } = await query;
    if (error) throw new HttpError(500, error.message);
    return data || [];
  }
}
