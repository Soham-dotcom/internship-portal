const {
  generateObjectId,
  normalizeObjectId,
  query,
  ensureAcademicYear,
  withTransaction,
  userCache,
  getCached,
  setCached,
  invalidateUserCache,
} = require('../connection');

const hydrateUser = (row, years = []) => {
  if (!row) return null;
  const link = {};
  if (row.link_uid) link.uid = row.link_uid;
  if (row.link_email) link.email = row.link_email;

  return {
    _id: row.id,
    username: row.username,
    passwordHash: row.password_hash,
    password: row.legacy_password || undefined,
    role: row.role,
    status: row.status,
    allowedYears: row.all_years ? [] : years,
    name: row.name || '',
    email: row.email || '',
    link: Object.keys(link).length ? link : {},
    mustChangePassword: Boolean(row.must_change_password),
    passwordReset: row.reset_token_hash
      ? { tokenHash: row.reset_token_hash, expiresAt: row.reset_expires_at }
      : undefined,
    failedLoginAttempts: row.failed_login_attempts || 0,
    lockUntil: row.lock_until || null,
    lastLoginAt: row.last_login_at || null,
    tokenVersion: row.token_version || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isLocked() {
      return Boolean(this.lockUntil && new Date(this.lockUntil).getTime() > Date.now());
    },
    resolveAllowedYears(configuredYears) {
      if (!this.allowedYears || this.allowedYears.length === 0) return configuredYears;
      return configuredYears.filter((y) => this.allowedYears.includes(String(y)));
    },
  };
};

const USER_WITH_YEARS_SQL = `
  SELECT u.*,
    COALESCE(
      (SELECT array_agg(uy.year ORDER BY uy.year) FROM portal.user_years uy WHERE uy.user_id = u.id),
      '{}'
    ) AS years
  FROM portal.users u
`;

const findUserById = async (rawId, { bypassCache = false, client = null } = {}) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;

  if (!bypassCache && !client) {
    const cached = getCached(userCache, id);
    if (cached !== undefined) return cached;
  }

  const { rows } = await query(`${USER_WITH_YEARS_SQL} WHERE u.id = $1`, [id], client);
  const user = rows[0] ? hydrateUser(rows[0], rows[0].years) : null;
  if (!client) setCached(userCache, id, user);
  return user;
};

/**
 * Exact username first, then lower-case fallback for email-style usernames.
 */
const findUserByUsername = async (rawUsername, client = null) => {
  const typed = String(rawUsername || '').trim();
  if (!typed) return null;

  const exact = await query(`${USER_WITH_YEARS_SQL} WHERE u.username = $1`, [typed], client);
  if (exact.rows[0] || !typed.includes('@')) {
    return exact.rows[0] ? hydrateUser(exact.rows[0], exact.rows[0].years) : null;
  }

  const lower = typed.toLowerCase();
  if (lower === typed) return null;
  const fallback = await query(`${USER_WITH_YEARS_SQL} WHERE u.username = $1`, [lower], client);
  return fallback.rows[0] ? hydrateUser(fallback.rows[0], fallback.rows[0].years) : null;
};

const userExistsByUsername = async (username, client = null) => {
  const { rows } = await query('SELECT 1 FROM portal.users WHERE username = $1 LIMIT 1', [username], client);
  return rows.length > 0;
};

const activeAdminCount = async (exceptId = null, client = null) => {
  const id = exceptId ? normalizeObjectId(String(exceptId)) : null;
  const { rows } = await query(
    `SELECT count(*)::int AS cnt
     FROM portal.users
     WHERE role = 'admin' AND status = 'active' AND username IS NOT NULL
       AND ($1::text IS NULL OR id <> $1)`,
    [id],
    client,
  );
  return rows[0]?.cnt || 0;
};

/**
 * Single-query paginated list using COUNT(*) OVER() + pg_trgm indexed ILIKE search.
 */
const listUsers = async ({ roles = null, search = '', page = 1, pageSize = 50 } = {}) => {
  const conditions = ['u.username IS NOT NULL'];
  const params = [];

  if (Array.isArray(roles) && roles.length > 0) {
    params.push(roles);
    conditions.push(`u.role = ANY($${params.length}::text[])`);
  }

  const q = String(search || '').trim();
  if (q) {
    const escaped = q.replace(/[%_\\]/g, '\\$&');
    params.push(`%${escaped}%`);
    conditions.push(`(u.username ILIKE $${params.length} ESCAPE '\\' OR u.name ILIKE $${params.length} ESCAPE '\\')`);
  }

  const offset = (Math.max(1, page) - 1) * pageSize;
  params.push(pageSize, offset);

  const sql = `
    SELECT u.*,
      COALESCE(
        (SELECT array_agg(uy.year ORDER BY uy.year) FROM portal.user_years uy WHERE uy.user_id = u.id),
        '{}'
      ) AS years,
      COUNT(*) OVER()::int AS total_count
    FROM portal.users u
    WHERE ${conditions.join(' AND ')}
    ORDER BY u.username ASC
    LIMIT $${params.length - 1} OFFSET $${params.length}
  `;

  const { rows } = await query(sql, params);
  if (rows.length === 0 && offset > 0) {
    const countRes = await query(
      `SELECT count(*)::int AS cnt FROM portal.users u WHERE ${conditions.join(' AND ')}`,
      params.slice(0, -2),
    );
    return { total: countRes.rows[0]?.cnt || 0, users: [] };
  }

  const total = rows[0]?.total_count || 0;
  return {
    total,
    users: rows.map((r) => hydrateUser(r, r.years)),
  };
};

