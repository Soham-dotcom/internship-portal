/**
 * Official result sheet (roadmap 7.3 / ROLE_ACCESS_PLAN T9b) on PostgreSQL.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const xlsx = require('xlsx');
const {
  setupTestDb,
  teardownTestDb,
  clearAllCaches,
  seedStudents,
  seedGroups,
  query,
  waitForAudit,
  settingsRepo,
} = require('../testHelpers/postgresTestDb');

process.env.JWT_SECRET = 'test-secret-do-not-use-in-production';
process.env.ACADEMIC_YEARS = '2025,2026';
process.env.MAIL_CREDENTIALS_SECRET = process.env.MAIL_CREDENTIALS_SECRET || 'test-mail-secret';

const { createAuthRequired } = require('../middleware/auth');
const { mountProtectedApi } = require('../routes');
const { errorHandler } = require('../middleware/errorHandler');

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

beforeAll(async () => {
  await setupTestDb();
  await settingsRepo.upsertEvaluationSettings('2026', {
    totalWeeks: 8,
    weights: {
      meetingAttendance: 10,
      weeklyReports: 30,
      finalReport: 10,
      industryEvaluation: 20,
      externalViva: 15,
      internalViva: 15,
    },
  });
  const [asha] = await seedStudents('2026', [
    { uid: '2022300001', name: 'Asha Patil', branch: 'COMPS', ...complete },
    { uid: '2022300003', name: 'Zaid Khan', branch: 'COMPS', ...complete, external_marks: null },
    { uid: '2022300002', name: 'Rohan Shah', branch: 'EXTC', ...complete, internal_viva_marks: 40 },
    { uid: '2022300004', name: 'Binned', branch: 'IT', ...complete, deletedAt: new Date(), deletedBy: 'root' },
  ]);
  await seedGroups('2026', { name: 'Group 7', students: [asha._id] });
});
afterAll(async () => {
  await teardownTestDb();
});

describe('GET /api/results', () => {
  it('lists every active student with the server-calculated final score, by branch then name', async () => {
    const res = await as('staff1').get('/api/results');
    expect(res.status).toBe(200);
    expect(res.body.data.published).toBe(false);
    expect(res.body.data.rows.map((r) => [r.branch, r.name, r.finalScore])).toEqual([
      ['COMPS', 'Asha Patil', 86.2],
      ['COMPS', 'Zaid Khan', null],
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
    await settingsRepo.setResultsPublished('2026', { published: true, publishedBy: 'root' });
    const res = await as('staff1').download('/api/results/export?branch=COMPS');
    expect(res.headers['content-disposition']).toMatch(/results-2026-COMPS\.xlsx/);
    expect(xlsx.read(res.body, { type: 'buffer' }).SheetNames).toEqual(['COMPS']);
    await query("DELETE FROM portal.year_settings WHERE year = '2026'");
    clearAllCaches();
  });

  it('is recorded in the audit log, without student data', async () => {
    await as('staff1').download('/api/results/export?branch=EXTC');
    const entry = await waitForAudit('results.export', (e) => e.details?.branch === 'EXTC', 100);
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
