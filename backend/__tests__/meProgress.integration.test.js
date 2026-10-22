/**
 * The student's progress tracker (roadmap 8.3 / ROLE_ACCESS_PLAN T8c):
 * what's done, what's waiting for the office, and what needs the student's attention.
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
const progressOf = async (id) => {
  const res = await request(app).get('/api/me/progress')
    .set({ Authorization: `Bearer ${jwt.sign({ sub: id, year: '2026', tv: 0 }, process.env.JWT_SECRET)}` });
  return res;
};
const step = (res, key) => res.body.data.steps.find((s) => s.key === key);

const LINK = 'https://drive.google.com/file/d/x/view';
const verified = { link: LINK, status: 'verified', submittedAt: new Date(), reviewedAt: new Date(), reviewedBy: 'helper' };
const allWeeks = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`week${i + 1}`, `Week ${i + 1} summary`]));

let mongo;
let YearSettings;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const db = getYearDb('2026');
  YearSettings = getYearSettingsModel(db);
  await getEvaluationSettingsModel(db).create({ key: 'default', totalWeeks: 8 });
  const [, done, mixed] = await getInternshipModel(db).create([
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
  const [lead] = await getMentorModel(db).create([{ name: 'Lead', email: 'lead@company.com' }]);
  const [prof] = await getInternalMentorModel(db).create([{ name: 'Prof', email: 'prof@spit.ac.in' }]);
  await getGroupModel(db).create([
    { name: 'Group 1', students: [done._id], externalMentor: lead._id, internalMentor: prof._id },
    { name: 'Group 2', students: [mixed._id], externalMentor: lead._id },
  ]);
  await getChangeRequestModel(db).create({
    studentId: mixed._id, uid: '2022300003', fields: { startDate: { from: null, to: new Date('2026-01-05') } },
  });
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});
beforeEach(async () => { await YearSettings.deleteMany({}); });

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
    await YearSettings.create({ key: 'default', resultsPublishedAt: new Date(), resultsPublishedBy: 'root' });
    const res = await progressOf('done');
    expect(res.body.data.steps.every((s) => s.status === 'done')).toBe(true);
    expect(res.body.data.summary).toEqual({ done: 6, total: 6 });
    expect(step(res, 'group').detail).toMatch(/Group 1/);
  });

  it('shows what is in progress and what needs the student\'s attention', async () => {
    const res = await progressOf('mixed');
    // Only the industry evaluator is assigned so far.
    expect(step(res, 'group')).toMatchObject({ status: 'in_progress' });
    // Dates requested, waiting for the office.
    expect(step(res, 'dates')).toMatchObject({ status: 'in_progress' });
    expect(step(res, 'weeklyReports')).toMatchObject({ status: 'in_progress', count: 3, of: 8 });
    // A rejected document needs the student to act.
    expect(step(res, 'documents')).toMatchObject({ status: 'attention' });
    expect(step(res, 'documents').detail).toMatch(/Final report/);
    expect(step(res, 'results')).toMatchObject({ status: 'todo' });
  });

  it('is for students only', async () => {
    expect((await progressOf('lead')).status).toBe(403);
  });
});
