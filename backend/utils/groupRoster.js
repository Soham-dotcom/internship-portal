/**
 * The Excel roster for one evaluation group: the file evaluators get by email
 * (routes/send-mail.js) and can download themselves (GET /api/me/groups/:id/roster).
 * Expects a group with students and both mentors populated.
 */
const xlsx = require('xlsx');

function buildGroupExcelBuffer(group) {
  const internalMentorName = group.internalMentor?.name || 'Not Assigned';
  const externalMentorName = group.externalMentor?.name || 'Not Assigned';
  const externalMentorEmail = group.externalMentor?.email || '';
  const externalMentorPhone = group.externalMentor?.phone || '';

  // Keep the sheet aligned with existing export conventions.
  const sheetData = (group.students || []).map((student) => ({
    'Student Name': student.name || '',
    'UID': student.uid || '',
    'Branch': student.branch || '',
    'Institute Email': student.email || '',
    'Student Phone': student.phone || '',
    'Internal Mentor Name': internalMentorName,
    'External Mentor Name': externalMentorName,
    'External Mentor Email': externalMentorEmail,
    'External Mentor Phone': externalMentorPhone,
  }));

  const ws = xlsx.utils.json_to_sheet(sheetData);
  ws['!cols'] = [
    { wch: 25 },
    { wch: 12 },
    { wch: 15 },
    { wch: 30 },
    { wch: 15 },
    { wch: 22 },
    { wch: 22 },
    { wch: 30 },
    { wch: 18 },
  ];

  const wb = xlsx.utils.book_new();
  const sheetName = (group.name || 'Group').substring(0, 31);
  xlsx.utils.book_append_sheet(wb, ws, sheetName);

  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = { buildGroupExcelBuffer };
