/**
 * The weighted final score, computed on the server.
 *
 * Upgraded in PostgreSQL migration:
 *  - Unentered marks are stored as SQL `NULL` (returned as `null`), which means
 *    "not entered yet" across all components.
 *  - A stored `0` is a genuine score of `0` (`0%`) across ALL components, including
 *    `external_marks` (historical unsubmitted Mongo `0`s are converted to `NULL` on import).
 *  - Weekly-report and viva percentages round to whole numbers before weighting.
 */
const { DEFAULT_SETTINGS, WEIGHT_KEYS } = require('./evaluationSettings');

const VIVA_MAX = 40;
const EXTERNAL_MAX = 100;

const isMissing = (value) => value === null || value === undefined || value === '';

const wholePercent = (score) => (Number.isNaN(score) ? null : Number(score.toFixed(0)));

const binaryPercent = (value) => (isMissing(value) ? null : (Number(value) === 1 ? 100 : 0));

const weeklyPercent = (count, totalWeeks) => {
  const weeks = Number(totalWeeks) || 0;
  if (!weeks) return null;
  return wholePercent(((Number(count) || 0) / weeks) * 100);
};

const externalPercent = (value) => {
  if (isMissing(value)) return null;
  const num = Number(value);
  return Number.isNaN(num) ? null : num;
};

const vivaPercent = (value) => {
  if (isMissing(value)) return null;
  const num = Number(value);
  return Number.isNaN(num) ? null : wholePercent((num / VIVA_MAX) * 100);
};

const computeResults = (student, settings = {}) => {
  const weights = { ...DEFAULT_SETTINGS.weights, ...(settings.weights || {}) };
  const totalWeeks = settings.totalWeeks ?? DEFAULT_SETTINGS.totalWeeks;

  const components = [
    {
      key: 'meeting_attended', label: 'Meeting attendance', mark: student.meeting_attended, outOf: 1,
      percent: binaryPercent(student.meeting_attended), weight: weights.meeting,
    },
    {
      key: 'weekly_reports_completed', label: 'Weekly reports', mark: student.weekly_reports_completed, outOf: totalWeeks,
      percent: weeklyPercent(student.weekly_reports_completed, totalWeeks), weight: weights.weekly,
    },
    {
      key: 'final_report_submitted', label: 'Final report', mark: student.final_report_submitted, outOf: 1,
      percent: binaryPercent(student.final_report_submitted), weight: weights.final,
    },
    {
      key: 'external_marks', label: 'Industry evaluator marks', mark: student.external_marks, outOf: EXTERNAL_MAX,
      percent: externalPercent(student.external_marks), weight: weights.external,
    },
    {
      key: 'external_viva_marks', label: 'External viva', mark: student.external_viva_marks, outOf: VIVA_MAX,
      percent: vivaPercent(student.external_viva_marks), weight: weights.external_viva,
    },
    {
      key: 'internal_viva_marks', label: 'Internal viva', mark: student.internal_viva_marks, outOf: VIVA_MAX,
      percent: vivaPercent(student.internal_viva_marks), weight: weights.internal_viva,
    },
  ].map((component) => ({ ...component, mark: isMissing(component.mark) ? null : Number(component.mark) }));

  const complete = components.every((component) => component.percent !== null);
  const total = complete
    ? components.reduce((sum, component) => sum + component.percent * component.weight, 0) / 100
    : NaN;
  const finalScore = complete && !Number.isNaN(total) ? Number(total.toFixed(1)) : null;

  return { components, finalScore };
};

module.exports = { computeResults, WEIGHT_KEYS };
