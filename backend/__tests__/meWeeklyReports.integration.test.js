/**
 * Weekly reports by students (ROLE_ACCESS_PLAN T8): a summary and a link per week,
 * stored where the office's Excel import and viewer already look, with the
 * completed count kept consistent with the import's rule.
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
  staff1: { ...base, _id: 'staff1', username: 'helper', role: 'staff' },
  root: { ...base, _id: 'root', username: 'root', role: 'admin' },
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
const LINK = 'https://drive.google.com/file/d/abc123/view';

let mongo;
let Internship;
let YearSettings;
const asha = () => Internship.findOne({ uid: '2022300001' }).lean();

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const db = getYearDb('2026');
  Internship = getInternshipModel(db);
  YearSettings = getYearSettingsModel(db);
  await getEvaluationSettingsModel(db).create({ key: 'default', totalWeeks: 6 });
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([Internship.deleteMany({}), YearSettings.deleteMany({})]);
  // Most tests are about saving, so every week starts open; the "open weeks" tests close them.
  await YearSettings.create({ key: 'default', openWeeks: [1, 2, 3, 4, 5, 6] });
  // Week 1 arrived earlier through the office's Excel import (text only).
  await Internship.create({
    uid: '2022300001', name: 'Asha Patil', weekly_report_data: { week1: 'Imported summary' }, weekly_reports_completed: 1,
  });
});

describe('GET /api/me/weekly-reports', () => {
  it('lists every week of the year with its summary and link', async () => {
    const res = await as('asha').get('/api/me/weekly-reports');
    expect(res.status).toBe(200);
    expect(res.body.data.totalWeeks).toBe(6);
    expect(res.body.data.weeks).toHaveLength(6);
    expect(res.body.data.weeks[0]).toEqual({ week: 1, summary: 'Imported summary', link: '', open: true });
    expect(res.body.data.weeks[1]).toEqual({ week: 2, summary: '', link: '', open: true });
    expect(res.body.data.locked).toBe(false);
  });
});

describe('PUT /api/me/weekly-reports/:week', () => {
  it('saves the summary and link, and keeps the completed count right', async () => {
    const res = await as('asha').put('/api/me/weekly-reports/2', { summary: '  Built the ETL job.  ', link: LINK });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ week: 2, summary: 'Built the ETL job.', link: LINK, completed: 2 });

    const stored = await asha();
    expect(stored.weekly_report_data).toEqual({ week1: 'Imported summary', week2: 'Built the ETL job.' });
    expect(stored.weekly_report_links).toEqual({ week2: LINK });
    expect(stored.weekly_reports_completed).toBe(2);
  });

  it('stores text starting with "$" as text (not read as a database field reference)', async () => {
    const res = await as('asha').put('/api/me/weekly-reports/2', { summary: '$100 stipend arrived; $weekly_reports_completed', link: LINK });
    expect(res.status).toBe(200);
    expect((await asha()).weekly_report_data.week2).toBe('$100 stipend arrived; $weekly_reports_completed');
  });

  it('editing a week updates it without counting it twice', async () => {
    await as('asha').put('/api/me/weekly-reports/2', { summary: 'First draft', link: LINK });
    const res = await as('asha').put('/api/me/weekly-reports/2', { summary: 'Final', link: `${LINK}?v=2` });
    expect(res.body.data.completed).toBe(2);
    expect((await asha()).weekly_report_data.week2).toBe('Final');
  });

  it('the office viewer sees the links too', async () => {
    await as('asha').put('/api/me/weekly-reports/3', { summary: 'Testing', link: LINK });
    const res = await as('staff1').get('/api/internships/weekly-reports');
    const row = res.body.data.find((s) => s.uid === '2022300001');
    expect(row.weekly_report_links).toEqual({ week3: LINK });
  });

  it('refuses bad input, and saves nothing', async () => {
    const bad = [
      ['0', { summary: 'x', link: LINK }],
      ['7', { summary: 'x', link: LINK }], // beyond the year's 6 weeks
      ['two', { summary: 'x', link: LINK }],
      ['2', { summary: '   ', link: LINK }],
      ['2', { summary: 'x'.repeat(2001), link: LINK }],
      ['2', { summary: 'x' }],
      ['2', { summary: 'x', link: 'http://drive.google.com/x' }],
      ['2', { summary: 'x', link: 'javascript:alert(1)' }],
      ['2', { summary: 'x', link: 'https://user:pass@example.com/x' }],
    ];
    for (const [week, body] of bad) {
      // eslint-disable-next-line no-await-in-loop
      const res = await as('asha').put(`/api/me/weekly-reports/${week}`, body);
      expect({ week, status: res.status, code: res.body.code }).toEqual({ week, status: 400, code: 'VALIDATION_FAILED' });
    }
    expect((await asha()).weekly_report_data).toEqual({ week1: 'Imported summary' });
  });

  it('is refused once the office locks weekly reports, with no override for students', async () => {
    await YearSettings.updateOne({ key: 'default' }, {
      $set: { marksLocks: [{ field: 'weekly_reports_completed', lockedAt: new Date(), lockedBy: 'root' }] },
    });
    const res = await as('asha').put('/api/me/weekly-reports/2', { summary: 'Late', link: LINK });
    expect(res.status).toBe(423);
    expect((await as('asha').get('/api/me/weekly-reports')).body.data.locked).toBe(true);
    expect((await asha()).weekly_report_data.week2).toBeUndefined();
  });

  it('is refused while the year is locked', async () => {
    await YearSettings.updateOne({ key: 'default' }, { $set: { locked: true, lockedAt: new Date(), lockedBy: 'root' } });
    expect((await as('asha').put('/api/me/weekly-reports/2', { summary: 'x', link: LINK })).status).toBe(423);
  });

  it('is recorded in the audit log for the student', async () => {
    await as('asha').put('/api/me/weekly-reports/4', { summary: 'Deployed', link: LINK });
    let entry = null;
    for (let i = 0; i < 150 && !entry; i += 1) {
      // Earlier tests write entries for other weeks, so look for this exact one.
      // eslint-disable-next-line no-await-in-loop
      entry = await getAuditLogModel(getSharedDb())
        .findOne({ action: 'me.weekly-report.submit', 'details.week': 4 }).lean();
      // eslint-disable-next-line no-await-in-loop
      if (!entry) await new Promise((r) => setTimeout(r, 30));
    }
    expect(entry?.details).toMatchObject({ uid: '2022300001', week: 4, action: 'submitted' });
  });

  it('is for students only', async () => {
    expect((await as('lead').get('/api/me/weekly-reports')).status).toBe(403);
    expect((await as('staff1').put('/api/me/weekly-reports/2', { summary: 'x', link: LINK })).status).toBe(403);
  });
});

describe('weeks the admin opens', () => {
  const openOnly = (...weeks) => YearSettings.updateOne({ key: 'default' }, { $set: { openWeeks: weeks } });

  it('marks each week open or closed for the student', async () => {
    await openOnly(3);
    const { weeks } = (await as('asha').get('/api/me/weekly-reports')).body.data;
    expect(weeks.filter((w) => w.open).map((w) => w.week)).toEqual([3]);
  });

  it('accepts a report only for an open week, and refuses other weeks, even editing a submitted one', async () => {
    await openOnly(3);
    expect((await as('asha').put('/api/me/weekly-reports/3', { summary: 'Week three', link: LINK })).status).toBe(200);

    for (const week of ['2', '1']) { // 2 is empty, 1 was already submitted
      // eslint-disable-next-line no-await-in-loop
      const res = await as('asha').put(`/api/me/weekly-reports/${week}`, { summary: 'Sneaky', link: LINK });
      expect({ week, status: res.status, code: res.body.code }).toEqual({ week, status: 403, code: 'WEEK_NOT_OPEN' });
    }
    const stored = await asha();
    expect(stored.weekly_report_data).toEqual({ week1: 'Imported summary', week3: 'Week three' });
  });

  it('nothing is open in a new year until the admin opens a week', async () => {
    await YearSettings.deleteMany({});
    expect((await as('asha').get('/api/me/weekly-reports')).body.data.weeks.some((w) => w.open)).toBe(false);
    expect((await as('asha').put('/api/me/weekly-reports/2', { summary: 'x', link: LINK })).status).toBe(403);
  });

  it('the admin opens and closes a week, and it is audited', async () => {
    await openOnly();
    const opened = await as('root').put('/api/year-settings/open-weeks', { week: 4, open: true });
    expect(opened.status).toBe(200);
    expect(opened.body.data.openWeeks).toEqual([4]);
    expect((await as('root').put('/api/year-settings/open-weeks', { week: 4, open: true })).body.data.openWeeks).toEqual([4]);
    expect((await as('asha').put('/api/me/weekly-reports/4', { summary: 'Now open', link: LINK })).status).toBe(200);

    const closed = await as('root').put('/api/year-settings/open-weeks', { week: 4, open: false });
    expect(closed.body.data.openWeeks).toEqual([]);
    expect((await as('asha').put('/api/me/weekly-reports/4', { summary: 'Too late', link: LINK })).status).toBe(403);

    let entry = null;
    for (let i = 0; i < 150 && !entry; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      entry = await getAuditLogModel(getSharedDb()).findOne({ action: 'weekly.open-change', 'details.open': false }).lean();
      // eslint-disable-next-line no-await-in-loop
      if (!entry) await new Promise((r) => setTimeout(r, 30));
    }
    expect(entry?.details).toMatchObject({ week: 4, open: false });
  });

  it('only an admin can open weeks, and only real weeks of the year', async () => {
    expect((await as('staff1').put('/api/year-settings/open-weeks', { week: 2, open: true })).status).toBe(403);
    expect((await as('asha').put('/api/year-settings/open-weeks', { week: 2, open: true })).status).toBe(403);
    for (const body of [{ week: 0, open: true }, { week: 7, open: true }, { week: 'two', open: true }, { week: 2 }]) {
      // eslint-disable-next-line no-await-in-loop
      expect((await as('root').put('/api/year-settings/open-weeks', body)).status).toBe(400);
    }
  });
});
