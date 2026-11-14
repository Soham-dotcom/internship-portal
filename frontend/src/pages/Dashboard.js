import React from 'react';
import { Link } from 'react-router-dom';
import { getAnalyticsSummary, getCycleDashboard, getSummaryStats } from '../api/axios';
import { getAuthRole, getAuthYear } from '../auth/session';
import useApiData from '../hooks/useApiData';
import LoadGate from '../components/LoadGate';
import { EmptyState } from '../components/States';
import { BranchDonut, TopCompanies, WeeklyReportsChart } from '../components/dashboard/DashboardCharts';

// Office home ("SPIT Navy" design, approved 2026-11-02): where the cycle stands,
// what needs attention, and three charts. Detailed lists stay on /cycle.

const loadDashboard = () => Promise.all([getCycleDashboard(), getSummaryStats(), getAnalyticsSummary()])
  .then(([cycle, summary, analytics]) => ({
    data: { data: { cycle: cycle.data.data, summary: summary.data.data, analytics: analytics.data.data } },
  }));

const COMPONENTS = [
  ['external_marks', 'Industry'],
  ['external_viva_marks', 'Ext. viva'],
  ['internal_viva_marks', 'Int. viva'],
];

const StatCard = ({ label, value, note, tone = 'muted', children }) => (
  <div className="stat-card flex flex-col gap-2">
    <span className="stat-label">{label}</span>
    <span className="text-[32px] leading-none font-extrabold text-navy">{value}</span>
    {note && <span className={`text-[13px] font-semibold ${{ good: 'text-green-700', warn: 'text-attention-800', muted: 'text-muted' }[tone]}`}>{note}</span>}
    {children}
  </div>
);

const Stage = ({ step, label, value, status, tone }) => (
  <Link to="/cycle" className={`flex flex-col gap-2 p-3.5 rounded-[10px] no-underline hover:ring-2 hover:ring-accent-200
    ${tone === 'later' ? 'bg-slate-100' : 'bg-accent-50'}`}
  >
    <span className={`text-xs font-bold ${tone === 'later' ? 'text-slate-600' : 'text-accent-700'}`}>{step} · {label}</span>
    <span className="text-[22px] leading-none font-extrabold text-navy">{value}</span>
    <span className={`text-xs font-semibold ${{ done: 'text-green-700', warn: 'text-attention-800' }[status.tone] || 'text-muted'}`}>{status.text}</span>
  </Link>
);

/** "1 group", "3 groups". */
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

const stageStatus = (done, total, unit) => (
  total === 0 ? { text: 'Nothing yet' }
    : done >= total ? { text: 'Done', tone: 'done' }
      : { text: `${plural(total - done, unit)} left`, tone: 'warn' }
);

const Dashboard = () => {
  const { data, loading, error, reload } = useApiData(loadDashboard);
  const year = getAuthYear();
  const isAdmin = getAuthRole() === 'admin';

  return (
    <div className="page-container">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title m-0">Internship cycle {year}</h1>
          <p className="page-subtitle">Where the cycle stands and what needs attention today.</p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <Link to="/result-sheet" className="btn-secondary no-underline">Result sheet</Link>
          {isAdmin && <Link to="/reminders" className="btn-primary no-underline">Send reminders</Link>}
        </div>
      </header>

      <LoadGate loading={loading} error={error} onRetry={reload}>
        {data && (data.cycle.stages.students === 0 ? (
          <EmptyState
            title="No students in this academic year yet"
            message="Import the placement spreadsheet to get started. The dashboard fills in as soon as records are added."
            action={{ label: 'Import a sheet', to: '/upload' }}
          />
        ) : <DashboardBody data={data} />)}
      </LoadGate>
    </div>
  );
};

