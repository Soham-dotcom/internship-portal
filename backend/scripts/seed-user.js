const bcrypt = require('bcryptjs');
const path = require('path');
const dotenv = require('dotenv');
const { connectToPostgres, closePool } = require('../db/connection');
const { runMigrations } = require('../db/migrate');
const { findUserByUsername, createUser } = require('../db/repositories/usersRepo');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const USERNAME = process.env.SEED_USERNAME || 'spit-admin';
const PASSWORD = process.env.SEED_PASSWORD;
const ROLE = process.env.SEED_ROLE || 'admin';

if (!PASSWORD) {
  console.error('SEED_PASSWORD is required.');
  console.error('  SEED_PASSWORD="<12+ character password>" node backend/scripts/seed-user.js');
  process.exit(1);
}
if (PASSWORD.length < 12) {
  console.error('SEED_PASSWORD must be at least 12 characters.');
  process.exit(1);
}
if (!['admin', 'staff'].includes(ROLE)) {
  console.error(`SEED_ROLE must be "admin" or "staff" (received "${ROLE}").`);
  process.exit(1);
}

const run = async () => {
  await connectToPostgres();
  await runMigrations();

  const exists = await findUserByUsername(USERNAME);
  if (exists) {
    console.log('User already exists:', USERNAME);
    return;
  }

  const passwordHash = await bcrypt.hash(PASSWORD, 12);
  await createUser({ username: USERNAME, passwordHash, role: ROLE });

  console.log('Created user');
  console.log('Username:', USERNAME);
  console.log('Role:', ROLE);
};

run()
  .catch((error) => {
    console.error('Seed user failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
