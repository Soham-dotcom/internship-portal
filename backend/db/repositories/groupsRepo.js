const {
  generateObjectId,
  normalizeObjectId,
  query,
  ensureAcademicYear,
  withTransaction,
} = require('../connection');
const { hydrateInternshipRow, loadChildrenMaps } = require('./internshipsRepo');

// ---- Examiners (Internal Faculty & External Industry Evaluators) ----

const hydrateExaminer = (row) => {
  if (!row) return null;
  const hasGroup = Boolean(row.has_group);
  return {
    _id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone ?? undefined,
    isAssigned: hasGroup || Boolean(row.manual_assigned),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const EXAMINER_SELECT_SQL = `
  SELECT e.*,
    EXISTS (
      SELECT 1 FROM portal.group_examiners ge
      WHERE ge.year = e.year AND ge.kind = e.kind AND ge.examiner_id = e.id
    ) AS has_group
  FROM portal.examiners e
`;

const listExaminers = async (year, kind, { onlyUnassigned = false, client = null } = {}) => {
  const params = [String(year), kind];
  const extra = onlyUnassigned
    ? `AND NOT e.manual_assigned AND NOT EXISTS (
         SELECT 1 FROM portal.group_examiners ge
         WHERE ge.year = e.year AND ge.kind = e.kind AND ge.examiner_id = e.id
       )`
    : '';
  const { rows } = await query(
    `${EXAMINER_SELECT_SQL}
     WHERE e.year = $1 AND e.kind = $2 ${extra}
     ORDER BY e.name ASC`,
    params,
    client,
  );
  return rows.map(hydrateExaminer);
};

/**
 * Single-query examiner directory with group list and active student counts!
 */
const listExaminersWithGroupDetails = async (year, kind) => {
  const y = String(year);
  const { rows } = await query(
    `SELECT
       e.id, e.name, e.email, e.phone, e.manual_assigned,
       COALESCE(
         jsonb_agg(
           jsonb_build_object(
             '_id', eg.id,
             'name', eg.name,
             'studentCount', COALESCE(cnt.active_count, 0)
           ) ORDER BY eg.name
         ) FILTER (WHERE eg.id IS NOT NULL),
         '[]'::jsonb
       ) AS assigned_groups
     FROM portal.examiners e
     LEFT JOIN portal.group_examiners ge
       ON ge.year = e.year AND ge.kind = e.kind AND ge.examiner_id = e.id
     LEFT JOIN portal.evaluation_groups eg
       ON eg.year = ge.year AND eg.id = ge.group_id
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS active_count
       FROM portal.group_members gm
       JOIN portal.internships i ON i.year = gm.year AND i.id = gm.student_id
       WHERE gm.year = eg.year AND gm.group_id = eg.id AND i.deleted_at IS NULL
     ) cnt ON eg.id IS NOT NULL
     WHERE e.year = $1 AND e.kind = $2
     GROUP BY e.id, e.name, e.email, e.phone, e.manual_assigned
     ORDER BY e.name ASC`,
    [y, kind],
  );

  return rows.map((r) => {
    const assignedGroups = r.assigned_groups || [];
    return {
      _id: r.id,
      name: r.name,
      email: r.email,
      phone: r.phone ?? undefined,
      isAssigned: assignedGroups.length > 0 || Boolean(r.manual_assigned),
      assignedGroups,
      groupCount: assignedGroups.length,
      studentsHandled: assignedGroups.reduce((s, g) => s + (g.studentCount || 0), 0),
      type: kind,
    };
  });
};

const findExaminerById = async (year, kind, rawId, client = null) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;
  const { rows } = await query(
    `${EXAMINER_SELECT_SQL} WHERE e.year = $1 AND e.kind = $2 AND e.id = $3`,
    [String(year), kind, id],
    client,
  );
  return hydrateExaminer(rows[0]);
};

const findExaminerByEmailCaseInsensitive = async (year, kind, email, client = null) => {
  const em = String(email || '').trim().toLowerCase();
  if (!em) return null;
  const { rows } = await query(
    `${EXAMINER_SELECT_SQL} WHERE e.year = $1 AND e.kind = $2 AND lower(e.email) = $3 LIMIT 1`,
    [String(year), kind, em],
    client,
  );
  return hydrateExaminer(rows[0]);
};

const examinerEmailExistsAnyKind = async (year, email, excludeId = null, client = null) => {
  const em = String(email || '').trim().toLowerCase();
  const exId = excludeId ? normalizeObjectId(String(excludeId)) : null;
  const { rows } = await query(
    `SELECT 1 FROM portal.examiners
     WHERE year = $1 AND lower(email) = $2 AND ($3::text IS NULL OR id <> $3)
     LIMIT 1`,
    [String(year), em, exId],
    client,
  );
  return rows.length > 0;
};

const createExaminer = async (year, kind, { id: providedId, name, email, phone = '', isAssigned = false }, client = null) => {
  const y = String(year);
  await ensureAcademicYear(y, client);
  const id = providedId ? (normalizeObjectId(String(providedId)) || generateObjectId()) : generateObjectId();
  const { rows } = await query(
    `INSERT INTO portal.examiners (year, kind, id, name, email, phone, manual_assigned)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *, false AS has_group`,
    [y, kind, id, name, email, phone, Boolean(isAssigned)],
    client,
  );
  return hydrateExaminer(rows[0]);
};

const updateExaminer = async (year, kind, rawId, patch, client = null) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;
  const y = String(year);

  const existing = await findExaminerById(y, kind, id, client);
  if (!existing) return null;

  const sets = ['updated_at = now()'];
  const params = [y, kind, id];
  const add = (col, val) => {
    params.push(val);
    sets.push(`${col} = $${params.length}`);
  };

  if (patch.name !== undefined) add('name', patch.name);
  if (patch.email !== undefined) add('email', patch.email);
  if (patch.phone !== undefined) add('phone', patch.phone);
  if (patch.isAssigned !== undefined) {
    // Only allow manual false when no groups reference this examiner
    add('manual_assigned', Boolean(patch.isAssigned));
  }

  await query(
    `UPDATE portal.examiners SET ${sets.join(', ')}
     WHERE year = $1 AND kind = $2 AND id = $3`,
    params,
    client,
  );
  return findExaminerById(y, kind, id, client);
};

