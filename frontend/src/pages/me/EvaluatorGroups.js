import React, { useState } from 'react';
import {
  getMyGroups, getMyNotices, saveStudentMarks, submitGroupMarks, downloadMyRoster,
} from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import Notices from '../../components/Notices';
import { confirmDialog, toast } from '../../ui/feedback';
import { saveBlob } from '../../utils/download';

// Test page for the evaluator API (ROLE_ACCESS_PLAN T15). The real design is the other team's.

const LABELS = {
  external_marks: 'Industry marks (out of 100)',
  external_viva_marks: 'External viva (out of 40)',
  internal_viva_marks: 'Internal viva (out of 40)',
};

const StudentRow = ({ student, components, frozen, onSaved }) => {
  const [marks, setMarks] = useState(Object.fromEntries(components.map((c) => [c, student.marks[c] ?? ''])));
  const [saving, setSaving] = useState(false);
  const dirty = components.some((c) => String(marks[c]) !== String(student.marks[c] ?? ''));

  const save = async () => {
    setSaving(true);
    try {
      await saveStudentMarks(student.uid, marks);
      toast.success(`Saved marks for ${student.name}.`);
      onSaved();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not save these marks.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <tr>
      <td>{student.name}<div className="text-xs text-gray-500">{student.uid} · {student.branch}</div></td>
      <td className="text-sm">{student.companyName}<div className="text-xs text-gray-500">{student.internshipTitle}</div></td>
      {components.map((c) => (
        <td key={c}>
          <label className="sr-only" htmlFor={`${student.uid}-${c}`}>{LABELS[c]} for {student.name}</label>
          <input id={`${student.uid}-${c}`} className="form-input w-24" type="number" step="0.5" min="0"
            value={marks[c]} disabled={frozen[c]} onChange={(e) => setMarks({ ...marks, [c]: e.target.value })} />
        </td>
      ))}
      <td>
        <button type="button" className="btn-secondary" disabled={!dirty || saving} onClick={save}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </td>
    </tr>
  );
};

const GroupCard = ({ group, components, locks, onChanged }) => {
  const frozen = Object.fromEntries(components.map((c) => [c, Boolean(locks[c] || group.submitted[c])]));
  const allSubmitted = components.every((c) => group.submitted[c]);

  const download = async () => {
    try {
      const res = await downloadMyRoster(group._id);
      saveBlob(res.data, `${group.name.replace(/\s+/g, '_')}_students.xlsx`);
    } catch (err) {
      toast.error('Could not download the roster.');
    }
  };
  const submit = async () => {
    const ok = await confirmDialog({
      title: `Submit marks for ${group.name}?`,
      message: 'After submitting you can no longer change these marks. If a correction is needed later, the internship office has to reopen them.',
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

  return (
    <div className="section-card">
      <div className="section-card-header flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-title">
          {group.name}{allSubmitted && <span className="badge-green ml-2">Submitted</span>}
        </h2>
        <div className="flex gap-2">
          <button type="button" className="btn-secondary" onClick={download}>Download roster</button>
          {!allSubmitted && <button type="button" className="btn-primary" onClick={submit}>Submit marks</button>}
        </div>
      </div>
      <div className="section-card-body overflow-x-auto">
        <table className="data-table">
          <thead>
            <tr>
              <th>Student</th><th>Internship</th>
              {components.map((c) => <th key={c}>{LABELS[c]}{locks[c] && ' (locked)'}</th>)}
              <th />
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
    </div>
  );
};

const EvaluatorGroups = () => {
  const { data, loading, error, reload } = useApiData(getMyGroups);
  const notices = useApiData(getMyNotices);
  return (
    <div className="page-container">
      <div className="page-header">
        <h1 className="page-title">My groups</h1>
        <p className="page-subtitle">
          Enter marks for your students, then submit each group.
          {data?.marksDueAt && ` Marks are due by ${String(data.marksDueAt).slice(0, 10)}.`}
        </p>
      </div>
      {notices.data?.length > 0 && <Notices notices={notices.data} />}
      <LoadGate loading={loading} error={error} onRetry={reload}>
        {data && (data.groups.length === 0
          ? <div className="alert-info">You have not been assigned any groups yet.</div>
          : data.groups.map((group) => (
            <GroupCard key={group._id} group={group} components={data.components} locks={data.locks} onChanged={reload} />
          )))}
      </LoadGate>
    </div>
  );
};

export default EvaluatorGroups;
