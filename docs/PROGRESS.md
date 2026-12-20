# Progress log

Newest first. What was built, how it was tested, what broke and how it was fixed.

## 2026-12-20: Complete MongoDB → PostgreSQL (Supabase) migration, performance upgrades & production cutover

**Built:**
- **PostgreSQL schema & runtime:** Designed and applied `backend/db/postgres/001_portal_schema.sql` (22 operational tables in private schema `portal`, `portal.active_internships` view with `security_invoker = true`, 39 `CHECK` constraints, `pg_trgm` trigram + GIN `target_uids` + partial covering indexes, and `academic_year_isolation` RLS on all 16 year-scoped tables). Added pure-Node migration runner (`backend/db/migrate.js`) and 6 domain repositories (`backend/db/repositories/*`), removing `mongoose`, `mongodb-memory-server`, and 13 Mongoose model files.
- **4 data-model upgrades:** Typed SQL columns & constraint verification (`validators.js`); zero-drift relational joins for groups & examiners (fixing group-rename and `isAssigned` drift, plus dissolved-group restore notices); true nullable marks (`NULL` = Pending, `0` = real zero across DB, `finalScore.js`, Excel exports, and React UI); safe SQL regex stipend parsing (`"-"` / `"Unpaid"` never crash `/api/analytics/stipends`).
- **7 performance upgrades:** Consolidated `GET /api/dashboard/overview`, `GET /api/analytics/overview`, and lightweight `GET /api/internships?view=list`; set-based `UNNEST(...)` bulk writes; stripped weekly essay blobs from `cycleStatus.js`; `pg_trgm` + GIN + `COUNT(*) OVER()` pagination; partial covering analytics indexes; 5s instant-invalidation caches on `users`, `year_settings`, and frontend `axios.js`; lean cold-start `pg.Pool` with cloud TLS normalization.
- **Real data cutover to Supabase:** Created strictly read-only `backend/scripts/export-mongo-snapshot.js` and pure-Node `backend/scripts/import-mongo-backup.js`. Exported `1,911` real production documents (`25` collections across `spit-common`, `2025`, and `2026`) from MongoDB Atlas without modifying Atlas, rehearsed locally on PostgreSQL 18.4, and imported all `1,911` records into live **Supabase** PostgreSQL 17.6 (`0` errors, `0` warnings, `0` Supabase Security Advisor lints). Updated `.github/workflows/ci.yml` (`postgres:16-alpine`), `.github/workflows/backup.yml` (AES-256-GCM PostgreSQL backups), and merged to `main` (`9e62195`) for Render + Vercel deployment.

**Tested:**
- `node backend/scripts/test-postgres-migration.js --postgres`: **passed**.
- `npm run schema-validation`: **passed** (`valid: true`, `rlsEnabled: true`).
- Backend Jest suite: **46 / 46 suites (446 / 446 tests) passed** against real PostgreSQL.
- Frontend Jest suite: **3 / 3 suites (20 / 20 tests) passed**; `CI=true npm run build` compiled cleanly with zero warnings.
- Live multi-role HTTP smoke test (`server.js` with `spit_session` cookie + `X-CSRF-Protection`, all 5 roles, explicit `0` vs `NULL` final scores, encrypted `backup.js`/`restore.js` round-trip, and frontend↔backend route audit of all `146` frontend API calls against `137` mounted routes): **all passed**.
- Live Supabase verification: `GET /api/health` returned `engine: "postgresql", database: "connected"`; `2025` (`409` students, `11` groups) and `2026` (`410` students, `41` groups) verified live.

## 2026-11-15: Phone changes go to the office; weekly reports only for opened weeks

