const express = require('express');
const { isValidObjectId } = require('../db/connection');
const { SELF_SERVICE_ROLES, EVALUATOR_ROLES } = require('../models/User');
const { resolveOwnRecord } = require('../utils/selfService');
const { requireRole } = require('../middleware/auth');
const { getYearSettings, ensureMarksWritable } = require('../middleware/locks');
const { getEvaluationSettings } = require('../db/repositories/settingsRepo');
const {
  findInternshipByUid,
  updateStudentMarksById,
  saveStudentWeeklyReport,
  submitStudentDocument,
} = require('../db/repositories/internshipsRepo');
const {
  findExaminerById,
  findGroupForStudentId,
  loadGroupsHydrated,
  submitGroupMarksAtomic,
} = require('../db/repositories/groupsRepo');
const {
  findLatestChangeRequest,
  findPendingChangeRequest,
  saveStudentChangeRequest,
  listActiveNoticesForRole,
} = require('../db/repositories/reviewsAndCommsRepo');
const { audit } = require('../middleware/audit');
const { validateStudentEdit, APPROVAL_FIELDS } = require('../utils/changeRequests');
const { DEFAULT_TOTAL_WEEKS, validateWeeklyReport } = require('../utils/weeklyReports');
const { isDocumentKey, labelOf, presentDocuments } = require('../utils/documents');
const { parseHttpsLink } = require('../utils/links');
const { computeResults } = require('../utils/finalScore');
const { buildProgress } = require('../utils/progress');
const { resolveEvaluator, submissionsOf } = require('../utils/evaluatorScope');
const { validateMarksUpdate, MARK_FIELDS } = require('../utils/marks');
const { buildGroupExcelBuffer } = require('../utils/groupRoster');

const router = express.Router();

const STUDENT_FIELDS = [
  'uid', 'name', 'email', 'phone', 'branch', 'companyName', 'internshipTitle',
  'internshipType', 'companyLocation', 'startDate', 'endDate',
];

const EDITABLE_FIELDS = {
  direct: [],
  needsApproval: APPROVAL_FIELDS,
};

const pick = (doc, fields) => Object.fromEntries(fields.map((field) => [field, doc[field] ?? null]));
const contactOf = (person) => (person ? { name: person.name || '', email: person.email || '' } : null);

const presentRequestToStudent = (request) => {
  if (!request || request.status === 'approved') return null;
  return {
    status: request.status,
    submittedAt: request.submittedAt,
    fields: request.fields,
    ...(request.status === 'rejected' ? { note: request.note, decidedAt: request.decidedAt } : {}),
  };
};

