# Interview prep: SPIT Internship Portal

Short answers you can say out loud. Each one names the trade-off, because that's what
interviewers probe.

## The project

**Q: What is it, in one minute?**
A portal my college's internship office uses every year to manage around 400 final-year
interns. It imports their records from Excel, forms evaluation groups, assigns each group an
internal faculty examiner and an industry evaluator, emails the evaluators, collects marks from
six spreadsheets, and computes a weighted final score. It's MERN: React on Vercel, Express on
Render, MongoDB Atlas. It's in real use, and that shaped most of my decisions.

**Q: Who uses it?**
Two office staff today. Students and mentors are data, not users. I deliberately built for
that instead of a large role system nobody would use yet.

## Design choices

**Q: Why one database per academic year?**
Isolation: a bad import in 2026 physically cannot touch 2025's records, and archiving a year
is just leaving its database alone. The cost is that cross-year analytics need extra work. I'd
revisit after about five years of data, or at the first cross-year report request.

**Q: How does authorization work?**
Two roles, admin and staff, enforced on the server with a `requireRole('admin')` middleware.
The UI hides admin buttons too, but only as a convenience, because the frontend can't be trusted.
The JWT only says who you are; on every request the server re-reads your role and status from
the database.

**Q: Why re-read the user on every request? Isn't that slow?**
It's one indexed read on a tiny collection: microseconds, at a handful of users. In return,
disabling someone, demoting an admin, or logging out takes effect immediately instead of when
the 12-hour token expires. At large scale I'd add a short cache, or move to short-lived
access tokens with refresh tokens.

**Q: How does logout work with stateless JWTs?**
Each user has a `tokenVersion` counter, copied into the token at login. Logout increments
it, so every older token stops matching. It signs you out on all devices, which I accepted for simplicity.

## Protecting the data

**Q: How do you stop data being wrongly changed?**
In layers. Whitelists decide which fields each route may write, so a spreadsheet import can
never set marks. Marks have a dedicated endpoint with range checks, all-or-nothing. Admin-only
actions are checked on the server. Every sensitive change goes into an audit log with who,
when, and the old and new values.

**Q: The free Atlas tier has no backups. What did you do?**
A nightly GitHub Action dumps every database into one file, encrypted with AES-256-GCM, and keeps
30 days of copies. I also tested that it restores, including a real restore of production data
into a throwaway database where every count matched. A backup you've never restored is a hope,
not a backup.

**Q: Why not just use mongodump?**
It's the standard tool, and I'd switch past a few hundred MB. My script uses the MongoDB driver
the app already has, so nothing extra to install, and it lets me test the round trip in my
automated test suite.

**Q: Tell me about a bug you found.**
Marks edited inline on the evaluation page appeared to save, but were silently discarded.
An earlier security fix had made the general edit route ignore mark fields, which was
correct, but the page still sent marks there and then displayed what it *sent*, not what the
server *stored*. I fixed it with a dedicated marks endpoint and by always rendering the
server's response. Lesson: tightening security can break a flow quietly, so the UI should
show the server's truth.

**Q: Another one?**
The evaluation-weights panel auto-saved 400 ms after any change, including on page load. On
a slow cold start, it could save the *default* weights before the real ones arrived, changing
every student's final mark. I replaced it with an explicit admin-only Save, and made the
server reject weights that don't sum to 100%.

**Q: How does soft delete work, and why in the model instead of the routes?**
Deleting sets `deletedAt` and `deletedBy`. A Mongoose query middleware on the Internship model adds
`deletedAt: null` to every find, count, update and aggregate, unless a caller explicitly opts in.
If each route had its own filter, the first route someone forgets would put deleted students
back into a report. Doing it once in the model makes forgetting impossible. My tests check
lists, counts, aggregates, group member lists and edits.

