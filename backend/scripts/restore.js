const fs = require('fs');
const path = require('path');
const { connectToPostgres, closePool } = require('../db/connection');
const { runMigrations } = require('../db/migrate');
const { deserializeBackup, restoreBackup } = require('../utils/backup');

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const drop = args.includes('--drop');

const run = async () => {
  const uri = process.env.RESTORE_DATABASE_URL;
  if (!uri) throw new Error('Set RESTORE_DATABASE_URL to the PostgreSQL database you want to restore INTO.');
  if (!file) throw new Error('Usage: RESTORE_DATABASE_URL="..." node backend/scripts/restore.js <backup-file> [--drop]');
  if (drop && process.env.I_UNDERSTAND_THIS_DELETES_DATA !== 'yes') {
    throw new Error('--drop replaces existing data. Re-run with I_UNDERSTAND_THIS_DELETES_DATA=yes if that is really intended.');
  }

  const backup = deserializeBackup(fs.readFileSync(path.resolve(file)), process.env.BACKUP_PASSPHRASE || null);
  console.log(`Backup taken at ${backup.meta.createdAt}`);

  await connectToPostgres(uri);
  await runMigrations();
  const restored = await restoreBackup(backup, { drop });
  Object.entries(restored).forEach(([name, count]) => console.log(`  restored ${name}: ${count}`));
  console.log('Restore complete.');
};

run()
  .catch((error) => {
    console.error('Restore FAILED:', error.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
