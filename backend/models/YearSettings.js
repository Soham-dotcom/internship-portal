const mongoose = require('mongoose');
const { MARK_FIELDS } = require('../utils/marks');

/**
 * Per-academic-year switches that protect finished work.
 *
 *   locked      the whole year is read-only (results published)
 *   marksLocks  individual marks components that are final, e.g. external marks
 *               once the industry evaluators' sheet has been verified
 *
 * While something is locked, staff cannot change it; an admin can, but only by
 * giving a reason, which is written to the audit log.
 */
const yearSettingsSchema = new mongoose.Schema({
  key: { type: String, default: 'default', unique: true },

  locked: { type: Boolean, default: false },
  lockedAt: { type: Date, default: null },
  lockedBy: { type: String, default: null },
  lockReason: { type: String, default: '' },

  // Results visible to students (GET /api/me/results). Deliberately separate from
  // the lock: a year can be locked for corrections before marks are released.
  resultsPublishedAt: { type: Date, default: null },
  resultsPublishedBy: { type: String, default: null },

  // Due dates set by the office (utils/deadlines.js): { week1: Date, finalReport: Date, marks: Date, … }.
  deadlines: { type: mongoose.Schema.Types.Mixed, default: {} },

  // Weeks students may submit or edit a weekly report for, opened one by one by an
  // admin (decision of 2026-11-15). Empty means no week is open.
  openWeeks: { type: [Number], default: [] },

  marksLocks: [{
    _id: false,
    field: { type: String, enum: MARK_FIELDS, required: true },
    lockedAt: { type: Date, required: true },
    lockedBy: { type: String, required: true },
  }],
}, {
  timestamps: true,
});

const getYearSettingsModel = (conn) => conn.models.YearSettings || conn.model('YearSettings', yearSettingsSchema);

module.exports = {
  yearSettingsSchema,
  getYearSettingsModel,
};
