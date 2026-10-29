const mongoose = require('mongoose');

/**
 * An announcement from the office (roadmap 6.6), for everyone, students (optionally
 * one branch) or evaluators. Plain text: never rendered as HTML.
 */
const noticeSchema = new mongoose.Schema({
  title: { type: String, required: true },
  body: { type: String, required: true },
  audience: { type: String, enum: ['all', 'students', 'evaluators'], required: true },
  branch: { type: String, default: null }, // students only: one branch, or null for all
  createdBy: { type: String, required: true },
  archivedAt: { type: Date, default: null },
  archivedBy: { type: String, default: null },
}, { timestamps: true });

const getNoticeModel = (conn) => conn.models.Notice || conn.model('Notice', noticeSchema);

module.exports = { noticeSchema, getNoticeModel };