const totalWeeksFor = async (year) => {
  const settings = await getEvaluationSettings(year);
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

// GET /api/me
router.get('/', async (req, res, next) => {
  try {
    const {
      username, role, name, email, mustChangePassword,
    } = req.user;
    let record = null;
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

// GET /api/me/internship (students)
router.get('/internship', requireRole('student'), async (req, res, next) => {
  try {
    const student = await resolveOwnRecord(req.user, req.year);
    if (!student) return noRecordThisYear(res);

    const group = await findGroupForStudentId(req.year, student._id);
    const [external, internal, settings, request] = await Promise.all([
      group?.externalMentor ? findExaminerById(req.year, 'external', group.externalMentor) : null,
      group?.internalMentor ? findExaminerById(req.year, 'internal', group.internalMentor) : null,
      getYearSettings(req.year),
      findLatestChangeRequest(req.year, student._id),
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

// PATCH /api/me/internship (students)
router.patch('/internship', requireRole('student'), audit('me.internship.update', (req, res) => res.locals.auditDetails || {}), async (req, res, next) => {
  try {
    const student = await resolveOwnRecord(req.user, req.year);
    if (!student) return noRecordThisYear(res);

    const open = await findPendingChangeRequest(req.year, student._id);
    const edit = validateStudentEdit(req.body, student, open?.fields);
    if (edit.error) {
      return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: edit.error });
    }

    const latest = await saveStudentChangeRequest(req.year, {
      student,
      requested: edit.requested,
      by: req.user.username,
    });

    res.locals.auditDetails = {
      uid: student.uid,
      internshipId: String(student._id),
      requested: Object.entries(latest?.status === 'pending' ? latest.fields : {})
        .map(([field, value]) => ({ field, from: value.from, to: value.to })),
    };

    return res.json({
      success: true,
      data: {
        student: pick(student, STUDENT_FIELDS),
        pendingChange: presentRequestToStudent(latest),
      },
    });
  } catch (error) {
    return next(error);
  }
});

// GET /api/me/weekly-reports (students)
router.get('/weekly-reports', requireRole('student'), async (req, res, next) => {
  try {
    const student = await resolveOwnRecord(req.user, req.year);
    if (!student) return noRecordThisYear(res);

    const [totalWeeks, settings] = await Promise.all([totalWeeksFor(req.year), getYearSettings(req.year)]);
    const summaries = student.weekly_report_data || {};
    const links = student.weekly_report_links || {};
    const openWeeks = new Set(settings.openWeeks || []);
    const weeks = Array.from({ length: totalWeeks }, (_, index) => {
      const key = `week${index + 1}`;
      return {
        week: index + 1,
        summary: String(summaries[key] ?? ''),
        link: String(links[key] ?? ''),
        open: openWeeks.has(index + 1),
      };
    });

    return res.json({
      success: true,
      data: { totalWeeks, weeks, locked: isMarksComponentLocked(settings, 'weekly_reports_completed') },
    });
  } catch (error) {
    return next(error);
  }
});

// PUT /api/me/weekly-reports/:week (students)
router.put('/weekly-reports/:week', requireRole('student'), audit('me.weekly-report.submit', (req, res) => res.locals.auditDetails || {}), async (req, res, next) => {
  try {
    const student = await resolveOwnRecord(req.user, req.year);
    if (!student) return noRecordThisYear(res);

    const report = validateWeeklyReport({
      week: req.params.week, summary: req.body?.summary, link: req.body?.link,
    }, await totalWeeksFor(req.year));
    if (report.error) {
      return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: report.error });
    }
    const settings = await getYearSettings(req.year);
    if (!(settings.openWeeks || []).includes(report.week)) {
      return res.status(403).json({
        success: false,
        code: 'WEEK_NOT_OPEN',
        message: `Week ${report.week} is not open for weekly reports. The internship office opens each week when it is due.`,
      });
    }
    if (!(await ensureMarksWritable(req, res, ['weekly_reports_completed']))) return undefined;

    const saved = await saveStudentWeeklyReport(req.year, student._id, report);
    if (!saved) return noRecordThisYear(res);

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

// GET /api/me/results (students)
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

    const evaluation = await getEvaluationSettings(req.year);
    const { components, finalScore } = computeResults(student, evaluation || {});
    return res.json({ success: true, data: { publishedAt: settings.resultsPublishedAt, components, finalScore } });
  } catch (error) {
    return next(error);
  }
});

// GET /api/me/progress (students)
router.get('/progress', requireRole('student'), async (req, res, next) => {
  try {
    const student = await resolveOwnRecord(req.user, req.year);
    if (!student) return noRecordThisYear(res);

    const [group, request, totalWeeks, settings] = await Promise.all([
      findGroupForStudentId(req.year, student._id),
      findLatestChangeRequest(req.year, student._id),
      totalWeeksFor(req.year),
      getYearSettings(req.year),
    ]);
    return res.json({
      success: true,
      data: buildProgress({
        student, group, request, totalWeeks, published: Boolean(settings.resultsPublishedAt), deadlines: settings.deadlines || {},
      }),
    });
  } catch (error) {
    return next(error);
  }
});

// GET /api/me/documents (students)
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

// PUT /api/me/documents/:key (students)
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

    const ok = await submitStudentDocument(req.year, student._id, { key, link });
    if (!ok) return noRecordThisYear(res);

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

// GET /api/me/notices (students, evaluators)
router.get('/notices', requireRole(...SELF_SERVICE_ROLES), async (req, res, next) => {
  try {
    let studentBranch = null;
    if (req.user.role === 'student') {
      const student = await resolveOwnRecord(req.user, req.year);
      studentBranch = student?.branch || null;
    }
    const notices = await listActiveNoticesForRole(req.year, {
      role: req.user.role,
      studentBranch,
      limit: 50,
    });
    return res.json({ success: true, data: notices });
  } catch (error) {
    return next(error);
  }
});

// ---------------------------------------------------------------- evaluators

const evaluatorsOnly = requireRole(...EVALUATOR_ROLES);
const notFound = (res, message = 'Not found.') => res.status(404).json({ success: false, code: 'NOT_FOUND', message });
const badGroupId = (res) => res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: 'Invalid group id' });

// GET /api/me/groups (evaluators)
router.get('/groups', evaluatorsOnly, async (req, res, next) => {
  try {
    const scope = await resolveEvaluator(req.user, req.year);
    if (!scope) return noRecordThisYear(res);
    const { examinerFilter, components } = scope;

    const [groups, settings] = await Promise.all([
      loadGroupsHydrated(req.year, { examinerFilter, populateStudents: true, populateMentors: false }),
      getYearSettings(req.year),
    ]);

    return res.json({
      success: true,
      data: {
        components,
        marksDueAt: settings.deadlines?.marks || null,
        locks: Object.fromEntries(components.map((field) => [field, isMarksComponentLocked(settings, field)])),
        groups: groups.map((group) => ({
          _id: group._id,
          name: group.name,
          submitted: submissionsOf(group, components),
          students: (group.students || []).map((student) => ({
            uid: student.uid,
            name: student.name || '',
            branch: student.branch || '',
            email: student.email || '',
            companyName: student.companyName || '',
            internshipTitle: student.internshipTitle || '',
            marks: Object.fromEntries(components.map((field) => [field, student[field] ?? null])),
          })),
        })),
      },
    });
  } catch (error) {
    return next(error);
  }
});

// GET /api/me/groups/:groupId/roster (evaluators)
router.get('/groups/:groupId/roster', evaluatorsOnly, audit('me.roster-export', (req) => ({ groupId: req.params.groupId })), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.groupId)) return badGroupId(res);
    const scope = await resolveEvaluator(req.user, req.year);
    if (!scope) return noRecordThisYear(res);

    const groups = await loadGroupsHydrated(req.year, {
      groupId: req.params.groupId,
      examinerFilter: scope.examinerFilter,
      populateStudents: true,
      populateMentors: true,
    });
    const group = groups[0];
    if (!group) return notFound(res, 'Group not found.');

    res.setHeader('Content-Disposition', `attachment; filename="${(group.name || 'Group').replace(/[^A-Za-z0-9]+/g, '_')}_students.xlsx"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buildGroupExcelBuffer(group));
  } catch (error) {
    return next(error);
  }
});

// PUT /api/me/students/:uid/marks (evaluators)
router.put('/students/:uid/marks', evaluatorsOnly, audit('me.marks-update', (req, res) => res.locals.auditDetails || { uid: req.params.uid }), async (req, res, next) => {
  try {
    const scope = await resolveEvaluator(req.user, req.year);
    if (!scope) return noRecordThisYear(res);
    const { examinerFilter, components } = scope;

    const sent = Object.keys(req.body || {}).filter((key) => MARK_FIELDS.includes(key));
    const foreign = sent.filter((field) => !components.includes(field));
    if (foreign.length) {
      return res.status(403).json({
        success: false, code: 'COMPONENT_NOT_ALLOWED', message: `You can't enter ${foreign.join(', ')}.`,
      });
    }
    const { value, error } = validateMarksUpdate(Object.fromEntries(sent.map((field) => [field, req.body[field]])));
    if (error) return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: error });

    const student = await findInternshipByUid(req.year, String(req.params.uid));
    if (!student || !student.assignedGroup) return notFound(res, 'Student not found in your groups.');

    const ownGroups = await loadGroupsHydrated(req.year, {
      groupId: student.assignedGroup,
      examinerFilter,
      populateStudents: false,
      populateMentors: false,
    });
    const group = ownGroups[0];
    if (!group) return notFound(res, 'Student not found in your groups.');

    const fields = Object.keys(value);
    const submitted = fields.filter((field) => submissionsOf(group, components)[field]);
    if (submitted.length) {
      return res.status(409).json({
        success: false, code: 'MARKS_SUBMITTED', message: `You already submitted ${submitted.join(', ')} for this group. Ask the office to reopen it.`,
      });
    }
    if (!(await ensureMarksWritable(req, res, fields))) return undefined;

    const updated = await updateStudentMarksById(req.year, student._id, value, MARK_FIELDS);
    res.locals.auditDetails = {
      uid: student.uid,
      internshipId: String(student._id),
      changes: updated.changes,
    };
    return res.json({
      success: true,
      data: {
        uid: student.uid,
        marks: Object.fromEntries(components.map((field) => [field, value[field] ?? student[field] ?? null])),
      },
    });
  } catch (error) {
    return next(error);
  }
});

