import axios from 'axios';
import { clearAuthSession, loginUrl } from '../auth/session';
import { dismissToast, promptDialog, toast } from '../ui/feedback';

const normalizeApiBaseUrl = (value) => {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  return raw.endsWith('/api') ? raw : `${raw}/api`;
};

const DEFAULT_API_BASE = 'http://localhost:5000/api';
const API_BASE_URL = normalizeApiBaseUrl(process.env.REACT_APP_API_URL) || DEFAULT_API_BASE;
// The backend runs on Render's free tier, which sleeps when idle; the first request
// after a sleep can take 30-60s. A shorter timeout made a cold start look like an outage.
const API_TIMEOUT_MS = Number(process.env.REACT_APP_API_TIMEOUT_MS) || 60000;
const SLOW_REQUEST_MS = 4000;

if (process.env.NODE_ENV === 'production' && !process.env.REACT_APP_API_URL) {
  console.warn('[config] REACT_APP_API_URL is not set; using localhost fallback.');
}

const axiosInstance = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
    // The server refuses cookie-authenticated writes without this header (CSRF check):
    // another site can't add it without a CORS preflight, which the API refuses.
    'X-CSRF-Protection': '1',
  },
  // Send the httpOnly session cookie. With the Vercel /api rewrite the API is same-origin.
  withCredentials: true,
  timeout: API_TIMEOUT_MS,
});

// "Server is waking up" notice: shown while any request has been pending for a few
// seconds, removed as soon as all slow requests have finished.
let slowPending = 0;
let slowToastId = null;
const markSlow = () => {
  slowPending += 1;
  if (slowToastId === null) {
    slowToastId = toast.info('The server is waking up. This can take up to a minute after a quiet period, so please wait…', 0);
  }
};
const settle = (config) => {
  if (!config) return;
  clearTimeout(config.slowTimer);
  if (config.wasSlow) {
    slowPending -= 1;
    if (slowPending === 0 && slowToastId !== null) {
      dismissToast(slowToastId);
      slowToastId = null;
    }
  }
};

axiosInstance.interceptors.request.use((config) => {
  // Reset: a retried request is a copy of its original config.
  config.wasSlow = false;
  config.slowTimer = setTimeout(() => {
    config.wasSlow = true;
    markSlow();
  }, SLOW_REQUEST_MS);
  return config;
});

axiosInstance.interceptors.response.use(
  (response) => {
    settle(response.config);
    return response;
  },
  async (error) => {
    settle(error?.config);
    if (!error?.response) {
      error.message = error?.code === 'ECONNABORTED'
        ? 'The server took too long to respond. Please try again in a moment.'
        : 'Network error. Please check your connection or try again.';
    }
    // Locked year or locked marks: an admin may proceed by giving a reason, which the
    // server records in the audit log. Ask once, then retry the very same request.
    if (error?.response?.status === 423 && error.response.data?.requiresReason && !error.config?.lockRetried) {
      const reason = await promptDialog({
        title: 'This data is locked',
        message: `${error.response.data.message}`,
        label: 'Reason for this change',
        placeholder: 'e.g. Evaluator corrected their sheet',
        confirmLabel: 'Change anyway',
        minLength: 5,
      });
      if (reason) {
        const retry = { ...error.config, lockRetried: true };
        retry.headers['X-Lock-Override-Reason'] = encodeURIComponent(reason);
        return axiosInstance(retry);
      }
      error.response.data.message = 'Cancelled. Nothing was changed.';
    }
    // A temporary password must be changed first (also covers a stale stored flag).
    if (error?.response?.status === 403 && error.response.data?.code === 'PASSWORD_CHANGE_REQUIRED'
      && window.location.pathname !== '/account') {
      window.location.href = '/account?first=1';
    }
    if (error?.response?.status === 401) {
      clearAuthSession();
      if (window.location.pathname !== '/login') {
        // Explain why, and come back to the same page after signing in again.
        window.location.href = loginUrl('expired', window.location.pathname + window.location.search);
      }
    }
    return Promise.reject(error);
  }
);

export { axiosInstance };

// Auth endpoints
export const getAuthConfig = () => {
  return axiosInstance.get('/auth/config');
};

export const login = (payload) => {
  return axiosInstance.post('/auth/login', payload);
};

export const logout = () => axiosInstance.post('/auth/logout');
export const changePassword = (currentPassword, newPassword) => axiosInstance.post('/auth/change-password', { currentPassword, newPassword });

