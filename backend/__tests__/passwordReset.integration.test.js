const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const { tokenOf } = require('../testHelpers/sessionToken');
const {
  setupTestDb,
  resetTestDb,
  teardownTestDb,
  query,
  waitForAudit,
  usersRepo,
} = require('../testHelpers/postgresTestDb');

process.env.JWT_SECRET = 'test-secret-do-not-use-in-production';
process.env.ACADEMIC_YEARS = '2025,2026';
process.env.FRONTEND_URL = 'https://portal.example.com';

jest.mock('../utils/mailer', () => ({ sendSystemMail: jest.fn().mockResolvedValue({}) }));
const { sendSystemMail } = require('../utils/mailer');

const { hashResetToken } = require('../utils/passwordReset');
const { authRequired } = require('../middleware/auth');
const authRoutes = require('../routes/auth');

const OLD = 'the old long passphrase';
const NEW = 'a fresh long passphrase';

const app = (() => {
  const a = express();
  a.use(express.json());
  a.use('/api/auth', authRoutes);
  a.get('/api/session', authRequired, (req, res) => res.json({ ok: true }));
  return a;
})();
const forgot = (username) => request(app).post('/api/auth/forgot-password').send({ username });
const reset = (token, newPassword = NEW) => request(app).post('/api/auth/reset-password').send({ token, newPassword });
const login = (username, password) => request(app).post('/api/auth/login').send({ username, password });

const outcomeFor = async (username) => {
  const entry = await waitForAudit('auth.password-reset-email', (e) => e.details?.username === username, 100);
  if (!entry) throw new Error(`no outcome recorded for ${username}`);
  return entry.details.outcome;
};

const makeUser = async (username) => usersRepo.createUser({
  username, passwordHash: await bcrypt.hash(OLD, 4), role: 'student', email: `${username}@mail.com`, allowedYears: ['2026'],
});
const tokenFromMail = () => {
  const { text } = sendSystemMail.mock.calls.at(-1)[0];
  return new URL(text.match(/https:\/\/\S+/)[0]).searchParams.get('token');
};

beforeAll(async () => {
  await setupTestDb();
});
afterAll(async () => {
  await teardownTestDb();
});
beforeEach(async () => {
  sendSystemMail.mockClear();
  await resetTestDb();
  const hash = await bcrypt.hash(OLD, 4);
  await usersRepo.createUser({ username: 'asha', passwordHash: hash, role: 'student', email: 'asha@mail.com', allowedYears: ['2026'], mustChangePassword: true });
  await usersRepo.createUser({ username: 'noemail', passwordHash: hash, role: 'student', allowedYears: ['2026'] });
  await usersRepo.createUser({ username: 'gone', passwordHash: hash, role: 'staff', email: 'gone@mail.com', status: 'disabled' });
  const locked = await usersRepo.createUser({ username: 'locked', passwordHash: hash, role: 'staff', email: 'locked@mail.com' });
  await usersRepo.updateUserAccount(locked._id, { lockUntil: new Date(Date.now() + 600000) });
});

describe('POST /api/auth/forgot-password', () => {
  it('answers identically whether or not the account exists (no enumeration)', async () => {
    const real = await forgot('asha');
    const fake = await forgot('nobody-here');
    expect(real.status).toBe(200);
    expect(fake.status).toBe(200);
    expect(fake.body).toEqual(real.body);
    expect(await outcomeFor('nobody-here')).toBe('no-account');
  });

  it('emails a link to the account address and stores only the token hash, expiring in 30 minutes', async () => {
    await forgot('asha');
    expect(await outcomeFor('asha')).toBe('sent');
    expect(sendSystemMail).toHaveBeenCalledTimes(1);
    expect(sendSystemMail.mock.calls[0][0].to).toBe('asha@mail.com');

    const token = tokenFromMail();
    const stored = (await usersRepo.findUserByUsername('asha')).passwordReset;
    expect(stored.tokenHash).toBe(hashResetToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    const minutes = (new Date(stored.expiresAt) - Date.now()) / 60000;
    expect(minutes).toBeGreaterThan(29);
    expect(minutes).toBeLessThanOrEqual(30);
  });

  it('sends nothing for an account without an email, or a disabled one', async () => {
    await forgot('noemail');
    await forgot('gone');
    expect(await outcomeFor('noemail')).toBe('no-email');
    expect(await outcomeFor('gone')).toBe('disabled');
    expect(sendSystemMail).not.toHaveBeenCalled();
  });

  it('a new request replaces the previous link', async () => {
    await makeUser('twice');
    await forgot('twice');
    await outcomeFor('twice');
    const first = tokenFromMail();
    await query('DELETE FROM portal.audit_logs');
    await forgot('twice');
    await outcomeFor('twice');
    expect((await reset(first)).status).toBe(400);
  });

  it('rejects an empty username', async () => {
    expect((await forgot('')).status).toBe(400);
  });

  it('limits repeated requests for one account (no mail-bombing a student)', async () => {
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      expect((await forgot('flood-target')).status).toBe(200);
    }
    expect((await forgot('flood-target')).status).toBe(429);
  });
});

describe('POST /api/auth/reset-password', () => {
  const linkFor = async (username) => {
    await forgot(username);
    await outcomeFor(username);
    return tokenFromMail();
  };

  it('sets the new password, ends old sessions, clears must-change and the lockout', async () => {
    const session = tokenOf(await login('asha', OLD));
    const token = await linkFor('asha');

    const res = await reset(token);
    expect(res.status).toBe(200);
    expect((await request(app).get('/api/session').set('Authorization', `Bearer ${session}`)).status).toBe(401);

    const signedIn = await login('asha', NEW);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.data.mustChangePassword).toBe(false);
    expect((await usersRepo.findUserByUsername('asha')).passwordReset).toBeUndefined();
  });

  it('works once only', async () => {
    await makeUser('once');
    const token = await linkFor('once');
    expect((await reset(token)).status).toBe(200);
    const again = await reset(token, 'yet another long passphrase');
    expect(again.status).toBe(400);
    expect(again.body.code).toBe('VALIDATION_FAILED');
  });

  it('refuses an expired link', async () => {
    const u = await makeUser('late');
    const token = await linkFor('late');
    const current = await usersRepo.findUserByUsername('late');
    await usersRepo.updateUserAccount(u._id, {
      passwordReset: { tokenHash: current.passwordReset.tokenHash, expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await reset(token)).status).toBe(400);
  });

  it('refuses a made-up token', async () => {
    expect((await reset('not-a-real-token')).status).toBe(400);
    expect((await reset(undefined)).status).toBe(400);
  });

  it('a weak password is refused without using up the link', async () => {
    await makeUser('weak');
    const token = await linkFor('weak');
    expect((await reset(token, 'short')).status).toBe(400);
    expect((await reset(token)).status).toBe(200);
  });

  it('unlocks an account locked by failed sign-ins', async () => {
    const token = await linkFor('locked');
    expect((await reset(token)).status).toBe(200);
    expect((await login('locked', NEW)).status).toBe(200);
  });
});
