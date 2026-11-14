import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import * as XLSX from 'xlsx';
import {
  getInternships, getCycleDashboard, getEvaluationSettings, getGroups, recordExport,
} from '../api/axios';
import { isAdmin } from '../auth/session';
import useApiData from '../hooks/useApiData';
import LoadGate from '../components/LoadGate';
import AddStudentModal from '../components/AddStudentModal';
import { localDay } from '../utils/dates';

// Students ("SPIT Navy" design, approved 2026-11-02): filter chips, search, a table with
// each student's weekly-report progress and status, and paging.
// "Behind" and "overdue" come from the dashboard's calculation (?full=1), so both pages agree.
// Group names come from the groups' own member lists, the same source as "No group".

const PAGE_SIZE = 25;

const CHIPS = [
  { key: 'all', label: 'All' },
  { key: 'noGroup', label: 'No group' },
  { key: 'reportsBehind', label: 'Overdue reports' },
  { key: 'documentsOverdue', label: 'Documents overdue' },
  { key: 'toReview', label: 'Documents to review' },
];

const hasDocumentToReview = (s) => Object.values(s.documents || {}).some((d) => d?.status === 'submitted');

// One status per student, the most urgent first.
const statusOf = (s, sets) => {
  if (sets.reportsBehind.has(s.uid)) return ['badge-orange', 'Overdue reports'];
  if (sets.documentsOverdue.has(s.uid)) return ['badge-orange', 'Documents overdue'];
  if (sets.noGroup.has(s.uid)) return ['badge-gray', 'No group'];
  if (hasDocumentToReview(s)) return ['badge-blue', 'To review'];
  return ['badge-green', 'On track'];
};

const ReportBar = ({ done, total }) => (
  <div className="flex items-center gap-2 min-w-[110px]" title={`${done} of ${total} weekly reports`}>
    <span className="flex-1 h-2 rounded-full bg-line overflow-hidden" aria-hidden="true">
      <span className="block h-2 bg-accent-600" style={{ width: `${total ? Math.min(100, (done / total) * 100) : 0}%` }} />
    </span>
    <span className="text-xs font-semibold tabular-nums text-slate-600">{done}/{total}</span>
  </div>
);

const exportRows = (rows, groupOf) => {
  const data = rows.map((s, i) => ({
    'Sr. No': i + 1,
    Name: s.name,
    Email: s.email,
    UID: s.uid,
    Branch: s.branch,
    'Company Name': s.companyName,
    'Company Location': s.companyLocation || '',
    'Internship Type': s.internshipType,
    'Internship Title': s.internshipTitle || '',
    'Start Date': localDay(s.startDate),
    'End Date': localDay(s.endDate),
    Stipend: s.stipend || '',
    Group: groupOf.get(s.uid) || '',
    'External Mentor': s.externalMentorName,
    'Weekly Reports': s.weekly_reports_completed || 0,
    'Document Link': s.documentLink || '',
  }));
  const ws = XLSX.utils.json_to_sheet(data);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Students');
  XLSX.writeFile(wb, `students_${localDay(new Date())}.xlsx`);
  recordExport('student-records', data.length);
};

