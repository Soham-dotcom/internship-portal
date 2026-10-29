import {
  getTokenExpiry, safeNextPath, loginUrl, setAuthSession, getAuthRole, homePathFor, isOfficeRole,
  isEvaluatorRole, mustChangePassword, clearAuthSession,
} from './session';

// Builds an unsigned JWT-shaped string; only the payload matters client-side.
const tokenWith = (payload) => {
  const b64url = (obj) => btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64url({ alg: 'HS256' })}.${b64url(payload)}.signature`;
};

describe('getTokenExpiry', () => {
  it('reads exp (seconds) as a millisecond timestamp', () => {
    expect(getTokenExpiry(tokenWith({ exp: 1700000000 }))).toBe(1700000000 * 1000);
  });

  it('returns null for missing, malformed or exp-less tokens', () => {
    expect(getTokenExpiry(null)).toBeNull();
    expect(getTokenExpiry('not-a-jwt')).toBeNull();
    expect(getTokenExpiry(tokenWith({ sub: 'x' }))).toBeNull();
  });
});

describe('safeNextPath', () => {
  it('keeps an in-app path with its query string', () => {
    expect(safeNextPath('/all-mentors?type=internal')).toBe('/all-mentors?type=internal');
  });

  it('refuses anything that could leave the app (open redirect)', () => {
    expect(safeNextPath('https://evil.example')).toBe('/');
    expect(safeNextPath('//evil.example')).toBe('/');
    expect(safeNextPath('/\\evil.example')).toBe('/');
    expect(safeNextPath('javascript:alert(1)')).toBe('/');
  });

  it('never sends you back to the login page itself', () => {
    expect(safeNextPath('/login?next=/x')).toBe('/');
    expect(safeNextPath('')).toBe('/');
    expect(safeNextPath(null)).toBe('/');
  });
});

describe('loginUrl', () => {
  it('carries the reason and where to return to', () => {
    expect(loginUrl('expired', '/evaluation-overview?x=1'))
      .toBe('/login?reason=expired&next=%2Fevaluation-overview%3Fx%3D1');
  });

  it('omits next when it would just be the home page', () => {
    expect(loginUrl('expired', '/')).toBe('/login?reason=expired');
  });
});

describe('roles in the browser', () => {
  beforeEach(() => localStorage.clear());

  it('keeps every real role, and falls back to staff for anything else', () => {
    for (const role of ['admin', 'staff', 'student', 'internal_examiner', 'external_evaluator']) {
      setAuthSession({ token: 't', year: '2026', username: 'u', role });
      expect(getAuthRole()).toBe(role);
    }
    setAuthSession({ token: 't', year: '2026', username: 'u', role: 'superuser' });
    expect(getAuthRole()).toBe('staff');
    localStorage.setItem('auth_role', 'superuser'); // tampered storage
    expect(getAuthRole()).toBe('staff');
  });

  it('sends each role to its own home page', () => {
    expect(homePathFor('admin')).toBe('/');
    expect(homePathFor('staff')).toBe('/');
    expect(homePathFor('student')).toBe('/me');
    expect(homePathFor('internal_examiner')).toBe('/me/groups');
    expect(homePathFor('external_evaluator')).toBe('/me/groups');
  });

  it('tells office and evaluator roles apart', () => {
    expect(isOfficeRole('staff')).toBe(true);
    expect(isOfficeRole('student')).toBe(false);
    expect(isEvaluatorRole('internal_examiner')).toBe(true);
    expect(isEvaluatorRole('admin')).toBe(false);
  });

  it('remembers a required password change until the session is cleared', () => {
    setAuthSession({ token: 't', year: '2026', username: 'u', role: 'student', mustChangePassword: true });
    expect(mustChangePassword()).toBe(true);
    clearAuthSession();
    expect(mustChangePassword()).toBe(false);
  });
});