const createUser = async ({
  id: providedId,
  username,
  passwordHash,
  role = 'staff',
  status = 'active',
  allowedYears = [],
  name = '',
  email = '',
  link = null,
  mustChangePassword = false,
  tokenVersion = 0,
}, client = null) => {
  const id = providedId ? normalizeObjectId(String(providedId)) : generateObjectId();
  const years = [...new Set((allowedYears || []).map(String).filter(Boolean))];
  const allYears = years.length === 0;

  return withTransaction(async (tx) => {
    for (const y of years) {
      // eslint-disable-next-line no-await-in-loop
      await ensureAcademicYear(y, tx);
    }

    const { rows } = await tx.query(
      `INSERT INTO portal.users (
        id, username, password_hash, role, status, all_years, name, email,
        link_uid, link_email, must_change_password, token_version
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      RETURNING *`,
      [
        id,
        username ?? null,
        passwordHash || '',
        role,
        status,
        allYears,
        name || '',
        email || '',
        link?.uid || null,
        link?.email ? String(link.email).toLowerCase().trim() : null,
        Boolean(mustChangePassword),
        tokenVersion || 0,
      ],
    );

    if (years.length > 0) {
      await tx.query(
        `INSERT INTO portal.user_years (user_id, year)
         SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
        [id, years],
      );
    }

    invalidateUserCache(id);
    return hydrateUser(rows[0], years.sort());
  }, { client });
};

const updateUserAccount = async (rawId, patch, client = null) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return null;

  return withTransaction(async (tx) => {
    const sets = ['updated_at = now()'];
    const params = [id];
    const add = (col, val) => {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    };

    if (patch.username !== undefined) add('username', patch.username);
    if (patch.passwordHash !== undefined) add('password_hash', patch.passwordHash);
    if (patch.clearLegacyPassword) add('legacy_password', null);
    if (patch.role !== undefined) add('role', patch.role);
    if (patch.status !== undefined) add('status', patch.status);
    if (patch.name !== undefined) add('name', patch.name);
    if (patch.email !== undefined) add('email', patch.email);
    if (patch.mustChangePassword !== undefined) add('must_change_password', Boolean(patch.mustChangePassword));
    if (patch.failedLoginAttempts !== undefined) add('failed_login_attempts', patch.failedLoginAttempts);
    if (patch.lockUntil !== undefined) add('lock_until', patch.lockUntil);
    if (patch.lastLoginAt !== undefined) add('last_login_at', patch.lastLoginAt);
    if (patch.tokenVersion !== undefined) add('token_version', patch.tokenVersion);
    if (patch.incTokenVersion) sets.push('token_version = token_version + 1');
    if (patch.passwordReset !== undefined) {
      add('reset_token_hash', patch.passwordReset?.tokenHash || null);
      add('reset_expires_at', patch.passwordReset?.expiresAt || null);
    }
    if (patch.link !== undefined) {
      add('link_uid', patch.link?.uid || null);
      add('link_email', patch.link?.email ? String(patch.link.email).toLowerCase().trim() : null);
    }

    let years = null;
    if (patch.allowedYears !== undefined) {
      years = [...new Set((patch.allowedYears || []).map(String).filter(Boolean))];
      add('all_years', years.length === 0);
      for (const y of years) {
        // eslint-disable-next-line no-await-in-loop
        await ensureAcademicYear(y, tx);
      }
      await tx.query('DELETE FROM portal.user_years WHERE user_id = $1', [id]);
      if (years.length > 0) {
        await tx.query(
          `INSERT INTO portal.user_years (user_id, year)
           SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
          [id, years],
        );
      }
    }

    await tx.query(`UPDATE portal.users SET ${sets.join(', ')} WHERE id = $1`, params);
    invalidateUserCache(id);
    return findUserById(id, { bypassCache: true, client: tx });
  }, { client });
};

const incrementTokenVersion = async (rawId) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return false;
  const res = await query(
    'UPDATE portal.users SET token_version = token_version + 1, updated_at = now() WHERE id = $1',
    [id],
  );
  invalidateUserCache(id);
  return res.rowCount === 1;
};

