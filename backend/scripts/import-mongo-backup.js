/**
 * CLI to validate or import an encrypted/gzipped MongoDB portal backup into PostgreSQL
 * using `pg` directly (zero `psql` CLI binary required).
 *
 * Usage:
 *   node backend/scripts/import-mongo-backup.js <backup-file> --check
 *   node backend/scripts/import-mongo-backup.js <backup-file> --apply
 */
const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true });
const { readBackupPayload } = require('../utils/backup');
const { connectToPostgres, closePool } = require('../db/connection');
const { runMigrations } = require('../db/migrate');
const { validateManifest, importMongoSnapshot } = require('../db/postgres/importMongoSnapshot');

const main = async () => {
  const rawArgs = process.argv.slice(2);
  let file = null;
  let option = null;
  for (let i = 0; i < rawArgs.length; i += 1) {
    if (rawArgs[i] === '--file' && rawArgs[i + 1]) {
      file = rawArgs[i + 1];
      i += 1;
    } else if (rawArgs[i] === '--check' || rawArgs[i] === '--apply') {
      option = rawArgs[i];
    } else if (!rawArgs[i].startsWith('--') && !file) {
      file = rawArgs[i];
    }
  }
  if (!file || !['--check', '--apply'].includes(option)) {
    throw new Error('Usage: node backend/scripts/import-mongo-backup.js [--file] <backup-file> --check|--apply');
  }

  const payload = readBackupPayload(fs.readFileSync(file), process.env.BACKUP_PASSPHRASE);
  validateManifest(payload);

  if (option === '--check') {
    console.log('MongoDB backup validated successfully:', {
      formatVersion: payload.meta?.formatVersion,
      createdAt: payload.meta?.createdAt,
      collections: Object.keys(payload.meta?.counts || {}).length,
    });
    return;
  }

  await connectToPostgres();
  await runMigrations();
  const result = await importMongoSnapshot(payload);
  console.log('Imported MongoDB backup into PostgreSQL:', result.summary);
  if (result.warnings.length) {
    console.warn(`Warnings (${result.warnings.length}):`);
    for (const w of result.warnings.slice(0, 20)) console.warn(`  - ${w}`);
  }
};

if (require.main === module) {
  main()
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    })
    .finally(() => closePool());
}

