const express = require('express');
const bcrypt = require('bcryptjs');
const { isValidObjectId } = require('../db/connection');
const { OFFICE_ROLES, SELF_SERVICE_ROLES } = require('../models/User');
const {
  findUserById,
  userExistsByUsername,
  activeAdminCount,
  listUsers,
  createUser,
  updateUserAccount,
  listAllUsersForProvisioning,
  applyProvisionPlanTx,
} = require('../db/repositories/usersRepo');
const { listInternships } = require('../db/repositories/internshipsRepo');
const { listExaminers } = require('../db/repositories/groupsRepo');
const { requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/audit');
const { parseYears } = require('../config/years');
const { checkPassword, BCRYPT_ROUNDS } = require('../utils/password');
const {
  KINDS, planAccounts, generateTemporaryPassword, toCredentialsCsv,
} = require('../utils/provisioning');

const router = express.Router();
router.use(requireRole('admin'));

const USERNAME = /^[A-Za-z0-9._@-]{3,64}$/;
const PAGE_SIZE = 50;

const toPublic = (u) => ({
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
});

const checkYears = (years) => {
  if (years === undefined) return null;
  if (!Array.isArray(years)) return 'allowedYears must be a list (empty = every year).';
  const configured = parseYears();
  const unknown = years.map(String).filter((y) => !configured.includes(y));
  return unknown.length > 0 ? `Unknown academic year(s): ${unknown.join(', ')}` : null;
};

router.get('/', async (req, res, next) => {
  try {
    const roleFilter = String(req.query.role || 'office');
    const rolesMap = {
      office: OFFICE_ROLES,
      all: null,
      ...Object.fromEntries(SELF_SERVICE_ROLES.map((r) => [r, [r]])),
    };
    if (!Object.prototype.hasOwnProperty.call(rolesMap, roleFilter)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_FAILED', message: 'Unknown role filter.' });
    }

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const { total, users } = await listUsers({
      roles: rolesMap[roleFilter],
      search: req.query.search || '',
      page,
      pageSize: PAGE_SIZE,
    });

    return res.json({
      success: true,
      data: users.map(toPublic),
      meta: { total, page, pageSize: PAGE_SIZE, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) },
    });
  } catch (error) {
    return next(error);
  }
});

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
    if (!OFFICE_ROLES.includes(role)) {
      return res.status(400).json({ success: false, message: `Role must be one of: ${OFFICE_ROLES.join(', ')}` });
    }
    const problem = checkPassword(password, username) || checkYears(allowedYears);
    if (problem) return res.status(400).json({ success: false, message: problem });

    if (await userExistsByUsername(username)) {
      return res.status(409).json({ success: false, message: 'That username is already taken.' });
    }

    const user = await createUser({
      username,
      role,
      passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
      allowedYears: (allowedYears || []).map(String),
      name: String(name).slice(0, 100),
      email: String(email).slice(0, 200),
    });
    return res.status(201).json({ success: true, message: `Account "${username}" created.`, data: toPublic(user) });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ success: false, message: 'That username is already taken.' });
    return next(error);
  }
});

router.patch('/:id', audit('users.update', (req, res) => res.locals.auditDetails || { userId: req.params.id }), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid user id' });
    }
    const user = await findUserById(req.params.id, { bypassCache: true });
    if (!user || !user.username) return res.status(404).json({ success: false, message: 'User not found' });

    const { role, status, allowedYears } = req.body || {};
    const isSelf = String(user._id) === String(req.user.id);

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
    const patch = {};
    const recordChange = (field, value) => {
      const from = user[field];
      if (JSON.stringify(from) === JSON.stringify(value)) return false;
      changes.push({ field, from, to: value });
      patch[field] = value;
      return true;
    };

    if (role !== undefined) recordChange('role', role);
    if (allowedYears !== undefined) recordChange('allowedYears', allowedYears.map(String));
    if (status !== undefined) {
      const changed = recordChange('status', status);
      if (changed && status === 'disabled') patch.incTokenVersion = true;
      if (status === 'active') {
        patch.failedLoginAttempts = 0;
        patch.lockUntil = null;
      }
    }

    const updated = await updateUserAccount(user._id, patch);
    res.locals.auditDetails = { userId: String(user._id), username: user.username, changes };
    return res.json({ success: true, message: `Account "${user.username}" updated.`, data: toPublic(updated) });
  } catch (error) {
    return next(error);
  }
});

router.post('/:id/reset-password', audit('users.reset-password', (req, res) => res.locals.auditDetails || { userId: req.params.id }), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid user id' });
    }
    const user = await findUserById(req.params.id, { bypassCache: true });
    if (!user || !user.username) return res.status(404).json({ success: false, message: 'User not found' });

    const problem = checkPassword(req.body?.newPassword, user.username, { name: user.name });
    if (problem) return res.status(400).json({ success: false, message: problem });

    await updateUserAccount(user._id, {
      passwordHash: await bcrypt.hash(req.body.newPassword, BCRYPT_ROUNDS),
      clearLegacyPassword: true,
      incTokenVersion: true,
      mustChangePassword: true,
      failedLoginAttempts: 0,
      lockUntil: null,
    });

    res.locals.auditDetails = { userId: String(user._id), username: user.username };
    return res.json({ success: true, message: `Password reset for "${user.username}". They have been signed out everywhere.` });
  } catch (error) {
    return next(error);
  }
});

const TEMP_PASSWORD_ROUNDS = 6;

const peopleFor = async (kind, year) => {
  if (kind === 'students') {
    const list = await listInternships(year, {}, { includeWeekly: false });
    return list.map((s) => ({ uid: s.uid, name: s.name, email: s.email }));
  }
  const exKind = kind === 'internal' ? 'internal' : 'external';
  const list = await listExaminers(year, exKind);
  return list.map((m) => ({ name: m.name, email: m.email }));
};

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

    const [people, existing] = await Promise.all([
      peopleFor(kind, year),
      listAllUsersForProvisioning(),
    ]);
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
      newAccounts.push({ ...account, passwordHash: await issue(account) });
    }
    const reissued = [];
    for (const account of plan.toReissue) {
      // eslint-disable-next-line no-await-in-loop
      reissued.push({ _id: account._id, passwordHash: await issue(account) });
    }

    await applyProvisionPlanTx({
      year,
      newAccounts,
      toAddYear: plan.toAddYear,
      reissued,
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
    res.set('Cache-Control', 'no-store');
    return res.json({ success: true, data: { ...summary, credentialsCsv: toCredentialsCsv(credentials) } });
  } catch (error) {
    if (error?.code === '23505') {
      return res.status(409).json({
        success: false, message: 'Accounts were being created by someone else at the same moment. Run it again.',
      });
    }
    return next(error);
  }
});

module.exports = router;
