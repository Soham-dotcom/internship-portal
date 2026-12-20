import React, { useEffect, useMemo, useState, useCallback } from 'react';
import * as XLSX from 'xlsx';
import { getEvaluationOverview, getEvaluationSettings, updateEvaluationSettings, updateInternship, updateMarks, recordExport } from '../api/axios';
import { isAdmin } from '../auth/session';
import StudentHistory from '../components/StudentHistory';
import { confirmDialog } from '../ui/feedback';
import { TableSkeleton } from '../components/States';

const EvaluationOverview = () => {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [totalWeeks, setTotalWeeks] = useState(8);
  const [weights, setWeights] = useState({
    meeting: 10,
    weekly: 30,
    final: 10,
    external: 25,
    external_viva: 12.5,
    internal_viva: 12.5,
  });
  const [filters, setFilters] = useState({
    uid: '',
    name: '',
    internalMentor: '',
    externalMentor: ''
  });
  const [editRowId, setEditRowId] = useState(null);
  const [editData, setEditData] = useState({});
  const [savingId, setSavingId] = useState(null);
  // Last weights confirmed by the server. null until loaded, which keeps Save disabled.
  const [savedSettings, setSavedSettings] = useState(null);
  const [settingsError, setSettingsError] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const admin = isAdmin();
  const [historyFor, setHistoryFor] = useState(null); // student id whose history is open

  const fetchRows = useCallback(async () => {
    setLoading(true);
    setMessage({ type: '', text: '' });
    try {
      const response = await getEvaluationOverview();
      if (response.data.success) {
        setRows(response.data.data || []);
        setMessage({ type: 'success', text: `Loaded ${response.data.data.length} students.` });
      } else {
        setMessage({ type: 'error', text: response.data.message || 'Failed to load data' });
      }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || error.message });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    setSettingsError('');
    try {
      const response = await getEvaluationSettings();
      if (response.data.success && response.data.data) {
        const incoming = response.data.data.weights || {};
        const legacyViva = incoming.viva;
        const loaded = {
          totalWeeks: response.data.data.totalWeeks || 8,
          weights: {
            meeting: incoming.meeting,
            weekly: incoming.weekly,
            final: incoming.final,
            external: incoming.external,
            external_viva: incoming.external_viva ?? (legacyViva ? legacyViva / 2 : 12.5),
            internal_viva: incoming.internal_viva ?? (legacyViva ? legacyViva / 2 : 12.5),
          },
        };
        setTotalWeeks(loaded.totalWeeks);
        setWeights(loaded.weights);
        setSavedSettings(loaded);
      }
    } catch (error) {
      // Leave savedSettings null: Save stays disabled, so defaults can never be
      // written over the real weights just because loading failed.
      setSettingsError('Could not load the saved evaluation weights. Scores below use default weights. Click Refresh to try again.');
    }
  }, []);

  useEffect(() => {
    loadSettings();
    fetchRows();
  }, [loadSettings, fetchRows]);

  // Weights decide every student's final mark, so they are only ever saved by an
  // explicit admin action. (They used to auto-save on every change, including on
  // page load before the real values had arrived, which could reset them.)
  const settingsDirty = Boolean(savedSettings) && (
    Number(totalWeeks) !== Number(savedSettings.totalWeeks)
    || Object.keys(weights).some((key) => Number(weights[key]) !== Number(savedSettings.weights[key]))
  );
  const canEditSettings = admin && Boolean(savedSettings);

  const handleSaveSettings = async () => {
    // Same 0.01 tolerance as the server, so decimal weights like 33.3/33.3/33.4 save.
    if (Math.abs(weightSum - 100) > 0.01) {
      setMessage({ type: 'error', text: `Weights must add up to 100% before saving (currently ${weightSum}%).` });
      return;
    }
    const ok = await confirmDialog({
      title: 'Save these weights?',
      message: 'Every student\'s final score for this year will be calculated with them.',
      confirmLabel: 'Save weights',
    });
    if (!ok) return;
    setSavingSettings(true);
    try {
      const response = await updateEvaluationSettings({ totalWeeks, weights });
      const saved = response.data.data;
      setSavedSettings({ totalWeeks: saved.totalWeeks, weights: { ...weights, ...saved.weights } });
      setMessage({ type: 'success', text: 'Evaluation weights saved.' });
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Could not save the weights. Nothing was changed.' });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleDiscardSettings = () => {
    if (!savedSettings) return;
    setTotalWeeks(savedSettings.totalWeeks);
    setWeights(savedSettings.weights);
  };

  const displayMetric = (value) => {
    if (value === null || value === undefined || value === '') return '-';
    return value;
  };

  const displayWeeklyCount = (count, data) => {
    const hasData = data && Object.values(data).some((val) => String(val || '').trim());
    if (!hasData) return '-';
    return count ?? 0;
  };

  const calcBinaryScore = (value) => {
    if (value === null || value === undefined) return '-';
    return Number(value) === 1 ? 100 : 0;
  };

  const calcWeeklyScore = (count) => {
    const safeWeeks = Number(totalWeeks) || 0;
    if (!safeWeeks) return '-';
    const safeCount = Number(count) || 0;
    const score = (safeCount / safeWeeks) * 100;
    return Number.isNaN(score) ? '-' : score.toFixed(0);
  };

  const calcVivaFromRaw = (value) => {
    if (value === null || value === undefined || value === '') return '-';
    const num = Number(value);
    if (Number.isNaN(num)) return '-';
    const score = (num / 40) * 100;
    return Number.isNaN(score) ? '-' : score.toFixed(0);
  };


  const calcWeightedFinal = (row) => {
    const meeting = calcBinaryScore(row.meeting_attended);
    const weekly = calcWeeklyScore(row.weekly_reports_completed);
    const final = calcBinaryScore(row.final_report_submitted);
    const external = displayMetric(row.external_marks);
    const externalViva = calcVivaFromRaw(row.external_viva_marks);
    const internalViva = calcVivaFromRaw(row.internal_viva_marks);

    const numeric = [meeting, weekly, final, external, externalViva, internalViva].every(v => v !== '-');
    if (!numeric) return '-';

    const total = (Number(meeting) * weights.meeting
      + Number(weekly) * weights.weekly
      + Number(final) * weights.final
      + Number(external) * weights.external
      + Number(externalViva) * weights.external_viva
      + Number(internalViva) * weights.internal_viva) / 100;

    return Number.isNaN(total) ? '-' : total.toFixed(1);
  };

  const weightSum = Object.values(weights).reduce((acc, val) => acc + Number(val || 0), 0);

  const filteredRows = useMemo(() => rows.filter((row) => {
    const uidMatch = !filters.uid.trim() || (row.uid || '').toLowerCase().includes(filters.uid.toLowerCase());
    const nameMatch = !filters.name.trim() || (row.name || '').toLowerCase().includes(filters.name.toLowerCase());
    const internalMatch = !filters.internalMentor.trim()
      || (row.internalMentorName || '').toLowerCase().includes(filters.internalMentor.toLowerCase());
    const externalMatch = !filters.externalMentor.trim()
      || (row.externalMentorName || '').toLowerCase().includes(filters.externalMentor.toLowerCase());
    return uidMatch && nameMatch && internalMatch && externalMatch;
  }), [rows, filters]);

  const startEdit = (row) => {
    setEditRowId(row._id);
    setEditData({
      name: row.name || '',
      uid: row.uid || '',
      externalMentorName: row.externalMentorName || '',
      meeting_attended: row.meeting_attended ?? '',
      weekly_reports_completed: row.weekly_reports_completed ?? '',
      final_report_submitted: row.final_report_submitted ?? '',
      external_marks: row.external_marks ?? '',
      external_viva_marks: row.external_viva_marks ?? '',
      internal_viva_marks: row.internal_viva_marks ?? ''
    });
  };

  const cancelEdit = () => {
    setEditRowId(null);
    setEditData({});
  };

  const saveEdit = async (row) => {
    setSavingId(row._id);
    try {
      // Marks go through their own validated, audited endpoint. The general
      // record-edit route deliberately ignores mark fields.
      const markFields = [
        'meeting_attended', 'weekly_reports_completed', 'final_report_submitted',
        'external_marks', 'external_viva_marks', 'internal_viva_marks',
      ];
      const changedMarks = Object.fromEntries(markFields
        .filter((field) => String(editData[field] ?? '') !== String(row[field] ?? ''))
        .map((field) => [field, editData[field]]));
      const detailsChanged = editData.name !== (row.name || '')
        || editData.externalMentorName !== (row.externalMentorName || '');

      if (Object.keys(changedMarks).length === 0 && !detailsChanged) {
        cancelEdit();
        return;
      }

      let saved = {};
      if (Object.keys(changedMarks).length > 0) {
        const marksResponse = await updateMarks(row._id, changedMarks);
        saved = marksResponse.data.data;
      }
      if (detailsChanged) {
        const detailsResponse = await updateInternship(row._id, {
          name: editData.name,
          externalMentorName: editData.externalMentorName,
        });
        saved = { ...saved, name: detailsResponse.data.data.name, externalMentorName: detailsResponse.data.data.externalMentorName };
      }

      // Show what the server stored, never what we hoped it stored.
      setRows((prev) => prev.map((item) => (item._id === row._id ? { ...item, ...saved } : item)));
      setMessage({ type: 'success', text: `Saved changes for ${row.uid}.` });
      cancelEdit();
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || error.message });
    } finally {
      setSavingId(null);
    }
  };

  const handleExport = () => {
    const data = filteredRows.map((row) => ({
      UID: row.uid || '',
      Name: row.name || '',
      'Final Score': calcWeightedFinal(row) === '-' ? '' : calcWeightedFinal(row)
    }));

    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Evaluation');
    XLSX.writeFile(wb, 'evaluation_data.xlsx');
    recordExport('evaluation-scores', data.length);
  };

  const WEIGHT_FIELDS = [
    ['meeting', 'Meeting'], ['weekly', 'Weekly reports'], ['final', 'Final report'],
    ['external', 'Industry marks'], ['external_viva', 'External viva'], ['internal_viva', 'Internal viva'],
  ];
  const FILTERS = [
    ['uid', 'UID'], ['name', 'Name'], ['internalMentor', 'Faculty examiner'], ['externalMentor', 'Industry evaluator'],
  ];

  return (
    <div className="page-container">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title m-0">Marks &amp; evaluation</h1>
          <p className="page-subtitle">Every student&apos;s marks for each part, and the weighted final score.</p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <button type="button" className="btn-secondary" onClick={handleExport} disabled={filteredRows.length === 0}>Export Excel</button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              if (!savedSettings) loadSettings();
              fetchRows();
            }}
            disabled={loading}
          >
            {loading ? 'Loading…' : 'Reload'}
          </button>
        </div>
      </header>

      {settingsError && <div className="alert-warning">{settingsError}</div>}
      {message.text && (
        <div className={`alert-${message.type === 'success' ? 'success' : message.type === 'warning' ? 'warning' : 'error'}`} role="status">
          <div className="whitespace-pre-wrap">{message.text}</div>
        </div>
      )}

      <section aria-labelledby="weights-title" className="section-card px-6 py-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 id="weights-title" className="section-title m-0">Weights</h2>
          <span className={`text-[13px] font-bold ${weightSum === 100 ? 'text-green-700' : 'text-attention-800'}`}>
            Total {weightSum}%{weightSum === 100 ? '' : ' (must be 100%)'}
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
          {WEIGHT_FIELDS.map(([key, label]) => (
            <label key={key}>
              <span className="form-label">{label} %</span>
              <input type="number" min={0} max={100} value={weights[key]} disabled={!canEditSettings} className="form-input"
                onChange={(e) => setWeights({ ...weights, [key]: Number(e.target.value) || 0 })} />
            </label>
          ))}
          <label>
            <span className="form-label">Weeks in total</span>
            <input type="number" min={1} max={52} value={totalWeeks} disabled={!canEditSettings} className="form-input"
              onChange={(e) => setTotalWeeks(Number(e.target.value) || 1)} />
          </label>
        </div>
        {admin ? (
          settingsDirty && (
            <div className="flex flex-wrap items-center justify-end gap-2.5">
              <span className="text-[13px] text-muted">Every student&apos;s final score changes when you save.</span>
              <button type="button" className="btn-secondary" onClick={handleDiscardSettings} disabled={savingSettings}>Discard</button>
              <button type="button" className="btn-primary" onClick={handleSaveSettings} disabled={savingSettings}>
                {savingSettings ? 'Saving…' : 'Save weights'}
              </button>
            </div>
          )
        ) : (
          <p className="m-0 text-[13px] text-muted">Only an admin can change the weights.</p>
        )}
      </section>

      <section className="section-card overflow-hidden">
        <div className="px-5 py-4 border-b border-line grid grid-cols-2 lg:grid-cols-4 gap-3">
          {FILTERS.map(([key, label]) => (
            <label key={key}>
              <span className="sr-only">{label}</span>
              <input type="search" placeholder={label} value={filters[key]} className="form-input"
                onChange={(e) => setFilters({ ...filters, [key]: e.target.value })} />
            </label>
          ))}
        </div>
        <div className="overflow-auto">
          <table className="data-table min-w-[1500px]">
            <thead>
              <tr>
                <th>Student</th>
                <th>Faculty examiner</th>
                <th>Industry evaluator</th>
                <th>Meeting</th>
                <th>Weekly reports</th>
                <th>Final report</th>
                <th>Industry marks</th>
                <th>External viva</th>
                <th>Internal viva</th>
                <th>Final score</th>
                <th>Weekly summaries</th>
                <th className="text-right"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((row) => (
                <tr key={row._id}>
                  <td className="whitespace-nowrap">
                    {editRowId === row._id ? (
                      <input type="text" value={editData.name} onChange={(e) => setEditData({ ...editData, name: e.target.value })} className="form-input w-44 h-9" aria-label="Name" />
                    ) : (
                      <div className="flex flex-col">
                        <span className="font-semibold">{row.name || '–'}</span>
                        {/* UID is the student's identity and is never editable. */}
                        <span className="text-xs text-muted tabular-nums">{row.uid}</span>
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap">{row.internalMentorName || <span className="text-muted">–</span>}</td>
                  <td className="whitespace-nowrap">
                    {editRowId === row._id ? (
                      <input type="text" value={editData.externalMentorName} onChange={(e) => setEditData({ ...editData, externalMentorName: e.target.value })} className="form-input w-44 h-9" aria-label="Industry evaluator" />
                    ) : (row.externalMentorName || <span className="text-muted">–</span>)}
                  </td>
                  <MarkCell editing={editRowId === row._id} field="meeting_attended" editData={editData} setEditData={setEditData}
                    raw={displayMetric(row.meeting_attended)} score={calcBinaryScore(row.meeting_attended)} />
                  <MarkCell editing={editRowId === row._id} field="weekly_reports_completed" editData={editData} setEditData={setEditData}
                    raw={displayWeeklyCount(row.weekly_reports_completed, row.weekly_report_data)} score={calcWeeklyScore(row.weekly_reports_completed)} />
                  <MarkCell editing={editRowId === row._id} field="final_report_submitted" editData={editData} setEditData={setEditData}
                    raw={displayMetric(row.final_report_submitted)} score={calcBinaryScore(row.final_report_submitted)} />
                  <MarkCell editing={editRowId === row._id} field="external_marks" editData={editData} setEditData={setEditData}
                    raw={displayMetric(row.external_marks)} score={displayMetric(row.external_marks)} />
                  <MarkCell editing={editRowId === row._id} field="external_viva_marks" max="40" editData={editData} setEditData={setEditData}
                    raw={displayMetric(row.external_viva_marks)} score={calcVivaFromRaw(row.external_viva_marks)} />
                  <MarkCell editing={editRowId === row._id} field="internal_viva_marks" max="40" editData={editData} setEditData={setEditData}
                    raw={displayMetric(row.internal_viva_marks)} score={calcVivaFromRaw(row.internal_viva_marks)} />
                  <td className="font-bold text-navy tabular-nums">{calcWeightedFinal(row)}</td>
                  <td className="max-w-[260px]">
                    {row.weekly_report_data && Object.keys(row.weekly_report_data).length > 0 ? (
                      <span className="block truncate text-[13px] text-slate-600"
                        title={Object.entries(row.weekly_report_data).map(([key, value]) => `${key}: ${value}`).join('\n')}
                      >
                        {Object.entries(row.weekly_report_data).map(([key, value]) => `${key}: ${value}`).join(' · ')}
                      </span>
                    ) : <span className="text-muted">–</span>}
                  </td>
                  <td className="text-right whitespace-nowrap">
                    {editRowId === row._id ? (
                      <div className="flex items-center justify-end gap-2">
                        <button type="button" className="btn-secondary h-9" onClick={cancelEdit}>Cancel</button>
                        <button type="button" className="btn-primary h-9" onClick={() => saveEdit(row)} disabled={savingId === row._id}>
                          {savingId === row._id ? 'Saving…' : 'Save'}
                        </button>
                      </div>
                    ) : (
                      <div className="flex justify-end gap-3 text-[13px] font-semibold">
                        <button type="button" className="text-accent-700 hover:underline" onClick={() => startEdit(row)}>Edit</button>
                        <button type="button" className="text-accent-700 hover:underline" onClick={() => setHistoryFor(row._id)}>History</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {loading && filteredRows.length === 0 && <TableSkeleton columns={12} />}
              {filteredRows.length === 0 && !loading && (
                <tr>
                  <td colSpan={12} className="py-10 text-center text-muted">No evaluation data found.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="m-0 px-6 py-3 border-t border-line text-[13px] text-muted">Each mark shows the raw value, then its score out of 100.</p>
      </section>
      {historyFor && <StudentHistory studentId={historyFor} onClose={() => setHistoryFor(null)} />}
    </div>
  );
};

// One mark: raw value and score out of 100, or an input while the row is being edited.
const MarkCell = ({ editing, field, max, editData, setEditData, raw, score }) => (
  <td className="whitespace-nowrap tabular-nums">
    {editing ? (
      <input type="number" min="0" max={max} value={editData[field]} aria-label={field}
        onChange={(e) => setEditData({ ...editData, [field]: e.target.value })} className="form-input w-20 h-9" />
    ) : (
      <span>{raw} <span className="text-muted">/ {score}</span></span>
    )}
  </td>
);

export default EvaluationOverview;
