import React from 'react';
import { getChangeRequests, approveChangeRequest, rejectChangeRequest } from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { promptDialog, toast } from '../../ui/feedback';
import { localDay } from '../../utils/dates';

// Office test page for students' corrections (ROLE_ACCESS_PLAN T7/T16).

const LABELS = {
  startDate: 'Start date', endDate: 'End date', internshipTitle: 'Internship title', companyLocation: 'Company location',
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
    <div className="page-container">
      <div className="page-header">
        <h1 className="page-title">Students' corrections</h1>
        <p className="page-subtitle">Approve or send back corrections students made to their internship details.</p>
      </div>
      <LoadGate loading={loading} error={error} onRetry={reload}>
        {data && (data.length === 0 ? <div className="alert-success">Nothing waiting.</div> : (
          <div className="section-card overflow-x-auto">
            <table className="data-table">
              <thead><tr><th>Student</th><th>Requested change</th><th>Asked on</th><th /></tr></thead>
              <tbody>
                {data.map((request) => (
                  <tr key={request._id}>
                    <td>{request.studentName}<div className="text-xs text-gray-500">{request.uid}</div></td>
                    <td className="text-sm">
                      {Object.entries(request.fields).map(([field, v]) => (
                        <div key={field}>{LABELS[field]}: {show(field, v.from)} → <strong>{show(field, v.to)}</strong></div>
                      ))}
                    </td>
                    <td className="text-sm">{localDay(request.submittedAt)}</td>
                    <td className="whitespace-nowrap">
                      <button type="button" className="btn-primary mr-2" onClick={() => approve(request)}>Approve</button>
                      <button type="button" className="btn-secondary" onClick={() => reject(request)}>Send back</button>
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

export default ChangeRequests;
