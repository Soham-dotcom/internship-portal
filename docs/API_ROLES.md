# API contract: role-wise access (students, examiners, evaluators)

_Version 1, 2026-10-22, status **draft for the frontend team**. Endpoints marked ⏳ are not built yet;
the shapes below are what will ship. The build plan is in [ROLE_ACCESS_PLAN.md](ROLE_ACCESS_PLAN.md)._

## Conventions

- **Base URL:** `/api` on the frontend's own domain. Vercel forwards `/api/*` to Render
  (`frontend/vercel.json`), so the session cookie is first-party. Locally:
  `http://localhost:5000/api`.
- **Auth (changed 2026-11-02): an httpOnly cookie, not a token.** `POST /auth/login` sets the
  `spit_session` cookie (HttpOnly, SameSite=Lax, Path=/api, Secure in production, 12 h). The browser
  sends it by itself; page code never sees the token, and **the login response no longer contains
  it**. In axios: `withCredentials: true`.
- **CSRF header on every write:** send `X-CSRF-Protection: 1` on every request (simplest: a
  default header). A cookie-authenticated POST/PUT/PATCH/DELETE without it gets
  `403 CSRF_CHECK_FAILED`.
- `Authorization: Bearer <token>` still works for scripts and tests; browsers should not use it.
- **Every JSON response** has `success: true|false`. Errors carry a human-readable `message` (safe to
  show the user) and, for cases the UI must branch on, a machine-readable `code`.
- **Cold starts:** the free-tier server can take 30–60 s to answer the first request after idling.
  Use a timeout of at least 60 s.
- **Never send another person's id to a `/me` endpoint.** The server works out whose data it is from
  the signed-in account. Ids that do appear in a URL (a group id, a student UID) are checked against
  what the caller is allowed to see.

### Roles

| `role` | Who | Lands on |
|---|---|---|
| `admin`, `staff` | office | existing office pages (unchanged) |
| `student` | a final-year student, username = UID | student home |
| `internal_examiner` | SPIT faculty, username = email | evaluator home |
| `external_evaluator` | industry evaluator, username = email | evaluator home |

Students and evaluators can call **only** `/auth/*` and `/me/*`. Every other endpoint answers
`403` for them.

### Status codes

| Status | `code` | Meaning | What the UI should do |
|---|---|---|---|
| 400 | `VALIDATION_FAILED` | Input rejected; `message` says what to fix | Show the message next to the form |
| 401 | (none) | Not signed in, token expired, or session ended (logout, disabled, password changed) | Go to sign-in, then come back to this page |
| 403 | `FORBIDDEN` | This role may never do this | Show the message; hide the control |
| 403 | `PASSWORD_CHANGE_REQUIRED` | First sign-in: the temporary password must be changed first | Go to the change-password screen |
| 403 | `RESULTS_NOT_PUBLISHED` | Marks aren't released to students yet | Show "results not published yet" |
| 403 | `COMPONENT_NOT_ALLOWED` | An evaluator tried to set marks that aren't theirs | Bug in the UI; only send the caller's `components` |
| 404 | `NOT_FOUND` | Doesn't exist **or isn't yours** (deliberately the same answer) | Show "not found" |
| 404 | `NO_RECORD_THIS_YEAR` | The account has no student/evaluator record in the selected year | Explain, and suggest contacting the office |
| 423 | (existing `locked: true`) | The year or that marks component is locked; non-admins can't change it | Show the message; make the form read-only |
| 429 | (none) | Too many attempts | Show the message (it says how long to wait) |
| 5xx | (none) | Server problem; message is generic | "Something went wrong, try again" |

---

## 1. Authentication (all roles)

### `GET /auth/config`
Academic years offered at sign-in. → `{ data: { years: ["2025","2026"] } }`

### `POST /auth/login` ✅
```json
{ "username": "2022300001", "password": "…", "year": "2026" }
```
- `year` is **optional**. Without it, the server opens the most recent year the account may use,
  so the student and evaluator sign-in screens don't need a year picker.
