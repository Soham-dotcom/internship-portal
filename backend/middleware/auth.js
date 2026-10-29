const jwt = require('jsonwebtoken');
const { readRequestToken, needsCsrfHeader, CSRF_HEADER } = require('../utils/sessionCookie');
const mongoose = require('mongoose');
const { parseYears } = require('../config/years');
const { getSharedDb } = require('../db/connection');
const {
  getUserModel, ROLES, OFFICE_ROLES, SELF_SERVICE_ROLES,
} = require('../models/User');
const { recordAudit } = require('./audit');

const SESSION_ENDED = 'Your session has ended. Please sign in again.';

const defaultFindUser = (id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return getUserModel(getSharedDb())
    .findById(id)
    .select('username role status allowedYears tokenVersion name email link mustChangePassword')
    .lean();
};

/**
 * Builds the authentication middleware.
 *
 * The JWT only proves WHO the caller is. Role, account status, allowed years and
 * token version are re-read from the user record on every request, so that
 * disabling an account, demoting it, or logging out takes effect immediately
 * instead of when the 12-hour token expires. At this portal's scale the extra
 * lookup (one indexed read on a tiny collection) is negligible.
 *
 * `findUser` is injectable so tests can run without a database.
 */
const createAuthRequired = ({ findUser = defaultFindUser } = {}) => async (req, res, next) => {
  // The browser sends the httpOnly session cookie; scripts and tests may send a Bearer header.
  const { token, via } = readRequestToken(req);

  if (!token) {
    return res.status(401).json({ success: false, message: 'Missing authorization token' });
  }

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Invalid or expired token' });
  }

  let user;
  try {
    user = await findUser(payload.sub);
  } catch (error) {
    // Fail closed: if we cannot confirm the account, do not let the request through.
    return next(error);
  }

  if (!user || user.status === 'disabled') {
    return res.status(401).json({ success: false, message: SESSION_ENDED });
  }

  // Logout and password changes increment tokenVersion, which invalidates every
  // token issued before that moment. Missing values on either side mean 0, so
  // tokens issued before this check existed keep working.
  if ((payload.tv || 0) !== (user.tokenVersion || 0)) {
    return res.status(401).json({ success: false, message: SESSION_ENDED });
  }

  // Fail closed on a role this code doesn't know. (It used to map every non-admin
  // role to staff, which would have handed any new role full office access.)
  if (!ROLES.includes(user.role)) {
    return res.status(401).json({ success: false, message: SESSION_ENDED });
  }

  req.user = {
    id: String(user._id),
    username: user.username,
    role: user.role,
    year: payload.year,
    allowedYears: Array.isArray(user.allowedYears) ? user.allowedYears.map(String) : [],
    name: user.name || '',
    email: user.email || '',
    // Self-service accounts only: which student / evaluator record is theirs.
    link: user.link || null,
    mustChangePassword: Boolean(user.mustChangePassword),
  };
  req.year = payload.year;

  // Checked after the session, so a stale cookie gets "session ended" rather than a CSRF error.
  if (needsCsrfHeader(req, via)) {
    return res.status(403).json({
      success: false,
      code: 'CSRF_CHECK_FAILED',
      message: `This request is missing the ${CSRF_HEADER} header. Reload the page and try again.`,
    });
  }

  return next();
};

const authRequired = createAuthRequired();

/**
 * Restricts a route to specific roles.
 *
 *   router.post('/clear-all', requireRole('admin'), handler)
 *
 * This is the single hook to extend when more roles are introduced later.
 */
const requireRole = (...roles) => (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Authentication required' });
  }

  if (!roles.includes(req.user.role)) {
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: 'You do not have permission to perform this action. Please contact an administrator.',
    });
  }

  return next();
};

/**
 * A temporary password (from provisioning or an admin reset) must be replaced
 * before the account can do anything: until then the token opens GET /api/me only,
 * so the client can show who is signed in. Change-password and logout live under
 * /api/auth, outside this chain, and keep working.
 */
const requirePasswordChanged = (req, res, next) => {
  if (!req.user?.mustChangePassword) return next();
  if (req.method === 'GET' && req.path === '/me') return next();
  return res.status(403).json({
    success: false,
    code: 'PASSWORD_CHANGE_REQUIRED',
    message: 'Please choose a new password before continuing.',
  });
};

const isSelfServicePath = (path) => path === '/me' || path.startsWith('/me/');

/**
 * Default-deny gate for students and evaluators. Mounted once at /api, after
 * authentication and before every router: office roles pass through, self-service
 * roles may reach /api/me and nothing else. A router added later is therefore
 * closed to them unless someone deliberately puts it under /me.
 *
 * The /me test is case-sensitive while Express routing is not, so "/ME/..." is
 * refused here rather than let through: it fails closed.
 */
const restrictSelfService = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Authentication required' });
  }
  if (OFFICE_ROLES.includes(req.user.role)) return next();
  if (SELF_SERVICE_ROLES.includes(req.user.role) && isSelfServicePath(req.path)) return next();

  // A student or evaluator probing office routes is worth knowing about.
  recordAudit(req, res, 'access.refused');
  return res.status(403).json({
    success: false,
    code: 'FORBIDDEN',
    message: 'You do not have permission to open this page.',
  });
};

/**
 * Ensures the academic year encoded in the token is one this user may access.
 *
 * The year used to come straight from a dropdown on the login form, so any account
 * could reach any year's database simply by picking a different option. The allowed
 * list now comes from the user record and is baked into the token at sign-in.
 */
const requireYearAccess = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Authentication required' });
  }

  const year = String(req.year || '');
  if (!year) {
    return res.status(400).json({ success: false, message: 'No academic year selected' });
  }

  // The year must still be one the deployment knows about.
  if (!parseYears().includes(year)) {
    return res.status(403).json({ success: false, message: 'This academic year is no longer available.' });
  }

  const allowed = req.user.allowedYears || [];
  if (allowed.length > 0 && !allowed.includes(year)) {
    return res.status(403).json({
      success: false,
      message: 'You do not have access to this academic year.',
    });
  }

  return next();
};

module.exports = {
  createAuthRequired,
  authRequired,
  requireRole,
  requireYearAccess,
  restrictSelfService,
  requirePasswordChanged,
};
