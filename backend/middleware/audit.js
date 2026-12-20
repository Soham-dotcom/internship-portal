const { createAuditLog } = require('../db/repositories/auditRepo');

/**
 * Writes one audit entry once the response has been sent (fire-and-forget).
 */
const recordAudit = (req, res, action, detailsFn) => {
  res.on('finish', () => {
    let details = {};
    try {
      details = typeof detailsFn === 'function' ? (detailsFn(req, res) || {}) : (detailsFn || {});
    } catch (error) {
      details = { detailsError: error.message };
    }

    if (req.lockOverride) {
      details = { ...details, lockOverride: req.lockOverride };
    }

    const entry = {
      actorId: req.user?.id || null,
      actorUsername: req.user?.username || 'anonymous',
      actorRole: req.user?.role || 'unknown',
      action,
      method: req.method,
      path: req.originalUrl.split('?')[0],
      year: String(req.year || ''),
      statusCode: res.statusCode,
      success: res.statusCode < 400,
      details,
      ip: req.ip || '',
      userAgent: String(req.headers['user-agent'] || '').slice(0, 200),
    };

    Promise.resolve()
      .then(() => createAuditLog(entry))
      .catch((error) => console.error('[audit] failed to record', action, '-', error.message));
  });
};

const audit = (action, detailsFn) => (req, res, next) => {
  recordAudit(req, res, action, detailsFn);
  next();
};

module.exports = { audit, recordAudit };
