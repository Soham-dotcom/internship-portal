/**
 * A student's progress through the internship cycle (roadmap 8.3), worked out from
 * data that already exists. Pure: the route gathers the inputs.
 *
 * Statuses: done · in_progress (started, or waiting for the office) · todo ·
 * attention (the office sent something back; the student must act).
 * Due dates come with deadlines (roadmap 6.2); until then dueAt is null.
 */
const { presentDocuments } = require('./documents');

const DATE_FIELDS = ['startDate', 'endDate'];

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

const weeklyStep = (student, totalWeeks) => {
  const count = Number(student.weekly_reports_completed) || 0;
  const base = { count, of: totalWeeks };
  if (count >= totalWeeks) return { ...base, status: 'done', detail: `All ${totalWeeks} weekly reports submitted.` };
  if (count > 0) return { ...base, status: 'in_progress', detail: `${count} of ${totalWeeks} weekly reports submitted.` };
  return { ...base, status: 'todo', detail: `No weekly reports yet (0 of ${totalWeeks}).` };
};

const documentsStep = (student) => {
  const documents = presentDocuments(student);
  const accepted = documents.filter((doc) => doc.status === 'verified' || doc.status === 'imported');
  const rejected = documents.filter((doc) => doc.status === 'rejected');
  const base = { count: accepted.length, of: documents.length };
  if (rejected.length) {
    return {
      ...base, status: 'attention', detail: `Sent back by the office: ${rejected.map((doc) => doc.label).join(', ')}. Fix and submit again.`,
    };
  }
  if (accepted.length === documents.length) return { ...base, status: 'done', detail: 'All documents accepted.' };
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
 */
const buildProgress = ({ student, group, request, totalWeeks, published }) => {
  const steps = [
    { key: 'record', label: 'Internship record', status: 'done', detail: 'Your internship record is on file.' },
    { key: 'group', label: 'Evaluation group', ...groupStep(group) },
    { key: 'dates', label: 'Internship dates', ...datesStep(student, request) },
    { key: 'weeklyReports', label: 'Weekly reports', ...weeklyStep(student, totalWeeks) },
    { key: 'documents', label: 'Documents', ...documentsStep(student) },
    { key: 'results', label: 'Results', ...resultsStep(published) },
  ].map((step) => ({ ...step, dueAt: null }));

  return {
    steps,
    summary: { done: steps.filter((step) => step.status === 'done').length, total: steps.length },
  };
};

module.exports = { buildProgress };
