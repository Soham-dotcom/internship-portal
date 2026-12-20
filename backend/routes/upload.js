const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const xlsx = require('xlsx');
const { isValidObjectId, withTransaction } = require('../db/connection');
const {
  castStudentRecord,
  findActiveMarksByUids,
  bulkUpdateSingleMarkByUids,
  bulkUpsertWeeklyReportSheet,
  loadStudentsForImportPlan,
  applyStudentImportPlanTx,
  getLatestImportBatch,
  undoLatestImportBatchTx,
} = require('../db/repositories/internshipsRepo');
const {
  listExaminers,
  findExaminerById,
  bulkUpsertExaminers,
  deleteAllExaminersOfKind,
  listGroupsAssignedToExaminer,
  listAssignedExaminerGroupPairs,
  deleteExaminerById,
} = require('../db/repositories/groupsRepo');
const { normalizeCompanyName } = require('../utils/companyNormalization');
const { requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const { ensureMarksWritable } = require('../middleware/locks');
const { MARKS_IMPORTS, UID_COLUMNS, planMarksImport } = require('../utils/marksImport');
const { planStudentImport } = require('../utils/studentImport');
const { redact } = require('../utils/redact');

const ALLOWED_EXTENSIONS = ['.xlsx', '.xls', '.csv'];
const ALLOWED_MIME_TYPES = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
  'application/octet-stream',
];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      return cb(new Error(`Unsupported file type "${ext || 'unknown'}". Upload an .xlsx, .xls or .csv file.`));
    }
    if (file.mimetype && !ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Unsupported file format. Upload an .xlsx, .xls or .csv file.'));
    }
    return cb(null, true);
  },
});

const handleUpload = (field) => (req, res, next) => {
  upload.single(field)(req, res, (err) => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'File is too large. The maximum upload size is 5MB.'
      : err.message || 'File upload failed.';
    return res.status(400).json({ success: false, message });
  });
};

const normalizeKey = (value) => String(value || '').trim().toLowerCase();

const getRowMap = (row) => {
  const mapped = {};
  Object.entries(row || {}).forEach(([key, value]) => {
    mapped[normalizeKey(key)] = value;
  });
  return mapped;
};

const parseExcelBuffer = (buffer) => {
  const workbook = xlsx.read(buffer, { type: 'buffer' });
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  return xlsx.utils.sheet_to_json(sheet, { defval: '' });
};

const getHeaderSet = (rows) => new Set(Object.keys(rows?.[0] || {}).map(normalizeKey));

const getMissingColumns = (headers, required) => {
  const missing = [];
  required.forEach((key) => {
    if (!headers.has(normalizeKey(key))) missing.push(key);
  });
  return missing;
};

const parseIntSafe = (value) => {
  const cleaned = String(value ?? '').trim();
  if (cleaned === '') return null;
  const parsed = Number.parseInt(cleaned, 10);
  return Number.isNaN(parsed) ? null : parsed;
};

const hasAnyColumn = (headers, options) => options.some((key) => headers.has(normalizeKey(key)));

