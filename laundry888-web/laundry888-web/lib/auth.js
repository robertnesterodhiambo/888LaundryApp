// Passwords (scrypt), login sessions (cookie + database) and access checks.
import { scrypt, randomBytes, randomInt, timingSafeEqual, createHash } from 'node:crypto';
export const hashToken = (t) => createHash('sha256').update(t).digest('hex');

const COOKIE = 'sid';
const SESSION_DAYS = 30;

// Password hashing runs on a background thread (async scrypt), so one login never freezes the server.
const scryptAsync = (pw, salt, len) => new Promise((ok, fail) => scrypt(pw, salt, len, (e, key) => (e ? fail(e) : ok(key))));

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export async function checkPassword(pw, stored) {
  const [kind, saltHex, hashHex] = String(stored).split('$');
  if (kind !== 'scrypt' || !saltHex || !hashHex) return false;
  const want = Buffer.from(hashHex, 'hex');
  const got = await scryptAsync(pw, Buffer.from(saltHex, 'hex'), want.length);
  return timingSafeEqual(want, got);
}

/** Returns an error message, or '' if the password is acceptable. */
export function passwordProblem(pw, { username = '', name = '' } = {}) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Use at least 8 characters.';
  if (pw.length > 200) return 'That password is too long.';
  if (/^\d+$/.test(pw)) return "A password can't be only numbers.";
  const low = pw.toLowerCase();
  if ((username && low.includes(username.toLowerCase())) || (name && name.length > 2 && low.includes(name.toLowerCase())))
    return "Don't use your name or phone number in the password.";
  if (['password', 'password1', '12345678', 'qwertyui', 'laundry1'].includes(low)) return 'That password is too easy to guess.';
  return '';
}

