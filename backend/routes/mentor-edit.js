const express = require('express');
const router = express.Router();
const { isValidObjectId } = require('../db/connection');
const {
  listInternships,
  updateInternshipWithChanges,
  updateExtraField,
} = require('../db/repositories/internshipsRepo');
const { audit } = require('../middleware/audit');
const { pickAllowed, UPDATE_FIELDS } = require('../utils/allowedFields');

router.get('/internships', async (req, res) => {
  try {
    const internships = await listInternships(req.year, { mentor: req.query.mentorName });
    res.json({ success: true, data: internships, count: internships.length });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.put('/:id', audit('internships.update', (req, res) => res.locals.auditDetails || {
  internshipId: req.params.id,
}), async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid student id' });
    }
    const result = await updateInternshipWithChanges(req.year, req.params.id, pickAllowed(req.body, UPDATE_FIELDS));
    if (!result) {
      return res.status(404).json({ success: false, message: 'Internship not found' });
    }
    res.locals.auditDetails = { internshipId: req.params.id, uid: result.uid, changes: result.changes };
    return res.json({ success: true, data: result.doc });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
});

router.put('/:id/performance', audit('internships.performance-update', (req) => ({ internshipId: req.params.id })), async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid student id' });
    }
    const { performanceMetrics } = req.body || {};
    const internship = await updateExtraField(req.year, req.params.id, (prev) => ({
      ...prev,
      performanceMetrics,
    }));
    if (!internship) {
      return res.status(404).json({ success: false, message: 'Internship not found' });
    }
    return res.json({ success: true, data: internship });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
});

router.post('/:id/attendance', audit('internships.attendance-add', (req) => ({
  internshipId: req.params.id, date: req.body?.date, status: req.body?.status,
})), async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid student id' });
    }
    const { date, status } = req.body || {};
    const internship = await updateExtraField(req.year, req.params.id, (prev) => ({
      ...prev,
      attendance: [...(prev.attendance || []), { date: new Date(date).toISOString(), status }],
    }));
    if (!internship) {
      return res.status(404).json({ success: false, message: 'Internship not found' });
    }
    return res.json({ success: true, data: internship });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
});

module.exports = router;
