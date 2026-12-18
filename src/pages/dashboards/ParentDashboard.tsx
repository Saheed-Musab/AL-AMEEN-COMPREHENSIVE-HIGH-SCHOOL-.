import React, { useCallback, useEffect, useState } from 'react';
import { Award, KeyRound, Megaphone, Users, Wallet } from 'lucide-react';
import type { AuthUser } from '../../types/school';
import { apiRequest, useAuthorizedImageUrl, useVisibilityPolling } from '../../lib/api';
import { DashboardLayout, type NavSection } from '../DashboardLayout';
import { ReportCardPrint, type ReportResultRow } from '../../components/ReportCardPrint';

interface ParentDashboardProps {
  user: AuthUser;
  onSignOut: () => void;
  onReturnWebsite: () => void;
}

interface ChildBundle {
  relationship: string;
  profile: {
    id: string;
    reg_number: string;
    full_name: string;
    gender: string;
    date_of_birth: string | null;
    parent_name: string;
    parent_phone: string;
    admission_date: string;
    photo_url: string | null;
  };
  enrollments: Array<{
    id: string;
    session_id: string;
    session_name: string;
    class_id: string;
    class_name: string;
    department_name: string | null;
    status: string;
  }>;
  publishedResults: Array<ReportResultRow & { enrollment_id: string; term_id: string }>;
  termReports: Array<{
    enrollment_id: string;
    term_id: string;
    teacher_remark: string | null;
    principal_remark: string | null;
    promotion_recommendation: string | null;
  }>;
  attendanceSummary: Array<{
    term_id: string;
    present_days: number;
    absent_days: number;
    late_days: number;
    total_days: number;
  }>;
  fees: Array<{
    id: string;
    enrollment_id: string;
    category_name: string;
    amount_due: number;
    amount_paid: number;
    status: string;
    updated_at: string;
  }>;
}

interface ParentDashboardPayload {
  children: ChildBundle[];
  terms: Array<{ id: string; session_id: string; name: string; is_current: number }>;
  classAverages: Array<{ class_id: string; session_id: string; term_id: string; class_avg: number }>;
  promotionThreshold: number;
  announcements: Array<{ id: string; title: string; summary: string; body: string; category: string; publish_date: string }>;
  schoolProfile: { name?: string; location?: string; motto?: string };
}

const SECTIONS: NavSection[] = [
  { id: 'overview', label: 'Linked Wards', icon: <Users className="h-4 w-4" /> },
  { id: 'results', label: 'Published Report Cards', icon: <Award className="h-4 w-4" /> },
  { id: 'fees', label: 'School Fees & Balances', icon: <Wallet className="h-4 w-4" /> },
  { id: 'announcements', label: 'School Notices', icon: <Megaphone className="h-4 w-4" /> },
  { id: 'password', label: 'Change Password', icon: <KeyRound className="h-4 w-4" /> },
];

