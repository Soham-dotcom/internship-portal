const mongoose = require('mongoose');

/**
 * One "Send reminders" click (roadmap 6.3). Tracks progress while the emails go out
 * in the background, and who was reminded, so a repeat click within 24 hours skips
 * them and the daily mail limit is respected.
 */
const reminderBatchSchema = new mongoose.Schema({
  groups: { type: [String], default: [] },
  createdBy: { type: String, required: true },
  total: { type: Number, required: true }, // emails attempted in this batch
  sent: { type: Number, default: 0 },
  failed: { type: Number, default: 0 },
  failures: [{ _id: false, email: String, error: String }],
  remindedEmails: { type: [String], default: [] },
  status: { type: String, enum: ['sending', 'done'], default: 'sending' },
  finishedAt: { type: Date, default: null },
}, { timestamps: true });

const getReminderBatchModel = (conn) => conn.models.ReminderBatch || conn.model('ReminderBatch', reminderBatchSchema);

module.exports = { reminderBatchSchema, getReminderBatchModel };
