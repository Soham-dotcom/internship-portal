import React, { useMemo, useState } from 'react';
import {
  getResultSheet, downloadResultSheet, publishResults, getYearSettings,
} from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { confirmDialog, toast } from '../../ui/feedback';
import { isAdmin } from '../../auth/session';
import { saveBlob } from '../../utils/download';

// Result sheet ("SPIT Navy" design, approved 2026-11-02): a draft/published banner, how the
// final score is weighted, and the sheet. The scores come from the server, the same numbers
// students see.

const BRANCHES = ['COMPS', 'EXTC', 'CSE', 'MCA', 'AIML', 'IT', 'MECH', 'ETRX', 'CSE - AIML', 'CSE - DS'];
const COLUMNS = [
  ['meeting_attended', 'Meeting'], ['weekly_reports_completed', 'Weekly'], ['final_report_submitted', 'Final report'],
  ['external_marks', 'Industry'], ['external_viva_marks', 'Ext. viva'], ['internal_viva_marks', 'Int. viva'],
];
// Weight keys in the evaluation settings, in the same order as COLUMNS.
const WEIGHTS = [
  ['meeting', 'Meeting', '#0B1B3F'], ['weekly', 'Weekly reports', '#1D4ED8'], ['final', 'Final report', '#60A5FA'],
  ['external', 'Industry marks', '#C2410C'], ['external_viva', 'External viva', '#FDBA74'], ['internal_viva', 'Internal viva', '#64748B'],
];

const WeightsBar = ({ weights }) => (
  <section aria-labelledby="weights-title" className="section-card px-6 py-5 flex flex-col gap-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="weights-title" className="section-title m-0">How the final score is made</h2>
      <span className="text-xs text-muted">final score = sum of (each part&apos;s percentage × its weight)</span>
    </div>
    <div className="flex h-4 rounded-full overflow-hidden" role="img"
      aria-label={WEIGHTS.map(([key, label]) => `${label} ${weights[key]}%`).join(', ')}
    >
      {WEIGHTS.map(([key, label, color]) => (
        <span key={key} title={`${label} ${weights[key]}%`} style={{ width: `${weights[key]}%`, background: color }} />
      ))}
    </div>
    <ul className="m-0 p-0 list-none flex flex-wrap gap-x-5 gap-y-2">
      {WEIGHTS.map(([key, label, color]) => (
        <li key={key} className="flex items-center gap-2 text-[13px]">
          <span className="w-2.5 h-2.5 rounded-[3px]" style={{ background: color }} aria-hidden="true" />
          {label} <b>{weights[key]}%</b>
        </li>
      ))}
    </ul>
  </section>
);

const ResultSheet = () => {
  const [branch, setBranch] = useState('');
  const [search, setSearch] = useState('');
  const sheet = useApiData(() => getResultSheet(branch), [branch]);
  const settings = useApiData(getYearSettings);
  const published = Boolean(settings.data?.resultsPublished);

  const rows = useMemo(() => sheet.data?.rows || [], [sheet.data]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? rows.filter((r) => [r.name, r.uid, r.group].some((v) => String(v || '').toLowerCase().includes(q))) : rows;
  }, [rows, search]);
  const scored = rows.filter((r) => r.finalScore !== null && r.finalScore !== undefined);
  const average = scored.length ? (scored.reduce((sum, r) => sum + r.finalScore, 0) / scored.length).toFixed(1) : '–';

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
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title m-0">Result sheet</h1>
          <p className="page-subtitle">Every student&apos;s marks and final score, as students will see them.</p>
        </div>
        <button type="button" className="btn-secondary" onClick={download}>Download Excel</button>
      </header>

      {settings.data && (
        <div className={`rounded-card px-6 py-4 flex flex-wrap items-center justify-between gap-3 border
          ${published ? 'bg-green-50 border-green-200' : 'bg-attention-50 border-attention-200'}`}
        >
          <div className="flex flex-col">
            <span className={`text-[15px] font-bold ${published ? 'text-green-800' : 'text-attention-800'}`}>
              {published ? 'Published: students can see their results' : 'Draft: students cannot see these yet'}
            </span>
            <span className="text-[13px] text-slate-600">
              {published ? 'Changes to marks show up for students straight away.' : 'Check the sheet, then publish when every mark is in.'}
            </span>
          </div>
          {isAdmin() ? (
            <button type="button" className={published ? 'btn-secondary' : 'btn-primary'} onClick={togglePublish}>
              {published ? 'Hide results' : 'Publish results'}
            </button>
          ) : (
            <span className="text-[13px] text-muted">Only an admin can publish.</span>
          )}
        </div>
      )}

      {sheet.data?.weights && <WeightsBar weights={sheet.data.weights} />}

      <section className="section-card overflow-hidden">
        <div className="px-5 py-4 border-b border-line flex flex-wrap items-center gap-3">
          <label className="flex-[1_1_240px]">
            <span className="sr-only">Search</span>
            <input type="search" className="form-input" placeholder="Search by name, UID or group" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label>
            <span className="sr-only">Branch</span>
            <select className="form-select min-w-[150px]" value={branch} onChange={(e) => setBranch(e.target.value)}>
              <option value="">All branches</option>
              {BRANCHES.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          </label>
          {sheet.data && (
            <span className="text-[13px] text-muted ml-auto">
              {scored.length} of {rows.length} scored · average <b className="text-ink">{average}</b>
            </span>
          )}
        </div>
        <LoadGate loading={sheet.loading} error={sheet.error} onRetry={sheet.reload}>
          {sheet.data && (shown.length === 0 ? (
            <p className="m-0 px-6 py-10 text-center text-sm text-muted">{rows.length ? 'No students match.' : 'No students in this view.'}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table min-w-[900px]">
                <thead>
                  <tr>
                    <th>Student</th><th>Branch</th><th>Group</th>
                    {COLUMNS.map(([k, t]) => <th key={k} className="text-right">{t}</th>)}
                    <th className="text-right">Final score</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => (
                    <tr key={row.uid}>
                      <td>
                        <div className="flex flex-col">
                          <span className="font-semibold">{row.name}</span>
                          <span className="text-xs text-muted tabular-nums">{row.uid}</span>
                        </div>
                      </td>
                      <td>{row.branch || '–'}</td>
                      <td>{row.group || <span className="text-muted">–</span>}</td>
                      {COLUMNS.map(([k]) => (
                        <td key={k} className="text-right tabular-nums">
                          {row.percents[k] ?? <span className="text-attention-800">–</span>}
                        </td>
                      ))}
                      <td className="text-right">
                        {row.finalScore === null || row.finalScore === undefined
                          ? <span className="badge-orange">Pending</span>
                          : <b className="tabular-nums text-navy">{row.finalScore}</b>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </LoadGate>
        <p className="m-0 px-6 py-3 border-t border-line text-[13px] text-muted">Marks are shown as percentages (out of 100). A dash means the mark has not been entered yet.</p>
      </section>
    </div>
  );
};

export default ResultSheet;
