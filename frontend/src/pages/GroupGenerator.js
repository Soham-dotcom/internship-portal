import React, { useState, useEffect, useCallback } from 'react';
import * as XLSX from 'xlsx';
import { generateGroups, listGroups, unassignStudents } from '../api/groups';
import { confirmDialog } from '../ui/feedback';
import { recordExport } from '../api/axios';

const branches = ['COMPS', 'EXTC', 'CSE', 'MCA', 'AIML', 'IT', 'MECH', 'ETRX'];

const GroupGenerator = () => {
  const [filters, setFilters] = useState({ branch: '', company: '', year: '' });
  const [groupSettings, setGroupSettings] = useState({
    groupSize: 5,
    numGroups: '',
    randomize: true,
    assignToGroups: false,
  });
  const [groups, setGroups] = useState([]);
  const [totalStudents, setTotalStudents] = useState(0);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [existingGroups, setExistingGroups] = useState([]);

  const handleFilterChange = (e) => setFilters({ ...filters, [e.target.name]: e.target.value });

  const handleSettingChange = (e) => {
    const { name, type, checked, value } = e.target;
    setGroupSettings({ ...groupSettings, [name]: type === 'checkbox' ? checked : value });
  };

  const handleGenerateGroups = async () => {
    setLoading(true);
    setMessage({ type: '', text: '' });
    try {
      const payload = {
        filters: {
          ...(filters.branch && { branch: filters.branch }),
          ...(filters.company && { company: filters.company }),
          ...(filters.year && { year: filters.year }),
        },
        groupSize: parseInt(groupSettings.groupSize) || 5,
        numGroups: groupSettings.numGroups ? parseInt(groupSettings.numGroups) : null,
        randomize: groupSettings.randomize,
        assignToGroups: groupSettings.assignToGroups,
      };
      const response = await generateGroups(payload);
      if (response.data.success) {
        setGroups(response.data.data.groups);
        setTotalStudents(response.data.data.totalStudents);
        const saved = response.data.data.assigned;
        setMessage({
          type: 'success',
          text: `Generated ${response.data.data.totalGroups} groups with ${response.data.data.totalStudents} students. ${saved ? 'Groups saved to database.' : 'Preview only — not saved.'}`,
        });
        if (saved) fetchExistingGroups();
      }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error generating groups. Only unassigned students can be added.' });
    } finally {
      setLoading(false);
    }
  };

  const fetchExistingGroups = useCallback(async () => {
    try {
      const response = await listGroups();
      if (response.data.success) setExistingGroups(response.data.data);
    } catch (error) {
      console.error('Error fetching existing groups:', error);
    }
  }, []);

  const handleUnassignGroup = async (groupId) => {
    const group = existingGroups.find(g => g._id === groupId);
    if (!group) return;
    if (!await confirmDialog({
      title: `Break up ${group.groupName}?`,
      message: `All ${group.studentCount} students go back to the unassigned pool and the empty group is removed. Their marks are not affected.`,
      confirmLabel: 'Break up',
      danger: true,
    })) return;
    try {
      const uids = group.students.map(s => s.uid);
      const response = await unassignStudents(uids);
      if (response.data.success) { setMessage({ type: 'success', text: response.data.message }); fetchExistingGroups(); }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error unassigning students' });
    }
  };

  useEffect(() => { fetchExistingGroups(); }, [fetchExistingGroups]);

  const handleExportGroups = async () => {
    try {
      if (!groups || groups.length === 0) { setMessage({ type: 'error', text: 'No groups to export. Please generate groups first.' }); return; }
      const wb = XLSX.utils.book_new();
      groups.forEach((group) => {
        const exportData = group.students.map((student, idx) => ({
          'S.No': idx + 1, 'Student Name': student.name, 'UID': student.uid,
          'Email': student.email, 'Branch': student.branch, 'Company': student.company,
          'External Evaluator': student.externalMentorName || '', 'Placement Type': student.internshipType,
          'Start Date': student.startDate ? new Date(student.startDate).toISOString().split('T')[0] : '',
          'End Date': student.endDate ? new Date(student.endDate).toISOString().split('T')[0] : ''
        }));
        const ws = XLSX.utils.json_to_sheet(exportData);
        ws['!cols'] = [{ wch: 6 }, { wch: 20 }, { wch: 12 }, { wch: 20 }, { wch: 10 }, { wch: 18 }, { wch: 18 }, { wch: 15 }, { wch: 12 }, { wch: 12 }];
        XLSX.utils.book_append_sheet(wb, ws, (group.groupName || `Group ${groups.indexOf(group) + 1}`).substring(0, 31));
      });
      XLSX.writeFile(wb, `student_groups_${new Date().toISOString().split('T')[0]}.xlsx`);
      recordExport('generated-groups', groups.reduce((n, g) => n + (g.students?.length || 0), 0));
      setMessage({ type: 'success', text: `Exported ${groups.length} group(s) successfully.` });
    } catch (error) {
      setMessage({ type: 'error', text: `Export failed: ${error.message}` });
    }
  };

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  return (
    <div className="page-container">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title m-0">Make groups</h1>
          <p className="page-subtitle">Put students who are not in a group yet into evaluation groups.</p>
        </div>
        {groups.length > 0 && (
          <button type="button" onClick={handleExportGroups} className="btn-secondary">Export these groups</button>
        )}
      </header>

      {message.text && (
        <div className={`alert-${message.type === 'success' ? 'success' : message.type === 'warning' ? 'warning' : 'error'}`} role="status">
          <div className="whitespace-pre-wrap">{message.text}</div>
        </div>
      )}

      <section aria-labelledby="make-title" className="section-card px-6 py-5 flex flex-col gap-5">
        <h2 id="make-title" className="section-title m-0">New groups</h2>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <fieldset className="flex flex-col gap-3">
            <legend className="text-xs font-bold text-muted uppercase tracking-[0.08em] mb-1">Which students</legend>
            <label>
              <span className="form-label">Branch</span>
              <select name="branch" value={filters.branch} onChange={handleFilterChange} className="form-select">
                <option value="">All branches</option>
                {branches.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
            </label>
            <label>
              <span className="form-label">Company</span>
              <input type="text" name="company" value={filters.company} onChange={handleFilterChange} placeholder="Any company" className="form-input" />
            </label>
            <label>
              <span className="form-label">UID starts with</span>
              <input type="text" name="year" value={filters.year} onChange={handleFilterChange} placeholder="e.g. 2022" className="form-input" />
            </label>
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="text-xs font-bold text-muted uppercase tracking-[0.08em] mb-1">How to group them</legend>
            <div className="grid grid-cols-2 gap-3">
              <label>
                <span className="form-label">Students per group</span>
                <input type="number" name="groupSize" value={groupSettings.groupSize} onChange={handleSettingChange} min="1" className="form-input" />
              </label>
              <label>
                <span className="form-label">Or number of groups</span>
                <input type="number" name="numGroups" value={groupSettings.numGroups} onChange={handleSettingChange} min="1" placeholder="Optional" className="form-input" />
              </label>
            </div>
            <p className="m-0 text-xs text-muted">If you enter a number of groups, it is used instead of students per group.</p>
            <label className="flex items-center gap-2 cursor-pointer text-sm">
              <input type="checkbox" name="randomize" checked={groupSettings.randomize} onChange={handleSettingChange} className="w-4 h-4 accent-accent-600" />
              Shuffle students before grouping
            </label>
            <label className="flex items-center gap-2 cursor-pointer text-sm">
              <input type="checkbox" name="assignToGroups" checked={groupSettings.assignToGroups} onChange={handleSettingChange} className="w-4 h-4 accent-accent-600" />
              Save the groups (leave unticked to just preview)
            </label>
          </fieldset>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-line">
          <span className="text-[13px] text-muted pt-3">Students already in a group are never included.</span>
          <button type="button" onClick={handleGenerateGroups} disabled={loading} className="btn-primary mt-3">
            {loading ? 'Working…' : groupSettings.assignToGroups ? 'Make and save groups' : 'Preview groups'}
          </button>
        </div>
      </section>

      {groups.length > 0 && (
        <section aria-labelledby="preview-title" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline gap-3">
            <h2 id="preview-title" className="section-title m-0">{groupSettings.assignToGroups ? 'Groups made' : 'Preview'}</h2>
            <span className="text-[13px] text-muted">{plural(groups.length, 'group')} · {plural(totalStudents, 'student')}</span>
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
            {groups.map((group) => (
              <GroupCard key={group.groupNumber} title={group.groupName || `Group ${group.groupNumber}`} students={group.students} />
            ))}
          </div>
        </section>
      )}

      {existingGroups.length > 0 && (
        <section aria-labelledby="existing-title" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline gap-3">
            <h2 id="existing-title" className="section-title m-0">Saved groups</h2>
            <span className="text-[13px] text-muted">{plural(existingGroups.length, 'group')}</span>
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
            {existingGroups.map((group) => (
              <GroupCard
                key={group._id}
                title={group.groupName}
                students={group.students}
                action={(
                  <button type="button" onClick={() => handleUnassignGroup(group._id)}
                    className="text-[13px] font-semibold text-red-700 hover:underline"
                  >
                    Break up
                  </button>
                )}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
};

// One group as a card: name, size, and its students with branch and company.
const GroupCard = ({ title, students, action }) => (
  <article className="bg-white border border-line rounded-card flex flex-col">
    <div className="px-4 py-3 border-b border-line flex items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <h3 className="m-0 text-[15px] font-bold text-ink">{title}</h3>
        <span className="badge-blue">{students.length}</span>
      </div>
      {action}
    </div>
    <ul className="m-0 p-0 list-none">
      {students.map((s) => (
        <li key={s.uid} className="px-4 py-2 border-t border-slate-100 first:border-t-0 flex items-center justify-between gap-3">
          <div className="flex flex-col min-w-0">
            <span className="text-sm font-semibold truncate">{s.name}</span>
            <span className="text-xs text-muted truncate">{s.uid}{s.company ? ` · ${s.company}` : ''}</span>
          </div>
          {s.branch && <span className="text-[11px] font-bold text-slate-600 bg-slate-100 rounded px-1.5 py-0.5 shrink-0">{s.branch}</span>}
        </li>
      ))}
    </ul>
  </article>
);

export default GroupGenerator;
