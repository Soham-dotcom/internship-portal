/**
 * Office announcements (roadmap 6.6 / ROLE_ACCESS_PLAN T16e). Office roles only;
 * students and evaluators read theirs at GET /api/me/notices.
 * Contract: docs/API_ROLES.md section 5.
 */
const express = require('express');
const mongoose = require('mongoose');
const { getYearDb } = require('../db/connection');
const { getNoticeModel } = require('../models/Notice');
const { getInternshipModel } = require('../models/Internship');
const { audit } = require('../middleware/audit');

const router = express.Router();

const TITLE_MAX = 120;
const BODY_MAX = 2000;
const AUDIENCES = ['all', 'students', 'evaluators'];

const invalid = (res, message) => res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message });

// GET /api/notices — every notice of the year, newest first, archived ones included.
router.get('/', async (req, res, next) => {
  try {
    const notices = await getNoticeModel(getYearDb(req.year)).find({}).sort({ createdAt: -1 }).limit(200).lean();
    res.json({ success: true, data: notices });
  } catch (error) {
    next(error);
  }
});

// POST /api/notices { title, body, audience, branch? }
router.post('/', audit('notices.create', (req, res) => res.locals.auditDetails || {}), async (req, res, next) => {
  try {
    const title = String(req.body?.title ?? '').trim();
    const body = String(req.body?.body ?? '').replace(/\r\n?/g, '\n').trim();
    const audience = String(req.body?.audience ?? '');
    const branch = req.body?.branch ? String(req.body.branch) : null;

    if (!title || title.length > TITLE_MAX) return invalid(res, `Title: 1 to ${TITLE_MAX} characters.`);
    if (!body || body.length > BODY_MAX) return invalid(res, `Message: 1 to ${BODY_MAX} characters.`);
    if (!AUDIENCES.includes(audience)) return invalid(res, 'Audience must be all, students or evaluators.');
    if (branch) {
      if (audience !== 'students') return invalid(res, 'A branch can only be chosen for students.');
      const branches = getInternshipModel(getYearDb(req.year)).schema.path('branch').enumValues.filter(Boolean);
      if (!branches.includes(branch)) return invalid(res, `Unknown branch "${branch.slice(0, 40)}".`);
    }

    const notice = await getNoticeModel(getYearDb(req.year)).create({
      title, body, audience, branch, createdBy: req.user.username,
    });
    res.locals.auditDetails = { noticeId: String(notice._id), audience, branch };
    return res.status(201).json({ success: true, data: notice });
  } catch (error) {
    return next(error);
  }
});

// POST /api/notices/:id/archive — hide it from everyone (kept for the record).
router.post('/:id/archive', audit('notices.archive', (req) => ({ noticeId: req.params.id })), async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return invalid(res, 'Invalid notice id');
    const notice = await getNoticeModel(getYearDb(req.year)).findOneAndUpdate(
      { _id: req.params.id, archivedAt: null },
      { $set: { archivedAt: new Date(), archivedBy: req.user.username } },
      { new: true },
    ).lean();
    if (!notice) return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'No such active notice.' });
    return res.json({ success: true, data: notice });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
