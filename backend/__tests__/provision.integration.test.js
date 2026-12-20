const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const {
  setupTestDb,
  resetTestDb,
  teardownTestDb,
  seedStudents,
  seedExaminers,
  waitForAudit,
  query,
  usersRepo,
} = require('../testHelpers/postgresTestDb');

process.env.ACADEMIC_YEARS = '2025,2026';

const { errorHandler } = require('../middleware/errorHandler');
const userRoutes = require('../routes/users');

const app = (() => {
  const a = express();
  a.use(express.json());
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
  await setupTestDb();
});
afterAll(async () => {
  await teardownTestDb();
});
beforeEach(async () => {
  await resetTestDb();
  await usersRepo.createUser({ username: 'root@spit.ac.in', passwordHash: 'x', role: 'admin' });
  await seedStudents('2026', [
    { uid: '2022300001', name: 'Asha Patil', email: 'asha@mail.com' },
    { uid: '2022300002', name: 'Rohan Shah', email: '' },
    { uid: '2022300003', name: 'Binned', deletedAt: new Date(), deletedBy: 'root' },
  ]);
  await seedExaminers('2026', 'external', [
    { name: 'Industry Lead', email: 'Lead@Company.com' },
    { name: 'Office Clash', email: 'root@spit.ac.in' },
  ]);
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
    expect(res.body.data.warnings).toHaveLength(1);

    const rows = rowsOf(res.body.data.credentialsCsv);
    expect(rows.map((r) => r[0]).sort()).toEqual(['2022300001', '2022300002']);
    for (const [username, password] of rows) {
      // eslint-disable-next-line no-await-in-loop
      const account = await usersRepo.findUserByUsername(username);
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
    const { rows } = await query("SELECT count(*)::int AS cnt FROM portal.users WHERE role = 'student'");
    expect(rows[0].cnt).toBe(2);
  });

  it('re-issues lost temporary passwords only for accounts never used, and ends their sessions', async () => {
    await provision({ kind: 'students' });
    const asha = await usersRepo.findUserByUsername('2022300001');
    await usersRepo.updateUserAccount(asha._id, { mustChangePassword: false });
    const before = await usersRepo.findUserByUsername('2022300002');

    const res = await provision({ kind: 'students', reissueUnused: true });
    expect(res.body.data.reissued).toBe(1);
    const [[username, password]] = rowsOf(res.body.data.credentialsCsv);
    expect(username).toBe('2022300002');
    const after = await usersRepo.findUserByUsername('2022300002');
    expect(await bcrypt.compare(password, after.passwordHash)).toBe(true);
    expect(after.tokenVersion).toBe((before.tokenVersion || 0) + 1);
  });

  it('records the run in the audit log without any password', async () => {
    const res = await provision({ kind: 'students' });
    const passwords = rowsOf(res.body.data.credentialsCsv).map((r) => r[1]);
    const entry = await waitForAudit('users.provision');
    expect(entry.details).toMatchObject({ kind: 'students', created: 2 });
    for (const p of passwords) expect(JSON.stringify(entry)).not.toContain(p);
  });
});

describe('evaluators', () => {
  it('creates lower-case email accounts and never takes over an office account', async () => {
    const res = await provision({ kind: 'external' });
    expect(res.body.data).toMatchObject({ created: 1 });
    expect(res.body.data.problems[0]).toMatchObject({ username: 'root@spit.ac.in' });
    const lead = await usersRepo.findUserByUsername('lead@company.com');
    expect(lead).toMatchObject({ role: 'external_evaluator', link: { email: 'lead@company.com' } });
    expect((await usersRepo.findUserByUsername('root@spit.ac.in')).role).toBe('admin');
  });
});
