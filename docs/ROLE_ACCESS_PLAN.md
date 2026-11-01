# Plan: role-wise access for students and evaluators

_Status: **APPROVED by Soham on 2026-10-22.** Building on branch `feature/role-access`. **Phase 0–1 done (Checkpoint A).** Scope extended on 2026-10-22 with the features Soham picked from [ROADMAP.md](ROADMAP.md) (marked with their roadmap numbers below)._

## 1. Goal

Open the portal to three new kinds of user, each seeing and changing only their own part of the data:

| Role | Who | Can do |
|---|---|---|
| `student` | final-year students (~410 per year) | view own internship, group and examiners · edit a few own details · submit weekly reports · see own marks **after results are published** |
| `internal_examiner` | SPIT faculty | view assigned groups and students · enter marks for assigned students only · download the group roster |
| `external_evaluator` | industry evaluators | same as internal, for their own groups and their own marks components |
| `admin`, `staff` | office (existing) | unchanged |

Sign-in: **username + password** (Soham's choice, 2026-10-15). Students sign in with their UID, evaluators with their email.

**Scope split.** The production UI redesign belongs to another team. We build the **backend** and an **API contract** they can build against. We change the **current frontend only as a test harness**: plain pages to exercise every endpoint, not a design.

## 2. The critical finding that orders this plan

`backend/middleware/auth.js:62` maps every non-admin role to `staff`, and every existing route only checks "signed in". **Adding a `student` role naively gives every student full staff access** (all 410 students' phone numbers, CTC, marks). So task 1 is a **default-deny gate**, proven by tests, before any student feature exists.

## 3. Architecture decisions (my defaults; open questions are in §8)

| # | Decision | Why | Rejected |
|---|---|---|---|
| R1 | **Default-deny gate in `server.js`:** after auth, self-service roles may reach only `/api/auth/*` and `/api/me/*`; one `requireRole('admin','staff')` line guards every existing router. | One line protects ~40 existing routes and any future one; nothing relies on remembering per-route checks. | A role check inside every route (easy to miss one, same reasoning as the lock middleware). |
| R2 | **All self-service endpoints live under `/api/me/*`** and never take another person's id; the server derives the record from the signed-in account. | IDOR (reading someone else's record by changing an id in the URL) becomes impossible by construction. Ids that do appear (a student UID in a marks URL) are checked against the evaluator's own groups. | Reusing staff routes with ownership filters (one forgotten filter leaks everyone). |
| R3 | **Accounts link by natural key, not ObjectId:** `User.link = { uid }` for students, `{ email }` for evaluators, resolved per request in the year's database. | Re-imports, soft-delete/restore and new years don't break the link; an evaluator who returns next year keeps one login. | Storing the Internship/Mentor `_id` (breaks on re-import, and the per-year DB split means one id per year). |
| R4 | **Bulk provisioning by an admin** creates accounts for everyone in a year who lacks one, with random temporary passwords and `mustChangePassword: true`. Idempotent: re-running only adds new people. | 410 accounts can't be made by hand; forced change means the office never knows a password in use. | Self-registration (anyone with a UID could claim someone else's account). |
| R5 | **Forced password change on first sign-in:** while `mustChangePassword` is set, the token works only for change-password, logout and `/api/me`. | Temporary passwords travel through the office; they must die on first use. | Trusting users to change it. |
| R6 | **Forgot password by email:** single-use random token, stored only as a SHA-256 hash, 30-minute expiry, always answers "if the account exists, we sent a link" (no account enumeration), rate-limited; a reset bumps `tokenVersion`. | Standard secure pattern; a stolen database copy can't be used to reset accounts. | Security questions; admin-only resets (doesn't scale to 400). |
| R7 | **Login rate limit keyed by IP + username** (failures only), keeping the per-account lockout. | Today it's per IP: the whole campus shares a few NAT IPs, so 10 typos by *anyone* on campus Wi-Fi would block *everyone*. | Raising the per-IP limit (weakens brute-force protection). |
| R8 | **Final score computed on the server** (`utils/finalScore.js`), used by the student results endpoint and offered to staff. | Students must see an authoritative score; this also closes limitation #1 (score only computed in the browser). | Letting the student page compute it (same flaw, now exposed to 400 people). |
| R9 | **Weekly reports reuse the existing `weekly_report_data.weekN` field**, and recompute `weekly_reports_completed`. Students can edit a week until that marks component is locked. | The staff viewer and the Excel import keep working unchanged; one source of truth. *Not* the name `weeklyreports`: a legacy 2025 collection already uses it. | A new collection (two sources of truth to reconcile). |
| R10 | **Evaluators can never override a lock** (only admins can, with a reason). Their marks writes reuse `utils/marks.js` validation and are audited old → new. | Same integrity rules no matter who writes. | — |
| R11 | **Data minimisation:** evaluators see name, UID, branch, company, internship title and email of *their* students only, with no phone, CTC or stipend. Students see their own record, minus marks until publish. | Smallest exposure that still does the job. | Showing full records. |

