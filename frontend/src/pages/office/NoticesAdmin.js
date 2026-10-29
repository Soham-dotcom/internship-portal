import React, { useState } from 'react';
import { getNotices, createNotice, archiveNotice } from '../../api/axios';
import useApiData from '../../hooks/useApiData';
import LoadGate from '../../components/LoadGate';
import { confirmDialog, toast } from '../../ui/feedback';

// Office test page for notices (roadmap 6.6 / ROLE_ACCESS_PLAN T16e).

const BRANCHES = ['COMPS', 'EXTC', 'CSE', 'MCA', 'AIML', 'IT', 'MECH', 'ETRX', 'CSE - AIML', 'CSE - DS'];
const AUDIENCE_TEXT = { all: 'Everyone', students: 'Students', evaluators: 'Evaluators' };
const EMPTY = { title: '', body: '', audience: 'students', branch: '' };

const NoticesAdmin = () => {
  const { data, loading, error, reload } = useApiData(getNotices);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);

  const post = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await createNotice({ ...form, branch: form.audience === 'students' && form.branch ? form.branch : null });
      toast.success('Notice posted.');
      setForm(EMPTY);
      reload();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not post the notice.');
    } finally {
      setSaving(false);
    }
  };
  const archive = async (notice) => {
    if (!(await confirmDialog({ title: `Hide "${notice.title}"?`, message: 'Nobody will see it any more.', confirmLabel: 'Hide notice' }))) return;
    try {
      await archiveNotice(notice._id);
      reload();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not hide it.');
    }
  };

  return (
    <div className="page-container">
      <div className="page-header"><h1 className="page-title">Notices</h1></div>
      <form className="section-card" onSubmit={post}>
        <div className="section-card-body space-y-3">
          <label htmlFor="notice-title" className="form-label">Title</label>
          <input id="notice-title" className="form-input" maxLength={120} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <label htmlFor="notice-body" className="form-label">Message</label>
          <textarea id="notice-body" className="form-input" rows={4} maxLength={2000} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
          <div className="flex flex-wrap gap-3">
            <div>
              <label htmlFor="notice-audience" className="form-label">For</label>
              <select id="notice-audience" className="form-select" value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}>
                <option value="students">Students</option><option value="evaluators">Evaluators</option><option value="all">Everyone</option>
              </select>
            </div>
            {form.audience === 'students' && (
              <div>
                <label htmlFor="notice-branch" className="form-label">Branch</label>
                <select id="notice-branch" className="form-select" value={form.branch} onChange={(e) => setForm({ ...form, branch: e.target.value })}>
                  <option value="">All branches</option>
                  {BRANCHES.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </div>
            )}
          </div>
          <button type="submit" className="btn-primary" disabled={!form.title || !form.body || saving}>Post notice</button>
        </div>
      </form>
      <LoadGate loading={loading} error={error} onRetry={reload}>
        {data && (
          <div className="section-card">
            <ul className="section-card-body space-y-3">
              {data.map((notice) => (
                <li key={notice._id} className={notice.archivedAt ? 'opacity-50' : ''}>
                  <p className="text-sm font-semibold">{notice.title} <span className="badge-gray">{AUDIENCE_TEXT[notice.audience]}{notice.branch && `: ${notice.branch}`}</span>
                    {notice.archivedAt && <span className="badge-gray ml-1">Hidden</span>}</p>
                  <p className="text-sm whitespace-pre-line">{notice.body}</p>
                  {!notice.archivedAt && <button type="button" className="btn-secondary mt-1" onClick={() => archive(notice)}>Hide</button>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </LoadGate>
    </div>
  );
};

export default NoticesAdmin;
