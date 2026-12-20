# Architecture — SPIT Internship Management & Evaluation Portal

_Last verified against the code: 2026-12-20 (branch `main`, PostgreSQL 17.6 on Supabase + Render + Vercel)._

## 1. Purpose & Users

A multi-role web portal used by the internship office at **Sardar Patel Institute of Technology (SPIT), Mumbai** to run each 8th-semester internship cycle:

1. **Collect records**: import the placement/internship spreadsheet with dry-run preview, field diffs, and undo.
2. **Form evaluation groups**: split students into groups of ~5 in a single PostgreSQL ACID transaction.
3. **Allocate evaluators**: assign one *internal* examiner (SPIT faculty) and one *external* evaluator (industry mentor) per group.
4. **Mail evaluators**: email each evaluator an in-memory Excel roster and evaluation link.
5. **Collect progress & marks**: students submit weekly reports, document links, and change requests; evaluators enter marks and freeze submissions; the office can also bulk-import marks spreadsheets.
6. **Compute, publish & analyse**: compute weighted final scores on the server, publish results to students, export branch-wise exam-cell Excel sheets, and view placement analytics.

**Five roles:** `admin`, `staff` (office), plus self-service `student`, `internal_examiner`, and `external_evaluator`.

---

## 2. Tech Stack

| Layer | Choice |
|---|---|
| Frontend | React 19 (Create React App), React Router 7, Tailwind CSS 3, Recharts 3, axios (5s read cache + write invalidation), SheetJS `xlsx` (`0.20.3`) |
| Backend | Node.js 22, Express 4, `pg` (`8.23.1`), multer (in-memory uploads), nodemailer 10, SheetJS `xlsx` |
| Database | **PostgreSQL 17.6 on Supabase** (IPv4 Session Pooler for Render), schema `portal` (22 operational tables + `portal.active_internships` view + Row-Level Security) |
| Auth | bcrypt + JWT (12 h) in an `httpOnly` cookie (`spit_session`) + `X-CSRF-Protection: 1` CSRF header on cookie writes; account re-checked per request via 5s instant-invalidation cache |
| Hosting | Frontend on **Vercel** (`vercel.json` proxies `/api/*` → Render); Backend on **Render**; Database on **Supabase** |
| Tests | Jest + supertest against real PostgreSQL: **46 backend suites (446 tests)** + **3 frontend suites (20 tests)** + PostgreSQL 16 GitHub Actions CI (`.github/workflows/ci.yml`) |
| Backups | Nightly AES-256-GCM encrypted PostgreSQL dump via GitHub Actions (`.github/workflows/backup.yml`, 30-day retention) + pure-Node restore & legacy MongoDB snapshot importer |

---

## 3. System Component Diagram

```mermaid
flowchart LR
  subgraph Browser["Browser (Vercel SPA)"]
    Pages["Office, Student & Evaluator Pages<br/>(SPIT Navy UI)"]
    Session["auth/session.js<br/>year + role + expiry in localStorage<br/>(JWT stays in httpOnly cookie)"]
    Axios["api/axios.js<br/>withCredentials + X-CSRF-Protection<br/>+ 5s short-TTL GET cache"]
    Pages --> Axios
    Session --> Axios
  end

  subgraph API["Express API (Render — IPv4)"]
    MW["helmet → CORS → body limits → apiLimiter<br/>→ DB-ready gate → authRequired → requirePasswordChanged<br/>→ requireYearAccess → restrictSelfService → enforceYearLock"]
    Routes["routes/index.js (137 routes across 20 routers)<br/>/api/me/* (self-service) + office routers"]
    Repos["db/repositories/*<br/>(users, internships, groups, settings, reviewsAndComms, audit)"]
    Pool["db/connection.js<br/>pg.Pool + withTransaction + 5s user/settings cache"]
    Audit["audit() middleware<br/>(async write + GIN target_uids)"]
    MW --> Routes
    Routes --> Repos
    Repos --> Pool
    Routes --> Audit
  end

  subgraph Supabase["Supabase PostgreSQL 17.6 (Session Pooler :5432)"]
    Shared[("Shared tables in portal.*<br/>academic_years, users, user_years,<br/>sender_emails, audit_logs, legacy_unmodeled_documents")]
    Yearly[("Year-scoped tables in portal.* (RLS enabled)<br/>internships, weekly_reports, internship_documents,<br/>examiners, evaluation_groups, group_examiners, group_members,<br/>marks_submissions, change_requests, import_batches, import_changes,<br/>notices, reminder_batches, year_settings, evaluation_settings, mail_drafts")]
    View["portal.active_internships<br/>(security_invoker = true, live JOINs)"]
    Yearly --- View
  end

  SMTP["SMTP / Gmail"]

  Axios -- "HTTPS /api/* (Vercel rewrite)" --> MW
  Pool -- "TLS Session Pooler (IPv4)" --> Shared
  Pool -- "TLS + SET LOCAL portal.year" --> Yearly
  Routes --> SMTP
```

