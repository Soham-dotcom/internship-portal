const path = require('path');
const dotenv = require('dotenv');
const { connectToPostgres, closePool } = require('../db/connection');
const { ROLES } = require('../models/User');
const { parseYears } = require('../config/years');
const {
  listAllUsersForProvisioning,
  findUserByUsername,
  activeAdminCount,
  updateUserAccount,
} = require('../db/repositories/usersRepo');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const usage = () => {
  console.log(`
Usage:
  node backend/scripts/manage-users.js list
  node backend/scripts/manage-users.js set-role   <username> <admin|staff>
  node backend/scripts/manage-users.js set-years  <username> <2025,2026|all>
  node backend/scripts/manage-users.js set-status <username> <active|disabled>
`);
};

const run = async () => {
  const [command, username, value] = process.argv.slice(2);
  if (!command) {
    usage();
    process.exitCode = 1;
    return;
  }

  await connectToPostgres();

  if (command === 'list') {
    const users = await listAllUsersForProvisioning();
    if (users.length === 0) {
      console.log('No users found.');
    } else {
      console.log('');
      console.log('USERNAME'.padEnd(22), 'ROLE'.padEnd(18), 'STATUS'.padEnd(9), 'YEARS'.padEnd(16), 'LAST LOGIN');
      console.log('-'.repeat(96));
      for (const u of users) {
        const years = (u.allowedYears && u.allowedYears.length) ? u.allowedYears.join(',') : 'all';
        const last = u.lastLoginAt ? new Date(u.lastLoginAt).toISOString().slice(0, 16).replace('T', ' ') : 'never';
        const locked = u.lockUntil && new Date(u.lockUntil) > new Date() ? ' [LOCKED]' : '';
        console.log(
          String(u.username).padEnd(22),
          String(u.role).padEnd(18),
          String(u.status).padEnd(9),
          years.padEnd(16),
          last + locked,
        );
      }
      console.log('');
    }
    return;
  }

  if (!username || !value) {
    usage();
    process.exitCode = 1;
    return;
  }

  const user = await findUserByUsername(username);
  if (!user) {
    throw new Error(`No user found with username "${username}".`);
  }

  if (command === 'set-role') {
    if (!ROLES.includes(value)) throw new Error(`Role must be one of: ${ROLES.join(', ')}`);
    if (user.role === 'admin' && value !== 'admin' && (await activeAdminCount(user._id)) === 0) {
      throw new Error('Refusing to demote the only active administrator. Promote another user first.');
    }
    await updateUserAccount(user._id, { role: value });
    console.log(`"${username}" is now: ${value}`);
  } else if (command === 'set-years') {
    const configured = parseYears();
    let nextYears = [];
    if (value !== 'all') {
      nextYears = value.split(',').map((y) => y.trim()).filter(Boolean);
      const unknown = nextYears.filter((y) => !configured.includes(y));
      if (unknown.length > 0) {
        throw new Error(`Not configured in ACADEMIC_YEARS (${configured.join(', ')}): ${unknown.join(', ')}`);
      }
    }
    await updateUserAccount(user._id, { allowedYears: nextYears });
    console.log(`"${username}" year access: ${nextYears.length ? nextYears.join(', ') : 'all'}`);
  } else if (command === 'set-status') {
    if (!['active', 'disabled'].includes(value)) throw new Error('Status must be "active" or "disabled".');
    if (user.role === 'admin' && value === 'disabled' && (await activeAdminCount(user._id)) === 0) {
      throw new Error('Refusing to disable the only active administrator.');
    }
    await updateUserAccount(user._id, {
      status: value,
      ...(value === 'disabled' ? { incTokenVersion: true } : { failedLoginAttempts: 0, lockUntil: null }),
    });
    console.log(`"${username}" status: ${value}`);
  } else {
    usage();
    process.exitCode = 1;
    return;
  }

  console.log('Takes effect immediately.');
};

run()
  .catch((error) => {
    console.error('Failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
