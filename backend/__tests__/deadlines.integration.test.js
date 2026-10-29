/**
 * Deadlines (roadmap 6.2 / ROLE_ACCESS_PLAN T16c): the office sets due dates; the
 * student's progress tracker and the evaluator's groups show them, and anything
 * overdue becomes "needs attention".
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
const { getYearDb } = require('../db/connection');
const { getInternshipModel } = require('../models/Internship');
const { getGroupModel } = require('../models/Group');
const { getMentorModel } = require('../models/Mentor');
const { getEvaluationSettingsModel } = require('../models/EvaluationSettings');
const { getYearSettingsModel } = require('../models/YearSettings');

jest.setTimeout(120000);

const base = { status: 'active', allowedYears: [], tokenVersion: 0 };
const USERS = {
  staff1: { ...base, _id: 'staff1', username: 'helper', role: 'staff' },
  asha: { ...base, _id: 'asha', username: '2022300001', role: 'student', link: { uid: '2022300001' } },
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
    put: (u, body) => request(app).put(u).set(h).send(body),
  };
};
const setDeadlines = (deadlines) => as('staff1').put('/api/year-settings/deadlines', { deadlines });
const step = (res, key) => res.body.data.steps.find((s) => s.key === key);

let mongo;
let YearSettings;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const db = getYearDb('2026');
  YearSettings = getYearSettingsModel(db);
  await getEvaluationSettingsModel(db).create({ key: 'default', totalWeeks: 4 });
  const [asha] = await getInternshipModel(db).create([{
    uid: '2022300001', name: 'Asha Patil', weekly_report_data: { week1: 'done' }, weekly_reports_completed: 1,
  }]);
  const [lead] = await getMentorModel(db).create([{ name: 'Lead', email: 'lead@company.com' }]);
  await getGroupModel(db).create({ name: 'Group 7', students: [asha._id], externalMentor: lead._id });
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});
beforeEach(async () => { await YearSettings.deleteMany({}); });

describe('PUT /api/year-settings/deadlines (office)', () => {
  it('sets, shows and removes due dates', async () => {
    const res = await setDeadlines({ week2: '2026-02-01', finalReport: '2026-05-30', marks: '2026-06-05' });
    expect(res.status).toBe(200);
    expect(res.body.data.deadlines).toEqual({
      week2: '2026-02-01T00:00:00.000Z', finalReport: '2026-05-30T00:00:00.000Z', marks: '2026-06-05T00:00:00.000Z',
    });
    await setDeadlines({ marks: null });
    const view = await as('staff1').get('/api/year-settings');
    expect(Object.keys(view.body.data.deadlines).sort()).toEqual(['finalReport', 'week2']);
  });

  it('refuses unknown deadlines and bad dates, changing nothing', async () => {
    await setDeadlines({ week2: '2026-02-01' });
    for (const bad of [{ week99: '2026-02-01' }, { passport: '2026-02-01' }, { week2: '2026-02-31' }, { __proto__: '2026-01-01' }, 'x']) {
      // eslint-disable-next-line no-await-in-loop
      expect((await setDeadlines(bad)).status).toBe(400);
    }
    expect((await as('staff1').get('/api/year-settings')).body.data.deadlines).toEqual({ week2: '2026-02-01T00:00:00.000Z' });
  });

  it('is closed to students and evaluators', async () => {
    expect((await as('asha').put('/api/year-settings/deadlines', { deadlines: { week2: '2026-02-01' } })).status).toBe(403);
  });
});

describe('deadlines reach students and evaluators', () => {
  it('the progress tracker shows the next due date, and an overdue item needs attention', async () => {
    // Week 2 already passed and is missing; week 3 is due in the future; week 1 was submitted.
    await setDeadlines({ week1: '2020-01-01', week2: '2020-01-08', week3: '2099-01-15', joiningLetter: '2099-02-01' });
    const res = await as('asha').get('/api/me/progress');
    expect(step(res, 'weeklyReports')).toMatchObject({ status: 'attention', dueAt: '2020-01-08T00:00:00.000Z' });
    expect(step(res, 'weeklyReports').detail).toMatch(/Week 2 was due on 2020-01-08/);
    expect(step(res, 'documents')).toMatchObject({ status: 'todo', dueAt: '2099-02-01T00:00:00.000Z' });
  });

  it('nothing overdue: the earliest upcoming due date is shown', async () => {
    await setDeadlines({ week2: '2099-01-08', week3: '2099-01-15' });
    const res = await as('asha').get('/api/me/progress');
    expect(step(res, 'weeklyReports')).toMatchObject({ status: 'in_progress', dueAt: '2099-01-08T00:00:00.000Z' });
  });

  it('evaluators see when their marks are due', async () => {
    await setDeadlines({ marks: '2026-06-05' });
    const res = await as('lead').get('/api/me/groups');
    expect(res.body.data.marksDueAt).toBe('2026-06-05T00:00:00.000Z');
  });
});
