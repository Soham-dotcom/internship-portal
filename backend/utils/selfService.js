/**
 * Finds the record a self-service account belongs to, in a given academic year.
 *
 * Identity always comes from the signed-in account (req.user.link), never from
 * the request, so a student or evaluator can only ever resolve to their own record.
 */
const { findInternshipByUid } = require('../db/repositories/internshipsRepo');
const { findExaminerByEmailCaseInsensitive } = require('../db/repositories/groupsRepo');

const evaluatorKindFor = (role) => {
  if (role === 'internal_examiner') return 'internal';
  if (role === 'external_evaluator') return 'external';
  return null;
};

const resolveOwnRecord = async (user, year) => {
  if (!user || !year) return null;

  if (user.role === 'student') {
    const uid = user.link?.uid;
    if (!uid) return null;
    return findInternshipByUid(year, String(uid));
  }

  const kind = evaluatorKindFor(user.role);
  if (kind) {
    const email = user.link?.email;
    if (!email) return null;
    return findExaminerByEmailCaseInsensitive(year, kind, email);
  }

  return null;
};

module.exports = { resolveOwnRecord, evaluatorKindFor };
