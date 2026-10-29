import React, { useState } from 'react';
import { getYearSettings, getEvaluationSettings, saveDeadlines } from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { toast } from '../../ui/feedback';

// Office test page for deadlines (roadmap 6.2 / ROLE_ACCESS_PLAN T16c).

const DOCUMENTS = [
  ['offerLetter', 'Offer letter'], ['joiningLetter', 'Joining letter'],
  ['completionCertificate', 'Completion certificate'], ['finalReport', 'Final report'],
];
const day = (value) => (value ? String(value).slice(0, 10) : '');

const DeadlinesForm = ({ saved, totalWeeks, onSaved }) => {
  const keys = [
    ...Array.from({ length: totalWeeks }, (_, i) => [`week${i + 1}`, `Weekly report, week ${i + 1}`]),
    ...DOCUMENTS,
    ['marks', 'Evaluators\' marks'],
  ];
  const initial = Object.fromEntries(keys.map(([key]) => [key, day(saved[key])]));
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  const changed = Object.fromEntries(Object.entries(form)
    .filter(([key, value]) => value !== initial[key]).map(([key, value]) => [key, value || null]));

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await saveDeadlines(changed);
      toast.success('Deadlines saved.');
      onSaved();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not save. Nothing was changed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="section-card" onSubmit={save}>
      <div className="section-card-body grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {keys.map(([key, label]) => (
          <div key={key}>
            <label htmlFor={`due-${key}`} className="form-label">{label}</label>
            <input id={`due-${key}`} type="date" className="form-input" value={form[key]}
              onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
          </div>
        ))}
      </div>
      <div className="section-card-body">
        <button type="submit" className="btn-primary" disabled={!Object.keys(changed).length || saving}>Save deadlines</button>
      </div>
    </form>
  );
};

const Deadlines = () => {
  const settings = useApiData(getYearSettings);
  const evaluation = useApiData(getEvaluationSettings);
  return (
    <div className="page-container">
      <div className="page-header">
        <h1 className="page-title">Deadlines</h1>
        <p className="page-subtitle">Students and evaluators see these; anything past its date shows as overdue. Clear a date to remove it.</p>
      </div>
      <LoadGate loading={settings.loading || evaluation.loading} error={settings.error || evaluation.error} onRetry={settings.reload}>
        {settings.data && evaluation.data && (
          <DeadlinesForm key={JSON.stringify(settings.data.deadlines)} saved={settings.data.deadlines || {}}
            totalWeeks={evaluation.data.totalWeeks || 8} onSaved={settings.reload} />
        )}
      </LoadGate>
    </div>
  );
};

export default Deadlines;