/**
 * Single-statement set-based upsert for mentor imports (Performance Upgrade #2):
 * returns exact inserted vs updated counts via `(xmax = 0)`!
 */
const bulkUpsertExaminers = async (year, kind, validMentors) => {
  if (!validMentors.length) return { inserted: 0, updated: 0 };
  const y = String(year);
  await ensureAcademicYear(y);

  // Deduplicate incoming rows by email (last wins, matching sequential upsert semantics)
  const deduped = new Map();
  let duplicateUpdates = 0;
  for (const m of validMentors) {
    const key = String(m.email).trim();
    if (deduped.has(key)) duplicateUpdates += 1;
    deduped.set(key, m);
  }
  const list = [...deduped.values()];

  const ids = list.map(() => generateObjectId());
  const names = list.map((m) => String(m.name));
  const emails = list.map((m) => String(m.email).trim());
  const phones = list.map((m) => (m.phone !== undefined && m.phone !== null ? String(m.phone) : null));
  const manuals = list.map((m) => Boolean(m.isAssigned));

  const { rows } = await query(
    `INSERT INTO portal.examiners (year, kind, id, name, email, phone, manual_assigned)
     SELECT $1, $2, u.id, u.name, u.email, u.phone, u.manual
     FROM UNNEST($3::text[], $4::text[], $5::text[], $6::text[], $7::boolean[])
       AS u(id, name, email, phone, manual)
     ON CONFLICT (year, kind, email) DO UPDATE
       SET name = EXCLUDED.name,
           phone = COALESCE(EXCLUDED.phone, portal.examiners.phone),
           manual_assigned = CASE WHEN EXCLUDED.manual_assigned THEN true ELSE portal.examiners.manual_assigned END,
           updated_at = now()
     RETURNING (xmax = 0) AS inserted`,
    [y, kind, ids, names, emails, phones, manuals],
  );

  const inserted = rows.filter((r) => r.inserted).length;
  const updated = (rows.length - inserted) + duplicateUpdates;
  return { inserted, updated };
};

const deleteAllExaminersOfKind = async (year, kind) => {
  const y = String(year);
  return withTransaction(async (tx) => {
    const unlinked = await tx.query(
      'DELETE FROM portal.group_examiners WHERE year = $1 AND kind = $2',
      [y, kind],
    );
    const deleted = await tx.query(
      'DELETE FROM portal.examiners WHERE year = $1 AND kind = $2',
      [y, kind],
    );
    return { deletedCount: deleted.rowCount, groupsUpdated: unlinked.rowCount };
  }, { year: y });
};

