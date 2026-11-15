# Architecture — SPIT Internship Management & Evaluation Portal

_Last verified against the code: 2026-10-22 (branch `feature/role-access`)._

## 1. What it is, and who uses it

A web portal that the internship office at **Sardar Patel Institute of Technology (SPIT), Mumbai**
uses to run the 8th-semester internship cycle each academic year:

1. **Collect records**: import the placement/internship spreadsheet (one row per student).
2. **Form evaluation groups**: put students into groups of about 5.
3. **Allocate evaluators**: give every group one *internal* mentor (SPIT faculty examiner) and one
   *external* mentor (industry evaluator).
4. **Mail the evaluators**: email each mentor an Excel sheet of their group and a link to the evaluation sheet.
5. **Collect marks**: import six evaluation spreadsheets (meeting attendance, weekly reports,
   final report, external marks, external viva, internal viva).
6. **Compute and report**: show a weighted final score per student, plus company/branch analytics.

**Users today:** 2 office staff (roles `admin` and `staff`). Students and mentors are data.
**Being added (branch `feature/role-access`, plan `ROLE_ACCESS_PLAN.md`):** students, internal
examiners and external evaluators get accounts with **self-service** access to their own record or
their own groups only. Phase 1, accounts and sign-in, is built; their pages come next.

## 2. Tech stack

| Layer | Choice |
|---|---|
| Frontend | React 19 (Create React App), React Router 7, Tailwind 3, Recharts, axios, SheetJS `xlsx` |
| Backend | Node + Express 4, Mongoose 7, multer (in-memory uploads), nodemailer, SheetJS `xlsx` |
| Database | MongoDB Atlas |
| Auth | bcrypt password hash + JWT (12 h) in an **httpOnly cookie** (`spit_session`, CSRF header on writes; branch `feature/role-access`); account re-checked on every request; five roles, self-service roles confined to `/api/me` by one gate |
| Hosting | Frontend on Vercel, backend on Render (free tier, so it cold-starts) |
| Tests | Jest + supertest + mongodb-memory-server: 271 backend unit + integration tests; 13 frontend unit tests; all run in CI on every push |
| Backups | Nightly encrypted dump via GitHub Actions (`backend/scripts/backup.js`), 30-day retention |
| Data rules | MongoDB `$jsonSchema` validation on `internships` (`backend/db/validators.js`), applied with `npm run schema-validation -- --apply` |

## 3. Component diagram

```mermaid
flowchart LR
  subgraph Browser["Browser (Vercel SPA)"]
    Pages["12 pages<br/>(Dashboard, Groups, Mentors,<br/>Evaluation, Analytics, Import)"]
    Session["auth/session.js<br/>year + role + expiry in localStorage<br/>(token only in httpOnly cookie)"]
    Axios["api/axios.js<br/>withCredentials + CSRF header, 401 → /login"]
    Pages --> Axios
    Session --> Axios
  end

  subgraph API["Express API (Render)"]
    MW["helmet → CORS → body limits → apiLimiter (per account)<br/>→ DB-ready check → authRequired → requirePasswordChanged<br/>→ requireYearAccess → restrictSelfService → enforceYearLock"]
    Routes["routes/index.js mounts: /me (self-service)<br/>+ office routers: internships, upload, groups, mentors,<br/>send-mail, mail-draft, analytics, users, audit-logs, ..."]
    Audit["audit() middleware<br/>(fire-and-forget)"]
    MW --> Routes
    Routes --> Audit
  end

  subgraph Atlas["MongoDB Atlas"]
    Common[("spit-common<br/>users, senderemails, auditlogs")]
    Y25[("spit-internships-2025")]
    Y26[("spit-internships-2026")]
    Y27[("spit-internships-…")]
  end

  SMTP["SMTP / Gmail"]

  Axios -- "HTTPS JSON / multipart" --> MW
  Routes --> Common
  Routes -- "getYearDb(req.year)" --> Y26
  Routes --> SMTP
```

## 4. Data model

**Multi-tenant by academic year.** Each year has its own database (`spit-internships-<year>`).
`getYearDb(year)` picks it per request, using the year baked into the JWT. Shared, year-independent
data lives in `spit-common`.

