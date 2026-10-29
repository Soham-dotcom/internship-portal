/**
 * Everything under /api that needs a signed-in user, in one place, so the
 * production server and the tests mount exactly the same chain.
 *
 * Order matters:
 *   authRequired            who is calling (token + a fresh read of the account)
 *   requirePasswordChanged  a temporary password must be replaced first
 *   requireYearAccess       may they open this academic year?
 *   restrictSelfService     students and evaluators: /api/me only (default deny)
 *   enforceYearLock         a locked year is read-only (admins override with a reason)
 *   routers
 *
 * The gate runs before the lock check so a refused student never costs a database read.
 */
const { requireYearAccess, restrictSelfService, requirePasswordChanged } = require('../middleware/auth');
const { enforceYearLock } = require('../middleware/locks');

const OFFICE_ROUTERS = [
  { path: '/internships', router: require('./internships') },
  { path: '/upload', router: require('./upload') },
  { path: '/analytics', router: require('./analytics') },
  { path: '/groups', router: require('./groups') },
  { path: '/mentor', router: require('./mentor-edit') },
  { path: '/send-mail', router: require('./send-mail') },
  { path: '/mentors', router: require('./mentors') },
  { path: '/mail-draft', router: require('./mail-draft') },
  { path: '/sender-emails', router: require('./sender-emails') },
  { path: '/evaluation-settings', router: require('./evaluation-settings') },
  { path: '/year-settings', router: require('./year-settings') },
  { path: '/audit-logs', router: require('./audit-logs') },
  { path: '/users', router: require('./users') },
  { path: '/change-requests', router: require('./change-requests') },
  { path: '/documents', router: require('./documents') },
  { path: '/results', router: require('./results') },
  { path: '/notices', router: require('./notices') },
  { path: '/dashboard', router: require('./dashboard') },
  { path: '/reminders', router: require('./reminders') },
];

const mountProtectedApi = (app, { authRequired }) => {
  app.use('/api', authRequired);
  app.use('/api', requirePasswordChanged);
  app.use('/api', requireYearAccess);
  app.use('/api', restrictSelfService);
  app.use('/api', enforceYearLock);

  // Self-service area: the only place students and evaluators may go.
  app.use('/api/me', require('./me'));

  for (const { path, router } of OFFICE_ROUTERS) {
    app.use(`/api${path}`, router);
  }
};

module.exports = { mountProtectedApi, OFFICE_ROUTERS };
