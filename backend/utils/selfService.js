/**
 * Finds the record a self-service account belongs to, in a given academic year.
 *
 * Identity always comes from the signed-in account (req.user.link), never from
 * the request, so a student or evaluator can only ever resolve to their own record.
 * Every /api/me endpoint goes through here.
 */
const { getYearDb } = require('../db/connection');
const { getInternshipModel } = require('../models/Internship');
const { getMentorModel } = require('../models/Mentor');
const { getInternalMentorModel } = require('../models/InternalMentor');
const { escapeRegex } = require('./escapeRegex');

/** The mentor collection that holds each evaluator role. */
const evaluatorModelFor = (role, db) => {
  if (role === 'internal_examiner') return getInternalMentorModel(db);
  if (role === 'external_evaluator') return getMentorModel(db);
  return null;
};

/** Exact, case-insensitive match: mentor emails are stored as typed in the sheet. */
const exactEmail = (email) => new RegExp(`^${escapeRegex(String(email).trim())}$`, 'i');

/**
 * Returns the student (Internship) or evaluator (Mentor / InternalMentor) document,
 * or null when the account has no record this year. Soft-deleted students resolve
 * to null through the Internship model's query middleware.
 */
const resolveOwnRecord = async (user, year) => {
  if (!user || !year) return null;
  const db = getYearDb(year);

  if (user.role === 'student') {
    const uid = user.link?.uid;
    if (!uid) return null;
    return getInternshipModel(db).findOne({ uid: String(uid) }).lean();
  }

  const Model = evaluatorModelFor(user.role, db);
  if (Model) {
    const email = user.link?.email;
    if (!email) return null;
    return Model.findOne({ email: exactEmail(email) }).lean();
  }

  return null;
};

module.exports = { resolveOwnRecord, evaluatorModelFor };
