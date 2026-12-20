/**
 * Where the year's internship cycle stands, and who still owes what.
 *
 * Performance Upgrade #3: `loadCycleInputs` aggregates ONLY submitted week numbers
 * (`array_agg(wr.week)`) in PostgreSQL without transferring multi-kilobyte weekly
 * report summary essays across the wire.
 */
const { query } = require('../db/connection');
const { getEvaluationSettings } = require('../db/repositories/settingsRepo');
const { listExaminers, loadGroupsHydrated } = require('../db/repositories/groupsRepo');
const { countPendingChangeRequests } = require('../db/repositories/reviewsAndCommsRepo');
const { getYearSettings } = require('../middleware/locks');
const { presentDocuments, DOCUMENT_KEYS } = require('./documents');
const { COMPONENTS_BY_ROLE } = require('./evaluatorScope');
const { DEFAULT_TOTAL_WEEKS } = require('./weeklyReports');

const LIST_LIMIT = 100;
const ALL_COMPONENTS = [...COMPONENTS_BY_ROLE.external_evaluator, ...COMPONENTS_BY_ROLE.internal_examiner];

const loadCycleInputs = async (year) => {
  const y = String(year);
  const [
    studentRes,
    docRes,
    groups,
    external,
    internal,
    evaluation,
    settings,
    pendingChangeRequests,
  ] = await Promise.all([
    query(
      `SELECT
         i.id, i.uid, i.name, i.email, i.branch,
         i.weekly_reports_completed, i.document_link,
         COALESCE(
           (SELECT array_agg(wr.week)
            FROM portal.weekly_reports wr
            WHERE wr.year = i.year AND wr.student_id = i.id AND btrim(wr.summary) <> ''),
           '{}'
         ) AS submitted_weeks
       FROM portal.internships i
       WHERE i.year = $1 AND i.deleted_at IS NULL
       ORDER BY i.uid ASC`,
      [y],
    ),
    query(
      `SELECT student_id, kind, link, status, submitted_at, note
       FROM portal.internship_documents
       WHERE year = $1`,
      [y],
    ),
    loadGroupsHydrated(y, { populateStudents: false, populateMentors: false }),
    listExaminers(y, 'external'),
    listExaminers(y, 'internal'),
    getEvaluationSettings(y),
    getYearSettings(y),
    countPendingChangeRequests(y),
  ]);

  const docsByStudent = new Map();
  for (const d of docRes.rows) {
    if (!docsByStudent.has(d.student_id)) docsByStudent.set(d.student_id, {});
    docsByStudent.get(d.student_id)[d.kind] = {
      link: d.link || '',
      status: d.status,
      submittedAt: d.submitted_at || null,
      note: d.note || '',
    };
  }

  const students = studentRes.rows.map((r) => {
    const weeklyStub = {};
    for (const wk of r.submitted_weeks || []) {
      weeklyStub[`week${wk}`] = '1';
    }
    return {
      _id: r.id,
      uid: r.uid,
      name: r.name || '',
      email: r.email || '',
      branch: r.branch || '',
      weekly_reports_completed: r.weekly_reports_completed || 0,
      weekly_report_data: weeklyStub,
      documentLink: r.document_link || '',
      documents: docsByStudent.get(r.id) || {},
    };
  });

  return {
    students,
    groups,
    mentors: { external, internal },
    totalWeeks: evaluation?.totalWeeks || DEFAULT_TOTAL_WEEKS,
    settings,
    pendingChangeRequests,
  };
};

const computeCycleStatus = ({
  students, groups, mentors, totalWeeks, settings, pendingChangeRequests, now = new Date(),
}, { limit = LIST_LIMIT } = {}) => {
  const capped = (items) => ({ total: items.length, items: items.slice(0, limit) });
  const deadlines = settings.deadlines || {};
  const passed = (key) => deadlines[key] && new Date(deadlines[key]) < now;
  const active = new Set(students.map((s) => String(s._id)));
  const inGroup = new Set(groups.flatMap((g) => (g.students || []).map(String)).filter((id) => active.has(id)));
  const mentorById = new Map([
    ...mentors.external.map((m) => [String(m._id), { ...m, role: 'external_evaluator' }]),
    ...mentors.internal.map((m) => [String(m._id), { ...m, role: 'internal_examiner' }]),
  ]);
  const submitted = (group, field) => (group.marksSubmissions || []).some((entry) => entry.field === field);
  const person = (s) => ({ uid: s.uid, name: s.name || '', email: s.email || '', branch: s.branch || '' });

  const overdueWeekly = students.map((s) => ({
    ...person(s),
    weeks: Array.from({ length: totalWeeks }, (_, i) => i + 1)
      .filter((week) => passed(`week${week}`) && !String(s.weekly_report_data?.[`week${week}`] ?? '').trim()),
  })).filter((s) => s.weeks.length);

  const overdueDocuments = students.map((s) => ({
    ...person(s),
    documents: presentDocuments(s)
      .filter((doc) => (doc.status === 'missing' || doc.status === 'rejected') && passed(doc.key))
      .map((doc) => doc.label),
  })).filter((s) => s.documents.length);

  const marksNotSubmitted = [];
  for (const group of groups) {
    for (const [role, field] of [['external_evaluator', 'externalMentor'], ['internal_examiner', 'internalMentor']]) {
      const evaluator = group[field] && mentorById.get(String(group[field]));
      const open = COMPONENTS_BY_ROLE[role].filter((component) => !submitted(group, component));
      if (evaluator && open.length) {
        marksNotSubmitted.push({
          groupId: String(group._id),
          name: group.name,
          evaluator: { name: evaluator.name || '', email: evaluator.email || '', role },
          components: open,
        });
      }
    }
  }

  return {
    stages: {
      students: students.length,
      grouped: inGroup.size,
      groups: groups.length,
      groupsWithBothEvaluators: groups.filter((g) => g.externalMentor && g.internalMentor).length,
      groupsMailed: groups.filter((g) => g.mailSent).length,
      marksSubmitted: Object.fromEntries(ALL_COMPONENTS.map((c) => [c, groups.filter((g) => submitted(g, c)).length])),
      resultsPublished: Boolean(settings.resultsPublishedAt),
      weeklySubmitted: Array.from({ length: totalWeeks }, (_, i) => ({
        week: i + 1,
        submitted: students.filter((s) => String(s.weekly_report_data?.[`week${i + 1}`] ?? '').trim()).length,
      })),
    },
    queues: {
      changeRequests: pendingChangeRequests,
      documentsToReview: students.reduce((sum, s) => sum + DOCUMENT_KEYS
        .filter((key) => s.documents?.[key]?.status === 'submitted').length, 0),
    },
    attention: {
      studentsWithoutGroup: capped(students.filter((s) => !inGroup.has(String(s._id))).map(person)),
      groupsWithoutEvaluators: capped(groups
        .map((g) => ({
          groupId: String(g._id),
          name: g.name,
          missing: [!g.externalMentor && 'external', !g.internalMentor && 'internal'].filter(Boolean),
        }))
        .filter((g) => g.missing.length)),
      marksNotSubmitted: capped(marksNotSubmitted),
      overdueWeeklyReports: capped(overdueWeekly),
      overdueDocuments: capped(overdueDocuments),
    },
  };
};

module.exports = { loadCycleInputs, computeCycleStatus, LIST_LIMIT };
