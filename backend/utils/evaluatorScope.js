/**
 * What an evaluator may see and mark (ROLE_ACCESS_PLAN T10–T12b).
 *
 * Decided 2026-10-22: industry evaluators enter industry marks and the external
 * viva; faculty examiners enter the internal viva. Attendance, weekly reports and
 * the final report stay office-entered.
 */
const { getYearDb } = require('../db/connection');
const { getGroupModel } = require('../models/Group');
const { resolveOwnRecord } = require('./selfService');

const COMPONENTS_BY_ROLE = {
  external_evaluator: ['external_marks', 'external_viva_marks'],
  internal_examiner: ['internal_viva_marks'],
};

// Which Group field points at this kind of evaluator.
const GROUP_FIELD_BY_ROLE = {
  external_evaluator: 'externalMentor',
  internal_examiner: 'internalMentor',
};

const componentsFor = (role) => COMPONENTS_BY_ROLE[role] || [];

/**
 * The evaluator's own mentor record and a Group query scoped to it. Every evaluator
 * route builds its group queries from `ownGroupFilter`, so a group, student or
 * roster that isn't theirs can only ever come back as "not found".
 */
const resolveEvaluator = async (user, year) => {
  const mentor = await resolveOwnRecord(user, year);
  if (!mentor) return null;
  const Group = getGroupModel(getYearDb(year));
  const ownGroupFilter = (extra = {}) => ({ ...extra, [GROUP_FIELD_BY_ROLE[user.role]]: mentor._id });
  return { mentor, Group, ownGroupFilter, components: componentsFor(user.role) };
};

/** { component: submittedAt | null } for one group, limited to the given components. */
const submissionsOf = (group, components) => Object.fromEntries(components.map((field) => [
  field,
  (group.marksSubmissions || []).find((entry) => entry.field === field)?.submittedAt || null,
]));

module.exports = {
  COMPONENTS_BY_ROLE,
  componentsFor,
  resolveEvaluator,
  submissionsOf,
};
