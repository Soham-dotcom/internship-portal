# SPIT Internship Portal — Upgraded PostgreSQL Architecture & Migration Plan

**Status — Approved for implementation (17 December 2026).**
Replaces the MongoDB/Mongoose runtime with a 100% native PostgreSQL (`pg`) persistence layer while keeping existing MongoDB Atlas databases completely untouched and providing a pure-Node (`pg`, zero `psql` CLI dependency) one-command MongoDB backup importer.

---

## 1. Architectural & Data-Integrity Upgrades

1. **Single Database, Multi-Year Relational Schema (`portal`) with RLS Defense-in-Depth**
   - Replaces separate `spit-internships-<year>` MongoDB databases with one PostgreSQL database (`DATABASE_URL` or standard `PG*` env vars).
   - Every year-scoped table keys on `year text REFERENCES portal.academic_years(year)` and enforces PostgreSQL Row-Level Security (`year = current_setting('portal.year', true)`) alongside explicit parameterized `WHERE year = $1` filters.
   - Preserves 24-hex ObjectId strings (`DOMAIN portal.object_id`) exposed as `_id` in API responses so all 19 React files referencing `_id` remain 100% compatible.

2. **Typed Relational Columns + Soft-Delete Safety**
   - Promotes core student identity, company, dates, and all 6 evaluation marks columns on `portal.internships` to typed SQL columns (reserving `extra jsonb` only for legacy unused fields).
   - Active queries read through `portal.active_internships` (`WHERE deleted_at IS NULL`); Recycle Bin endpoints query `portal.internships` explicitly (`WHERE deleted_at IS NOT NULL`).
   - Normalizes child records into `portal.weekly_reports(year, student_id, week)` and `portal.internship_documents(year, student_id, kind)` with `ON DELETE CASCADE` on permanent deletion.

3. **Zero-Drift Groups & Examiners**
   - `portal.group_members` enforces `PRIMARY KEY (year, student_id)` — making duplicate group membership impossible at the database level.
   - Student `assignedGroup` and `assignedGroupName` are derived dynamically via `LEFT JOIN portal.group_members` + `portal.evaluation_groups` (eliminating the group-rename drift bug permanently).
   - Examiner `isAssigned` is derived dynamically via `EXISTS (SELECT 1 FROM portal.group_examiners ...)` (eliminating stale cached mentor flags).

4. **True Nullable Marks (`NULL` = pending, `0` = real zero)**
   - All 6 marks columns default to `NULL`.
   - `utils/finalScore.js` treats `null`/`undefined` as pending ("not entered") and `0` as a genuine `0%` score across every component, including `external_marks`.
   - When importing historical MongoDB backups, unsubmitted `external_marks = 0` values are mapped to `NULL` so historical scores remain 100% identical while enabling genuine `0` scores going forward.

5. **Safe Stipend Numeric Parsing**
   - `/api/analytics/stipends` uses safe regex numeric extraction in SQL so non-numeric text (`"-"`, `"N/A"`, `"25,000/month"`) never crashes with a `500` conversion error.

---

## 2. Seven Performance Upgrades

1. **Waterfall Elimination (`GET /api/dashboard/overview` & Enriched `GET /api/internships`)**
   - Consolidates Dashboard's 6 separate HTTP calls (~19 DB queries) into a single CTE-powered `GET /api/dashboard/overview` pass (while keeping individual routes intact for backward compatibility and tests).
   - Enriches `GET /api/internships` with joined `assignedGroupName` and deduplicates `Layout.js` `year-settings` fetches across route transitions with instant invalidation on lock mutations.
2. **Set-Based Bulk Upserts via `UNNEST`**
   - Replaces row-by-row mentor/report loops and multi-statement `bulkWrite` calls with single-statement `INSERT ... SELECT * FROM UNNEST(...) ON CONFLICT DO UPDATE RETURNING (xmax = 0) AS inserted` (exact insert/update counts, 10–40x fewer roundtrips).
3. **Lightweight Cycle & List Projections (>90% Smaller Transfers)**
   - `loadCycleInputs` aggregates submitted week integers (`array_agg(week)`) from `portal.weekly_reports` without transferring multi-kilobyte report summary essays.
