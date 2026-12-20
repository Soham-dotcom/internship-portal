# SPIT Internship Management & Evaluation Portal

The portal the internship office at Sardar Patel Institute of Technology (SPIT), Mumbai uses
to run each 8th-semester internship cycle:

1. **Import** the students' internship records from the placement spreadsheet.
2. **Form evaluation groups** of about 5 students.
3. **Allocate evaluators**: one internal examiner (SPIT faculty) and one external evaluator (industry) per group.
4. **Mail** each evaluator their group's student list as an Excel attachment.
5. **Collect marks** from six evaluation spreadsheets and show a weighted final score per student.
6. **Analyse** placements by company, branch and internship type.

Office staff run the portal. Students, internal examiners and external evaluators have
self-service accounts (their own record or their own groups only):
see [docs/ROLE_ACCESS_PLAN.md](docs/ROLE_ACCESS_PLAN.md) and the API contract
[docs/API_ROLES.md](docs/API_ROLES.md).

## Tech stack

| Layer | Choice |
|---|---|
| Frontend | React 19 (Create React App), React Router, Tailwind CSS, Recharts, axios: hosted on **Vercel** |
| Backend | Node.js, Express 4, `pg` (PostgreSQL pool + ACID transactions), multer, nodemailer, SheetJS: hosted on **Render** |
| Database | PostgreSQL (`portal` relational schema with year-scoped composite keys, `pg_trgm` & GIN indexes, and Row-Level Security) |
| Auth | bcrypt + JWT, account checked on every request (with instant-invalidation short-TTL cache). Office roles `admin` / `staff`; self-service roles `student` / `internal_examiner` / `external_evaluator` |
| Tests | Jest + supertest against real PostgreSQL |

Details: [docs/POSTGRESQL_MIGRATION_PLAN.md](docs/POSTGRESQL_MIGRATION_PLAN.md) and [docs/POSTGRESQL_MIGRATION_STATUS.md](docs/POSTGRESQL_MIGRATION_STATUS.md).

## Data protection & PostgreSQL upgrades at a glance

- **Roles:** `admin` can do everything. `staff` cannot bulk-delete, change evaluation weights or
  store mail credentials. Enforced by the server, not just hidden in the UI.
