# SPIT Internship Management & Evaluation Portal

The portal the internship office at **Sardar Patel Institute of Technology (SPIT), Mumbai** uses
to run each 8th-semester internship cycle:

1. **Import** students' internship records from the placement spreadsheet (with preview, diffs, and undo).
2. **Form evaluation groups** of ~5 students in an ACID transaction.
3. **Allocate evaluators**: one internal examiner (SPIT faculty) and one external evaluator (industry) per group.
4. **Mail** each evaluator their group's student roster as an Excel attachment.
5. **Collect** weekly reports, document links, change requests, and marks across six evaluation components.
6. **Compute, publish & analyse** authoritative server-calculated final scores, exam-cell Excel sheets, and placement analytics.

All five roles (`admin`, `staff`, `student`, `internal_examiner`, `external_evaluator`) share one portal with strict server-side role isolation: see [docs/ROLE_ACCESS_PLAN.md](docs/ROLE_ACCESS_PLAN.md) and [docs/API_ROLES.md](docs/API_ROLES.md).

## Tech stack

| Layer | Choice |
|---|---|
| Frontend | React 19 (Create React App), React Router 7, Tailwind CSS 3, Recharts 3, axios (short-TTL read cache + write invalidation), SheetJS `xlsx`: hosted on **Vercel** |
| Backend | Node.js 22, Express 4, `pg` (`8.23.1`, pooled ACID transactions), multer, nodemailer, SheetJS: hosted on **Render** |
| Database | **PostgreSQL 17.6 on Supabase** (`portal` relational schema: 22 operational tables, composite `(year, ...)` foreign keys, `pg_trgm` & GIN indexes, `security_invoker` view, and Row-Level Security) |
| Auth | bcrypt + JWT (`12 h`) in an `httpOnly` cookie (`spit_session`) + `X-CSRF-Protection: 1` header on writes; account re-checked per request via 5s instant-invalidation cache |
| Tests | Jest + supertest against real PostgreSQL: **46 backend suites (446 tests)** + **3 frontend suites (20 tests)**; PostgreSQL 16 GitHub Actions CI |
| Backups | Nightly AES-256-GCM encrypted PostgreSQL backup via GitHub Actions (`.github/workflows/backup.yml`), plus pure-Node restore & legacy MongoDB snapshot importer |

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/PROJECT_OVERVIEW.md](docs/PROJECT_OVERVIEW.md), and [docs/POSTGRESQL_MIGRATION_STATUS.md](docs/POSTGRESQL_MIGRATION_STATUS.md).

## Key security, data-integrity & performance features

- **Roles & default-deny gate:** `admin` / `staff` office roles + `student` / `internal_examiner` / `external_evaluator` self-service roles confined to `/api/me/*` by one server-side gate.
- **Sessions & CSRF:** `httpOnly` `spit_session` cookie (`SameSite=Lax`, `Secure` in production, proxied same-origin via `frontend/vercel.json`) with `X-CSRF-Protection: 1` on writes. Disabling, demoting, or logging out takes effect immediately.
- **True nullable marks (`NULL` vs `0`):** Unentered marks are `NULL` (`Pending` on result sheets, `finalScore = null`), while an explicit `0` is preserved and calculated as a genuine zero score across all 6 evaluation components.
- **Zero-drift relational joins:** `portal.group_members` and `portal.group_examiners` are the single source of truth via `portal.active_internships` (`security_invoker = true`), eliminating group-rename and examiner `isAssigned` drift.
- **Consolidated & lightweight APIs:** Single-request `GET /api/dashboard/overview` and `GET /api/analytics/overview`, lightweight `GET /api/internships?view=list`, and slim `cycleStatus.js` loading without weekly essay blobs.
- **Set-based `UNNEST(...)` bulk writes & indexed search:** Spreadsheet student imports, marks imports, group creation, and account provisioning run as set-based SQL inside ACID transactions; `pg_trgm` GIN trigram search, `audit_logs.target_uids` GIN array, partial covering analytics indexes, and single-pass `COUNT(*) OVER()` pagination keep queries fast.
- **Locks, change requests & Recycle Bin:** Year lock and per-component marks locks with audited admin overrides; optimistic conflict-safe student change requests; soft delete (`deleted_at`) with admin Recycle Bin restore.
- **Database constraints & RLS:** 39 PostgreSQL `CHECK` constraints, `UNIQUE` indexes, composite foreign keys, and `academic_year_isolation` Row-Level Security (`npm run schema-validation`).

## Project structure

