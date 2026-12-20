const { getYearSettings } = require('../db/repositories/settingsRepo');
const { recordAudit } = require('./audit');

const OVERRIDE_HEADER = 'x-lock-override-reason';
const MIN_REASON_LENGTH = 5;

const lockDecision = (req, what) => {
  if (req.user?.role !== 'admin') {
    return {
      locked: true,
      message: `${what} is locked, so it can no longer be changed. Ask an administrator if a correction is needed.`,
    };
  }

  let reason = '';
  try {
    reason = decodeURIComponent(String(req.headers[OVERRIDE_HEADER] || '')).trim();
  } catch {
    reason = String(req.headers[OVERRIDE_HEADER] || '').trim();
  }
  if (reason.length < MIN_REASON_LENGTH) {
    return {
      locked: true,
      requiresReason: true,
      message: `${what} is locked. To change it anyway, give a reason; it will be recorded in the audit log.`,
    };
  }

  req.lockOverride = { what, reason: reason.slice(0, 500) };
  return null;
};

const READ_ONLY_POSTS = new Set([
  '/groups/export',
  '/groups/export-single',
  '/groups/export-random',
  '/groups/check-assignment',
  '/groups/random-pick',
  '/upload/excel',
]);

const isReadOnlyRequest = (req) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  if (req.method !== 'POST') return false;
  if (READ_ONLY_POSTS.has(req.path)) return true;
  if (req.path === '/groups/generate' && !req.body?.assignToGroups) return true;
  if (req.path === '/upload/import' && req.body?.dryRun) return true;
  return false;
};

const EXEMPT_PREFIXES = ['/year-settings', '/sender-emails', '/audit-logs', '/users', '/notices'];

const enforceYearLock = async (req, res, next) => {
  if (isReadOnlyRequest(req) || EXEMPT_PREFIXES.some((prefix) => req.path.startsWith(prefix))) {
    return next();
  }

  try {
    const settings = await getYearSettings(req.year);
    if (!settings.locked) return next();

    const refusal = lockDecision(req, `Academic year ${req.year}`);
    if (refusal) {
      recordAudit(req, res, 'lock.refused', { lock: 'year' });
      return res.status(423).json({ success: false, ...refusal });
    }

    recordAudit(req, res, 'lock.override', { lock: 'year' });
    return next();
  } catch (error) {
    return next(error);
  }
};

const ensureMarksWritable = async (req, res, fields) => {
  const settings = await getYearSettings(req.year);
  const locked = fields.filter((field) => (settings.marksLocks || []).some((l) => l.field === field));
  if (locked.length === 0) return true;

  const refusal = lockDecision(req, `Marks for ${locked.join(', ')}`);
  if (refusal) {
    res.status(423).json({ success: false, lockedFields: locked, ...refusal });
    return false;
  }

  recordAudit(req, res, 'lock.override', { lock: 'marks', fields: locked });
  return true;
};

module.exports = {
  OVERRIDE_HEADER,
  getYearSettings,
  lockDecision,
  isReadOnlyRequest,
  enforceYearLock,
  ensureMarksWritable,
};
