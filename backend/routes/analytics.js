const express = require('express');
const router = express.Router();
const { query } = require('../db/connection');
const { normalizeCompanyName } = require('../utils/companyNormalization');

const EXCLUDED_COMPANIES = ['', ' ', 'Ineligible', 'ineligible', '-', 'N/A', 'n/a'];
const EXCLUDED_PROFILES = ['', ' ', '-', 'N/A', 'n/a'];

const queryCompanies = async (year) => {
  const { rows } = await query(
    `SELECT
       standardized_company_name AS "_id",
       COUNT(DISTINCT uid)::int AS count,
       (array_agg(company_location) FILTER (WHERE company_location IS NOT NULL))[1] AS location,
       COALESCE(array_agg(DISTINCT name) FILTER (WHERE name IS NOT NULL), '{}') AS students,
       (array_agg(company_name) FILTER (WHERE company_name IS NOT NULL))[1] AS "companyName"
     FROM portal.internships
     WHERE year = $1
       AND deleted_at IS NULL
       AND standardized_company_name IS NOT NULL
       AND NOT (standardized_company_name = ANY($2::text[]))
     GROUP BY standardized_company_name
     ORDER BY count DESC`,
    [String(year), EXCLUDED_COMPANIES],
  );
  return rows;
};

const queryBranches = async (year) => {
  const { rows } = await query(
    `SELECT branch AS "_id", COUNT(DISTINCT uid)::int AS count
     FROM portal.internships
     WHERE year = $1 AND deleted_at IS NULL
     GROUP BY branch
     ORDER BY count DESC`,
    [String(year)],
  );
  return rows;
};

const queryTechDistribution = async (year) => {
  const { rows } = await query(
    `SELECT
       profile AS "_id",
       COUNT(DISTINCT uid)::int AS count,
       jsonb_agg(DISTINCT jsonb_build_object(
         'name', name,
         'company', company_name,
         'title', internship_title
       )) AS students
     FROM portal.internships
     WHERE year = $1
       AND deleted_at IS NULL
       AND standardized_company_name IS NOT NULL
       AND NOT (standardized_company_name = ANY($2::text[]))
       AND profile IS NOT NULL
       AND NOT (profile = ANY($3::text[]))
     GROUP BY profile
     ORDER BY count DESC`,
    [String(year), EXCLUDED_COMPANIES, EXCLUDED_PROFILES],
  );

  let techCount = 0;
  let nonTechCount = 0;
  rows.forEach((item) => {
    const p = (item._id || '').toLowerCase().trim();
    if (!p) return;
    if (p === 'tech' || p === 'technical') techCount += item.count;
    else if (p === 'non tech' || p === 'non-tech' || p === 'nontech') nonTechCount += item.count;
  });

  return {
    tech: techCount,
    nonTech: nonTechCount,
    breakdown: rows,
  };
};

