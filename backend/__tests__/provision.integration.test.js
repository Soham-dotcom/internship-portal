/**
 * POST /api/users/provision end to end (ROLE_ACCESS_PLAN R4), on an in-memory
 * replica set because the accounts are written in one transaction.
 */
const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

process.env.SHARED_DB_NAME = 'test-common';
process.env.YEAR_DB_PREFIX = 'test-year-';
process.env.ACADEMIC_YEARS = '2025,2026';

const { getSharedDb, getYearDb } = require('../db/connection');
const { getUserModel } = require('../models/User');
const { getInternshipModel } = require('../models/Internship');
const { getMentorModel } = require('../models/Mentor');
const { getAuditLogModel } = require('../models/AuditLog');
const { errorHandler } = require('../middleware/errorHandler');
const userRoutes = require('../routes/users');

jest.setTimeout(180000);

let replSet;
let User;

const app = (() => {
  const a = express();
  a.use(express.json());
  // Stand-in for authRequired: role from a test header, year fixed.
  a.use((req, res, next) => {
    const role = req.headers['x-test-role'] || 'admin';
    req.user = { id: 'tester', username: `test-${role}`, role };
    req.year = '2026';
    next();
  });
  a.use('/api/users', userRoutes);
  a.use(errorHandler);
  return a;
})();
const provision = (body, role = 'admin') => request(app).post('/api/users/provision').set('x-test-role', role).send(body);
const rowsOf = (csv) => csv.split('\n').slice(1).filter(Boolean).map((line) => line.split(','));

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replSet.getUri());
  User = getUserModel(getSharedDb());
  await User.init(); // unique index on username, before any insert
  const db = getYearDb('2026');
  await getInternshipModel(db).create([
    { uid: '2022300001', name: 'Asha Patil', email: 'asha@mail.com' },
    { uid: '2022300002', name: 'Rohan Shah', email: '' },
    { uid: '2022300003', name: 'Binned', deletedAt: new Date(), deletedBy: 'root' },
  ]);
  await getMentorModel(db).create([
    { name: 'Industry Lead', email: 'Lead@Company.com' },
    { name: 'Office Clash', email: 'root@spit.ac.in' },
  ]);
});
afterAll(async () => {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});
beforeEach(async () => {
  await User.deleteMany({});
  await User.create({ username: 'root@spit.ac.in', passwordHash: 'x', role: 'admin' });
});

describe('access and input', () => {
  it('is admin only', async () => {
    expect((await provision({ kind: 'students' }, 'staff')).status).toBe(403);
  });

  it('rejects an unknown kind', async () => {
    const res = await provision({ kind: 'everyone' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });
});

describe('students', () => {
  it('creates working, linked, must-change accounts for active students only', async () => {
    const res = await provision({ kind: 'students' });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(res.body.data).toMatchObject({ created: 2, alreadyHad: 0, reissued: 0 });
    expect(res.body.data.warnings).toHaveLength(1); // Rohan has no email

    const rows = rowsOf(res.body.data.credentialsCsv);
    expect(rows.map((r) => r[0]).sort()).toEqual(['2022300001', '2022300002']);
    for (const [username, password] of rows) {
      // eslint-disable-next-line no-await-in-loop
      const account = await User.findOne({ username }).lean();
      expect(account).toMatchObject({
        role: 'student', link: { uid: username }, allowedYears: ['2026'], mustChangePassword: true, status: 'active',
      });
      // eslint-disable-next-line no-await-in-loop
      expect(await bcrypt.compare(password, account.passwordHash)).toBe(true);
    }
  });

  it('is safe to run again: nothing duplicated, no passwords re-issued', async () => {
    await provision({ kind: 'students' });
    const again = await provision({ kind: 'students' });
    expect(again.body.data).toMatchObject({ created: 0, alreadyHad: 2 });
    expect(rowsOf(again.body.data.credentialsCsv)).toEqual([]);
    expect(await User.countDocuments({ role: 'student' })).toBe(2);
  });

  it('re-issues lost temporary passwords only for accounts never used, and ends their sessions', async () => {
    await provision({ kind: 'students' });
    await User.updateOne({ username: '2022300001' }, { mustChangePassword: false }); // Asha signed in
    const before = await User.findOne({ username: '2022300002' }).lean();

    const res = await provision({ kind: 'students', reissueUnused: true });
    expect(res.body.data.reissued).toBe(1);
    const [[username, password]] = rowsOf(res.body.data.credentialsCsv);
    expect(username).toBe('2022300002');
    const after = await User.findOne({ username }).lean();
    expect(await bcrypt.compare(password, after.passwordHash)).toBe(true);
    expect(after.tokenVersion).toBe((before.tokenVersion || 0) + 1);
  });

  it('records the run in the audit log without any password', async () => {
    const res = await provision({ kind: 'students' });
    const passwords = rowsOf(res.body.data.credentialsCsv).map((r) => r[1]);
    let entry = null;
    for (let i = 0; i < 120 && !entry; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      entry = await getAuditLogModel(getSharedDb()).findOne({ action: 'users.provision' }).sort({ _id: -1 }).lean();
      // eslint-disable-next-line no-await-in-loop
      if (!entry) await new Promise((r) => setTimeout(r, 50));
    }
    expect(entry.details).toMatchObject({ kind: 'students', created: 2 });
    for (const p of passwords) expect(JSON.stringify(entry)).not.toContain(p);
  });
});

describe('evaluators', () => {
  it('creates lower-case email accounts and never takes over an office account', async () => {
    const res = await provision({ kind: 'external' });
    expect(res.body.data).toMatchObject({ created: 1 });
    expect(res.body.data.problems[0]).toMatchObject({ username: 'root@spit.ac.in' });
    const lead = await User.findOne({ username: 'lead@company.com' }).lean();
    expect(lead).toMatchObject({ role: 'external_evaluator', link: { email: 'lead@company.com' } });
    expect((await User.findOne({ username: 'root@spit.ac.in' }).lean()).role).toBe('admin');
  });
});
