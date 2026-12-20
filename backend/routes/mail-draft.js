const express = require('express');
const { getMailDraft, upsertMailDraft } = require('../db/repositories/settingsRepo');
const { audit } = require('../middleware/audit');
const { redact } = require('../utils/redact');

const router = express.Router();

const DEFAULT_SUBJECT = 'Student Group Details';
const DEFAULT_BODY = 'Dear Mentor,\n\nPlease find attached the list of students assigned to your group.\n\nRegards,\nAdministrator';
const DEFAULT_EVALUATION_LINK = '';

router.get('/', async (req, res) => {
  try {
    const draft = await getMailDraft(req.year, 'global');
    if (!draft) {
      return res.json({
        success: true,
        data: { subject: DEFAULT_SUBJECT, body: DEFAULT_BODY, evaluationLink: DEFAULT_EVALUATION_LINK },
        isDefault: true,
      });
    }

    return res.json({
      success: true,
      data: {
        subject: draft.subject,
        body: draft.body,
        evaluationLink: draft.evaluationLink || DEFAULT_EVALUATION_LINK,
        updatedAt: draft.updatedAt,
      },
      isDefault: false,
    });
  } catch (error) {
    console.error('[mail-draft] load failed:', redact(error.message));
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/', audit('mail-draft.update', (req) => ({ subject: String(req.body?.subject || '').slice(0, 120) })), async (req, res) => {
  try {
    const { subject, body, evaluationLink } = req.body || {};

    if (!subject || !String(subject).trim()) {
      return res.status(400).json({ success: false, message: 'Subject is required' });
    }
    if (!body || !String(body).trim()) {
      return res.status(400).json({ success: false, message: 'Body is required' });
    }

    let validatedLink = '';
    if (evaluationLink && String(evaluationLink).trim()) {
      try {
        const u = new URL(String(evaluationLink).trim());
        validatedLink = u.toString();
      } catch {
        return res.status(400).json({ success: false, message: 'evaluationLink must be a valid URL' });
      }
    }

    const draft = await upsertMailDraft(req.year, {
      key: 'global',
      subject: String(subject).trim(),
      body: String(body),
      evaluationLink: validatedLink,
    });

    return res.json({
      success: true,
      message: 'Mail draft saved',
      data: {
        subject: draft.subject,
        body: draft.body,
        evaluationLink: draft.evaluationLink || '',
        updatedAt: draft.updatedAt,
      },
    });
  } catch (error) {
    console.error('[mail-draft] save failed:', redact(error.message));
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
