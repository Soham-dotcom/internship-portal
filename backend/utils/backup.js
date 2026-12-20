/**
 * Encrypted Whole-Database Backup and Restore for PostgreSQL (`portal.*`),
 * plus backward-compatible decryption (`readBackupPayload`) for legacy v1 MongoDB backups.
 */
const crypto = require('crypto');
const zlib = require('zlib');
const { query, withTransaction, clearAllCaches } = require('../db/connection');

const LEGACY_MONGO_VERSION = 1;
const POSTGRES_FORMAT_VERSION = 2;
const MAGIC_ENCRYPTED = Buffer.from('SPITBAK1');

// Dependency-ordered table list: parents before children for insert, reverse for delete.
const PORTAL_TABLES = [
  'academic_years',
  'users',
  'user_years',
  'sender_emails',
  'audit_logs',
  'internships',
  'weekly_reports',
  'internship_documents',
  'examiners',
  'evaluation_groups',
  'group_examiners',
  'group_members',
  'marks_submissions',
  'change_requests',
  'import_batches',
  'import_changes',
  'notices',
  'reminder_batches',
  'year_settings',
  'evaluation_settings',
  'mail_drafts',
  'legacy_unmodeled_documents',
];

const deriveKey = (passphrase, salt) => crypto.scryptSync(String(passphrase), salt, 32);

const encryptBuffer = (gz, passphrase) => {
  if (!passphrase) return gz;
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  const body = Buffer.concat([cipher.update(gz), cipher.final()]);
  return Buffer.concat([MAGIC_ENCRYPTED, salt, iv, cipher.getAuthTag(), body]);
};

const decryptBuffer = (buffer, passphrase) => {
  if (!buffer.subarray(0, MAGIC_ENCRYPTED.length).equals(MAGIC_ENCRYPTED)) {
    return buffer;
  }
  if (!passphrase) throw new Error('This backup is encrypted. Set BACKUP_PASSPHRASE.');
  let offset = MAGIC_ENCRYPTED.length;
  const salt = buffer.subarray(offset, offset += 16);
  const iv = buffer.subarray(offset, offset += 12);
  const tag = buffer.subarray(offset, offset += 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(buffer.subarray(offset)), decipher.final()]);
  } catch {
    throw new Error('Could not decrypt the backup: wrong passphrase or the file is damaged.');
  }
};

/**
 * Reads either a legacy v1 MongoDB backup (used by `import-mongo-backup.js`)
 * or a v2 PostgreSQL backup. Throws on unrecognized format or tampered ciphertext.
 */
const readBackupPayload = (buffer, passphrase) => {
  const gz = decryptBuffer(buffer, passphrase);
  const raw = JSON.parse(zlib.gunzipSync(gz).toString('utf8'));
  if (![LEGACY_MONGO_VERSION, POSTGRES_FORMAT_VERSION].includes(raw?.meta?.formatVersion)) {
    throw new Error('Unrecognised backup format.');
  }
  return raw;
};

/**
 * Dumps all `portal.*` tables inside a REPEATABLE READ read-only transaction
 * so cross-table foreign keys are 100% consistent in the snapshot.
 */
const createBackup = async (client = null) => {
  const tables = {};
  const counts = {};

  const dumpAll = async (tx) => {
    for (const table of PORTAL_TABLES) {
      // eslint-disable-next-line no-await-in-loop
      const { rows } = await query(`SELECT * FROM portal.${table}`, [], tx);
      tables[table] = rows;
      counts[`portal.${table}`] = rows.length;
    }
  };

  if (client) {
    await dumpAll(client);
  } else {
    await withTransaction(async (tx) => {
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await dumpAll(tx);
    });
  }

  return {
    meta: {
      formatVersion: POSTGRES_FORMAT_VERSION,
      engine: 'postgresql',
      createdAt: new Date().toISOString(),
      counts,
    },
    tables,
  };
};

const serializeBackup = (backup, passphrase) => {
  const payload = JSON.stringify(backup);
  const gz = zlib.gzipSync(Buffer.from(payload, 'utf8'));
  return encryptBuffer(gz, passphrase);
};

const deserializeBackup = (buffer, passphrase) => {
  const raw = readBackupPayload(buffer, passphrase);
  if (raw?.meta?.formatVersion !== POSTGRES_FORMAT_VERSION || !raw.tables) {
    throw new Error('This file is a legacy v1 MongoDB backup; use import-mongo-backup.js to import it into PostgreSQL.');
  }
  return raw;
};

/**
 * Restores a v2 PostgreSQL backup into `portal.*` inside a single ACID transaction.
 * Refuses to write if any table is non-empty unless `drop: true` is passed.
 */
const restoreBackup = async (backup, { drop = false, client = null } = {}) => {
  if (!backup?.tables) throw new Error('Invalid PostgreSQL backup object.');

  const restored = {};
  await withTransaction(async (tx) => {
    if (!drop) {
      for (const table of PORTAL_TABLES) {
        // eslint-disable-next-line no-await-in-loop
        const { rows } = await tx.query(`SELECT count(*)::int AS cnt FROM portal.${table}`);
        if (rows[0].cnt > 0) {
          throw new Error(`Refusing to restore: portal.${table} is not empty (${rows[0].cnt} rows). Use --drop to replace.`);
        }
      }
    } else {
      await tx.query(`
        TRUNCATE TABLE
          portal.audit_logs,
          portal.sender_emails,
          portal.user_years,
          portal.users,
          portal.academic_years,
          portal.legacy_unmodeled_documents
        RESTART IDENTITY CASCADE
      `);
    }

    // Fetch column data types so JSONB vs array columns serialize accurately
    const { rows: colMeta } = await tx.query(`
      SELECT table_name, column_name, data_type
      FROM information_schema.columns
      WHERE table_schema = 'portal'
    `);
    const typeMap = new Map(colMeta.map((c) => [`${c.table_name}.${c.column_name}`, c.data_type]));

    for (const table of PORTAL_TABLES) {
      const rows = backup.tables[table] || [];
      restored[`portal.${table}`] = rows.length;
      if (!rows.length) continue;

      const cols = Object.keys(rows[0]);
      const quotedCols = cols.map((c) => `"${c.replace(/"/g, '""')}"`).join(', ');

      for (const row of rows) {
        const vals = cols.map((c) => {
          const val = row[c];
          if (val === null || val === undefined) return null;
          const dt = typeMap.get(`${table}.${c}`);
          if (dt === 'jsonb' || dt === 'json') {
            return typeof val === 'string' ? val : JSON.stringify(val);
          }
          return val;
        });
        const placeholders = cols.map((c, idx) => {
          const dt = typeMap.get(`${table}.${c}`);
          return (dt === 'jsonb') ? `$${idx + 1}::jsonb` : `$${idx + 1}`;
        }).join(', ');

        // eslint-disable-next-line no-await-in-loop
        await tx.query(
          `INSERT INTO portal.${table} (${quotedCols}) VALUES (${placeholders})`,
          vals,
        );
      }
    }
  }, { client });

  clearAllCaches();
  return restored;
};

module.exports = {
  PORTAL_TABLES,
  POSTGRES_FORMAT_VERSION,
  readBackupPayload,
  createBackup,
  serializeBackup,
  deserializeBackup,
  restoreBackup,
};
