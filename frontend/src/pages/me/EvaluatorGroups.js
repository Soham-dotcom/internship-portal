import React, { useState } from 'react';
import {
  getMyGroups, getMyNotices, saveStudentMarks, submitGroupMarks, downloadMyRoster,
} from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import Notices from '../../components/Notices';
import { confirmDialog, toast } from '../../ui/feedback';
import { saveBlob } from '../../utils/download';

// Evaluator "My groups" ("SPIT Navy" design, approved 2026-11-02).

const LABELS = {
  external_marks: 'Industry evaluation',
  external_viva_marks: 'External viva',
  internal_viva_marks: 'Internal viva',
};
const OUT_OF = { external_marks: 100, external_viva_marks: 40, internal_viva_marks: 40 };

// Same rule as the server's final score: an external mark of 0 means "not entered"
// (imported records start at 0); the internal viva's 0 is a real mark.
const isEntered = (component, value) => value !== null && value !== undefined && value !== ''
  && !(component.startsWith('external') && Number(value) === 0);
const shown = (component, value) => (isEntered(component, value) ? value : '');
const isMarked = (student, components) => components.every((c) => isEntered(c, student.marks[c]));

const StudentRow = ({ student, components, frozen, onSaved }) => {
  const [marks, setMarks] = useState(Object.fromEntries(components.map((c) => [c, shown(c, student.marks[c])])));
  const [saving, setSaving] = useState(false);
  const dirty = components.some((c) => String(marks[c]) !== String(shown(c, student.marks[c])));
  const locked = components.every((c) => frozen[c]);

  const save = async () => {
    setSaving(true);
    try {
      await saveStudentMarks(student.uid, marks);
      toast.success(`Marks saved for ${student.name}.`);
      onSaved();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not save these marks.');
    } finally {
      setSaving(false);
    }
  };

  const status = locked ? <span className="badge-gray">Locked</span>
    : dirty ? <span className="badge-orange">Unsaved changes</span>
      : isMarked(student, components) ? <span className="badge-green">Saved</span>
        : <span className="badge-gray">No marks yet</span>;

  return (
    <tr>
      <td>
        <div className="flex flex-col">
          <span className="font-semibold">{student.name}</span>
          <span className="text-xs text-muted">{student.uid} · {student.branch}</span>
        </div>
      </td>
      <td>
        <div className="flex flex-col">
          <span>{student.companyName}</span>
          <span className="text-xs text-muted">{student.internshipTitle}</span>
        </div>
      </td>
      {components.map((c) => (
        <td key={c}>
          <label className="sr-only" htmlFor={`${student.uid}-${c}`}>{LABELS[c]} for {student.name}</label>
          <input id={`${student.uid}-${c}`} className="form-input w-24 h-10" type="number" step="0.5" min="0" max={OUT_OF[c]}
            value={marks[c]} disabled={frozen[c]} placeholder="–" onChange={(e) => setMarks({ ...marks, [c]: e.target.value })} />
        </td>
      ))}
      <td>{status}</td>
      <td className="text-right">
        {!locked && (
          <button type="button" className="btn-secondary h-9" disabled={!dirty || saving} onClick={save}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        )}
      </td>
    </tr>
  );
};

const MarksTable = ({ group, components, frozen, onChanged }) => (
  <div className="overflow-x-auto">
    <table className="data-table min-w-[760px]">
      <thead>
        <tr>
          <th>Student</th><th>Internship</th>
          {components.map((c) => <th key={c}>{LABELS[c]} <span className="normal-case tracking-normal">(out of {OUT_OF[c]})</span></th>)}
          <th>Status</th><th><span className="sr-only">Save</span></th>
        </tr>
      </thead>
      <tbody>
        {group.students.map((student) => (
          <StudentRow key={`${student.uid}-${JSON.stringify(student.marks)}`} student={student}
            components={components} frozen={frozen} onSaved={onChanged} />
        ))}
      </tbody>
    </table>
  </div>
);

