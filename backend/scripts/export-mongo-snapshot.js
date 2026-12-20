/**
 * Strictly READ-ONLY MongoDB Atlas Snapshot Exporter.
 *
 * Connects to `MONGODB_URI` with `readPreference: 'secondaryPreferred'` and performs
 * ONLY read operations (`listDatabases`, `listCollections`, `indexes`, `find`).
 * Writes a v1-compatible gzipped (and optionally AES-256-GCM encrypted) snapshot file
 * into `backups/` ready for `backend/scripts/import-mongo-backup.js --apply`.
 *
 * Usage:
 *   node backend/scripts/export-mongo-snapshot.js [--out backups/mongo-atlas-readonly-snapshot.json.gz]
 */
const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const { MongoClient } = require('mongodb');
const { EJSON } = require('bson');
const { serializeBackup } = require('../utils/backup');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const args = process.argv.slice(2);
const argValue = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const run = async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is not set in .env');
  }

  const sharedDb = process.env.SHARED_DB_NAME || 'spit-common';
  const yearPrefix = process.env.YEAR_DB_PREFIX || 'spit-internships-';
  const configuredYears = String(process.env.ACADEMIC_YEARS || '')
    .split(',')
    .map((y) => y.trim())
    .filter(Boolean);

  const passphrase = process.env.BACKUP_PASSPHRASE || '';
  const defaultOut = path.resolve(
    __dirname,
    `../../backups/mongo-atlas-readonly-snapshot.json.gz${passphrase ? '.enc' : ''}`,
  );
  const outFile = path.resolve(argValue('--out', defaultOut));
  fs.mkdirSync(path.dirname(outFile), { recursive: true });

  const client = new MongoClient(uri, {
    readPreference: 'secondaryPreferred',
    serverSelectionTimeoutMS: 15000,
  });

  try {
    await client.connect();

    // Discover target portal databases (shared DB + all year DBs present on cluster or in ACADEMIC_YEARS)
    const targetDbs = new Set([sharedDb, ...configuredYears.map((y) => `${yearPrefix}${y}`)]);
    try {
      const { databases: clusterDbs } = await client.db('admin').admin().listDatabases();
      for (const dbInfo of clusterDbs || []) {
        if (dbInfo.name === sharedDb || dbInfo.name.startsWith(yearPrefix)) {
          targetDbs.add(dbInfo.name);
        }
      }
    } catch {
      // Restricted Atlas users without listDatabases privilege still export configured DBs cleanly
    }

    const databases = {};
    const counts = {};

    for (const dbName of [...targetDbs].sort()) {
      const db = client.db(dbName);
      // eslint-disable-next-line no-await-in-loop
      const cols = await db.listCollections({}, { nameOnly: true }).toArray();
      const userCols = cols
        .map((c) => c.name)
        .filter((name) => !name.startsWith('system.'))
        .sort();

      if (userCols.length === 0) continue;
      databases[dbName] = {};

      for (const colName of userCols) {
        const col = db.collection(colName);
        // eslint-disable-next-line no-await-in-loop
        const [rawDocs, rawIndexes] = await Promise.all([
          col.find({}).toArray(),
          col.indexes().catch(() => []),
        ]);
        const documents = EJSON.serialize(rawDocs, { relaxed: false });
        const indexes = EJSON.serialize(rawIndexes, { relaxed: false });
        databases[dbName][colName] = { indexes, documents };
        counts[`${dbName}.${colName}`] = documents.length;
      }
    }

    const payload = {
      meta: {
        createdAt: new Date().toISOString(),
        formatVersion: 1,
        source: 'mongodb-atlas-readonly',
        sharedDb,
        yearPrefix,
        counts,
      },
      databases,
    };

    fs.writeFileSync(outFile, serializeBackup(payload, passphrase || null));

    const totalDocs = Object.values(counts).reduce((a, b) => a + b, 0);
    console.log(`Read-only MongoDB snapshot exported (${Object.keys(counts).length} collections, ${totalDocs} documents):`);
    for (const [k, c] of Object.entries(counts)) {
      console.log(`  ${k}: ${c}`);
    }
    console.log(`Saved snapshot to: ${outFile}`);
  } finally {
    await client.close();
  }
};

if (require.main === module) {
  run().catch((err) => {
    console.error('Read-only MongoDB export failed:', err.message);
    process.exit(1);
  });
}

module.exports = { run };