// POST /api/me/groups/:groupId/submit (evaluators)
router.post('/groups/:groupId/submit', evaluatorsOnly, audit('me.marks-submit', (req, res) => res.locals.auditDetails || { groupId: req.params.groupId }), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.groupId)) return badGroupId(res);
    const scope = await resolveEvaluator(req.user, req.year);
    if (!scope) return noRecordThisYear(res);
    const { examinerFilter, components } = scope;

    const ownGroups = await loadGroupsHydrated(req.year, {
      groupId: req.params.groupId,
      examinerFilter,
      populateStudents: false,
      populateMentors: false,
    });
    const group = ownGroups[0];
    if (!group) return notFound(res, 'Group not found.');

    const open = components.filter((field) => !submissionsOf(group, components)[field]);
    if (!open.length) {
      return res.status(409).json({ success: false, code: 'MARKS_SUBMITTED', message: 'Marks for this group were already submitted.' });
    }

    const result = await submitGroupMarksAtomic(req.year, req.params.groupId, open, req.user.username);
    if (result?.conflict) {
      return res.status(409).json({ success: false, code: 'MARKS_SUBMITTED', message: 'Marks for this group were already submitted.' });
    }
    res.locals.auditDetails = { groupId: req.params.groupId, group: group.name, components: open };
    return res.json({ success: true, data: { group: group.name, submitted: open, submittedAt: result.submittedAt } });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
