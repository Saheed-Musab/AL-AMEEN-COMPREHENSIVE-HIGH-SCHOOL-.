import React from 'react';
import { Printer } from 'lucide-react';
import { SchoolCrest } from './SchoolCrest';
import { useAuthorizedImageUrl } from '../lib/api';

export interface ReportResultRow {
  subject_id: string;
  subject_name: string;
  subject_code: string;
  ca1: number;
  ca2: number;
  exam: number;
  total: number;
  grade: string;
  remark: string;
}

interface ReportCardPrintProps {
  schoolName?: string;
  schoolAddress?: string;
  schoolMotto?: string;
  studentName: string;
  regNumber: string;
  gender?: string;
  photoUrl?: string | null;
  className: string;
  departmentName?: string | null;
  sessionName: string;
  termName: string;
  results: ReportResultRow[];
  classAverage?: number | null;
  attendance?: { present_days: number; absent_days: number; late_days: number; total_days: number } | null;
  teacherRemark?: string | null;
  principalRemark?: string | null;
  promotionRecommendation?: string | null;
  promotionThreshold: number;
}

export const ReportCardPrint: React.FC<ReportCardPrintProps> = ({
  schoolName = 'Al-Ameen Comprehensive High School',
  schoolAddress = 'Agbogangan Area, Oyo, Oyo State, Nigeria',
  schoolMotto = 'Knowledge and Creativity',
  studentName,
  regNumber,
  gender,
  photoUrl,
  className,
  departmentName,
  sessionName,
  termName,
  results,
  classAverage,
  attendance,
  teacherRemark,
  principalRemark,
  promotionRecommendation,
  promotionThreshold,
}) => {
  const resolvedPhotoUrl = useAuthorizedImageUrl(photoUrl);
  const totalAggregate = results.reduce((acc, r) => acc + Number(r.total || 0), 0);
  const overallAverage = results.length > 0 ? Number((totalAggregate / results.length).toFixed(2)) : 0;
  const computedRecommendation =
    promotionRecommendation ||
    (results.length === 0
      ? 'Pending'
      : overallAverage >= promotionThreshold
        ? `Promoted (Average ${overallAverage}% >= ${promotionThreshold}%)`
        : `Repeat Recommended (Average ${overallAverage}% < ${promotionThreshold}%)`);

  return (
    <div className="space-y-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3">
        <p className="text-xs text-slate-600">
          Formatted for A4 printing. Use your browser’s <strong>Save as PDF</strong> destination to download as PDF.
        </p>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-900"
        >
          <Printer className="h-4 w-4" />
          <span>Print / Save as PDF</span>
        </button>
      </div>

      <div className="print-only-sheet mx-auto max-w-4xl rounded-xl border border-slate-300 bg-white p-6 text-slate-900 shadow-sm sm:p-8">
        {/* School Header */}
        <div className="flex items-center justify-between gap-4 border-b-2 border-emerald-900 pb-4">
          <SchoolCrest className="h-16 w-16 shrink-0" />
          <div className="text-center">
            <h2 className="font-serif text-xl font-bold tracking-wide text-emerald-950 uppercase sm:text-2xl">
              {schoolName}
            </h2>
            <p className="text-xs font-medium text-slate-600">{schoolAddress}</p>
            <p className="mt-0.5 text-xs font-semibold italic text-amber-700">
              Motto: {schoolMotto}
            </p>
            <p className="mt-2 inline-block border-y border-slate-300 px-4 py-0.5 text-xs font-bold tracking-widest text-slate-900 uppercase">
              Terminal Academic Report Sheet
            </p>
          </div>
          <div className="h-20 w-16 shrink-0 overflow-hidden rounded border border-slate-300 bg-slate-50">
            {resolvedPhotoUrl && resolvedPhotoUrl.trim() !== '' ? (
              <img
                src={resolvedPhotoUrl}
                alt={studentName}
                className="h-full w-full object-cover"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="flex h-full items-center justify-center p-1 text-center text-[10px] text-slate-400">
                Student Photo
              </div>
            )}
          </div>
        </div>

        {/* Student Metadata */}
        <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 border-b border-slate-200 pb-4 text-xs sm:grid-cols-3">
          <div>
            <span className="text-slate-500">Student Name:</span>{' '}
            <strong className="text-slate-900">{studentName}</strong>
          </div>
          <div>
            <span className="text-slate-500">Registration No:</span>{' '}
            <strong className="font-mono text-slate-900">{regNumber}</strong>
          </div>
          <div>
            <span className="text-slate-500">Gender:</span>{' '}
            <strong className="text-slate-900">{gender || '-'}</strong>
          </div>
          <div>
            <span className="text-slate-500">Class:</span>{' '}
            <strong className="text-slate-900">{className}</strong>
          </div>
          <div>
            <span className="text-slate-500">Department:</span>{' '}
            <strong className="text-slate-900">{departmentName || 'Junior Secondary'}</strong>
          </div>
          <div>
            <span className="text-slate-500">Session / Term:</span>{' '}
            <strong className="text-slate-900">
              {sessionName} · {termName}
            </strong>
          </div>
        </div>

        {/* Academic Table */}
        <div className="mt-5 overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-y border-slate-300 bg-slate-100 text-left font-semibold text-slate-800">
                <th className="px-3 py-2">Subject</th>
                <th className="px-2 py-2 text-right tabular-nums">1st CA (15)</th>
                <th className="px-2 py-2 text-right tabular-nums">2nd CA (15)</th>
                <th className="px-2 py-2 text-right tabular-nums">Exam (70)</th>
                <th className="px-2 py-2 text-right tabular-nums">Total (100)</th>
                <th className="px-2 py-2 text-center">Grade</th>
                <th className="px-3 py-2">Remark</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {results.map((r) => (
                <tr key={r.subject_id}>
                  <td className="px-3 py-2 font-medium text-slate-900">{r.subject_name}</td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums">{r.ca1}</td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums">{r.ca2}</td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums">{r.exam}</td>
                  <td className="px-2 py-2 text-right font-mono font-semibold tabular-nums">{r.total}</td>
                  <td className="px-2 py-2 text-center font-mono font-bold text-emerald-900">{r.grade}</td>
                  <td className="px-3 py-2 text-slate-700">{r.remark}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Performance Summary */}
        <div className="mt-5 grid gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs sm:grid-cols-4">
          <div>
            <span className="block text-slate-500">Subjects Offered</span>
            <strong className="mt-0.5 block font-mono text-sm tabular-nums">{results.length}</strong>
          </div>
          <div>
            <span className="block text-slate-500">Total Aggregate</span>
            <strong className="mt-0.5 block font-mono text-sm tabular-nums">
              {totalAggregate.toFixed(1)} / {results.length * 100}
            </strong>
          </div>
          <div>
            <span className="block text-slate-500">Overall Average</span>
            <strong className="mt-0.5 block font-mono text-sm text-emerald-900 tabular-nums">
              {overallAverage}%
            </strong>
          </div>
          <div>
            <span className="block text-slate-500">Class Average</span>
            <strong className="mt-0.5 block font-mono text-sm tabular-nums">
              {classAverage !== undefined && classAverage !== null ? `${classAverage}%` : '—'}
            </strong>
          </div>
        </div>

        {attendance && (
          <div className="mt-3 flex flex-wrap gap-6 text-xs text-slate-700">
            <span>
              Attendance Recorded: <strong className="tabular-nums">{attendance.total_days}</strong> days
            </span>
            <span>
              Present: <strong className="tabular-nums">{attendance.present_days}</strong>
            </span>
            <span>
              Absent: <strong className="tabular-nums">{attendance.absent_days}</strong>
            </span>
            <span>
              Late: <strong className="tabular-nums">{attendance.late_days}</strong>
            </span>
          </div>
        )}

        {/* Remarks & Promotion */}
        <div className="mt-5 space-y-2.5 border-t border-slate-200 pt-4 text-xs">
          <div>
            <span className="font-semibold text-slate-700">Promotion Status / Recommendation: </span>
            <span className="font-semibold text-emerald-900">{computedRecommendation}</span>
          </div>
          <div>
            <span className="font-semibold text-slate-700">Class Teacher’s Remark: </span>
            <span className="text-slate-600">{teacherRemark || 'Good conduct and steady academic effort.'}</span>
          </div>
          <div>
            <span className="font-semibold text-slate-700">Principal’s Remark: </span>
            <span className="text-slate-600">{principalRemark || 'Approved official terminal academic record.'}</span>
          </div>
        </div>

        {/* Signature & Stamp Areas */}
        <div className="mt-8 grid grid-cols-2 gap-8 border-t border-slate-200 pt-6 text-xs">
          <div>
            <div className="h-10 border-b border-dashed border-slate-400" />
            <p className="mt-1.5 font-semibold text-slate-700">Principal’s Signature & Date</p>
          </div>
          <div className="flex flex-col items-end">
            <div className="flex h-16 w-40 items-center justify-center rounded border border-dashed border-slate-400 text-[11px] text-slate-400">
              Official School Stamp
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