const listGroupsAssignedToExaminer = async (year, kind, rawExaminerId) => {
  const id = normalizeObjectId(String(rawExaminerId || ''));
  if (!id) return [];
  const { rows } = await query(
    `SELECT eg.id, eg.name
     FROM portal.group_examiners ge
     JOIN portal.evaluation_groups eg ON eg.year = ge.year AND eg.id = ge.group_id
     WHERE ge.year = $1 AND ge.kind = $2 AND ge.examiner_id = $3
     ORDER BY eg.name ASC`,
    [String(year), kind, id],
  );
  return rows.map((r) => ({ _id: r.id, name: r.name }));
};

const listAssignedExaminerGroupPairs = async (year, kind) => {
  const { rows } = await query(
    `SELECT eg.id AS group_id, eg.name AS group_name, e.name AS mentor_name
     FROM portal.group_examiners ge
     JOIN portal.evaluation_groups eg ON eg.year = ge.year AND eg.id = ge.group_id
     JOIN portal.examiners e ON e.year = ge.year AND e.kind = ge.kind AND e.id = ge.examiner_id
     WHERE ge.year = $1 AND ge.kind = $2`,
    [String(year), kind],
  );
  return rows;
};

const deleteExaminerById = async (year, kind, rawId) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return false;
  const res = await query(
    'DELETE FROM portal.examiners WHERE year = $1 AND kind = $2 AND id = $3',
    [String(year), kind, id],
  );
  return res.rowCount === 1;
};

const findGroupForStudentId = async (year, rawStudentId, client = null) => {
  const sid = normalizeObjectId(String(rawStudentId || ''));
  if (!sid) return null;
  const { rows } = await query(
    `SELECT eg.id, eg.name,
            ge_ext.examiner_id AS external_mentor_id,
            ge_int.examiner_id AS internal_mentor_id
     FROM portal.group_members gm
     JOIN portal.evaluation_groups eg ON eg.year = gm.year AND eg.id = gm.group_id
     LEFT JOIN portal.group_examiners ge_ext
       ON ge_ext.year = eg.year AND ge_ext.group_id = eg.id AND ge_ext.kind = 'external'
     LEFT JOIN portal.group_examiners ge_int
       ON ge_int.year = eg.year AND ge_int.group_id = eg.id AND ge_int.kind = 'internal'
     WHERE gm.year = $1 AND gm.student_id = $2
     LIMIT 1`,
    [String(year), sid],
    client,
  );
  if (!rows[0]) return null;
  return {
    _id: rows[0].id,
    name: rows[0].name,
    externalMentor: rows[0].external_mentor_id || null,
    internalMentor: rows[0].internal_mentor_id || null,
  };
};

// ---- Evaluation Groups ----

