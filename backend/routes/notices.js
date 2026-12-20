const express = require('express');
const { isValidObjectId } = require('../db/connection');
const { ALLOWED_BRANCHES } = require('../db/repositories/internshipsRepo');
const {
  listAllNotices,
  createNotice,
  archiveNotice,
} = require('../db/repositories/reviewsAndCommsRepo');
const { audit } = require('../middleware/audit');

const router = express.Router();

const TITLE_MAX = 120;
const BODY_MAX = 2000;
const AUDIENCES = ['all', 'students', 'evaluators'];
const VALID_BRANCHES = ALLOWED_BRANCHES.filter(Boolean);

const invalid = (res, message) => res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message });

router.get('/', async (req, res, next) => {
  try {
    const notices = await listAllNotices(req.year, 200);
    res.json({ success: true, data: notices });
  } catch (error) {
    next(error);
  }
});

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
      if (!VALID_BRANCHES.includes(branch)) return invalid(res, `Unknown branch "${branch.slice(0, 40)}".`);
    }

    const notice = await createNotice(req.year, {
      title, body, audience, branch, createdBy: req.user.username,
    });
    res.locals.auditDetails = { noticeId: String(notice._id), audience, branch };
    return res.status(201).json({ success: true, data: notice });
  } catch (error) {
    return next(error);
  }
});

router.post('/:id/archive', audit('notices.archive', (req) => ({ noticeId: req.params.id })), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) return invalid(res, 'Invalid notice id');
    const notice = await archiveNotice(req.year, req.params.id, req.user.username);
    if (!notice) return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'No such active notice.' });
    return res.json({ success: true, data: notice });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
