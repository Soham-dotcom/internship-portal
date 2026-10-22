/**
 * The office's queue of students' requested corrections (ROLE_ACCESS_PLAN T7).
 * Office roles only: the default-deny gate keeps students and evaluators out.
 * Contract: docs/API_ROLES.md section 5.
 */
const express = require('express');
const mongoose = require('mongoose');
const { getYearDb, withTransaction } = require('../db/connection');
const { getInternshipModel } = require('../models/Internship');
const { getChangeRequestModel } = require('../models/ChangeRequest');
const { audit } = require('../middleware/audit');
const { APPROVAL_FIELDS } = require('../utils/changeRequests');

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

/** 404 / 409 for a request that doesn't exist or isn't open; null when it's pending. */
const refuseUnlessPending = async (ChangeRequest, id, res) => {
  const found = await ChangeRequest.findById(id).select('status').lean();
  if (!found) return notFound(res);
  if (found.status !== 'pending') return alreadyDecided(res);
  return null;
};

// GET /api/change-requests?status=pending — oldest first: it's a queue.
router.get('/', async (req, res, next) => {
  try {
    const status = STATUSES.includes(req.query.status) ? req.query.status : 'pending';
    const list = await getChangeRequestModel(getYearDb(req.year)).find({ status })
      .sort({ submittedAt: 1 }).limit(500).lean();
    res.json({ success: true, data: list.map(present) });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/change-requests/:id/approve
 *
 * In one transaction: each field is applied only if the record still holds the
 * value the student saw (`from`). A field the office changed in the meantime is
 * left alone and reported as a conflict, so an approval never overwrites a later
 * correction.
 */
router.post('/:id/approve', audit('change-requests.approve', (req, res) => res.locals.auditDetails || { requestId: req.params.id }), async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return badId(res);
    const db = getYearDb(req.year);
    const ChangeRequest = getChangeRequestModel(db);
    const Internship = getInternshipModel(db);
    const refused = await refuseUnlessPending(ChangeRequest, req.params.id, res);
    if (refused) return refused;

    const outcome = await withTransaction(async (session) => {
      const request = await ChangeRequest.findOne({ _id: req.params.id, status: 'pending' }).session(session).lean();
      if (!request) return null;
      const applied = [];
      const conflicts = [];
      for (const [field, { from, to }] of Object.entries(request.fields || {})) {
        if (!APPROVAL_FIELDS.includes(field)) continue; // only what students may ask for
        // eslint-disable-next-line no-await-in-loop
        const result = await Internship.updateOne(
          { _id: request.studentId, [field]: from ?? null },
          { $set: { [field]: to } },
          { session },
        );
        if (result.matchedCount === 1) applied.push({ field, from: from ?? null, to });
        else conflicts.push(field);
      }
      await ChangeRequest.updateOne({ _id: request._id }, {
        $set: {
          status: 'approved',
          decidedBy: req.user.username,
          decidedAt: new Date(),
          applied: applied.map((change) => change.field),
          conflicts,
        },
      }, { session });
      return { request, applied, conflicts };
    });
    if (!outcome) return alreadyDecided(res);

    // uid + changes: the student's History shows the approved values.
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

// POST /api/change-requests/:id/reject  { note } — the student sees the note.
router.post('/:id/reject', audit('change-requests.reject', (req, res) => res.locals.auditDetails || { requestId: req.params.id }), async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return badId(res);
    const note = String(req.body?.note ?? '').trim();
    if (!note || note.length > NOTE_MAX) {
      return res.status(400).json({
        success: false, code: 'VALIDATION_FAILED', message: `Add a short note for the student (up to ${NOTE_MAX} characters).`,
      });
    }
    const ChangeRequest = getChangeRequestModel(getYearDb(req.year));
    const refused = await refuseUnlessPending(ChangeRequest, req.params.id, res);
    if (refused) return refused;

    const request = await ChangeRequest.findOneAndUpdate(
      { _id: req.params.id, status: 'pending' },
      { $set: { status: 'rejected', note, decidedBy: req.user.username, decidedAt: new Date() } },
      { new: true },
    ).lean();
    if (!request) return alreadyDecided(res);

    res.locals.auditDetails = {
      uid: request.uid, internshipId: String(request.studentId), requestId: req.params.id, note,
    };
    return res.json({ success: true, data: present(request) });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
