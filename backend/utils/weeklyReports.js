/**
 * Weekly reports submitted by students (ROLE_ACCESS_PLAN T8): a summary and a link
 * per week (decision of 2026-10-22). The summary lives in weekly_report_data.weekN,
 * exactly where the office's Excel import and viewer already look; the link lives
 * beside it in weekly_report_links.weekN.
 */
const { parseHttpsLink } = require('./links');

const DEFAULT_TOTAL_WEEKS = 8; // same default as the evaluation settings
const SUMMARY_MAX = 2000;

const validateWeeklyReport = ({ week, summary, link }, totalWeeks) => {
  const weekText = String(week ?? '');
  const weekNumber = Number(weekText);
  if (!/^\d+$/.test(weekText) || weekNumber < 1 || weekNumber > totalWeeks) {
    return { error: `Week must be a number from 1 to ${totalWeeks}.` };
  }
  const text = String(summary ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text || text.length > SUMMARY_MAX) {
    return { error: `Write a summary of 1 to ${SUMMARY_MAX} characters.` };
  }
  const url = parseHttpsLink(link);
  if (!url) {
    return { error: 'Add a link to the full report: an https:// link, such as a Google Drive share link.' };
  }
  return { week: weekNumber, summary: text, link: url };
};

/**
 * Number of weeks with a non-empty summary: the same rule as the Excel import
 * (routes/upload.js), written as an aggregation expression so the count is
 * recomputed in the same atomic update that saves the week.
 */
const COMPLETED_COUNT_EXPRESSION = {
  $size: {
    $filter: {
      input: { $objectToArray: { $ifNull: ['$weekly_report_data', {}] } },
      cond: {
        $gt: [{ $strLenCP: { $trim: { input: { $toString: { $ifNull: ['$$this.v', ''] } } } } }, 0],
      },
    },
  },
};

/**
 * Update pipeline that saves one week and recounts. Student text is wrapped in
 * $literal: inside a pipeline a string starting with "$" would otherwise be read
 * as a field path (a summary like "$100 stipend" would be misread).
 */
const saveWeekPipeline = ({ week, summary, link }) => [
  {
    $set: {
      weekly_report_data: { $ifNull: ['$weekly_report_data', {}] },
      weekly_report_links: { $ifNull: ['$weekly_report_links', {}] },
    },
  },
  {
    $set: {
      [`weekly_report_data.week${week}`]: { $literal: summary },
      [`weekly_report_links.week${week}`]: { $literal: link },
    },
  },
  { $set: { weekly_reports_completed: COMPLETED_COUNT_EXPRESSION } },
];

module.exports = {
  DEFAULT_TOTAL_WEEKS,
  SUMMARY_MAX,
  validateWeeklyReport,
  saveWeekPipeline,
};
