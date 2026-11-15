/**
 * GET /api/me/internship (ROLE_ACCESS_PLAN T6): a student's own record, group and
 * examiners. Abuse cases first: other students' data, marks before publishing,
 * fields a student has no reason to see, other roles.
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
const { getYearSettingsModel } = require('../models/YearSettings');

jest.setTimeout(120000);

const base = { status: 'active', allowedYears: [], tokenVersion: 0 };
const USERS = {
  asha: { ...base, _id: 'asha', username: '2022300001', role: 'student', link: { uid: '2022300001' } },
  rohan: { ...base, _id: 'rohan', username: '2022300002', role: 'student', link: { uid: '2022300002' } },
  loner: { ...base, _id: 'loner', username: '2022300003', role: 'student', link: { uid: '2022300003' } },
  binned: { ...base, _id: 'binned', username: '2022300004', role: 'student', link: { uid: '2022300004' } },
  lead: { ...base, _id: 'lead', username: 'lead@company.com', role: 'external_evaluator', link: { email: 'lead@company.com' } },
  staff1: { ...base, _id: 'staff1', username: 'helper', role: 'staff' },
};

const app = (() => {
  const a = express();
  a.use(express.json());
  mountProtectedApi(a, { authRequired: createAuthRequired({ findUser: async (id) => USERS[id] || null }) });
  a.use(errorHandler);
  return a;
})();
const get = (id, url = '/api/me/internship') => request(app).get(url)
  .set({ Authorization: `Bearer ${jwt.sign({ sub: id, year: '2026', tv: 0 }, process.env.JWT_SECRET)}` });

let mongo;
let YearSettings;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const db = getYearDb('2026');
  const Internship = getInternshipModel(db);
  const [asha, rohan] = await Internship.create([
    {
      uid: '2022300001', name: 'Asha Patil', email: 'asha@mail.com', phone: '9000000001', branch: 'COMPS',
      companyName: 'Acme', internshipTitle: 'Data intern', internshipType: 'Off-Campus', companyLocation: 'Pune',
      stipend: '20000', ctc: '12 LPA', external_marks: 81, internal_viva_marks: 33,
      // A stale copy of the group name: the real membership is Group.students.
      assignedGroupName: 'Group 99',
    },
    { uid: '2022300002', name: 'Rohan Shah', email: 'rohan@mail.com', companyName: 'Globex' },
    { uid: '2022300003', name: 'No Group' },
    { uid: '2022300004', name: 'Binned', deletedAt: new Date(), deletedBy: 'root' },
  ]);
  const [lead] = await getMentorModel(db).create([{ name: 'Industry Lead', email: 'lead@company.com', phone: '9888888888' }]);
  const [prof] = await getInternalMentorModel(db).create([{ name: 'Prof. Rao', email: 'rao@spit.ac.in', phone: '9777777777' }]);
  await getGroupModel(db).create([
    { name: 'Group 7', students: [asha._id], externalMentor: lead._id, internalMentor: prof._id },
    { name: 'Group 8', students: [rohan._id], externalMentor: lead._id },
  ]);
  YearSettings = getYearSettingsModel(db);
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

describe('GET /api/me/internship', () => {
  it('a student gets their own record, real group and both examiners (names and emails only)', async () => {
    const res = await get('asha');
    expect(res.status).toBe(200);
    const { student, group, examiners } = res.body.data;
    expect(student).toMatchObject({
      uid: '2022300001', name: 'Asha Patil', email: 'asha@mail.com', phone: '9000000001', branch: 'COMPS',
      companyName: 'Acme', internshipTitle: 'Data intern', internshipType: 'Off-Campus', companyLocation: 'Pune',
    });
    expect(group).toEqual({ name: 'Group 7' });
    expect(examiners).toEqual({
      internal: { name: 'Prof. Rao', email: 'rao@spit.ac.in' },
      external: { name: 'Industry Lead', email: 'lead@company.com' },
    });
  });

  it('never includes marks, compensation, internal ids or examiners\' phone numbers', async () => {
    const body = JSON.stringify((await get('asha')).body);
    for (const leak of ['external_marks', 'internal_viva_marks', '81', 'stipend', 'ctc', '12 LPA', '_id', '9888888888', '9777777777']) {
      expect(body).not.toContain(leak);
    }
  });

  it('each student sees only their own record, whatever the query string says', async () => {
    const res = await get('rohan', '/api/me/internship?uid=2022300001');
    expect(res.body.data.student.uid).toBe('2022300002');
    expect(JSON.stringify(res.body)).not.toContain('Asha');
    expect(res.body.data.group).toEqual({ name: 'Group 8' });
    expect(res.body.data.examiners).toEqual({ internal: null, external: { name: 'Industry Lead', email: 'lead@company.com' } });
  });

  it('a student not yet in a group gets group and examiners as null', async () => {
    const res = await get('loner');
    expect(res.body.data.group).toBeNull();
    expect(res.body.data.examiners).toEqual({ internal: null, external: null });
  });

  it('says which fields the student may change, and how', async () => {
    const res = await get('asha');
    expect(res.body.data.editableFields).toEqual({
      direct: [],
      needsApproval: ['phone', 'startDate', 'endDate', 'internshipTitle', 'companyLocation'],
    });
  });

  it('reports a locked year, so the page can go read-only', async () => {
    expect((await get('asha')).body.data.locked).toBe(false);
    await YearSettings.create({ key: 'default', locked: true, lockedAt: new Date(), lockedBy: 'root' });
    expect((await get('asha')).body.data.locked).toBe(true);
    await YearSettings.deleteMany({});
  });

  it('a binned student gets 404 NO_RECORD_THIS_YEAR', async () => {
    const res = await get('binned');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NO_RECORD_THIS_YEAR');
  });

  it('is for students only', async () => {
    expect((await get('lead')).status).toBe(403);
    expect((await get('staff1')).status).toBe(403);
  });
});
