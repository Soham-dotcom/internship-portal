const express = require('express');
const { loadCycleInputs, computeCycleStatus } = require('../utils/cycleStatus');
const { getSummaryStats } = require('../db/repositories/internshipsRepo');
const { queryCompanies, queryBranches, queryTechDistribution } = require('./analytics');

const router = express.Router();

// GET /api/dashboard — stage counts, office queues and the "needs attention" lists.
router.get('/', async (req, res, next) => {
  try {
    const limit = req.query.full === '1' ? Infinity : undefined;
    const status = computeCycleStatus(await loadCycleInputs(req.year), { limit });
    res.json({ success: true, data: status });
  } catch (error) {
    next(error);
  }
});

// GET /api/dashboard/overview — consolidated Home Dashboard payload (Performance Upgrade #1):
// replaces 5 parallel browser HTTP calls with 1 request!
router.get('/overview', async (req, res, next) => {
  try {
    const [inputs, summary, companies, branches, techDistribution] = await Promise.all([
      loadCycleInputs(req.year),
      getSummaryStats(req.year),
      queryCompanies(req.year),
      queryBranches(req.year),
      queryTechDistribution(req.year),
    ]);
    const cycle = computeCycleStatus(inputs);
    res.json({
      success: true,
      data: {
        cycle,
        summary,
        analytics: { companies, branches, techDistribution },
      },
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
