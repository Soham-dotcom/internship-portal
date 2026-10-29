/**
 * Account administration (admin only): list, create, change role / status / years,
 * reset a password. Replaces running scripts/manage-users.js from a terminal.
 *
 * Safety rules:
 *   - the portal always keeps at least one active admin
 *   - admins cannot disable or demote themselves (ask another admin)
 *   - disabling or resetting a password signs that user out everywhere
 *   - password hashes and session internals never leave the server
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { getSharedDb, getYearDb, withTransaction } = require('../db/connection');
const { getUserModel, OFFICE_ROLES, SELF_SERVICE_ROLES } = require('../models/User');
const { containsRegex } = require('../utils/escapeRegex');
const { requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const { parseYears } = require('../config/years');
const { checkPassword, BCRYPT_ROUNDS } = require('../utils/password');
const { getInternshipModel } = require('../models/Internship');
const { getMentorModel } = require('../models/Mentor');
const { getInternalMentorModel } = require('../models/InternalMentor');
const {
  KINDS, planAccounts, generateTemporaryPassword, toCredentialsCsv,
} = require('../utils/provisioning');

const router = express.Router();
router.use(requireRole('admin'));

const USERNAME = /^[A-Za-z0-9._@-]{3,64}$/;
const PUBLIC_FIELDS = 'username role status allowedYears name email lastLoginAt lockUntil createdAt mustChangePassword';
const PAGE_SIZE = 50;

const model = () => getUserModel(getSharedDb());

const toPublic = (user) => {
  const u = user.toObject ? user.toObject() : user;
  return {
    _id: u._id,
    username: u.username,
    role: u.role,
    status: u.status,
    allowedYears: u.allowedYears || [],
    name: u.name || '',
    email: u.email || '',
    lastLoginAt: u.lastLoginAt || null,
    neverSignedIn: !u.lastLoginAt,
    mustChangePassword: Boolean(u.mustChangePassword),
    locked: Boolean(u.lockUntil && new Date(u.lockUntil) > new Date()),
    createdAt: u.createdAt,
  };
};

/** Returns an error message for a bad allowedYears value, or null. */
const checkYears = (years) => {
  if (years === undefined) return null;
  if (!Array.isArray(years)) return 'allowedYears must be a list (empty = every year).';
  const configured = parseYears();
  const unknown = years.map(String).filter((y) => !configured.includes(y));
  return unknown.length > 0 ? `Unknown academic year(s): ${unknown.join(', ')}` : null;
};

// Second line of defence behind the "not yourself" rule. Only real accounts count:
// production holds a legacy record with role "admin" but no username, which can
// never sign in and must not be mistaken for a working administrator.
const activeAdminCount = (exceptId) => model().countDocuments({
  role: 'admin', status: 'active', username: { $exists: true }, _id: { $ne: exceptId },
});

/**
 * GET /api/users?role=office|student|internal_examiner|external_evaluator|all&search=&page=
 * Office accounts by default, so hundreds of student accounts never bury them.
 * 50 per page; meta says how many there are.
 */
router.get('/', async (req, res, next) => {
  try {
    const roleFilter = String(req.query.role || 'office');
    const roleQuery = {
      office: { role: { $in: OFFICE_ROLES } },
      all: {},
      ...Object.fromEntries(SELF_SERVICE_ROLES.map((r) => [r, { role: r }])),
    }[roleFilter];
    if (!roleQuery) {
      return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: 'Unknown role filter.' });
    }
    const search = containsRegex(req.query.search);
    // Legacy records from an older schema have no username and cannot sign in.
    const filter = {
      username: { $exists: true },
      ...roleQuery,
      ...(search ? { $or: [{ username: search }, { name: search }] } : {}),
    };
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const [total, users] = await Promise.all([
      model().countDocuments(filter),
      model().find(filter).select(PUBLIC_FIELDS).sort({ username: 1 })
        .skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean(),
    ]);
    return res.json({
      success: true,
      data: users.map(toPublic),
      meta: { total, page, pageSize: PAGE_SIZE, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) },
    });
  } catch (error) {
    return next(error);
  }
});

