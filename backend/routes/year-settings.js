const express = require('express');
const { requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const {
  getYearSettings,
  setYearLock,
  setMarksComponentLock,
  setOpenWeek,
  updateYearDeadlines,
  setResultsPublished,
  getEvaluationSettings,
} = require('../db/repositories/settingsRepo');
const { MARK_FIELDS } = require('../utils/marks');
const { validateDeadlines } = require('../utils/deadlines');
const { DEFAULT_TOTAL_WEEKS } = require('../utils/weeklyReports');

const router = express.Router();

const view = (settings) => ({
  locked: Boolean(settings.locked),
  lockedAt: settings.lockedAt || null,
  lockedBy: settings.lockedBy || null,
  lockReason: settings.lockReason || '',
  marksLocks: settings.marksLocks || [],
  resultsPublished: Boolean(settings.resultsPublishedAt),
  resultsPublishedAt: settings.resultsPublishedAt || null,
  resultsPublishedBy: settings.resultsPublishedBy || null,
  deadlines: settings.deadlines || {},
  openWeeks: [...(settings.openWeeks || [])].sort((a, b) => a - b),
});

const readReason = (req) => String(req.body?.reason || '').trim();

router.get('/', async (req, res, next) => {
  try {
    return res.json({ success: true, data: view(await getYearSettings(req.year)) });
  } catch (error) {
    return next(error);
  }
});

router.post('/lock', requireRole('admin'), audit('year.lock', (req) => ({ reason: readReason(req) })), async (req, res, next) => {
  try {
    const settings = await setYearLock(req.year, {
      locked: true,
      lockedBy: req.user.username,
      lockReason: readReason(req),
    });
    return res.json({ success: true, message: `Academic year ${req.year} is now locked.`, data: view(settings) });
  } catch (error) {
    return next(error);
  }
});

router.post('/unlock', requireRole('admin'), audit('year.unlock', (req) => ({ reason: readReason(req) })), async (req, res, next) => {
  try {
    if (readReason(req).length < 5) {
      return res.status(400).json({ success: false, message: 'Give a reason for unlocking the year; it is recorded in the audit log.' });
    }
    const settings = await setYearLock(req.year, { locked: false });
    return res.json({ success: true, message: `Academic year ${req.year} is unlocked.`, data: view(settings) });
  } catch (error) {
    return next(error);
  }
});

router.put('/marks-locks', requireRole('admin'), audit('marks.lock-change', (req) => ({
  field: req.body?.field,
  locked: Boolean(req.body?.locked),
  reason: readReason(req),
})), async (req, res, next) => {
  try {
    const { field } = req.body || {};
    const lock = Boolean(req.body?.locked);
    if (!MARK_FIELDS.includes(field)) {
      return res.status(400).json({ success: false, message: `field must be one of: ${MARK_FIELDS.join(', ')}` });
    }
    if (!lock && readReason(req).length < 5) {
      return res.status(400).json({ success: false, message: 'Give a reason for unlocking these marks; it is recorded in the audit log.' });
    }

    const settings = await setMarksComponentLock(req.year, {
      field,
      locked: lock,
      lockedBy: req.user.username,
    });

    return res.json({
      success: true,
      message: `${field} is now ${lock ? 'locked' : 'unlocked'}.`,
      data: view(settings),
    });
  } catch (error) {
    return next(error);
  }
});

router.put('/open-weeks', requireRole('admin'), audit('weekly.open-change', (req) => ({
  week: req.body?.week,
  open: req.body?.open,
})), async (req, res, next) => {
  try {
    const { week, open } = req.body || {};
    const settings = await getEvaluationSettings(req.year);
    const totalWeeks = settings?.totalWeeks || DEFAULT_TOTAL_WEEKS;
    if (!Number.isInteger(week) || week < 1 || week > totalWeeks || typeof open !== 'boolean') {
      return res.status(400).json({
        success: false, code: 'VALIDATION_FAILED', message: `Send { "week": 1 to ${totalWeeks}, "open": true or false }.`,
      });
    }
    const updated = await setOpenWeek(req.year, { week, open });
    return res.json({
      success: true,
      message: `Week ${week} is now ${open ? 'open' : 'closed'} for weekly reports.`,
      data: view(updated),
    });
  } catch (error) {
    return next(error);
  }
});

router.put('/deadlines', audit('year.deadlines', (req) => ({
  keys: Object.keys(req.body?.deadlines || {}).slice(0, 60),
})), async (req, res, next) => {
  try {
    const { set, unset, error } = validateDeadlines(req.body?.deadlines);
    if (error) return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: error });
    const updated = await updateYearDeadlines(req.year, { set, unset });
    return res.json({ success: true, data: view(updated) });
  } catch (err) {
    return next(err);
  }
});

router.post('/publish-results', requireRole('admin'), audit('year.results-publish', (req) => ({
  published: req.body?.published,
})), async (req, res, next) => {
  try {
    const { published } = req.body || {};
    if (typeof published !== 'boolean') {
      return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: 'Send { "published": true } or { "published": false }.' });
    }
    const settings = await setResultsPublished(req.year, {
      published,
      publishedBy: req.user.username,
    });
    return res.json({
      success: true,
      message: published ? `Results for ${req.year} are now visible to students.` : `Results for ${req.year} are hidden from students.`,
      data: view(settings),
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
