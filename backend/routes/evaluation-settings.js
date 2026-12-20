const express = require('express');
const router = express.Router();
const { getEvaluationSettings, upsertEvaluationSettings } = require('../db/repositories/settingsRepo');
const { requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const { validateEvaluationSettings, DEFAULT_SETTINGS } = require('../utils/evaluationSettings');

router.get('/', async (req, res) => {
  try {
    const settings = await getEvaluationSettings(req.year);
    if (!settings) {
      return res.json({ success: true, data: DEFAULT_SETTINGS, isDefault: true });
    }

    return res.json({
      success: true,
      data: {
        totalWeeks: settings.totalWeeks,
        weights: settings.weights,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.put('/', requireRole('admin'), audit('evaluation-settings.update', (req) => ({
  totalWeeks: req.body?.totalWeeks,
  weights: req.body?.weights,
})), async (req, res) => {
  try {
    const { value, error } = validateEvaluationSettings(req.body);
    if (error) {
      return res.status(400).json({ success: false, message: error });
    }
    const { totalWeeks, weights } = value;
    const settings = await upsertEvaluationSettings(req.year, { totalWeeks, weights });

    return res.json({
      success: true,
      data: {
        totalWeeks: settings.totalWeeks,
        weights: settings.weights,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
