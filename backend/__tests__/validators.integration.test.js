const {
  generateObjectId,
  setupTestDb,
  resetTestDb,
  teardownTestDb,
  ensureAcademicYear,
  query,
  internshipsRepo,
} = require('../testHelpers/postgresTestDb');
const { verifyDatabaseConstraints } = require('../db/validators');

beforeAll(async () => {
  await setupTestDb();
});

afterAll(async () => {
  await teardownTestDb();
});

beforeEach(async () => {
  await resetTestDb();
  await ensureAcademicYear('2026');
});

describe('PostgreSQL database-level constraints & RLS', () => {
  it('verifies all required CHECK, UNIQUE, PRIMARY KEY constraints and RLS on portal.internships', async () => {
    const report = await verifyDatabaseConstraints();
    expect(report).toMatchObject({
      valid: true,
      missingConstraints: [],
      rlsEnabled: true,
    });
  });

  it.each([
    ['a malformed non-24-hex id', "INSERT INTO portal.internships (year, id, uid) VALUES ('2026', 'not-hex', 'U1')"],
    ['a missing NULL UID', `INSERT INTO portal.internships (year, id, uid) VALUES ('2026', '${'a'.repeat(24)}', NULL)`],
    ['an out-of-range viva mark (>40)', `INSERT INTO portal.internships (year, id, uid, external_viva_marks) VALUES ('2026', '${'b'.repeat(24)}', 'X1', 41)`],
    ['a negative viva mark', `INSERT INTO portal.internships (year, id, uid, internal_viva_marks) VALUES ('2026', '${'c'.repeat(24)}', 'X2', -1)`],
    ['an out-of-range external mark (>100)', `INSERT INTO portal.internships (year, id, uid, external_marks) VALUES ('2026', '${'d'.repeat(24)}', 'X3', 105)`],
    ['a branch not in the allowed enum', `INSERT INTO portal.internships (year, id, uid, branch) VALUES ('2026', '${'e'.repeat(24)}', 'X4', 'Comps')`],
    ['an invalid date string', `INSERT INTO portal.internships (year, id, uid, start_date) VALUES ('2026', '${'f'.repeat(24)}', 'X5', 'not-a-date')`],
  ])('rejects %s, even from raw SQL bypassing the app', async (_label, sql) => {
    await expect(query(sql)).rejects.toThrow();
  });

  it('accepts everything the app writes: creates, marks, soft delete, restore, and NULL pending marks', async () => {
    const student = await internshipsRepo.createInternship('2026', {
      uid: 'OK1',
      name: 'Valid',
      branch: 'CSE - AIML',
      startDate: new Date(),
    });
    expect(student.external_marks).toBeNull();
    await internshipsRepo.updateStudentMarksById('2026', student._id, { external_marks: 87.5, internal_viva_marks: 40 }, ['external_marks', 'internal_viva_marks']);
    await internshipsRepo.softDeleteInternship('2026', student._id, 'tester');
    await internshipsRepo.restoreInternship('2026', student._id);

    await query(
      'INSERT INTO portal.internships (year, id, uid, branch, start_date, external_viva_marks) VALUES ($1, $2, $3, $4, $5, $6)',
      ['2026', generateObjectId(), 'OK2', '', null, null],
    );

    const list = await internshipsRepo.listInternships('2026');
    expect(list).toHaveLength(2);
  });
});
