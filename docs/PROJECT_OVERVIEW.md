# Project overview: SPIT Internship Portal

_One-file summary of the whole project. Last updated 2026-11-07 (branch `feature/role-access`, 85 commits)._
_The detail lives in the other docs; this file points to them._

## 1. What it is

A web portal the internship office at **Sardar Patel Institute of Technology (SPIT), Mumbai** uses to run the
8th-semester internship cycle for one academic year:

1. Import the placement/internship spreadsheet (one row per student).
2. Put students into evaluation groups of about 5.
3. Give each group an **internal** examiner (SPIT faculty) and an **external** evaluator (industry).
4. Email each examiner their group's roster and the evaluation link.
5. Collect weekly reports, documents and marks.
6. Compute a weighted final score, publish results, and show analytics.

It started as an office-only tool (2 staff accounts). On `feature/role-access`, students and examiners get
their own logins with self-service pages.

## 2. Tech stack

| Layer | Choice |
|---|---|
| Frontend | React 19 (Create React App), React Router 7, Tailwind 3, Recharts 3, axios, SheetJS `xlsx`. Hosted on **Vercel** |
| Backend | Node 22, Express 4, Mongoose 7, multer (in-memory uploads), nodemailer 10, SheetJS. Hosted on **Render** (free tier, cold starts) |
| Database | MongoDB Atlas, **one database per academic year** (`spit-internships-<year>`) plus `spit-common` for users, sender emails and audit logs |
| Auth | bcrypt + JWT (12 h) in an httpOnly cookie `spit_session`, CSRF header on writes, account re-read on every request |
| Tests | Jest + supertest + mongodb-memory-server: **436 backend tests**; **20 frontend tests**; GitHub Actions CI on Node 22 |
| Backups | Nightly encrypted dump (AES-256-GCM) by GitHub Actions, 30-day retention, with a separate restore script |

## 3. Roles

| Role | Who | Can do |
|---|---|---|
| `admin` | Office lead | Everything, plus users, locks, audit log, recycle bin, weights, reminders, sender emails, publishing results |
| `staff` | Office staff | Day-to-day office work |
| `student` | Each student | Own record, weekly reports, documents, results (after publishing) |
| `internal_examiner` | SPIT faculty | Own groups only; enters the internal viva |
| `external_evaluator` | Industry mentor | Own groups only; enters industry marks + external viva |

One gate (`restrictSelfService`) keeps the three self-service roles inside `/api/me`; a test loops over every
office router for each of those roles. `/api/me` never takes another person's id: the caller's record is found
from their own account link.

## 4. Features

### Office
- **Dashboard**: number cards, cycle status in 6 stages, a "needs attention" list, charts (weekly reports
  trend, branch donut, top companies). Shares one calculation (`utils/cycleStatus.js`) with reminders.
- **Import a sheet**: preview first (new / changed with field diffs / unchanged / in recycle bin / errors),
  then apply in one transaction. Add-only by default, blank cells never erase data, **undo the last import**.
- **Students list**: search, filters, edit a record, history from the audit log.
- **Soft delete**: deleted students go to an admin-only Recycle Bin (restore or permanent delete), hidden from
  every query by a model middleware.
- **Make groups**: Fisher–Yates shuffle into N groups, all in one transaction. Assign examiners randomly or
  by hand; a mentor already used elsewhere gets a 409.
- **Mail examiners**: Excel roster built in memory, sent from a chosen sender whose app password is stored
  AES-256-GCM encrypted.
- **Marks**: six components (meeting attendance, weekly reports, final report, industry marks /100, external
  viva /40, internal viva /40). Marks imports are all-or-nothing. A single edit goes through
  `PUT /internships/:id/marks` with before → after audit. Weights must add up to 100% and are saved only by an admin.
- **Final score** computed on the server (`utils/finalScore.js`), proven equal to the old page on 1,000
  generated students. Rule: an external mark of 0 means "not entered".
- **Result sheet**: draft until an admin publishes; students get `RESULTS_NOT_PUBLISHED` until then.
- **Corrections** (change requests): students ask, office approves; applied only if the record still holds the old value.
- **Documents to review**: verify or send back with a note, checked against the exact link the office opened.
- **Deadlines, notices, reminders**: reminders go out only when an admin clicks Send, in the background, with
  a 24-hour skip and a daily limit.
- **Locks**: year lock (read-only year) and per-component marks locks; admins can override with a reason.
  The same page opens or closes each week for students' weekly reports.
- **Users**: provision accounts in bulk (one-time temporary passwords as CSV), reset passwords, filter by role.
- **Audit log** of every important action (PII-free details). **Analytics** by company and branch.

### Student
Home with the next step (overdue first) and a step tracker; weekly report submit/edit (only for weeks an admin has opened); document links;
results with a score ring and breakdown; examiner info; notices; update own details (every change, the phone
included, goes to the office for approval).

