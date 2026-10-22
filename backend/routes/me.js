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
const { getInternshipModel } = require('../models/Internship');
const { getChangeRequestModel } = require('../models/ChangeRequest');
const { audit } = require('../middleware/audit');
const { validateStudentEdit, mergePending, sameValue } = require('../utils/changeRequests');
const { ensureMarksWritable } = require('../middleware/locks');
const { getEvaluationSettingsModel } = require('../models/EvaluationSettings');
const { DEFAULT_TOTAL_WEEKS, validateWeeklyReport, saveWeekPipeline } = require('../utils/weeklyReports');
const { isDocumentKey, labelOf, presentDocuments } = require('../utils/documents');
const { parseHttpsLink } = require('../utils/links');
const { computeResults } = require('../utils/finalScore');
const { buildProgress } = require('../utils/progress');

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

// The student's view of their latest change request: what they asked, its status,
// and the office's note if it was rejected. Approved requests have nothing left to show.
const presentRequestToStudent = (request) => {
  if (!request || request.status === 'approved') return null;
  return {
    status: request.status,
    submittedAt: request.submittedAt,
    fields: request.fields,
    ...(request.status === 'rejected' ? { note: request.note, decidedAt: request.decidedAt } : {}),
  };
};

const latestRequest = (ChangeRequest, studentId) => ChangeRequest.findOne({ studentId })
  .sort({ submittedAt: -1, _id: -1 }).lean();

/**
 * Adds requested values to the student's open request, creating one if needed.
 * Returns nothing useful: callers re-read the latest request. The partial unique
 * index allows one open request per student, so a racing duplicate is folded in.
 */
const saveChangeRequest = async (ChangeRequest, { student, open, requested, by }) => {
  const fields = mergePending(open?.fields, requested, student);
  if (!Object.keys(fields).length) {
    if (open) await ChangeRequest.deleteOne({ _id: open._id, status: 'pending' }); // all withdrawn
    return;
  }
  if (open) {
    const updated = await ChangeRequest.updateOne(
      { _id: open._id, status: 'pending' },
      { $set: { fields, submittedAt: new Date(), submittedBy: by } },
    );
    if (updated.matchedCount === 1) return;
    // The office decided it a moment ago: start a fresh request instead.
    await saveChangeRequest(ChangeRequest, { student, open: null, requested, by });
    return;
  }
  try {
    await ChangeRequest.create({
      studentId: student._id, uid: student.uid, studentName: student.name || '', fields, submittedBy: by,
    });
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const raced = await ChangeRequest.findOne({ studentId: student._id, status: 'pending' }).lean();
    await saveChangeRequest(ChangeRequest, { student, open: raced, requested, by });
  }
};

const totalWeeksFor = async (db) => {
  const settings = await getEvaluationSettingsModel(db).findOne({ key: 'default' }).select('totalWeeks').lean();
  return settings?.totalWeeks || DEFAULT_TOTAL_WEEKS;
};

const isMarksComponentLocked = (settings, field) => Boolean(
  settings.locked || (settings.marksLocks || []).some((lock) => lock.field === field),
);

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
    const [external, internal, settings, request] = await Promise.all([
      group?.externalMentor ? getMentorModel(db).findById(group.externalMentor).select('name email').lean() : null,
      group?.internalMentor ? getInternalMentorModel(db).findById(group.internalMentor).select('name email').lean() : null,
      getYearSettings(req.year),
      latestRequest(getChangeRequestModel(db), student._id),
    ]);

    return res.json({
      success: true,
      data: {
        student: pick(student, STUDENT_FIELDS),
        group: group ? { name: group.name } : null,
        examiners: { internal: contactOf(internal), external: contactOf(external) },
        editableFields: EDITABLE_FIELDS,
        pendingChange: presentRequestToStudent(request),
        locked: Boolean(settings.locked),
      },
    });
  } catch (error) {
    return next(error);
  }
});

/**
 * PATCH /api/me/internship (students): the phone changes at once; internship facts
 * become (or join) the student's open change request for the office to approve.
 * A locked year is refused before this runs (enforceYearLock).
 */
