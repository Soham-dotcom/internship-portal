/**
 * The weighted final score, computed on the server (ROLE_ACCESS_PLAN R8 / T9).
 *
 * It reproduces the office's Evaluation page (frontend EvaluationOverview.js)
 * exactly, quirks included, because the office's table and the results students
 * see must never disagree. The equivalence is tested on hundreds of generated
 * students (__tests__/finalScore.test.js). The quirks, kept on purpose:
 *  - Weekly-report and viva percentages are rounded to whole numbers *before*
 *    weighting, as the page shows and uses them.
 *  - Industry evaluator marks of 0 count as "not entered" (the database can't yet
 *    tell "not uploaded" from "scored zero": known issue #5), while a viva of 0 is 0.
 * Any missing component means no final score yet.
 */
const { DEFAULT_SETTINGS, WEIGHT_KEYS } = require('./evaluationSettings');

const VIVA_MAX = 40;
const EXTERNAL_MAX = 100;

const isMissing = (value) => value === null || value === undefined;

// Number.prototype.toFixed rounds ties up and is identical in every browser and in
// Node (it's defined exactly by the ECMAScript spec), which is why it's reused here.
const wholePercent = (score) => (Number.isNaN(score) ? null : Number(score.toFixed(0)));

const binaryPercent = (value) => (isMissing(value) ? null : (Number(value) === 1 ? 100 : 0));

const weeklyPercent = (count, totalWeeks) => {
  const weeks = Number(totalWeeks) || 0;
  if (!weeks) return null;
  return wholePercent(((Number(count) || 0) / weeks) * 100);
};

const externalPercent = (value) => {
  if (isMissing(value) || value === 0) return null; // 0 = not entered (see above)
  const num = Number(value);
  return Number.isNaN(num) ? null : num;
};

const vivaPercent = (value) => {
  if (isMissing(value) || value === '') return null;
  const num = Number(value);
  return Number.isNaN(num) ? null : wholePercent((num / VIVA_MAX) * 100);
};

/**
 * @param {object} student  an Internship record (only the six marks fields are read)
 * @param {{ weights?: object, totalWeeks?: number }} settings  the year's evaluation settings
 * @returns {{ components: Array, finalScore: number|null }}
 */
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
  ].map((component) => ({ ...component, mark: isMissing(component.mark) ? null : component.mark }));

  const complete = components.every((component) => component.percent !== null);
  const total = complete
    ? components.reduce((sum, component) => sum + component.percent * component.weight, 0) / 100
    : NaN;
  const finalScore = complete && !Number.isNaN(total) ? Number(total.toFixed(1)) : null;

  return { components, finalScore };
};

module.exports = { computeResults, WEIGHT_KEYS };
