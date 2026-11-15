import React, { useCallback, useEffect, useState } from 'react';
import { getYearSettings, getEvaluationSettings, lockYear, unlockYear, setMarksLock, setWeekOpen } from '../api/axios';
import { getAuthYear } from '../auth/session';
import { confirmDialog, promptDialog } from '../ui/feedback';

const MARK_COMPONENTS = [
  { field: 'meeting_attended', label: 'Meeting attendance' },
  { field: 'weekly_reports_completed', label: 'Weekly reports' },
  { field: 'final_report_submitted', label: 'Final report' },
  { field: 'external_marks', label: 'Industry evaluator marks' },
  { field: 'external_viva_marks', label: 'External viva' },
  { field: 'internal_viva_marks', label: 'Internal viva' },
];

const when = (value) => (value ? new Date(value).toLocaleString() : '');

/**
 * Admin-only: finalise an academic year or individual marks components.
 *
 * Once locked, staff can no longer change that data. An administrator still can,
 * but is asked for a reason each time, and the reason is kept in the audit log.
 */
const Locks = () => {
  const year = getAuthYear();
  const [settings, setSettings] = useState(null);
  const [totalWeeks, setTotalWeeks] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });

  const load = useCallback(async () => {
    try {
      const [response, evaluation] = await Promise.all([getYearSettings(), getEvaluationSettings()]);
      setSettings(response.data.data);
      setTotalWeeks(Number(evaluation.data.data?.totalWeeks) || 0);
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Could not load the lock settings.' });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const run = async (action) => {
    setBusy(true);
    try {
      const response = await action();
      setSettings(response.data.data);
      setMessage({ type: 'success', text: response.data.message });
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Nothing was changed.' });
    } finally {
      setBusy(false);
    }
  };

  const askReason = (title, message, confirmLabel) => promptDialog({
    title,
    message,
    label: 'Reason (recorded in the audit log)',
    minLength: 5,
    confirmLabel,
  });

  const handleLockYear = async () => {
    const reason = await promptDialog({
      title: `Lock academic year ${year}?`,
      message: 'Staff will no longer be able to change anything in this year. '
        + 'Administrators can still make corrections, but must give a reason each time.',
      label: 'Reason (optional)',
      placeholder: 'e.g. Results published',
      confirmLabel: 'Lock year',
      danger: true,
    });
    if (reason === null) return;
    run(() => lockYear(reason));
  };

  const handleUnlockYear = async () => {
    const reason = await askReason(`Unlock academic year ${year}?`, 'Everyone will be able to change its data again.', 'Unlock year');
    if (reason) run(() => unlockYear(reason));
  };

  const handleToggleMarks = async (component, isLocked) => {
    if (isLocked) {
      const reason = await askReason(`Unlock "${component.label}"?`, 'Staff will be able to change these marks again.', 'Unlock');
      if (reason) run(() => setMarksLock(component.field, false, reason));
    } else if (await confirmDialog({
      title: `Lock "${component.label}"?`,
      message: 'Staff will no longer be able to change these marks. Administrators can still correct them, with a reason.',
      confirmLabel: 'Lock',
    })) {
      run(() => setMarksLock(component.field, true));
    }
  };

  const openWeeks = new Set(settings?.openWeeks || []);
  const handleToggleWeek = (week) => run(() => setWeekOpen(week, !openWeeks.has(week)));

  const lockFor = (field) => settings?.marksLocks?.find((l) => l.field === field);

  return (
    <div className="page-container max-w-5xl">
      <header>
        <h1 className="page-title m-0">Locks</h1>
        <p className="page-subtitle">
          Protect finished work for academic year {year}, and choose which weekly reports students can submit.
        </p>
      </header>

      {message.text && (
        <div className={`alert-${message.type === 'success' ? 'success' : 'error'}`} role="status">{message.text}</div>
      )}

      {!settings ? (
        <p className="m-0 text-sm text-muted">Loading…</p>
      ) : (
        <>
          <section aria-labelledby="year-lock-title"
            className={`rounded-card border px-6 py-5 flex flex-wrap items-center justify-between gap-4
              ${settings.locked ? 'bg-attention-50 border-attention-200' : 'bg-white border-line'}`}
          >
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2.5">
                <h2 id="year-lock-title" className="section-title m-0">Academic year {year}</h2>
                {settings.locked ? <span className="badge-orange">Locked</span> : <span className="badge-green">Open</span>}
              </div>
              <p className="m-0 text-[13px] text-slate-600">
                {settings.locked
                  ? `Locked ${when(settings.lockedAt)} by ${settings.lockedBy}${settings.lockReason ? ` (${settings.lockReason})` : ''}. The whole year is read-only for staff.`
                  : 'Lock the year once results are published, so nothing changes by accident.'}
              </p>
            </div>
            <button
              type="button"
              className={settings.locked ? 'btn-secondary' : 'btn-danger'}
              onClick={settings.locked ? handleUnlockYear : handleLockYear}
              disabled={busy}
            >
              {settings.locked ? 'Unlock year' : 'Lock year'}
            </button>
          </section>

          <section aria-labelledby="open-weeks-title" className="section-card px-6 py-5 flex flex-col gap-3">
            <div>
              <h2 id="open-weeks-title" className="section-title m-0">Weekly reports open to students</h2>
              <p className="m-0 mt-1 text-[13px] text-muted">
                Students can submit or edit a week's report only while that week is open. Click a week to open or close it.
              </p>
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Weeks open to students">
              {Array.from({ length: totalWeeks }, (_, i) => i + 1).map((week) => {
                const isOpen = openWeeks.has(week);
                return (
                  <button key={week} type="button" aria-pressed={isOpen} disabled={busy} onClick={() => handleToggleWeek(week)}
                    className={`h-9 px-3.5 rounded-full border text-[13px] font-semibold ${isOpen
                      ? 'bg-accent-600 border-accent-600 text-white'
                      : 'bg-white border-slate-300 text-slate-700 hover:border-accent-600 hover:text-accent-700'}`}
                  >
                    Week {week}{isOpen ? ' · Open' : ''}
                  </button>
                );
              })}
            </div>
            <p className="m-0 text-[13px] text-slate-600">
              {openWeeks.size ? `Open now: ${[...openWeeks].sort((a, b) => a - b).map((w) => `week ${w}`).join(', ')}.` : 'No week is open, so students cannot submit any weekly report.'}
            </p>
          </section>

          <section aria-labelledby="marks-locks-title" className="flex flex-col gap-3">
            <div>
              <h2 id="marks-locks-title" className="section-title m-0">Marks</h2>
              <p className="m-0 mt-1 text-[13px] text-muted">Lock each part once its marks are checked. The other parts stay editable.</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {MARK_COMPONENTS.map((component) => {
                const lock = lockFor(component.field);
                return (
                  <article key={component.field}
                    className={`rounded-card border px-4 py-3.5 flex flex-col gap-2 ${lock ? 'bg-attention-50 border-attention-200' : 'bg-white border-line'}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[15px] font-bold">{component.label}</span>
                      {lock ? <span className="badge-orange">Locked</span> : <span className="badge-green">Open</span>}
                    </div>
                    <span className="text-xs text-muted min-h-[1rem]">{lock ? `${when(lock.lockedAt)} by ${lock.lockedBy}` : ''}</span>
                    <div>
                      <button type="button" className="btn-secondary h-9" onClick={() => handleToggleMarks(component, Boolean(lock))} disabled={busy}>
                        {lock ? 'Unlock' : 'Lock'}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
};

export default Locks;
