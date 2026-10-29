import React, { useState } from 'react';
import {
  getResultSheet, downloadResultSheet, publishResults, getYearSettings,
} from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { confirmDialog, toast } from '../../ui/feedback';
import { isAdmin } from '../../auth/session';
import { saveBlob } from '../../utils/download';

// Office test page for the official result sheet and publishing (ROLE_ACCESS_PLAN T9/T9b/T16).
// The scores come from the server, the same numbers students see.

const BRANCHES = ['COMPS', 'EXTC', 'CSE', 'MCA', 'AIML', 'IT', 'MECH', 'ETRX', 'CSE - AIML', 'CSE - DS'];
const COLUMNS = [
  ['meeting_attended', 'Meeting'], ['weekly_reports_completed', 'Weekly'], ['final_report_submitted', 'Final report'],
  ['external_marks', 'Industry'], ['external_viva_marks', 'Ext. viva'], ['internal_viva_marks', 'Int. viva'],
];

const ResultSheet = () => {
  const [branch, setBranch] = useState('');
  const sheet = useApiData(() => getResultSheet(branch), [branch]);
  const settings = useApiData(getYearSettings);
  const published = Boolean(settings.data?.resultsPublished);

  const download = async () => {
    try {
      const res = await downloadResultSheet(branch);
      saveBlob(res.data, `results${branch ? `-${branch}` : ''}${published ? '' : '-draft'}.xlsx`);
    } catch {
      toast.error('Could not download the result sheet.');
    }
  };
  const togglePublish = async () => {
    const ok = await confirmDialog({
      title: published ? 'Hide results from students?' : 'Publish results to students?',
      message: published
        ? 'Students will no longer see their marks.'
        : 'Every student will see their marks and final score. Check the sheet first.',
      confirmLabel: published ? 'Hide results' : 'Publish results',
    });
    if (!ok) return;
    try {
      await publishResults(!published);
      toast.success(published ? 'Results hidden.' : 'Results published.');
      settings.reload();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not change this.');
    }
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <h1 className="page-title">Result sheet</h1>
        <p className="page-subtitle">
          {published ? 'Results are published: students can see them.' : 'Draft: students cannot see these yet.'}
        </p>
      </div>
      <div className="flex flex-wrap gap-2 items-end">
        <div>
          <label htmlFor="result-branch" className="form-label">Branch</label>
          <select id="result-branch" className="form-select" value={branch} onChange={(e) => setBranch(e.target.value)}>
            <option value="">All branches</option>
            {BRANCHES.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </div>
        <button type="button" className="btn-secondary" onClick={download}>Download Excel</button>
        {isAdmin() && (
          <button type="button" className={published ? 'btn-danger' : 'btn-primary'} onClick={togglePublish}>
            {published ? 'Hide results' : 'Publish results'}
          </button>
        )}
      </div>
      <LoadGate loading={sheet.loading} error={sheet.error} onRetry={sheet.reload}>
        {sheet.data && (
          <div className="section-card overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr><th>UID</th><th>Name</th><th>Branch</th><th>Group</th>{COLUMNS.map(([k, t]) => <th key={k}>{t}</th>)}<th>Final</th></tr>
              </thead>
              <tbody>
                {sheet.data.rows.map((row) => (
                  <tr key={row.uid}>
                    <td>{row.uid}</td><td>{row.name}</td><td>{row.branch}</td><td>{row.group}</td>
                    {COLUMNS.map(([k]) => <td key={k}>{row.percents[k] ?? '–'}</td>)}
                    <td><strong>{row.finalScore ?? 'Pending'}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </LoadGate>
    </div>
  );
};

export default ResultSheet;
