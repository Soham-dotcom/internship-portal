/**
 * Pure-Node MongoDB Backup / Snapshot Importer into PostgreSQL (`portal.*`).
 *
 * Uses `pg` directly (zero `psql` CLI dependency) and handles all legacy edge cases:
 *  1. Auto-creates `portal.academic_years` from both `spit-internships-<year>` DBs
 *     and any years referenced in `users.allowedYears`.
 *  2. Safely ignores JSON `null` scalars and non-`weekN` keys in `weekly_report_data`,
 *     `weekly_report_links`, and `documents`.
 *  3. Filters & reports dangling group member/examiner references and deduplicates
 *     any student appearing in more than one group.
 *  4. Converts both Canonical EJSON (`$numberLong`, `$oid`, `$date`) and Relaxed ISO dates.
 *  5. Maps unsubmitted Mongo `external_marks === 0` (and unsubmitted 0 marks on untouched
 *     records) to `NULL` so historical scores remain 100% identical while enabling real 0 scores.
 *  6. Archives any unmodeled legacy collections into `portal.legacy_unmodeled_documents`.
 */
const { generateObjectId, normalizeObjectId, withTransaction, clearAllCaches } = require('../connection');
const { DEFAULT_SETTINGS } = require('../../utils/evaluationSettings');

const VALID_BRANCHES = new Set(['COMPS', 'EXTC', 'CSE', 'MCA', 'AIML', 'IT', 'MECH', 'ETRX', 'CSE - AIML', 'CSE - DS', '']);
const VALID_GENDERS = new Set(['Male', 'Female', 'Other', '']);
const VALID_TYPES = new Set(['Off-Campus', 'On-Campus', 'College-Arranged', 'Self-Arranged', '8th Sem', '']);
const VALID_PROFILES = new Set(['Tech', 'Non Tech', 'tech', 'non tech', '']);
const VALID_DOC_KINDS = new Set(['offerLetter', 'joiningLetter', 'completionCertificate', 'finalReport']);
const VALID_ROLES = new Set(['admin', 'staff', 'student', 'internal_examiner', 'external_evaluator']);

/** Recursively unwraps Canonical or Relaxed EJSON scalar wrappers into plain JS values. */
const unwrapEjson = (val) => {
  if (val === null || val === undefined) return val;
  if (val instanceof Date) return val.toISOString();
  if (Array.isArray(val)) return val.map(unwrapEjson);
  if (typeof val !== 'object') return val;

  if ('$oid' in val) return String(val.$oid).toLowerCase();
  if ('$date' in val) {
    const raw = val.$date;
    if (raw && typeof raw === 'object' && '$numberLong' in raw) {
      const ms = Number(raw.$numberLong);
      return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    }
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if ('$numberInt' in val) return Number(val.$numberInt);
  if ('$numberLong' in val) {
    const str = String(val.$numberLong);
    const num = Number(str);
    return Number.isSafeInteger(num) ? num : str;
  }
  if ('$numberDouble' in val) return Number(val.$numberDouble);
  if ('$numberDecimal' in val) return Number(val.$numberDecimal);

  const out = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = unwrapEjson(v);
  }
  return out;
};

