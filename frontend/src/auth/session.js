const TOKEN_KEY = 'auth_token';
const YEAR_KEY = 'auth_year';
const USER_KEY = 'auth_user';
const ROLE_KEY = 'auth_role';
const ALLOWED_YEARS_KEY = 'auth_allowed_years';
const MUST_CHANGE_KEY = 'auth_must_change_password';

export const OFFICE_ROLES = ['admin', 'staff'];
export const EVALUATOR_ROLES = ['internal_examiner', 'external_evaluator'];
const KNOWN_ROLES = [...OFFICE_ROLES, 'student', ...EVALUATOR_ROLES];

export const getAuthToken = () => localStorage.getItem(TOKEN_KEY);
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

export const isAuthenticated = () => Boolean(getAuthToken());

export const setAuthSession = ({
  token, year, username, role, allowedYears, mustChangePassword: mustChange = false,
}) => {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(YEAR_KEY, String(year));
  localStorage.setItem(USER_KEY, String(username));
  localStorage.setItem(ROLE_KEY, KNOWN_ROLES.includes(role) ? role : 'staff');
  localStorage.setItem(ALLOWED_YEARS_KEY, JSON.stringify(Array.isArray(allowedYears) ? allowedYears : []));
  localStorage.setItem(MUST_CHANGE_KEY, mustChange ? 'true' : 'false');
};

/**
 * When the token expires, as a ms timestamp (null if unknown). Read client-side
 * only to warn the user in time; the server still verifies every token.
 */
export const getTokenExpiry = (token) => {
  try {
    const payload = String(token).split('.')[1];
    if (!payload) return null;
    const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return typeof json.exp === 'number' ? json.exp * 1000 : null;
  } catch {
    return null;
  }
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
  [TOKEN_KEY, YEAR_KEY, USER_KEY, ROLE_KEY, ALLOWED_YEARS_KEY, MUST_CHANGE_KEY]
    .forEach((key) => localStorage.removeItem(key));
};
