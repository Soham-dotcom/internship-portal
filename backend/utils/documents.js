/**
 * Document checklist (roadmap 8.2): links students submit and the office verifies.
 * Links only, by decision of 2026-10-22, so nothing is stored but the URL.
 *
 * Statuses: missing → submitted → verified | rejected (with a note). The offer
 * letter may already exist from the placement sheet (Internship.documentLink): it
 * shows as "imported" until the student submits a new one.
 */
const DOCUMENTS = [
  { key: 'offerLetter', label: 'Offer letter' },
  { key: 'joiningLetter', label: 'Joining letter' },
  { key: 'completionCertificate', label: 'Completion certificate' },
  { key: 'finalReport', label: 'Final report' },
];
const DOCUMENT_KEYS = DOCUMENTS.map((d) => d.key);
const KEY_SET = new Set(DOCUMENT_KEYS); // a Set, so "__proto__" and friends are never keys
const LABEL = Object.fromEntries(DOCUMENTS.map((d) => [d.key, d.label]));

const isDocumentKey = (key) => KEY_SET.has(key);
const labelOf = (key) => LABEL[key];

/** One student's checklist, in a fixed order, as the student and office see it. */
const presentDocuments = (student) => DOCUMENTS.map(({ key, label }) => {
  const doc = student.documents?.[key];
  if (doc?.link) {
    return {
      key,
      label,
      link: doc.link,
      status: doc.status,
      note: doc.status === 'rejected' ? doc.note || '' : '',
      submittedAt: doc.submittedAt || null,
      reviewedAt: doc.reviewedAt || null,
    };
  }
  if (key === 'offerLetter' && student.documentLink) {
    return {
      key, label, link: student.documentLink, status: 'imported', note: '', submittedAt: null, reviewedAt: null,
    };
  }
  return {
    key, label, link: '', status: 'missing', note: '', submittedAt: null, reviewedAt: null,
  };
});

module.exports = {
  DOCUMENTS,
  DOCUMENT_KEYS,
  isDocumentKey,
  labelOf,
  presentDocuments,
};
