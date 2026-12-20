const { confirmDestructive } = require('./_guard');

const YEAR = process.argv[2];
confirmDestructive(`bulk-deletes internship, group and mentor records for year ${YEAR || '(missing year)'}`);

if (!YEAR) {
  console.error('Provide an explicit academic year: node backend/scripts/dangerous/cleanup.js <year>');
  process.exit(1);
}

const { connectToPostgres, withTransaction, closePool } = require('../../db/connection');

const run = async () => {
  await connectToPostgres();
  await withTransaction(async (tx) => {
    const g = await tx.query('DELETE FROM portal.evaluation_groups WHERE year = $1', [String(YEAR)]);
    const e = await tx.query('DELETE FROM portal.examiners WHERE year = $1', [String(YEAR)]);
    const i = await tx.query('DELETE FROM portal.internships WHERE year = $1', [String(YEAR)]);
    console.log(`Deleted ${i.rowCount} internships, ${g.rowCount} groups, ${e.rowCount} examiners for year ${YEAR}.`);
  }, { year: YEAR });
};

run()
  .catch((err) => {
    console.error('Error cleaning database:', err.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
