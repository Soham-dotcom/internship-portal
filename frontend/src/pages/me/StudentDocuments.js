import React, { useState } from 'react';
import { getMyDocuments, submitMyDocument } from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { toast } from '../../ui/feedback';

// Student documents ("SPIT Navy" design, approved 2026-11-02): one card per document.

const STATUS = {
  missing: ['badge-gray', 'Not submitted'],
  imported: ['badge-blue', 'On file (from the placement sheet)'],
  submitted: ['badge-blue', 'Waiting for the office'],
  verified: ['badge-green', 'Verified'],
  rejected: ['badge-orange', 'Sent back'],
};

const DocumentCard = ({ doc, locked, onSaved }) => {
  const [link, setLink] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [badge, text] = STATUS[doc.status];
  const needsLink = doc.status === 'missing' || doc.status === 'rejected';
  const showInput = !locked && (needsLink || replacing);

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      await submitMyDocument(doc.key, link);
      toast.success(`${doc.label} submitted for the office to check.`);
      setLink('');
      setReplacing(false);
      onSaved();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not submit this link.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <article className={`bg-white rounded-card px-5 py-4 flex flex-col gap-3
      ${doc.status === 'rejected' ? 'border-2 border-attention-600' : 'border border-line'}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1 min-w-0">
          <span className="text-[15px] font-bold">{doc.label}</span>
          {doc.link && (
            <a className="text-[13px] no-underline break-all" href={doc.link} target="_blank" rel="noopener noreferrer">{doc.link}</a>
          )}
        </div>
        <div className="flex items-center gap-3">
          <span className={badge}>{text}</span>
          {!locked && !needsLink && !replacing && (
            <button type="button" className="text-[13px] font-semibold text-accent-700" onClick={() => setReplacing(true)}>Replace link</button>
          )}
        </div>
      </div>
      {doc.status === 'rejected' && doc.note && (
        <p className="m-0 px-3.5 py-3 rounded-[10px] bg-attention-50 text-sm text-slate-700"><b>Note from the office:</b> {doc.note}</p>
      )}
      {showInput && (
        <div className="flex flex-wrap gap-2.5">
          <label className="sr-only" htmlFor={`doc-${doc.key}`}>{doc.label} link</label>
          <input id={`doc-${doc.key}`} className="form-input flex-[1_1_320px]" type="url" value={link}
            placeholder="https://drive.google.com/… (shared so the office can open it)" onChange={(e) => setLink(e.target.value)} />
          {replacing && <button type="button" className="btn-secondary h-11" onClick={() => { setReplacing(false); setLink(''); }}>Cancel</button>}
          <button type="button" className="btn-primary h-11" disabled={!link || saving} onClick={submit}>
            {saving ? 'Submitting…' : doc.status === 'rejected' ? 'Submit again' : doc.link ? 'Replace' : 'Submit'}
          </button>
        </div>
      )}
      {error && <div className="alert-error" role="alert">{error}</div>}
    </article>
  );
};

const StudentDocuments = () => {
  const { data, loading, error, reload } = useApiData(getMyDocuments);
  const docs = data?.documents || [];
  const verified = docs.filter((d) => d.status === 'verified').length;

  return (
    <div className="page-container max-w-4xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title m-0">Documents</h1>
          <p className="page-subtitle">Share each document as a link. The office opens it and verifies it.</p>
        </div>
        {data && (
          <div className="flex items-center gap-3">
            <span className="w-40 h-2.5 rounded-full bg-line overflow-hidden" aria-hidden="true">
              <span className="block h-2.5 bg-green-700" style={{ width: `${docs.length ? (verified / docs.length) * 100 : 0}%` }} />
            </span>
            <span className="text-sm font-bold">{verified} of {docs.length} verified</span>
          </div>
        )}
      </header>
      <LoadGate loading={loading} error={error} onRetry={reload}>
        {data && (
          <div className="flex flex-col gap-4">
            {data.locked && <div className="alert-warning">This academic year is locked, so documents can no longer be changed.</div>}
            {docs.map((doc) => <DocumentCard key={`${doc.key}-${doc.status}-${doc.link}`} doc={doc} locked={data.locked} onSaved={reload} />)}
          </div>
        )}
      </LoadGate>
    </div>
  );
};

export default StudentDocuments;
