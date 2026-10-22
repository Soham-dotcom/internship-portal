/**
 * Document checklist (roadmap 8.2 / ROLE_ACCESS_PLAN T8b): students submit links,
 * the office verifies or rejects them. Through the real route chain.
 *
 * Abuse cases first: unsafe links, unknown documents, verifying a link the office
 * never saw (the student replaced it meanwhile), other roles.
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
const { getYearDb, getSharedDb } = require('../db/connection');
const { getInternshipModel } = require('../models/Internship');
const { getYearSettingsModel } = require('../models/YearSettings');
const { getAuditLogModel } = require('../models/AuditLog');

jest.setTimeout(120000);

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
    put: (u, body) => request(app).put(u).set(h).send(body),
    post: (u, body = {}) => request(app).post(u).set(h).send(body),
  };
};
const IMPORTED = 'https://drive.google.com/file/d/imported/view';
const OFFER = 'https://drive.google.com/file/d/offer-v2/view';
const REPORT = 'https://drive.google.com/file/d/final-report/view';

let mongo;
let Internship;
let YearSettings;
let ashaId;
const docsOf = async (id) => Object.fromEntries((await as(id).get('/api/me/documents')).body.data.documents.map((d) => [d.key, d]));

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const db = getYearDb('2026');
  Internship = getInternshipModel(db);
  YearSettings = getYearSettingsModel(db);
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([Internship.deleteMany({}), YearSettings.deleteMany({})]);
  await getAuditLogModel(getSharedDb()).deleteMany({});
  const [asha] = await Internship.create([
    { uid: '2022300001', name: 'Asha Patil', documentLink: IMPORTED },
    { uid: '2022300002', name: 'Rohan Shah' },
  ]);
  ashaId = String(asha._id);
});

describe('student: GET /api/me/documents', () => {
  it('lists the four documents; the offer letter from the placement sheet shows as imported', async () => {
    const res = await as('asha').get('/api/me/documents');
    expect(res.status).toBe(200);
    const docs = res.body.data.documents;
    expect(docs.map((d) => d.key)).toEqual(['offerLetter', 'joiningLetter', 'completionCertificate', 'finalReport']);
    expect(docs[0]).toMatchObject({ label: 'Offer letter', link: IMPORTED, status: 'imported' });
    expect(docs[3]).toMatchObject({ label: 'Final report', link: '', status: 'missing' });
    expect(res.body.data.locked).toBe(false);
  });
});

describe('student: PUT /api/me/documents/:key', () => {
  it('submits a link for the office to verify', async () => {
    const res = await as('asha').put('/api/me/documents/finalReport', { link: REPORT });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ key: 'finalReport', link: REPORT, status: 'submitted' });
    expect((await docsOf('asha')).finalReport.status).toBe('submitted');
  });

  it('a new offer letter also updates the record the office already uses', async () => {
    await as('asha').put('/api/me/documents/offerLetter', { link: OFFER });
    expect((await Internship.findOne({ uid: '2022300001' }).lean()).documentLink).toBe(OFFER);
    expect((await docsOf('asha')).offerLetter).toMatchObject({ link: OFFER, status: 'submitted' });
  });

  it('refuses unsafe links and unknown documents', async () => {
    for (const link of ['http://x.com/a', 'javascript:alert(1)', 'https://user:pw@evil.com/x', '', 'not a link']) {
      // eslint-disable-next-line no-await-in-loop
      expect((await as('asha').put('/api/me/documents/finalReport', { link })).status).toBe(400);
    }
    expect((await as('asha').put('/api/me/documents/passport', { link: REPORT })).status).toBe(404);
    expect((await as('asha').put('/api/me/documents/__proto__', { link: REPORT })).status).toBe(404);
  });

  it('is refused while the year is locked', async () => {
    await YearSettings.create({ key: 'default', locked: true, lockedAt: new Date(), lockedBy: 'root' });
    expect((await as('asha').put('/api/me/documents/finalReport', { link: REPORT })).status).toBe(423);
  });

  it('is for students only', async () => {
    expect((await as('lead').get('/api/me/documents')).status).toBe(403);
    expect((await as('staff1').put('/api/me/documents/finalReport', { link: REPORT })).status).toBe(403);
  });
});

describe('office: verify or reject', () => {
  it('lists submitted documents waiting for review', async () => {
    await as('asha').put('/api/me/documents/finalReport', { link: REPORT });
    const res = await as('staff1').get('/api/documents');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([expect.objectContaining({
      studentId: ashaId, uid: '2022300001', name: 'Asha Patil', key: 'finalReport', label: 'Final report', link: REPORT, status: 'submitted',
    })]);
  });

  it('verifying marks it verified, and the student sees it', async () => {
    await as('asha').put('/api/me/documents/finalReport', { link: REPORT });
    const res = await as('staff1').post(`/api/documents/${ashaId}/finalReport/verify`, { link: REPORT });
    expect(res.status).toBe(200);
    expect((await docsOf('asha')).finalReport).toMatchObject({ status: 'verified', link: REPORT });
    expect((await as('staff1').get('/api/documents')).body.data).toEqual([]);
  });

  it('will not verify a link the office never saw (the student replaced it meanwhile)', async () => {
    await as('asha').put('/api/me/documents/finalReport', { link: REPORT });
    await as('asha').put('/api/me/documents/finalReport', { link: `${REPORT}?v=2` });
    const res = await as('staff1').post(`/api/documents/${ashaId}/finalReport/verify`, { link: REPORT });
    expect(res.status).toBe(409);
    expect((await docsOf('asha')).finalReport.status).toBe('submitted');
  });

  it('rejecting needs a note; the student sees it and can submit again', async () => {
    await as('asha').put('/api/me/documents/finalReport', { link: REPORT });
    expect((await as('staff1').post(`/api/documents/${ashaId}/finalReport/reject`, { link: REPORT })).status).toBe(400);
    const res = await as('staff1').post(`/api/documents/${ashaId}/finalReport/reject`, { link: REPORT, note: 'The link asks for access' });
    expect(res.status).toBe(200);
    expect((await docsOf('asha')).finalReport).toMatchObject({ status: 'rejected', note: 'The link asks for access' });

    await as('asha').put('/api/me/documents/finalReport', { link: `${REPORT}?shared=1` });
    expect((await docsOf('asha')).finalReport).toMatchObject({ status: 'submitted', note: '' });
  });

  it('records submissions and reviews in the audit log', async () => {
    await as('asha').put('/api/me/documents/finalReport', { link: REPORT });
    await as('staff1').post(`/api/documents/${ashaId}/finalReport/verify`, { link: REPORT });
    let entries = [];
    for (let i = 0; i < 150 && entries.length < 2; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      entries = await getAuditLogModel(getSharedDb())
        .find({ action: { $in: ['me.document.submit', 'documents.verify'] } }).lean();
      // eslint-disable-next-line no-await-in-loop
      if (entries.length < 2) await new Promise((r) => setTimeout(r, 30));
    }
    expect(entries.map((e) => e.action).sort()).toEqual(['documents.verify', 'me.document.submit']);
    expect(entries.every((e) => e.details.uid === '2022300001' && e.details.document === 'finalReport')).toBe(true);
  });

  it('answers 404 for an unknown student or document, 400 for a malformed id', async () => {
    expect((await as('staff1').post(`/api/documents/${new mongoose.Types.ObjectId()}/finalReport/verify`, { link: REPORT })).status).toBe(404);
    expect((await as('staff1').post(`/api/documents/${ashaId}/passport/verify`, { link: REPORT })).status).toBe(404);
    expect((await as('staff1').post('/api/documents/nope/finalReport/verify', { link: REPORT })).status).toBe(400);
  });

  it('is closed to students and evaluators', async () => {
    expect((await as('asha').get('/api/documents')).status).toBe(403);
    expect((await as('lead').post(`/api/documents/${ashaId}/finalReport/verify`, { link: REPORT })).status).toBe(403);
  });
});
