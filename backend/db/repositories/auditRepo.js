const { generateObjectId, normalizeObjectId, query } = require('../connection');

const extractTargetUids = (details) => {
  if (!details || typeof details !== 'object') return [];
  const set = new Set();
  if (typeof details.uid === 'string' && details.uid.trim()) set.add(details.uid.trim());
  if (Array.isArray(details.changes)) {
    for (const c of details.changes) {
      if (c && typeof c.uid === 'string' && c.uid.trim()) set.add(c.uid.trim());
    }
  }
  return [...set];
};

const hydrateAuditLog = (row) => {
  if (!row) return null;
  return {
    _id: row.id,
    actorId: row.actor_id,
    actorUsername: row.actor_username,
    actorRole: row.actor_role,
    action: row.action,
    method: row.method,
    path: row.path,
    year: row.year,
    statusCode: row.status_code,
    success: row.success,
    details: row.details || {},
    ip: row.ip,
    userAgent: row.user_agent,
    createdAt: row.created_at,
  };
};

const createAuditLog = async (entry, client = null) => {
  const id = entry._id ? (normalizeObjectId(String(entry._id)) || generateObjectId()) : generateObjectId();
  const details = entry.details && typeof entry.details === 'object' ? entry.details : {};
  const targetUids = extractTargetUids(details);
  const targetInternshipId = typeof details.internshipId === 'string' && details.internshipId.trim()
    ? details.internshipId.trim()
    : null;

  const { rows } = await query(
    `INSERT INTO portal.audit_logs (
      id, actor_id, actor_username, actor_role, action, method, path, year,
      status_code, success, details, target_uids, target_internship_id, ip, user_agent, created_at
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,COALESCE($16::timestamptz, now())
    ) RETURNING *`,
    [
      id,
      entry.actorId ? String(entry.actorId) : null,
      String(entry.actorUsername || 'unknown'),
      String(entry.actorRole || 'unknown'),
      String(entry.action),
      String(entry.method || ''),
      String(entry.path || ''),
      String(entry.year || ''),
      Number(entry.statusCode) || 0,
      Boolean(entry.success),
      JSON.stringify(details),
      targetUids,
      targetInternshipId,
      String(entry.ip || ''),
      String(entry.userAgent || ''),
      entry.createdAt ? new Date(entry.createdAt).toISOString() : null,
    ],
    client,
  );
  return hydrateAuditLog(rows[0]);
};

/**
 * Single-query paginated audit log search using GIN target_uids + pg_trgm + COUNT(*) OVER()
 * (Performance Upgrade #4).
 */
const listAuditLogs = async ({
  year,
  action = '',
  actor = '',
  uid = '',
  from = null,
  to = null,
  page = 1,
  limit = 50,
} = {}) => {
  const conditions = ['a.year = ANY($1::text[])'];
  const params = [[String(year || ''), '']];

  const act = String(action || '').trim();
  if (act) {
    const escaped = act.replace(/[%_\\]/g, '\\$&');
    params.push(`${escaped}%`);
    conditions.push(`a.action ILIKE $${params.length} ESCAPE '\\'`);
  }

  const actorTrim = String(actor || '').trim();
  if (actorTrim) {
    const escaped = actorTrim.replace(/[%_\\]/g, '\\$&');
    params.push(`%${escaped}%`);
    conditions.push(`a.actor_username ILIKE $${params.length} ESCAPE '\\'`);
  }

  const uidTrim = String(uid || '').trim();
  if (uidTrim) {
    params.push(uidTrim);
    conditions.push(`a.target_uids @> ARRAY[$${params.length}]::text[]`);
  }

  if (from && !Number.isNaN(from.getTime())) {
    params.push(from.toISOString());
    conditions.push(`a.created_at >= $${params.length}::timestamptz`);
  }
  if (to && !Number.isNaN(to.getTime())) {
    const endOfDay = new Date(to.getTime() + 24 * 60 * 60 * 1000 - 1);
    params.push(endOfDay.toISOString());
    conditions.push(`a.created_at <= $${params.length}::timestamptz`);
  }

  const offset = (Math.max(1, page) - 1) * limit;
  params.push(limit, offset);

  const sql = `
    SELECT a.*, COUNT(*) OVER()::int AS total_count
    FROM portal.audit_logs a
    WHERE ${conditions.join(' AND ')}
    ORDER BY a.created_at DESC
    LIMIT $${params.length - 1} OFFSET $${params.length}
  `;
  const { rows } = await query(sql, params);
  if (rows.length === 0 && offset > 0) {
    const countRes = await query(
      `SELECT count(*)::int AS cnt FROM portal.audit_logs a WHERE ${conditions.join(' AND ')}`,
      params.slice(0, -2),
    );
    return { total: countRes.rows[0]?.cnt || 0, entries: [] };
  }

  return {
    total: rows[0]?.total_count || 0,
    entries: rows.map(hydrateAuditLog),
  };
};

const listDistinctAuditActions = async (year) => {
  const { rows } = await query(
    `SELECT DISTINCT action
     FROM portal.audit_logs
     WHERE year = ANY($1::text[])
     ORDER BY action ASC`,
    [[String(year || ''), '']],
  );
  return rows.map((r) => r.action);
};

/**
 * O(log N) indexed per-student history lookup via target_internship_id and GIN target_uids.
 */
const listStudentAuditHistory = async ({ year, internshipId, uid, limit = 200 }) => {
  const { rows } = await query(
    `SELECT *
     FROM portal.audit_logs
     WHERE year = $1
       AND success = true
       AND (target_internship_id = $2 OR target_uids @> ARRAY[$3]::text[])
     ORDER BY created_at DESC
     LIMIT $4`,
    [String(year), String(internshipId), String(uid), limit],
  );
  return rows.map(hydrateAuditLog);
};

module.exports = {
  hydrateAuditLog,
  createAuditLog,
  listAuditLogs,
  listDistinctAuditActions,
  listStudentAuditHistory,
};