const DashboardBody = ({ data }) => {
  const { stages, queues, attention } = data.cycle;
  const marksMin = Math.min(...COMPONENTS.map(([key]) => stages.marksSubmitted[key]));
  const missingExaminer = attention.groupsWithoutEvaluators.total;
  const toReview = queues.changeRequests + queues.documentsToReview;

  const attentionItems = [
    { count: attention.studentsWithoutGroup.total, one: 'student', text: 'not in a group', hint: 'Need an evaluation group', action: 'Assign', to: '/groups' },
    { count: missingExaminer, one: 'group', text: 'missing an examiner', hint: attention.groupsWithoutEvaluators.items.slice(0, 3).map((g) => g.name).join(', '), action: 'Assign', to: '/all-groups' },
    { count: attention.marksNotSubmitted.total, one: 'examiner', text: 'yet to submit marks', hint: 'At least one group still open', action: 'Remind', to: '/reminders' },
    { count: attention.overdueWeeklyReports.total, one: 'student', text: 'with overdue weekly reports', hint: 'Due date has passed', action: 'Remind', to: '/reminders' },
    { count: attention.overdueDocuments.total, one: 'student', text: 'with overdue documents', hint: 'Not submitted, or sent back', action: 'Remind', to: '/reminders' },
    { count: queues.changeRequests, one: 'correction request', text: 'to review', hint: 'Students asking to change their details', action: 'Review', to: '/change-requests' },
    { count: queues.documentsToReview, one: 'document', text: 'to verify', hint: 'Document links submitted by students', action: 'Review', to: '/document-review' },
  ].filter((item) => item.count > 0);

  return (
    <>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
        <StatCard label="Students" value={stages.students}
          note={`${stages.grouped} in a group`} tone={stages.grouped === stages.students ? 'good' : 'warn'} />
        <StatCard label="Evaluation groups" value={stages.groups}
          note={missingExaminer ? `${missingExaminer} missing an examiner` : 'All have both examiners'} tone={missingExaminer ? 'warn' : 'good'} />
        <StatCard label="Companies" value={data.summary.totalCompanies ?? '–'} note="Across all students" />
        <StatCard label="Marks submitted" value={`${marksMin} / ${stages.groups}`}>
          <div className="flex flex-col gap-1.5" aria-label="Marks submitted per component">
            {COMPONENTS.map(([key, label]) => (
              <div key={key} className="grid grid-cols-[4.5rem_minmax(0,1fr)_2.5rem] items-center gap-2 text-xs text-muted">
                <span>{label}</span>
                <span className="h-1.5 rounded bg-slate-100" aria-hidden="true">
                  <span className="block h-1.5 rounded bg-accent-600" style={{ width: `${stages.groups ? (stages.marksSubmitted[key] / stages.groups) * 100 : 0}%` }} />
                </span>
                <span className="text-right">{stages.marksSubmitted[key]}</span>
              </div>
            ))}
          </div>
        </StatCard>
      </div>

      <section aria-labelledby="pipeline-title" className="section-card px-6 py-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 id="pipeline-title" className="section-title m-0">Where the cycle stands</h2>
          <Link to="/cycle" className="text-[13px] font-semibold no-underline">See who is in each stage</Link>
        </div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-2.5">
          <Stage step={1} label="Students imported" value={stages.students} status={{ text: 'Done', tone: 'done' }} />
          <Stage step={2} label="Students in groups" value={stages.grouped} status={stageStatus(stages.grouped, stages.students, 'student')} />
          <Stage step={3} label="Groups with both examiners" value={`${stages.groupsWithBothEvaluators} / ${stages.groups}`} status={stageStatus(stages.groupsWithBothEvaluators, stages.groups, 'group')} />
          <Stage step={4} label="Rosters emailed" value={`${stages.groupsMailed} / ${stages.groups}`} status={stageStatus(stages.groupsMailed, stages.groups, 'group')} />
          <Stage step={5} label="Groups with all marks" value={`${marksMin} / ${stages.groups}`} status={stageStatus(marksMin, stages.groups, 'group')} tone="later" />
          <Stage step={6} label="Results published" value={stages.resultsPublished ? 'Yes' : 'Not yet'}
            status={stages.resultsPublished ? { text: 'Students can see results', tone: 'done' } : { text: 'Publish once all marks are in' }} tone="later" />
        </div>
      </section>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(380px,1fr))] gap-4">
        <section aria-labelledby="attention-title" className="section-card px-6 py-5 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 id="attention-title" className="section-title m-0">Needs attention</h2>
            <span className={attentionItems.length ? 'badge-orange' : 'badge-green'}>
              {attentionItems.length ? plural(attentionItems.length, 'item') : 'All clear'}
            </span>
          </div>
          {attentionItems.length === 0 ? (
            <p className="m-0 text-sm text-muted">Nothing is waiting on the office right now.</p>
          ) : (
            <ul className="m-0 p-0 list-none">
              {attentionItems.map((item) => (
                <li key={item.to + item.text} className="flex items-center justify-between gap-3 py-3 border-t border-slate-100 first:border-t-0">
                  <div className="flex flex-col min-w-0">
                    <span className="text-sm font-semibold">{plural(item.count, item.one)} {item.text}</span>
                    {item.hint && <span className="text-[13px] text-muted truncate">{item.hint}</span>}
                  </div>
                  <Link to={item.to} className="text-[13px] font-bold no-underline whitespace-nowrap">{item.action}</Link>
                </li>
              ))}
            </ul>
          )}
          {toReview > 0 && <p className="m-0 text-xs text-muted">{plural(toReview, 'item')} waiting in the review queues.</p>}
        </section>

        {stages.weeklySubmitted?.length > 0 && <WeeklyReportsChart weeks={stages.weeklySubmitted} students={stages.students} />}
        <BranchDonut branches={(data.summary.branchWiseCount || []).map((b) => ({ branch: b._id, count: b.count }))} />
        <TopCompanies companies={data.analytics.companies || []} />
      </div>
    </>
  );
};

export default Dashboard;
