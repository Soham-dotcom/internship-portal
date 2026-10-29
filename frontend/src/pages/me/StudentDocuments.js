import React, { useState } from 'react';
import { getMyDocuments, submitMyDocument } from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { toast } from '../../ui/feedback';

// Test page for the student API (ROLE_ACCESS_PLAN T14).

const STATUS = {
  missing: ['badge-gray', 'Not submitted'],
  imported: ['badge-blue', 'On file (from the placement sheet)'],
  submitted: ['badge-blue', 'Waiting for the office'],
  verified: ['badge-green', 'Verified'],
  rejected: ['badge-red', 'Sent back'],
};

const DocumentRow = ({ doc, locked, onSaved }) => {
  const [link, setLink] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [badge, text] = STATUS[doc.status];

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      await submitMyDocument(doc.key, link);
      toast.success(`${doc.label} submitted for the office to check.`);
      setLink('');
      onSaved();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not submit this link.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="border-t border-gray-100 py-3 first:border-t-0">
      <p className="text-sm font-semibold text-gray-800">{doc.label} <span className={`${badge} ml-2`}>{text}</span></p>
      {doc.link && (
        <p className="text-sm"><a className="text-blue-700 underline break-all" href={doc.link} target="_blank" rel="noopener noreferrer">{doc.link}</a></p>
      )}
      {doc.status === 'rejected' && <p className="text-sm text-red-700">Office note: {doc.note}</p>}
      {!locked && (
        <div className="flex gap-2 mt-2">
          <label className="sr-only" htmlFor={`doc-${doc.key}`}>{doc.label} link</label>
          <input id={`doc-${doc.key}`} className="form-input" value={link} placeholder="https://drive.google.com/… (shared so the office can open it)"
            onChange={(e) => setLink(e.target.value)} />
          <button type="button" className="btn-primary" disabled={!link || saving} onClick={submit}>
            {doc.link ? 'Replace' : 'Submit'}
          </button>
        </div>
      )}
      {error && <div className="alert-error mt-2" role="alert">{error}</div>}
    </div>
  );
};

const StudentDocuments = () => {
  const { data, loading, error, reload } = useApiData(getMyDocuments);
  return (
    <div className="page-container">
      <div className="page-header">
        <h1 className="page-title">Documents</h1>
        <p className="page-subtitle">Share each document as a link; the office checks it.</p>
      </div>
      <LoadGate loading={loading} error={error} onRetry={reload}>
        {data && (
          <div className="section-card">
            <div className="section-card-body">
              {data.locked && <div className="alert-warning mb-3">This academic year is locked.</div>}
              {data.documents.map((doc) => <DocumentRow key={doc.key} doc={doc} locked={data.locked} onSaved={reload} />)}
            </div>
          </div>
        )}
      </LoadGate>
    </div>
  );
};

export default StudentDocuments;
