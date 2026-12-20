/**
 * PostgreSQL schema integrity & constraint verifier for `portal.internships`.
 *
 * Unlike MongoDB (where `$jsonSchema` had to be switched on manually with `collMod`),
 * PostgreSQL enforces typed columns, NOT NULL, UNIQUE (year, uid), `portal.object_id`
 * domain, CHECK constraints on enums/marks ranges, and Row-Level Security natively
 * from the moment `001_portal_schema.sql` runs.
 */
const { query } = require('./connection');

const REQUIRED_CONSTRAINTS = [
  'internships_pkey',
  'internships_year_uid_key',
  'internships_branch_check',
  'internships_gender_check',
  'internships_internship_type_check',
  'internships_profile_check',
  'internships_meeting_attended_check',
  'internships_weekly_reports_completed_check',
  'internships_final_report_submitted_check',
  'internships_external_marks_check',
  'internships_external_viva_marks_check',
  'internships_internal_viva_marks_check',
];

const verifyDatabaseConstraints = async (client = null) => {
  const { rows: conRows } = await query(
    `SELECT conname
     FROM pg_constraint c
     JOIN pg_class rel ON rel.oid = c.conrelid
     JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     WHERE nsp.nspname = 'portal' AND rel.relname = 'internships'`,
    [],
    client,
  );
  const present = new Set(conRows.map((r) => r.conname));
  const missing = REQUIRED_CONSTRAINTS.filter((name) => !present.has(name));

  const { rows: rlsRows } = await query(
    `SELECT relrowsecurity
     FROM pg_class rel
     JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     WHERE nsp.nspname = 'portal' AND rel.relname = 'internships'`,
    [],
    client,
  );

  return {
    valid: missing.length === 0 && Boolean(rlsRows[0]?.relrowsecurity),
    presentCount: present.size,
    missingConstraints: missing,
    rlsEnabled: Boolean(rlsRows[0]?.relrowsecurity),
  };
};

module.exports = {
  REQUIRED_CONSTRAINTS,
  verifyDatabaseConstraints,
};
