const express = require('express');
const router = express.Router();
const { isValidObjectId } = require('../db/connection');
const {
  listInternships,
  listWeeklyReportsViewer,
  listEvaluationOverview,
  createInternship,
  updateInternshipWithChanges,
  updateStudentMarksById,
  softDeleteInternship,
  listRecycleBin,
  restoreInternship,
  permanentDeleteInternship,
  listStudentImportHistory,
  getSummaryStats,
  findInternshipById,
} = require('../db/repositories/internshipsRepo');
const { listStudentAuditHistory } = require('../db/repositories/auditRepo');
const { audit } = require('../middleware/audit');
const { requireRole } = require('../middleware/auth');
const { ensureMarksWritable } = require('../middleware/locks');
const { pickAllowed, CREATE_FIELDS, UPDATE_FIELDS } = require('../utils/allowedFields');
const { validateMarksUpdate, MARK_FIELDS } = require('../utils/marks');

// GET all internships with filters (supports ?view=list lightweight projection omitting weekly essays)
router.get('/', async (req, res) => {
  try {
    const includeWeekly = req.query.view !== 'list';
    const internships = await listInternships(req.year, req.query, { includeWeekly });
    res.json({ success: true, data: internships, count: internships.length });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// GET weekly report data (viewer)
router.get('/weekly-reports', async (req, res) => {
  try {
    const weeks = Number.parseInt(req.query.weeks, 10) || 8;
    const students = await listWeeklyReportsViewer(req.year);
    res.json({ success: true, data: students, weeks });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// GET evaluation overview data with internal mentor name (zero-drift relational join)
router.get('/evaluation-overview', async (req, res) => {
  try {
    const rows = await listEvaluationOverview(req.year);
    res.json({ success: true, data: rows, count: rows.length });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// POST create new internship
router.post('/', audit('internships.create', (req) => ({ uid: String(req.body?.uid || '') })), async (req, res) => {
  try {
    const internship = await createInternship(req.year, pickAllowed(req.body, CREATE_FIELDS));
    return res.status(201).json({ success: true, data: internship });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({
        success: false,
        message: 'A student with this UID already exists. If they were deleted, an administrator can restore them from the Recycle Bin.',
      });
    }
    return res.status(400).json({ success: false, message: error.message });
  }
});

// PUT update internship
router.put('/:id', audit('internships.update', (req, res) => res.locals.auditDetails || {
  internshipId: req.params.id,
}), async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid student id' });
    }
    const result = await updateInternshipWithChanges(req.year, req.params.id, pickAllowed(req.body, UPDATE_FIELDS));
    if (!result) {
      return res.status(404).json({ success: false, message: 'Internship not found' });
    }
    res.locals.auditDetails = { internshipId: req.params.id, uid: result.uid, changes: result.changes };
    return res.json({ success: true, data: result.doc });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
});

// PUT update one student's evaluation marks
router.put('/:id/marks', audit('internships.marks-update', (req, res) => res.locals.auditDetails || {
  internshipId: req.params.id,
}), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid student id' });
    }

    const { value, error } = validateMarksUpdate(req.body);
    if (error) {
      return res.status(400).json({ success: false, message: error });
    }

    const fields = Object.keys(value);
    if (!(await ensureMarksWritable(req, res, fields))) return undefined;

    const updated = await updateStudentMarksById(req.year, req.params.id, value, MARK_FIELDS);
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    res.locals.auditDetails = { internshipId: req.params.id, uid: updated.uid, changes: updated.changes };
    return res.json({ success: true, data: updated.data, changed: updated.changes.length });
  } catch (error) {
    return next(error);
  }
});

// DELETE a student: moves them to the Recycle Bin (soft delete)
router.delete('/:id', audit('internships.delete', (req, res) => res.locals.auditDetails || {
  internshipId: req.params.id,
}), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid student id' });
    }

    const student = await softDeleteInternship(req.year, req.params.id, req.user?.username || 'unknown');
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    res.locals.auditDetails = { internshipId: req.params.id, uid: student.uid };
    return res.json({
      success: true,
      message: `${student.name || student.uid} was moved to the Recycle Bin. An administrator can restore them.`,
      deletedStudent: {
        name: student.name,
        uid: student.uid,
        wasInGroup: Boolean(student.assignedGroupName),
      },
    });
  } catch (error) {
    return next(error);
  }
});

// GET the Recycle Bin (admin only)
router.get('/recycle-bin', requireRole('admin'), async (req, res, next) => {
  try {
    const students = await listRecycleBin(req.year);
    return res.json({ success: true, data: students, count: students.length });
  } catch (error) {
    return next(error);
  }
});

