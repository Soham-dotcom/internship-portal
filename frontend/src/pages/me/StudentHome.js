import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  getMyInternship, getMyProgress, getMyNotices, getMyResults, updateMyInternship,
} from '../../api/axios';
import { getAuthYear } from '../../auth/session';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import Notices from '../../components/Notices';
import { ComponentBars, ScoreRing } from '../../components/ScoreRing';
import { toast } from '../../ui/feedback';

// Student home ("SPIT Navy" design, approved 2026-11-02).

// Tile colours per step status: green done, orange needs attention, blue in progress.
const TILE_STYLE = {
  done: 'bg-green-50 border-green-200 text-green-800',
  in_progress: 'bg-accent-50 border-accent-200 text-accent-700',
  todo: 'bg-slate-50 border-line text-slate-600',
  attention: 'bg-attention-50 border-attention-200 text-attention-800',
};
const STATUS_TEXT = {
  done: 'Done', in_progress: 'In progress', todo: 'To do', attention: 'Needs attention',
};
const FIELD_LABELS = {
  phone: 'Phone', startDate: 'Start date', endDate: 'End date', internshipTitle: 'Internship title', companyLocation: 'Company location',
};
const day = (value) => (value ? String(value).slice(0, 10) : '');

const ProgressTiles = ({ progress }) => (
  <section aria-labelledby="steps-title" className="section-card px-6 py-5 flex flex-col gap-4">
    <h2 id="steps-title" className="section-title m-0">Your internship, step by step</h2>
    <ol className="m-0 p-0 list-none grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-2.5">
      {progress.steps.map((step) => (
        <li key={step.key} className={`flex flex-col gap-1.5 p-3.5 rounded-[10px] border ${TILE_STYLE[step.status]}`}>
          <span className="text-xs font-bold">
            {STATUS_TEXT[step.status]}{step.dueAt && step.status !== 'done' ? ` · due ${day(step.dueAt)}` : ''}
          </span>
          <span className="text-sm font-semibold text-ink">{step.label}</span>
          <span className="text-[13px] text-slate-600">{step.detail}</span>
        </li>
      ))}
    </ol>
  </section>
);

const Banner = ({ student, group, progress }) => {
  // Overdue first, then the first step not done yet.
  const next = progress?.steps.find((step) => step.status === 'attention')
    || progress?.steps.find((step) => step.status !== 'done');
  const firstName = String(student.name || '').split(' ')[0] || 'there';
  const role = [student.internshipTitle, student.companyName].filter(Boolean).join(' at ');
  return (
    <section className="bg-navy text-white rounded-2xl px-8 py-7 flex flex-wrap items-center justify-between gap-6">
      <div className="flex flex-col gap-2 max-w-2xl">
        <span className="text-[13px] font-bold tracking-[0.1em] uppercase text-[#8FB2FF]">Internship {getAuthYear()}</span>
        <h1 className="m-0 text-[28px] font-extrabold text-white">Hello, {firstName}</h1>
        <p className="m-0 text-[15px] leading-relaxed text-navy-200">
          {role || 'Your internship'}{student.companyLocation ? `, ${student.companyLocation}` : ''}
          {group ? ` · ${group.name}` : ''}
        </p>
        {next && (
          <p className="m-0 text-[15px] text-white">
            <span className="font-bold">Next: {next.label}.</span> {next.detail}
          </p>
        )}
      </div>
      {progress && (
        <div className="flex items-center gap-4">
          <ScoreRing
            value={progress.summary.done} max={progress.summary.total} size={96} stroke={12}
            label={`${progress.summary.done}/${progress.summary.total}`} color="#60A5FA" track="#1E3A8A" textColor="#FFFFFF"
          />
          <span className="text-[15px] font-bold">Steps done</span>
        </div>
      )}
    </section>
  );
};

const ResultCard = ({ results }) => {
  if (results.errorCode === 'RESULTS_NOT_PUBLISHED') {
    return (
      <section className="section-card px-6 py-5 flex flex-col gap-2">
        <h2 className="section-title m-0">Your result</h2>
        <p className="m-0 text-sm text-muted">Results are published once all marks are in. You will see them here.</p>
      </section>
    );
  }
  if (!results.data) return null; // loading, or an error the Results page explains
  const { finalScore, components } = results.data;
  return (
    <section aria-labelledby="result-title" className="section-card px-6 py-5 flex flex-col gap-4">
      <h2 id="result-title" className="section-title m-0">Your result</h2>
      <div className="flex flex-wrap items-center gap-6">
        <ScoreRing value={finalScore ?? 0} label={finalScore === null ? '–' : String(finalScore)} caption={finalScore === null ? 'pending' : 'out of 100'} />
        <ComponentBars components={components} />
      </div>
      <Link to="/me/results" className="text-[13px] font-bold no-underline">See every mark</Link>
    </section>
  );
};

const Examiners = ({ group, examiners }) => {
  const people = [
    { key: 'internal', role: 'Faculty examiner', person: examiners.internal, tone: 'bg-accent-100 text-blue-800' },
    { key: 'external', role: 'Industry evaluator', person: examiners.external, tone: 'bg-attention-100 text-attention-800' },
  ];
  return (
    <section aria-labelledby="examiners-title" className="section-card px-6 py-5 flex flex-col gap-3.5">
      <h2 id="examiners-title" className="section-title m-0">Your examiners{group ? ` · ${group.name}` : ''}</h2>
      {people.map(({ key, role, person, tone }) => (
        <div key={key} className="flex items-center gap-3">
          <span className={`w-10 h-10 rounded-full text-[13px] font-bold flex items-center justify-center ${tone}`} aria-hidden="true">
            {person ? person.name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase() : '?'}
          </span>
          <div className="flex flex-col min-w-0">
            <span className="text-sm font-semibold">{person ? person.name : 'Not assigned yet'}</span>
            <span className="text-[13px] text-muted truncate">{role}{person?.email ? ` · ${person.email}` : ''}</span>
          </div>
        </div>
      ))}
    </section>
  );
};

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
        <h2 className="section-title m-0">Update your details</h2>
        <p className="text-[13px] text-muted mt-1 mb-0">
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
  const results = useApiData(getMyResults);
  const reloadAll = () => { internship.reload(); progress.reload(); };

  return (
    <div className="page-container">
      <LoadGate loading={internship.loading} error={internship.error} onRetry={internship.reload}>
        {internship.data && <Banner student={internship.data.student} group={internship.data.group} progress={progress.data} />}
      </LoadGate>
      <LoadGate loading={progress.loading} error={progress.error} onRetry={progress.reload}>
        {progress.data && <ProgressTiles progress={progress.data} />}
      </LoadGate>
      {internship.data && (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(340px,1fr))] gap-5">
            <ResultCard results={results} />
            <Examiners group={internship.data.group} examiners={internship.data.examiners} />
            {notices.data?.length > 0 && <Notices notices={notices.data} />}
          </div>
          <EditForm key={JSON.stringify(internship.data.student)} data={internship.data} onSaved={reloadAll} />
        </>
      )}
    </div>
  );
};

export default StudentHome;
