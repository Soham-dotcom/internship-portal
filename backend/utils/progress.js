/**
 * A student's progress through the internship cycle (roadmap 8.3), worked out from
 * data that already exists. Pure: the route gathers the inputs.
 *
 * Statuses: done · in_progress (started, or waiting for the office) · todo ·
 * attention (the office sent something back, or a deadline has passed).
 * dueAt is the earliest deadline among what is still open (roadmap 6.2).
 */
const { presentDocuments } = require('./documents');
const { isoDay } = require('./deadlines');

const DATE_FIELDS = ['startDate', 'endDate'];

/** Earliest of the given dated items, and whether it has passed. */
const earliest = (items, now) => {
  const dated = items.filter((item) => item.due).sort((a, b) => new Date(a.due) - new Date(b.due));
  if (!dated.length) return null;
  return { ...dated[0], due: new Date(dated[0].due), overdue: new Date(dated[0].due) < now };
};

const groupStep = (group) => {
  if (!group) return { status: 'todo', detail: 'You have not been placed in an evaluation group yet.' };
  const both = Boolean(group.externalMentor && group.internalMentor);
  return both
    ? { status: 'done', detail: `${group.name}, with both examiners assigned.` }
    : { status: 'in_progress', detail: `${group.name}. Examiners are still being assigned.` };
};

const datesStep = (student, request) => {
  if (student.startDate && student.endDate) return { status: 'done', detail: 'Your internship dates are on file.' };
  const asksForDates = request && DATE_FIELDS.some((field) => request.fields?.[field]);
  if (asksForDates && request.status === 'pending') {
    return { status: 'in_progress', detail: 'You sent your dates; waiting for the office to approve them.' };
  }
  if (asksForDates && request.status === 'rejected') {
    return { status: 'attention', detail: `The office sent your dates back: ${request.note}` };
  }
  return { status: 'todo', detail: 'Add your internship start and end dates.' };
};

const weeklyStep = (student, totalWeeks, deadlines, now) => {
  const count = Number(student.weekly_reports_completed) || 0;
  const summaries = student.weekly_report_data || {};
  const missing = Array.from({ length: totalWeeks }, (_, i) => i + 1)
    .filter((week) => !String(summaries[`week${week}`] ?? '').trim());
  const next = earliest(missing.map((week) => ({ week, due: deadlines[`week${week}`] })), now);
  const base = { count, of: totalWeeks, dueAt: next ? next.due : null };

  if (!missing.length || count >= totalWeeks) {
    return { ...base, dueAt: null, status: 'done', detail: `All ${totalWeeks} weekly reports submitted.` };
  }
  if (next?.overdue) {
    return { ...base, status: 'attention', detail: `Week ${next.week} was due on ${isoDay(next.due)}. ${count} of ${totalWeeks} submitted.` };
  }
  if (count > 0) return { ...base, status: 'in_progress', detail: `${count} of ${totalWeeks} weekly reports submitted.` };
  return { ...base, status: 'todo', detail: `No weekly reports yet (0 of ${totalWeeks}).` };
};

const documentsStep = (student, deadlines, now) => {
  const documents = presentDocuments(student);
  const accepted = documents.filter((doc) => doc.status === 'verified' || doc.status === 'imported');
  const rejected = documents.filter((doc) => doc.status === 'rejected');
  // Still the student's job: missing or sent back (a submitted one waits on the office).
  const open = documents.filter((doc) => doc.status === 'missing' || doc.status === 'rejected');
  const next = earliest(open.map((doc) => ({ label: doc.label, due: deadlines[doc.key] })), now);
  const base = { count: accepted.length, of: documents.length, dueAt: next ? next.due : null };

  if (rejected.length) {
    return {
      ...base, status: 'attention', detail: `Sent back by the office: ${rejected.map((doc) => doc.label).join(', ')}. Fix and submit again.`,
    };
  }
  if (next?.overdue) return { ...base, status: 'attention', detail: `${next.label} was due on ${isoDay(next.due)}.` };
  if (accepted.length === documents.length) return { ...base, dueAt: null, status: 'done', detail: 'All documents accepted.' };
  if (documents.some((doc) => doc.status !== 'missing')) {
    return { ...base, status: 'in_progress', detail: `${accepted.length} of ${documents.length} documents accepted.` };
  }
  return { ...base, status: 'todo', detail: 'Submit your documents.' };
};

const resultsStep = (published) => (published
  ? { status: 'done', detail: 'Your results are published.' }
  : { status: 'todo', detail: 'Results have not been published yet.' });

/**
 * @param {object} input
 * @param {object} input.student     the student's Internship record
 * @param {object|null} input.group  their group (name, externalMentor, internalMentor)
 * @param {object|null} input.request their latest change request
 * @param {number} input.totalWeeks
 * @param {boolean} input.published  whether results are published
 * @param {object} [input.deadlines] YearSettings.deadlines
 * @param {Date} [input.now]
 */
const buildProgress = ({
  student, group, request, totalWeeks, published, deadlines = {}, now = new Date(),
}) => {
  const steps = [
    { key: 'record', label: 'Internship record', status: 'done', detail: 'Your internship record is on file.' },
    { key: 'group', label: 'Evaluation group', ...groupStep(group) },
    { key: 'dates', label: 'Internship dates', ...datesStep(student, request) },
    { key: 'weeklyReports', label: 'Weekly reports', ...weeklyStep(student, totalWeeks, deadlines, now) },
    { key: 'documents', label: 'Documents', ...documentsStep(student, deadlines, now) },
    { key: 'results', label: 'Results', ...resultsStep(published) },
  ].map((step) => ({ ...step, dueAt: step.dueAt ?? null }));

  return {
    steps,
    summary: { done: steps.filter((step) => step.status === 'done').length, total: steps.length },
  };
};

module.exports = { buildProgress };
