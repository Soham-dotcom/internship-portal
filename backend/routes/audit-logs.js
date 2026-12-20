const express = require('express');
const { listAuditLogs, listDistinctAuditActions } = require('../db/repositories/auditRepo');
const { requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');

const router = express.Router();

const EXPORT_KINDS = new Set(['student-records', 'evaluation-scores', 'generated-groups']);

router.post('/export', audit('export.client', (req) => ({
  kind: String(req.body?.kind || ''),
  rows: Number(req.body?.rows) || 0,
})), (req, res) => {
  if (!EXPORT_KINDS.has(String(req.body?.kind || ''))) {
    return res.status(400).json({ success: false, message: 'Unknown export kind' });
  }
  return res.json({ success: true });
});

router.use(requireRole('admin'));

const PAGE_SIZE_MAX = 100;

router.get('/', async (req, res, next) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(PAGE_SIZE_MAX, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));

    const from = req.query.from ? new Date(req.query.from) : null;
    const to = req.query.to ? new Date(req.query.to) : null;

    const { entries, total } = await listAuditLogs({
      year: String(req.year),
      action: req.query.action || '',
      actor: req.query.actor || '',
      uid: req.query.uid || '',
      from,
      to,
      page,
      limit,
    });

    return res.json({
      success: true,
      data: entries,
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/actions', async (req, res, next) => {
  try {
    const actions = await listDistinctAuditActions(String(req.year));
    return res.json({ success: true, data: actions });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
