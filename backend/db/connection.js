const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;

/**
 * Generates a 24-hex ObjectId compatible with MongoDB's stringified ObjectIds:
 * 4-byte big-endian Unix timestamp (seconds) + 8 random bytes.
 * Preserves chronological tie-breaking on `id DESC`.
 */
const generateObjectId = () => {
  const buf = Buffer.allocUnsafe(12);
  buf.writeUInt32BE(Math.floor(Date.now() / 1000), 0);
  crypto.randomFillSync(buf, 4, 8);
  return buf.toString('hex');
};

const isValidObjectId = (value) => typeof value === 'string' && OBJECT_ID_RE.test(value);
const normalizeObjectId = (value) => (isValidObjectId(value) ? value.toLowerCase() : null);

let pool = null;
let dbReady = false;
let simulatedDisconnected = false; // used by coldStart/health degradation tests

// Short-TTL in-memory caches with immediate invalidation on write (Performance Upgrade #6)
const CACHE_TTL_MS = 5000;
const userCache = new Map();
const yearSettingsCache = new Map();
const ensuredYears = new Set();

const getCached = (map, key) => {
  const hit = map.get(key);
  if (!hit) return undefined;
  if (hit.expiresAt <= Date.now()) {
    map.delete(key);
    return undefined;
  }
  return hit.value;
};

const setCached = (map, key, value, ttlMs = CACHE_TTL_MS) => {
  if (map.size > 2000) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
};

const invalidateUserCache = (userId) => {
  if (userId) userCache.delete(String(userId));
  else userCache.clear();
};

const invalidateYearSettingsCache = (year) => {
  if (year) yearSettingsCache.delete(String(year));
  else yearSettingsCache.clear();
};

const clearAllCaches = () => {
  userCache.clear();
  yearSettingsCache.clear();
  ensuredYears.clear();
};

/**
 * Loads `.env.postgres.local` automatically in local dev/test when neither
 * DATABASE_URL nor PGHOST is already set in `process.env`.
 */
const loadFallbackLocalPostgresEnv = () => {
  if (process.env.DATABASE_URL || process.env.PGHOST) return;
  const localEnv = path.resolve(__dirname, '../../.env.postgres.local');
  if (fs.existsSync(localEnv)) {
    // Use dotenv (pure JS) rather than C++ process.loadEnvFile so Jest VM sandboxes
    // receive PGHOST/PGPORT/PGDATABASE directly on their per-suite process.env object.
    // eslint-disable-next-line global-require
    require('dotenv').config({ path: localEnv, quiet: true });
  }
};

const isLocalHost = (hostname) => (
  !hostname
  || hostname === 'localhost'
  || hostname === '127.0.0.1'
  || hostname === '::1'
  || hostname === '[::1]'
);

const normalizeCloudConnection = (rawConnectionString) => {
  try {
    const parsed = new URL(rawConnectionString);
    const sslMode = (parsed.searchParams.get('sslmode') || process.env.PGSSLMODE || '').toLowerCase();
    const remoteHost = !isLocalHost(parsed.hostname);

    // Strip query params that pg-connection-string v2 warns on or overrides config.ssl with
    parsed.searchParams.delete('sslmode');
    parsed.searchParams.delete('uselibpqcompat');
    parsed.searchParams.delete('pgbouncer');
    parsed.searchParams.delete('channel_binding');

    if (sslMode === 'disable') {
      return { connectionString: parsed.toString(), ssl: false };
    }

    const needsSsl = Boolean(sslMode) || remoteHost;
    if (!needsSsl) {
      return { connectionString: parsed.toString(), ssl: undefined };
    }

    const strictVerify = sslMode === 'verify-full' || process.env.PGSSL_REJECT_UNAUTHORIZED === 'true';
    return {
      connectionString: parsed.toString(),
      ssl: { rejectUnauthorized: strictVerify },
    };
  } catch {
    const needsSsl = /sslmode=(require|verify-full|verify-ca|prefer)/i.test(rawConnectionString)
      || process.env.PGSSLMODE === 'require';
    return {
      connectionString: rawConnectionString,
      ssl: needsSsl ? { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED === 'true' } : undefined,
    };
  }
};

