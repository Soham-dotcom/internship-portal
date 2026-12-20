/**
 * Analytics: the numbers the office (and visiting examiners) read off the charts.
 * Tests company names as written, zero-drift mentor student counts, safe regex stipend parsing,
 * and the consolidated /api/analytics/overview endpoint.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const {
  setupTestDb,
  teardownTestDb,
  seedStudents,
  seedExaminers,
  seedGroups,
} = require('../testHelpers/postgresTestDb');
const { normalizeCompanyName } = require('../utils/companyNormalization');

process.env.JWT_SECRET = 'test-secret-do-not-use-in-production';
process.env.ACADEMIC_YEARS = '2026';
process.env.MAIL_CREDENTIALS_SECRET = process.env.MAIL_CREDENTIALS_SECRET || 'test-mail-secret';

const { createAuthRequired } = require('../middleware/auth');
const { mountProtectedApi } = require('../routes');
const { errorHandler } = require('../middleware/errorHandler');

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

beforeAll(async () => {
  await setupTestDb();
  const student = (uid, branch, companyName, stipend = '') => ({
    uid, name: uid, branch, companyName, standardized_company_name: normalizeCompanyName(companyName), stipend,
  });
  const [a, b] = await seedStudents('2026', [
    student('S1', 'COMPS', 'Globex Pvt Ltd', '25,000'),
    student('S2', 'IT', 'Globex Pvt Ltd', '-'),
    student('S3', 'COMPS', 'Initech', 'Unpaid'),
  ]);
  const [lead] = await seedExaminers('2026', 'external', [{ name: 'Lead', email: 'lead@example.com' }]);
  await seedGroups('2026', { name: 'Group 1', students: [a._id, b._id], externalMentor: lead._id });
});
afterAll(async () => {
  await teardownTestDb();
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

  it('parses stipends safely without crashing on non-numeric "-" or "Unpaid" values, and serves consolidated overview', async () => {
    const stipendsRes = await get('/api/analytics/stipends');
    expect(stipendsRes.status).toBe(200);
    expect(stipendsRes.body.data).toEqual([
      expect.objectContaining({ avgStipend: 25000, minStipend: 25000, maxStipend: 25000, count: 1 }),
    ]);

    const overviewRes = await get('/api/analytics/overview');
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.body.data.companies[0]).toEqual(
      expect.objectContaining({ companyName: 'Globex Pvt Ltd', count: 2 }),
    );
    expect(overviewRes.body.data.branches.length).toBeGreaterThan(0);
    expect(overviewRes.body.data.techDistribution).toBeDefined();
  });
});
