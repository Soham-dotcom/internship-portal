/**
 * The provisioning planner (ROLE_ACCESS_PLAN R4): pure decisions about who gets an
 * account, tested without a database.
 */
const {
  planAccounts, generateTemporaryPassword, toCredentialsCsv,
} = require('../utils/provisioning');

const existing = (users) => new Map(users.map((u) => [u.username, u]));

describe('planAccounts: students', () => {
  it('plans one student account per record, username = UID, linked by UID, this year only', () => {
    const plan = planAccounts({
      kind: 'students',
      year: '2026',
      people: [{ uid: ' 2022300001 ', name: 'Asha', email: 'Asha@Mail.com' }],
      existingByUsername: existing([]),
    });
    expect(plan.toCreate).toEqual([{
      username: '2022300001', role: 'student', link: { uid: '2022300001' },
      name: 'Asha', email: 'asha@mail.com', allowedYears: ['2026'],
    }]);
    expect(plan.problems).toEqual([]);
  });

  it('reports a record without a UID instead of inventing one', () => {
    const plan = planAccounts({
      kind: 'students', year: '2026', people: [{ uid: '', name: 'No Uid' }], existingByUsername: existing([]),
    });
    expect(plan.toCreate).toEqual([]);
    expect(plan.problems).toEqual([{ name: 'No Uid', reason: 'No UID in the record' }]);
  });

  it('creates, but warns about, a student with no email (forgot-password cannot reach them)', () => {
    const plan = planAccounts({
      kind: 'students', year: '2026', people: [{ uid: '2022300009', name: 'Quiet' }], existingByUsername: existing([]),
    });
    expect(plan.toCreate).toHaveLength(1);
    expect(plan.warnings[0]).toMatchObject({ username: '2022300009' });
  });

  it('is idempotent: an existing linked account is counted, not duplicated', () => {
    const plan = planAccounts({
      kind: 'students',
      year: '2026',
      people: [{ uid: '2022300001', name: 'Asha' }],
      existingByUsername: existing([{ _id: 'a', username: '2022300001', role: 'student', link: { uid: '2022300001' }, allowedYears: ['2026'] }]),
    });
    expect(plan.toCreate).toEqual([]);
    expect(plan.alreadyHad).toBe(1);
  });

  it('never takes over an office account that happens to share the username', () => {
    const plan = planAccounts({
      kind: 'students',
      year: '2026',
      people: [{ uid: 'helper', name: 'Clash' }],
      existingByUsername: existing([{ _id: 's', username: 'helper', role: 'staff', allowedYears: [] }]),
    });
    expect(plan.toCreate).toEqual([]);
    expect(plan.problems[0].reason).toMatch(/already exists/);
  });
});

describe('planAccounts: evaluators', () => {
  it('uses the lower-cased email as username and link', () => {
    const plan = planAccounts({
      kind: 'external', year: '2026', people: [{ name: 'Lead', email: ' Lead@Company.com ' }], existingByUsername: existing([]),
    });
    expect(plan.toCreate[0]).toMatchObject({
      username: 'lead@company.com', role: 'external_evaluator', link: { email: 'lead@company.com' }, allowedYears: ['2026'],
    });
  });

  it('a returning evaluator keeps one account and gains the new year', () => {
    const plan = planAccounts({
      kind: 'internal',
      year: '2026',
      people: [{ name: 'Prof', email: 'prof@spit.ac.in' }],
      existingByUsername: existing([{ _id: 'p', username: 'prof@spit.ac.in', role: 'internal_examiner', link: { email: 'prof@spit.ac.in' }, allowedYears: ['2025'] }]),
    });
    expect(plan.toCreate).toEqual([]);
    expect(plan.toAddYear).toEqual(['p']);
    expect(plan.alreadyHad).toBe(1);
  });

  it('reports someone who is an internal examiner and also listed as an external evaluator', () => {
    const plan = planAccounts({
      kind: 'external',
      year: '2026',
      people: [{ name: 'Prof', email: 'prof@spit.ac.in' }],
      existingByUsername: existing([{ _id: 'p', username: 'prof@spit.ac.in', role: 'internal_examiner', link: { email: 'prof@spit.ac.in' }, allowedYears: ['2026'] }]),
    });
    expect(plan.toCreate).toEqual([]);
    expect(plan.problems[0].reason).toMatch(/internal_examiner/);
  });

  it('reports an evaluator with no email', () => {
    const plan = planAccounts({ kind: 'external', year: '2026', people: [{ name: 'X', email: '' }], existingByUsername: existing([]) });
    expect(plan.problems).toEqual([{ name: 'X', reason: 'No email in the record' }]);
  });

  it('collapses duplicates in the source list', () => {
    const plan = planAccounts({
      kind: 'external', year: '2026',
      people: [{ name: 'Lead', email: 'lead@company.com' }, { name: 'Lead again', email: 'LEAD@company.com' }],
      existingByUsername: existing([]),
    });
    expect(plan.toCreate).toHaveLength(1);
  });
});

describe('planAccounts: re-issuing lost temporary passwords', () => {
  const accounts = existing([
    { _id: 'never', username: '2022300001', role: 'student', link: { uid: '2022300001' }, allowedYears: ['2026'], mustChangePassword: true },
    { _id: 'active', username: '2022300002', role: 'student', link: { uid: '2022300002' }, allowedYears: ['2026'], mustChangePassword: false },
  ]);
  const people = [{ uid: '2022300001', name: 'A' }, { uid: '2022300002', name: 'B' }];

  it('only touches accounts that never signed in, and only when asked', () => {
    expect(planAccounts({ kind: 'students', year: '2026', people, existingByUsername: accounts }).toReissue).toEqual([]);
    const plan = planAccounts({ kind: 'students', year: '2026', people, existingByUsername: accounts, reissueUnused: true });
    expect(plan.toReissue.map((u) => u._id)).toEqual(['never']);
  });
});

describe('generateTemporaryPassword', () => {
  it('is 16 characters from an alphabet without look-alikes (0/O/o, 1/l/I)', () => {
    for (let i = 0; i < 200; i += 1) {
      const p = generateTemporaryPassword();
      expect(p).toMatch(/^[A-HJ-NP-Za-km-np-z2-9]{16}$/);
    }
  });

  it('does not repeat', () => {
    const seen = new Set(Array.from({ length: 1000 }, generateTemporaryPassword));
    expect(seen.size).toBe(1000);
  });
});

describe('toCredentialsCsv', () => {
  it('writes a header and one row per account, quoting commas', () => {
    const csv = toCredentialsCsv([{ username: 'u1', password: 'p1', name: 'Patil, Asha', email: 'a@x.com' }]);
    expect(csv.split('\n')).toEqual(['username,temporaryPassword,name,email', 'u1,p1,"Patil, Asha",a@x.com']);
  });

  it('neutralises spreadsheet formulas in names (CSV injection)', () => {
    const csv = toCredentialsCsv([{ username: 'u1', password: 'p1', name: '=HYPERLINK("http://evil")', email: '' }]);
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
  });
});