const InternshipList = () => {
  const students = useApiData(getInternships);
  const cycle = useApiData(() => getCycleDashboard({ full: 1 }));
  const settings = useApiData(getEvaluationSettings);
  const groupList = useApiData(getGroups);
  const [chip, setChip] = useState('all');
  const [search, setSearch] = useState('');
  const [branch, setBranch] = useState('');
  const [group, setGroup] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);

  const all = useMemo(() => students.data || [], [students.data]);
  const totalWeeks = settings.data?.totalWeeks || 0;

  const sets = useMemo(() => {
    const uids = (list) => new Set((list?.items || []).map((s) => s.uid));
    const attention = cycle.data?.attention;
    return {
      noGroup: uids(attention?.studentsWithoutGroup),
      reportsBehind: uids(attention?.overdueWeeklyReports),
      documentsOverdue: uids(attention?.overdueDocuments),
    };
  }, [cycle.data]);

  const inChip = useMemo(() => ({
    all: () => true,
    noGroup: (s) => sets.noGroup.has(s.uid),
    reportsBehind: (s) => sets.reportsBehind.has(s.uid),
    documentsOverdue: (s) => sets.documentsOverdue.has(s.uid),
    toReview: hasDocumentToReview,
  }), [sets]);

  const branches = useMemo(() => [...new Set(all.map((s) => s.branch).filter(Boolean))].sort(), [all]);
  const groupOf = useMemo(() => new Map((groupList.data || [])
    .flatMap((g) => g.students.map((s) => [s.uid, g.groupName]))), [groupList.data]);
  const groups = useMemo(() => (groupList.data || []).map((g) => g.groupName)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), [groupList.data]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return all.filter((s) => inChip[chip](s)
      && (!branch || s.branch === branch)
      && (!group || groupOf.get(s.uid) === group)
      && (!q || [s.name, s.uid, s.email, s.companyName].some((v) => String(v || '').toLowerCase().includes(q))));
  }, [all, chip, branch, group, search, inChip, groupOf]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const shown = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const resetPage = (setter) => (value) => { setter(value); setPage(1); };
  const filtersOn = chip !== 'all' || search || branch || group;

  return (
    <div className="page-container">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title m-0">Students</h1>
          <p className="page-subtitle">
            {students.data ? `${all.length} students this year` : 'Every student in this academic year.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <button type="button" className="btn-secondary" disabled={!filtered.length} onClick={() => exportRows(filtered, groupOf)}>
            Export Excel{filtersOn && filtered.length ? ` (${filtered.length})` : ''}
          </button>
          <button type="button" className="btn-secondary" onClick={() => setAdding(true)}>Add a student</button>
          <Link to="/upload" className="btn-primary no-underline">Import a sheet</Link>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show">
        {CHIPS.map(({ key, label }) => {
          const count = students.data && cycle.data ? all.filter(inChip[key]).length : null;
          const on = chip === key;
          return (
            <button key={key} type="button" aria-pressed={on} onClick={() => resetPage(setChip)(key)}
              className={`h-9 px-3.5 rounded-full text-[13px] font-semibold border transition-colors
                ${on ? 'bg-navy text-white border-navy' : 'bg-white text-slate-700 border-slate-300 hover:border-accent-600'}`}
            >
              {label}{count !== null && <span className={`ml-1.5 ${on ? 'text-navy-200' : 'text-muted'}`}>{count}</span>}
            </button>
          );
        })}
        {isAdmin() && (
          <Link to="/recycle-bin" className="h-9 px-3.5 rounded-full text-[13px] font-semibold border border-dashed border-slate-300 text-muted no-underline flex items-center hover:text-ink">
            Recycle bin
          </Link>
        )}
      </div>

      <section className="section-card overflow-hidden">
        <div className="px-5 py-4 border-b border-line flex flex-wrap gap-3">
          <label className="flex-[1_1_260px]">
            <span className="sr-only">Search students</span>
            <input type="search" className="form-input" placeholder="Search by name, UID, email or company"
              value={search} onChange={(e) => resetPage(setSearch)(e.target.value)} />
          </label>
          <label>
            <span className="sr-only">Branch</span>
            <select className="form-select min-w-[150px]" value={branch} onChange={(e) => resetPage(setBranch)(e.target.value)}>
              <option value="">All branches</option>
              {branches.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          </label>
          <label>
            <span className="sr-only">Group</span>
            <select className="form-select min-w-[150px]" value={group} onChange={(e) => resetPage(setGroup)(e.target.value)}>
              <option value="">All groups</option>
              {groups.map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </label>
        </div>

        <LoadGate loading={students.loading} error={students.error} onRetry={students.reload}>
          {students.data && (
            filtered.length === 0 ? (
              <div className="px-6 py-12 text-center flex flex-col items-center gap-3">
                <p className="m-0 text-sm text-muted">
                  {all.length ? 'No students match these filters.' : 'No students yet. Import the placement sheet to begin.'}
                </p>
                {filtersOn && (
                  <button type="button" className="btn-secondary" onClick={() => { setChip('all'); setSearch(''); setBranch(''); setGroup(''); setPage(1); }}>
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="data-table min-w-[900px]">
                    <thead>
                      <tr>
                        <th>Student</th><th>Branch</th><th>Internship</th><th>Stipend</th>
                        <th>Group</th><th>Weekly reports</th><th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((s) => {
                        const [badge, text] = statusOf(s, sets);
                        return (
                          <tr key={s._id}>
                            <td>
                              <div className="flex flex-col">
                                <span className="font-semibold">{s.name}</span>
                                <span className="text-xs text-muted tabular-nums">{s.uid}</span>
                              </div>
                            </td>
                            <td>{s.branch || '–'}</td>
                            <td>
                              <div className="flex flex-col">
                                <span>{s.companyName || '–'}</span>
                                <span className="text-xs text-muted">{s.internshipTitle || s.internshipType}</span>
                              </div>
                            </td>
                            <td className="tabular-nums">{s.stipend || '–'}</td>
                            <td>{groupOf.get(s.uid) || <span className="text-muted">–</span>}</td>
                            <td><ReportBar done={s.weekly_reports_completed || 0} total={totalWeeks} /></td>
                            <td>{cycle.data ? <span className={badge}>{text}</span> : null}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <nav className="px-5 py-3 border-t border-line flex flex-wrap items-center justify-between gap-3" aria-label="Pages">
                  <span className="text-[13px] text-muted">
                    Showing {(current - 1) * PAGE_SIZE + 1}–{(current - 1) * PAGE_SIZE + shown.length} of {filtered.length}
                  </span>
                  {pages > 1 && (
                    <div className="flex items-center gap-2">
                      <button type="button" className="btn-secondary h-9" disabled={current === 1} onClick={() => setPage(current - 1)}>Previous</button>
                      <span className="text-[13px] font-semibold tabular-nums">Page {current} of {pages}</span>
                      <button type="button" className="btn-secondary h-9" disabled={current === pages} onClick={() => setPage(current + 1)}>Next</button>
                    </div>
                  )}
                </nav>
              </>
            )
          )}
        </LoadGate>
        {cycle.error && <p className="m-0 px-5 py-3 border-t border-line text-[13px] text-attention-800">Statuses are unavailable right now: {cycle.error}</p>}
      </section>

      {adding && <AddStudentModal onClose={() => setAdding(false)} onSaved={() => { setAdding(false); students.reload(); cycle.reload(); }} />}
    </div>
  );
};

export default InternshipList;
