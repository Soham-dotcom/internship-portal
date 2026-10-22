const mongoose = require('mongoose');

// Office roles run the portal. Self-service roles (students and evaluators) only
// ever reach their own data, through /api/me; see routes/index.js.
const OFFICE_ROLES = ['admin', 'staff'];
const EVALUATOR_ROLES = ['internal_examiner', 'external_evaluator'];
const SELF_SERVICE_ROLES = ['student', ...EVALUATOR_ROLES];
const ROLES = [...OFFICE_ROLES, ...SELF_SERVICE_ROLES];

const userSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true, trim: true },
  passwordHash: { type: String, required: true },

  /**
   *   admin — everything, including destructive bulk operations, evaluation weights
   *           and mail sender credentials.
   *   staff — all day-to-day office work: imports, records, groups, mentor
   *           allocation, mail sending, evaluation imports, analytics, exports.
   *   student / internal_examiner / external_evaluator — self-service only: their
   *           own record or their own groups, never any office route.
   *
   * The default is the less privileged OFFICE role. Self-service accounts are only
   * ever created by provisioning, which always sets the role explicitly.
   */
  role: { type: String, enum: ROLES, default: 'staff', required: true },

  status: { type: String, enum: ['active', 'disabled'], default: 'active' },

  /**
   * Academic year databases this user may access.
   * An empty array means "every year configured in ACADEMIC_YEARS".
   */
  allowedYears: { type: [String], default: [] },

  name: { type: String, default: '' },
  email: { type: String, default: '' },

  /**
   * Which record a self-service account belongs to, by natural key: a student's UID,
   * or an evaluator's email (stored lower-case). Resolved in the selected year's
   * database on each request, so re-imports and new years never break the link.
   */
  link: {
    uid: { type: String, default: undefined },
    email: { type: String, default: undefined, lowercase: true, trim: true },
  },

  // Set on provisioned accounts: the temporary password the office handed out must
  // be replaced at first sign-in. Cleared by change-password / reset-password.
  mustChangePassword: { type: Boolean, default: false },

  // Forgot-password: only the SHA-256 of the emailed token is stored, never the
  // token itself. Removed when the link is used. See utils/passwordReset.js.
  passwordReset: {
    tokenHash: { type: String, default: undefined },
    expiresAt: { type: Date, default: undefined },
  },

  // Per-account brute-force protection. The IP rate limiter alone cannot stop an
  // attacker who rotates addresses against a single known username.
  failedLoginAttempts: { type: Number, default: 0 },
  lockUntil: { type: Date, default: null },
  lastLoginAt: { type: Date, default: null },

  /**
   * Copied into every token as `tv`. Incrementing it (logout, password change)
   * instantly invalidates all tokens issued before, on every device.
   */
  tokenVersion: { type: Number, default: 0 },
}, {
  timestamps: true,
});

userSchema.methods.isLocked = function isLocked() {
  return Boolean(this.lockUntil && this.lockUntil.getTime() > Date.now());
};

/** Years this user may actually use, given the globally configured list. */
userSchema.methods.resolveAllowedYears = function resolveAllowedYears(configuredYears) {
  if (!this.allowedYears || this.allowedYears.length === 0) return configuredYears;
  return configuredYears.filter((year) => this.allowedYears.includes(String(year)));
};

const getUserModel = (conn) => conn.models.User || conn.model('User', userSchema);

module.exports = {
  ROLES,
  OFFICE_ROLES,
  EVALUATOR_ROLES,
  SELF_SERVICE_ROLES,
  userSchema,
  getUserModel,
};
