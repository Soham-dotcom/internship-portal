/**
 * Self-service API: everything a student or evaluator can do lives under /api/me.
 *
 * Nothing here takes another person's id. The record comes from the signed-in
 * account (utils/selfService.js), which is what makes reading someone else's data
 * impossible by construction rather than by remembering a check.
 * Contract: docs/API_ROLES.md.
 */
const express = require('express');
const { SELF_SERVICE_ROLES } = require('../models/User');
const { resolveOwnRecord } = require('../utils/selfService');
const { requireRole } = require('../middleware/auth');
const { getYearSettings } = require('../middleware/locks');
const { getYearDb } = require('../db/connection');
const { getGroupModel } = require('../models/Group');
const { getMentorModel } = require('../models/Mentor');
const { getInternalMentorModel } = require('../models/InternalMentor');

const router = express.Router();

// What a student sees of their own record. Deliberately not marks (see /results),
// compensation or internal ids: the smallest set the student pages need.
const STUDENT_FIELDS = [
  'uid', 'name', 'email', 'phone', 'branch', 'companyName', 'internshipTitle',
  'internshipType', 'companyLocation', 'startDate', 'endDate',
];

// Phone is the student's own contact detail; internship facts go to the office for
// approval (decision of 2026-10-22, docs/ROLE_ACCESS_PLAN.md).
const EDITABLE_FIELDS = {
  direct: ['phone'],
  needsApproval: ['startDate', 'endDate', 'internshipTitle', 'companyLocation'],
};

const pick = (doc, fields) => Object.fromEntries(fields.map((field) => [field, doc[field] ?? null]));
const contactOf = (person) => (person ? { name: person.name || '', email: person.email || '' } : null);

const noRecordThisYear = (res) => res.status(404).json({
  success: false,
  code: 'NO_RECORD_THIS_YEAR',
  message: 'There is no internship record for you in this academic year. Please contact the internship office.',
});

// GET /api/me: who am I, and do I have a record in this year?
router.get('/', async (req, res, next) => {
  try {
    const {
      username, role, name, email, mustChangePassword,
    } = req.user;
    let record = null; // not applicable to office accounts
    if (SELF_SERVICE_ROLES.includes(role)) {
      record = { found: Boolean(await resolveOwnRecord(req.user, req.year)) };
    }
    res.json({
      success: true,
      data: {
        username, role, name, email, year: String(req.year), mustChangePassword: Boolean(mustChangePassword), record,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/me/internship (students): own record, group and examiners.
 * The group comes from the group's member list, the source of truth;
 * Internship.assignedGroupName is a copy that can drift when a group is renamed.
 */
router.get('/internship', requireRole('student'), async (req, res, next) => {
  try {
    const student = await resolveOwnRecord(req.user, req.year);
    if (!student) return noRecordThisYear(res);

    const db = getYearDb(req.year);
    const group = await getGroupModel(db).findOne({ students: student._id })
      .select('name externalMentor internalMentor').lean();
    const [external, internal, settings] = await Promise.all([
      group?.externalMentor ? getMentorModel(db).findById(group.externalMentor).select('name email').lean() : null,
      group?.internalMentor ? getInternalMentorModel(db).findById(group.internalMentor).select('name email').lean() : null,
      getYearSettings(req.year),
    ]);

    return res.json({
      success: true,
      data: {
        student: pick(student, STUDENT_FIELDS),
        group: group ? { name: group.name } : null,
        examiners: { internal: contactOf(internal), external: contactOf(external) },
        editableFields: EDITABLE_FIELDS,
        pendingChange: null, // change requests arrive with T7
        locked: Boolean(settings.locked),
      },
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
