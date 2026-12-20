/**
 * What an evaluator may see and mark (ROLE_ACCESS_PLAN T10–T12b).
 */
const { resolveOwnRecord, evaluatorKindFor } = require('./selfService');

const COMPONENTS_BY_ROLE = {
  external_evaluator: ['external_marks', 'external_viva_marks'],
  internal_examiner: ['internal_viva_marks'],
};

const componentsFor = (role) => COMPONENTS_BY_ROLE[role] || [];

const resolveEvaluator = async (user, year) => {
  const mentor = await resolveOwnRecord(user, year);
  if (!mentor) return null;
  const kind = evaluatorKindFor(user.role);
  return {
    mentor,
    kind,
    examinerFilter: { kind, examinerId: mentor._id },
    components: componentsFor(user.role),
  };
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
