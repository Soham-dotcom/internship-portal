const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const {
  setSessionCookie, clearSessionCookie, SESSION_HOURS, SESSION_MS,
} = require('../utils/sessionCookie');
const {
  findUserById,
  findUserByUsername,
  updateUserAccount,
  incrementTokenVersion,
  findLiveResetUser,
  claimPasswordReset,
} = require('../db/repositories/usersRepo');
const { createAuditLog } = require('../db/repositories/auditRepo');
const { parseYears } = require('../config/years');
const { authRequired } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const { checkPassword, BCRYPT_ROUNDS } = require('../utils/password');
const {
  changePasswordLimiter, forgotPasswordLimiters, resetPasswordLimiter,
} = require('../middleware/rateLimit');
const { sendSystemMail } = require('../utils/mailer');
const { redact } = require('../utils/redact');
const {
  createResetToken, hashResetToken, resetLink, resetEmail, RESET_TTL_MINUTES,
} = require('../utils/passwordReset');

const router = express.Router();

const MAX_FAILED_ATTEMPTS = 8;
const LOCK_MINUTES = 15;
const INVALID_CREDENTIALS = 'Invalid username or password';

const latestYear = (years) => [...years].sort((a, b) => Number(b) - Number(a))[0] || null;

router.get('/config', (req, res) => {
  const years = parseYears();
  res.json({ success: true, data: { years } });
});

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

    const user = await findUserByUsername(username);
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
      const minutesLeft = Math.max(1, Math.ceil((new Date(user.lockUntil).getTime() - Date.now()) / 60000));
      return res.status(429).json({
        success: false,
        message: `Account temporarily locked after too many failed sign-in attempts. Try again in ${minutesLeft} minute(s).`,
      });
    }

    let passwordMatch = false;
    let upgradedHash = null;
    if (user.passwordHash) {
      passwordMatch = await bcrypt.compare(String(password), user.passwordHash);
    } else if (user.password) {
      passwordMatch = String(password) === String(user.password);
      if (passwordMatch) {
        upgradedHash = await bcrypt.hash(String(password), 12);
      }
    }

    if (!passwordMatch) {
      const nextAttempts = (user.failedLoginAttempts || 0) + 1;
      const patch = nextAttempts >= MAX_FAILED_ATTEMPTS
        ? { failedLoginAttempts: 0, lockUntil: new Date(Date.now() + LOCK_MINUTES * 60 * 1000) }
        : { failedLoginAttempts: nextAttempts };
      await updateUserAccount(user._id, patch);
      return res.status(401).json({ success: false, message: INVALID_CREDENTIALS });
    }

    const allowedYears = user.resolveAllowedYears(years);
    const year = requestedYear ? String(requestedYear) : latestYear(allowedYears);
    if (!year || !allowedYears.includes(year)) {
      return res.status(403).json({
        success: false,
        message: 'You do not have access to this academic year.',
      });
    }

    await updateUserAccount(user._id, {
      failedLoginAttempts: 0,
      lockUntil: null,
      lastLoginAt: new Date(),
      ...(upgradedHash ? { passwordHash: upgradedHash, clearLegacyPassword: true } : {}),
    });

    const token = jwt.sign(
      {
        sub: String(user._id),
        username: user.username,
        role: user.role,
        year,
        allowedYears,
        tv: user.tokenVersion || 0,
      },
      process.env.JWT_SECRET,
      { expiresIn: `${SESSION_HOURS}h` },
    );
    setSessionCookie(res, token);

    return res.json({
      success: true,
      data: {
        expiresAt: new Date(Date.now() + SESSION_MS).toISOString(),
        username: user.username,
        role: user.role,
        year,
        allowedYears,
        mustChangePassword: Boolean(user.mustChangePassword),
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.post('/change-password', authRequired, changePasswordLimiter, audit('auth.change-password', (req, res) => ({
  outcome: res.statusCode < 400 ? 'success' : `failed (${res.statusCode})`,
})), async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    const user = await findUserById(req.user.id, { bypassCache: true });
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

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await updateUserAccount(user._id, {
      passwordHash,
      clearLegacyPassword: true,
      incTokenVersion: true,
      mustChangePassword: false,
    });
    clearSessionCookie(res);

    return res.json({ success: true, message: 'Password changed. Please sign in again with your new password.' });
  } catch (error) {
    return next(error);
  }
});

const clearCookieFirst = (req, res, next) => {
  clearSessionCookie(res);
  next();
};

router.post('/logout', clearCookieFirst, authRequired, audit('auth.logout'), async (req, res, next) => {
  try {
    await incrementTokenVersion(req.user.id);
    res.json({ success: true, message: 'Signed out' });
  } catch (error) {
    next(error);
  }
});

const FORGOT_MESSAGE = 'If an account with an email address exists for that username, we have sent it a link '
  + `to choose a new password. The link works once, for ${RESET_TTL_MINUTES} minutes.`;
const INVALID_RESET_LINK = 'This reset link is invalid or has expired. Please request a new one.';

const sendPasswordResetEmail = async (typedUsername, ip) => {
  let outcome = 'no-account';
  try {
    const user = await findUserByUsername(typedUsername);
    if (user && user.username) {
      if (user.status === 'disabled') {
        outcome = 'disabled';
      } else if (!user.email) {
        outcome = 'no-email';
      } else {
        const { token, tokenHash, expiresAt } = createResetToken();
        await updateUserAccount(user._id, { passwordReset: { tokenHash, expiresAt } });
        await sendSystemMail({ to: user.email, ...resetEmail({ name: user.name, link: resetLink(token) }) });
        outcome = 'sent';
      }
    }
  } catch (error) {
    outcome = 'failed';
    console.error('[auth] password reset email failed:', redact(error.message));
  }

  await createAuditLog({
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

router.post('/forgot-password', forgotPasswordLimiters, (req, res) => {
  const username = String(req.body?.username ?? '').trim();
  if (!username) {
    return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: 'Enter your username.' });
  }
  res.json({ success: true, message: FORGOT_MESSAGE });
  sendPasswordResetEmail(username, req.ip);
  return undefined;
});

router.post('/reset-password', resetPasswordLimiter, audit('auth.reset-password', (req, res) => ({
  username: res.locals.resetUsername || null,
  outcome: res.statusCode < 400 ? 'success' : `failed (${res.statusCode})`,
})), async (req, res, next) => {
  try {
    const { token, newPassword } = req.body || {};
    const invalidLink = () => res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: INVALID_RESET_LINK });
    if (typeof token !== 'string' || !token || token.length > 200) return invalidLink();

    const tokenHash = hashResetToken(token);
    const user = await findLiveResetUser(tokenHash);
    if (!user || !user.username) return invalidLink();
    res.locals.resetUsername = user.username;

    const problem = checkPassword(newPassword, user.username, { name: user.name });
    if (problem) return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: problem });

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    const claimed = await claimPasswordReset(user._id, tokenHash, passwordHash);
    if (!claimed) return invalidLink();

    return res.json({ success: true, message: 'Password changed. Sign in with your new password.' });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
