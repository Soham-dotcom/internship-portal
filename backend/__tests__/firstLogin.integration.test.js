/**
 * First sign-in with a temporary password (ROLE_ACCESS_PLAN R5), through the real
 * login route, the real per-request account check and the real route chain.
 *
 * Until the temporary password is changed, the token opens GET /api/me and nothing
 * else (change-password and logout live under /api/auth and keep working).
 */
const express = require('express');
const request = require('supertest');
const { tokenOf } = require('../testHelpers/sessionToken');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = 'test-secret-do-not-use-in-production';
process.env.ACADEMIC_YEARS = '2025,2026';
process.env.SHARED_DB_NAME = 'test-common';
process.env.YEAR_DB_PREFIX = 'test-year-';
process.env.MAIL_CREDENTIALS_SECRET = process.env.MAIL_CREDENTIALS_SECRET || 'test-mail-secret';

const { getSharedDb } = require('../db/connection');
const { getUserModel } = require('../models/User');
const { authRequired } = require('../middleware/auth');
const { mountProtectedApi } = require('../routes');
const { errorHandler } = require('../middleware/errorHandler');
const authRoutes = require('../routes/auth');

jest.setTimeout(120000);

const TEMP = 'Kq7mXp3rTn9wHb2z';
const PASS = 'correct horse battery staple';
const NEW_PASS = 'a brand new long passphrase';

const app = (() => {
  const a = express();
  a.use(express.json());
  a.use('/api/auth', authRoutes);
  mountProtectedApi(a, { authRequired });
  a.use(errorHandler);
  return a;
})();

const login = (username, password, year = '2026') => {
  const body = { username, password };
  if (year !== undefined) body.year = year;
  return request(app).post('/api/auth/login').send(body);
};
const withToken = (token) => {
  const h = { Authorization: `Bearer ${token}` };
  return {
    get: (u) => request(app).get(u).set(h),
    post: (u, body = {}) => request(app).post(u).set(h).send(body),
  };
};

let mongo;
let User;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  User = getUserModel(getSharedDb());
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});
beforeEach(async () => {
  await User.deleteMany({});
  const [temp, pass] = await Promise.all([bcrypt.hash(TEMP, 4), bcrypt.hash(PASS, 4)]);
  await User.create([
    {
      username: '2022300001', passwordHash: temp, role: 'student', link: { uid: '2022300001' },
      allowedYears: ['2026'], mustChangePassword: true,
    },
    {
      username: 'lead@company.com', passwordHash: pass, role: 'external_evaluator',
      link: { email: 'lead@company.com' }, allowedYears: ['2025', '2026'],
    },
    { username: 'alice', passwordHash: pass, role: 'admin' },
    { username: 'helper', passwordHash: pass, role: 'staff' },
  ]);
});

describe('sign-in tells the client a change is required', () => {
  it('reports mustChangePassword for a provisioned account, and not for others', async () => {
    expect((await login('2022300001', TEMP)).body.data.mustChangePassword).toBe(true);
    expect((await login('alice', PASS)).body.data.mustChangePassword).toBe(false);
  });
});

describe('until the temporary password is changed', () => {
  it('GET /api/me works and says so', async () => {
    const token = tokenOf(await login('2022300001', TEMP));
    const res = await withToken(token).get('/api/me');
    expect(res.status).toBe(200);
    expect(res.body.data.mustChangePassword).toBe(true);
  });

  it('everything else answers 403 PASSWORD_CHANGE_REQUIRED', async () => {
    const token = tokenOf(await login('2022300001', TEMP));
    for (const url of ['/api/me/internship', '/api/me/weekly-reports', '/api/internships']) {
      // eslint-disable-next-line no-await-in-loop
      const res = await withToken(token).get(url);
      expect({ url, status: res.status, code: res.body.code })
        .toEqual({ url, status: 403, code: 'PASSWORD_CHANGE_REQUIRED' });
    }
  });

  it('changing the password clears the requirement, ends the old session, and the new one works', async () => {
    const token = tokenOf(await login('2022300001', TEMP));
    const changed = await withToken(token).post('/api/auth/change-password', { currentPassword: TEMP, newPassword: NEW_PASS });
    expect(changed.status).toBe(200);
    expect((await withToken(token).get('/api/me')).status).toBe(401);

    const again = await login('2022300001', NEW_PASS);
    expect(again.body.data.mustChangePassword).toBe(false);
    expect((await withToken(tokenOf(again)).get('/api/me')).body.data.mustChangePassword).toBe(false);
  });

  it('logout still works', async () => {
    const token = tokenOf(await login('2022300001', TEMP));
    expect((await withToken(token).post('/api/auth/logout')).status).toBe(200);
  });
});

describe('an admin password reset also forces a change', () => {
  it('the reset password works once, then must be replaced', async () => {
    const admin = tokenOf(await login('alice', PASS));
    const helper = await User.findOne({ username: 'helper' }).lean();
    const reset = await withToken(admin).post(`/api/users/${helper._id}/reset-password`, { newPassword: 'office handed this out' });
    expect(reset.status).toBe(200);

    const signedIn = await login('helper', 'office handed this out');
    expect(signedIn.body.data.mustChangePassword).toBe(true);
    const blocked = await withToken(tokenOf(signedIn)).get('/api/year-settings');
    expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });
});

describe('sign-in conveniences for students and evaluators', () => {
  it('evaluators can type their email in any letter case', async () => {
    const res = await login('Lead@Company.COM', PASS);
    expect(res.status).toBe(200);
    expect(res.body.data.username).toBe('lead@company.com');
  });

  it('the year is optional: it defaults to the latest year the account may open', async () => {
    expect((await login('2022300001', TEMP, undefined)).body.data.year).toBe('2026');
    expect((await login('lead@company.com', PASS, undefined)).body.data.year).toBe('2026');
    expect((await login('alice', PASS, undefined)).body.data.year).toBe('2026');
  });

  it('a year the account may not open is still refused', async () => {
    expect((await login('2022300001', TEMP, '2025')).status).toBe(403);
  });
});
