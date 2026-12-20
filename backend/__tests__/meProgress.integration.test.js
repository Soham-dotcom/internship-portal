/**
 * The student's progress tracker (roadmap 8.3 / ROLE_ACCESS_PLAN T8c) on PostgreSQL.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const {
  setupTestDb,
  teardownTestDb,
  clearAllCaches,
  seedStudents,
  seedExaminers,
  seedGroups,
  query,
  settingsRepo,
  reviewsRepo,
} = require('../testHelpers/postgresTestDb');

process.env.JWT_SECRET = 'test-secret-do-not-use-in-production';
process.env.ACADEMIC_YEARS = '2025,2026';
process.env.MAIL_CREDENTIALS_SECRET = process.env.MAIL_CREDENTIALS_SECRET || 'test-mail-secret';

const { createAuthRequired } = require('../middleware/auth');
const { mountProtectedApi } = require('../routes');
const { errorHandler } = require('../middleware/errorHandler');

const base = { status: 'active', allowedYears: [], tokenVersion: 0 };
const student = (id, uid) => ({ ...base, _id: id, username: uid, role: 'student', link: { uid } });
const USERS = {
  fresh: student('fresh', '2022300001'),
  done: student('done', '2022300002'),
  mixed: student('mixed', '2022300003'),
  lead: { ...base, _id: 'lead', username: 'lead@company.com', role: 'external_evaluator', link: { email: 'lead@company.com' } },
};

const app = (() => {
  const a = express();
  a.use(express.json());
  mountProtectedApi(a, { authRequired: createAuthRequired({ findUser: async (id) => USERS[id] || null }) });
  a.use(errorHandler);
  return a;
})();
const progressOf = (id) => request(app).get('/api/me/progress')
  .set({ Authorization: `Bearer ${jwt.sign({ sub: id, year: '2026', tv: 0 }, process.env.JWT_SECRET)}` });
const step = (res, key) => res.body.data.steps.find((s) => s.key === key);

const LINK = 'https://drive.google.com/file/d/x/view';
const verified = { link: LINK, status: 'verified', submittedAt: new Date(), reviewedAt: new Date(), reviewedBy: 'helper' };
const allWeeks = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`week${i + 1}`, `Week ${i + 1} summary`]));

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
  const [, done, mixed] = await seedStudents('2026', [
    { uid: '2022300001', name: 'Fresh Student' },
    {
      uid: '2022300002', name: 'All Done', startDate: new Date('2026-01-05'), endDate: new Date('2026-05-30'),
      weekly_report_data: allWeeks, weekly_reports_completed: 8,
      documents: { offerLetter: verified, joiningLetter: verified, completionCertificate: verified, finalReport: verified },
    },
    {
      uid: '2022300003', name: 'Mixed', weekly_report_data: { week1: 'a', week2: 'b', week3: 'c' }, weekly_reports_completed: 3,
      documents: {
        offerLetter: verified,
        finalReport: { link: LINK, status: 'rejected', note: 'Asks for access', submittedAt: new Date() },
        joiningLetter: { link: LINK, status: 'submitted', submittedAt: new Date() },
      },
    },
  ]);
  const [lead] = await seedExaminers('2026', 'external', [{ name: 'Lead', email: 'lead@company.com' }]);
  const [prof] = await seedExaminers('2026', 'internal', [{ name: 'Prof', email: 'prof@spit.ac.in' }]);
  await seedGroups('2026', [
    { name: 'Group 1', students: [done._id], externalMentor: lead._id, internalMentor: prof._id },
    { name: 'Group 2', students: [mixed._id], externalMentor: lead._id },
  ]);
  await reviewsRepo.saveStudentChangeRequest('2026', {
    student: mixed,
    requested: { startDate: new Date('2026-01-05') },
    by: '2022300003',
  });
});
afterAll(async () => {
  await teardownTestDb();
});
beforeEach(async () => {
  await query("DELETE FROM portal.year_settings WHERE year = '2026'");
  clearAllCaches();
});

describe('GET /api/me/progress', () => {
  it('a new student: the record exists, everything else is still to do', async () => {
    const res = await progressOf('fresh');
    expect(res.status).toBe(200);
    expect(res.body.data.steps.map((s) => [s.key, s.status])).toEqual([
      ['record', 'done'],
      ['group', 'todo'],
      ['dates', 'todo'],
      ['weeklyReports', 'todo'],
      ['documents', 'todo'],
      ['results', 'todo'],
    ]);
    expect(step(res, 'weeklyReports')).toMatchObject({ count: 0, of: 8 });
    expect(res.body.data.summary).toEqual({ done: 1, total: 6 });
  });

  it('a student who has finished everything, after results are published', async () => {
    await settingsRepo.setResultsPublished('2026', { published: true, publishedBy: 'root' });
    const res = await progressOf('done');
    expect(res.body.data.steps.every((s) => s.status === 'done')).toBe(true);
    expect(res.body.data.summary).toEqual({ done: 6, total: 6 });
    expect(step(res, 'group').detail).toMatch(/Group 1/);
  });

  it('shows what is in progress and what needs the student\'s attention', async () => {
    const res = await progressOf('mixed');
    expect(step(res, 'group')).toMatchObject({ status: 'in_progress' });
    expect(step(res, 'dates')).toMatchObject({ status: 'in_progress' });
    expect(step(res, 'weeklyReports')).toMatchObject({ status: 'in_progress', count: 3, of: 8 });
    expect(step(res, 'documents')).toMatchObject({ status: 'attention' });
    expect(step(res, 'documents').detail).toMatch(/Final report/);
    expect(step(res, 'results')).toMatchObject({ status: 'todo' });
  });

  it('is for students only', async () => {
    expect((await progressOf('lead')).status).toBe(403);
  });
});
