/**
 * Bulk account provisioning for students and evaluators (ROLE_ACCESS_PLAN R4).
 *
 * planAccounts is pure: given the year's people and the accounts that already
 * exist, it decides what to create, what to leave alone and what to report. The
 * route (routes/users.js) does the reads, hashing and writes around it.
 */
const crypto = require('crypto');

const KINDS = {
  students: { role: 'student', key: 'uid' },
  internal: { role: 'internal_examiner', key: 'email' },
  external: { role: 'external_evaluator', key: 'email' },
};

// No look-alikes (0/O/o, 1/l/I): the office reads these out or prints them.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const TEMP_PASSWORD_LENGTH = 16; // 55^16 ≈ 2^92: far beyond guessing, at any hash speed

/** Random temporary password; crypto.randomInt is unbiased, unlike Math.random(). */
const generateTemporaryPassword = () => Array.from(
  { length: TEMP_PASSWORD_LENGTH },
  () => ALPHABET[crypto.randomInt(ALPHABET.length)],
).join('');

const clean = (value) => String(value ?? '').trim();

/**
 * @param {object} args
 * @param {'students'|'internal'|'external'} args.kind
 * @param {string} args.year
 * @param {Array<{uid?, name?, email?}>} args.people   the year's students or evaluators
 * @param {Map<string, object>} args.existingByUsername existing accounts, keyed by lower-case username
 * @param {boolean} [args.reissueUnused]  new temporary passwords for accounts never used
 */
const planAccounts = ({ kind, year, people, existingByUsername, reissueUnused = false }) => {
  const { role, key } = KINDS[kind];
  const plan = {
    toCreate: [], toAddYear: [], toReissue: [], alreadyHad: 0, problems: [], warnings: [],
  };
  const seen = new Set();

  for (const person of people) {
    const name = clean(person.name);
    const email = clean(person.email).toLowerCase();
    const id = key === 'uid' ? clean(person.uid) : email;

    if (!id) {
      plan.problems.push({ name, reason: key === 'uid' ? 'No UID in the record' : 'No email in the record' });
      continue;
    }
    if (seen.has(id)) continue; // the same person listed twice
    seen.add(id);

    // Keyed lower-case by the caller, so "Prof@x.com" and "prof@x.com" are one person.
    const account = existingByUsername.get(id.toLowerCase());
    if (account) {
      const sameLink = account.role === role && clean(account.link?.[key]).toLowerCase() === id.toLowerCase();
      if (!sameLink) {
        // Never take over someone else's account, office or otherwise.
        plan.problems.push({ name, username: id, reason: `An account "${id}" already exists (role ${account.role})` });
        continue;
      }
      plan.alreadyHad += 1;
      if (!(account.allowedYears || []).map(String).includes(String(year))) plan.toAddYear.push(account._id);
      if (reissueUnused && account.mustChangePassword) plan.toReissue.push(account);
      continue;
    }

    plan.toCreate.push({
      username: id,
      role,
      link: { [key]: id },
      name,
      email,
      allowedYears: [String(year)],
    });
    if (!email) {
      plan.warnings.push({ name, username: id, reason: 'No email on record, so "forgot password" cannot reach them' });
    }
  }

  return plan;
};

/**
 * One CSV cell. A leading = + - @ (or tab / CR) makes Excel treat the cell as a
 * formula, so names from imported sheets are prefixed with ' (CSV injection).
 */
const csvCell = (value) => {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const toCredentialsCsv = (rows) => [
  'username,temporaryPassword,name,email',
  ...rows.map((r) => [r.username, r.password, r.name, r.email].map(csvCell).join(',')),
].join('\n');

module.exports = {
  KINDS,
  planAccounts,
  generateTemporaryPassword,
  toCredentialsCsv,
};