// Account administration (admin only on the server)
export const listUsers = (params) => axiosInstance.get('/users', { params });
export const provisionAccounts = (kind, reissueUnused = false) => axiosInstance.post('/users/provision', { kind, reissueUnused });
export const forgotPassword = (username) => axiosInstance.post('/auth/forgot-password', { username });
export const resetPassword = (token, newPassword) => axiosInstance.post('/auth/reset-password', { token, newPassword });

// ---- Students and evaluators (/me): docs/API_ROLES.md
export const getMe = () => axiosInstance.get('/me');
export const getMyInternship = () => axiosInstance.get('/me/internship');
export const updateMyInternship = (changes) => axiosInstance.patch('/me/internship', changes);
export const getMyWeeklyReports = () => axiosInstance.get('/me/weekly-reports');
export const saveMyWeeklyReport = (week, summary, link) => axiosInstance.put(`/me/weekly-reports/${week}`, { summary, link });
export const getMyDocuments = () => axiosInstance.get('/me/documents');
export const submitMyDocument = (key, link) => axiosInstance.put(`/me/documents/${key}`, { link });
export const getMyResults = () => axiosInstance.get('/me/results');
export const getMyProgress = () => axiosInstance.get('/me/progress');
export const getMyNotices = () => axiosInstance.get('/me/notices');
export const getMyGroups = () => axiosInstance.get('/me/groups');
export const downloadMyRoster = (groupId) => axiosInstance.get(`/me/groups/${groupId}/roster`, { responseType: 'blob' });
export const saveStudentMarks = (uid, marks) => axiosInstance.put(`/me/students/${encodeURIComponent(uid)}/marks`, marks);
export const submitGroupMarks = (groupId) => axiosInstance.post(`/me/groups/${groupId}/submit`);

// ---- Office: queues, results, cycle tools
export const getChangeRequests = (status = 'pending') => axiosInstance.get('/change-requests', { params: { status } });
export const approveChangeRequest = (id) => axiosInstance.post(`/change-requests/${id}/approve`);
export const rejectChangeRequest = (id, note) => axiosInstance.post(`/change-requests/${id}/reject`, { note });
export const getDocumentQueue = (status = 'submitted') => axiosInstance.get('/documents', { params: { status } });
export const verifyDocument = (studentId, key, link) => axiosInstance.post(`/documents/${studentId}/${key}/verify`, { link });
export const rejectDocument = (studentId, key, link, note) => axiosInstance.post(`/documents/${studentId}/${key}/reject`, { link, note });
export const getResultSheet = (branch) => axiosInstance.get('/results', { params: branch ? { branch } : {} });
export const downloadResultSheet = (branch) => axiosInstance.get('/results/export', { params: branch ? { branch } : {}, responseType: 'blob' });
export const publishResults = (published) => axiosInstance.post('/year-settings/publish-results', { published })
  .then((res) => { invalidateYearSettingsClientCache(); return res; });
export const saveDeadlines = (deadlines) => axiosInstance.put('/year-settings/deadlines', { deadlines })
  .then((res) => { invalidateYearSettingsClientCache(); return res; });
export const getCycleDashboard = (params) => axiosInstance.get('/dashboard', { params });
export const getDashboardOverview = () => axiosInstance.get('/dashboard/overview');
export const previewReminders = (groups) => axiosInstance.get('/reminders/preview', { params: { groups: groups.join(',') } });
export const sendReminders = (groups) => axiosInstance.post('/reminders/send', { groups });
export const getReminderBatch = (id) => axiosInstance.get(`/reminders/batches/${id}`);
export const getNotices = () => axiosInstance.get('/notices');
export const createNotice = (notice) => axiosInstance.post('/notices', notice);
export const archiveNotice = (id) => axiosInstance.post(`/notices/${id}/archive`);
export const reopenGroupMarks = (groupId, field) => axiosInstance.post(`/groups/${groupId}/reopen-marks`, { field });
export const createUser = (data) => axiosInstance.post('/users', data);
export const updateUser = (id, data) => axiosInstance.patch(`/users/${id}`, data);
export const resetUserPassword = (id, newPassword) => axiosInstance.post(`/users/${id}/reset-password`, { newPassword });

// Internships endpoints
export const getInternships = (filters = {}) => {
  const params = new URLSearchParams();
  Object.keys(filters).forEach(key => {
    if (filters[key]) {
      params.append(key, filters[key]);
    }
  });
  return axiosInstance.get('/internships', { params });
};

