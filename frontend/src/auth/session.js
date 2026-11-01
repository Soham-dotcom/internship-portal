// The session token lives in an httpOnly cookie that page scripts can't read. The browser
// keeps only what the UI needs: who is signed in, for which year, and until when.
const LEGACY_TOKEN_KEY = 'auth_token'; // stored by older versions; removed on sight
const EXPIRES_KEY = 'auth_expires_at';
const YEAR_KEY = 'auth_year';
const USER_KEY = 'auth_user';
const ROLE_KEY = 'auth_role';
const ALLOWED_YEARS_KEY = 'auth_allowed_years';
const MUST_CHANGE_KEY = 'auth_must_change_password';

export const OFFICE_ROLES = ['admin', 'staff'];
export const EVALUATOR_ROLES = ['internal_examiner', 'external_evaluator'];
const KNOWN_ROLES = [...OFFICE_ROLES, 'student', ...EVALUATOR_ROLES];

export const getAuthYear = () => localStorage.getItem(YEAR_KEY);
export const getAuthUser = () => localStorage.getItem(USER_KEY);

/**
 * The caller's role. Unknown values fall back to "staff", the less privileged
 * office role. This drives what the UI offers, never what the server permits:
 * every rule is enforced again on the backend.
 */
export const getAuthRole = () => {
  const role = localStorage.getItem(ROLE_KEY);
  return KNOWN_ROLES.includes(role) ? role : 'staff';
};

export const isOfficeRole = (role = getAuthRole()) => OFFICE_ROLES.includes(role);
export const isEvaluatorRole = (role = getAuthRole()) => EVALUATOR_ROLES.includes(role);

/** Where each role lands after signing in. */
export const homePathFor = (role = getAuthRole()) => {
  if (role === 'student') return '/me';
  if (EVALUATOR_ROLES.includes(role)) return '/me/groups';
  return '/';
};

/** Set by sign-in for provisioned or admin-reset accounts: change the password first. */
export const mustChangePassword = () => localStorage.getItem(MUST_CHANGE_KEY) === 'true';

export const isAdmin = () => getAuthRole() === 'admin';

export const getAllowedYears = () => {
  try {
    const raw = localStorage.getItem(ALLOWED_YEARS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/** When the session ends, as a ms timestamp (null if unknown). Used to warn in time. */
export const getSessionExpiry = () => {
  const at = Date.parse(localStorage.getItem(EXPIRES_KEY) || '');
  return Number.isFinite(at) ? at : null;
};

/** A UI hint only: the server checks the cookie on every request. */
export const isAuthenticated = () => {
  const expiry = getSessionExpiry();
  return expiry !== null && expiry > Date.now();
};

export const setAuthSession = ({
  expiresAt, year, username, role, allowedYears, mustChangePassword: mustChange = false,
}) => {
  localStorage.removeItem(LEGACY_TOKEN_KEY);
  localStorage.setItem(EXPIRES_KEY, String(expiresAt));
  localStorage.setItem(YEAR_KEY, String(year));
  localStorage.setItem(USER_KEY, String(username));
  localStorage.setItem(ROLE_KEY, KNOWN_ROLES.includes(role) ? role : 'staff');
  localStorage.setItem(ALLOWED_YEARS_KEY, JSON.stringify(Array.isArray(allowedYears) ? allowedYears : []));
  localStorage.setItem(MUST_CHANGE_KEY, mustChange ? 'true' : 'false');
};

/**
 * Where to go after signing in. Only same-app paths are allowed, so a crafted
 * "?next=https://evil.example" link cannot bounce a user to another site.
 */
export const safeNextPath = (value) => {
  const path = String(value || '');
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\')) return '/';
  if (path === '/login' || path.startsWith('/login?') || path.startsWith('/login/')) return '/';
  return path;
};

/** The login URL for a given reason ("expired", "signed-out"), returning to `next` afterwards. */
export const loginUrl = (reason, next) => {
  const params = new URLSearchParams();
  if (reason) params.set('reason', reason);
  const target = safeNextPath(next);
  if (target !== '/') params.set('next', target);
  return `/login?${params.toString()}`;
};

export const clearAuthSession = () => {
  [LEGACY_TOKEN_KEY, EXPIRES_KEY, YEAR_KEY, USER_KEY, ROLE_KEY, ALLOWED_YEARS_KEY, MUST_CHANGE_KEY]
    .forEach((key) => localStorage.removeItem(key));
};
