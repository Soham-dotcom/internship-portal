import React, { useEffect, useState } from 'react';
import {
  previewReminders, sendReminders, getReminderBatch,
} from '../../api/axios';
import { confirmDialog, toast } from '../../ui/feedback';

// Reminders (roadmap 6.3 / ROLE_ACCESS_PLAN T16d): nothing is ever sent until an admin
// presses Send and confirms. "SPIT Navy" design, approved 2026-11-02.

const GROUPS = [
  ['weeklyReports', 'Weekly reports', 'Students with overdue weekly reports'],
  ['documents', 'Documents', 'Students with overdue documents'],
  ['marks', 'Marks', 'Examiners who have not submitted marks'],
];

const Figure = ({ value, label, tone = 'text-navy' }) => (
  <div className="flex flex-col">
    <span className={`text-2xl font-extrabold tabular-nums ${tone}`}>{value}</span>
    <span className="text-xs font-semibold text-muted">{label}</span>
  </div>
);

const Reminders = () => {
  const [chosen, setChosen] = useState(['weeklyReports', 'documents', 'marks']);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [batch, setBatch] = useState(null);

  useEffect(() => {
    if (!chosen.length) { setPreview(null); return undefined; }
    let active = true;
    setError('');
    previewReminders(chosen)
      .then((res) => { if (active) setPreview(res.data.data); })
      .catch((err) => { if (active) setError(err.response?.data?.message || 'Could not load the preview.'); });
    return () => { active = false; };
  }, [chosen, batch?.status]);

  // Poll the batch while it is sending.
  useEffect(() => {
    if (!batch || batch.status === 'done') return undefined;
    const timer = setTimeout(async () => {
      try {
        setBatch((await getReminderBatch(batch._id)).data.data);
      } catch {
        /* keep the last known progress; the next tick retries */
      }
    }, 1500);
    return () => clearTimeout(timer);
  }, [batch]);

  const send = async () => {
    const ok = await confirmDialog({
      title: `Send ${preview.willSendNow} reminder email(s)?`,
      message: preview.deferred ? `${preview.deferred} more will have to wait for tomorrow (daily mail limit).` : 'Each person gets one email listing everything they owe.',
      confirmLabel: 'Send reminders',
    });
    if (!ok) return;
    try {
      const res = await sendReminders(chosen);
      setBatch({ _id: res.data.data.batchId, status: 'sending', sent: 0, failed: 0, total: res.data.data.willSendNow });
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not start sending.');
    }
  };

  const done = batch ? batch.sent + batch.failed : 0;

  return (
    <div className="page-container max-w-5xl">
      <header>
        <h1 className="page-title m-0">Mail &amp; reminders</h1>
        <p className="page-subtitle">Nothing is sent automatically. Choose who to remind, check the preview, then send.</p>
      </header>

      <fieldset className="m-0 p-0 border-0 grid grid-cols-1 md:grid-cols-3 gap-3">
        <legend className="sr-only">Who to remind</legend>
        {GROUPS.map(([key, title, detail]) => {
          const on = chosen.includes(key);
          return (
            <label key={key}
              className={`cursor-pointer rounded-card border-2 px-4 py-3.5 flex items-start gap-3 bg-white ${on ? 'border-accent-600' : 'border-line hover:border-slate-300'}`}
            >
              <input type="checkbox" className="mt-1 w-4 h-4 accent-accent-600" checked={on}
                onChange={(e) => setChosen(e.target.checked ? [...chosen, key] : chosen.filter((g) => g !== key))} />
              <span className="flex flex-col">
                <span className="text-[15px] font-bold">{title}</span>
                <span className="text-[13px] text-muted">{detail}</span>
              </span>
            </label>
          );
        })}
      </fieldset>

      {error && <div className="alert-error" role="alert">{error}</div>}
      {!chosen.length && <p className="m-0 text-sm text-muted">Choose at least one group to see who would be reminded.</p>}

      {preview && chosen.length > 0 && (
        <section aria-labelledby="preview-title" className="section-card px-6 py-5 flex flex-col gap-5">
          <h2 id="preview-title" className="section-title m-0">Preview</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <Figure value={preview.willSendNow} label="Emailed now" tone="text-accent-700" />
            <Figure value={preview.alreadyRemindedToday} label="Already reminded in the last 24 hours" />
            <Figure value={preview.deferred} label={`Wait for tomorrow (limit ${preview.dailyLimit} a day)`} tone={preview.deferred ? 'text-attention-800' : 'text-navy'} />
            <Figure value={preview.skippedNoEmail} label="No email address" tone={preview.skippedNoEmail ? 'text-attention-800' : 'text-navy'} />
          </div>

          {preview.sample.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="m-0 text-[13px] font-semibold text-muted">Some of the emails, and what each one lists</p>
              <ul className="m-0 p-0 list-none border border-line rounded-xl divide-y divide-slate-100">
                {preview.sample.map((r) => (
                  <li key={r.email} className="px-4 py-2.5 flex flex-col">
                    <span className="text-sm font-semibold">{r.name || r.email}</span>
                    <span className="text-[13px] text-slate-600">{r.items.join(' · ')}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
            <span className="text-[13px] text-muted">Each person gets one email listing everything they owe.</span>
            <button type="button" className="btn-primary" disabled={!preview.willSendNow || batch?.status === 'sending'} onClick={send}>
              {preview.willSendNow ? `Send ${preview.willSendNow} reminder${preview.willSendNow === 1 ? '' : 's'}` : 'Nobody to remind'}
            </button>
          </div>
        </section>
      )}

      {batch && (
        <section className="section-card px-6 py-4 flex flex-col gap-2" role="status">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-[15px] font-bold">{batch.status === 'done' ? 'Finished' : 'Sending…'}</span>
            <span className="text-[13px] text-muted">{batch.sent} sent, {batch.failed} failed, of {batch.total}</span>
          </div>
          <span className="h-2.5 rounded-full bg-line overflow-hidden" aria-hidden="true">
            <span className={`block h-2.5 ${batch.failed ? 'bg-attention-600' : 'bg-green-700'}`} style={{ width: `${batch.total ? (done / batch.total) * 100 : 0}%` }} />
          </span>
          {batch.failures?.length > 0 && (
            <p className="m-0 text-[13px] text-attention-800">
              Failed: {batch.failures
                // "(all)" means the whole batch stopped (e.g. mail not set up), so the reason matters more than a list.
                .map((f) => (f.email === '(all)' ? `every email (${f.error})` : f.email)).join(', ')}
            </p>
          )}
        </section>
      )}
    </div>
  );
};

export default Reminders;
