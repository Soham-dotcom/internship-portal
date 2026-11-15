import React, { useState } from 'react';
import { getMyWeeklyReports, saveMyWeeklyReport } from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { toast } from '../../ui/feedback';

// Student weekly reports ("SPIT Navy" design, approved 2026-11-02): the next week to
// submit up top, submitted weeks below with an inline edit.

const WeekForm = ({ week, locked, onSaved, onCancel }) => {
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
    <div className="flex flex-col gap-4">
      <div>
        <label className="form-label" htmlFor={`w${week.week}-summary`}>What did you work on this week?</label>
        <textarea id={`w${week.week}-summary`} className="form-input" rows={4} maxLength={2000} value={summary}
          placeholder="Two or three sentences are enough." disabled={locked} onChange={(e) => setSummary(e.target.value)} />
        <span className="text-xs text-muted">{summary.length} / 2000 characters</span>
      </div>
      <div>
        <label className="form-label" htmlFor={`w${week.week}-link`}>Link to your report</label>
        <input id={`w${week.week}-link`} className="form-input" type="url" value={link}
          placeholder="https://drive.google.com/… (shared so the office can open it)"
          disabled={locked} onChange={(e) => setLink(e.target.value)} />
      </div>
      {error && <div className="alert-error" role="alert">{error}</div>}
      {!locked && (
        <div className="flex justify-end gap-2.5">
          {onCancel && <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>}
          <button type="button" className="btn-primary" disabled={!dirty || saving} onClick={save}>
            {saving ? 'Saving…' : week.summary ? `Save week ${week.week}` : `Submit week ${week.week}`}
          </button>
        </div>
      )}
    </div>
  );
};

const SubmittedWeek = ({ week, locked, onSaved }) => {
  const [editing, setEditing] = useState(false);
  return (
    <li className="flex flex-col gap-3 py-3.5 border-t border-slate-100 first:border-t-0">
      <div className="flex gap-4">
        <span className="w-16 shrink-0 text-[13px] font-bold text-accent-700">Week {week.week}</span>
        <div className="flex-1 min-w-0 flex flex-col gap-1">
          <p className="m-0 text-sm leading-relaxed whitespace-pre-line">{week.summary}</p>
          {week.link && <a href={week.link} target="_blank" rel="noopener noreferrer" className="text-[13px] font-semibold no-underline break-all">Open report</a>}
        </div>
        {!locked && week.open && !editing && (
          <button type="button" className="text-[13px] font-semibold text-accent-700 self-start" onClick={() => setEditing(true)}>Edit</button>
        )}
      </div>
      {editing && (
        <div className="ml-20">
          <WeekForm week={week} locked={locked} onSaved={() => { setEditing(false); onSaved(); }} onCancel={() => setEditing(false)} />
        </div>
      )}
    </li>
  );
};

const StudentWeeklyReports = () => {
  const { data, loading, error, reload } = useApiData(getMyWeeklyReports);
  const [picked, setPicked] = useState(null);

  const weeks = data?.weeks || [];
  const submitted = weeks.filter((w) => w.summary);
  // Only weeks the office has opened can be submitted (or edited).
  const open = weeks.filter((w) => w.open && !w.summary);
  const anyOpen = weeks.some((w) => w.open);
  const current = open.find((w) => w.week === picked) || open[0];
  const later = open.filter((w) => w !== current);

  return (
    <div className="page-container">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title m-0">Weekly reports</h1>
          <p className="page-subtitle">Each week needs a short summary and a link to your report. You can submit a week once the internship office opens it.</p>
        </div>
        {data && (
          <div className="flex items-center gap-3">
            <span className="w-40 h-2.5 rounded-full bg-line overflow-hidden" aria-hidden="true">
              <span className="block h-2.5 bg-accent-600" style={{ width: `${weeks.length ? (submitted.length / weeks.length) * 100 : 0}%` }} />
            </span>
            <span className="text-sm font-bold">{submitted.length} of {weeks.length} submitted</span>
          </div>
        )}
      </header>

      <LoadGate loading={loading} error={error} onRetry={reload}>
        {data && (
          <>
            {data.locked && <div className="alert-warning">The office has locked weekly reports, so they can no longer be changed.</div>}

            {!data.locked && !anyOpen && (
              <div className="alert-info">No week is open right now. The internship office opens each week when its report is due.</div>
            )}

            {current && !data.locked && (
              <section aria-labelledby="current-week" className="bg-white border-2 border-accent-600 rounded-card px-6 py-5 flex flex-col gap-4">
                <h2 id="current-week" className="section-title m-0">Week {current.week}</h2>
                <WeekForm key={`${current.week}-${current.summary}-${current.link}`} week={current} locked={data.locked} onSaved={reload} />
              </section>
            )}

            {later.length > 0 && !data.locked && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] text-muted">Also open:</span>
                {later.map((w) => (
                  <button key={w.week} type="button" onClick={() => setPicked(w.week)}
                    className="h-8 px-3 rounded-full border border-slate-300 bg-white text-[13px] font-semibold hover:border-accent-600 hover:text-accent-700"
                  >
                    Week {w.week}
                  </button>
                ))}
              </div>
            )}

            <section aria-labelledby="submitted-weeks" className="section-card px-6 py-5 flex flex-col gap-2">
              <h2 id="submitted-weeks" className="section-title m-0 mb-1">Submitted</h2>
              {submitted.length === 0 ? (
                <p className="m-0 text-sm text-muted">Nothing submitted yet. Your weeks will appear here.</p>
              ) : (
                <ul className="m-0 p-0 list-none">
                  {[...submitted].reverse().map((week) => (
                    <SubmittedWeek key={`${week.week}-${week.summary}-${week.link}`} week={week} locked={data.locked} onSaved={reload} />
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </LoadGate>
    </div>
  );
};

export default StudentWeeklyReports;
