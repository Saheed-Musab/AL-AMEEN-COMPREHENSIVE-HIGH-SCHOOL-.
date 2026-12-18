import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, CheckCircle2, ClipboardCheck, Megaphone, MessageSquareText, Users } from 'lucide-react';
import type { AuthUser } from '../../types/school';
import { apiRequest, useVisibilityPolling } from '../../lib/api';
import { DashboardLayout, type NavSection } from '../DashboardLayout';

interface PrincipalDashboardProps {
  user: AuthUser;
  onSignOut: () => void;
  onReturnWebsite: () => void;
}

interface SubmissionGroup {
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
  student_count: number;
  avg_score: number;
  last_updated: string;
  teacher_name: string | null;
}

const SECTIONS: NavSection[] = [
  { id: 'overview', label: 'Academic Overview', icon: <BarChart3 className="h-4 w-4" /> },
  { id: 'approvals', label: 'Result Submissions', icon: <ClipboardCheck className="h-4 w-4" /> },
  { id: 'remarks', label: 'Term Remarks', icon: <MessageSquareText className="h-4 w-4" /> },
  { id: 'students', label: 'Student Performance', icon: <Users className="h-4 w-4" /> },
  { id: 'announcements', label: 'Announcements', icon: <Megaphone className="h-4 w-4" /> },
];