- **Sessions:** an httpOnly cookie (page scripts can't read it) with a CSRF header on writes;
  disabling, demoting or logging out takes effect immediately.
- **Self-service roles** (students, examiners, evaluators) reach `/api/me` and nothing else: one
  default-deny gate, tested against every office route. Their accounts are bulk-provisioned with
  one-time temporary passwords that must be changed at first sign-in; "forgot password" sends a
  single-use, 30-minute email link.
- **Students' corrections** to internship details go to the office as change requests; an
  approval never overwrites a value the office changed meanwhile. **Results** reach students only
  after an admin publishes them, calculated by the server with the office page's exact rules.
- **True nullable marks (`NULL` vs `0`):** unentered marks are `NULL` ("Pending"), while an explicit
  `0` is preserved and calculated as a real zero score across all six evaluation components.
- **Zero-drift relational joins:** group membership (`portal.group_members`) and examiner assignment
  (`portal.group_examiners`) are the single relational source of truth via `portal.active_internships`,
  eliminating group-rename and examiner `isAssigned` drift.
- **Evaluators** see only their own groups and enter only their own marks components, then
  submit; the office reopens a component if a correction is needed.
- **Office tools:** cycle dashboard (`/api/dashboard/overview`) with a "needs attention" list,
  deadlines, notices, and reminders that are sent **only when an admin clicks Send** (background
  batch, 24-hour skip, daily mail limit).
- **Rate limits** are per account, not per IP, so hundreds of students on one campus network don't
  block each other.
- **Audit log & history:** destructive and sensitive actions are recorded in `portal.audit_logs`
  with a GIN-indexed `target_uids` array for O(log N) per-student history lookups.
- **Soft delete:** deleting a student only hides them (`deleted_at`). Admins can restore them from the Recycle Bin.
- **Safe imports & ACID transactions:** spreadsheet imports use set-based PostgreSQL `UNNEST(...)`
  bulk queries inside real ACID transactions; previews write nothing, blank cells never erase data,
  and the last import can be undone.
- **Locks:** an admin can lock a finished year, or individual marks components. Staff can then
  only read; an admin can still correct data, but must give a reason, which is recorded.
- **Database constraints:** PostgreSQL `CHECK` constraints, `CITEXT` uniqueness, composite foreign keys
  and Row-Level Security (`academic_year_isolation`) enforce data integrity at the storage layer
  (`npm run schema-validation`).
- **Backups & Mongo importer:** nightly AES-256-GCM encrypted PostgreSQL backup via GitHub Actions,
  plus one-command pure-Node MongoDB backup importer (`npm run import-mongo-backup`).

## Project structure

```
.
├── backend/                 Express API (deployed to Render)
│   ├── server.js            app setup: security headers, CORS, auth, routes, error handling
│   ├── db/                  PostgreSQL connection pool, pure-Node migration runner, domain repositories & SQL schema
│   ├── routes/              one file per API area (internships, upload, groups, mentors, mail, ...)
│   ├── models/              role constants (User.js)
│   ├── middleware/          auth + roles, audit log, locks, rate limits, error handling
│   ├── utils/               pure, unit-tested logic (import planning, marks rules, AES-256-GCM backups, ...)
│   ├── scripts/             admin CLI: accounts, backup/restore, Mongo backup importer, new-year setup
│   └── __tests__/           Jest unit + PostgreSQL integration tests (46 suites)
├── frontend/                React SPA (deployed to Vercel; vercel.json holds headers + SPA rewrites)
│   └── src/                 pages/, components/, api/ (axios client + short-TTL cache), auth/ (session)
├── docs/                    architecture, decisions, PostgreSQL migration plan & status, runbook
├── .github/workflows/       CI (PostgreSQL 16 service) & nightly encrypted database backup
└── package.json             backend dependencies + scripts (start, test, db:migrate, backup, ...)
```

## Running locally

Prerequisites: Node.js 18+ and PostgreSQL 15+ (`DATABASE_URL` or `PGHOST`/`PGPORT`/`PGDATABASE`/`PGUSER`/`PGPASSWORD`).

```bash
npm run install-all                                   # backend (root) + frontend dependencies
cp backend/.env.example .env                          # then fill in DATABASE_URL, JWT_SECRET, etc.
npm run db:migrate                                    # apply portal PostgreSQL schema idempotently
SEED_PASSWORD="<12+ characters>" npm run seed-user    # first admin account
npm run dev                                           # backend :5000 and frontend :3000
```

To import an encrypted or JSON MongoDB backup snapshot into PostgreSQL without touching MongoDB Atlas:

```bash
npm run import-mongo-backup -- path/to/backup.enc --check
npm run import-mongo-backup -- path/to/backup.enc --apply
```

Key environment variables (`.env` in the repo root):

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string (or `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`) |
| `PG_POOL_MAX` | Maximum connections in `pg.Pool` (default `10`) |
| `JWT_SECRET` | Signs login tokens. Long and random. |
| `MAIL_CREDENTIALS_SECRET` | Encrypts stored sender-mail passwords |
| `ACADEMIC_YEARS` | Years offered at login, e.g. `2025,2026` |
| `FRONTEND_URL` | Allowed CORS origin |
| `SMTP_*`, `MAIL_FROM` | Fallback mail settings |

The frontend reads `REACT_APP_API_URL` (see `frontend/.env.example`).

## Testing

```bash
npm test                                              # backend: all 46 unit + PostgreSQL integration suites
npm run test:pg-migration                             # synthetic + live PostgreSQL snapshot migration test
npm run schema-validation                             # verify PostgreSQL schema, CHECK constraints & RLS
cd frontend && CI=true npm test -- --watchAll=false   # frontend unit tests
cd frontend && CI=true npm run build                  # must compile with zero warnings (Vercel uses CI=true)
```

## Operations

Backups, restores, creating and disabling accounts, and what to do if an account is
compromised: [docs/RUNBOOK.md](docs/RUNBOOK.md).

> **Never commit student data.** Spreadsheets (`*.csv`, `*.xlsx`) and `backups/` are git-ignored on purpose.
