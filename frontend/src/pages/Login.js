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

// The tabs only change the hints: the server decides the role from the account.
const ROLE_TABS = [
  {
    key: 'office', label: 'Office', userLabel: 'Username', hint: 'e.g. office-admin',
    help: 'Office staff: choose the academic year to work in, or leave it on the latest year.',
  },
  {
    key: 'student', label: 'Student', userLabel: 'UID', hint: 'e.g. 2022300001',
    help: 'First time here? Sign in with the temporary password from the office, then choose your own.',
  },
  {
    key: 'examiner', label: 'Examiner', userLabel: 'Email address', hint: 'name@company.com',
    help: 'Faculty examiners and industry evaluators: sign in with the email address the office has on file. First time here? Use the temporary password from the office, then choose your own.',
  },
];

const HIGHLIGHTS = [
  'Students track weekly reports, documents and results',
  'Examiners mark only their own groups',
  'The office sees the whole cycle at a glance',
];

const Login = () => {
  const [roleTab, setRoleTab] = useState('office');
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

  const tab = ROLE_TABS.find((item) => item.key === roleTab);

  return (
    <div className="min-h-screen flex flex-wrap bg-navy">
      <section className="flex-[1_1_520px] flex flex-col justify-between gap-12 px-8 sm:px-16 py-12 text-white">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-xl bg-white text-navy flex items-center justify-center font-extrabold text-[15px]">SPIT</div>
          <div className="flex flex-col">
            <span className="text-xs tracking-[0.08em] uppercase text-navy-200">Bhartiya Vidya Bhavan&apos;s</span>
            <span className="text-[17px] font-bold">Sardar Patel Institute of Technology</span>
          </div>
        </div>

        <div className="flex flex-col gap-5 max-w-xl">
          <span className="text-[13px] font-bold tracking-[0.12em] uppercase text-[#8FB2FF]">Training &amp; Placement Office</span>
          <h1 className="m-0 text-4xl sm:text-[44px] leading-tight font-extrabold text-white">
            One place for every internship, from offer letter to final score.
          </h1>
          <ul className="m-0 p-0 list-none flex flex-col gap-3">
            {HIGHLIGHTS.map((line) => (
              <li key={line} className="flex items-center gap-3 text-[15px] text-navy-200">
                <svg className="w-5 h-5 text-[#8FB2FF] shrink-0" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
                {line}
              </li>
            ))}
          </ul>
        </div>

        <p className="m-0 text-sm text-navy-300">Internship Evaluation Portal</p>
      </section>

      <section className="flex-[1_1_460px] flex items-center justify-center px-6 py-12 bg-page">
        <div className="w-full max-w-[440px] flex flex-col gap-6">
          <div className="flex flex-col gap-1.5">
            <h2 className="m-0 text-[28px] font-extrabold text-navy">Sign in</h2>
            <p className="m-0 text-[15px] text-muted">Internship Evaluation Portal</p>
          </div>

          {notice && !error && <div className="alert-warning" role="status">{notice}</div>}
          {error && <div className="alert-error" role="alert">{error}</div>}

          <div className="bg-white border border-line rounded-2xl overflow-hidden">
            <div role="tablist" aria-label="Sign in as" className="grid grid-cols-3 border-b border-line">
              {ROLE_TABS.map((item) => {
                const selected = item.key === roleTab;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => {
                      setRoleTab(item.key);
                      // The year picker is office-only; don't send a year chosen there.
                      if (item.key !== 'office') setYear('');
                    }}
                    className={`h-[52px] text-sm border-b-2 transition-colors
                      ${selected ? 'bg-accent-50 text-accent-700 font-bold border-accent-600' : 'bg-white text-muted font-semibold border-transparent hover:text-ink'}`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <form onSubmit={handleSubmit} className="p-6 flex flex-col gap-[18px]">
              <div>
                <label htmlFor="login-username" className="form-label">{tab.userLabel}</label>
                <input
                  id="login-username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={tab.hint}
                  className="form-input"
                  autoComplete="username"
                  required
                />
              </div>

              <div>
                <div className="flex justify-between items-baseline">
                  <label htmlFor="login-password" className="form-label">Password</label>
                  <Link to="/forgot-password" className="text-[13px] font-semibold no-underline">Forgot password?</Link>
                </div>
                <input
                  id="login-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Your password"
                  className="form-input"
                  autoComplete="current-password"
                  required
                />
              </div>

              {roleTab === 'office' && (
                <div>
                  <label htmlFor="login-year" className="form-label">Academic year</label>
                  <select id="login-year" value={year} onChange={(e) => setYear(e.target.value)} className="form-select">
                    <option value="">Latest year (default)</option>
                    {years.map((item) => (
                      <option key={item} value={item}>{item}</option>
                    ))}
                  </select>
                </div>
              )}

              <button type="submit" disabled={loading} className="btn-primary h-12 text-[15px] w-full">
                {loading ? 'Signing in…' : 'Sign in'}
              </button>
              <p className="m-0 text-[13px] leading-relaxed text-muted">{tab.help}</p>
            </form>
          </div>

          <p className="m-0 text-[13px] text-muted text-center">
            Trouble signing in? Contact the Training &amp; Placement Office.
          </p>
        </div>
      </section>
    </div>
  );
};

export default Login;
