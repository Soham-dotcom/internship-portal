import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { forgotPassword } from '../api/axios';

/** Asks for a reset link. The server answers the same for every username. */
const ForgotPassword = () => {
  const [username, setUsername] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setSending(true);
    setError('');
    try {
      const res = await forgotPassword(username);
      setMessage(res.data.message);
    } catch (err) {
      setError(err.response?.data?.message || 'Could not send the request. Please try again.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-screen bg-surface-page flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white rounded-xl shadow-lg border border-slate-200 p-6">
        <h1 className="text-xl font-semibold text-slate-800">Forgot your password?</h1>
        {message ? (
          <div className="alert-success mt-4" role="status">{message}</div>
        ) : (
          <form className="mt-4 space-y-3" onSubmit={submit}>
            <label htmlFor="forgot-username" className="form-label">Username (students: your UID; evaluators: your email)</label>
            <input id="forgot-username" className="form-input" value={username} autoComplete="username"
              onChange={(e) => setUsername(e.target.value)} required />
            {error && <div className="alert-error" role="alert">{error}</div>}
            <button type="submit" className="btn-primary w-full" disabled={!username || sending}>
              {sending ? 'Sending…' : 'Email me a reset link'}
            </button>
          </form>
        )}
        <p className="mt-4 text-sm"><Link to="/login" className="text-blue-700 underline">Back to sign in</Link></p>
      </div>
    </div>
  );
};

export default ForgotPassword;