**Q: Why transactions? MongoDB is "schemaless", doesn't that skip all this?**
Generating groups writes to two collections. Without a transaction, a crash between the writes
left students marked as assigned to groups that didn't exist. With `withTransaction`, it's all
or nothing. I test it by forcing the second write to fail and checking the first one was rolled
back. The cost: transactions need a replica set, which Atlas always is.

**Q: How do you make a bulk import safe?**
Three things. A **preview**: the server computes exactly what would happen (new, changed field by
field, unchanged, invalid) and shows it before anything is written. **Safe defaults**: add-only
unless you opt in, blank cells never overwrite data, rows with errors block the import unless
explicitly skipped. And **undo**: each import stores what it inserted and every value it changed,
so undo can revert exactly that. It won't overwrite edits made after the import; it reports
them as conflicts instead.

**Q: Why record each import instead of snapshotting the collection before it?**
Restoring a snapshot would also wipe every unrelated change made after the import. The import
record lets undo touch only what that import did.

**Q: What bug are you proudest of catching?**
While building the import preview, I found the page's parser sent missing cells as empty strings,
and missing dates as *today's date*. Our real sheet has no date columns, so every re-import
silently reset every student's internship dates. The preview made it visible: every row showed
up as "changed". The fix: only send cells that actually have values.

**Q: How do you stop finished results being changed?**
An admin can lock the whole year, or a single marks component. One Express middleware refuses
every write to a locked year with HTTP 423 "Locked". It's default-deny, with a short explicit
list of read-only POSTs like exports and previews. Staff simply can't. An admin can, but only by
sending a reason in a header; the reason goes into the audit log. In the browser, an axios
interceptor turns that 423 into a "why are you changing this?" prompt and retries the request,
so no page needed lock-specific code.

**Q: Why 423 and not 403?**
403 means "you're never allowed to do this". 423 means "this resource is locked right now". The
frontend needs that difference: for a 423 that asks for a reason it prompts the admin; for a 403
it just shows the error.

**Q: How would you answer "who changed this student's mark"?**
Open the student's History: every edit, import and delete/restore, with who, when, old value,
new value, and the reason if locked data was overridden. It's assembled from the audit log and
the import records, so there's no separate "last edited by" field to keep in sync.

**Q: Your backend is on a free tier that sleeps. How did you handle that?**
Two layers. The frontend timeout went from 20 to 60 seconds, because a cold start takes 30–60 s and
used to *fail*. And if any request has been pending for 4 seconds, a toast says the server is
waking up, so a slow first click doesn't look like a crash. Keeping it awake is a separate
choice: an external uptime monitor costs nothing; paying for the instance removes the problem.

**Q: How do you do confirmation dialogs in React without a library?**
A tiny store with plain async functions, `await confirmDialog({...})`, plus one host component that
renders whatever is open. Being plain functions, my axios interceptor can use them too. It's
accessible (focus trap, Escape, focus returns), destructive dialogs start on Cancel, and if the
host isn't mounted it falls back to the browser's native confirm, so a confirmation is never
silently skipped.

**Q: Any security issue in "redirect back after login"?**
Yes, open redirect: `/login?next=https://evil.com` would bounce a user to a phishing page after a
real sign-in. `safeNextPath` only accepts same-app paths: it must start with "/", not "//", and
not point back to /login. It's unit-tested.

**Q: How do you stop a student submitting next month's weekly report today?**
An admin opens weeks one at a time on the Locks page; the open weeks are a list on the year's
settings. The server refuses any other week with 403 `WEEK_NOT_OPEN`, so hiding the form in the UI is
only a convenience, not the protection. The same check stops a student rewriting an old week after
it has been read. Opening is idempotent (`$addToSet`) and every change is audited.

**Q: Tell me about a performance fix. How did you know it worked?**
The evaluator directory ran one database query per mentor just to count students: about 90 queries
and roughly a second per load. I measured that first, on the real production data, read-only.
Then I rewrote it as three queries counted in memory and measured again the same way: about 80 ms.
I also proved the output was identical to the old version for both years before keeping it.

