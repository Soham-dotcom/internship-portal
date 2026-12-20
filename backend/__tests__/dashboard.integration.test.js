/**
 * Cycle dashboard (roadmap 6.1 / ROLE_ACCESS_PLAN T16b): one view of the whole
 * cycle plus a "needs attention" list, plus consolidated /api/dashboard/overview.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const {
  generateObjectId,
  setupTestDb,
  teardownTestDb,
  ensureAcademicYear,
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
const USERS = {
  staff1: { ...base, _id: 'staff1', username: 'helper', role: 'staff' },
  asha: { ...base, _id: 'asha', username: '2022300001', role: 'student', link: { uid: '2022300001' } },
};
const app = (() => {
  const a = express();
  a.use(express.json());
  mountProtectedApi(a, { authRequired: createAuthRequired({ findUser: async (id) => USERS[id] || null }) });
  a.use(errorHandler);
  return a;
})();
const get = (id, url, year = '2026') => request(app).get(url)
  .set({ Authorization: `Bearer ${jwt.sign({ sub: id, year, tv: 0 }, process.env.JWT_SECRET)}` });

const LINK = 'https://drive.google.com/file/d/x/view';

beforeAll(async () => {
  await setupTestDb();
  await settingsRepo.upsertEvaluationSettings('2026', {
    totalWeeks: 3,
    weights: {
      meetingAttendance: 10,
      weeklyReports: 30,
      finalReport: 10,
      industryEvaluation: 20,
      externalViva: 15,
      internalViva: 15,
    },
  });
  await settingsRepo.updateYearDeadlines('2026', {
    set: {
      week1: new Date('2020-01-01'),
      week2: new Date('2020-01-08'),
      week3: new Date('2099-01-01'),
      finalReport: new Date('2020-02-01'),
    },
  });
  const [asha, rohan] = await seedStudents('2026', [
    {
      uid: '2022300001', name: 'Asha', email: 'asha@mail.com', branch: 'COMPS',
      weekly_report_data: { week1: 'a', week2: 'b' }, weekly_reports_completed: 2,
      documents: { finalReport: { link: LINK, status: 'submitted', submittedAt: new Date() } },
    },
    { uid: '2022300002', name: 'Rohan', email: 'rohan@mail.com', branch: 'EXTC', weekly_report_data: { week1: 'a' }, weekly_reports_completed: 1 },
    { uid: '2022300003', name: 'Zaid', email: 'zaid@mail.com', branch: 'IT' },
    { uid: '2022300004', name: 'Binned', deletedAt: new Date(), deletedBy: 'root' },
  ]);
  const [lead] = await seedExaminers('2026', 'external', [{ name: 'Lead', email: 'lead@company.com' }]);
  const [prof] = await seedExaminers('2026', 'internal', [{ name: 'Prof', email: 'prof@spit.ac.in' }]);
  await seedGroups('2026', [
    {
      name: 'Group 1', students: [asha._id], externalMentor: lead._id, internalMentor: prof._id, mailSent: true,
      marksSubmissions: [{ field: 'internal_viva_marks', submittedBy: 'prof@spit.ac.in', submittedAt: new Date() }],
    },
    { name: 'Group 2', students: [rohan._id], externalMentor: lead._id },
  ]);
  await reviewsRepo.saveStudentChangeRequest('2026', {
    student: asha,
    requested: { endDate: new Date('2026-05-30T00:00:00Z') },
    by: '2022300001',
  });
});

afterAll(async () => {
  await teardownTestDb();
});

describe('GET /api/dashboard', () => {
  it('counts each stage of the cycle (Recycle Bin excluded)', async () => {
    const res = await get('staff1', '/api/dashboard');
    expect(res.status).toBe(200);
    expect(res.body.data.stages).toEqual({
      students: 3,
      grouped: 2,
      groups: 2,
      groupsWithBothEvaluators: 1,
      groupsMailed: 1,
      marksSubmitted: { external_marks: 0, external_viva_marks: 0, internal_viva_marks: 1 },
      resultsPublished: false,
      weeklySubmitted: [{ week: 1, submitted: 2 }, { week: 2, submitted: 1 }, { week: 3, submitted: 0 }],
    });
    expect(res.body.data.queues).toEqual({ changeRequests: 1, documentsToReview: 1 });
  });

  it('serves the consolidated /api/dashboard/overview payload in one request', async () => {
    const res = await get('staff1', '/api/dashboard/overview');
    expect(res.status).toBe(200);
    expect(res.body.data.summary.totalStudents).toBe(3);
    expect(res.body.data.cycle.stages.groups).toBe(2);
    expect(res.body.data.analytics).toEqual(
      expect.objectContaining({
        companies: expect.any(Array),
        branches: expect.any(Array),
        techDistribution: expect.any(Object),
      }),
    );
  });

  it('lists exactly who needs attention', async () => {
    const { attention } = (await get('staff1', '/api/dashboard')).body.data;
    expect(attention.studentsWithoutGroup.items.map((s) => s.uid)).toEqual(['2022300003']);
    expect(attention.groupsWithoutEvaluators.items).toEqual([expect.objectContaining({ name: 'Group 2', missing: ['internal'] })]);

    expect(attention.overdueWeeklyReports.items.map((s) => [s.uid, s.weeks])).toEqual([
      ['2022300002', [2]], ['2022300003', [1, 2]],
    ]);
    expect(attention.overdueDocuments.items.map((s) => [s.uid, s.documents])).toEqual([
      ['2022300002', ['Final report']], ['2022300003', ['Final report']],
    ]);

    const pending = attention.marksNotSubmitted.items.map((g) => [g.name, g.evaluator.email, g.components]);
    expect(pending).toEqual(expect.arrayContaining([
      ['Group 1', 'lead@company.com', ['external_marks', 'external_viva_marks']],
      ['Group 2', 'lead@company.com', ['external_marks', 'external_viva_marks']],
    ]));
    expect(pending.some(([, email]) => email === 'prof@spit.ac.in')).toBe(false);
  });

  it('caps each list at 100, unless the Students page asks for all with ?full=1', async () => {
    await ensureAcademicYear('2025');
    const ids = Array.from({ length: 101 }, () => generateObjectId());
    const uids = Array.from({ length: 101 }, (_, i) => `2021${String(i).padStart(6, '0')}`);
    const names = Array.from({ length: 101 }, (_, i) => `S${i}`);
    await query(
      `INSERT INTO portal.internships (year, id, uid, name)
       SELECT '2025', u.id, u.uid, u.name
       FROM UNNEST($1::text[], $2::text[], $3::text[]) AS u(id, uid, name)`,
      [ids, uids, names],
    );
    const capped = (await get('staff1', '/api/dashboard', '2025')).body.data.attention.studentsWithoutGroup;
    expect([capped.total, capped.items.length]).toEqual([101, 100]);
    const full = (await get('staff1', '/api/dashboard?full=1', '2025')).body.data.attention.studentsWithoutGroup;
    expect([full.total, full.items.length]).toEqual([101, 101]);
  });

  it('is for the office only', async () => {
    expect((await get('asha', '/api/dashboard')).status).toBe(403);
  });
});