4. **`pg_trgm` Trigram & GIN Array Indexes + Single-Query Window Counts**
   - Enables `pg_trgm` GIN indexes on student `(uid, name, company_name, email)` and `audit_logs.actor_username`.
   - Adds `target_uids text[]` (GIN-indexed) on `portal.audit_logs` for `O(log N)` UID search and per-student History (`GET /api/internships/:id/history`).
   - Uses `COUNT(*) OVER()` in `/api/audit-logs` to fetch paginated rows and total count in 1 query.
5. **Single-Pass SQL Analytics with Partial Covering Indexes**
   - Partial indexes (`WHERE deleted_at IS NULL`) on `(year, standardized_company_name, branch)` and `(year, branch)` power fast `COUNT(DISTINCT uid)` and `FILTER (WHERE ...)` aggregations, plus `GET /api/analytics/summary`.
6. **Short-TTL In-Memory Auth & Year-Lock Cache with Write Invalidation**
   - 5-second in-memory cache for active user session lookups and `year_settings`, invalidated immediately on logout, password change, user edit/provision, or year/marks lock updates (0ms overhead in tests when disabled or invalidated on write).
7. **Lean Cold-Start Pool (`backend/db/connection.js`)**
   - Dedicated CLI migrations (`npm run db:migrate`); `server.js` starts a lean `pg.Pool` (`keepAlive: true`) with zero boot-time DDL or multi-DB model compilation.

---

## 3. Pure-Node MongoDB Backup Importer (Fixes All 5 Transfer Bugs)

`backend/scripts/import-mongo-backup.js` (and `backend/db/postgres/importMongoSnapshot.js`) uses `pg` directly (no `psql` binary required) and fixes:
1. Auto-populates `portal.academic_years` from both `spit-internships-<year>` DBs **and** any years referenced in `users.allowedYears` / `ACADEMIC_YEARS`.
2. Safely skips JSON `null` scalars and non-`weekN` keys in `weekly_report_data`, `weekly_report_links`, and `documents`.
3. Gracefully filters and logs dangling legacy group-member or examiner IDs instead of aborting on FK errors, and deduplicates any legacy student appearing in multiple groups.
4. Supports both Canonical EJSON (`{"$date":{"$numberLong":"..."}}`) and Relaxed EJSON (`{"$date":"2026-..."}`) timestamps.
5. Streams inserts inside a single atomic `pg` transaction.

---

## 4. Implementation Stages

- **Stage 1 — Foundation**: `backend/db/connection.js` (`pg.Pool`, `withTransaction`, `generateObjectId`, cache helpers), `backend/db/postgres/001_portal_schema.sql`, pure-Node migration runner, and pure-Node Mongo snapshot importer + unit/integration checks.
- **Stage 2 — Core Runtime, Identity & Settings**: `server.js`, `middleware/auth.js`, `middleware/audit.js`, `middleware/locks.js`, `routes/auth.js`, `routes/users.js`, `routes/audit-logs.js`, `routes/year-settings.js`, `routes/evaluation-settings.js`.
- **Stage 3 — Students, Imports, Reviews & Self-Service**: `routes/internships.js`, `routes/upload.js`, `routes/change-requests.js`, `routes/documents.js`, `routes/me.js`, `utils/selfService.js`, `utils/finalScore.js`.
- **Stage 4 — Groups, Examiners, Results, Analytics & Mail**: `routes/groups.js`, `routes/mentors.js`, `routes/mentor-edit.js`, `routes/results.js`, `routes/analytics.js`, `routes/dashboard.js`, `utils/cycleStatus.js`, `routes/notices.js`, `routes/reminders.js`, `routes/mail-draft.js`, `routes/sender-emails.js`, `routes/send-mail.js`.
- **Stage 5 — Waterfall Optimizations**: `GET /api/dashboard/overview`, `GET /api/analytics/summary`, frontend `Dashboard.js`, `InternshipList.js`, `Layout.js`, and `api/axios.js`.
- **Stage 6 — Operations, Backups & Full Test Suite**: CLI scripts (`seed-user`, `manage-users`, `set-password`, `init-year`, `backup`, `restore`, `import-mongo-backup`), encrypted PostgreSQL backup/restore, porting all 46 backend Jest test suites to PostgreSQL, reconciling `package.json`, and verifying CI + production build.
