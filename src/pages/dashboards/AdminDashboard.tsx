import React, { useEffect, useState } from 'react';
import {
  Activity,
  Award,
  BookOpen,
  Calendar,
  ClipboardCheck,
  Download,
  FileText,
  Globe,
  Image as ImageIcon,
  Layers,
  Megaphone,
  MessageSquare,
  Settings,
  Shield,
  UserCheck,
  Users,
  Wallet,
  Bot,
  Plus,
  Search,
  Tag,
  Trash2,
} from 'lucide-react';
import type { AuthUser, WebsiteContentBundle } from '../../types/school';
import { apiRequest, uploadPortalImage } from '../../lib/api';
import { DashboardLayout, type NavSection } from '../DashboardLayout';

interface AdminDashboardProps {
  user: AuthUser;
  onSignOut: () => void;
  onReturnWebsite: () => void;
  onContentChanged: () => void;
}

const GALLERY_CATEGORY_OPTIONS = [
  'Science Laboratory',
  'Computer Laboratory',
  'School Buildings and Environment',
  'Administrative Block',
  'Classrooms and Learning Facilities',
  'School Activities and Events',
  'Other School Facilities',
];

const FACILITY_CATEGORY_OPTIONS = [
  'Science Laboratory',
  'Computer Laboratory',
  'School Library',
  'Classrooms and Learning Facilities',
  'School Buildings and Environment',
  'Administrative Block',
  'Sports Facilities',
  'Assembly Hall',
  'Staff Room',
  'Other School Facilities',
];

const PORTRAIT_OR_ARCHIVE_TOKENS = [
  'images_3061cf35',
  '09d3b10d',
  'c58bdc62',
  'dfb1566a',
  '21bc41e9',
  '6a73dd81',
  '76531fbc',
  '41a47b32',
];

function getAdminCardImageClass(url: string): string {
  if (url.includes('images_3061cf35')) return 'bg-white object-contain p-2';
  if (PORTRAIT_OR_ARCHIVE_TOKENS.some((t) => url.includes(t))) return 'bg-slate-100 object-contain';
  return 'object-cover';
}