// Consolidated overview endpoint (Performance Upgrade #1 & #5: 3 HTTP requests -> 1)
router.get('/overview', async (req, res) => {
  try {
    const [companies, branches, techDistribution] = await Promise.all([
      queryCompanies(req.year),
      queryBranches(req.year),
      queryTechDistribution(req.year),
    ]);
    res.json({
      success: true,
      data: { companies, branches, techDistribution },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/companies', async (req, res) => {
  try {
    res.json({ success: true, data: await queryCompanies(req.year) });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/branches', async (req, res) => {
  try {
    res.json({ success: true, data: await queryBranches(req.year) });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/mentors', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT
         ex.name AS "_id",
         COUNT(gm.student_id) FILTER (WHERE i.id IS NOT NULL)::int AS count,
         COUNT(DISTINCT eg.id)::int AS groups
       FROM portal.evaluation_groups eg
       JOIN portal.group_examiners ge
         ON ge.year = eg.year AND ge.group_id = eg.id AND ge.kind = 'external'
       JOIN portal.examiners ex
         ON ex.year = ge.year AND ex.kind = 'external' AND ex.id = ge.examiner_id
       LEFT JOIN portal.group_members gm
         ON gm.year = eg.year AND gm.group_id = eg.id
       LEFT JOIN portal.internships i
         ON i.year = gm.year AND i.id = gm.student_id AND i.deleted_at IS NULL
       WHERE eg.year = $1
       GROUP BY ex.name
       ORDER BY count DESC
       LIMIT 10`,
      [String(req.year)],
    );
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/companies/branches', async (req, res) => {
  try {
    const { rows } = await query(
      `WITH per_branch AS (
         SELECT
           standardized_company_name AS company,
           branch,
           (array_agg(company_name) FILTER (WHERE company_name IS NOT NULL))[1] AS company_name,
           COUNT(DISTINCT uid)::int AS cnt
         FROM portal.internships
         WHERE year = $1
           AND deleted_at IS NULL
           AND standardized_company_name IS NOT NULL
           AND NOT (standardized_company_name = ANY($2::text[]))
         GROUP BY standardized_company_name, branch
       )
       SELECT
         company AS "_id",
         (array_agg(company_name))[1] AS "companyName",
         jsonb_agg(jsonb_build_object('branch', branch, 'count', cnt)) AS branches,
         SUM(cnt)::int AS total
       FROM per_branch
       GROUP BY company
       ORDER BY total DESC`,
      [String(req.year), EXCLUDED_COMPANIES],
    );
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Safe stipend numeric parsing — never crashes on "-", "N/A", or "25,000/month"!
router.get('/stipends', async (req, res) => {
  try {
    const { rows } = await query(
      `WITH parsed AS (
         SELECT
           standardized_company_name,
           CASE
             WHEN regexp_replace(replace(stipend, ',', ''), '[^0-9.]', '', 'g') ~ '^[0-9]+(\\.[0-9]+)?$'
             THEN regexp_replace(replace(stipend, ',', ''), '[^0-9.]', '', 'g')::double precision
             ELSE NULL
           END AS val
         FROM portal.internships
         WHERE year = $1 AND deleted_at IS NULL AND btrim(stipend) <> ''
       )
       SELECT
         standardized_company_name AS "_id",
         AVG(val)::double precision AS "avgStipend",
         MIN(val)::double precision AS "minStipend",
         MAX(val)::double precision AS "maxStipend",
         COUNT(*)::int AS count
       FROM parsed
       WHERE val IS NOT NULL
       GROUP BY standardized_company_name
       ORDER BY "avgStipend" DESC`,
      [String(req.year)],
    );
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/types', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT
         internship_type AS "_id",
         COUNT(DISTINCT uid)::int AS count,
         COALESCE(array_agg(DISTINCT standardized_company_name), '{}') AS companies
       FROM portal.internships
       WHERE year = $1 AND deleted_at IS NULL
       GROUP BY internship_type
       ORDER BY count DESC`,
      [String(req.year)],
    );
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/summary', async (req, res) => {
  try {
    const y = String(req.year);
    const [companies, branches, types] = await Promise.all([
      query(
        `SELECT
           standardized_company_name AS "_id",
           (array_agg(company_name) FILTER (WHERE company_name IS NOT NULL))[1] AS "companyName",
           COUNT(DISTINCT uid)::int AS count
         FROM portal.internships
         WHERE year = $1 AND deleted_at IS NULL
           AND standardized_company_name IS NOT NULL
           AND NOT (standardized_company_name = ANY($2::text[]))
         GROUP BY standardized_company_name
         ORDER BY count DESC
         LIMIT 10`,
        [y, EXCLUDED_COMPANIES],
      ),
      queryBranches(y),
      query(
        `SELECT internship_type AS "_id", COUNT(DISTINCT uid)::int AS count
         FROM portal.internships
         WHERE year = $1 AND deleted_at IS NULL
         GROUP BY internship_type`,
        [y],
      ),
    ]);
    res.json({
      success: true,
      data: {
        companies: companies.rows,
        branches,
        types: types.rows,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/companies/search', async (req, res) => {
  try {
    const { name } = req.query;
    if (!name) return res.json({ success: true, data: [] });

    const normalized = normalizeCompanyName(name);
    const escaped = normalized.replace(/[%_\\]/g, '\\$&');
    const { rows } = await query(
      `SELECT
         standardized_company_name AS "_id",
         (array_agg(company_location) FILTER (WHERE company_location IS NOT NULL))[1] AS location,
         COUNT(*)::int AS count,
         (array_agg(company_name) FILTER (WHERE company_name IS NOT NULL))[1] AS "companyName"
       FROM portal.internships
       WHERE year = $1
         AND deleted_at IS NULL
         AND standardized_company_name ILIKE $2 ESCAPE '\\'
         AND NOT (standardized_company_name = ANY($3::text[]))
       GROUP BY standardized_company_name
       ORDER BY count DESC
       LIMIT 10`,
      [String(req.year), `%${escaped}%`, EXCLUDED_COMPANIES],
    );
    return res.json({ success: true, data: rows });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/companies/details/:name', async (req, res) => {
  try {
    const companyName = req.params.name;
    const normalizedCompany = normalizeCompanyName(companyName);
    const y = String(req.year);

    const [locRes, studentsRes, rolesRes, yearlyRes] = await Promise.all([
      query(
        `SELECT company_location AS "_id", COUNT(*)::int AS count
         FROM portal.internships
         WHERE year = $1 AND deleted_at IS NULL AND standardized_company_name = $2
         GROUP BY company_location
         ORDER BY count DESC
         LIMIT 1`,
        [y, normalizedCompany],
      ),
      query(
        `SELECT id AS "_id", name, uid, branch, internship_title AS "internshipTitle",
                start_date AS "startDate", end_date AS "endDate", duration, stipend
         FROM portal.internships
         WHERE year = $1 AND deleted_at IS NULL AND standardized_company_name = $2`,
        [y, normalizedCompany],
      ),
      query(
        `SELECT internship_title AS "_id", COUNT(*)::int AS count
         FROM portal.internships
         WHERE year = $1 AND deleted_at IS NULL AND standardized_company_name = $2
         GROUP BY internship_title
         ORDER BY count DESC`,
        [y, normalizedCompany],
      ),
      query(
        `SELECT EXTRACT(YEAR FROM start_date)::int AS "_id", COUNT(*)::int AS count
         FROM portal.internships
         WHERE year = $1 AND deleted_at IS NULL AND standardized_company_name = $2 AND start_date IS NOT NULL
         GROUP BY 1
         ORDER BY 1 ASC`,
        [y, normalizedCompany],
      ),
    ]);

    const canonicalLocation = locRes.rows.length > 0 ? locRes.rows[0]._id : 'Unknown';
    return res.json({
      success: true,
      data: {
        details: {
          companyName,
          companyLocation: canonicalLocation,
          totalStudents: studentsRes.rows.length,
        },
        students: studentsRes.rows,
        roles: rolesRes.rows,
        yearlyPlacements: yearlyRes.rows,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/tech-distribution', async (req, res) => {
  try {
    res.json({ success: true, data: await queryTechDistribution(req.year) });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

const queryPositionsByRegex = async (year, regexPattern) => {
  const { rows } = await query(
    `SELECT
       internship_title AS "_id",
       COUNT(DISTINCT uid)::int AS count,
       COALESCE(array_agg(DISTINCT company_name), '{}') AS companies
     FROM portal.internships
     WHERE year = $1
       AND deleted_at IS NULL
       AND standardized_company_name IS NOT NULL
       AND NOT (standardized_company_name = ANY($2::text[]))
       AND profile ~* $3
       AND internship_title IS NOT NULL
       AND NOT (internship_title = ANY($4::text[]))
     GROUP BY internship_title
     ORDER BY count DESC
     LIMIT 15`,
    [String(year), EXCLUDED_COMPANIES, regexPattern, EXCLUDED_PROFILES],
  );
  return rows;
};

router.get('/positions/tech', async (req, res) => {
  try {
    res.json({ success: true, data: await queryPositionsByRegex(req.year, '^tech$') });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/positions/non-tech', async (req, res) => {
  try {
    res.json({ success: true, data: await queryPositionsByRegex(req.year, '^non.?tech$') });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
module.exports.queryCompanies = queryCompanies;
module.exports.queryBranches = queryBranches;
module.exports.queryTechDistribution = queryTechDistribution;