const tokenHash = (t) => createHash('sha256').update(t).digest('hex');

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookieAttrs(maxAgeSeconds) {
  const secure = process.env.COOKIE_SECURE === '1' ? '; Secure' : '';
  return `; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

export function startSession(db, res, userId) {
  const token = randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400e3).toISOString();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(tokenHash(token), userId, expires);
  res.setHeader('Set-Cookie', `${COOKIE}=${token}${cookieAttrs(SESSION_DAYS * 86400)}`);
}

export function endSession(db, req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(tokenHash(token));
  res.setHeader('Set-Cookie', `${COOKIE}=${cookieAttrs(0)}`);
}

/** Middleware: puts the logged-in user (or null) on req.user. */
export function loadUser(db) {
  const q = db.prepare(`SELECT u.id, u.username, u.role, u.name, c.id AS customer_id, s.token AS session, s.archive_until
    FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.user_id = u.id
    WHERE s.token = ? AND s.expires_at > ? AND u.active = 1`);
  return (req, _res, next) => {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    req.user = token ? q.get(tokenHash(token), new Date().toISOString()) || null : null;
    next();
  };
}

export const isStaff = (u) => !!u && (u.role === 'staff' || u.role === 'owner');

export function requireCustomer(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please log in.' });
  if (!req.user.customer_id) return res.status(403).json({ error: 'This page is for customers.' });
  next();
}
export function requireStaff(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please log in.' });
  if (!isStaff(req.user)) return res.status(403).json({ error: 'Staff only.' });
  next();
}
export function requireOwner(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please log in.' });
  if (req.user.role !== 'owner') return res.status(403).json({ error: 'Only the owner can do this.' });
  next();
}

// ---------- the Root_Admin login, which opens Deleted orders ----------
export const ROOT_ADMIN = 'Root_Admin';
const ARCHIVE_MINUTES = 15;

/** Creates Root_Admin, or gives it the new password when ROOT_ADMIN_PASSWORD was changed. Runs at every start. */
export async function ensureRootAdmin(db, password = process.env.ROOT_ADMIN_PASSWORD) {
  const row = db.prepare('SELECT password_hash FROM super_admins WHERE username = ?').get(ROOT_ADMIN);
  if (!password) return !!row;
  if (row && await checkPassword(password, row.password_hash)) return true;
  db.prepare(`INSERT INTO super_admins (username, password_hash, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at`)
    .run(ROOT_ADMIN, await hashPassword(password), new Date().toISOString());
  db.exec('UPDATE sessions SET archive_until = NULL');
  return true;
}

/** Checks the Root_Admin login and opens Deleted orders for this one login, for a few minutes. */
export async function openArchive(db, user, username, password) {
  const row = db.prepare('SELECT password_hash FROM super_admins WHERE username = ?').get(username);
  if (!row || !await checkPassword(password, row.password_hash)) return false;
  db.prepare('UPDATE sessions SET archive_until = ? WHERE token = ?')
    .run(new Date(Date.now() + ARCHIVE_MINUTES * 60e3).toISOString(), user.session);
  return true;
}
export const closeArchive = (db, user) => db.prepare('UPDATE sessions SET archive_until = NULL WHERE token = ?').run(user.session);

export function requireArchive(req, res, next) {
  if (!(req.user?.archive_until > new Date().toISOString())) return res.status(423).json({ error: 'Enter the Root_Admin login to see deleted orders.' });
  next();
}

/** Blocks cross-site form posts: every change must come from our own pages' fetch() calls. */
export function sameOriginOnly(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'fetch') return res.status(403).json({ error: 'Blocked request.' });
  next();
}

/** Counts attempts per key in a time window (password guessing, spam bookings). */
const fails = new Map();
export function tooManyTries(key, max = 8, windowMs = 15 * 60e3) {
  const f = fails.get(key);
  if (!f) return false;
  if (Date.now() - f.first > windowMs) { fails.delete(key); return false; }
  return f.count >= max;
}
export function noteFail(key, windowMs = 15 * 60e3) {
  const f = fails.get(key);
  if (!f || Date.now() - f.first > windowMs) fails.set(key, { first: Date.now(), count: 1 });
  else f.count++;
}
export const clearFails = (key) => fails.delete(key);

// ---------- one-time codes for a forgotten password ----------
export const CODE_MINUTES = 10;
const CODE_TRIES = 5;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

/** False when too many codes were sent: to this account, or by the whole site (so the mailbox isn't blocked). */
export function maySendCode(db, userId) {
  db.prepare('DELETE FROM password_codes WHERE sent_at < ?').run(ago(86400e3));
  const sent = (since, id = null) => db.prepare('SELECT COUNT(*) n FROM password_codes WHERE sent_at > ? AND (? IS NULL OR user_id = ?)').get(since, id, id).n;
  return sent(ago(3600e3), userId) < 3 && sent(ago(86400e3), userId) < 8 && sent(ago(3600e3)) < 40;
}

/** Makes a new 6-digit code. Older codes of this account stop working. */
export async function newCode(db, userId) {
  const code = String(randomInt(1_000_000)).padStart(6, '0');
  const hash = await hashPassword(code);
  cancelCodes(db, userId);
  const id = Number(db.prepare('INSERT INTO password_codes (user_id, code_hash, sent_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(userId, hash, ago(0), ago(-CODE_MINUTES * 60e3)).lastInsertRowid);
  return { id, code };
}
export const cancelCodes = (db, userId) => db.prepare("UPDATE password_codes SET expires_at = '' WHERE user_id = ?").run(userId);

/** Checks a code. Each check uses up one of its tries, counted first so parallel guesses can't slip through. */
export async function checkCode(db, userId, code) {
  const row = db.prepare(`UPDATE password_codes SET tries = tries + 1 WHERE user_id = ? AND expires_at > ? AND tries < ?
    RETURNING id, code_hash`).get(userId, ago(0), CODE_TRIES);
  return row && await checkPassword(code, row.code_hash) ? row.id : null;
}
/** Uses the code up. False if it was already used. */
export const useCode = (db, id) => db.prepare("UPDATE password_codes SET expires_at = '' WHERE id = ? AND expires_at > ?").run(id, ago(0)).changes === 1;

/** A readable temporary password, e.g. "Kumi-4827-Safi". */
export function tempPassword() {
  const words = ['Safi', 'Nuru', 'Jua', 'Maji', 'Upepo', 'Kumi', 'Tano', 'Simba', 'Nyota', 'Bahari', 'Mvua', 'Pwani'];
  const pick = () => words[randomBytes(1)[0] % words.length];
  return `${pick()}-${1000 + (randomBytes(2).readUInt16BE(0) % 9000)}-${pick()}`;
}