## 4. Data model changes

- `User.role` enum: `admin | staff | student | internal_examiner | external_evaluator` (default stays `staff`, fail closed for office accounts; provisioning sets roles explicitly).
- `User.link`: `{ uid?: String, email?: String }`.
- `User.mustChangePassword: Boolean`.
- `User.passwordReset: { tokenHash, expiresAt }`.
- `YearSettings.resultsPublishedAt / resultsPublishedBy` (if Q4 = separate publish switch).
- No change to `Internship`, `Group`, `Mentor`.

## 5. Task list

Each task: tests first for logic, backend `npm test` green, and at checkpoints the `CI=true` frontend build plus a run of the real app on a throwaway local replica set. Work happens on branch `feature/role-access`; nothing is pushed or applied to production without Soham's OK.

### Phase 0: Contract
- [x] **T0: API contract** `docs/API_ROLES.md`: every new endpoint, its role, request/response shape and error codes (401/403/404/409/422/423). Sent to the frontend team first. *(S, 1 file)*

### Phase 1: Foundation (security first)
- [x] **T1: Roles + default-deny gate (R1).** Role enum; auth keeps the real role; gate in `server.js`.
  *Accept:* a student token gets 403 on **every** existing router (test iterates the router list); staff/admin behaviour unchanged (all 192 existing tests pass). *(M: User.js, auth.js, server.js, tests)*
- [x] **T2: Account link + `GET /api/me` (R3).** Returns role, name, year and linked summary; 404-style "no record in this year" when the link resolves to nothing.
  *Accept:* student and evaluator resolve to the right record; a disabled account gets 401. *(M)*
- [x] **T3: Bulk provisioning (R4).** `POST /api/users/provision { kind: students|internal|external }` (admin) creates missing accounts and returns a one-time CSV of username + temporary password; audited without passwords; idempotent.
  *Accept:* re-run creates 0 duplicates; a student without a UID or an evaluator without an email is reported, not invented. *(M)*
- [x] **T4: First-login password change (R5) + login limiter by IP+username (R7).** Also: the general API limiter is now per signed-in account (it was 1,000 per IP, which a campus NAT would have exhausted), change-password is limited per account, `year` is optional at sign-in, and email usernames match in any case.
  *Accept:* with `mustChangePassword`, everything except change-password/logout/me returns 403 `PASSWORD_CHANGE_REQUIRED`; campus-NAT test: 10 failures for user A don't block user B. *(S–M)*
- [x] **T5: Forgot / reset password by email (R6).** `POST /api/auth/forgot-password`, `POST /api/auth/reset-password`.
  *Accept:* identical response for real and unknown accounts; token single-use, expires in 30 min, only its hash is stored; reset kills old sessions. Mail sent through the existing SMTP fallback (tests use a stub transport). *(M)*

