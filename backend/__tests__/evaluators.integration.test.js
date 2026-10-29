/**
 * Evaluator self-service (ROLE_ACCESS_PLAN T10–T12b): own groups, roster download,
 * marks for own students and own components only, and "Submit marks".
 *
 * Abuse cases first: another evaluator's student, another type's component,
 * locked marks, editing after submitting, other roles.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const xlsx = require('xlsx');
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
const { getGroupModel } = require('../models/Group');
const { getMentorModel } = require('../models/Mentor');
const { getInternalMentorModel } = require('../models/InternalMentor');
const { getYearSettingsModel } = require('../models/YearSettings');
const { getAuditLogModel } = require('../models/AuditLog');

jest.setTimeout(120000);

const base = { status: 'active', allowedYears: [], tokenVersion: 0 };
const USERS = {
  lead: { ...base, _id: 'lead', username: 'lead@company.com', role: 'external_evaluator', link: { email: 'lead@company.com' } },
  other: { ...base, _id: 'other', username: 'other@company.com', role: 'external_evaluator', link: { email: 'other@company.com' } },
  prof: { ...base, _id: 'prof', username: 'rao@spit.ac.in', role: 'internal_examiner', link: { email: 'rao@spit.ac.in' } },
  asha: { ...base, _id: 'asha', username: '2022300001', role: 'student', link: { uid: '2022300001' } },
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
    put: (u, body) => request(app).put(u).set(h).send(body),
    post: (u, body = {}) => request(app).post(u).set(h).send(body),
    download: (u) => request(app).get(u).set(h).buffer(true)
      .parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }),
  };
};

let Internship;
let Group;
let YearSettings;
let group7;
let group8;
let mongo;
const marksOf = async (uid) => Internship.findOne({ uid }).lean();

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const db = getYearDb('2026');
  Internship = getInternshipModel(db);
  Group = getGroupModel(db);
  YearSettings = getYearSettingsModel(db);
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});
beforeEach(async () => {
  const db = getYearDb('2026');
  await Promise.all([Internship.deleteMany({}), Group.deleteMany({}), YearSettings.deleteMany({}),
    getMentorModel(db).deleteMany({}), getInternalMentorModel(db).deleteMany({})]);
  const [asha, rohan, zaid] = await Internship.create([
    { uid: '2022300001', name: 'Asha Patil', email: 'asha@mail.com', phone: '9000000001', branch: 'COMPS', companyName: 'Acme', stipend: '20000' },
    { uid: '2022300002', name: 'Rohan Shah', branch: 'EXTC' },
    { uid: '2022300003', name: 'Zaid Khan', branch: 'IT' },
  ]);
  // Stored with different capitalisation than the account: must still match.
  const [lead, other] = await getMentorModel(db).create([
    { name: 'Industry Lead', email: 'Lead@Company.com' }, { name: 'Other Lead', email: 'other@company.com' },
  ]);
  const [prof] = await getInternalMentorModel(db).create([{ name: 'Prof. Rao', email: 'rao@spit.ac.in' }]);
  [group7, group8] = await Group.create([
    { name: 'Group 7', students: [asha._id, rohan._id], externalMentor: lead._id, internalMentor: prof._id },
    { name: 'Group 8', students: [zaid._id], externalMentor: other._id, internalMentor: prof._id },
  ]);
});

describe('GET /api/me/groups', () => {
  it('an external evaluator sees only their groups, their students, and only their components', async () => {
    const res = await as('lead').get('/api/me/groups');
    expect(res.status).toBe(200);
    expect(res.body.data.components).toEqual(['external_marks', 'external_viva_marks']);
    expect(res.body.data.groups.map((g) => g.name)).toEqual(['Group 7']);
    const [asha] = res.body.data.groups[0].students;
    expect(asha).toEqual({
      uid: '2022300001', name: 'Asha Patil', branch: 'COMPS', email: 'asha@mail.com', companyName: 'Acme',
      internshipTitle: '', marks: { external_marks: 0, external_viva_marks: 0 },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/9000000001|20000|internal_viva|Zaid/);
  });

  it('an internal examiner sees every group they examine, with the internal viva only', async () => {
    const res = await as('prof').get('/api/me/groups');
    expect(res.body.data.components).toEqual(['internal_viva_marks']);
    expect(res.body.data.groups.map((g) => g.name)).toEqual(['Group 7', 'Group 8']);
  });

  it('reports locks and submissions per component', async () => {
    await YearSettings.create({ key: 'default', marksLocks: [{ field: 'external_viva_marks', lockedAt: new Date(), lockedBy: 'root' }] });
    const res = await as('lead').get('/api/me/groups');
    expect(res.body.data.locks).toEqual({ external_marks: false, external_viva_marks: true });
    expect(res.body.data.groups[0].submitted).toEqual({ external_marks: null, external_viva_marks: null });
  });

  it('is for evaluators only', async () => {
    expect((await as('asha').get('/api/me/groups')).status).toBe(403);
    expect((await as('staff1').get('/api/me/groups')).status).toBe(403);
  });
});

describe('GET /api/me/groups/:groupId/roster', () => {
  it('downloads the same Excel roster evaluators get by email, for their own group', async () => {
    const res = await as('lead').download(`/api/me/groups/${group7._id}/roster`);
    expect(res.status).toBe(200);
    const rows = xlsx.utils.sheet_to_json(xlsx.read(res.body, { type: 'buffer' }).Sheets['Group 7']);
    expect(rows.map((r) => r.UID)).toEqual(['2022300001', '2022300002']);
  });

  it('answers 404 for a group that is not theirs, and 400 for a malformed id', async () => {
    expect((await as('lead').get(`/api/me/groups/${group8._id}/roster`)).status).toBe(404);
    expect((await as('lead').get('/api/me/groups/nope/roster')).status).toBe(400);
  });
});

describe('PUT /api/me/students/:uid/marks', () => {
  it('saves own components for own students, recorded old → new', async () => {
    const res = await as('lead').put('/api/me/students/2022300001/marks', { external_marks: 82, external_viva_marks: 31.5 });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ uid: '2022300001', marks: { external_marks: 82, external_viva_marks: 31.5 } });
    expect((await marksOf('2022300001')).external_viva_marks).toBe(31.5);

    let entry = null;
    for (let i = 0; i < 150 && !entry; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      entry = await getAuditLogModel(getSharedDb()).findOne({ action: 'me.marks-update', 'details.changes.field': 'external_viva_marks' }).lean();
      // eslint-disable-next-line no-await-in-loop
      if (!entry) await new Promise((r) => setTimeout(r, 30));
    }
    expect(entry.details).toMatchObject({ uid: '2022300001' });
    expect(entry.details.changes).toEqual(expect.arrayContaining([{ field: 'external_marks', from: 0, to: 82 }]));
  });

  it('another evaluator\'s student is "not found" (no hint that it exists)', async () => {
    const res = await as('lead').put('/api/me/students/2022300003/marks', { external_marks: 90 });
    expect(res.status).toBe(404);
    expect((await marksOf('2022300003')).external_marks).toBe(0);
    expect((await as('lead').put('/api/me/students/9999999999/marks', { external_marks: 90 })).status).toBe(404);
  });

  it('a component that belongs to the other evaluator type is refused, and nothing is saved', async () => {
    const res = await as('lead').put('/api/me/students/2022300001/marks', { external_marks: 70, internal_viva_marks: 40 });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('COMPONENT_NOT_ALLOWED');
    expect((await marksOf('2022300001')).external_marks).toBe(0);
  });

  it('out-of-range marks are refused as a whole', async () => {
    const res = await as('prof').put('/api/me/students/2022300001/marks', { internal_viva_marks: 41 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  it('locked marks cannot be changed, with no override for evaluators', async () => {
    await YearSettings.create({ key: 'default', marksLocks: [{ field: 'external_marks', lockedAt: new Date(), lockedBy: 'root' }] });
    const res = await as('lead').put('/api/me/students/2022300001/marks', { external_marks: 70 });
    expect(res.status).toBe(423);
    expect((await marksOf('2022300001')).external_marks).toBe(0);
  });
});

describe('Submit marks (roadmap 7.1)', () => {
  it('submitting a group freezes the evaluator\'s components for it', async () => {
    await as('lead').put('/api/me/students/2022300001/marks', { external_marks: 82 });
    const res = await as('lead').post(`/api/me/groups/${group7._id}/submit`);
    expect(res.status).toBe(200);
    expect(res.body.data.submitted).toEqual(['external_marks', 'external_viva_marks']);

    const edit = await as('lead').put('/api/me/students/2022300001/marks', { external_marks: 90 });
    expect(edit.status).toBe(409);
    expect(edit.body.code).toBe('MARKS_SUBMITTED');
    // The internal examiner of the same group is unaffected.
    expect((await as('prof').put('/api/me/students/2022300001/marks', { internal_viva_marks: 30 })).status).toBe(200);

    const groups = (await as('lead').get('/api/me/groups')).body.data.groups;
    expect(groups[0].submitted.external_marks).toBeTruthy();
  });

  it('submitting twice is a 409; another evaluator\'s group is a 404', async () => {
    await as('lead').post(`/api/me/groups/${group7._id}/submit`);
    expect((await as('lead').post(`/api/me/groups/${group7._id}/submit`)).status).toBe(409);
    expect((await as('lead').post(`/api/me/groups/${group8._id}/submit`)).status).toBe(404);
  });

  it('the office can reopen a submitted component, and the evaluator can edit again', async () => {
    await as('lead').post(`/api/me/groups/${group7._id}/submit`);
    const reopen = await as('staff1').post(`/api/groups/${group7._id}/reopen-marks`, { field: 'external_marks' });
    expect(reopen.status).toBe(200);
    expect((await as('lead').put('/api/me/students/2022300001/marks', { external_marks: 91 })).status).toBe(200);
    expect((await as('lead').put('/api/me/students/2022300001/marks', { external_viva_marks: 20 })).status).toBe(409);

    // Resubmitting covers only the reopened component.
    const again = await as('lead').post(`/api/me/groups/${group7._id}/submit`);
    expect(again.status).toBe(200);
    expect(again.body.data.submitted).toEqual(['external_marks']);
  });
});