router.patch('/internship', requireRole('student'), audit('me.internship.update', (req, res) => res.locals.auditDetails || {}), async (req, res, next) => {
  try {
    const student = await resolveOwnRecord(req.user, req.year);
    if (!student) return noRecordThisYear(res);

    const db = getYearDb(req.year);
    const ChangeRequest = getChangeRequestModel(db);
    const open = await ChangeRequest.findOne({ studentId: student._id, status: 'pending' }).lean();

    const edit = validateStudentEdit(req.body, student, open?.fields);
    if (edit.error) {
      return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: edit.error });
    }

    const changes = [];
    if (edit.direct.phone !== undefined && !sameValue(student.phone, edit.direct.phone)) {
      await getInternshipModel(db).updateOne({ _id: student._id }, { $set: { phone: edit.direct.phone } });
      changes.push({ field: 'phone', from: student.phone ?? null, to: edit.direct.phone });
    }

    const requested = Object.keys(edit.requested).length > 0;
    if (requested) {
      await saveChangeRequest(ChangeRequest, {
        student, open, requested: edit.requested, by: req.user.username,
      });
    }
    const latest = await latestRequest(ChangeRequest, student._id);

    res.locals.auditDetails = {
      uid: student.uid,
      internshipId: String(student._id),
      changes,
      ...(requested ? {
        requested: Object.entries(latest?.status === 'pending' ? latest.fields : {})
          .map(([field, value]) => ({ field, from: value.from, to: value.to })),
      } : {}),
    };

    const phone = changes.length ? edit.direct.phone : student.phone;
    return res.json({
      success: true,
      data: {
        student: pick({ ...student, phone }, STUDENT_FIELDS),
        pendingChange: presentRequestToStudent(latest),
      },
    });
  } catch (error) {
    return next(error);
  }
});

// GET /api/me/weekly-reports (students): every week of the year, with summary and link.
router.get('/weekly-reports', requireRole('student'), async (req, res, next) => {
  try {
    const student = await resolveOwnRecord(req.user, req.year);
    if (!student) return noRecordThisYear(res);

    const [totalWeeks, settings] = await Promise.all([totalWeeksFor(getYearDb(req.year)), getYearSettings(req.year)]);
    const summaries = student.weekly_report_data || {};
    const links = student.weekly_report_links || {};
    const weeks = Array.from({ length: totalWeeks }, (_, index) => {
      const key = `week${index + 1}`;
      return { week: index + 1, summary: String(summaries[key] ?? ''), link: String(links[key] ?? '') };
    });

    return res.json({
      success: true,
      data: { totalWeeks, weeks, locked: isMarksComponentLocked(settings, 'weekly_reports_completed') },
    });
  } catch (error) {
    return next(error);
  }
});

/**
 * PUT /api/me/weekly-reports/:week (students) { summary, link }
 *
 * Saves the week and recounts completed weeks in one atomic update, using the same
 * rule as the Excel import, so the two can never disagree. Refused once the office
 * locks weekly reports: students have no override.
 */
router.put('/weekly-reports/:week', requireRole('student'), audit('me.weekly-report.submit', (req, res) => res.locals.auditDetails || {}), async (req, res, next) => {
  try {
    const student = await resolveOwnRecord(req.user, req.year);
    if (!student) return noRecordThisYear(res);

    const db = getYearDb(req.year);
    const report = validateWeeklyReport({
      week: req.params.week, summary: req.body?.summary, link: req.body?.link,
    }, await totalWeeksFor(db));
    if (report.error) {
      return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: report.error });
    }
    if (!(await ensureMarksWritable(req, res, ['weekly_reports_completed']))) return undefined;

    const saved = await getInternshipModel(db).findOneAndUpdate(
      { _id: student._id },
      saveWeekPipeline(report),
      { new: true },
    ).select('weekly_reports_completed').lean();
    if (!saved) return noRecordThisYear(res); // binned a moment ago

    const before = String(student.weekly_report_data?.[`week${report.week}`] ?? '').trim();
    res.locals.auditDetails = {
      uid: student.uid,
      internshipId: String(student._id),
      week: report.week,
      action: before ? 'updated' : 'submitted',
    };
    return res.json({
      success: true,
      data: {
        week: report.week, summary: report.summary, link: report.link, completed: saved.weekly_reports_completed,
      },
    });
  } catch (error) {
    return next(error);
  }
});