// Lightweight list projection: omits multi-KB weekly report essays while keeping counts & joined group names.
export const getInternshipsList = () => axiosInstance.get('/internships', { params: { view: 'list' } });

export const getInternshipById = (id) => {
  return axiosInstance.get(`/internships/${id}`);
};

export const createInternship = (data) => {
  return axiosInstance.post('/internships', data);
};

export const updateInternship = (id, data) => {
  return axiosInstance.put(`/internships/${id}`, data);
};

export const updateMarks = (id, marks) => axiosInstance.put(`/internships/${id}/marks`, marks);

// Audit trail
export const getAuditLogs = (params) => axiosInstance.get('/audit-logs', { params });
export const getAuditActions = () => axiosInstance.get('/audit-logs/actions');
export const getStudentHistory = (id) => axiosInstance.get(`/internships/${id}/history`);

// Exports built in the browser are reported to the audit log. Fire-and-forget: a
// failure to record must never block someone from getting their file.
export const recordExport = (kind, rows) => axiosInstance.post('/audit-logs/export', { kind, rows }).catch(() => {});

// Year and marks locks (changes are admin only on the server)
let yearSettingsMemo = { expiresAt: 0, promise: null };
export const invalidateYearSettingsClientCache = () => {
  yearSettingsMemo = { expiresAt: 0, promise: null };
};
export const getYearSettings = () => axiosInstance.get('/year-settings');
export const getYearSettingsCached = () => {
  const now = Date.now();
  if (yearSettingsMemo.promise && yearSettingsMemo.expiresAt > now) {
    return yearSettingsMemo.promise;
  }
  const p = axiosInstance.get('/year-settings').catch((err) => {
    invalidateYearSettingsClientCache();
    throw err;
  });
  yearSettingsMemo = { expiresAt: now + 30000, promise: p };
  return p;
};
export const lockYear = (reason) => axiosInstance.post('/year-settings/lock', { reason })
  .then((res) => { invalidateYearSettingsClientCache(); return res; });
export const unlockYear = (reason) => axiosInstance.post('/year-settings/unlock', { reason })
  .then((res) => { invalidateYearSettingsClientCache(); return res; });
export const setMarksLock = (field, locked, reason) => axiosInstance.put('/year-settings/marks-locks', { field, locked, reason })
  .then((res) => { invalidateYearSettingsClientCache(); return res; });
export const setWeekOpen = (week, open) => axiosInstance.put('/year-settings/open-weeks', { week, open })
  .then((res) => { invalidateYearSettingsClientCache(); return res; });

// Recycle Bin (admin only on the server)
export const getRecycleBin = () => axiosInstance.get('/internships/recycle-bin');
export const restoreStudent = (id) => axiosInstance.post(`/internships/${id}/restore`);
export const deleteStudentPermanently = (id) => axiosInstance.delete(`/internships/${id}/permanent`);

export const deleteInternship = (id) => {
  return axiosInstance.delete(`/internships/${id}`);
};

// Upload endpoints
export const parseExcelFile = (file) => {
  const formData = new FormData();
  formData.append('file', file);
  return axiosInstance.post('/upload/excel', formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });
};

export const importInternships = (data) => {
  return axiosInstance.post('/upload/import', data);
};

