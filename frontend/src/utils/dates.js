/**
 * A moment in time (createdAt, publishedAt…) as YYYY-MM-DD in the user's own time zone.
 * Slicing the ISO string gives the UTC day, which in India shows anything done before
 * 5:30 am as the previous day. (Plain calendar dates such as deadlines are stored as
 * UTC midnight and are correctly shown by slicing; don't use this for those.)
 */
export const localDay = (value) => {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
