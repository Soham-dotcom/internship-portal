/**
 * Official result sheet (roadmap 7.3 / ROLE_ACCESS_PLAN T9b): the office's view and
 * Excel export of server-calculated final scores, by branch, for the exam cell.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const xlsx = require('xlsx');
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
const { getGroupModel } = require('../models/Group');
const { getEvaluationSettingsModel } = require('../models/EvaluationSettings');
const { getYearSettingsModel } = require('../models/YearSettings');
const { getAuditLogModel } = require('../models/AuditLog');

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
    download: (u) => request(app).get(u).set(h).buffer(true)
      .parse((res, cb) => { const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); }),
  };
};

const complete = {
  meeting_attended: 1, weekly_reports_completed: 7, final_report_submitted: 1,
  external_marks: 80, external_viva_marks: 33, internal_viva_marks: 30,
};

let mongo;
let YearSettings;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const db = getYearDb('2026');
  YearSettings = getYearSettingsModel(db);
  await getEvaluationSettingsModel(db).create({ key: 'default', totalWeeks: 8 });
  const [asha] = await getInternshipModel(db).create([
    { uid: '2022300001', name: 'Asha Patil', branch: 'COMPS', ...complete },
    { uid: '2022300003', name: 'Zaid Khan', branch: 'COMPS', ...complete, external_marks: 0 },
    { uid: '2022300002', name: 'Rohan Shah', branch: 'EXTC', ...complete, internal_viva_marks: 40 },
    { uid: '2022300004', name: 'Binned', branch: 'IT', ...complete, deletedAt: new Date(), deletedBy: 'root' },
  ]);
  await getGroupModel(db).create({ name: 'Group 7', students: [asha._id] });
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

describe('GET /api/results', () => {
  it('lists every active student with the server-calculated final score, by branch then name', async () => {
    const res = await as('staff1').get('/api/results');
    expect(res.status).toBe(200);
    expect(res.body.data.published).toBe(false);
    expect(res.body.data.rows.map((r) => [r.branch, r.name, r.finalScore])).toEqual([
      ['COMPS', 'Asha Patil', 86.2],
      ['COMPS', 'Zaid Khan', null], // industry marks not entered
      ['EXTC', 'Rohan Shah', 89.3],
    ]);
    expect(res.body.data.rows[0]).toMatchObject({ uid: '2022300001', group: 'Group 7' });
  });

  it('filters by branch, and refuses an unknown branch', async () => {
    const res = await as('staff1').get('/api/results?branch=EXTC');
    expect(res.body.data.rows.map((r) => r.uid)).toEqual(['2022300002']);
    expect((await as('staff1').get('/api/results?branch=ROBOTICS')).status).toBe(400);
  });
});

describe('GET /api/results/export', () => {
  it('downloads one sheet per branch plus "All", marked as a draft until published', async () => {
    const res = await as('staff1').download('/api/results/export');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/spreadsheetml/);
    expect(res.headers['content-disposition']).toMatch(/results-2026-draft\.xlsx/);
    const wb = xlsx.read(res.body, { type: 'buffer' });
    expect(wb.SheetNames).toEqual(['All', 'COMPS', 'EXTC']);
    const comps = xlsx.utils.sheet_to_json(wb.Sheets.COMPS);
    expect(comps.map((r) => [r.UID, r['Final score']])).toEqual([['2022300001', 86.2], ['2022300003', 'Pending']]);
    expect(comps[0]).toMatchObject({ Name: 'Asha Patil', Group: 'Group 7', 'Weekly reports %': 88 });
  });

  it('after publishing, the file name drops "draft"; a branch export has one sheet', async () => {
    await YearSettings.create({ key: 'default', resultsPublishedAt: new Date(), resultsPublishedBy: 'root' });
    const res = await as('staff1').download('/api/results/export?branch=COMPS');
    expect(res.headers['content-disposition']).toMatch(/results-2026-COMPS\.xlsx/);
    expect(xlsx.read(res.body, { type: 'buffer' }).SheetNames).toEqual(['COMPS']);
    await YearSettings.deleteMany({});
  });

  it('is recorded in the audit log, without student data', async () => {
    await as('staff1').download('/api/results/export?branch=EXTC');
    let entry = null;
    for (let i = 0; i < 150 && !entry; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      entry = await getAuditLogModel(getSharedDb()).findOne({ action: 'results.export', 'details.branch': 'EXTC' }).lean();
      // eslint-disable-next-line no-await-in-loop
      if (!entry) await new Promise((r) => setTimeout(r, 30));
    }
    expect(entry.details).toMatchObject({ branch: 'EXTC', rows: 1 });
    expect(JSON.stringify(entry)).not.toContain('Rohan');
  });
});

describe('access', () => {
  it('is closed to students and evaluators', async () => {
    expect((await as('asha').get('/api/results')).status).toBe(403);
    expect((await as('lead').get('/api/results/export')).status).toBe(403);
  });
});
