/**
 * Group operations are all-or-nothing in PostgreSQL ACID transactions.
 *
 * Each "fails halfway" test lets the first SQL write execute inside BEGIN,
 * makes a subsequent statement in the same transaction throw, and verifies
 * that PostgreSQL ROLLBACK leaves zero partial writes behind.
 */
const express = require('express');
const request = require('supertest');
const { getPool } = require('../db/connection');
const {
  setupTestDb,
  resetTestDb,
  teardownTestDb,
  seedStudents,
  seedExaminers,
  seedGroups,
  query,
  internshipsRepo,
  groupsRepo,
} = require('../testHelpers/postgresTestDb');
const { errorHandler } = require('../middleware/errorHandler');
const groupRoutes = require('../routes/groups');

const buildApp = (role = 'admin') => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = { id: 'u1', username: 'tester', role };
    req.year = '2026';
    next();
  });
  app.use('/api/groups', groupRoutes);
  app.use(errorHandler);
  return app;
};

const assignedCount = async () => {
  const { rows } = await query("SELECT count(*)::int AS cnt FROM portal.active_internships WHERE year = '2026' AND assigned_group IS NOT NULL");
  return rows[0].cnt;
};

const groupCount = async () => {
  const { rows } = await query("SELECT count(*)::int AS cnt FROM portal.evaluation_groups WHERE year = '2026'");
  return rows[0].cnt;
};

const assignedMentorCount = async () => {
  const examiners = await groupsRepo.listExaminers('2026', 'external');
  return examiners.filter((e) => e.isAssigned).length;
};

/**
 * Intercepts the next pooled transaction client so a statement matching `sqlRegex`
 * throws after earlier writes in the transaction have already executed on PostgreSQL.
 */
const failOnSqlInsideNextTransaction = (sqlRegex) => {
  const pool = getPool();
  const realConnect = pool.connect.bind(pool);
  jest.spyOn(pool, 'connect').mockImplementationOnce(async () => {
    const client = await realConnect();
    const realQuery = client.query.bind(client);
    const querySpy = jest.spyOn(client, 'query').mockImplementation(async (sql, params) => {
      if (typeof sql === 'string' && sqlRegex.test(sql)) {
        querySpy.mockRestore();
        throw new Error('simulated mid-transaction failure');
      }
      return realQuery(sql, params);
    });
    return client;
  });
};

beforeAll(async () => {
  await setupTestDb();
});

afterAll(async () => {
  await teardownTestDb();
});

beforeEach(async () => {
  jest.restoreAllMocks();
  await resetTestDb();
  await seedStudents('2026', Array.from({ length: 10 }, (_, i) => ({ uid: `S${i}`, name: `Student ${i}` })));
});

describe('POST /api/groups/generate', () => {
  it('saves groups and assignments together', async () => {
    const res = await request(buildApp()).post('/api/groups/generate').send({ groupSize: 5, assignToGroups: true });
    expect(res.status).toBe(200);
    expect(await groupCount()).toBe(2);
    expect(await assignedCount()).toBe(10);
  });

  it('a preview (assignToGroups false) writes nothing', async () => {
    const res = await request(buildApp()).post('/api/groups/generate').send({ groupSize: 5 });
    expect(res.status).toBe(200);
    expect(res.body.data.totalGroups).toBe(2);
    expect(await groupCount()).toBe(0);
    expect(await assignedCount()).toBe(0);
  });

  it('fails halfway -> rolls back evaluation_groups so nothing is left behind', async () => {
    failOnSqlInsideNextTransaction(/INSERT INTO portal\.group_members/i);
    const res = await request(buildApp()).post('/api/groups/generate').send({ groupSize: 5, assignToGroups: true });
    expect(res.status).toBe(500);
    expect(await assignedCount()).toBe(0);
    expect(await groupCount()).toBe(0);
  });

  it('never names a new group the same as an existing one', async () => {
    await request(buildApp()).post('/api/groups/generate').send({ groupSize: 5, numGroups: 1, assignToGroups: true });
    await request(buildApp()).post('/api/groups/generate').send({ groupSize: 5, numGroups: 1, assignToGroups: true });
    const names = (await groupsRepo.loadGroupsHydrated('2026', { populateStudents: false, populateMentors: false }))
      .map((g) => g.name)
      .sort();
    expect(names).toEqual(['Group 1', 'Group 2']);
  });

  it('never puts a student who is already a group member into a second group', async () => {
    const s0 = await internshipsRepo.findInternshipByUid('2026', 'S0');
    await seedGroups('2026', { name: 'Group 9', students: [s0._id] });
    const res = await request(buildApp()).post('/api/groups/generate').send({ groupSize: 9, assignToGroups: true });
    expect(res.status).toBe(200);
    expect(res.body.data.totalStudents).toBe(9);
    const { rows } = await query(
      "SELECT count(*)::int AS cnt FROM portal.group_members WHERE year = '2026' AND student_id = $1",
      [s0._id],
    );
    expect(rows[0].cnt).toBe(1);
  });

  it('explains when the requested groups need more students than exist', async () => {
    const res = await request(buildApp()).post('/api/groups/generate').send({ groupSize: 5, numGroups: 3, assignToGroups: true });
    expect(res.status).toBe(400);
    expect(res.body.suggestion).toBeTruthy();
  });
});

