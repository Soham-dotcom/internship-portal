import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  clearAuthSession, getAuthUser, getAuthYear, getAuthRole, getSessionExpiry, loginUrl,
  isOfficeRole, isEvaluatorRole,
} from '../auth/session';
import { toast } from '../ui/feedback';
import { getYearSettingsCached, logout } from '../api/axios';

// "SPIT Navy" layout (approved UI concept, 2026-11-02): office staff get a navy sidebar;
// students and evaluators, who only have a few pages, get a white top bar with tabs.

const ROLE_LABELS = {
  admin: 'Admin',
  staff: 'Staff',
  student: 'Student',
  internal_examiner: 'Internal examiner',
  external_evaluator: 'Industry evaluator',
};

const STUDENT_TABS = [
  { name: 'Overview', href: '/me' },
  { name: 'Weekly reports', href: '/me/weekly-reports' },
  { name: 'Documents', href: '/me/documents' },
  { name: 'Results', href: '/me/results' },
];
const EVALUATOR_TABS = [{ name: 'My groups', href: '/me/groups' }];

// Every existing office page keeps a link; names follow the approved design.
const OFFICE_NAVIGATION = [
  {
    group: 'Overview',
    items: [
      { name: 'Dashboard', href: '/' },
      { name: 'Cycle status', href: '/cycle' },
      { name: 'Analytics', href: '/analytics' },
    ],
  },
  {
    group: 'Cycle',
    items: [
      { name: 'Students', href: '/internships' },
      { name: 'Import a sheet', href: '/upload' },
      { name: 'Make groups', href: '/groups' },
      { name: 'Groups & examiners', href: '/all-groups' },
      { name: 'Examiner directory', href: '/all-mentors' },
      { name: 'Weekly reports', href: '/weekly-reports' },
      { name: 'Marks & evaluation', href: '/evaluation-overview' },
      { name: 'Import marks', href: '/evaluation-upload' },
      { name: 'Result sheet', href: '/result-sheet' },
    ],
  },
  {
    group: 'Students & examiners',
    items: [
      { name: 'Corrections', href: '/change-requests' },
      { name: 'Documents to review', href: '/document-review' },
      { name: 'Deadlines', href: '/deadlines' },
      { name: 'Notices', href: '/notices' },
      { name: 'Mail & reminders', href: '/reminders', adminOnly: true },
    ],
  },
  {
    group: 'Tools',
    items: [
      { name: 'Edit a record', href: '/mentor-edit' },
      { name: 'Student picker', href: '/picker' },
    ],
  },
  {
    // Shown to admins only; the server enforces every one of these regardless.
    group: 'Administration',
    items: [
      { name: 'Users', href: '/users', adminOnly: true },
      { name: 'Locks', href: '/locks', adminOnly: true },
      { name: 'Audit log', href: '/audit-log', adminOnly: true },
      { name: 'Recycle bin', href: '/recycle-bin', adminOnly: true },
    ],
  },
];

const signOut = async () => {
  // Tell the server first so the session is dead everywhere, not just forgotten by
  // this browser. Sign out locally even if that fails.
  try {
    await logout();
  } catch {
    // Network or already-ended session: nothing more to revoke.
  }
  clearAuthSession();
  window.location.href = loginUrl('signed-out');
};

const initials = (name) => String(name || '?').replace(/[^a-z0-9 ]/gi, ' ').trim().split(/\s+/)
  .slice(0, 2).map((part) => part[0]).join('').toUpperCase() || '?';

const Brand = ({ onNavy }) => (
  <div className="flex items-center gap-3">
    <div className={`w-10 h-10 rounded-[10px] flex items-center justify-center text-[13px] font-extrabold
      ${onNavy ? 'bg-white text-navy' : 'bg-navy text-white'}`}
    >
      SPIT
    </div>
    <div className="flex flex-col leading-tight">
      <span className={`font-bold text-[15px] ${onNavy ? 'text-white' : 'text-navy'}`}>Internship Portal</span>
      <span className={`text-xs ${onNavy ? 'text-navy-200' : 'text-muted'}`}>Training &amp; Placement</span>
    </div>
  </div>
);

