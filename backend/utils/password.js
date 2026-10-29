/**
 * Password rules shared by change-password, admin reset and account creation.
 * Length beats complexity rules: a 12+ character passphrase is both stronger and
 * easier to remember than "P@ssw0rd!". Returns an error message, or null if fine.
 *
 * On top of length, guessable passwords are refused (NIST SP 800-63B): all digits,
 * repeats, alphabet/keyboard runs, and passwords that are nothing but well-known
 * or local words (plus digits and symbols): "Password@2026", "Spit@2026intern".
 */
const MIN_LENGTH = 12;
const MAX_LENGTH = 128;

// Words people build "strong" passwords from: the most common ones in breach lists,
// plus words about this college and portal. Lower case, letters only.
const GUESSABLE_WORDS = new Set([
  'password', 'passwd', 'pass', 'word', 'qwerty', 'admin', 'administrator', 'letmein', 'welcome',
  'iloveyou', 'love', 'monkey', 'dragon', 'sunshine', 'princess', 'football', 'cricket', 'baseball',
  'master', 'shadow', 'superman', 'batman', 'trustno', 'hello', 'secret', 'login', 'user', 'test',
  'default', 'change', 'changeme', 'temp', 'temporary', 'guest', 'abc', 'xyz',
  'india', 'mumbai', 'bombay', 'spit', 'sardar', 'patel', 'bhavan', 'bhavans', 'andheri', 'college',
  'student', 'intern', 'internship', 'internships', 'portal', 'evaluator', 'examiner', 'faculty',
  'office', 'placement', 'tpo', 'year', 'summer', 'winter',
]);

// Runs people type without thinking: the alphabet and keyboard rows, both directions.
const RUNS = ['abcdefghijklmnopqrstuvwxyz', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm']
  .flatMap((run) => [run, [...run].reverse().join('')]);

// Look-alike characters, swapped back only between letters ("p@ssw0rd" → "password",
// while "2026" stays digits).
const LOOKALIKES = { '@': 'a', $: 's', 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b' };

/** Can `letters` be cut entirely into guessable words? (word-break, small input) */
const isOnlyWords = (letters, words) => {
  const ok = [true];
  for (let end = 1; end <= letters.length; end += 1) {
    ok[end] = false;
    for (let start = 0; start < end && !ok[end]; start += 1) {
      ok[end] = ok[start] && words.has(letters.slice(start, end));
    }
  }
  return ok[letters.length];
};

const isGuessable = (password, name) => {
  const lower = password.toLowerCase();
  if (/^\d+$/.test(lower.replace(/\s/g, ''))) return true; // dates, phone and roll numbers

  const letters = lower
    .replace(/(?<=[a-z])[@$0134578](?=[a-z])/g, (ch) => LOOKALIKES[ch])
    .replace(/[^a-z]/g, '');
  if (!letters) return false; // only digits and symbols, not all digits: leave to length
  if (/^(.{1,4})\1+$/.test(letters) || /^(.{1,4})\1+$/.test(lower)) return true; // "aaaa…", "abcabc…"
  if (letters.length >= 4 && RUNS.some((run) => run.includes(letters))) return true;

  const words = new Set(GUESSABLE_WORDS);
  String(name || '').toLowerCase().split(/[^a-z]+/).filter((part) => part.length >= 3)
    .forEach((part) => words.add(part));
  RUNS.forEach((run) => {
    for (let i = 0; i + 4 <= run.length; i += 1) words.add(run.slice(i, i + 4));
  });
  return isOnlyWords(letters, words);
};

/** `name` (optional): the person's name, which is guessable too. */
const checkPassword = (password, username = '', { name } = {}) => {
  if (typeof password !== 'string') return 'A password is required.';
  if (password.length < MIN_LENGTH) return `Use at least ${MIN_LENGTH} characters (a short phrase works well).`;
  if (password.length > MAX_LENGTH) return `Use at most ${MAX_LENGTH} characters.`;
  const user = String(username || '').trim().toLowerCase();
  if (user && password.toLowerCase().includes(user)) return 'The password must not contain the username.';
  if (isGuessable(password, name)) {
    return 'That password is too easy to guess. Try a short phrase only you would think of, like "my dog eats mangoes at 7".';
  }
  return null;
};

// bcrypt cost: ~250 ms per hash on a small server, slow enough to hurt guessing.
const BCRYPT_ROUNDS = 12;

module.exports = {
  MIN_LENGTH,
  BCRYPT_ROUNDS,
  checkPassword,
};
