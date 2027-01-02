// Opens the SQLite database file (data/laundry.db) using Node's built-in SQLite.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULT_PRICES = [
  ['Basket', 600, 'each', 'One size only, up to 13 kg'],
  ['Part basket', 70, 'kg', 'Basket not full, charged by the kilo'],
  ['Wash, fold and iron', 100, 'kg', ''],
  ['Duvet', 500, 'each', 'All sizes'],
  ['Curtains', 200, 'each', 'Per set'],
  ['Carpet', 500, 'each', 'From 500, depends on size'],
];

export function openDb(file = process.env.DB_FILE || join(root, 'data', 'laundry.db')) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(readFileSync(join(root, 'schema.sql'), 'utf8'));
  migrate(db);
  return db;
}

/** Changes for databases made by an older version of the app. Safe to run every time. */
function migrate(db) {
  const ucols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!ucols.includes('email')) db.exec("ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''");
  const cols = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
  if (!cols.includes('code')) db.exec("ALTER TABLE customers ADD COLUMN code TEXT NOT NULL DEFAULT ''");
  if (!cols.includes('wants_whatsapp')) db.exec('ALTER TABLE customers ADD COLUMN wants_whatsapp INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('address')) db.exec("ALTER TABLE customers ADD COLUMN address TEXT NOT NULL DEFAULT ''");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS customers_code ON customers(lower(code)) WHERE code <> ''");
  const ocols = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
  if (!ocols.includes('weigh_later')) db.exec('ALTER TABLE orders ADD COLUMN weigh_later INTEGER NOT NULL DEFAULT 0');
  if (!ocols.includes('priced_at')) db.exec('ALTER TABLE orders ADD COLUMN priced_at TEXT');
  const pcols = db.prepare('PRAGMA table_info(piece_counts)').all().map((c) => c.name);
  if (!pcols.includes('first_counted_at')) db.exec('ALTER TABLE piece_counts ADD COLUMN first_counted_at TEXT');
  if (!ocols.includes('deleted_at')) db.exec('ALTER TABLE orders ADD COLUMN deleted_at TEXT');
  if (!ocols.includes('deleted_by')) db.exec('ALTER TABLE orders ADD COLUMN deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
  db.exec('CREATE INDEX IF NOT EXISTS orders_deleted ON orders(deleted_at) WHERE deleted_at IS NOT NULL');
  if (!ocols.includes('receipt_no')) db.exec('ALTER TABLE orders ADD COLUMN receipt_no INTEGER');
  if (!ocols.includes('receipt_at')) db.exec('ALTER TABLE orders ADD COLUMN receipt_at TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS orders_receipt ON orders(receipt_no) WHERE receipt_no IS NOT NULL');
  if (!ocols.includes('final_price')) db.exec('ALTER TABLE orders ADD COLUMN final_price INTEGER');
  if (!ocols.includes('final_by')) db.exec('ALTER TABLE orders ADD COLUMN final_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
  if (!ocols.includes('final_at')) db.exec('ALTER TABLE orders ADD COLUMN final_at TEXT');
  if (!ocols.includes('ready_wa')) db.exec('ALTER TABLE orders ADD COLUMN ready_wa TEXT');
  if (!ocols.includes('first_line')) db.exec('ALTER TABLE orders ADD COLUMN first_line INTEGER NOT NULL DEFAULT 0');
  const paycols = db.prepare('PRAGMA table_info(payments)').all().map((c) => c.name);
  if (!paycols.includes('returned')) db.exec('ALTER TABLE payments ADD COLUMN returned INTEGER NOT NULL DEFAULT 0');
  const scols = db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name);
  if (!scols.includes('archive_until')) db.exec('ALTER TABLE sessions ADD COLUMN archive_until TEXT');
}

export function seedPrices(db) {
  const exists = db.prepare('SELECT 1 FROM prices WHERE name = ?');
  const add = db.prepare('INSERT INTO prices (name, price, unit, note, sort_order) VALUES (?, ?, ?, ?, ?)');
  let added = 0;
  DEFAULT_PRICES.forEach(([name, price, unit, note], i) => {
    if (!exists.get(name)) { add.run(name, price, unit, note, i); added++; }
  });
  return added;
}

// Run several statements as one all-or-nothing change.
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
