import React, { useCallback, useEffect, useState } from 'react';
import {
  getAuthConfig, listUsers, createUser, updateUser, resetUserPassword, provisionAccounts,
} from '../api/axios';
import { getAuthUser } from '../auth/session';
import { confirmDialog, promptDialog, toast } from '../ui/feedback';
import { TableSkeleton } from '../components/States';
import { saveText } from '../utils/download';

const EMPTY_FORM = { username: '', password: '', role: 'staff', allowedYears: [] };
const errorText = (err, fallback) => err.response?.data?.message || fallback;
const yearsLabel = (years) => (years && years.length ? years.join(', ') : 'All years');

/** Admin form for adding an account. */
const CreateUserForm = ({ years, onCreated }) => {
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const toggleYear = (year) => setForm({
    ...form,
    allowedYears: form.allowedYears.includes(year)
      ? form.allowedYears.filter((y) => y !== year)
      : [...form.allowedYears, year],
  });

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const response = await createUser(form);
      toast.success(response.data.message);
      setForm(EMPTY_FORM);
      onCreated();
    } catch (err) {
      toast.error(errorText(err, 'Could not create the account.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="section-card" onSubmit={submit}>
      <div className="section-card-header">
        <h2 className="section-title m-0">Add an office account</h2>
        <p className="m-0 mt-1 text-[13px] text-muted">Give each person their own login, so the audit log can tell who did what.</p>
      </div>
      <div className="section-card-body grid gap-4 sm:grid-cols-2 lg:grid-cols-4 items-end">
        <div>
          <label htmlFor="new-username" className="form-label">Username</label>
          <input id="new-username" className="form-input" value={form.username} autoComplete="off" required
            onChange={(e) => setForm({ ...form, username: e.target.value })} />
        </div>
        <div>
          <label htmlFor="new-user-password" className="form-label">Initial password</label>
          <input id="new-user-password" type="password" className="form-input" value={form.password} autoComplete="new-password" required
            aria-describedby="new-user-password-hint"
            onChange={(e) => setForm({ ...form, password: e.target.value })} />
          <p id="new-user-password-hint" className="mt-1 text-xs text-muted">At least 12 characters. Ask them to change it after signing in.</p>
        </div>
        <div>
          <label htmlFor="new-user-role" className="form-label">Role</label>
          <select id="new-user-role" className="form-select" value={form.role}
            onChange={(e) => setForm({ ...form, role: e.target.value })}>
            <option value="staff">Staff</option>
            <option value="admin">Administrator</option>
          </select>
        </div>
        <fieldset>
          <legend className="form-label">Academic years</legend>
          <div className="flex flex-wrap gap-3 text-sm">
            {years.map((year) => (
              <label key={year} className="flex items-center gap-1">
                <input type="checkbox" checked={form.allowedYears.includes(year)} onChange={() => toggleYear(year)} />
                {year}
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-muted">None ticked = all years.</p>
        </fieldset>
        <div>
          <button type="submit" className="btn-primary" disabled={saving || !form.username || !form.password}>
            {saving ? 'Creating...' : 'Create account'}
          </button>
        </div>
      </div>
    </form>
  );
};

const ROLE_FILTERS = [
  ['office', 'Office staff'], ['student', 'Students'], ['internal_examiner', 'Internal examiners'],
  ['external_evaluator', 'Industry evaluators'], ['all', 'Everyone'],
];
const ROLE_NAMES = Object.fromEntries(ROLE_FILTERS);

/**
 * Bulk accounts for students and evaluators (ROLE_ACCESS_PLAN T3/T16). The
 * temporary passwords come back once: the CSV is downloaded immediately and
 * never shown again.
 */
const ProvisionPanel = ({ onDone }) => {
  const [reissue, setReissue] = useState(false);
  const [busy, setBusy] = useState('');
  const [summary, setSummary] = useState(null);

  const provision = async (kind, label) => {
    const ok = await confirmDialog({
      title: `Create accounts for ${label}?`,
      message: reissue
        ? 'People who have never signed in get NEW temporary passwords; their old ones stop working.'
        : 'Everyone in this year without an account gets one. A file of temporary passwords downloads once: keep it safe.',
      confirmLabel: 'Create accounts',
    });
    if (!ok) return;
    setBusy(kind);
    try {
      const { data } = (await provisionAccounts(kind, reissue)).data;
      if (data.created || data.reissued) saveText(data.credentialsCsv, `temporary-passwords-${kind}.csv`);
      setSummary({ label, ...data });
      onDone();
    } catch (err) {
      toast.error(errorText(err, 'Could not create the accounts.'));
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="section-card">
      <div className="section-card-header">
        <h2 className="section-title m-0">Accounts for students and examiners</h2>
        <p className="m-0 mt-1 text-[13px] text-muted">For the selected academic year. Everyone must change the temporary password at first sign-in.</p>
      </div>
      <div className="section-card-body space-y-3">
        <div className="flex flex-wrap gap-2">
          {[['students', 'students'], ['internal', 'internal examiners'], ['external', 'industry evaluators']].map(([kind, label]) => (
            <button key={kind} type="button" className="btn-secondary" disabled={Boolean(busy)} onClick={() => provision(kind, label)}>
              {busy === kind ? 'Working…' : `Create accounts: ${label}`}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={reissue} onChange={(e) => setReissue(e.target.checked)} />
          Lost the passwords file? Re-issue passwords for accounts never used
        </label>
        {summary && (
          <div className="alert-info text-sm" role="status">
            {summary.label}: {summary.created} created, {summary.reissued} re-issued, {summary.alreadyHad} already had an account.
            {summary.problems.length > 0 && (
              <ul className="list-disc ml-5 mt-1">{summary.problems.map((p) => <li key={`${p.name}-${p.reason}`}>{p.name || p.username}: {p.reason}</li>)}</ul>
            )}
            {summary.warnings.length > 0 && <p className="mt-1">{summary.warnings.length} account(s) have no email, so "forgot password" can't reach them.</p>}
          </div>
        )}
      </div>
    </div>
  );
};

/** Admin-only: everyone who can sign in, and what they can do. */
const Users = () => {
  const me = getAuthUser();
  const [users, setUsers] = useState(null);
  const [years, setYears] = useState([]);
  const [error, setError] = useState('');
  const [canRetry, setCanRetry] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [roleFilter, setRoleFilter] = useState('office');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const response = await listUsers({ role: roleFilter, search: search || undefined, page });
      setUsers(response.data.data);
      setMeta(response.data.meta || null);
    } catch (err) {
      setError(errorText(err, 'Could not load the accounts.'));
      // Retrying cannot fix a permission problem.
      setCanRetry(err.response?.status !== 403);
    }
  }, [roleFilter, search, page]);

  useEffect(() => {
    load();
    getAuthConfig().then((r) => setYears(r.data?.data?.years || [])).catch(() => setYears([]));
  }, [load]);

  const run = async (user, action) => {
    setBusyId(user._id);
    try {
      const response = await action();
      toast.success(response.data.message);
      await load();
    } catch (err) {
      toast.error(errorText(err, 'Nothing was changed.'));
    } finally {
      setBusyId(null);
    }
  };

  const changeRole = async (user, role) => {
    const ok = await confirmDialog({
      title: `Make ${user.username} ${role === 'admin' ? 'an administrator' : 'staff'}?`,
      message: role === 'admin'
        ? 'Administrators can bulk-delete, change evaluation weights, lock years and manage accounts.'
        : 'They will lose administrator powers immediately.',
      confirmLabel: 'Change role',
    });
    if (ok) run(user, () => updateUser(user._id, { role }));
  };

  const toggleStatus = async (user) => {
    const disabling = user.status === 'active';
    const ok = await confirmDialog({
      title: `${disabling ? 'Disable' : 'Re-enable'} ${user.username}?`,
      message: disabling ? 'They are signed out immediately and cannot sign in until re-enabled.' : 'They will be able to sign in again.',
      confirmLabel: disabling ? 'Disable account' : 'Re-enable',
      danger: disabling,
    });
    if (ok) run(user, () => updateUser(user._id, { status: disabling ? 'disabled' : 'active' }));
  };

  const resetPassword = async (user) => {
    const password = await promptDialog({
      title: `Reset ${user.username}'s password?`,
      message: 'They will be signed out everywhere. Tell them the new password privately and ask them to change it.',
      label: 'New password (at least 12 characters)',
      minLength: 12,
      confirmLabel: 'Reset password',
    });
    if (password) run(user, () => resetUserPassword(user._id, password));
  };

  const [panel, setPanel] = useState('');
  const togglePanel = (name) => setPanel(panel === name ? '' : name);

  return (
    <div className="page-container">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title m-0">Users</h1>
          <p className="page-subtitle">Who can sign in, their role, and which academic years they can open.</p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <button type="button" className={panel === 'provision' ? 'btn-primary' : 'btn-secondary'} aria-expanded={panel === 'provision'}
            onClick={() => togglePanel('provision')}
          >
            Student &amp; examiner accounts
          </button>
          <button type="button" className={panel === 'create' ? 'btn-primary' : 'btn-secondary'} aria-expanded={panel === 'create'}
            onClick={() => togglePanel('create')}
          >
            Add an office account
          </button>
        </div>
      </header>

      {panel === 'create' && <CreateUserForm years={years} onCreated={() => { load(); setPanel(''); }} />}
      {panel === 'provision' && <ProvisionPanel onDone={load} />}

      <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
        {ROLE_FILTERS.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={roleFilter === value} onClick={() => { setRoleFilter(value); setPage(1); }}
            className={`h-9 px-3.5 rounded-full text-[13px] font-semibold border
              ${roleFilter === value ? 'bg-navy text-white border-navy' : 'bg-white text-slate-700 border-slate-300 hover:border-accent-600'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="alert-error flex items-center justify-between gap-3" role="alert">
          <span>{error}</span>
          {canRetry && <button type="button" className="btn-secondary" onClick={load}>Try again</button>}
        </div>
      )}

      <section className="section-card overflow-hidden">
        <div className="px-5 py-4 border-b border-line flex flex-wrap items-center gap-3">
          <label className="flex-[1_1_260px]">
            <span className="sr-only">Search username or name</span>
            <input type="search" className="form-input" placeholder="Search username or name" value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </label>
          {meta && <span className="text-[13px] text-muted">{meta.total} account{meta.total === 1 ? '' : 's'}</span>}
        </div>
        <div className="overflow-x-auto">
          <table className="data-table min-w-[820px]">
            <thead>
              <tr><th>Account</th><th>Role</th><th>Status</th><th>Years</th><th>Last sign-in</th><th><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody>
              {!users && !error && <TableSkeleton rows={3} columns={6} />}
              {users && users.length === 0 && (
                <tr><td colSpan={6} className="py-10 text-center text-muted">No accounts match.</td></tr>
              )}
              {users && users.map((user) => {
                const isMe = user.username === me;
                return (
                  <tr key={user._id}>
                    <td>
                      <div className="flex items-center gap-3">
                        <span className="w-8 h-8 rounded-full bg-accent-100 text-blue-800 text-xs font-bold flex items-center justify-center shrink-0" aria-hidden="true">
                          {String(user.name || user.username).slice(0, 2).toUpperCase()}
                        </span>
                        <div className="flex flex-col min-w-0">
                          <span className="font-semibold truncate">{user.username}{isMe && <span className="text-xs font-normal text-muted"> (you)</span>}</span>
                          {user.name && <span className="text-xs text-muted truncate">{user.name}</span>}
                        </div>
                      </div>
                    </td>
                    <td>
                      {['admin', 'staff'].includes(user.role) ? (
                        <>
                          <label className="sr-only" htmlFor={`role-${user._id}`}>Role for {user.username}</label>
                          <select id={`role-${user._id}`} className="form-select h-9 w-40" value={user.role}
                            disabled={isMe || busyId === user._id}
                            onChange={(e) => changeRole(user, e.target.value)}
                          >
                            <option value="staff">Staff</option>
                            <option value="admin">Administrator</option>
                          </select>
                        </>
                      ) : (
                        <span>{ROLE_NAMES[user.role] || user.role}</span>
                      )}
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        <span className={user.status === 'active' ? 'badge-green' : 'badge-red'}>
                          {user.status === 'active' ? 'Active' : 'Disabled'}
                        </span>
                        {user.locked && <span className="badge-red">Locked out</span>}
                      </div>
                    </td>
                    <td>{yearsLabel(user.allowedYears)}</td>
                    <td className="whitespace-nowrap">{user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString() : <span className="text-muted">Never</span>}</td>
                    <td className="whitespace-nowrap text-right">
                      <div className="flex justify-end gap-3 text-[13px] font-semibold">
                        <button type="button" className="text-accent-700 hover:underline disabled:opacity-50" disabled={busyId === user._id} onClick={() => resetPassword(user)}>
                          Reset password
                        </button>
                        {!isMe && (
                          <button type="button" className={`hover:underline disabled:opacity-50 ${user.status === 'active' ? 'text-red-700' : 'text-accent-700'}`}
                            disabled={busyId === user._id} onClick={() => toggleStatus(user)}
                          >
                            {user.status === 'active' ? 'Disable' : 'Re-enable'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {meta && meta.pages > 1 && (
          <nav className="px-5 py-3 border-t border-line flex items-center justify-between gap-3" aria-label="Pages">
            <span className="text-[13px] text-muted">Page {meta.page} of {meta.pages}</span>
            <div className="flex gap-2">
              <button type="button" className="btn-secondary h-9" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <button type="button" className="btn-secondary h-9" disabled={page >= meta.pages} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          </nav>
        )}
      </section>
    </div>
  );
};

export default Users;