---

## 4. Relational Data Model (`portal` Schema)

Defined in `backend/db/postgres/001_portal_schema.sql` and applied idempotently via `backend/db/migrate.js` (`npm run db:migrate`, zero `psql` binary required).

All IDs use `portal.object_id` (24-hex lowercase string compatible with legacy MongoDB ObjectIds, preserving chronological ordering and zero API breakage for existing frontend code).

### Shared Tables (Cross-Year)

| Table | Purpose | Key Constraints & Indexes |
|---|---|---|
| `portal.academic_years` | Registry of active academic years (`2025`, `2026`, ...) | PK `(year)` |
| `portal.users` | All 5 role accounts, bcrypt hashes, lockout state, `token_version`, `link_uid`/`link_email`, SHA-256 password reset token | `UNIQUE (username)`, `lower(username)` index, `pg_trgm` GIN on `username` & `name` |
| `portal.user_years` | Per-user permitted academic years (when `all_years = false`) | PK `(user_id, year)`, FK → `users`, `academic_years` |
| `portal.sender_emails` | Office sender email addresses + AES-256-GCM encrypted SMTP app passwords | `UNIQUE (email)` |
| `portal.audit_logs` | Immutable action trail (actor, role, IP, status, PII-light `details` JSONB) | GIN on `target_uids` (O(log N) student history), `pg_trgm` GIN on `actor_username` & `action` |
| `portal.legacy_unmodeled_documents` | Archive of unmodeled collections imported from legacy MongoDB backups (e.g. `2025` `weeklyreports`) | PK `bigserial` |

### Year-Scoped Tables (Composite `(year, ...)` Keys + Row-Level Security)

Every year-scoped table enables PostgreSQL Row-Level Security (`academic_year_isolation`), and `withTransaction(..., { year })` sets transaction-local `set_config('portal.year', year, true)`.

