const fs = require('node:fs');
const path = require('node:path');
const { connectToPostgres, closePool, withTransaction } = require('./connection');

if (require.main === module) {
  // eslint-disable-next-line global-require
  const dotenv = require('dotenv');
  dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
  dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true });
}

const MIGRATIONS_DIR = path.join(__dirname, 'postgres');
const ORDERED_MIGRATIONS = [
  '001_portal_schema.sql',
];

/**
 * Applies versioned PostgreSQL schema migrations idempotently via `pg`.
 * Zero `psql` CLI binary required.
 */
const runMigrations = async ({ force = false } = {}) => {
  await connectToPostgres();
  const applied = [];

  await withTransaction(async (client) => {
    await client.query('CREATE SCHEMA IF NOT EXISTS portal');
    await client.query(`
      CREATE TABLE IF NOT EXISTS portal.schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const { rows } = await client.query('SELECT version FROM portal.schema_migrations');
    const done = new Set(rows.map((r) => r.version));

    for (const file of ORDERED_MIGRATIONS) {
      if (!force && done.has(file)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query(sql);
      await client.query(
        'INSERT INTO portal.schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO UPDATE SET applied_at = now()',
        [file],
      );
      applied.push(file);
    }
  });

  return applied;
};

/**
 * Truncates every operational table in `portal` (test-only helper; refuses to run
 * unless database name ends with `_test` or `NODE_ENV === 'test'`).
 */
const truncateAllPortalTables = async () => {
  const { getPool, clearAllCaches } = require('./connection');
  const p = getPool();
  const { rows } = await p.query('SELECT current_database() AS db');
  const dbName = rows[0]?.db || '';
  if (!dbName.endsWith('_test') && dbName !== 'portal_test') {
    throw new Error(`Refusing to truncate non-test database "${dbName}".`);
  }
  await p.query(`
    TRUNCATE TABLE
      portal.audit_logs,
      portal.sender_emails,
      portal.user_years,
      portal.users,
      portal.academic_years,
      portal.legacy_unmodeled_documents
    RESTART IDENTITY CASCADE
  `);
  clearAllCaches();
};

const resetPortalSchema = async () => {
  const { connectToPostgres, getPool, clearAllCaches } = require('./connection');
  await connectToPostgres();
  const p = getPool();
  const { rows } = await p.query('SELECT current_database() AS db');
  const dbName = rows[0]?.db || '';
  if (!dbName.endsWith('_test') && dbName !== 'portal_test') {
    throw new Error(`Refusing to reset schema on non-test database "${dbName}".`);
  }
  await p.query('DROP SCHEMA IF EXISTS portal CASCADE; DROP SCHEMA IF EXISTS portal_migration CASCADE;');
  clearAllCaches();
  return runMigrations({ force: true });
};

if (require.main === module) {
  const runner = process.argv.includes('--reset')
    ? resetPortalSchema()
    : runMigrations({ force: process.argv.includes('--force') });
  runner
    .then((applied) => {
      console.log(applied.length ? `Applied migrations: ${applied.join(', ')}` : 'Schema is already up to date.');
    })
    .catch((err) => {
      console.error('Migration failed:', err.message);
      process.exitCode = 1;
    })
    .finally(() => closePool());
}

module.exports = {
  runMigrations,
  resetPortalSchema,
  truncateAllPortalTables,
};
