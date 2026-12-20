# Decisions

One entry per significant choice: what, why, what else was considered, and what we gave up.
Newest first.

---

## 2026-12-20: Complete migration from MongoDB/Mongoose to PostgreSQL (Supabase) with 4 data-model & 7 performance upgrades

**What.** Replaced Mongoose and MongoDB Atlas completely with `pg` (`8.23.1`) targeting **PostgreSQL 17.6 on Supabase** (schema `portal`, 22 operational tables, composite `(year, ...)` primary/foreign keys, 39 `CHECK` constraints, `portal.active_internships` `security_invoker = true` view, and `academic_year_isolation` Row-Level Security on all 16 year-scoped tables). Migrated all **1,911 real production documents** (`2025` + `2026`) via a strictly read-only MongoDB snapshot (`export-mongo-snapshot.js` → `import-mongo-backup.js`) while leaving MongoDB Atlas untouched.

**Why.**
1. **Relational integrity:** Students, evaluation groups, examiners, weekly reports, documents, and change requests are inherently relational. Denormalized group names and `Mentor.isAssigned` flags drifted in MongoDB; in PostgreSQL `portal.group_members` and `portal.group_examiners` are the single source of truth via live `JOIN`s.
2. **True nullable marks (`NULL` vs `0`):** MongoDB defaulted marks to `0`, making "not entered yet" and "awarded zero" indistinguishable. PostgreSQL stores unentered marks as `NULL` (`Pending`) and explicit `0` as a genuine score.
3. **Performance on free-tier hosting:** Replaced per-row loops with set-based `UNNEST(...)` bulk writes, consolidated dashboard/analytics waterfalls into `/api/dashboard/overview` and `/api/analytics/overview`, added `pg_trgm` trigram search + GIN `audit_logs.target_uids` + partial covering analytics indexes, stripped weekly essay blobs from `cycleStatus.js`, and added 5s instant-invalidation caches for `users` and `year_settings`.
4. **Render IPv4 compatibility:** Render web services are IPv4-only while Supabase's direct host is IPv6-only, so Render and GitHub Actions connect through Supabase's IPv4 **Session pooler** (`port 5432`), with `db/connection.js` normalizing cloud TLS options cleanly and using a 15s connection timeout for serverless cold wakes.

**Alternatives rejected.**
- *Dual-DB `DB_ENGINE` runtime switch:* Doubles maintenance surface and test complexity; keeping MongoDB Atlas untouched as an external rollback source is safer and cleaner.
- *Database-per-year in PostgreSQL:* Separate connection pools per year exhaust free-tier connection limits; composite `(year, ...)` keys + Row-Level Security provide strong tenant isolation over one shared `pg.Pool`.
- *Requiring `psql` CLI for migrations/imports:* Fragile across Windows/Render/CI environments; pure-Node `pg` (`migrate.js`, `import-mongo-backup.js`, `backup.js`, `restore.js`) works everywhere with zero external binaries.

**Trade-offs.** Every integration test now runs against a real PostgreSQL instance (local disposable cluster or CI `postgres:16-alpine` service) instead of `mongodb-memory-server`. Added an explicit safety guard in `migrate.js` and `postgresTestDb.js` so tests refuse to truncate or reset any database whose name does not end with `_test`.

---

## 2026-11-15: Phone changes need office approval; weekly reports only for weeks an admin opens

**What.** (1) A student's new phone number now goes to the office's Corrections queue like every
other correction, instead of changing at once. (2) Students can submit or edit a weekly report only
for weeks an admin has opened on the Locks page (`YearSettings.openWeeks`); every other week returns
403 `WEEK_NOT_OPEN`. A new year starts with no week open.

**Why.** Both were the office's request. The phone number is how examiners and the office reach a
student, so a typo or a wrong number should be caught by a person. Opening weeks one at a time stops
students from filling in future weeks in advance, or quietly rewriting old ones after they were read.

**How.** The phone joined `APPROVAL_FIELDS`, so it reuses the existing change-request flow (one open
request per student, applied only if the record still holds the old value). Open weeks are a list of
numbers on the year's settings, changed with `$addToSet` / `$pull`, so opening twice is harmless;
every change is audited. The check runs on the server; the student page only hides closed weeks.

**Rejected.** *Opening weeks by date* (auto-open on the deadline): less control, and the office
already decides when a week is due. *Staff can open weeks too*: kept admin-only to match the other
locks; easy to widen. *A separate "closed" message per week on the student page*: the page simply
offers only open weeks, which is clearer.

**Trade-off.** More work for the office: someone must open each week, and approve phone changes.
The progress tracker and reminders still count a missed past week as overdue even if it is closed.

---

## 2026-11-07: Rebuild the frontend from an approved design, one page per commit

**What.** Every page now follows the "SPIT Navy" design the office approved on 2026-11-02 (navy
sidebar for the office, a top bar with tabs for students and evaluators, cards, charts). It was
rebuilt in 14 slices; each slice kept the page's data logic and replaced only its layout.

**Why.** The old pages were a test harness and looked it. Slices kept the app working the whole
time and made each change small enough to check by hand in the browser.

**Rejected.** *A component library* (MUI, shadcn): heavier, and it would have fought the approved
design. Tailwind tokens plus a few shared components were enough. *One big rewrite*: impossible to
review or test, and a regression anywhere would block everything.

**Smaller choices inside it.**
- *The Students page reuses the dashboard's calculation* (`GET /api/dashboard?full=1`) for "reports
  behind" and "documents overdue", so the pages and the reminder emails always agree.
- *Group membership is read from the groups' own member lists*, not the copied group name on each
  student, which can drift (see ARCHITECTURE section 4).
- *Bulk group actions sit in one menu*, so the dangerous one ("Break up all groups") is not a
  button next to everyday ones.

**Trade-offs.** Some old pages are long (Groups & examiners is still about 1,200 lines). I changed
their layout but didn't split them up, to keep each slice's risk low.

---

## 2026-11-02: Error alerts by email from the server itself, throttled

**What.** When the API answers a 5xx, `utils/errorAlerts.js` emails `ALERT_EMAIL` through the
portal's own mail account. The same error (method + route + first line of the message) is mailed
at most once per 15 minutes, with a count of skipped repeats; at most `ALERT_DAILY_LIMIT` (20)
alerts a day. Paths are masked (ids, UIDs, emails) and messages redacted. Off when `ALERT_EMAIL`
is blank.

