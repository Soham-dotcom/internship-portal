const express = require('express');
const router = express.Router();
const xlsx = require('xlsx');
const { randomUUID } = require('crypto');
const {
  generateObjectId,
  isValidObjectId,
  normalizeObjectId,
  query,
  ensureAcademicYear,
  withTransaction,
} = require('../db/connection');
const {
  listExaminers,
  findExaminerById,
  loadGroupsHydrated,
  reopenGroupMarksComponent,
} = require('../db/repositories/groupsRepo');
const { requireRole } = require('../middleware/auth');
const { audit, recordAudit } = require('../middleware/audit');
const { conflict } = require('../middleware/errorHandler');
const { redact } = require('../utils/redact');

const generateGroupId = () => randomUUID();

const shuffle = (input) => {
  const items = [...input];
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
};

const escapeLike = (str) => String(str).replace(/[%_\\]/g, '\\$&');

const planGroups = (students, { groupSize, numGroups, randomize, existingNumbers }) => {
  const totalStudents = students.length;
  let finalGroupSize = groupSize;
  let finalNumGroups = numGroups;

  if (numGroups && groupSize) {
    const requiredStudents = numGroups * groupSize;
    if (requiredStudents > totalStudents) {
      return {
        error: {
          status: 400,
          message: `Cannot create ${numGroups} groups with ${groupSize} students each. You only have ${totalStudents} unassigned students. Required: ${requiredStudents}.`,
          suggestion: `Try ${Math.floor(totalStudents / groupSize)} groups with ${groupSize} students, or reduce group size to ${Math.floor(totalStudents / numGroups)} students per group.`,
        },
      };
    }
  } else if (numGroups) {
    finalNumGroups = Math.min(numGroups, totalStudents);
    finalGroupSize = Math.ceil(totalStudents / finalNumGroups);
  } else {
    finalNumGroups = Math.ceil(totalStudents / groupSize);
  }

  const ordered = randomize ? shuffle(students) : students;
  const useExactSize = Boolean(numGroups && groupSize);

  const groupNumbers = [];
  for (let n = 1; groupNumbers.length < finalNumGroups; n += 1) {
    if (!existingNumbers.has(n)) groupNumbers.push(n);
  }

  const groups = [];
  let index = 0;
  for (let i = 0; i < finalNumGroups; i += 1) {
    const size = useExactSize
      ? finalGroupSize
      : Math.ceil((totalStudents - index) / (finalNumGroups - i));
    const members = ordered.slice(index, index + size);
    if (members.length > 0) {
      groups.push({
        groupId: generateGroupId(),
        groupNumber: groupNumbers[i],
        groupName: `Group ${groupNumbers[i]}`,
        students: members,
      });
      index += size;
    }
  }

  return { groups };
};

const findUnassignedStudents = async (year, filters = {}, client = null) => {
  const conditions = ['year = $1', 'assigned_group IS NULL'];
  const params = [String(year)];

  const branch = String(filters.branch || '').trim();
  if (branch) {
    params.push(escapeLike(branch));
    conditions.push(`branch ILIKE $${params.length} ESCAPE '\\'`);
  }
  const company = String(filters.company || '').trim();
  if (company) {
    params.push(`%${escapeLike(company)}%`);
    conditions.push(`company_name ILIKE $${params.length} ESCAPE '\\'`);
  }

  const { rows } = await query(
    `SELECT * FROM portal.active_internships
     WHERE ${conditions.join(' AND ')}
     ORDER BY uid ASC`,
    params,
    client,
  );
  return rows;
};

