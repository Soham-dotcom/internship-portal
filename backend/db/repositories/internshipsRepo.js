const {
  generateObjectId,
  normalizeObjectId,
  query,
  ensureAcademicYear,
  withTransaction,
} = require('../connection');
const { withStandardizedCompany } = require('../../utils/companyNormalization');
const { normalize } = require('../../utils/studentImport');
const { DOCUMENTS, labelOf } = require('../../utils/documents');

const ALLOWED_BRANCHES = ['COMPS', 'EXTC', 'CSE', 'MCA', 'AIML', 'IT', 'MECH', 'ETRX', 'CSE - AIML', 'CSE - DS', ''];
const ALLOWED_GENDERS = ['Male', 'Female', 'Other', ''];
const ALLOWED_TYPES = ['Off-Campus', 'On-Campus', 'College-Arranged', 'Self-Arranged', '8th Sem', ''];
const ALLOWED_PROFILES = ['Tech', 'Non Tech', 'tech', 'non tech', ''];

const ENUM_RULES = {
  branch: new Set(ALLOWED_BRANCHES),
  gender: new Set(ALLOWED_GENDERS),
  internshipType: new Set(ALLOWED_TYPES),
  profile: new Set(ALLOWED_PROFILES),
};
const DATE_FIELDS = new Set(['startDate', 'endDate', 'submittedAt']);
const NUMBER_FIELDS = new Set(['duration']);

const FIELD_TO_COLUMN = {
  email: 'email',
  name: 'name',
  uid: 'uid',
  branch: 'branch',
  phone: 'phone',
  gender: 'gender',
  internshipType: 'internship_type',
  companyName: 'company_name',
  standardized_company_name: 'standardized_company_name',
  externalMentorName: 'external_mentor_name',
  profile: 'profile',
  startDate: 'start_date',
  endDate: 'end_date',
  documentLink: 'document_link',
  companyLocation: 'company_location',
  internshipTitle: 'internship_title',
  duration: 'duration',
  remarks: 'remarks',
  stipend: 'stipend',
  ctc: 'ctc',
  placementOffer: 'placement_offer',
  submittedAt: 'submitted_at',
  meeting_attended: 'meeting_attended',
  weekly_reports_completed: 'weekly_reports_completed',
  final_report_submitted: 'final_report_submitted',
  external_marks: 'external_marks',
  viva_marks: 'viva_marks',
  external_viva_marks: 'external_viva_marks',
  internal_viva_marks: 'internal_viva_marks',
  deletedAt: 'deleted_at',
  deletedBy: 'deleted_by',
};

/**
 * Pure validator/caster reproducing Mongoose's `validateSync` behavior and error messages.
 */
const castStudentRecord = (record) => {
  const values = {};
  const errors = [];

  if ('uid' in record) {
    const uid = String(record.uid ?? '').trim();
    if (!uid) errors.push('uid is required');
    else values.uid = uid;
  }

  for (const [key, raw] of Object.entries(record || {})) {
    if (key === 'uid') continue;
    if (ENUM_RULES[key]) {
      const str = raw === null || raw === undefined ? '' : String(raw);
      if (!ENUM_RULES[key].has(str)) {
        errors.push(`${key} "${raw}" is not one of the allowed values`);
      } else {
        values[key] = str;
      }
    } else if (DATE_FIELDS.has(key)) {
      if (raw === null || raw === undefined || raw === '') {
        values[key] = null;
      } else {
        const d = raw instanceof Date ? raw : new Date(raw);
        if (Number.isNaN(d.getTime())) {
          errors.push(`${key} "${raw}" is not a valid date`);
        } else {
          values[key] = d;
        }
      }
    } else if (NUMBER_FIELDS.has(key)) {
      if (raw === null || raw === undefined || raw === '') {
        values[key] = 0;
      } else {
        const num = Number(raw);
        if (!Number.isFinite(num)) {
          errors.push(`${key} "${raw}" is not a valid number`);
        } else {
          values[key] = num;
        }
      }
    } else {
      values[key] = raw === null || raw === undefined ? '' : String(raw);
    }
  }

  if (errors.length > 0) return { values: null, error: errors.join('; ') };
  return { values, error: null };
};