**Q: Did you add indexes?**
No, on purpose. I checked the query plans: full scans of 41 groups and 410 students take 0 ms. An
index would only slow down writes. I wrote down the point at which to revisit (about 10k records,
or any query over 50 ms).

**Q: A bug you found by accident?**
While measuring, the evaluator directory threw "Schema hasn't been registered". Mongoose's populate
needs the referenced model registered on that connection, and only *other* pages registered it.
So after any restart (every deploy, every cold start), opening that page first crashed. Fix: the
Group model registers the models it references. A test runs it in a fresh process.

**Q: Why enforce validation in the database if the app already validates?**
App validation only covers writes through the app. A script or an edit in the Atlas UI skips it.
`$jsonSchema` makes MongoDB itself refuse a record without a UID or with an out-of-range mark. I ran
a read-only check on production first: one record had `null` viva marks, a real "not entered yet"
state, so I widened the rule instead of changing the data.

**Q: How did you handle a vulnerable dependency with no fix on npm?**
`npm audit` flagged two high advisories in SheetJS, reachable because we parse uploaded files.
SheetJS stopped publishing to npm, so I installed the fixed version from its official CDN, pinned by
an integrity hash in the lockfile, then re-tested every Excel path with real files.

## Opening the portal to students and evaluators

**Q: You added student logins. What was the riskiest part?**
Something that was already in the code. The auth middleware mapped every non-admin role to
`staff`, and the office routes only checked "signed in". A student account added the obvious way
would have read every student's phone number, salary and marks. So the first thing I built was a
default-deny gate, with a test proving a student gets 403 on every office route, before any
student feature existed.

**Q: How does the gate work, and why not check roles in each route?**
One middleware, mounted once after authentication: office roles pass; students and evaluators may
only reach `/api/me`. There are about 40 office routes, and a per-route check is one forgotten line
from a data leak. The test loops over the actual router list, so a router added next year is
covered without anyone writing a new test.

**Q: How do you stop a student reading another student's record (IDOR)?**
Self-service endpoints never take a person's id. Everything is under `/api/me`, and the server
works out whose record it is from the signed-in account, which is linked to the student's UID.
There's no id in the URL to change.