**Checkpoint A (2026-10-22):** ✅ 271 backend tests green · ✅ the real `server.js` walked end to end on a throwaway database (26/26 checks) · ✅ security review of the diff (no defects; accepted gaps listed in `ARCHITECTURE.md` §7) · ⏳ review with Soham.

### Phase 2: Student
- [x] **T6: `GET /api/me/internship`.** Own record (marks removed unless published), group name, examiner names and emails. *(S)*
- [x] **T7: `PATCH /api/me/internship` + change requests** _(revised 2026-10-22 after Soham chose "office approves students' changes")_.
  `phone` applies at once. **Internship facts** (`startDate`, `endDate`, `internshipTitle`, `companyLocation`) create one pending **change request** per student (old → new per field; resubmitting replaces it). The offer-letter link moved to the document checklist (T8b), which has its own submit-and-verify flow, so nothing is handled twice.
  Office: list pending requests, approve (applied only if the current value is still the old one, otherwise reported as a conflict), or reject with a note.
  Everything is audited, and refused with 423 when the year is locked.
  *Accept:* smuggled `uid`, `companyName`, marks or `assignedGroup` are ignored; an approval never overwrites a value someone changed since (tests). *(M)*
- [x] **T8: Weekly reports (R9).** `GET /api/me/weekly-reports`, `PUT /api/me/weekly-reports/:week` with a **summary and a link** (both required; Soham, 2026-10-22). The summary stays in `weekly_report_data.weekN` so the office viewer keeps working; the link is stored next to it. Week range 1..`totalWeeks`; length cap; `https://` links only; recomputes the completed count; 423 once that component is locked. *(M)*
- [x] **T8b: Document checklist (roadmap 8.2).** The office review API was built here too (so the feature works end to end); T16f is now only its test page. Offer letter, joining letter, completion certificate, final report, as links. Student submits or replaces a link; the office marks it verified or rejects it with a note (office side in T16f). The offer letter is the existing `documentLink`. *(M)*
- [x] **T9: Server-side final score (R8) + results publish.** `utils/finalScore.js` (unit-tested against the browser formula on real-shaped data); admin `POST /api/year-settings/publish-results`; `GET /api/me/results` returns 403 `RESULTS_NOT_PUBLISHED` until then. *(M)*
- [x] **T9b: Official result sheet (roadmap 7.3).** Office export of server-calculated final scores, by branch, for the exam cell. Audited like every export. *(S)*
- [x] **T8c: Progress tracker (roadmap 8.3).** `GET /api/me/progress`: the student's steps (record, group, weekly reports x of N, documents, results), each done / pending, with due dates once deadlines exist (T16c). *(S)*

**Checkpoint B (2026-10-22):** ✅ 356 backend tests · ✅ the real `server.js` walked through every student and office flow on a throwaway database (19/19) · ✅ students can never see another student's data (tests, plus query-string tampering on the real server) · ✅ security review of the diff · ⏳ review with Soham.

### Phase 3: Evaluators
- [x] **T10: `GET /api/me/groups`.** Assigned groups and their students, minimal fields (R11), Recycle Bin students excluded. Works for both evaluator types. *(S)*
- [x] **T11: `GET /api/me/groups/:groupId/roster`.** The same Excel as the email (reuses `buildGroupExcelBuffer`); 404 for a group that isn't theirs; export audited. *(S)*
- [x] **T12: `PUT /api/me/students/:uid/marks`.** Only the components for their type (Q1); only students in their own groups; `utils/marks.js` ranges; never a lock override; audited old → new.
  *Accept:* marking another evaluator's student → 404; writing a component not theirs → 403; locked component → 423 with no override path. *(M)*

- [x] **T12b: Submit marks (roadmap 7.1).** An evaluator marks a group's components "submitted"; after that only the office can reopen. The office sees who has and hasn't submitted (feeds the dashboard). *(M)*

**Checkpoint C (2026-10-29):** ✅ 370 backend tests (3 consecutive green runs) · ✅ the real `server.js` walked through every evaluator flow on a throwaway database (22/22), including an evaluator-entered mark reaching the student's published result and History · ⏳ review with Soham.

