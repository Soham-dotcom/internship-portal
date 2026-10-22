/**
 * Official result sheet (roadmap 7.3 / ROLE_ACCESS_PLAN T9b): the office's view and
 * Excel export of final scores calculated by the server (utils/finalScore.js), the
 * same numbers students see once results are published. Office roles only.
 * Contract: docs/API_ROLES.md section 5.
 */
const express = require('express');
const xlsx = require('xlsx');
const { getYearDb } = require('../db/connection');
const { getInternshipModel } = require('../models/Internship');
const { getGroupModel } = require('../models/Group');
const { getEvaluationSettingsModel } = require('../models/EvaluationSettings');
const { getYearSettings } = require('../middleware/locks');
const { audit } = require('../middleware/audit');
const { computeResults } = require('../utils/finalScore');

const router = express.Router();

const MARKS_FIELDS = 'uid name branch meeting_attended weekly_reports_completed final_report_submitted '
  + 'external_marks external_viva_marks internal_viva_marks';

const COLUMNS = [
  ['meeting_attended', 'Meeting %'],
  ['weekly_reports_completed', 'Weekly reports %'],
  ['final_report_submitted', 'Final report %'],
  ['external_marks', 'Industry marks'],
  ['external_viva_marks', 'External viva %'],
  ['internal_viva_marks', 'Internal viva %'],
];

/** The allowed branch names, straight from the Internship schema (one source of truth). */
const branchesOf = (Internship) => Internship.schema.path('branch').enumValues.filter(Boolean);

/** Reads ?branch=, returning { branch } (undefined = all) or { error }. */
const readBranch = (req, Internship) => {
  const raw = String(req.query.branch ?? '').trim();
  if (!raw) return { branch: undefined };
  return branchesOf(Internship).includes(raw) ? { branch: raw } : { error: `Unknown branch "${raw.slice(0, 40)}".` };
};

const buildResultRows = async (year, branch) => {
  const db = getYearDb(year);
  const Internship = getInternshipModel(db);
  const [students, groups, evaluation, settings] = await Promise.all([
    Internship.find(branch ? { branch } : {}).select(MARKS_FIELDS).lean(),
    getGroupModel(db).find({}).select('name students').lean(),
    getEvaluationSettingsModel(db).findOne({ key: 'default' }).select('weights totalWeeks').lean(),
    getYearSettings(year),
  ]);

  // The group's member list is the source of truth for membership.
  const groupOf = new Map();
  for (const group of groups) {
    for (const id of group.students || []) groupOf.set(String(id), group.name);
  }

  const rows = students.map((student) => {
    const { components, finalScore } = computeResults(student, evaluation || {});
    return {
      uid: student.uid,
      name: student.name || '',
      branch: student.branch || '',
      group: groupOf.get(String(student._id)) || '',
      percents: Object.fromEntries(components.map((c) => [c.key, c.percent])),
      finalScore,
    };
  }).sort((a, b) => a.branch.localeCompare(b.branch) || a.name.localeCompare(b.name));

  return { rows, published: Boolean(settings.resultsPublishedAt), evaluation };
};

// GET /api/results?branch=COMPS — the sheet as JSON, for the office pages.
router.get('/', async (req, res, next) => {
  try {
    const { branch, error } = readBranch(req, getInternshipModel(getYearDb(req.year)));
    if (error) return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: error });
    const { rows, published, evaluation } = await buildResultRows(req.year, branch);
    return res.json({
      success: true,
      data: {
        published,
        totalWeeks: evaluation?.totalWeeks ?? null,
        weights: evaluation?.weights ?? null,
        rows,
      },
    });
  } catch (err) {
    return next(err);
  }
});

const sheetRows = (rows) => rows.map((row, index) => ({
  'Sr No': index + 1,
  UID: row.uid,
  Name: row.name,
  Branch: row.branch,
  Group: row.group,
  ...Object.fromEntries(COLUMNS.map(([key, title]) => [title, row.percents[key] ?? ''])),
  'Final score': row.finalScore ?? 'Pending',
}));

/**
 * GET /api/results/export?branch=COMPS — Excel for the exam cell: one sheet per branch
 * plus "All", or a single branch. Marked "draft" in the file name until published.
 * (Typed string cells in .xlsx are never run as formulas, unlike CSV.)
 */
router.get('/export', audit('results.export', (req, res) => ({
  branch: String(req.query.branch || 'all').slice(0, 40),
  rows: res.locals.exportRows ?? 0,
})), async (req, res, next) => {
  try {
    const { branch, error } = readBranch(req, getInternshipModel(getYearDb(req.year)));
    if (error) return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: error });
    const { rows, published } = await buildResultRows(req.year, branch);

    const wb = xlsx.utils.book_new();
    if (branch) {
      xlsx.utils.book_append_sheet(wb, xlsx.utils.json_to_sheet(sheetRows(rows)), branch);
    } else {
      xlsx.utils.book_append_sheet(wb, xlsx.utils.json_to_sheet(sheetRows(rows)), 'All');
      for (const name of [...new Set(rows.map((row) => row.branch))]) {
        const sheet = xlsx.utils.json_to_sheet(sheetRows(rows.filter((row) => row.branch === name)));
        xlsx.utils.book_append_sheet(wb, sheet, (name || 'No branch').slice(0, 31));
      }
    }
    const buffer = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

    const slug = branch ? `-${branch.replace(/[^A-Za-z0-9]+/g, '-').replace(/-+$/, '')}` : '';
    const fileName = `results-${req.year}${slug}${published ? '' : '-draft'}.xlsx`;
    res.locals.exportRows = rows.length;
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buffer);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
