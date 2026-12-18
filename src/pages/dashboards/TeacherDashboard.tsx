import React, { useEffect, useState } from 'react';
import { BookOpen, CalendarCheck, ClipboardEdit, FileSpreadsheet, MessageSquareText, Upload, UserPlus, Users } from 'lucide-react';
import type { AuthUser } from '../../types/school';
import { apiRequest, uploadPortalImage } from '../../lib/api';
import { DashboardLayout, type NavSection } from '../DashboardLayout';

interface TeacherDashboardProps {
  user: AuthUser;
  onSignOut: () => void;
  onReturnWebsite: () => void;
}

interface AcademicMeta {
  sessions: Array<{ id: string; name: string; is_current: number }>;
  terms: Array<{ id: string; session_id: string; name: string; is_current: number }>;
  classes: Array<{ id: string; name: string; level: string }>;
  departments: Array<{ id: string; name: string }>;
  subjects: Array<{ id: string; code: string; name: string }>;
  classSubjects: Array<{ class_id: string; department_id: string | null; subject_id: string }>;
}

interface Assignment {
  id: string;
  class_id: string;
  class_name: string;
  subject_id: string | null;
  subject_name: string | null;
  is_class_teacher: number;
}

interface ScoreRow {
  enrollment_id: string;
  reg_number: string;
  full_name: string;
  department_name: string | null;
  ca1: number;
  ca2: number;
  exam: number;
  total: number;
  grade: string;
  remark: string;
  status: string;
  rejection_reason: string | null;
}

const SECTIONS: NavSection[] = [
  { id: 'overview', label: 'Assigned Classes', icon: <BookOpen className="h-4 w-4" /> },
  { id: 'scores', label: 'Score Entry & Results', icon: <ClipboardEdit className="h-4 w-4" /> },
  { id: 'remarks', label: 'Term Remarks', icon: <MessageSquareText className="h-4 w-4" /> },
  { id: 'students', label: 'Register & View Students', icon: <UserPlus className="h-4 w-4" /> },
  { id: 'attendance', label: 'Daily Attendance', icon: <CalendarCheck className="h-4 w-4" /> },
];