### Phase 4: Test-harness frontend (functional, not a design)
- [x] **T13: Session + routing by role.** `session.js` stops coercing roles; after sign-in each role lands on its own home; staff nav hidden for self-service roles; "change your password" page forced on first login; forgot/reset pages. *(M)*
- [x] **T14: Student pages:** My internship (view + edit allowed fields), Weekly reports, Results. *(M)*
- [x] **T15: Evaluator pages:** My groups, marks entry per student, roster download. *(M)*
- [x] **T16: Office additions:** Users page gets "Provision accounts" (download the CSV once), a role filter with paging, and a "never signed in" marker; Locks page gets "Publish results"; a change-request queue (approve / reject with a note). *(M)*
- [x] **T16b: Cycle dashboard (roadmap 6.1).** Counts per stage (imported → grouped → evaluators assigned → mailed → marks in, per component → published) and a **needs attention** list: students without a group, groups without evaluators, marks not submitted, missing weekly reports or documents, pending change requests. *(M)*
- [x] **T16c: Deadlines (roadmap 6.2).** The office sets due dates (each weekly report, documents, marks); students and evaluators see what's due next; the progress tracker shows them. *(S)*
- [x] **T16d: Send reminders (roadmap 6.3).** **Only when the admin clicks Send:** preview who would be reminded of what, pick the groups of people, send one combined email per person, show progress, audit it, and warn and batch above the daily mail limit. Never automatic. *(M)*
- [x] **T16e: Notices (roadmap 6.6).** The office posts announcements to all students, one branch, or evaluators; they appear on their home page. *(S)*
- [x] **T16f: Document verification (roadmap 8.2, office side).** Test page for the review queue; the API exists since T8b. *(S)*

**Checkpoint D (2026-10-29):** ✅ 396 backend + 17 frontend tests, `CI=true` build clean · ✅ in the browser on a throwaway database with mail off: provision → first login → change password → each role's flow → publish → student sees results (details in `PROGRESS.md`) · ✅ 3 small UX fixes from the walkthrough · ⏳ review with Soham.

