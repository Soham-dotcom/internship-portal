/**
 * Password-reset links (ROLE_ACCESS_PLAN R6).
 *
 * The link carries a 256-bit random token; the database keeps only its SHA-256
 * hash, so a stolen copy of the users collection can't be used to reset anyone.
 * (SHA-256, not bcrypt: the token is random and long, so it can't be guessed,
 * and a fast hash lets the server find the matching account directly.)
 */
const crypto = require('crypto');

const RESET_TTL_MINUTES = 30;

const hashResetToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

const createResetToken = () => {
  const token = crypto.randomBytes(32).toString('base64url');
  return {
    token,
    tokenHash: hashResetToken(token),
    expiresAt: new Date(Date.now() + RESET_TTL_MINUTES * 60 * 1000),
  };
};

/**
 * The link's address comes from configuration only. Building it from the request's
 * Host header would let an attacker trigger a reset email whose link points at
 * their own site, and collect the token when the victim clicks it.
 */
const resetLink = (token) => {
  const base = String(process.env.FRONTEND_URL || 'http://localhost:3000').trim().replace(/\/+$/, '');
  return `${base}/reset-password?token=${encodeURIComponent(token)}`;
};

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const resetEmail = ({ name, link }) => {
  const greeting = name ? `Hello ${name},` : 'Hello,';
  return {
    subject: 'Reset your SPIT Internship Portal password',
    text: [
      greeting,
      '',
      'Someone (hopefully you) asked to reset your password for the SPIT Internship Portal.',
      `Open this link within ${RESET_TTL_MINUTES} minutes to choose a new one. It works once:`,
      '',
      link,
      '',
      "If you didn't ask for this, ignore this email: your password stays the same.",
    ].join('\n'),
    html: `<p>${escapeHtml(greeting)}</p>
<p>Someone (hopefully you) asked to reset your password for the SPIT Internship Portal.
Open this link within ${RESET_TTL_MINUTES} minutes to choose a new one. It works once:</p>
<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>
<p>If you didn't ask for this, ignore this email: your password stays the same.</p>`,
  };
};

module.exports = {
  RESET_TTL_MINUTES,
  createResetToken,
  hashResetToken,
  resetLink,
  resetEmail,
};