// POST generate student groups (preview, or save with assignToGroups: true)
router.post('/generate', (req, res, next) => {
  if (req.body?.assignToGroups) {
    recordAudit(req, res, 'groups.generate', () => ({ groupCount: res.locals.groupCount, studentCount: res.locals.studentCount }));
  }
  next();
}, async (req, res, next) => {
  const {
    filters = {},
    groupSize = 5,
    numGroups = null,
    randomize = true,
    assignToGroups = false,
  } = req.body || {};

  const run = async (client) => {
    const rows = await findUnassignedStudents(req.year, filters, client);
    if (rows.length === 0) {
      return { error: { status: 404, message: 'No unassigned students found matching the filters' } };
    }

    const students = rows.map((r) => ({
      _id: r.id,
      name: r.name,
      email: r.email,
      uid: r.uid,
      branch: r.branch,
      company: r.company_name,
      internshipTitle: r.internship_title || 'Intern',
      internshipType: r.internship_type,
      externalMentorName: r.external_mentor_name,
      startDate: r.start_date,
      endDate: r.end_date,
      documentLink: r.document_link,
      currentlyAssignedGroup: null,
    }));

    const existingNumbers = new Set();
    if (assignToGroups) {
      const { rows: grpRows } = await query(
        "SELECT name FROM portal.evaluation_groups WHERE year = $1 AND name ~ '^Group\\s+[0-9]+$'",
        [String(req.year)],
        client,
      );
      for (const g of grpRows) {
        const m = /^Group\s+(\d+)$/.exec(g.name);
        if (m) existingNumbers.add(Number(m[1]));
      }
    }

    const plan = planGroups(students, { groupSize, numGroups, randomize, existingNumbers });
    if (plan.error) return plan;

    if (assignToGroups) {
      await ensureAcademicYear(req.year, client);
      const y = String(req.year);
      const gIds = [];
      const gNames = [];
      const mGroupIds = [];
      const mStudentIds = [];
      const mPositions = [];

      for (const grp of plan.groups) {
        const gid = generateObjectId();
        gIds.push(gid);
        gNames.push(grp.groupName);
        grp.students.forEach((s, idx) => {
          mGroupIds.push(gid);
          mStudentIds.push(s._id);
          mPositions.push(idx);
        });
      }

      try {
        await client.query(
          `INSERT INTO portal.evaluation_groups (year, id, name)
           SELECT $1, u.id, u.name
           FROM UNNEST($2::text[], $3::text[]) AS u(id, name)`,
          [y, gIds, gNames],
        );
        await client.query(
          `INSERT INTO portal.group_members (year, group_id, student_id, position)
           SELECT $1, u.gid, u.sid, u.pos
           FROM UNNEST($2::text[], $3::text[], $4::int[]) AS u(gid, sid, pos)`,
          [y, mGroupIds, mStudentIds, mPositions],
        );
      } catch (err) {
        if (err?.code === '23505') {
          throw conflict('Some of these students were just assigned by someone else. Nothing was saved. Please try again.');
        }
        throw err;
      }
    }

    return { groups: plan.groups, totalStudents: students.length };
  };

  try {
    const outcome = assignToGroups
      ? await withTransaction(run, { year: req.year })
      : await run(null);

    if (outcome.error) {
      const { status, ...body } = outcome.error;
      return res.status(status).json({ success: false, ...body });
    }

    res.locals.groupCount = outcome.groups.length;
    res.locals.studentCount = outcome.totalStudents;

    return res.json({
      success: true,
      data: {
        groups: outcome.groups,
        totalStudents: outcome.totalStudents,
        totalGroups: outcome.groups.length,
        assigned: assignToGroups,
      },
    });
  } catch (error) {
    return next(error);
  }
});

