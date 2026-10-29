/**
 * Who gets a reminder, and what it says (roadmap 6.3). Built from the same lists as
 * the dashboard (utils/cycleStatus.js). Pure.
 */
const REMINDER_GROUPS = ['weeklyReports', 'documents', 'marks'];

const COMPONENT_LABELS = {
  external_marks: 'industry marks',
  external_viva_marks: 'external viva',
  internal_viva_marks: 'internal viva',
};

/** One entry per person (by email), each listing everything they owe. */
const buildRecipients = (status, groups) => {
  const byEmail = new Map();
  const noEmail = new Set();
  const add = (person, identity, item) => {
    const email = String(person.email || '').trim().toLowerCase();
    if (!email) {
      noEmail.add(identity);
      return;
    }
    if (!byEmail.has(email)) byEmail.set(email, { email, name: person.name || '', items: [] });
    byEmail.get(email).items.push(item);
  };

  if (groups.includes('weeklyReports')) {
    for (const s of status.attention.overdueWeeklyReports.items) {
      add(s, s.uid, `Weekly report: week ${s.weeks.join(', ')} (overdue)`);
    }
  }
  if (groups.includes('documents')) {
    for (const s of status.attention.overdueDocuments.items) {
      for (const label of s.documents) add(s, s.uid, `${label} (overdue)`);
    }
  }
  if (groups.includes('marks')) {
    for (const g of status.attention.marksNotSubmitted.items) {
      const what = g.components.map((c) => COMPONENT_LABELS[c] || c).join(', ');
      add(g.evaluator, `${g.evaluator.name}:${g.groupId}`, `${g.name}: ${what} (not submitted)`);
    }
  }
  return { recipients: [...byEmail.values()], skippedNoEmail: noEmail.size };
};

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const reminderEmail = ({ name, items }) => {
  const portal = String(process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');
  const greeting = name ? `Hello ${name},` : 'Hello,';
  return {
    subject: 'Reminder: pending items on the SPIT Internship Portal',
    text: [
      greeting,
      '',
      'The internship office has these items still open for you:',
      ...items.map((item) => `- ${item}`),
      '',
      `Sign in to complete them: ${portal}`,
      '',
      'If you have already done this, please ignore this email.',
    ].join('\n'),
    html: `<p>${escapeHtml(greeting)}</p>
<p>The internship office has these items still open for you:</p>
<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
<p><a href="${escapeHtml(portal)}">Sign in to complete them</a></p>
<p>If you have already done this, please ignore this email.</p>`,
  };
};

module.exports = { REMINDER_GROUPS, buildRecipients, reminderEmail };
