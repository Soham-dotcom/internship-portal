/**
 * Rules for students' corrections (ROLE_ACCESS_PLAN T7): pure, no database.
 */
const {
  validateStudentEdit, mergePending, parseIsoDate, sameValue,
} = require('../utils/changeRequests');

const current = {
  phone: '9000000001',
  startDate: new Date('2026-01-05T00:00:00Z'),
  endDate: null,
  internshipTitle: 'Data intern',
  companyLocation: 'Pune',
};

describe('parseIsoDate', () => {
  it('accepts real YYYY-MM-DD dates only', () => {
    expect(parseIsoDate('2026-01-05').toISOString()).toBe('2026-01-05T00:00:00.000Z');
    for (const bad of ['2026-02-31', '05-01-2026', '2026/01/05', '', 'tomorrow', '1999-12-31', '2101-01-01', null]) {
      expect(parseIsoDate(bad)).toBeNull();
    }
  });
});

describe('validateStudentEdit', () => {
  it('splits a direct phone change from fields that need approval', () => {
    const result = validateStudentEdit({ phone: ' +91 98765 43210 ', internshipTitle: '  ML   intern ' }, current);
    expect(result.error).toBeUndefined();
    expect(result.direct).toEqual({ phone: '+91 98765 43210' });
    expect(result.requested).toEqual({ internshipTitle: 'ML intern' });
  });

  it('ignores fields a student may not touch', () => {
    const result = validateStudentEdit({
      phone: '9123456789', uid: 'OTHER', companyName: 'X', external_marks: 100, assignedGroup: 'g',
    }, current);
    expect(result.direct).toEqual({ phone: '9123456789' });
    expect(result.requested).toEqual({});
  });

  it('refuses an edit with nothing it may change', () => {
    expect(validateStudentEdit({ uid: 'OTHER' }, current).error).toMatch(/nothing to change/i);
    expect(validateStudentEdit(undefined, current).error).toMatch(/nothing to change/i);
  });

  it('rejects the whole edit if any field is invalid', () => {
    expect(validateStudentEdit({ phone: 'call me', internshipTitle: 'OK' }, current).error).toMatch(/phone/i);
    expect(validateStudentEdit({ startDate: '2026-02-31' }, current).error).toMatch(/start date/i);
    expect(validateStudentEdit({ companyLocation: '   ' }, current).error).toMatch(/company location/i);
    expect(validateStudentEdit({ internshipTitle: 'x'.repeat(201) }, current).error).toMatch(/internship title/i);
  });

  it('refuses an end date before the start date, using the stored start date when only one is sent', () => {
    expect(validateStudentEdit({ endDate: '2026-01-01' }, current).error).toMatch(/end date/i);
    expect(validateStudentEdit({ startDate: '2026-03-01', endDate: '2026-02-01' }, current).error).toMatch(/end date/i);
    expect(validateStudentEdit({ endDate: '2026-05-30' }, current).error).toBeUndefined();
  });

  it('checks against a start date still waiting for approval', () => {
    const pending = { startDate: { from: null, to: new Date('2026-04-01T00:00:00Z') } };
    expect(validateStudentEdit({ endDate: '2026-03-01' }, current, pending).error).toMatch(/end date/i);
  });
});

describe('sameValue', () => {
  it('compares dates by time, treats empty as empty, and trims text', () => {
    expect(sameValue(new Date('2026-01-05T00:00:00Z'), new Date('2026-01-05T00:00:00Z'))).toBe(true);
    expect(sameValue(null, '')).toBe(true);
    expect(sameValue(undefined, null)).toBe(true);
    expect(sameValue('Pune ', 'Pune')).toBe(true);
    expect(sameValue('Pune', 'Mumbai')).toBe(false);
  });
});

describe('mergePending', () => {
  it('records each requested field as old → new', () => {
    const merged = mergePending(undefined, { internshipTitle: 'ML intern' }, current);
    expect(merged).toEqual({ internshipTitle: { from: 'Data intern', to: 'ML intern' } });
  });

  it('adds to an open request and updates fields sent again', () => {
    const open = { internshipTitle: { from: 'Data intern', to: 'ML intern' } };
    const merged = mergePending(open, { internshipTitle: 'AI intern', companyLocation: 'Mumbai' }, current);
    expect(merged).toEqual({
      internshipTitle: { from: 'Data intern', to: 'AI intern' },
      companyLocation: { from: 'Pune', to: 'Mumbai' },
    });
  });

  it('sending the current value withdraws that field', () => {
    const open = { internshipTitle: { from: 'Data intern', to: 'ML intern' } };
    expect(mergePending(open, { internshipTitle: 'Data intern' }, current)).toEqual({});
  });

  it('a value equal to the stored one is not a request', () => {
    expect(mergePending(undefined, { companyLocation: 'Pune' }, current)).toEqual({});
  });
});
