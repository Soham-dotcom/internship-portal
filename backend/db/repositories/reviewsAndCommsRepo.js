const {
  generateObjectId,
  normalizeObjectId,
  query,
  ensureAcademicYear,
  withTransaction,
} = require('../connection');
const { mergePending, APPROVAL_FIELDS } = require('../../utils/changeRequests');
const { FIELD_TO_COLUMN } = require('./internshipsRepo');
const { withStandardizedCompany } = require('../../utils/companyNormalization');

// ---- Student Change Requests ----

const hydrateChangeRequest = (row) => {
  if (!row) return null;
  return {
    _id: row.id,
    studentId: row.student_id,
    uid: row.uid,
    studentName: row.student_name || '',
    fields: row.fields || {},
    status: row.status,
    submittedBy: row.submitted_by || '',
    submittedAt: row.submitted_at,
    decidedBy: row.decided_by || null,
    decidedAt: row.decided_at || null,
    note: row.note || '',
    applied: row.applied || [],
    conflicts: row.conflicts || [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const findLatestChangeRequest = async (year, rawStudentId, client = null) => {
  const sid = normalizeObjectId(String(rawStudentId || ''));
  if (!sid) return null;
  const { rows } = await query(
    `SELECT * FROM portal.change_requests
     WHERE year = $1 AND student_id = $2
     ORDER BY submitted_at DESC, id DESC
     LIMIT 1`,
    [String(year), sid],
    client,
  );
  return hydrateChangeRequest(rows[0]);
};

const findPendingChangeRequest = async (year, rawStudentId, client = null) => {
  const sid = normalizeObjectId(String(rawStudentId || ''));
  if (!sid) return null;
  const { rows } = await query(
    `SELECT * FROM portal.change_requests
     WHERE year = $1 AND student_id = $2 AND status = 'pending'
     LIMIT 1`,
    [String(year), sid],
    client,
  );
  return hydrateChangeRequest(rows[0]);
};

const findChangeRequestById = async (year, rawId, client = null) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;
  const { rows } = await query(
    'SELECT * FROM portal.change_requests WHERE year = $1 AND id = $2',
    [String(year), id],
    client,
  );
  return hydrateChangeRequest(rows[0]);
};

const countPendingChangeRequests = async (year, client = null) => {
  const { rows } = await query(
    "SELECT count(*)::int AS cnt FROM portal.change_requests WHERE year = $1 AND status = 'pending'",
    [String(year)],
    client,
  );
  return rows[0]?.cnt || 0;
};

const listChangeRequestsByStatus = async (year, status = 'pending', limit = 500) => {
  const { rows } = await query(
    `SELECT * FROM portal.change_requests
     WHERE year = $1 AND status = $2
     ORDER BY submitted_at ASC
     LIMIT $3`,
    [String(year), status, limit],
  );
  return rows.map(hydrateChangeRequest);
};

const saveStudentChangeRequest = async (year, { student, requested, by }) => {
  const y = String(year);
  return withTransaction(async (tx) => {
    await ensureAcademicYear(y, tx);
    // Lock student row so concurrent submissions by the same student serialize cleanly
    await tx.query(
      'SELECT id FROM portal.internships WHERE year = $1 AND id = $2 FOR UPDATE',
      [y, student._id],
    );

    const open = await findPendingChangeRequest(y, student._id, tx);
    const fields = mergePending(open?.fields, requested, student);

    if (!Object.keys(fields).length) {
      if (open) {
        await tx.query(
          "DELETE FROM portal.change_requests WHERE year = $1 AND id = $2 AND status = 'pending'",
          [y, open._id],
        );
      }
      return findLatestChangeRequest(y, student._id, tx);
    }

    if (open) {
      await tx.query(
        `UPDATE portal.change_requests
         SET fields = $3::jsonb, submitted_at = now(), submitted_by = $4, updated_at = now()
         WHERE year = $1 AND id = $2 AND status = 'pending'`,
        [y, open._id, JSON.stringify(fields), by],
      );
    } else {
      await tx.query(
        `INSERT INTO portal.change_requests (
          year, id, student_id, uid, student_name, fields, status, submitted_by, submitted_at
        ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'pending', $7, now())`,
        [y, generateObjectId(), student._id, student.uid, student.name || '', JSON.stringify(fields), by],
      );
    }

    return findLatestChangeRequest(y, student._id, tx);
  }, { year: y });
};

const approveChangeRequestTx = async (year, rawId, decidedBy) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return { badId: true };
  const y = String(year);

  return withTransaction(async (tx) => {
    const { rows } = await tx.query(
      'SELECT * FROM portal.change_requests WHERE year = $1 AND id = $2 FOR UPDATE',
      [y, id],
    );
    if (!rows[0]) return { notFound: true };
    const request = hydrateChangeRequest(rows[0]);
    if (request.status !== 'pending') return { alreadyDecided: true };

    const { rows: studentRows } = await tx.query(
      'SELECT * FROM portal.internships WHERE year = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE',
      [y, request.studentId],
    );
    const studentRow = studentRows[0] || null;

    const applied = [];
    const conflicts = [];

    const matchesStored = (colVal, expectedFrom) => {
      if (colVal instanceof Date || expectedFrom instanceof Date || (typeof expectedFrom === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(expectedFrom))) {
        const d1 = colVal ? new Date(colVal).getTime() : null;
        const d2 = expectedFrom ? new Date(expectedFrom).getTime() : null;
        return d1 === d2;
      }
      return (colVal ?? null) === (expectedFrom ?? null);
    };

    if (studentRow) {
      const updatesToApply = {};
      for (const [field, { from, to }] of Object.entries(request.fields || {})) {
        if (!APPROVAL_FIELDS.includes(field)) continue;
        const col = FIELD_TO_COLUMN[field];
        if (!col) continue;
        if (matchesStored(studentRow[col], from ?? null)) {
          updatesToApply[field] = to;
          applied.push({ field, from: from ?? null, to });
        } else {
          conflicts.push(field);
        }
      }

      if (Object.keys(updatesToApply).length > 0) {
        const withComp = withStandardizedCompany(updatesToApply);
        const sets = ['updated_at = now()'];
        const params = [y, request.studentId];
        for (const [f, v] of Object.entries(withComp)) {
          const col = FIELD_TO_COLUMN[f];
          if (!col) continue;
          params.push(v instanceof Date ? v.toISOString() : v);
          sets.push(`${col} = $${params.length}`);
        }
        await tx.query(
          `UPDATE portal.internships SET ${sets.join(', ')} WHERE year = $1 AND id = $2`,
          params,
        );
      }
    } else {
      for (const field of Object.keys(request.fields || {})) {
        if (APPROVAL_FIELDS.includes(field)) conflicts.push(field);
      }
    }

    await tx.query(
      `UPDATE portal.change_requests
       SET status = 'approved',
           decided_by = $3,
           decided_at = now(),
           applied = $4,
           conflicts = $5,
           updated_at = now()
       WHERE year = $1 AND id = $2`,
      [y, id, decidedBy, applied.map((c) => c.field), conflicts],
    );

    return { request, applied, conflicts };
  }, { year: y });
};

const rejectChangeRequestTx = async (year, rawId, { note, decidedBy }) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return { badId: true };
  const y = String(year);

  const existing = await findChangeRequestById(y, id);
  if (!existing) return { notFound: true };
  if (existing.status !== 'pending') return { alreadyDecided: true };

  const { rows } = await query(
    `UPDATE portal.change_requests
     SET status = 'rejected', note = $3, decided_by = $4, decided_at = now(), updated_at = now()
     WHERE year = $1 AND id = $2 AND status = 'pending'
     RETURNING *`,
    [y, id, note, decidedBy],
  );
  if (!rows[0]) return { alreadyDecided: true };
  return { request: hydrateChangeRequest(rows[0]) };
};