// POST check if student is already in a group
router.post('/check-assignment', async (req, res) => {
  try {
    const uids = Array.isArray(req.body?.uids) ? req.body.uids.map(String) : [];
    if (!uids.length) {
      return res.json({ success: true, alreadyAssigned: [], count: 0 });
    }
    const { rows } = await query(
      `SELECT uid, name, assigned_group_name, assigned_group
       FROM portal.active_internships
       WHERE year = $1 AND uid = ANY($2::text[]) AND assigned_group IS NOT NULL`,
      [String(req.year), uids],
    );
    const alreadyAssigned = rows.map((s) => ({
      uid: s.uid,
      name: s.name,
      groupName: s.assigned_group_name,
      groupId: s.assigned_group,
    }));
    return res.json({ success: true, alreadyAssigned, count: alreadyAssigned.length });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POST unassign students from their groups (atomic transaction)
router.post('/unassign', audit('groups.unassign', (req) => ({
  uidCount: Array.isArray(req.body?.uids) ? req.body.uids.length : 0,
})), async (req, res, next) => {
  const { uids } = req.body || {};
  if (!Array.isArray(uids) || uids.length === 0) {
    return res.status(400).json({ success: false, message: 'Provide the UIDs to unassign' });
  }

  try {
    const y = String(req.year);
    const result = await withTransaction(async (tx) => {
      const removed = await tx.query(
        `DELETE FROM portal.group_members gm
         USING portal.internships i
         WHERE gm.year = $1 AND i.year = $1
           AND gm.student_id = i.id AND i.deleted_at IS NULL
           AND i.uid = ANY($2::text[])
         RETURNING gm.group_id, gm.student_id`,
        [y, uids.map(String)],
      );
      if (removed.rowCount === 0) {
        return { count: 0, groupsDeleted: 0, externalFreed: 0, internalFreed: 0 };
      }

      // Find groups now left with 0 members
      const { rows: emptyGroups } = await tx.query(
        `SELECT eg.id,
                ge_ext.examiner_id AS ext_id,
                ge_int.examiner_id AS int_id
         FROM portal.evaluation_groups eg
         LEFT JOIN portal.group_examiners ge_ext
           ON ge_ext.year = eg.year AND ge_ext.group_id = eg.id AND ge_ext.kind = 'external'
         LEFT JOIN portal.group_examiners ge_int
           ON ge_int.year = eg.year AND ge_int.group_id = eg.id AND ge_int.kind = 'internal'
         WHERE eg.year = $1
           AND NOT EXISTS (
             SELECT 1 FROM portal.group_members gm
             WHERE gm.year = eg.year AND gm.group_id = eg.id
           )`,
        [y],
      );

      let groupsDeleted = 0;
      let externalFreed = 0;
      let internalFreed = 0;

      if (emptyGroups.length > 0) {
        const emptyIds = emptyGroups.map((g) => g.id);
        const extCandidates = [...new Set(emptyGroups.map((g) => g.ext_id).filter(Boolean))];
        const intCandidates = [...new Set(emptyGroups.map((g) => g.int_id).filter(Boolean))];

        const delRes = await tx.query(
          'DELETE FROM portal.evaluation_groups WHERE year = $1 AND id = ANY($2::text[])',
          [y, emptyIds],
        );
        groupsDeleted = delRes.rowCount;

        if (extCandidates.length > 0) {
          const { rows: freedExt } = await tx.query(
            `UPDATE portal.examiners e
             SET manual_assigned = false, updated_at = now()
             WHERE e.year = $1 AND e.kind = 'external' AND e.id = ANY($2::text[])
               AND NOT EXISTS (
                 SELECT 1 FROM portal.group_examiners ge
                 WHERE ge.year = e.year AND ge.kind = 'external' AND ge.examiner_id = e.id
               )
             RETURNING e.id`,
            [y, extCandidates],
          );
          externalFreed = freedExt.length;
        }
        if (intCandidates.length > 0) {
          const { rows: freedInt } = await tx.query(
            `UPDATE portal.examiners e
             SET manual_assigned = false, updated_at = now()
             WHERE e.year = $1 AND e.kind = 'internal' AND e.id = ANY($2::text[])
               AND NOT EXISTS (
                 SELECT 1 FROM portal.group_examiners ge
                 WHERE ge.year = e.year AND ge.kind = 'internal' AND ge.examiner_id = e.id
               )
             RETURNING e.id`,
            [y, intCandidates],
          );
          internalFreed = freedInt.length;
        }
      }

      return {
        count: removed.rowCount,
        groupsDeleted,
        externalFreed,
        internalFreed,
      };
    }, { year: y });

    return res.json({
      success: true,
      message: `Unassigned ${result.count} students from their groups`,
      count: result.count,
      groupsDeleted: result.groupsDeleted,
      externalMentorsFreed: result.externalFreed,
      internalMentorsFreed: result.internalFreed,
    });
  } catch (error) {
    return next(error);
  }
});

// POST clear all groups (admin only, single transaction)
router.post('/clear-all', requireRole('admin'), audit('groups.clear-all'), async (req, res, next) => {
  try {
    const y = String(req.year);
    const result = await withTransaction(async (tx) => {
      const membersRes = await tx.query('SELECT count(*)::int AS cnt FROM portal.group_members WHERE year = $1', [y]);
      const extRes = await tx.query(
        "SELECT count(DISTINCT examiner_id)::int AS cnt FROM portal.group_examiners WHERE year = $1 AND kind = 'external'",
        [y],
      );
      const intRes = await tx.query(
        "SELECT count(DISTINCT examiner_id)::int AS cnt FROM portal.group_examiners WHERE year = $1 AND kind = 'internal'",
        [y],
      );
      const delGroups = await tx.query('DELETE FROM portal.evaluation_groups WHERE year = $1', [y]);
      await tx.query('UPDATE portal.examiners SET manual_assigned = false, updated_at = now() WHERE year = $1 AND manual_assigned = true', [y]);

      return {
        groupsDeleted: delGroups.rowCount,
        studentsUnassigned: membersRes.rows[0]?.cnt || 0,
        externalFreed: extRes.rows[0]?.cnt || 0,
        internalFreed: intRes.rows[0]?.cnt || 0,
      };
    }, { year: y });

    return res.json({
      success: true,
      message: 'All groups cleared successfully',
      groupsDeleted: result.groupsDeleted,
      studentsUnassigned: result.studentsUnassigned,
      externalMentorsFreed: result.externalFreed,
      internalMentorsFreed: result.internalFreed,
    });
  } catch (error) {
    return next(error);
  }
});

// GET all groups
router.get('/list', async (req, res) => {
  try {
    const groups = await loadGroupsHydrated(req.year, { populateStudents: true, populateMentors: false });
    const data = groups.map((group) => ({
      _id: group._id,
      groupName: group.name,
      studentCount: group.students?.length || 0,
      students: (group.students || []).map((student) => ({
        uid: student.uid,
        name: student.name,
        branch: student.branch,
        company: student.companyName,
      })),
    }));
    res.json({ success: true, data, count: data.length });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

const GROUP_EXCEL_COLS = [
  { wch: 25 }, { wch: 12 }, { wch: 15 }, { wch: 30 }, { wch: 15 },
  { wch: 22 }, { wch: 22 }, { wch: 30 }, { wch: 18 },
];

// POST export ALL groups to Excel
router.post('/export', audit('export.groups', (req) => ({ groups: Array.isArray(req.body?.groups) ? req.body.groups.length : 0 })), async (req, res) => {
  try {
    const { groups } = req.body || {};
    if (!groups || !Array.isArray(groups)) {
      return res.status(400).json({ success: false, message: 'Invalid groups data' });
    }

    const allHydrated = await loadGroupsHydrated(req.year, { populateStudents: true, populateMentors: true });
    const dbById = new Map(allHydrated.map((g) => [String(g._id), g]));

    const wb = xlsx.utils.book_new();
    groups.forEach((group, idx) => {
      const dbGroup = group._id ? dbById.get(String(group._id)) : null;
      const internalMentorName = dbGroup?.internalMentor?.name || 'Not Assigned';
      const externalMentorName = dbGroup?.externalMentor?.name || 'Not Assigned';
      const externalMentorEmail = dbGroup?.externalMentor?.email || '';
      const externalMentorPhone = dbGroup?.externalMentor?.phone || '';
      const students = dbGroup?.students || group.students;

      if (!students || !Array.isArray(students)) {
        throw new Error(`Group ${idx + 1} has invalid students data`);
      }

      const sheetData = students.map((student) => ({
        'Student Name': student.name || '',
        UID: student.uid || '',
        Branch: student.branch || '',
        'Institute Email': student.email || '',
        'Student Phone': student.phone || '',
        'Internal Mentor Name': internalMentorName,
        'External Mentor Name': externalMentorName,
        'External Mentor Email': externalMentorEmail,
        'External Mentor Phone': externalMentorPhone,
      }));

      const ws = xlsx.utils.json_to_sheet(sheetData);
      ws['!cols'] = GROUP_EXCEL_COLS;
      const sheetName = group.groupName || `Group ${group.groupNumber}`;
      xlsx.utils.book_append_sheet(wb, ws, String(sheetName).substring(0, 31));
    });

    const buffer = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Disposition', 'attachment; filename=student_groups.xlsx');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buffer);
  } catch (error) {
    console.error('[groups export] failed:', redact(error.message));
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POST export SINGLE group to Excel
router.post('/export-single', audit('export.group', (req) => ({ groupId: req.body?.group?._id, group: req.body?.group?.groupName })), async (req, res) => {
  try {
    const { group } = req.body || {};
    if (!group || !group.students) {
      return res.status(400).json({ success: false, message: 'Invalid group data' });
    }

    const dbGroup = group._id
      ? (await loadGroupsHydrated(req.year, { groupId: group._id, populateStudents: true, populateMentors: true }))[0]
      : null;

    const internalMentorName = dbGroup?.internalMentor?.name || 'Not Assigned';
    const externalMentorName = dbGroup?.externalMentor?.name || 'Not Assigned';
    const externalMentorEmail = dbGroup?.externalMentor?.email || '';
    const externalMentorPhone = dbGroup?.externalMentor?.phone || '';
    const students = dbGroup?.students || group.students || [];

    const sheetData = students.map((student) => ({
      'Student Name': student.name || '',
      UID: student.uid || '',
      Branch: student.branch || '',
      'Institute Email': student.email || '',
      'Student Phone': student.phone || '',
      'Internal Mentor Name': internalMentorName,
      'External Mentor Name': externalMentorName,
      'External Mentor Email': externalMentorEmail,
      'External Mentor Phone': externalMentorPhone,
    }));

    const ws = xlsx.utils.json_to_sheet(sheetData);
    ws['!cols'] = GROUP_EXCEL_COLS;
    const wb = xlsx.utils.book_new();
    const sheetName = group.groupName || `Group ${group.groupNumber}`;
    xlsx.utils.book_append_sheet(wb, ws, String(sheetName).substring(0, 31));

    const buffer = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const fileName = `${String(sheetName).replace(/\s+/g, '_')}_${new Date().toISOString().split('T')[0]}.xlsx`;
    res.setHeader('Content-Disposition', `attachment; filename=${fileName}`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buffer);
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POST pick random unassigned students
router.post('/random-pick', async (req, res) => {
  try {
    const { filters = {}, count = 1 } = req.body || {};
    const rows = await findUnassignedStudents(req.year, filters);
    if (rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'No unassigned students found matching the filters',
      });
    }

    const picked = shuffle(rows).slice(0, Math.min(count, rows.length));
    const students = picked.map((i) => ({
      name: i.name,
      email: i.email,
      uid: i.uid,
      branch: i.branch,
      company: i.company_name,
      internshipTitle: i.internship_title || 'Intern',
      internshipType: i.internship_type,
      mentor: i.external_mentor_name,
      documentLink: i.document_link,
    }));

    return res.json({
      success: true,
      data: students,
      totalAvailable: rows.length,
      picked: students.length,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POST export random picked students
router.post('/export-random', audit('export.random-students', (req) => ({ rows: Array.isArray(req.body?.students) ? req.body.students.length : 0 })), async (req, res) => {
  try {
    const { students } = req.body || {};
    if (!students || !Array.isArray(students)) {
      return res.status(400).json({ success: false, message: 'Invalid students data' });
    }

    const sheetData = students.map((student, index) => ({
      'Sr. No': index + 1,
      Name: student.name,
      Email: student.email,
      UID: student.uid,
      Branch: student.branch,
      Company: student.company,
      'Internship Type': student.internshipType,
      'Internship Title': student.internshipTitle,
      'External Mentor': student.mentor,
      'Document Link': student.documentLink,
    }));

    const ws = xlsx.utils.json_to_sheet(sheetData);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, 'Random Students');
    const buffer = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

    res.setHeader('Content-Disposition', 'attachment; filename=random_students.xlsx');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buffer);
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Bulk random mentor allocation helper (set-based UNNEST inside a single transaction!)
const allocateAllMentors = (kind, label) => async (req, res) => {
  try {
    const y = String(req.year);
    const outcome = await withTransaction(async (tx) => {
      const { rows: openGroups } = await tx.query(
        `SELECT eg.id, eg.name
         FROM portal.evaluation_groups eg
         WHERE eg.year = $1
           AND NOT EXISTS (
             SELECT 1 FROM portal.group_examiners ge
             WHERE ge.year = eg.year AND ge.group_id = eg.id AND ge.kind = $2
           )
         ORDER BY eg.name ASC`,
        [y, kind],
      );
      if (openGroups.length === 0) {
        return { status: 404, message: `No groups without ${label}s found` };
      }

      const availableMentors = await listExaminers(y, kind, { onlyUnassigned: true, client: tx });
      if (availableMentors.length === 0) {
        const msg = kind === 'internal'
          ? 'No available internal mentors found. Please add internal mentors first.'
          : 'No available external mentors found. Please add mentors first.';
        return { status: 404, message: msg };
      }

      const shuffled = shuffle(availableMentors);
      const canAllocateUniquely = availableMentors.length >= openGroups.length;
      const gIds = [];
      const exIds = [];
      const allocations = [];

      openGroups.forEach((grp, idx) => {
        const mentor = shuffled[idx % shuffled.length];
        gIds.push(grp.id);
        exIds.push(mentor._id);
        allocations.push({
          groupName: grp.name,
          mentorName: mentor.name,
          mentorEmail: mentor.email,
        });
      });

      await tx.query(
        `INSERT INTO portal.group_examiners (year, group_id, kind, examiner_id)
         SELECT $1, u.gid, $2, u.exid
         FROM UNNEST($3::text[], $4::text[]) AS u(gid, exid)`,
        [y, kind, gIds, exIds],
      );

      return { allocations, canAllocateUniquely };
    }, { year: y });

    if (outcome.status) {
      return res.status(outcome.status).json({ success: false, message: outcome.message });
    }

    return res.json({
      success: true,
      message: `Successfully allocated ${label}s to ${outcome.allocations.length} groups${outcome.canAllocateUniquely ? ' (unique mentors per group)' : ' (some mentors assigned to multiple groups)'}`,
      allocations: outcome.allocations,
      uniqueAllocation: outcome.canAllocateUniquely,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const allocateSingleRandomMentor = (kind, titleLabel, lowerLabel) => async (req, res) => {
  try {
    const y = String(req.year);
    const gid = normalizeObjectId(String(req.params.id || ''));
    if (!gid) return res.status(404).json({ success: false, message: 'Group not found' });

    const { rows: grpRows } = await query(
      `SELECT eg.id, eg.name,
              EXISTS (
                SELECT 1 FROM portal.group_examiners ge
                WHERE ge.year = eg.year AND ge.group_id = eg.id AND ge.kind = $3
              ) AS has_mentor
       FROM portal.evaluation_groups eg
       WHERE eg.year = $1 AND eg.id = $2`,
      [y, gid, kind],
    );
    const group = grpRows[0];
    if (!group) return res.status(404).json({ success: false, message: 'Group not found' });
    if (group.has_mentor) {
      return res.status(400).json({ success: false, message: `This group already has an ${lowerLabel} assigned` });
    }

    const available = await listExaminers(y, kind, { onlyUnassigned: true });
    if (available.length === 0) {
      const msg = kind === 'internal'
        ? 'No available internal mentors found. Please add internal mentors first.'
        : 'No available external mentors found. Please add mentors first.';
      return res.status(404).json({ success: false, message: msg });
    }

    const randomMentor = available[Math.floor(Math.random() * available.length)];
    await query(
      'INSERT INTO portal.group_examiners (year, group_id, kind, examiner_id) VALUES ($1, $2, $3, $4)',
      [y, gid, kind, randomMentor._id],
    );

    return res.json({
      success: true,
      message: `${titleLabel} ${randomMentor.name} allocated to ${group.name}`,
      data: {
        groupName: group.name,
        mentorName: randomMentor.name,
        mentorEmail: randomMentor.email,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

router.post('/allocate-all-external', audit('groups.allocate-all-external'), allocateAllMentors('external', 'external mentor'));
router.post('/:id/allocate-external-mentor', audit('groups.allocate-external-mentor', (req) => ({ groupId: req.params.id })), allocateSingleRandomMentor('external', 'External mentor', 'external mentor'));
router.post('/allocate-all-internal', audit('groups.allocate-all-internal'), allocateAllMentors('internal', 'internal mentor'));
router.post('/:id/allocate-internal-mentor', audit('groups.allocate-internal-mentor', (req) => ({ groupId: req.params.id })), allocateSingleRandomMentor('internal', 'Internal mentor', 'internal mentor'));

const formatGroupWithMentors = (group) => ({
  _id: group._id,
  groupName: group.name,
  mailSent: group.mailSent === true,
  mailSentAt: group.mailSentAt || null,
  externalMentor: group.externalMentor ? {
    _id: group.externalMentor._id,
    name: group.externalMentor.name,
    email: group.externalMentor.email,
    phone: group.externalMentor.phone,
  } : null,
  internalMentor: group.internalMentor ? {
    _id: group.internalMentor._id,
    name: group.internalMentor.name,
    email: group.internalMentor.email,
    phone: group.internalMentor.phone,
  } : null,
  studentCount: group.students.length,
  students: group.students.map((s) => ({
    uid: s.uid,
    name: s.name,
    branch: s.branch,
    company: s.companyName,
    email: s.email,
  })),
});

router.get('/list-with-mentors', async (req, res) => {
  try {
    const groups = await loadGroupsHydrated(req.year, { populateStudents: true, populateMentors: true });
    const formattedGroups = groups.map(formatGroupWithMentors);
    res.json({ success: true, data: formattedGroups, count: formattedGroups.length });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/search', async (req, res) => {
  try {
    const q = String(req.query?.query || '').trim();
    if (q.length < 2) {
      return res.json({ success: true, data: [], count: 0 });
    }
    const needle = q.toLowerCase();
    const allGroups = await loadGroupsHydrated(req.year, { populateStudents: true, populateMentors: true });
    const matched = allGroups.filter((g) => (
      g.students.some((s) => String(s.name || '').toLowerCase().includes(needle))
      || (g.externalMentor && String(g.externalMentor.name || '').toLowerCase().includes(needle))
      || (g.internalMentor && String(g.internalMentor.name || '').toLowerCase().includes(needle))
    ));
    const formatted = matched.map(formatGroupWithMentors);
    return res.json({
      success: true,
      data: formatted,
      count: formatted.length,
      searchQuery: req.query.query,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POST sync mentor assignments (repairs any stale manual_assigned flags)
router.post('/sync-mentors', audit('groups.sync-mentors'), async (req, res) => {
  try {
    const y = String(req.year);
    const syncKind = async (kind) => {
      const totalRes = await query('SELECT count(*)::int AS cnt FROM portal.examiners WHERE year = $1 AND kind = $2', [y, kind]);
      const fixedRes = await query(
        `UPDATE portal.examiners e
         SET manual_assigned = false, updated_at = now()
         WHERE e.year = $1 AND e.kind = $2 AND e.manual_assigned = true
           AND NOT EXISTS (
             SELECT 1 FROM portal.group_examiners ge
             WHERE ge.year = e.year AND ge.kind = e.kind AND ge.examiner_id = e.id
           )`,
        [y, kind],
      );
      const total = totalRes.rows[0]?.cnt || 0;
      const fixed = fixedRes.rowCount;
      return { fixed, alreadyCorrect: total - fixed, total };
    };

    const [external, internal] = await Promise.all([syncKind('external'), syncKind('internal')]);
    return res.json({
      success: true,
      message: `Mentor sync complete. External: Fixed ${external.fixed}/${external.total}, Internal: Fixed ${internal.fixed}/${internal.total}`,
      external,
      internal,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// PUT /:groupId/assign-mentor
router.put('/:groupId/assign-mentor', audit('groups.assign-mentor', (req) => ({
  groupId: req.params.groupId, mentorId: req.body?.mentorId, mentorType: req.body?.mentorType,
})), async (req, res) => {
  try {
    const { groupId } = req.params;
    const { mentorId, mentorType } = req.body || {};

    if (!mentorId || typeof mentorId !== 'string') {
      return res.status(400).json({ success: false, message: 'mentorId is required' });
    }
    if (!isValidObjectId(groupId) || !isValidObjectId(mentorId)) {
      return res.status(400).json({ success: false, message: 'Invalid groupId or mentorId' });
    }

    const y = String(req.year);
    const gid = normalizeObjectId(groupId);
    const mid = normalizeObjectId(mentorId);

    const existingGroups = await loadGroupsHydrated(y, { groupId: gid, populateStudents: false, populateMentors: false });
    const group = existingGroups[0];
    if (!group) return res.status(404).json({ success: false, message: 'Group not found' });

    let resolvedType = mentorType;
    if (resolvedType !== 'external' && resolvedType !== 'internal') {
      const [ext, int] = await Promise.all([
        findExaminerById(y, 'external', mid),
        findExaminerById(y, 'internal', mid),
      ]);
      if (ext && !int) resolvedType = 'external';
      else if (!ext && int) resolvedType = 'internal';
      else return res.status(404).json({ success: false, message: 'Mentor not found' });
    }

    const mentor = await findExaminerById(y, resolvedType, mid);
    if (!mentor) return res.status(404).json({ success: false, message: 'Mentor not found' });

    const { rows: otherRows } = await query(
      `SELECT eg.name FROM portal.group_examiners ge
       JOIN portal.evaluation_groups eg ON eg.year = ge.year AND eg.id = ge.group_id
       WHERE ge.year = $1 AND ge.kind = $2 AND ge.examiner_id = $3 AND ge.group_id <> $4
       LIMIT 1`,
      [y, resolvedType, mid, gid],
    );
    if (otherRows[0]) {
      return res.status(409).json({
        success: false,
        message: `Selected mentor is already assigned to "${otherRows[0].name}". Please pick another mentor.`,
      });
    }

    const currentMentorId = resolvedType === 'external' ? group.externalMentor : group.internalMentor;
    if (currentMentorId === mid) {
      const [populated] = await loadGroupsHydrated(y, { groupId: gid, populateStudents: true, populateMentors: true });
      return res.json({
        success: true,
        message: 'Mentor already assigned to this group',
        data: formatGroupWithMentors(populated),
      });
    }

    await query(
      `INSERT INTO portal.group_examiners (year, group_id, kind, examiner_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (year, group_id, kind) DO UPDATE SET examiner_id = EXCLUDED.examiner_id`,
      [y, gid, resolvedType, mid],
    );
    if (currentMentorId) {
      await query(
        `UPDATE portal.examiners SET manual_assigned = false, updated_at = now()
         WHERE year = $1 AND kind = $2 AND id = $3`,
        [y, resolvedType, currentMentorId],
      );
    }

    const [populated] = await loadGroupsHydrated(y, { groupId: gid, populateStudents: true, populateMentors: true });
    return res.json({
      success: true,
      message: `${resolvedType === 'external' ? 'External' : 'Internal'} mentor assigned successfully`,
      data: formatGroupWithMentors(populated),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// PUT update group (renaming updates every student's assignedGroupName automatically via SQL JOIN!)
router.put('/:id', audit('groups.update', (req) => ({ groupId: req.params.id, fields: Object.keys(req.body || {}) })), async (req, res) => {
  try {
    const gid = normalizeObjectId(String(req.params.id || ''));
    if (!gid) return res.status(404).json({ success: false, message: 'Group not found' });

    const y = String(req.year);
    const { name, students, externalMentor, internalMentor } = req.body || {};

    const outcome = await withTransaction(async (tx) => {
      const existing = await loadGroupsHydrated(y, { groupId: gid, populateStudents: false, populateMentors: false, client: tx });
      const group = existing[0];
      if (!group) return { status: 404, message: 'Group not found' };

      const handleMentor = async (kind, rawNewId, label) => {
        if (rawNewId === undefined) return null;
        if (rawNewId) {
          const mid = normalizeObjectId(String(rawNewId));
          if (!mid) return { status: 404, message: `${label} not found` };
          const { rows: dup } = await tx.query(
            `SELECT eg.name FROM portal.group_examiners ge
             JOIN portal.evaluation_groups eg ON eg.year = ge.year AND eg.id = ge.group_id
             WHERE ge.year = $1 AND ge.kind = $2 AND ge.examiner_id = $3 AND ge.group_id <> $4
             LIMIT 1`,
            [y, kind, mid, gid],
          );
          if (dup[0]) {
            return {
              status: 409,
              message: `Selected ${label.toLowerCase()} is already assigned to "${dup[0].name}". Please pick another mentor.`,
            };
          }
          const found = await findExaminerById(y, kind, mid, tx);
          if (!found) return { status: 404, message: `${label} not found` };
          await tx.query(
            `INSERT INTO portal.group_examiners (year, group_id, kind, examiner_id)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (year, group_id, kind) DO UPDATE SET examiner_id = EXCLUDED.examiner_id`,
            [y, gid, kind, mid],
          );
        } else {
          await tx.query(
            'DELETE FROM portal.group_examiners WHERE year = $1 AND group_id = $2 AND kind = $3',
            [y, gid, kind],
          );
        }
        return null;
      };

      const extErr = await handleMentor('external', externalMentor, 'External mentor');
      if (extErr) return extErr;
      const intErr = await handleMentor('internal', internalMentor, 'Internal mentor');
      if (intErr) return intErr;

      if (name !== undefined) {
        await tx.query(
          'UPDATE portal.evaluation_groups SET name = $3, updated_at = now() WHERE year = $1 AND id = $2',
          [y, gid, String(name)],
        );
      }

      if (students !== undefined && Array.isArray(students)) {
        const sIds = students.map((s) => normalizeObjectId(String(s?._id || s))).filter(Boolean);
        await tx.query('DELETE FROM portal.group_members WHERE year = $1 AND group_id = $2', [y, gid]);
        if (sIds.length > 0) {
          const positions = sIds.map((_, idx) => idx);
          await tx.query(
            `INSERT INTO portal.group_members (year, group_id, student_id, position)
             SELECT $1, $2, u.sid, u.pos
             FROM UNNEST($3::text[], $4::int[]) AS u(sid, pos)
             ON CONFLICT (year, student_id) DO UPDATE
               SET group_id = EXCLUDED.group_id, position = EXCLUDED.position`,
            [y, gid, sIds, positions],
          );
        }
      }

      const [updated] = await loadGroupsHydrated(y, { groupId: gid, populateStudents: false, populateMentors: true, client: tx });
      return { group: updated };
    }, { year: y });

    if (outcome.status) {
      return res.status(outcome.status).json({ success: false, message: outcome.message });
    }

    return res.json({
      success: true,
      message: 'Group updated successfully',
      group: outcome.group,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POST /api/groups/:id/reopen-marks { field }
router.post('/:id/reopen-marks', audit('groups.reopen-marks', (req) => ({
  groupId: req.params.id, field: String(req.body?.field || ''),
})), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: 'Invalid group id' });
    }
    const field = String(req.body?.field || '');
    const result = await reopenGroupMarksComponent(req.year, req.params.id, field);
    if (result.notFound || !result.removed) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'That group has no submitted marks for this component.' });
    }
    return res.json({ success: true, message: `${field} reopened for the evaluator.` });
  } catch (error) {
    return next(error);
  }
});

// GET single group by ID
router.get('/:id', async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(404).json({ success: false, message: 'Group not found' });
    }
    const groups = await loadGroupsHydrated(req.year, { groupId: req.params.id, populateStudents: true, populateMentors: true });
    if (!groups[0]) return res.status(404).json({ success: false, message: 'Group not found' });
    return res.json({ success: true, data: groups[0] });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
