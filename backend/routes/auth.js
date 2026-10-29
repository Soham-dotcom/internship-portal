const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const {
  setSessionCookie, clearSessionCookie, SESSION_HOURS, SESSION_MS,
} = require('../utils/sessionCookie');
const { getSharedDb } = require('../db/connection');
const { getUserModel } = require('../models/User');
const { parseYears } = require('../config/years');
const { authRequired } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const { checkPassword, BCRYPT_ROUNDS } = require('../utils/password');
const {
  changePasswordLimiter, forgotPasswordLimiters, resetPasswordLimiter,
} = require('../middleware/rateLimit');
const { getAuditLogModel } = require('../models/AuditLog');
const { sendSystemMail } = require('../utils/mailer');
const { redact } = require('../utils/redact');
const {
  createResetToken, hashResetToken, resetLink, resetEmail, RESET_TTL_MINUTES,
} = require('../utils/passwordReset');

const router = express.Router();

// Per-account lockout. The IP rate limiter stops a single host hammering the
// endpoint; this stops a distributed attempt against one known username.
const MAX_FAILED_ATTEMPTS = 8;
const LOCK_MINUTES = 15;

const INVALID_CREDENTIALS = 'Invalid username or password';

/**
 * Exact username first, then (for email-style usernames) the lower-case form:
 * evaluator accounts are stored lower-case, but people type emails as they like.
 * Exact first, so one account can never be matched by another's capitalisation.
 */
const findByUsername = async (User, raw) => {
  const typed = String(raw).trim();
  const exact = await User.findOne({ username: typed });
  if (exact || !typed.includes('@')) return exact;
  const lower = typed.toLowerCase();
  return lower === typed ? null : User.findOne({ username: lower });
};

const latestYear = (years) => [...years].sort((a, b) => Number(b) - Number(a))[0] || null;

router.get('/config', (req, res) => {
  const years = parseYears();
  res.json({ success: true, data: { years } });
});

// Every sign-in attempt is audited (success or failure), so repeated guessing
// against an account is visible. Passwords are never recorded.
router.post('/login', audit('auth.login', (req, res) => ({
  username: String(req.body?.username || '').trim().slice(0, 100),
  outcome: res.statusCode < 400 ? 'success' : `failed (${res.statusCode})`,
})), async (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    const requestedYear = req.body?.year;
    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Username and password are required' });
    }

    const years = parseYears();
    if (requestedYear && !years.includes(String(requestedYear))) {
      return res.status(400).json({ success: false, message: 'Invalid year selection' });
    }

    const User = getUserModel(getSharedDb());
    const user = await findByUsername(User, username);

    // Same generic response whether or not the username exists.
    if (!user) {
      return res.status(401).json({ success: false, message: INVALID_CREDENTIALS });
    }

    if (user.status === 'disabled') {
      return res.status(403).json({
        success: false,
        message: 'This account has been disabled. Please contact an administrator.',
      });
    }

    if (user.isLocked()) {
      const minutesLeft = Math.max(1, Math.ceil((user.lockUntil.getTime() - Date.now()) / 60000));
      return res.status(429).json({
        success: false,
        message: `Account temporarily locked after too many failed sign-in attempts. Try again in ${minutesLeft} minute(s).`,
      });
    }

    let passwordMatch = false;
    if (user.passwordHash) {
      passwordMatch = await bcrypt.compare(String(password), user.passwordHash);
    } else if (user.password) {
      // Legacy plaintext record: verify, then upgrade to a hash immediately.
      passwordMatch = String(password) === String(user.password);
      if (passwordMatch) {
        user.passwordHash = await bcrypt.hash(String(password), 12);
        user.password = undefined;
      }
    }

    if (!passwordMatch) {
      user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
      if (user.failedLoginAttempts >= MAX_FAILED_ATTEMPTS) {
        user.lockUntil = new Date(Date.now() + LOCK_MINUTES * 60 * 1000);
        user.failedLoginAttempts = 0;
      }
      await user.save();
      return res.status(401).json({ success: false, message: INVALID_CREDENTIALS });
    }

    // The year is no longer taken on trust from the login form — it must be one
    // this account is permitted to open.
    const allowedYears = user.resolveAllowedYears(years);
    // No year sent: open the most recent year this account may use. Students and
    // evaluators shouldn't have to know which "academic year" they belong to.
    const year = requestedYear ? String(requestedYear) : latestYear(allowedYears);
    if (!year || !allowedYears.includes(year)) {
      return res.status(403).json({
        success: false,
        message: 'You do not have access to this academic year.',
      });
    }

    user.failedLoginAttempts = 0;
    user.lockUntil = null;
    user.lastLoginAt = new Date();
    await user.save();

    const token = jwt.sign(
      {
        sub: user._id.toString(),
        username: user.username,
        role: user.role,
        year,
        allowedYears,
        tv: user.tokenVersion || 0,
      },
      process.env.JWT_SECRET,
      { expiresIn: `${SESSION_HOURS}h` }
    );
    // The token goes only into the httpOnly cookie: page scripts never see it.
    setSessionCookie(res, token);

    res.json({
      success: true,
      data: {
        // When the session ends, so the page can warn in time.
        expiresAt: new Date(Date.now() + SESSION_MS).toISOString(),
        username: user.username,
        role: user.role,
        year,
        allowedYears,
        // Provisioned or admin-reset accounts: the client must go straight to
        // change-password; until then the server refuses everything but GET /api/me.
        mustChangePassword: Boolean(user.mustChangePassword),
      }
    });
  } catch (error) {
    return next(error);
  }
});

/**
 * Change your own password. Requires the current password, so someone who only
 * holds a stolen session cannot lock the real owner out. Every existing session
 * (including this one) is signed out afterwards.
 */
