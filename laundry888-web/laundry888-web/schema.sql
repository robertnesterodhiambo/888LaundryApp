-- 888 Laundry Mart database (SQLite)
-- Money is stored in whole Kenyan shillings. Times are ISO strings in UTC,
-- except pickup_at / deliver_at, which are the shop's local time (Africa/Nairobi).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  username      TEXT    NOT NULL UNIQUE,            -- customers: phone 07XXXXXXXX; staff: a username
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL CHECK (role IN ('customer', 'staff', 'owner')),
  name          TEXT    NOT NULL,
  email         TEXT    NOT NULL DEFAULT '',         -- '' = none; customers' password codes are sent here
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,                      -- stored as a SHA-256 hash, never the raw cookie
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT    NOT NULL,
  archive_until TEXT                                -- until when this login may see deleted orders (after the Root_Admin password)
);

-- One-time codes emailed to customers who forgot their password. Rows are kept for a day to limit how many are sent.
CREATE TABLE IF NOT EXISTS password_codes (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT    NOT NULL,
  tries      INTEGER NOT NULL DEFAULT 0,
  sent_at    TEXT    NOT NULL,
  expires_at TEXT    NOT NULL
);

-- The separate login that opens Deleted orders. It can't log in to the site itself.
-- The password comes from ROOT_ADMIN_PASSWORD in the .env file; only its hash is stored.
CREATE TABLE IF NOT EXISTS super_admins (
  id            INTEGER PRIMARY KEY,
  username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL,  -- NULL = walk-in without an account
  name         TEXT    NOT NULL,
  phone        TEXT    NOT NULL,
  location     TEXT    NOT NULL DEFAULT '',
  address      TEXT    NOT NULL DEFAULT '',          -- last booking's location in parts, as JSON: place, house, floor, door
  wants_offers INTEGER NOT NULL DEFAULT 0,
  wants_whatsapp INTEGER NOT NULL DEFAULT 0,         -- 1 = agreed to WhatsApp messages about their orders
  code         TEXT    NOT NULL DEFAULT '',          -- staff-only code name, e.g. MAMA-JOY (never shown to the customer)
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS customers_phone ON customers(phone);

-- Things the owner changes in the app, such as the phones that get a text for each new order.
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prices (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL,
  price      INTEGER NOT NULL CHECK (price >= 0),
  unit       TEXT    NOT NULL DEFAULT 'each' CHECK (unit IN ('each', 'kg')),
  note       TEXT    NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  active     INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS offers (
  id           INTEGER PRIMARY KEY,
  title        TEXT    NOT NULL,
  description  TEXT    NOT NULL DEFAULT '',
  code         TEXT    NOT NULL DEFAULT '',          -- '' = announcement only, no promo code
  kind         TEXT    NOT NULL DEFAULT 'percent' CHECK (kind IN ('percent', 'fixed')),
  value        INTEGER NOT NULL DEFAULT 0,
  min_total    INTEGER NOT NULL DEFAULT 0,
  members_only INTEGER NOT NULL DEFAULT 1,
  starts_on    TEXT,                                 -- YYYY-MM-DD, NULL = no start limit
  ends_on      TEXT,                                 -- YYYY-MM-DD, NULL = no end limit
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS offers_code ON offers(code) WHERE code <> '';

CREATE TABLE IF NOT EXISTS orders (
  id           INTEGER PRIMARY KEY,
  number       TEXT    NOT NULL UNIQUE,              -- DDMMYY-NN
  customer_id  INTEGER NOT NULL REFERENCES customers(id),
  service      TEXT    NOT NULL CHECK (service IN ('delivery', 'drop')),
  location     TEXT    NOT NULL DEFAULT '',
  pickup_at    TEXT,
  deliver_at   TEXT,
  status       TEXT    NOT NULL,
  delivery_fee INTEGER NOT NULL DEFAULT 0,
  discount     INTEGER NOT NULL DEFAULT 0,
  offer_id     INTEGER REFERENCES offers(id) ON DELETE SET NULL,
  notes        TEXT    NOT NULL DEFAULT '',
  source       TEXT    NOT NULL DEFAULT 'staff' CHECK (source IN ('staff', 'online')),
  weigh_later  INTEGER NOT NULL DEFAULT 0,           -- 1 = customer didn't know the weight; staff price it at pickup
  priced_at    TEXT,                                 -- when the shop set the bill; after that only the owner can change it
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL,
  deleted_at   TEXT,                                 -- set = deleted by the owner: archived, shown only under Deleted orders
  deleted_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  receipt_no   INTEGER,                              -- 1, 2, 3...: given when a receipt is first printed, never changed or reused
  receipt_at   TEXT,                                 -- when that first receipt was printed
  final_price  INTEGER,                              -- lower total the owner agreed with the customer; NULL = the normal bill
  final_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  final_at     TEXT,
  first_line   INTEGER NOT NULL DEFAULT 0,           -- 1 = staff ticked that the clothes were aired on the first line
  ready_wa     TEXT                                  -- "laundry ready" on WhatsApp: the time it was accepted, then 'ok' or 'failed' (staff must call)
);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS orders_customer ON orders(customer_id);

CREATE TABLE IF NOT EXISTS order_lines (
  id       INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  price_id INTEGER REFERENCES prices(id) ON DELETE SET NULL,
  name     TEXT    NOT NULL,
  unit     TEXT    NOT NULL,
  price    INTEGER NOT NULL,                         -- price charged on this order (kept if the list price changes)
  qty      REAL    NOT NULL CHECK (qty > 0)
);

CREATE TABLE IF NOT EXISTS payments (
  id          INTEGER PRIMARY KEY,
  order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount      INTEGER NOT NULL CHECK (amount > 0),
  returned    INTEGER NOT NULL DEFAULT 0,            -- part given back when the owner agreed a final price below what was paid
  method      TEXT    NOT NULL CHECK (method IN ('mpesa', 'cash')),
  code        TEXT    NOT NULL DEFAULT '',
  received_at TEXT    NOT NULL,
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS status_events (
  id       INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status   TEXT    NOT NULL,
  at       TEXT    NOT NULL,
  by_user  INTEGER REFERENCES users(id) ON DELETE SET NULL
);

-- Shop expenses (owner only): rent, water, detergent, salaries and so on.
CREATE TABLE IF NOT EXISTS expenses (
  id          INTEGER PRIMARY KEY,
  spent_on    TEXT    NOT NULL,                      -- YYYY-MM-DD (Nairobi date)
  category    TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  amount      INTEGER NOT NULL CHECK (amount > 0),
  method      TEXT    NOT NULL DEFAULT 'cash' CHECK (method IN ('mpesa', 'cash', 'bank')),
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS expenses_day ON expenses(spent_on);

-- Clothes count for an order, entered by staff when the laundry is received.
-- counts is JSON like {"shirts": 12, "trousers": 5, ...}
CREATE TABLE IF NOT EXISTS piece_counts (
  order_id   INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  counts     TEXT    NOT NULL,
  counted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  counted_at TEXT    NOT NULL,                       -- when the count was last saved
  first_counted_at TEXT                              -- when it was first counted; correcting a count doesn't change it
);

-- Lets a guest who just booked create an account and keep that booking.
-- The token is in a cookie on the guest's own phone; only its hash is stored.
CREATE TABLE IF NOT EXISTS claims (
  token       TEXT PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  expires_at  TEXT NOT NULL
);

-- Indexes: without these every order lookup reads whole tables, which gets very slow after a few months.
CREATE INDEX IF NOT EXISTS order_lines_order   ON order_lines(order_id);
CREATE INDEX IF NOT EXISTS payments_order      ON payments(order_id);
CREATE INDEX IF NOT EXISTS payments_received   ON payments(received_at);
CREATE INDEX IF NOT EXISTS status_events_order ON status_events(order_id);
CREATE INDEX IF NOT EXISTS orders_created      ON orders(created_at);
CREATE INDEX IF NOT EXISTS orders_updated      ON orders(updated_at);
CREATE INDEX IF NOT EXISTS sessions_user       ON sessions(user_id);

-- The owner's M-PESA and I&M Bank money-in messages from 1 January 2027, to check payment codes against (owner only).
CREATE TABLE IF NOT EXISTS bank_messages (
  id          INTEGER PRIMARY KEY,
  bank        TEXT    NOT NULL CHECK (bank IN ('mpesa', 'im')),
  body        TEXT    NOT NULL,
  kind        TEXT    NOT NULL,                      -- in, or reversal (money sent back)
  amount      REAL,
  sent_at     TEXT    NOT NULL,
  added_at    TEXT    NOT NULL,
  via         TEXT    NOT NULL,                      -- phone, file or paste
  fingerprint TEXT    NOT NULL UNIQUE                -- bank, kind, amount and codes, so the same message is never kept twice
);
CREATE TABLE IF NOT EXISTS bank_codes (
  message_id INTEGER NOT NULL REFERENCES bank_messages(id) ON DELETE CASCADE,
  code       TEXT    NOT NULL,
  PRIMARY KEY (code, message_id)
);
-- The owner's own answer on a flagged code. A payment marked fake isn't counted anywhere.
-- status = what was flagged then; if that changes, a payment marked real is flagged again.
CREATE TABLE IF NOT EXISTS code_checks (
  payment_id INTEGER PRIMARY KEY REFERENCES payments(id) ON DELETE CASCADE,
  result     TEXT    NOT NULL CHECK (result IN ('real', 'fake')),
  status     TEXT    NOT NULL,
  note       TEXT    NOT NULL DEFAULT '',
  checked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  at         TEXT    NOT NULL
);
