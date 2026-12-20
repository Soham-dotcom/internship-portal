const express = require('express');
const { loadGroupsHydrated, markGroupMailSent } = require('../db/repositories/groupsRepo');
const { getMailDraft, findSenderEmailById } = require('../db/repositories/settingsRepo');
const { decryptString } = require('../utils/crypto');
const { audit } = require('../middleware/audit');
const { redact } = require('../utils/redact');
const { createTransporter } = require('../utils/mailer');
const { buildGroupExcelBuffer } = require('../utils/groupRoster');

const router = express.Router();

function normalizeMailError(error) {
  if (!error) return error;
  if (error.code === 'EAUTH') {
    const e = new Error(
      'SMTP authentication failed. If you are using Gmail, you must use a Gmail App Password (not your normal password).',
    );
    e.statusCode = 400;
    e.original = { code: error.code, response: error.response };
    return e;
  }
  return error;
}

async function getGlobalDraft(year) {
  const draft = await getMailDraft(year, 'global');
  if (draft) return { subject: draft.subject, body: draft.body, evaluationLink: draft.evaluationLink || '' };
  return {
    subject: 'Student Group Details',
    body: 'Dear Mentor,\n\nPlease find attached the list of students assigned to your group.\n\nRegards,\nAdministrator',
    evaluationLink: '',
  };
}

function applyPlaceholders(text, ctx) {
  const safe = String(text ?? '');
  return safe
    .replace(/\{\{\s*mentorName\s*\}\}/gi, ctx.mentorName || '')
    .replace(/\{\{\s*mentorEmail\s*\}\}/gi, ctx.mentorEmail || '')
    .replace(/\{\{\s*groupName\s*\}\}/gi, ctx.groupName || '');
}

async function resolveSenderAuth(senderEmailId) {
  if (!senderEmailId) return null;
  const sender = await findSenderEmailById(senderEmailId);
  if (!sender) {
    const error = new Error('Sender email not found');
    error.statusCode = 404;
    throw error;
  }
  const decryptedPassword = decryptString(sender.passwordEncrypted);
  return {
    email: sender.email,
    user: sender.email,
    pass: decryptedPassword,
  };
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

async function sendGroupMail(year, { groupId, recipientType, senderEmailId, evaluationLink: overrideEvaluationLink }) {
  const groups = await loadGroupsHydrated(year, {
    groupId,
    populateStudents: true,
    populateMentors: true,
  });
  const group = groups[0];
  if (!group) {
    const error = new Error('Group not found');
    error.statusCode = 404;
    throw error;
  }

  const type = recipientType === 'internal' || recipientType === 'external' ? recipientType : null;
  const fallbackType = group.externalMentor ? 'external' : 'internal';
  const effectiveType = type || fallbackType;

  const mentor = effectiveType === 'external' ? group.externalMentor : group.internalMentor;
  const recipientEmail = mentor?.email;
  const recipientName = mentor?.name || 'Mentor';

  if (!recipientEmail) {
    const error = new Error(`Selected ${effectiveType} mentor email is missing for this group`);
    error.statusCode = 400;
    throw error;
  }

  if (!group.students || group.students.length === 0) {
    const error = new Error('This group has no students to send');
    error.statusCode = 400;
    throw error;
  }

  const excelBuffer = buildGroupExcelBuffer(group);
  const senderAuth = await resolveSenderAuth(senderEmailId);
  const transporter = createTransporter(senderAuth || undefined);
  const draft = await getGlobalDraft(year);

  const ctx = {
    mentorName: recipientName,
    mentorEmail: recipientEmail,
    groupName: group.name,
  };

  const subject = applyPlaceholders(draft.subject, ctx);
  const bodyPlain = applyPlaceholders(draft.body, ctx);
  const evaluationLink = overrideEvaluationLink || draft.evaluationLink || '';
  const bodyEscaped = escapeHtml(bodyPlain).replace(/\n/g, '<br>');

  let htmlBody = bodyEscaped;
  let textBody = bodyPlain;
  if (evaluationLink) {
    const safeLink = escapeHtml(evaluationLink);
    htmlBody = `${bodyEscaped}<br><br>Evaluation Sheet: <a href="${safeLink}" target="_blank" rel="noopener noreferrer">Click here to open the evaluation sheet</a>`;
    textBody = `${bodyPlain}\n\nEvaluation Sheet: ${evaluationLink}`;
  }

  const fromEmail = senderAuth?.email || process.env.MAIL_FROM || process.env.SMTP_USER;
  const fileName = `${(group.name || 'Group').replace(/\s+/g, '_')}_students.xlsx`;

  await transporter.sendMail({
    from: fromEmail,
    to: recipientEmail,
    subject,
    text: textBody,
    html: htmlBody,
    attachments: [
      {
        filename: fileName,
        content: excelBuffer,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      },
    ],
  });

  const mailSentAt = await markGroupMailSent(year, group._id);

  return {
    recipientName,
    recipientEmail,
    group: { ...group, mailSent: true, mailSentAt },
    effectiveType,
  };
}

router.post('/', audit('mail.send-group', (req) => ({
  groupId: req.body?.groupId,
  recipientType: req.body?.recipientType,
})), async (req, res) => {
  try {
    const { groupId, recipientType, senderEmailId, evaluationLink } = req.body || {};
    if (!groupId) {
      return res.status(400).json({ success: false, message: 'groupId is required' });
    }
    const result = await sendGroupMail(req.year, { groupId, recipientType, senderEmailId, evaluationLink });
    return res.json({
      success: true,
      message: `Mail sent to ${result.recipientName} <${result.recipientEmail}>`,
      data: {
        groupId: result.group._id,
        mailSent: true,
        mailSentAt: result.group.mailSentAt,
        recipientType: result.effectiveType,
      },
    });
  } catch (error) {
    const normalized = normalizeMailError(error);
    console.error('[send-mail] failed:', normalized.code || '', redact(normalized.message));
    const status = normalized.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: normalized.message || 'Error sending mail',
      data: normalized.data,
    });
  }
});

router.post('/:groupId', audit('mail.send-group', (req) => ({
  groupId: req.params.groupId, recipientType: req.body?.recipientType,
})), async (req, res) => {
  try {
    const { groupId } = req.params;
    const { recipientType, senderEmailId, evaluationLink } = req.body || {};
    const result = await sendGroupMail(req.year, { groupId, recipientType, senderEmailId, evaluationLink });
    return res.json({
      success: true,
      message: `Mail sent to ${result.recipientName} <${result.recipientEmail}>`,
      data: {
        groupId: result.group._id,
        mailSent: true,
        mailSentAt: result.group.mailSentAt,
        recipientType: result.effectiveType,
      },
    });
  } catch (error) {
    const normalized = normalizeMailError(error);
    console.error('[send-mail] failed:', normalized.code || '', redact(normalized.message));
    const status = normalized.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: normalized.message || 'Error sending mail',
      data: normalized.data,
    });
  }
});

module.exports = router;