### Evaluator
"My groups": enter marks per student (Saved / Not saved status), submit a group (then locked until the office
reopens it), download the roster as Excel, see notices and the marks deadline.

## 5. Security

- httpOnly session cookie (SameSite=Lax, Secure in production, Path=/api, 12 h). No token in localStorage.
- CSRF: cookie-authenticated writes need the `X-CSRF-Protection: 1` header. Bearer tokens still work for scripts and tests.
- Vercel rewrites `/api` to Render, so the browser sees one origin. `TRUST_PROXY_HOPS` sets Express's trust proxy.
- Every request re-reads the account: a disabled account, a changed role or a bumped `tokenVersion` (logout,
  password change) gets 401.
- Lockout after 8 failed sign-ins for 15 minutes; rate limits keyed by account, not campus IP.
- Passwords: 12–128 characters, bcrypt, NIST 800-63B guessable-password check (digits only, repeats, keyboard
  runs, common words, own name). Temporary passwords must be changed first.
- Forgot password: same response for every request; a 30-minute single-use token stored only as SHA-256.
- Helmet headers, CORS allow-list, body size limits, server-side validation, MongoDB `$jsonSchema` rules (ready, not yet applied).
- Error alert emails from the server: 15-minute throttle, at most 20 a day, masked paths.
- No personal data in server logs; every export audited; student data removed from git history.

## 6. Request pipeline

`helmet → CORS → body limits → apiLimiter → DB-ready check → authRequired → requirePasswordChanged →
requireYearAccess → restrictSelfService → enforceYearLock → routers` (see `backend/routes/index.js`).

## 7. Code map

- `backend/routes/`: auth, me (self-service), internships, upload, groups, mentors, mentor-edit, send-mail,
  mail-draft, sender-emails, evaluation-settings, year-settings, results, change-requests, documents,
  notices, dashboard, reminders, analytics, users, audit-logs.
- `backend/models/`: Internship, Group, Mentor, InternalMentor, User, YearSettings, EvaluationSettings,
  ChangeRequest, ImportBatch, MailDraft, Notice, ReminderBatch, SenderEmail, AuditLog.
- `backend/utils/`: pure logic, unit-tested (finalScore, marks, cycleStatus, password, sessionCookie,
  provisioning, studentImport, marksImport, evaluatorScope, reminders, errorAlerts, backup, crypto, …).
- `frontend/src/pages/`: office pages; `pages/office/` (cycle, reminders, notices, change requests,
  document review, result sheet, deadlines); `pages/me/` (student and evaluator pages).
- `frontend/src/components/Layout.js`: navy sidebar for the office, top bar with tabs for students and evaluators.

## 8. UI: "SPIT Navy" design (approved 2026-11-02)

Navy #0B1B3F, accent blue #2563EB, orange for "needs attention", page #F5F7FB, Plus Jakarta Sans, 14px card radius.
Design artboards: https://claude.ai/artifact/6nJhgrDEUyo1na8DDXaMy6

All the main pages are rebuilt from the design, in 14 slices (`85a9331` … `28cb42b`): the shell and sign-in, the
dashboard, every student and evaluator page, Students, Import a sheet, Make groups, Groups & examiners, Analytics,
Marks & evaluation, Result sheet, Corrections, Documents to review, Mail & reminders, Users, Locks and Audit log.
Smaller tool pages (examiner directory, weekly report viewer, import marks, edit a record, student picker, recycle bin,
deadlines, notices, cycle status) use the restyled shared classes, so they match, but keep their simpler layout.

## 9. Status and open items

**Built and tested:** phases 1–4 of role access (accounts, students, evaluators, office tools), phase 5 part 1
(cookie sessions, password check, dependency patches, error alerts), the full UI rebuild (14 slices).

**Nothing is pushed yet.** Deploying the cookie change needs `REACT_APP_API_URL=/api` on Vercel and
`NODE_ENV=production` on Render in the same release.

**Waiting on the project owner:**
- Staging environment; measure the client IP behind Vercel; UptimeRobot.
- Privacy notice (needs SPIT's retention period and policy).
- Render build folder (so the root `package.json` can go); internal viva "Pending" decision.
- Make the repo private and ask GitHub to purge old history; add backup secrets.
- Approve applying the database validation rules; a second staff login; rotate the admin password; a dedicated office Gmail.

## 10. Where to read more

| Doc | What's in it |
|---|---|
| `README.md` | How to run and test |
| `docs/ARCHITECTURE.md` | Components, data model, flows, diagram |
| `docs/DECISIONS.md` | Every decision with alternatives and trade-offs |
| `docs/PROGRESS.md` | Dated build log, bugs and fixes |
| `docs/INTERVIEW_PREP.md` | Likely interview questions with answers |
| `docs/API_ROLES.md` | API contract per role (incl. the cookie contract) |
| `docs/RUNBOOK.md` | Deploy, backup/restore, operations |
| `docs/ROLE_ACCESS_PLAN.md` | Role-access plan and ticks |
