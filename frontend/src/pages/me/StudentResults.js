import React from 'react';
import { getMyResults } from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { ComponentBars, ScoreRing } from '../../components/ScoreRing';
import { localDay } from '../../utils/dates';

// The score comes from the server; the browser never recalculates it.

const StudentResults = () => {
  const { data, loading, error, errorCode, reload } = useApiData(getMyResults);
  const notPublished = errorCode === 'RESULTS_NOT_PUBLISHED';

  return (
    <div className="page-container">
      <header>
        <h1 className="page-title m-0">Results</h1>
        <p className="page-subtitle">Your marks for each part of the evaluation, and how they add up.</p>
      </header>
      {notPublished ? (
        <div className="alert-info">Results for this year have not been published yet. They appear here once the office publishes them.</div>
      ) : (
        <LoadGate loading={loading} error={error} onRetry={reload}>
          {data && (
            <>
              <section aria-labelledby="final-title" className="section-card px-6 py-6 flex flex-wrap items-center gap-8">
                <ScoreRing
                  value={data.finalScore ?? 0} size={160}
                  label={data.finalScore === null ? '–' : String(data.finalScore)}
                  caption={data.finalScore === null ? 'pending' : 'out of 100'}
                />
                <div className="flex flex-col gap-3 flex-[1_1_280px]">
                  <h2 id="final-title" className="section-title m-0">
                    {data.finalScore === null ? 'Final score: pending' : `Final score: ${data.finalScore} / 100`}
                  </h2>
                  <p className="m-0 text-[13px] text-muted">Published {localDay(data.publishedAt)}</p>
                  <ComponentBars components={data.components} />
                </div>
              </section>

              <section className="section-card overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead><tr><th>Component</th><th>Mark</th><th>Percent</th><th>Weight</th></tr></thead>
                    <tbody>
                      {data.components.map((c) => (
                        <tr key={c.key}>
                          <td className="font-semibold">{c.label}</td>
                          <td>{c.mark === null ? '–' : `${c.mark} / ${c.outOf}`}</td>
                          <td>{c.percent === null ? <span className="badge-orange">Pending</span> : `${c.percent}%`}</td>
                          <td>{c.weight}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="m-0 px-6 py-3 border-t border-line text-[13px] text-muted">
                  Final score = each component&apos;s percent × its weight, added up.
                </p>
              </section>
            </>
          )}
        </LoadGate>
      )}
    </div>
  );
};

export default StudentResults;
