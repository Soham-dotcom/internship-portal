const { createErrorAlerter, maskPath } = require('../utils/errorAlerts');

const setup = (overrides = {}) => {
  const sent = [];
  let clock = Date.parse('2026-11-02T10:00:00Z');
  const alert = createErrorAlerter({
    to: 'ops@example.com',
    send: async (mail) => { sent.push(mail); },
    now: () => clock,
    ...overrides,
  });
  return { alert, sent, advance: (ms) => { clock += ms; } };
};
const MIN = 60 * 1000;
const flush = () => new Promise((r) => setImmediate(r));

describe('error alerts by email', () => {
  it('emails the first occurrence with method, masked path and message', async () => {
    const { alert, sent } = setup();
    alert({ method: 'GET', url: '/api/internships/6ae30f1dceba471f173a0dd6?x=1', message: 'Cannot read properties of undefined' });
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('ops@example.com');
    expect(sent[0].subject).toMatch(/GET \/api\/internships\/:id/);
    expect(sent[0].text).toContain('Cannot read properties of undefined');
    expect(sent[0].text).not.toContain('6ae30f1dceba471f173a0dd6');
  });

  it('sends the same error at most once per 15 minutes, then again after', async () => {
    const { alert, sent, advance } = setup();
    const err = { method: 'POST', url: '/api/groups/generate', message: 'boom' };
    alert(err); alert(err); advance(10 * MIN); alert(err);
    await flush();
    expect(sent).toHaveLength(1);
    advance(6 * MIN); alert(err);
    await flush();
    expect(sent).toHaveLength(2);
    expect(sent[1].text).toMatch(/2 more times since the last alert/);
  });

  it('treats different routes as different errors', async () => {
    const { alert, sent } = setup();
    alert({ method: 'GET', url: '/api/a', message: 'boom' });
    alert({ method: 'GET', url: '/api/b', message: 'boom' });
    await flush();
    expect(sent).toHaveLength(2);
  });

  it('stops at the daily cap so a broken server cannot burn the mail quota', async () => {
    const { alert, sent, advance } = setup({ maxPerDay: 3 });
    for (let i = 0; i < 10; i += 1) alert({ method: 'GET', url: `/api/r${i}`, message: 'x' });
    await flush();
    expect(sent).toHaveLength(3);
    advance(24 * 60 * MIN);
    alert({ method: 'GET', url: '/api/next-day', message: 'x' });
    await flush();
    expect(sent).toHaveLength(4);
  });

  it('does nothing without a recipient, and never throws when sending fails', async () => {
    const quiet = setup({ to: '' });
    quiet.alert({ method: 'GET', url: '/api/a', message: 'x' });
    await flush();
    expect(quiet.sent).toHaveLength(0);

    const failing = createErrorAlerter({ to: 'ops@example.com', send: async () => { throw new Error('SMTP down'); } });
    expect(() => failing({ method: 'GET', url: '/api/a', message: 'x' })).not.toThrow();
    await flush();
  });

  it('masks ids, UIDs and emails in paths', () => {
    expect(maskPath('/api/me/students/2022300001/marks?x=1')).toBe('/api/me/students/:id/marks');
    expect(maskPath('/api/users/asha@example.com')).toBe('/api/users/:email');
  });
});
