# Roadmap: SPIT Internship Portal (v2)

_Status: **APPROVED by Soham, 2026-10-22.** This page says **what** gets built and **when**. The
task-by-task checklist with acceptance criteria is in [ROLE_ACCESS_PLAN.md](ROLE_ACCESS_PLAN.md);
the API for the frontend team is in [API_ROLES.md](API_ROLES.md)._

## The goal

Turn the portal from an office-only tool into one place for **everyone in the internship cycle**:
the office, students, faculty examiners and industry evaluators. Each person sees only their own
part, and student data stays safe.

## How we work

- Work happens in **phases**. After each phase I stop at a **checkpoint**, show Soham the result,
  and continue only on his OK.
- I build the **backend** and keep the API contract current. The other team designs the real
  screens; I only add plain test pages to our current site.
- Nothing is pushed, deployed or changed in the real database without Soham's OK.

## Decisions (Soham, 2026-10-22)

| Topic | Decision |
|---|---|
| Launch | **In about 2 months** (target: late December 2026) |
| Where data comes from | **Both:** the office keeps importing the placement sheet, and students fill in what's missing. **The office approves students' changes.** |
| Documents | **Links only** (e.g. Google Drive), with no file uploads |
| Weekly reports | **A short summary plus a link** to the full report, every week |
| Wrong start/end dates in live data | **Cleared at launch**, after a backup (confirmed again before running); students then submit real dates for approval |
| Reminders | Sent **only when the admin clicks Send**, never automatically |
| Marks entry | External evaluators: industry marks + external viva. Faculty: internal viva. The office's Excel import stays. |
| Publishing results | A separate admin switch, independent of locking the year |
| Temporary passwords | A one-time CSV for the office to hand out |
| Safer sign-in (httpOnly cookie) | Done **before** launch |

## Release 1: the launch (about 2 months)

| Phase | What gets built | Feature numbers | Ends with |
|---|---|---|---|
| **1. Accounts and sign-in** ✅ | Logins for students and evaluators, first-sign-in password change, forgot password, campus-safe rate limits | — | Checkpoint A ✅ |
| **2. Students** | Own record · change requests for internship facts · weekly reports (summary + link) · **document checklist** (offer letter, joining letter, completion certificate, final report) · **progress tracker** · results calculated by the server, shown after **Publish results** · **official result sheet** | 8.2, 8.3, 7.3 | Checkpoint B |
| **3. Evaluators** | Own groups and students · roster download · marks entry (own students, own components) · **Submit marks** for a group | 7.1 | Checkpoint C |
| **4. Office controls + test screens** | Create accounts (CSV) · users by role · change-request queue · document verification · **cycle dashboard** with "needs attention" · **deadlines** · **send reminders** (admin clicks Send) · **notices** · publish results · plain test pages for every role | 6.1, 6.2, 6.3, 6.6 | Checkpoint D |
| **5. Go live** | httpOnly cookie sign-in · practice copy (staging) · load check · privacy notice + help · **monitoring** · **clean-up** (incl. blocking common passwords before students choose theirs) · clear the wrong dates · launch branch by branch | 9.7, 9.8 | 🚀 Live |

### Suggested timing (targets, not promises)

| Weeks | Phase |
|---|---|
| 1–2 | Phase 2 |
| 3–4 | Phase 3 |
| 5–6 | Phase 4 |
| 7–8 | Phase 5 |

The timing depends on how quickly each checkpoint is reviewed, and on one setup step only Soham
can do around week 7: a second free Render service and Atlas project for the practice copy.

## Release 2: right after launch

| Feature | Why it waits until after launch |
|---|---|
| **6.4 Mail all groups** (one click, with progress and retry) | The current one-group-at-a-time mail keeps working, so launch doesn't wait for it |
| **9.5 Reports across years** (companies, stipends, branches; useful for NAAC/NBA) | Needs clean data from more than one cycle |
| **9.6 New-year wizard** (start the next academic year from the portal) | Only needed when the next academic year begins |

## How manual reminders work (6.3)

1. The admin opens **Send reminders** and sees who would get what, for example: 37 students missing
   their week-3 report, 12 students without a final-report link, 4 evaluators with marks not submitted.
2. They choose the groups of people to remind and click **Send**. Each person gets **one**
   combined email.
3. The screen shows progress; every send is recorded in the audit log.

Nothing is ever sent automatically. A normal Gmail account sends about 500 emails a day, so a
send that would go over that is warned about and split into batches.

## Not chosen for now (kept on the list)

6.5 viva schedule · 7.2 ratings and comments · 7.4 result queries · 7.5 completion certificate ·
8.1 registering an internship from scratch · 8.4 feedback · 9.1 two-step login for admins ·
9.2 edit-conflict warning · 9.3 faster big lists · 9.4 audit-log retention.

## Things only Soham can do (any time)

- Make the GitHub repo private and ask GitHub Support to purge the old commit with the CSV.
- Add the two backup secrets so nightly backups run.
- Approve switching on the database rules.
- Create the second staff login and change the admin password.
- Around week 7: create the free Render service and Atlas project for the practice copy.
