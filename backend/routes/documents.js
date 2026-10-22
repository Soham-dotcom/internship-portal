/**
 * The office's document review queue (roadmap 8.2 / ROLE_ACCESS_PLAN T8b).
 * Office roles only: the default-deny gate keeps students and evaluators out.
 * Contract: docs/API_ROLES.md section 5.
 */
const express = require('express');
const mongoose = require('mongoose');
const { getYearDb } = require('../db/connection');
const { getInternshipModel } = require('../models/Internship');
const { audit } = require('../middleware/audit');
const {
  DOCUMENTS, DOCUMENT_KEYS, isDocumentKey, labelOf,
} = require('../utils/documents');

const router = express.Router();

const STATUSES = ['submitted', 'verified', 'rejected'];
const NOTE_MAX = 500;
const LIST_LIMIT = 500;

const invalid = (res, message) => res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message });
const notFound = (res, message) => res.status(404).json({ success: false, code: 'NOT_FOUND', message });

// GET /api/documents?status=submitted — one row per (student, document); default: waiting for review.
router.get('/', async (req, res, next) => {
  try {
    const status = STATUSES.includes(req.query.status) ? req.query.status : 'submitted';
    const students = await getInternshipModel(getYearDb(req.year))
      .find({ $or: DOCUMENT_KEYS.map((key) => ({ [`documents.${key}.status`]: status })) })
      .select('uid name documents').sort({ name: 1 }).limit(LIST_LIMIT).lean();

    const rows = students.flatMap((student) => DOCUMENTS
      .filter(({ key }) => student.documents?.[key]?.status === status)
      .map(({ key, label }) => {
        const doc = student.documents[key];
        return {
          studentId: String(student._id),
          uid: student.uid,
          name: student.name,
          key,
          label,
          link: doc.link,
          status: doc.status,
          submittedAt: doc.submittedAt,
          note: doc.note,
          reviewedBy: doc.reviewedBy,
          reviewedAt: doc.reviewedAt,
        };
      }));
    res.json({ success: true, data: rows });
  } catch (error) {
    next(error);
  }
});

/**
 * Verify or reject one document. The office sends the link it looked at; the update
 * only applies if that is still the submitted link, so a document the student
 * replaced meanwhile is never verified unseen (409 instead).
 */
const review = (decision) => async (req, res, next) => {
  try {
    const { studentId, key } = req.params;
    if (!mongoose.Types.ObjectId.isValid(studentId)) return invalid(res, 'Invalid student id');
    if (!isDocumentKey(key)) return notFound(res, 'No such document.');
    const link = typeof req.body?.link === 'string' ? req.body.link : '';
    if (!link) return invalid(res, 'Send the link you reviewed.');
    const note = String(req.body?.note ?? '').trim();
    if (decision === 'rejected' && (!note || note.length > NOTE_MAX)) {
      return invalid(res, `Add a short note for the student (up to ${NOTE_MAX} characters).`);
    }

    const Internship = getInternshipModel(getYearDb(req.year));
    const student = await Internship.findById(studentId).select('uid').lean();
    if (!student) return notFound(res, 'Student not found.');

    const result = await Internship.updateOne(
      { _id: studentId, [`documents.${key}.status`]: 'submitted', [`documents.${key}.link`]: link },
      {
        $set: {
          [`documents.${key}.status`]: decision,
          [`documents.${key}.note`]: decision === 'rejected' ? note : '',
          [`documents.${key}.reviewedBy`]: req.user.username,
          [`documents.${key}.reviewedAt`]: new Date(),
        },
      },
    );
    if (result.matchedCount === 0) {
      return res.status(409).json({
        success: false,
        message: 'This document changed since you opened it (a new link, or already reviewed). Reload and check again.',
      });
    }

    res.locals.auditDetails = {
      uid: student.uid, internshipId: studentId, document: key, link, ...(note ? { note } : {}),
    };
    return res.json({ success: true, data: { key, label: labelOf(key), link, status: decision } });
  } catch (error) {
    return next(error);
  }
};

const details = (req, res) => res.locals.auditDetails || { document: req.params.key };
router.post('/:studentId/:key/verify', audit('documents.verify', details), review('verified'));
router.post('/:studentId/:key/reject', audit('documents.reject', details), review('rejected'));

module.exports = router;
