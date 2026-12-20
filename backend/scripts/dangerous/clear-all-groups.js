const { confirmDestructive } = require('./_guard');

const YEAR = process.argv[2];
confirmDestructive(`deletes all groups and unassigns every student for year ${YEAR || '(missing year)'}`);

if (!YEAR) {
  console.error('Provide an explicit academic year: node backend/scripts/dangerous/clear-all-groups.js <year>');
  process.exit(1);
}

const { connectToPostgres, withTransaction, closePool } = require('../../db/connection');

const run = async () => {
  await connectToPostgres();
  await withTransaction(async (tx) => {
    const m = await tx.query('SELECT count(*)::int AS cnt FROM portal.group_members WHERE year = $1', [String(YEAR)]);
    const g = await tx.query('DELETE FROM portal.evaluation_groups WHERE year = $1', [String(YEAR)]);
    await tx.query('UPDATE portal.examiners SET manual_assigned = false WHERE year = $1', [String(YEAR)]);
    console.log(`Deleted ${g.rowCount} groups and unassigned ${m.rows[0]?.cnt || 0} students for year ${YEAR}.`);
  }, { year: YEAR });
};

run()
  .catch((err) => {
    console.error('Error clearing groups:', err.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
