# Project Overview — SPIT Internship Portal

_One-file summary of the entire project. Last updated 2026-12-20 (branch `main`, deployed on Render + Vercel + Supabase PostgreSQL)._

## 1. What It Is

A full-stack web portal built for the internship office at **Sardar Patel Institute of Technology (SPIT), Mumbai** to manage every 8th-semester internship cycle across academic years (`2025`, `2026`, ...):

1. **Import** the placement/internship spreadsheet (one row per student) with dry-run preview, field-level diffs, and one-click undo.
2. **Form evaluation groups** of ~5 students in an ACID transaction.
3. **Allocate evaluators**: one **internal** examiner (SPIT faculty) and one **external** evaluator (industry mentor) per group.
4. **Email** each evaluator their group's Excel roster and evaluation link using encrypted SMTP credentials.
5. **Collect** weekly reports, document links, change requests, and marks across six evaluation components.
6. **Compute & publish** authoritative server-calculated final scores, exam-cell Excel result sheets, and company/branch analytics.

All five roles (`admin`, `staff`, `student`, `internal_examiner`, `external_evaluator`) use the same portal with strict server-side role isolation.

---

## 2. Tech Stack

| Layer | Choice |
|---|---|
| Frontend | React 19 (Create React App), React Router 7, Tailwind CSS 3, Recharts 3, axios (with 5s short-TTL read cache + write invalidation), SheetJS `xlsx` (`0.20.3`). Hosted on **Vercel** |
| Backend | Node.js 22, Express 4, `pg` (`8.23.1`, pooled ACID transactions), multer (in-memory uploads), nodemailer 10, SheetJS `xlsx`. Hosted on **Render** |
| Database | **PostgreSQL 17.6 on Supabase** (connected via IPv4 Session Pooler `DATABASE_URL`). Private `portal` schema with 22 operational tables, composite `(year, ...)` foreign keys, `pg_trgm` + GIN indexes, and Row-Level Security (`academic_year_isolation`) |
| Auth | bcrypt + JWT (12 h) in an `httpOnly` cookie (`spit_session`) + `X-CSRF-Protection: 1` header on writes; account re-checked on every request (5s cache with instant write invalidation) |
| Tests | Jest + supertest against real PostgreSQL: **46 backend suites (446 tests)** + **3 frontend suites (20 tests)** + PostgreSQL 16 CI workflow (`.github/workflows/ci.yml`) |
| Backups | Nightly AES-256-GCM encrypted PostgreSQL dump via GitHub Actions (`.github/workflows/backup.yml`), 30-day artifact retention, plus pure-Node restore & legacy MongoDB snapshot importer |

---

## 3. Roles & Access Control

| Role | Who | Capabilities |
|---|---|---|
| `admin` | Office lead | Full office access + user management, locks & overrides, audit log, Recycle Bin restore/permanent delete, evaluation weights, reminders, sender emails, publishing results |
| `staff` | Office staff | Day-to-day office operations (imports, students, groups, mentors, change requests, document reviews, notices, draft result sheet) |
| `student` | Enrolled student | Own internship record, weekly reports (for admin-opened weeks), 4-document checklist, change requests, notices, progress tracker, and published results |
| `internal_examiner` | SPIT faculty | Own assigned groups only; downloads group Excel roster; enters & submits internal viva marks (`/40`) |
| `external_evaluator` | Industry mentor | Own assigned groups only; downloads group Excel roster; enters & submits industry marks (`/100`) + external viva marks (`/40`) |

One default-deny middleware gate (`restrictSelfService` in `backend/routes/index.js`) confines `student`, `internal_examiner`, and `external_evaluator` strictly to `/api/me/*` — verified by an integration test that probes every office route for every self-service role.

---

## 4. Core Features

### Office
- **Consolidated Dashboard** (`GET /api/dashboard/overview`): Single-request summary cards, 6-stage cycle tracker, "needs attention" queue, and analytics charts. Shares one slim calculation (`utils/cycleStatus.js`) with reminders.
- **Spreadsheet Import** (`POST /api/upload/import`): Preview first (`dryRun: true` — new / changed with field diffs / unchanged / in Recycle Bin / errors), then set-based PostgreSQL `UNNEST(...)` bulk apply in one ACID transaction. Add-only by default; blank cells never erase existing data; **undo the most recent import**.
- **Students & Soft Delete**: Lightweight paginated/searchable list (`GET /api/internships?view=list`) with `pg_trgm` trigram search, per-student audit history (`GET /api/internships/:id/history` via GIN-indexed `target_uids`), and soft delete (`deleted_at`) into an admin-only Recycle Bin with dissolved-group detection on restore.
- **Groups & Zero-Drift Examiner Allocation**: Fisher–Yates group generation, unassign, and clear-all in ACID transactions. Group membership (`portal.group_members`) and examiner assignments (`portal.group_examiners`) are the single relational source of truth via `portal.active_internships` — eliminating group-rename and `isAssigned` drift permanently.
- **Mailing Examiners**: Generates group Excel rosters in memory and emails them via nodemailer using AES-256-GCM encrypted sender SMTP credentials.
- **Marks & True Nullable Grading**: Six components (meeting attendance `0/1`, weekly reports, final report `0/1`, industry marks `/100`, external viva `/40`, internal viva `/40`). `NULL` explicitly means **Pending / not entered** (`finalScore = null`), while `0` is preserved and calculated as a **real zero score** on the server (`utils/finalScore.js`).
- **Result Sheet & Publication**: Branch-filtered view and multi-sheet `.xlsx` export for the exam cell (`-draft` until published by an admin).
- **Corrections & Document Review**: Students submit change requests (atomic conflict detection on approval so office edits are never overwritten) and document links (verified against the exact link opened by staff).
- **Deadlines, Notices, Reminders & Locks**: Per-week/document/marks deadlines; audience-targeted notices (usable even on locked years); admin-triggered background reminder batches (24-hour skip + daily cap); year lock and per-component marks locks with audited admin reason overrides.
- **Users & Bulk Provisioning**: Office user management + set-based bulk self-service account provisioning with one-time CSV temporary passwords and forced first-login password change.
- **Analytics** (`GET /api/analytics/overview`, `/api/analytics/stipends`): Top companies, branch breakdown, tech vs non-tech distribution, mentor loads, and safe SQL regex stipend parsing that never crashes on `"-"` or `"Unpaid"`.

