const path = require('path');
const dotenv = require('dotenv');
const { connectToPostgres, ensureAcademicYear, closePool } = require('../db/connection');
const { runMigrations } = require('../db/migrate');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const YEAR = process.argv[2];

const run = async () => {
  if (!YEAR) throw new Error('YEAR argument required (e.g. node backend/scripts/init-year.js 2027)');
  await connectToPostgres();
  await runMigrations();
  await ensureAcademicYear(YEAR);
  console.log(`Initialized academic year ${YEAR} in PostgreSQL (portal.academic_years).`);
};

run()
  .catch((error) => {
    console.error('Init year failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