| Table | Purpose | Key Integrity Rules |
|---|---|---|
| `portal.internships` | One row per student per year: identity, company, `standardized_company_name`, dates, stipend/CTC, **nullable marks**, `deleted_at`/`deleted_by` | PK `(year, id)`, `UNIQUE (year, uid)`, `CHECK` on branch/gender/type/profile and all 6 mark ranges; partial covering indexes `WHERE deleted_at IS NULL`; `pg_trgm` GIN search indexes |
| `portal.weekly_reports` | Student weekly summaries & Drive links | PK `(year, student_id, week)`, FK → `internships` (`ON DELETE CASCADE`) |
| `portal.internship_documents` | 4-document checklist (`offerLetter`, `joiningLetter`, `completionCertificate`, `finalReport`) with review status & note | PK `(year, student_id, kind)`, FK → `internships` |
| `portal.examiners` | Unified internal & external evaluators (`kind IN ('internal', 'external')`) | PK `(year, kind, id)`, `UNIQUE (year, kind, email)`, case-insensitive `lower(email)` indexes |
| `portal.evaluation_groups` | Evaluation groups (`name`, `mail_sent`, `mail_sent_at`) | PK `(year, id)`, `UNIQUE (year, name)` |
| `portal.group_examiners` | Maps each group to its internal and/or external examiner | PK `(year, group_id, kind)`, composite FKs to `evaluation_groups` & `examiners` |
| `portal.group_members` | Single source of truth for student ↔ group membership | PK `(year, student_id)` (a student can **never** belong to two groups in the same year!), `UNIQUE (year, group_id, position)` |
| `portal.marks_submissions` | Tracks which evaluator components have been frozen ("Submit marks") per group | PK `(year, group_id, field)` |
| `portal.change_requests` | Student correction requests (`fields` JSONB `{from, to}`, status, note, applied/conflicts) | Partial `UNIQUE (year, student_id) WHERE status = 'pending'` |
| `portal.import_batches` & `portal.import_changes` | Audit & rollback log for spreadsheet student imports ("Undo last import") | FK `import_changes` → `import_batches` (`ON DELETE CASCADE`) |
| `portal.notices` | Audience/branch-scoped announcements with archive timestamp | Index `(year, created_at DESC)` |
| `portal.reminder_batches` | Background email reminder batches (totals, failures, 24h `reminded_emails`) | Index `(year, created_at DESC)` |
| `portal.year_settings` | Year lock, per-component `marks_locks`, `results_published_at/by`, `deadlines`, `open_weeks` | PK `(year)` |
| `portal.evaluation_settings` | `total_weeks` and 6 evaluation weights summing to 100% | PK `(year)` |
| `portal.mail_drafts` | Global email subject/body template & evaluation link per year | PK `(year, key)` |

### Zero-Drift Relational View (`portal.active_internships`)

```sql
CREATE OR REPLACE VIEW portal.active_internships WITH (security_invoker = true) AS
SELECT
  i.*,
  gm.group_id AS assigned_group,
  eg.name AS assigned_group_name
FROM portal.internships i
LEFT JOIN portal.group_members gm ON gm.year = i.year AND gm.student_id = i.id
LEFT JOIN portal.evaluation_groups eg ON eg.year = gm.year AND eg.id = gm.group_id
WHERE i.deleted_at IS NULL;
```

- Soft-deleted students (`deleted_at IS NOT NULL`) are excluded automatically.
- Renaming a group updates `assigned_group_name` and `listEvaluationOverview` immediately with zero drift.
- Examiner `isAssigned` is computed live from `portal.group_examiners`, eliminating mentor-assignment drift.

---

## 5. Key Flows

- **Authentication & Sessions (`routes/auth.js`, `middleware/auth.js`)**: `POST /api/auth/login` validates credentials (with 8-failure/15-min lockout), checks `allowedYears`, and issues an `httpOnly` `spit_session` JWT cookie. Every request re-verifies `status`, `role`, and `token_version` (backed by a 5s cache invalidated immediately on any user write, logout, password change, or reset). Cookie writes require `X-CSRF-Protection: 1`.
- **Self-Service Scope (`middleware/auth.js`, `utils/selfService.js`, `utils/evaluatorScope.js`)**: `restrictSelfService` blocks self-service roles from every non-`/api/me` route. Students resolve only their own `link_uid` row; evaluators resolve only groups assigned to their `lower(link_email)`.
- **Nullable Marks & Server-Calculated Final Score (`utils/finalScore.js`, `routes/results.js`)**: All 6 mark columns are nullable (`NULL` = pending, `0` = real zero). `calculateFinalScore()` returns `null` if any required component is `NULL`, and computes the exact weighted score when all components are present (including explicit `0`). Students only see results after an admin sets `results_published_at`.
- **Bulk Imports & ACID Transactions (`routes/upload.js`, `routes/groups.js`)**: Student spreadsheet imports, marks uploads, group generation/unassign/clear-all, and account provisioning execute inside `withTransaction()` using set-based `UNNEST(...)` SQL queries — either every write commits or PostgreSQL rolls back cleanly.
- **Consolidated & Lightweight Endpoints (`routes/dashboard.js`, `routes/analytics.js`, `routes/internships.js`)**:
  - `GET /api/dashboard/overview` replaces 5 parallel browser requests with 1.
  - `GET /api/analytics/overview` combines companies, branches, and tech distribution in 1 request.
  - `GET /api/internships?view=list` omits heavy weekly report essay blobs for fast table rendering.
