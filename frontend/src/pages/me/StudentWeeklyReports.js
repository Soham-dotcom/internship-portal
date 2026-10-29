import React, { useState } from 'react';
import { getMyWeeklyReports, saveMyWeeklyReport } from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { toast } from '../../ui/feedback';

// Test page for the student API (ROLE_ACCESS_PLAN T14).

const WeekRow = ({ week, locked, onSaved }) => {
  const [summary, setSummary] = useState(week.summary);
  const [link, setLink] = useState(week.link);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = summary !== week.summary || link !== week.link;

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await saveMyWeeklyReport(week.week, summary, link);
      toast.success(`Week ${week.week} saved.`);
      onSaved();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save this week.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="border-t border-gray-100 py-3 first:border-t-0">
      <p className="text-sm font-semibold text-gray-800">
        Week {week.week} {week.summary ? <span className="badge-green ml-2">Submitted</span> : <span className="badge-gray ml-2">Not yet</span>}
      </p>
      <label className="form-label mt-2" htmlFor={`w${week.week}-summary`}>Summary</label>
      <textarea id={`w${week.week}-summary`} className="form-input" rows={3} maxLength={2000} value={summary}
        disabled={locked} onChange={(e) => setSummary(e.target.value)} />
      <label className="form-label mt-2" htmlFor={`w${week.week}-link`}>Link to the full report (https://)</label>
      <input id={`w${week.week}-link`} className="form-input" value={link} placeholder="https://drive.google.com/…"
        disabled={locked} onChange={(e) => setLink(e.target.value)} />
      {error && <div className="alert-error mt-2" role="alert">{error}</div>}
      {!locked && (
        <button type="button" className="btn-primary mt-2" disabled={!dirty || saving} onClick={save}>
          {saving ? 'Saving…' : 'Save week'}
        </button>
      )}
    </div>
  );
};

const StudentWeeklyReports = () => {
  const { data, loading, error, reload } = useApiData(getMyWeeklyReports);
  return (
    <div className="page-container">
      <div className="page-header">
        <h1 className="page-title">Weekly reports</h1>
        <p className="page-subtitle">A short summary and a link to the full report, for each week.</p>
      </div>
      <LoadGate loading={loading} error={error} onRetry={reload}>
        {data && (
          <div className="section-card">
            <div className="section-card-body">
              {data.locked && <div className="alert-warning mb-3">The office has locked weekly reports, so they can no longer be changed.</div>}
              {data.weeks.map((week) => (
                <WeekRow key={`${week.week}-${week.summary}-${week.link}`} week={week} locked={data.locked} onSaved={reload} />
              ))}
            </div>
          </div>
        )}
      </LoadGate>
    </div>
  );
};

export default StudentWeeklyReports;
