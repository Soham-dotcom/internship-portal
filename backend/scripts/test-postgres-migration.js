/**
 * Verifies offline backup manifest checks AND (with --postgres) exercises the
 * pure-Node PostgreSQL schema migration + MongoDB snapshot importer, including
 * all 5 edge cases (uninitialized allowedYears, JSON nulls, non-weekN keys,
 * dangling group IDs, unmodeled legacy collections, and unsubmitted 0 marks -> NULL).
 */
const assert = require('node:assert/strict');
const { gzipSync } = require('node:zlib');
const { readBackupPayload } = require('../utils/backup');
const { validateManifest, importMongoSnapshot } = require('../db/postgres/importMongoSnapshot');
const { connectToPostgres, closePool, query } = require('../db/connection');
const { resetPortalSchema } = require('../db/migrate');

const id = (n) => ({ $oid: String(n).padStart(24, '0') });
const content = (...documents) => ({ documents, indexes: [] });

const student2025 = {
  _id: id(1),
  uid: '001',
  name: "O'Brien\n\\.\t",
  branch: 'COMPS',
  companyName: 'Acme Corp',
  standardized_company_name: 'acme',
  external_marks: 0, // unsubmitted -> must map to NULL
  weekly_report_data: null, // JSON null scalar edge case!
  weekly_report_links: { week1: 'https://example.test/report', rogueKey: 'ignored' },
  documents: null, // JSON null scalar edge case!
};

const student2026 = {
  _id: id(1),
  uid: '001',
  name: "O'Brien\n\\.\t",
  branch: 'COMPS',
  external_marks: 0, // submitted below -> must remain 0!
  weekly_report_data: { week1: 'Week 1 summary' },
  weekly_report_links: { week1: 'https://example.test/report-2026' },
  documents: {
    offerLetter: { link: 'https://example.test/offer', status: 'verified' },
    joiningLetter: null, // null sub-doc edge case
  },
};

const snapshot = {
  meta: {
    formatVersion: 1,
    counts: {
      'spit-common.users': 2,
      'spit-internships-2025.internships': 1,
      'spit-internships-2026.internships': 1,
      'spit-internships-2026.mentors': 1,
      'spit-internships-2026.groups': 1,
      'spit-internships-2026.legacy': 1,
    },
  },
  databases: {
    'spit-common': {
      users: content(
        // Edge case: allowedYears references '2027' which has no Mongo database yet!
        { _id: id(10), username: 'admin', passwordHash: '$2a$12$hash', role: 'admin', allowedYears: ['2026', '2027'] },
        // Edge case: legacy user record without username
        { _id: id(11), role: 'admin', passwordHash: '' },
      ),
    },
    'spit-internships-2025': {
      internships: content(student2025),
    },
    'spit-internships-2026': {
      internships: content(student2026),
      mentors: content({ _id: id(20), name: 'Lead Evaluator', email: 'lead@acme.test', isAssigned: false }),
      groups: content({
        _id: id(2),
        name: 'Group 1',
        externalMentor: id(20),
        internalMentor: id(999), // dangling examiner reference edge case!
        students: [id(1), id(888)], // dangling student reference edge case!
        marksSubmissions: [{ field: 'external_marks', submittedBy: 'lead@acme.test', submittedAt: { $date: '2026-04-01T10:00:00.000Z' } }],
      }),
      legacy: content({ _id: id(3), value: { $numberLong: '9007199254740993' } }),
    },
  },
};

const run = async () => {
  const backup = readBackupPayload(gzipSync(JSON.stringify(snapshot)));
  validateManifest(backup);

  const bad = structuredClone(backup);
  bad.meta.counts['spit-common.users'] += 1;
  assert.throws(() => validateManifest(bad), /inconsistent/);
  assert.throws(() => readBackupPayload(gzipSync('{}')), /Unrecognised/);
  console.log('Offline backup checks passed.');

  if (process.argv.includes('--postgres')) {
    await connectToPostgres();
    const dbRes = await query('SELECT current_database() AS db');
    assert.equal(dbRes.rows[0].db, 'portal_migration_test', 'Set PGDATABASE / DATABASE_URL to portal_migration_test.');

    await resetPortalSchema();
    const { summary, warnings } = await importMongoSnapshot(backup);
    assert.equal(summary.internships, 2);
    assert.equal(summary.weeklyReports, 2);
    assert.equal(summary.documents, 1);
    assert.equal(summary.unmodeledDocuments, 1);
    assert.equal(warnings.length, 2); // dangling internalMentor + dangling student 888

    // Duplicate load protection
    await assert.rejects(() => importMongoSnapshot(backup), /not empty/);

    // Verify group derivation via active_internships view (zero-drift!)
    const active26 = await query("SELECT uid, name, assigned_group_name, external_marks FROM portal.active_internships WHERE year = '2026'");
    assert.equal(active26.rows.length, 1);
    assert.equal(active26.rows[0].name, student2026.name);
    assert.equal(active26.rows[0].assigned_group_name, 'Group 1');
    assert.equal(active26.rows[0].external_marks, 0); // submitted 0 stayed 0!

    const active25 = await query("SELECT external_marks, assigned_group_name FROM portal.active_internships WHERE year = '2025'");
    assert.equal(active25.rows[0].external_marks, null); // unsubmitted 0 mapped to NULL!
    assert.equal(active25.rows[0].assigned_group_name, null);

    // Verify uninitialized year '2027' from allowedYears succeeded
    const years = await query('SELECT year FROM portal.user_years ORDER BY year');
    assert.deepEqual(years.rows.map((r) => r.year), ['2026', '2027']);

    // Verify legacy unmodeled 64-bit integer preserved losslessly
    const legacy = await query("SELECT payload#>>'{value,$numberLong}' AS val FROM portal.legacy_unmodeled_documents WHERE collection_name = 'legacy'");
    assert.equal(legacy.rows[0].val, '9007199254740993');

    console.log('PostgreSQL schema migration and snapshot projection checks passed.');
  }
};

run()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
