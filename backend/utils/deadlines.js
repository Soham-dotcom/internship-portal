/**
 * Deadlines the office sets for a year (roadmap 6.2): one due date per weekly
 * report (week1…week52), per checklist document, and for evaluators' marks.
 * Stored on YearSettings.deadlines as { key: Date }.
 */
const { DOCUMENT_KEYS } = require('./documents');
const { parseIsoDate } = require('./changeRequests');

const WEEK_KEY = /^week([1-9]|[1-4]\d|5[0-2])$/;
const OTHER_KEYS = new Set([...DOCUMENT_KEYS, 'marks']);

const isDeadlineKey = (key) => WEEK_KEY.test(key) || OTHER_KEYS.has(key);

/**
 * { key: 'YYYY-MM-DD' | null } → { set: { key: Date }, unset: [key] } or { error }.
 * null removes a deadline. One bad entry rejects the whole change.
 */
const validateDeadlines = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'Send { "deadlines": { "week1": "2026-01-12", "finalReport": null, … } }.' };
  }
  const set = {};
  const unset = [];
  const keys = Object.keys(input);
  if (!keys.length) return { error: 'No deadlines sent.' };
  for (const key of keys) {
    if (!isDeadlineKey(key)) return { error: `Unknown deadline "${key.slice(0, 40)}".` };
    if (input[key] === null) {
      unset.push(key);
      continue;
    }
    const date = parseIsoDate(input[key]);
    if (!date) return { error: `${key} must be a real date in the form YYYY-MM-DD, or null to remove it.` };
    set[key] = date;
  }
  return { set, unset };
};

const isoDay = (date) => new Date(date).toISOString().slice(0, 10);

module.exports = { isDeadlineKey, validateDeadlines, isoDay };
