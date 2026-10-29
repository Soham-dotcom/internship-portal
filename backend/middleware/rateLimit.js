const rateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const { readRequestToken } = require('../utils/sessionCookie');

/**
 * Rate limits, designed around one fact: a whole campus reaches the portal through
 * a handful of NAT addresses. A limit keyed only by IP would let one student's
 * typos, or one busy lab, lock out every other student. So limits are keyed by
 * account wherever we know the account, and by IP only as a ceiling.
 */
const WINDOW_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const COMMON = { windowMs: WINDOW_MS, standardHeaders: 'draft-7', legacyHeaders: false };

const jsonLimitResponse = (message) => (req, res) => {
  res.status(429).json({ success: false, message });
};

const usernameOf = (req) => String(req.body?.username ?? '').trim().toLowerCase().slice(0, 200);

/**
 * Sign-in throttling, in layers (failures only):
 *
 *   per IP + username   10 / 15 min. Stops guessing one account from one place
 *                       without blocking the next person behind the same IP.
 *   per IP              300 / 15 min. A ceiling for one machine trying many accounts
 *                       (password spraying) or burning CPU on bcrypt. High enough that
 *                       an onboarding session of a few hundred students doesn't trip it.
 *   per account         8 → locked for 15 min, from any IP (routes/auth.js, stored on
 *                       the user, so rotating IPs doesn't help an attacker).
 */
const createLoginLimiters = ({ perAccount = 10, perIp = 300, windowMs = WINDOW_MS } = {}) => [
  rateLimit({
    ...COMMON,
    windowMs,
    limit: perAccount,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `${req.ip}|${usernameOf(req)}`,
    handler: jsonLimitResponse('Too many sign-in attempts for this account. Please wait 15 minutes and try again.'),
  }),
  rateLimit({
    ...COMMON,
    windowMs,
    limit: perIp,
    skipSuccessfulRequests: true,
    handler: jsonLimitResponse('Too many sign-in attempts from this network. Please wait 15 minutes and try again.'),
  }),
];

/**
 * Change-password checks the current password, so it needs guessing protection,
 * but the caller is already signed in: key by account, not by (shared) IP.
 * Mounted after authRequired.
 */
const createChangePasswordLimiter = ({ limit = 10, windowMs = WINDOW_MS } = {}) => rateLimit({
  ...COMMON,
  windowMs,
  limit,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : `ip:${req.ip}`),
  handler: jsonLimitResponse('Too many attempts. Please wait 15 minutes and try again.'),
});

// Verified once per request and remembered: the limiter asks for the key and the limit separately.
const SUBJECT = Symbol('rateLimitSubject');
const signedInSubject = (req) => {
  if (!(SUBJECT in req)) {
    let subject = null;
    const { token } = readRequestToken(req);
    if (token) {
      try {
        subject = jwt.verify(token, process.env.JWT_SECRET)?.sub || null;
      } catch {
        subject = null; // expired or forged: treated as anonymous, so it can't buy a fresh allowance
      }
    }
    req[SUBJECT] = subject;
  }
  return req[SUBJECT];
};

/**
 * Broad ceiling for the whole API, high enough to never affect real use: per
 * signed-in account (verified token), or per IP for anonymous callers. Keying by
 * the verified token is what lets 400 students share one campus IP.
 */
const createApiLimiter = ({ perUser = 1000, perIp = 3000, windowMs = WINDOW_MS } = {}) => rateLimit({
  ...COMMON,
  windowMs,
  limit: (req) => (signedInSubject(req) ? perUser : perIp),
  keyGenerator: (req) => {
    const subject = signedInSubject(req);
    return subject ? `user:${subject}` : `ip:${req.ip}`;
  },
  handler: jsonLimitResponse('Too many requests. Please slow down and try again shortly.'),
});

/**
 * Forgot-password sends an email, so it is limited per account across all IPs
 * (nobody can bomb a student's inbox) and per IP (nobody can use the portal to send
 * mass mail). Every request counts: the answer is always the same 200.
 */
const createForgotPasswordLimiters = ({ perAccount = 3, perIp = 50, windowMs = HOUR_MS } = {}) => [
  rateLimit({
    ...COMMON,
    windowMs,
    limit: perAccount,
    keyGenerator: (req) => `forgot:${usernameOf(req)}`,
    handler: jsonLimitResponse('A reset link was already requested several times for this account. Check your inbox, or try again in an hour.'),
  }),
  rateLimit({
    ...COMMON,
    windowMs,
    limit: perIp,
    handler: jsonLimitResponse('Too many reset requests from this network. Please try again later.'),
  }),
];

/** Reset tokens are 256-bit, so guessing is hopeless; this just caps wasted work. */
const createResetPasswordLimiter = ({ limit = 30, windowMs = WINDOW_MS } = {}) => rateLimit({
  ...COMMON,
  windowMs,
  limit,
  skipSuccessfulRequests: true,
  handler: jsonLimitResponse('Too many attempts. Please wait 15 minutes and try again.'),
});

const loginLimiter = createLoginLimiters();
const changePasswordLimiter = createChangePasswordLimiter();
const apiLimiter = createApiLimiter();
const forgotPasswordLimiters = createForgotPasswordLimiters();
const resetPasswordLimiter = createResetPasswordLimiter();

module.exports = {
  loginLimiter,
  changePasswordLimiter,
  apiLimiter,
  forgotPasswordLimiters,
  resetPasswordLimiter,
  createLoginLimiters,
  createForgotPasswordLimiters,
  createResetPasswordLimiter,
  createChangePasswordLimiter,
  createApiLimiter,
};
