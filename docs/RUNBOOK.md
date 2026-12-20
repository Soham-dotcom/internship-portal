# Runbook — Operating the Portal

Plain operational steps for deployment, backups, restores, account recovery, locks, and incident response. Run every CLI command from the repository root.

---

## 1. Production Architecture & Environment Variables

| Service | Platform | Key Environment Variables |
|---|---|---|
| **Database** | **Supabase** (PostgreSQL 17.6, `portal` schema) | Connect via **Session pooler** URI (`port 5432`, IPv4-compatible for Render) |
| **Backend API** | **Render** (`internship-portal-bmfy.onrender.com`) | `DATABASE_URL` (Supabase Session pooler URI), `AUTO_MIGRATE_ON_BOOT=true`, `NODE_ENV=production`, `JWT_SECRET`, `MAIL_CREDENTIALS_SECRET`, `ACADEMIC_YEARS` (e.g. `2025,2026`), `FRONTEND_URL`, `SMTP_*`, `MAIL_FROM`, optional `ALERT_EMAIL` |
| **Frontend SPA** | **Vercel** (`vercel.json` proxies `/api/*` → Render) | `REACT_APP_API_URL=/api` (same-origin cookie flow) |
| **Nightly Backups** | **GitHub Actions** (`.github/workflows/backup.yml`) | Repo Secrets: `BACKUP_DATABASE_URL` (Supabase Session pooler URI) and `BACKUP_PASSPHRASE` (16+ chars) |

> **Why Supabase Session Pooler (port 5432)?** Render runs on IPv4-only networking while Supabase's Direct Connection (`db.<ref>.supabase.co`) is IPv6-only. Always use the **Session pooler** URI (`aws-*-*.pooler.supabase.com:5432`) for Render and GitHub Actions.

---

## 2. Database Migrations & Schema Verification

All migrations run in pure Node.js via `pg` (no `psql` binary required):

- **Apply schema idempotently:**
  ```bash
  npm run db:migrate
  ```
- **Verify all 39 `CHECK` constraints and Row-Level Security:**
  ```bash
  npm run schema-validation
  ```
- **Add a new academic year (e.g. `2027`):**
  1. Add `2027` to `ACADEMIC_YEARS` in Render (`2025,2026,2027`).
  2. Run `npm run init-year -- 2027` (or let the first write auto-register `2027` in `portal.academic_years`).

---

## 3. Backups

### How backups happen
- **Nightly, automatic:** `.github/workflows/backup.yml` runs daily at 02:00 IST (`30 20 * * *` UTC). It dumps all 22 `portal.*` tables inside a `REPEATABLE READ` read-only transaction, gzips and encrypts them with **AES-256-GCM**, and stores the `.json.gz.enc` artifact for **30 days** under *GitHub → Actions → Nightly database backup → Artifacts*.
- **On demand:**
  - From GitHub: *Actions → Nightly database backup → Run workflow*, or
  - Locally: `BACKUP_PASSPHRASE="<16+ chars>" npm run backup` (writes to git-ignored `backups/`).

### One-time GitHub Secrets setup (admin)
1. Go to *GitHub → Settings → Secrets and variables → Actions*.
2. Add **`BACKUP_DATABASE_URL`**: your Supabase **Session pooler** URI (or a dedicated read-only PostgreSQL role URI).
3. Add **`BACKUP_PASSPHRASE`**: a strong 16+ character passphrase, and **store a copy in a password manager** — without it, encrypted backups cannot be decrypted.
4. Click **Run workflow** once manually and confirm the run succeeds and logs expected row counts.

> GitHub pauses scheduled workflows in repositories with no commits for 60 days. Re-enable the workflow from the Actions tab after long breaks.

---

## 4. Restoring a PostgreSQL Backup

`backend/scripts/restore.js` never touches `DATABASE_URL` by accident — it requires an explicit `RESTORE_DATABASE_URL`, and refuses to overwrite non-empty tables unless `--drop` and `I_UNDERSTAND_THIS_DELETES_DATA=yes` are both passed.

1. Download and unzip the artifact from GitHub Actions (`portal-pg-backup-<time>.json.gz.enc`).
2. **Safest path — restore into a fresh/staging database first** to inspect:
   ```bash
   RESTORE_DATABASE_URL="<staging-postgres-uri>" BACKUP_PASSPHRASE="<passphrase>" \
     npm run restore -- portal-pg-backup-<time>.json.gz.enc
   ```
3. **Full rollback into production** (take a fresh backup *first*):
   ```bash
   I_UNDERSTAND_THIS_DELETES_DATA=yes \
     RESTORE_DATABASE_URL="<production-postgres-uri>" \
     BACKUP_PASSPHRASE="<passphrase>" \
     npm run restore -- portal-pg-backup-<time>.json.gz.enc --drop
   ```