const toDateOrNull = (val) => {
  if (!val) return null;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const toId = (raw) => normalizeObjectId(String(raw || '')) || generateObjectId();

const extractAuditTargetUids = (details) => {
  if (!details || typeof details !== 'object') return [];
  const uids = new Set();
  if (typeof details.uid === 'string' && details.uid.trim()) uids.add(details.uid.trim());
  if (Array.isArray(details.changes)) {
    for (const c of details.changes) {
      if (c && typeof c.uid === 'string' && c.uid.trim()) uids.add(c.uid.trim());
    }
  }
  return [...uids];
};

const validateManifest = (backup) => {
  const counts = backup?.meta?.counts;
  if (!counts || !backup?.databases || !Object.keys(backup.databases).length) {
    throw new Error('Backup has no database manifest.');
  }
  const seen = new Set();
  for (const [dbName, cols] of Object.entries(backup.databases)) {
    for (const [colName, colData] of Object.entries(cols || {})) {
      const key = `${dbName}.${colName}`;
      if (!Array.isArray(colData?.documents) || !Array.isArray(colData?.indexes)
          || colData.documents.length !== counts[key] || seen.has(key)) {
        throw new Error(`Collection count or index manifest is inconsistent for "${key}".`);
      }
      seen.add(key);
      for (const doc of colData.documents) {
        if (!doc || !Object.prototype.hasOwnProperty.call(doc, '_id')) {
          throw new Error(`Source document in "${key}" is missing its _id.`);
        }
      }
    }
  }
  if (Object.keys(counts).length !== seen.size) {
    throw new Error('Backup manifest contains missing collections.');
  }
};

/**
 * Loads a parsed MongoDB backup payload (`readBackupPayload` output) into an empty
 * `portal.*` PostgreSQL schema inside a single ACID transaction.
 */
const importMongoSnapshot = async (backup, {
  sharedDb = process.env.SHARED_DB_NAME || 'spit-common',
  yearPrefix = process.env.YEAR_DB_PREFIX || 'spit-internships-',
} = {}) => {
  validateManifest(backup);

  const warnings = [];
  const summary = {
    years: 0,
    users: 0,
    senderEmails: 0,
    auditLogs: 0,
    internships: 0,
    weeklyReports: 0,
    documents: 0,
    examiners: 0,
    groups: 0,
    groupMembers: 0,
    changeRequests: 0,
    importBatches: 0,
    notices: 0,
    reminderBatches: 0,
    unmodeledDocuments: 0,
  };

  await withTransaction(async (client) => {
    const checkEmpty = await client.query(`
      SELECT
        (SELECT count(*) FROM portal.academic_years)::int +
        (SELECT count(*) FROM portal.users)::int +
        (SELECT count(*) FROM portal.audit_logs)::int +
        (SELECT count(*) FROM portal.sender_emails)::int AS existing
    `);
    if (checkEmpty.rows[0].existing > 0) {
      throw new Error('Target PostgreSQL schema is not empty. Refusing to overwrite existing records.');
    }

    const dbEntries = Object.entries(backup.databases);
    if (!backup.databases[sharedDb]) {
      throw new Error(`Shared database "${sharedDb}" not found in backup.`);
    }

    const years = new Set();
    const yearDbs = [];
    for (const [dbName, collections] of dbEntries) {
      if (dbName === sharedDb) continue;
      if (!dbName.startsWith(yearPrefix) || dbName.length <= yearPrefix.length) {
        throw new Error(`Unexpected database namespace "${dbName}" (expected prefix "${yearPrefix}").`);
      }
      const year = dbName.slice(yearPrefix.length);
      years.add(year);
      yearDbs.push([year, collections, dbName]);
    }

    const sharedCols = backup.databases[sharedDb] || {};
    const rawUsers = (sharedCols.users?.documents || []).map(unwrapEjson);
    for (const u of rawUsers) {
      if (Array.isArray(u.allowedYears)) {
        for (const y of u.allowedYears) {
          if (y !== null && y !== undefined && String(y).trim()) {
            years.add(String(y).trim());
          }
        }
      }
    }

    for (const year of [...years].sort()) {
      await client.query('INSERT INTO portal.academic_years (year) VALUES ($1) ON CONFLICT DO NOTHING', [year]);
      summary.years += 1;
    }

    // 1. Shared collections
    for (const [colName, colData] of Object.entries(sharedCols)) {
      const docs = (colData.documents || []).map(unwrapEjson);
      if (colName === 'users') {
        for (const u of docs) {
          const id = toId(u._id);
          const username = typeof u.username === 'string' && u.username.trim() ? u.username.trim() : null;
          const allowed = Array.isArray(u.allowedYears) ? u.allowedYears.map(String).filter(Boolean) : [];
          const role = VALID_ROLES.has(u.role) ? u.role : 'staff';
          const status = u.status === 'disabled' ? 'disabled' : 'active';
          await client.query(
            `INSERT INTO portal.users (
              id, username, password_hash, legacy_password, role, status, all_years,
              name, email, link_uid, link_email, must_change_password,
              reset_token_hash, reset_expires_at, failed_login_attempts, lock_until,
              last_login_at, token_version, created_at, updated_at
            ) VALUES (
              $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20
            )`,
            [
              id,
              username,
              String(u.passwordHash || ''),
              u.password ? String(u.password) : null,
              role,
              status,
              allowed.length === 0,
              String(u.name || ''),
              String(u.email || ''),
              u.link?.uid ? String(u.link.uid) : null,
              u.link?.email ? String(u.link.email).toLowerCase().trim() : null,
              Boolean(u.mustChangePassword),
              u.passwordReset?.tokenHash ? String(u.passwordReset.tokenHash) : null,
              toDateOrNull(u.passwordReset?.expiresAt),
              Number(u.failedLoginAttempts) || 0,
              toDateOrNull(u.lockUntil),
              toDateOrNull(u.lastLoginAt),
              Number(u.tokenVersion) || 0,
              toDateOrNull(u.createdAt) || new Date().toISOString(),
              toDateOrNull(u.updatedAt) || new Date().toISOString(),
            ],
          );
          for (const y of [...new Set(allowed)]) {
            await client.query(
              'INSERT INTO portal.user_years (user_id, year) VALUES ($1, $2) ON CONFLICT DO NOTHING',
              [id, y],
            );
          }
          summary.users += 1;
        }
      } else if (colName === 'senderemails') {
        for (const s of docs) {
          await client.query(
            `INSERT INTO portal.sender_emails (id, email, password_encrypted, created_at, updated_at)
             VALUES ($1, $2, $3::jsonb, $4, $5)`,
            [
              toId(s._id),
              String(s.email || '').trim().toLowerCase(),
              JSON.stringify(s.passwordEncrypted || {}),
              toDateOrNull(s.createdAt) || new Date().toISOString(),
              toDateOrNull(s.updatedAt) || new Date().toISOString(),
            ],
          );
          summary.senderEmails += 1;
        }
      } else if (colName === 'auditlogs') {
        for (const a of docs) {
          const details = a.details && typeof a.details === 'object' ? a.details : {};
          const targetUids = extractAuditTargetUids(details);
          const targetInternshipId = typeof details.internshipId === 'string' ? details.internshipId : null;
          await client.query(
            `INSERT INTO portal.audit_logs (
              id, actor_id, actor_username, actor_role, action, method, path, year,
              status_code, success, details, target_uids, target_internship_id, ip, user_agent, created_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16)`,
            [
              toId(a._id),
              a.actorId ? String(a.actorId) : null,
              String(a.actorUsername || 'unknown'),
              String(a.actorRole || 'unknown'),
              String(a.action || 'unknown'),
              String(a.method || ''),
              String(a.path || ''),
              String(a.year || ''),
              Number(a.statusCode) || 0,
              Boolean(a.success),
              JSON.stringify(details),
              targetUids,
              targetInternshipId,
              String(a.ip || ''),
              String(a.userAgent || ''),
              toDateOrNull(a.createdAt) || new Date().toISOString(),
            ],
          );
          summary.auditLogs += 1;
        }
      } else {
        for (const rawDoc of colData.documents || []) {
          await client.query(
            `INSERT INTO portal.legacy_unmodeled_documents (database_name, collection_name, doc_id, payload)
             VALUES ($1, $2, $3, $4::jsonb)`,
            [sharedDb, colName, String(unwrapEjson(rawDoc._id)), JSON.stringify(rawDoc)],
          );
          summary.unmodeledDocuments += 1;
        }
      }
    }

    // 2. Year-scoped collections
    const MODELED_YEAR_COLS = new Set([
      'internships', 'mentors', 'internalmentors', 'groups', 'changerequests',
      'importbatches', 'notices', 'reminderbatches', 'yearsettings', 'evaluationsettings', 'maildrafts',
    ]);

    for (const [year, cols, dbName] of yearDbs) {
      // Pre-scan groups to see which students have submitted marks components
      const rawGroups = (cols.groups?.documents || []).map(unwrapEjson);
      const submittedFieldsByStudent = new Map();
      for (const g of rawGroups) {
        const subs = Array.isArray(g.marksSubmissions) ? g.marksSubmissions.map((ms) => ms?.field).filter(Boolean) : [];
        if (subs.length && Array.isArray(g.students)) {
          for (const sid of g.students) {
            const normSid = normalizeObjectId(String(sid || ''));
            if (!normSid) continue;
            if (!submittedFieldsByStudent.has(normSid)) submittedFieldsByStudent.set(normSid, new Set());
            for (const f of subs) submittedFieldsByStudent.get(normSid).add(f);
          }
        }
      }

      // 2a. Internships + weekly_reports + internship_documents
      const knownStudentIds = new Set();
      for (const s of (cols.internships?.documents || []).map(unwrapEjson)) {
        const id = toId(s._id);
        knownStudentIds.add(id);
        const branch = VALID_BRANCHES.has(s.branch) ? s.branch : '';
        const gender = VALID_GENDERS.has(s.gender) ? s.gender : '';
        const internshipType = VALID_TYPES.has(s.internshipType) ? s.internshipType : '';
        const profile = VALID_PROFILES.has(s.profile) ? s.profile : '';

        const submittedSet = submittedFieldsByStudent.get(id) || new Set();
        // Historical Mongo compatibility: external_marks === 0 meant "not entered" unless explicitly submitted.
        const rawExternal = s.external_marks;
        const externalMarks = (rawExternal === null || rawExternal === undefined || (Number(rawExternal) === 0 && !submittedSet.has('external_marks')))
          ? null
          : Number(rawExternal);

        const toMarkOrNull = (val) => (val === null || val === undefined || val === '' ? null : Number(val));

        const extra = {};
        if (s.performanceMetrics) extra.performanceMetrics = s.performanceMetrics;
        if (Array.isArray(s.attendance) && s.attendance.length) extra.attendance = s.attendance;

        // Collect weekly reports safely (guarding JSON nulls and non-weekN keys)
        const weekMap = new Map();
        if (s.weekly_report_data && typeof s.weekly_report_data === 'object' && !Array.isArray(s.weekly_report_data)) {
          for (const [k, v] of Object.entries(s.weekly_report_data)) {
            const m = /^week(\d+)$/.exec(k);
            if (!m) continue;
            const wk = Number.parseInt(m[1], 10);
            if (wk > 0) {
              const cur = weekMap.get(wk) || { summary: '', link: '' };
              cur.summary = v === null || v === undefined ? '' : (typeof v === 'string' ? v : JSON.stringify(v));
              weekMap.set(wk, cur);
            }
          }
        }
        if (s.weekly_report_links && typeof s.weekly_report_links === 'object' && !Array.isArray(s.weekly_report_links)) {
          for (const [k, v] of Object.entries(s.weekly_report_links)) {
            const m = /^week(\d+)$/.exec(k);
            if (!m) continue;
            const wk = Number.parseInt(m[1], 10);
            if (wk > 0) {
              const cur = weekMap.get(wk) || { summary: '', link: '' };
              cur.link = v === null || v === undefined ? '' : String(v);
              weekMap.set(wk, cur);
            }
          }
        }

        await client.query(
          `INSERT INTO portal.internships (
            year, id, uid, name, email, branch, phone, gender, internship_type,
            company_name, standardized_company_name, external_mentor_name, profile,
            start_date, end_date, document_link, company_location, internship_title,
            duration, remarks, stipend, ctc, placement_offer,
            meeting_attended, weekly_reports_completed, final_report_submitted,
            external_marks, viva_marks, external_viva_marks, internal_viva_marks,
            extra, submitted_at, deleted_at, deleted_by, created_at, updated_at
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
            $19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31::jsonb,$32,$33,$34,$35,$36
          )`,
          [
            year,
            id,
            String(s.uid),
            String(s.name || ''),
            String(s.email || ''),
            branch,
            String(s.phone || ''),
            gender,
            internshipType,
            String(s.companyName || ''),
            String(s.standardized_company_name || ''),
            String(s.externalMentorName || ''),
            profile,
            toDateOrNull(s.startDate),
            toDateOrNull(s.endDate),
            String(s.documentLink || ''),
            String(s.companyLocation || ''),
            String(s.internshipTitle || ''),
            Number(s.duration) || 0,
            String(s.remarks || ''),
            String(s.stipend ?? ''),
            String(s.ctc ?? ''),
            String(s.placementOffer || ''),
            toMarkOrNull(s.meeting_attended),
            Number(s.weekly_reports_completed) || 0,
            toMarkOrNull(s.final_report_submitted),
            externalMarks,
            toMarkOrNull(s.viva_marks),
            toMarkOrNull(s.external_viva_marks),
            toMarkOrNull(s.internal_viva_marks),
            JSON.stringify(extra),
            toDateOrNull(s.submittedAt) || new Date().toISOString(),
            toDateOrNull(s.deletedAt),
            s.deletedBy ? String(s.deletedBy) : null,
            toDateOrNull(s.createdAt) || new Date().toISOString(),
            toDateOrNull(s.updatedAt) || new Date().toISOString(),
          ],
        );
        summary.internships += 1;

        for (const [wk, data] of weekMap.entries()) {
          await client.query(
            `INSERT INTO portal.weekly_reports (year, student_id, week, summary, link)
             VALUES ($1, $2, $3, $4, $5)`,
            [year, id, wk, data.summary, data.link],
          );
          summary.weeklyReports += 1;
        }

        if (s.documents && typeof s.documents === 'object' && !Array.isArray(s.documents)) {
          for (const [docKey, docVal] of Object.entries(s.documents)) {
            if (!VALID_DOC_KINDS.has(docKey) || !docVal || typeof docVal !== 'object') continue;
            const status = ['submitted', 'verified', 'rejected'].includes(docVal.status) ? docVal.status : 'submitted';
            await client.query(
              `INSERT INTO portal.internship_documents (
                year, student_id, kind, link, status, submitted_at, note, reviewed_by, reviewed_at
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
              [
                year,
                id,
                docKey,
                String(docVal.link || ''),
                status,
                toDateOrNull(docVal.submittedAt),
                String(docVal.note || ''),
                docVal.reviewedBy ? String(docVal.reviewedBy) : null,
                toDateOrNull(docVal.reviewedAt),
              ],
            );
            summary.documents += 1;
          }
        }
      }

      // 2b. Examiners (external & internal)
      const knownExaminers = { external: new Set(), internal: new Set() };
      for (const [colKey, kind] of [['mentors', 'external'], ['internalmentors', 'internal']]) {
        for (const m of (cols[colKey]?.documents || []).map(unwrapEjson)) {
          const id = toId(m._id);
          knownExaminers[kind].add(id);
          await client.query(
            `INSERT INTO portal.examiners (
              year, kind, id, name, email, phone, manual_assigned, created_at, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              year,
              kind,
              id,
              String(m.name || ''),
              String(m.email || '').trim(),
              m.phone !== undefined && m.phone !== null ? String(m.phone) : null,
              Boolean(m.isAssigned),
              toDateOrNull(m.createdAt) || new Date().toISOString(),
              toDateOrNull(m.updatedAt) || new Date().toISOString(),
            ],
          );
          summary.examiners += 1;
        }
      }

      // 2c. Evaluation groups + members + examiners + marks_submissions
      const assignedStudents = new Set();
      for (const g of rawGroups) {
        const gid = toId(g._id);
        await client.query(
          `INSERT INTO portal.evaluation_groups (
            year, id, name, mail_sent, mail_sent_at, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            year,
            gid,
            String(g.name),
            Boolean(g.mailSent),
            toDateOrNull(g.mailSentAt),
            toDateOrNull(g.createdAt) || new Date().toISOString(),
            toDateOrNull(g.updatedAt) || new Date().toISOString(),
          ],
        );
        summary.groups += 1;

        for (const [kind, rawExId] of [['external', g.externalMentor], ['internal', g.internalMentor]]) {
          if (!rawExId) continue;
          const exId = normalizeObjectId(String(rawExId));
          if (!exId || !knownExaminers[kind].has(exId)) {
            warnings.push(`Year ${year} group "${g.name}": skipped dangling ${kind} examiner "${rawExId}"`);
            continue;
          }
          await client.query(
            `INSERT INTO portal.group_examiners (year, group_id, kind, examiner_id)
             VALUES ($1, $2, $3, $4)`,
            [year, gid, kind, exId],
          );
        }

        let pos = 0;
        for (const rawSid of Array.isArray(g.students) ? g.students : []) {
          const sid = normalizeObjectId(String(rawSid || ''));
          if (!sid || !knownStudentIds.has(sid)) {
            warnings.push(`Year ${year} group "${g.name}": skipped missing student "${rawSid}"`);
            continue;
          }
          if (assignedStudents.has(sid)) {
            warnings.push(`Year ${year} group "${g.name}": skipped duplicate group membership for student "${sid}"`);
            continue;
          }
          assignedStudents.add(sid);
          await client.query(
            `INSERT INTO portal.group_members (year, group_id, student_id, position)
             VALUES ($1, $2, $3, $4)`,
            [year, gid, sid, pos],
          );
          pos += 1;
          summary.groupMembers += 1;
        }

        for (const sub of Array.isArray(g.marksSubmissions) ? g.marksSubmissions : []) {
          if (!sub || !sub.field) continue;
          await client.query(
            `INSERT INTO portal.marks_submissions (year, group_id, field, submitted_by, submitted_at)
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
            [
              year,
              gid,
              String(sub.field),
              String(sub.submittedBy || 'unknown'),
              toDateOrNull(sub.submittedAt) || new Date().toISOString(),
            ],
          );
        }
      }

      // 2d. Change requests
      for (const cr of (cols.changerequests?.documents || []).map(unwrapEjson)) {
        await client.query(
          `INSERT INTO portal.change_requests (
            year, id, student_id, uid, student_name, fields, status, submitted_by,
            submitted_at, decided_by, decided_at, note, applied, conflicts, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            year,
            toId(cr._id),
            toId(cr.studentId),
            String(cr.uid || ''),
            String(cr.studentName || ''),
            JSON.stringify(cr.fields || {}),
            ['pending', 'approved', 'rejected'].includes(cr.status) ? cr.status : 'pending',
            String(cr.submittedBy || ''),
            toDateOrNull(cr.submittedAt) || new Date().toISOString(),
            cr.decidedBy ? String(cr.decidedBy) : null,
            toDateOrNull(cr.decidedAt),
            String(cr.note || ''),
            Array.isArray(cr.applied) ? cr.applied.map(String) : [],
            Array.isArray(cr.conflicts) ? cr.conflicts.map(String) : [],
            toDateOrNull(cr.createdAt) || new Date().toISOString(),
            toDateOrNull(cr.updatedAt) || new Date().toISOString(),
          ],
        );
        summary.changeRequests += 1;
      }

      // 2e. Import batches & changes
      for (const ib of (cols.importbatches?.documents || []).map(unwrapEjson)) {
        const bid = toId(ib._id);
        await client.query(
          `INSERT INTO portal.import_batches (
            year, id, created_by, mode, counts, undone_at, undone_by, created_at
          ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`,
          [
            year,
            bid,
            String(ib.createdBy || 'unknown'),
            ib.mode === 'update' ? 'update' : 'add-only',
            JSON.stringify(ib.counts || { inserted: 0, updated: 0, unchanged: 0, skipped: 0 }),
            toDateOrNull(ib.undoneAt),
            ib.undoneBy ? String(ib.undoneBy) : null,
            toDateOrNull(ib.createdAt) || new Date().toISOString(),
          ],
        );
        summary.importBatches += 1;

        const insertedIds = Array.isArray(ib.insertedIds) ? ib.insertedIds : [];
        for (let i = 0; i < insertedIds.length; i += 1) {
          await client.query(
            `INSERT INTO portal.import_changes (year, batch_id, position, student_id, uid, change_type, diffs)
             VALUES ($1, $2, $3, $4, '', 'insert', NULL)`,
            [year, bid, i, toId(insertedIds[i])],
          );
        }
        const updates = Array.isArray(ib.updates) ? ib.updates : [];
        for (let i = 0; i < updates.length; i += 1) {
          const u = updates[i];
          await client.query(
            `INSERT INTO portal.import_changes (year, batch_id, position, student_id, uid, change_type, diffs)
             VALUES ($1, $2, $3, $4, $5, 'update', $6::jsonb)`,
            [year, bid, i, toId(u.internshipId), String(u.uid || ''), JSON.stringify(u.diffs || [])],
          );
        }
      }

      // 2f. Notices & reminder batches
      for (const n of (cols.notices?.documents || []).map(unwrapEjson)) {
        await client.query(
          `INSERT INTO portal.notices (
            year, id, title, body, audience, branch, created_by, archived_at, archived_by, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            year,
            toId(n._id),
            String(n.title || ''),
            String(n.body || ''),
            ['all', 'students', 'evaluators'].includes(n.audience) ? n.audience : 'all',
            n.branch ? String(n.branch) : null,
            String(n.createdBy || 'unknown'),
            toDateOrNull(n.archivedAt),
            n.archivedBy ? String(n.archivedBy) : null,
            toDateOrNull(n.createdAt) || new Date().toISOString(),
            toDateOrNull(n.updatedAt) || new Date().toISOString(),
          ],
        );
        summary.notices += 1;
      }

      for (const rb of (cols.reminderbatches?.documents || []).map(unwrapEjson)) {
        await client.query(
          `INSERT INTO portal.reminder_batches (
            year, id, groups, created_by, total, sent, failed, failures,
            reminded_emails, status, finished_at, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13)`,
          [
            year,
            toId(rb._id),
            Array.isArray(rb.groups) ? rb.groups.map(String) : [],
            String(rb.createdBy || 'unknown'),
            Number(rb.total) || 0,
            Number(rb.sent) || 0,
            Number(rb.failed) || 0,
            JSON.stringify(Array.isArray(rb.failures) ? rb.failures : []),
            Array.isArray(rb.remindedEmails) ? rb.remindedEmails.map(String) : [],
            rb.status === 'done' ? 'done' : 'sending',
            toDateOrNull(rb.finishedAt),
            toDateOrNull(rb.createdAt) || new Date().toISOString(),
            toDateOrNull(rb.updatedAt) || new Date().toISOString(),
          ],
        );
        summary.reminderBatches += 1;
      }

      // 2g. Settings & Mail Drafts
      for (const ys of (cols.yearsettings?.documents || []).map(unwrapEjson)) {
        await client.query(
          `INSERT INTO portal.year_settings (
            year, id, locked, locked_at, locked_by, lock_reason,
            results_published_at, results_published_by, deadlines, open_weeks, marks_locks,
            created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::jsonb,$12,$13)
          ON CONFLICT (year) DO NOTHING`,
          [
            year,
            toId(ys._id),
            Boolean(ys.locked),
            toDateOrNull(ys.lockedAt),
            ys.lockedBy ? String(ys.lockedBy) : null,
            String(ys.lockReason || ''),
            toDateOrNull(ys.resultsPublishedAt),
            ys.resultsPublishedBy ? String(ys.resultsPublishedBy) : null,
            JSON.stringify(ys.deadlines || {}),
            Array.isArray(ys.openWeeks) ? ys.openWeeks.map(Number).filter(Number.isInteger) : [],
            JSON.stringify(Array.isArray(ys.marksLocks) ? ys.marksLocks : []),
            toDateOrNull(ys.createdAt) || new Date().toISOString(),
            toDateOrNull(ys.updatedAt) || new Date().toISOString(),
          ],
        );
      }

      for (const es of (cols.evaluationsettings?.documents || []).map(unwrapEjson)) {
        await client.query(
          `INSERT INTO portal.evaluation_settings (
            year, id, total_weeks, weights, created_at, updated_at
          ) VALUES ($1, $2, $3, $4::jsonb, $5, $6)
          ON CONFLICT (year) DO NOTHING`,
          [
            year,
            toId(es._id),
            Number(es.totalWeeks) || DEFAULT_SETTINGS.totalWeeks,
            JSON.stringify({ ...DEFAULT_SETTINGS.weights, ...(es.weights || {}) }),
            toDateOrNull(es.createdAt) || new Date().toISOString(),
            toDateOrNull(es.updatedAt) || new Date().toISOString(),
          ],
        );
      }

      for (const md of (cols.maildrafts?.documents || []).map(unwrapEjson)) {
        await client.query(
          `INSERT INTO portal.mail_drafts (
            year, key, id, subject, body, evaluation_link, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          ON CONFLICT (year, key) DO NOTHING`,
          [
            year,
            String(md.key || 'global'),
            toId(md._id),
            String(md.subject || 'Student Group Details'),
            String(md.body || ''),
            String(md.evaluationLink || ''),
            toDateOrNull(md.createdAt) || new Date().toISOString(),
            toDateOrNull(md.updatedAt) || new Date().toISOString(),
          ],
        );
      }

      // 2h. Archive any unmodeled legacy collections (zero data loss)
      for (const [colName, colData] of Object.entries(cols)) {
        if (MODELED_YEAR_COLS.has(colName)) continue;
        for (const rawDoc of colData.documents || []) {
          await client.query(
            `INSERT INTO portal.legacy_unmodeled_documents (database_name, collection_name, doc_id, payload)
             VALUES ($1, $2, $3, $4::jsonb)`,
            [dbName, colName, String(unwrapEjson(rawDoc._id)), JSON.stringify(rawDoc)],
          );
          summary.unmodeledDocuments += 1;
        }
      }
    }
  });

  clearAllCaches();
  return { summary, warnings };
};

module.exports = {
  unwrapEjson,
  validateManifest,
  importMongoSnapshot,
};

