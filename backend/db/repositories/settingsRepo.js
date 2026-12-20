const {
  generateObjectId,
  normalizeObjectId,
  query,
  ensureAcademicYear,
  yearSettingsCache,
  getCached,
  setCached,
  invalidateYearSettingsCache,
} = require('../connection');
const { DEFAULT_SETTINGS } = require('../../utils/evaluationSettings');

// ---- Year Settings (with 5s cache + instant invalidation on write) ----

const DEFAULT_YEAR_SETTINGS = () => ({
  key: 'default',
  locked: false,
  lockedAt: null,
  lockedBy: null,
  lockReason: '',
  resultsPublishedAt: null,
  resultsPublishedBy: null,
  deadlines: {},
  openWeeks: [],
  marksLocks: [],
});

const hydrateYearSettings = (row) => {
  if (!row) return DEFAULT_YEAR_SETTINGS();
  return {
    _id: row.id,
    key: 'default',
    locked: Boolean(row.locked),
    lockedAt: row.locked_at || null,
    lockedBy: row.locked_by || null,
    lockReason: row.lock_reason || '',
    resultsPublishedAt: row.results_published_at || null,
    resultsPublishedBy: row.results_published_by || null,
    deadlines: row.deadlines || {},
    openWeeks: Array.isArray(row.open_weeks) ? row.open_weeks.map(Number) : [],
    marksLocks: Array.isArray(row.marks_locks)
      ? row.marks_locks.map((l) => ({
        ...l,
        lockedAt: l.lockedAt ? new Date(l.lockedAt) : null,
      }))
      : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const getYearSettings = async (year, { bypassCache = false, client = null } = {}) => {
  const y = String(year || '');
  if (!y) return DEFAULT_YEAR_SETTINGS();

  if (!bypassCache && !client) {
    const cached = getCached(yearSettingsCache, y);
    if (cached !== undefined) return cached;
  }

  const { rows } = await query('SELECT * FROM portal.year_settings WHERE year = $1', [y], client);
  const hydrated = hydrateYearSettings(rows[0]);
  if (!client) setCached(yearSettingsCache, y, hydrated);
  return hydrated;
};

const ensureYearSettingsRow = async (year, client = null) => {
  const y = String(year);
  await ensureAcademicYear(y, client);
  await query(
    `INSERT INTO portal.year_settings (year, id)
     VALUES ($1, $2)
     ON CONFLICT (year) DO NOTHING`,
    [y, generateObjectId()],
    client,
  );
};

const setYearLock = async (year, { locked, lockedBy = null, lockReason = '' }, client = null) => {
  const y = String(year);
  await ensureYearSettingsRow(y, client);
  const { rows } = await query(
    `UPDATE portal.year_settings
     SET locked = $2,
         locked_at = $3,
         locked_by = $4,
         lock_reason = $5,
         updated_at = now()
     WHERE year = $1
     RETURNING *`,
    [
      y,
      Boolean(locked),
      locked ? new Date().toISOString() : null,
      locked ? lockedBy : null,
      locked ? (lockReason || '') : '',
    ],
    client,
  );
  invalidateYearSettingsCache(y);
  return hydrateYearSettings(rows[0]);
};

const setMarksComponentLock = async (year, { field, locked, lockedBy }, client = null) => {
  const y = String(year);
  await ensureYearSettingsRow(y, client);
  const current = await getYearSettings(y, { bypassCache: true, client });
  const existing = (current.marksLocks || []).filter((l) => l.field !== field);
  const nextLocks = locked
    ? [...current.marksLocks.filter((l) => l.field === field), ...(current.marksLocks.some((l) => l.field === field) ? [] : [{ field, lockedAt: new Date().toISOString(), lockedBy }])]
    : existing;

  const { rows } = await query(
    `UPDATE portal.year_settings
     SET marks_locks = $2::jsonb, updated_at = now()
     WHERE year = $1
     RETURNING *`,
    [y, JSON.stringify(nextLocks)],
    client,
  );
  invalidateYearSettingsCache(y);
  return hydrateYearSettings(rows[0]);
};

const setOpenWeek = async (year, { week, open }, client = null) => {
  const y = String(year);
  await ensureYearSettingsRow(y, client);
  const sql = open
    ? `UPDATE portal.year_settings
       SET open_weeks = (SELECT ARRAY(SELECT DISTINCT unnest(array_append(open_weeks, $2)) ORDER BY 1)),
           updated_at = now()
       WHERE year = $1
       RETURNING *`
    : `UPDATE portal.year_settings
       SET open_weeks = array_remove(open_weeks, $2),
           updated_at = now()
       WHERE year = $1
       RETURNING *`;
  const { rows } = await query(sql, [y, Number(week)], client);
  invalidateYearSettingsCache(y);
  return hydrateYearSettings(rows[0]);
};

const updateYearDeadlines = async (year, { set = {}, unset = [] }, client = null) => {
  const y = String(year);
  await ensureYearSettingsRow(y, client);
  const current = await getYearSettings(y, { bypassCache: true, client });
  const next = { ...(current.deadlines || {}) };
  for (const [k, d] of Object.entries(set)) {
    next[k] = d instanceof Date ? d.toISOString() : d;
  }
  for (const k of unset) {
    delete next[k];
  }
  const { rows } = await query(
    `UPDATE portal.year_settings
     SET deadlines = $2::jsonb, updated_at = now()
     WHERE year = $1
     RETURNING *`,
    [y, JSON.stringify(next)],
    client,
  );
  invalidateYearSettingsCache(y);
  return hydrateYearSettings(rows[0]);
};

const setResultsPublished = async (year, { published, publishedBy }, client = null) => {
  const y = String(year);
  await ensureYearSettingsRow(y, client);
  const { rows } = await query(
    `UPDATE portal.year_settings
     SET results_published_at = $2,
         results_published_by = $3,
         updated_at = now()
     WHERE year = $1
     RETURNING *`,
    [y, published ? new Date().toISOString() : null, published ? publishedBy : null],
    client,
  );
  invalidateYearSettingsCache(y);
  return hydrateYearSettings(rows[0]);
};

// ---- Evaluation Settings ----

const getEvaluationSettings = async (year, client = null) => {
  const { rows } = await query(
    'SELECT * FROM portal.evaluation_settings WHERE year = $1',
    [String(year)],
    client,
  );
  if (!rows[0]) return null;
  return {
    _id: rows[0].id,
    key: 'default',
    totalWeeks: rows[0].total_weeks,
    weights: { ...DEFAULT_SETTINGS.weights, ...(rows[0].weights || {}) },
    createdAt: rows[0].created_at,
    updatedAt: rows[0].updated_at,
  };
};

const upsertEvaluationSettings = async (year, { totalWeeks, weights }, client = null) => {
  const y = String(year);
  await ensureAcademicYear(y, client);
  const { rows } = await query(
    `INSERT INTO portal.evaluation_settings (year, id, total_weeks, weights)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (year) DO UPDATE
       SET total_weeks = EXCLUDED.total_weeks,
           weights = EXCLUDED.weights,
           updated_at = now()
     RETURNING *`,
    [y, generateObjectId(), Number(totalWeeks), JSON.stringify(weights)],
    client,
  );
  return {
    _id: rows[0].id,
    key: 'default',
    totalWeeks: rows[0].total_weeks,
    weights: rows[0].weights,
  };
};

// ---- Mail Draft ----

const getMailDraft = async (year, key = 'global', client = null) => {
  const { rows } = await query(
    'SELECT * FROM portal.mail_drafts WHERE year = $1 AND key = $2',
    [String(year), key],
    client,
  );
  if (!rows[0]) return null;
  return {
    _id: rows[0].id,
    key: rows[0].key,
    subject: rows[0].subject,
    body: rows[0].body,
    evaluationLink: rows[0].evaluation_link || '',
    updatedAt: rows[0].updated_at,
  };
};

const upsertMailDraft = async (year, { key = 'global', subject, body, evaluationLink = '' }, client = null) => {
  const y = String(year);
  await ensureAcademicYear(y, client);
  const { rows } = await query(
    `INSERT INTO portal.mail_drafts (year, key, id, subject, body, evaluation_link)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (year, key) DO UPDATE
       SET subject = EXCLUDED.subject,
           body = EXCLUDED.body,
           evaluation_link = EXCLUDED.evaluation_link,
           updated_at = now()
     RETURNING *`,
    [y, key, generateObjectId(), subject, body, evaluationLink],
    client,
  );
  return {
    _id: rows[0].id,
    key: rows[0].key,
    subject: rows[0].subject,
    body: rows[0].body,
    evaluationLink: rows[0].evaluation_link || '',
    updatedAt: rows[0].updated_at,
  };
};

// ---- Sender Emails ----

const listSenderEmails = async () => {
  const { rows } = await query(
    'SELECT id, email, created_at, updated_at FROM portal.sender_emails ORDER BY email ASC',
  );
  return rows.map((r) => ({
    _id: r.id,
    email: r.email,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
};

const senderEmailExists = async (email) => {
  const { rows } = await query('SELECT 1 FROM portal.sender_emails WHERE email = $1 LIMIT 1', [email]);
  return rows.length > 0;
};

const createSenderEmail = async ({ email, passwordEncrypted }) => {
  const { rows } = await query(
    `INSERT INTO portal.sender_emails (id, email, password_encrypted)
     VALUES ($1, $2, $3::jsonb)
     RETURNING id, email, created_at, updated_at`,
    [generateObjectId(), email, JSON.stringify(passwordEncrypted)],
  );
  return {
    _id: rows[0].id,
    email: rows[0].email,
    createdAt: rows[0].created_at,
    updatedAt: rows[0].updated_at,
  };
};

const findSenderEmailById = async (rawId) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;
  const { rows } = await query('SELECT * FROM portal.sender_emails WHERE id = $1', [id]);
  if (!rows[0]) return null;
  return {
    _id: rows[0].id,
    email: rows[0].email,
    passwordEncrypted: rows[0].password_encrypted,
    createdAt: rows[0].created_at,
    updatedAt: rows[0].updated_at,
  };
};

module.exports = {
  getYearSettings,
  setYearLock,
  setMarksComponentLock,
  setOpenWeek,
  updateYearDeadlines,
  setResultsPublished,
  getEvaluationSettings,
  upsertEvaluationSettings,
  getMailDraft,
  upsertMailDraft,
  listSenderEmails,
  senderEmailExists,
  createSenderEmail,
  findSenderEmailById,
};

