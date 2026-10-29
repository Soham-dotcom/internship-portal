import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { resetPassword } from '../api/axios';

const MIN_LENGTH = 12;

/**
 * The page the reset email links to. The token is read once and then removed from
 * the address bar, so it doesn't linger in browser history (docs/API_ROLES.md).
 * This page loads nothing from other sites.
 */
const ResetPassword = () => {
  const navigate = useNavigate();
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') || '');
  const [form, setForm] = useState({ next: '', confirm: '' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  const problem = (form.next && form.next.length < MIN_LENGTH && `Use at least ${MIN_LENGTH} characters.`)
    || (form.confirm && form.next !== form.confirm && 'The two passwords do not match.') || '';

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await resetPassword(token, form.next);
      navigate('/login?reason=password-changed', { replace: true });
    } catch (err) {
      setError(err.response?.data?.message || 'Could not reset the password.');
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-surface-page flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white rounded-xl shadow-lg border border-slate-200 p-6">
        <h1 className="text-xl font-semibold text-slate-800">Choose a new password</h1>
        {!token ? (
          <div className="alert-error mt-4">This link is incomplete. <Link to="/forgot-password" className="underline">Request a new one</Link>.</div>
        ) : (
          <form className="mt-4 space-y-3" onSubmit={submit}>
            <label htmlFor="reset-new" className="form-label">New password</label>
            <input id="reset-new" type="password" className="form-input" autoComplete="new-password"
              value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })} />
            <label htmlFor="reset-confirm" className="form-label">Repeat it</label>
            <input id="reset-confirm" type="password" className="form-input" autoComplete="new-password"
              value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} />
            {(problem || error) && <div className="alert-error" role="alert">{problem || error}</div>}
            <button type="submit" className="btn-primary w-full" disabled={!form.next || !form.confirm || Boolean(problem) || saving}>
              {saving ? 'Saving…' : 'Set new password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};

export default ResetPassword;
