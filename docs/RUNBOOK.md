# Runbook: operating the portal

Plain steps for the jobs that matter when something goes wrong. Run every command from
the repository root.

## 1. Backups

### How backups happen
- **Nightly, automatic:** the GitHub Action `.github/workflows/backup.yml` runs at 02:00 IST.
  It saves one **encrypted** file holding every portal database, kept for **30 days** under
  *GitHub → Actions → Nightly database backup → (a run) → Artifacts*.
- **On demand:** before anything risky (a big import, clearing groups, a deploy that
  changes data), take a manual backup:
  - from GitHub: *Actions → Nightly database backup → Run workflow*, or
  - locally: `BACKUP_PASSPHRASE="..." npm run backup`, which writes into `backups/`
    (git-ignored).

### One-time setup (admin)
1. **Create a read-only database user** in Atlas: *Database Access → Add New Database User*,
   with the built-in role **"Only read any database"**. Backups must never use the app's
   read-write login.
2. **Allow GitHub to reach Atlas:** under *Network Access*, the list must allow GitHub's
   runners. If it already allows `0.0.0.0/0` (needed by Render's free tier), there is nothing to do.
3. **Add repository secrets** in *GitHub → Settings → Secrets and variables → Actions*:
   - `BACKUP_MONGODB_URI`: the read-only user's connection string
   - `BACKUP_PASSPHRASE`: a long random phrase (16+ characters)
4. **Store the passphrase somewhere safe outside GitHub** (e.g. a password manager). Without
   it the backups cannot be decrypted, by anyone.
5. Run the workflow once by hand and check that it is green.

> GitHub pauses scheduled workflows in repositories with no activity for 60 days. If the
> portal sits untouched over a vacation, re-enable the workflow from the Actions tab.

### Check that backups are healthy (monthly, 5 minutes)
1. Open the latest run and confirm it is green and shows sensible document counts in the log.
2. Every few months, do a test restore (below) with `--suffix -restoretest`, then delete
   those databases.

## 2. Restoring

The restore script **never** targets the live database by default, and **never** overwrites
data unless you explicitly ask it to.

1. Download the artifact from GitHub and unzip it. You get `portal-backup-<time>.json.gz.enc`.
2. **Safest path: restore next to the live data and inspect it first.**
   ```
   RESTORE_MONGODB_URI="<admin connection string>" BACKUP_PASSPHRASE="..." \
     npm run restore -- portal-backup-<time>.json.gz.enc --suffix -restored
   ```
   This creates `spit-internships-2026-restored`, `spit-common-restored`, and so on. Compare
   them with the live databases (Atlas Data Explorer or Compass) and copy back only what was lost.
3. **Full rollback** (replace live data with the backup; last resort):
   ```
   I_UNDERSTAND_THIS_DELETES_DATA=yes RESTORE_MONGODB_URI="<admin connection string>" \
     BACKUP_PASSPHRASE="..." npm run restore -- portal-backup-<time>.json.gz.enc --drop
   ```
   Take a fresh backup **first**, so the rollback itself can be undone.

## 3. Accounts

**In the portal (normal way):** an admin opens *Administration → Users* to add an account
(username, initial password, role, academic years), change a role, disable or re-enable an
account, or reset a password. Anyone changes their own password under *My Account* (top bar).

- Give every person their **own** account, so the audit log can tell who did what.
- Passwords: at least 12 characters, not containing the username. After a reset, tell the
  person the new password privately and ask them to change it.
- You can't demote or disable your own account, and the portal always keeps one active admin.
- Changes apply on the user's **next request**. Disabling and password resets sign them out everywhere.

### Students and evaluators (onboarding a year)

_Available on branch `feature/role-access`; the office pages for it arrive in a later phase.
Until then an admin calls the API (`POST /api/users/provision`, see `API_ROLES.md` section 5)._

1. **Import first.** Accounts are made from the year's records: students from the imported sheet
   (they need a UID), evaluators from the mentor lists (they need an email).
2. **Take a backup**, then provision, as an admin with that year selected: `kind` = `students`, then
   `internal`, then `external`.
3. **Download the CSV immediately.** It holds each username and temporary password, is shown
   once, and is never stored. Keep it off shared drives and delete it once handed out.
4. **Read the `problems` list** (people who got no account: no UID, no email, or a clashing
   username) and the `warnings` (no email on record, so "forgot password" can't reach them).
   Fix the records and run provisioning again; it only adds who is missing.
5. **Hand out credentials** privately. Usernames: students = UID, evaluators = their email.
   Everyone must choose a new password at first sign-in.
6. **Stagger first sign-ins** (for example one branch per session): more than about 300 failed
   sign-ins from one network in 15 minutes trips the per-network limit for everyone on it.

**Lost the CSV?** Provision again with `"reissueUnused": true`: accounts that have never signed in
get new temporary passwords (the old ones stop working); accounts already in use are untouched.

**Someone forgot their password:** they use "Forgot password" (needs an email on their account and
the mail settings below). Otherwise an admin resets it on the Users page and hands it over; they
must change it at their next sign-in.

**Mail settings for reset links** (Render environment): `SMTP_*` (or `SMTP_SERVICE` + user + app
password), `MAIL_FROM`, and `FRONTEND_URL` (the links point there). Whether each reset email went
out is in the Audit Log under `auth.password-reset-email` (`sent`, `no-email`, `no-account`,
`disabled`, `failed`).

**From a terminal (only if nobody can sign in as admin):**

| Task | Command |
|---|---|
| List accounts | `npm run manage-users -- list` |
| Create an account | `SEED_USERNAME=<name> SEED_PASSWORD="<12+ chars>" SEED_ROLE=admin npm run seed-user` |
| Change role | `node backend/scripts/manage-users.js set-role <username> admin\|staff` |
| Disable / re-enable | `node backend/scripts/manage-users.js set-status <username> disabled\|active` |
| Reset a password | `NEW_PASSWORD="<12+ chars>" node backend/scripts/set-password.js <username>` |

## 3a. Database rules (one-off, then after schema changes)

MongoDB can enforce the critical rules for student records itself (UID required, marks in
range, allowed branch values). This blocks bad data even from scripts or the Atlas web UI.

1. Check first (read-only): `npm run schema-validation`. It reports how many existing records
   break a rule, per academic year.
2. Switch on: `npm run schema-validation -- --apply`, run with a database user that has the
   **dbAdmin** role. The app's own user should not have it.
3. Re-run both steps whenever `backend/db/validators.js` changes, and after creating a new academic year.

## 3b. Students' corrections, documents and results (branch `feature/role-access`)

_Test pages exist for all of these (Students' corrections, Documents to review, Result sheet);
the other team's pages will replace them._

- **Change requests** (`/change-requests`): students' corrections to dates, title or location.
  Approve, or reject with a note they will read. If approval reports a **conflict**, someone in the
  office changed that field after the student asked: check it, and talk to the student if needed.
- **Documents** (`/documents`): open the link, then verify or reject with a note (for example "the
  link asks for access"). If the portal says the document changed, reload: the student sent a new link.
- **Evaluators' marks:** evaluators enter their own components in the portal and press **Submit marks**
  per group (the Excel marks import still works too). If an evaluator needs to correct a submitted
  component, reopen it: `POST /groups/<id>/reopen-marks` with the field. Locked marks stay locked
  for evaluators; corrections then go through an admin.
- **Publishing results:** lock the marks components and check the **result sheet**
  (`/results/export`, named `-draft` until published), then publish. Students see their marks
  only after that. Publishing can be withdrawn; locking the year is a separate step.

## 3c. Deadlines, notices, dashboard and reminders

- **Deadlines** (Deadlines page): set a date per weekly report, document and for marks. Students
  and evaluators see what's due; overdue items appear on the dashboard.
- **Notices** (Notices page): post to everyone, students (optionally one branch) or evaluators.
  Archive old ones. They still work after the year is locked.
- **Cycle dashboard:** the "needs attention" list is the office's to-do list for the week.
- **Reminders** (admin): open Send reminders, pick what to remind about, check the preview, click
  **Send**. Nothing is ever sent automatically. People reminded in the last 24 hours are skipped;
  above `REMINDER_DAILY_LIMIT` (default 450) the rest waits until tomorrow. If the page says
  "every email (…)", read the reason: usually the mail settings (`SMTP_*`) are missing or wrong.
- **Never test with real mail.** Any local or test server must start with `SMTP_SERVICE`,
  `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM` set to empty, and test data
  must use `@example.com` addresses. The repo `.env` holds the real sending account.

## 3d. Deploying the cookie sign-in (one release, in this order)

1. Render: set `NODE_ENV=production` (makes the cookie `Secure`) and keep `FRONTEND_URL` as the
   Vercel address. Leave `TRUST_PROXY_HOPS` unset (1) until staging has measured it.
2. Vercel: set `REACT_APP_API_URL=/api`, so the browser calls the API through the
   `vercel.json` rewrite on its own domain, then redeploy.
3. Check: sign in, reload the page (still signed in), sign out. In the browser's dev tools,
   Application → Local Storage must hold no token, and the `spit_session` cookie must show HttpOnly.
4. If sign-in loops back to the login page, the cookie isn't arriving: usually step 2 wasn't
   redeployed, so the browser still calls onrender.com directly.

## 3e. Error alerts and uptime

- Set `ALERT_EMAIL` on Render to get an email when the server hits an unexpected error. Read the
  alert, then Render → Logs around that time for the full detail. Repeats are batched (one email
  per 15 minutes per error, at most 20 a day).
- The server can't email you if it's down. Add a free UptimeRobot monitor on
  `https://<backend>/api/health` (every 5 minutes) that emails the same address.

## 4. Finalising a year (locks)

In the portal, as an admin: **Locks & Finalisation**.
- **Lock each marks component** once its sheet has been verified (for example, industry
  evaluator marks after cross-checking). Other components stay editable.
- **Lock the year** once results are published. Staff can then only read; every page shows a banner.
- **Correcting locked data:** just make the edit as an admin. The portal asks for a reason,
  saves the change, and records the reason in the audit log.
- **Unlocking** (year or a component) also asks for a reason. Prefer a single reasoned correction
  over unlocking.

## 5. Investigating a change

- **One student:** *Marks & Evaluation → History* on their row shows every change: who, when,
  old → new, and any lock-override reason.
- **Everything:** *Audit Log* (admin). Filter by action (e.g. `marks`), user, student UID or dates.

## 6. Keeping the server awake (optional)

Render's free tier sleeps after about 15 minutes without traffic, and the first request then takes
30–60 s. The portal shows a "server is waking up" message, but you can avoid the wait:

1. Create a free account at uptimerobot.com (or any uptime monitor).
2. Add an **HTTP(s)** monitor for `https://internship-portal-bmfy.onrender.com/api/health`, every 5 minutes.
3. You also get an email if the portal goes down.

A GitHub Action is not used for this: on a private repo it would use more Actions minutes than the
free allowance. Upgrading the Render instance removes sleeping altogether.

## 7. If an account may be compromised
1. `set-status <username> disabled`: they are cut off immediately.
2. Check what they did: *Audit Log* page, filter by their username (or Atlas → `spit-common.auditlogs`).
3. If data was damaged, restore it (section 2).
4. Reset their password, then re-enable.