| Collection | DB | What it holds | Sensitive? |
|---|---|---|---|
| `internships` | year | One doc per student, keyed by unique `uid`. Identity (name, email, phone, gender, branch), internship (company, type, dates, offer-letter link, stipend, CTC), group link, and **evaluation marks** | **Yes: student PII + compensation + marks** |
| `groups` | year | `name` ("Group 7"), `students[]` (ObjectIds), `externalMentor`, `internalMentor`, `mailSent` | Low |
| `mentors` / `internalmentors` | year | name, email, phone, `isAssigned` flag | Yes (contact PII) |
| `maildrafts` | year | one `global` subject/body template + evaluation link | No |
| `changerequests` | year | students' requested corrections: `{studentId, uid, fields: {field: {from, to}}, status, note, decidedBy}`; at most one `pending` per student (partial unique index) | Contains requested values |
| `importbatches` | year | one per applied student import: inserted ids + every changed field (old/new) — powers "Undo last import" | Contains changed values |
| `yearsettings` | year | year lock + locked marks components (who/when/why) + `resultsPublishedAt/By` | Integrity-critical |
| `evaluationsettings` | year | `totalWeeks` + six weights | Integrity-critical (drives every final mark) |
| `users` | common | username, bcrypt hash, `role` (admin/staff/student/internal_examiner/external_evaluator), `allowedYears`, lockout counters, `link` (student UID or evaluator email), `mustChangePassword`, `passwordReset` (SHA-256 of a reset token + expiry) | Credentials |
| `senderemails` | common | sender address + **AES-256-GCM encrypted** SMTP app password | Secret |
| `auditlogs` | common | who did what, when, from which IP; small PII-free details | Low |

### How a student, a group and a mentor are linked

There are **three** links, and they can drift apart:

- `Group.students[]`: ObjectIds. This is the real membership list.
- `Internship.assignedGroupName`: a **string** copy of the group name. The evaluation overview
  joins on this field.
- `Internship.assignedGroup`: a random UUID made at generation time that **matches no field
  on Group**. In practice it works only as an "is assigned" flag.
- `Mentor.isAssigned` is a cached flag. `POST /groups/sync-mentors` exists to repair it when it drifts.

## 5. Key flows

**Login.** `POST /api/auth/login {username, password, year?}` → user lookup in `spit-common` (exact
username, then lower-case for email usernames) → lockout check (8 failures → 15 min) → bcrypt
compare → year checked against the user's `allowedYears` (no year sent → the latest allowed) →
JWT `{sub, username, role, year, allowedYears, tv}` plus `mustChangePassword` in the response.
Switching year means logging in again. On **every** request `authRequired` re-reads the user: a
missing or disabled account, an unknown role, or a `tv` that no longer matches `tokenVersion`
gets 401. Role and years come from the database, not the token. `POST /api/auth/logout`
increments `tokenVersion`.

**Self-service accounts (students, examiners, evaluators).**
- *Provisioning:* an admin runs `POST /api/users/provision {kind}` for the selected year. A pure
  planner (`utils/provisioning.js`) decides who gets an account; all accounts are written in one
  transaction, each with a random temporary password returned once as CSV.
- *First sign-in:* while `mustChangePassword` is set, the token opens `GET /api/me` only. Changing
  the password clears it and ends the session.
- *Every request:* the gate `restrictSelfService` lets these roles reach `/api/me/*` and nothing
  else. `/api/me` endpoints never take another person's id: `utils/selfService.js` resolves the
  caller's own record from `req.user.link` in the year's database.
- *Students (Phase 2):* own record, group and examiners; phone, dates, title and location become a
  **change request** the office approves (`routes/change-requests.js`,
  applied only where the record still holds the old value); weekly reports (summary in
  `weekly_report_data.weekN`, link in `weekly_report_links.weekN`, saved and recounted in one
  pipeline update, and only for weeks an admin has opened in `YearSettings.openWeeks`); a **document checklist** of links on `Internship.documents`, reviewed by the
  office against the exact link it opened (`routes/documents.js`); a progress tracker.
- *Evaluators (Phase 3):* `utils/evaluatorScope.js` scopes every group query to the evaluator's own
  mentor record, so another evaluator's group or student is simply "not found". They see their
  groups, download the roster (`utils/groupRoster.js`, shared with the email), enter only their own
  components (external: industry marks + external viva; internal: internal viva), and "Submit marks"
  (`Group.marksSubmissions`), which the office reopens per component.
- *Office tools (Phase 4):* deadlines on `YearSettings.deadlines` feed the progress tracker;
  notices (`routes/notices.js`, exempt from the year lock); the cycle dashboard
  (`routes/dashboard.js`) and reminders (`routes/reminders.js`) both read `utils/cycleStatus.js`,
  so "overdue" means the same thing on both. Reminders: preview → admin clicks Send → 202 + a
  `ReminderBatch` sent in the background (24-hour skip, daily limit).
- *Frontend roles:* `auth/session.js` keeps the real role; `RoleRoute` guards each page group and
  `Layout` shows a menu per role. A 403 `PASSWORD_CHANGE_REQUIRED` sends the user to
  `/account?first=1`. Every page follows the approved "SPIT Navy" design (rebuilt November 2026; see DECISIONS).