const loadGroupsHydrated = async (year, {
  groupId = null,
  examinerFilter = null,
  populateStudents = true,
  populateMentors = true,
  includeStudentChildren = false,
  client = null,
} = {}) => {
  const y = String(year);
  const conditions = ['eg.year = $1'];
  const params = [y];

  if (groupId) {
    const gid = normalizeObjectId(String(groupId));
    if (!gid) return [];
    params.push(gid);
    conditions.push(`eg.id = $${params.length}`);
  }

  if (examinerFilter) {
    params.push(examinerFilter.kind, examinerFilter.examinerId);
    conditions.push(`EXISTS (
      SELECT 1 FROM portal.group_examiners ge_f
      WHERE ge_f.year = eg.year AND ge_f.group_id = eg.id
        AND ge_f.kind = $${params.length - 1} AND ge_f.examiner_id = $${params.length}
    )`);
  }

  const { rows: groupRows } = await query(
    `SELECT eg.*,
       ge_ext.examiner_id AS external_mentor_id,
       ge_int.examiner_id AS internal_mentor_id
     FROM portal.evaluation_groups eg
     LEFT JOIN portal.group_examiners ge_ext
       ON ge_ext.year = eg.year AND ge_ext.group_id = eg.id AND ge_ext.kind = 'external'
     LEFT JOIN portal.group_examiners ge_int
       ON ge_int.year = eg.year AND ge_int.group_id = eg.id AND ge_int.kind = 'internal'
     WHERE ${conditions.join(' AND ')}
     ORDER BY eg.name ASC, eg.id ASC`,
    params,
    client,
  );
  if (!groupRows.length) return [];

  const gids = groupRows.map((g) => g.id);

  const [memberRes, subRes, extRes, intRes] = await Promise.all([
    query(
      `SELECT gm.group_id, gm.student_id, gm.position, i.*,
              gm.group_id AS assigned_group, eg.name AS assigned_group_name
       FROM portal.group_members gm
       JOIN portal.evaluation_groups eg ON eg.year = gm.year AND eg.id = gm.group_id
       JOIN portal.internships i ON i.year = gm.year AND i.id = gm.student_id
       WHERE gm.year = $1 AND gm.group_id = ANY($2::text[]) AND i.deleted_at IS NULL
       ORDER BY gm.position ASC`,
      [y, gids],
      client,
    ),
    query(
      `SELECT group_id, field, submitted_by, submitted_at
       FROM portal.marks_submissions
       WHERE year = $1 AND group_id = ANY($2::text[])`,
      [y, gids],
      client,
    ),
    populateMentors
      ? query(
        `${EXAMINER_SELECT_SQL}
         WHERE e.year = $1 AND e.kind = 'external'
           AND e.id = ANY($2::text[])`,
        [y, [...new Set(groupRows.map((g) => g.external_mentor_id).filter(Boolean))]],
        client,
      )
      : Promise.resolve({ rows: [] }),
    populateMentors
      ? query(
        `${EXAMINER_SELECT_SQL}
         WHERE e.year = $1 AND e.kind = 'internal'
           AND e.id = ANY($2::text[])`,
        [y, [...new Set(groupRows.map((g) => g.internal_mentor_id).filter(Boolean))]],
        client,
      )
      : Promise.resolve({ rows: [] }),
  ]);

  let childMaps = { weeklyMap: new Map(), docsMap: new Map() };
  if (populateStudents && includeStudentChildren) {
    const sIds = [...new Set(memberRes.rows.map((r) => r.student_id))];
    childMaps = await loadChildrenMaps(y, sIds, { client });
  }

  const extById = new Map(extRes.rows.map((r) => [r.id, hydrateExaminer(r)]));
  const intById = new Map(intRes.rows.map((r) => [r.id, hydrateExaminer(r)]));

  const membersByGroup = new Map();
  for (const m of memberRes.rows) {
    if (!membersByGroup.has(m.group_id)) membersByGroup.set(m.group_id, []);
    membersByGroup.get(m.group_id).push(
      populateStudents ? hydrateInternshipRow(m, childMaps) : m.student_id,
    );
  }

  const subsByGroup = new Map();
  for (const s of subRes.rows) {
    if (!subsByGroup.has(s.group_id)) subsByGroup.set(s.group_id, []);
    subsByGroup.get(s.group_id).push({
      field: s.field,
      submittedBy: s.submitted_by,
      submittedAt: s.submitted_at,
    });
  }

  return groupRows.map((g) => ({
    _id: g.id,
    name: g.name,
    externalMentor: populateMentors
      ? (g.external_mentor_id ? extById.get(g.external_mentor_id) || null : null)
      : (g.external_mentor_id || null),
    internalMentor: populateMentors
      ? (g.internal_mentor_id ? intById.get(g.internal_mentor_id) || null : null)
      : (g.internal_mentor_id || null),
    students: membersByGroup.get(g.id) || [],
    mailSent: Boolean(g.mail_sent),
    mailSentAt: g.mail_sent_at || null,
    marksSubmissions: subsByGroup.get(g.id) || [],
    createdAt: g.created_at,
    updatedAt: g.updated_at,
  }));
};

