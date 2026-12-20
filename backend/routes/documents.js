const express = require('express');
const { isValidObjectId } = require('../db/connection');
const { listDocumentQueue, reviewStudentDocument } = require('../db/repositories/internshipsRepo');
const { audit } = require('../middleware/audit');
const { isDocumentKey, labelOf } = require('../utils/documents');

const router = express.Router();

const STATUSES = ['submitted', 'verified', 'rejected'];
const NOTE_MAX = 500;
const LIST_LIMIT = 500;

const invalid = (res, message) => res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message });
const notFound = (res, message) => res.status(404).json({ success: false, code: 'NOT_FOUND', message });

router.get('/', async (req, res, next) => {
  try {
    const status = STATUSES.includes(req.query.status) ? req.query.status : 'submitted';
    const rows = await listDocumentQueue(req.year, status, LIST_LIMIT);
    res.json({ success: true, data: rows });
  } catch (error) {
    next(error);
  }
});

const review = (decision) => async (req, res, next) => {
  try {
    const { studentId, key } = req.params;
    if (!isValidObjectId(studentId)) return invalid(res, 'Invalid student id');
    if (!isDocumentKey(key)) return notFound(res, 'No such document.');
    const link = typeof req.body?.link === 'string' ? req.body.link : '';
    if (!link) return invalid(res, 'Send the link you reviewed.');
    const note = String(req.body?.note ?? '').trim();
    if (decision === 'rejected' && (!note || note.length > NOTE_MAX)) {
      return invalid(res, `Add a short note for the student (up to ${NOTE_MAX} characters).`);
    }

    const result = await reviewStudentDocument(req.year, studentId, {
      key,
      link,
      decision,
      note,
      reviewedBy: req.user.username,
    });
    if (result.notFound) return notFound(res, 'Student not found.');
    if (result.conflict) {
      return res.status(409).json({
        success: false,
        message: 'This document changed since you opened it (a new link, or already reviewed). Reload and check again.',
      });
    }

    res.locals.auditDetails = {
      uid: result.uid,
      internshipId: studentId,
      document: key,
      link,
      ...(note ? { note } : {}),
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
