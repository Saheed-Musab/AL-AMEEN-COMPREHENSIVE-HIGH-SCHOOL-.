export type UserRole = 'super_admin' | 'admin' | 'principal' | 'teacher' | 'student' | 'parent';

export interface AuthUser {
  id: string;
  email: string | null;
  reg_number: string | null;
  full_name: string;
  phone: string | null;
  role: UserRole;
  status: 'active' | 'pending' | 'suspended';
  must_change_password: number;
}

export interface SchoolProfileContent {
  name: string;
  location: string;
  motto: string;
  welcome_headline: string;
  welcome_message: string;
  hero_image_url: string;
  hero_image_caption: string;
}

export interface AboutContent {
  history: string;
  philosophy: string;
  mission: string;
  vision: string;
  values: string[];
  academic_standards: string;
  discipline_policy: string;
  extracurricular: string;
}

export interface ManagementProfile {
  role: 'Proprietor' | 'Principal' | 'Vice Principal' | string;
  name: string;
  qualifications: string;
  message: string;
  photo_url: string;
}

export interface FacilityItem {
  id: string;
  title: string;
  description: string;
  image_url: string;
  category: string;
}

export interface ContactInfo {
  address: string;
  phone: string;
  email: string;
  whatsapp_number: string;
  facebook_url: string;
  map_url?: string;
  map_query: string;
}

export interface AcademicSettings {
  promotion_threshold: number;
  show_class_average_on_report: boolean;
  attendance_enabled: boolean;
  ca1_max: number;
  ca2_max: number;
  exam_max: number;
}

export interface WebsiteContentBundle {
  school_profile: SchoolProfileContent;
  about_content: AboutContent;
  management_profiles: ManagementProfile[];
  facilities: FacilityItem[];
  contact_info: ContactInfo;
  academic_settings: AcademicSettings;
}

export interface AnnouncementItem {
  id: string;
  title: string;
  summary: string;
  body: string;
  category: string;
  audience: string;
  status?: string;
  publish_date: string;
  expiry_date?: string | null;
}

export interface GalleryImageItem {
  id: string;
  title: string;
  description: string;
  category: string;
  image_url: string;
  is_featured: number;
  created_at?: string;
}

export interface SchoolClass {
  id: string;
  name: string;
  level: 'Junior' | 'Senior';
  sort_order: number;
  accepts_admission: number;
}

export interface Department {
  id: string;
  name: string;
  description: string;
}

export interface ClassSubjectMapping {
  class_id: string;
  department_id: string | null;
  subject_id: string;
  code: string;
  subject_name: string;
}

export interface PublicBootstrapData {
  content: WebsiteContentBundle;
  announcements: AnnouncementItem[];
  gallery: GalleryImageItem[];
  classes: SchoolClass[];
  departments: Department[];
  classSubjects: ClassSubjectMapping[];
  currentSession: { id: string; name: string; start_date: string | null; end_date: string | null } | null;
  currentTerm: { id: string; name: string; start_date: string | null; end_date: string | null } | null;
  needsAdminSetup: boolean;
}