**Why.** Today nobody would know the API is failing until the office calls. This costs nothing
and needs no new account. Throttling matters: a broken endpoint hit by 400 students would
otherwise send hundreds of emails and use up the Gmail quota that rosters and reminders need.

**Rejected.** *Sentry or a log service* (another account, and student data could end up in a
third-party dashboard; worth it at a bigger scale). *Alerting on 4xx* (those are users' mistakes,
not outages).

**Not covered.** If the whole server is down it can't send anything. That's what the external
uptime check on `/api/health` is for (UptimeRobot, free; needs Soham's account).

---

## 2026-11-02: Sessions in an httpOnly cookie, served through a Vercel rewrite, with a CSRF header

**What.** Sign-in sets `spit_session` (HttpOnly, SameSite=Lax, Path=/api, Secure in production,
12 h) and no longer returns the token. Every cookie-authenticated write must carry
`X-CSRF-Protection: 1`. Vercel forwards `/api/*` to Render, so the browser talks to one domain.
The browser keeps only display info and `expiresAt`.

**Why.** With the token in `localStorage`, any injected script (an XSS bug, a compromised npm
package) could read it and use the session from anywhere for 12 hours. An httpOnly cookie can't be
read by scripts at all. Before ~400 students sign in, that's worth it.

**Why the proxy.** A cookie set by `onrender.com` for a page on `vercel.app` is a third-party
cookie: Safari blocks it and Chrome is restricting it. Behind the rewrite the cookie belongs to the
portal's own domain.

**Why the CSRF header.** Cookies are sent automatically, which is what CSRF abuses. SameSite=Lax
already stops other sites' POSTs carrying the cookie; the custom header is a second lock: a page
on another site can't add it without a CORS preflight, which our origin allowlist refuses. It
needs no token storage, unlike synchronizer tokens.

**Rejected.** *Keep `localStorage` and rely on CSP* (one XSS bug still leaks the token).
*Cookie straight from onrender.com with SameSite=None* (third-party cookie, blocked by Safari, and
needs a real CSRF token). *Short access token + refresh token* (more moving parts for a portal used a
few weeks a year; tokenVersion already gives instant logout).

**Trade-offs.** Bearer headers still work for scripts and tests. Requests now pass through Vercel
first, so the client IP Render sees may change: `TRUST_PROXY_HOPS` makes that configurable and
must be measured on staging. Deploying needs `REACT_APP_API_URL=/api` on Vercel and
`NODE_ENV=production` on Render (Secure cookie), in the same release.

---

## 2026-10-29: Refuse guessable passwords with a small built-in check, not a breach-list download

**What.** On top of "12+ characters, no username", `utils/password.js` refuses passwords that are
all digits, repeats ("abcabcabcabc"), alphabet or keyboard runs, or made only of well-known or
local words plus digits and symbols ("Password@2026", "Spit@2026intern", "P@ssw0rd2026!"),
including the person's own name. Look-alike characters (@→a, 0→o…) are swapped back only between
letters, so "2026" stays a number.

**Why.** NIST SP 800-63B recommends exactly this (block common, repetitive, sequential and
context-specific passwords) instead of "must contain a symbol" rules. It has to be in place before
~400 students pick their own passwords at first sign-in, and students are predictable: college
name + year.

**Rejected.** *Have I Been Pwned's range API* (sends a hash prefix of every new password to a third
party, and fails when it's down). *Bundling a 100k breach list* (hundreds of KB for a list that
mostly holds passwords our 12-character minimum already refuses). *zxcvbn* (a heavier dependency
for the same result here).

**Trade-off.** A determined user can still pick a weak-but-unlisted password; the rate limits and
bcrypt cost are the backstop.

---

## 2026-10-29: Dependency audit: fix what runs, document what only builds

**What.** Fixed every finding in code that runs: backend Express 4.22.3 (proxy-addr, body-parser,
qs), Mongoose 7.8, **Nodemailer 6 → 10** (many address-parsing bugs that could send mail to the wrong
domain; checked against a fake local SMTP server with an attachment, plus the Gmail preset), and in
the browser bundle axios 1.21 and react-router 7.18 (an open-redirect fix). Runtime audit: **0
vulnerabilities** in both backend `package.json` files. Node is pinned to **22 LTS** (`engines`, CI),
because Nodemailer 10 needs Node 20+ and Node 20 reached end of life in April 2026.

**Deferred, on purpose.** The remaining frontend findings are all inside Create React App's build
tooling (webpack-dev-server, svgo, jest…). None of it ships to users' browsers; the only fix is
migrating off CRA (to Vite), which is a project of its own and touches the other team's build.
Review again when the other team's frontend replaces this one.

**Rejected.** *`npm audit fix --force`* (would install `react-scripts@0.0.0`, i.e. break the build).

---

## 2026-10-29: Reminders go out only when an admin clicks Send, in the background, under mail limits

**What.** `GET /api/reminders/preview` shows who would be reminded of what; `POST /api/reminders/send`
answers **202** with a batch id and sends in the background, one combined email per person
(students: overdue weekly reports and documents; evaluators: marks not submitted). Admin only.
Anyone reminded successfully in the last 24 hours is skipped, and each 24 hours stays under
`REMINDER_DAILY_LIMIT` (default 450, since a normal Gmail account sends about 500 a day).

**Why.** Soham asked for no automatic mail: the office decides when to nudge people. Sending 400
emails takes minutes on Render's free tier, longer than a browser request should wait, so the
request returns at once and the page polls the batch. The 24-hour skip means a double click or a
second admin can't spam anyone.

