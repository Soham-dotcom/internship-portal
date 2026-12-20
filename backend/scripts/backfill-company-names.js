const path = require('path');
const dotenv = require('dotenv');
const { connectToPostgres, query, closePool } = require('../db/connection');
const { normalizeCompanyName } = require('../utils/companyNormalization');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const YEAR = process.argv[2] || '2025';

const run = async () => {
  await connectToPostgres();
  const { rows } = await query(
    'SELECT id, company_name, standardized_company_name FROM portal.internships WHERE year = $1',
    [String(YEAR)],
  );

  const ids = [];
  const names = [];
  for (const r of rows) {
    const standardized = normalizeCompanyName(r.company_name || '');
    if (r.standardized_company_name !== standardized) {
      ids.push(r.id);
      names.push(standardized);
    }
  }

  if (ids.length > 0) {
    await query(
      `UPDATE portal.internships i
       SET standardized_company_name = u.std, updated_at = now()
       FROM UNNEST($2::text[], $3::text[]) AS u(id, std)
       WHERE i.year = $1 AND i.id = u.id`,
      [String(YEAR), ids, names],
    );
  }

  console.log(`Backfill complete. Updated ${ids.length} records in ${YEAR}.`);
};

run()
  .catch((error) => {
    console.error('Backfill failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
