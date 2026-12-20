/**
 * The server's final score must equal what the office's Evaluation page shows
 * (frontend/src/pages/EvaluationOverview.js), quirks included, or the office's
 * table and the students' published results would disagree.
 *
 * The browser functions are copied below verbatim (only turned into plain
 * functions of their inputs) and compared against utils/finalScore.js on hundreds
 * of generated students.
 */
const { computeResults } = require('../utils/finalScore');
const { DEFAULT_SETTINGS } = require('../utils/evaluationSettings');

// ---- Reference: EvaluationOverview.js (copied 2026-10-22) ----------------------
const browserFinal = (row, weights, totalWeeks) => {
  const displayMetric = (value) => {
    if (value === null || value === undefined || value === '') return '-';
    return value;
  };
  const calcBinaryScore = (value) => {
    if (value === null || value === undefined) return '-';
    return Number(value) === 1 ? 100 : 0;
  };
  const calcWeeklyScore = (count) => {
    const safeWeeks = Number(totalWeeks) || 0;
    if (!safeWeeks) return '-';
    const safeCount = Number(count) || 0;
    const score = (safeCount / safeWeeks) * 100;
    return Number.isNaN(score) ? '-' : score.toFixed(0);
  };
  const calcVivaFromRaw = (value) => {
    if (value === null || value === undefined || value === '') return '-';
    const num = Number(value);
    if (Number.isNaN(num)) return '-';
    const score = (num / 40) * 100;
    return Number.isNaN(score) ? '-' : score.toFixed(0);
  };
  const meeting = calcBinaryScore(row.meeting_attended);
  const weekly = calcWeeklyScore(row.weekly_reports_completed);
  const final = calcBinaryScore(row.final_report_submitted);
  const external = displayMetric(row.external_marks);
  const externalViva = calcVivaFromRaw(row.external_viva_marks);
  const internalViva = calcVivaFromRaw(row.internal_viva_marks);
  const numeric = [meeting, weekly, final, external, externalViva, internalViva].every((v) => v !== '-');
  if (!numeric) return '-';
  const total = (Number(meeting) * weights.meeting
    + Number(weekly) * weights.weekly
    + Number(final) * weights.final
    + Number(external) * weights.external
    + Number(externalViva) * weights.external_viva
    + Number(internalViva) * weights.internal_viva) / 100;
  return Number.isNaN(total) ? '-' : total.toFixed(1);
};
// -------------------------------------------------------------------------------

// Small deterministic generator, so a failure is reproducible.
const rng = (seed) => () => {
  // eslint-disable-next-line no-param-reassign, no-bitwise
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const pick = (next, values) => values[Math.floor(next() * values.length)];

const WEIGHT_SETS = [
  DEFAULT_SETTINGS.weights,
  { meeting: 5, weekly: 25, final: 10, external: 30, external_viva: 15, internal_viva: 15 },
  { meeting: 33.3, weekly: 33.3, final: 33.4, external: 0, external_viva: 0, internal_viva: 0 },
];

describe('computeResults matches the office Evaluation page', () => {
  it('on 600 generated students, across weights, week counts and awkward values', () => {
    const next = rng(20261022);
    let compared = 0;
    for (let i = 0; i < 600; i += 1) {
      const row = {
        meeting_attended: pick(next, [0, 1, 1, null, undefined]),
        weekly_reports_completed: pick(next, [0, 3, 5, 7, 8, 9, null]),
        final_report_submitted: pick(next, [0, 1, 1, null]),
        external_marks: pick(next, [0, 45, 67.5, 82, 100, null, undefined]),
        external_viva_marks: pick(next, [0, 12.5, 25, 32.5, 33, 40, null, '']),
        internal_viva_marks: pick(next, [0, 20, 31, 32.5, 39, 40, null]),
      };
      const weights = pick(next, WEIGHT_SETS);
      const totalWeeks = pick(next, [6, 8, 10]);
      const browser = browserFinal(row, weights, totalWeeks);
      const server = computeResults(row, { weights, totalWeeks }).finalScore;
      expect({ row, weights, totalWeeks, server }).toEqual({
        row, weights, totalWeeks, server: browser === '-' ? null : Number(browser),
      });
      compared += 1;
    }
    expect(compared).toBe(600);
  });

  it('on 400 complete students, where the arithmetic and rounding matter', () => {
    const next = rng(42);
    for (let i = 0; i < 400; i += 1) {
      const row = {
        meeting_attended: pick(next, [0, 1]),
        weekly_reports_completed: Math.floor(next() * 11), // 0..10, sometimes beyond the year's weeks
        final_report_submitted: pick(next, [0, 1]),
        external_marks: 1 + Math.round(next() * 198) / 2, // 1..100 in steps of 0.5
        external_viva_marks: Math.round(next() * 80) / 2, // 0..40 in steps of 0.5
        internal_viva_marks: Math.round(next() * 80) / 2,
      };
      const weights = pick(next, WEIGHT_SETS);
      const totalWeeks = pick(next, [6, 8, 10]);
      const browser = browserFinal(row, weights, totalWeeks);
      expect(browser).not.toBe('-');
      expect(computeResults(row, { weights, totalWeeks }).finalScore).toBe(Number(browser));
    }
  });
});

describe('computeResults: the rules, spelled out', () => {
  const settings = { weights: DEFAULT_SETTINGS.weights, totalWeeks: 8 };
  const complete = {
    meeting_attended: 1,
    weekly_reports_completed: 7, // 87.5% → shown and used as 88
    final_report_submitted: 1,
    external_marks: 80,
    external_viva_marks: 33, // 82.5% → 83
    internal_viva_marks: 30, // 75%
  };

  it('weights the rounded component percentages, to one decimal', () => {
    // (100×10 + 88×30 + 100×10 + 80×25 + 83×12.5 + 75×12.5) / 100 = 86.15 → 86.2
    expect(computeResults(complete, settings).finalScore).toBe(86.2);
  });

  it('lists each component with its raw mark, maximum, percentage and weight', () => {
    const { components } = computeResults(complete, settings);
    expect(components.map((c) => c.key)).toEqual([
      'meeting_attended', 'weekly_reports_completed', 'final_report_submitted',
      'external_marks', 'external_viva_marks', 'internal_viva_marks',
    ]);
    expect(components[1]).toEqual({
      key: 'weekly_reports_completed', label: 'Weekly reports', mark: 7, outOf: 8, percent: 88, weight: 30,
    });
    expect(components[4]).toMatchObject({ mark: 33, outOf: 40, percent: 83, weight: 12.5 });
  });

  it('has no final score while any component is missing', () => {
    expect(computeResults({ ...complete, meeting_attended: null }, settings).finalScore).toBeNull();
    expect(computeResults({ ...complete, internal_viva_marks: null }, settings).finalScore).toBeNull();
  });

  it('counts an industry mark of 0 as zero (and null as not entered)', () => {
    const zeroResult = computeResults({ ...complete, external_marks: 0 }, settings);
    expect(zeroResult.components[3].percent).toBe(0);
    expect(zeroResult.finalScore).not.toBeNull();

    const pendingResult = computeResults({ ...complete, external_marks: null }, settings);
    expect(pendingResult.components[3].percent).toBeNull();
    expect(pendingResult.finalScore).toBeNull();
  });

  it('counts a viva of 0 as zero', () => {
    expect(computeResults({ ...complete, internal_viva_marks: 0 }, settings).finalScore).not.toBeNull();
  });
});
