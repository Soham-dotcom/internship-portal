/**
 * Field-level change list for the audit log: [{ field, from, to }] for every field
 * whose value actually changed.
 */
const { normalize } = require('./studentImport');
const { updateInternshipWithChanges } = require('../db/repositories/internshipsRepo');

const diffFields = (before, after, fields) => fields
  .filter((field) => normalize(before?.[field]) !== normalize(after?.[field]))
  .map((field) => ({ field, from: before?.[field] ?? null, to: after?.[field] ?? null }));

const updateStudentWithChanges = (year, id, updates) => updateInternshipWithChanges(year, id, updates);

module.exports = {
  diffFields,
  updateStudentWithChanges,
};
