const jwt = require('jsonwebtoken');
const { readRequestToken, needsCsrfHeader, CSRF_HEADER } = require('../utils/sessionCookie');
const { parseYears } = require('../config/years');
const { isValidObjectId } = require('../db/connection');
const { findUserById } = require('../db/repositories/usersRepo');
const { ROLES, OFFICE_ROLES, SELF_SERVICE_ROLES } = require('../models/User');
const { recordAudit } = require('./audit');

const SESSION_ENDED = 'Your session has ended. Please sign in again.';

const defaultFindUser = (id) => {
  if (!isValidObjectId(id)) return null;
  return findUserById(id);
};

/**
 * Builds the authentication middleware.
 *
 * The JWT proves WHO the caller is; account status, role, allowed years and tokenVersion
 * are verified via `findUser` (backed by a 5-second cache with immediate write invalidation).
 */
const createAuthRequired = ({ findUser = defaultFindUser } = {}) => async (req, res, next) => {
  const { token, via } = readRequestToken(req);

  if (!token) {
    return res.status(401).json({ success: false, message: 'Missing authorization token' });
  }

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ success: false, message: 'Invalid or expired token' });
  }

  let user;
  try {
    user = await findUser(payload.sub);
  } catch (error) {
    return next(error);
  }

  if (!user || user.status === 'disabled') {
    return res.status(401).json({ success: false, message: SESSION_ENDED });
  }

  if ((payload.tv || 0) !== (user.tokenVersion || 0)) {
    return res.status(401).json({ success: false, message: SESSION_ENDED });
  }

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
    link: user.link || null,
    mustChangePassword: Boolean(user.mustChangePassword),
  };
  req.year = payload.year;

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

const requirePasswordChanged = (req, res, next) => {
  if (!req.user?.mustChangePassword) return next();
  if (req.method === 'GET' && req.path === '/me') return next();
  return res.status(403).json({
    success: false,
    code: 'PASSWORD_CHANGE_REQUIRED',
    message: 'Please choose a new password before continuing.',
  });
};

const isSelfServicePath = (p) => p === '/me' || p.startsWith('/me/');

const restrictSelfService = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Authentication required' });
  }
  if (OFFICE_ROLES.includes(req.user.role)) return next();
  if (SELF_SERVICE_ROLES.includes(req.user.role) && isSelfServicePath(req.path)) return next();

  recordAudit(req, res, 'access.refused');
  return res.status(403).json({
    success: false,
    code: 'FORBIDDEN',
    message: 'You do not have permission to open this page.',
  });
};

const requireYearAccess = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Authentication required' });
  }

  const year = String(req.year || '');
  if (!year) {
    return res.status(400).json({ success: false, message: 'No academic year selected' });
  }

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
