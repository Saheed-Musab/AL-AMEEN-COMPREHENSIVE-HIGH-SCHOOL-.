import crypto from 'node:crypto';
import { HttpError } from './media.ts';

export interface ValidatedPublicEnquiry {
  parent_name: string;
  phone: string;
  class_of_interest: string;
  message: string;
  channel: 'web' | 'whatsapp';
}

export interface ValidatedSubjectInput {
  code: string;
  name: string;
}

export interface ValidatedGradingScaleRow {
  grade: string;
  min_score: number;
  max_score: number;
  remark: string;
}

const ALLOWED_ENQUIRY_KEYS = new Set([
  'parent_name',
  'phone',
  'class_of_interest',
  'message',
  'channel',
  'website',
]);

function stripControlChars(input: string): string {
  return input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function validatePublicEnquiryPayload(raw: unknown): ValidatedPublicEnquiry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'Invalid enquiry payload.');
  }
  const payload = raw as Record<string, unknown>;

  for (const key of Object.keys(payload)) {
    if (!ALLOWED_ENQUIRY_KEYS.has(key)) {
      throw new HttpError(400, `Unexpected field "${key}" in enquiry submission.`);
    }
  }

  // Honeypot anti-spam trap: automated bots that populate hidden "website" field are rejected
  if (typeof payload.website === 'string' && payload.website.trim().length > 0) {
    throw new HttpError(400, 'Enquiry submission could not be verified.');
  }

  const rawName = typeof payload.parent_name === 'string' ? stripControlChars(payload.parent_name).trim() : '';
  const rawPhone = typeof payload.phone === 'string' ? stripControlChars(payload.phone).trim() : '';
  const rawClass = typeof payload.class_of_interest === 'string' ? stripControlChars(payload.class_of_interest).trim() : '';
  const rawMessage = typeof payload.message === 'string' ? stripControlChars(payload.message).trim() : '';

  if (payload.channel !== undefined && payload.channel !== 'web' && payload.channel !== 'whatsapp') {
    throw new HttpError(400, 'Invalid enquiry channel.');
  }
  const channel: 'web' | 'whatsapp' = payload.channel === 'whatsapp' ? 'whatsapp' : 'web';

  if (rawName.length < 2 || rawName.length > 120) {
    throw new HttpError(400, 'Full name must be between 2 and 120 characters.');
  }

  if (rawClass.length < 2 || rawClass.length > 40 || !/^[A-Za-z0-9 &()/-]{2,40}$/.test(rawClass)) {
    throw new HttpError(400, 'Please select a valid class of interest or enquiry topic.');
  }

  if (rawMessage.length < 5 || rawMessage.length > 1000) {
    throw new HttpError(400, 'Enquiry message must be between 5 and 1000 characters.');
  }

  if (channel === 'web' && !rawPhone) {
    throw new HttpError(400, 'Phone number is required.');
  }
  if (rawPhone) {
    const digitsOnly = rawPhone.replace(/\D/g, '');
    if (rawPhone.length > 25 || !/^[+()\d\s-]+$/.test(rawPhone) || digitsOnly.length < 7 || digitsOnly.length > 16) {
      throw new HttpError(400, 'Please enter a valid phone number.');
    }
  }

  return {
    parent_name: rawName,
    phone: rawPhone || 'Not provided',
    class_of_interest: rawClass,
    message: rawMessage,
    channel,
  };
}

export function escapePostgrestLike(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/**
 * Normalizes an email address for consistent lookup and storage without restricting providers or domains.
 */
export function normalizeEmail(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

/**
 * Validates standard email syntax for any legitimate provider or custom domain (linear-time, ReDoS-safe).
 */
export function isValidEmailAddress(email: string): boolean {
  const value = email.trim();
  if (!value || value.length > 254 || /\s/.test(value)) return false;

  const atIdx = value.indexOf('@');
  if (atIdx <= 0 || atIdx !== value.lastIndexOf('@')) return false;

  const local = value.slice(0, atIdx);
  const domain = value.slice(atIdx + 1);
  if (local.length > 64 || domain.length > 253) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false;

  const labels = domain.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!label || label.length > 63) return false;
    if (label.startsWith('-') || label.endsWith('-')) return false;
    if (!/^[A-Za-z0-9-]+$/.test(label)) return false;
  }

  const tld = labels[labels.length - 1];
  return /^[A-Za-z]{2,}$/.test(tld);
}