export const TeacherDashboard: React.FC<TeacherDashboardProps> = ({
  user,
  onSignOut,
  onReturnWebsite,
}) => {
  const [section, setSection] = useState('overview');
  const [meta, setMeta] = useState<AcademicMeta | null>(null);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [students, setStudents] = useState<Array<Record<string, unknown>>>([]);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  // Score sheet state
  const [selSession, setSelSession] = useState('');
  const [selTerm, setSelTerm] = useState('');
  const [selClass, setSelClass] = useState('');
  const [selSubject, setSelSubject] = useState('');
  const [scoreRows, setScoreRows] = useState<ScoreRow[]>([]);
  const [csvText, setCsvText] = useState('');
  const [csvReport, setCsvReport] = useState<Array<{ line: number; reg_number: string; status: string; message: string }>>([]);

  // Student registration form
  const [stName, setStName] = useState('');
  const [stGender, setStGender] = useState('Male');
  const [stDob, setStDob] = useState('');
  const [stParent, setStParent] = useState('');
  const [stPhone, setStPhone] = useState('');
  const [stReg, setStReg] = useState('');
  const [stPass, setStPass] = useState('');
  const [stClass, setStClass] = useState('');
  const [stDept, setStDept] = useState('');
  const [stPhotoUrl, setStPhotoUrl] = useState('');
  const [stSubjects, setStSubjects] = useState<string[]>([]);

  // Attendance state
  const [attDate, setAttDate] = useState(new Date().toISOString().slice(0, 10));
  const [attRows, setAttRows] = useState<Array<{ enrollment_id: string; reg_number: string; full_name: string; status: string }>>([]);

  // Term remarks state
  const [remEnrollmentId, setRemEnrollmentId] = useState('');
  const [remTeacherNote, setRemTeacherNote] = useState('');
  const [remPromotionRec, setRemPromotionRec] = useState('');

  const loadMetaAndAssignments = async () => {
    try {
      const [m, a] = await Promise.all([
        apiRequest<AcademicMeta>('/api/portal/academics/meta'),
        apiRequest<{ assignments: Assignment[] }>('/api/portal/teacher-assignments'),
      ]);
      setMeta(m);
      setAssignments(a.assignments);
      const curSess = m.sessions.find((s) => s.is_current) || m.sessions[0];
      const sessTerms = curSess ? m.terms.filter((t) => t.session_id === curSess.id) : m.terms;
      const curTerm = sessTerms.find((t) => t.is_current) || sessTerms[0] || m.terms[0];
      if (curSess && !selSession) setSelSession(curSess.id);
      if (curTerm && !selTerm) setSelTerm(curTerm.id);
      if (a.assignments[0] && !selClass) {
        setSelClass(a.assignments[0].class_id);
        setStClass(a.assignments[0].class_id);
        if (a.assignments[0].subject_id) setSelSubject(a.assignments[0].subject_id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load academic metadata.');
    }
  };

  useEffect(() => {
    loadMetaAndAssignments();
  }, []);

  const loadStudents = () => {
    if (!selSession) return;
    apiRequest<{ students: Array<Record<string, unknown>> }>(`/api/portal/students?session_id=${selSession}`)
      .then((res) => setStudents(res.students || []))
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Unable to load assigned students.');
      });
  };

  useEffect(() => {
    loadStudents();
  }, [selSession, section]);

  // Load dynamic subjects checklist when registering student
  useEffect(() => {
    if (!meta || !stClass) return;
    const cls = meta.classes.find((c) => c.id === stClass);
    const isSenior = cls?.level === 'Senior';
    const mapped = meta.classSubjects
      .filter((cs) => cs.class_id === stClass && (isSenior ? cs.department_id === stDept : cs.department_id === null))
      .map((cs) => cs.subject_id);
    setStSubjects(mapped);
  }, [stClass, stDept, meta]);

  const loadScoreSheet = async () => {
    if (!selSession || !selTerm || !selClass || !selSubject) return;
    setError('');
    try {
      const res = await apiRequest<{ rows: ScoreRow[] }>(
        `/api/portal/results/sheet?session_id=${selSession}&term_id=${selTerm}&class_id=${selClass}&subject_id=${selSubject}`
      );
      setScoreRows(res.rows || []);
    } catch (err) {
      setScoreRows([]);
      setError(err instanceof Error ? err.message : 'Unable to load score sheet.');
    }
  };

  useEffect(() => {
    if (section === 'scores') loadScoreSheet();
  }, [section, selSession, selTerm, selClass, selSubject]);

  const handleScoreChange = (idx: number, field: 'ca1' | 'ca2' | 'exam', val: string) => {
    const num = val === '' ? 0 : Number(val);
    setScoreRows((prev) =>
      prev.map((r, i) => {
        if (i !== idx) return r;
        const next = { ...r, [field]: num };
        next.total = Number((Number(next.ca1 || 0) + Number(next.ca2 || 0) + Number(next.exam || 0)).toFixed(2));
        return next;
      })
    );
  };

  const saveResults = async (action: 'draft' | 'submit') => {
    setError('');
    setFeedback('');
    try {
      const res = await apiRequest<{ count: number; status: string }>('/api/portal/results/save', {
        method: 'POST',
        body: JSON.stringify({
          session_id: selSession,
          term_id: selTerm,
          class_id: selClass,
          subject_id: selSubject,
          action,
          entries: scoreRows.map((r) => ({
            enrollment_id: r.enrollment_id,
            ca1: r.ca1,
            ca2: r.ca2,
            exam: r.exam,
          })),
        }),
      });
      setFeedback(
        action === 'submit'
          ? `Submitted ${res.count} student scores for Principal approval.`
          : `Saved ${res.count} draft scores.`
      );
      loadScoreSheet();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save results.');
    }
  };

  const handleBulkCsv = async () => {
    setError('');
    setFeedback('');
    try {
      const res = await apiRequest<{
        imported: number;
        report: Array<{ line: number; reg_number: string; status: string; message: string }>;
      }>('/api/portal/results/bulk-csv', {
        method: 'POST',
        body: JSON.stringify({
          session_id: selSession,
          term_id: selTerm,
          class_id: selClass,
          subject_id: selSubject,
          csv_text: csvText,
        }),
      });
      setCsvReport(res.report);
      setFeedback(`Imported ${res.imported} CSV rows into draft results.`);
      loadScoreSheet();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV import failed.');
    }
  };

  const handleStudentPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    try {
      const uploadedUrl = await uploadPortalImage(file, 'student', 800);
      setStPhotoUrl(uploadedUrl);
      setFeedback('Student passport photograph uploaded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Photo upload failed.');
    }
  };

  const handleRegisterStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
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
          session_id: selSession,
          class_id: stClass,
          department_id: stDept || undefined,
          subject_ids: stSubjects,
          photo_url: stPhotoUrl || undefined,
          initial_password: stPass,
        }),
      });
      setFeedback(`Student registered cleanly with Registration Number: ${res.reg_number}`);
      setStName('');
      setStParent('');
      setStPhone('');
      setStReg('');
      setStPass('');
      setStPhotoUrl('');
      loadStudents();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not register student.');
    }
  };

  const loadAttendance = () => {
    if (!selSession || !selTerm || !selClass) return;
    apiRequest<{ rows: Array<{ enrollment_id: string; reg_number: string; full_name: string; status: string }> }>(
      `/api/portal/attendance?session_id=${selSession}&term_id=${selTerm}&class_id=${selClass}&date=${attDate}`
    )
      .then((res) => setAttRows(res.rows || []))
      .catch((err) => {
        setAttRows([]);
        setError(err instanceof Error ? err.message : 'Unable to load attendance sheet.');
      });
  };

  useEffect(() => {
    if (section === 'attendance') loadAttendance();
  }, [section, selSession, selTerm, selClass, attDate]);

  const saveAttendance = async () => {
    setError('');
    setFeedback('');
    try {
      await apiRequest('/api/portal/attendance', {
        method: 'POST',
        body: JSON.stringify({
          class_id: selClass,
          term_id: selTerm,
          date: attDate,
          records: attRows.map((r) => ({ enrollment_id: r.enrollment_id, status: r.status })),
        }),
      });
      setFeedback(`Attendance saved for ${attDate}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save attendance.');
    }
  };

  const assignedClassOptions = meta
    ? meta.classes.filter((c) => assignments.some((a) => a.class_id === c.id))
    : [];

  const assignedSubjectOptions = meta
    ? meta.subjects.filter((s) =>
        assignments.some((a) => a.class_id === selClass && (a.subject_id === s.id || a.is_class_teacher === 1))
      )
    : [];

  const selectedRegClassObj = meta?.classes.find((c) => c.id === stClass);
  const availableSubjectsForReg = meta
    ? meta.classSubjects.filter(
        (cs) =>
          cs.class_id === stClass &&
          (selectedRegClassObj?.level === 'Senior' ? cs.department_id === stDept : cs.department_id === null)
      )
    : [];

  return (
    <DashboardLayout
      user={user}
      sections={SECTIONS}
      activeSection={section}
      onSelectSection={setSection}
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
              void loadMetaAndAssignments();
              loadStudents();
              if (section === 'scores') void loadScoreSheet();
              if (section === 'attendance') loadAttendance();
            }}
            className="shrink-0 rounded border border-red-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100"
          >
            Retry
          </button>
        </div>
      )}
      {feedback && <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900">{feedback}</div>}

      {section === 'overview' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="font-serif text-lg font-semibold text-slate-900">Your Class & Subject Assignments</h2>
            {assignments.length === 0 ? (
              <p className="mt-3 text-sm text-slate-600">
                No classes or subjects have been assigned to your account yet. Contact the School Administrator.
              </p>
            ) : (
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {assignments.map((a) => (
                  <div key={a.id} className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                    <p className="text-xs font-semibold text-emerald-800">{a.class_name}</p>
                    <p className="mt-1 text-sm font-semibold text-slate-900">
                      {a.subject_name || (a.is_class_teacher ? 'Class Teacher' : 'Assigned Class')}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {section === 'scores' && meta && (
        <div className="space-y-6">
          <div className="grid gap-3 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Session</label>
              <select value={selSession} onChange={(e) => setSelSession(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs">
                {meta.sessions.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Term</label>
              <select value={selTerm} onChange={(e) => setSelTerm(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs">
                {meta.terms.filter((t) => t.session_id === selSession).map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Assigned Class</label>
              <select value={selClass} onChange={(e) => setSelClass(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs">
                {assignedClassOptions.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Assigned Subject</label>
              <select value={selSubject} onChange={(e) => setSelSubject(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs">
                <option value="">Select Subject</option>
                {assignedSubjectOptions.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
              <div>
                <h2 className="font-serif text-lg font-semibold text-slate-900">Assessment Score Sheet</h2>
                <p className="text-xs text-slate-500">
                  1st CA (Max 15) + 2nd CA (Max 15) + Exam (Max 70) = Total (100). Approved and published rows are locked.
                </p>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => saveResults('draft')} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50">
                  Save Drafts
                </button>
                <button type="button" onClick={() => saveResults('submit')} className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-900">
                  Submit for Approval
                </button>
              </div>
            </div>

            {scoreRows.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500">
                Select an assigned class and subject with enrolled students to enter scores.
              </p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3">Reg No</th>
                      <th className="py-2 pr-3">Student Name</th>
                      <th className="py-2 pr-3">1st CA (15)</th>
                      <th className="py-2 pr-3">2nd CA (15)</th>
                      <th className="py-2 pr-3">Exam (70)</th>
                      <th className="py-2 pr-3 text-right">Total</th>
                      <th className="py-2 pr-3 text-center">Grade</th>
                      <th className="py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {scoreRows.map((row, idx) => {
                      const locked = row.status === 'published' || row.status === 'approved';
                      return (
                        <tr key={row.enrollment_id}>
                          <td className="py-2 pr-3 font-mono">{row.reg_number}</td>
                          <td className="py-2 pr-3 font-medium">{row.full_name}</td>
                          <td className="py-2 pr-3">
                            <input
                              type="number"
                              min={0}
                              max={15}
                              step="0.5"
                              disabled={locked}
                              value={row.ca1}
                              onChange={(e) => handleScoreChange(idx, 'ca1', e.target.value)}
                              className="w-20 rounded border border-slate-300 px-2 py-1 font-mono tabular-nums"
                            />
                          </td>
                          <td className="py-2 pr-3">
                            <input
                              type="number"
                              min={0}
                              max={15}
                              step="0.5"
                              disabled={locked}
                              value={row.ca2}
                              onChange={(e) => handleScoreChange(idx, 'ca2', e.target.value)}
                              className="w-20 rounded border border-slate-300 px-2 py-1 font-mono tabular-nums"
                            />
                          </td>
                          <td className="py-2 pr-3">
                            <input
                              type="number"
                              min={0}
                              max={70}
                              step="0.5"
                              disabled={locked}
                              value={row.exam}
                              onChange={(e) => handleScoreChange(idx, 'exam', e.target.value)}
                              className="w-20 rounded border border-slate-300 px-2 py-1 font-mono tabular-nums"
                            />
                          </td>
                          <td className="py-2 pr-3 text-right font-mono font-semibold tabular-nums">{row.total}</td>
                          <td className="py-2 pr-3 text-center font-mono font-bold">{row.grade}</td>
                          <td className="py-2 capitalize">
                            <span className={row.status === 'rejected' ? 'font-semibold text-red-700' : 'text-slate-600'}>
                              {row.status}
                            </span>
                            {row.rejection_reason && <p className="text-[10px] text-red-600">{row.rejection_reason}</p>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Bulk CSV Import */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="h-4 w-4 text-emerald-800" />
              <h3 className="font-serif text-base font-semibold text-slate-900">Bulk CSV Score Import</h3>
            </div>
            <p className="text-xs text-slate-500">
              Format: <code className="font-mono">reg_number,ca1,ca2,exam</code> (one student per line).
            </p>
            <textarea
              rows={4}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={'reg_number,ca1,ca2,exam\nACHS/2026/0001,12,13,58'}
              className="w-full rounded-lg border border-slate-300 p-3 font-mono text-xs"
            />
            <button
              type="button"
              onClick={handleBulkCsv}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Validate & Import CSV</span>
            </button>
            {csvReport.length > 0 && (
              <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                {csvReport.map((r, i) => (
                  <div key={i} className={r.status === 'error' ? 'text-red-700' : 'text-emerald-800'}>
                    Line {r.line} ({r.reg_number}): {r.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {section === 'remarks' && meta && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setError('');
            setFeedback('');
            try {
              await apiRequest('/api/portal/term-reports', {
                method: 'POST',
                body: JSON.stringify({
                  enrollment_id: remEnrollmentId,
                  term_id: selTerm,
                  teacher_remark: remTeacherNote.trim() || undefined,
                  promotion_recommendation: remPromotionRec.trim() || undefined,
                }),
              });
              setFeedback('Class teacher remark saved cleanly.');
              setRemTeacherNote('');
              setRemPromotionRec('');
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Unable to save term remark.');
            }
          }}
          className="max-w-2xl space-y-4 rounded-xl border border-slate-200 bg-white p-6"
        >
          <h2 className="font-serif text-lg font-semibold text-slate-900">Class Teacher Term Remarks & Recommendation</h2>
          <p className="text-xs text-slate-500">
            Record terminal conduct remarks and promotion recommendations for students in your assigned classes.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Student</label>
              <select
                required
                value={remEnrollmentId}
                onChange={(e) => setRemEnrollmentId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                <option value="">Select Student</option>
                {students.map((st) => (
                  <option key={String(st.enrollment_id)} value={String(st.enrollment_id)}>
                    {String(st.full_name)} ({String(st.reg_number)}) · {String(st.class_name)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Term</label>
              <select
                required
                value={selTerm}
                onChange={(e) => setSelTerm(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                {meta.terms.filter((t) => t.session_id === selSession).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Teacher Remark</label>
            <textarea
              rows={3}
              required
              placeholder="e.g. Diligent in classwork and punctual throughout the term."
              value={remTeacherNote}
              onChange={(e) => setRemTeacherNote(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Promotion Recommendation (Optional)</label>
            <input
              type="text"
              placeholder="e.g. Recommended for Promotion"
              value={remPromotionRec}
              onChange={(e) => setRemPromotionRec(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
          <button
            type="submit"
            className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-900"
          >
            Save Term Remark
          </button>
        </form>
      )}

      {section === 'students' && meta && (
        <div className="grid gap-6 lg:grid-cols-12">
          <form onSubmit={handleRegisterStudent} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-5">
            <h2 className="font-serif text-lg font-semibold text-slate-900">Register New Student</h2>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Student Full Name</label>
              <input type="text" required value={stName} onChange={(e) => setStName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Gender</label>
                <select value={stGender} onChange={(e) => setStGender(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Date of Birth</label>
                <input type="date" value={stDob} onChange={(e) => setStDob(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Parent / Guardian Name</label>
                <input type="text" required value={stParent} onChange={(e) => setStParent(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Guardian Phone</label>
                <input type="tel" required value={stPhone} onChange={(e) => setStPhone(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Assigned Class</label>
                <select value={stClass} onChange={(e) => setStClass(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                  {assignedClassOptions.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              {selectedRegClassObj?.level === 'Senior' && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Department</label>
                  <select required value={stDept} onChange={(e) => setStDept(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    <option value="">Select Dept</option>
                    {meta.departments.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Reg Number (Optional Auto)</label>
                <input type="text" value={stReg} onChange={(e) => setStReg(e.target.value)} placeholder="Auto-generated if blank" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Portal Password</label>
                <input type="password" required minLength={6} value={stPass} onChange={(e) => setStPass(e.target.value)} placeholder="Min 6 chars" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Student Passport Photo (Optional)</label>
              <input type="file" accept="image/jpeg,image/png,image/webp" onChange={handleStudentPhoto} className="text-xs" />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">Subjects Offered ({stSubjects.length} selected)</label>
              <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-3 text-xs">
                {availableSubjectsForReg.map((cs) => {
                  const sub = meta.subjects.find((s) => s.id === cs.subject_id);
                  if (!sub) return null;
                  const checked = stSubjects.includes(sub.id);
                  return (
                    <label key={sub.id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setStSubjects((prev) =>
                            checked ? prev.filter((id) => id !== sub.id) : [...prev, sub.id]
                          )
                        }
                      />
                      <span>{sub.name}</span>
                    </label>
                  );
                })}
              </div>
            </div>
            <button type="submit" className="w-full rounded-lg bg-emerald-800 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-900">
              Register Student
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-emerald-800" />
              <h2 className="font-serif text-lg font-semibold text-slate-900">Assigned Students ({students.length})</h2>
            </div>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">Reg No</th>
                    <th className="py-2 pr-3">Full Name</th>
                    <th className="py-2 pr-3">Class</th>
                    <th className="py-2">Parent Phone</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {students.map((st) => (
                    <tr key={String(st.enrollment_id)}>
                      <td className="py-2.5 pr-3 font-mono">{String(st.reg_number)}</td>
                      <td className="py-2.5 pr-3 font-medium">{String(st.full_name)}</td>
                      <td className="py-2.5 pr-3">{String(st.class_name)}</td>
                      <td className="py-2.5 font-mono">{String(st.parent_phone)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {section === 'attendance' && meta && (
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex flex-wrap gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Class</label>
                <select value={selClass} onChange={(e) => setSelClass(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
                  {assignedClassOptions.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Date</label>
                <input type="date" value={attDate} onChange={(e) => setAttDate(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              </div>
            </div>
            <button type="button" onClick={saveAttendance} className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white">
              Save Daily Attendance
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3">Reg No</th>
                  <th className="py-2 pr-3">Student Name</th>
                  <th className="py-2">Attendance Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {attRows.map((row, idx) => (
                  <tr key={row.enrollment_id}>
                    <td className="py-2.5 pr-3 font-mono">{row.reg_number}</td>
                    <td className="py-2.5 pr-3 font-medium">{row.full_name}</td>
                    <td className="py-2.5">
                      <select
                        value={row.status}
                        onChange={(e) =>
                          setAttRows((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, status: e.target.value } : x))
                          )
                        }
                        className="rounded border border-slate-300 px-2.5 py-1 text-xs"
                      >
                        <option value="present">Present</option>
                        <option value="absent">Absent</option>
                        <option value="late">Late</option>
                        <option value="excused">Excused</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
};
