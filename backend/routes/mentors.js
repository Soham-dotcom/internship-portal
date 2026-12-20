const express = require('express');
const { isValidObjectId } = require('../db/connection');
const {
  listExaminersWithGroupDetails,
  findExaminerById,
  examinerEmailExistsAnyKind,
  createExaminer,
  updateExaminer,
} = require('../db/repositories/groupsRepo');
const { audit } = require('../middleware/audit');

const router = express.Router();

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function buildMentorDetails(type, req) {
  const kind = type === 'internal' ? 'internal' : 'external';
  return listExaminersWithGroupDetails(req.year, kind);
}

router.get('/', async (req, res) => {
  try {
    const type = (req.query.type || 'external') === 'internal' ? 'internal' : 'external';
    const data = await buildMentorDetails(type, req);
    res.json({ success: true, data, count: data.length });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/', audit('mentors.create', (req) => ({
  type: req.body?.type, email: String(req.body?.email || '').trim().toLowerCase(),
})), async (req, res) => {
  try {
    const kind = (req.body.type || 'external') === 'internal' ? 'internal' : 'external';
    const name = String(req.body.name || '').trim();
    const email = normalizeEmail(req.body.email);
    const phone = req.body.phone !== undefined ? String(req.body.phone ?? '') : '';

    if (!name) return res.status(400).json({ success: false, message: 'Name is required' });
    if (!email) return res.status(400).json({ success: false, message: 'Email is required' });
    if (!isValidEmail(email)) return res.status(400).json({ success: false, message: 'Invalid email format' });

    if (await examinerEmailExistsAnyKind(req.year, email)) {
      return res.status(409).json({ success: false, message: 'Mentor with this email already exists' });
    }

    const mentor = await createExaminer(req.year, kind, { name, email, phone });
    return res.status(201).json({ success: true, message: 'Mentor added successfully', data: mentor });
  } catch (error) {
    if (error?.code === '23505') {
      return res.status(409).json({ success: false, message: 'Mentor with this email already exists' });
    }
    return res.status(400).json({ success: false, message: error.message });
  }
});

router.put('/:id', audit('mentors.update', (req) => ({
  mentorId: req.params.id, fields: Object.keys(req.body || {}).filter((k) => k !== 'type'),
})), async (req, res) => {
  try {
    const kind = (req.body.type || req.query.type || 'external') === 'internal' ? 'internal' : 'external';
    const mentorId = req.params.id;
    if (!isValidObjectId(mentorId)) {
      return res.status(404).json({ success: false, message: 'Mentor not found' });
    }

    const existing = await findExaminerById(req.year, kind, mentorId);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Mentor not found' });
    }

    const update = {};
    if (req.body.name !== undefined) {
      const name = String(req.body.name || '').trim();
      if (!name) return res.status(400).json({ success: false, message: 'Name is required' });
      update.name = name;
    }

    if (req.body.email !== undefined) {
      const email = normalizeEmail(req.body.email);
      if (!email) return res.status(400).json({ success: false, message: 'Email is required' });
      if (!isValidEmail(email)) return res.status(400).json({ success: false, message: 'Invalid email format' });

      if (await examinerEmailExistsAnyKind(req.year, email, mentorId)) {
        return res.status(409).json({ success: false, message: 'Mentor with this email already exists' });
      }
      update.email = email;
    }

    if (req.body.phone !== undefined) {
      update.phone = String(req.body.phone ?? '');
    }

    if (req.body.isAssigned !== undefined) {
      update.isAssigned = Boolean(req.body.isAssigned);
    }

    const updated = await updateExaminer(req.year, kind, mentorId, update);
    return res.json({ success: true, message: 'Mentor updated successfully', data: updated });
  } catch (error) {
    if (error?.code === '23505') {
      return res.status(409).json({ success: false, message: 'Mentor with this email already exists' });
    }
    return res.status(400).json({ success: false, message: error.message });
  }
});

module.exports = router;
module.exports.buildMentorDetails = buildMentorDetails;