router.post('/change-password', authRequired, changePasswordLimiter, audit('auth.change-password', (req, res) => ({
  outcome: res.statusCode < 400 ? 'success' : `failed (${res.statusCode})`,
})), async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    const User = getUserModel(getSharedDb());
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(401).json({ success: false, message: 'Your session has ended. Please sign in again.' });
    }

    const currentOk = Boolean(user.passwordHash) && await bcrypt.compare(String(currentPassword || ''), user.passwordHash);
    if (!currentOk) {
      return res.status(400).json({ success: false, message: 'Your current password is incorrect.' });
    }

    const problem = checkPassword(newPassword, user.username, { name: user.name });
    if (problem) {
      return res.status(400).json({ success: false, message: problem });
    }
    if (await bcrypt.compare(newPassword, user.passwordHash)) {
      return res.status(400).json({ success: false, message: 'Choose a password different from the current one.' });
    }

    user.passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    user.mustChangePassword = false; // a password only its owner knows
    await user.save();
    clearSessionCookie(res);

    return res.json({ success: true, message: 'Password changed. Please sign in again with your new password.' });
  } catch (error) {
    return next(error);
  }
});

/**
 * Ends the session everywhere. Bumping tokenVersion invalidates every token this
 * account holds (all devices, all years), because a stateless JWT cannot be
 * revoked individually without a server-side token list.
 */
// The cookie is cleared first, so even a request whose session already ended removes it.
const clearCookieFirst = (req, res, next) => {
  clearSessionCookie(res);
  next();
};

router.post('/logout', clearCookieFirst, authRequired, audit('auth.logout'), async (req, res, next) => {
  try {
    const User = getUserModel(getSharedDb());
    await User.updateOne({ _id: req.user.id }, { $inc: { tokenVersion: 1 } });
    res.json({ success: true, message: 'Signed out' });
  } catch (error) {
    next(error);
  }
});

const FORGOT_MESSAGE = 'If an account with an email address exists for that username, we have sent it a link '
  + `to choose a new password. The link works once, for ${RESET_TTL_MINUTES} minutes.`;
const INVALID_RESET_LINK = 'This reset link is invalid or has expired. Please request a new one.';

/**
 * Looks the account up, stores a fresh token hash (replacing any earlier link) and
 * emails the link. Runs after the response has gone, so neither the answer nor its
 * timing tells the caller whether the account exists. Writes one audit entry with
 * the outcome, so the office can answer "I never got the email".
 */
const sendPasswordResetEmail = async (typedUsername, ip) => {
  let outcome = 'no-account';
  try {
    const User = getUserModel(getSharedDb());
    const user = await findByUsername(User, typedUsername);
    if (user && user.username) {
      if (user.status === 'disabled') {
        outcome = 'disabled';
      } else if (!user.email) {
        outcome = 'no-email';
      } else {
        const { token, tokenHash, expiresAt } = createResetToken();
        user.passwordReset = { tokenHash, expiresAt };
        await user.save();
        await sendSystemMail({ to: user.email, ...resetEmail({ name: user.name, link: resetLink(token) }) });
        outcome = 'sent';
      }
    }
  } catch (error) {
    outcome = 'failed';
    console.error('[auth] password reset email failed:', redact(error.message));
  }

  await getAuditLogModel(getSharedDb()).create({
    actorUsername: 'system',
    actorRole: 'system',
    action: 'auth.password-reset-email',
    method: 'POST',
    path: '/api/auth/forgot-password',
    statusCode: 200,
    success: outcome === 'sent',
    details: { username: typedUsername.slice(0, 100), outcome },
    ip: ip || '',
  }).catch((error) => console.error('[audit] failed to record password reset outcome -', error.message));
};

// POST /api/auth/forgot-password  { username }  — always the same 200.
router.post('/forgot-password', forgotPasswordLimiters, (req, res) => {
  const username = String(req.body?.username ?? '').trim();
  if (!username) {
    return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: 'Enter your username.' });
  }
  res.json({ success: true, message: FORGOT_MESSAGE });
  sendPasswordResetEmail(username, req.ip);
  return undefined;
});

/**
 * POST /api/auth/reset-password  { token, newPassword }
 *
 * The link works once: the token is claimed in the same atomic update that sets the
 * new password, so two requests racing with one link can't both succeed. A weak
 * password is refused before the token is used up.
 */
router.post('/reset-password', resetPasswordLimiter, audit('auth.reset-password', (req, res) => ({
  username: res.locals.resetUsername || null,
  outcome: res.statusCode < 400 ? 'success' : `failed (${res.statusCode})`,
})), async (req, res, next) => {
  try {
    const { token, newPassword } = req.body || {};
    const invalidLink = () => res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: INVALID_RESET_LINK });
    if (typeof token !== 'string' || !token || token.length > 200) return invalidLink();

    const User = getUserModel(getSharedDb());
    const tokenHash = hashResetToken(token);
    const live = () => ({ 'passwordReset.tokenHash': tokenHash, 'passwordReset.expiresAt': { $gt: new Date() } });
    const user = await User.findOne({ ...live(), status: { $ne: 'disabled' } }).select('username name').lean();
    if (!user || !user.username) return invalidLink();
    res.locals.resetUsername = user.username;

    const problem = checkPassword(newPassword, user.username, { name: user.name });
    if (problem) return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: problem });

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    const claimed = await User.updateOne({ _id: user._id, ...live() }, {
      $set: {
        passwordHash, mustChangePassword: false, failedLoginAttempts: 0, lockUntil: null,
      },
      $unset: { passwordReset: 1 },
      $inc: { tokenVersion: 1 }, // every existing session ends
    });
    if (claimed.modifiedCount !== 1) return invalidLink();

    return res.json({ success: true, message: 'Password changed. Sign in with your new password.' });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
