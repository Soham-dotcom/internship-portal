import React from 'react';
import { getMyResults } from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { localDay } from '../../utils/dates';

// Test page for the student API (ROLE_ACCESS_PLAN T14). The score comes from the
// server; the browser never recalculates it.

const StudentResults = () => {
  const { data, loading, error, errorCode, reload } = useApiData(getMyResults);
  const notPublished = errorCode === 'RESULTS_NOT_PUBLISHED';

  return (
    <div className="page-container">
      <div className="page-header">
        <h1 className="page-title">Results</h1>
      </div>
      {notPublished ? (
        <div className="alert-info">Results for this year have not been published yet.</div>
      ) : (
        <LoadGate loading={loading} error={error} onRetry={reload}>
          {data && (
            <div className="section-card">
              <div className="section-card-header">
                <h2 className="section-title">
                  Final score: {data.finalScore === null ? 'Pending' : `${data.finalScore} / 100`}
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">Published {localDay(data.publishedAt)}</p>
              </div>
              <div className="section-card-body overflow-x-auto">
                <table className="data-table">
                  <thead><tr><th>Component</th><th>Mark</th><th>Percent</th><th>Weight</th></tr></thead>
                  <tbody>
                    {data.components.map((c) => (
                      <tr key={c.key}>
                        <td>{c.label}</td>
                        <td>{c.mark === null ? '–' : `${c.mark} / ${c.outOf}`}</td>
                        <td>{c.percent === null ? 'Pending' : `${c.percent}%`}</td>
                        <td>{c.weight}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </LoadGate>
      )}
    </div>
  );
};

export default StudentResults;
