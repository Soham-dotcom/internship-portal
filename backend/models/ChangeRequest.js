const mongoose = require('mongoose');

/**
 * A student's requested corrections to their own record, waiting for the office
 * (ROLE_ACCESS_PLAN T7). One document per request; `fields` maps each field to
 * { from, to }, where `from` is what the record held when the student asked.
 * Approving applies a field only if the record still holds `from`.
 */
const changeRequestSchema = new mongoose.Schema({
  studentId: { type: mongoose.Schema.Types.ObjectId, required: true },
  uid: { type: String, required: true },
  studentName: { type: String, default: '' },
  fields: { type: mongoose.Schema.Types.Mixed, required: true },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  submittedBy: { type: String, default: '' },
  submittedAt: { type: Date, default: Date.now },
  decidedBy: { type: String, default: null },
  decidedAt: { type: Date, default: null },
  note: { type: String, default: '' },
  applied: { type: [String], default: [] },
  conflicts: { type: [String], default: [] },
}, {
  timestamps: true,
  minimize: false,
});

// At most one open request per student, enforced by the database rather than by
// remembering to check: two submissions racing can't create two.
changeRequestSchema.index(
  { studentId: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } },
);

const getChangeRequestModel = (conn) => conn.models.ChangeRequest || conn.model('ChangeRequest', changeRequestSchema);

module.exports = { changeRequestSchema, getChangeRequestModel };
