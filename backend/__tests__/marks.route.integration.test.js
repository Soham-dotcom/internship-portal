/**
 * PUT /api/internships/:id/marks against PostgreSQL.
 *
 * Checks that marks are saved, invalid marks change nothing, other fields cannot
 * be smuggled through, and every change lands in the audit log with old and new values.
 */
const express = require('express');
const request = require('supertest');
const {
  generateObjectId,
  setupTestDb,
  resetTestDb,
  teardownTestDb,
  seedStudents,
  waitForAudit,
  internshipsRepo,
} = require('../testHelpers/postgresTestDb');
const internshipRoutes = require('../routes/internships');

const buildApp = () => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = { id: 'u1', username: 'tester', role: 'staff' };
    req.year = '2026';
    next();
  });
  app.use('/api/internships', internshipRoutes);
  return app;
};

beforeAll(async () => {
  await setupTestDb();
});

afterAll(async () => {
  await teardownTestDb();
});

let student;
beforeEach(async () => {
  await resetTestDb();
  student = await seedStudents('2026', { uid: '2022300002', name: 'Test Student', external_marks: 40 });
});

describe('PUT /api/internships/:id/marks', () => {
  it('saves valid marks and returns the stored values', async () => {
    const res = await request(buildApp())
      .put(`/api/internships/${student._id}/marks`)
      .send({ external_marks: 85, internal_viva_marks: 30 });

    expect(res.status).toBe(200);
    expect(res.body.data.external_marks).toBe(85);
    const stored = await internshipsRepo.findInternshipById('2026', student._id);
    expect(stored.external_marks).toBe(85);
    expect(stored.internal_viva_marks).toBe(30);
  });

  it('records old and new values in the audit log', async () => {
    await request(buildApp())
      .put(`/api/internships/${student._id}/marks`)
      .send({ external_marks: 85 });

    const entry = await waitForAudit('internships.marks-update');
    expect(entry).not.toBeNull();
    expect(entry.actorUsername).toBe('tester');
    expect(entry.details.uid).toBe('2022300002');
    expect(entry.details.changes).toEqual([{ field: 'external_marks', from: 40, to: 85 }]);
  });

  it('rejects an out-of-range mark and changes nothing', async () => {
    const res = await request(buildApp())
      .put(`/api/internships/${student._id}/marks`)
      .send({ external_marks: 70, external_viva_marks: 99 });

    expect(res.status).toBe(400);
    const stored = await internshipsRepo.findInternshipById('2026', student._id);
    expect(stored.external_marks).toBe(40);
  });

  it('cannot be used to change identity or group fields', async () => {
    await request(buildApp())
      .put(`/api/internships/${student._id}/marks`)
      .send({ external_marks: 60, uid: 'HACKED', name: 'Changed', assignedGroup: 'x' });

    const stored = await internshipsRepo.findInternshipById('2026', student._id);
    expect(stored.uid).toBe('2022300002');
    expect(stored.name).toBe('Test Student');
    expect(stored.assignedGroup).toBeNull();
  });

  it('returns 404 for an unknown student and 400 for a malformed id', async () => {
    const missing = await request(buildApp())
      .put(`/api/internships/${generateObjectId()}/marks`)
      .send({ external_marks: 50 });
    expect(missing.status).toBe(404);

    const malformed = await request(buildApp()).put('/api/internships/not-an-id/marks').send({ external_marks: 50 });
    expect(malformed.status).toBe(400);
  });
});
