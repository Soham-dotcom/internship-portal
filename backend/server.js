const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const dotenv = require('dotenv');
const path = require('path');
const fs = require('fs');
const {
  connectToPostgres,
  closePool,
  isDatabaseReady,
  checkDatabaseHealth,
} = require('./db/connection');
const { runMigrations } = require('./db/migrate');
const { authRequired } = require('./middleware/auth');
const { loginLimiter, apiLimiter } = require('./middleware/rateLimit');
const {
  sanitizeServerErrors,
  notFoundHandler,
  errorHandler,
} = require('./middleware/errorHandler');

const authRoutes = require('./routes/auth');
const { mountProtectedApi } = require('./routes');

// Load .env from root directory and backend directory, plus optional local Postgres env in dev
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(__dirname, '.env') });
const localPgEnv = path.resolve(__dirname, '../.env.postgres.local');
if (!process.env.DATABASE_URL && !process.env.PGHOST && fs.existsSync(localPgEnv)) {
  dotenv.config({ path: localPgEnv });
}

// Validate mail credentials secret early (used for encrypting/decrypting sender email passwords)
if (!process.env.MAIL_CREDENTIALS_SECRET && !process.env.ENCRYPTION_SECRET) {
  throw new Error('MAIL_CREDENTIALS_SECRET not configured');
}

if (!process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET not configured');
}

const app = express();
const PORT = process.env.PORT || 5000;

app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS) || 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  referrerPolicy: { policy: 'no-referrer' },
}));

const normalizeOrigin = (value) => String(value || '').trim().replace(/\/+$/, '');
const allowedOrigins = new Set(
  [
    'http://localhost:3000',
    'https://internship-portal-seven-tau.vercel.app',
    normalizeOrigin(process.env.FRONTEND_URL),
    ...String(process.env.FRONTEND_URLS || '')
      .split(',')
      .map(normalizeOrigin)
      .filter(Boolean),
  ].filter(Boolean),
);

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (allowedOrigins.has(origin)) return callback(null, true);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Lock-Override-Reason', 'X-CSRF-Protection'],
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

app.use('/api/upload', express.json({ limit: '25mb' }));
app.use('/api/upload', express.urlencoded({ extended: true, limit: '25mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

app.use(sanitizeServerErrors);

app.get('/', (req, res) => {
  res.json({
    success: true,
    message: 'SPIT Internship Portal Backend Running Successfully',
    databaseEngine: 'postgresql',
    environment: process.env.NODE_ENV || 'development',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
  });
});

// Health check — registered before rate limit, DB gate, and auth so uptime monitors can probe it.
app.get('/api/health', async (req, res) => {
  const dbConnected = await checkDatabaseHealth();
  res.status(dbConnected ? 200 : 503).json({
    status: dbConnected ? 'OK' : 'DEGRADED',
    database: dbConnected ? 'connected' : 'disconnected',
    engine: 'postgresql',
    environment: process.env.NODE_ENV || 'development',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
  });
});

app.use('/api', apiLimiter);

// Fail fast with 503 if PostgreSQL is unavailable
app.use('/api', (req, res, next) => {
  if (!isDatabaseReady()) {
    return res.status(503).json({
      success: false,
      message: 'Database not connected. Check PostgreSQL connection/DNS/network.',
    });
  }
  return next();
});

app.use('/api/auth/login', loginLimiter);
app.use('/api/auth', authRoutes);

mountProtectedApi(app, { authRequired });

app.use('/api', notFoundHandler);
app.use(errorHandler);

if (require.main === module) {
  if (!process.env.DATABASE_URL && !process.env.PGHOST && !process.env.PGDATABASE) {
    console.error('Error: DATABASE_URL (or PGHOST/PGDATABASE) not found in environment variables');
    process.exit(1);
  }

  connectToPostgres()
    .then(async () => {
      if (process.env.AUTO_MIGRATE_ON_BOOT === 'true') {
        await runMigrations();
      }
      console.log('PostgreSQL connected successfully');
    })
    .catch((err) => console.error('PostgreSQL connection error:', err.message));

  const server = app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  });

  process.on('unhandledRejection', (reason) => {
    console.error('[unhandledRejection]', reason);
  });

  process.on('uncaughtException', (error) => {
    console.error('[uncaughtException]', error);
    server.close(() => process.exit(1));
  });

  const shutdown = (signal) => {
    console.log(`${signal} received, shutting down gracefully`);
    server.close(() => {
      closePool().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

module.exports = app;
