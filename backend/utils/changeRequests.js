/**
 * Students' corrections to their own record (ROLE_ACCESS_PLAN T7).
 *
 * The phone number is the student's own contact detail and changes at once.
 * Internship facts go to the office as a change request (old → new per field), so
 * imported data is never silently overwritten by a student. Pure: validation,
 * comparison and merging; the routes do the reads and writes.
 */
const DIRECT_FIELDS = ['phone'];
const APPROVAL_FIELDS = ['startDate', 'endDate', 'internshipTitle', 'companyLocation'];
const DATE_FIELDS = new Set(['startDate', 'endDate']);
const TEXT_MAX = 200;

const LABELS = {
  phone: 'Phone',
  startDate: 'Start date',
  endDate: 'End date',
  internshipTitle: 'Internship title',
  companyLocation: 'Company location',
};

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date in YYYY-MM-DD form (midnight UTC), or null. Rejects 2026-02-31. */
const parseIsoDate = (value) => {
  const match = ISO_DATE.exec(String(value ?? '').trim());
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  if (year < 2000 || year > 2100) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  const roundTrips = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return roundTrips ? date : null;
};

const PHONE_CHARS = /^[0-9+()\-\s]+$/;
const cleanText = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const isEmpty = (value) => value === null || value === undefined || value === '';

/** Equality as a person means it: dates by instant, empty is empty, text trimmed. */
const sameValue = (a, b) => {
  if (isEmpty(a) || isEmpty(b)) return isEmpty(a) && isEmpty(b);
  if (a instanceof Date || b instanceof Date) return new Date(a).getTime() === new Date(b).getTime();
  return cleanText(a) === cleanText(b);
};

/**
 * Validates a student's edit against their stored record (and any request still
 * waiting for approval). Returns { error } or { direct, requested } with clean
 * values. Fields a student may not edit are ignored; one invalid field rejects
 * the whole edit, so nothing half-saves.
 */
const validateStudentEdit = (body, current = {}, pendingFields = {}) => {
  const input = body && typeof body === 'object' ? body : {};
  const direct = {};
  const requested = {};

  if (input.phone !== undefined) {
    const phone = cleanText(input.phone);
    const digits = phone.replace(/\D/g, '').length;
    if (!PHONE_CHARS.test(phone) || digits < 7 || digits > 15) {
      return { error: 'Enter a valid phone number (7 to 15 digits).' };
    }
    direct.phone = phone;
  }

  for (const field of APPROVAL_FIELDS) {
    if (input[field] === undefined) continue;
    if (DATE_FIELDS.has(field)) {
      const date = parseIsoDate(input[field]);
      if (!date) return { error: `${LABELS[field]} must be a real date in the form YYYY-MM-DD.` };
      requested[field] = date;
    } else {
      const text = cleanText(input[field]);
      if (!text || text.length > TEXT_MAX) {
        return { error: `${LABELS[field]} must be 1 to ${TEXT_MAX} characters.` };
      }
      requested[field] = text;
    }
  }

  if (!Object.keys(direct).length && !Object.keys(requested).length) {
    return { error: 'Nothing to change: send at least one field you may edit.' };
  }

  // Compare with what the record will look like if everything is approved.
  const effective = (field) => requested[field] ?? pendingFields?.[field]?.to ?? current[field] ?? null;
  const start = effective('startDate');
  const end = effective('endDate');
  if (start && end && new Date(end) < new Date(start)) {
    return { error: 'The end date cannot be before the start date.' };
  }

  return { direct, requested };
};

/**
 * Folds new requested values into the open request (if any): each field becomes
 * { from: stored value now, to: requested value }. A field sent with its stored
 * value is withdrawn. Returns the merged fields; empty means "no request".
 */
const mergePending = (openFields, requested, current) => {
  const merged = { ...(openFields || {}) };
  for (const [field, value] of Object.entries(requested)) {
    if (sameValue(current[field], value)) {
      delete merged[field];
    } else {
      merged[field] = { from: current[field] ?? null, to: value };
    }
  }
  return merged;
};

module.exports = {
  DIRECT_FIELDS,
  APPROVAL_FIELDS,
  LABELS,
  parseIsoDate,
  sameValue,
  validateStudentEdit,
  mergePending,
};
