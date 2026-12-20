const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const {
  setupTestDb,
  resetTestDb,
  teardownTestDb,
  waitForAudit,
} = require('../testHelpers/postgresTestDb');

process.env.JWT_SECRET = 'test-secret-do-not-use-in-production';
process.env.ACADEMIC_YEARS = '2025,2026';
process.env.MAIL_CREDENTIALS_SECRET = process.env.MAIL_CREDENTIALS_SECRET || 'test-mail-secret';

const { createAuthRequired } = require('../middleware/auth');
const { mountProtectedApi, OFFICE_ROUTERS } = require('../routes');
const { errorHandler } = require('../middleware/errorHandler');

const USERS = {
  admin1: { _id: 'admin1', username: 'root', role: 'admin', status: 'active', allowedYears: [], tokenVersion: 0 },
  staff1: { _id: 'staff1', username: 'helper', role: 'staff', status: 'active', allowedYears: [], tokenVersion: 0 },
  student1: { _id: 'student1', username: '2022300001', role: 'student', status: 'active', allowedYears: ['2026'], tokenVersion: 0 },
  internal1: { _id: 'internal1', username: 'prof@spit.ac.in', role: 'internal_examiner', status: 'active', allowedYears: [], tokenVersion: 0 },
  external1: { _id: 'external1', username: 'lead@company.com', role: 'external_evaluator', status: 'active', allowedYears: [], tokenVersion: 0 },
};

const app = (() => {
  const a = express();
  a.use(express.json());
  mountProtectedApi(a, { authRequired: createAuthRequired({ findUser: async (id) => USERS[id] || null }) });
  a.use(errorHandler);
  return a;
})();

const tokenFor = (id) => jwt.sign({ sub: id, year: '2026', tv: 0 }, process.env.JWT_SECRET, { expiresIn: '1h' });
const as = (id) => {
  const headers = { Authorization: `Bearer ${tokenFor(id)}` };
  return {
    get: (url) => request(app).get(url).set(headers),
    post: (url) => request(app).post(url).set(headers).send({}),
    put: (url) => request(app).put(url).set(headers).send({}),
    del: (url) => request(app).delete(url).set(headers),
  };
};

beforeAll(async () => {
  await setupTestDb();
});
afterAll(async () => {
  await teardownTestDb();
});
beforeEach(async () => {
  await resetTestDb();
});

const SELF_SERVICE = ['student1', 'internal1', 'external1'];

describe('self-service roles are refused every office router', () => {
  it('has office routers to protect (sanity check on the list itself)', () => {
    expect(OFFICE_ROUTERS.length).toBeGreaterThanOrEqual(13);
  });

  for (const id of SELF_SERVICE) {
    it(`${USERS[id].role}: 403 FORBIDDEN on every office router, for reads and writes`, async () => {
      for (const { path } of OFFICE_ROUTERS) {
        for (const method of ['get', 'post', 'put', 'del']) {
          // eslint-disable-next-line no-await-in-loop
          const res = await as(id)[method](`/api${path}`);
          expect({ path, method, status: res.status, code: res.body.code })
            .toEqual({ path, method, status: 403, code: 'FORBIDDEN' });
        }
      }
    });
  }

  it('cannot slip past with a different letter case', async () => {
    const res = await as('student1').get('/api/INTERNSHIPS');
    expect(res.status).toBe(403);
  });

  it('cannot reach an office router through a dot segment under /me', async () => {
    const res = await as('student1').get('/api/me/../internships');
    expect([403, 404]).toContain(res.status);
    expect(res.body.data).toBeUndefined();
  });

  it('records refused attempts in the audit log', async () => {
    await as('student1').get('/api/users');
    const entry = await waitForAudit('access.refused', (e) => e.actorUsername === '2022300001');
    expect(entry).toMatchObject({ actorRole: 'student', statusCode: 403, path: '/api/users' });
  });
});

describe('everyone else is unaffected', () => {
  it('office roles still reach office routers', async () => {
    const res = await as('staff1').get('/api/year-settings');
    expect(res.status).toBe(200);
  });

  it('self-service roles are not refused /api/me by the gate', async () => {
    for (const id of SELF_SERVICE) {
      // eslint-disable-next-line no-await-in-loop
      const res = await as(id).get('/api/me');
      expect(res.status).not.toBe(403);
    }
  });

  it('an unauthenticated caller still gets 401, not 403', async () => {
    const res = await request(app).get('/api/internships');
    expect(res.status).toBe(401);
  });
});