export function validateSubjectInput(rawCode: unknown, rawName: unknown): ValidatedSubjectInput {
  const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
  const name = typeof rawName === 'string' ? stripControlChars(rawName).trim() : '';

  if (!code || code.length > 12 || !/^[A-Z0-9][A-Z0-9-]{0,11}$/.test(code)) {
    throw new HttpError(
      400,
      'Subject code must be 1 to 12 letters/numbers (hyphens allowed, e.g. MTH or CSC-1).'
    );
  }

  if (
    name.length < 2 ||
    name.length > 80 ||
    /[%_\\]/.test(name) ||
    !/^[A-Za-z0-9 &/'()-]{2,80}$/.test(name)
  ) {
    throw new HttpError(
      400,
      'Subject name must be 2 to 80 standard characters without wildcards or backslashes.'
    );
  }

  return { code, name };
}

export function validateGradingScales(scales: unknown): ValidatedGradingScaleRow[] {
  if (!Array.isArray(scales) || scales.length === 0) {
    throw new HttpError(400, 'At least one valid grading scale row is required.');
  }
  if (scales.length > 20) {
    throw new HttpError(400, 'Too many grading scale rows (maximum 20).');
  }

  const normalized: ValidatedGradingScaleRow[] = [];
  const seenGrades = new Set<string>();

  for (let i = 0; i < scales.length; i++) {
    const item = scales[i];
    if (!item || typeof item !== 'object') {
      throw new HttpError(400, `Invalid grading scale entry at row ${i + 1}.`);
    }
    const row = item as Record<string, unknown>;
    const grade = typeof row.grade === 'string' ? stripControlChars(row.grade).trim() : '';
    const remark = typeof row.remark === 'string' ? stripControlChars(row.remark).trim() : '';
    const minScore = Number(row.min_score);
    const maxScore = Number(row.max_score);

    if (!grade || grade.length > 12) {
      throw new HttpError(400, `Grade label is required (1–12 characters) at row ${i + 1}.`);
    }
    if (!remark || remark.length > 80) {
      throw new HttpError(400, `Remark is required (1–80 characters) at row ${i + 1}.`);
    }
    if (!Number.isInteger(minScore) || !Number.isInteger(maxScore)) {
      throw new HttpError(400, `Score bounds for ${grade} must be whole numbers.`);
    }
    if (minScore < 0 || maxScore > 100 || minScore > maxScore) {
      throw new HttpError(
        400,
        `Score bounds for ${grade} must satisfy 0 <= min_score <= max_score <= 100.`
      );
    }

    const gradeKey = grade.toLowerCase();
    if (seenGrades.has(gradeKey)) {
      throw new HttpError(400, `Duplicate grade label "${grade}" is not allowed.`);
    }
    seenGrades.add(gradeKey);

    normalized.push({
      grade,
      min_score: minScore,
      max_score: maxScore,
      remark,
    });
  }

  const sorted = [...normalized].sort((a, b) => a.min_score - b.min_score || a.max_score - b.max_score);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (curr.min_score <= prev.max_score) {
      throw new HttpError(
        400,
        `Score range overlap detected between ${prev.grade} (${prev.min_score}–${prev.max_score}) and ${curr.grade} (${curr.min_score}–${curr.max_score}).`
      );
    }
  }

  return normalized;
}

const VALID_AUDIENCES = new Set(['public', 'student', 'teacher', 'admin', 'all']);
const VALID_STATUSES = new Set(['verified', 'pending', 'archived', 'unavailable']);
const VALID_CATEGORIES = new Set([
  'A_IDENTITY',
  'B_ADMISSIONS',
  'C_ACADEMICS',
  'D_CLASSES_SUBJECTS',
  'E_EXAMINATIONS',
  'F_STUDENT_AFFAIRS',
  'G_PARENTS',
  'H_STAFF',
  'I_ADMIN_POLICIES',
  'J_FEES',
  'K_FACILITIES',
  'L_EXTRACURRICULAR',
  'M_NEWS',
  'N_PORTAL_GUIDANCE',
  'O_ACCOUNT_ACCESS',
  'P_CONTACT',
  'Q_FAQS',
  'R_CALENDAR',
  'S_CAREER_GUIDANCE',
  'T_SCHOOL_SPECIFIC',
]);

