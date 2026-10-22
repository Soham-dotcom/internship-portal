/**
 * Rate limits that survive a campus NAT (ROLE_ACCESS_PLAN R7).
 *
 * Every request in these tests comes from the same IP, exactly like hundreds of
 * students on college Wi-Fi. The limits are built from the real factories with
 * small numbers so the tests stay fast.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'test-secret-do-not-use-in-production';

const {
  createLoginLimiters, createApiLimiter, createChangePasswordLimiter,
} = require('../middleware/rateLimit');

const signIn = (perAccount, perIp) => {
  const app = express();
  app.use(express.json());
  // Stand-in for the login route: 'ok' is the right password for everyone.
  app.post('/login', createLoginLimiters({ perAccount, perIp }), (req, res) => (
    req.body.password === 'ok' ? res.json({ success: true }) : res.status(401).json({ success: false })
  ));
  return (username, password = 'wrong') => request(app).post('/login').send({ username, password });
};

describe('login limiter: per IP + username, with an IP ceiling', () => {
  it('blocks guessing one account without blocking the next person on the same network', async () => {
    const attempt = signIn(3, 100);
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      expect((await attempt('alice')).status).toBe(401);
    }
    expect((await attempt('alice')).status).toBe(429);
    expect((await attempt('bob')).status).toBe(401); // same IP, different person: not blocked
  });

  it('treats letter case and spaces in the username as the same account', async () => {
    const attempt = signIn(2, 100);
    await attempt('alice');
    await attempt(' ALICE ');
    expect((await attempt('Alice')).status).toBe(429);
  });

  it('still caps one IP trying many accounts (password spraying)', async () => {
    const attempt = signIn(100, 4);
    for (const name of ['a', 'b', 'c', 'd']) {
      // eslint-disable-next-line no-await-in-loop
      expect((await attempt(name)).status).toBe(401);
    }
    expect((await attempt('e')).status).toBe(429);
  });

  it('never counts successful sign-ins', async () => {
    const attempt = signIn(2, 2);
    for (let i = 0; i < 10; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      expect((await attempt('alice', 'ok')).status).toBe(200);
    }
  });
});

describe('API limiter: per signed-in user, per IP only when anonymous', () => {
  const app = express();
  app.use(createApiLimiter({ perUser: 3, perIp: 2 }));
  app.get('/x', (req, res) => res.json({ ok: true }));
  const token = (sub) => jwt.sign({ sub }, process.env.JWT_SECRET);
  const get = (auth) => {
    const r = request(app).get('/x');
    return auth ? r.set('Authorization', `Bearer ${auth}`) : r;
  };

  it('gives each signed-in user their own allowance on a shared IP', async () => {
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      expect((await get(token('student-1'))).status).toBe(200);
    }
    expect((await get(token('student-1'))).status).toBe(429);
    expect((await get(token('student-2'))).status).toBe(200);
  });

  it('limits anonymous callers per IP, and a forged token counts as anonymous', async () => {
    const forged = jwt.sign({ sub: 'someone' }, 'attacker-key');
    expect((await get()).status).toBe(200);
    expect((await get(forged)).status).toBe(200);
    expect((await get()).status).toBe(429);
    expect((await get(forged)).status).toBe(429);
  });
});

describe('change-password limiter: per account', () => {
  it('limits wrong current-password guesses per account, not per network', async () => {
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.user = { id: req.headers['x-user'] }; next(); });
    app.post('/change', createChangePasswordLimiter({ limit: 2 }), (req, res) => res.status(400).json({ success: false }));
    const change = (user) => request(app).post('/change').set('x-user', user).send({});

    await change('a');
    await change('a');
    expect((await change('a')).status).toBe(429);
    expect((await change('b')).status).toBe(400);
  });
});
