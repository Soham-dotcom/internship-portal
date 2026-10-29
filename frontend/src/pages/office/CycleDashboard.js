import React from 'react';
import { Link } from 'react-router-dom';
import { getCycleDashboard } from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';

// Office test page for the cycle dashboard (roadmap 6.1 / ROLE_ACCESS_PLAN T16b).

const Stat = ({ label, value, of }) => (
  <div className="stat-card">
    <p className="stat-label">{label}</p>
    <p className="stat-value">{value}{of !== undefined && <span className="stat-secondary"> / {of}</span>}</p>
  </div>
);

const AttentionList = ({ title, list, render }) => (
  <div className="section-card">
    <div className="section-card-header">
      <h2 className="section-title">{title} <span className={list.total ? 'badge-red' : 'badge-green'}>{list.total}</span></h2>
      {list.total > list.items.length && <p className="text-xs text-gray-500">Showing {list.items.length} of {list.total}</p>}
    </div>
    {list.total > 0 && <ul className="section-card-body text-sm space-y-1">{list.items.map(render)}</ul>}
  </div>
);

const CycleDashboard = () => {
  const { data, loading, error, reload } = useApiData(getCycleDashboard);
  return (
    <div className="page-container">
      <div className="page-header">
        <h1 className="page-title">Cycle dashboard</h1>
        <p className="page-subtitle">Where this year's cycle stands, and who still owes what.</p>
      </div>
      <LoadGate loading={loading} error={error} onRetry={reload}>
        {data && (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Stat label="Students in a group" value={data.stages.grouped} of={data.stages.students} />
              <Stat label="Groups with both evaluators" value={data.stages.groupsWithBothEvaluators} of={data.stages.groups} />
              <Stat label="Groups mailed" value={data.stages.groupsMailed} of={data.stages.groups} />
              <Stat label="Results" value={data.stages.resultsPublished ? 'Published' : 'Not published'} />
              <Stat label="Industry marks submitted" value={data.stages.marksSubmitted.external_marks} of={data.stages.groups} />
              <Stat label="External viva submitted" value={data.stages.marksSubmitted.external_viva_marks} of={data.stages.groups} />
              <Stat label="Internal viva submitted" value={data.stages.marksSubmitted.internal_viva_marks} of={data.stages.groups} />
              <Stat label="To review" value={`${data.queues.changeRequests} corrections · ${data.queues.documentsToReview} documents`} />
            </div>
            <p className="text-sm">
              <Link className="text-blue-700 underline" to="/change-requests">Review corrections</Link>{' · '}
              <Link className="text-blue-700 underline" to="/document-review">Review documents</Link>{' · '}
              <Link className="text-blue-700 underline" to="/reminders">Send reminders</Link>{' · '}
              <Link className="text-blue-700 underline" to="/deadlines">Deadlines</Link>
            </p>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <AttentionList title="Students without a group" list={data.attention.studentsWithoutGroup}
                render={(s) => <li key={s.uid}>{s.name} ({s.uid}) {s.branch}</li>} />
              <AttentionList title="Groups missing an evaluator" list={data.attention.groupsWithoutEvaluators}
                render={(g) => <li key={g.groupId}>{g.name}: no {g.missing.join(' or ')} evaluator</li>} />
              <AttentionList title="Marks not submitted" list={data.attention.marksNotSubmitted}
                render={(g) => <li key={`${g.groupId}-${g.evaluator.role}`}>{g.name}: {g.evaluator.name} ({g.evaluator.email})</li>} />
              <AttentionList title="Overdue weekly reports" list={data.attention.overdueWeeklyReports}
                render={(s) => <li key={s.uid}>{s.name} ({s.uid}): week {s.weeks.join(', ')}</li>} />
              <AttentionList title="Overdue documents" list={data.attention.overdueDocuments}
                render={(s) => <li key={s.uid}>{s.name} ({s.uid}): {s.documents.join(', ')}</li>} />
            </div>
          </>
        )}
      </LoadGate>
    </div>
  );
};

export default CycleDashboard;