export interface ValidatedKnowledgeRecordInput {
  id: string;
  category: string;
  title: string;
  content: string;
  subcategory?: string;
  keywords: string[];
  alternativeQuestions: string[];
  route?: string;
  actionLabel?: string;
  sourceRef?: string;
  verificationStatus: 'verified' | 'pending' | 'archived' | 'unavailable';
  audience: 'public' | 'student' | 'teacher' | 'admin' | 'all';
}

export function validateKnowledgeRecordPayload(raw: unknown): ValidatedKnowledgeRecordInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'Invalid knowledge record payload.');
  }

  const p = raw as Record<string, unknown>;

  const id = typeof p.id === 'string' ? p.id.trim() : '';
  if (!id || id.length > 64 || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
    throw new HttpError(400, 'Record ID must be 1–64 characters containing only letters, numbers, hyphens, and underscores.');
  }

  const category = typeof p.category === 'string' ? p.category.trim() : '';
  if (!VALID_CATEGORIES.has(category)) {
    throw new HttpError(400, 'Invalid knowledge category. Must match one of the 20 approved categories (A–T).');
  }

  const title = typeof p.title === 'string' ? stripControlChars(p.title).trim() : '';
  if (title.length < 2 || title.length > 150) {
    throw new HttpError(400, 'Record title must be between 2 and 150 characters.');
  }

  const content = typeof p.content === 'string' ? stripControlChars(p.content).trim() : '';
  if (content.length < 5 || content.length > 5000) {
    throw new HttpError(400, 'Record content must be between 5 and 5,000 characters.');
  }

  let subcategory: string | undefined;
  if (typeof p.subcategory === 'string' && p.subcategory.trim()) {
    subcategory = stripControlChars(p.subcategory).trim().slice(0, 80);
  }

  const keywords: string[] = [];
  if (Array.isArray(p.keywords)) {
    for (const kw of p.keywords.slice(0, 30)) {
      if (typeof kw === 'string' && kw.trim()) {
        keywords.push(stripControlChars(kw).trim().slice(0, 50));
      }
    }
  }

  const alternativeQuestions: string[] = [];
  if (Array.isArray(p.alternativeQuestions)) {
    for (const q of p.alternativeQuestions.slice(0, 20)) {
      if (typeof q === 'string' && q.trim()) {
        alternativeQuestions.push(stripControlChars(q).trim().slice(0, 200));
      }
    }
  }

  let route: string | undefined;
  if (typeof p.route === 'string' && p.route.trim()) {
    const trimmedRoute = p.route.trim();
    if (!trimmedRoute.startsWith('/') || trimmedRoute.length > 80) {
      throw new HttpError(400, 'Route must start with "/" and be under 80 characters.');
    }
    route = trimmedRoute;
  }

  let actionLabel: string | undefined;
  if (typeof p.actionLabel === 'string' && p.actionLabel.trim()) {
    actionLabel = stripControlChars(p.actionLabel).trim().slice(0, 50);
  }

  let sourceRef: string | undefined;
  if (typeof p.sourceRef === 'string' && p.sourceRef.trim()) {
    sourceRef = stripControlChars(p.sourceRef).trim().slice(0, 120);
  }

  const status = typeof p.verificationStatus === 'string' ? p.verificationStatus.trim() : 'verified';
  if (!VALID_STATUSES.has(status)) {
    throw new HttpError(400, 'Invalid verification status. Must be verified, pending, archived, or unavailable.');
  }

  const audience = typeof p.audience === 'string' ? p.audience.trim() : 'public';
  if (!VALID_AUDIENCES.has(audience)) {
    throw new HttpError(400, 'Invalid audience. Must be public, student, teacher, admin, or all.');
  }

  return {
    id,
    category,
    title,
    content,
    subcategory,
    keywords,
    alternativeQuestions,
    route,
    actionLabel,
    sourceRef,
    verificationStatus: status as 'verified' | 'pending' | 'archived' | 'unavailable',
    audience: audience as 'public' | 'student' | 'teacher' | 'admin' | 'all',
  };
}
