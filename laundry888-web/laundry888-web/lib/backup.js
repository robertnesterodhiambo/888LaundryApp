// Automatic backups: once a day a full copy of the database goes to data/backups/,
// and the last 14 days are kept. Copy that folder to a flash disk or Google Drive now and then.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, timingSafeEqual } from 'node:crypto';
import { nairobiDate } from './logic.js';

export function backupNow(db, dbFile, keep = 14) {
  if (!dbFile || dbFile === ':memory:') return null;
  const dir = join(dirname(dbFile), 'backups');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `laundry-${nairobiDate()}.db`);
  if (!existsSync(file)) db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`); // a clean, consistent copy, safe while running
  const old = readdirSync(dir).filter((f) => /^laundry-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  for (const f of old.slice(0, Math.max(0, old.length - keep))) rmSync(join(dir, f));
  return file;
}

export function startBackups(db, dbFile) {
  const run = () => { try { backupNow(db, dbFile); } catch (e) { console.error('Backup failed:', e.message); } };
  run();
  setInterval(run, 3 * 3600e3).unref(); // checks every 3 hours; makes at most one copy a day
}

/** A fresh, complete copy of the database as bytes. The temporary file is private and always removed. */
export function snapshot(db) {
  const dir = mkdtempSync(join(tmpdir(), 'laundry-copy-'));
  try {
    const file = join(dir, 'copy.db');
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    return readFileSync(file);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** True only when BACKUP_TOKEN is set, is long enough to be unguessable, and was sent with the request. */
export function backupAllowed(sent, token = process.env.BACKUP_TOKEN) {
  if (!token || token.length < 32 || !sent) return false;
  const hash = (v) => createHash('sha256').update(String(v)).digest();
  return timingSafeEqual(hash(sent), hash(token));
}
