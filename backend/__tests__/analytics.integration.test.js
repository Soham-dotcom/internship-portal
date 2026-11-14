/**
 * Analytics: the numbers the office (and visiting examiners) read off the charts.
 * Each chart must count what its label says, and show company names as written.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = 'test-secret-do-not-use-in-production';
process.env.ACADEMIC_YEARS = '2026';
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
const { normalizeCompanyName } = require('../utils/companyNormalization');

jest.setTimeout(120000);

const USERS = { staff1: { _id: 'staff1', username: 'helper', role: 'staff', status: 'active', allowedYears: [], tokenVersion: 0 } };
const app = (() => {
  const a = express();
  a.use(express.json());
  mountProtectedApi(a, { authRequired: createAuthRequired({ findUser: async (id) => USERS[id] || null }) });
  a.use(errorHandler);
  return a;
})();
const get = (url) => request(app).get(url)
  .set({ Authorization: `Bearer ${jwt.sign({ sub: 'staff1', year: '2026', tv: 0 }, process.env.JWT_SECRET)}` });

let mongo;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const db = getYearDb('2026');
  const student = (uid, branch, companyName) => ({
    uid, name: uid, branch, companyName, standardized_company_name: normalizeCompanyName(companyName),
  });
  const [a, b] = await getInternshipModel(db).create([
    student('S1', 'COMPS', 'Globex Pvt Ltd'),
    student('S2', 'IT', 'Globex Pvt Ltd'),
    student('S3', 'COMPS', 'Initech'),
  ]);
  const [lead] = await getMentorModel(db).create([{ name: 'Lead', email: 'lead@example.com' }]);
  await getGroupModel(db).create({ name: 'Group 1', students: [a._id, b._id], externalMentor: lead._id });
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

describe('analytics', () => {
  it('shows each company as written in the sheet, not the internal matching key', async () => {
    const branches = (await get('/api/analytics/companies/branches')).body.data;
    expect(branches[0]).toEqual(expect.objectContaining({ companyName: 'Globex Pvt Ltd', total: 2 }));

    const summary = (await get('/api/analytics/summary')).body.data;
    expect(summary.companies[0]).toEqual(expect.objectContaining({ companyName: 'Globex Pvt Ltd', count: 2 }));
  });

  it('counts the students in each industry evaluator\'s groups', async () => {
    const mentors = (await get('/api/analytics/mentors')).body.data;
    expect(mentors).toEqual([{ _id: 'Lead', count: 2, groups: 1 }]);
  });
});
