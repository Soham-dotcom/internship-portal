import React from 'react';
import { getDocumentQueue, verifyDocument, rejectDocument } from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { promptDialog, toast } from '../../ui/feedback';

// Office test page for document review (roadmap 8.2 / ROLE_ACCESS_PLAN T16f). The
// office sends back the exact link it opened, so a replaced link is never verified unseen.

const DocumentReview = () => {
  const { data, loading, error, reload } = useApiData(() => getDocumentQueue('submitted'));

  const handle = async (promise, okText) => {
    try {
      await promise;
      toast.success(okText);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not save the review.');
    }
    reload();
  };
  const reject = async (row) => {
    const note = await promptDialog({
      title: `Send ${row.name}'s ${row.label.toLowerCase()} back?`,
      label: 'Note for the student',
      placeholder: 'e.g. The link asks for access. Share it with "Anyone with the link".',
      confirmLabel: 'Send back',
      minLength: 3,
    });
    if (note) handle(rejectDocument(row.studentId, row.key, row.link, note), 'Sent back with your note.');
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <h1 className="page-title">Documents to review</h1>
        <p className="page-subtitle">Open each link, then verify it or send it back with a note.</p>
      </div>
      <LoadGate loading={loading} error={error} onRetry={reload}>
        {data && (data.length === 0 ? <div className="alert-success">Nothing waiting.</div> : (
          <div className="section-card overflow-x-auto">
            <table className="data-table">
              <thead><tr><th>Student</th><th>Document</th><th>Link</th><th /></tr></thead>
              <tbody>
                {data.map((row) => (
                  <tr key={`${row.studentId}-${row.key}`}>
                    <td>{row.name}<div className="text-xs text-gray-500">{row.uid}</div></td>
                    <td>{row.label}</td>
                    <td className="text-sm break-all">
                      <a className="text-blue-700 underline" href={row.link} target="_blank" rel="noopener noreferrer">{row.link}</a>
                    </td>
                    <td className="whitespace-nowrap">
                      <button type="button" className="btn-primary mr-2"
                        onClick={() => handle(verifyDocument(row.studentId, row.key, row.link), `${row.label} verified.`)}>Verify</button>
                      <button type="button" className="btn-secondary" onClick={() => reject(row)}>Send back</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </LoadGate>
    </div>
  );
};

export default DocumentReview;