### Phase 5: Before real users (needs Soham's OK; see Q3)
- [x] **T17: httpOnly cookie sessions.** *(done 2026-11-02; deploy needs `REACT_APP_API_URL=/api` + `NODE_ENV=production`, and the client IP behind Vercel measured on staging)* Serve the API through a Vercel rewrite (`/api → Render`) so the cookie is first-party (`Secure`, `HttpOnly`, `SameSite=Lax`), plus a CSRF check on writes; remove the token from `localStorage`. Cross-site cookies straight to `onrender.com` would be blocked as third-party by Safari and increasingly by Chrome, which is why the proxy is part of the fix. *(L, split when reached)*
- [ ] **T17b: Practice copy (staging).** A second free Render service + Atlas project (Soham creates the accounts); the branch is deployed there first. *(S)*
- [ ] **T17c: Load check.** Simulate a lab of first sign-ins on staging; decide between staggered sessions, a lighter bcrypt cost for chosen passwords, or a paid server for onboarding week. *(S)*
- [ ] **T17d: Privacy notice + help.** What we store, who sees it, for how long (follow the college's policy); "Contact the office" and a short FAQ. *(S)*
- [ ] **T17e: Monitoring (roadmap 9.7).** *(error alerts by email done 2026-11-02; left: the UptimeRobot check, Soham's account)* An uptime check on `/api/health` and error alerts by email (free tools). *(S)*
- [ ] **T17f: Clean-up (roadmap 9.8).** *(done: common passwords, dead routes, audit; left: duplicate `package.json`, waiting on Render's build folder)* Block very common passwords (before students choose theirs); remove the duplicate `package.json` once Render's build setting is confirmed; delete dead routes; triage `npm audit`. *(S–M)*
- [ ] **T18: Docs:** ARCHITECTURE, DECISIONS (R1–R11), PROGRESS, RUNBOOK (onboarding a year: provision → distribute → reset help), INTERVIEW_PREP, README. *(done incrementally, finalised here)*
- [ ] **T19: Production rollout (each step needs Soham's OK):** push and deploy → backup first → **clear the wrong start/end dates** (Soham chose this; confirmed again before running) → provision one test student and one test evaluator → verify → provision the year, branch by branch.

### Release 2: right after launch
- [ ] **R2.1: Mail all groups (roadmap 6.4).** One click; progress, retry, per-group status. *(M)*
- [ ] **R2.2: Reports across years (roadmap 9.5).** Companies, stipends and branch participation over several years, exportable for NAAC/NBA. *(M)*
- [ ] **R2.3: New-year wizard (roadmap 9.6).** Start the next academic year from the portal (what `scripts/init-year.js` does today). *(S)*

## 6. Testing strategy

- **Abuse cases first** for every endpoint: wrong role, someone else's id, smuggled fields, locked data, expired or reused tokens.
- **Gate regression test:** a self-service token against the full list of staff routers must always be 403, so a future router added without thought fails CI.
- Real MongoDB (`MongoMemoryReplSet`) as today; a stub mail transport for reset emails.
- Browser run of every role at Checkpoint D.

## 7. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| A self-service role reaches a staff route | **High** (mass PII leak) | R1 default-deny gate + router-list regression test, done first |
| IDOR via ids in URLs | High | R2 `/api/me` derives identity server-side; ownership checks + tests |
| Token theft via XSS once 400+ users sign in | High | T17 httpOnly cookies before go-live; existing CSP |
| Campus NAT triggers lockouts for everyone | Medium | R7 limiter keyed by IP + username |
| Temporary passwords leak in transit | Medium | R5 forced change; CSV shown once, never stored |
| Render free tier and a login burst (bcrypt) | Medium | bcrypt is ~100 ms per login; stagger onboarding by branch; paid instance if needed |
| Evaluator email differs between Mentor record and account | Low | Link by normalised (lower-case, trimmed) email; provisioning report lists mismatches |
| Weekly report import overwrites a student's text | Low | Import merges only non-empty cells (existing behaviour); documented |

## 8. Decisions on the open questions (Soham, 2026-10-15)

1. **Marks scope, split by type:** external evaluators enter `external_marks` and `external_viva_marks`; internal examiners enter `internal_viva_marks`. Meeting attendance, weekly reports and final report stay office-entered.
2. **Temporary passwords:** the admin downloads a one-time CSV and the office distributes it. No mass email (Gmail sending limits, and passwords don't sit in mailboxes).
3. **httpOnly cookies (T17):** done **before** real users sign in.
4. **Publish results:** a separate, explicit admin switch, independent of the year lock.
5. **Weekly reports:** a short typed summary per week (length-capped), stored in the existing `weekly_report_data.weekN`. No file uploads (Render's free disk is wiped on restart; storage would add a service).
6. **Examiner contacts:** students see their internal examiner's and external evaluator's **names and emails**.
7. **Marks import:** the office's Excel marks import **stays** alongside portal entry for this transition year. Latest write wins, every change is audited old → new, and component locks stop late overwrites.
8. **Student-editable fields:** `phone` directly. `startDate`, `endDate`, `internshipTitle` and `companyLocation` through office-approved change requests (the offer-letter link goes through the document checklist instead) (Soham, 2026-10-22: data comes from the sheet import **and** students, and the office approves students' changes).
9. **Documents are links only** (no uploads). **Launch target: about 2 months** (late December 2026).
10. **Weekly reports: a summary and a link** each week (supersedes decision 5's "text only").
11. **Wrong start/end dates are cleared at launch** after a backup; students submit real dates for approval.
12. **Reminders are sent only when the admin clicks Send.**
13. **Scope:** roadmap 6.1, 6.2, 6.3, 6.6, 7.1, 7.3, 8.2, 8.3, 9.7, 9.8 in the launch; 6.4, 9.5, 9.6 right after it.
