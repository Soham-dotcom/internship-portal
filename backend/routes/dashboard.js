/**
 * Cycle dashboard (roadmap 6.1 / ROLE_ACCESS_PLAN T16b). Office roles only.
 * Contract: docs/API_ROLES.md section 5.
 */
const express = require('express');
const { loadCycleInputs, computeCycleStatus } = require('../utils/cycleStatus');

const router = express.Router();

// GET /api/dashboard — stage counts, office queues and the "needs attention" lists.
// Lists are capped for the dashboard; ?full=1 (the Students page's filters) returns them whole.
router.get('/', async (req, res, next) => {
  try {
    const limit = req.query.full === '1' ? Infinity : undefined;
    const status = computeCycleStatus(await loadCycleInputs(req.year), { limit });
    res.json({ success: true, data: status });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
