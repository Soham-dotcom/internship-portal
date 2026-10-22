/**
 * GET /api/me and the account → record link (ROLE_ACCESS_PLAN R3).
 *
 * Accounts link by natural key (a student's UID, an evaluator's email), resolved
 * in the selected year's database on every request, so re-imports and new years
 * never break the link.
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
const { getMentorModel } = require('../models/Mentor');
const { getInternalMentorModel } = require('../models/InternalMentor');

jest.setTimeout(120000);

const base = { status: 'active', allowedYears: [], tokenVersion: 0 };
const USERS = {
  staff1: { ...base, _id: 'staff1', username: 'helper', role: 'staff' },
  asha: { ...base, _id: 'asha', username: '2022300001', role: 'student', name: 'Asha', link: { uid: '2022300001' } },
  binned: { ...base, _id: 'binned', username: '2022300002', role: 'student', link: { uid: '2022300002' } },
  ghost: { ...base, _id: 'ghost', username: '2022399999', role: 'student', link: { uid: '2022399999' } },
  unlinked: { ...base, _id: 'unlinked', username: 'nolink', role: 'student' },
  lead: { ...base, _id: 'lead', username: 'lead@company.com', role: 'external_evaluator', link: { email: 'lead@company.com' } },
  prof: { ...base, _id: 'prof', username: 'prof@spit.ac.in', role: 'internal_examiner', link: { email: 'prof@spit.ac.in' } },
};

const app = (() => {
  const a = express();
  a.use(express.json());
  mountProtectedApi(a, { authRequired: createAuthRequired({ findUser: async (id) => USERS[id] || null }) });
  a.use(errorHandler);
  return a;
})();
const me = (id, year = '2026') => request(app).get('/api/me')
  .set({ Authorization: `Bearer ${jwt.sign({ sub: id, year, tv: 0 }, process.env.JWT_SECRET)}` });

let mongo;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const db = getYearDb('2026');
  await getInternshipModel(db).create([
    { uid: '2022300001', name: 'Asha Patil' },
    { uid: '2022300002', name: 'Binned Student', deletedAt: new Date(), deletedBy: 'root' },
  ]);
  // Stored with different capitalisation from the account: must still match.
  await getMentorModel(db).create({ name: 'Industry Lead', email: 'Lead@Company.com' });
  await getInternalMentorModel(db).create({ name: 'Prof. Rao', email: 'prof@spit.ac.in' });
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

describe('GET /api/me', () => {
  it('a student resolves to their own record in the selected year', async () => {
    const res = await me('asha');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      username: '2022300001', role: 'student', year: '2026', record: { found: true },
    });
  });

  it('evaluators resolve by email, ignoring capitalisation', async () => {
    expect((await me('lead')).body.data.record).toEqual({ found: true });
    expect((await me('prof')).body.data.record).toEqual({ found: true });
  });

  it('reports found: false (not an error) when there is no record this year', async () => {
    const res = await me('ghost');
    expect(res.status).toBe(200);
    expect(res.body.data.record).toEqual({ found: false });
    expect((await me('asha', '2025')).body.data.record).toEqual({ found: false });
  });

  it('a student in the Recycle Bin has no record', async () => {
    expect((await me('binned')).body.data.record).toEqual({ found: false });
  });

  it('an account with no link has no record', async () => {
    expect((await me('unlinked')).body.data.record).toEqual({ found: false });
  });

  it('office accounts get record: null (not applicable)', async () => {
    const res = await me('staff1');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ role: 'staff', record: null });
  });

  it('never returns password hashes or session internals', async () => {
    const res = await me('asha');
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|tokenVersion|failedLoginAttempts/);
  });
});