const findLiveResetUser = async (tokenHash) => {
  const { rows } = await query(
    `SELECT id, username, name
     FROM portal.users
     WHERE reset_token_hash = $1
       AND reset_expires_at > now()
       AND status <> 'disabled'
       AND username IS NOT NULL
     LIMIT 1`,
    [tokenHash],
  );
  return rows[0] ? { _id: rows[0].id, username: rows[0].username, name: rows[0].name || '' } : null;
};

const claimPasswordReset = async (rawId, tokenHash, newPasswordHash) => {
  const id = normalizeObjectId(String(rawId || ''));
  if (!id) return false;
  const res = await query(
    `UPDATE portal.users
     SET password_hash = $3,
         legacy_password = NULL,
         must_change_password = false,
         failed_login_attempts = 0,
         lock_until = NULL,
         reset_token_hash = NULL,
         reset_expires_at = NULL,
         token_version = token_version + 1,
         updated_at = now()
     WHERE id = $1
       AND reset_token_hash = $2
       AND reset_expires_at > now()
       AND status <> 'disabled'`,
    [id, tokenHash, newPasswordHash],
  );
  invalidateUserCache(id);
  return res.rowCount === 1;
};

const listAllUsersForProvisioning = async () => {
  const { rows } = await query(`${USER_WITH_YEARS_SQL} WHERE u.username IS NOT NULL`);
  return rows.map((r) => hydrateUser(r, r.years));
};

/**
 * Set-based single-transaction bulk provisioning (Performance Upgrade #2).
 */
const applyProvisionPlanTx = async ({ year, newAccounts, toAddYear, reissued }) => {
  await withTransaction(async (tx) => {
    await ensureAcademicYear(year, tx);

    if (newAccounts.length > 0) {
      const ids = [];
      const usernames = [];
      const hashes = [];
      const roles = [];
      const names = [];
      const emails = [];
      const linkUids = [];
      const linkEmails = [];
      const userYearPairs = [];

      for (const acc of newAccounts) {
        const id = generateObjectId();
        ids.push(id);
        usernames.push(acc.username);
        hashes.push(acc.passwordHash);
        roles.push(acc.role);
        names.push(acc.name || '');
        emails.push(acc.email || '');
        linkUids.push(acc.link?.uid || null);
        linkEmails.push(acc.link?.email ? String(acc.link.email).toLowerCase().trim() : null);
        for (const y of acc.allowedYears || [year]) {
          userYearPairs.push([id, String(y)]);
        }
      }

      await tx.query(
        `INSERT INTO portal.users (
          id, username, password_hash, role, status, all_years,
          name, email, link_uid, link_email, must_change_password
        )
        SELECT
          u.id, u.username, u.password_hash, u.role, 'active', false,
          u.name, u.email, u.link_uid, u.link_email, true
        FROM UNNEST(
          $1::text[], $2::text[], $3::text[], $4::text[],
          $5::text[], $6::text[], $7::text[], $8::text[]
        ) AS u(id, username, password_hash, role, name, email, link_uid, link_email)`,
        [ids, usernames, hashes, roles, names, emails, linkUids, linkEmails],
      );

      if (userYearPairs.length > 0) {
        await tx.query(
          `INSERT INTO portal.user_years (user_id, year)
           SELECT p.uid, p.yr
           FROM UNNEST($1::text[], $2::text[]) AS p(uid, yr)
           ON CONFLICT DO NOTHING`,
          [userYearPairs.map((p) => p[0]), userYearPairs.map((p) => p[1])],
        );
      }
    }

    if (toAddYear.length > 0) {
      const targetIds = toAddYear.map((id) => normalizeObjectId(String(id))).filter(Boolean);
      if (targetIds.length > 0) {
        await tx.query(
          `INSERT INTO portal.user_years (user_id, year)
           SELECT unnest($1::text[]), $2
           FROM portal.users u
           WHERE u.id = ANY($1::text[]) AND u.all_years = false
           ON CONFLICT DO NOTHING`,
          [targetIds, String(year)],
        );
      }
    }

    if (reissued.length > 0) {
      const rIds = reissued.map((r) => normalizeObjectId(String(r._id)));
      const rHashes = reissued.map((r) => r.passwordHash);
      await tx.query(
        `UPDATE portal.users u
         SET password_hash = r.hash,
             must_change_password = true,
             token_version = u.token_version + 1,
             updated_at = now()
         FROM UNNEST($1::text[], $2::text[]) AS r(id, hash)
         WHERE u.id = r.id`,
        [rIds, rHashes],
      );
    }
  });

  invalidateUserCache();
};

module.exports = {
  hydrateUser,
  findUserById,
  findUserByUsername,
  userExistsByUsername,
  activeAdminCount,
  listUsers,
  createUser,
  updateUserAccount,
  incrementTokenVersion,
  findLiveResetUser,
  claimPasswordReset,
  listAllUsersForProvisioning,
  applyProvisionPlanTx,
};