// POST upload Excel file (parse only)
router.post('/excel', handleUpload('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }

    const workbook = xlsx.read(req.file.buffer, { type: 'buffer' });
    const sheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[sheetName];
    const data = xlsx.utils.sheet_to_json(sheet);

    const internships = data.map((row) => {
      const companyName = row['8th Sem Internship Offer'] || row['Company Name'] || row['companyName'] || row['Placement Offer'] || '';
      return {
        email: row['Institute Email ID'] || row['Personal Email ID'] || row['Email'] || row['email'] || '',
        name: row['Name'] || row['name'] || '',
        uid: row['UID'] || row['uid'] || '',
        branch: row['Branch'] || row['branch'] || '',
        internshipType: row['Internship Type'] || row['internshipType'] || '8th Sem',
        companyName,
        standardized_company_name: normalizeCompanyName(companyName),
        externalMentorName: row['External Mentor Name'] || row['externalMentorName'] || '',
        startDate: row['Start Date'] || row['startDate'] || new Date(),
        endDate: row['End Date'] || row['endDate'] || new Date(),
        documentLink: row['8th Sem Internship Offer Letter'] || row['Document Link'] || row['documentLink'] || '',
        companyLocation: row['Company Location'] || row['companyLocation'] || '',
        internshipTitle: row['Role'] || row['Internship Title'] || row['internshipTitle'] || row['Profile'] || row['profile'] || '',
        profile: row['Profile'] || row['profile'] || row['Tech/Non-Tech'] || row['Tech Non Tech'] || row['Role Type'] || row['role type'] || '',
        stipend: row['8th Sem Internship Stipend'] || row['Stipend'] || row['stipend'] || '',
        gender: row['Gender'] || row['gender'] || '',
        phone: row['Mobile No.'] || row['Phone'] || row['phone'] || '',
        ctc: row['CTC (LPA)'] || row['CTC'] || row['ctc'] || '',
        placementOffer: row['Placement Offer'] || row['placementOffer'] || '',
        remarks: row['Remarks'] || row['remarks'] || '',
        submittedAt: row['Submitted At'] || new Date(),
      };
    });

    return res.json({
      success: true,
      message: 'File parsed successfully',
      data: internships,
      count: internships.length,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POST evaluation: five single-field marks imports (set-based UNNEST update)
Object.entries(MARKS_IMPORTS).forEach(([type, config]) => {
  router.post(
    `/evaluation/${type}`,
    handleUpload('file'),
    audit(`marks-import.${type}`, (req, res) => res.locals.auditDetails || {}),
    async (req, res, next) => {
      try {
        if (!req.file) {
          return res.status(400).json({ success: false, message: 'No file uploaded' });
        }
        if (!(await ensureMarksWritable(req, res, [config.field]))) return undefined;

        const rows = parseExcelBuffer(req.file.buffer);
        if (rows.length === 0) {
          return res.status(400).json({ success: false, message: 'Excel file is empty' });
        }

        const headers = getHeaderSet(rows);
        if (!hasAnyColumn(headers, UID_COLUMNS) || !hasAnyColumn(headers, config.columns)) {
          return res.status(400).json({
            success: false,
            message: `The sheet needs a UID column and one of these columns: ${config.columns.join(', ')}`,
          });
        }

        const plan = planMarksImport(rows, config);
        if (plan.invalid.length > 0) {
          return res.status(400).json({
            success: false,
            message: `Nothing was imported: ${plan.invalid.length} row(s) have invalid values. Fix them and upload the file again.`,
            errors: plan.invalid.slice(0, 50),
            invalidCount: plan.invalid.length,
          });
        }

        const uids = plan.updates.map((u) => u.uid);
        const existing = await findActiveMarksByUids(req.year, uids, config.field);
        const current = new Map(existing.map((doc) => [doc.uid, doc.val]));

        const notFound = uids.filter((uid) => !current.has(uid));
        const changes = plan.updates
          .filter((u) => current.has(u.uid) && current.get(u.uid) !== u.value)
          .map((u) => ({ uid: u.uid, from: current.get(u.uid) ?? null, to: u.value }));

        if (changes.length > 0) {
          await bulkUpdateSingleMarkByUids(req.year, config.field, changes);
        }

        res.locals.auditDetails = {
          field: config.field,
          rows: rows.length,
          changed: changes.length,
          notFound: notFound.length,
          changes,
        };

        const unchanged = plan.updates.length - notFound.length - changes.length;
        const skipped = notFound.length + plan.blank.length + plan.missingUid.length;
        const notes = [
          ...notFound.map((uid) => `UID ${uid}: Not found in this year`),
          ...plan.missingUid.map((row) => `Row ${row}: Missing UID`),
          ...plan.blank.map((uid) => `UID ${uid}: No value in the sheet, left unchanged`),
        ];

        return res.json({
          success: true,
          message: `Processed ${rows.length} rows. ${changes.length} changed, ${unchanged} already up to date, ${skipped} skipped`,
          total: rows.length,
          updated: changes.length + unchanged,
          changed: changes.length,
          unchanged,
          skipped,
          errors: notes.length > 0 ? notes.slice(0, 10) : undefined,
        });
      } catch (error) {
        return next(error);
      }
    },
  );
});

// POST evaluation: weekly reports (set-based single-transaction UNNEST merge)
router.post('/evaluation/weekly-reports', handleUpload('file'), audit('marks-import.weekly-reports', (req, res) => ({
  updated: res.locals.weeklyUpdated,
})), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }
    if (!(await ensureMarksWritable(req, res, ['weekly_reports_completed']))) return undefined;

    const weeks = parseIntSafe(req.body.weeks) || 8;
    const rows = parseExcelBuffer(req.file.buffer);
    if (rows.length === 0) {
      return res.status(400).json({ success: false, message: 'Excel file is empty' });
    }

    const headers = getHeaderSet(rows);
    const missing = getMissingColumns(headers, ['uid']);
    if (missing.length > 0) {
      return res.status(400).json({
        success: false,
        message: `Missing required columns: ${missing.join(', ')}`,
      });
    }
    const hasAnyWeek = Array.from({ length: weeks }, (_, i) => `week${i + 1}`)
      .some((key) => headers.has(normalizeKey(key)));
    if (!hasAnyWeek) {
      return res.status(400).json({
        success: false,
        message: `Missing required week columns (week1..week${weeks})`,
      });
    }

    let skipped = 0;
    const errors = [];
    const candidates = [];

    for (let i = 0; i < rows.length; i += 1) {
      const row = getRowMap(rows[i]);
      const rawUid = row.uid || row['roll no'] || row.rollno || row['student uid'] || '';
      const uid = String(rawUid).trim();
      if (!uid) {
        skipped += 1;
        errors.push(`Row ${i + 1}: Missing UID`);
        continue;
      }

      const weekValues = {};
      for (let w = 1; w <= weeks; w += 1) {
        const key = `week${w}`;
        const value = row[key] ?? row[`week ${w}`] ?? row[`week_${w}`] ?? '';
        const text = String(value || '').trim();
        if (text) weekValues[w] = text;
      }

      if (Object.keys(weekValues).length === 0) {
        skipped += 1;
        errors.push(`UID ${uid}: No week data found`);
        continue;
      }
      candidates.push({ uid, weekValues });
    }

    const { updated, notFoundUids } = await bulkUpsertWeeklyReportSheet(req.year, candidates);
    skipped += notFoundUids.length;
    for (const nf of notFoundUids) errors.push(`UID ${nf}: Not found`);

    res.locals.weeklyUpdated = updated;
    return res.json({
      success: true,
      message: `Processed ${rows.length} rows. ${updated} updated, ${skipped} skipped`,
      total: rows.length,
      updated,
      skipped,
      weeks,
      errors: errors.length > 0 ? errors.slice(0, 10) : undefined,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

const IMPORT_LIST_LIMIT = 200;
const summarizeRows = (rows) => rows.slice(0, IMPORT_LIST_LIMIT).map(({ row, uid, name, diffs }) => (
  diffs ? { row, uid, name, diffs } : { row, uid, name }
));

// POST import student records (preview -> apply in one transaction -> undoable)
router.post('/import', audit('internships.bulk-import', (req, res) => res.locals.auditDetails || {
  recordCount: Array.isArray(req.body?.internships) ? req.body.internships.length : 0,
}), async (req, res, next) => {
  const { internships, mode = 'add-only', dryRun = false, acceptErrors = false } = req.body || {};

  if (!Array.isArray(internships) || internships.length === 0) {
    return res.status(400).json({ success: false, message: 'No student records were sent.' });
  }
  if (!['add-only', 'update'].includes(mode)) {
    return res.status(400).json({ success: false, message: 'mode must be "add-only" or "update".' });
  }

  const records = internships.map((record) => {
    const { standardized_company_name: ignored, ...rest } = record || {};
    return rest.companyName ? { ...rest, standardized_company_name: normalizeCompanyName(rest.companyName) } : rest;
  });
  const uids = [...new Set(records.map((r) => String(r.uid ?? '').trim()).filter(Boolean))];

  const buildPlan = async (client) => {
    const { active, binnedUids } = await loadStudentsForImportPlan(req.year, uids, client);
    return planStudentImport(records, {
      existing: new Map(active.map((doc) => [doc.uid, doc])),
      binned: new Set(binnedUids),
      cast: castStudentRecord,
      mode,
    });
  };

  const summary = (plan) => ({
    total: records.length,
    new: plan.toInsert.length,
    changed: plan.toUpdate.length + plan.changedButSkipped.length,
    willUpdate: plan.toUpdate.length,
    unchanged: plan.unchanged.length,
    inRecycleBin: plan.inRecycleBin.length,
    errors: plan.errors.length,
  });

  try {
    if (dryRun) {
      const plan = await buildPlan(null);
      return res.json({
        success: true,
        dryRun: true,
        mode,
        summary: summary(plan),
        newStudents: summarizeRows(plan.toInsert),
        changedStudents: summarizeRows([...plan.toUpdate, ...plan.changedButSkipped]),
        inRecycleBin: summarizeRows(plan.inRecycleBin),
        errors: plan.errors.slice(0, IMPORT_LIST_LIMIT),
        ignoredFields: plan.ignoredFields,
      });
    }

    const outcome = await withTransaction(async (client) => {
      const plan = await buildPlan(client);
      if (plan.errors.length > 0 && !acceptErrors) {
        return { plan, refused: true };
      }
      const applied = await applyStudentImportPlanTx(req.year, {
        plan,
        mode,
        createdBy: req.user?.username || 'unknown',
      }, client);
      return { plan, ...applied };
    }, { year: req.year });

    if (outcome.refused) {
      return res.status(400).json({
        success: false,
        message: `${outcome.plan.errors.length} row(s) have errors. Nothing was imported. Fix the sheet, or confirm that these rows should be skipped.`,
        errors: outcome.plan.errors.slice(0, IMPORT_LIST_LIMIT),
      });
    }

    const { counts, batch, plan } = outcome;
    res.locals.auditDetails = { batchId: String(batch._id), mode, ...counts };

    return res.json({
      success: true,
      message: `Imported: ${counts.inserted} new, ${counts.updated} updated, ${counts.unchanged} unchanged, ${counts.skipped} skipped.`,
      batchId: batch._id,
      inserted: counts.inserted,
      updated: counts.updated,
      unchanged: counts.unchanged,
      skipped: counts.skipped,
      total: records.length,
      ignoredFields: plan.ignoredFields.length > 0 ? plan.ignoredFields : undefined,
      ignoredFieldsNote: plan.ignoredFields.length > 0
        ? 'These columns were ignored. Evaluation marks can only be set through the Evaluation Marks Import page.'
        : undefined,
    });
  } catch (error) {
    return next(error);
  }
});

// GET the most recent import
router.get('/import/latest', async (req, res, next) => {
  try {
    const batch = await getLatestImportBatch(req.year, { includeChanges: false });
    return res.json({ success: true, data: batch || null });
  } catch (error) {
    return next(error);
  }
});

// POST undo the most recent import
router.post('/import/:batchId/undo', audit('internships.bulk-import-undo', (req, res) => res.locals.auditDetails || {
  batchId: req.params.batchId,
}), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.batchId)) {
      return res.status(400).json({ success: false, message: 'Invalid import id' });
    }

    const outcome = await undoLatestImportBatchTx(req.year, req.params.batchId, req.user?.username || 'unknown');
    if (outcome.error) {
      return res.status(409).json({ success: false, message: outcome.error });
    }

    res.locals.auditDetails = {
      batchId: req.params.batchId,
      removed: outcome.removed,
      reverted: outcome.reverted,
      conflicts: outcome.conflicts.length,
    };
    return res.json({
      success: true,
      message: `Import undone: ${outcome.removed} added student(s) moved to the Recycle Bin, ${outcome.reverted} updated student(s) restored.`,
      conflicts: outcome.conflicts,
    });
  } catch (error) {
    return next(error);
  }
});

// GET download template Excel
router.get('/template', (req, res) => {
  try {
    const template = [{
      Email: 'firstname.lastname@example.com',
      Name: 'Sample Student',
      UID: '2026000001',
      Branch: 'EXTC',
      'Internship Type': 'Off-Campus',
      'Company Name': 'Example Technologies',
      'External Mentor Name': 'Sample Mentor',
      'Start Date': '2026-01-05',
      'End Date': '2026-06-30',
      'Document Link': 'https://example.com/offer-letter.pdf',
      'Company Location': 'Mumbai',
      'Internship Title': 'Software Development Intern',
      Remarks: '',
    }];

    const ws = xlsx.utils.json_to_sheet(template);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, 'Internships');
    const buffer = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

    res.setHeader('Content-Disposition', 'attachment; filename=internship_template.xlsx');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buffer);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

const importMentorBatchHandler = (kind, label) => async (req, res) => {
  try {
    const { mentors } = req.body || {};
    if (!mentors || !Array.isArray(mentors)) {
      return res.status(400).json({ success: false, message: 'Invalid data format' });
    }

    const valid = [];
    let failedCount = 0;
    const errors = [];
    for (const m of mentors) {
      if (!m?.name || !m?.email) {
        failedCount += 1;
        errors.push('Missing name or email - record skipped');
      } else {
        valid.push(m);
      }
    }

    const { inserted, updated } = await bulkUpsertExaminers(req.year, kind, valid);
    const totalProcessed = inserted + updated;

    return res.json({
      success: true,
      message: `Processed ${totalProcessed} of ${mentors.length} ${label}. ${inserted} new, ${updated} updated${failedCount > 0 ? `, ${failedCount} failed` : ''}`,
      inserted,
      updated,
      failed: failedCount,
      total: mentors.length,
      errors: errors.length > 0 ? errors.slice(0, 10) : undefined,
    });
  } catch (error) {
    console.error(`[${kind} mentor import] failed:`, redact(error.message));
    return res.status(500).json({ success: false, message: error.message });
  }
};

router.post('/mentors', audit('mentors.import-external', (req) => ({
  rows: Array.isArray(req.body?.mentors) ? req.body.mentors.length : 0,
})), importMentorBatchHandler('external', 'mentors'));

router.post('/internal-mentors', audit('mentors.import-internal', (req) => ({
  rows: Array.isArray(req.body?.mentors) ? req.body.mentors.length : 0,
})), importMentorBatchHandler('internal', 'internal mentors'));

router.get('/mentors', async (req, res) => {
  try {
    const mentors = await listExaminers(req.year, 'external');
    res.json({ success: true, data: mentors, count: mentors.length });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/internal-mentors', async (req, res) => {
  try {
    const mentors = await listExaminers(req.year, 'internal');
    res.json({ success: true, data: mentors, count: mentors.length });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

const sendExternalMentorTemplate = (req, res) => {
  try {
    const template = [
      { Name: 'Dr. John Doe (External)', Email: 'john.doe@example.com', Phone: '9876543210' },
      { Name: 'Prof. Jane Smith (External)', Email: 'jane.smith@example.com', Phone: '9876543211' },
      { Name: 'Dr. Ramesh Kumar (External)', Gmail: 'ramesh.kumar@gmail.com', Phone: '9876543212' },
    ];
    const ws = xlsx.utils.json_to_sheet(template);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, 'External Mentors');
    const buffer = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

    res.setHeader('Content-Disposition', 'attachment; filename=external_mentor_template.xlsx');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buffer);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

router.get('/mentor-template', sendExternalMentorTemplate);
router.get('/external-mentor-template', sendExternalMentorTemplate);

router.get('/internal-mentor-template', (req, res) => {
  try {
    const template = [
      { Name: 'Dr. Internal Mentor 1', Email: 'internal1@college.edu', Phone: '9876543201' },
      { Name: 'Prof. Internal Mentor 2', Email: 'internal2@college.edu', Phone: '9876543202' },
      { Name: 'Dr. Internal Mentor 3', Gmail: 'internal3@gmail.com', Phone: '9876543203' },
    ];
    const ws = xlsx.utils.json_to_sheet(template);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, 'Internal Mentors');
    const buffer = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

    res.setHeader('Content-Disposition', 'attachment; filename=internal_mentor_template.xlsx');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buffer);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.delete('/mentors/:id', audit('mentors.delete-external', (req, res) => res.locals.auditDetails || { mentorId: req.params.id }), async (req, res) => {
  try {
    const mentor = await findExaminerById(req.year, 'external', req.params.id);
    if (!mentor) {
      return res.status(404).json({ success: false, message: 'Mentor not found' });
    }
    const assignedGroups = await listGroupsAssignedToExaminer(req.year, 'external', req.params.id);
    if (assignedGroups.length > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete mentor. They are assigned to ${assignedGroups.length} group(s). Please unassign them first.`,
        assignedGroups: assignedGroups.map((g) => g.name),
      });
    }
    await deleteExaminerById(req.year, 'external', req.params.id);
    res.locals.auditDetails = { mentorId: req.params.id, name: mentor.name, email: mentor.email };
    return res.json({ success: true, message: `Mentor "${mentor.name}" deleted successfully` });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.delete('/mentors', requireRole('admin'), audit('mentors.delete-all-external'), async (req, res) => {
  try {
    const assigned = await listAssignedExaminerGroupPairs(req.year, 'external');
    if (assigned.length > 0) {
      const uniqueMentors = [...new Set(assigned.map((g) => g.mentor_name).filter(Boolean))];
      return res.status(400).json({
        success: false,
        message: `Cannot delete all mentors. ${assigned.length} group(s) still have assigned mentors. Please unassign all groups first.`,
        assignedMentorNames: uniqueMentors,
      });
    }
    const result = await deleteAllExaminersOfKind(req.year, 'external');
    return res.json({
      success: true,
      message: `Successfully deleted ${result.deletedCount} mentor(s)`,
      deletedCount: result.deletedCount,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.delete('/internal-mentors/:id', audit('mentors.delete-internal', (req, res) => res.locals.auditDetails || { mentorId: req.params.id }), async (req, res) => {
  try {
    const mentor = await findExaminerById(req.year, 'internal', req.params.id);
    if (!mentor) {
      return res.status(404).json({ success: false, message: 'Internal mentor not found' });
    }
    const assignedGroups = await listGroupsAssignedToExaminer(req.year, 'internal', req.params.id);
    if (assignedGroups.length > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete internal mentor. They are assigned to ${assignedGroups.length} group(s). Please unassign them first.`,
        assignedGroups: assignedGroups.map((g) => g.name),
      });
    }
    await deleteExaminerById(req.year, 'internal', req.params.id);
    res.locals.auditDetails = { mentorId: req.params.id, name: mentor.name, email: mentor.email };
    return res.json({ success: true, message: `Internal mentor "${mentor.name}" deleted successfully` });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.delete('/internal-mentors', requireRole('admin'), audit('mentors.delete-all-internal'), async (req, res) => {
  try {
    const assigned = await listAssignedExaminerGroupPairs(req.year, 'internal');
    if (assigned.length > 0) {
      const uniqueMentors = [...new Set(assigned.map((g) => g.mentor_name).filter(Boolean))];
      return res.status(400).json({
        success: false,
        message: `Cannot delete all internal mentors. ${assigned.length} group(s) still have assigned internal mentors. Please unassign all groups first.`,
        assignedMentorNames: uniqueMentors,
      });
    }
    const result = await deleteAllExaminersOfKind(req.year, 'internal');
    return res.json({
      success: true,
      message: `Successfully deleted ${result.deletedCount} internal mentor(s)`,
      deletedCount: result.deletedCount,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