**Rejected.** *A scheduled job* (explicitly not wanted, and Render's free tier sleeps anyway).
*A job queue such as BullMQ + Redis* (another paid service for one button used a few times a year;
the batch document in MongoDB is enough). *One email per overdue item* (a student with 3 overdue
weeks would get 3 emails).

**Trade-off.** If the server restarts mid-batch, the rest of that batch isn't sent; the batch shows
how far it got, and clicking Send again only reaches the people still owed.

---

## 2026-10-29: Dashboard and reminders share one calculation; deadlines live on the year settings

**What.** `utils/cycleStatus.js` is one pure function that turns the year's data into stage counts
and "needs attention" lists. The dashboard shows it; reminders are built from the same lists.
Deadlines are one date per key (`week1…week52`, each document, `marks`) on `YearSettings.deadlines`.

**Why.** If the dashboard and the reminders counted "overdue" differently, the office would see
3 overdue and remind 5. One function, tested once, can't disagree with itself. Deadlines belong to
the year like the locks do, so a new year starts clean.

**Rejected.** *Storing a status per student* (it goes stale whenever data changes; the numbers are
small enough to compute on demand: ~400 students, a few queries).

---

## 2026-10-29: Notices are exempt from the year lock; sign-in picks the newest year by itself

**Notices.** The year lock freezes marks and records once a year is final, but the office still
needs to post "Results are out" or "Viva moved to Friday" afterwards. Notices change no evaluation
data, so `/notices` is on the lock's exempt list. They're plain text, never rendered as HTML.

**Automatic year.** Sign-in used to default to the first year in the list (2025), where students
have no access, so they were refused. The year box now defaults to "Most recent (automatic)" and
the server picks the newest year the account may use. Staff can still choose an older year.

**Users list.** It defaults to office accounts: with ~400 students it would otherwise open on a
wall of student accounts. Filters show students or evaluators, with search and 50 per page.

---

## 2026-10-29: The current frontend is a test harness for the role pages

**What.** The student, evaluator and new office pages in this repo are deliberately plain: they
exist to prove the API works end to end in a browser. The other team builds the real design from
`API_ROLES.md`. Shared pieces (`useApiData`, `LoadGate`, `RoleRoute`, `saveBlob`) keep each page
short.

**Why.** Soham: "working on the backend + current frontend for testing purpose only". Spending
design effort here would be thrown away.

**Rule that came out of it.** Test environments never send real mail: every spawned server blanks
`SMTP_*` and `MAIL_FROM`, and seeds use only `example.com`/`example.org` (after one real email went
out during the first browser run; see PROGRESS).

---

## 2026-10-29: Evaluators mark their own students in the portal

**What.** `GET /api/me/groups` (own groups, own students, own components), a roster download,
`PUT /api/me/students/:uid/marks`, and "Submit marks" per group, which the office can reopen per
component. Industry evaluators: industry marks + external viva. Faculty: internal viva.

**How "only their own" is enforced.** `utils/evaluatorScope.js` builds every group query from the
evaluator's own mentor record (`externalMentor` or `internalMentor` = them). A student or group
outside that filter isn't "forbidden", it simply isn't found: 404 with the same message as a UID
that doesn't exist, so an evaluator can't probe which UIDs exist. A mark field that belongs to the
other evaluator type is refused outright (403 `COMPONENT_NOT_ALLOWED`) before anything is saved.

**Submit marks.** Stored on the group as `marksSubmissions: [{field, submittedBy, submittedAt}]`. The
submit is one conditional update ("only if none of these is submitted yet"), so a double click
can't record twice. The office reopens one component at a time; resubmitting covers only what
was reopened.

**Roster.** The download is the same file evaluators get by email, so it includes student phone
numbers like the email does. If the office ever wants phones out, they go out of both, because
`utils/groupRoster.js` is now the single builder.

**Rejected.** *Letting evaluators override locks with a reason, as admins can* (the lock exists
so finished marks stay finished; corrections go through the office). *Checking group membership
with a separate "is this my student?" query before every write* (scoping the queries themselves
can't be forgotten).

---

## 2026-10-22: Final scores calculated on the server, copying the office page's rules exactly

**What.** `utils/finalScore.js` calculates each student's weighted final score. Students see it at
`GET /api/me/results`, only after an admin presses **Publish results**
(`POST /api/year-settings/publish-results`), which is independent of the year lock. Until now
the score existed only in the office's browser (`EvaluationOverview.js`).

**Why copy the browser's quirks instead of "fixing" them.** If the server and the office's table
gave different numbers, a student and the office would see different results for the same
student. So the server reproduces the page exactly:
- Weekly and viva percentages are rounded to whole numbers *before* weighting (7 of 8 weeks is
  used as 88%, as the page shows it).
- Industry marks of 0 count as "not entered" while a viva of 0 counts as 0 (known issue #5: the
  database can't yet tell "not uploaded" from "scored zero").

**How I know they match.** The test file contains a verbatim copy of the browser's functions and
compares them with the server on 1,000 generated students (600 with awkward values, 400 complete).
Every one matches. `toFixed` is safe to share between them because its rounding is specified
exactly by the ECMAScript standard, so every browser and Node agree.

**The official result sheet (T9b)** uses the same function: `GET /api/results` and an Excel export
with one sheet per branch plus "All", named `-draft` until results are published. It's `.xlsx`,
not CSV, on purpose. Typed string cells in `.xlsx` are never run as formulas, while CSV opened in Excel
would need the `'` guard the provisioning CSV has.

**A floating-point edge case, found at Checkpoint B.** A student whose exact total is 63.65 gets
**63.6**, not 63.7: 63.65 can't be stored exactly in binary floating point (it's held as
63.6499999…), so rounding to one decimal goes down. The office page does the identical arithmetic
and shows 63.6 too, so nothing disagrees. But it isn't "school" rounding. Once the office page reads
the server's number, the fix is one change in `utils/finalScore.js`: do the sum in integer
hundredths (weights like 12.5 are exact halves) and round that.

**Next step this enables.** The office page can switch to the server's number. Fixing issue #5
(null for "not entered") and the rounding above then become changes in one place.

---

## 2026-10-22: Document checklist: links, verified against exactly what the office opened

**What.** Offer letter, joining letter, completion certificate and final report, as links (Soham:
links only). Students submit; the office verifies, or rejects with a note the student sees. The
offer letter already existed as `documentLink` from the placement sheet: it shows as `imported`, and
a new submission keeps `documentLink` in sync so the office's existing pages stay right.

**The race this guards against.** The office opens a link, the student replaces it, and the office
clicks Verify: the office has now "verified" a document it never saw. So the office sends the link
it reviewed, and the update only applies if that is still the submitted link (409 otherwise). This
is the same idea as change requests applying a field only if it still holds the old value.

**Rejected.** *Real file uploads* (needs storage; Soham chose links). *A separate documents
collection* (the checklist is small and always read with the student, so it lives on the record).

---

## 2026-10-22: Students submit weekly reports where the office already looks

**What.** `PUT /api/me/weekly-reports/:week { summary, link }`, both required (Soham's choice). The
summary goes into `weekly_report_data.weekN`, the field the office's Excel import writes and its
viewer reads. The link goes beside it in `weekly_report_links.weekN`, and the viewer returns it too.
A week is refused once the office locks weekly reports; students have no override.

**Why one atomic update.** Saving the week and recounting `weekly_reports_completed` happen in
a single update pipeline, using the same rule as the import (weeks with a non-empty summary).
A student's submission and an office import landing at the same moment can't leave the count wrong.

**A bug that would have slipped through.** Inside an update pipeline, a string starting with `$` is
read as a field reference, so a summary like "$100 stipend arrived" would have silently vanished.
Student text is wrapped in `$literal`. A test proves it, and I checked that the test fails when the
`$literal` is removed.

**Links.** `utils/links.js` accepts only `https://` links to a real host: no `http:` (readable in
transit), no `javascript:`/`data:` (would run code when the office clicks), no `user:pass@` (a
phishing trick that hides the real host). The document checklist reuses it.

---

## 2026-10-22: Students' corrections go through office-approved change requests

**Context.** Soham decided that data comes from both the office's sheet import and the students,
with the **office approving students' changes**.

**What.**
- A student's **phone** changes at once (their own contact detail, audited old → new).
- **Internship facts** (start and end dates, title, company location) become a **change request**:
  one per student, fields stored as `{from, to}`. Sending again adds to the open request, and
  sending a field's current value withdraws it.
- The office lists the queue (oldest first), then approves, or rejects with a note the student
  sees. Approvals and student edits appear in the student's History.

**Safety choices.**
- **One open request per student, enforced by the database.** A partial unique index on
  `{studentId}` where `status: 'pending'`. Two racing submissions can't create two requests:
  the loser hits the index and is folded into the winner.
- **An approval never overwrites a later correction.** Each field is applied only if the
  record still holds the `from` value the student saw (a conditional update, inside one
  transaction with the status change). Anything else is reported as a conflict. This is the same idea
  as "undo import" refusing to revert fields edited since.
- **Decided once.** Approve and reject only act on a request that is still pending (409 otherwise).
- **One bad value rejects the whole edit**, and the end-before-start check also counts dates
  still waiting for approval.

**Rejected.** *Letting students edit facts directly* (Soham chose approval; imported data would
be silently overwritten). *Snapshotting the whole record per request* (approval would overwrite
unrelated fields changed since). *Many open requests per student* (the office would have to
reconcile them).

---

## 2026-10-22: Forgot password by email, built to leak nothing

**What.** `POST /api/auth/forgot-password { username }` emails a single-use link valid for 30
minutes. `POST /api/auth/reset-password { token, newPassword }` sets the new password.

**Security choices, each closing a specific attack.**
- **Same answer, sent first.** The 200 response is identical for real and unknown accounts, and
  goes out *before* the lookup and the email, so neither the message nor the response time
  shows who has an account (account enumeration).
- **Only a hash is stored.** The token is 32 random bytes; the database keeps its SHA-256.
  A leaked copy of the users collection can't reset anyone. SHA-256 and not bcrypt, because the
  token is random and long (nothing to brute-force), and a fast deterministic hash lets the
  server look the account up by it.
- **Link address from config, never from the request.** Building it from the `Host` header would
  let an attacker request a reset for a victim with a forged host, so the emailed link points
  at the attacker's site, and the victim's click hands over the token (host-header injection).
- **Single use, atomically.** The token is claimed in the same update that sets the password,
  filtered on the token hash, so two racing requests can't both succeed. A weak password is
  refused *before* that update, so it doesn't burn the link.
- **A reset ends everything.** `tokenVersion` is bumped (all sessions end), `mustChangePassword`
  and any sign-in lockout are cleared (proving control of the inbox is a stronger check than a
  temporary password).
- **Mail-bombing limits.** 3 requests per account per hour (across all IPs) and 50 per network
  per hour. A new request replaces the previous link.
- **Disabled accounts and accounts without an email get no mail.** Each request's outcome
  (`sent`, `no-account`, `no-email`, `disabled`, `failed`) goes to the audit log, so the office
  can answer "I never got the email".

**Refactor.** The SMTP transport moved from `routes/send-mail.js` to `utils/mailer.js`, unchanged,
so group mails and system mails share one transport.

**Trade-off.** The link sits in the user's mailbox and browser history until it's used or
expires; single use plus a 30-minute expiry keeps that window small, and the contract asks the
frontend to strip the token from the address bar.

---

## 2026-10-22: Temporary passwords must be replaced; rate limits keyed by account, not campus IP

**First sign-in.** Provisioned accounts, and any account an admin resets, carry
`mustChangePassword`. Sign-in reports it. Until the password is changed, the token opens
`GET /api/me` and nothing else (`403 PASSWORD_CHANGE_REQUIRED`, one middleware right after
authentication). Change-password and logout live under `/api/auth`, so they keep working.
*Why:* a temporary password has passed through the office, so it should stop working at its first use.
Admin resets are included because the same logic applies: the office knows that password.

**Rate limits redesigned for campus NAT.** A whole campus reaches the portal through a few NAT
addresses. The old limits were keyed by IP alone, which became a real problem once 400 students
can sign in:
- *Login* (failures only): **per IP + username, 10 per 15 min** (stops guessing one account
  without blocking the next student on the same Wi-Fi); **per IP, 300 per 15 min** (a ceiling
  against one machine spraying many accounts or burning CPU on bcrypt); plus the existing
  per-account lockout (8 failures, from any IP).
- *General API*: was **1,000 per 15 min per IP**. 400 students making a handful of calls each
  would have locked out the whole campus. Now **per signed-in account** (keyed by the *verified*
  token subject; a forged or expired token counts as anonymous, so it can't buy a fresh
  allowance), and per IP (3,000) only for anonymous traffic.
- *Change-password*: was the per-IP login limiter, so 10 wrong passwords anywhere on campus would
  have blocked first sign-in for every student. Now **per account**, after authentication.

**Sign-in conveniences.** `year` is optional and defaults to the latest year the account may open,
so students needn't know their "academic year". Usernames are matched exactly first, then
lower-cased if they look like an email, so evaluators can type their email in any case.

**Trade-offs.** The per-IP + username key lets one IP try 10 passwords on *each* account; the
per-IP ceiling and per-account lockout cover that, and the real defence against weak chosen
passwords is a password-strength rule (a common-password blocklist is a sensible next step). The
limiter store is in memory, which is fine on one Render instance; several instances would need a
shared store such as Redis. Onboarding should be staggered by branch so a few hundred first
sign-ins in one session stay under the per-network ceiling.

---

## 2026-10-22: Bulk provisioning with one-time temporary passwords

**What.** `POST /api/users/provision { kind }` (admin) creates an account for every student,
internal examiner or external evaluator in the selected year who lacks one. Each gets a random
16-character temporary password and `mustChangePassword: true`. The passwords come back once as
CSV and are never stored. A pure, unit-tested planner (`utils/provisioning.js`) decides who gets
what; the route hashes and writes **all accounts in one transaction**.

**Rules.**
- Idempotent: re-running only adds people without an account. Returning evaluators keep one
  account and gain the new year.
- Never takes over an existing account, office or otherwise; a clash is reported as a problem.
  Usernames are compared case-insensitively, so `Prof@x.com` and `prof@x.com` are one person.
- Lost CSV: `reissueUnused: true` re-issues passwords only for accounts that never signed in,
  and bumps their `tokenVersion`.
- CSV cells starting with `= + - @` are prefixed with `'`, so a name like `=HYPERLINK(...)` from
  an imported sheet can't run as a formula when the office opens the file in Excel (CSV injection).

**Why bcrypt cost 6 for temporary passwords (measured).** bcrypt is slow on purpose, to slow down
guessing of *human-chosen* passwords. A 16-character random password from a 55-symbol alphabet
has about 92 bits of entropy, which can't be guessed at any hashing speed. Hashing 410 accounts
on a laptop took about 146 s at cost 12, 8.5 s at cost 8 and 1.8 s at cost 6. Render's free tier
has about a tenth of a CPU, and the frontend timeout is 60 s, so cost 6 it is. Every password a
person *chooses* (first sign-in, reset) still uses cost 12.

**Why a transaction.** A run that stopped halfway would leave accounts whose temporary passwords
nobody ever saw.

**Rejected.** *Emailing each person their password* (Soham's call: Gmail sending limits, and
passwords would sit in mailboxes). *Self-registration by UID* (anyone knowing a classmate's UID
could claim their account).

---

## 2026-10-22: Students and evaluators get logins, behind a default-deny gate

**Context.** Soham decided to open the portal to students, internal examiners and external
evaluators (plan: `ROLE_ACCESS_PLAN.md`, contract: `API_ROLES.md`). Reading the auth code first
turned up a trap: `authRequired` mapped **every non-admin role to `staff`**, and the ~40 office
routes only checked "signed in". A student account added naively would have read every student's
phone number, CTC and marks.

**What.**
- Roles: `admin`, `staff` (office) plus `student`, `internal_examiner`, `external_evaluator`
  (self-service). The middleware keeps the real role and answers 401 for any role it doesn't know.
- One gate, `restrictSelfService`, mounted once at `/api` between authentication and every
  router: office roles pass; self-service roles may reach `/api/me/*` and nothing else (403
  `FORBIDDEN`, audited as `access.refused`).
- Route mounting moved from `server.js` to `routes/index.js`, so the test mounts exactly the
  production chain. The test loops over the router list, so a router added later is covered
  automatically.
- The admin Users form handles office accounts only. Self-service accounts come from provisioning,
  and a student account can never be promoted to staff or admin.

**Why a gate, not per-route checks.** Same reasoning as the lock middleware: one place,
default-deny, and new code is safe without anyone remembering to protect it.

**Details that matter.** The `/me` check is case-sensitive while Express routing isn't, so
`/api/ME/...` is refused (fails closed). The gate runs before the lock check, so a refused probe
never costs a database read.

**Rejected.** *Ownership filters inside the existing office routes:* one forgotten filter leaks
everyone's data. *Separate apps per role:* duplicated auth and deployment for no gain at this size.

---

## 2026-10-09: Phase 5 scope: what was built, what was deliberately skipped

**Built:** CI, privacy (log redaction, export audit), accounts (change password, admin user
management), database-level validation, speed (evaluator directory, stale-search cancelling),
and the SheetJS security upgrade.
**Skipped on Soham's instruction:** concurrent-edit protection (A9), cookie-based sessions / 2FA
(B6), and the mobile layout pass (D7). They stay listed in `PLAN.md`.

---

## 2026-10-09: Upgrade SheetJS from its official CDN, not npm

**What.** `xlsx` 0.18.5 → 0.20.3 in all three installs (root, `backend/`, `frontend/`), installed
from `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` and pinned by an integrity hash in each lockfile.
**Why.** `npm audit` flagged two **high** advisories (prototype pollution CVE-2023-30533, ReDoS
CVE-2024-22363), both reachable because the portal parses *uploaded* spreadsheets. The npm
registry has no fixed version: SheetJS stopped publishing there, and its documented channel is its own CDN.
**Rejected.** *Switching to `exceljs`:* rewriting every import and export for no functional gain.
*Staying on 0.18.5:* known, reachable, high-severity bugs in the code that handles untrusted files.
**Trade-off.** Installs now depend on `cdn.sheetjs.com` being reachable, and `npm update` won't
pick up new versions; upgrades are a deliberate URL change. The integrity hash means a tampered
tarball fails the install instead of slipping in.

---

## 2026-10-09: Evaluator directory: 3 queries instead of ~90 (measured)

**What.** The directory ran one populated query per mentor just to *count* students. It now runs
three queries in total (mentors, their groups, which of those students are active) and counts in memory.
**Measured on production data** (read-only, same machine, 5 runs each): external 90 queries /
median 997 ms → 3 queries / 81 ms; internal 95 → 3 queries / 992 → 77 ms. Output compared and
**identical** to the old implementation for both years.
**Not done, by measurement:** indexes on `groups.externalMentor`, `groups.students`,
`internships.branch` and `internships.assignedGroup`. Query plans showed full scans of 41 groups /
410 students in **0 ms**, so an index would add write cost and no read benefit. Revisit at about
10k records, or when any query exceeds 50 ms.

**Bug found while measuring:** populating a group's students threw `MissingSchemaError` when no
other route had registered the `Internship` model on that connection yet. In other words, the
evaluator directory crashed if it was the first page opened after a restart, which on Render
means after every deploy and every cold start. `getGroupModel` now registers the models it
references. A test runs it in a fresh process to prove it.

---

## 2026-10-09: Database-level validation ($jsonSchema), checked before switched on

**What.** MongoDB itself enforces the critical rules on `internships`: UID required, marks in range
(or null, meaning "not entered"), allowed values for branch, gender, type and profile, and dates
stored as dates. Extra fields are allowed. `validationLevel: "moderate"` never blocks edits to old
records. `npm run schema-validation` is **read-only by default**, reporting violations per year;
`--apply` switches the rules on.
**Why.** App-level validation only covers writes that go through the app. Scripts, the Atlas web UI
and future bugs bypass it.
**Found while checking production:** one 2026 record stores viva marks as `null`. That's a real "not
entered yet" state, so the rule was widened to allow it rather than "fixing" the data. After that,
production has 0 violations.
**Trade-off.** Applying needs a database user with `collMod` (the app user shouldn't have it), so
it's a deliberate, one-off admin step.

---

## 2026-10-09: Accounts managed in the portal, with lock-out protection

**What.** *My Account* (change your own password) and an admin *Users* page (create, change role,
status and years, reset password), backed by `/api/auth/change-password` and `/api/users`.
**Rules.**
- Changing a password requires the current one, and is rate-limited like login.
- Password rules: 12–128 characters, not containing the username.
- Admins can't demote or disable themselves, and the portal always keeps one active admin.
  Legacy records with no username never count; production has one with `role: admin`.
- Disabling an account or resetting a password signs that user out everywhere.
- Hashes and session internals never leave the server, and everything is audited without passwords.

**Why.** Running `manage-users.js` from a terminal meant only the developer could manage accounts,
so in practice both people shared one login, which defeats the audit log.

---

## 2026-10-09: Privacy: no personal data in server logs; every export audited

**What.** 24 routine `console.log` calls removed. Group export used to print the **entire request
body, every student's details**, on every export. Remaining error logs pass through `redact()`,
which masks email addresses, because MongoDB duplicate-key errors contain them. Server-side
exports are audited. Browser-side exports (records, evaluation scores, generated groups) report
themselves to `POST /api/audit-logs/export`.
**Trade-off.** The browser report is fire-and-forget: a failed report never blocks the download.
It records honest use, not a determined bypass; someone with API access can always fetch data
directly, and those fetches are authenticated reads.

---

## 2026-10-05: In-app dialogs and toasts as a tiny module store

**What.** `ui/feedback.js` exposes `confirmDialog`, `promptDialog` and `toast` as plain async
functions backed by a 60-line store; `<FeedbackHost/>` (mounted once) renders them. All 27
`window.confirm/prompt/alert` calls were replaced. Destructive dialogs are red, state their
consequences, and start with focus on Cancel. Bulk deletes use type-to-confirm.

**Why.** Native dialogs can't explain consequences, can't enforce "type the UID", block the page,
and look different in each browser. Plain functions, rather than a React context or hook, let code
outside components use them too, notably the axios interceptor that asks for a lock-override reason.

**Alternatives rejected.** *A UI library (MUI, react-modal):* a large dependency for two dialog
types. *A React context + hook:* the axios interceptor can't call hooks.

**Safety detail.** If the host isn't mounted, the functions fall back to the native dialogs
instead of resolving silently. A confirmation can never be skipped by accident.

---

## 2026-10-05: Cold starts: longer timeout + "waking up" notice; keep-warm left to an external pinger

**What.** API timeout raised from 20 s to 60 s, plus a toast while any request has been pending
for more than 4 s ("The server is waking up…").

**Why.** Render's free tier sleeps after ~15 minutes idle and takes 30–60 s to wake. With a 20 s
timeout, the first click after a quiet spell *failed*, so the portal looked broken.

**Rejected:** *a GitHub Action pinging every 10 minutes.* Once the repo is private, that's about 4,300
Actions minutes a month, over the free 2,000. A free external monitor (e.g. UptimeRobot hitting
`/api/health`) does the same job at no cost; see RUNBOOK. *Paying for Render* removes the problem
entirely and is the real fix if the budget allows.

---

## 2026-10-05: Session expiry: warn, explain, and return to the same page

**What.** The client reads the token's `exp` (only to *warn*; the server still verifies). A toast
appears 5 minutes before expiry; at expiry, or on any 401, the user goes to
`/login?reason=expired&next=<page>` and returns to that page, including its query string, after
signing in. `safeNextPath` only allows same-app paths, so a crafted `?next=https://…` link can't
redirect elsewhere (open-redirect protection).

**Why.** Before, a 401 silently dumped the user on the login page and then on the dashboard.
Half-filled work was lost with no explanation.

---

## 2026-10-05: Year lock and marks locks, with "admin + reason" overrides

**What.** A `yearsettings` document per academic year holds `locked` and a list of locked marks
components. One middleware (`enforceYearLock`) refuses every write to a locked year. Marks routes
also call `ensureMarksWritable(fields)`. Locked + staff → **423 Locked**. Locked + admin →
allowed only with a reason in the `X-Lock-Override-Reason` header, recorded in the audit log.
The frontend's axios interceptor turns a 423 that asks for a reason into a prompt, then retries
the same request, so no page needed its own lock code.

**Why.** Decisions D2 and D4. Once results are published, the risk is not a malicious user but
an honest mistake months later. A lock turns "be careful" into "you can't, unless you're an admin
and say why", and every override carries a reason in the audit trail.

**Alternatives rejected.**
- *Checking the lock inside every route:* ~40 write routes and easy to miss one. The middleware
  is default-deny for writes, with a short explicit list of read-only POSTs (exports, previews).
- *Admin overrides without a reason:* that would make the lock meaningless for the one role
  that can bypass it.
- *A separate "unlock, edit, re-lock" flow:* three steps, and people forget the third.
  Per-request reasons keep the year locked.

**Trade-offs.** One extra small read per write request (the settings document). The 423 status
("Locked", from WebDAV) is less common than 403, but describes exactly this situation, and lets
the frontend tell "you can never do this" (403) apart from "this is frozen" (423). Refused
attempts are audited as `lock.refused`.

---

## 2026-10-05: Full audit coverage; history is read from the audit log

**What.** Every route that changes data now writes an audit entry (16 didn't), including sign-in
attempts (never passwords). Record edits store each changed field's old and new value. An admin
Audit Log page searches by action, user, student UID and date. A per-student **History** combines
the audit log with import records into one timeline.

**Why.** "Who changed this mark, and from what?" must always have an answer, especially once
more than one person can write.

**Alternatives rejected.** *A `lastEditedBy`/`lastEditedAt` field on each student* (the original
plan item A16) only shows the *last* change, and every write path, including bulk writes, would
have to remember to set it. Reading the history from the audit log gives the full trail with no
extra writes.

**Trade-offs.** History only goes back to when auditing was switched on (this deploy); earlier
changes are invisible. The audit log grows without limit. At this portal's scale (a few thousand
entries a year) that's fine, and a retention rule is listed in PLAN phase 5 (C5).

---

## 2026-10-05: Repository cleanup and removing student data from history

**What.** Removed 37 files that deployment and development don't need: 17 overlapping or stale
markdown guides (they described routes and fields that no longer exist), 11 one-off debug and
seed scripts (several already broken), 3 finished database migrations, and Create React App
boilerplate. They were copied to a local archive folder next to the project before removal.
The real student spreadsheet was purged from **all of git history**, not just untracked, and a
real student's details were replaced in the downloadable import template.

**Kept on purpose.** `backend/package.json` *and* the root `package.json`. Both were added in
the same "deployment" commit, and it isn't recorded which one Render builds from. Deleting the
wrong one would take production down, so the duplicate stays until the Render settings are
confirmed. `scripts/init-year.js` (needed each new academic year) and
`backfill-company-names.js` (needed if company-name normalisation changes) also stay.

**Trade-off.** Rewriting history changes every commit hash after the CSV was added, so any other
clone must be re-cloned. A pre-rewrite backup bundle is kept locally, outside OneDrive.
GitHub may still serve the old commits by hash from its cache until they are garbage-collected,
which is why the repo should also be made private.

---

## 2026-10-05: Import preview, add-only by default, and undo

**What.** `POST /upload/import` first builds a plan for every row: new / changed (field-level
before → after) / unchanged / in the Recycle Bin / error. `dryRun: true` returns the plan
without writing, and the page always shows it before the Import button is enabled. Applying
recomputes the same plan and writes it in one transaction, together with an `ImportBatch`
document listing the inserted ids and every changed field's old and new value. "Undo last
import" moves the added students to the Recycle Bin and reverts changed fields.

**Rules.**
- **Add-only by default:** existing students are never modified unless the user picks "also update".
- **Blank never erases:** a missing column or empty cell is not sent, so it can't overwrite data.
- **Errors block the import** unless the user ticks "skip these rows".
- **Undo is careful:** only the most recent import, only once, and a field is reverted only if it
  still holds the imported value. A later edit is kept and reported as a conflict.

**Why.** Imports were the riskiest operation in the portal: one click silently overwrote existing
students, with no way to see what would change and no way back. Building the preview also
exposed three real bugs in the page's parser: blanks and missing date columns were sent as `''`
and *today's date* (every import reset start/end dates); rows without a UID got invented IDs
(`AUTO-1`) that collide across sheets; and Excel dates arrived as serial numbers.

**Alternatives rejected.**
- *Snapshot the whole collection before each import:* simple, but restoring it would also wipe
  every unrelated edit made since. The batch records exactly what this import did, so undo
  touches nothing else.
- *Allow undoing any past import:* undoing an older import after a newer one has changed the
  same students gets hard to reason about. Latest-only keeps undo predictable.

**Trade-offs.** Undo only covers the student-records import; marks imports are protected by
validation and the audit log, and by backups. Plans are capped at 200 rows in the preview
response (counts are always complete).

---

## 2026-10-05: Soft delete for students, enforced in the model

**What.** Deleting a student sets `deletedAt`/`deletedBy`. A Mongoose query middleware on the
Internship model adds `deletedAt: null` to every find, count, distinct, update and aggregate,
unless the caller explicitly opts in with `setOptions({ withDeleted: true })`. Only admins can
see the Recycle Bin, restore, or permanently delete, and permanent delete only works on a
student already in the bin.

**Why.** A student record holds a semester of marks. A hard delete was one API call from gone
forever. Putting the filter in the model rather than in each route means a route added next year
can't forget it: lists, analytics, group member lists, the evaluation overview and edits all
respect it automatically (an integration test checks each path).

**Alternatives rejected.**
- *A `deletedAt` filter in every route:* 40+ queries, and one forgotten filter shows deleted
  students in a report.
- *Moving deleted records to a separate "trash" collection:* restore becomes a copy-back that
  can collide on the unique UID, and group references break.

**Trade-offs.** `bulkWrite` and `estimatedDocumentCount` have no Mongoose hooks. The two
`bulkWrite` callers select targets with a filtered query first. A deleted student's UID stays
reserved (unique index), so re-adding them means restoring, which is the behaviour we want.
Only students are soft-deleted. Groups can be regenerated, and mentors are re-importable
directory data, both covered by backups. The bin is fed by Student Record Management's
"Move to Recycle Bin" button (originally "Remove Student Record"; this entry first said no such
button existed, which was wrong and was corrected on 2026-10-05) and by "undo import".

---

## 2026-10-05: Transactions for multi-step group writes

**What.** `withTransaction(fn)` in `db/connection.js`. Generate groups, unassign and clear-all
each run as one MongoDB transaction. Generate also re-checks at write time that every student is
still unassigned, and aborts with 409 otherwise.

**Why.** Each of these did 2–4 separate writes. A failure in between left students "assigned"
to groups that didn't exist, or listed in a group after being unassigned. Two people generating
at the same moment could also put one student in two groups.

**Trade-offs.** Transactions need a replica set. Atlas (including free M0) always is one, but a
plain local `mongod` is not, so local development must use Atlas or a single-node replica set.
Tests use `MongoMemoryReplSet`, and include forced mid-operation failures that must roll back.

---

## 2026-10-05: Marks imports are all-or-nothing on values

**What.** The five single-field marks imports share one handler built on a pure, tested
planner (`utils/marksImport.js`). If any row holds an invalid mark (out of range, not a
number, or the same UID twice with different values), the whole file is rejected with a list
of the rows to fix, and nothing is written. UIDs not found in the year are skipped and
reported. Blank cells leave the mark unchanged. Every changed mark is audited as
`{uid, from, to}`. Writes use one `bulkWrite` instead of one round trip per row.

**Why.** Before, each row was validated only loosely (`parseInt`, no range), and bad rows
were skipped while good rows were saved. A sheet with one typo half-updated the class, and
`parseInt` silently turned 32.5 into 32. Rejecting the file is easier to reason about: either
the sheet went in, or nothing did.

**Alternatives rejected.** *Skip bad rows, save the rest* (the old behaviour) leaves the
coordinator unsure which marks are current. *Reject on unknown UIDs too* is too strict: sheets
are often shared across lists.

**Bug found while testing.** A helper used `String(value || '')`, which turns the number `0`
into an empty string, so a "did not attend = 0" cell would have been treated as blank. Fixed
with `??`.

---

## 2026-10-05: Backups: our own Node script + GitHub Actions, encrypted

**What.** `backend/scripts/backup.js` dumps every portal database (documents + index definitions)
into one gzipped Extended-JSON file, encrypted with AES-256-GCM using a passphrase. A GitHub
Action runs it nightly and keeps each file as a workflow artifact for 30 days.
`backend/scripts/restore.js` restores it.

**Why.** Atlas's free tier (M0) has **no backups at all**, so one bad import or "clear all" was
unrecoverable. A Node script reuses the MongoDB driver the app already has, so there are no
extra binaries to install anywhere. It is also testable: an automated test restores a backup
into an in-memory MongoDB and checks the documents, types and indexes. We also restored a
backup of the real production data into a throwaway database and every count matched.

**Alternatives rejected.**
- *`mongodump`/`mongorestore`:* the industry standard, but needs MongoDB Database Tools
  installed on every machine and CI runner, and is harder to test in our suite. We'll switch
  if the data passes ~200 MB, since our script holds a backup in memory.
- *Upgrade to Atlas M10 for point-in-time restore:* the best protection, but costs money
  every month. Not justified at this scale.
- *Storing backups in S3/Drive:* another account and more credentials to manage. GitHub
  artifacts are free and already private to the repository.

**Trade-offs.** 30-day retention only. GitHub artifacts are visible to anyone with repo access,
which is why the file is encrypted. Losing the passphrase means losing the backups.
Scheduled workflows pause after 60 days of repo inactivity (documented in the RUNBOOK).

**Safety choices in the restore script.** It targets `RESTORE_MONGODB_URI`, never the app's
`MONGODB_URI`. It checks every collection *before* writing and aborts if any is non-empty,
so it can never half-merge into live data. Overwriting needs `--drop` plus an explicit
environment flag.

---

## 2026-10-05: Check the account on every request (token version)

**What.** The JWT now only proves *who* you are. On every request the server re-reads the
user's role, status, allowed years and `tokenVersion`. Logging out or resetting a password
increments `tokenVersion`, which invalidates every older token.

**Why.** Before, a token was trusted for its whole 12 hours. Disabling a user, demoting an admin,
or logging out did nothing until it expired. For a portal holding student marks, "fired at 10am,
still has admin access until 10pm" is not acceptable.

**Alternatives rejected.**
- *Short-lived access tokens + refresh tokens:* the standard large-scale answer, but two token
  types, rotation logic and a refresh endpoint. That's a lot of moving parts for 2–5 users.
- *A server-side blocklist of revoked tokens:* needs storage plus cleanup, and still doesn't make
  role changes apply immediately.

**Trade-offs.** One extra indexed database read per request. That's negligible here (a tiny
`users` collection), but it would deserve a short cache at thousands of requests per second.
Logout signs the user out on *all* their devices, because there is one counter per account.

---

## 2026-10-05: Marks have their own endpoint, with before → after audit

**What.** `PUT /api/internships/:id/marks` is the only way to edit one student's marks. It
accepts only the six mark fields and validates their ranges (0–100 external, 0–40 viva, 0/1
meeting and final report, whole weeks 0–52). Any invalid field rejects the whole update. The
audit log records each changed field's old and new value.

**Why.** Earlier hardening made the general record-edit route ignore mark fields, which is
correct. But the Evaluation page still sent marks there and then *displayed* the new values,
so edits looked saved but were silently thrown away. A separate endpoint keeps "edit
details" and "change marks" apart. Marks are the most sensitive data, so they get stricter
validation and a full history.

**Alternatives rejected.** Re-allowing marks on the general edit route would undo the
protection that stops imports and record edits from touching marks.

---

## 2026-10-05: Evaluation weights save only on an explicit admin action

**What.** The weights panel loads once. Admins edit, then click **Save weights** and confirm.
Staff see the weights read-only. The server rejects any save unless all six weights are present
and add up to exactly 100%.

**Why.** The page used to auto-save 400 ms after any change, *including on page load* before the
real weights had arrived. A slow or failed load could overwrite the real weights with defaults,
changing every student's final mark without anyone noticing. The old server handler also filled
missing values with defaults instead of rejecting them.

**Trade-offs.** One extra click to save, a deliberate bit of friction for a change that affects
the whole year's results.

---

## 2026-10-05: Stop tracking the student CSV; ignore all spreadsheets

**What.** `Internships 26 - All.csv` was removed from git tracking. `*.csv`, `*.xlsx`, `*.xls`
and `backups/` are git-ignored.

**Why.** The file holds ~408 real students' personal data and was pushed to a public GitHub
repository. Untracking stops future commits. **It is still in git history**: making the repo
private and purging history needs the owner's action.

---

## 2026-09-12: Two roles (admin, staff) instead of six

**What.** Only `admin` and `staff`, with a `requireRole()` hook that can grow later.
**Why.** Only 2 people use the portal. Roles for mentors and students who have no accounts would
be speculative code nobody can test. Staff are blocked from bulk deletes, evaluation weights and
mail credentials. Everything else is day-to-day work.
**Rejected.** A 6-role model (coordinator, mentors, examiner, student, viewer) is deferred until
those users exist.

## 2026-09-12: Keep one database per academic year

**What.** `spit-internships-<year>` per year plus the shared `spit-common`.
**Why.** Strong isolation (a mistake in one year cannot touch another), and it already works.
**Trade-off.** Cross-year reports are harder. Revisit at ~5+ years or the first cross-year report request.