- **Cloud Connection & TLS (`db/connection.js`)**: Automatically parses `DATABASE_URL`, enables TLS cleanly for remote cloud hosts (Supabase / Neon / Render) without `pg-connection-string` SSL-mode warnings, and uses a 15s connection timeout to absorb serverless cold wakes.
- **Backups & Legacy MongoDB Import (`utils/backup.js`, `scripts/export-mongo-snapshot.js`, `scripts/import-mongo-backup.js`)**:
  - v2 backups dump all 22 `portal.*` tables inside a `REPEATABLE READ` read-only transaction → gzip → AES-256-GCM.
  - `import-mongo-backup.js` reads v1 MongoDB snapshots (including encrypted `.enc` files), remaps unsubmitted Mongo `0` marks to `NULL`, preserves unmodeled collections, and loads everything atomically into PostgreSQL.

---

## 6. Security Model

- `httpOnly`, `SameSite=Lax`, `Secure` (in production) session cookie on `/api` + mandatory `X-CSRF-Protection: 1` header on cookie-authenticated writes.
- Per-account rate limiting (`middleware/rateLimit.js`) so students sharing campus Wi-Fi never block each other.
- NIST 800-63B password validation (12–128 chars, rejects guessable words/keyboard runs/own name); forced first-login password change for provisioned/reset accounts; single-use 30-min SHA-256 password reset links.
- Database-layer integrity: 39 `CHECK` constraints, `UNIQUE` indexes, composite foreign keys, private `portal` schema (not exposed to Supabase PostgREST Data API), `security_invoker = true` view, and RLS on all 16 year-scoped tables (`0` Supabase Security Advisor lints).
- Test-database safety guard: `backend/db/migrate.js` and `backend/testHelpers/postgresTestDb.js` refuse to truncate or reset any database whose name does not end with `_test`.
- PII-free server logs (`utils/redact.js`), audited exports, and encrypted SMTP sender credentials (`utils/crypto.js`).

---

## 7. Historical Audit Issues — Resolution Status

All major findings from the earlier MongoDB architecture review are now resolved:

| Finding | Status |
|---|---|
| Marks defaulted to `0` (`0` vs "not uploaded" indistinguishable) | **Fixed (Dec 2026)** — True nullable SQL marks (`NULL` = Pending, `0` = real zero) |
| Final score computed only in the browser | **Fixed** — Authoritative server calculation in `utils/finalScore.js` |
| Group rename broke evaluation-overview join & `Mentor.isAssigned` drifted | **Fixed (Dec 2026)** — Zero-drift relational `JOIN`s via `portal.active_internships` & `portal.group_examiners` |
| `/analytics/stipends` crashed on `"-"` values | **Fixed (Dec 2026)** — Safe SQL regex cleaning & numeric check before casting |
| Non-transactional group generation & N+1 queries | **Fixed** — PostgreSQL ACID transactions + set-based `UNNEST(...)` queries |
| `xlsx@0.18.5` CVEs & PII in logs | **Fixed** — Pinned `xlsx@0.20.3` & log redaction |
| Repo inside OneDrive (`frontend/node_modules` cloud eviction) | **Operational note** — Mark repo folder "Always keep on this device" in OneDrive |
