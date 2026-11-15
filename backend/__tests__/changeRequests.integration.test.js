/**
 * Students' edits and the office's change-request queue (ROLE_ACCESS_PLAN T7),
 * through the real route chain on an in-memory replica set (approval uses a
 * transaction).
 *
 * Abuse cases first: smuggled fields, invalid values, locked year, a correction
 * overwriting what the office changed meanwhile, deciding a request twice.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

process.env.JWT_SECRET = 'test-secret-do-not-use-in-production';
process.env.ACADEMIC_YEARS = '2025,2026';
process.env.SHARED_DB_NAME = 'test-common';
process.env.YEAR_DB_PREFIX = 'test-year-';
process.env.MAIL_CREDENTIALS_SECRET = process.env.MAIL_CREDENTIALS_SECRET || 'test-mail-secret';

const { createAuthRequired } = require('../middleware/auth');
const { mountProtectedApi } = require('../routes');
const { errorHandler } = require('../middleware/errorHandler');
const { getYearDb, getSharedDb } = require('../db/connection');
const { getInternshipModel } = require('../models/Internship');
const { getChangeRequestModel } = require('../models/ChangeRequest');
const { getYearSettingsModel } = require('../models/YearSettings');
const { getAuditLogModel } = require('../models/AuditLog');

jest.setTimeout(180000);

const base = { status: 'active', allowedYears: [], tokenVersion: 0 };
const USERS = {
  asha: { ...base, _id: 'asha', username: '2022300001', role: 'student', link: { uid: '2022300001' } },
  rohan: { ...base, _id: 'rohan', username: '2022300002', role: 'student', link: { uid: '2022300002' } },
  staff1: { ...base, _id: 'staff1', username: 'helper', role: 'staff' },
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
    patch: (u, body) => request(app).patch(u).set(h).send(body),
    post: (u, body = {}) => request(app).post(u).set(h).send(body),
  };
};

let replSet;
let Internship;
let ChangeRequest;
let YearSettings;
const record = (uid) => Internship.findOne({ uid }).lean();
const auditFor = async (action) => {
  for (let i = 0; i < 150; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const entry = await getAuditLogModel(getSharedDb()).findOne({ action }).sort({ _id: -1 }).lean();
    if (entry) return entry;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 30));
  }
  return null;
};

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replSet.getUri());
  const db = getYearDb('2026');
  Internship = getInternshipModel(db);
  ChangeRequest = getChangeRequestModel(db);
  YearSettings = getYearSettingsModel(db);
  await ChangeRequest.init(); // the one-open-request-per-student index
});
afterAll(async () => {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});
beforeEach(async () => {
  await Promise.all([Internship.deleteMany({}), ChangeRequest.deleteMany({}), YearSettings.deleteMany({})]);
  await getAuditLogModel(getSharedDb()).deleteMany({});
  await Internship.create([
    {
      uid: '2022300001', name: 'Asha Patil', phone: '9000000001', companyName: 'Acme',
      internshipTitle: 'Data intern', companyLocation: 'Pune', startDate: new Date('2026-01-05T00:00:00Z'),
    },
    { uid: '2022300002', name: 'Rohan Shah', internshipTitle: 'SDE intern' },
  ]);
});

describe('PATCH /api/me/internship (student)', () => {
  it('sends a phone change to the office for approval and leaves the record as it is', async () => {
    const res = await as('asha').patch('/api/me/internship', { phone: '9123456789' });
    expect(res.status).toBe(200);
    expect(res.body.data.student.phone).toBe('9000000001');
    expect(res.body.data.pendingChange).toMatchObject({
      status: 'pending', fields: { phone: { from: '9000000001', to: '9123456789' } },
    });
    expect((await record('2022300001')).phone).toBe('9000000001');
    const entry = await auditFor('me.internship.update');
    expect(entry.details).toMatchObject({ uid: '2022300001', requested: [{ field: 'phone', from: '9000000001', to: '9123456789' }] });
  });

  it('applies the new phone number once the office approves it', async () => {
    await as('asha').patch('/api/me/internship', { phone: '9123456789' });
    const { _id: id } = await ChangeRequest.findOne({ uid: '2022300001' }).lean();
    const res = await as('staff1').post(`/api/change-requests/${id}/approve`);
    expect(res.body.data).toMatchObject({ applied: ['phone'], conflicts: [] });
    expect((await record('2022300001')).phone).toBe('9123456789');
  });

  it('turns internship facts into a change request and leaves the record as it is', async () => {
    const res = await as('asha').patch('/api/me/internship', { endDate: '2026-05-30', companyLocation: 'Mumbai' });
    expect(res.status).toBe(200);
    expect(res.body.data.pendingChange).toMatchObject({
      status: 'pending',
      fields: {
        endDate: { from: null, to: '2026-05-30T00:00:00.000Z' },
        companyLocation: { from: 'Pune', to: 'Mumbai' },
      },
    });
    const stored = await record('2022300001');
    expect(stored.companyLocation).toBe('Pune');
    expect(stored.endDate).toBeNull();
    expect((await as('asha').get('/api/me/internship')).body.data.pendingChange.status).toBe('pending');
  });

  it('ignores smuggled fields, and refuses an edit made only of them', async () => {
    const res = await as('asha').patch('/api/me/internship', {
      phone: '9123456789', uid: '2022300002', companyName: 'Hacked', external_marks: 100, assignedGroup: 'g1',
    });
    expect(res.status).toBe(200);
    const stored = await record('2022300001');
    expect(stored).toMatchObject({ uid: '2022300001', companyName: 'Acme', external_marks: 0 });
    expect((await as('asha').patch('/api/me/internship', { companyName: 'Hacked' })).status).toBe(400);
  });

  it('rejects the whole edit when one value is invalid (nothing half-saves)', async () => {
    const res = await as('asha').patch('/api/me/internship', { phone: '9123456789', endDate: '2025-12-01' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect((await record('2022300001')).phone).toBe('9000000001');
    expect(await ChangeRequest.countDocuments()).toBe(0);
  });

  it('keeps one open request per student: sending again adds to it, sending the stored value withdraws', async () => {
    await as('asha').patch('/api/me/internship', { companyLocation: 'Mumbai' });
    await as('asha').patch('/api/me/internship', { internshipTitle: 'ML intern' });
    expect(await ChangeRequest.countDocuments({ status: 'pending' })).toBe(1);
    expect(Object.keys((await ChangeRequest.findOne().lean()).fields).sort()).toEqual(['companyLocation', 'internshipTitle']);

    await as('asha').patch('/api/me/internship', { companyLocation: 'Pune', internshipTitle: 'Data intern' });
    expect(await ChangeRequest.countDocuments()).toBe(0);
    expect((await as('asha').get('/api/me/internship')).body.data.pendingChange).toBeNull();
  });

  it('is refused while the year is locked', async () => {
    await YearSettings.create({ key: 'default', locked: true, lockedAt: new Date(), lockedBy: 'root' });
    const res = await as('asha').patch('/api/me/internship', { phone: '9123456789' });
    expect(res.status).toBe(423);
    expect((await record('2022300001')).phone).toBe('9000000001');
  });

  it('is for students only', async () => {
    expect((await as('lead').patch('/api/me/internship', { phone: '9123456789' })).status).toBe(403);
    expect((await as('staff1').patch('/api/me/internship', { phone: '9123456789' })).status).toBe(403);
  });
});

describe('office change-request queue', () => {
  const requestFromAsha = async () => {
    await as('asha').patch('/api/me/internship', { endDate: '2026-05-30', internshipTitle: 'ML intern' });
    return (await ChangeRequest.findOne({ uid: '2022300001' }).lean())._id;
  };

  it('lists open requests with who asked and old → new values', async () => {
    await requestFromAsha();
    const res = await as('staff1').get('/api/change-requests');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      uid: '2022300001', studentName: 'Asha Patil', status: 'pending',
      fields: { internshipTitle: { from: 'Data intern', to: 'ML intern' } },
    });
  });

  it('approving applies the changes and records them in the student history', async () => {
    const id = await requestFromAsha();
    const res = await as('staff1').post(`/api/change-requests/${id}/approve`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ applied: ['endDate', 'internshipTitle'], conflicts: [] });
    const stored = await record('2022300001');
    expect(stored.internshipTitle).toBe('ML intern');
    expect(new Date(stored.endDate).toISOString()).toBe('2026-05-30T00:00:00.000Z');

    const entry = await auditFor('change-requests.approve');
    expect(entry.details).toMatchObject({ uid: '2022300001' });
    expect(entry.details.changes.map((c) => c.field).sort()).toEqual(['endDate', 'internshipTitle']);
    expect((await as('asha').get('/api/me/internship')).body.data.pendingChange).toBeNull();
  });

  it("shows the student's request and the approval in the office's History for that student", async () => {
    await as('asha').patch('/api/me/internship', { phone: '9123456789' });
    const id = await requestFromAsha();
    await as('staff1').post(`/api/change-requests/${id}/approve`);
    await auditFor('change-requests.approve');
    await new Promise((r) => setTimeout(r, 100)); // both audit writes land after their responses

    const student = await record('2022300001');
    const res = await as('staff1').get(`/api/internships/${student._id}/history`);
    const actions = res.body.data.history.map((h) => h.action);
    expect(actions).toEqual(expect.arrayContaining(['Correction requested by the student', "Student's correction approved"]));
    const approval = res.body.data.history.find((h) => h.action === "Student's correction approved");
    expect(approval.changes.map((c) => c.field).sort()).toEqual(['endDate', 'internshipTitle', 'phone']);
  });

  it('never overwrites a value the office changed after the student asked', async () => {
    const id = await requestFromAsha();
    await Internship.updateOne({ uid: '2022300001' }, { internshipTitle: 'Corrected by office' });
    const res = await as('staff1').post(`/api/change-requests/${id}/approve`);
    expect(res.body.data).toMatchObject({ applied: ['endDate'], conflicts: ['internshipTitle'] });
    expect((await record('2022300001')).internshipTitle).toBe('Corrected by office');
  });

  it('a request can be decided only once', async () => {
    const id = await requestFromAsha();
    expect((await as('staff1').post(`/api/change-requests/${id}/approve`)).status).toBe(200);
    expect((await as('staff1').post(`/api/change-requests/${id}/approve`)).status).toBe(409);
    expect((await as('staff1').post(`/api/change-requests/${id}/reject`, { note: 'late' })).status).toBe(409);
  });

  it('rejecting needs a note, which the student then sees', async () => {
    const id = await requestFromAsha();
    expect((await as('staff1').post(`/api/change-requests/${id}/reject`, {})).status).toBe(400);
    const res = await as('staff1').post(`/api/change-requests/${id}/reject`, { note: 'Please attach the offer letter first' });
    expect(res.status).toBe(200);
    expect((await record('2022300001')).internshipTitle).toBe('Data intern');
    const mine = (await as('asha').get('/api/me/internship')).body.data.pendingChange;
    expect(mine).toMatchObject({ status: 'rejected', note: 'Please attach the offer letter first' });
  });

  it('after a rejection the student can ask again', async () => {
    const id = await requestFromAsha();
    await as('staff1').post(`/api/change-requests/${id}/reject`, { note: 'Wrong year' });
    const res = await as('asha').patch('/api/me/internship', { endDate: '2026-06-15' });
    expect(res.body.data.pendingChange.status).toBe('pending');
    expect(await ChangeRequest.countDocuments({ status: 'pending' })).toBe(1);
  });

  it('answers 404 for an unknown or malformed id', async () => {
    expect((await as('staff1').post(`/api/change-requests/${new mongoose.Types.ObjectId()}/approve`)).status).toBe(404);
    expect((await as('staff1').post('/api/change-requests/not-an-id/approve')).status).toBe(400);
  });

  it('is closed to students and evaluators', async () => {
    expect((await as('asha').get('/api/change-requests')).status).toBe(403);
    expect((await as('lead').get('/api/change-requests')).status).toBe(403);
  });
});
