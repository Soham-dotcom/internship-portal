const path = require('path');
const dotenv = require('dotenv');
const { connectToPostgres, closePool } = require('../db/connection');
const { runMigrations } = require('../db/migrate');
const { verifyDatabaseConstraints } = require('../db/validators');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const apply = process.argv.includes('--apply');

const run = async () => {
  await connectToPostgres();
  if (apply) await runMigrations();
  const report = await verifyDatabaseConstraints();
  console.log('PostgreSQL constraint & RLS verification:', report);
  if (!report.valid) {
    throw new Error(`Missing constraints or RLS disabled: ${report.missingConstraints.join(', ')}`);
  }
};

run()
  .catch((error) => {
    console.error('FAILED:', error.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
