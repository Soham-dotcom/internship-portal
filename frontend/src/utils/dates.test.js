import { localDay } from './dates';

describe('localDay', () => {
  it('shows a moment in time as the calendar day where the user is, not in UTC', () => {
    // 00:30 on 2 Nov in the browser's own time zone is still 1 Nov (or earlier) in UTC east of Greenwich.
    const justAfterMidnight = new Date(2026, 10, 2, 0, 30);
    expect(localDay(justAfterMidnight.toISOString())).toBe('2026-11-02');
  });

  it('returns an empty string for missing or invalid values', () => {
    expect(localDay(null)).toBe('');
    expect(localDay('not a date')).toBe('');
  });
});