### Student & Evaluator Self-Service
- **Student**: Next-step progress tracker, open-week weekly report editor, 4-document link checklist, change-request form, examiner contact card, notices, and published score breakdown.
- **Evaluator**: Assigned groups, Excel roster download, per-component marks entry with explicit `NULL` vs `0` support, and per-group "Submit marks" freeze (reopenable per component by the office).

---

## 5. PostgreSQL Upgrades (December 2026)

### 4 Structural Data-Model Upgrades
1. **Typed SQL Columns & Constraints**: 39 `CHECK` constraints, `portal.object_id` domain, `UNIQUE (year, uid)`, and strict allowlists.
2. **Zero-Drift Relational Joins**: `portal.active_internships` derives `assigned_group` and `assigned_group_name` live via `JOIN`s, eliminating group-rename and examiner `isAssigned` drift.
3. **True Nullable Marks (`NULL` vs `0`)**: Distinguished pending (`NULL`) from genuine zero (`0`) across database, server score calculation, Excel result sheets, and React UI.
4. **Safe SQL Stipend Parsing**: Cleans currency symbols/commas and validates numeric syntax in SQL before casting.

### 7 Full-Stack Performance Upgrades
1. Consolidated `GET /api/dashboard/overview`, `GET /api/analytics/overview`, and lightweight `GET /api/internships?view=list`.
2. Set-based PostgreSQL `UNNEST(...)` bulk writes for imports, marks uploads, group creation, and account provisioning.
3. Stripped multi-megabyte weekly essay blobs from `utils/cycleStatus.js` (loads integer week numbers only).
4. `pg_trgm` GIN trigram search + `portal.audit_logs.target_uids` GIN array index + single-pass `COUNT(*) OVER()` pagination.
5. Partial covering indexes (`WHERE deleted_at IS NULL`) for active-student analytics.
6. 5s short-TTL server (`users`, `year_settings`) and client (`axios.js`) caches with immediate write invalidation.
7. Lean cold-start `pg.Pool` (`max: 10`, `keepAlive: true`, 15s cloud wake timeout) with zero Mongoose model compilation overhead.

---

## 6. Request Pipeline

`helmet → CORS → body limits → apiLimiter → DB-ready check → authRequired → requirePasswordChanged → requireYearAccess → restrictSelfService → enforceYearLock → routers → errorHandler` (see `backend/server.js` and `backend/routes/index.js`).

---

## 7. Code Map

- `backend/db/`: `connection.js` (pool, transactions, cloud TLS, caches), `migrate.js` (pure-Node migration runner), `validators.js` (constraint & RLS verification), `postgres/001_portal_schema.sql`, `postgres/importMongoSnapshot.js`, and `repositories/` (`usersRepo`, `internshipsRepo`, `groupsRepo`, `settingsRepo`, `reviewsAndCommsRepo`, `auditRepo`).
- `backend/routes/`: 20 domain routers mounted via `routes/index.js`.
- `backend/utils/`: pure, unit-tested business logic (`finalScore`, `marks`, `cycleStatus`, `password`, `sessionCookie`, `provisioning`, `studentImport`, `marksImport`, `evaluatorScope`, `reminders`, `errorAlerts`, `backup`, `crypto`).
- `backend/scripts/`: operational CLIs (`seed-user`, `manage-users`, `set-password`, `init-year`, `backup`, `restore`, `schema-validation`, `export-mongo-snapshot`, `import-mongo-backup`, `test-postgres-migration`).
- `frontend/src/`: React SPA styled in "SPIT Navy" (`#0B1B3F` / `#2563EB` / `#F5F7FB`), with `api/axios.js`, `auth/session.js`, `components/Layout.js`, office pages (`pages/`, `pages/office/`), and self-service pages (`pages/me/`).

---

## 8. Documentation Index

| Document | Contents |
|---|---|
| `README.md` | Quickstart, environment variables, testing, and deployment commands |
| `docs/ARCHITECTURE.md` | System diagram, 22-table PostgreSQL schema, flows, and security model |
| `docs/POSTGRESQL_MIGRATION_PLAN.md` | Full schema design, Mongo → Postgres mapping, and upgrade specification |
| `docs/POSTGRESQL_MIGRATION_STATUS.md` | Completed migration & live Supabase cutover verification report |
| `docs/DECISIONS.md` | Architectural decisions with alternatives and trade-offs |
| `docs/RUNBOOK.md` | Operational guide: Render/Vercel/Supabase setup, backups, restores, accounts, locks |
| `docs/PROGRESS.md` | Chronological build, migration, and verification log |
| `docs/API_ROLES.md` | Role-by-role API contract (including cookie & CSRF contract) |
| `docs/ROLE_ACCESS_PLAN.md` | Self-service role-access specification and completion checklist |
| `docs/INTERVIEW_PREP.md` | Technical Q&A covering architecture, security, and the PostgreSQL migration |
