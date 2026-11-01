/**
 * Error alerts by email (ROLE_ACCESS_PLAN T17e, roadmap 9.7). Free: it uses the portal's own
 * mail account. Only for unexpected server errors (5xx), and only when ALERT_EMAIL is set.
 *
 * - The same error (method + route + message) is mailed at most once per 15 minutes; the next
 *   alert says how many repeats were skipped.
 * - At most maxPerDay alerts per rolling day, so a broken endpoint can't use up the daily mail
 *   quota that reminders and rosters need.
 * - No personal data: messages are redacted and ids, UIDs and emails in the path are masked.
 * - Fire-and-forget: a failing alert never affects the request.
 */
const { redact } = require('./redact');

const WINDOW_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const maskPath = (url) => String(url || '')
  .split('?')[0]
  .replace(/[^/\s]+@[^/\s]+/g, ':email')
  .replace(/\/[0-9a-f]{24}(?=\/|$)/gi, '/:id')
  .replace(/\/\d{6,}(?=\/|$)/g, '/:id');

const createErrorAlerter = ({
  to, send, now = Date.now, windowMs = WINDOW_MS, maxPerDay = 20,
}) => {
  const lastSent = new Map(); // signature → { at, skipped }
  let sentTimes = [];

  return ({ method, url, message }) => {
    if (!to) return;
    const path = maskPath(url);
    const detail = redact(String(message || 'Unknown error')).split('\n')[0].slice(0, 300);
    const signature = `${method} ${path} ${detail}`;
    const at = now();

    const previous = lastSent.get(signature);
    if (previous && at - previous.at < windowMs) {
      previous.skipped += 1;
      return;
    }
    sentTimes = sentTimes.filter((t) => at - t < DAY_MS);
    if (sentTimes.length >= maxPerDay) return;

    sentTimes.push(at);
    const skipped = previous ? previous.skipped : 0;
    lastSent.set(signature, { at, skipped: 0 });

    const repeats = skipped ? `\nIt happened ${skipped} more time${skipped === 1 ? '' : 's'} since the last alert.` : '';
    Promise.resolve()
      .then(() => send({
        to,
        subject: `[Internship portal] Server error: ${method} ${path}`,
        text: `${new Date(at).toISOString()}\n${method} ${path}\n\n${detail}${repeats}\n\n`
          + 'Full details are in the server log (Render → Logs). Repeats of this error are mailed at most every 15 minutes.',
      }))
      .catch((error) => console.error('[alert] could not send:', redact(error.message)));
  };
};

// The app's alerter: sends through the system mail account to ALERT_EMAIL.
let appAlerter = null;
const alertServerError = (details) => {
  if (!appAlerter) {
    // Required lazily so tests that never hit a 5xx don't load the mailer.
    const { sendSystemMail } = require('./mailer'); // eslint-disable-line global-require
    appAlerter = createErrorAlerter({
      to: process.env.ALERT_EMAIL,
      send: sendSystemMail,
      maxPerDay: Number(process.env.ALERT_DAILY_LIMIT) || 20,
    });
  }
  appAlerter(details);
};

module.exports = { createErrorAlerter, alertServerError, maskPath };