const GroupCard = ({ group, components, locks, onChanged }) => {
  const frozen = Object.fromEntries(components.map((c) => [c, Boolean(locks[c] || group.submitted[c])]));
  const allSubmitted = components.every((c) => group.submitted[c]);
  const marked = group.students.filter((s) => isMarked(s, components)).length;

  const download = async () => {
    try {
      const res = await downloadMyRoster(group._id);
      saveBlob(res.data, `${group.name.replace(/\s+/g, '_')}_students.xlsx`);
    } catch (err) {
      toast.error('Could not download the student list. Try again.');
    }
  };
  const submit = async () => {
    const missing = group.students.length - marked;
    const ok = await confirmDialog({
      title: `Submit marks for ${group.name}?`,
      message: `${missing ? `${missing} student${missing === 1 ? ' has' : 's have'} no marks yet. ` : ''}Once submitted, these marks are final and can no longer be edited here. If a correction is needed later, the internship office can reopen them.`,
      confirmLabel: 'Submit marks',
    });
    if (!ok) return;
    try {
      await submitGroupMarks(group._id);
      toast.success(`Marks for ${group.name} submitted.`);
      onChanged();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not submit.');
    }
  };

  if (allSubmitted) {
    return (
      <section aria-labelledby={`g-${group._id}`} className="section-card">
        <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h2 id={`g-${group._id}`} className="section-title m-0">{group.name}</h2>
            <span className="badge-green">Submitted</span>
          </div>
          <span className="text-sm text-muted">{group.students.length} students · Marks are final. For a correction, contact the internship office.</span>
        </div>
        <details className="border-t border-line">
          <summary className="px-6 py-3 text-[13px] font-semibold text-accent-700 cursor-pointer">Show the marks you submitted</summary>
          <MarksTable group={group} components={components} frozen={frozen} onChanged={onChanged} />
        </details>
      </section>
    );
  }

  return (
    <section aria-labelledby={`g-${group._id}`} className="section-card overflow-hidden">
      <div className="px-6 py-4 border-b border-line flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 id={`g-${group._id}`} className="section-title m-0">{group.name}</h2>
          <span className="badge-blue">{marked} of {group.students.length} students marked</span>
        </div>
        <div className="flex gap-2.5">
          <button type="button" className="btn-secondary" onClick={download}>Download student list (Excel)</button>
          <button type="button" className="btn-primary" onClick={submit}>Submit marks</button>
        </div>
      </div>
      <MarksTable group={group} components={components} frozen={frozen} onChanged={onChanged} />
    </section>
  );
};

const MiniStat = ({ label, value }) => (
  <div className="bg-white border border-line rounded-xl px-4 py-3 flex flex-col">
    <span className="text-xs font-semibold text-muted">{label}</span>
    <span className="text-xl font-extrabold text-navy">{value}</span>
  </div>
);

const EvaluatorGroups = () => {
  const { data, loading, error, reload } = useApiData(getMyGroups);
  const notices = useApiData(getMyNotices);
  const groups = data?.groups || [];
  const students = groups.reduce((sum, g) => sum + g.students.length, 0);
  const marked = groups.reduce((sum, g) => sum + g.students.filter((s) => isMarked(s, data.components)).length, 0);
  const submitted = groups.filter((g) => data.components.every((c) => g.submitted[c])).length;

  return (
    <div className="page-container">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title m-0">My groups</h1>
          <p className="page-subtitle">
            Enter the marks for each student and save each row. When a group is complete, submit it to the internship office.
            {data?.marksDueAt && ` Marks are due by ${String(data.marksDueAt).slice(0, 10)}.`}
          </p>
        </div>
        {groups.length > 0 && (
          <div className="flex flex-wrap gap-3">
            <MiniStat label="Students" value={students} />
            <MiniStat label="Students marked" value={`${marked} / ${students}`} />
            <MiniStat label="Groups submitted" value={`${submitted} / ${groups.length}`} />
          </div>
        )}
      </header>
      {notices.data?.length > 0 && <Notices notices={notices.data} />}
      <LoadGate loading={loading} error={error} onRetry={reload}>
        {data && (groups.length === 0
          ? <div className="alert-info">No groups have been assigned to you yet. The internship office will email you once they are.</div>
          : groups.map((group) => (
            <GroupCard key={group._id} group={group} components={data.components} locks={data.locks} onChanged={reload} />
          )))}
      </LoadGate>
    </div>
  );
};

export default EvaluatorGroups;
