/**
 * Publishing results and a student's own results (ROLE_ACCESS_PLAN T9).
 * Marks reach students only after an admin publishes, independent of the year lock.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = 'test-secret-do-not-use-in-production';
process.env.ACADEMIC_YEARS = '2025,2026';
process.env.SHARED_DB_NAME = 'test-common';
process.env.YEAR_DB_PREFIX = 'test-year-';
process.env.MAIL_CREDENTIALS_SECRET = process.env.MAIL_CREDENTIALS_SECRET || 'test-mail-secret';

const { createAuthRequired } = require('../middleware/auth');
const { mountProtectedApi } = require('../routes');
const { errorHandler } = require('../middleware/errorHandler');
const { getYearDb, getSharedDb } = require('../db/connection');
const { getInternshipModel } = require('../models/Internship');
const { getEvaluationSettingsModel } = require('../models/EvaluationSettings');
const { getYearSettingsModel } = require('../models/YearSettings');
const { getAuditLogModel } = require('../models/AuditLog');

jest.setTimeout(120000);

const base = { status: 'active', allowedYears: [], tokenVersion: 0 };
const USERS = {
  asha: { ...base, _id: 'asha', username: '2022300001', role: 'student', link: { uid: '2022300001' } },
  rohan: { ...base, _id: 'rohan', username: '2022300002', role: 'student', link: { uid: '2022300002' } },
  admin1: { ...base, _id: 'admin1', username: 'root', role: 'admin' },
  staff1: { ...base, _id: 'staff1', username: 'helper', role: 'staff' },
  lead: { ...base, _id: 'lead', username: 'lead@company.com', role: 'external_evaluator', link: { email: 'lead@company.com' } },
};

const app = (() => {
  const a = express();
  a.use(express.json());
  mountProtectedApi(a, { authRequired: createAuthRequired({ findUser: async (id) => USERS[id] || null }) });
  a.use(errorHandler);
  return a;
})();
const as = (id) => {
  const h = { Authorization: `Bearer ${jwt.sign({ sub: id, year: '2026', tv: 0 }, process.env.JWT_SECRET)}` };
  return {
    get: (u) => request(app).get(u).set(h),
    post: (u, body = {}) => request(app).post(u).set(h).send(body),
  };
};
const publish = (published, who = 'admin1') => as(who).post('/api/year-settings/publish-results', { published });

let mongo;
let YearSettings;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const db = getYearDb('2026');
  YearSettings = getYearSettingsModel(db);
  await getEvaluationSettingsModel(db).create({ key: 'default', totalWeeks: 8 });
  await getInternshipModel(db).create([
    {
      uid: '2022300001', name: 'Asha Patil', meeting_attended: 1, weekly_reports_completed: 7, final_report_submitted: 1,
      external_marks: 80, external_viva_marks: 33, internal_viva_marks: 30,
    },
    // Industry marks not entered yet (0): no final score.
    {
      uid: '2022300002', name: 'Rohan Shah', meeting_attended: 1, weekly_reports_completed: 8, final_report_submitted: 1,
      external_marks: 0, external_viva_marks: 20, internal_viva_marks: 20,
    },
  ]);
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});
beforeEach(async () => {
  await YearSettings.deleteMany({});
});

describe('before results are published', () => {
  it('a student gets 403 RESULTS_NOT_PUBLISHED', async () => {
    const res = await as('asha').get('/api/me/results');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('RESULTS_NOT_PUBLISHED');
    expect(JSON.stringify(res.body)).not.toMatch(/80|33|30/);
  });
});

describe('publishing', () => {
  it('is for admins only', async () => {
    expect((await publish(true, 'staff1')).status).toBe(403);
  });

  it('needs an explicit true or false', async () => {
    expect((await as('admin1').post('/api/year-settings/publish-results', { published: 'yes' })).status).toBe(400);
  });

  it('records when and by whom, shows in the year settings, and is audited', async () => {
    const res = await publish(true);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ resultsPublished: true, resultsPublishedBy: 'root' });
    expect((await as('staff1').get('/api/year-settings')).body.data.resultsPublished).toBe(true);

    let entry = null;
    for (let i = 0; i < 150 && !entry; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      entry = await getAuditLogModel(getSharedDb()).findOne({ action: 'year.results-publish', 'details.published': true }).lean();
      // eslint-disable-next-line no-await-in-loop
      if (!entry) await new Promise((r) => setTimeout(r, 30));
    }
    expect(entry.details).toMatchObject({ published: true });
  });

  it('works on a locked year (lock first, then publish is the normal order)', async () => {
    await YearSettings.create({ key: 'default', locked: true, lockedAt: new Date(), lockedBy: 'root' });
    expect((await publish(true)).status).toBe(200);
  });
});

describe('after publishing', () => {
  beforeEach(async () => { await publish(true); });

  it('a student sees their own components and the server-calculated final score', async () => {
    const res = await as('asha').get('/api/me/results');
    expect(res.status).toBe(200);
    expect(res.body.data.finalScore).toBe(86.2);
    expect(res.body.data.publishedAt).toBeTruthy();
    expect(res.body.data.components.find((c) => c.key === 'weekly_reports_completed'))
      .toEqual({ key: 'weekly_reports_completed', label: 'Weekly reports', mark: 7, outOf: 8, percent: 88, weight: 30 });
  });

  it('a student with a component not entered gets no final score yet', async () => {
    const res = await as('rohan').get('/api/me/results');
    expect(res.status).toBe(200);
    expect(res.body.data.finalScore).toBeNull();
    expect(JSON.stringify(res.body)).not.toContain('Asha');
  });

  it('withdrawing hides results again', async () => {
    await publish(false);
    expect((await as('asha').get('/api/me/results')).body.code).toBe('RESULTS_NOT_PUBLISHED');
  });

  it('is for students only', async () => {
    expect((await as('lead').get('/api/me/results')).status).toBe(403);
    expect((await as('staff1').get('/api/me/results')).status).toBe(403);
  });
});
