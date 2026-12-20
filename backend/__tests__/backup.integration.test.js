const {
  setupTestDb,
  resetTestDb,
  teardownTestDb,
  seedStudents,
  seedGroups,
  usersRepo,
  internshipsRepo,
} = require('../testHelpers/postgresTestDb');
const {
  createBackup,
  serializeBackup,
  deserializeBackup,
  restoreBackup,
} = require('../utils/backup');

beforeAll(async () => {
  await setupTestDb();
});

afterAll(async () => {
  await teardownTestDb();
});

beforeEach(async () => {
  await resetTestDb();
  await usersRepo.createUser({ username: 'admin', passwordHash: 'hash', role: 'admin' });
  const [s1] = await seedStudents('2026', [
    { uid: 'A1', name: 'Asha', external_marks: 80, startDate: new Date('2026-01-05T00:00:00Z') },
    { uid: 'B2', name: 'Bilal', external_marks: 0 },
  ]);
  await seedGroups('2026', { name: 'Group 1', students: [s1._id] });
});

describe('PostgreSQL encrypted backup and restore', () => {
  it('captures every table of the portal schema', async () => {
    const backup = await createBackup();
    expect(backup.meta.engine).toBe('postgresql');
    expect(backup.meta.counts['portal.internships']).toBe(2);
    expect(backup.meta.counts['portal.users']).toBe(1);
    expect(backup.meta.counts['portal.evaluation_groups']).toBe(1);
    expect(backup.meta.counts['portal.group_members']).toBe(1);
  });

  it('round-trips through AES-256-GCM encryption and restores exact rows, types and unique constraints', async () => {
    const original = (await internshipsRepo.listInternships('2026')).sort((a, b) => a.uid.localeCompare(b.uid));
    const backup = await createBackup();
    const encrypted = serializeBackup(backup, 'a long test passphrase');
    const decoded = deserializeBackup(encrypted, 'a long test passphrase');

    await resetTestDb();
    await restoreBackup(decoded);

    const restored = (await internshipsRepo.listInternships('2026')).sort((a, b) => a.uid.localeCompare(b.uid));
    expect(restored).toEqual(original);
    expect(restored[0].startDate).toBeInstanceOf(Date);
    expect(restored[0].assignedGroupName).toBe('Group 1');

    // Unique constraint (year, uid) remains enforced after restore
    await expect(seedStudents('2026', { uid: 'A1', name: 'Dup' })).rejects.toThrow();
  });

  it('refuses to decrypt with the wrong passphrase', async () => {
    const backup = await createBackup();
    const encrypted = serializeBackup(backup, 'right passphrase here');
    expect(() => deserializeBackup(encrypted, 'wrong passphrase here')).toThrow();
  });

  it('reads an unencrypted backup when no passphrase was used', async () => {
    const backup = await createBackup();
    const plain = serializeBackup(backup, null);
    expect(deserializeBackup(plain, null).meta.counts).toEqual(backup.meta.counts);
  });

  it('refuses to restore over non-empty tables, and writes nothing', async () => {
    const backup = await createBackup();
    await usersRepo.createUser({ username: 'someone-new', passwordHash: 'x', role: 'staff' });

    await expect(restoreBackup(backup)).rejects.toThrow(/not empty/);
    const { total } = await usersRepo.listUsers({ roles: null });
    expect(total).toBe(2);
  });

  it('replaces existing data only when drop is explicitly requested', async () => {
    const backup = await createBackup();
    await resetTestDb();
    await seedStudents('2026', { uid: 'WRONG', name: 'Wrong' });

    await restoreBackup(backup, { drop: true });

    const uids = (await internshipsRepo.listInternships('2026')).map((d) => d.uid).sort();
    expect(uids).toEqual(['A1', 'B2']);
  });
});
