const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { connectToPostgres, closePool } = require('../db/connection');
const { createBackup, serializeBackup } = require('../utils/backup');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const args = process.argv.slice(2);
const argValue = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const run = async () => {
  const passphrase = process.env.BACKUP_PASSPHRASE || '';
  if (args.includes('--require-encryption') && passphrase.length < 16) {
    throw new Error('BACKUP_PASSPHRASE must be set (16+ characters) when --require-encryption is used.');
  }

  const outDir = path.resolve(argValue('--out', path.resolve(__dirname, '../../backups')));
  fs.mkdirSync(outDir, { recursive: true });

  await connectToPostgres(process.env.BACKUP_DATABASE_URL || process.env.DATABASE_URL);
  const backup = await createBackup();
  const stamp = backup.meta.createdAt.replace(/[:.]/g, '-');
  const file = path.join(outDir, `portal-pg-backup-${stamp}.json.gz${passphrase ? '.enc' : ''}`);
  fs.writeFileSync(file, serializeBackup(backup, passphrase || null));

  const total = Object.values(backup.meta.counts).reduce((a, b) => a + b, 0);
  console.log(`Backed up ${Object.keys(backup.meta.counts).length} PostgreSQL tables, ${total} rows.`);
  Object.entries(backup.meta.counts).forEach(([name, count]) => console.log(`  ${name}: ${count}`));
  console.log(`Wrote ${file}${passphrase ? ' (encrypted)' : ' (NOT encrypted: keep this file private)'}`);
};

run()
  .catch((error) => {
    console.error('Backup FAILED:', error.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
