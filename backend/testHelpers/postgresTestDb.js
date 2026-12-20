/**
 * Shared PostgreSQL test harness for integration tests.
 *
 * Connects to `portal_migration_test`, ensures `001_portal_schema.sql` is applied,
 * truncates operational tables in `resetTestDb()` (~2ms), and provides concise
 * seeding & assertion helpers across all portal domains.
 */
const {
  generateObjectId,
  connectToPostgres,
  closePool,
  query,
  ensureAcademicYear,
  setSimulatedDisconnected,
  clearAllCaches,
} = require('../db/connection');
const { runMigrations, truncateAllPortalTables } = require('../db/migrate');
const usersRepo = require('../db/repositories/usersRepo');
const auditRepo = require('../db/repositories/auditRepo');
const settingsRepo = require('../db/repositories/settingsRepo');
const internshipsRepo = require('../db/repositories/internshipsRepo');
const groupsRepo = require('../db/repositories/groupsRepo');
const reviewsRepo = require('../db/repositories/reviewsAndCommsRepo');

if (typeof jest !== 'undefined' && typeof jest.setTimeout === 'function') {
  jest.setTimeout(25000);
}

let initialized = false;

const setupTestDb = async () => {
  process.env.NODE_ENV = 'test';
  // Never let a production DATABASE_URL in .env be targeted by tests; prefer TEST_DATABASE_URL or local .env.postgres.local
  if (process.env.TEST_DATABASE_URL) {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  } else if (process.env.DATABASE_URL && !/\/[^/?]+_test(\?|$)/i.test(process.env.DATABASE_URL)) {
    delete process.env.DATABASE_URL;
  }
  await connectToPostgres();
  if (!initialized) {
    await runMigrations();
    initialized = true;
  }
  await truncateAllPortalTables();
};

const resetTestDb = async () => {
  setSimulatedDisconnected(false);
  await truncateAllPortalTables();
};

const teardownTestDb = async () => {
  setSimulatedDisconnected(false);
  clearAllCaches();
  await closePool();
  initialized = false;
};

const seedStudents = async (year, items) => {
  const list = Array.isArray(items) ? items : [items];
  const out = [];
  for (const item of list) {
    // eslint-disable-next-line no-await-in-loop
    out.push(await internshipsRepo.createInternship(year, item));
  }
  return Array.isArray(items) ? out : out[0];
};

const seedExaminers = async (year, kind, items) => {
  const list = Array.isArray(items) ? items : [items];
  const out = [];
  for (const item of list) {
    // eslint-disable-next-line no-await-in-loop
    out.push(await groupsRepo.createExaminer(year, kind, item));
  }
  return Array.isArray(items) ? out : out[0];
};

const seedGroups = async (year, items) => {
  const list = Array.isArray(items) ? items : [items];
  const out = [];
  for (const item of list) {
    // eslint-disable-next-line no-await-in-loop
    out.push(await groupsRepo.createGroup(year, item));
  }
  return Array.isArray(items) ? out : out[0];
};

const waitForAudit = async (action, predicate = null, maxPolls = 60) => {
  for (let i = 0; i < maxPolls; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const { rows } = await query(
      'SELECT * FROM portal.audit_logs WHERE action = $1 ORDER BY created_at DESC',
      [action],
    );
    const hydrated = rows.map(auditRepo.hydrateAuditLog);
    const found = predicate ? hydrated.find(predicate) : hydrated[0];
    if (found) return found;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 20));
  }
  return null;
};

module.exports = {
  generateObjectId,
  query,
  ensureAcademicYear,
  setSimulatedDisconnected,
  clearAllCaches,
  setupTestDb,
  resetTestDb,
  teardownTestDb,
  seedStudents,
  seedExaminers,
  seedGroups,
  waitForAudit,
  usersRepo,
  auditRepo,
  settingsRepo,
  internshipsRepo,
  groupsRepo,
  reviewsRepo,
};
