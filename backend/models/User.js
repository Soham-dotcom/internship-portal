// Office roles run the portal. Self-service roles (students and evaluators) only
// ever reach their own data, through /api/me; see routes/index.js.
const OFFICE_ROLES = ['admin', 'staff'];
const EVALUATOR_ROLES = ['internal_examiner', 'external_evaluator'];
const SELF_SERVICE_ROLES = ['student', ...EVALUATOR_ROLES];
const ROLES = [...OFFICE_ROLES, ...SELF_SERVICE_ROLES];

module.exports = {
  ROLES,
  OFFICE_ROLES,
  EVALUATOR_ROLES,
  SELF_SERVICE_ROLES,
};
