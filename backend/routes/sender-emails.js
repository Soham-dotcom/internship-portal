const express = require('express');
const {
  listSenderEmails,
  senderEmailExists,
  createSenderEmail,
} = require('../db/repositories/settingsRepo');
const { encryptString } = require('../utils/crypto');
const { requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');

const router = express.Router();

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim().toLowerCase());
}

router.get('/', async (req, res) => {
  try {
    const senders = await listSenderEmails();
    return res.json({
      success: true,
      data: senders,
      count: senders.length,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/', requireRole('admin'), audit('sender-emails.create', (req) => ({
  email: String(req.body?.email || '').trim().toLowerCase(),
})), async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (!email || !isValidEmail(email)) {
      return res.status(400).json({ success: false, message: 'Valid email is required' });
    }
    if (!password || String(password).length < 4) {
      return res.status(400).json({ success: false, message: 'Password is required' });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    if (await senderEmailExists(normalizedEmail)) {
      return res.status(409).json({ success: false, message: 'Sender email already exists' });
    }

    const encrypted = encryptString(password);
    const sender = await createSenderEmail({
      email: normalizedEmail,
      passwordEncrypted: encrypted,
    });

    return res.json({
      success: true,
      message: 'Sender email saved',
      data: {
        _id: sender._id,
        email: sender.email,
        createdAt: sender.createdAt,
        updatedAt: sender.updatedAt,
      },
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({ success: false, message: error.message });
  }
});

module.exports = router;
