const { checkPassword } = require('../utils/password');

describe('checkPassword', () => {
  it('accepts a long passphrase', () => {
    expect(checkPassword('correct horse battery staple', 'alice')).toBeNull();
  });

  it('requires at least 12 characters', () => {
    expect(checkPassword('short-pass', 'alice')).toMatch(/12/);
  });

  it('rejects absurdly long input (bcrypt only uses the first 72 bytes)', () => {
    expect(checkPassword('x'.repeat(129), 'alice')).toMatch(/128/);
  });

  it('rejects a password containing the username', () => {
    expect(checkPassword('alice-is-great-2026', 'Alice')).toMatch(/username/);
  });

  it('rejects missing or non-string input', () => {
    expect(checkPassword(undefined, 'alice')).toBeTruthy();
    expect(checkPassword(123456789012, 'alice')).toBeTruthy();
  });
});

describe('checkPassword: well-known and guessable passwords (NIST 800-63B)', () => {
  it.each([
    ['password1234'],
    ['Password@2026'],
    ['P@ssw0rd2026!'],
    ['123456789012'],
    ['aaaaaaaaaaaa'],
    ['abcabcabcabc'],
    ['qwertyuiop12'],
    ['qwerty123456'],
    ['iloveyou2026'],
    ['Spit@2026intern'],
    ['spitinternship2026'],
    ['welcome@12345'],
    ['changeme12345'],
    ['abcdefghijkl'],
    ['987654321098'],
  ])('rejects %p', (password) => {
    expect(checkPassword(password, '2022300001')).toMatch(/too easy to guess/);
  });

  it.each([
    ['correct horse battery staple'],
    ['my dog eats mangoes at 7'],
    ['Data pipeline intern at Acme'],
    ['purple-tiger-river-42'],
    ['spit library is quiet at noon'],
  ])('accepts %p', (password) => {
    expect(checkPassword(password, '2022300001')).toBeNull();
  });

  it('treats the person\'s own name as guessable', () => {
    expect(checkPassword('AshaPatil2026!', '2022300001', { name: 'Asha Patil' })).toMatch(/too easy to guess/);
    expect(checkPassword('asha likes long walks', '2022300001', { name: 'Asha Patil' })).toBeNull();
  });
});