export const ParentDashboard: React.FC<ParentDashboardProps> = ({
  user,
  onSignOut,
  onReturnWebsite,
}) => {
  const [section, setSection] = useState('overview');
  const [data, setData] = useState<ParentDashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedChildId, setSelectedChildId] = useState('');
  const [selectedEnrollmentId, setSelectedEnrollmentId] = useState('');
  const [selectedTermId, setSelectedTermId] = useState('');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwMsg, setPwMsg] = useState('');
  const [pwErr, setPwErr] = useState('');

  const loadData = useCallback((showSpinner = false) => {
    if (showSpinner) setLoading(true);
    setError('');
    apiRequest<ParentDashboardPayload>('/api/portal/parent/dashboard')
      .then((res) => {
        setData(res);
        if (res.children.length > 0) {
          setSelectedChildId((prevChildId) => {
            const initialChild = res.children.find((c) => c.profile.id === prevChildId) || res.children[0];
            const firstEnr = initialChild.enrollments[0];
            if (firstEnr) {
              setSelectedEnrollmentId((prevEnr) => prevEnr || firstEnr.id);
              const sessionTerms = res.terms.filter((t) => t.session_id === firstEnr.session_id);
              const curTerm = sessionTerms.find((t) => t.is_current) || sessionTerms[0];
              if (curTerm) setSelectedTermId((prevT) => prevT || curTerm.id);
            }
            return initialChild.profile.id;
          });
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load parent portal data.'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadData(true);
  }, [loadData]);

  useVisibilityPolling(() => loadData(false), 45_000, true);

  const activeChild =
    data?.children.find((c) => c.profile.id === selectedChildId) || data?.children[0] || null;
  const resolvedChildPhoto = useAuthorizedImageUrl(activeChild?.profile.photo_url);

  const handleSelectChild = (childId: string) => {
    setSelectedChildId(childId);
    const nextChild = data?.children.find((c) => c.profile.id === childId);
    if (nextChild && nextChild.enrollments[0]) {
      const enr = nextChild.enrollments[0];
      setSelectedEnrollmentId(enr.id);
      const sessionTerms = (data?.terms || []).filter((t) => t.session_id === enr.session_id);
      const curTerm = sessionTerms.find((t) => t.is_current) || sessionTerms[0];
      setSelectedTermId(curTerm?.id || '');
    } else {
      setSelectedEnrollmentId('');
      setSelectedTermId('');
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwErr('');
    setPwMsg('');
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
      });
      setPwMsg(res.message);
      setCurrentPassword('');
      setNewPassword('');
    } catch (err) {
      setPwErr(err instanceof Error ? err.message : 'Unable to update password.');
    }
  };

  if (loading || !data) {
    return (
      <DashboardLayout
        user={user}
        sections={SECTIONS}
        activeSection={section}
        onSelectSection={setSection}
        onSignOut={onSignOut}
        onReturnWebsite={onReturnWebsite}
      >
        {error ? (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-8 text-center">
            <p className="text-sm font-medium text-red-700">{error}</p>
            <button
              type="button"
              onClick={() => loadData(true)}
              className="mt-4 rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-900"
            >
              Retry
            </button>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            Loading parent/guardian academic records...
          </div>
        )}
      </DashboardLayout>
    );
  }

  const activeEnrollment =
    activeChild?.enrollments.find((e) => e.id === selectedEnrollmentId) || activeChild?.enrollments[0];
  const sessionTerms = activeEnrollment
    ? data.terms.filter((t) => t.session_id === activeEnrollment.session_id)
    : [];
  const activeTerm = sessionTerms.find((t) => t.id === selectedTermId) || sessionTerms[0];

  const termResults =
    activeChild && activeEnrollment && activeTerm
      ? activeChild.publishedResults.filter(
          (r) => r.enrollment_id === activeEnrollment.id && r.term_id === activeTerm.id
        )
      : [];

  const termReport =
    activeChild && activeEnrollment && activeTerm
      ? activeChild.termReports.find(
          (tr) => tr.enrollment_id === activeEnrollment.id && tr.term_id === activeTerm.id
        )
      : undefined;

  const attendance =
    activeChild && activeTerm
      ? activeChild.attendanceSummary.find((a) => a.term_id === activeTerm.id) || null
      : null;

  const classAvgRow =
    activeEnrollment && activeTerm
      ? data.classAverages.find(
          (ca) =>
            ca.class_id === activeEnrollment.class_id &&
            ca.session_id === activeEnrollment.session_id &&
            ca.term_id === activeTerm.id
        )
      : undefined;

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
            onClick={() => loadData(false)}
            className="shrink-0 rounded border border-red-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100"
          >
            Retry
          </button>
        </div>
      )}

      {data.children.length > 0 && section !== 'announcements' && section !== 'password' && (
        <div className="no-print mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3.5">
          <div>
            <p className="text-xs font-semibold text-slate-900">Viewing Linked Student Record</p>
            <p className="text-[11px] text-slate-500">
              {data.children.length} linked {data.children.length === 1 ? 'child' : 'children'} on your account
            </p>
          </div>
          <select
            value={activeChild?.profile.id || ''}
            onChange={(e) => handleSelectChild(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-900"
          >
            {data.children.map((c) => (
              <option key={c.profile.id} value={c.profile.id}>
                {c.profile.full_name} ({c.profile.reg_number}) · {c.relationship}
              </option>
            ))}
          </select>
        </div>
      )}

      {data.children.length === 0 && (section === 'overview' || section === 'results' || section === 'fees') ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <h2 className="font-serif text-lg font-semibold text-slate-900">No Linked Students Yet</h2>
          <p className="mt-2 text-xs text-slate-600">
            Your Parent/Guardian account is active, but no student record has been linked yet. Please ask the School Administrator to link your child’s Registration Number to your account.
          </p>
        </div>
      ) : null}

      {section === 'overview' && activeChild && (
        <div className="space-y-6">
          <div className="grid gap-6 rounded-xl border border-slate-200 bg-white p-6 md:grid-cols-12">
            <div className="md:col-span-3">
              <div className="aspect-square w-36 overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
                {resolvedChildPhoto && resolvedChildPhoto.trim() !== '' ? (
                  <img
                    src={resolvedChildPhoto}
                    alt={activeChild.profile.full_name}
                    className="h-full w-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-xs text-slate-400">
                    Student Portrait
                  </div>
                )}
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 md:col-span-9">
              <div>
                <p className="text-xs text-slate-500">Student Name</p>
                <p className="text-base font-semibold text-slate-900">{activeChild.profile.full_name}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Registration Number</p>
                <p className="font-mono text-base font-semibold text-emerald-900">
                  {activeChild.profile.reg_number}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Current Class & Department</p>
                <p className="text-sm font-semibold text-slate-900">
                  {activeChild.enrollments[0]
                    ? `${activeChild.enrollments[0].class_name}${
                        activeChild.enrollments[0].department_name
                          ? ` (${activeChild.enrollments[0].department_name})`
                          : ''
                      }`
                    : 'Not Enrolled'}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Session / Relationship</p>
                <p className="text-sm font-semibold text-slate-900">
                  {activeChild.enrollments[0]?.session_name || '-'} · {activeChild.relationship}
                </p>
              </div>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Published Subject Scores</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {activeChild.publishedResults.length}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Outstanding Fee Items</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {activeChild.fees.filter((f) => f.status !== 'paid').length}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Quick Actions</p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => setSection('results')}
                  className="rounded-lg bg-emerald-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-900"
                >
                  Report Card
                </button>
                <button
                  type="button"
                  onClick={() => setSection('fees')}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  Fee Status
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {section === 'results' && activeChild && (
        <div className="space-y-6">
          <div className="no-print flex flex-wrap items-end gap-4 rounded-xl border border-slate-200 bg-white p-5">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Academic Session</label>
              <select
                value={activeEnrollment?.id || ''}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedEnrollmentId(id);
                  const enr = activeChild.enrollments.find((x) => x.id === id);
                  const nextTerms = enr ? data.terms.filter((t) => t.session_id === enr.session_id) : [];
                  if (nextTerms[0]) setSelectedTermId(nextTerms[0].id);
                }}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                {activeChild.enrollments.map((enr) => (
                  <option key={enr.id} value={enr.id}>
                    {enr.session_name} ({enr.class_name})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Term</label>
              <select
                value={activeTerm?.id || ''}
                onChange={(e) => setSelectedTermId(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                {sessionTerms.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {termResults.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
              No officially published results are available for {activeEnrollment?.session_name} — {activeTerm?.name || 'selected term'} yet.
            </div>
          ) : (
            <ReportCardPrint
              schoolName={data.schoolProfile.name}
              schoolAddress={data.schoolProfile.location}
              schoolMotto={data.schoolProfile.motto}
              studentName={activeChild.profile.full_name}
              regNumber={activeChild.profile.reg_number}
              gender={activeChild.profile.gender}
              photoUrl={activeChild.profile.photo_url}
              className={activeEnrollment?.class_name || ''}
              departmentName={activeEnrollment?.department_name}
              sessionName={activeEnrollment?.session_name || ''}
              termName={activeTerm?.name || ''}
              results={termResults}
              classAverage={classAvgRow?.class_avg ?? null}
              attendance={attendance}
              teacherRemark={termReport?.teacher_remark}
              principalRemark={termReport?.principal_remark}
              promotionRecommendation={termReport?.promotion_recommendation}
              promotionThreshold={data.promotionThreshold}
            />
          )}
        </div>
      )}

      {section === 'fees' && activeChild && (
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="font-serif text-lg font-semibold text-slate-900">
            School Fee Records — {activeChild.profile.full_name}
          </h2>
          {activeChild.fees.length === 0 ? (
            <p className="mt-4 text-xs text-slate-500">No fee items have been assigned to this student yet.</p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-4">Fee Category</th>
                    <th className="py-2 pr-4 text-right">Amount Due (NGN)</th>
                    <th className="py-2 pr-4 text-right">Amount Paid (NGN)</th>
                    <th className="py-2 pr-4 text-right">Balance (NGN)</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeChild.fees.map((fee) => {
                    const balance = Math.max(0, Number(fee.amount_due || 0) - Number(fee.amount_paid || 0));
                    return (
                      <tr key={fee.id}>
                        <td className="py-3 pr-4 font-medium text-slate-900">{fee.category_name}</td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums">{fee.amount_due}</td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums">{fee.amount_paid}</td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums">{balance}</td>
                        <td className="py-3 capitalize font-semibold">{fee.status}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {section === 'announcements' && (
        <div className="space-y-4">
          {data.announcements.map((a) => (
            <article key={a.id} className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span className="font-semibold text-emerald-800">{a.category}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{a.publish_date}</span>
              </div>
              <h3 className="mt-1 font-serif text-lg font-semibold text-slate-900">{a.title}</h3>
              <p className="mt-2 text-sm text-slate-600">{a.body}</p>
            </article>
          ))}
        </div>
      )}

      {section === 'password' && (
        <form onSubmit={handlePasswordChange} className="max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="font-serif text-lg font-semibold text-slate-900">Change Account Password</h2>
          {pwErr && <p className="rounded-lg bg-red-50 p-3 text-xs text-red-700">{pwErr}</p>}
          {pwMsg && <p className="rounded-lg bg-emerald-50 p-3 text-xs text-emerald-800">{pwMsg}</p>}
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Current Password</label>
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">New Password (min 8 characters)</label>
            <input
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <button
            type="submit"
            className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-900"
          >
            Update Password
          </button>
        </form>
      )}
    </DashboardLayout>
  );
};
