/**
 * httpOnly cookie sessions (ROLE_ACCESS_PLAN T17): the browser never sees the token,
 * and cookie-authenticated writes need the CSRF header.
 */
const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = 'test-secret-do-not-use-in-production';
process.env.ACADEMIC_YEARS = '2025,2026';
process.env.SHARED_DB_NAME = 'test-common';

const { getSharedDb } = require('../db/connection');
const { getUserModel } = require('../models/User');
const { authRequired, requireYearAccess } = require('../middleware/auth');
const authRoutes = require('../routes/auth');
const {
  SESSION_COOKIE, CSRF_HEADER, sessionCookieOptions, readSessionToken,
} = require('../utils/sessionCookie');

jest.setTimeout(120000);

let mongo;
let User;
const PASSWORD = 'correct horse battery staple';

const buildApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes);
  app.use('/api', authRequired, requireYearAccess);
  app.get('/api/thing', (req, res) => res.json({ user: req.user.username }));
  app.post('/api/thing', (req, res) => res.json({ saved: true }));
  return app;
};

const login = (app) => request(app).post('/api/auth/login').send({ username: 'alice', password: PASSWORD, year: '2026' });
const sessionCookieOf = (res) => (res.headers['set-cookie'] || []).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
const cookiePair = (res) => sessionCookieOf(res).split(';')[0];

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
  await User.create({ username: 'alice', passwordHash: await bcrypt.hash(PASSWORD, 4), role: 'admin' });
});

describe('sign-in sets an httpOnly cookie', () => {
  it('sets HttpOnly, SameSite=Lax, Path=/api and never puts the token in the body', async () => {
    const res = await login(buildApp());
    expect(res.status).toBe(200);
    const cookie = sessionCookieOf(res);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\/api/i);
    expect(cookie).toMatch(/Max-Age=43200/i);
    expect(res.body.data.token).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(cookiePair(res).split('=')[1]);
    expect(new Date(res.body.data.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('the cookie alone authenticates a read', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/thing').set('Cookie', cookiePair(await login(app)));
    expect(res.status).toBe(200);
    expect(res.body.user).toBe('alice');
  });
});

describe('CSRF: cookie-authenticated writes need the header', () => {
  it('refuses a write that carries only the cookie (what another site could trigger)', async () => {
    const app = buildApp();
    const res = await request(app).post('/api/thing').set('Cookie', cookiePair(await login(app))).send({});
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CSRF_CHECK_FAILED');
  });

  it('accepts the write with the header', async () => {
    const app = buildApp();
    const res = await request(app).post('/api/thing')
      .set('Cookie', cookiePair(await login(app))).set(CSRF_HEADER, '1').send({});
    expect(res.status).toBe(200);
  });

  it('does not need the header for a Bearer token (browsers never attach it on their own)', async () => {
    const app = buildApp();
    const token = cookiePair(await login(app)).split('=')[1];
    const res = await request(app).post('/api/thing').set('Authorization', `Bearer ${token}`).send({});
    expect(res.status).toBe(200);
  });
});

describe('signing out clears the cookie', () => {
  it('clears it and the old cookie stops working', async () => {
    const app = buildApp();
    const cookie = cookiePair(await login(app));
    const out = await request(app).post('/api/auth/logout').set('Cookie', cookie).set(CSRF_HEADER, '1');
    expect(out.status).toBe(200);
    expect(sessionCookieOf(out)).toMatch(/Expires=Thu, 01 Jan 1970/i);
    expect((await request(app).get('/api/thing').set('Cookie', cookie)).status).toBe(401);
  });

  it('clears a stale cookie even when the session has already ended', async () => {
    const out = await request(buildApp()).post('/api/auth/logout').set('Cookie', `${SESSION_COOKIE}=expired.junk.token`);
    expect(out.status).toBe(401);
    expect(sessionCookieOf(out)).toMatch(/Expires=Thu, 01 Jan 1970/i);
  });

  it('a password change clears it too', async () => {
    const app = buildApp();
    const res = await request(app).post('/api/auth/change-password')
      .set('Cookie', cookiePair(await login(app))).set(CSRF_HEADER, '1')
      .send({ currentPassword: PASSWORD, newPassword: 'a brand new long phrase here' });
    expect(res.status).toBe(200);
    expect(sessionCookieOf(res)).toMatch(/Expires=Thu, 01 Jan 1970/i);
  });
});

describe('sessionCookie helpers', () => {
  it('is Secure in production only (http://localhost in development)', () => {
    expect(sessionCookieOptions({ production: true }).secure).toBe(true);
    expect(sessionCookieOptions({ production: false }).secure).toBe(false);
  });

  it('reads the session cookie among others, and nothing when it is absent', () => {
    expect(readSessionToken({ headers: { cookie: `a=1; ${SESSION_COOKIE}=abc.def.ghi; b=2` } })).toBe('abc.def.ghi');
    expect(readSessionToken({ headers: { cookie: 'a=1' } })).toBeNull();
    expect(readSessionToken({ headers: {} })).toBeNull();
  });
});