describe('POST /api/groups/unassign', () => {
  beforeEach(async () => {
    await request(buildApp()).post('/api/groups/generate').send({ groupSize: 5, randomize: false, assignToGroups: true });
  });

  it('unassigns students, removes them from groups and deletes emptied groups', async () => {
    const groups = await groupsRepo.loadGroupsHydrated('2026');
    const firstGroup = groups.find((g) => g.name === 'Group 1');
    const uids = firstGroup.students.map((s) => s.uid);

    const res = await request(buildApp()).post('/api/groups/unassign').send({ uids });
    expect(res.status).toBe(200);
    expect(res.body.groupsDeleted).toBe(1);
    expect(await groupCount()).toBe(1);
    expect(await assignedCount()).toBe(5);
  });

  it('fails halfway -> students stay assigned and in their group', async () => {
    failOnSqlInsideNextTransaction(/FROM portal\.evaluation_groups eg/i);
    const res = await request(buildApp()).post('/api/groups/unassign').send({ uids: ['S0', 'S1'] });
    expect(res.status).toBe(500);
    expect(await assignedCount()).toBe(10);
  });

  it('rejects a request with no UIDs', async () => {
    const res = await request(buildApp()).post('/api/groups/unassign').send({});
    expect(res.status).toBe(400);
  });
});

describe('POST /api/groups/clear-all', () => {
  beforeEach(async () => {
    await request(buildApp()).post('/api/groups/generate').send({ groupSize: 5, assignToGroups: true });
    const mentor = await seedExaminers('2026', 'external', { name: 'M', email: 'm@example.com', isAssigned: true });
    const groups = await groupsRepo.loadGroupsHydrated('2026', { populateStudents: false, populateMentors: false });
    const g1 = groups.find((g) => g.name === 'Group 1');
    await query(
      "INSERT INTO portal.group_examiners (year, group_id, kind, examiner_id) VALUES ('2026', $1, 'external', $2)",
      [g1._id, mentor._id],
    );
  });

  it('clears everything in one go', async () => {
    const res = await request(buildApp()).post('/api/groups/clear-all');
    expect(res.status).toBe(200);
    expect(await groupCount()).toBe(0);
    expect(await assignedCount()).toBe(0);
    expect(await assignedMentorCount()).toBe(0);
  });

  it('fails halfway -> groups, assignments and mentors are all untouched', async () => {
    failOnSqlInsideNextTransaction(/UPDATE portal\.examiners SET manual_assigned = false/i);
    const res = await request(buildApp()).post('/api/groups/clear-all');
    expect(res.status).toBe(500);
    expect(await groupCount()).toBe(2);
    expect(await assignedCount()).toBe(10);
    expect(await assignedMentorCount()).toBe(1);
  });

  it('is refused for staff', async () => {
    const res = await request(buildApp('staff')).post('/api/groups/clear-all');
    expect(res.status).toBe(403);
    expect(await groupCount()).toBe(2);
  });
});