/**
 * GET /api/me/results (students): own marks and final score, only after an admin
 * publishes results. The score is computed here, by the same rules as the office's
 * Evaluation page (utils/finalScore.js), never in the browser.
 */
router.get('/results', requireRole('student'), async (req, res, next) => {
  try {
    const settings = await getYearSettings(req.year);
    if (!settings.resultsPublishedAt) {
      return res.status(403).json({
        success: false, code: 'RESULTS_NOT_PUBLISHED', message: 'Results for this year have not been published yet.',
      });
    }
    const student = await resolveOwnRecord(req.user, req.year);
    if (!student) return noRecordThisYear(res);

    const evaluation = await getEvaluationSettingsModel(getYearDb(req.year))
      .findOne({ key: 'default' }).select('weights totalWeeks').lean();
    const { components, finalScore } = computeResults(student, evaluation || {});
    return res.json({ success: true, data: { publishedAt: settings.resultsPublishedAt, components, finalScore } });
  } catch (error) {
    return next(error);
  }
});

// GET /api/me/progress (students): what's done, what's next, what needs attention.
router.get('/progress', requireRole('student'), async (req, res, next) => {
  try {
    const student = await resolveOwnRecord(req.user, req.year);
    if (!student) return noRecordThisYear(res);

    const db = getYearDb(req.year);
    const [group, request, totalWeeks, settings] = await Promise.all([
      getGroupModel(db).findOne({ students: student._id }).select('name externalMentor internalMentor').lean(),
      latestRequest(getChangeRequestModel(db), student._id),
      totalWeeksFor(db),
      getYearSettings(req.year),
    ]);
    return res.json({
      success: true,
      data: buildProgress({
        student, group, request, totalWeeks, published: Boolean(settings.resultsPublishedAt),
      }),
    });
  } catch (error) {
    return next(error);
  }
});

// GET /api/me/documents (students): the checklist with each document's status.
router.get('/documents', requireRole('student'), async (req, res, next) => {
  try {
    const student = await resolveOwnRecord(req.user, req.year);
    if (!student) return noRecordThisYear(res);
    const settings = await getYearSettings(req.year);
    return res.json({ success: true, data: { documents: presentDocuments(student), locked: Boolean(settings.locked) } });
  } catch (error) {
    return next(error);
  }
});

/**
 * PUT /api/me/documents/:key (students) { link }: submit or replace a document link.
 * A replaced document goes back to "submitted" for the office to review again. The
 * offer letter also updates documentLink, which the office's existing pages use.
 */
router.put('/documents/:key', requireRole('student'), audit('me.document.submit', (req, res) => res.locals.auditDetails || { document: req.params.key }), async (req, res, next) => {
  try {
    const { key } = req.params;
    if (!isDocumentKey(key)) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'No such document.' });
    }
    const link = parseHttpsLink(req.body?.link);
    if (!link) {
      return res.status(400).json({
        success: false, code: 'VALIDATION_FAILED', message: 'Use an https:// link, such as a Google Drive share link.',
      });
    }
    const student = await resolveOwnRecord(req.user, req.year);
    if (!student) return noRecordThisYear(res);

    const update = {
      [`documents.${key}`]: {
        link, status: 'submitted', submittedAt: new Date(), note: '', reviewedBy: null, reviewedAt: null,
      },
    };
    if (key === 'offerLetter') update.documentLink = link;
    await getInternshipModel(getYearDb(req.year)).updateOne({ _id: student._id }, { $set: update });

    const before = presentDocuments(student).find((doc) => doc.key === key);
    res.locals.auditDetails = {
      uid: student.uid,
      internshipId: String(student._id),
      document: key,
      changes: [{ field: labelOf(key), from: before.link || null, to: link }],
    };
    return res.json({
      success: true, data: { key, label: labelOf(key), link, status: 'submitted' },
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