const buildPoolConfig = (connectionStringOrConfig) => {
  const defaultTimeout = Number(process.env.PG_CONNECT_TIMEOUT_MS) || 15000;
  if (connectionStringOrConfig && typeof connectionStringOrConfig === 'object') {
    return {
      max: Number(process.env.PG_POOL_MAX) || 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: defaultTimeout,
      keepAlive: true,
      ...connectionStringOrConfig,
    };
  }

  loadFallbackLocalPostgresEnv();
  const rawConnectionString = connectionStringOrConfig || process.env.DATABASE_URL;
  const base = {
    max: Number(process.env.PG_POOL_MAX) || 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: defaultTimeout,
    keepAlive: true,
  };

  if (rawConnectionString) {
    const { connectionString, ssl } = normalizeCloudConnection(rawConnectionString);
    return {
      ...base,
      connectionString,
      ...(ssl !== undefined ? { ssl } : {}),
    };
  }

  if (!process.env.PGHOST && !process.env.PGDATABASE) {
    return null;
  }

  return base;
};

const getPool = () => {
  if (!pool) {
    const cfg = buildPoolConfig();
    if (!cfg) {
      throw new Error('PostgreSQL connection not configured. Set DATABASE_URL or PGHOST/PGDATABASE.');
    }
    pool = new Pool(cfg);
    pool.on('error', (err) => {
      dbReady = false;
      console.error('[postgres] background pool error:', err.message);
    });
  }
  return pool;
};

const connectToPostgres = async (connectionStringOrConfig) => {
  if (connectionStringOrConfig && pool) {
    await closePool();
  }
  if (!pool) {
    const cfg = buildPoolConfig(connectionStringOrConfig);
    if (!cfg) {
      throw new Error('PostgreSQL connection not configured. Set DATABASE_URL or PGHOST/PGDATABASE.');
    }
    pool = new Pool(cfg);
    pool.on('error', (err) => {
      dbReady = false;
      console.error('[postgres] background pool error:', err.message);
    });
  }
  await pool.query('SELECT 1');
  dbReady = true;
  simulatedDisconnected = false;
  return pool;
};

const closePool = async () => {
  clearAllCaches();
  dbReady = false;
  if (pool) {
    const current = pool;
    pool = null;
    await current.end();
  }
};

const isDatabaseReady = () => !simulatedDisconnected && dbReady && Boolean(pool);

const setSimulatedDisconnected = (disconnected) => {
  simulatedDisconnected = Boolean(disconnected);
};

const checkDatabaseHealth = async () => {
  if (simulatedDisconnected || !pool) return false;
  try {
    await pool.query('SELECT 1');
    dbReady = true;
    return true;
  } catch {
    dbReady = false;
    return false;
  }
};

const query = (text, params = [], client = null) => {
  const runner = client || getPool();
  return runner.query(text, params);
};

const ensureAcademicYear = async (year, client = null) => {
  const y = String(year || '').trim();
  if (!y) return;
  if (!client && ensuredYears.has(y)) return;
  await query(
    'INSERT INTO portal.academic_years (year) VALUES ($1) ON CONFLICT (year) DO NOTHING',
    [y],
    client,
  );
  if (!client) ensuredYears.add(y);
};

const RETRYABLE_PG_CODES = new Set(['40001', '40P01']); // serialization_failure, deadlock_detected

/**
 * Executes `fn(client)` inside a single PostgreSQL ACID transaction.
 * Automatically sets transaction-local `portal.year` when `options.year` is supplied,
 * and retries bounded transient serialization/deadlock conflicts up to 2 times.
 */
const withTransaction = async (fn, options = {}) => {
  if (options.client) {
    if (options.year) {
      await ensureAcademicYear(options.year, options.client);
      await options.client.query("SELECT set_config('portal.year', $1, true)", [String(options.year)]);
    }
    return fn(options.client);
  }

  const maxAttempts = options.retries ?? 2;
  for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      if (options.year) {
        await ensureAcademicYear(options.year, client);
        await client.query("SELECT set_config('portal.year', $1, true)", [String(options.year)]);
      }
      const result = await fn(client);
      await client.query('COMMIT');
      dbReady = true;
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (attempt < maxAttempts && RETRYABLE_PG_CODES.has(error?.code)) {
        continue;
      }
      throw error;
    } finally {
      client.release();
    }
  }
  return undefined;
};

module.exports = {
  generateObjectId,
  isValidObjectId,
  normalizeObjectId,
  connectToPostgres,
  getPool,
  closePool,
  isDatabaseReady,
  setSimulatedDisconnected,
  checkDatabaseHealth,
  query,
  ensureAcademicYear,
  withTransaction,
  userCache,
  yearSettingsCache,
  getCached,
  setCached,
  invalidateUserCache,
  invalidateYearSettingsCache,
  clearAllCaches,
};