const SECTIONS: NavSection[] = [
  { id: 'overview', label: 'Overview', icon: <Activity className="h-4 w-4" /> },
  { id: 'students', label: 'Students & Promotion', icon: <Users className="h-4 w-4" /> },
  { id: 'teachers', label: 'Teachers & Assignments', icon: <UserCheck className="h-4 w-4" /> },
  { id: 'staff', label: 'Staff & Parents', icon: <Shield className="h-4 w-4" /> },
  { id: 'sessions', label: 'Sessions & Terms', icon: <Calendar className="h-4 w-4" /> },
  { id: 'subjects', label: 'Classes & Subjects', icon: <BookOpen className="h-4 w-4" /> },
  { id: 'results', label: 'Results & Approvals', icon: <ClipboardCheck className="h-4 w-4" /> },
  { id: 'announcements', label: 'Announcements', icon: <Megaphone className="h-4 w-4" /> },
  { id: 'gallery', label: 'Gallery Manager', icon: <ImageIcon className="h-4 w-4" /> },
  { id: 'website', label: 'Website Content', icon: <Globe className="h-4 w-4" /> },
  { id: 'enquiries', label: 'Admission Enquiries', icon: <MessageSquare className="h-4 w-4" /> },
  { id: 'fees', label: 'School Fees', icon: <Wallet className="h-4 w-4" /> },
  { id: 'logs', label: 'Audit Logs', icon: <FileText className="h-4 w-4" /> },
  { id: 'settings', label: 'Grading & Settings', icon: <Settings className="h-4 w-4" /> },
  { id: 'knowledge', label: 'SKU AI Knowledge', icon: <Bot className="h-4 w-4" /> },
];

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  user,
  onSignOut,
  onReturnWebsite,
  onContentChanged,
}) => {
  const [section, setSection] = useState('overview');
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  // Overview
  const [overview, setOverview] = useState<{
    metrics: Record<string, number>;
    currentSession: { id: string; name: string } | null;
    currentTerm: { id: string; name: string } | null;
    recentAnnouncements: Array<Record<string, unknown>>;
    recentLogs: Array<Record<string, unknown>>;
  } | null>(null);

  // Meta
  const [meta, setMeta] = useState<{
    sessions: Array<{ id: string; name: string; start_date: string | null; end_date: string | null; is_current: number; is_active: number; is_closed: number }>;
    terms: Array<{ id: string; session_id: string; name: string; start_date: string | null; end_date: string | null; is_current: number; is_closed: number }>;
    classes: Array<{ id: string; name: string; level: string; accepts_admission: number }>;
    departments: Array<{ id: string; name: string; description: string }>;
    subjects: Array<{ id: string; code: string; name: string; is_active: number }>;
    classSubjects: Array<{ class_id: string; department_id: string | null; subject_id: string }>;
    gradingScales: Array<{ id: string; grade: string; min_score: number; max_score: number; remark: string }>;
    academicSettings: { promotion_threshold: number; show_class_average_on_report: boolean; attendance_enabled: boolean };
  } | null>(null);

  // Entities
  const [usersList, setUsersList] = useState<Array<Record<string, unknown>>>([]);
  const [parentLinks, setParentLinks] = useState<Array<Record<string, unknown>>>([]);
  const [assignments, setAssignments] = useState<Array<Record<string, unknown>>>([]);
  const [students, setStudents] = useState<Array<Record<string, unknown>>>([]);
  const [submissions, setSubmissions] = useState<Array<Record<string, unknown>>>([]);
  const [announcements, setAnnouncements] = useState<Array<Record<string, unknown>>>([]);
  const [gallery, setGallery] = useState<Array<Record<string, unknown>>>([]);
  const [enquiries, setEnquiries] = useState<Array<Record<string, unknown>>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [feesData, setFeesData] = useState<{ categories: Array<Record<string, unknown>>; studentFees: Array<Record<string, unknown>> }>({ categories: [], studentFees: [] });
  const [websiteContent, setWebsiteContent] = useState<WebsiteContentBundle | null>(null);

  // SKU AI Knowledge Management
  const [knowledgeRecords, setKnowledgeRecords] = useState<Array<Record<string, unknown>>>([]);
  const [knowledgeCategories, setKnowledgeCategories] = useState<Record<string, string>>({});
  const [knowledgeFilterCat, setKnowledgeFilterCat] = useState<string>('all');
  const [knowledgeSearch, setKnowledgeSearch] = useState<string>('');
  const [showKnowledgeModal, setShowKnowledgeModal] = useState<boolean>(false);
  const [kbEditingId, setKbEditingId] = useState<string>('');
  const [kbTitle, setKbTitle] = useState<string>('');
  const [kbCategory, setKbCategory] = useState<string>('A_IDENTITY');
  const [kbSubcategory, setKbSubcategory] = useState<string>('');
  const [kbContent, setKbContent] = useState<string>('');
  const [kbKeywords, setKbKeywords] = useState<string>('');
  const [kbAltQuestions, setKbAltQuestions] = useState<string>('');
  const [kbRoute, setKbRoute] = useState<string>('');
  const [kbActionLabel, setKbActionLabel] = useState<string>('');

  // Forms state
  const [searchQ, setSearchQ] = useState('');
  const [studentSessionFilter, setStudentSessionFilter] = useState('');
  const [studentClassFilter, setStudentClassFilter] = useState('');

  // Student registration
  const [stName, setStName] = useState('');
  const [stGender, setStGender] = useState('Male');
  const [stDob, setStDob] = useState('');
  const [stParent, setStParent] = useState('');
  const [stPhone, setStPhone] = useState('');
  const [stReg, setStReg] = useState('');
  const [stPass, setStPass] = useState('');
  const [stClass, setStClass] = useState('cls-jss1');
  const [stDept, setStDept] = useState('dept-science');
  const [stSubs, setStSubs] = useState<string[]>([]);

  // Promotion form
  const [promoteStudentId, setPromoteStudentId] = useState('');
  const [promoteTargetSession, setPromoteTargetSession] = useState('');
  const [promoteTargetClass, setPromoteTargetClass] = useState('');
  const [promoteTargetDept, setPromoteTargetDept] = useState('');

  // Assignment form
  const [assignTeacherId, setAssignTeacherId] = useState('');
  const [assignClassId, setAssignClassId] = useState('cls-jss1');
  const [assignSubjectId, setAssignSubjectId] = useState('');
  const [assignIsClassTeacher, setAssignIsClassTeacher] = useState(false);

  // Staff / Parent create & link forms
  const [staffName, setStaffName] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffPhone, setStaffPhone] = useState('');
  const [staffRole, setStaffRole] = useState('teacher');
  const [staffPass, setStaffPass] = useState('');
  const [linkParentId, setLinkParentId] = useState('');
  const [linkStudentId, setLinkStudentId] = useState('');
  const [linkRelationship, setLinkRelationship] = useState('Parent');

  // Session create & term dates editor
  const [newSessName, setNewSessName] = useState('');
  const [newSessStart, setNewSessStart] = useState('');
  const [newSessEnd, setNewSessEnd] = useState('');
  const [termDatesDraft, setTermDatesDraft] = useState<Record<string, { start_date: string; end_date: string }>>({});

  // Results rejection reason & audited post-publication override
  const [resultRejectReason, setResultRejectReason] = useState('');
  const [inspectSub, setInspectSub] = useState<{
    session_id: string;
    term_id: string;
    class_id: string;
    subject_id: string;
    class_name: string;
    subject_name: string;
    term_name: string;
  } | null>(null);
  const [inspectRows, setInspectRows] = useState<Array<Record<string, unknown>>>([]);
  const [overrideEdits, setOverrideEdits] = useState<Record<string, { ca1: number; ca2: number; exam: number; reason: string }>>({});

  // Subject & mapping
  const [newSubCode, setNewSubCode] = useState('');
  const [newSubName, setNewSubName] = useState('');
  const [mapClassId, setMapClassId] = useState('cls-jss1');
  const [mapDeptId, setMapDeptId] = useState('dept-science');

  // Announcement create
  const [annTitle, setAnnTitle] = useState('');
  const [annSummary, setAnnSummary] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [annCategory, setAnnCategory] = useState('General');
  const [annAudience, setAnnAudience] = useState('public');

  // Gallery upload, filter & inline edit
  const [galFilter, setGalFilter] = useState('All');
  const [galTitle, setGalTitle] = useState('');
  const [galCategory, setGalCategory] = useState('Science Laboratory');
  const [galDesc, setGalDesc] = useState('');
  const [galImageUrl, setGalImageUrl] = useState('');
  const [galFeatured, setGalFeatured] = useState(true);
  const [editingGalleryId, setEditingGalleryId] = useState<string | null>(null);
  const [editGalDraft, setEditGalDraft] = useState<{
    title: string;
    description: string;
    category: string;
    image_url: string;
    is_featured: boolean;
  } | null>(null);

  // Fees create & partial payment
  const [feeName, setFeeName] = useState('');
  const [feeAmount, setFeeAmount] = useState('');
  const [feeClassId, setFeeClassId] = useState('');
  const [feePayInputs, setFeePayInputs] = useState<Record<string, string>>({});

  // Grading scales editor
  const [scalesDraft, setScalesDraft] = useState<Array<{ grade: string; min_score: number; max_score: number; remark: string }>>([]);
  const [promoThreshold, setPromoThreshold] = useState(50);
  const [showClassAvg, setShowClassAvg] = useState(true);

  const notify = (msg: string) => {
    setError('');
    setFeedback(msg);
  };

  const loadCore = async () => {
    try {
      const [ov, mt, pub] = await Promise.all([
        apiRequest<typeof overview>('/api/portal/admin/overview'),
        apiRequest<typeof meta>('/api/portal/academics/meta'),
        apiRequest<{ content: WebsiteContentBundle; gallery: Array<Record<string, unknown>> }>('/api/public/bootstrap'),
      ]);
      setOverview(ov);
      setMeta(mt);
      setWebsiteContent(pub.content);
      setGallery(pub.gallery || []);
      if (mt?.terms) {
        const nextDates: Record<string, { start_date: string; end_date: string }> = {};
        for (const t of mt.terms) {
          nextDates[t.id] = {
            start_date: t.start_date || '',
            end_date: t.end_date || '',
          };
        }
        setTermDatesDraft(nextDates);
      }
      if (mt?.gradingScales) {
        setScalesDraft(mt.gradingScales.map((g) => ({ ...g })));
      }
      if (mt?.academicSettings) {
        setPromoThreshold(Number(mt.academicSettings.promotion_threshold ?? 50));
        setShowClassAvg(Boolean(mt.academicSettings.show_class_average_on_report ?? true));
      }
      if (ov?.currentSession && !studentSessionFilter) {
        setStudentSessionFilter(ov.currentSession.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load administrator data.');
    }
  };

  const loadSectionData = async () => {
    try {
      if (section === 'students' || section === 'overview' || section === 'staff') {
        const params = new URLSearchParams();
        if (section === 'students') {
          if (studentSessionFilter) params.set('session_id', studentSessionFilter);
          if (studentClassFilter) params.set('class_id', studentClassFilter);
          if (searchQ) params.set('q', searchQ);
        }
        const res = await apiRequest<{ students: Array<Record<string, unknown>> }>(`/api/portal/students?${params}`);
        setStudents(res.students || []);
      }
      if (section === 'teachers' || section === 'staff') {
        const [u, a, pl] = await Promise.all([
          apiRequest<{ users: Array<Record<string, unknown>> }>('/api/portal/users'),
          apiRequest<{ assignments: Array<Record<string, unknown>> }>('/api/portal/teacher-assignments'),
          apiRequest<{ links: Array<Record<string, unknown>> }>('/api/portal/parent-links'),
        ]);
        setUsersList(u.users || []);
        setAssignments(a.assignments || []);
        setParentLinks(pl.links || []);
      }
      if (section === 'results') {
        const res = await apiRequest<{ submissions: Array<Record<string, unknown>> }>('/api/portal/principal/submissions');
        setSubmissions(res.submissions || []);
      }
      if (section === 'announcements') {
        const res = await apiRequest<{ announcements: Array<Record<string, unknown>> }>('/api/portal/announcements');
        setAnnouncements(res.announcements || []);
      }
      if (section === 'enquiries') {
        const res = await apiRequest<{ enquiries: Array<Record<string, unknown>> }>('/api/portal/enquiries');
        setEnquiries(res.enquiries || []);
      }
      if (section === 'fees') {
        const res = await apiRequest<{ categories: Array<Record<string, unknown>>; studentFees: Array<Record<string, unknown>> }>('/api/portal/fees');
        setFeesData(res);
      }
      if (section === 'logs') {
        const res = await apiRequest<{ logs: Array<Record<string, unknown>> }>(`/api/portal/audit-logs?q=${encodeURIComponent(searchQ)}`);
        setAuditLogs(res.logs || []);
      }
      if (section === 'knowledge') {
        const res = await apiRequest<{ records: Array<Record<string, unknown>>; categories: Record<string, string> }>('/api/portal/knowledge-base');
        setKnowledgeRecords(res.records || []);
        setKnowledgeCategories(res.categories || {});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load section records.');
    }
  };

  useEffect(() => {
    loadCore();
  }, []);

  useEffect(() => {
    loadSectionData();
  }, [section, studentSessionFilter, studentClassFilter]);

  useEffect(() => {
    if (!meta) return;
    const cls = meta.classes.find((c) => c.id === stClass);
    const isSenior = cls?.level === 'Senior';
    const subs = meta.classSubjects
      .filter((cs) => cs.class_id === stClass && (isSenior ? cs.department_id === stDept : cs.department_id === null))
      .map((cs) => cs.subject_id);
    setStSubs(subs);
  }, [stClass, stDept, meta]);

  const handleUploadPublicImage = async (file: File, maxDim = 1600): Promise<string> => {
    return uploadPortalImage(file, 'public', maxDim);
  };

  const exportStudentsCsv = () => {
    const header = ['Reg Number', 'Full Name', 'Gender', 'Class', 'Department', 'Session', 'Parent Name', 'Parent Phone'];
    const lines = [
      header.join(','),
      ...students.map((s) =>
        [
          s.reg_number,
          `"${String(s.full_name).replace(/"/g, '""')}"`,
          s.gender,
          s.class_name,
          s.department_name || 'Junior',
          s.session_name,
          `"${String(s.parent_name).replace(/"/g, '""')}"`,
          s.parent_phone,
        ].join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `al-ameen-students-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <DashboardLayout
      user={user}
      sections={SECTIONS}
      activeSection={section}
      onSelectSection={(id) => {
        setSection(id);
        setFeedback('');
        setError('');
      }}
      onSignOut={onSignOut}
      onReturnWebsite={onReturnWebsite}
    >
      {error && (
        <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => {
              setError('');
              void loadCore();
              void loadSectionData();
            }}
            className="shrink-0 rounded border border-red-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100"
          >
            Retry
          </button>
        </div>
      )}
      {feedback && <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900">{feedback}</div>}

      {/* 1. OVERVIEW */}
      {section === 'overview' && overview && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Total Students</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums">{overview.metrics.totalStudents}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Active Teachers</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums">{overview.metrics.totalTeachers}</p>
              {overview.metrics.pendingTeachers > 0 && (
                <p className="mt-1 text-xs font-semibold text-amber-700">
                  {overview.metrics.pendingTeachers} pending approval
                </p>
              )}
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Current Academic Period</p>
              <p className="mt-1 text-sm font-semibold text-slate-900">
                {overview.currentSession?.name || '2026/2027'}
                {overview.currentTerm?.name ? ` · ${overview.currentTerm.name}` : ' (No Active Term)'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {overview.metrics.activeClasses} classes · {overview.metrics.activeSubjects} subjects
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Results & Enquiries</p>
              <p className="mt-1 font-mono text-sm font-semibold tabular-nums">
                {overview.metrics.pendingSubmissions} pending · {overview.metrics.publishedResults} published
              </p>
              <p className="mt-1 text-xs text-emerald-800">{overview.metrics.newEnquiries} new admission enquiries</p>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="font-serif text-base font-semibold text-slate-900">Recent Announcements</h2>
              <div className="mt-3 divide-y divide-slate-100 text-xs">
                {overview.recentAnnouncements.map((a) => (
                  <div key={String(a.id)} className="py-2.5 flex justify-between gap-2">
                    <span className="font-medium text-slate-800">{String(a.title)}</span>
                    <span className="shrink-0 text-slate-500">{String(a.publish_date)}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="font-serif text-base font-semibold text-slate-900">Recent Administrative Activity</h2>
              <div className="mt-3 divide-y divide-slate-100 text-xs">
                {overview.recentLogs.map((l) => (
                  <div key={String(l.id)} className="py-2">
                    <span className="font-semibold text-slate-800">{String(l.actor_name)}</span>{' '}
                    <span className="text-slate-500">({String(l.action)})</span>
                    {l.details ? <p className="text-[11px] text-slate-500">{String(l.details)}</p> : null}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. STUDENTS & PROMOTION */}
      {section === 'students' && meta && (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-12">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  const res = await apiRequest<{ reg_number: string }>('/api/portal/students', {
                    method: 'POST',
                    body: JSON.stringify({
                      full_name: stName,
                      gender: stGender,
                      date_of_birth: stDob,
                      parent_name: stParent,
                      parent_phone: stPhone,
                      reg_number: stReg || undefined,
                      session_id: studentSessionFilter || overview?.currentSession?.id,
                      class_id: stClass,
                      department_id: stDept,
                      subject_ids: stSubs,
                      initial_password: stPass,
                    }),
                  });
                  notify(`Student registered: ${res.reg_number}`);
                  setStName('');
                  setStParent('');
                  setStPhone('');
                  setStReg('');
                  setStPass('');
                  loadSectionData();
                  loadCore();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Registration failed.');
                }
              }}
              className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5"
            >
              <h2 className="font-serif text-base font-semibold text-slate-900">Register Student</h2>
              <input type="text" required placeholder="Student Full Name" value={stName} onChange={(e) => setStName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <div className="grid grid-cols-2 gap-2">
                <select value={stGender} onChange={(e) => setStGender(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                </select>
                <input type="date" value={stDob} onChange={(e) => setStDob(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input type="text" required placeholder="Guardian Name" value={stParent} onChange={(e) => setStParent(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                <input type="tel" required placeholder="Guardian Phone" value={stPhone} onChange={(e) => setStPhone(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select value={stClass} onChange={(e) => setStClass(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
                  {meta.classes.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                {meta.classes.find((c) => c.id === stClass)?.level === 'Senior' && (
                  <select value={stDept} onChange={(e) => setStDept(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
                    {meta.departments.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input type="text" placeholder="Reg No (blank = auto)" value={stReg} onChange={(e) => setStReg(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs" />
                <input type="password" required minLength={6} placeholder="Portal Password" value={stPass} onChange={(e) => setStPass(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              </div>
              <div className="max-h-32 overflow-y-auto rounded-lg border border-slate-200 p-2.5 text-xs space-y-1">
                {meta.classSubjects
                  .filter((cs) => cs.class_id === stClass && (meta.classes.find((c) => c.id === stClass)?.level === 'Senior' ? cs.department_id === stDept : cs.department_id === null))
                  .map((cs) => {
                    const sub = meta.subjects.find((s) => s.id === cs.subject_id);
                    if (!sub) return null;
                    const checked = stSubs.includes(sub.id);
                    return (
                      <label key={sub.id} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => setStSubs((prev) => (checked ? prev.filter((x) => x !== sub.id) : [...prev, sub.id]))}
                        />
                        <span>{sub.name}</span>
                      </label>
                    );
                  })}
              </div>
              <button type="submit" className="w-full rounded-lg bg-emerald-800 py-2 text-xs font-semibold text-white">
                Register Student
              </button>
            </form>

            <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-serif text-base font-semibold text-slate-900">Student Directory ({students.length})</h2>
                <button type="button" onClick={exportStudentsCsv} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold">
                  <Download className="h-3.5 w-3.5" /> Export CSV
                </button>
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    placeholder="Search name or reg no..."
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && loadSectionData()}
                    className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => loadSectionData()}
                    className="shrink-0 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    Search
                  </button>
                </div>
                <select value={studentSessionFilter} onChange={(e) => setStudentSessionFilter(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs">
                  <option value="">All Sessions</option>
                  {meta.sessions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                <select value={studentClassFilter} onChange={(e) => setStudentClassFilter(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs">
                  <option value="">All Classes</option>
                  {meta.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div className="max-h-96 overflow-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-2">Reg No</th>
                      <th className="py-2 pr-2">Name</th>
                      <th className="py-2 pr-2">Class</th>
                      <th className="py-2 pr-2">Session</th>
                      <th className="py-2 text-right">Promote</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {students.map((st) => (
                      <tr key={String(st.enrollment_id)}>
                        <td className="py-2 pr-2 font-mono">{String(st.reg_number)}</td>
                        <td className="py-2 pr-2 font-medium">{String(st.full_name)}</td>
                        <td className="py-2 pr-2">{String(st.class_name)}</td>
                        <td className="py-2 pr-2">{String(st.session_name)}</td>
                        <td className="py-2 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              setPromoteStudentId(String(st.student_id));
                              setPromoteTargetSession(meta.sessions[0]?.id || '');
                              setPromoteTargetClass(meta.classes[1]?.id || meta.classes[0]?.id || '');
                            }}
                            className="text-xs font-semibold text-emerald-800 hover:underline"
                          >
                            Promote
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {promoteStudentId && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 space-y-3">
                  <p className="text-xs font-semibold text-emerald-950">Promote Student to New Session (Preserves Reg No & Past Results)</p>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <select value={promoteTargetSession} onChange={(e) => setPromoteTargetSession(e.target.value)} className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs">
                      {meta.sessions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                    <select value={promoteTargetClass} onChange={(e) => setPromoteTargetClass(e.target.value)} className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs">
                      {meta.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                    <select value={promoteTargetDept} onChange={(e) => setPromoteTargetDept(e.target.value)} className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs">
                      <option value="">Junior / None</option>
                      {meta.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await apiRequest(`/api/portal/students/${promoteStudentId}/promote`, {
                            method: 'POST',
                            body: JSON.stringify({
                              target_session_id: promoteTargetSession,
                              target_class_id: promoteTargetClass,
                              target_department_id: promoteTargetDept || null,
                              outcome: 'promoted',
                            }),
                          });
                          notify('Student promoted with full history preserved.');
                          setPromoteStudentId('');
                          loadSectionData();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Promotion failed.');
                        }
                      }}
                      className="rounded bg-emerald-800 px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      Confirm Promotion
                    </button>
                    <button type="button" onClick={() => setPromoteStudentId('')} className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs">
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 3. TEACHERS & ASSIGNMENTS */}
      {section === 'teachers' && meta && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="font-serif text-base font-semibold text-slate-900">Teacher Account Requests & Directory</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">Name</th>
                    <th className="py-2 pr-3">Email</th>
                    <th className="py-2 pr-3">Phone</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {usersList
                    .filter((u) => u.role === 'teacher')
                    .map((t) => (
                      <tr key={String(t.id)}>
                        <td className="py-2.5 pr-3 font-medium">{String(t.full_name)}</td>
                        <td className="py-2.5 pr-3">{String(t.email)}</td>
                        <td className="py-2.5 pr-3">{String(t.phone || '-')}</td>
                        <td className="py-2.5 pr-3 capitalize font-semibold">{String(t.status)}</td>
                        <td className="py-2.5 text-right space-x-2">
                          {t.status !== 'active' && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await apiRequest(`/api/portal/users/${t.id}/status`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ status: 'active' }),
                                  });
                                  notify(`Approved teacher ${t.full_name}`);
                                  loadSectionData();
                                  loadCore();
                                } catch (err) {
                                  setError(err instanceof Error ? err.message : 'Unable to approve teacher.');
                                }
                              }}
                              className="rounded bg-emerald-800 px-2.5 py-1 text-[11px] font-semibold text-white"
                            >
                              Approve
                            </button>
                          )}
                          {t.status === 'active' && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await apiRequest(`/api/portal/users/${t.id}/status`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ status: 'suspended' }),
                                  });
                                  notify(`Suspended ${t.full_name}`);
                                  loadSectionData();
                                } catch (err) {
                                  setError(err instanceof Error ? err.message : 'Unable to suspend teacher.');
                                }
                              }}
                              className="rounded bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                            >
                              Suspend
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="font-serif text-base font-semibold text-slate-900">Assign Teacher to Class & Subject</h2>
            <div className="grid gap-3 sm:grid-cols-4">
              <select value={assignTeacherId} onChange={(e) => setAssignTeacherId(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
                <option value="">Select Approved Teacher</option>
                {usersList
                  .filter((u) => u.role === 'teacher' && u.status === 'active')
                  .map((t) => (
                    <option key={String(t.id)} value={String(t.id)}>{String(t.full_name)}</option>
                  ))}
              </select>
              <select value={assignClassId} onChange={(e) => setAssignClassId(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
                {meta.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <select value={assignSubjectId} onChange={(e) => setAssignSubjectId(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
                <option value="">Class Teacher / All Subjects</option>
                {meta.subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" checked={assignIsClassTeacher} onChange={(e) => setAssignIsClassTeacher(e.target.checked)} />
                  <span>Class Teacher</span>
                </label>
                <button
                  type="button"
                  onClick={async () => {
                    if (!assignTeacherId) return setError('Select a teacher first.');
                    try {
                      await apiRequest('/api/portal/teacher-assignments', {
                        method: 'POST',
                        body: JSON.stringify({
                          teacher_user_id: assignTeacherId,
                          class_id: assignClassId,
                          subject_id: assignSubjectId || null,
                          is_class_teacher: assignIsClassTeacher,
                        }),
                      });
                      notify('Teacher assigned successfully.');
                      loadSectionData();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Unable to assign teacher.');
                    }
                  }}
                  className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white"
                >
                  Assign
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">Teacher</th>
                    <th className="py-2 pr-3">Class</th>
                    <th className="py-2 pr-3">Subject</th>
                    <th className="py-2 text-right">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {assignments.map((a) => (
                    <tr key={String(a.id)}>
                      <td className="py-2 pr-3 font-medium">{String(a.teacher_name)}</td>
                      <td className="py-2 pr-3">{String(a.class_name)}</td>
                      <td className="py-2 pr-3">{a.subject_name ? String(a.subject_name) : 'Class Teacher'}</td>
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await apiRequest(`/api/portal/teacher-assignments/${a.id}`, { method: 'DELETE' });
                              loadSectionData();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Unable to remove assignment.');
                            }
                          }}
                          className="text-red-600 hover:underline"
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 4. STAFF & PARENT ACCOUNTS + PARENT-STUDENT LINKS */}
      {section === 'staff' && (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-12">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await apiRequest('/api/portal/users', {
                    method: 'POST',
                    body: JSON.stringify({
                      full_name: staffName,
                      email: staffEmail,
                      phone: staffPhone,
                      role: staffRole,
                      password: staffPass,
                    }),
                  });
                  notify(`Created ${staffRole} account for ${staffName}.`);
                  setStaffName('');
                  setStaffEmail('');
                  setStaffPhone('');
                  setStaffPass('');
                  loadSectionData();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Failed to create account.');
                }
              }}
              className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5"
            >
              <h2 className="font-serif text-base font-semibold text-slate-900">Create Staff or Parent/Guardian Account</h2>
              <input type="text" required placeholder="Full Name" value={staffName} onChange={(e) => setStaffName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input type="email" required placeholder="Email Address" value={staffEmail} onChange={(e) => setStaffEmail(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input type="tel" placeholder="Phone Number" value={staffPhone} onChange={(e) => setStaffPhone(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <select value={staffRole} onChange={(e) => setStaffRole(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs">
                <option value="principal">Principal</option>
                <option value="teacher">Teacher</option>
                <option value="parent">Parent / Guardian</option>
                {user.role === 'super_admin' && <option value="admin">Administrator</option>}
              </select>
              <input type="password" required minLength={8} placeholder="Password (min 8 chars)" value={staffPass} onChange={(e) => setStaffPass(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <button type="submit" className="w-full rounded-lg bg-emerald-800 py-2 text-xs font-semibold text-white">Create Account</button>
            </form>

            <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7 overflow-x-auto">
              <h2 className="font-serif text-base font-semibold text-slate-900 mb-3">Staff & Parent Accounts</h2>
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">Name</th>
                    <th className="py-2 pr-3">Role</th>
                    <th className="py-2 pr-3">Email</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {usersList.filter((u) => u.role !== 'student').map((u) => {
                    const isSelf = String(u.id) === user.id;
                    const isSuperAdmin = String(u.role) === 'super_admin';
                    const isProtectedAdmin = String(u.role) === 'admin' && user.role !== 'super_admin';
                    return (
                      <tr key={String(u.id)}>
                        <td className="py-2 pr-3 font-medium">{String(u.full_name)}</td>
                        <td className="py-2 pr-3">
                          {isSuperAdmin ? (
                            <span className="font-semibold text-emerald-900">Super Admin</span>
                          ) : (
                            <select
                              disabled={isSelf || isProtectedAdmin}
                              value={String(u.role)}
                              onChange={async (e) => {
                                try {
                                  await apiRequest(`/api/portal/users/${u.id}/role`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ role: e.target.value }),
                                  });
                                  notify(`Updated role for ${u.full_name}.`);
                                  loadSectionData();
                                } catch (err) {
                                  setError(err instanceof Error ? err.message : 'Role update failed.');
                                }
                              }}
                              className="rounded border border-slate-300 px-2 py-1 text-xs disabled:opacity-60"
                            >
                              {(user.role === 'super_admin' || String(u.role) === 'admin') && <option value="admin">Admin</option>}
                              <option value="principal">Principal</option>
                              <option value="teacher">Teacher</option>
                              <option value="parent">Parent</option>
                            </select>
                          )}
                        </td>
                        <td className="py-2 pr-3">{String(u.email)}</td>
                        <td className="py-2 pr-3 capitalize">{String(u.status)}</td>
                        <td className="py-2 text-right">
                          {!isSelf && !isSuperAdmin && !isProtectedAdmin && (
                            <button
                              type="button"
                              onClick={async () => {
                                const nextStatus = u.status === 'active' ? 'suspended' : 'active';
                                try {
                                  await apiRequest(`/api/portal/users/${u.id}/status`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ status: nextStatus }),
                                  });
                                  notify(`${u.full_name} set to ${nextStatus}.`);
                                  loadSectionData();
                                } catch (err) {
                                  setError(err instanceof Error ? err.message : 'Status update failed.');
                                }
                              }}
                              className="text-xs font-semibold text-emerald-800 hover:underline"
                            >
                              {u.status === 'active' ? 'Suspend' : 'Activate'}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Parent-Student Links */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div>
              <h2 className="font-serif text-base font-semibold text-slate-900">Parent / Guardian — Student Links</h2>
              <p className="text-xs text-slate-500">
                Link a Parent/Guardian account to one or more student records so they can access report cards, attendance, and fee status.
              </p>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await apiRequest('/api/portal/parent-links', {
                    method: 'POST',
                    body: JSON.stringify({
                      parent_user_id: linkParentId,
                      student_id: linkStudentId,
                      relationship: linkRelationship,
                    }),
                  });
                  notify('Parent/guardian linked to student cleanly.');
                  loadSectionData();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Could not link parent and student.');
                }
              }}
              className="grid gap-3 sm:grid-cols-4"
            >
              <select required value={linkParentId} onChange={(e) => setLinkParentId(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
                <option value="">Select Parent Account</option>
                {usersList
                  .filter((u) => u.role === 'parent')
                  .map((p) => (
                    <option key={String(p.id)} value={String(p.id)}>
                      {String(p.full_name)} ({String(p.email)})
                    </option>
                  ))}
              </select>
              <select required value={linkStudentId} onChange={(e) => setLinkStudentId(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
                <option value="">Select Student</option>
                {students.map((st) => (
                  <option key={String(st.student_id)} value={String(st.student_id)}>
                    {String(st.full_name)} ({String(st.reg_number)})
                  </option>
                ))}
              </select>
              <input
                type="text"
                required
                placeholder="Relationship (e.g. Father, Mother)"
                value={linkRelationship}
                onChange={(e) => setLinkRelationship(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
              <button type="submit" className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white">
                Link Parent & Student
              </button>
            </form>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">Parent / Guardian</th>
                    <th className="py-2 pr-3">Student</th>
                    <th className="py-2 pr-3">Relationship</th>
                    <th className="py-2 text-right">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {parentLinks.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-4 text-center text-slate-500">No parent–student links configured yet.</td>
                    </tr>
                  ) : (
                    parentLinks.map((pl) => (
                      <tr key={String(pl.id)}>
                        <td className="py-2 pr-3 font-medium">{String(pl.parent_name)} ({String(pl.parent_email || '')})</td>
                        <td className="py-2 pr-3">{String(pl.student_name)} ({String(pl.student_reg_number)})</td>
                        <td className="py-2 pr-3">{String(pl.relationship)}</td>
                        <td className="py-2 text-right">
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await apiRequest(`/api/portal/parent-links/${pl.id}`, { method: 'DELETE' });
                                notify('Parent link removed.');
                                loadSectionData();
                              } catch (err) {
                                setError(err instanceof Error ? err.message : 'Unable to remove link.');
                              }
                            }}
                            className="text-red-600 hover:underline"
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 5. SESSIONS & TERMS */}
      {section === 'sessions' && meta && (
        <div className="space-y-6">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await apiRequest('/api/portal/sessions', {
                  method: 'POST',
                  body: JSON.stringify({
                    name: newSessName,
                    start_date: newSessStart || null,
                    end_date: newSessEnd || null,
                    set_current: true,
                  }),
                });
                notify(`Academic session ${newSessName} created with First, Second, and Third Terms.`);
                setNewSessName('');
                setNewSessStart('');
                setNewSessEnd('');
                loadCore();
                onContentChanged();
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Failed to create session.');
              }
            }}
            className="grid gap-3 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-4"
          >
            <input type="text" required placeholder="Session Name (e.g. 2026/2027)" value={newSessName} onChange={(e) => setNewSessName(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
            <input type="date" aria-label="Optional session start date" value={newSessStart} onChange={(e) => setNewSessStart(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
            <input type="date" aria-label="Optional session end date" value={newSessEnd} onChange={(e) => setNewSessEnd(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
            <button type="submit" className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white">Create Session</button>
          </form>

          <div className="space-y-4">
            {meta.sessions.map((s) => (
              <div key={s.id} className="rounded-xl border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div>
                    <h3 className="font-serif text-base font-semibold text-slate-900">
                      {s.name} {s.is_current ? '· Current Session' : ''}
                    </h3>
                    <p className="text-xs text-slate-500 font-mono">
                      {s.start_date && s.end_date ? `${s.start_date} to ${s.end_date}` : 'Calendar dates not yet set'}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    {!s.is_current && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await apiRequest(`/api/portal/sessions/${s.id}`, { method: 'PATCH', body: JSON.stringify({ is_current: true }) });
                            notify(`${s.name} set as current session.`);
                            loadCore();
                            onContentChanged();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Unable to update session.');
                          }
                        }}
                        className="rounded bg-emerald-800 px-3 py-1 text-xs font-semibold text-white"
                      >
                        Set Current
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await apiRequest(`/api/portal/sessions/${s.id}`, { method: 'PATCH', body: JSON.stringify({ is_closed: !s.is_closed }) });
                          loadCore();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Unable to update session status.');
                        }
                      }}
                      className="rounded border border-slate-300 px-3 py-1 text-xs"
                    >
                      {s.is_closed ? 'Reopen' : 'Close Period'}
                    </button>
                  </div>
                </div>
                <div className="mt-3 grid gap-3 md:grid-cols-3">
                  {meta.terms.filter((t) => t.session_id === s.id).map((t) => {
                    const draft = termDatesDraft[t.id] || { start_date: t.start_date || '', end_date: t.end_date || '' };
                    return (
                      <div key={t.id} className={`space-y-2 rounded-lg border p-3 text-xs ${t.is_current ? 'border-emerald-700 bg-emerald-50/50' : 'border-slate-200'}`}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900">{t.name}</span>
                          <span className="text-[11px] text-slate-500">
                            {t.is_current ? 'Active' : t.is_closed ? 'Closed' : 'Inactive'}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <input
                            type="date"
                            aria-label={`${t.name} start date`}
                            value={draft.start_date}
                            onChange={(e) =>
                              setTermDatesDraft((prev) => ({
                                ...prev,
                                [t.id]: { ...draft, start_date: e.target.value },
                              }))
                            }
                            className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                          />
                          <input
                            type="date"
                            aria-label={`${t.name} end date`}
                            value={draft.end_date}
                            onChange={(e) =>
                              setTermDatesDraft((prev) => ({
                                ...prev,
                                [t.id]: { ...draft, end_date: e.target.value },
                              }))
                            }
                            className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                          />
                        </div>
                        <div className="flex flex-wrap gap-2 pt-1">
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await apiRequest(`/api/portal/terms/${t.id}`, {
                                  method: 'PATCH',
                                  body: JSON.stringify({
                                    start_date: draft.start_date || null,
                                    end_date: draft.end_date || null,
                                  }),
                                });
                                notify(`Saved dates for ${t.name} (${s.name}).`);
                                loadCore();
                                onContentChanged();
                              } catch (err) {
                                setError(err instanceof Error ? err.message : 'Unable to save term dates.');
                              }
                            }}
                            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
                          >
                            Save Dates
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await apiRequest(`/api/portal/terms/${t.id}`, {
                                  method: 'PATCH',
                                  body: JSON.stringify({ is_current: !t.is_current }),
                                });
                                notify(`${t.name} (${s.name}) ${!t.is_current ? 'activated' : 'deactivated'}.`);
                                loadCore();
                                onContentChanged();
                              } catch (err) {
                                setError(err instanceof Error ? err.message : 'Unable to update active term.');
                              }
                            }}
                            className={`rounded px-2.5 py-1 text-[11px] font-semibold ${
                              t.is_current
                                ? 'border border-amber-300 bg-amber-50 text-amber-900'
                                : 'bg-emerald-800 text-white'
                            }`}
                          >
                            {t.is_current ? 'Deactivate' : 'Activate Term'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await apiRequest(`/api/portal/terms/${t.id}`, {
                                  method: 'PATCH',
                                  body: JSON.stringify({ is_closed: !t.is_closed }),
                                });
                                notify(`${t.name} ${!t.is_closed ? 'closed' : 'reopened'}.`);
                                loadCore();
                              } catch (err) {
                                setError(err instanceof Error ? err.message : 'Unable to toggle term closure.');
                              }
                            }}
                            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] text-slate-700"
                          >
                            {t.is_closed ? 'Reopen' : 'Close'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 6. CLASSES & SUBJECTS */}
      {section === 'subjects' && meta && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
            <h2 className="font-serif text-base font-semibold text-slate-900">Create Subject</h2>
            <div className="flex gap-2">
              <input type="text" placeholder="Code (e.g. GEO)" value={newSubCode} onChange={(e) => setNewSubCode(e.target.value)} className="w-28 rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs" />
              <input type="text" placeholder="Subject Name" value={newSubName} onChange={(e) => setNewSubName(e.target.value)} className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <button
                type="button"
                onClick={async () => {
                  try {
                    await apiRequest('/api/portal/subjects', { method: 'POST', body: JSON.stringify({ code: newSubCode, name: newSubName }) });
                    notify(`Subject ${newSubName} added.`);
                    setNewSubCode('');
                    setNewSubName('');
                    loadCore();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Failed.');
                  }
                }}
                className="rounded-lg bg-emerald-800 px-3 py-2 text-xs font-semibold text-white"
              >
                Add
              </button>
            </div>

            <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 text-xs">
              {meta.subjects.map((sub) => (
                <div key={sub.id} className="flex items-center justify-between py-2">
                  <span><strong className="font-mono">{sub.code}</strong> · {sub.name}</span>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await apiRequest(`/api/portal/subjects/${sub.id}`, { method: 'PATCH', body: JSON.stringify({ is_active: !sub.is_active }) });
                        loadCore();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Unable to update subject.');
                      }
                    }}
                    className={`rounded px-2 py-0.5 text-[11px] font-semibold ${sub.is_active ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-500'}`}
                  >
                    {sub.is_active ? 'Active' : 'Inactive'}
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7">
            <h2 className="font-serif text-base font-semibold text-slate-900">Class & Department Subject Mapping</h2>
            <div className="flex gap-3">
              <select value={mapClassId} onChange={(e) => setMapClassId(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
                {meta.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              {meta.classes.find((c) => c.id === mapClassId)?.level === 'Senior' && (
                <select value={mapDeptId} onChange={(e) => setMapDeptId(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
                  {meta.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              )}
            </div>
            <div className="grid gap-2 sm:grid-cols-2 text-xs">
              {meta.subjects.filter((s) => s.is_active).map((sub) => {
                const isSenior = meta.classes.find((c) => c.id === mapClassId)?.level === 'Senior';
                const checked = meta.classSubjects.some(
                  (cs) => cs.class_id === mapClassId && cs.subject_id === sub.id && (isSenior ? cs.department_id === mapDeptId : cs.department_id === null)
                );
                return (
                  <label key={sub.id} className="flex items-center gap-2 rounded border border-slate-200 px-3 py-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={async () => {
                        try {
                          await apiRequest('/api/portal/class-subjects/toggle', {
                            method: 'POST',
                            body: JSON.stringify({
                              class_id: mapClassId,
                              department_id: isSenior ? mapDeptId : null,
                              subject_id: sub.id,
                              assigned: !checked,
                            }),
                          });
                          loadCore();
                          onContentChanged();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Unable to update class subject mapping.');
                        }
                      }}
                    />
                    <span>{sub.name}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 7. RESULTS APPROVAL & PUBLICATION */}
      {section === 'results' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-serif text-base font-semibold text-slate-900">Submitted & Approved Results Queue</h2>
            <input
              type="text"
              placeholder="Optional rejection reason..."
              value={resultRejectReason}
              onChange={(e) => setResultRejectReason(e.target.value)}
              className="w-64 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
            />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3">Term</th>
                  <th className="py-2 pr-3">Class</th>
                  <th className="py-2 pr-3">Subject</th>
                  <th className="py-2 pr-3 text-right">Count</th>
                  <th className="py-2 pr-3 text-right">Avg</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {submissions.map((sub, i) => (
                  <tr key={i}>
                    <td className="py-2.5 pr-3">{String(sub.session_name)} · {String(sub.term_name)}</td>
                    <td className="py-2.5 pr-3 font-semibold">{String(sub.class_name)}</td>
                    <td className="py-2.5 pr-3">{String(sub.subject_name)}</td>
                    <td className="py-2.5 pr-3 text-right font-mono">{String(sub.student_count)}</td>
                    <td className="py-2.5 pr-3 text-right font-mono">{String(sub.avg_score)}%</td>
                    <td className="py-2.5 pr-3 capitalize">{String(sub.status)}</td>
                    <td className="py-2.5 text-right space-x-2 whitespace-nowrap">
                      {sub.status === 'submitted' && (
                        <>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await apiRequest('/api/portal/results/review', {
                                  method: 'POST',
                                  body: JSON.stringify({ term_id: sub.term_id, class_id: sub.class_id, subject_id: sub.subject_id, decision: 'approve' }),
                                });
                                notify('Approved results.');
                                loadSectionData();
                              } catch (err) {
                                setError(err instanceof Error ? err.message : 'Approval failed.');
                              }
                            }}
                            className="rounded bg-emerald-800 px-2.5 py-1 text-[11px] font-semibold text-white"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await apiRequest('/api/portal/results/review', {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    term_id: sub.term_id,
                                    class_id: sub.class_id,
                                    subject_id: sub.subject_id,
                                    decision: 'reject',
                                    rejection_reason: resultRejectReason || 'Scores require verification.',
                                  }),
                                });
                                notify('Returned results to teacher for verification.');
                                setResultRejectReason('');
                                loadSectionData();
                              } catch (err) {
                                setError(err instanceof Error ? err.message : 'Rejection failed.');
                              }
                            }}
                            className="rounded bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                          >
                            Reject
                          </button>
                        </>
                      )}
                      {(sub.status === 'approved' || sub.status === 'submitted') && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await apiRequest('/api/portal/results/review', {
                                method: 'POST',
                                body: JSON.stringify({ term_id: sub.term_id, class_id: sub.class_id, subject_id: sub.subject_id, decision: 'publish' }),
                              });
                              notify('Results published to student and parent portals.');
                              loadSectionData();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Publication failed.');
                            }
                          }}
                          className="rounded bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white"
                        >
                          Publish
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const res = await apiRequest<{ rows: Array<Record<string, unknown>> }>(
                              `/api/portal/results/sheet?session_id=${sub.session_id}&term_id=${sub.term_id}&class_id=${sub.class_id}&subject_id=${sub.subject_id}`
                            );
                            setInspectSub({
                              session_id: String(sub.session_id),
                              term_id: String(sub.term_id),
                              class_id: String(sub.class_id),
                              subject_id: String(sub.subject_id),
                              class_name: String(sub.class_name),
                              subject_name: String(sub.subject_name),
                              term_name: `${String(sub.session_name)} · ${String(sub.term_name)}`,
                            });
                            setInspectRows(res.rows || []);
                            const drafts: Record<string, { ca1: number; ca2: number; exam: number; reason: string }> = {};
                            for (const r of res.rows || []) {
                              if (r.result_id) {
                                drafts[String(r.result_id)] = {
                                  ca1: Number(r.ca1 ?? 0),
                                  ca2: Number(r.ca2 ?? 0),
                                  exam: Number(r.exam ?? 0),
                                  reason: '',
                                };
                              }
                            }
                            setOverrideEdits(drafts);
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Unable to inspect score sheet.');
                          }
                        }}
                        className="rounded border border-slate-300 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Inspect / Override
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {inspectSub && (
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/40 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-serif text-sm font-semibold text-slate-900">
                    Score Sheet & Audited Override: {inspectSub.class_name} · {inspectSub.subject_name} ({inspectSub.term_name})
                  </h3>
                  <p className="text-[11px] text-slate-600">
                    Any post-publication score adjustment requires a documented audit reason (min 5 characters) and is logged to the System Audit Trail.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setInspectSub(null);
                    setInspectRows([]);
                  }}
                  className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700"
                >
                  Close Sheet
                </button>
              </div>
              <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 px-3">Reg No</th>
                      <th className="py-2 px-3">Student</th>
                      <th className="py-2 px-2">CA1 (15)</th>
                      <th className="py-2 px-2">CA2 (15)</th>
                      <th className="py-2 px-2">Exam (70)</th>
                      <th className="py-2 px-2">Audit Reason</th>
                      <th className="py-2 px-3 text-right">Save Override</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {inspectRows.map((r) => {
                      const rid = r.result_id ? String(r.result_id) : '';
                      const draft = rid ? overrideEdits[rid] : undefined;
                      return (
                        <tr key={String(r.enrollment_id)}>
                          <td className="py-2 px-3 font-mono">{String(r.reg_number)}</td>
                          <td className="py-2 px-3 font-medium">{String(r.full_name)}</td>
                          <td className="py-2 px-2">
                            <input
                              type="number"
                              min={0}
                              max={15}
                              step="0.5"
                              disabled={!rid}
                              value={draft ? draft.ca1 : Number(r.ca1 ?? 0)}
                              onChange={(e) =>
                                rid &&
                                setOverrideEdits((prev) => ({
                                  ...prev,
                                  [rid]: { ...prev[rid], ca1: Number(e.target.value) },
                                }))
                              }
                              className="w-16 rounded border border-slate-300 px-2 py-1 font-mono"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="number"
                              min={0}
                              max={15}
                              step="0.5"
                              disabled={!rid}
                              value={draft ? draft.ca2 : Number(r.ca2 ?? 0)}
                              onChange={(e) =>
                                rid &&
                                setOverrideEdits((prev) => ({
                                  ...prev,
                                  [rid]: { ...prev[rid], ca2: Number(e.target.value) },
                                }))
                              }
                              className="w-16 rounded border border-slate-300 px-2 py-1 font-mono"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="number"
                              min={0}
                              max={70}
                              step="0.5"
                              disabled={!rid}
                              value={draft ? draft.exam : Number(r.exam ?? 0)}
                              onChange={(e) =>
                                rid &&
                                setOverrideEdits((prev) => ({
                                  ...prev,
                                  [rid]: { ...prev[rid], exam: Number(e.target.value) },
                                }))
                              }
                              className="w-16 rounded border border-slate-300 px-2 py-1 font-mono"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="text"
                              disabled={!rid}
                              placeholder="Reason for adjustment..."
                              value={draft?.reason || ''}
                              onChange={(e) =>
                                rid &&
                                setOverrideEdits((prev) => ({
                                  ...prev,
                                  [rid]: { ...prev[rid], reason: e.target.value },
                                }))
                              }
                              className="w-44 rounded border border-slate-300 px-2 py-1 text-xs"
                            />
                          </td>
                          <td className="py-2 px-3 text-right">
                            {rid ? (
                              <button
                                type="button"
                                onClick={async () => {
                                  if (!draft) return;
                                  try {
                                    const out = await apiRequest<{ total: number; grade: string }>('/api/portal/results/override', {
                                      method: 'POST',
                                      body: JSON.stringify({
                                        result_id: rid,
                                        ca1: draft.ca1,
                                        ca2: draft.ca2,
                                        exam: draft.exam,
                                        reason: draft.reason,
                                      }),
                                    });
                                    notify(`Override logged for ${r.full_name}: Total ${out.total} (${out.grade}).`);
                                    loadSectionData();
                                  } catch (err) {
                                    setError(err instanceof Error ? err.message : 'Override failed.');
                                  }
                                }}
                                className="rounded bg-amber-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-800"
                              >
                                Apply Override
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-400">No record</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 8. ANNOUNCEMENTS */}
      {section === 'announcements' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await apiRequest('/api/portal/announcements', {
                  method: 'POST',
                  body: JSON.stringify({ title: annTitle, summary: annSummary, body: annBody, category: annCategory, audience: annAudience, status: 'published' }),
                });
                notify('Announcement published.');
                setAnnTitle('');
                setAnnSummary('');
                setAnnBody('');
                loadSectionData();
                onContentChanged();
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Could not publish announcement.');
              }
            }}
            className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5"
          >
            <h2 className="font-serif text-base font-semibold text-slate-900">Create Announcement</h2>
            <input type="text" required placeholder="Title" value={annTitle} onChange={(e) => setAnnTitle(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
            <div className="grid grid-cols-2 gap-2">
              <select value={annCategory} onChange={(e) => setAnnCategory(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
                <option value="General">General</option>
                <option value="Academic">Academic</option>
                <option value="Events">Events</option>
                <option value="Admissions">Admissions</option>
                <option value="Important Dates">Important Dates</option>
              </select>
              <select value={annAudience} onChange={(e) => setAnnAudience(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
                <option value="public">Public Website</option>
                <option value="all_students">All Students & Parents</option>
                <option value="teachers">Teachers</option>
                <option value="management">Management</option>
              </select>
            </div>
            <input type="text" required placeholder="Summary" value={annSummary} onChange={(e) => setAnnSummary(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
            <textarea rows={4} required placeholder="Full notice details" value={annBody} onChange={(e) => setAnnBody(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
            <button type="submit" className="w-full rounded-lg bg-emerald-800 py-2 text-xs font-semibold text-white">Publish Announcement</button>
          </form>

          <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7">
            <h2 className="font-serif text-base font-semibold text-slate-900">All Announcements</h2>
            {announcements.map((a) => (
              <div key={String(a.id)} className="flex items-start justify-between gap-4 rounded-lg border border-slate-200 p-4 text-xs">
                <div>
                  <p className="font-semibold text-emerald-800">{String(a.category)} · {String(a.audience)} · {String(a.status)}</p>
                  <p className="mt-1 font-semibold text-slate-900">{String(a.title)}</p>
                  <p className="mt-1 text-slate-600">{String(a.summary)}</p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await apiRequest(`/api/portal/announcements/${a.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ status: a.status === 'archived' ? 'published' : 'archived' }),
                      });
                      loadSectionData();
                      onContentChanged();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Unable to update announcement.');
                    }
                  }}
                  className="shrink-0 rounded border border-slate-300 px-2.5 py-1 text-[11px]"
                >
                  {a.status === 'archived' ? 'Restore' : 'Archive'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 9. GALLERY MANAGER */}
      {section === 'gallery' && (
        <div className="space-y-6">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!galImageUrl) return setError('Please upload an image file first.');
              try {
                await apiRequest('/api/portal/gallery', {
                  method: 'POST',
                  body: JSON.stringify({ title: galTitle, description: galDesc, category: galCategory, image_url: galImageUrl, is_featured: galFeatured }),
                });
                notify('Photo added to school gallery.');
                setGalTitle('');
                setGalDesc('');
                setGalImageUrl('');
                loadCore();
                onContentChanged();
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Unable to add gallery image.');
              }
            }}
            className="grid gap-3 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-2"
          >
            <h2 className="font-serif text-base font-semibold text-slate-900 sm:col-span-2">Upload School Photograph to Gallery</h2>
            <input type="text" required placeholder="Photo Title" value={galTitle} onChange={(e) => setGalTitle(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
            <select value={galCategory} onChange={(e) => setGalCategory(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
              {GALLERY_CATEGORY_OPTIONS.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <input type="text" required placeholder="Photo Description" value={galDesc} onChange={(e) => setGalDesc(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2" />
            <div className="flex items-center gap-3">
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  try {
                    const url = await handleUploadPublicImage(f);
                    setGalImageUrl(url);
                    notify('Image uploaded and optimized.');
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Upload failed.');
                  }
                }}
                className="text-xs"
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <label className="flex items-center gap-1.5 text-xs">
                <input type="checkbox" checked={galFeatured} onChange={(e) => setGalFeatured(e.target.checked)} />
                <span>Show on Homepage Preview</span>
              </label>
              <button type="submit" className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white">Add to Gallery</button>
            </div>
            {galImageUrl && galImageUrl.trim() !== '' && (
              <div className="sm:col-span-2 flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <img src={galImageUrl} alt="Uploaded preview" className="h-14 w-20 rounded object-cover" />
                <span className="text-xs text-emerald-800 font-medium">Ready to add to gallery</span>
              </div>
            )}
          </form>

          <div className="flex flex-wrap gap-2">
            {['All', ...GALLERY_CATEGORY_OPTIONS].map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setGalFilter(cat)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  galFilter === cat
                    ? 'bg-emerald-800 text-white'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {(galFilter === 'All' ? gallery : gallery.filter((g) => String(g.category) === galFilter)).map((g) => {
              const id = String(g.id);
              const isEditing = editingGalleryId === id && editGalDraft !== null;
              const previewUrl = isEditing ? editGalDraft.image_url : String(g.image_url || '');
              return (
                <div key={id} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                  {previewUrl && previewUrl.trim() !== '' ? (
                    <img
                      src={previewUrl}
                      alt={isEditing ? editGalDraft.title : String(g.title)}
                      className={`aspect-[4/3] w-full ${getAdminCardImageClass(previewUrl)}`}
                      loading="lazy"
                      decoding="async"
                    />
                  ) : (
                    <div className="aspect-[4/3] w-full bg-slate-100 flex items-center justify-center text-xs text-slate-400">
                      No image
                    </div>
                  )}
                  {isEditing ? (
                    <div className="space-y-2.5 p-4 text-xs">
                      <select
                        value={editGalDraft.category}
                        onChange={(e) => setEditGalDraft({ ...editGalDraft, category: e.target.value })}
                        className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                      >
                        {!GALLERY_CATEGORY_OPTIONS.includes(editGalDraft.category) && (
                          <option value={editGalDraft.category}>{editGalDraft.category}</option>
                        )}
                        {GALLERY_CATEGORY_OPTIONS.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                      <input
                        type="text"
                        placeholder="Photo Title"
                        value={editGalDraft.title}
                        onChange={(e) => setEditGalDraft({ ...editGalDraft, title: e.target.value })}
                        className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs font-semibold"
                      />
                      <textarea
                        rows={2}
                        placeholder="Photo Description"
                        value={editGalDraft.description}
                        onChange={(e) => setEditGalDraft({ ...editGalDraft, description: e.target.value })}
                        className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                      />
                      <label className="block text-[11px] text-slate-600">
                        <span className="mb-1 block font-medium text-slate-700">Replace Photograph (Optional)</span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            try {
                              const url = await handleUploadPublicImage(f);
                              setEditGalDraft((prev) => (prev ? { ...prev, image_url: url } : prev));
                              notify('Replacement photograph uploaded. Click Save Changes to update.');
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Upload failed.');
                            }
                          }}
                          className="text-[11px]"
                        />
                      </label>
                      <label className="flex items-center gap-1.5 text-xs">
                        <input
                          type="checkbox"
                          checked={editGalDraft.is_featured}
                          onChange={(e) => setEditGalDraft({ ...editGalDraft, is_featured: e.target.checked })}
                        />
                        <span>Show on Homepage Preview</span>
                      </label>
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await apiRequest(`/api/portal/gallery/${id}`, {
                                method: 'PATCH',
                                body: JSON.stringify(editGalDraft),
                              });
                              notify('Gallery photograph updated.');
                              setEditingGalleryId(null);
                              setEditGalDraft(null);
                              loadCore();
                              onContentChanged();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Unable to update photo.');
                            }
                          }}
                          className="rounded bg-emerald-800 px-3 py-1.5 text-xs font-semibold text-white"
                        >
                          Save Changes
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingGalleryId(null);
                            setEditGalDraft(null);
                          }}
                          className="rounded border border-slate-300 px-3 py-1.5 text-xs text-slate-700"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="p-4 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-semibold text-emerald-800">{String(g.category)}</p>
                        {Number(g.is_featured) === 1 && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">Featured</span>
                        )}
                      </div>
                      <p className="mt-1 font-semibold text-slate-900">{String(g.title)}</p>
                      {Boolean(g.description) && (
                        <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-600">{String(g.description)}</p>
                      )}
                      <div className="mt-3 flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingGalleryId(id);
                            setEditGalDraft({
                              title: String(g.title || ''),
                              description: String(g.description || ''),
                              category: String(g.category || GALLERY_CATEGORY_OPTIONS[0]),
                              image_url: String(g.image_url || ''),
                              is_featured: Number(g.is_featured) === 1,
                            });
                          }}
                          className="font-semibold text-emerald-800 hover:underline"
                        >
                          Edit Details / Photo
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await apiRequest(`/api/portal/gallery/${g.id}`, { method: 'DELETE' });
                              notify('Gallery photograph removed.');
                              loadCore();
                              onContentChanged();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Unable to remove photo.');
                            }
                          }}
                          className="text-red-600 hover:underline"
                        >
                          Remove Photo
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 10. WEBSITE CONTENT, HERO, FACILITIES & MANAGEMENT PROFILES */}
      {section === 'website' && websiteContent && (
        <div className="space-y-6">
          {/* School Profile & Hero Image */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="font-serif text-base font-semibold text-slate-900">School Profile & Homepage Hero Section</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Welcome Headline</label>
                <input
                  type="text"
                  value={websiteContent.school_profile.welcome_headline}
                  onChange={(e) =>
                    setWebsiteContent({
                      ...websiteContent,
                      school_profile: { ...websiteContent.school_profile, welcome_headline: e.target.value },
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Hero Image Caption</label>
                <input
                  type="text"
                  value={websiteContent.school_profile.hero_image_caption}
                  onChange={(e) =>
                    setWebsiteContent({
                      ...websiteContent,
                      school_profile: { ...websiteContent.school_profile, hero_image_caption: e.target.value },
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-700">Welcome Message</label>
                <textarea
                  rows={3}
                  value={websiteContent.school_profile.welcome_message}
                  onChange={(e) =>
                    setWebsiteContent({
                      ...websiteContent,
                      school_profile: { ...websiteContent.school_profile, welcome_message: e.target.value },
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div className="sm:col-span-2 flex flex-wrap items-center gap-4">
                {websiteContent.school_profile?.hero_image_url && websiteContent.school_profile.hero_image_url.trim() !== '' && (
                  <img
                    src={websiteContent.school_profile.hero_image_url}
                    alt="Hero preview"
                    className="h-16 w-28 rounded border border-slate-200 object-cover"
                  />
                )}
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Replace Hero Photograph (Optional)</label>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      try {
                        const url = await handleUploadPublicImage(f, 1600);
                        setWebsiteContent({
                          ...websiteContent,
                          school_profile: { ...websiteContent.school_profile, hero_image_url: url },
                        });
                        notify('Hero image uploaded. Click Save School Profile to publish.');
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Hero upload failed.');
                      }
                    }}
                    className="text-xs"
                  />
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={async () => {
                try {
                  await apiRequest('/api/portal/website-content/school_profile', {
                    method: 'PUT',
                    body: JSON.stringify(websiteContent.school_profile),
                  });
                  notify('School profile & hero section saved.');
                  onContentChanged();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Unable to save school profile.');
                }
              }}
              className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white"
            >
              Save School Profile
            </button>
          </div>

          {/* Contact, WhatsApp, Facebook & Google Maps */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="font-serif text-base font-semibold text-slate-900">Contact, Admission WhatsApp, Facebook & Google Maps Settings</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Official Telephone</label>
                <input
                  type="text"
                  value={websiteContent.contact_info.phone}
                  onChange={(e) =>
                    setWebsiteContent({ ...websiteContent, contact_info: { ...websiteContent.contact_info, phone: e.target.value } })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">School Email</label>
                <input
                  type="email"
                  value={websiteContent.contact_info.email}
                  onChange={(e) =>
                    setWebsiteContent({ ...websiteContent, contact_info: { ...websiteContent.contact_info, email: e.target.value } })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Admission WhatsApp Number (with country code, e.g. 234...)</label>
                <input
                  type="text"
                  value={websiteContent.contact_info.whatsapp_number}
                  onChange={(e) =>
                    setWebsiteContent({ ...websiteContent, contact_info: { ...websiteContent.contact_info, whatsapp_number: e.target.value } })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Official Facebook URL</label>
                <input
                  type="url"
                  value={websiteContent.contact_info.facebook_url}
                  onChange={(e) =>
                    setWebsiteContent({ ...websiteContent, contact_info: { ...websiteContent.contact_info, facebook_url: e.target.value } })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-700">Google Maps Link</label>
                <input
                  type="url"
                  value={websiteContent.contact_info.map_url || 'https://maps.app.goo.gl/mL9on3KP9MDHkeBa6'}
                  onChange={(e) =>
                    setWebsiteContent({ ...websiteContent, contact_info: { ...websiteContent.contact_info, map_url: e.target.value } })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>
            <button
              type="button"
              onClick={async () => {
                try {
                  await apiRequest('/api/portal/website-content/contact_info', {
                    method: 'PUT',
                    body: JSON.stringify(websiteContent.contact_info),
                  });
                  notify('Contact, admission WhatsApp, Facebook, and Google Maps details updated.');
                  onContentChanged();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Unable to save contact settings.');
                }
              }}
              className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white"
            >
              Save Contact & Map Settings
            </button>
          </div>

          {/* Proprietor, Principal & Vice Principal Profiles */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="font-serif text-base font-semibold text-slate-900">
              Leadership Profiles & Portraits (Proprietor, Principal, Vice Principal)
            </h2>
            <div className="grid gap-4 md:grid-cols-3">
              {websiteContent.management_profiles.map((mp, idx) => (
                <div key={mp.role} className="space-y-2.5 rounded-lg border border-slate-200 p-4">
                  <p className="text-xs font-semibold text-emerald-800 uppercase">{mp.role}</p>
                  {mp.photo_url && mp.photo_url.trim() !== '' && (
                    <img src={mp.photo_url} alt={mp.role} className="aspect-[3/4] w-full rounded object-cover object-top" />
                  )}
                  <input
                    type="text"
                    placeholder="Full Name"
                    value={mp.name}
                    onChange={(e) => {
                      const next = [...websiteContent.management_profiles];
                      next[idx] = { ...mp, name: e.target.value };
                      setWebsiteContent({ ...websiteContent, management_profiles: next });
                    }}
                    className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="text"
                    placeholder="Qualifications / Title"
                    value={mp.qualifications}
                    onChange={(e) => {
                      const next = [...websiteContent.management_profiles];
                      next[idx] = { ...mp, qualifications: e.target.value };
                      setWebsiteContent({ ...websiteContent, management_profiles: next });
                    }}
                    className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                  <textarea
                    rows={3}
                    placeholder="Official Message"
                    value={mp.message}
                    onChange={(e) => {
                      const next = [...websiteContent.management_profiles];
                      next[idx] = { ...mp, message: e.target.value };
                      setWebsiteContent({ ...websiteContent, management_profiles: next });
                    }}
                    className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      try {
                        const url = await handleUploadPublicImage(f, 1000);
                        const next = [...websiteContent.management_profiles];
                        next[idx] = { ...mp, photo_url: url };
                        setWebsiteContent({ ...websiteContent, management_profiles: next });
                        notify(`Uploaded portrait for ${mp.role}. Click Save Leadership Profiles to publish.`);
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Portrait upload failed.');
                      }
                    }}
                    className="text-[11px]"
                  />
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={async () => {
                try {
                  await apiRequest('/api/portal/website-content/management_profiles', {
                    method: 'PUT',
                    body: JSON.stringify(websiteContent.management_profiles),
                  });
                  notify('Leadership profiles saved and published.');
                  onContentChanged();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Unable to save leadership profiles.');
                }
              }}
              className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white"
            >
              Save Leadership Profiles
            </button>
          </div>

          {/* Facilities & Laboratories Photos */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-serif text-base font-semibold text-slate-900">
                  Facilities & Laboratory Photographs
                </h2>
                <p className="text-xs text-slate-500">
                  Manage Science Laboratory, Computer Laboratory, and Campus Facility photographs, captions, and categories. Click Save Facilities &amp; Laboratories after changes.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  const next = [
                    ...websiteContent.facilities,
                    {
                      id: `fac-${Date.now()}`,
                      title: 'New School Facility',
                      description: 'Describe this laboratory or learning facility.',
                      image_url: '',
                      category: 'Science Laboratory',
                    },
                  ];
                  setWebsiteContent({ ...websiteContent, facilities: next });
                  notify('Added new facility card. Upload a photograph, fill details, and save.');
                }}
                className="rounded-lg border border-emerald-800 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
              >
                + Add Facility
              </button>
            </div>
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {websiteContent.facilities.map((fac, idx) => (
                <div key={fac.id} className="space-y-2.5 rounded-lg border border-slate-200 p-4">
                  <select
                    aria-label={`Category for ${fac.title}`}
                    value={fac.category}
                    onChange={(e) => {
                      const next = [...websiteContent.facilities];
                      next[idx] = { ...fac, category: e.target.value };
                      setWebsiteContent({ ...websiteContent, facilities: next });
                    }}
                    className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-800"
                  >
                    {!FACILITY_CATEGORY_OPTIONS.includes(fac.category) && (
                      <option value={fac.category}>{fac.category}</option>
                    )}
                    {FACILITY_CATEGORY_OPTIONS.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                  {fac.image_url && fac.image_url.trim() !== '' ? (
                    <img
                      src={fac.image_url}
                      alt={fac.title}
                      className={`aspect-[4/3] w-full rounded ${getAdminCardImageClass(fac.image_url)}`}
                    />
                  ) : (
                    <div className="flex aspect-[4/3] w-full items-center justify-center rounded border border-dashed border-slate-300 bg-slate-50 text-[11px] text-slate-500">
                      Photo Pending Upload
                    </div>
                  )}
                  <input
                    type="text"
                    placeholder="Facility Title"
                    value={fac.title}
                    onChange={(e) => {
                      const next = [...websiteContent.facilities];
                      next[idx] = { ...fac, title: e.target.value };
                      setWebsiteContent({ ...websiteContent, facilities: next });
                    }}
                    className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs font-semibold"
                  />
                  <textarea
                    rows={2}
                    placeholder="Facility Description"
                    value={fac.description}
                    onChange={(e) => {
                      const next = [...websiteContent.facilities];
                      next[idx] = { ...fac, description: e.target.value };
                      setWebsiteContent({ ...websiteContent, facilities: next });
                    }}
                    className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                  <label className="block text-[11px] text-slate-600">
                    <span className="mb-1 block font-medium text-slate-700">Upload / Replace Photo</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        try {
                          const url = await handleUploadPublicImage(f, 1400);
                          const next = [...websiteContent.facilities];
                          next[idx] = { ...fac, image_url: url };
                          setWebsiteContent({ ...websiteContent, facilities: next });
                          notify(`Uploaded photograph for ${fac.title}. Click Save Facilities & Laboratories to publish.`);
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Facility photo upload failed.');
                        }
                      }}
                      className="text-[11px]"
                    />
                  </label>
                  <div className="flex items-center justify-between pt-1 text-[11px]">
                    {fac.image_url ? (
                      <button
                        type="button"
                        onClick={() => {
                          const next = [...websiteContent.facilities];
                          next[idx] = { ...fac, image_url: '' };
                          setWebsiteContent({ ...websiteContent, facilities: next });
                        }}
                        className="text-slate-600 hover:underline"
                      >
                        Clear Photo
                      </button>
                    ) : (
                      <span />
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const next = websiteContent.facilities.filter((_, i) => i !== idx);
                        setWebsiteContent({ ...websiteContent, facilities: next });
                        notify(`Removed "${fac.title}" from draft. Click Save Facilities & Laboratories to confirm.`);
                      }}
                      className="text-red-600 hover:underline"
                    >
                      Remove Facility
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={async () => {
                try {
                  await apiRequest('/api/portal/website-content/facilities', {
                    method: 'PUT',
                    body: JSON.stringify(websiteContent.facilities),
                  });
                  notify('Facilities and laboratory photographs saved.');
                  onContentChanged();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Unable to save facilities.');
                }
              }}
              className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white"
            >
              Save Facilities & Laboratories
            </button>
          </div>
        </div>
      )}

      {/* 11. ADMISSION ENQUIRIES */}
      {section === 'enquiries' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 overflow-x-auto">
          <h2 className="font-serif text-base font-semibold text-slate-900 mb-3">Admission & Contact Enquiries</h2>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3">Name</th>
                <th className="py-2 pr-3">Phone</th>
                <th className="py-2 pr-3">Class / Topic</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 text-right">Update</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {enquiries.map((eq) => (
                <tr key={String(eq.id)}>
                  <td className="py-2.5 pr-3 font-medium">{String(eq.parent_name)}</td>
                  <td className="py-2.5 pr-3 font-mono">{String(eq.phone)}</td>
                  <td className="py-2.5 pr-3">{String(eq.class_of_interest)}</td>
                  <td className="py-2.5 pr-3 capitalize">{String(eq.status)}</td>
                  <td className="py-2.5 text-right">
                    <select
                      value={String(eq.status)}
                      onChange={async (e) => {
                        try {
                          await apiRequest(`/api/portal/enquiries/${eq.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ status: e.target.value }),
                          });
                          loadSectionData();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Unable to update enquiry.');
                        }
                      }}
                      className="rounded border border-slate-300 px-2 py-1 text-xs"
                    >
                      <option value="new">New</option>
                      <option value="contacted">Contacted</option>
                      <option value="enrolled">Enrolled</option>
                      <option value="archived">Archived</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* 12. FEES */}
      {section === 'fees' && meta && (
        <div className="space-y-6">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await apiRequest('/api/portal/fees/categories', {
                  method: 'POST',
                  body: JSON.stringify({
                    name: feeName,
                    amount: Number(feeAmount),
                    class_id: feeClassId || null,
                    session_id: overview?.currentSession?.id || meta.sessions[0]?.id,
                  }),
                });
                notify('Fee category created and applied to session enrollments.');
                setFeeName('');
                setFeeAmount('');
                loadSectionData();
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Unable to create fee category.');
              }
            }}
            className="grid gap-3 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-4"
          >
            <input type="text" required placeholder="Fee Name (e.g. Tuition Fee)" value={feeName} onChange={(e) => setFeeName(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
            <input type="number" required placeholder="Amount (NGN)" value={feeAmount} onChange={(e) => setFeeAmount(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
            <select value={feeClassId} onChange={(e) => setFeeClassId(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
              <option value="">All Classes</option>
              {meta.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <button type="submit" className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white">Create Fee Record</button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white p-5 overflow-x-auto">
            <h2 className="font-serif text-base font-semibold text-slate-900 mb-3">Student Fee Balances</h2>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3">Student</th>
                  <th className="py-2 pr-3">Fee Category</th>
                  <th className="py-2 pr-3 text-right">Due</th>
                  <th className="py-2 pr-3 text-right">Paid</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Update Paid</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {feesData.studentFees.map((sf) => {
                  const id = String(sf.id);
                  const draftVal = feePayInputs[id] ?? String(sf.amount_paid ?? 0);
                  return (
                    <tr key={id}>
                      <td className="py-2 pr-3">{String(sf.full_name)} ({String(sf.reg_number)})</td>
                      <td className="py-2 pr-3">{String(sf.category_name)}</td>
                      <td className="py-2 pr-3 text-right font-mono">{String(sf.amount_due)}</td>
                      <td className="py-2 pr-3 text-right font-mono">{String(sf.amount_paid)}</td>
                      <td className="py-2 pr-3 capitalize font-semibold">{String(sf.status)}</td>
                      <td className="py-2 text-right whitespace-nowrap space-x-1.5">
                        <input
                          type="number"
                          min={0}
                          max={Number(sf.amount_due)}
                          value={draftVal}
                          onChange={(e) => setFeePayInputs((prev) => ({ ...prev, [id]: e.target.value }))}
                          className="w-24 rounded border border-slate-300 px-2 py-0.5 font-mono text-xs"
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await apiRequest(`/api/portal/fees/student/${id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ amount_paid: Number(draftVal) }),
                              });
                              notify('Fee payment updated.');
                              loadSectionData();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Unable to update fee.');
                            }
                          }}
                          className="rounded border border-slate-300 px-2 py-0.5 text-[11px] font-semibold text-slate-800"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await apiRequest(`/api/portal/fees/student/${id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ amount_paid: sf.amount_due }),
                              });
                              notify('Marked fee fully paid.');
                              loadSectionData();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Unable to update fee.');
                            }
                          }}
                          className="rounded border border-emerald-700 px-2 py-0.5 text-[11px] font-semibold text-emerald-800"
                        >
                          Mark Paid
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 13. AUDIT LOGS */}
      {section === 'logs' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-serif text-base font-semibold text-slate-900">System Audit Trail</h2>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                placeholder="Filter logs..."
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadSectionData()}
                className="w-52 rounded-lg border border-slate-300 px-3 py-1.5 text-xs sm:w-60"
              />
              <button
                type="button"
                onClick={() => loadSectionData()}
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Filter
              </button>
            </div>
          </div>
          <div className="max-h-[500px] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3">Timestamp</th>
                  <th className="py-2 pr-3">Actor</th>
                  <th className="py-2 pr-3">Action</th>
                  <th className="py-2">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((l) => (
                  <tr key={String(l.id)}>
                    <td className="py-2 pr-3 font-mono text-[11px] text-slate-500">{String(l.created_at)}</td>
                    <td className="py-2 pr-3">{String(l.actor_name)} ({String(l.actor_role)})</td>
                    <td className="py-2 pr-3 font-mono text-emerald-900">{String(l.action)}</td>
                    <td className="py-2 text-slate-600">{String(l.details || '-')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 14. SETTINGS & GRADING SCALE */}
      {section === 'settings' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="font-serif text-base font-semibold text-slate-900">Promotion & Report Card Settings</h2>
            <div className="flex flex-wrap items-center gap-6 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-slate-700">Promotion Threshold (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={promoThreshold}
                  onChange={(e) => setPromoThreshold(Number(e.target.value))}
                  className="w-32 rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
              <label className="flex items-center gap-2 pt-4">
                <input type="checkbox" checked={showClassAvg} onChange={(e) => setShowClassAvg(e.target.checked)} />
                <span>Show Class Average on Student Report Card</span>
              </label>
            </div>
            <button
              type="button"
              onClick={async () => {
                try {
                  await apiRequest('/api/portal/website-content/academic_settings', {
                    method: 'PUT',
                    body: JSON.stringify({
                      promotion_threshold: promoThreshold,
                      show_class_average_on_report: showClassAvg,
                      attendance_enabled: true,
                      ca1_max: 15,
                      ca2_max: 15,
                      exam_max: 70,
                    }),
                  });
                  notify('Academic assessment policy saved.');
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Unable to save academic policy.');
                }
              }}
              className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white"
            >
              Save Academic Policy
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="font-serif text-base font-semibold text-slate-900">Configurable Grading Scale</h2>
            <div className="space-y-2">
              {scalesDraft.map((sc, i) => (
                <div key={i} className="grid grid-cols-4 gap-2 text-xs">
                  <input
                    type="text"
                    value={sc.grade}
                    onChange={(e) => setScalesDraft((prev) => prev.map((x, idx) => (idx === i ? { ...x, grade: e.target.value } : x)))}
                    className="rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                  />
                  <input
                    type="number"
                    value={sc.min_score}
                    onChange={(e) => setScalesDraft((prev) => prev.map((x, idx) => (idx === i ? { ...x, min_score: Number(e.target.value) } : x)))}
                    className="rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                  />
                  <input
                    type="number"
                    value={sc.max_score}
                    onChange={(e) => setScalesDraft((prev) => prev.map((x, idx) => (idx === i ? { ...x, max_score: Number(e.target.value) } : x)))}
                    className="rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                  />
                  <input
                    type="text"
                    value={sc.remark}
                    onChange={(e) => setScalesDraft((prev) => prev.map((x, idx) => (idx === i ? { ...x, remark: e.target.value } : x)))}
                    className="rounded border border-slate-300 px-2.5 py-1.5"
                  />
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={async () => {
                try {
                  await apiRequest('/api/portal/grading-scales', {
                    method: 'PUT',
                    body: JSON.stringify({ scales: scalesDraft }),
                  });
                  notify('Grading boundaries updated.');
                  loadCore();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Unable to save grading boundaries.');
                }
              }}
              className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white"
            >
              Save Grading Scale
            </button>
          </div>
        </div>
      )}

      {/* 15. SKU AI KNOWLEDGE BASE MANAGEMENT */}
      {section === 'knowledge' && (
        <div className="space-y-6">
          {/* Header Card */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div>
                <h2 className="flex items-center gap-2 font-serif text-lg font-semibold text-slate-900">
                  <Bot className="h-5 w-5 text-emerald-800" />
                  SKU AI Knowledge Management System
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Manage verified school facts across 20 canonical categories. Published changes become immediately retrievable by SKU AI without redeploying code.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    loadSectionData();
                    notify('Knowledge records refreshed from live database.');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Refresh Live
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setKbEditingId('');
                    setKbTitle('');
                    setKbCategory('A_IDENTITY');
                    setKbSubcategory('');
                    setKbContent('');
                    setKbKeywords('');
                    setKbAltQuestions('');
                    setKbRoute('/about');
                    setKbActionLabel('Learn More');
                    setShowKnowledgeModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-800 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-900"
                >
                  <Plus className="h-4 w-4" />
                  Add Knowledge Record
                </button>
              </div>
            </div>

            {/* Quick Metrics */}
            <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4 border-t border-slate-100 pt-4 text-xs">
              <div className="rounded-lg bg-slate-50 p-2.5">
                <span className="text-slate-500">Total Records</span>
                <p className="mt-1 font-serif text-lg font-bold text-slate-900">{knowledgeRecords.length}</p>
              </div>
              <div className="rounded-lg bg-emerald-50 p-2.5">
                <span className="text-emerald-700">Verified & Active</span>
                <p className="mt-1 font-serif text-lg font-bold text-emerald-900">
                  {knowledgeRecords.filter((r) => r.verificationStatus === 'verified').length}
                </p>
              </div>
              <div className="rounded-lg bg-blue-50 p-2.5">
                <span className="text-blue-700">Knowledge Categories</span>
                <p className="mt-1 font-serif text-lg font-bold text-blue-900">
                  {Object.keys(knowledgeCategories).length || 20}
                </p>
              </div>
              <div className="rounded-lg bg-purple-50 p-2.5">
                <span className="text-purple-700">Public Visibility</span>
                <p className="mt-1 font-serif text-lg font-bold text-purple-900">
                  {knowledgeRecords.filter((r) => r.audience === 'public' || r.audience === 'all').length}
                </p>
              </div>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-1 items-center gap-2">
              <div className="relative flex-1 max-w-md">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  placeholder="Search records by title, content, or keyword..."
                  value={knowledgeSearch}
                  onChange={(e) => setKnowledgeSearch(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 py-1.5 pl-8 pr-3 text-xs focus:border-emerald-600 focus:outline-none"
                />
              </div>
              <select
                value={knowledgeFilterCat}
                onChange={(e) => setKnowledgeFilterCat(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-700 focus:border-emerald-600 focus:outline-none"
              >
                <option value="all">All Categories (A–T)</option>
                {Object.entries(knowledgeCategories).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <span className="text-xs text-slate-400">
              Showing{' '}
              {
                knowledgeRecords
                  .filter((r) => knowledgeFilterCat === 'all' || r.category === knowledgeFilterCat)
                  .filter(
                    (r) =>
                      !knowledgeSearch ||
                      String(r.title || '').toLowerCase().includes(knowledgeSearch.toLowerCase()) ||
                      String(r.content || '').toLowerCase().includes(knowledgeSearch.toLowerCase())
                  ).length
              }{' '}
              records
            </span>
          </div>

          {/* Records List */}
          <div className="grid gap-3 sm:grid-cols-2">
            {knowledgeRecords
              .filter((r) => knowledgeFilterCat === 'all' || r.category === knowledgeFilterCat)
              .filter(
                (r) =>
                  !knowledgeSearch ||
                  String(r.title || '').toLowerCase().includes(knowledgeSearch.toLowerCase()) ||
                  String(r.content || '').toLowerCase().includes(knowledgeSearch.toLowerCase())
              )
              .map((rec) => {
                const id = String(rec.id || '');
                const title = String(rec.title || 'Untitled');
                const category = String(rec.category || '');
                const categoryLabel = knowledgeCategories[category] || String(rec.categoryLabel || category);
                const content = String(rec.content || '');
                const status = String(rec.verificationStatus || 'verified');
                const source = String(rec.sourceRef || 'School Source');
                const route = String(rec.route || '');
                const keywords = Array.isArray(rec.keywords) ? rec.keywords : [];

                return (
                  <div key={id} className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 shadow-sm hover:border-slate-300 transition-colors">
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span className="inline-block rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                          {categoryLabel}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              status === 'verified'
                                ? 'bg-emerald-100 text-emerald-800'
                                : status === 'pending'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {status.toUpperCase()}
                          </span>
                        </div>
                      </div>

                      <h3 className="mt-2 text-sm font-semibold text-slate-900">{title}</h3>
                      <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-slate-600 whitespace-pre-line">
                        {content}
                      </p>

                      {keywords.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-1">
                          {keywords.slice(0, 4).map((kw, i) => (
                            <span key={i} className="inline-flex items-center gap-0.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                              <Tag className="h-2.5 w-2.5 text-slate-400" />
                              {String(kw)}
                            </span>
                          ))}
                          {keywords.length > 4 && (
                            <span className="text-[10px] text-slate-400">+{keywords.length - 4} more</span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-[11px] text-slate-400">
                      <span className="truncate max-w-[180px]">Src: {source}</span>
                      <div className="flex items-center gap-2">
                        {route && (
                          <span className="font-mono text-[10px] text-emerald-700">{route}</span>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setKbEditingId(id);
                            setKbTitle(title);
                            setKbCategory(category);
                            setKbSubcategory(String(rec.subcategory || ''));
                            setKbContent(content);
                            setKbKeywords(keywords.join(', '));
                            setKbAltQuestions(Array.isArray(rec.alternativeQuestions) ? rec.alternativeQuestions.join(', ') : '');
                            setKbRoute(route);
                            setKbActionLabel(String(rec.actionLabel || 'Learn More'));
                            setShowKnowledgeModal(true);
                          }}
                          className="font-semibold text-slate-700 hover:text-emerald-800"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            if (!window.confirm(`Are you sure you want to archive "${title}"?`)) return;
                            try {
                              await apiRequest(`/api/portal/knowledge-base/${id}`, { method: 'DELETE' });
                              notify('Record archived.');
                              loadSectionData();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Unable to archive record.');
                            }
                          }}
                          className="text-red-500 hover:text-red-700"
                          title="Archive Record"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
          </div>

          {/* Add / Edit Knowledge Modal */}
          {showKnowledgeModal && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
              <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl bg-white p-6 shadow-xl">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <h3 className="font-serif text-base font-semibold text-slate-900">
                    {kbEditingId ? 'Edit Knowledge Record' : 'Add New School Knowledge Record'}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowKnowledgeModal(false)}
                    className="text-slate-400 hover:text-slate-600"
                  >
                    ✕
                  </button>
                </div>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!kbTitle.trim() || !kbContent.trim() || !kbCategory) {
                      setError('Please fill in title, content, and category.');
                      return;
                    }
                    try {
                      const id = kbEditingId || `rec-custom-${Date.now()}`;
                      await apiRequest('/api/portal/knowledge-base', {
                        method: 'POST',
                        body: JSON.stringify({
                          id,
                          title: kbTitle.trim(),
                          category: kbCategory,
                          subcategory: kbSubcategory.trim() || undefined,
                          content: kbContent.trim(),
                          keywords: kbKeywords
                            .split(',')
                            .map((k) => k.trim())
                            .filter(Boolean),
                          alternativeQuestions: kbAltQuestions
                            .split(',')
                            .map((q) => q.trim())
                            .filter(Boolean),
                          route: kbRoute.trim() || undefined,
                          actionLabel: kbActionLabel.trim() || undefined,
                        }),
                      });
                      notify(kbEditingId ? 'Knowledge record updated.' : 'New knowledge record published.');
                      setShowKnowledgeModal(false);
                      loadSectionData();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Failed to save knowledge record.');
                    }
                  }}
                  className="mt-4 space-y-4 text-xs"
                >
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block font-semibold text-slate-700">Knowledge Category (A–T)</label>
                      <select
                        value={kbCategory}
                        onChange={(e) => setKbCategory(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 p-2"
                      >
                        {Object.entries(knowledgeCategories).map(([key, label]) => (
                          <option key={key} value={key}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700">Subcategory (Optional)</label>
                      <input
                        type="text"
                        placeholder="e.g. Science Subjects, Fee Payments"
                        value={kbSubcategory}
                        onChange={(e) => setKbSubcategory(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 p-2"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700">Record Title</label>
                    <input
                      type="text"
                      placeholder="e.g. Science Laboratory Practical Timetable"
                      value={kbTitle}
                      onChange={(e) => setKbTitle(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 p-2 font-medium"
                      required
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700">Verified Content</label>
                    <textarea
                      rows={5}
                      placeholder="Enter verified, authoritative school facts. SKU AI will cite and ground answers in this text."
                      value={kbContent}
                      onChange={(e) => setKbContent(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 p-2 leading-relaxed"
                      required
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700">
                      Search Keywords (comma-separated)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. physics, chemistry, biology, practicals, lab"
                      value={kbKeywords}
                      onChange={(e) => setKbKeywords(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 p-2"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700">
                      Alternative Question Phrasings (comma-separated)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. When are science practicals held?, Which days do we do labs?"
                      value={kbAltQuestions}
                      onChange={(e) => setKbAltQuestions(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 p-2"
                    />
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block font-semibold text-slate-700">Related Website Route</label>
                      <select
                        value={kbRoute}
                        onChange={(e) => setKbRoute(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 p-2"
                      >
                        <option value="">None</option>
                        <option value="/about">About Us (/about)</option>
                        <option value="/academics">Academics (/academics)</option>
                        <option value="/contact">Contact & Admissions (/contact)</option>
                        <option value="/gallery">Photo Gallery (/gallery)</option>
                        <option value="/news">News & Notices (/news)</option>
                        <option value="/portal">School Portal (/portal)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700">Action Button Label</label>
                      <input
                        type="text"
                        placeholder="e.g. Apply for Admission, View Academics"
                        value={kbActionLabel}
                        onChange={(e) => setKbActionLabel(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 p-2"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
                    <button
                      type="button"
                      onClick={() => setShowKnowledgeModal(false)}
                      className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="rounded-lg bg-emerald-800 px-4 py-2 font-semibold text-white hover:bg-emerald-900"
                    >
                      {kbEditingId ? 'Update Record' : 'Publish to SKU AI'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>
      )}
    </DashboardLayout>
  );
};
