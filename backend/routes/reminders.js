const express = require('express');
const { isValidObjectId } = require('../db/connection');
const { requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const {
  listRecentReminderBatches,
  createReminderBatch,
  recordReminderSent,
  recordReminderFailure,
  finishReminderBatch,
  listReminderBatches,
  findReminderBatchById,
} = require('../db/repositories/reviewsAndCommsRepo');
const { loadCycleInputs, computeCycleStatus } = require('../utils/cycleStatus');
const { REMINDER_GROUPS, buildRecipients, reminderEmail } = require('../utils/reminders');
const { createSystemSender } = require('../utils/mailer');
const { redact } = require('../utils/redact');

const router = express.Router();
router.use(requireRole('admin'));

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_FAILURES_KEPT = 50;
const dailyLimit = () => Number(process.env.REMINDER_DAILY_LIMIT) || 450;

const parseGroups = (raw) => {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  const groups = [...new Set(list.map((g) => String(g).trim()).filter(Boolean))];
  if (!groups.length || groups.some((g) => !REMINDER_GROUPS.includes(g))) return null;
  return groups;
};
const badGroups = (res) => res.status(400).json({
  success: false, code: 'VALIDATION_FAILED', message: `Choose one or more of: ${REMINDER_GROUPS.join(', ')}.`,
});

const planReminders = async (year, groups) => {
  const status = computeCycleStatus(await loadCycleInputs(year), { limit: Infinity });
  const { recipients, skippedNoEmail } = buildRecipients(status, groups);

  const recent = await listRecentReminderBatches(year, new Date(Date.now() - DAY_MS));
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

const processBatch = async (year, batchId, recipients) => {
  let send;
  try {
    send = createSystemSender();
  } catch (error) {
    await finishReminderBatch(year, batchId, {
      failedAll: recipients.length,
      failures: [{ email: '(all)', error: redact(error.message) }],
    });
    return;
  }

  for (const recipient of recipients) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await send({ to: recipient.email, ...reminderEmail(recipient) });
      // eslint-disable-next-line no-await-in-loop
      await recordReminderSent(year, batchId, recipient.email);
    } catch (error) {
      // eslint-disable-next-line no-await-in-loop
      await recordReminderFailure(
        year,
        batchId,
        { email: recipient.email, error: redact(String(error.message)).slice(0, 200) },
        MAX_FAILURES_KEPT,
      );
    }
  }
  await finishReminderBatch(year, batchId);
};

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

    const batch = await createReminderBatch(req.year, {
      groups,
      createdBy: req.user.username,
      total: plan.now.length,
    });
    res.locals.auditDetails = {
      batchId: String(batch._id), groups, willSendNow: plan.now.length, deferred: plan.deferred,
    };
    res.status(202).json({
      success: true, data: { batchId: batch._id, willSendNow: plan.now.length, deferred: plan.deferred },
    });

    processBatch(req.year, batch._id, plan.now).catch((error) => {
      console.error('[reminders] batch failed:', redact(error.message));
      finishReminderBatch(req.year, batch._id).catch(() => {});
    });
    return undefined;
  } catch (error) {
    return next(error);
  }
});

router.get('/batches', async (req, res, next) => {
  try {
    const batches = await listReminderBatches(req.year, 20);
    res.json({ success: true, data: batches });
  } catch (error) {
    next(error);
  }
});

router.get('/batches/:id', async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: 'Invalid batch id' });
    }
    const batch = await findReminderBatchById(req.year, req.params.id);
    if (!batch) return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'No such batch.' });
    return res.json({ success: true, data: batch });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