- Evaluators may type their email in any letter case.
→ 200
```json
{ "success": true, "data": {
  "expiresAt": "2026-11-02T18:30:00.000Z", "username": "2022300001", "role": "student",
  "year": "2026", "allowedYears": ["2026"], "mustChangePassword": true } }
```
- The session itself arrives as the `spit_session` cookie. Keep `expiresAt` to warn the user
  before the session ends (it is not a secret).
- 401 wrong username or password (same message either way) · 403 disabled account or year not
  allowed · 429 too many attempts.
- If `mustChangePassword` is `true`, send the user straight to change-password. Until they do,
  every call except `/auth/change-password`, `/auth/logout` and `GET /me` returns
  `403 PASSWORD_CHANGE_REQUIRED`. This applies to provisioned accounts and to any account an admin
  has just reset.
- Rate limits: 10 failed attempts per account per 15 minutes from one network, and 300 failed
  attempts per network. Students on shared campus Wi-Fi don't block each other.

### `POST /auth/change-password` ✅
```json
{ "currentPassword": "…", "newPassword": "…" }
```
→ 200. **This signs the user out everywhere** (the current session ends and its cookie is cleared),
so send them to sign in again with the new password. Rules: 12–128 characters, must not contain the
username, and not easy to guess (e.g. `Password@2026`, all digits, the person's own name).
400 with a message if the current password is wrong or the new one breaks a rule. Clears
`mustChangePassword`. Limited to 10 failed attempts per account per 15 minutes.

### `POST /auth/logout` ✅
→ 200. Ends every session of this account.

### `POST /auth/forgot-password` ✅
```json
{ "username": "2022300001" }
```
→ **always** 200 with the same message, whether or not the account exists, so the screen can't be
used to find out who has an account. Show the server's `message` as-is. The email links to
`<frontend>/reset-password?token=<token>` and goes to the email on the account (taken from the
student or evaluator record at provisioning). 400 `VALIDATION_FAILED` for an empty username.
429 after 3 requests per account per hour, or 50 per network per hour.

### `POST /auth/reset-password` ✅
```json
{ "token": "<from the link>", "newPassword": "…" }
```
→ 200, then sign in with the new password. All existing sessions of the account end, any
sign-in lockout is cleared, and `mustChangePassword` is cleared.
400 `VALIDATION_FAILED` for an expired, used or unknown link (links last 30 minutes and work
once), or a password that breaks the rules. A weak password does **not** use up the link, so
let the user try again on the same page.

**Two rules for the `/reset-password` page:**
1. Read `token` from the URL, then remove it from the address bar with
   `history.replaceState` so it doesn't linger in history.
2. Load no third-party scripts, fonts or images on that page, so the token can't leak to other
   sites. (Vercel sends `Referrer-Policy: strict-origin-when-cross-origin`, which already strips the
   query string from cross-site requests. Treat this as a second layer of protection.)

---

## 2. Me (any signed-in role)

### `GET /me` ✅
```json
{ "success": true, "data": {
  "username": "2022300001", "role": "student", "name": "Asha Patil", "email": "asha@…",
  "year": "2026", "mustChangePassword": false,
  "record": { "found": true } } }
```
`record.found: false` means the account has no student or evaluator record in this year (never
imported, or the student is in the office's Recycle Bin). Show a "no record for this year" state,
not an error. Office accounts get `record: null`.

---

### `GET /me/notices` ✅ (students and evaluators)
Active office announcements for the caller, newest first (up to 50):
`[{ "_id", "title", "body", "audience": "all" | "students" | "evaluators", "branch": "COMPS" | null, "createdAt" }]`.
Students see `all`, `students` and their own branch's; evaluators see `all` and `evaluators`.
**`body` is plain text: render it as text (keep line breaks), never as HTML.**

---

## 3. Student (`role: student`)

### `GET /me/internship` ✅
```json
{ "success": true, "data": {
  "student": {
    "uid": "2022300001", "name": "Asha Patil", "email": "…", "phone": "…", "branch": "COMPS",
    "companyName": "…", "internshipTitle": "…", "internshipType": "Off-Campus",
    "companyLocation": "…", "startDate": null, "endDate": null },
  "group": { "name": "Group 7" },
  "examiners": {
    "internal": { "name": "Prof. …", "email": "…" },
    "external": { "name": "…", "email": "…" } },
  "editableFields": {
    "direct": [],
    "needsApproval": ["phone", "startDate", "endDate", "internshipTitle", "companyLocation"] },
  "pendingChange": null,
  "locked": false } }
```
- `group` and either examiner may be `null` (not assigned yet). The group comes from the group's
  real member list.
- Marks, stipend/CTC and examiners' phone numbers are **not** included. Marks: see `/me/results`.
  The offer-letter link: see the document checklist.
- `locked: true` → the year is locked; render read-only.
- 404 `NO_RECORD_THIS_YEAR` (no record this year, or the student is in the Recycle Bin).
- Students only: 403 `FORBIDDEN` for any other role.

### `PATCH /me/internship` ✅
Send only the fields being changed:
```json
{ "phone": "9876543210", "startDate": "2026-01-05", "endDate": "2026-05-30" }
```
- **Changed 2026-11-15:** every field, `phone` included, becomes a **change request** for the
  office to approve; nothing on the record changes until then. `editableFields.direct` is now empty.
- `phone`, `startDate`, `endDate`, `internshipTitle`, `companyLocation` are the fields a student may ask to change. Dates are sent as `YYYY-MM-DD`. There's one open request per student:
  sending again **adds to** it (a field sent again takes the new value), and sending a field's
  **current** value withdraws that field. If nothing is left, the request disappears.
- The offer-letter link is **not** edited here: it is a document in the checklist (⏳, section 3).
- → 200 `{ "data": { "student": {…}, "pendingChange": { "status": "pending", "submittedAt": "…",
  "fields": { "startDate": { "from": null, "to": "2026-01-05T00:00:00.000Z" } } } } }`
- Any other field is ignored. 400 `VALIDATION_FAILED` if any value is invalid (dates must be real
  dates between 2000 and 2100, with the end not before the start, counting values still waiting for
  approval; text 1–200 characters; phone 7–15 digits). One bad value rejects the whole edit.
  400 also when nothing editable was sent. 423 if the year is locked. Students only.
- `GET /me/internship` also returns `pendingChange` (`pending`, or `rejected` with the office's
  `note`), or `null`.

### `GET /me/weekly-reports` ✅
```json
{ "success": true, "data": {
  "totalWeeks": 8,
  "weeks": [
    { "week": 1, "summary": "Set up the data pipeline…", "link": "https://drive.google.com/…", "open": false },
    { "week": 2, "summary": "", "link": "", "open": true } ],
  "locked": false } }
```
- `totalWeeks` comes from the office's evaluation settings (default 8).
- A week the office imported from Excel shows its summary with an empty `link`.
- `locked: true` once the office locks weekly reports (or the whole year): render read-only.
- `open` (added 2026-11-15): whether an admin has opened that week. Only open weeks can be submitted or edited.

### `PUT /me/weekly-reports/:week` ✅
`:week` is 1…`totalWeeks`.
```json
{ "summary": "This week I…", "link": "https://drive.google.com/…" }
```
→ 200 with the saved week. **Both are required**: a plain-text summary (up to 2,000 characters)
and an `https://` link to the full report. Can be edited until the office locks the weekly-reports
component (then 423). **403 `WEEK_NOT_OPEN`** if an admin hasn't opened that week (checked before the
lock; new years start with no week open). 400 for an out-of-range week, a missing or too-long summary, or a missing or
non-https link (`http:`, `javascript:` and `user:password@` links are refused).
→ `{ "data": { "week": 2, "summary": "…", "link": "…", "completed": 3 } }`, where `completed` is the
number of weeks with a summary (the same count the office's marks use).

### `GET /me/progress` ✅
The student's home-page tracker, worked out by the server:
```json
{ "success": true, "data": {
  "steps": [
    { "key": "record", "label": "Internship record", "status": "done", "detail": "Your internship record is on file.", "dueAt": null },
    { "key": "group", "label": "Evaluation group", "status": "in_progress", "detail": "Group 2. Examiners are still being assigned.", "dueAt": null },
    { "key": "dates", "label": "Internship dates", "status": "in_progress", "detail": "You sent your dates; waiting for the office to approve them.", "dueAt": null },
    { "key": "weeklyReports", "label": "Weekly reports", "status": "in_progress", "count": 3, "of": 8, "detail": "3 of 8 weekly reports submitted.", "dueAt": null },
    { "key": "documents", "label": "Documents", "status": "attention", "count": 1, "of": 4, "detail": "Sent back by the office: Final report. Fix and submit again.", "dueAt": null },
    { "key": "results", "label": "Results", "status": "todo", "detail": "Results have not been published yet.", "dueAt": null } ],
  "summary": { "done": 1, "total": 6 } } }
```
Statuses: `done` · `in_progress` (started, or waiting for the office) · `todo` · `attention` (the office
sent something back, or a deadline passed; highlight it). `detail` is safe to show as-is. `dueAt` is
the earliest office deadline among what is still open (weekly reports, documents), or `null`.

### `GET /me/documents` ✅
```json
{ "success": true, "data": {
  "documents": [
    { "key": "offerLetter", "label": "Offer letter", "link": "https://…", "status": "imported", "note": "", "submittedAt": null, "reviewedAt": null },
    { "key": "joiningLetter", "label": "Joining letter", "link": "", "status": "missing", "note": "", "submittedAt": null, "reviewedAt": null },
    { "key": "completionCertificate", "label": "Completion certificate", "link": "", "status": "missing", … },
    { "key": "finalReport", "label": "Final report", "link": "https://…", "status": "rejected", "note": "The link asks for access", … } ],
  "locked": false } }
```
Statuses: `missing` · `imported` (offer letter already on the placement sheet) · `submitted` (waiting
for the office) · `verified` · `rejected` (show `note`, let them submit again).

### `PUT /me/documents/:key` ✅
`:key` is `offerLetter`, `joiningLetter`, `completionCertificate` or `finalReport`.
```json
{ "link": "https://drive.google.com/…" }
```
→ 200 `{ "data": { "key", "label", "link", "status": "submitted" } }`. Replacing a verified or rejected
document sends it back to `submitted`. 400 for a link that isn't `https://` (no `user:password@`),
404 for an unknown `:key`, 423 if the year is locked. Remind students that a Drive link must be
shared so the office can open it.

### `GET /me/results` ✅
403 `RESULTS_NOT_PUBLISHED` until an admin publishes results for the year. Then:
```json
{ "success": true, "data": {
  "publishedAt": "2026-05-30T10:00:00.000Z",
  "components": [
    { "key": "meeting_attended", "label": "Meeting attendance", "mark": 1, "outOf": 1, "percent": 100, "weight": 10 },
    { "key": "weekly_reports_completed", "label": "Weekly reports", "mark": 7, "outOf": 8, "percent": 88, "weight": 30 },
    { "key": "final_report_submitted", "label": "Final report", "mark": 1, "outOf": 1, "percent": 100, "weight": 10 },
    { "key": "external_marks", "label": "Industry evaluator marks", "mark": 80, "outOf": 100, "percent": 80, "weight": 25 },
    { "key": "external_viva_marks", "label": "External viva", "mark": 33, "outOf": 40, "percent": 83, "weight": 12.5 },
    { "key": "internal_viva_marks", "label": "Internal viva", "mark": 30, "outOf": 40, "percent": 75, "weight": 12.5 } ],
  "finalScore": 86.2 } }
```
- `finalScore` (out of 100, one decimal) is calculated by the server with exactly the rules of the
  office's Evaluation page. **Never recompute it in the browser.**
- `finalScore: null` and a component with `percent: null` mean "not entered yet" (show "Pending").
  Industry evaluator marks of 0 count as not entered, as on the office page.

---

## 4. Evaluators (`internal_examiner`, `external_evaluator`)

### `GET /me/groups` ✅
```json
{ "success": true, "data": {
  "components": ["external_marks", "external_viva_marks"],
  "groups": [ {
    "_id": "…", "name": "Group 7",
    "students": [ {
      "uid": "2022300001", "name": "Asha Patil", "branch": "COMPS", "email": "…",
      "companyName": "…", "internshipTitle": "…",
      "marks": { "external_marks": 82, "external_viva_marks": null } } ] } ],
  "locks": { "external_marks": false, "external_viva_marks": true } } }
```
Each group also has `_id` and `"submitted": { "external_marks": "2026-04-02T…" | null, … }` (see
"Submit marks" below).
- `marksDueAt`: when the office wants marks in (or `null`).
- `components`: the only marks this evaluator may enter. External evaluators get `external_marks`
  (0–100) and `external_viva_marks` (0–40); internal examiners get `internal_viva_marks` (0–40).
- `marks` holds only those components, as stored. Note that today a mark that was never entered is
  stored as `0` (known issue #5), so the page can't tell "not entered" from "zero" yet.
- `locks[component]: true` → render that column read-only.

### `GET /me/groups/:groupId/roster` ✅
Downloads the group's Excel roster (`.xlsx`), the same file evaluators receive by email.
404 if the group isn't theirs; 400 for a malformed id. Audited.

### `PUT /me/students/:uid/marks` ✅
Only the caller's `components`; blank or missing means "leave unchanged".
```json
{ "external_marks": 82, "external_viva_marks": 31.5 }
```
→ 200 `{ "data": { "uid": "…", "marks": { … } } }`.
- 404 `NOT_FOUND` if the student isn't in one of the caller's groups.
- 403 `COMPONENT_NOT_ALLOWED` for a component that isn't theirs.
- 400 `VALIDATION_FAILED` for an out-of-range value (the whole update is rejected).
- 423 if that component or the year is locked. Evaluators have no override.
- 409 `MARKS_SUBMITTED` if they already submitted that component for the student's group.

### `POST /me/groups/:groupId/submit` ✅
"Submit marks": declares the evaluator's components final for that group. → 200
`{ "data": { "group": "Group 7", "submitted": ["external_marks", "external_viva_marks"], "submittedAt": "…" } }`.
After that, edits to those components get 409 `MARKS_SUBMITTED` until the office reopens one;
submitting again then covers only the reopened component. 409 if nothing is left to submit;
404 if the group isn't theirs.

---

## 5. Office additions (`admin` unless stated)

### `POST /users/provision` ✅
```json
{ "kind": "students", "reissueUnused": false }
```
`kind`: `students` | `internal` | `external`. Creates accounts for everyone in the selected year
who doesn't have one yet: students get username = UID, evaluators username = email (lower-case).
```json
{ "success": true, "data": {
  "created": 405, "alreadyHad": 3, "yearAdded": 0, "reissued": 0,
  "problems": [ { "name": "…", "reason": "No UID in the record" } ],
  "warnings": [ { "name": "…", "username": "…", "reason": "No email on record, so \"forgot password\" cannot reach them" } ],
  "credentialsCsv": "username,temporaryPassword,name,email\n…" } }
```
- **`credentialsCsv` is returned once and never stored** (sent with `Cache-Control: no-store`).
  Offer it as a download straight away; it can't be fetched again.
- `problems`: people who did **not** get an account (missing UID or email, or the username already
  belongs to a different account). `warnings`: accounts created with a caveat.
- Re-running is safe: it only adds people without an account, and adds the year to returning
  evaluators (`yearAdded`).
- **Lost the CSV?** Run again with `"reissueUnused": true`. Accounts that have never signed in get
  new temporary passwords (their old ones stop working); accounts already in use are untouched.
- 400 `VALIDATION_FAILED` for an unknown `kind`. 409 if two admins run it at the same moment
  (run it again).

### `GET /users?role=office&search=&page=1` ✅ (extended)
`role`: `office` (default: admin and staff), `student`, `internal_examiner`, `external_evaluator` or `all`.
`search` matches username or name. 50 per page. → `{ "data": [{ …, "neverSignedIn": true, "mustChangePassword": true }],
"meta": { "total": 405, "page": 1, "pageSize": 50, "pages": 9 } }`. 400 for an unknown role.

### Change requests (office: `admin`, `staff`) ✅
- `GET /change-requests?status=pending|approved|rejected` (default `pending`, oldest first) →
  `[{ "_id", "uid", "studentName", "status", "submittedBy", "submittedAt", "fields": { "<field>":
  { "from", "to" } }, "decidedBy", "decidedAt", "note", "applied": [], "conflicts": [] }]`.
- `POST /change-requests/:id/approve` → `{ "applied": ["endDate"], "conflicts": ["internshipTitle"] }`.
  A field whose current value is no longer the request's old value is **not** overwritten; it's
  reported as a conflict. The approved values appear in the student's History.
- `POST /change-requests/:id/reject` with `{ "note": "Please check the end date" }` sends it back
  (note required, up to 500 characters). The student sees the note.
- 400 malformed id · 404 unknown id · 409 already decided · 423 year locked (admins can override
  with a reason, as everywhere).

### Cycle dashboard (office: `admin`, `staff`) ✅
`GET /dashboard` →
```json
{ "stages": { "students": 410, "grouped": 402, "groups": 41, "groupsWithBothEvaluators": 39, "groupsMailed": 35,
              "marksSubmitted": { "external_marks": 12, "external_viva_marks": 12, "internal_viva_marks": 20 },
              "resultsPublished": false },
  "queues": { "changeRequests": 4, "documentsToReview": 17 },
  "attention": {
    "studentsWithoutGroup":    { "total": 8, "items": [{ "uid", "name", "email", "branch" }] },
    "groupsWithoutEvaluators": { "total": 2, "items": [{ "groupId", "name", "missing": ["internal"] }] },
    "marksNotSubmitted":       { "total": 29, "items": [{ "groupId", "name", "evaluator": { "name", "email", "role" }, "components": [] }] },
    "overdueWeeklyReports":    { "total": 37, "items": [{ "uid", "name", "email", "branch", "weeks": [2, 3] }] },
    "overdueDocuments":        { "total": 12, "items": [{ "uid", "name", "email", "branch", "documents": ["Final report"] }] } } }
```
Lists show up to 100 items; `total` is the full count. `?full=1` returns every item (the Students page uses it for its filters). "Overdue" means the office's deadline has passed
and the item is still missing (or was sent back); without deadlines, nothing is overdue. Reminders
are sent from exactly these lists.

### Reminders (admin only) ✅
Sent **only when an admin clicks Send**: never automatic. Groups: `weeklyReports` (overdue weekly
reports), `documents` (overdue documents), `marks` (evaluators who haven't submitted).
1. `GET /reminders/preview?groups=weeklyReports,documents,marks` → `{ "recipients": 45, "skippedNoEmail": 2,
   "alreadyRemindedToday": 10, "dailyLimit": 450, "usedToday": 10, "willSendNow": 35, "deferred": 0,
   "sample": [{ "email", "name", "items": ["Weekly report: week 2 (overdue)", "Final report (overdue)"] }] }`.
   Show this, then ask the admin to confirm. Nothing is sent by a preview.
2. `POST /reminders/send` with `{ "groups": [...] }` → **202** `{ "batchId", "willSendNow", "deferred" }`. One
   combined email per person goes out in the background. 409 when there's nobody to remind, or the
   daily limit is reached.
3. Poll `GET /reminders/batches/:id` → `{ "total", "sent", "failed", "failures": [{ "email", "error" }],
   "status": "sending" | "done" }`. `GET /reminders/batches` lists the last 20.

Anyone reminded successfully in the last 24 hours is skipped, and at most `dailyLimit` emails are
attempted per 24 hours (Gmail's limit is about 500), so `deferred` people go out on the next day's click.

### Notices (office: `admin`, `staff`) ✅
- `POST /notices` with `{ "title": "…", "body": "…", "audience": "students", "branch": "COMPS" }` → 201.
  Title 1–120 characters, body 1–2,000; `branch` only with `audience: "students"`. Works on a locked year.
- `GET /notices`: all of the year's notices, archived included (`archivedAt`).
- `POST /notices/:id/archive` hides one from everyone.

### Deadlines (office: `admin`, `staff`) ✅
`PUT /year-settings/deadlines` with `{ "deadlines": { "week1": "2026-01-12", "finalReport": "2026-05-30", "marks": "2026-06-05", "week2": null } }`.
Keys: `week1`…`week52`, `offerLetter`, `joiningLetter`, `completionCertificate`, `finalReport`, `marks`.
`null` removes one; keys not sent stay. One bad key or date → 400 and nothing changes. `GET /year-settings`
returns `deadlines`. Students see them through `/me/progress`, evaluators as `marksDueAt`.

### Reopen submitted marks (office: `admin`, `staff`) ✅
`POST /groups/:groupId/reopen-marks` with `{ "field": "external_marks" }` lets the evaluator correct that
component again. Audited. 404 if that component wasn't submitted for the group.

### Document review (office: `admin`, `staff`) ✅
- `GET /documents?status=submitted|verified|rejected` (default `submitted`) → one row per student and
  document: `[{ "studentId", "uid", "name", "key", "label", "link", "status", "submittedAt", "note",
  "reviewedBy", "reviewedAt" }]`.
- `POST /documents/:studentId/:key/verify` with `{ "link": "<the link you opened>" }`.
- `POST /documents/:studentId/:key/reject` with `{ "link": "…", "note": "The link asks for access" }`
  (note required, up to 500 characters). The student sees the note.
- **409** if the document changed since it was opened (the student submitted a new link, or someone
  already reviewed it): reload and check again. 400 malformed id or missing link · 404 unknown
  student or document.

### Result sheet (office: `admin`, `staff`) ✅
- `GET /results?branch=COMPS` (branch optional) → `{ "published": false, "totalWeeks": 8, "weights": {…},
  "rows": [{ "uid", "name", "branch", "group", "percents": { "meeting_attended": 100, …,
  "external_marks": 80, … }, "finalScore": 86.2 }] }`, sorted by branch then name. `finalScore: null`
  = not every mark is in yet.
- `GET /results/export?branch=COMPS` → an `.xlsx` download for the exam cell: one sheet per branch
  plus `All` (or just the requested branch); "Pending" where a final score can't be calculated yet.
  The file is named `results-<year>[-<branch>]-draft.xlsx` until results are published. Audited.
- 400 `VALIDATION_FAILED` for an unknown branch. The scores are the same numbers students see.

### `PUT /year-settings/open-weeks` ✅ (admin, added 2026-11-15)
`{ "week": 3, "open": true }` opens week 3 for students' weekly reports; `"open": false` closes it.
Idempotent. 400 for a week outside 1…`totalWeeks` or a missing boolean; 403 for staff and every
other role. Audited as `weekly.open-change`. `GET /year-settings` returns `openWeeks` (sorted).

### `POST /year-settings/publish-results` ✅ (admin)
```json
{ "published": true }
```
Releases (`true`) or withdraws (`false`) marks and final scores for the selected year. Audited.
Independent of the year lock, and works on a locked year (lock, check, then publish).
`GET /year-settings` now also returns `resultsPublished`, `resultsPublishedAt`, `resultsPublishedBy`.
400 `VALIDATION_FAILED` unless `published` is a boolean; 403 for non-admins.
