import React from 'react';
import { getDocumentQueue, verifyDocument, rejectDocument } from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { ReviewCard, ReviewQueue } from '../../components/ReviewQueue';
import { promptDialog, toast } from '../../ui/feedback';

// Document review (roadmap 8.2 / ROLE_ACCESS_PLAN T16f). The office sends back the exact
// link it opened, so a replaced link is never verified unseen.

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
    <ReviewQueue
      title="Documents to review"
      subtitle="Open each link, then verify it or send it back with a note."
      count={data ? data.length : null}
      empty="Documents students submit appear here."
    >
      <LoadGate loading={loading} error={error} onRetry={reload}>
        {data && (
          <div className="flex flex-col gap-3">
            {data.map((row) => (
              <ReviewCard
                key={`${row.studentId}-${row.key}`}
                name={row.name}
                uid={row.uid}
                actions={(
                  <>
                    <button type="button" className="btn-secondary" onClick={() => reject(row)}>Send back</button>
                    <button type="button" className="btn-primary"
                      onClick={() => handle(verifyDocument(row.studentId, row.key, row.link), `${row.label} verified.`)}
                    >
                      Verify
                    </button>
                  </>
                )}
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span className="badge-blue">{row.label}</span>
                  <a className="text-[13px] font-semibold no-underline break-all" href={row.link} target="_blank" rel="noopener noreferrer">
                    Open the link ↗
                  </a>
                </div>
                <span className="text-xs text-muted break-all">{row.link}</span>
              </ReviewCard>
            ))}
          </div>
        )}
      </LoadGate>
    </ReviewQueue>
  );
};

export default DocumentReview;
