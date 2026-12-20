/**
 * Reminders (roadmap 6.3 / ROLE_ACCESS_PLAN T16d) on PostgreSQL.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'test-secret-do-not-use-in-production';
process.env.ACADEMIC_YEARS = '2025,2026';
process.env.MAIL_CREDENTIALS_SECRET = process.env.MAIL_CREDENTIALS_SECRET || 'test-mail-secret';
process.env.FRONTEND_URL = 'https://portal.example.com';

const sent = [];
jest.mock('../utils/mailer', () => ({
  sendSystemMail: jest.fn(),
  createSystemSender: () => async (message) => {
    if (message.to === 'broken@mail.com') throw new Error('mailbox unavailable');
    sent.push(message);
  },
}));

const {
  setupTestDb,
  teardownTestDb,
  seedStudents,
  seedExaminers,
  seedGroups,
  query,
  waitForAudit,
  settingsRepo,
} = require('../testHelpers/postgresTestDb');
const { createAuthRequired } = require('../middleware/auth');
const { mountProtectedApi } = require('../routes');
const { errorHandler } = require('../middleware/errorHandler');

const base = { status: 'active', allowedYears: [], tokenVersion: 0 };
const USERS = {
  admin1: { ...base, _id: 'admin1', username: 'root', role: 'admin' },
  staff1: { ...base, _id: 'staff1', username: 'helper', role: 'staff' },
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
const waitForBatch = async (id) => {
  for (let i = 0; i < 200; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await as('admin1').get(`/api/reminders/batches/${id}`);
    if (res.body.data?.status === 'done') return res.body.data;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('batch did not finish');
};
const ALL = ['weeklyReports', 'documents', 'marks'];

beforeAll(async () => {
  await setupTestDb();
  await settingsRepo.upsertEvaluationSettings('2026', {
    totalWeeks: 2,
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
    set: { week1: new Date('2020-01-01'), week2: new Date('2020-01-08'), finalReport: new Date('2020-02-01') },
  });
  const [asha] = await seedStudents('2026', [
    { uid: '2022300001', name: 'Asha', email: 'asha@mail.com', weekly_report_data: { week1: 'a' } },
    { uid: '2022300002', name: 'Rohan', email: 'broken@mail.com' },
    { uid: '2022300003', name: 'No Email', email: '' },
  ]);
  const [lead] = await seedExaminers('2026', 'external', [{ name: 'Lead', email: 'lead@company.com' }]);
  await seedGroups('2026', { name: 'Group 7', students: [asha._id], externalMentor: lead._id });
});
afterAll(async () => {
  await teardownTestDb();
});
beforeEach(async () => {
  sent.length = 0;
  delete process.env.REMINDER_DAILY_LIMIT;
  await query("DELETE FROM portal.reminder_batches WHERE year = '2026'");
});

describe('preview', () => {
  it('shows who would be reminded of what, and sends nothing', async () => {
    const res = await as('admin1').get(`/api/reminders/preview?groups=${ALL.join(',')}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      recipients: 3,
      skippedNoEmail: 1,
      alreadyRemindedToday: 0,
      willSendNow: 3,
      deferred: 0,
    });
    const asha = res.body.data.sample.find((r) => r.email === 'asha@mail.com');
    expect(asha.items).toEqual(['Weekly report: week 2 (overdue)', 'Final report (overdue)']);
    expect(sent).toHaveLength(0);
  });

  it('can be limited to one kind of reminder', async () => {
    const res = await as('admin1').get('/api/reminders/preview?groups=marks');
    expect(res.body.data.recipients).toBe(1);
    expect(res.body.data.sample[0]).toMatchObject({ email: 'lead@company.com', items: ['Group 7: industry marks, external viva (not submitted)'] });
  });

  it('refuses unknown or missing groups', async () => {
    expect((await as('admin1').get('/api/reminders/preview?groups=everyone')).status).toBe(400);
    expect((await as('admin1').get('/api/reminders/preview')).status).toBe(400);
  });
});

describe('send', () => {
  it('sends one combined email per person in the background, recording failures', async () => {
    const res = await as('admin1').post('/api/reminders/send', { groups: ALL });
    expect(res.status).toBe(202);
    const batch = await waitForBatch(res.body.data.batchId);
    expect(batch).toMatchObject({ total: 3, sent: 2, failed: 1, status: 'done' });
    expect(batch.failures).toEqual([{ email: 'broken@mail.com', error: 'mailbox unavailable' }]);

    const toAsha = sent.filter((m) => m.to === 'asha@mail.com');
    expect(toAsha).toHaveLength(1);
    expect(toAsha[0].text).toMatch(/week 2/);
    expect(toAsha[0].text).toMatch(/Final report/);
    expect(toAsha[0].text).toContain('https://portal.example.com');
  });

  it('skips anyone reminded in the last 24 hours', async () => {
    const first = await as('admin1').post('/api/reminders/send', { groups: ALL });
    await waitForBatch(first.body.data.batchId);
    sent.length = 0;
    const preview = await as('admin1').get(`/api/reminders/preview?groups=${ALL.join(',')}`);
    expect(preview.body.data).toMatchObject({ alreadyRemindedToday: 2, willSendNow: 1 });
  });

  it('keeps under the daily limit and says how many wait for tomorrow', async () => {
    process.env.REMINDER_DAILY_LIMIT = '2';
    const res = await as('admin1').post('/api/reminders/send', { groups: ALL });
    expect(res.body.data).toMatchObject({ willSendNow: 2, deferred: 1 });
    const batch = await waitForBatch(res.body.data.batchId);
    expect(batch.total).toBe(2);
    expect(batch.sent + batch.failed).toBe(2);
    const later = await as('admin1').get(`/api/reminders/preview?groups=${ALL.join(',')}`);
    expect(later.body.data).toMatchObject({ willSendNow: 0 });
  });

  it('is audited without email contents', async () => {
    const res = await as('admin1').post('/api/reminders/send', { groups: ['marks'] });
    await waitForBatch(res.body.data.batchId);
    const entry = await waitForAudit(
      'reminders.send',
      (e) => Array.isArray(e.details?.groups) && e.details.groups.includes('marks'),
      100,
    );
    expect(entry.details).toMatchObject({ willSendNow: 1 });
  });

  it('is for admins only', async () => {
    expect((await as('staff1').post('/api/reminders/send', { groups: ALL })).status).toBe(403);
    expect((await as('staff1').get('/api/reminders/preview?groups=marks')).status).toBe(403);
  });
});