const hydrateInternshipRow = (row, { weeklyMap = null, docsMap = null } = {}) => {
  if (!row) return null;
  const id = row.id;
  const weeks = weeklyMap?.get(id) || { data: {}, links: {} };
  const docs = docsMap?.get(id) || {};
  const extra = row.extra || {};

  return {
    _id: id,
    email: row.email || '',
    name: row.name || '',
    uid: row.uid,
    branch: row.branch || '',
    phone: row.phone || '',
    gender: row.gender || '',
    internshipType: row.internship_type || '',
    companyName: row.company_name || '',
    standardized_company_name: row.standardized_company_name || '',
    externalMentorName: row.external_mentor_name || '',
    profile: row.profile || '',
    startDate: row.start_date || null,
    endDate: row.end_date || null,
    documentLink: row.document_link || '',
    companyLocation: row.company_location || '',
    internshipTitle: row.internship_title || '',
    duration: row.duration ?? 0,
    remarks: row.remarks || '',
    stipend: row.stipend || '',
    ctc: row.ctc || '',
    placementOffer: row.placement_offer || '',
    assignedGroup: row.assigned_group || null,
    assignedGroupName: row.assigned_group_name || null,
    performanceMetrics: extra.performanceMetrics || {
      communication: null,
      technicalSkills: null,
      teamwork: null,
      problemSolving: null,
      overall: null,
    },
    attendance: Array.isArray(extra.attendance) ? extra.attendance : [],
    meeting_attended: row.meeting_attended ?? null,
    weekly_reports_completed: row.weekly_reports_completed ?? 0,
    final_report_submitted: row.final_report_submitted ?? null,
    external_marks: row.external_marks ?? null,
    viva_marks: row.viva_marks ?? null,
    external_viva_marks: row.external_viva_marks ?? null,
    internal_viva_marks: row.internal_viva_marks ?? null,
    weekly_report_data: weeks.data,
    weekly_report_links: weeks.links,
    documents: docs,
    submittedAt: row.submitted_at,
    deletedAt: row.deleted_at || null,
    deletedBy: row.deleted_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const loadChildrenMaps = async (year, studentIds, { includeWeekly = true, includeDocs = true, client = null } = {}) => {
  const weeklyMap = new Map();
  const docsMap = new Map();
  if (!studentIds.length) return { weeklyMap, docsMap };

  const tasks = [];
  if (includeWeekly) {
    tasks.push(
      query(
        `SELECT student_id, week, summary, link
         FROM portal.weekly_reports
         WHERE year = $1 AND student_id = ANY($2::text[])
         ORDER BY week ASC`,
        [String(year), studentIds],
        client,
      ).then(({ rows }) => {
        for (const r of rows) {
          if (!weeklyMap.has(r.student_id)) weeklyMap.set(r.student_id, { data: {}, links: {} });
          const entry = weeklyMap.get(r.student_id);
          const key = `week${r.week}`;
          if (r.summary !== '') entry.data[key] = r.summary;
          if (r.link !== '') entry.links[key] = r.link;
        }
      }),
    );
  }
  if (includeDocs) {
    tasks.push(
      query(
        `SELECT student_id, kind, link, status, submitted_at, note, reviewed_by, reviewed_at
         FROM portal.internship_documents
         WHERE year = $1 AND student_id = ANY($2::text[])`,
        [String(year), studentIds],
        client,
      ).then(({ rows }) => {
        for (const r of rows) {
          if (!docsMap.has(r.student_id)) docsMap.set(r.student_id, {});
          docsMap.get(r.student_id)[r.kind] = {
            link: r.link || '',
            status: r.status,
            submittedAt: r.submitted_at || null,
            note: r.note || '',
            reviewedBy: r.reviewed_by || null,
            reviewedAt: r.reviewed_at || null,
          };
        }
      }),
    );
  }

  await Promise.all(tasks);
  return { weeklyMap, docsMap };
};

const escapeLike = (str) => String(str).replace(/[%_\\]/g, '\\$&');

const listInternships = async (year, filters = {}, { includeWeekly = true, client = null } = {}) => {
  const conditions = ['year = $1'];
  const params = [String(year)];

  const addExactIlike = (col, val) => {
    const v = String(val || '').trim();
    if (!v) return;
    params.push(escapeLike(v));
    conditions.push(`${col} ILIKE $${params.length} ESCAPE '\\'`);
  };
  const addContainsIlike = (col, val) => {
    const v = String(val || '').trim();
    if (!v) return;
    params.push(`%${escapeLike(v)}%`);
    conditions.push(`${col} ILIKE $${params.length} ESCAPE '\\'`);
  };

  addExactIlike('branch', filters.branch);
  addExactIlike('internship_type', filters.type);
  addContainsIlike('company_name', filters.company);
  addContainsIlike('external_mentor_name', filters.mentor);
  addContainsIlike('uid', filters.uid);
  addContainsIlike('name', filters.name);

  if (filters.startDate) {
    const d = new Date(filters.startDate);
    if (!Number.isNaN(d.getTime())) {
      params.push(d.toISOString());
      conditions.push(`start_date >= $${params.length}::timestamptz`);
    }
  }
  if (filters.endDate) {
    const d = new Date(filters.endDate);
    if (!Number.isNaN(d.getTime())) {
      params.push(d.toISOString());
      conditions.push(`start_date <= $${params.length}::timestamptz`);
    }
  }

  const { rows } = await query(
    `SELECT * FROM portal.active_internships
     WHERE ${conditions.join(' AND ')}
     ORDER BY submitted_at DESC`,
    params,
    client,
  );
  const ids = rows.map((r) => r.id);
  const { weeklyMap, docsMap } = await loadChildrenMaps(year, ids, { includeWeekly, includeDocs: true, client });
  return rows.map((r) => hydrateInternshipRow(r, { weeklyMap, docsMap }));
};

const findInternshipById = async (year, rawId, { withDeleted = false, client = null } = {}) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;
  const table = withDeleted
    ? `(SELECT i.*, gm.group_id AS assigned_group, eg.name AS assigned_group_name
        FROM portal.internships i
        LEFT JOIN portal.group_members gm ON gm.year = i.year AND gm.student_id = i.id
        LEFT JOIN portal.evaluation_groups eg ON eg.year = gm.year AND eg.id = gm.group_id)`
    : 'portal.active_internships';

  const { rows } = await query(
    `SELECT * FROM ${table} sub WHERE sub.year = $1 AND sub.id = $2`,
    [String(year), id],
    client,
  );
  if (!rows[0]) return null;
  const maps = await loadChildrenMaps(year, [id], { client });
  return hydrateInternshipRow(rows[0], maps);
};

const findInternshipByUid = async (year, uid, { withDeleted = false, client = null } = {}) => {
  const u = String(uid || '').trim();
  if (!u) return null;
  const table = withDeleted
    ? `(SELECT i.*, gm.group_id AS assigned_group, eg.name AS assigned_group_name
        FROM portal.internships i
        LEFT JOIN portal.group_members gm ON gm.year = i.year AND gm.student_id = i.id
        LEFT JOIN portal.evaluation_groups eg ON eg.year = gm.year AND eg.id = gm.group_id)`
    : 'portal.active_internships';

  const { rows } = await query(
    `SELECT * FROM ${table} sub WHERE sub.year = $1 AND sub.uid = $2`,
    [String(year), u],
    client,
  );
  if (!rows[0]) return null;
  const maps = await loadChildrenMaps(year, [rows[0].id], { client });
  return hydrateInternshipRow(rows[0], maps);
};

const createInternship = async (year, payload, client = null) => {
  const y = String(year);
  await ensureAcademicYear(y, client);

  const normalized = withStandardizedCompany(payload || {});
  const { values, error } = castStudentRecord(normalized);
  if (error) {
    const err = new Error(error);
    err.statusCode = 400;
    throw err;
  }
  if (!values.uid) {
    const err = new Error('Student UID is required');
    err.statusCode = 400;
    throw err;
  }

  const id = payload?._id ? (normalizeObjectId(String(payload._id)) || generateObjectId()) : generateObjectId();
  const toMark = (k) => (payload?.[k] === undefined || payload?.[k] === null || payload?.[k] === '' ? null : Number(payload[k]));

  const { rows } = await query(
    `INSERT INTO portal.internships (
      year, id, uid, name, email, branch, phone, gender, internship_type,
      company_name, standardized_company_name, external_mentor_name, profile,
      start_date, end_date, document_link, company_location, internship_title,
      duration, remarks, stipend, ctc, placement_offer,
      meeting_attended, weekly_reports_completed, final_report_submitted,
      external_marks, viva_marks, external_viva_marks, internal_viva_marks,
      submitted_at, deleted_at, deleted_by
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,
      $24,$25,$26,$27,$28,$29,$30,COALESCE($31::timestamptz, now()),$32,$33
    ) RETURNING *`,
    [
      y,
      id,
      values.uid,
      values.name || '',
      values.email || '',
      values.branch || '',
      values.phone || '',
      values.gender || '',
      values.internshipType || '',
      values.companyName || '',
      values.standardized_company_name || '',
      values.externalMentorName || '',
      values.profile || '',
      values.startDate ? new Date(values.startDate).toISOString() : null,
      values.endDate ? new Date(values.endDate).toISOString() : null,
      values.documentLink || '',
      values.companyLocation || '',
      values.internshipTitle || '',
      values.duration ?? 0,
      values.remarks || '',
      values.stipend || '',
      values.ctc || '',
      values.placementOffer || '',
      toMark('meeting_attended'),
      Number(payload?.weekly_reports_completed) || 0,
      toMark('final_report_submitted'),
      toMark('external_marks'),
      toMark('viva_marks'),
      toMark('external_viva_marks'),
      toMark('internal_viva_marks'),
      values.submittedAt ? new Date(values.submittedAt).toISOString() : null,
      payload?.deletedAt ? new Date(payload.deletedAt).toISOString() : null,
      payload?.deletedBy || null,
    ],
    client,
  );

  // Persist optional child objects when passed directly (e.g. test fixtures)
  if (payload?.weekly_report_data || payload?.weekly_report_links) {
    const wkMap = new Map();
    for (const [k, v] of Object.entries(payload.weekly_report_data || {})) {
      const m = /^week(\d+)$/.exec(k);
      if (m) wkMap.set(Number(m[1]), { summary: String(v ?? ''), link: '' });
    }
    for (const [k, v] of Object.entries(payload.weekly_report_links || {})) {
      const m = /^week(\d+)$/.exec(k);
      if (m) {
        const cur = wkMap.get(Number(m[1])) || { summary: '', link: '' };
        cur.link = String(v ?? '');
        wkMap.set(Number(m[1]), cur);
      }
    }
    for (const [wk, wv] of wkMap.entries()) {
      // eslint-disable-next-line no-await-in-loop
      await query(
        'INSERT INTO portal.weekly_reports (year, student_id, week, summary, link) VALUES ($1,$2,$3,$4,$5)',
        [y, id, wk, wv.summary, wv.link],
        client,
      );
    }
  }

  if (payload?.documents && typeof payload.documents === 'object') {
    for (const [dk, dv] of Object.entries(payload.documents)) {
      if (!dv) continue;
      // eslint-disable-next-line no-await-in-loop
      await query(
        `INSERT INTO portal.internship_documents (
          year, student_id, kind, link, status, submitted_at, note, reviewed_by, reviewed_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          y,
          id,
          dk,
          dv.link || '',
          dv.status || 'submitted',
          dv.submittedAt ? new Date(dv.submittedAt).toISOString() : null,
          dv.note || '',
          dv.reviewedBy || null,
          dv.reviewedAt ? new Date(dv.reviewedAt).toISOString() : null,
        ],
        client,
      );
    }
  }

  const maps = await loadChildrenMaps(y, [id], { client });
  return hydrateInternshipRow(rows[0], maps);
};

const updateInternshipWithChanges = async (year, rawId, allowedUpdates, client = null) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) {
    const err = new Error('Invalid student id');
    err.statusCode = 400;
    throw err;
  }

  const fields = Object.keys(allowedUpdates || {});
  const before = await findInternshipById(year, id, { client });
  if (!before) return null;

  const withCompany = withStandardizedCompany(allowedUpdates || {});
  const { values, error } = castStudentRecord(withCompany);
  if (error) {
    const err = new Error(error);
    err.statusCode = 400;
    throw err;
  }

  const sets = ['updated_at = now()'];
  const params = [String(year), id];
  for (const [k, v] of Object.entries(values)) {
    const col = FIELD_TO_COLUMN[k];
    if (!col) continue;
    params.push(v instanceof Date ? v.toISOString() : v);
    sets.push(`${col} = $${params.length}`);
  }

  if (sets.length > 1) {
    await query(
      `UPDATE portal.internships SET ${sets.join(', ')}
       WHERE year = $1 AND id = $2 AND deleted_at IS NULL`,
      params,
      client,
    );
  }

  const after = await findInternshipById(year, id, { client });
  const changes = fields
    .filter((f) => normalize(before[f]) !== normalize(after[f]))
    .map((f) => ({ field: f, from: before[f] ?? null, to: after[f] ?? null }));

  return { doc: after, uid: before.uid, changes };
};

const updateExtraField = async (year, rawId, updater, client = null) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;
  const current = await findInternshipById(year, id, { client });
  if (!current) return null;
  const nextExtra = updater({
    performanceMetrics: current.performanceMetrics,
    attendance: current.attendance,
  });
  await query(
    `UPDATE portal.internships
     SET extra = $3::jsonb, updated_at = now()
     WHERE year = $1 AND id = $2 AND deleted_at IS NULL`,
    [String(year), id, JSON.stringify(nextExtra)],
    client,
  );
  return findInternshipById(year, id, { client });
};

const updateStudentMarksById = async (year, rawId, marksValue, markFieldsList, client = null) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;

  const { rows: beforeRows } = await query(
    'SELECT * FROM portal.active_internships WHERE year = $1 AND id = $2',
    [String(year), id],
    client,
  );
  if (!beforeRows[0]) return null;
  const before = beforeRows[0];

  const fields = Object.keys(marksValue);
  const sets = ['updated_at = now()'];
  const params = [String(year), id];
  for (const f of fields) {
    const col = FIELD_TO_COLUMN[f];
    params.push(marksValue[f]);
    sets.push(`${col} = $${params.length}`);
  }

  const { rows: updatedRows } = await query(
    `UPDATE portal.internships
     SET ${sets.join(', ')}
     WHERE year = $1 AND id = $2 AND deleted_at IS NULL
     RETURNING *`,
    params,
    client,
  );
  const after = updatedRows[0];
  const changes = fields
    .filter((f) => (before[f] ?? null) !== marksValue[f])
    .map((f) => ({ field: f, from: before[f] ?? null, to: marksValue[f] }));

  const data = { _id: after.id, uid: after.uid, name: after.name };
  for (const mf of markFieldsList) {
    data[mf] = after[mf] ?? null;
  }
  return { uid: before.uid, data, changes };
};

/**
 * Zero-drift Evaluation Overview query: joins directly through group_members -> evaluation_groups
 * -> group_examiners('internal') -> examiners, eliminating the old group-rename drift bug!
 */
const listEvaluationOverview = async (year) => {
  const { rows } = await query(
    `SELECT
       i.id, i.name, i.uid, i.external_mentor_name,
       ex.name AS internal_mentor_name,
       i.meeting_attended, i.weekly_reports_completed, i.final_report_submitted,
       i.external_marks, i.external_viva_marks, i.internal_viva_marks
     FROM portal.internships i
     LEFT JOIN portal.group_members gm ON gm.year = i.year AND gm.student_id = i.id
     LEFT JOIN portal.group_examiners ge ON ge.year = gm.year AND ge.group_id = gm.group_id AND ge.kind = 'internal'
     LEFT JOIN portal.examiners ex ON ex.year = ge.year AND ex.kind = 'internal' AND ex.id = ge.examiner_id
     WHERE i.year = $1 AND i.deleted_at IS NULL
     ORDER BY i.name ASC`,
    [String(year)],
  );
  const ids = rows.map((r) => r.id);
  const { weeklyMap } = await loadChildrenMaps(year, ids, { includeWeekly: true, includeDocs: false });

  return rows.map((r) => ({
    _id: r.id,
    name: r.name || '',
    uid: r.uid,
    externalMentorName: r.external_mentor_name || '',
    internalMentorName: r.internal_mentor_name || undefined,
    meeting_attended: r.meeting_attended ?? null,
    weekly_reports_completed: r.weekly_reports_completed ?? 0,
    final_report_submitted: r.final_report_submitted ?? null,
    external_marks: r.external_marks ?? null,
    external_viva_marks: r.external_viva_marks ?? null,
    internal_viva_marks: r.internal_viva_marks ?? null,
    weekly_report_data: weeklyMap.get(r.id)?.data || {},
  }));
};

const listWeeklyReportsViewer = async (year) => {
  const { rows } = await query(
    `SELECT id, name, uid, weekly_reports_completed
     FROM portal.internships
     WHERE year = $1 AND deleted_at IS NULL
     ORDER BY name ASC`,
    [String(year)],
  );
  const ids = rows.map((r) => r.id);
  const { weeklyMap } = await loadChildrenMaps(year, ids, { includeWeekly: true, includeDocs: false });
  return rows.map((r) => ({
    _id: r.id,
    name: r.name || '',
    uid: r.uid,
    weekly_reports_completed: r.weekly_reports_completed ?? 0,
    weekly_report_data: weeklyMap.get(r.id)?.data || {},
    weekly_report_links: weeklyMap.get(r.id)?.links || {},
  }));
};

// ---- Soft Delete & Recycle Bin ----

const softDeleteInternship = async (year, rawId, deletedBy) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;
  const existing = await findInternshipById(year, id);
  if (!existing) return null;

  await query(
    `UPDATE portal.internships
     SET deleted_at = now(),
         deleted_by = $3,
         extra = CASE
           WHEN $4::text IS NOT NULL THEN jsonb_set(COALESCE(extra, '{}'::jsonb), '{deletedFromGroupName}', to_jsonb($4::text), true)
           ELSE COALESCE(extra, '{}'::jsonb) - 'deletedFromGroupName'
         END,
         updated_at = now()
     WHERE year = $1 AND id = $2 AND deleted_at IS NULL`,
    [String(year), id, deletedBy || 'unknown', existing.assignedGroupName || null],
  );
  return {
    uid: existing.uid,
    name: existing.name,
    assignedGroupName: existing.assignedGroupName,
  };
};

const listRecycleBin = async (year) => {
  const { rows } = await query(
    `SELECT i.id, i.uid, i.name, i.branch, i.company_name, i.deleted_at, i.deleted_by,
            eg.name AS assigned_group_name
     FROM portal.internships i
     LEFT JOIN portal.group_members gm ON gm.year = i.year AND gm.student_id = i.id
     LEFT JOIN portal.evaluation_groups eg ON eg.year = gm.year AND eg.id = gm.group_id
     WHERE i.year = $1 AND i.deleted_at IS NOT NULL
     ORDER BY i.deleted_at DESC`,
    [String(year)],
  );
  return rows.map((r) => ({
    _id: r.id,
    uid: r.uid,
    name: r.name || '',
    branch: r.branch || '',
    companyName: r.company_name || '',
    assignedGroupName: r.assigned_group_name || null,
    deletedAt: r.deleted_at,
    deletedBy: r.deleted_by,
  }));
};

const restoreInternship = async (year, rawId) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;
  const prev = await query(
    'SELECT extra FROM portal.internships WHERE year = $1 AND id = $2 AND deleted_at IS NOT NULL',
    [String(year), id],
  );
  if (!prev.rows[0]) return null;
  const deletedFromGroupName = prev.rows[0].extra?.deletedFromGroupName || null;

  const { rows } = await query(
    `UPDATE portal.internships
     SET deleted_at = NULL,
         deleted_by = NULL,
         extra = COALESCE(extra, '{}'::jsonb) - 'deletedFromGroupName',
         updated_at = now()
     WHERE year = $1 AND id = $2 AND deleted_at IS NOT NULL
     RETURNING id, uid, name`,
    [String(year), id],
  );
  if (!rows[0]) return null;
  const grp = await query(
    `SELECT eg.name FROM portal.group_members gm
     JOIN portal.evaluation_groups eg ON eg.year = gm.year AND eg.id = gm.group_id
     WHERE gm.year = $1 AND gm.student_id = $2`,
    [String(year), id],
  );
  const stillInGroup = grp.rows.length > 0;
  return {
    _id: rows[0].id,
    uid: rows[0].uid,
    name: rows[0].name,
    stillInGroup,
    groupName: grp.rows[0]?.name || null,
    dissolvedGroupName: !stillInGroup && deletedFromGroupName ? deletedFromGroupName : null,
  };
};

const permanentDeleteInternship = async (year, rawId) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;
  return withTransaction(async (tx) => {
    // ON DELETE CASCADE on group_members, weekly_reports, internship_documents cleans up atomically!
    const { rows } = await tx.query(
      `DELETE FROM portal.internships
       WHERE year = $1 AND id = $2 AND deleted_at IS NOT NULL
       RETURNING id, uid, name`,
      [String(year), id],
    );
    return rows[0] ? { _id: rows[0].id, uid: rows[0].uid, name: rows[0].name } : null;
  }, { year });
};

// ---- Weekly Reports & Documents ----

const saveStudentWeeklyReport = async (year, rawStudentId, { week, summary, link }) => {
  const id = normalizeObjectId(String(rawStudentId || ''));
  if (!id) return null;
  const y = String(year);

  return withTransaction(async (tx) => {
    const check = await tx.query(
      'SELECT id FROM portal.internships WHERE year = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE',
      [y, id],
    );
    if (!check.rows[0]) return null;

    await tx.query(
      `INSERT INTO portal.weekly_reports (year, student_id, week, summary, link, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (year, student_id, week) DO UPDATE
         SET summary = EXCLUDED.summary,
             link = EXCLUDED.link,
             updated_at = now()`,
      [y, id, Number(week), summary, link],
    );

    const { rows } = await tx.query(
      `UPDATE portal.internships i
       SET weekly_reports_completed = (
         SELECT count(*)::int FROM portal.weekly_reports wr
         WHERE wr.year = $1 AND wr.student_id = $2 AND btrim(wr.summary) <> ''
       ),
       updated_at = now()
       WHERE i.year = $1 AND i.id = $2 AND i.deleted_at IS NULL
       RETURNING weekly_reports_completed`,
      [y, id],
    );
    return rows[0] ? { weekly_reports_completed: rows[0].weekly_reports_completed } : null;
  }, { year: y });
};

const submitStudentDocument = async (year, rawStudentId, { key, link }) => {
  const id = normalizeObjectId(String(rawStudentId || ''));
  if (!id) return false;
  const y = String(year);

  return withTransaction(async (tx) => {
    const check = await tx.query(
      'SELECT id FROM portal.internships WHERE year = $1 AND id = $2 AND deleted_at IS NULL',
      [y, id],
    );
    if (!check.rows[0]) return false;

    await tx.query(
      `INSERT INTO portal.internship_documents (
        year, student_id, kind, link, status, submitted_at, note, reviewed_by, reviewed_at
      ) VALUES ($1, $2, $3, $4, 'submitted', now(), '', NULL, NULL)
      ON CONFLICT (year, student_id, kind) DO UPDATE
        SET link = EXCLUDED.link,
            status = 'submitted',
            submitted_at = now(),
            note = '',
            reviewed_by = NULL,
            reviewed_at = NULL`,
      [y, id, key, link],
    );

    if (key === 'offerLetter') {
      await tx.query(
        'UPDATE portal.internships SET document_link = $3, updated_at = now() WHERE year = $1 AND id = $2',
        [y, id, link],
      );
    }
    return true;
  }, { year: y });
};

const listDocumentQueue = async (year, status = 'submitted', limit = 500) => {
  const orderMap = Object.fromEntries(DOCUMENTS.map((d, idx) => [d.key, idx]));
  const { rows } = await query(
    `SELECT d.student_id, i.uid, i.name, d.kind, d.link, d.status,
            d.submitted_at, d.note, d.reviewed_by, d.reviewed_at
     FROM portal.internship_documents d
     JOIN portal.internships i ON i.year = d.year AND i.id = d.student_id
     WHERE d.year = $1 AND d.status = $2 AND i.deleted_at IS NULL
     ORDER BY i.name ASC
     LIMIT $3`,
    [String(year), status, limit * 4],
  );
  return rows
    .sort((a, b) => a.name.localeCompare(b.name) || (orderMap[a.kind] ?? 99) - (orderMap[b.kind] ?? 99))
    .slice(0, limit)
    .map((r) => ({
      studentId: r.student_id,
      uid: r.uid,
      name: r.name,
      key: r.kind,
      label: labelOf(r.kind),
      link: r.link,
      status: r.status,
      submittedAt: r.submitted_at,
      note: r.note || '',
      reviewedBy: r.reviewed_by || null,
      reviewedAt: r.reviewed_at || null,
    }));
};

const reviewStudentDocument = async (year, rawStudentId, { key, link, decision, note = '', reviewedBy }) => {
  const id = normalizeObjectId(String(rawStudentId || ''));
  if (!id) return { notFound: true };
  const y = String(year);

  const studentRes = await query(
    'SELECT uid FROM portal.internships WHERE year = $1 AND id = $2 AND deleted_at IS NULL',
    [y, id],
  );
  if (!studentRes.rows[0]) return { notFound: true };

  const res = await query(
    `UPDATE portal.internship_documents
     SET status = $4,
         note = $5,
         reviewed_by = $6,
         reviewed_at = now()
     WHERE year = $1 AND student_id = $2 AND kind = $3
       AND status = 'submitted' AND link = $7`,
    [y, id, key, decision, decision === 'rejected' ? note : '', reviewedBy, link],
  );
  if (res.rowCount === 0) return { conflict: true, uid: studentRes.rows[0].uid };
  return { ok: true, uid: studentRes.rows[0].uid };
};

// ---- Summary Stats ----

const getSummaryStats = async (year) => {
  const y = String(year);
  const [kpiRes, branchRes] = await Promise.all([
    query(
      `SELECT
         COUNT(*)::int AS total_offers,
         COUNT(DISTINCT uid)::int AS total_students,
         COUNT(DISTINCT NULLIF(standardized_company_name, ''))::int AS total_companies,
         COUNT(assigned_group)::int AS assigned_to_groups
       FROM portal.active_internships
       WHERE year = $1`,
      [y],
    ),
    query(
      `SELECT branch AS _id, COUNT(DISTINCT uid)::int AS count
       FROM portal.internships
       WHERE year = $1 AND deleted_at IS NULL
       GROUP BY branch
       ORDER BY count DESC`,
      [y],
    ),
  ]);
  const kpi = kpiRes.rows[0] || { total_offers: 0, total_students: 0, total_companies: 0, assigned_to_groups: 0 };
  return {
    totalOffers: kpi.total_offers,
    totalStudents: kpi.total_students,
    totalCompanies: kpi.total_companies,
    assignedToGroups: kpi.assigned_to_groups,
    unassignedStudents: kpi.total_offers - kpi.assigned_to_groups,
    branchWiseCount: branchRes.rows,
  };
};

// ---- Set-Based Bulk Marks, Weekly Reports, and Student Imports (Performance Upgrade #2) ----

const findActiveMarksByUids = async (year, uids, field) => {
  if (!uids.length) return [];
  const col = FIELD_TO_COLUMN[field];
  const { rows } = await query(
    `SELECT uid, ${col} AS val
     FROM portal.internships
     WHERE year = $1 AND deleted_at IS NULL AND uid = ANY($2::text[])`,
    [String(year), uids],
  );
  return rows;
};

const bulkUpdateSingleMarkByUids = async (year, field, changes) => {
  if (!changes.length) return;
  const col = FIELD_TO_COLUMN[field];
  const uids = changes.map((c) => c.uid);
  const vals = changes.map((c) => c.to);
  await query(
    `UPDATE portal.internships i
     SET ${col} = u.val, updated_at = now()
     FROM UNNEST($2::text[], $3::double precision[]) AS u(uid, val)
     WHERE i.year = $1 AND i.deleted_at IS NULL AND i.uid = u.uid`,
    [String(year), uids, vals],
  );
};

const bulkUpsertWeeklyReportSheet = async (year, updatesByUid) => {
  if (!updatesByUid.length) return { updated: 0, notFoundUids: [] };
  const y = String(year);
  return withTransaction(async (tx) => {
    const uids = updatesByUid.map((u) => u.uid);
    const { rows: found } = await tx.query(
      `SELECT id, uid FROM portal.internships
       WHERE year = $1 AND deleted_at IS NULL AND uid = ANY($2::text[])`,
      [y, uids],
    );
    const idByUid = new Map(found.map((r) => [r.uid, r.id]));
    const notFoundUids = [];
    const sIds = [];
    const wks = [];
    const sums = [];
    const touchedIds = [];

    for (const item of updatesByUid) {
      const sid = idByUid.get(item.uid);
      if (!sid) {
        notFoundUids.push(item.uid);
        continue;
      }
      touchedIds.push(sid);
      for (const [wk, text] of Object.entries(item.weekValues)) {
        sIds.push(sid);
        wks.push(Number(wk));
        sums.push(String(text));
      }
    }

    if (sIds.length > 0) {
      await tx.query(
        `INSERT INTO portal.weekly_reports (year, student_id, week, summary, updated_at)
         SELECT $1, u.sid, u.wk, u.summary, now()
         FROM UNNEST($2::text[], $3::int[], $4::text[]) AS u(sid, wk, summary)
         ON CONFLICT (year, student_id, week) DO UPDATE
           SET summary = EXCLUDED.summary, updated_at = now()`,
        [y, sIds, wks, sums],
      );
    }

    if (touchedIds.length > 0) {
      await tx.query(
        `UPDATE portal.internships i
         SET weekly_reports_completed = COALESCE((
           SELECT count(*)::int FROM portal.weekly_reports wr
           WHERE wr.year = $1 AND wr.student_id = i.id AND btrim(wr.summary) <> ''
         ), 0),
         updated_at = now()
         WHERE i.year = $1 AND i.id = ANY($2::text[])`,
        [y, touchedIds],
      );
    }

    return { updated: touchedIds.length, notFoundUids };
  }, { year: y });
};

const loadStudentsForImportPlan = async (year, uids, client = null) => {
  if (!uids.length) return { active: [], binnedUids: [] };
  const { rows } = await query(
    `SELECT * FROM portal.internships
     WHERE year = $1 AND uid = ANY($2::text[])`,
    [String(year), uids],
    client,
  );
  const active = [];
  const binnedUids = [];
  for (const r of rows) {
    if (r.deleted_at) binnedUids.push(r.uid);
    else active.push(hydrateInternshipRow(r));
  }
  return { active, binnedUids };
};

const applyStudentImportPlanTx = async (year, { plan, mode, createdBy }, client) => {
  const y = String(year);
  await ensureAcademicYear(y, client);

  const insertedIds = [];
  for (const item of plan.toInsert) {
    // eslint-disable-next-line no-await-in-loop
    const created = await createInternship(y, { internshipType: '8th Sem', ...item.values }, client);
    insertedIds.push(created._id);
  }

  for (const item of plan.toUpdate) {
    const sets = ['updated_at = now()'];
    const params = [y, item._id];
    for (const { field, to } of item.writes) {
      const col = FIELD_TO_COLUMN[field];
      if (!col) continue;
      params.push(to instanceof Date ? to.toISOString() : to);
      sets.push(`${col} = $${params.length}`);
    }
    if (sets.length > 1) {
      // eslint-disable-next-line no-await-in-loop
      await client.query(
        `UPDATE portal.internships SET ${sets.join(', ')}
         WHERE year = $1 AND id = $2 AND deleted_at IS NULL`,
        params,
      );
    }
  }

  const counts = {
    inserted: insertedIds.length,
    updated: plan.toUpdate.length,
    unchanged: plan.unchanged.length,
    skipped: plan.changedButSkipped.length + plan.inRecycleBin.length + plan.errors.length,
  };

  const batchId = generateObjectId();
  const { rows: batchRows } = await client.query(
    `INSERT INTO portal.import_batches (year, id, created_by, mode, counts)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING *`,
    [y, batchId, createdBy || 'unknown', mode, JSON.stringify(counts)],
  );

  if (insertedIds.length > 0) {
    const positions = insertedIds.map((_, idx) => idx);
    await client.query(
      `INSERT INTO portal.import_changes (year, batch_id, position, student_id, uid, change_type, diffs)
       SELECT $1, $2, u.pos, u.sid, '', 'insert', NULL
       FROM UNNEST($3::int[], $4::text[]) AS u(pos, sid)`,
      [y, batchId, positions, insertedIds],
    );
  }

  for (let i = 0; i < plan.toUpdate.length; i += 1) {
    const u = plan.toUpdate[i];
    // eslint-disable-next-line no-await-in-loop
    await client.query(
      `INSERT INTO portal.import_changes (year, batch_id, position, student_id, uid, change_type, diffs)
       VALUES ($1, $2, $3, $4, $5, 'update', $6::jsonb)`,
      [y, batchId, i, u._id, u.uid, JSON.stringify(u.writes)],
    );
  }

  return {
    counts,
    batch: {
      _id: batchRows[0].id,
      createdBy: batchRows[0].created_by,
      mode: batchRows[0].mode,
      counts: batchRows[0].counts,
      undoneAt: batchRows[0].undone_at,
      undoneBy: batchRows[0].undone_by,
      createdAt: batchRows[0].created_at,
    },
  };
};

const getLatestImportBatch = async (year, { includeChanges = false, client = null } = {}) => {
  const y = String(year);
  const { rows } = await query(
    `SELECT * FROM portal.import_batches
     WHERE year = $1
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [y],
    client,
  );
  if (!rows[0]) return null;
  const b = rows[0];
  const base = {
    _id: b.id,
    createdBy: b.created_by,
    mode: b.mode,
    counts: b.counts,
    undoneAt: b.undone_at,
    undoneBy: b.undone_by,
    createdAt: b.created_at,
  };
  if (!includeChanges) return base;

  const { rows: chRows } = await query(
    `SELECT * FROM portal.import_changes
     WHERE year = $1 AND batch_id = $2
     ORDER BY change_type ASC, position ASC`,
    [y, b.id],
    client,
  );
  base.insertedIds = chRows.filter((c) => c.change_type === 'insert').map((c) => c.student_id);
  base.updates = chRows.filter((c) => c.change_type === 'update').map((c) => ({
    internshipId: c.student_id,
    uid: c.uid,
    diffs: c.diffs || [],
  }));
  return base;
};

const undoLatestImportBatchTx = async (year, rawBatchId, actor) => {
  const batchId = normalizeObjectId(String(rawBatchId || ''));
  if (!batchId) return { badId: true };
  const y = String(year);

  return withTransaction(async (tx) => {
    // Lock latest batch row to serialize concurrent undo attempts
    const { rows: lockRows } = await tx.query(
      `SELECT id, undone_at FROM portal.import_batches
       WHERE year = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 1
       FOR UPDATE`,
      [y],
    );
    if (!lockRows[0] || lockRows[0].id !== batchId) {
      return { error: 'Only the most recent import can be undone.' };
    }
    if (lockRows[0].undone_at) {
      return { error: 'This import has already been undone.' };
    }

    const latest = await getLatestImportBatch(y, { includeChanges: true, client: tx });

    let removedCount = 0;
    if (latest.insertedIds.length > 0) {
      const remRes = await tx.query(
        `UPDATE portal.internships
         SET deleted_at = now(), deleted_by = $3, updated_at = now()
         WHERE year = $1 AND id = ANY($2::text[]) AND deleted_at IS NULL`,
        [y, latest.insertedIds, `undo import (${actor})`],
      );
      removedCount = remRes.rowCount;
    }

    const updateIds = latest.updates.map((u) => u.internshipId);
    const { rows: currentRows } = updateIds.length > 0
      ? await tx.query(
        'SELECT * FROM portal.internships WHERE year = $1 AND id = ANY($2::text[]) AND deleted_at IS NULL FOR UPDATE',
        [y, updateIds],
      )
      : { rows: [] };
    const byId = new Map(currentRows.map((r) => [r.id, hydrateInternshipRow(r)]));

    let reverted = 0;
    const conflicts = [];
    for (const update of latest.updates) {
      const doc = byId.get(String(update.internshipId));
      if (!doc) {
        conflicts.push(`${update.uid}: no longer exists`);
        continue;
      }
      const sets = ['updated_at = now()'];
      const params = [y, doc._id];
      for (const { field, from, to } of update.diffs) {
        if (normalize(doc[field]) === normalize(to)) {
          const col = FIELD_TO_COLUMN[field];
          if (col) {
            params.push(from instanceof Date ? from.toISOString() : from);
            sets.push(`${col} = $${params.length}`);
          }
        } else {
          conflicts.push(`${update.uid}: ${field} was edited after the import, kept the newer value`);
        }
      }
      if (sets.length > 1) {
        // eslint-disable-next-line no-await-in-loop
        await tx.query(
          `UPDATE portal.internships SET ${sets.join(', ')} WHERE year = $1 AND id = $2`,
          params,
        );
        reverted += 1;
      }
    }

    await tx.query(
      'UPDATE portal.import_batches SET undone_at = now(), undone_by = $3 WHERE year = $1 AND id = $2',
      [y, batchId, actor],
    );

    return { removed: removedCount, reverted, conflicts };
  }, { year: y });
};

const listStudentImportHistory = async ({ year, studentId, uid, limit = 50 }) => {
  const { rows } = await query(
    `SELECT b.id, b.created_by, b.created_at, b.undone_at, ic.change_type, ic.diffs
     FROM portal.import_changes ic
     JOIN portal.import_batches b ON b.year = ic.year AND b.id = ic.batch_id
     WHERE ic.year = $1 AND (ic.student_id = $2 OR (ic.uid <> '' AND ic.uid = $3))
     ORDER BY b.created_at DESC
     LIMIT $4`,
    [String(year), String(studentId), String(uid), limit],
  );
  return rows.map((r) => ({
    createdAt: r.created_at,
    createdBy: r.created_by,
    undoneAt: r.undone_at,
    isUpdate: r.change_type === 'update',
    diffs: r.diffs || [],
  }));
};

module.exports = {
  ALLOWED_BRANCHES,
  ALLOWED_GENDERS,
  ALLOWED_TYPES,
  ALLOWED_PROFILES,
  FIELD_TO_COLUMN,
  castStudentRecord,
  hydrateInternshipRow,
  loadChildrenMaps,
  listInternships,
  findInternshipById,
  findInternshipByUid,
  createInternship,
  updateInternshipWithChanges,
  updateExtraField,
  updateStudentMarksById,
  listEvaluationOverview,
  listWeeklyReportsViewer,
  softDeleteInternship,
  listRecycleBin,
  restoreInternship,
  permanentDeleteInternship,
  saveStudentWeeklyReport,
  submitStudentDocument,
  listDocumentQueue,
  reviewStudentDocument,
  getSummaryStats,
  findActiveMarksByUids,
  bulkUpdateSingleMarkByUids,
  bulkUpsertWeeklyReportSheet,
  loadStudentsForImportPlan,
  applyStudentImportPlanTx,
  getLatestImportBatch,
  undoLatestImportBatchTx,
  listStudentImportHistory,
};