const MenuIcon = () => (
  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
  </svg>
);

const Layout = ({ children }) => {
  const location = useLocation();
  const year = getAuthYear();
  const user = getAuthUser();
  const role = getAuthRole();
  const office = isOfficeRole(role);

  // Closed by default on small screens, where the sidebar would cover the page.
  const [sidebarOpen, setSidebarOpen] = useState(() => (
    typeof window === 'undefined' ? true : window.innerWidth >= 1024
  ));

  // Session expiry: warn 5 minutes ahead so nobody loses a half-filled form, then
  // send the user to sign in again, returning them to this page afterwards.
  useEffect(() => {
    const expiry = getSessionExpiry();
    if (!expiry) return undefined;
    const until = expiry - Date.now();
    const timers = [];
    const WARNING_MS = 5 * 60 * 1000;
    if (until > WARNING_MS) {
      timers.push(setTimeout(() => {
        const at = new Date(expiry).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        toast.warning(`Your session ends at ${at}. Save your work now; you will need to sign in again.`, 0);
      }, until - WARNING_MS));
    }
    timers.push(setTimeout(() => {
      clearAuthSession();
      window.location.href = loginUrl('expired', window.location.pathname + window.location.search);
    }, Math.max(0, until)));
    return () => timers.forEach(clearTimeout);
  }, []);

  // Lock status drives the read-only banner. Re-checked on navigation so it updates
  // right after an admin locks or unlocks the year. Office only: students and
  // evaluators may not read year settings, and their own pages say when something is locked.
  const [yearLock, setYearLock] = useState(null);
  useEffect(() => {
    if (!office) return undefined;
    let active = true;
    getYearSettingsCached()
      .then((response) => { if (active) setYearLock(response.data.data); })
      .catch(() => { if (active) setYearLock(null); }); // banner is informational only
    return () => { active = false; };
  }, [location.pathname, office]);

  // Exact match for "/" and "/me", so the overview link isn't lit on every other page.
  const isActive = (href) => {
    const path = href.split('?')[0];
    return (path === '/' || path === '/me') ? location.pathname === path : location.pathname.startsWith(path);
  };

  const lockBanner = yearLock?.locked && (
    <div className="alert-warning mb-5" role="status">
      <strong>Academic year {year} is locked</strong> (since {new Date(yearLock.lockedAt).toLocaleDateString()},
      by {yearLock.lockedBy}). It is read-only
      {role === 'admin' ? '; you can still make corrections, but you will be asked for a reason.' : '.'}
    </div>
  );

  // ---- Students and evaluators: top bar with tabs ----
  if (!office) {
    const tabs = role === 'student' ? STUDENT_TABS : isEvaluatorRole(role) ? EVALUATOR_TABS : [];
    return (
      <div className="min-h-screen bg-page">
        <header className="bg-white border-b border-line">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
            <Brand />
            <nav aria-label="Main" className="flex flex-wrap gap-1 order-3 md:order-none w-full md:w-auto">
              {tabs.map((tab) => {
                const active = isActive(tab.href);
                return (
                  <Link
                    key={tab.href}
                    to={tab.href}
                    aria-current={active ? 'page' : undefined}
                    className={`px-3.5 py-2 rounded-lg text-sm no-underline transition-colors
                      ${active ? 'bg-accent-50 text-accent-700 font-bold' : 'text-slate-700 font-semibold hover:bg-slate-100 hover:text-ink'}`}
                  >
                    {tab.name}
                  </Link>
                );
              })}
            </nav>
            <div className="flex items-center gap-3">
              <span className="w-9 h-9 rounded-full bg-accent-100 text-blue-800 text-[13px] font-bold flex items-center justify-center" aria-hidden="true">
                {initials(user)}
              </span>
              <div className="hidden sm:flex flex-col leading-tight">
                <span className="text-sm font-semibold text-ink max-w-[12rem] truncate" title={user}>{user}</span>
                <span className="text-xs text-muted">{ROLE_LABELS[role]}{year ? ` · ${year}` : ''}</span>
              </div>
              <Link to="/account" className="text-sm font-semibold no-underline px-2 py-1 rounded-lg hover:bg-slate-100">Account</Link>
              <button type="button" onClick={signOut} className="text-sm font-semibold text-red-700 px-2 py-1 rounded-lg hover:bg-red-50">
                Logout
              </button>
            </div>
          </div>
        </header>
        <main className="max-w-6xl mx-auto px-4 sm:px-6 py-7">
          {children}
        </main>
      </div>
    );
  }

  // ---- Office: navy sidebar ----
  const sections = OFFICE_NAVIGATION
    .map((section) => ({ ...section, items: section.items.filter((item) => !item.adminOnly || role === 'admin') }))
    .filter((section) => section.items.length > 0);

  return (
    <div className="min-h-screen bg-page flex">
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-navy flex flex-col
          transform transition-transform duration-200 ease-in-out
          ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div className="flex items-center justify-between px-5 py-5">
          <Brand onNavy />
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden text-navy-200 hover:text-white p-1 rounded"
            aria-label="Close menu"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <nav aria-label="Office" className="flex-1 overflow-y-auto px-3 pb-4 space-y-5">
          {sections.map((section) => (
            <div key={section.group}>
              <p className="px-3 mb-1.5 text-[11px] font-bold text-navy-300 uppercase tracking-[0.1em]">
                {section.group}
              </p>
              <ul className="space-y-0.5">
                {section.items.map((item) => {
                  const active = isActive(item.href);
                  return (
                    <li key={item.href}>
                      <Link
                        to={item.href}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => {
                          // On mobile the sidebar overlays the page, so it has to
                          // get out of the way once a destination is chosen.
                          if (window.innerWidth < 1024) setSidebarOpen(false);
                        }}
                        className={`block px-3 py-2 rounded-lg text-sm no-underline transition-colors
                          ${active
                            ? 'bg-navy-700 text-white font-semibold'
                            : 'text-navy-200 hover:bg-navy-800 hover:text-white'}`}
                      >
                        {item.name}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="m-3 px-3 py-3 rounded-[10px] bg-navy-800 flex flex-col gap-0.5">
          <span className="text-sm font-semibold text-white truncate" title={user}>{user}</span>
          <span className="text-xs text-navy-200">{ROLE_LABELS[role]}{year ? ` · Year ${year}` : ''}</span>
        </div>
      </aside>

      <div className={`flex-1 min-w-0 flex flex-col min-h-screen transition-all duration-200 ${sidebarOpen ? 'lg:ml-64' : 'ml-0'}`}>
        <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-line">
          <div className="flex items-center justify-between h-14 px-4 sm:px-8 gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(!sidebarOpen)}
              className="text-muted hover:text-ink p-1.5 rounded-lg hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-accent-600"
              aria-label="Toggle menu"
            >
              <MenuIcon />
            </button>
            <div className="flex items-center gap-2 text-sm">
              {year && <span className="hidden sm:inline badge-gray">Year {year}</span>}
              <span
                className={role === 'admin' ? 'badge-blue' : 'badge-gray'}
                title={{
                  admin: 'Full access, including destructive and configuration actions',
                  staff: 'Day-to-day access. Destructive and configuration actions are restricted.',
                }[role]}
              >
                {ROLE_LABELS[role]}
              </span>
              <Link to="/account" className="font-semibold no-underline px-2.5 py-1.5 rounded-lg hover:bg-slate-100">Account</Link>
              <button type="button" onClick={signOut} className="font-semibold text-red-700 px-2.5 py-1.5 rounded-lg hover:bg-red-50">
                Logout
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 px-4 sm:px-8 py-7 overflow-auto">
          {lockBanner}
          {children}
        </main>
      </div>

      {sidebarOpen && (
        <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" aria-hidden="true" onClick={() => setSidebarOpen(false)} />
      )}
    </div>
  );
};

export default Layout;
