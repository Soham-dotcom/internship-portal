/**
 * Reminders, sent ONLY when an admin clicks Send (roadmap 6.3, decision of
 * 2026-10-22). Never scheduled. Admin only. Contract: docs/API_ROLES.md section 5.
 *
 * Mail limits: a normal Gmail account sends roughly 500 a day, so each 24 hours
 * stays under REMINDER_DAILY_LIMIT (default 450) attempts, and anyone reminded
 * successfully in the last 24 hours is skipped. Clicking again tomorrow sends the
 * rest. Sending happens in the background (hundreds of emails can't fit in one
 * request); the page polls the batch for progress.
 */
const express = require('express');
const mongoose = require('mongoose');
const { getYearDb } = require('../db/connection');
const { requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const { getReminderBatchModel } = require('../models/ReminderBatch');
const { loadCycleInputs, computeCycleStatus } = require('../utils/cycleStatus');
const { REMINDER_GROUPS, buildRecipients, reminderEmail } = require('../utils/reminders');
const { createSystemSender } = require('../utils/mailer');
const { redact } = require('../utils/redact');

const router = express.Router();
router.use(requireRole('admin'));

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_FAILURES_KEPT = 50;
const dailyLimit = () => Number(process.env.REMINDER_DAILY_LIMIT) || 450;

/** Reads groups from "a,b" (query) or ["a","b"] (body); null if invalid. */
const parseGroups = (raw) => {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  const groups = [...new Set(list.map((g) => String(g).trim()).filter(Boolean))];
  if (!groups.length || groups.some((g) => !REMINDER_GROUPS.includes(g))) return null;
  return groups;
};
const badGroups = (res) => res.status(400).json({
  success: false, code: 'VALIDATION_FAILED', message: `Choose one or more of: ${REMINDER_GROUPS.join(', ')}.`,
});

/** Everything a preview or a send needs to know, computed the same way for both. */
const planReminders = async (year, groups) => {
  const status = computeCycleStatus(await loadCycleInputs(year), { limit: Infinity });
  const { recipients, skippedNoEmail } = buildRecipients(status, groups);

  const recent = await getReminderBatchModel(getYearDb(year))
    .find({ createdAt: { $gt: new Date(Date.now() - DAY_MS) } }).select('total remindedEmails').lean();
  const usedToday = recent.reduce((sum, batch) => sum + (batch.total || 0), 0);
  const reminded = new Set(recent.flatMap((batch) => batch.remindedEmails || []));

  const fresh = recipients.filter((r) => !reminded.has(r.email));
  const room = Math.max(0, dailyLimit() - usedToday);
  const now = fresh.slice(0, room);
  return {
    recipients,
    skippedNoEmail,
    alreadyRemindedToday: recipients.length - fresh.length,
    usedToday,
    now,
    deferred: fresh.length - now.length,
  };
};

// GET /api/reminders/preview?groups=weeklyReports,documents,marks — sends nothing.
router.get('/preview', async (req, res, next) => {
  try {
    const groups = parseGroups(req.query.groups);
    if (!groups) return badGroups(res);
    const plan = await planReminders(req.year, groups);
    return res.json({
      success: true,
      data: {
        recipients: plan.recipients.length,
        skippedNoEmail: plan.skippedNoEmail,
        alreadyRemindedToday: plan.alreadyRemindedToday,
        dailyLimit: dailyLimit(),
        usedToday: plan.usedToday,
        willSendNow: plan.now.length,
        deferred: plan.deferred,
        sample: plan.now.slice(0, 5),
      },
    });
  } catch (error) {
    return next(error);
  }
});

/** Sends a batch one email at a time, recording progress as it goes. */
const processBatch = async (Batch, batchId, recipients) => {
  let send;
  try {
    send = createSystemSender();
  } catch (error) {
    // Mail isn't configured: every attempt fails with the same reason.
    await Batch.updateOne({ _id: batchId }, {
      $set: {
        status: 'done', finishedAt: new Date(), failed: recipients.length,
        failures: [{ email: '(all)', error: redact(error.message) }],
      },
    });
    return;
  }
  for (const recipient of recipients) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await send({ to: recipient.email, ...reminderEmail(recipient) });
      // eslint-disable-next-line no-await-in-loop
      await Batch.updateOne({ _id: batchId }, { $inc: { sent: 1 }, $push: { remindedEmails: recipient.email } });
    } catch (error) {
      // eslint-disable-next-line no-await-in-loop
      await Batch.updateOne({ _id: batchId }, {
        $inc: { failed: 1 },
        $push: { failures: { $each: [{ email: recipient.email, error: redact(String(error.message)).slice(0, 200) }], $slice: MAX_FAILURES_KEPT } },
      });
    }
  }
  await Batch.updateOne({ _id: batchId }, { $set: { status: 'done', finishedAt: new Date() } });
};

// POST /api/reminders/send { groups: [...] } → 202 { batchId, willSendNow, deferred }
router.post('/send', audit('reminders.send', (req, res) => res.locals.auditDetails || {}), async (req, res, next) => {
  try {
    const groups = parseGroups(req.body?.groups);
    if (!groups) return badGroups(res);
    const plan = await planReminders(req.year, groups);
    if (!plan.now.length) {
      return res.status(409).json({
        success: false,
        message: plan.deferred ? 'The daily mail limit is reached; try again tomorrow.' : 'Nobody to remind right now.',
      });
    }

    const Batch = getReminderBatchModel(getYearDb(req.year));
    const batch = await Batch.create({ groups, createdBy: req.user.username, total: plan.now.length });
    res.locals.auditDetails = {
      batchId: String(batch._id), groups, willSendNow: plan.now.length, deferred: plan.deferred,
    };
    res.status(202).json({
      success: true, data: { batchId: batch._id, willSendNow: plan.now.length, deferred: plan.deferred },
    });

    processBatch(Batch, batch._id, plan.now).catch((error) => {
      console.error('[reminders] batch failed:', redact(error.message));
      Batch.updateOne({ _id: batch._id }, { $set: { status: 'done', finishedAt: new Date() } }).catch(() => {});
    });
    return undefined;
  } catch (error) {
    return next(error);
  }
});

// GET /api/reminders/batches — recent sends; GET /api/reminders/batches/:id — one, for progress.
router.get('/batches', async (req, res, next) => {
  try {
    const batches = await getReminderBatchModel(getYearDb(req.year)).find({})
      .select('-remindedEmails').sort({ createdAt: -1 }).limit(20).lean();
    res.json({ success: true, data: batches });
  } catch (error) {
    next(error);
  }
});

router.get('/batches/:id', async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: 'Invalid batch id' });
    }
    const batch = await getReminderBatchModel(getYearDb(req.year)).findById(req.params.id).select('-remindedEmails').lean();
    if (!batch) return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'No such batch.' });
    return res.json({ success: true, data: batch });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
