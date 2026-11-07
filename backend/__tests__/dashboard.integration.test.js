/**
 * Cycle dashboard (roadmap 6.1 / ROLE_ACCESS_PLAN T16b): one view of the whole
 * cycle plus a "needs attention" list. The same calculation feeds reminders.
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
const { getInternalMentorModel } = require('../models/InternalMentor');
const { getEvaluationSettingsModel } = require('../models/EvaluationSettings');
const { getYearSettingsModel } = require('../models/YearSettings');
const { getChangeRequestModel } = require('../models/ChangeRequest');

jest.setTimeout(120000);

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
let mongo;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const db = getYearDb('2026');
  await getEvaluationSettingsModel(db).create({ key: 'default', totalWeeks: 3 });
  await getYearSettingsModel(db).create({
    key: 'default', deadlines: { week1: new Date('2020-01-01'), week2: new Date('2020-01-08'), week3: new Date('2099-01-01'), finalReport: new Date('2020-02-01') },
  });
  const [asha, rohan, zaid] = await getInternshipModel(db).create([
    {
      uid: '2022300001', name: 'Asha', email: 'asha@mail.com', branch: 'COMPS',
      weekly_report_data: { week1: 'a', week2: 'b' }, weekly_reports_completed: 2,
      documents: { finalReport: { link: LINK, status: 'submitted', submittedAt: new Date() } },
    },
    { uid: '2022300002', name: 'Rohan', email: 'rohan@mail.com', branch: 'EXTC', weekly_report_data: { week1: 'a' }, weekly_reports_completed: 1 },
    { uid: '2022300003', name: 'Zaid', email: 'zaid@mail.com', branch: 'IT' }, // no group, nothing submitted
    { uid: '2022300004', name: 'Binned', deletedAt: new Date(), deletedBy: 'root' },
  ]);
  const [lead] = await getMentorModel(db).create([{ name: 'Lead', email: 'lead@company.com' }]);
  const [prof] = await getInternalMentorModel(db).create([{ name: 'Prof', email: 'prof@spit.ac.in' }]);
  await getGroupModel(db).create([
    {
      name: 'Group 1', students: [asha._id], externalMentor: lead._id, internalMentor: prof._id, mailSent: true,
      marksSubmissions: [{ field: 'internal_viva_marks', submittedBy: 'prof@spit.ac.in', submittedAt: new Date() }],
    },
    { name: 'Group 2', students: [rohan._id], externalMentor: lead._id },
  ]);
  await getChangeRequestModel(db).create({ studentId: asha._id, uid: '2022300001', fields: { endDate: { from: null, to: new Date() } } });
  void zaid;
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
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
      // Per week, how many (active) students have submitted that week's report.
      weeklySubmitted: [{ week: 1, submitted: 2 }, { week: 2, submitted: 1 }, { week: 3, submitted: 0 }],
    });
    expect(res.body.data.queues).toEqual({ changeRequests: 1, documentsToReview: 1 });
  });

  it('lists exactly who needs attention', async () => {
    const { attention } = (await get('staff1', '/api/dashboard')).body.data;
    expect(attention.studentsWithoutGroup.items.map((s) => s.uid)).toEqual(['2022300003']);
    expect(attention.groupsWithoutEvaluators.items).toEqual([expect.objectContaining({ name: 'Group 2', missing: ['internal'] })]);

    // Week 3 is due in the future, so only weeks 1–2 can be overdue.
    expect(attention.overdueWeeklyReports.items.map((s) => [s.uid, s.weeks])).toEqual([
      ['2022300002', [2]], ['2022300003', [1, 2]],
    ]);
    // Asha's final report is submitted (waiting on the office), so not overdue.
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
    const Internship = getInternshipModel(getYearDb('2025'));
    await Internship.insertMany(Array.from({ length: 101 }, (_, i) => ({ uid: `2021${String(i).padStart(6, '0')}`, name: `S${i}` })));
    const capped = (await get('staff1', '/api/dashboard', '2025')).body.data.attention.studentsWithoutGroup;
    expect([capped.total, capped.items.length]).toEqual([101, 100]);
    const full = (await get('staff1', '/api/dashboard?full=1', '2025')).body.data.attention.studentsWithoutGroup;
    expect([full.total, full.items.length]).toEqual([101, 101]);
  });

  it('is for the office only', async () => {
    expect((await get('asha', '/api/dashboard')).status).toBe(403);
  });
});
