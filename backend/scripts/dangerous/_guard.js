const path = require('path');
const dotenv = require('dotenv');

const confirmDestructive = (description) => {
  dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
  dotenv.config({ path: path.resolve(__dirname, '../../.env') });

  const token = process.env.I_UNDERSTAND_THIS_DELETES_DATA;
  const target = process.env.DATABASE_URL || (process.env.PGHOST ? `${process.env.PGHOST}:${process.env.PGPORT || 5432}/${process.env.PGDATABASE}` : '');
  const safeTarget = target.replace(/\/\/[^@]*@/, '//<credentials>@') || '(no DATABASE_URL / PGHOST set)';

  if (token !== 'yes') {
    console.error('');
    console.error('  REFUSING TO RUN — this script permanently deletes data.');
    console.error('');
    console.error(`  Action : ${description}`);
    console.error(`  Target : ${safeTarget}`);
    console.error('');
    console.error('  Take a backup first (`npm run backup`), then re-run with:');
    console.error('');
    console.error('    I_UNDERSTAND_THIS_DELETES_DATA=yes node <script> [year]');
    console.error('');
    process.exit(1);
  }

  console.warn('');
  console.warn(`  Running destructive script: ${description}`);
  console.warn(`  Target: ${safeTarget}`);
  console.warn('');
};

module.exports = { confirmDestructive };
