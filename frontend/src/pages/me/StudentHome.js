import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  getMyInternship, getMyProgress, getMyNotices, updateMyInternship,
} from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import Notices from '../../components/Notices';
import { toast } from '../../ui/feedback';

// Test page for the student API (ROLE_ACCESS_PLAN T14). The real design is the other team's.

const STATUS_STYLE = {
  done: 'badge-green', in_progress: 'badge-blue', todo: 'badge-gray', attention: 'badge-red',
};
const STATUS_TEXT = {
  done: 'Done', in_progress: 'In progress', todo: 'To do', attention: 'Needs attention',
};
const FIELD_LABELS = {
  phone: 'Phone', startDate: 'Start date', endDate: 'End date', internshipTitle: 'Internship title', companyLocation: 'Company location',
};
const day = (value) => (value ? String(value).slice(0, 10) : '');

const ProgressTracker = ({ progress }) => (
  <div className="section-card">
    <div className="section-card-header">
      <h2 className="section-title">Your progress</h2>
      <p className="text-xs text-gray-500 mt-0.5">{progress.summary.done} of {progress.summary.total} steps done</p>
    </div>
    <ol className="section-card-body space-y-3">
      {progress.steps.map((step) => (
        <li key={step.key} className="flex items-start gap-3">
          <span className={STATUS_STYLE[step.status]}>{STATUS_TEXT[step.status]}</span>
          <div>
            <p className="text-sm font-medium text-gray-800">{step.label}</p>
            <p className="text-sm text-gray-600">{step.detail}</p>
            {step.dueAt && <p className="text-xs text-gray-500">Due {day(step.dueAt)}</p>}
          </div>
        </li>
      ))}
    </ol>
  </div>
);

const EditForm = ({ data, onSaved }) => {
  const { student, editableFields, pendingChange, locked } = data;
  const initial = Object.fromEntries([...editableFields.direct, ...editableFields.needsApproval]
    .map((field) => [field, field.endsWith('Date') ? day(student[field]) : student[field] || '']));
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const changed = Object.fromEntries(Object.entries(form).filter(([field, value]) => value !== initial[field]));
  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await updateMyInternship(changed);
      toast.success('Saved. Corrections to internship details go to the office for approval.');
      onSaved();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save. Nothing was changed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="section-card" onSubmit={save}>
      <div className="section-card-header">
        <h2 className="section-title">Update your details</h2>
        <p className="text-xs text-gray-500 mt-0.5">
          Your phone number changes straight away. Other corrections are sent to the internship office for approval.
        </p>
      </div>
      <div className="section-card-body space-y-3">
        {locked && <div className="alert-warning">This academic year is locked, so details can no longer be changed.</div>}
        {pendingChange?.status === 'pending' && (
          <div className="alert-info">
            Waiting for the office to approve:{' '}
            {Object.entries(pendingChange.fields).map(([f, v]) => `${FIELD_LABELS[f]} → ${f.endsWith('Date') ? day(v.to) : v.to}`).join('; ')}
          </div>
        )}
        {pendingChange?.status === 'rejected' && (
          <div className="alert-warning">The office sent your last correction back: {pendingChange.note}</div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {Object.keys(initial).map((field) => (
            <div key={field}>
              <label htmlFor={`me-${field}`} className="form-label">
                {FIELD_LABELS[field]}{editableFields.needsApproval.includes(field) && ' (needs approval)'}
              </label>
              <input
                id={`me-${field}`}
                className="form-input"
                type={field.endsWith('Date') ? 'date' : 'text'}
                value={form[field]}
                disabled={locked}
                onChange={(e) => setForm({ ...form, [field]: e.target.value })}
              />
            </div>
          ))}
        </div>
        {error && <div className="alert-error" role="alert">{error}</div>}
        <button type="submit" className="btn-primary" disabled={locked || saving || !Object.keys(changed).length}>
          {saving ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </form>
  );
};

const StudentHome = () => {
  const internship = useApiData(getMyInternship);
  const progress = useApiData(getMyProgress);
  const notices = useApiData(getMyNotices);
  const reloadAll = () => { internship.reload(); progress.reload(); };

  return (
    <div className="page-container">
      <div className="page-header">
        <h1 className="page-title">My internship</h1>
        <p className="page-subtitle">
          <Link to="/me/weekly-reports" className="text-blue-700 underline">Weekly reports</Link>{' · '}
          <Link to="/me/documents" className="text-blue-700 underline">Documents</Link>{' · '}
          <Link to="/me/results" className="text-blue-700 underline">Results</Link>
        </p>
      </div>
      {notices.data?.length > 0 && <Notices notices={notices.data} />}
      <LoadGate loading={progress.loading} error={progress.error} onRetry={progress.reload}>
        {progress.data && <ProgressTracker progress={progress.data} />}
      </LoadGate>
      <LoadGate loading={internship.loading} error={internship.error} onRetry={internship.reload}>
        {internship.data && (
          <>
            <div className="section-card">
              <div className="section-card-body grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
                <p><strong>{internship.data.student.name}</strong> ({internship.data.student.uid}), {internship.data.student.branch}</p>
                <p>{internship.data.student.companyName}: {internship.data.student.internshipTitle}</p>
                <p>Group: {internship.data.group?.name || 'Not assigned yet'}</p>
                <p>
                  Examiners: {internship.data.examiners.internal ? `${internship.data.examiners.internal.name} (${internship.data.examiners.internal.email})` : 'Internal not assigned'}
                  {' · '}
                  {internship.data.examiners.external ? `${internship.data.examiners.external.name} (${internship.data.examiners.external.email})` : 'Industry not assigned'}
                </p>
              </div>
            </div>
            <EditForm key={JSON.stringify(internship.data.student)} data={internship.data} onSaved={reloadAll} />
          </>
        )}
      </LoadGate>
    </div>
  );
};

export default StudentHome;
