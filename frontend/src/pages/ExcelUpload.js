import React, { useState, useEffect, useCallback } from 'react';
import * as XLSX from 'xlsx';
import { normalizeCompanyName, similarityScore } from '../utils/companyNormalization';
import { confirmDialog } from '../ui/feedback';
import { localDay } from '../utils/dates';
import {
  previewImport,
  applyImport,
  getLatestImport,
  undoImport,
  downloadTemplate, 
  importExternalMentors, 
  getExternalMentors, 
  downloadExternalMentorTemplate,
  importInternalMentors,
  getInternalMentors,
  downloadInternalMentorTemplate
} from '../api/axios';

const ExcelUpload = () => {
  const [file, setFile] = useState(null);
  const [parsedData, setParsedData] = useState([]);
  const [companySuggestions, setCompanySuggestions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });
  // Import safety: every import is previewed first, and the latest one can be undone.
  const [importMode, setImportMode] = useState('add-only');
  const [preview, setPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const [acceptErrors, setAcceptErrors] = useState(false);
  const [lastImport, setLastImport] = useState(null);
  const [undoing, setUndoing] = useState(false);

  const [externalMentorFile, setExternalMentorFile] = useState(null);
  const [parsedExternalMentors, setParsedExternalMentors] = useState([]);
  const [externalMentorLoading, setExternalMentorLoading] = useState(false);
  const [externalMentorImporting, setExternalMentorImporting] = useState(false);
  const [externalMentorMessage, setExternalMentorMessage] = useState({ type: '', text: '' });
  const [externalMentorList, setExternalMentorList] = useState([]);
  const [loadingExternalMentorList, setLoadingExternalMentorList] = useState(false);

  const [internalMentorFile, setInternalMentorFile] = useState(null);
  const [parsedInternalMentors, setParsedInternalMentors] = useState([]);
  const [internalMentorLoading, setInternalMentorLoading] = useState(false);
  const [internalMentorImporting, setInternalMentorImporting] = useState(false);
  const [internalMentorMessage, setInternalMentorMessage] = useState({ type: '', text: '' });
  const [internalMentorList, setInternalMentorList] = useState([]);
  const [loadingInternalMentorList, setLoadingInternalMentorList] = useState(false);

  const fetchExternalMentors = useCallback(async () => {
    setLoadingExternalMentorList(true);
    try {
      const response = await getExternalMentors();
      if (response.data.success) setExternalMentorList(response.data.data);
    } catch (error) { console.error('Error fetching external mentors:', error); }
    finally { setLoadingExternalMentorList(false); }
  }, []);

  const fetchInternalMentors = useCallback(async () => {
    setLoadingInternalMentorList(true);
    try {
      const response = await getInternalMentors();
      if (response.data.success) setInternalMentorList(response.data.data);
    } catch (error) { console.error('Error fetching internal mentors:', error); }
    finally { setLoadingInternalMentorList(false); }
  }, []);

  const fetchLatestImport = useCallback(async () => {
    try {
      const response = await getLatestImport();
      setLastImport(response.data.data);
    } catch {
      setLastImport(null); // the undo panel is optional; the page works without it
    }
  }, []);

  useEffect(() => {
    fetchExternalMentors();
    fetchInternalMentors();
    fetchLatestImport();
  }, [fetchExternalMentors, fetchInternalMentors, fetchLatestImport]);

  const validateFile = (selectedFile, setMsg) => {
    const validTypes = ['.xlsx', '.xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel'];
    const ext = selectedFile.name.substring(selectedFile.name.lastIndexOf('.')).toLowerCase();
    if (!validTypes.includes(ext) && !validTypes.includes(selectedFile.type)) {
      setMsg({ type: 'error', text: 'Please upload a valid Excel file (.xlsx or .xls)' });
      return false;
    }
    if (selectedFile.size > 5 * 1024 * 1024) {
      setMsg({ type: 'error', text: 'File size exceeds 5MB limit' });
      return false;
    }
    return true;
  };

  const handleFileChange = (e) => {
    const selectedFile = e.target.files[0];
    if (selectedFile && validateFile(selectedFile, setMessage)) { setFile(selectedFile); setMessage({ type: '', text: '' }); }
    else if (selectedFile) setFile(null);
  };

  // First listed column that exists AND has a value. Returns undefined otherwise, so a
  // missing column or blank cell is simply not sent, and can never overwrite stored data.
  // (This used to fall back to today's date for dates, '' for text, invented UIDs like
  // "AUTO-1", and the row's serial number as a UID.)
  const pickCell = (row, keys) => {
    for (const key of keys) {
      const value = row[key];
      if (value !== undefined && value !== null && String(value).trim() !== '') return value;
    }
    return undefined;
  };

  // For the preview table: readable dates, and a dash for empty values.
  const formatValue = (value) => {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) return new Date(value).toLocaleDateString();
    return String(value);
  };

  const withoutMissing = (record) => Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined)
  );

  const runPreview = async (records, mode) => {
    setPreviewing(true);
    setPreview(null);
    setAcceptErrors(false);
    try {
      const response = await previewImport(records, mode);
      setPreview(response.data);
    } catch (error) {
      setMessage({ type: 'error', text: 'Could not preview the import: ' + (error.response?.data?.message || error.message) });
    } finally {
      setPreviewing(false);
    }
  };

  const handleParseFile = () => {
    if (!file) { setMessage({ type: 'error', text: 'Please select a file first' }); return; }
    setLoading(true);
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        // cellDates: real dates instead of Excel serial numbers (45658 would become 1970).
        const workbook = XLSX.read(data, { type: 'array', cellDates: true });
        const worksheet = workbook.Sheets[workbook.SheetNames[0]];
        const json = XLSX.utils.sheet_to_json(worksheet);
        if (json.length === 0) { setMessage({ type: 'error', text: 'Excel file is empty' }); setLoading(false); return; }
        const mapped = json.map((row) => withoutMissing({
          // No UID → sent as blank so the preview reports the row, never an invented ID.
          uid: String(pickCell(row, ['UID', 'uid', 'Roll No', 'Roll No.', 'roll no', 'roll no.']) ?? '').trim(),
          email: pickCell(row, ['Institute Email ID', 'Personal Email ID', 'Email', 'email']),
          name: pickCell(row, ['Name', 'name', 'Student Name']),
          branch: pickCell(row, ['Branch', 'branch']),
          internshipType: pickCell(row, ['Internship Type', 'internshipType']),
          companyName: pickCell(row, ['8th Sem Internship Offer', 'Company Name', 'companyName', 'company', 'Placement Offer']),
          externalMentorName: pickCell(row, ['External Mentor Name', 'externalMentorName']),
          startDate: pickCell(row, ['Start Date', 'startDate']),
          endDate: pickCell(row, ['End Date', 'endDate']),
          documentLink: pickCell(row, ['8th Sem Internship Offer Letter', 'Document Link', 'documentLink']),
          companyLocation: pickCell(row, ['Company Location', 'companyLocation']),
          internshipTitle: pickCell(row, ['Role', 'Internship Title', 'internshipTitle', 'Profile', 'profile']),
          profile: pickCell(row, ['Profile', 'profile', 'Tech/Non-Tech', 'Tech Non Tech', 'Role Type', 'role type']),
          stipend: pickCell(row, ['8th Sem Internship Stipend', 'Stipend', 'stipend']),
          gender: pickCell(row, ['Gender', 'gender']),
          phone: pickCell(row, ['Mobile No.', 'Phone', 'phone']),
          ctc: pickCell(row, ['CTC (LPA)', 'CTC', 'ctc']),
          placementOffer: pickCell(row, ['Placement Offer', 'placementOffer']),
          remarks: pickCell(row, ['Remarks', 'remarks']),
          submittedAt: pickCell(row, ['Submitted At']),
        }));
        setParsedData(mapped);
        const rawNames = mapped
          .map((item) => String(item.companyName || '').trim())
          .filter(Boolean);
        const uniqueNames = Array.from(new Set(rawNames));
        const suggestions = [];
        for (let i = 0; i < uniqueNames.length; i += 1) {
          for (let j = i + 1; j < uniqueNames.length; j += 1) {
            const a = normalizeCompanyName(uniqueNames[i]);
            const b = normalizeCompanyName(uniqueNames[j]);
            if (!a || !b || a === b) continue;
            const score = similarityScore(a, b);
            if (score >= 0.8) {
              suggestions.push(`${uniqueNames[i]}  ~  ${uniqueNames[j]}`);
            }
          }
        }
        setCompanySuggestions(suggestions.slice(0, 20));
        setMessage({ type: '', text: '' });
        runPreview(mapped, importMode);
      } catch (error) { setMessage({ type: 'error', text: 'Error parsing file: ' + error.message }); }
      finally { setLoading(false); }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleModeChange = (mode) => {
    setImportMode(mode);
    if (parsedData.length > 0) runPreview(parsedData, mode);
  };

  const handleImport = async () => {
    if (parsedData.length === 0) { setMessage({ type: 'error', text: 'No data to import' }); return; }
    setImporting(true);
    try {
      const response = await applyImport(parsedData, importMode, acceptErrors);
      let text = response.data.message;
      if (response.data.ignoredFieldsNote) text += `\n${response.data.ignoredFieldsNote} (${response.data.ignoredFields.join(', ')})`;
      setMessage({ type: 'success', text });
      setParsedData([]); setCompanySuggestions([]); setFile(null); setPreview(null);
      fetchLatestImport();
    } catch (error) {
      setMessage({ type: 'error', text: 'Nothing was imported: ' + (error.response?.data?.message || error.message) });
    } finally { setImporting(false); }
  };

  const handleUndoImport = async () => {
    if (!lastImport) return;
    const { inserted, updated } = lastImport.counts || {};
    const ok = await confirmDialog({
      title: 'Undo the last import?',
      message: `Import from ${new Date(lastImport.createdAt).toLocaleString()} by ${lastImport.createdBy}.\n\n`
        + `${inserted || 0} added student(s) will move to the Recycle Bin and ${updated || 0} updated student(s) will get their old details back. `
        + 'Fields edited since the import are kept.',
      confirmLabel: 'Undo import',
    });
    if (!ok) return;
    setUndoing(true);
    try {
      const response = await undoImport(lastImport._id);
      let text = response.data.message;
      if (response.data.conflicts?.length > 0) text += '\n\nKept because they were edited after the import:\n' + response.data.conflicts.join('\n');
      setMessage({ type: response.data.conflicts?.length > 0 ? 'warning' : 'success', text });
      fetchLatestImport();
    } catch (error) {
      setMessage({ type: 'error', text: 'Undo failed, nothing was changed: ' + (error.response?.data?.message || error.message) });
    } finally { setUndoing(false); }
  };


  const handleDownloadTemplate = async () => {
    try {
      const response = await downloadTemplate();
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a'); link.href = url;
      link.setAttribute('download', 'internship_template.xlsx');
      document.body.appendChild(link); link.click(); link.remove();
    } catch (error) { setMessage({ type: 'error', text: 'Error downloading template: ' + error.message }); }
  };

  const handleExternalMentorFileChange = (e) => {
    const f = e.target.files[0];
    if (f && validateFile(f, setExternalMentorMessage)) { setExternalMentorFile(f); setExternalMentorMessage({ type: '', text: '' }); }
    else if (f) setExternalMentorFile(null);
  };

  const parseMentorFile = (fileObj, setLoading, setData, setMsg) => {
    if (!fileObj) { setMsg({ type: 'error', text: 'Please select a file first' }); return; }
    setLoading(true);
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        const json = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
        if (json.length === 0) { setMsg({ type: 'error', text: 'Excel file is empty' }); setLoading(false); return; }
        const mapped = json.map(row => ({
          name: row['Name'] || row['name'] || row['Mentor Name'] || row['Full Name'] || '',
          email: row['Email'] || row['email'] || row['Gmail'] || row['gmail'] || row['Mentor Email'] || row['E-mail'] || '',
          phone: String(
            row['Phone']
              || row['phone']
              || row['PhoneNo']
              || row['phoneno']
              || row['Phone No']
              || row['Phone No.']
              || row['Phone Number']
              || row['phone number']
              || row['Mobile']
              || row['Mobile No']
              || row['Mobile No.']
              || row['Contact']
              || ''
          ),
        })).filter(item => item.name && item.email);
        setData(mapped);
        setMsg({ type: mapped.length === 0 ? 'error' : 'success', text: mapped.length === 0 ? 'No valid records found. Ensure columns "Name" and "Email" exist.' : `Parsed ${mapped.length} records.` });
      } catch (error) { setMsg({ type: 'error', text: 'Error parsing file: ' + error.message }); }
      finally { setLoading(false); }
    };
    reader.readAsArrayBuffer(fileObj);
  };

  const handleParseExternalMentorFile = () => parseMentorFile(externalMentorFile, setExternalMentorLoading, setParsedExternalMentors, setExternalMentorMessage);

  const handleImportExternalMentors = async () => {
    if (parsedExternalMentors.length === 0) { setExternalMentorMessage({ type: 'error', text: 'No data to import' }); return; }
    setExternalMentorImporting(true);
    try {
      const response = await importExternalMentors(parsedExternalMentors);
      if (response.data.success) {
        let text = response.data.message;
        if (response.data.inserted !== undefined) text += `\n${response.data.inserted} added, ${response.data.updated} updated${response.data.failed > 0 ? `, ${response.data.failed} failed` : ''}`;
        setExternalMentorMessage({ type: response.data.failed > 0 ? 'warning' : 'success', text });
        setParsedExternalMentors([]); setExternalMentorFile(null); fetchExternalMentors();
      }
    } catch (error) {
      setExternalMentorMessage({ type: 'error', text: 'Error importing: ' + (error.response?.data?.message || error.message) });
    } finally { setExternalMentorImporting(false); }
  };

  const handleDownloadExternalMentorTemplate = async () => {
    try {
      const response = await downloadExternalMentorTemplate();
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a'); link.href = url;
      link.setAttribute('download', 'external_mentor_template.xlsx');
      document.body.appendChild(link); link.click(); link.remove();
    } catch (error) { setExternalMentorMessage({ type: 'error', text: 'Error downloading template: ' + error.message }); }
  };

  const handleInternalMentorFileChange = (e) => {
    const f = e.target.files[0];
    if (f && validateFile(f, setInternalMentorMessage)) { setInternalMentorFile(f); setInternalMentorMessage({ type: '', text: '' }); }
    else if (f) setInternalMentorFile(null);
  };

  const handleParseInternalMentorFile = () => parseMentorFile(internalMentorFile, setInternalMentorLoading, setParsedInternalMentors, setInternalMentorMessage);

  const handleImportInternalMentors = async () => {
    if (parsedInternalMentors.length === 0) { setInternalMentorMessage({ type: 'error', text: 'No data to import' }); return; }
    setInternalMentorImporting(true);
    try {
      const response = await importInternalMentors(parsedInternalMentors);
      if (response.data.success) {
        let text = response.data.message;
        if (response.data.inserted !== undefined) text += `\n${response.data.inserted} added, ${response.data.updated} updated${response.data.failed > 0 ? `, ${response.data.failed} failed` : ''}`;
        setInternalMentorMessage({ type: response.data.failed > 0 ? 'warning' : 'success', text });
        setParsedInternalMentors([]); setInternalMentorFile(null); fetchInternalMentors();
      }
    } catch (error) {
      setInternalMentorMessage({ type: 'error', text: 'Error importing: ' + (error.response?.data?.message || error.message) });
    } finally { setInternalMentorImporting(false); }
  };

  const handleDownloadInternalMentorTemplate = async () => {
    try {
      const response = await downloadInternalMentorTemplate();
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a'); link.href = url;
      link.setAttribute('download', 'internal_mentor_template.xlsx');
      document.body.appendChild(link); link.click(); link.remove();
    } catch (error) { setInternalMentorMessage({ type: 'error', text: 'Error downloading template: ' + error.message }); }
  };

  const [tab, setTab] = useState('students');
  const step = !parsedData.length ? 1 : preview ? 3 : 2;

  return (
    <div className="page-container">
      <header>
        <h1 className="page-title m-0">Import a sheet</h1>
        <p className="page-subtitle">Bring in the placement sheet and the evaluator lists. Nothing is saved until you check the preview.</p>
      </header>

      <div className="flex flex-wrap gap-1 border-b border-line" role="tablist" aria-label="What to import">
        {[['students', 'Students'], ['external', 'Industry evaluators'], ['internal', 'Faculty examiners']].map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={`h-11 px-4 -mb-px text-sm font-semibold border-b-2 ${tab === key ? 'border-accent-600 text-accent-700' : 'border-transparent text-muted hover:text-ink'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'students' && (
        <>
          <Steps current={step} labels={['Choose the sheet', 'Check what changes', 'Import']} />

          <Alert message={message} />

          <section className="section-card px-6 py-5 flex flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="section-title m-0">The placement sheet</h2>
                <p className="m-0 mt-1 text-[13px] text-muted">Excel (.xlsx or .xls), up to 5 MB. Every row needs a UID.</p>
              </div>
              <button type="button" onClick={handleDownloadTemplate} className="btn-secondary">Download the template</button>
            </div>
            <FilePicker id="student-file" file={file} onChange={handleFileChange} />
            <div>
              <button type="button" onClick={handleParseFile} disabled={!file || loading || previewing} className="btn-primary">
                {loading ? 'Reading the sheet…' : previewing ? 'Checking…' : parsedData.length ? 'Check again' : 'Check the sheet'}
              </button>
            </div>
          </section>

          {companySuggestions.length > 0 && (
            <div className="alert-warning">
              <div className="font-semibold">These company names look like the same company:</div>
              <ul className="mt-2 space-y-1 text-sm">
                {companySuggestions.map((item, idx) => <li key={`${item}-${idx}`}>{item}</li>)}
              </ul>
              <div className="text-xs mt-2">Fix them in the sheet first so company analytics stay accurate.</div>
            </div>
          )}

          {parsedData.length > 0 && (
            <section aria-labelledby="preview-title" className="section-card px-6 py-5 flex flex-col gap-4">
              <h2 id="preview-title" className="section-title m-0">What this import will do</h2>

              <fieldset className="flex flex-col gap-1.5 text-sm">
                <legend className="form-label">Students who are already in the portal</legend>
                <label className="flex items-center gap-2">
                  <input type="radio" name="import-mode" checked={importMode === 'add-only'} onChange={() => handleModeChange('add-only')} />
                  Leave them as they are, add new students only (recommended)
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name="import-mode" checked={importMode === 'update'} onChange={() => handleModeChange('update')} />
                  Update them with the details in the sheet
                </label>
              </fieldset>

              {previewing && <p className="m-0 text-sm text-muted">Checking {parsedData.length} rows against the portal…</p>}

              {preview && !previewing && (
                <>
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-2.5">
                    <Tile tone="green" value={preview.summary.new} label="New students" />
                    <Tile tone="blue" value={preview.summary.changed}
                      label={importMode === 'add-only' && preview.summary.changed ? 'Different (left as is)' : 'Will be updated'} />
                    <Tile tone="gray" value={preview.summary.unchanged} label="Unchanged" />
                    <Tile tone={preview.summary.errors ? 'orange' : 'gray'} value={preview.summary.errors} label="Problems" />
                    {preview.summary.inRecycleBin > 0 && <Tile tone="gray" value={preview.summary.inRecycleBin} label="In the recycle bin (skipped)" />}
                  </div>

                  {preview.changedStudents.length > 0 && (
                    <div className="flex flex-col gap-2">
                      <p className="m-0 text-sm font-semibold">
                        {importMode === 'update' ? 'These changes will be saved' : 'Differences found (nothing will change)'}
                      </p>
                      <div className="overflow-auto max-h-72 rounded-xl border border-line">
                        <table className="data-table">
                          <thead><tr><th>UID</th><th>Name</th><th>Field</th><th>Now</th><th>In the sheet</th></tr></thead>
                          <tbody>
                            {preview.changedStudents.flatMap((student) => student.diffs.map((diff, i) => (
                              <tr key={`${student.uid}-${diff.field}`}>
                                <td className="tabular-nums">{i === 0 ? student.uid : ''}</td>
                                <td>{i === 0 ? student.name : ''}</td>
                                <td>{diff.field}</td>
                                <td className="text-muted line-through decoration-slate-300">{formatValue(diff.from)}</td>
                                <td className="font-semibold">{formatValue(diff.to)}</td>
                              </tr>
                            )))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {preview.newStudents.length > 0 && (
                    <p className="m-0 text-sm text-slate-600">
                      <span className="font-semibold">New:</span> {preview.newStudents.slice(0, 15).map((s) => s.uid).join(', ')}
                      {preview.newStudents.length > 15 ? ` and ${preview.summary.new - 15} more` : ''}
                    </p>
                  )}

                  {preview.inRecycleBin.length > 0 && (
                    <div className="alert-warning text-sm">
                      In the recycle bin, so skipped: {preview.inRecycleBin.map((s) => s.uid).join(', ')}.
                      An admin can restore them first if they should be updated.
                    </div>
                  )}

                  {preview.errors.length > 0 && (
                    <div className="alert-error text-sm">
                      <div className="font-semibold mb-1">Rows that can&apos;t be imported:</div>
                      <ul className="space-y-0.5">
                        {preview.errors.slice(0, 20).map((err) => (
                          <li key={`${err.row}-${err.uid}`}>Row {err.row}{err.uid ? ` (${err.uid})` : ''}: {err.message}</li>
                        ))}
                      </ul>
                      <label className="flex items-center gap-2 mt-2">
                        <input type="checkbox" checked={acceptErrors} onChange={(e) => setAcceptErrors(e.target.checked)} />
                        Skip these {preview.summary.errors} rows and import the rest
                      </label>
                    </div>
                  )}

                  {preview.ignoredFields?.length > 0 && (
                    <div className="alert-info text-sm">
                      Ignored columns: {preview.ignoredFields.join(', ')}. Marks are imported from Import marks.
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
                    <span className="text-[13px] text-muted">You can undo the latest import afterwards.</span>
                    <button
                      type="button"
                      onClick={handleImport}
                      disabled={
                        importing
                        || (preview.summary.errors > 0 && !acceptErrors)
                        || (preview.summary.new === 0 && (importMode === 'add-only' || preview.summary.willUpdate === 0))
                      }
                      className="btn-primary"
                    >
                      {importing
                        ? 'Importing…'
                        : `Import ${preview.summary.new} new${importMode === 'update' ? `, update ${preview.summary.willUpdate}` : ''}`}
                    </button>
                  </div>
                </>
              )}
            </section>
          )}

          {lastImport && !lastImport.undoneAt && (
            <section className="section-card px-6 py-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-col">
                <span className="text-sm font-semibold">Last import</span>
                <span className="text-[13px] text-muted">
                  {new Date(lastImport.createdAt).toLocaleString()} by {lastImport.createdBy}
                  {' · '}{lastImport.counts?.inserted || 0} added, {lastImport.counts?.updated || 0} updated
                </span>
              </div>
              <button type="button" onClick={handleUndoImport} disabled={undoing} className="btn-secondary">
                {undoing ? 'Undoing…' : 'Undo this import'}
              </button>
            </section>
          )}

          <p className="m-0 text-[13px] text-muted">
            Blank cells never erase saved details, and marks can&apos;t be changed from this page.
          </p>
        </>
      )}

      {tab === 'external' && (
        <PeopleImport
          id="external"
          who="industry evaluators"
          onDownloadTemplate={handleDownloadExternalMentorTemplate}
          file={externalMentorFile}
          onFileChange={handleExternalMentorFileChange}
          onParse={handleParseExternalMentorFile}
          parsing={externalMentorLoading}
          rows={parsedExternalMentors}
          onImport={handleImportExternalMentors}
          importing={externalMentorImporting}
          message={externalMentorMessage}
          existing={externalMentorList}
          existingLoading={loadingExternalMentorList}
        />
      )}

      {tab === 'internal' && (
        <PeopleImport
          id="internal"
          who="faculty examiners"
          onDownloadTemplate={handleDownloadInternalMentorTemplate}
          file={internalMentorFile}
          onFileChange={handleInternalMentorFileChange}
          onParse={handleParseInternalMentorFile}
          parsing={internalMentorLoading}
          rows={parsedInternalMentors}
          onImport={handleImportInternalMentors}
          importing={internalMentorImporting}
          message={internalMentorMessage}
          existing={internalMentorList}
          existingLoading={loadingInternalMentorList}
        />
      )}
    </div>
  );
};

// Layout pieces ("SPIT Navy" design, approved 2026-11-02). Defined outside the page so
// they keep their identity between renders.

const Steps = ({ current, labels }) => (
  <ol className="m-0 p-0 list-none flex flex-wrap gap-2" aria-label="Steps">
    {labels.map((label, i) => {
      const n = i + 1;
      const state = n < current ? 'done' : n === current ? 'now' : 'later';
      return (
        <li key={label} aria-current={state === 'now' ? 'step' : undefined}
          className={`flex items-center gap-2 h-9 pl-1.5 pr-3.5 rounded-full text-[13px] font-semibold border
            ${state === 'now' ? 'bg-navy text-white border-navy' : state === 'done' ? 'bg-green-50 text-green-800 border-green-200' : 'bg-white text-muted border-line'}`}
        >
          <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs
            ${state === 'now' ? 'bg-white text-navy' : state === 'done' ? 'bg-green-700 text-white' : 'bg-slate-100'}`}
          >
            {state === 'done' ? '✓' : n}
          </span>
          {label}
        </li>
      );
    })}
  </ol>
);

