/**
 * Password-reset building blocks (ROLE_ACCESS_PLAN R6): pure, no database or mail.
 */
const crypto = require('crypto');
const {
  createResetToken, hashResetToken, resetLink, resetEmail, RESET_TTL_MINUTES,
} = require('../utils/passwordReset');

describe('reset tokens', () => {
  it('are long, URL-safe and unique', () => {
    const tokens = new Set();
    for (let i = 0; i < 500; i += 1) {
      const { token } = createResetToken();
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes, base64url
      tokens.add(token);
    }
    expect(tokens.size).toBe(500);
  });

  it('are stored only as a SHA-256 hash, which the token alone reproduces', () => {
    const { token, tokenHash } = createResetToken();
    expect(tokenHash).toBe(crypto.createHash('sha256').update(token).digest('hex'));
    expect(hashResetToken(token)).toBe(tokenHash);
    expect(tokenHash).not.toContain(token);
  });

  it('last 30 minutes', () => {
    expect(RESET_TTL_MINUTES).toBe(30);
  });
});

describe('reset link', () => {
  const saved = process.env.FRONTEND_URL;
  afterEach(() => { process.env.FRONTEND_URL = saved; });

  it('points at the configured frontend, never at anything taken from the request', () => {
    process.env.FRONTEND_URL = 'https://portal.example.com/';
    expect(resetLink('abc_DEF-123')).toBe('https://portal.example.com/reset-password?token=abc_DEF-123');
  });

  it('falls back to the local frontend in development', () => {
    delete process.env.FRONTEND_URL;
    expect(resetLink('t')).toBe('http://localhost:3000/reset-password?token=t');
  });
});

describe('reset email', () => {
  it('contains the link and the expiry, in text and HTML', () => {
    const mail = resetEmail({ name: 'Asha', link: 'https://x/reset-password?token=t' });
    expect(mail.subject).toMatch(/reset/i);
    for (const body of [mail.text, mail.html]) {
      expect(body).toContain('https://x/reset-password?token=t');
      expect(body).toContain('30 minutes');
    }
  });

  it('escapes the name in HTML (names come from imported sheets)', () => {
    const mail = resetEmail({ name: '<img src=x onerror=alert(1)>', link: 'https://x' });
    expect(mail.html).not.toContain('<img');
    expect(mail.html).toContain('&lt;img');
  });
});
