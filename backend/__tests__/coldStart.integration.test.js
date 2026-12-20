const {
  setupTestDb,
  teardownTestDb,
  seedStudents,
  seedExaminers,
  seedGroups,
  query,
} = require('../testHelpers/postgresTestDb');
const { buildMentorDetails } = require('../routes/mentors');

beforeAll(async () => {
  await setupTestDb();
  const student = await seedStudents('2026', { uid: 'C1', name: 'Cold' });
  const mentor = await seedExaminers('2026', 'external', { name: 'M', email: 'm@example.com', isAssigned: true });
  await seedGroups('2026', { name: 'Group 1', students: [student._id], externalMentor: mentor._id });
});

afterAll(async () => {
  await teardownTestDb();
});

it('the evaluator directory works as the first request after a restart', async () => {
  const mentors = await buildMentorDetails('external', { year: '2026' });
  expect(mentors).toHaveLength(1);
  expect(mentors[0].studentsHandled).toBe(1);
  expect(mentors[0].assignedGroups[0]).toMatchObject({ name: 'Group 1', studentCount: 1 });
});

it('does not count students who are in the Recycle Bin', async () => {
  await query("UPDATE portal.internships SET deleted_at = now() WHERE year = '2026' AND uid = 'C1'");
  const [mentor] = await buildMentorDetails('external', { year: '2026' });
  expect(mentor.studentsHandled).toBe(0);
  expect(mentor.assignedGroups[0].studentCount).toBe(0);
  await query("UPDATE portal.internships SET deleted_at = NULL WHERE year = '2026' AND uid = 'C1'");
});

it('lists unassigned mentors with no groups', async () => {
  await seedExaminers('2026', 'external', { name: 'Free', email: 'free@example.com', isAssigned: false });
  const free = (await buildMentorDetails('external', { year: '2026' })).find((m) => m.name === 'Free');
  expect(free).toMatchObject({ groupCount: 0, studentsHandled: 0, assignedGroups: [] });
});
