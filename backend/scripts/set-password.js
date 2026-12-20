const bcrypt = require('bcryptjs');
const path = require('path');
const dotenv = require('dotenv');
const { connectToPostgres, closePool } = require('../db/connection');
const { findUserByUsername, updateUserAccount } = require('../db/repositories/usersRepo');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const username = process.argv[2];
const newPassword = process.env.NEW_PASSWORD;

if (!username || !newPassword) {
  console.error('Usage: NEW_PASSWORD="<strong password>" node backend/scripts/set-password.js <username>');
  process.exit(1);
}
if (newPassword.length < 12) {
  console.error('NEW_PASSWORD must be at least 12 characters.');
  process.exit(1);
}

const run = async () => {
  await connectToPostgres();
  const user = await findUserByUsername(username);
  if (!user) {
    throw new Error(`No user found with username "${username}".`);
  }

  const passwordHash = await bcrypt.hash(newPassword, 12);
  await updateUserAccount(user._id, {
    passwordHash,
    clearLegacyPassword: true,
    failedLoginAttempts: 0,
    lockUntil: null,
    incTokenVersion: true,
  });

  console.log(`Password updated for "${username}". All their existing sessions are signed out.`);
};

run()
  .catch((error) => {
    console.error('Failed to set password:', error.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
