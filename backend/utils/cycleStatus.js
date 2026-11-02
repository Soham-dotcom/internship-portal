/**
 * Where the year's internship cycle stands (roadmap 6.1), and who still owes what.
 * The dashboard shows it; reminders (roadmap 6.3) send from exactly these lists, so
 * the two can never disagree. `computeCycleStatus` is pure; `loadCycleInputs`
 * gathers everything in a handful of queries (fine for a few hundred students).
 */
const { getYearDb } = require('../db/connection');
const { getInternshipModel } = require('../models/Internship');
const { getGroupModel } = require('../models/Group');
const { getMentorModel } = require('../models/Mentor');
const { getInternalMentorModel } = require('../models/InternalMentor');
const { getEvaluationSettingsModel } = require('../models/EvaluationSettings');
const { getChangeRequestModel } = require('../models/ChangeRequest');
const { getYearSettings } = require('../middleware/locks');
const { presentDocuments, DOCUMENT_KEYS } = require('./documents');
const { COMPONENTS_BY_ROLE } = require('./evaluatorScope');
const { DEFAULT_TOTAL_WEEKS } = require('./weeklyReports');

const LIST_LIMIT = 100;
const ALL_COMPONENTS = [...COMPONENTS_BY_ROLE.external_evaluator, ...COMPONENTS_BY_ROLE.internal_examiner];


const loadCycleInputs = async (year) => {
  const db = getYearDb(year);
  const [students, groups, external, internal, evaluation, settings, pendingChangeRequests] = await Promise.all([
    getInternshipModel(db).find({})
      // Sorted, so the lists (and the reminders built from them) come out in a stable order.
      .select('uid name email branch weekly_report_data weekly_reports_completed documents documentLink')
      .sort({ uid: 1 }).lean(),
    getGroupModel(db).find({}).select('name students externalMentor internalMentor mailSent marksSubmissions')
      .sort({ name: 1, _id: 1 }).lean(),
    getMentorModel(db).find({}).select('name email').lean(),
    getInternalMentorModel(db).find({}).select('name email').lean(),
    getEvaluationSettingsModel(db).findOne({ key: 'default' }).select('totalWeeks').lean(),
    getYearSettings(year),
    getChangeRequestModel(db).countDocuments({ status: 'pending' }),
  ]);
  return {
    students,
    groups,
    mentors: { external, internal },
    totalWeeks: evaluation?.totalWeeks || DEFAULT_TOTAL_WEEKS,
    settings,
    pendingChangeRequests,
  };
};

/**
 * @param {object} inputs from loadCycleInputs
 * @param {{ limit?: number }} [options] list cap for the dashboard; reminders pass Infinity
 */
const computeCycleStatus = ({
  students, groups, mentors, totalWeeks, settings, pendingChangeRequests, now = new Date(),
}, { limit = LIST_LIMIT } = {}) => {
  // A capped list plus the full count, so the page can say "showing 100 of 312".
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
      // For the dashboard's trend chart: per week, how many students have submitted it.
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