// POST restore a student from the Recycle Bin (admin only)
router.post('/:id/restore', requireRole('admin'), audit('internships.restore', (req, res) => res.locals.auditDetails || {
  internshipId: req.params.id,
}), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid student id' });
    }

    const student = await restoreInternship(req.year, req.params.id);
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student is not in the Recycle Bin' });
    }

    const groupNote = student.dissolvedGroupName
      ? ` Their group "${student.dissolvedGroupName}" no longer exists, so they are now unassigned.`
      : '';
    res.locals.auditDetails = {
      internshipId: req.params.id,
      uid: student.uid,
      ...(student.dissolvedGroupName ? { dissolvedGroup: student.dissolvedGroupName } : {}),
    };
    return res.json({ success: true, message: `${student.name || student.uid} was restored.${groupNote}` });
  } catch (error) {
    return next(error);
  }
});

// DELETE permanently (admin only, and only from the Recycle Bin)
router.delete('/:id/permanent', requireRole('admin'), audit('internships.delete-permanent', (req, res) => res.locals.auditDetails || {
  internshipId: req.params.id,
}), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid student id' });
    }

    const result = await permanentDeleteInternship(req.year, req.params.id);
    if (!result) {
      return res.status(404).json({
        success: false,
        message: 'Only students already in the Recycle Bin can be deleted permanently.',
      });
    }

    res.locals.auditDetails = { internshipId: req.params.id, uid: result.uid };
    return res.json({ success: true, message: `${result.name || result.uid} was permanently deleted.` });
  } catch (error) {
    return next(error);
  }
});

const HISTORY_LABELS = {
  'internships.create': 'Record created',
  'internships.update': 'Details edited',
  'internships.marks-update': 'Marks edited',
  'internships.delete': 'Moved to Recycle Bin',
  'internships.restore': 'Restored from Recycle Bin',
  'marks-import.meeting-attendance': 'Meeting attendance imported',
  'marks-import.final-report': 'Final report imported',
  'marks-import.external-marks': 'Industry evaluator marks imported',
  'marks-import.external-viva-marks': 'External viva marks imported',
  'marks-import.internal-viva-marks': 'Internal viva marks imported',
  'me.internship.update': 'Correction requested by the student',
  'me.weekly-report.submit': 'Weekly report submitted by the student',
  'me.document.submit': 'Document submitted by the student',
  'documents.verify': 'Document verified by the office',
  'documents.reject': 'Document rejected by the office',
  'me.marks-update': 'Marks entered by the evaluator',
  'change-requests.approve': "Student's correction approved",
  'change-requests.reject': "Student's correction rejected",
};

// GET one student's change history (O(log N) GIN & B-tree indexed in PostgreSQL)
router.get('/:id/history', async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid student id' });
    }

    const student = await findInternshipById(req.year, req.params.id, { withDeleted: true });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    const [entries, batches] = await Promise.all([
      listStudentAuditHistory({ year: req.year, internshipId: req.params.id, uid: student.uid, limit: 200 }),
      listStudentImportHistory({ year: req.year, studentId: student._id, uid: student.uid, limit: 50 }),
    ]);

    const fromAudit = entries.map((entry) => {
      const changes = (entry.details?.changes || [])
        .filter((c) => !c.uid || c.uid === student.uid)
        .map((c) => (c.field ? c : { field: entry.details.field, from: c.from, to: c.to }));
      return {
        at: entry.createdAt,
        by: entry.actorUsername,
        action: HISTORY_LABELS[entry.action] || entry.action,
        changes,
        reason: entry.details?.lockOverride?.reason || null,
      };
    });

    const fromImports = batches.map((batch) => ({
      at: batch.createdAt,
      by: batch.createdBy,
      action: batch.isUpdate ? 'Details updated by spreadsheet import' : 'Added by spreadsheet import',
      changes: batch.isUpdate ? batch.diffs.filter((d) => d.field !== 'standardized_company_name') : [],
      reason: batch.undoneAt ? `This import was undone on ${new Date(batch.undoneAt).toLocaleString()}` : null,
    }));

    const timeline = [...fromAudit, ...fromImports].sort((a, b) => new Date(b.at) - new Date(a.at));
    return res.json({ success: true, data: { uid: student.uid, name: student.name, history: timeline } });
  } catch (error) {
    return next(error);
  }
});

// GET summary statistics
router.get('/stats/summary', async (req, res) => {
  try {
    const data = await getSummaryStats(req.year);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// GET single internship by ID
router.get('/:id', async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(404).json({ success: false, message: 'Internship not found' });
    }
    const internship = await findInternshipById(req.year, req.params.id);
    if (!internship) {
      return res.status(404).json({ success: false, message: 'Internship not found' });
    }
    return res.json({ success: true, data: internship });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