// POST /api/users  { username, password, role?, allowedYears?, name?, email? }
router.post('/', audit('users.create', (req, res) => ({
  username: String(req.body?.username || '').trim(),
  role: req.body?.role || 'staff',
  outcome: res.statusCode < 400 ? 'created' : `failed (${res.statusCode})`,
})), async (req, res, next) => {
  try {
    const username = String(req.body?.username || '').trim();
    const role = req.body?.role || 'staff';
    const { password, allowedYears, name = '', email = '' } = req.body || {};

    if (!USERNAME.test(username)) {
      return res.status(400).json({ success: false, message: 'Username: 3–64 characters, letters, numbers and . _ @ - only.' });
    }
    // Students and evaluators get accounts from provisioning, which links them to
    // their record; this form is for office accounts only.
    if (!OFFICE_ROLES.includes(role)) {
      return res.status(400).json({ success: false, message: `Role must be one of: ${OFFICE_ROLES.join(', ')}` });
    }
    const problem = checkPassword(password, username) || checkYears(allowedYears);
    if (problem) return res.status(400).json({ success: false, message: problem });

    if (await model().exists({ username })) {
      return res.status(409).json({ success: false, message: 'That username is already taken.' });
    }

    const user = await model().create({
      username,
      role,
      passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
      allowedYears: (allowedYears || []).map(String),
      name: String(name).slice(0, 100),
      email: String(email).slice(0, 200),
    });
    return res.status(201).json({ success: true, message: `Account "${username}" created.`, data: toPublic(user) });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ success: false, message: 'That username is already taken.' });
    return next(error);
  }
});

// PATCH /api/users/:id  { role?, status?, allowedYears? }
router.patch('/:id', audit('users.update', (req, res) => res.locals.auditDetails || { userId: req.params.id }), async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid user id' });
    }
    const user = await model().findById(req.params.id);
    if (!user || !user.username) return res.status(404).json({ success: false, message: 'User not found' });

    const { role, status, allowedYears } = req.body || {};
    const isSelf = String(user._id) === String(req.user.id);

    // Roles only move between office roles, and never on a self-service account:
    // promoting a student account to staff would hand a student the whole office.
    if (role !== undefined && (!OFFICE_ROLES.includes(role) || !OFFICE_ROLES.includes(user.role))) {
      return res.status(400).json({ success: false, message: `Only office accounts can change role, to one of: ${OFFICE_ROLES.join(', ')}` });
    }
    if (status !== undefined && !['active', 'disabled'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Status must be "active" or "disabled".' });
    }
    const yearProblem = checkYears(allowedYears);
    if (yearProblem) return res.status(400).json({ success: false, message: yearProblem });

    const losingAdmin = user.role === 'admin' && user.status === 'active'
      && ((role !== undefined && role !== 'admin') || status === 'disabled');
    if (losingAdmin && isSelf) {
      return res.status(400).json({ success: false, message: 'You cannot demote or disable your own account. Ask another administrator.' });
    }
    if (losingAdmin && (await activeAdminCount(user._id)) === 0) {
      return res.status(400).json({ success: false, message: 'This is the only active administrator. Make someone else an admin first.' });
    }

    const changes = [];
    const set = (field, value) => {
      const from = user[field];
      if (JSON.stringify(from) === JSON.stringify(value)) return;
      changes.push({ field, from, to: value });
      user[field] = value;
    };
    if (role !== undefined) set('role', role);
    if (allowedYears !== undefined) set('allowedYears', allowedYears.map(String));
    if (status !== undefined) {
      set('status', status);
      // Disabling signs them out everywhere; re-enabling clears any lockout.
      if (status === 'disabled') user.tokenVersion = (user.tokenVersion || 0) + 1;
      if (status === 'active') { user.failedLoginAttempts = 0; user.lockUntil = null; }
    }
    await user.save();

    res.locals.auditDetails = { userId: String(user._id), username: user.username, changes };
    return res.json({ success: true, message: `Account "${user.username}" updated.`, data: toPublic(user) });
  } catch (error) {
    return next(error);
  }
});

// POST /api/users/:id/reset-password  { newPassword }
router.post('/:id/reset-password', audit('users.reset-password', (req, res) => res.locals.auditDetails || { userId: req.params.id }), async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid user id' });
    }
    const user = await model().findById(req.params.id);
    if (!user || !user.username) return res.status(404).json({ success: false, message: 'User not found' });

    const problem = checkPassword(req.body?.newPassword, user.username, { name: user.name });
    if (problem) return res.status(400).json({ success: false, message: problem });

    user.passwordHash = await bcrypt.hash(req.body.newPassword, BCRYPT_ROUNDS);
    user.tokenVersion = (user.tokenVersion || 0) + 1; // whoever had the old password is cut off
    // The office knows this password, so it is temporary: replaced at next sign-in.
    user.mustChangePassword = true;
    user.failedLoginAttempts = 0;
    user.lockUntil = null;
    await user.save();

    res.locals.auditDetails = { userId: String(user._id), username: user.username };
    return res.json({ success: true, message: `Password reset for "${user.username}". They have been signed out everywhere.` });
  } catch (error) {
    return next(error);
  }
});

