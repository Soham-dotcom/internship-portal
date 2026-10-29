/**
 * The login response no longer carries the token (it's only in the httpOnly cookie).
 * Tests that call APIs with a Bearer header read it from Set-Cookie instead.
 */
const { SESSION_COOKIE } = require('../utils/sessionCookie');

const tokenOf = (res) => {
  const cookie = (res.headers['set-cookie'] || []).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  return cookie ? cookie.split(';')[0].slice(SESSION_COOKIE.length + 1) : undefined;
};

module.exports = { tokenOf };
