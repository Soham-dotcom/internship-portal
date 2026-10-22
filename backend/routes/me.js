/**
 * Self-service API: everything a student or evaluator can do lives under /api/me.
 *
 * Nothing here takes another person's id. The record comes from the signed-in
 * account (utils/selfService.js), which is what makes reading someone else's data
 * impossible by construction rather than by remembering a check.
 * Contract: docs/API_ROLES.md.
 */
const express = require('express');
const { SELF_SERVICE_ROLES } = require('../models/User');
const { resolveOwnRecord } = require('../utils/selfService');

const router = express.Router();

// GET /api/me: who am I, and do I have a record in this year?
router.get('/', async (req, res, next) => {
  try {
    const {
      username, role, name, email, mustChangePassword,
    } = req.user;
    let record = null; // not applicable to office accounts
    if (SELF_SERVICE_ROLES.includes(role)) {
      record = { found: Boolean(await resolveOwnRecord(req.user, req.year)) };
    }
    res.json({
      success: true,
      data: {
        username, role, name, email, year: String(req.year), mustChangePassword: Boolean(mustChangePassword), record,
      },
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