const TILE = {
  green: 'bg-green-50 border-green-200 text-green-800',
  blue: 'bg-accent-50 border-accent-200 text-accent-700',
  gray: 'bg-slate-50 border-line text-slate-600',
  orange: 'bg-attention-50 border-attention-200 text-attention-800',
};
const Tile = ({ tone, value, label }) => (
  <div className={`rounded-[10px] border px-4 py-3 flex flex-col ${TILE[tone]}`}>
    <span className="text-2xl font-extrabold tabular-nums">{value}</span>
    <span className="text-[13px] font-semibold">{label}</span>
  </div>
);

const Alert = ({ message }) => (message.text ? (
  <div className={`alert-${message.type === 'success' ? 'success' : message.type === 'warning' ? 'warning' : 'error'}`} role="status">
    <div className="whitespace-pre-wrap">{message.text}</div>
  </div>
) : null);

const FilePicker = ({ id, file, onChange }) => (
  <label htmlFor={id}
    className="flex flex-col items-center justify-center gap-1 px-6 py-7 rounded-xl border-2 border-dashed border-slate-300 bg-page text-center cursor-pointer hover:border-accent-600"
  >
    <span className="text-sm font-semibold text-ink">{file ? file.name : 'Choose an Excel file'}</span>
    <span className="text-[13px] text-muted">{file ? `${(file.size / 1024).toFixed(1)} KB · click to pick another` : '.xlsx or .xls, up to 5 MB'}</span>
    <input id={id} type="file" accept=".xlsx,.xls" onChange={onChange} className="sr-only" />
  </label>
);

