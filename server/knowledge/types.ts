/**
 * Core Types for the Scalable Al-Ameen School Knowledge & Retrieval System.
 * Organizes school knowledge across 20 distinct categories (A through T)
 * with strict verification states, audience access control, and dynamic retrieval fields.
 */

export type KnowledgeCategory =
  | 'A_IDENTITY'
  | 'B_ADMISSIONS'
  | 'C_ACADEMICS'
  | 'D_CLASSES_SUBJECTS'
  | 'E_EXAMINATIONS'
  | 'F_STUDENT_AFFAIRS'
  | 'G_PARENTS'
  | 'H_STAFF'
  | 'I_ADMIN_POLICIES'
  | 'J_FEES'
  | 'K_FACILITIES'
  | 'L_EXTRACURRICULAR'
  | 'M_NEWS'
  | 'N_PORTAL_GUIDANCE'
  | 'O_ACCOUNT_ACCESS'
  | 'P_CONTACT'
  | 'Q_FAQS'
  | 'R_CALENDAR'
  | 'S_CAREER_GUIDANCE'
  | 'T_SCHOOL_SPECIFIC';

export const CATEGORY_LABELS: Record<KnowledgeCategory, string> = {
  A_IDENTITY: 'School Identity & General Information',
  B_ADMISSIONS: 'Admissions & Enrolment',
  C_ACADEMICS: 'Academic Programmes & Curriculum',
  D_CLASSES_SUBJECTS: 'Classes, Subjects & Departments',
  E_EXAMINATIONS: 'Examinations, Assessment & Grading',
  F_STUDENT_AFFAIRS: 'Student Affairs & Support',
  G_PARENTS: 'Parent & Guardian Information',
  H_STAFF: 'Teacher & Staff Information',
  I_ADMIN_POLICIES: 'School Administration & Published Policies',
  J_FEES: 'School Fees & Bursary Guidance',
  K_FACILITIES: 'Campus Facilities & Infrastructure',
  L_EXTRACURRICULAR: 'Extracurricular Activities & Events',
  M_NEWS: 'School News & Announcements',
  N_PORTAL_GUIDANCE: 'School Portal & Website Guidance',
  O_ACCOUNT_ACCESS: 'Account Access & Troubleshooting',
  P_CONTACT: 'Contact Information & Enquiries',
  Q_FAQS: 'Frequently Asked Questions',
  R_CALENDAR: 'School Calendar & Important Dates',
  S_CAREER_GUIDANCE: 'Career Guidance & Department Selection',
  T_SCHOOL_SPECIFIC: 'School Heritage & Distinctives',
};

export type VerificationStatus = 'verified' | 'pending' | 'archived' | 'unavailable';
export type AudienceVisibility = 'public' | 'student' | 'teacher' | 'admin' | 'all';

export interface KnowledgeRecord {
  id: string;
  category: KnowledgeCategory;
  categoryLabel: string;
  subcategory?: string;
  title: string;
  content: string;
  keywords: string[];
  alternativeQuestions: string[];
  sourceRef: string;
  verificationStatus: VerificationStatus;
  audience: AudienceVisibility;
  route?: string;
  actionLabel?: string;
  lastVerifiedDate: string;
  updatedAt: string;
  version: number;
  metadata?: Record<string, unknown>;
}

export interface RetrievalQuery {
  rawMessage: string;
  normalizedMessage: string;
  tokens: string[];
  detectedCategories?: KnowledgeCategory[];
  audience?: AudienceVisibility;
  conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
  contextCategories?: KnowledgeCategory[];
  limit?: number;
}

export interface ScoredKnowledgeRecord {
  record: KnowledgeRecord;
  score: number;
  matchReasons: string[];
}

export interface RetrievalResult {
  records: KnowledgeRecord[];
  topCategories: KnowledgeCategory[];
  primaryRecord?: KnowledgeRecord;
  relevanceConfidence: number; // 0.0 to 1.0
  hasDirectMatch: boolean;
  isInformationAvailable: boolean;
  suggestedAction?: {
    label: string;
    route: string;
  };
}
