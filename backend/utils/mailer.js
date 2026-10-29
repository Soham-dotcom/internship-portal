/**
 * SMTP transport, shared by group mails (routes/send-mail.js) and the portal's own
 * system mails such as password-reset links.
 */
const nodemailer = require('nodemailer');

function createTransporter({ user, pass } = {}) {
  const {
    SMTP_SERVICE,
    SMTP_HOST,
    SMTP_PORT,
    SMTP_SECURE,
    SMTP_USER,
    SMTP_PASS,
    SMTP_CONNECTION_TIMEOUT_MS,
  } = process.env;

  const authUser = user || SMTP_USER;
  const authPass = pass || SMTP_PASS;

  if (!authUser || !authPass) {
    const error = new Error('SMTP_USER/SMTP_PASS not configured');
    error.statusCode = 500;
    throw error;
  }

  if (SMTP_SERVICE) {
    return nodemailer.createTransport({
      service: SMTP_SERVICE,
      auth: {
        user: authUser,
        pass: authPass,
      },
      connectionTimeout: Number(SMTP_CONNECTION_TIMEOUT_MS) || 20000,
      greetingTimeout: Number(SMTP_CONNECTION_TIMEOUT_MS) || 20000,
      socketTimeout: Number(SMTP_CONNECTION_TIMEOUT_MS) || 20000,
    });
  }

  // If caller provided credentials (e.g., Gmail App Password stored in DB) and no SMTP
  // settings are configured, default to Gmail for a working out-of-the-box setup.
  if (user && pass && !SMTP_HOST && !SMTP_PORT) {
    return nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: authUser,
        pass: authPass,
      },
      connectionTimeout: Number(SMTP_CONNECTION_TIMEOUT_MS) || 20000,
      greetingTimeout: Number(SMTP_CONNECTION_TIMEOUT_MS) || 20000,
      socketTimeout: Number(SMTP_CONNECTION_TIMEOUT_MS) || 20000,
    });
  }

  if (!SMTP_HOST || !SMTP_PORT) {
    const error = new Error('SMTP_HOST/SMTP_PORT not configured (or set SMTP_SERVICE)');
    error.statusCode = 500;
    throw error;
  }

  const port = Number(SMTP_PORT);
  const secure = String(SMTP_SECURE).toLowerCase() === 'true';

  return nodemailer.createTransport({
    host: SMTP_HOST,
    port,
    secure,
    auth: {
      user: authUser,
      pass: authPass,
    },
    connectionTimeout: Number(SMTP_CONNECTION_TIMEOUT_MS) || 20000,
    greetingTimeout: Number(SMTP_CONNECTION_TIMEOUT_MS) || 20000,
    socketTimeout: Number(SMTP_CONNECTION_TIMEOUT_MS) || 20000,
  });
}

/**
 * Sends a mail from the portal itself, using the SMTP_* settings and MAIL_FROM
 * (not a stored sender account). Used for password-reset links.
 */
const sendSystemMail = async ({ to, subject, text, html }) => {
  const transporter = createTransporter();
  const from = process.env.MAIL_FROM || process.env.SMTP_USER;
  return transporter.sendMail({ from, to, subject, text, html });
};

/**
 * For many system mails in a row (reminders): one SMTP connection for the batch
 * instead of one per message.
 */
const createSystemSender = () => {
  const transporter = createTransporter();
  const from = process.env.MAIL_FROM || process.env.SMTP_USER;
  return ({ to, subject, text, html }) => transporter.sendMail({ from, to, subject, text, html });
};

module.exports = { createTransporter, sendSystemMail, createSystemSender };