- *Results:* `utils/finalScore.js` computes the weighted final score with exactly the office page's
  rules (proven on 1,000 generated students). Students see it only after an admin publishes
  (`POST /api/year-settings/publish-results`); the office's result sheet (`routes/results.js`) uses
  the same function.
- *Forgot password:* `POST /api/auth/forgot-password` answers the same 200 at once, then (in the
  background) stores the SHA-256 of a fresh 256-bit token and emails a 30-minute, single-use link
  built from `FRONTEND_URL`. `POST /api/auth/reset-password` claims the token atomically with
  the new password and ends all sessions.

**Student import (preview → apply → undo).** The browser parses the sheet and sends only cells
that have values. `POST /api/upload/import` with `dryRun: true` returns a plan (new / changed with
field-level diffs / unchanged / in Recycle Bin / errors) without writing. Applying recomputes the
plan and writes inserts, updates and an `ImportBatch` record in one transaction. Add-only by
default; blank cells never erase data; marks and group fields are never importable here
(`utils/allowedFields.js`). Undo (latest import only) bins the added students and reverts changed
fields that nobody has edited since.

**Soft delete.** Deleting a student sets `deletedAt`/`deletedBy`. A query middleware in
`models/Internship.js` hides such students from every find/count/distinct/update/aggregate
unless a caller opts in with `withDeleted`. Admin-only Recycle Bin: list, restore, permanent
delete (only from the bin).

**Group generation.** `POST /api/groups/generate` → selects unassigned students (optional
branch/company filter) → Fisher–Yates shuffle → splits into N groups (exact size, or auto-balanced).
When `assignToGroups` is set, the read, the internship updates and the group inserts all run in
**one transaction** (`withTransaction`), and each student is re-checked as still unassigned at
write time. Unassign and clear-all are transactional too.

**Mentor allocation.** Random allocation in bulk or per group from mentors with `isAssigned=false`,
or a manual pick through `PUT /groups/:groupId/assign-mentor`, which rejects a mentor already
used elsewhere with 409.

**Mailing.** `POST /api/send-mail {groupId, recipientType, senderEmailId}` → builds the group's
Excel in memory → decrypts the chosen sender's app password → nodemailer → sets `mailSent`.

**Evaluation.** Six upload endpoints each update one marks field, matched by `uid`. A single
student's marks are edited only through `PUT /api/internships/:id/marks` (range-validated by
`utils/marks.js`, audited with before → after values). Weights are saved only by an explicit
admin action and must sum to 100% (`utils/evaluationSettings.js`). The **weighted final score is
computed in the browser** (`EvaluationOverview.js`), not on the server.

**Backup.** `backup.js` reads every portal database → gzipped canonical EJSON (types preserved)
→ AES-256-GCM. `restore.js` writes only to `RESTORE_MONGODB_URI`, checks every target is empty
first (unless `--drop` + explicit flag). See `docs/RUNBOOK.md`.

## 6. Security model (current)

- Every `/api` route past `/api/auth` requires a JWT and a permitted year.
- **Roles:** office (`admin`, `staff`) and self-service (`student`, `internal_examiner`,
  `external_evaluator`). One gate (`restrictSelfService`, mounted once in `routes/index.js`)
  confines self-service roles to `/api/me`; a test loops over every office router for each role.
- **Temporary passwords** (provisioned or admin-reset) must be changed before anything else works.
- **Rate limits are keyed by account, not campus IP** (`middleware/rateLimit.js`): sign-in per IP +
  username with a per-IP ceiling; the general API per signed-in account; change-password per
  account; forgot-password per account and per network.
- Accounts are managed in the portal (*Users*, admin only); anyone can change their own password
  (*My Account*). Password rules: 12–128 characters, not containing the username.
- Two roles. Only `admin` may: clear all groups, delete all mentors, change evaluation weights,
  add sender emails. Enforced server-side with `requireRole('admin')`.
- Write whitelists stop mass assignment. Regex input is escaped. Uploads are capped at 5 MB with a
  type check. JSON bodies are capped at 1 MB (25 MB on `/upload`). Login is rate-limited per IP
  and locked per account. helmet sits on the API and security headers on Vercel. 5xx messages
  are redacted in production.
- Destructive one-off scripts are quarantined in `backend/scripts/dangerous/` behind a guard.
- **Locks:** `enforceYearLock` refuses writes to a locked year (423); marks routes check per-component
  locks. Staff are refused; admins proceed only with an `X-Lock-Override-Reason`, which is audited.
- **Audit:** every write route records actor, role, IP, status and a PII-light summary; edits carry
  old → new values. Sign-in attempts and refused lock attempts are recorded. Admins search it at
  `/audit-log`; any user can see one student's History.
- **Privacy:** server logs carry no personal data (routine logs removed; error logs pass through
  `redact()`, which masks emails). Every export, server- or browser-side, is audit-logged.