### Importing a Legacy MongoDB Snapshot (v1 Backup)
If you ever need to re-import a legacy MongoDB snapshot into an empty PostgreSQL database:
```bash
# 1. Optional: take a strictly read-only snapshot from MONGODB_URI (never modifies MongoDB)
npm run export-mongo-snapshot

# 2. Validate manifest without writing
npm run import-mongo-backup -- backups/mongo-atlas-readonly-snapshot.json.gz --check

# 3. Apply into PostgreSQL in a single ACID transaction
npm run import-mongo-backup -- backups/mongo-atlas-readonly-snapshot.json.gz --apply
```

---

## 5. Accounts & Self-Service Provisioning

### In the portal (normal way)
- Admins manage office accounts under **Administration → Users** (create, change role, disable/re-enable, reset password).
- Every user changes their own password under **My Account**.
- Disabling an account or resetting a password increments `token_version` and invalidates the user's cache entry, cutting off all active sessions immediately.

### Onboarding students & evaluators for a new year
1. **Import students and mentors first** so every student has a `uid` and every evaluator has an `email`.
2. **Take a manual backup**, then open **Users → Provision Accounts** (or call `POST /api/users/provision`) for `students`, `internal`, and `external`.
3. **Download the one-time credentials CSV immediately** and distribute privately; delete the CSV once distributed.
4. **Review `problems` and `warnings`** (missing UID/email or clashing usernames), fix records, and re-run provisioning — it only creates missing accounts.
5. **Lost the CSV?** Re-run provisioning with `reissueUnused: true` to regenerate temporary passwords only for accounts that have never signed in.

### Emergency CLI account management (if locked out of admin)

| Task | Command |
|---|---|
| List accounts | `npm run manage-users -- list` |
| Create admin/staff | `SEED_USERNAME=<name> SEED_PASSWORD="<12+ chars>" SEED_ROLE=admin npm run seed-user` |
| Change role | `node backend/scripts/manage-users.js set-role <username> admin\|staff` |
| Disable / re-enable | `node backend/scripts/manage-users.js set-status <username> disabled\|active` |
| Reset password | `NEW_PASSWORD="<12+ chars>" node backend/scripts/set-password.js <username>` |

---

## 6. Cycle Operations (Change Requests, Documents, Marks, Reminders, Locks)

- **Change Requests (`/change-requests`)**: Approve or reject with a note. Approval checks every field against the current database value inside a transaction and reports conflicts instead of overwriting recent office edits.
- **Documents (`/documents`)**: Verify or reject with a note; checked against the exact link URL staff opened so a concurrent student resubmission returns `409`.
- **Evaluator Marks & Reopening**: Evaluators enter their own components and click **Submit marks** per group. If a correction is needed after submission, staff/admin can reopen a specific component via `POST /api/groups/:id/reopen-marks`.
- **Publishing Results**: Lock verified marks components, inspect the draft Result Sheet (`/results/export`), then publish results so students can view their scores.
- **Deadlines, Notices & Reminders**: Reminders are **never** sent automatically — an admin previews recipients and clicks **Send** (background batch, 24-hour skip, `REMINDER_DAILY_LIMIT` default `450`).
- **Locks (`Locks & Finalisation`)**: Lock individual marks components or the entire academic year. Admins can still make reasoned corrections (`X-Lock-Override-Reason`), which are permanently logged in `portal.audit_logs`.

> **Never test with real mail:** For local testing, blank out `SMTP_*` and `MAIL_FROM` and use `@example.com` addresses.

---

## 7. Health Monitoring & Cold Starts

- **Health endpoint:** `GET https://internship-portal-bmfy.onrender.com/api/health` returns `200 OK` with `{ "status": "OK", "database": "connected", "engine": "postgresql" }`.
- **Uptime monitor (recommended):** Add a free 5-minute HTTP monitor (e.g. UptimeRobot) on `/api/health` to prevent Render free-tier sleep and get downtime alerts.
- **Error alerts:** Set `ALERT_EMAIL` on Render to receive throttled emails (max 1 per 15 min per error, 20/day) on unexpected 5xx errors.

---

## 8. Incident Response (Compromised Account)

1. Disable the account immediately via **Users** or `node backend/scripts/manage-users.js set-status <username> disabled`.
2. Inspect their actions in **Administration → Audit Log** (filtered by username) or directly in Supabase SQL Editor (`SELECT * FROM portal.audit_logs WHERE actor_username = '...' ORDER BY created_at DESC`).
3. If data was modified or deleted, restore from Recycle Bin (for deleted students) or from the latest nightly backup (Section 4).
4. Reset the password and re-enable only after confirming account ownership.
