/**
 * Session cookie (ROLE_ACCESS_PLAN T17). The JWT lives in an httpOnly cookie, so
 * page scripts (and any injected script) can't read it; localStorage could.
 *
 * - SameSite=Lax: other sites can't make the browser send it with a POST/PUT/DELETE.
 * - Path=/api: only API calls carry it.
 * - Secure in production; browsers also accept Secure-less cookies on http://localhost.
 * - CSRF_HEADER: writes authenticated by the cookie must also send this header. Another
 *   site can't add a custom header without a CORS preflight, which our origin list refuses.
 */
const SESSION_COOKIE = 'spit_session';
const CSRF_HEADER = 'X-CSRF-Protection';
const SESSION_HOURS = 12;
const SESSION_MS = SESSION_HOURS * 60 * 60 * 1000;

const sessionCookieOptions = ({ production = process.env.NODE_ENV === 'production' } = {}) => ({
  httpOnly: true,
  secure: production,
  sameSite: 'lax',
  path: '/api',
});

const setSessionCookie = (res, token) => {
  res.cookie(SESSION_COOKIE, token, { ...sessionCookieOptions(), maxAge: SESSION_MS });
};

const clearSessionCookie = (res) => {
  res.clearCookie(SESSION_COOKIE, sessionCookieOptions());
};

/** The token from the Cookie header, or null. (No cookie-parser: one cookie, one split.) */
const readSessionToken = (req) => {
  const header = req.headers?.cookie || '';
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq !== -1 && part.slice(0, eq).trim() === SESSION_COOKIE) {
      const value = part.slice(eq + 1).trim();
      return value || null;
    }
  }
  return null;
};

/** Where this request's token came from: an explicit Bearer header wins over the cookie. */
const readRequestToken = (req) => {
  const header = req.headers?.authorization || '';
  if (header.startsWith('Bearer ')) return { token: header.slice(7), via: 'header' };
  const token = readSessionToken(req);
  return token ? { token, via: 'cookie' } : { token: null, via: null };
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const needsCsrfHeader = (req, via) => via === 'cookie' && !SAFE_METHODS.has(req.method)
  && req.get(CSRF_HEADER) !== '1';

module.exports = {
  SESSION_COOKIE,
  CSRF_HEADER,
  SESSION_HOURS,
  SESSION_MS,
  sessionCookieOptions,
  setSessionCookie,
  clearSessionCookie,
  readSessionToken,
  readRequestToken,
  needsCsrfHeader,
};