**Q: How do 400 students get accounts?**
An admin provisions a whole year in one call. Each account gets a random 16-character temporary
password, returned once as a CSV and never stored, and it must be changed at first sign-in. It's
idempotent (re-running only adds who's missing) and all-or-nothing (one transaction), so it never
leaves accounts whose passwords nobody saw.

**Q: You hash temporary passwords with bcrypt cost 6. Isn't that weak?**
No. bcrypt's slowness defends *human-chosen* passwords against guessing. A random 16-character
password from a 55-symbol alphabet has about 92 bits of entropy, which can't be guessed at any
hashing speed. I measured it: 410 hashes took about 146 s at cost 12, past the 60 s request
timeout on our free server, and 1.8 s at cost 6. The password a person *chooses* still uses cost 12.

**Q: Anything about rate limiting that surprised you?**
Campus NAT. Hundreds of students share a few public IPs, so our per-IP limits were about to block
everyone at once. The API limit of 1,000 requests per IP would have been used up by a single lab.
Limits are now keyed by account: per username at sign-in (with a high per-IP ceiling against
password spraying), and per verified token for the API. A forged token counts as anonymous, so
it can't buy a fresh allowance.

**Q: Walk me through your "forgot password" design.**
- Same answer, sent *before* the lookup, so neither the message nor the timing reveals who has
  an account.
- A 256-bit token: only its SHA-256 hash is stored, it expires in 30 minutes and works once. The
  claim is atomic with the password change, so two racing requests can't both succeed.
- The link's address comes from config, never the request's Host header, so a forged host can't
  point the email at an attacker's site.
- A reset ends every session.

**Q: Why SHA-256 for reset tokens but bcrypt for passwords?**
Passwords are low-entropy and must resist guessing, so they need a slow hash. A reset token is
256 random bits, so there's nothing to guess, and a fast deterministic hash lets the server find
the account by it.

**Q: What's CSV injection, and where did it matter?**
A cell starting with `=` is run as a formula when the file is opened in Excel. Names in our CSVs
come from imported sheets, so a name like `=HYPERLINK(...)` could run on the office PC. Cells
starting with `= + - @` are prefixed with `'`.

## Student self-service (Phase 2)

**Q: Students can correct their own record. How do you stop them overwriting good data?**
Only the phone changes directly. Dates, title and location become a change request the office
approves. On approval each field is applied only if the record still holds the value the student
saw. If the office changed it in the meantime, that field is reported as a conflict instead of
being overwritten. It's optimistic concurrency, done per field.

**Q: How do you guarantee one open request per student?**
In the database, not in code: a *partial unique index* on `studentId` where `status` is
`pending`. If two submissions race, one hits the index, and my code folds it into the other.
A check-then-insert in code would leave a window between the check and the insert.

**Q: Tell me about the "$" bug.**
Saving a weekly report and recounting completed weeks happen in one MongoDB update pipeline,
so the count can never disagree with the data. But inside a pipeline, text starting with "$" is
treated as a field reference, so a summary like "$100 stipend" would have silently vanished. I wrap
student text in `$literal`. To prove the test is meaningful, I removed the fix and watched the
test fail.

**Q: Why did you copy the browser's rounding quirks into the server?**
The office already sees scores on its Evaluation page. If the server's number differed, a student
and the office would disagree about the same mark. So the server reproduces the page exactly, and
a test compares the two on 1,000 generated students. Fixing the quirks is now a change in one
place, once the page reads the server's number.

**Q: Any floating-point surprise?**
Yes. A total of exactly 63.65 shows as 63.6, because 63.65 is stored in binary as 63.6499999…
The office page does the same, so nothing disagreed. My hand calculation did, and the end-to-end
check caught it. The fix later is to add up in integer hundredths.

**Q: Why export results as .xlsx and not CSV?**
In CSV, a name like `=HYPERLINK(...)` runs as a formula when opened in Excel (CSV injection). Typed
string cells in .xlsx are never run as formulas. Where we do produce CSV (temporary passwords),
risky cells are prefixed with `'`.

## Evaluators (Phase 3)

**Q: How do you stop an evaluator marking a student who isn't theirs?**
Every query starts from their own record: "groups where externalMentor is me". A student outside
those groups isn't "forbidden", it's not found, with the same 404 as a UID that doesn't exist. So
there's nothing to probe, and no separate ownership check that someone could forget.

**Q: Why 404 there but 403 for the wrong marks component?**
404 hides whether another evaluator's student exists. The component list isn't a secret (the API
tells the evaluator which components are theirs), so asking for the wrong one is a clear "not
allowed": 403 `COMPONENT_NOT_ALLOWED`.

**Q: What does "Submit marks" protect against?**
Late, silent changes after an evaluator says they're done. Once submitted, edits get 409 until the
office reopens that one component. The submit is a single conditional update, so a double click
can't record it twice.

## Office tools (Phase 4)

**Q: Why are reminders manual instead of a nightly job?**
The office asked for control over when people get nagged. It also fits the hosting: Render's free
tier sleeps, so a cron job would be unreliable anyway. The admin previews, then clicks Send.

**Q: Sending 400 emails takes minutes. How does the request not time out?**
The API answers 202 straight away with a batch id and sends in the background; the page polls the
batch for "x sent, y failed". Anyone reminded in the last 24 hours is skipped and each day stays
under a configurable limit below Gmail's ~500/day, so a double click can't spam people.

**Q: How do the dashboard and reminders agree on who is overdue?**
They call the same pure function, `utils/cycleStatus.js`. One definition of "overdue", tested once.

**Q: What went wrong while testing this phase?**
A test run sent a real email: the test server inherited the real mail credentials from `.env`.
I stopped it, told the owner, and made it impossible to repeat: every test environment blanks the
mail settings and test data uses `example.com`. Good story for "tell me about a mistake".

**Q: Who built the frontend?**
I did, in November 2026. The role pages started as a plain test harness while another team was
meant to own the UI; once the office approved a design ("SPIT Navy", 14 mock-up screens), I rebuilt
every page from it. See "The UI rebuild" below.

## Before real users (Phase 5)

**Q: Where do you keep the session token, and why?**
In an httpOnly cookie. It used to be in `localStorage`, where any injected script could read it and
reuse it elsewhere. Scripts can't read an httpOnly cookie at all. The API is proxied through the
frontend's domain (a Vercel rewrite), so the cookie is first-party; Safari blocks third-party ones.

**Q: Cookies are sent automatically. What about CSRF?**
Two locks. `SameSite=Lax` means another site's form POST doesn't carry the cookie. And every
cookie-authenticated write must send `X-CSRF-Protection: 1`: another site can't add a custom header
without a CORS preflight, and our CORS allowlist refuses it. Tested: same request without the header
is 403, with it 201.

**Q: Why not make users pick complex passwords?**
NIST 800-63B says length plus a block list beats complexity rules. So: 12+ characters, and we refuse
the guessable ones: all digits, keyboard runs, and passwords that are just common or local words
plus a year, like "Spit@2026intern".

**Q: How do you handle `npm audit` warnings?**
By reachability. Everything that runs on the server or ships to the browser is fixed (0 runtime
findings). The rest is in Create React App's build tooling, which never reaches users, and the only
fix is migrating off CRA, so it's documented and deferred, not force-"fixed" into a broken build.

## The UI rebuild (November 2026)

**Q: How did you go about redesigning 25+ pages without breaking them?**
Design first, then thin slices. I made a clickable mock-up of every screen, got it approved, and
then rebuilt one page (or a pair) per commit. Each slice kept the page's data logic and changed
only the layout, then went through the same checks: the 20 frontend tests, a strict production
build, and clicking the real flows in a browser against a real server with test data (import and
undo, making groups, saving marks, publishing results, approving a correction).

**Q: How did you keep the pages consistent?**
Design tokens in `tailwind.config.js` (navy, accent blue, an "attention" orange, one card radius,
one font) and shared classes in `index.css` for cards, buttons, tables and badges. Pages that
repeat a pattern share a component: both review queues use `ReviewQueue`, the dashboard and
analytics share `RankedBars` and `BranchDonut`.

**Q: Did redesigning find any real bugs?**
Three, all fixed test-first on the server:
- *A student could end up in two groups.* Group generation trusted a copied "assigned" flag on the
  student instead of the groups' own member lists. Now it excludes anyone already in a group.
- *Students added by hand were missing from company analytics.* Only the sheet import set the
  normalised company name the charts group by. Adding or editing a student now sets it too.
- *Garbled arrows and lost messages on Groups & examiners* (an encoding mix-up, and a reload that
  overwrote each action's message).

**Q: Why do the Students page's "Reports behind" chips call the dashboard API?**
So "behind" and "overdue" mean exactly the same thing on every page and in the reminder emails.
The dashboard caps its lists at 100 for speed; the Students page asks for `?full=1`. I added that
instead of re-implementing the deadline rules in the browser, where they could drift.

## Failure cases and scaling

**Q: What happens if the database goes down?**
The API answers 503 immediately instead of hanging (Mongoose command buffering is off), and the
health endpoint reports "degraded" for uptime monitors.

**Q: What would you improve next?**
Soft delete with a recycle bin, an import preview showing exactly what will change, database
transactions for multi-step operations like group generation, and a "lock year" switch once
results are published. These are in `docs/PLAN.md`.

**Q: How would this scale to 50 colleges?**
Add a tenant (college) id to every collection, or keep database-per-tenant. Move to paid Atlas
with point-in-time recovery, put a cache in front of the user lookup, paginate every list, and
run imports as background jobs. I haven't built any of that, because it isn't needed today.