// ---- Notices ----

const hydrateNotice = (row) => {
  if (!row) return null;
  return {
    _id: row.id,
    title: row.title,
    body: row.body,
    audience: row.audience,
    branch: row.branch || null,
    createdBy: row.created_by,
    archivedAt: row.archived_at || null,
    archivedBy: row.archived_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const listAllNotices = async (year, limit = 200) => {
  const { rows } = await query(
    `SELECT * FROM portal.notices
     WHERE year = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [String(year), limit],
  );
  return rows.map(hydrateNotice);
};

const listActiveNoticesForRole = async (year, { role, studentBranch = null, limit = 50 }) => {
  const y = String(year);
  if (role === 'student') {
    const { rows } = await query(
      `SELECT id, title, body, audience, branch, created_at
       FROM portal.notices
       WHERE year = $1 AND archived_at IS NULL
         AND (
           audience = 'all'
           OR (audience = 'students' AND (branch IS NULL OR ($2::text IS NOT NULL AND branch = $2)))
         )
       ORDER BY created_at DESC
       LIMIT $3`,
      [y, studentBranch || null, limit],
    );
    return rows.map((r) => ({
      _id: r.id,
      title: r.title,
      body: r.body,
      audience: r.audience,
      branch: r.branch || null,
      createdAt: r.created_at,
    }));
  }

  const { rows } = await query(
    `SELECT id, title, body, audience, branch, created_at
     FROM portal.notices
     WHERE year = $1 AND archived_at IS NULL AND audience IN ('all', 'evaluators')
     ORDER BY created_at DESC
     LIMIT $2`,
    [y, limit],
  );
  return rows.map((r) => ({
    _id: r.id,
    title: r.title,
    body: r.body,
    audience: r.audience,
    branch: r.branch || null,
    createdAt: r.created_at,
  }));
};

const createNotice = async (year, { title, body, audience, branch = null, createdBy }) => {
  const y = String(year);
  await ensureAcademicYear(y);
  const { rows } = await query(
    `INSERT INTO portal.notices (year, id, title, body, audience, branch, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [y, generateObjectId(), title, body, audience, branch, createdBy],
  );
  return hydrateNotice(rows[0]);
};

const archiveNotice = async (year, rawId, archivedBy) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;
  const { rows } = await query(
    `UPDATE portal.notices
     SET archived_at = now(), archived_by = $3, updated_at = now()
     WHERE year = $1 AND id = $2 AND archived_at IS NULL
     RETURNING *`,
    [String(year), id, archivedBy],
  );
  return hydrateNotice(rows[0]);
};

// ---- Reminder Batches ----

const hydrateReminderBatch = (row, { includeEmails = false } = {}) => {
  if (!row) return null;
  const out = {
    _id: row.id,
    groups: row.groups || [],
    createdBy: row.created_by,
    total: row.total,
    sent: row.sent,
    failed: row.failed,
    failures: row.failures || [],
    status: row.status,
    finishedAt: row.finished_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includeEmails) out.remindedEmails = row.reminded_emails || [];
  return out;
};

const listRecentReminderBatches = async (year, sinceDate) => {
  const { rows } = await query(
    `SELECT total, reminded_emails
     FROM portal.reminder_batches
     WHERE year = $1 AND created_at > $2::timestamptz`,
    [String(year), sinceDate.toISOString()],
  );
  return rows.map((r) => ({
    total: r.total || 0,
    remindedEmails: r.reminded_emails || [],
  }));
};

const createReminderBatch = async (year, { groups, createdBy, total }) => {
  const y = String(year);
  await ensureAcademicYear(y);
  const { rows } = await query(
    `INSERT INTO portal.reminder_batches (year, id, groups, created_by, total)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [y, generateObjectId(), groups || [], createdBy, Number(total) || 0],
  );
  return hydrateReminderBatch(rows[0]);
};

const recordReminderSent = async (year, batchId, email) => {
  await query(
    `UPDATE portal.reminder_batches
     SET sent = sent + 1,
         reminded_emails = array_append(reminded_emails, $3),
         updated_at = now()
     WHERE year = $1 AND id = $2`,
    [String(year), batchId, email],
  );
};

const recordReminderFailure = async (year, batchId, failureObj, maxKept = 50) => {
  await query(
    `UPDATE portal.reminder_batches
     SET failed = failed + 1,
         failures = (
           SELECT COALESCE(jsonb_agg(elem), '[]'::jsonb)
           FROM (
             SELECT elem FROM jsonb_array_elements(failures || jsonb_build_array($3::jsonb)) WITH ORDINALITY t(elem, ord)
             ORDER BY ord ASC
             LIMIT $4
           ) sub
         ),
         updated_at = now()
     WHERE year = $1 AND id = $2`,
    [String(year), batchId, JSON.stringify(failureObj), maxKept],
  );
};

const finishReminderBatch = async (year, batchId, extra = {}) => {
  if (extra.failedAll !== undefined) {
    await query(
      `UPDATE portal.reminder_batches
       SET status = 'done', finished_at = now(), failed = $3, failures = $4::jsonb, updated_at = now()
       WHERE year = $1 AND id = $2`,
      [String(year), batchId, extra.failedAll, JSON.stringify(extra.failures || [])],
    );
    return;
  }
  await query(
    `UPDATE portal.reminder_batches
     SET status = 'done', finished_at = now(), updated_at = now()
     WHERE year = $1 AND id = $2`,
    [String(year), batchId],
  );
};

const listReminderBatches = async (year, limit = 20) => {
  const { rows } = await query(
    `SELECT * FROM portal.reminder_batches
     WHERE year = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [String(year), limit],
  );
  return rows.map((r) => hydrateReminderBatch(r));
};

const findReminderBatchById = async (year, rawId) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;
  const { rows } = await query(
    'SELECT * FROM portal.reminder_batches WHERE year = $1 AND id = $2',
    [String(year), id],
  );
  return hydrateReminderBatch(rows[0]);
};

module.exports = {
  hydrateChangeRequest,
  findLatestChangeRequest,
  findPendingChangeRequest,
  findChangeRequestById,
  countPendingChangeRequests,
  listChangeRequestsByStatus,
  saveStudentChangeRequest,
  approveChangeRequestTx,
  rejectChangeRequestTx,
  hydrateNotice,
  listAllNotices,
  listActiveNoticesForRole,
  createNotice,
  archiveNotice,
  listRecentReminderBatches,
  createReminderBatch,
  recordReminderSent,
  recordReminderFailure,
  finishReminderBatch,
  listReminderBatches,
  findReminderBatchById,
};