const PEOPLE_COLUMNS = [{ key: 'name', label: 'Name' }, { key: 'email', label: 'Email' }, { key: 'phone', label: 'Phone' }];

const PeopleImport = ({
  id, who, onDownloadTemplate, file, onFileChange, onParse, parsing, rows, onImport, importing, message, existing, existingLoading,
}) => (
  <>
    <Alert message={message} />
    <section className="section-card px-6 py-5 flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="section-title m-0">Add {who}</h2>
          <p className="m-0 mt-1 text-[13px] text-muted">Columns: Name, Email, Phone. Someone already listed (same email) is updated.</p>
        </div>
        <button type="button" onClick={onDownloadTemplate} className="btn-secondary">Download the template</button>
      </div>
      <FilePicker id={`${id}-file`} file={file} onChange={onFileChange} />
      <div>
        <button type="button" onClick={onParse} disabled={!file || parsing} className="btn-primary">
          {parsing ? 'Reading the sheet…' : 'Check the sheet'}
        </button>
      </div>
      {rows.length > 0 && (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-sm">
            <span className="font-semibold">{rows.length} people ready to import.</span>
            {rows.length > 10 ? ' Showing the first 10.' : ''}
          </p>
          <div className="overflow-auto max-h-64 rounded-xl border border-line">
            <table className="data-table">
              <thead><tr>{PEOPLE_COLUMNS.map((c) => <th key={c.key}>{c.label}</th>)}</tr></thead>
              <tbody>
                {rows.slice(0, 10).map((row) => (
                  <tr key={`${row.email}-${row.name}`}>{PEOPLE_COLUMNS.map((c) => <td key={c.key}>{row[c.key]}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-end">
            <button type="button" onClick={onImport} disabled={importing} className="btn-primary">
              {importing ? 'Importing…' : `Import ${rows.length} ${who}`}
            </button>
          </div>
        </div>
      )}
    </section>

    <section className="section-card overflow-hidden">
      <div className="px-6 py-4 border-b border-line flex items-center justify-between">
        <h2 className="section-title m-0">Already in the portal</h2>
        <span className="badge-gray">{existing.length}</span>
      </div>
      {existingLoading ? (
        <p className="m-0 px-6 py-5 text-sm text-muted">Loading…</p>
      ) : existing.length ? (
        <div className="overflow-auto max-h-96">
          <table className="data-table">
            <thead><tr><th>#</th>{PEOPLE_COLUMNS.map((c) => <th key={c.key}>{c.label}</th>)}<th>Added</th></tr></thead>
            <tbody>
              {existing.map((item, i) => (
                <tr key={item._id}>
                  <td className="text-muted tabular-nums">{i + 1}</td>
                  {PEOPLE_COLUMNS.map((c) => <td key={c.key}>{item[c.key]}</td>)}
                  <td className="tabular-nums">{localDay(item.createdAt) || '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="m-0 px-6 py-5 text-sm text-muted">No {who} yet. Import a sheet above.</p>
      )}
    </section>
  </>
);

export default ExcelUpload;