```
.
├── backend/                 Express API (deployed to Render)
│   ├── server.js            app setup: helmet, CORS, cookie/CSRF auth, routes, error handling
│   ├── db/                  pg.Pool + cloud TLS, pure-Node migrate.js, SQL schema, 6 domain repositories
│   ├── routes/              20 domain routers (137 mounted endpoints)
│   ├── models/              role constants (User.js)
│   ├── middleware/          auth + roles, audit log, locks, rate limits, error handling
│   ├── utils/               pure, unit-tested logic (finalScore, marks, cycleStatus, AES-256-GCM backups, ...)
│   ├── scripts/             admin CLIs: accounts, backup/restore, Mongo snapshot export/import, new-year setup
│   └── __tests__/           46 Jest unit + PostgreSQL integration test suites (446 tests)
├── frontend/                React SPA (deployed to Vercel; vercel.json holds headers + /api proxy rewrite)
│   └── src/                 pages/, pages/office/, pages/me/, components/, api/ (axios + cache), auth/
├── docs/                    architecture, project overview, decisions, runbook, migration docs, API contract
├── .github/workflows/       PostgreSQL 16 CI (ci.yml) & nightly encrypted backup (backup.yml)
└── package.json             backend dependencies + operational & test scripts
```

## Running locally

Prerequisites: Node.js 22+ (or 18+) and PostgreSQL 15+ (`DATABASE_URL` in `.env`, or local cluster in `.env.postgres.local`).

```bash
npm run install-all                                   # root/backend + frontend dependencies
cp backend/.env.example .env                          # fill in DATABASE_URL, JWT_SECRET, etc.
npm run db:migrate                                    # apply portal PostgreSQL schema idempotently
SEED_PASSWORD="<12+ characters>" npm run seed-user    # first admin account (if starting empty)
npm run dev                                           # backend :5000 and frontend :3000
```

### Migrating data from a MongoDB Atlas snapshot (read-only on MongoDB)

```bash
npm run export-mongo-snapshot                                                       # read-only snapshot -> backups/
npm run import-mongo-backup -- backups/mongo-atlas-readonly-snapshot.json.gz --check
npm run import-mongo-backup -- backups/mongo-atlas-readonly-snapshot.json.gz --apply
```

## Environment variables

Key variables in root `.env` (and Render Environment for production):

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string (**use Supabase Session Pooler URI on port `5432`** for Render IPv4 compatibility) |
| `AUTO_MIGRATE_ON_BOOT` | Set `true` on Render to apply future migrations automatically on startup |
| `PG_POOL_MAX` | Max `pg.Pool` connections (default `10`) |
| `JWT_SECRET` | Signs session JWTs (long random secret) |
| `MAIL_CREDENTIALS_SECRET` | Encrypts stored sender SMTP app passwords (AES-256-GCM) |
| `ACADEMIC_YEARS` | Years offered at login, e.g. `2025,2026` |
| `FRONTEND_URL` | Allowed CORS origin & password-reset link base URL |
| `SMTP_*`, `MAIL_FROM` | Fallback system email settings |
| `ALERT_EMAIL` | Optional admin email for throttled 5xx error alerts |

GitHub Actions Secrets (for `.github/workflows/backup.yml`): `BACKUP_DATABASE_URL` (Supabase Session Pooler URI) and `BACKUP_PASSPHRASE` (16+ characters).

The frontend reads `REACT_APP_API_URL` (`/api` on Vercel via `frontend/vercel.json`).

## Testing

```bash
npm test                                              # backend: all 46 unit + PostgreSQL integration suites (446 tests)
node backend/scripts/test-postgres-migration.js --postgres   # synthetic + live PostgreSQL snapshot migration test
npm run schema-validation                             # verify PostgreSQL CHECK constraints & RLS
cd frontend && CI=true npm test -- --watchAll=false   # frontend unit tests (20 tests)
cd frontend && CI=true npm run build                  # strict production build (zero warnings)
```

> **Test DB safety:** `npm test` automatically refuses to truncate or reset any database whose name does not end with `_test`, protecting production `DATABASE_URL` in `.env`.

## Operations & project docs

> **Never commit student data.** Spreadsheets (`*.csv`, `*.xlsx`), `.env*`, and `backups/` are git-ignored.

| File | What it answers |
|---|---|
| [docs/PROJECT_OVERVIEW.md](docs/PROJECT_OVERVIEW.md) | Whole project on one page: stack, roles, features, upgrades, code map |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System diagram, 22-table PostgreSQL schema, flows, and security model |
| [docs/POSTGRESQL_MIGRATION_PLAN.md](docs/POSTGRESQL_MIGRATION_PLAN.md) | Full relational schema design and performance upgrade specification |
| [docs/POSTGRESQL_MIGRATION_STATUS.md](docs/POSTGRESQL_MIGRATION_STATUS.md) | Completed migration & live Supabase cutover verification report |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | Render/Vercel/Supabase setup, backups, restores, accounts, locks, incidents |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Architectural decisions with alternatives and trade-offs |
| [docs/PROGRESS.md](docs/PROGRESS.md) | Dated build, migration, and verification log |
| [docs/ROLE_ACCESS_PLAN.md](docs/ROLE_ACCESS_PLAN.md) | Self-service role-access plan and completion checklist |
| [docs/API_ROLES.md](docs/API_ROLES.md) | API contract for student, evaluator, and office endpoints |