/**
 * Temporary passwords are 16 random characters (about 92 bits), so the bcrypt cost
 * protects nothing extra: its slowness exists to slow down guessing of
 * human-chosen passwords, and a 92-bit random secret can't be guessed at any speed.
 * Measured for 410 accounts on a laptop: cost 12 ≈ 146 s, cost 8 ≈ 8.5 s,
 * cost 6 ≈ 1.8 s. Render's free tier has about a tenth of a CPU, so only cost 6
 * stays safely inside the 60 s request timeout. Passwords people choose later still
 * use BCRYPT_ROUNDS (12).
 */
const TEMP_PASSWORD_ROUNDS = 6;

const peopleFor = (kind, year) => {
  const db = getYearDb(year);
  if (kind === 'students') return getInternshipModel(db).find({}).select('uid name email').lean();
  const Model = kind === 'internal' ? getInternalMentorModel(db) : getMentorModel(db);
  return Model.find({}).select('name email').lean();
};

/**
 * POST /api/users/provision  { kind: students|internal|external, reissueUnused? }
 *
 * Creates accounts for everyone in the selected year who lacks one, each with a
 * random temporary password that must be changed at first sign-in. The passwords
 * are returned once, as CSV, and never stored. Safe to re-run. Contract:
 * docs/API_ROLES.md section 5.
 */
router.post('/provision', audit('users.provision', (req, res) => ({
  kind: String(req.body?.kind || ''),
  ...(res.locals.provisionSummary || {}),
})), async (req, res, next) => {
  try {
    const { kind, reissueUnused = false } = req.body || {};
    if (!Object.hasOwn(KINDS, String(kind))) {
      return res.status(400).json({
        success: false, code: 'VALIDATION_FAILED', message: 'kind must be one of: students, internal, external.',
      });
    }
    const year = String(req.year);

    const people = await peopleFor(kind, year);
    const existing = await model().find({ username: { $exists: true } })
      .select('username role link allowedYears mustChangePassword tokenVersion').lean();
    const existingByUsername = new Map(existing.map((u) => [String(u.username).toLowerCase(), u]));
    const plan = planAccounts({
      kind, year, people, existingByUsername, reissueUnused: reissueUnused === true,
    });

    const credentials = [];
    const issue = async (account) => {
      const password = generateTemporaryPassword();
      credentials.push({ username: account.username, password, name: account.name || '', email: account.email || '' });
      return bcrypt.hash(password, TEMP_PASSWORD_ROUNDS);
    };
    const newAccounts = [];
    for (const account of plan.toCreate) {
      // eslint-disable-next-line no-await-in-loop
      newAccounts.push({ ...account, passwordHash: await issue(account), mustChangePassword: true, status: 'active' });
    }
    const reissued = [];
    for (const account of plan.toReissue) {
      // eslint-disable-next-line no-await-in-loop
      reissued.push({ _id: account._id, passwordHash: await issue(account) });
    }

    // All or nothing: a half-finished run would leave accounts whose passwords
    // nobody ever saw.
    await withTransaction(async (session) => {
      if (newAccounts.length) await model().insertMany(newAccounts, { session });
      if (plan.toAddYear.length) {
        await model().updateMany({ _id: { $in: plan.toAddYear } }, { $addToSet: { allowedYears: year } }, { session });
      }
      if (reissued.length) {
        await model().bulkWrite(reissued.map(({ _id, passwordHash }) => ({
          updateOne: {
            filter: { _id },
            // A new temporary password ends any session the old one started.
            update: { $set: { passwordHash, mustChangePassword: true }, $inc: { tokenVersion: 1 } },
          },
        })), { session });
      }
    });

    const summary = {
      created: newAccounts.length,
      alreadyHad: plan.alreadyHad,
      yearAdded: plan.toAddYear.length,
      reissued: reissued.length,
      problems: plan.problems,
      warnings: plan.warnings,
    };
    res.locals.provisionSummary = {
      created: summary.created,
      alreadyHad: summary.alreadyHad,
      yearAdded: summary.yearAdded,
      reissued: summary.reissued,
      problems: summary.problems.length,
      warnings: summary.warnings.length,
    };
    // The body carries passwords: no browser or proxy may keep a copy.
    res.set('Cache-Control', 'no-store');
    return res.json({ success: true, data: { ...summary, credentialsCsv: toCredentialsCsv(credentials) } });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({
        success: false, message: 'Accounts were being created by someone else at the same moment. Run it again.',
      });
    }
    return next(error);
  }
});

module.exports = router;
