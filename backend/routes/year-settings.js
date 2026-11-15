const express = require('express');
const { getYearDb } = require('../db/connection');
const { getYearSettingsModel } = require('../models/YearSettings');
const { requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const { getYearSettings } = require('../middleware/locks');
const { MARK_FIELDS } = require('../utils/marks');
const { validateDeadlines } = require('../utils/deadlines');
const { getEvaluationSettingsModel } = require('../models/EvaluationSettings');
const { DEFAULT_TOTAL_WEEKS } = require('../utils/weeklyReports');

const router = express.Router();

const model = (req) => getYearSettingsModel(getYearDb(req.year));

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

// GET lock status of the current year (everyone: the UI shows a banner when locked)
router.get('/', async (req, res, next) => {
  try {
    return res.json({ success: true, data: view(await getYearSettings(req.year)) });
  } catch (error) {
    return next(error);
  }
});

// POST lock the whole year (admin)
router.post('/lock', requireRole('admin'), audit('year.lock', (req) => ({ reason: readReason(req) })), async (req, res, next) => {
  try {
    const settings = await model(req).findOneAndUpdate(
      { key: 'default' },
      { $set: { locked: true, lockedAt: new Date(), lockedBy: req.user.username, lockReason: readReason(req) } },
      { new: true, upsert: true }
    ).lean();
    return res.json({ success: true, message: `Academic year ${req.year} is now locked.`, data: view(settings) });
  } catch (error) {
    return next(error);
  }
});

// POST unlock the year (admin, reason required: unlocking reopens published results)
router.post('/unlock', requireRole('admin'), audit('year.unlock', (req) => ({ reason: readReason(req) })), async (req, res, next) => {
  try {
    if (readReason(req).length < 5) {
      return res.status(400).json({ success: false, message: 'Give a reason for unlocking the year; it is recorded in the audit log.' });
    }
    const settings = await model(req).findOneAndUpdate(
      { key: 'default' },
      { $set: { locked: false, lockedAt: null, lockedBy: null, lockReason: '' } },
      { new: true, upsert: true }
    ).lean();
    return res.json({ success: true, message: `Academic year ${req.year} is unlocked.`, data: view(settings) });
  } catch (error) {
    return next(error);
  }
});

// PUT lock or unlock one marks component (admin): { field, locked, reason }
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

    const update = lock
      ? { $push: { marksLocks: { field, lockedAt: new Date(), lockedBy: req.user.username } } }
      : { $pull: { marksLocks: { field } } };
    // Locking is idempotent: only push when not already locked.
    const filter = lock ? { key: 'default', 'marksLocks.field': { $ne: field } } : { key: 'default' };

    await model(req).updateOne({ key: 'default' }, { $setOnInsert: { key: 'default' } }, { upsert: true });
    await model(req).updateOne(filter, update);

    return res.json({
      success: true,
      message: `${field} is now ${lock ? 'locked' : 'unlocked'}.`,
      data: view(await getYearSettings(req.year)),
    });
  } catch (error) {
    return next(error);
  }
});

/**
 * PUT /api/year-settings/open-weeks  { week: 3, open: true } (admin)
 * Opens or closes one week for students' weekly reports. Students can submit or
 * edit only open weeks (routes/me.js). Idempotent: opening an open week is a no-op.
 */
router.put('/open-weeks', requireRole('admin'), audit('weekly.open-change', (req) => ({
  week: req.body?.week,
  open: req.body?.open,
})), async (req, res, next) => {
  try {
    const { week, open } = req.body || {};
    const settings = await getEvaluationSettingsModel(getYearDb(req.year)).findOne({ key: 'default' }).select('totalWeeks').lean();
    const totalWeeks = settings?.totalWeeks || DEFAULT_TOTAL_WEEKS;
    if (!Number.isInteger(week) || week < 1 || week > totalWeeks || typeof open !== 'boolean') {
      return res.status(400).json({
        success: false, code: 'VALIDATION_FAILED', message: `Send { "week": 1 to ${totalWeeks}, "open": true or false }.`,
      });
    }
    await model(req).updateOne({ key: 'default' }, open ? { $addToSet: { openWeeks: week } } : { $pull: { openWeeks: week } }, { upsert: true });
    return res.json({
      success: true,
      message: `Week ${week} is now ${open ? 'open' : 'closed'} for weekly reports.`,
      data: view(await getYearSettings(req.year)),
    });
  } catch (error) {
    return next(error);
  }
});

/**
 * PUT /api/year-settings/deadlines  { deadlines: { week1: "2026-01-12", marks: null, … } } (office)
 * Sets or removes due dates; untouched keys stay. One bad entry changes nothing.
 */
router.put('/deadlines', audit('year.deadlines', (req) => ({
  keys: Object.keys(req.body?.deadlines || {}).slice(0, 60),
})), async (req, res, next) => {
  try {
    const { set, unset, error } = validateDeadlines(req.body?.deadlines);
    if (error) return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: error });
    const update = {};
    if (Object.keys(set).length) {
      update.$set = Object.fromEntries(Object.entries(set).map(([key, date]) => [`deadlines.${key}`, date]));
    }
    if (unset.length) update.$unset = Object.fromEntries(unset.map((key) => [`deadlines.${key}`, 1]));
    await model(req).updateOne({ key: 'default' }, { $setOnInsert: { key: 'default' } }, { upsert: true });
    await model(req).updateOne({ key: 'default' }, update);
    return res.json({ success: true, data: view(await getYearSettings(req.year)) });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/year-settings/publish-results  { published: true|false } (admin)
 * Releases marks and final scores to students, or withdraws them. Independent of
 * the year lock (decision of 2026-10-22): locking for corrections never shows
 * marks by accident. /year-settings is exempt from the year lock, so this works
 * on a locked year, which is the normal order: lock, check, publish.
 */
router.post('/publish-results', requireRole('admin'), audit('year.results-publish', (req) => ({
  published: req.body?.published,
})), async (req, res, next) => {
  try {
    const { published } = req.body || {};
    if (typeof published !== 'boolean') {
      return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: 'Send { "published": true } or { "published": false }.' });
    }
    const settings = await model(req).findOneAndUpdate(
      { key: 'default' },
      { $set: published
        ? { resultsPublishedAt: new Date(), resultsPublishedBy: req.user.username }
        : { resultsPublishedAt: null, resultsPublishedBy: null } },
      { new: true, upsert: true },
    ).lean();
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