**Built:** a student's phone change now becomes a correction the office approves (it no longer
changes at once). Admins open or close each week on the Locks page ("Weekly reports open to
students"); students can submit or edit only open weeks (403 `WEEK_NOT_OPEN` otherwise), and the
student page offers only those. New endpoint `PUT /api/year-settings/open-weeks` (admin, audited).
The student History label is now "Correction requested by the student".

**Tested:** test first. Backend 444 tests (46 suites; new cases for phone approval and applying it,
open/closed weeks, editing a closed submitted week, admin-only, bad weeks, audit); frontend 20; clean
build. In the browser on the local copy: admin opened week 2, the student saw only week 2 to submit
and no Edit on closed week 1; the student's phone change showed as waiting, and staff saw it in
Corrections as 9000000001 → 9123456789.

## 2026-11-15: Wording review for external examiners, and two analytics fixes

**Changed:** every chart and table now says what it counts, how it is ranked and how many are
shown (e.g. "Companies by number of interns: students per company, top 10"; "Weekly report
submission rate: % of all students who submitted each week"). Examiner-facing text on sign-in and
"My groups" was rewritten to be plain and exact (statuses, "out of 100", what submitting means).
Labels were made sentence case and terms consistent: industry evaluator, faculty examiner, break up.

**Bugs found and fixed (test first, `__tests__/analytics.integration.test.js`):**
- The "industry evaluators" chart was always empty: its lookup joined groups on a field named
  `mentor`, but groups store `externalMentor`.
- Company names in the branch-per-company table and the dashboard showed the internal matching key
  ("acme analytics"); the API now also returns the name as written in the sheet.

**Tested:** backend 438 tests (46 suites), frontend 20, clean build; checked in the browser on the
local copy.

## 2026-11-03 → 11-07: The UI rebuild ("SPIT Navy" design)

**Built** (branch `feature/role-access`, not pushed): every main page rebuilt from the approved
design, one slice per commit, data logic unchanged.
- Slices 1–6 (earlier): theme and shell, sign-in, office dashboard, student home and results,
  evaluator "My groups", student weekly reports and documents.
- Slice 7 Students: filter chips, search, branch/group filters, weekly-report bars, status, paging.
  New `GET /api/dashboard?full=1` so "reports behind" uses the dashboard's own rules.
- Slice 8 Import a sheet: tabs, 3 steps, preview tiles, last import with undo.
- Slice 9 Make groups and slice 10 Groups & examiners: group cards, examiner rows, one bulk-action menu.
- Slice 11 Analytics: KPIs, ranked bars (shared `RankedBars`), branch donut, tech split, lookup.
- Slice 12 Marks & evaluation and Result sheet: weights card, draft/published banner, weights bar.
- Slice 13 Corrections and Documents to review: shared `ReviewQueue` cards.
- Slice 14 Mail & reminders, Users, Locks, Audit log.

**Tested**
- Backend **436 tests** (45 suites), frontend **20 tests**, strict production build clean after every slice.
- **In the browser on a real server with test data:** import a sheet (preview 2 new / 1 different /
  1 missing UID → import → undo), make and save groups, break one up, open every group dialog,
  analytics lookup, edit a mark (final score updates), publish and hide results, approve a student's
  correction, verify and send back documents, reminder preview per group, user chips and panels,
  lock a marks part, audit log shows each action. No page scrolls sideways at about 500px wide.

**Bugs found and fixed**
- **A student could be put in two groups** (`8328c22`). The generator trusted the student's copied
  "assigned" flag; when that drifted from the group's member list, the student was grouped again.
  It now also excludes everyone already in a group. Test first.
- **Hand-added students were missing from company analytics** (`48fa1fe`). Only the import set
  `standardized_company_name`; "Add a student" left it blank and editing a company left the old
  one. Both now set it; the audit log still lists only the fields the office changed. Test first.
- **Groups & examiners:** garbled expand arrows (an encoding mix-up) and every reload replacing an
  action's message with "Loaded N groups" plus a full-page spinner.
- **Students page Group column** read the copied group name, so it could disagree with "No group";
  it now reads the groups' member lists. The unused `getGroups` API call pointed at a route that
  doesn't exist; it now uses `/groups/list`.

**Still open:** renaming a group doesn't update the copied group name on its students, so the
Marks page loses that group's examiner names (flagged as a separate task).

## 2026-10-29 → 11-02: Role access, Phase 5 (before real users), part 1

**Built** (branch `feature/role-access`, not pushed)
- **T17f Guessable passwords refused** (NIST 800-63B): all digits, repeats, keyboard/alphabet
  runs, and passwords made only of common or local words plus digits ("Password@2026",
  "Spit@2026intern"), including the person's own name.
- **T17f Dependencies:** runtime `npm audit` 0 in both backend `package.json` files (Express
  4.22.3, Mongoose 7.8, **Nodemailer 6 → 10**); browser bundle axios 1.21, react-router 7.18 (an
  open-redirect fix); Node pinned to 22 LTS. CRA build-tool findings deferred (not shipped).
  Dead `/api/upload/*-with-details` routes deleted.
- **T17 httpOnly cookie sessions** (backend + frontend): cookie only, no token in the response or
  the browser, CSRF header on writes, logout and password change clear the cookie, Vercel `/api`
  rewrite, `TRUST_PROXY_HOPS`.

**Tested**
- Backend **427 tests** (44 suites, 3 clean runs), frontend **20 tests**, strict build clean.
- Nodemailer 10 against a fake SMTP server on 127.0.0.1 (attachment delivered, Gmail preset intact);
  the real-server e2e A still 26/26.
- **In the browser on the real server:** sign-in → dashboard data via the cookie only → no JWT in
  `localStorage`, cookie invisible to `document.cookie` → write without the header 403
  `CSRF_CHECK_FAILED`, with it 201 → Logout → API 401 → student first sign-in → forced change
  through the app → new password → student home, which survives a reload.

**Bugs found and fixed**
- **A flaky dashboard test** (failed once in 4 full runs): the attention lists had no sort, so
  their order depended on MongoDB. Sorted by UID and group name.
- **Dates a day behind in India:** "posted / published / submitted" dates were the UTC day, so
  anything before 5:30 am IST showed yesterday. `localDay()` formats in the user's time zone.
- **Two of my e2e scripts didn't blank the mail settings** (B and C). Never run since the incident,
  but fixed so they can't pick up the real Gmail credentials.
- Jest run from `backend/` picked up the new test helper as a test file; moved to `testHelpers/`.

- **T17e Error alerts** (added the same day): 5xx → email to `ALERT_EMAIL`, at most once per 15
  min per error and 20 a day, no personal data. 6 unit tests (throttle, daily cap, masking, never
  throws); 433 backend tests. Every local test script also blanks `ALERT_EMAIL`.

**Still to do in Phase 5:** staging (needs Soham's accounts) to measure the client IP behind
Vercel and run the load check; privacy notice + help (T17d); the uptime check (T17e, needs an UptimeRobot account); deleting the
duplicate root `package.json` once Render's build folder is confirmed.

## 2026-10-29: Role access, Phase 4 (office tools + test screens) = Checkpoint D

**Built** (branch `feature/role-access`, not pushed)
- **T16c Deadlines:** the office sets a due date per weekly report, per document and for marks
  (`PUT /api/year-settings/deadlines`). The progress tracker shows "due" and turns overdue steps
  into "needs attention".
- **T16e Notices:** announcements to all, to students (optionally one branch) or to evaluators;
  shown on their home pages. Plain text only.
- **T16b Cycle dashboard:** counts per stage plus a "needs attention" list (no group, no evaluators,
  marks not submitted, overdue reports/documents, pending corrections), from `utils/cycleStatus.js`.
- **T16d Reminders:** preview, then **Send** (admin only). One combined email per person,
  sent in the background (202 + a batch you can watch), skipping anyone reminded in the last 24 h
  and staying under a daily limit (`REMINDER_DAILY_LIMIT`, default 450).
- **T16 Users page:** filter by role, search, 50 per page, "never signed in", and a
  **Provision accounts** panel (the CSV downloads once).
- **T13–T15, T16f test screens** (the real design belongs to the other team): sign-in that picks the
  most recent year automatically, forced password change, forgot/reset pages, per-role menus and
  route guards; student home, weekly reports, documents and results; evaluator "My groups";
  office corrections, documents to review, deadlines, notices, reminders, result sheet with Publish.

**Tested**
- Backend **396 tests** (43 suites), frontend **17 tests**, `CI=true` build clean.
- **Browser walkthrough (Checkpoint D)** on a throwaway database with mail switched off:
  student first sign-in → forced change → home with progress (an overdue week) → correction
  request → weekly report; admin approves the correction → dashboard → reminders (0 sent, safely
  failed because mail is off) → deadline makes the dashboard show 3 overdue documents → COMPS notice
  → provision examiners → result sheet (draft) → **Publish**; evaluator sees only Group 7 and only
  the two external columns → a 120/100 mark is refused → marks saved → roster downloaded →
  **Submit** (inputs disabled); student sees the COMPS notice, results (66.9, checked by hand:
  10 + 7.5 + 10 + 20 + 10 + 9.375) and submits a document (a `javascript:` link is refused);
  office verifies it and the queue empties; the result sheet shows the evaluator's marks.

**Bugs found and fixed**
- **Real email sent from a test run (incident).** The first browser run started `server.js`
  without blanking the mail settings, so the repo `.env` (real Gmail credentials) filled them in and
  pressing Send reminders mailed at least one test address before I stopped it. Fix: every test
  environment now sets all `SMTP_*`/`MAIL_FROM` to empty (dotenv never overrides a set variable),
  and seeds use only `example.com`/`example.org`. Jest was never affected (it mocks the mailer).
- **Students were refused at sign-in:** the year box defaulted to the oldest year (2025), where
  students have no access. Sign-in now defaults to "Most recent (automatic)": the server picks the
  newest year the account may use.
- **Marks errors named database keys** ("external_marks must be…"); now "Industry marks must be…".
- **Reminders failing as a whole showed only "(all)"**; the page now shows the reason.
- **Submitted marks looked editable** (they were disabled but styled like active inputs); now greyed.
- **Local static server served `index.html` for JS files on Windows** (path prefix check without
  `path.resolve`): test tooling only, fixed.
- **Full test suite timed out (27 failures) once** when run at the same time as the frontend build;
  396/396 when run alone. Lesson: don't run the in-memory-database suites alongside a build.

**Noticed, not changed (needs a decision):** a student whose internal viva isn't entered yet still
gets a final score (internal viva 0 counts as a real 0; only external marks of 0 mean "not entered").
This copies the office page's existing rule on purpose.

## 2026-10-29: Role access, Phase 3 (evaluators)

**Built** (branch `feature/role-access`, not pushed)
- **T10** `GET /api/me/groups`: an evaluator's own groups and students (name, UID, branch, email,
  company, title), only their own marks components, with locks and submission status.
- **T11** Roster download for their own group (the emailed file; builder moved to `utils/groupRoster.js`).
- **T12** Marks entry for their own students and own components; same range rules as the office;
  no lock override; audited old → new and visible in the student's History.
- **T12b** "Submit marks" per group, which the office can reopen per component.

**Tested**
- Backend: **370 tests** in 39 suites (14 new), green three runs in a row.
- **The real `server.js`, end to end** (22/22): provision and sign in (email typed in another case) →
  own groups only, no phone/pay/other components → roster for own group, 404 for another's →
  marks saved; another evaluator's student 404; the other type's component 403 → submit → edit 409 →
  office reopens → corrected → evaluator refused office pages → the student's published result
  shows the evaluator's mark → audited and in History → no student data in the server log.

**Bugs found and fixed**
- **After the office reopened one component, the evaluator couldn't resubmit**: my first version
  of "submit" required *none* of their components to be submitted. It now submits only what's open.
  Caught by reasoning through the reopen flow before running; covered by a test.
- **A flaky test from last week**: the results test took the first `year.results-publish` audit
  entry, but a refused request earlier in the file also writes one. Under full-suite load the order
  varied. It now matches its exact entry; the evaluator test was hardened the same way.

## 2026-10-22: Role access, Phase 2 (students), plus roadmap v2

**Planned.** Roadmap v2 approved (`ROADMAP.md`): launch in about 2 months; Soham picked dashboard,
deadlines, manual reminders, notices, submit marks, result sheet, document checklist (with weekly
report links), progress tracker, monitoring and clean-up for the launch, and mail-all, cross-year
reports and a new-year wizard right after it.

**Built** (branch `feature/role-access`, not pushed)
- **T6** `GET /api/me/internship`: own record, the real group (from its member list) and both
  examiners' names and emails. No marks, pay or ids.
- **T7** Students' corrections: the phone changes at once; dates, title and location become one
  change request per student; the office approves (conflict-safe) or rejects with a note.
- **T8** Weekly reports: a summary and a link per week, saved with an atomic recount.
- **T8b** Document checklist: four documents as links; the office verifies or rejects the exact link
  it opened.
- **T9** Final scores calculated on the server (same rules as the office page) and **Publish results**.
- **T9b** Official result sheet: list plus Excel (one sheet per branch), "draft" until published.
- **T8c** Progress tracker: six steps, each done / in progress / to do / needs attention.

**Tested**
- Backend: **356 tests** in 38 suites (85 new in this phase).
- The final-score code is compared with a verbatim copy of the office page's code on **1,000
  generated students**: identical on every one.
- **The real `server.js`, end to end** (throwaway replica set, 19/19 checks): provision → own
  password → own record (another student's UID in the query string is ignored) → phone at once,
  dates as a request → office approves → weekly report with "$" text → document verified →
  office queues closed to students → results hidden, then published → the student's score equals
  the result sheet → progress tracker right → no student email or phone in the server log.

**Bugs found and fixed before they shipped**
- **A weekly-report summary starting with "$" would have vanished.** Inside a MongoDB update
  pipeline, "$…" text reads as a field reference. Wrapped in `$literal`, and I confirmed the test
  fails without it.
- **An office approval could have overwritten a later correction.** Approvals now apply a field only
  if it still holds the value the student saw (conflicts are reported).
- **The office could have verified a document it never opened**, if the student replaced the link
  meanwhile. Reviews now name the exact link (409 otherwise).
- **My own audit test picked up the wrong entry under load** (earlier tests wrote similar entries);
  it now looks for its exact entry, and the polling in all new tests waits longer.

**Learned**
- **63.65 rounds to 63.6**, because it can't be stored exactly in binary. The office page does the
  same, so they agree; I'd expected 63.7 by hand. Recorded in DECISIONS with the one-place fix for later.

## 2026-10-22: Role access, Phase 0–1 (accounts for students and evaluators)

Plan: `ROLE_ACCESS_PLAN.md` (approved today). Contract for the frontend team: `API_ROLES.md`.
Branch `feature/role-access`, not pushed.

**Built**
- **T0 API contract** for every new endpoint: roles, shapes, error codes.
- **T1 Roles + default-deny gate:** `student`, `internal_examiner`, `external_evaluator`. Self-service
  roles reach `/api/me` only (403 `FORBIDDEN`, audited). Route mounting moved to `routes/index.js`.
- **T2 `GET /api/me`** and the account → record link (student UID / evaluator email, per year).
- **T3 Bulk provisioning** (`POST /api/users/provision`): one-time CSV of temporary passwords,
  idempotent, all-or-nothing, re-issue for a lost CSV.
- **T4 First sign-in:** temporary passwords (provisioned or admin-reset) must be changed before
  anything else works. **Rate limits keyed by account, not campus IP.** Optional `year` at sign-in;
  email usernames match in any case.
- **T5 Forgot / reset password by email:** single-use 30-minute links, only the token hash stored,
  no account enumeration, reset ends all sessions.

**Tested**
- Backend: **271 tests** in 29 suites (79 new). The gate test loops over every office router for
  all three new roles, for reads and writes, so a router added later is covered automatically.
- **The real `server.js` process, end to end** on a throwaway in-memory replica set (26/26 checks):
  - provision → temporary sign-in → only `/me` works → change password → old session dead
  - student refused five office areas and a write
  - evaluator signs in typing the email in another case
  - forgot-password answers identically for real and unknown accounts
  - 11th failed sign-in for one username → 429, while the next person on the same IP still signs in
  - refused probes and reset outcomes are audited; provisioning is audited without passwords
  - the server log holds no student email
- Measured: hashing 410 temporary passwords at bcrypt cost 12 ≈ 146 s, cost 8 ≈ 8.5 s, cost 6 ≈ 1.8 s
  (laptop). This is why temporary passwords use cost 6 (see DECISIONS).

**Bugs and risks found before they shipped**
- **Every non-admin role was treated as staff** in the auth middleware. Any new role would have
  had full office access. Fixed first (T1); unknown roles now fail closed.
- **The general API limit (1,000 per 15 min per IP) would have blocked the whole campus**: 400
  students behind one NAT address. Now per signed-in account.
- **Change-password shared the per-IP login limiter**: 10 wrong passwords anywhere on campus would
  have blocked every student's first sign-in. Now per account.
- **The admin Users form accepted any role in the list**, which now includes `student`, and could
  have promoted a student account to admin. Office roles only, and self-service accounts can't be
  promoted (tests).
- **Provisioning at bcrypt cost 12 would have exceeded the 60 s request timeout** on Render's free
  tier (measured above).
- My own test design: the strict per-account forgot-password limit (3 an hour) carried state
  between tests that reused one account, so each test now uses its own.

**Noticed, not acted on**
- Sign-in answers faster for an unknown username than a known one (no bcrypt), and says
  "disabled" before checking the password. Both predate this work; student UIDs are guessable
  anyway, so the gain to an attacker is small.
- `GET /api/users` now lists every student account too; filtering and pagination are T16.

## 2026-10-09: Phase 5: hardening the rest

**Built** (skipped on request: concurrent-edit protection, cookie sessions / 2FA, mobile layout)
- **CI** (`.github/workflows/ci.yml`): backend tests, plus frontend tests and the `CI=true`
  build on every push.
- **Privacy:** personal data removed from server logs; `redact()` on error logs; every export
  audited, including browser-side ones.
- **Accounts:** *My Account* change-password page; admin *Users* page; `/api/auth/change-password`, `/api/users`.
- **Database validation:** `backend/db/validators.js` + `npm run schema-validation` (read-only
  unless `--apply`).
- **Speed:** evaluator directory 90 → 3 queries (~1 s → ~80 ms on production data); stale group
  searches cancelled.
- **Security:** SheetJS 0.18.5 → 0.20.3 (two high advisories cleared in all three installs).

**Tested**
- Backend: **192 tests** in 21 suites. New: password rules, change password, user management
  (incl. abuse cases), DB validation, cold-start registration, mentor counts with the Recycle Bin,
  export audit.
- Frontend: 13 unit tests; clean `npm ci` + `CI=true` build.
- **In the browser** (throwaway local replica set):
  - **Accounts:** create (weak password refused), disable (then refused at sign-in), reset
    (signed out), sign-in with the reset password, change password (wrong current refused,
    mismatch caught, old password dead); staff blocked from Users.
  - **Audit:** every account action and export audit-logged; the server printed nothing beyond
    startup lines.
  - **Search:** cancellation proven by holding back the first query's request.
  - **Excel:** student import from a real `.xlsx` (dates exact), server-side marks import (decimal
    kept), server-side export (valid xlsx), browser export.
- **Production (read-only):** schema check (0 violations); mentor timing before and after, with
  output proven identical.

**Bugs found and fixed**
- **Evaluator directory crashed as the first page after any restart** (MissingSchemaError),
  found by the measurement script.
- **Group export logged every student's details** to the server logs.
- One production record's `null` viva marks would have tripped the first draft of the DB rules;
  the rule was corrected, not the data.

**Noticed, not acted on**
- `/api/upload/mentors-with-details` and `/internal-mentors-with-details` are dead (no frontend
  caller) and have the old N+1 pattern.
- `npm audit` still reports other advisories (root 41, frontend ~94, backend ~10), mostly in
  build/test tooling (`react-scripts`, `jest`); not triaged in this phase.
- Two separate backend installs (root and `backend/`) exist; which one Render uses is still unconfirmed.

## 2026-10-05: Phase 4: smoothness

**Built**
- **D1 Cold starts:** 60 s timeout, plus a "server is waking up" toast while a request is slow.
- **D2 Dialogs and toasts:** `ui/feedback.js` + `FeedbackHost`. All 27 native browser dialogs
  replaced. Type-to-confirm for "delete all evaluators" and permanent delete. Undo toast after
  moving a student to the Recycle Bin (admins).
- **D3 Loading and empty states:** skeleton rows on the two big tables; empty-year states on the
  Dashboard and Company Analytics; real error states with "Try again".
- **D4 Sessions:** expiry warning 5 minutes ahead; expired or revoked sessions explain themselves
  and return the user to the same page (open-redirect safe).
- Phase 3 pushed and verified live (Render redeployed, new pages in the Vercel bundle, CORS
  accepts the lock-reason header).

**Tested**
- Backend `npm test`: 158 passing. Frontend unit tests (new): 13 passing (session helpers, dialog
  store). `CI=true` build clean.
- **In the real app** (throwaway local replica set): an expired token on `/all-mentors?type=internal`
  went to sign-in with the explanation and came back to the same URL. "Move to Recycle Bin" →
  dialog → toast → Undo restored the student. The permanent-delete button stayed disabled until the
  exact UID was typed, and Escape cancelled. Locking the year used the new dialog. A locked-data
  edit showed "This data is locked", with "Change anyway" disabled under 5 characters, then saved.
- Not exercised locally: the cold-start toast (a local server never sleeps) and the empty-year
  dashboard (test data isn't empty).

**Bugs found and fixed**
- **The Dashboard and Analytics swallowed load errors**, rendering zeros, which looked exactly like
  an empty year. They now show the error with "Try again".
- **A 20 s timeout made every cold start fail**, because Render takes 30–60 s to wake.
- **Destructive dialogs focused the destructive button**, so Enter would delete. They now focus Cancel.
- **The "Remove Student Record" button said "permanently… cannot be undone"**, untrue since soft
  delete. It now reads "Move to Recycle Bin".
- **My earlier claim that the UI had no student-delete button was wrong.** Corrected in DECISIONS.
- A retried request copied the original's "slow" flag, which would have miscounted the waking-up
  notice. Reset on every request.

## 2026-10-05: Phase 3: lock and trace

**Built**
- **A4 Year lock** and **A5 marks locks** (`middleware/locks.js`, `routes/year-settings.js`,
  admin page *Locks & Finalisation*). Staff are refused (423). Admins are prompted for a reason,
  which is audited. A banner shows on every page while the year is locked.
- **A14 Audit coverage:** 16 previously unaudited write routes, sign-in attempts, old → new
  values on record edits, `lock.override` / `lock.refused` entries.
- **A15 Audit Log page** (admin) with filters and pagination. **A16 Student History**
  popup on the Marks & Evaluation page.
- Repository cleanup (37 files removed, archived locally), and the student CSV purged from all
  git history. Pushed by Soham; Render and Vercel verified running the new code.

**Tested**
- `npm test`: 158 tests, all passing (16 suites). New: locks (year + marks, staff/admin/reason,
  previews still allowed when locked, refused attempts audited), history and audit-log search,
  driven through the real routes.
- **In the real app** (throwaway local replica set, test accounts): admin locked "Industry
  evaluator marks" and the year from the new page. The banner appeared. An admin name edit
  triggered the reason prompt and saved. History showed who, when, the reason and old → new.
  Staff saw the read-only banner, got a clear refusal with no prompt, and data was unchanged.
  The Audit Log filtered by action and showed the override reason.

**Bugs found and fixed**
- Refused attempts on a locked year were not audited: the lock middleware answered before the
  route's audit step. Now logged as `lock.refused`. Found while checking the Audit Log page.
- Success message said "Saved marks" when only a name changed.

## 2026-10-05: Phase 2: making mistakes recoverable

**Built**
- **A7 Marks-import validation:** one shared, tested handler for the five single-field marks
  imports. Any invalid mark rejects the file and writes nothing. Decimals are kept. Changes are
  audited as `{uid, from, to}`. One `bulkWrite` instead of a round trip per row.
- **A8 Transactions:** generate / unassign / clear-all are all-or-nothing (`withTransaction`).
- **A3 Soft delete + Recycle Bin:** students are hidden, not erased. Admin-only bin with
  restore and permanent delete (UID must be typed to confirm). New page `/recycle-bin`.
- **A6 Import preview:** every import shows new / changed (field by field) / unchanged /
  binned / error rows before anything is written. Add-only by default.
- **A2 Undo last import:** added students go to the Recycle Bin; changed fields revert unless
  someone edited them since.

**Tested**
- `npm test`: 143 tests, all passing (14 suites). New: marks-import planner + route with real
  `.xlsx` uploads, group transactions with forced mid-operation failures, soft delete across
  every read path, import planner + preview/apply/undo route.
- **In the real app** (built frontend + real backend on a throwaway local replica set, test
  accounts): a sheet with one changed, one unchanged, one new, one invalid-branch and one
  missing-UID row previewed exactly right. Import stayed disabled until the error rows were
  explicitly skipped. "Also update" changed the company but kept a stored remark despite a blank
  cell. Undo reverted the change and moved the new student to the bin. Staff could not see or
  call the bin (403). The admin restored the student from the bin.
- Frontend `CI=true` build compiles cleanly.

**Bugs found and fixed**
- *Zero treated as blank:* `String(value || '')` turned a numeric `0` ("did not attend") into
  `''`. Caught by a planner test; fixed with `??`.
- *Marks truncated:* the old imports used `parseInt`, so a viva mark of 32.5 became 32.
- *Import overwrote data with blanks and "today":* the page's parser sent missing columns as `''`
  and missing dates as `new Date()`. The real sheet has no date columns, so **every import so far
  set start/end dates to the import time**. The stored dates are not meaningful.
- *Invented UIDs:* rows without a UID were imported as `AUTO-1`, `AUTO-2`… (colliding across
  sheets), and the "Sr No" column was accepted as a UID.
- *Stale analytics after an update import:* the derived `standardized_company_name` was hidden
  from the diff and therefore not written. Caught by an integration test.
- *Clear-all query bug:* `{ $ne: null, $ne: '' }` in one object keeps only the last `$ne`. Replaced with `$nin`.

**Noticed, not yet acted on**
- Production start/end dates are import timestamps, not real internship dates (see above).
- Local development now needs a replica set (Atlas, or `mongod --replSet`), because of transactions.

## 2026-10-05: Phase 1 of the data-protection plan

**Built**
- Committed the earlier hardening work (roles, audit log, rate limits, write whitelists, tests).
- Stopped tracking the real student CSV; git now ignores spreadsheets and backups.
- **Instant session control:** per-request account check plus `tokenVersion`. New
  `POST /api/auth/logout`, and the frontend Logout button calls it.
- **Evaluation weights:** explicit admin-only Save with confirmation. The server validates
  (`utils/evaluationSettings.js`). The auto-save on page load is gone.
- **Marks endpoint** `PUT /api/internships/:id/marks` with range validation (`utils/marks.js`)
  and before → after audit. The Evaluation page uses it and shows the stored values. UID is no
  longer editable inline.
- **Admin-only UI:** "Delete All evaluators" and "+ Add New Sender Email" hidden from staff.
- **Backups:** `npm run backup` / `npm run restore`, a nightly encrypted GitHub Action, and `docs/RUNBOOK.md`.

**Tested**
- `npm test`: 90 tests, all passing (unit + integration against in-memory MongoDB).
- Session integration: logout, disable and demote each cut off an existing token immediately.
- Marks integration: saves valid marks, rejects out-of-range marks with no partial write,
  ignores smuggled `uid`/`name`, writes old/new values to the audit log.
- Backup round trip: encrypted backup → restore keeps documents, ObjectId/Date types and unique
  indexes; refuses to restore over non-empty data; wrong passphrase fails.
- **Real data:** backed up production (read-only, 1,378 documents across 16 collections),
  restored it into a throwaway in-memory MongoDB, and all counts and the unique `uid` index
  matched. The local copy was deleted afterwards.
- **In the real app** (built frontend + real backend on a throwaway in-memory database with
  generated test accounts):
  - admin: weights load with no save request on page load; 110% is refused, 100% saves and survives a reload
  - inline mark edit saves and survives a reload; viva 99 is refused with a clear message; UID not editable
  - staff: weight inputs disabled with an explanation; a direct API call to change weights gets 403;
    "Delete All evaluators" not shown
  - Logout calls the server, and the old token then gets 401 "Your session has ended"
  - *Not clicked through:* hiding "+ Add New Sender Email" for staff (needs a group with a mentor
    in the mail dialog). It's a one-line conditional, and the server refuses staff anyway.
- Frontend: `CI=true` production build (warnings fail) compiles cleanly.

**Bugs found and fixed**
- *Inline mark edits silently discarded.* The record-edit route had been whitelisted to ignore
  marks, but the Evaluation page still sent marks there and showed them as saved. Fixed with
  the dedicated marks endpoint.
- *Weights could reset to defaults* if the settings request was slow (Render cold start),
  because the auto-save fired before the real values had loaded. Fixed by removing auto-save.
- *Save/Discard buttons missing after my first edit:* a scripted replacement silently failed on
  Windows CRLF line endings. Caught by the strict build's "assigned but never used" warning,
  then fixed. Lesson: treat lint warnings as errors locally too, which Vercel does with `CI=true`.
- *Canonical EJSON turned metadata numbers into wrapper objects*, so the backup version check
  failed. Fixed by keeping metadata as plain JSON and only the data in canonical EJSON.

**Noticed, not yet acted on**
- `spit-internships-2025.weeklyreports` (274 docs) has no model in the current code; it's a
  legacy collection. Backups include it; don't delete it without checking.
- `spit-common.users` holds two orphaned records with no username, from an older schema.
- No `auditlogs` exist in production yet: the audit trail starts with this deploy.

## 2026-09-12: Hardening phase 0 (earlier session)
Roles, year access, rate limiting, lockout, helmet, upload limits, field whitelists, audit
log, regex escaping, error redaction, Bootstrap removal, error boundary, guarded destructive
scripts. 40 unit tests. (The original audit plan was archived during the 2026-10-05 repo cleanup; its open items live in `docs/PLAN.md`.)
