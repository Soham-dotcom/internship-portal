import React, { useEffect, useState, useCallback } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { getAuthConfig, login } from '../api/axios';
import {
  homePathFor, isOfficeRole, safeNextPath, setAuthSession,
} from '../auth/session';

// Why the user landed on the login page, from ?reason=...
const REASON_MESSAGES = {
  expired: 'Your session has ended. Sign in again to continue where you left off.',
  'signed-out': 'You have been signed out.',
  'password-changed': 'Your password was changed. Sign in with your new password.',
};

const Login = () => {
  const [years, setYears] = useState([]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [year, setYear] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const navigate = useNavigate();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const notice = REASON_MESSAGES[params.get('reason')] || '';
  // Return to the page (and its filters) the user was on: ?next= after a session
  // ends, or router state when they opened a protected page while signed out.
  const from = location.state?.from;
  const fromPath = safeNextPath(params.get('next') || (from ? `${from.pathname}${from.search || ''}` : '/'));

  const loadAuthConfig = useCallback(() => {
    let active = true;

    getAuthConfig()
      .then((res) => {
        if (!active) return;
        const list = res.data?.data?.years || [];
        // The year stays "" (automatic): the server opens the most recent year the
        // account may use. Defaulting to the first listed year refused students who
        // only have the latest one.
        setYears(list);
      })
      .catch((err) => {
        if (!active) return;
        setError(err.response?.data?.message || 'Failed to load login settings');
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => loadAuthConfig(), [loadAuthConfig]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');
    setLoading(true);

    try {
      const response = await login({ username, password, ...(year ? { year } : {}) });
      const data = response.data?.data || {};
      const {
        expiresAt, username: usernameValue, year: yearValue, role, allowedYears, mustChangePassword,
      } = data;

      // The token itself arrives as an httpOnly cookie, never in this response.
      if (!expiresAt || !usernameValue || !yearValue) {
        throw new Error('Invalid login response');
      }

      setAuthSession({
        expiresAt, year: yearValue, username: usernameValue, role, allowedYears, mustChangePassword,
      });
      if (mustChangePassword) {
        navigate('/account?first=1', { replace: true });
      } else if (isOfficeRole(role) || fromPath.startsWith('/me')) {
        navigate(fromPath, { replace: true });
      } else {
        // Students and evaluators never land on office pages.
        navigate(homePathFor(role), { replace: true });
      }
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-surface-page flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white rounded-xl shadow-lg border border-slate-200 p-6">
        <h1 className="text-xl font-semibold text-slate-800">SPIT Internship Portal</h1>
        <p className="text-sm text-slate-500 mt-1">Sign in to continue</p>

        {notice && !error && (
          <div className="mt-4 rounded-md bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800" role="status">
            {notice}
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-md bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700" role="alert">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="login-username" className="block text-sm font-medium text-slate-700">Username</label>
            <input
              id="login-username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              autoComplete="username"
              required
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block text-sm font-medium text-slate-700">Password</label>
            <input
              id="login-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              autoComplete="current-password"
              required
            />
          </div>

          <div>
            <label htmlFor="login-year" className="block text-sm font-medium text-slate-700">Academic Year</label>
            <select
              id="login-year"
              value={year}
              onChange={(e) => setYear(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">Most recent (automatic)</option>
              {years.map((item) => (
                <option key={item} value={item}>{item}</option>
              ))}
            </select>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-md bg-blue-600 text-white py-2 text-sm font-medium hover:bg-blue-700 disabled:opacity-60"
          >
            {loading ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
        <p className="mt-4 text-sm text-center">
          <Link to="/forgot-password" className="text-blue-700 underline">Forgot your password?</Link>
        </p>
      </div>
    </div>
  );
};

export default Login;
