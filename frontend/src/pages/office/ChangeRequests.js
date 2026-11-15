import React from 'react';
import { getChangeRequests, approveChangeRequest, rejectChangeRequest } from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { ReviewCard, ReviewQueue } from '../../components/ReviewQueue';
import { promptDialog, toast } from '../../ui/feedback';
import { localDay } from '../../utils/dates';

// Students' corrections to their internship details (ROLE_ACCESS_PLAN T7/T16).

const LABELS = {
  phone: 'Phone', startDate: 'Start date', endDate: 'End date', internshipTitle: 'Internship title', companyLocation: 'Company location',
};
const show = (field, value) => {
  if (value === null || value === undefined || value === '') return '(empty)';
  return field.endsWith('Date') ? String(value).slice(0, 10) : value;
};

const ChangeRequests = () => {
  const { data, loading, error, reload } = useApiData(() => getChangeRequests('pending'));

  const approve = async (request) => {
    try {
      const res = await approveChangeRequest(request._id);
      const { conflicts } = res.data.data;
      if (conflicts.length) {
        toast.warning(`Approved, except ${conflicts.map((f) => LABELS[f]).join(', ')}: the office changed it after the student asked. Please check.`, 0);
      } else {
        toast.success(`Approved ${request.studentName}'s correction.`);
      }
      reload();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not approve.');
    }
  };
  const reject = async (request) => {
    const note = await promptDialog({
      title: `Send ${request.studentName}'s correction back?`,
      label: 'Note for the student',
      placeholder: 'e.g. The end date is before the start date on your offer letter',
      confirmLabel: 'Send back',
      minLength: 3,
    });
    if (!note) return;
    try {
      await rejectChangeRequest(request._id, note);
      toast.success('Sent back with your note.');
      reload();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not reject.');
    }
  };

  return (
    <ReviewQueue
      title="Corrections"
      subtitle="Students' corrections to their internship details. Approving changes their record."
      count={data ? data.length : null}
      empty="Corrections students send appear here."
    >
      <LoadGate loading={loading} error={error} onRetry={reload}>
        {data && (
          <div className="flex flex-col gap-3">
            {data.map((request) => (
              <ReviewCard
                key={request._id}
                name={request.studentName}
                uid={request.uid}
                meta={`asked ${localDay(request.submittedAt)}`}
                actions={(
                  <>
                    <button type="button" className="btn-secondary" onClick={() => reject(request)}>Send back</button>
                    <button type="button" className="btn-primary" onClick={() => approve(request)}>Approve</button>
                  </>
                )}
              >
                <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                  {Object.entries(request.fields).map(([field, v]) => (
                    <React.Fragment key={field}>
                      <dt className="text-muted">{LABELS[field]}</dt>
                      <dd className="m-0">
                        <span className="text-muted line-through decoration-slate-300">{show(field, v.from)}</span>
                        {' → '}
                        <b>{show(field, v.to)}</b>
                      </dd>
                    </React.Fragment>
                  ))}
                </dl>
              </ReviewCard>
            ))}
          </div>
        )}
      </LoadGate>
    </ReviewQueue>
  );
};

export default ChangeRequests;