// Evaluation Matrix upload endpoints
export const uploadMeetingAttendance = (file) => {
  const formData = new FormData();
  formData.append('file', file);
  return axiosInstance.post('/upload/evaluation/meeting-attendance', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
};

export const uploadWeeklyReports = (file, weeks = 8) => {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('weeks', String(weeks));
  return axiosInstance.post('/upload/evaluation/weekly-reports', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
};

export const uploadFinalReport = (file) => {
  const formData = new FormData();
  formData.append('file', file);
  return axiosInstance.post('/upload/evaluation/final-report', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
};

export const uploadExternalMarks = (file) => {
  const formData = new FormData();
  formData.append('file', file);
  return axiosInstance.post('/upload/evaluation/external-marks', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
};

export const uploadExternalVivaMarks = (file) => {
  const formData = new FormData();
  formData.append('file', file);
  return axiosInstance.post('/upload/evaluation/external-viva-marks', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
};

export const uploadInternalVivaMarks = (file) => {
  const formData = new FormData();
  formData.append('file', file);
  return axiosInstance.post('/upload/evaluation/internal-viva-marks', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
};

// Analytics endpoints
export const getSummaryStats = () => {
  return axiosInstance.get('/internships/stats/summary');
};

export const getAnalyticsSummary = () => axiosInstance.get('/analytics/overview');

export const getTechDistribution = () => {
  return axiosInstance.get('/analytics/tech-distribution');
};

export const getCompanyAnalytics = () => {
  return Promise.all([
    axiosInstance.get('/analytics/companies'),
    axiosInstance.get('/analytics/companies/branches'),
  ]).then(([companies, branches]) => ({
    data: {
      success: true,
      data: {
        companies: companies.data.data,
        branches: branches.data.data,
      },
    },
  }));
};

// Groups endpoints
export const generateGroups = (data) => {
  return axiosInstance.post('/groups/generate', data);
};

export const getGroups = () => {
  return axiosInstance.get('/groups/list');
};

export const getGroupById = (id) => {
  return axiosInstance.get(`/groups/${id}`);
};

// Mentor endpoints
export const updateMentorMetrics = (id, metrics) => {
  return axiosInstance.put(`/mentor/${id}/performance`, metrics);
};

export const addAttendance = (id, attendance) => {
  return axiosInstance.post(`/mentor/${id}/attendance`, attendance);
};

// Mentor directory management (manual add/edit)
export const listMentorDirectory = (type = 'external') => {
  return axiosInstance.get('/mentors', { params: { type } });
};

export const createMentor = (type, mentor) => {
  return axiosInstance.post('/mentors', { type, ...mentor });
};

export const updateMentor = (type, id, mentor) => {
  return axiosInstance.put(`/mentors/${id}`, { type, ...mentor });
};

// Download template
export const downloadTemplate = () => {
  const templateData = {
    columns: ['Email', 'Name', 'UID', 'Branch', 'Internship Type', 'Company Name', 'External Mentor Name', 'Start Date', 'End Date', 'Document Link', 'Status', 'Internship Title'],
    sample: ['student@spit.ac.in', 'John Doe', '2021300001', 'COMPS', 'Off-Campus', 'Google', 'Mentor Name', '2024-01-01', '2024-06-30', 'https://drive.google.com', 'pending', '50000', 'Software Engineer']
  };
  return Promise.resolve({ data: templateData });
};

// Export groups to Excel
export const exportGroups = (groups) => {
  return Promise.resolve({
    data: {
      success: true,
      message: 'Groups exported successfully'
    }
  });
};

// Import data from Excel
// Student import: always preview first, then apply the same rows.
export const previewImport = (internships, mode) => axiosInstance.post('/upload/import', { internships, mode, dryRun: true });
export const applyImport = (internships, mode, acceptErrors) => axiosInstance.post('/upload/import', { internships, mode, acceptErrors });
export const getLatestImport = () => axiosInstance.get('/upload/import/latest');
export const undoImport = (batchId) => axiosInstance.post(`/upload/import/${batchId}/undo`);

// External Mentor upload endpoints
export const importExternalMentors = (mentors) => {
  return axiosInstance.post('/upload/mentors', { mentors });
};

export const getExternalMentors = () => {
  return axiosInstance.get('/upload/mentors');
};

export const downloadExternalMentorTemplate = () => {
  return axiosInstance.get('/upload/external-mentor-template', {
    responseType: 'blob'
  });
};

// Internal Mentor upload endpoints
export const importInternalMentors = (mentors) => {
  return axiosInstance.post('/upload/internal-mentors', { mentors });
};

export const getInternalMentors = () => {
  return axiosInstance.get('/upload/internal-mentors');
};

export const downloadInternalMentorTemplate = () => {
  return axiosInstance.get('/upload/internal-mentor-template', {
    responseType: 'blob'
  });
};

// Legacy mentor endpoints (for backward compatibility)
export const importMentors = (mentors) => {
  return importExternalMentors(mentors);
};

export const getMentors = () => {
  return getExternalMentors();
};

export const downloadMentorTemplate = () => {
  return downloadExternalMentorTemplate();
};

// Health check
export const healthCheck = () => {
  return axiosInstance.get('/health');
};

// Weekly report viewer
export const getWeeklyReports = (weeks = 8) => {
  return axiosInstance.get('/internships/weekly-reports', { params: { weeks } });
};

// Evaluation overview
export const getEvaluationOverview = () => {
  return axiosInstance.get('/internships/evaluation-overview');
};

// Evaluation settings
export const getEvaluationSettings = () => {
  return axiosInstance.get('/evaluation-settings');
};

export const updateEvaluationSettings = (payload) => {
  return axiosInstance.put('/evaluation-settings', payload);
};

export default axiosInstance;
