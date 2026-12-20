const express = require('express');
const xlsx = require('xlsx');
const { query } = require('../db/connection');
const { ALLOWED_BRANCHES } = require('../db/repositories/internshipsRepo');
const { getEvaluationSettings } = require('../db/repositories/settingsRepo');
const { getYearSettings } = require('../middleware/locks');
const { audit } = require('../middleware/audit');
const { computeResults } = require('../utils/finalScore');

const router = express.Router();

const COLUMNS = [
  ['meeting_attended', 'Meeting %'],
  ['weekly_reports_completed', 'Weekly reports %'],
  ['final_report_submitted', 'Final report %'],
  ['external_marks', 'Industry marks'],
  ['external_viva_marks', 'External viva %'],
  ['internal_viva_marks', 'Internal viva %'],
];

const VALID_BRANCHES = ALLOWED_BRANCHES.filter(Boolean);

const readBranch = (req) => {
  const raw = String(req.query.branch ?? '').trim();
  if (!raw) return { branch: undefined };
  return VALID_BRANCHES.includes(raw) ? { branch: raw } : { error: `Unknown branch "${raw.slice(0, 40)}".` };
};

const buildResultRows = async (year, branch) => {
  const y = String(year);
  const params = [y];
  const branchClause = branch ? 'AND i.branch = $2' : '';
  if (branch) params.push(branch);

  const [{ rows: students }, evaluation, settings] = await Promise.all([
    query(
      `SELECT i.id, i.uid, i.name, i.branch,
              i.meeting_attended, i.weekly_reports_completed, i.final_report_submitted,
              i.external_marks, i.external_viva_marks, i.internal_viva_marks,
              eg.name AS group_name
       FROM portal.internships i
       LEFT JOIN portal.group_members gm ON gm.year = i.year AND gm.student_id = i.id
       LEFT JOIN portal.evaluation_groups eg ON eg.year = gm.year AND eg.id = gm.group_id
       WHERE i.year = $1 AND i.deleted_at IS NULL ${branchClause}`,
      params,
    ),
    getEvaluationSettings(y),
    getYearSettings(y),
  ]);

  const rows = students.map((student) => {
    const { components, finalScore } = computeResults(student, evaluation || {});
    return {
      uid: student.uid,
      name: student.name || '',
      branch: student.branch || '',
      group: student.group_name || '',
      percents: Object.fromEntries(components.map((c) => [c.key, c.percent])),
      finalScore,
    };
  }).sort((a, b) => a.branch.localeCompare(b.branch) || a.name.localeCompare(b.name));

  return { rows, published: Boolean(settings.resultsPublishedAt), evaluation };
};

router.get('/', async (req, res, next) => {
  try {
    const { branch, error } = readBranch(req);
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

router.get('/export', audit('results.export', (req, res) => ({
  branch: String(req.query.branch || 'all').slice(0, 40),
  rows: res.locals.exportRows ?? 0,
})), async (req, res, next) => {
  try {
    const { branch, error } = readBranch(req);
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