const createGroup = async (year, {
  id: providedId,
  name,
  students = [],
  externalMentor = null,
  internalMentor = null,
  mailSent = false,
  mailSentAt = null,
  marksSubmissions = [],
}, client = null) => {
  const y = String(year);
  return withTransaction(async (tx) => {
    await ensureAcademicYear(y, tx);
    const gid = providedId ? (normalizeObjectId(String(providedId)) || generateObjectId()) : generateObjectId();

    await tx.query(
      `INSERT INTO portal.evaluation_groups (year, id, name, mail_sent, mail_sent_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [y, gid, name, Boolean(mailSent), mailSentAt ? new Date(mailSentAt).toISOString() : null],
    );

    if (externalMentor) {
      const extId = normalizeObjectId(String(externalMentor._id || externalMentor));
      if (extId) {
        await tx.query(
          `INSERT INTO portal.group_examiners (year, group_id, kind, examiner_id)
           VALUES ($1, $2, 'external', $3)`,
          [y, gid, extId],
        );
      }
    }
    if (internalMentor) {
      const intId = normalizeObjectId(String(internalMentor._id || internalMentor));
      if (intId) {
        await tx.query(
          `INSERT INTO portal.group_examiners (year, group_id, kind, examiner_id)
           VALUES ($1, $2, 'internal', $3)`,
          [y, gid, intId],
        );
      }
    }

    const sIds = students.map((s) => normalizeObjectId(String(s?._id || s))).filter(Boolean);
    if (sIds.length > 0) {
      const positions = sIds.map((_, idx) => idx);
      await tx.query(
        `INSERT INTO portal.group_members (year, group_id, student_id, position)
         SELECT $1, $2, u.sid, u.pos
         FROM UNNEST($3::text[], $4::int[]) AS u(sid, pos)`,
        [y, gid, sIds, positions],
      );
    }

    for (const sub of marksSubmissions) {
      // eslint-disable-next-line no-await-in-loop
      await tx.query(
        `INSERT INTO portal.marks_submissions (year, group_id, field, submitted_by, submitted_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [y, gid, sub.field, sub.submittedBy, new Date(sub.submittedAt || Date.now()).toISOString()],
      );
    }

    const loaded = await loadGroupsHydrated(y, { groupId: gid, populateStudents: false, populateMentors: false, client: tx });
    return loaded[0];
  }, { year: y, client });
};

const submitGroupMarksAtomic = async (year, groupId, componentsToSubmit, submittedBy) => {
  const y = String(year);
  const gid = normalizeObjectId(String(groupId || ''));
  if (!gid || !componentsToSubmit.length) return null;

  return withTransaction(async (tx) => {
    const existing = await tx.query(
      `SELECT 1 FROM portal.marks_submissions
       WHERE year = $1 AND group_id = $2 AND field = ANY($3::text[])
       FOR UPDATE`,
      [y, gid, componentsToSubmit],
    );
    if (existing.rows.length > 0) return { conflict: true };

    const now = new Date().toISOString();
    await tx.query(
      `INSERT INTO portal.marks_submissions (year, group_id, field, submitted_by, submitted_at)
       SELECT $1, $2, unnest($3::text[]), $4, $5::timestamptz`,
      [y, gid, componentsToSubmit, submittedBy, now],
    );
    return { submittedAt: new Date(now) };
  }, { year: y });
};

const reopenGroupMarksComponent = async (year, groupId, field) => {
  const gid = normalizeObjectId(String(groupId || ''));
  if (!gid) return { badId: true };
  const y = String(year);

  const grp = await query('SELECT name FROM portal.evaluation_groups WHERE year = $1 AND id = $2', [y, gid]);
  if (!grp.rows[0]) return { notFound: true };

  const del = await query(
    'DELETE FROM portal.marks_submissions WHERE year = $1 AND group_id = $2 AND field = $3',
    [y, gid, field],
  );
  return { groupName: grp.rows[0].name, removed: del.rowCount > 0 };
};

const markGroupMailSent = async (year, groupId) => {
  const gid = normalizeObjectId(String(groupId || ''));
  const now = new Date();
  await query(
    `UPDATE portal.evaluation_groups
     SET mail_sent = true, mail_sent_at = $3, updated_at = now()
     WHERE year = $1 AND id = $2`,
    [String(year), gid, now.toISOString()],
  );
  return now;
};

module.exports = {
  hydrateExaminer,
  listExaminers,
  listExaminersWithGroupDetails,
  findExaminerById,
  findExaminerByEmailCaseInsensitive,
  examinerEmailExistsAnyKind,
  createExaminer,
  updateExaminer,
  bulkUpsertExaminers,
  deleteAllExaminersOfKind,
  listGroupsAssignedToExaminer,
  listAssignedExaminerGroupPairs,
  deleteExaminerById,
  findGroupForStudentId,
  loadGroupsHydrated,
  createGroup,
  submitGroupMarksAtomic,
  reopenGroupMarksComponent,
  markGroupMailSent,
};