- **Dependencies:** SheetJS 0.20.3 from its official CDN, pinned by integrity hash (two high
  advisories in 0.18.5 cleared).

## 7. Known issues (review of 2026-10-04, updated 2026-10-09)

Accepted gaps found in the 2026-10-22 review (low risk, recorded so nobody rediscovers them):
sign-in answers faster for an unknown username than a known one (no bcrypt) and reports
"disabled"/"locked" before checking the password, so account existence can be inferred (student
UIDs are guessable anyway); refused probes are audited per request, so a hostile student could
inflate the audit log (capped by the per-account API limit; retention is plan item C5).

Also fixed 2026-10-09: the evaluator directory crashed as the first page after a restart (`MissingSchemaError`); `getGroupModel` now registers the models it references.


Also fixed 2026-10-05: inline mark edits on the Evaluation page were silently discarded (they went to a route that ignores marks).

Severity: 🔴 act now · 🟠 fix soon · 🟡 when convenient.

| # | Sev | Finding | Where |
|---|---|---|---|
| 1 | 🔴 | *Untracked 2026-10-05; still in history.* **The real student spreadsheet (~408 students: names, UIDs, phones, emails, CTC, stipend, offer-letter links) is committed and pushed to a *public* GitHub repo.** It is still in git history even if deleted. | `Internships 26 - All.csv` (commit `836a344`) |
| 2 | ✅ | *Committed 2026-10-05.* All the hardening work (≈54 files: roles, audit log, rate limits, whitelists, tests) is **uncommitted**. One bad `git checkout` loses it, and production still runs the old code. | working tree |
| 3 | ✅ | *Fixed 2026-10-05.* The frontend never used `isAdmin()`. Staff see admin-only buttons and get a 403 after clicking. | `auth/session.js:19`, no callers |
| 4 | ✅ | *Fixed 2026-10-05.* The Evaluation page **auto-saved weights on mount** with default values (400 ms debounce). If the settings GET is slow (Render cold start) or fails, defaults overwrite the real weights. Every admin page visit writes an audit row. Staff edits fail silently with a 403. | `EvaluationOverview.js:72-79` |
| 5 | 🟠 | Marks fields default to `0`, so "not uploaded yet" and "scored zero" look the same. The UI shows a real 0 as "-". The viva maximum (40) and external maximum (100) are hard-coded in the browser, and imports have no range check. | `Internship.js`, `EvaluationOverview.js:105-110`, `upload.js` |
| 6 | 🟠 | Final scores are computed only in the browser, so no server API or export can return an authoritative final mark. | `EvaluationOverview.js:118` |
| 7 | ✅ | *Fixed 2026-10-05 (transaction).* Group generation writes internships, then groups, without a transaction. A failure in between (e.g. duplicate group name in a concurrent run) leaves students flagged as assigned with no group. | `groups.js:197-235` |
| 8 | 🟠 | `PUT /groups/:id` can overwrite `students[]` and `name` without updating `Internship.assignedGroup*`. Renaming a group breaks the evaluation-overview join. | `groups.js:1359` |
| 9 | 🟠 | Bulk mentor allocation **reuses mentors** when there are fewer mentors than groups. The manual assign route forbids exactly that (409). | `groups.js:729,859` |
| 10 | ✅ | *Fixed 2026-10-05: every write route is audited, with old → new values on edits.* | |
| 11 | 🟡 | `/analytics/stipends` uses `$toDouble`, which throws on values like `-` (17 rows in real data). The endpoint is unused by the UI. | `analytics.js:171` |
| 12 | ✅ | *Fixed 2026-10-05: the import plan classifies rows explicitly.* Import counts "inserted" vs "updated" by comparing `createdAt`/`updatedAt` within 1 s, which is a heuristic and can be wrong. | `upload.js:695` |
| 13 | 🟡 | *N+1 fixed 2026-10-09 (3 queries, ~80 ms).* Still two mentor APIs; the dead `/api/upload/*-with-details` routes were deleted 2026-10-29. | `upload.js` |
| 14 | ✅ | *Fixed 2026-10-09.* Logs printed emails and whole request bodies. | |
| 15 | 🟡 | Two `package.json`s (root and `backend/`) with drifting versions (`nodemailer` ^7 vs ^6). The root one is what runs. | root, `backend/` |
| 16 | ✅ | *Fixed 2026-10-09.* `xlsx@0.18.5` CVEs; upgraded to 0.20.3. | |
| 17 | 🟡 | Repo lives in OneDrive, and cloud-synced `node_modules` causes random `errno -4094` build failures. | environment |

The broader backlog (accessibility, responsive layout, pagination, CI, splitting the 1,200-line
`AllGroups.js`) is in `docs/PLAN.md` (phases 3–5).
