const express = require('express');
const { isValidObjectId } = require('../db/connection');
const {
  listChangeRequestsByStatus,
  approveChangeRequestTx,
  rejectChangeRequestTx,
} = require('../db/repositories/reviewsAndCommsRepo');
const { audit } = require('../middleware/audit');

const router = express.Router();

const STATUSES = ['pending', 'approved', 'rejected'];
const NOTE_MAX = 500;

const present = (request) => ({
  _id: request._id,
  uid: request.uid,
  studentName: request.studentName,
  fields: request.fields,
  status: request.status,
  submittedBy: request.submittedBy,
  submittedAt: request.submittedAt,
  decidedBy: request.decidedBy,
  decidedAt: request.decidedAt,
  note: request.note,
  applied: request.applied,
  conflicts: request.conflicts,
});

const badId = (res) => res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: 'Invalid request id' });
const notFound = (res) => res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Change request not found' });
const alreadyDecided = (res) => res.status(409).json({ success: false, message: 'This request has already been decided.' });

router.get('/', async (req, res, next) => {
  try {
    const status = STATUSES.includes(req.query.status) ? req.query.status : 'pending';
    const list = await listChangeRequestsByStatus(req.year, status, 500);
    res.json({ success: true, data: list.map(present) });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/approve', audit('change-requests.approve', (req, res) => res.locals.auditDetails || { requestId: req.params.id }), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) return badId(res);

    const outcome = await approveChangeRequestTx(req.year, req.params.id, req.user.username);
    if (outcome.notFound) return notFound(res);
    if (outcome.alreadyDecided) return alreadyDecided(res);

    res.locals.auditDetails = {
      uid: outcome.request.uid,
      internshipId: String(outcome.request.studentId),
      requestId: req.params.id,
      changes: outcome.applied,
      conflicts: outcome.conflicts,
    };
    return res.json({
      success: true,
      data: { applied: outcome.applied.map((change) => change.field), conflicts: outcome.conflicts },
    });
  } catch (error) {
    return next(error);
  }
});

router.post('/:id/reject', audit('change-requests.reject', (req, res) => res.locals.auditDetails || { requestId: req.params.id }), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) return badId(res);
    const note = String(req.body?.note ?? '').trim();
    if (!note || note.length > NOTE_MAX) {
      return res.status(400).json({
        success: false, code: 'VALIDATION_FAILED', message: `Add a short note for the student (up to ${NOTE_MAX} characters).`,
      });
    }

    const outcome = await rejectChangeRequestTx(req.year, req.params.id, {
      note,
      decidedBy: req.user.username,
    });
    if (outcome.notFound) return notFound(res);
    if (outcome.alreadyDecided) return alreadyDecided(res);

    res.locals.auditDetails = {
      uid: outcome.request.uid,
      internshipId: String(outcome.request.studentId),
      requestId: req.params.id,
      note,
    };
    return res.json({ success: true, data: present(outcome.request) });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
