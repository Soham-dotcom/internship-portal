import React, { useEffect, useState } from 'react';
import {
  previewReminders, sendReminders, getReminderBatch,
} from '../../api/axios';
import { confirmDialog, toast } from '../../ui/feedback';

// Office test page for reminders (roadmap 6.3 / ROLE_ACCESS_PLAN T16d): nothing is
// ever sent until an admin presses Send and confirms.

const GROUPS = [
  ['weeklyReports', 'Students with overdue weekly reports'],
  ['documents', 'Students with overdue documents'],
  ['marks', 'Evaluators who have not submitted marks'],
];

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

  return (
    <div className="page-container">
      <div className="page-header">
        <h1 className="page-title">Send reminders</h1>
        <p className="page-subtitle">Nothing is sent automatically. Choose who to remind, check the preview, then send.</p>
      </div>
      <div className="section-card">
        <div className="section-card-body space-y-2">
          {GROUPS.map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={chosen.includes(key)}
                onChange={(e) => setChosen(e.target.checked ? [...chosen, key] : chosen.filter((g) => g !== key))} />
              {label}
            </label>
          ))}
        </div>
      </div>
      {error && <div className="alert-error" role="alert">{error}</div>}
      {preview && (
        <div className="section-card">
          <div className="section-card-body text-sm space-y-2">
            <p><strong>{preview.willSendNow}</strong> will be emailed now
              {preview.alreadyRemindedToday > 0 && `; ${preview.alreadyRemindedToday} were already reminded in the last 24 hours`}
              {preview.deferred > 0 && `; ${preview.deferred} wait for tomorrow (daily limit ${preview.dailyLimit})`}
              {preview.skippedNoEmail > 0 && `; ${preview.skippedNoEmail} have no email address`}.
            </p>
            {preview.sample.length > 0 && (
              <ul className="list-disc ml-5">
                {preview.sample.map((r) => <li key={r.email}>{r.name || r.email}: {r.items.join('; ')}</li>)}
              </ul>
            )}
            <button type="button" className="btn-primary" disabled={!preview.willSendNow || batch?.status === 'sending'} onClick={send}>
              Send reminders
            </button>
          </div>
        </div>
      )}
      {batch && (
        <div className={batch.status === 'done' ? 'alert-success' : 'alert-info'} role="status">
          {batch.status === 'done' ? 'Finished: ' : 'Sending… '}
          {batch.sent} sent, {batch.failed} failed, of {batch.total}.
          {batch.failures?.length > 0 && ` Failed: ${batch.failures
            // "(all)" means the whole batch stopped (e.g. mail not set up), so the reason matters more than a list.
            .map((f) => (f.email === '(all)' ? `every email (${f.error})` : f.email)).join(', ')}`}
        </div>
      )}
    </div>
  );
};

export default Reminders;
