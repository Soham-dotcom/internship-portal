/**
 * Notices (roadmap 6.6 / ROLE_ACCESS_PLAN T16e): the office posts announcements;
 * each student or evaluator sees only the ones meant for them.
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
const { getNoticeModel } = require('../models/Notice');

jest.setTimeout(120000);

const base = { status: 'active', allowedYears: [], tokenVersion: 0 };
const USERS = {
  staff1: { ...base, _id: 'staff1', username: 'helper', role: 'staff' },
  asha: { ...base, _id: 'asha', username: '2022300001', role: 'student', link: { uid: '2022300001' } },
  rohan: { ...base, _id: 'rohan', username: '2022300002', role: 'student', link: { uid: '2022300002' } },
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
const post = (notice) => as('staff1').post('/api/notices', notice);
const titlesFor = async (id) => (await as(id).get('/api/me/notices')).body.data.map((n) => n.title);

let mongo;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const db = getYearDb('2026');
  await getInternshipModel(db).create([
    { uid: '2022300001', name: 'Asha', branch: 'COMPS' },
    { uid: '2022300002', name: 'Rohan', branch: 'EXTC' },
  ]);
  await getMentorModel(db).create({ name: 'Lead', email: 'lead@company.com' });
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});
beforeEach(async () => { await getNoticeModel(getYearDb('2026')).deleteMany({}); });

describe('notices', () => {
  it('each person sees only the notices for them, newest first', async () => {
    await post({ title: 'Portal is live', body: 'Welcome.', audience: 'all' });
    await post({ title: 'Students: submit week 1', body: 'Due Monday.', audience: 'students' });
    await post({ title: 'COMPS viva on Friday', body: 'Room 301.', audience: 'students', branch: 'COMPS' });
    await post({ title: 'Evaluators: marks due', body: 'By June 5.', audience: 'evaluators' });

    expect(await titlesFor('asha')).toEqual(['COMPS viva on Friday', 'Students: submit week 1', 'Portal is live']);
    expect(await titlesFor('rohan')).toEqual(['Students: submit week 1', 'Portal is live']);
    expect(await titlesFor('lead')).toEqual(['Evaluators: marks due', 'Portal is live']);
  });

  it('archiving hides a notice from everyone', async () => {
    const { _id } = (await post({ title: 'Old news', body: 'x', audience: 'all' })).body.data;
    expect((await as('staff1').post(`/api/notices/${_id}/archive`)).status).toBe(200);
    expect(await titlesFor('asha')).toEqual([]);
    expect((await as('staff1').get('/api/notices')).body.data[0].archivedAt).toBeTruthy();
  });

  it('can be posted on a locked year ("results are out" comes after locking)', async () => {
    const { getYearSettingsModel } = require('../models/YearSettings');
    const YearSettings = getYearSettingsModel(getYearDb('2026'));
    await YearSettings.create({ key: 'default', locked: true, lockedAt: new Date(), lockedBy: 'root' });
    expect((await post({ title: 'Results are out', body: 'See your portal.', audience: 'students' })).status).toBe(201);
    await YearSettings.deleteMany({});
  });

  it('refuses bad notices', async () => {
    for (const bad of [
      { title: '', body: 'x', audience: 'all' },
      { title: 'x', body: '', audience: 'all' },
      { title: 'x', body: 'y', audience: 'everyone' },
      { title: 'x', body: 'y', audience: 'evaluators', branch: 'COMPS' },
      { title: 'x', body: 'y', audience: 'students', branch: 'ROBOTICS' },
      { title: 'x'.repeat(121), body: 'y', audience: 'all' },
    ]) {
      // eslint-disable-next-line no-await-in-loop
      expect((await post(bad)).status).toBe(400);
    }
  });

  it('posting is for the office only; reading /me/notices is for students and evaluators', async () => {
    expect((await as('asha').post('/api/notices', { title: 'x', body: 'y', audience: 'all' })).status).toBe(403);
    expect((await as('staff1').get('/api/me/notices')).status).toBe(403);
  });
});