export const PrincipalDashboard: React.FC<PrincipalDashboardProps> = ({
  user,
  onSignOut,
  onReturnWebsite,
}) => {
  const [section, setSection] = useState('overview');
  const [metrics, setMetrics] = useState<Record<string, number>>({});
  const [submissions, setSubmissions] = useState<SubmissionGroup[]>([]);
  const [students, setStudents] = useState<Array<Record<string, unknown>>>([]);
  const [announcements, setAnnouncements] = useState<Array<Record<string, unknown>>>([]);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  // Announcement creation
  const [annTitle, setAnnTitle] = useState('');
  const [annCat, setAnnCat] = useState('Academic');
  const [annSummary, setAnnSummary] = useState('');
  const [annBody, setAnnBody] = useState('');

  // Principal term remarks
  const [terms, setTerms] = useState<Array<{ id: string; session_id: string; name: string; is_current: number }>>([]);
  const [sessions, setSessions] = useState<Array<{ id: string; name: string }>>([]);
  const [remEnrollmentId, setRemEnrollmentId] = useState('');
  const [remTermId, setRemTermId] = useState('');
  const [remPrincipalNote, setRemPrincipalNote] = useState('');
  const [remPromotionRec, setRemPromotionRec] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [ov, subRes, stRes, annRes, metaRes] = await Promise.all([
        apiRequest<{ metrics: Record<string, number> }>('/api/portal/admin/overview'),
        apiRequest<{ submissions: SubmissionGroup[] }>('/api/portal/principal/submissions'),
        apiRequest<{ students: Array<Record<string, unknown>> }>('/api/portal/students'),
        apiRequest<{ announcements: Array<Record<string, unknown>> }>('/api/portal/announcements'),
        apiRequest<{
          sessions: Array<{ id: string; name: string }>;
          terms: Array<{ id: string; session_id: string; name: string; is_current: number }>;
        }>('/api/portal/academics/meta'),
      ]);
      setMetrics(ov.metrics || {});
      setSubmissions(subRes.submissions || []);
      setStudents(stRes.students || []);
      setAnnouncements(annRes.announcements || []);
      setSessions(metaRes.sessions || []);
      setTerms(metaRes.terms || []);
      setRemTermId((prev) => {
        if (prev || !metaRes.terms?.length) return prev;
        const cur = metaRes.terms.find((t) => t.is_current) || metaRes.terms[0];
        return cur ? cur.id : prev;
      });
      setLoadFailed(false);
    } catch (err) {
      setLoadFailed(true);
      setError(err instanceof Error ? err.message : 'Unable to load principal dashboard data.');
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useVisibilityPolling(loadAll, 45_000, true);

  const handleReview = async (
    sub: SubmissionGroup,
    decision: 'approve' | 'reject' | 'publish'
  ) => {
    setError('');
    setFeedback('');
    try {
      const res = await apiRequest<{ updated: number; status: string }>('/api/portal/results/review', {
        method: 'POST',
        body: JSON.stringify({
          term_id: sub.term_id,
          class_id: sub.class_id,
          subject_id: sub.subject_id,
          decision,
          rejection_reason: decision === 'reject' ? rejectReason || 'Scores require verification.' : undefined,
        }),
      });
      setFeedback(`Updated ${res.updated} results for ${sub.class_name} ${sub.subject_name} -> ${res.status}.`);
      setRejectReason('');
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    }
  };

  const handlePublishAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      await apiRequest('/api/portal/announcements', {
        method: 'POST',
        body: JSON.stringify({
          title: annTitle,
          category: annCat,
          summary: annSummary,
          body: annBody,
          audience: 'public',
          status: 'published',
        }),
      });
      setFeedback('Announcement published.');
      setAnnTitle('');
      setAnnSummary('');
      setAnnBody('');
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish announcement.');
    }
  };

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
              void loadAll();
            }}
            className="shrink-0 rounded border border-red-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100"
          >
            Retry
          </button>
        </div>
      )}
      {feedback && <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">{feedback}</div>}

      {section === 'overview' && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Enrolled Students</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums">{metrics.totalStudents ?? 0}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Active Teachers</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums">{metrics.totalTeachers ?? 0}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Pending Result Approvals</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-amber-700">{metrics.pendingSubmissions ?? 0}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Published Results</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-800">{metrics.publishedResults ?? 0}</p>
            </div>
          </div>
        </div>
      )}

      {section === 'approvals' && (
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-serif text-lg font-semibold text-slate-900">Teacher Result Submissions</h2>
              <p className="text-xs text-slate-500">Review, approve, reject, or publish approved results to student portals.</p>
            </div>
            <input
              type="text"
              placeholder="Optional rejection reason..."
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              className="w-64 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
            />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3">Session / Term</th>
                  <th className="py-2 pr-3">Class</th>
                  <th className="py-2 pr-3">Subject</th>
                  <th className="py-2 pr-3">Submitted By</th>
                  <th className="py-2 pr-3 text-right">Students</th>
                  <th className="py-2 pr-3 text-right">Class Avg</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {submissions.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-500">
                      {loadFailed ? 'Unable to load result submissions. Click Retry above.' : 'No result submissions yet.'}
                    </td>
                  </tr>
                ) : (
                  submissions.map((sub, i) => (
                    <tr key={i}>
                      <td className="py-2.5 pr-3">{sub.session_name} · {sub.term_name}</td>
                      <td className="py-2.5 pr-3 font-semibold">{sub.class_name}</td>
                      <td className="py-2.5 pr-3">{sub.subject_name}</td>
                      <td className="py-2.5 pr-3">{sub.teacher_name || '-'}</td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{sub.student_count}</td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{sub.avg_score}%</td>
                      <td className="py-2.5 pr-3 capitalize font-medium">{sub.status}</td>
                      <td className="py-2.5 text-right space-x-2 whitespace-nowrap">
                        {sub.status === 'submitted' && (
                          <>
                            <button type="button" onClick={() => handleReview(sub, 'approve')} className="rounded bg-emerald-800 px-2.5 py-1 text-[11px] font-semibold text-white">
                              Approve
                            </button>
                            <button type="button" onClick={() => handleReview(sub, 'reject')} className="rounded bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white">
                              Reject
                            </button>
                          </>
                        )}
                        {(sub.status === 'approved' || sub.status === 'submitted') && (
                          <button type="button" onClick={() => handleReview(sub, 'publish')} className="rounded bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white">
                            Publish
                          </button>
                        )}
                        {sub.status === 'published' && (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Published
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {section === 'remarks' && (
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
                  term_id: remTermId,
                  principal_remark: remPrincipalNote.trim() || undefined,
                  promotion_recommendation: remPromotionRec.trim() || undefined,
                }),
              });
              setFeedback('Principal term remark saved.');
              setRemPrincipalNote('');
              setRemPromotionRec('');
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Unable to save Principal remark.');
            }
          }}
          className="max-w-2xl space-y-4 rounded-xl border border-slate-200 bg-white p-6"
        >
          <h2 className="font-serif text-lg font-semibold text-slate-900">Principal Terminal Remarks & Promotion Status</h2>
          <p className="text-xs text-slate-500">
            Add official Principal remarks and promotion status to student report sheets.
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
                {students.map((s) => (
                  <option key={String(s.enrollment_id)} value={String(s.enrollment_id)}>
                    {String(s.full_name)} ({String(s.reg_number)}) · {String(s.class_name)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Academic Term</label>
              <select
                required
                value={remTermId}
                onChange={(e) => setRemTermId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                {terms.map((t) => {
                  const sess = sessions.find((s) => s.id === t.session_id);
                  return (
                    <option key={t.id} value={t.id}>
                      {sess ? `${sess.name} · ` : ''}{t.name}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Principal’s Official Remark</label>
            <textarea
              rows={3}
              required
              placeholder="e.g. Commendable academic progress. Keep up the discipline."
              value={remPrincipalNote}
              onChange={(e) => setRemPrincipalNote(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Promotion Recommendation (Optional)</label>
            <input
              type="text"
              placeholder="e.g. Promoted to Next Class"
              value={remPromotionRec}
              onChange={(e) => setRemPromotionRec(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
          <button
            type="submit"
            className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-900"
          >
            Save Principal Remark
          </button>
        </form>
      )}

      {section === 'students' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="font-serif text-lg font-semibold text-slate-900">Enrolled Students Directory ({students.length})</h2>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3">Reg No</th>
                  <th className="py-2 pr-3">Full Name</th>
                  <th className="py-2 pr-3">Class</th>
                  <th className="py-2 pr-3">Department</th>
                  <th className="py-2">Session</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {students.map((s) => (
                  <tr key={String(s.enrollment_id)}>
                    <td className="py-2.5 pr-3 font-mono">{String(s.reg_number)}</td>
                    <td className="py-2.5 pr-3 font-medium">{String(s.full_name)}</td>
                    <td className="py-2.5 pr-3">{String(s.class_name)}</td>
                    <td className="py-2.5 pr-3">{String(s.department_name || 'Junior')}</td>
                    <td className="py-2.5">{String(s.session_name)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {section === 'announcements' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <form onSubmit={handlePublishAnnouncement} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-5">
            <h2 className="font-serif text-lg font-semibold text-slate-900">Publish Principal Notice</h2>
            <input type="text" required placeholder="Title" value={annTitle} onChange={(e) => setAnnTitle(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <select value={annCat} onChange={(e) => setAnnCat(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="Academic">Academic</option>
              <option value="Events">Events</option>
              <option value="Admissions">Admissions</option>
              <option value="General">General</option>
            </select>
            <input type="text" required placeholder="Short summary" value={annSummary} onChange={(e) => setAnnSummary(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <textarea rows={4} required placeholder="Full notice" value={annBody} onChange={(e) => setAnnBody(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <button type="submit" className="w-full rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white">
              Publish Notice
            </button>
          </form>

          <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7">
            <h2 className="font-serif text-lg font-semibold text-slate-900">Recent Announcements</h2>
            {announcements.map((a) => (
              <div key={String(a.id)} className="rounded-lg border border-slate-200 p-4">
                <p className="text-xs text-emerald-800 font-semibold">{String(a.category)} · {String(a.publish_date)}</p>
                <p className="mt-1 text-sm font-semibold text-slate-900">{String(a.title)}</p>
                <p className="mt-1 text-xs text-slate-600">{String(a.summary)}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </DashboardLayout>
  );
};
