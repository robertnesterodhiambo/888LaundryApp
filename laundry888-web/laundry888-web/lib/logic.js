// Business rules: phone numbers, order steps, totals, offers, order numbers.
import { tx } from './db.js';

export const BUSINESS = {
  name: process.env.BUSINESS_NAME || '888 Laundry Mart',
  phone: process.env.BUSINESS_PHONE || '0769404327',
  location: process.env.BUSINESS_LOCATION || 'Zimmerman, Nairobi',
  basketMaxKg: 13,
};

// ---------- phone numbers ----------
export function normalizePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('254') && d.length === 12) d = '0' + d.slice(3);
  else if (d.length === 9 && /^[17]/.test(d)) d = '0' + d;
  return d;
}
export function validPhone(p) {
  return /^0[17]\d{8}$/.test(p);
}

// ---------- time (the shop is in Nairobi, UTC+3, no daylight saving) ----------
const NAIROBI_MS = 3 * 3600 * 1000;
export const nowIso = () => new Date().toISOString();
export function nairobiDate(d = new Date()) {           // 'YYYY-MM-DD'
  return new Date(new Date(d).getTime() + NAIROBI_MS).toISOString().slice(0, 10);
}
export function nairobiNowLocal() {                     // 'YYYY-MM-DDTHH:MM'
  return new Date(Date.now() + NAIROBI_MS).toISOString().slice(0, 16);
}

// ---------- order steps ----------
export const STATUSES = {
  pending: 'Pending', confirmed: 'Confirmed', picked_up: 'Picked up', in_queue: 'In queue',
  spotting: 'Spotting', washing: 'Washing', drying: 'Drying', ready: 'Ready',
  en_route: 'En route', completed: 'Completed', cancelled: 'Cancelled',
};
export const DELIVERY_FLOW = ['pending', 'confirmed', 'picked_up', 'in_queue', 'spotting', 'washing', 'drying', 'ready', 'en_route', 'completed'];
export const DROP_FLOW = ['in_queue', 'spotting', 'washing', 'drying', 'ready', 'completed'];
export const CLOSED = ['completed', 'cancelled'];

export const flowOf = (service) => (service === 'delivery' ? DELIVERY_FLOW : DROP_FLOW);
export function labelFor(service, status) {
  if (status === 'completed') return service === 'delivery' ? 'Delivered' : 'Collected';
  return STATUSES[status] || status;
}
export function nextStatus(o) {
  const f = flowOf(o.service), i = f.indexOf(o.status);
  return i >= 0 && i + 1 < f.length ? f[i + 1] : null;
}
export function previousStatus(o) {
  const f = flowOf(o.service), i = f.indexOf(o.status);
  return i > 0 ? f[i - 1] : null;
}

// An order with nothing priced can't go further than this step.
export const NEEDS_PRICE_AFTER = 'in_queue';
export function workStarted(service, status) {
  const f = flowOf(service);
  return f.indexOf(status) > f.indexOf(NEEDS_PRICE_AFTER);
}

// ---------- offers ----------
export function offerIsLive(o, day = nairobiDate()) {
  return !!o.active && (!o.starts_on || o.starts_on <= day) && (!o.ends_on || o.ends_on >= day);
}
export function liveOffers(db) {
  return db.prepare('SELECT * FROM offers WHERE active = 1 ORDER BY created_at DESC').all().filter((o) => offerIsLive(o));
}
export function offerSummary(o) {
  const amount = o.kind === 'percent' ? `${o.value}% off` : `KSh ${o.value.toLocaleString('en-KE')} off`;
  return amount + (o.min_total ? ` on orders over KSh ${o.min_total.toLocaleString('en-KE')}` : '');
}
export function discountFor(o, subtotal) {
  if (subtotal < o.min_total) return 0;
  const d = o.kind === 'percent' ? Math.round((subtotal * o.value) / 100) : o.value;
  return Math.min(d, subtotal);
}
export function publicOffer(o) {
  return { id: o.id, title: o.title, description: o.description, code: o.code, summary: offerSummary(o),
    endsOn: o.ends_on, membersOnly: !!o.members_only };
}

// ---------- orders ----------
export function lineAmount(l) {
  return Math.round(l.price * l.qty);
}

const ORDER_SELECT = `SELECT o.*, c.name AS customer_name, c.phone AS customer_phone, c.code AS customer_code, c.location AS customer_location,
      c.user_id AS customer_user_id, f.title AS offer_title, x.name AS deleted_by_name, y.name AS final_by_name
    FROM orders o JOIN customers c ON c.id = o.customer_id LEFT JOIN offers f ON f.id = o.offer_id
      LEFT JOIN users x ON x.id = o.deleted_by LEFT JOIN users y ON y.id = o.final_by`;
// Deleted orders stay in the database but are left out of everything except the Deleted orders page.

/** Load an order with its lines, payments and history, and add totals and the step timeline. */
export function loadOrder(db, where, ...args) {
  const o = db.prepare(`${ORDER_SELECT} WHERE o.deleted_at IS NULL AND (${where})`).get(...args);
  return o ? decorateAll(db, [o])[0] : null;
}
/** Load many orders. limit keeps big lists (finished orders) short. */
export function loadOrders(db, where = '1=1', args = [], order = 'o.created_at ASC', limit = 0, deleted = false) {
  const rows = db.prepare(`${ORDER_SELECT} WHERE o.deleted_at IS ${deleted ? 'NOT NULL' : 'NULL'} AND (${where}) ORDER BY ${order}${limit ? ' LIMIT ' + Number(limit) : ''}`).all(...args);
  return decorateAll(db, rows);
}

/** Fetch the details of many orders with one query per kind of detail, not four queries per order. */
function decorateAll(db, rows) {
  if (!rows.length) return [];
  const byOrder = (list) => { const m = new Map(); for (const r of list) { if (!m.has(r.order_id)) m.set(r.order_id, []); m.get(r.order_id).push(r); } return m; };
  const lines = new Map(), payments = new Map(), events = new Map(), pieces = new Map();
  for (let i = 0; i < rows.length; i += 500) {
    const ids = rows.slice(i, i + 500).map((o) => o.id);
    const q = ids.map(() => '?').join(',');
    for (const [k, v] of byOrder(db.prepare(`SELECT * FROM order_lines WHERE order_id IN (${q}) ORDER BY id`).all(...ids))) lines.set(k, v);
    for (const [k, v] of byOrder(db.prepare(`SELECT p.*, u.name AS by_name, NOT ${NOT_FAKE} AS fake FROM payments p LEFT JOIN users u ON u.id = p.recorded_by
      WHERE p.order_id IN (${q}) ORDER BY p.received_at`).all(...ids))) payments.set(k, v);
    for (const [k, v] of byOrder(db.prepare(`SELECT e.*, u.name AS by_name, u.role AS by_role FROM status_events e
      LEFT JOIN users u ON u.id = e.by_user WHERE e.order_id IN (${q}) ORDER BY e.id`).all(...ids))) events.set(k, v);
    for (const r of db.prepare(`SELECT p.order_id, p.counts, p.counted_at, u.name AS by FROM piece_counts p
      LEFT JOIN users u ON u.id = p.counted_by WHERE p.order_id IN (${q})`).all(...ids)) pieces.set(r.order_id, piecesFrom(r));
  }
  return rows.map((o) => decorate(o, lines.get(o.id) || [], payments.get(o.id) || [], events.get(o.id) || [], pieces.get(o.id) || null));
}

function decorate(o, lines, payments, events, pieces) {
  const subtotal = lines.reduce((a, l) => a + lineAmount(l), 0);
  const normal = Math.max(0, subtotal + o.delivery_fee - o.discount);
  const total = o.final_price ?? normal;
  const paid = payments.reduce((a, p) => a + (p.fake ? 0 : p.amount - p.returned), 0);
  const flow = flowOf(o.service);
  const cur = flow.indexOf(o.status);
  const times = {};
  for (const e of events) times[e.status] = e.at;
  return {
    id: o.id, number: o.number, service: o.service, location: o.location,
    pickupAt: o.pickup_at, deliverAt: o.deliver_at, status: o.status, statusLabel: labelFor(o.service, o.status),
    deliveryFee: o.delivery_fee, discount: o.discount, offerTitle: o.offer_title, notes: o.notes, source: o.source,
    weighLater: !!o.weigh_later, offerId: o.offer_id,
    createdAt: o.created_at, updatedAt: o.updated_at,
    customer: { id: o.customer_id, name: o.customer_name, phone: o.customer_phone, code: o.customer_code, location: o.customer_location, hasAccount: o.customer_user_id != null },
    lines: lines.map((l) => ({ priceId: l.price_id, name: l.name, unit: l.unit, price: l.price, qty: l.qty, amount: lineAmount(l) })),
    payments: payments.map((p) => ({ amount: p.amount - p.returned, method: p.method, code: p.code, at: p.received_at, by: p.by_name,
      ...(p.returned ? { returned: p.returned } : {}), ...(p.fake ? { fake: true } : {}) })),
    history: events.map((e) => ({ status: e.status, label: labelFor(o.service, e.status), at: e.at,
      by: e.by_name ? (e.by_role === 'customer' ? 'Customer (online)' : e.by_name) : '' })),
    steps: o.status === 'cancelled' ? [] : flow.map((s, i) => ({ key: s, label: labelFor(o.service, s),
      done: i < cur, current: i === cur, at: i <= cur ? times[s] || null : null })),
    next: nextStatus(o), nextLabel: nextStatus(o) ? labelFor(o.service, nextStatus(o)) : null,
    previous: previousStatus(o), closed: CLOSED.includes(o.status),
    subtotal, total, paid, balance: Math.max(0, total - paid),
    // Priced by the shop, or work has started. Items a customer typed while booking online are only an estimate.
    billLocked: lines.length > 0 && (o.source === 'staff' || !!o.priced_at || workStarted(o.service, o.status)),
    pieces, spottedAt: events.find((e) => e.status === 'spotting')?.at || null, firstLine: !!o.first_line,
    // The "laundry ready" message never reached the customer, so staff must call.
    ...(o.ready_wa === 'failed' && o.status === 'ready' ? { callCustomer: true } : {}),
    // Owner only: billFor() removes this, and everything that gives it away, for everyone else.
    ...(o.final_price != null ? { lowered: { from: normal, by: normal - total, who: o.final_by_name || '', at: o.final_at } } : {}),
    ...(o.deleted_at ? { deletedAt: o.deleted_at, deletedBy: o.deleted_by_name || '' } : {}),
  };
}

// ---------- clothes count ----------
export const PIECES = [
  ['shirts', 'Shirts and tops', 'Everything worn on the upper body'],
  ['trousers', 'Trousers and bottoms', 'Everything worn on the lower body'],
  ['socks', 'Socks (pairs)', ''],
  ['odd_socks', 'Odd socks', 'Single socks without a pair'],
  ['towels', 'Towels', ''],
  ['bedding', 'Bedding', 'Sheets, pillowcases, blankets'],
  ['curtains', 'Curtains', ''],
  ['duvets', 'Duvets', ''],
  ['mats', 'Mats', ''],
  ['shoes', 'Shoes (pairs)', ''],
  ['bags', 'Bags', ''],
  ['carpets', 'Carpets', ''],
];
const PIECE_KEYS = PIECES.map(([k]) => k);

function piecesFrom(r) {
  let counts = {};
  try { counts = JSON.parse(r.counts); } catch { /* keep empty */ }
  const list = PIECES.filter(([k]) => counts[k] > 0).map(([key, label]) => ({ key, label, qty: counts[key] }));
  return { counts, list, total: list.reduce((a, x) => a + x.qty, 0), at: r.counted_at, by: r.by || '' };
}

/** Clean a {key: number} object from a form. Returns null when nothing was counted. */
export function readPieces(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const k of PIECE_KEYS) {
    const v = raw[k];
    if (v === '' || v == null) continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 999) throw Object.assign(new Error('Counts must be whole numbers from 0 to 999.'), { field: 'piece_' + k, bad: true });
    if (n > 0) out[k] = n;
  }
  return Object.keys(out).length ? out : null;
}

export function savePieces(db, orderId, counts, userId) {
  if (!counts) { db.prepare('DELETE FROM piece_counts WHERE order_id = ?').run(orderId); return; }
  db.prepare(`INSERT INTO piece_counts (order_id, counts, counted_by, counted_at, first_counted_at) VALUES (?1, ?2, ?3, ?4, ?4)
    ON CONFLICT(order_id) DO UPDATE SET counts = excluded.counts, counted_by = excluded.counted_by, counted_at = excluded.counted_at,
      first_counted_at = COALESCE(first_counted_at, counted_at)`)
    .run(orderId, JSON.stringify(counts), userId, nowIso());
}

/** First counted comes first, as that is the order clothes go on the line. Orders not counted yet go last, oldest first.
 *  Counts saved before first_counted_at existed only have counted_at. */
export const COUNTED_FIRST_SQL = `(SELECT COALESCE(k.first_counted_at, k.counted_at) FROM piece_counts k WHERE k.order_id = o.id) ASC NULLS LAST, o.created_at ASC`;

/** Drying and folding: first spotted comes first. Undoing a step and doing it again keeps the place.
 *  An order that jumped over spotting takes its place from the first later step it reached. */
export const SPOTTED_FIRST_SQL = `(SELECT MIN(e.at) FROM status_events e WHERE e.order_id = o.id AND e.status IN ('spotting','washing','drying')) ASC NULLS LAST, o.created_at ASC`;

/** What a customer may see about their own order (no staff names). */
// Plain words for customers; the shop's own words (Spotting, En route...) stay on the staff side.
const CUSTOMER_WORDS = {
  pending: 'Booking received', confirmed: 'Pickup confirmed', picked_up: 'Picked up', in_queue: 'Waiting to be washed',
  spotting: 'Removing stains', washing: 'Washing', drying: 'Drying', en_route: 'On the way to you', cancelled: 'Cancelled',
};
export function customerLabel(service, status) {
  if (status === 'ready') return service === 'delivery' ? 'Ready, delivery next' : 'Ready for collection';
  if (status === 'completed') return service === 'delivery' ? 'Delivered' : 'Collected';
  return CUSTOMER_WORDS[status] || status;
}
// Customers may cancel or move their own pickup until the laundry has been collected.
export const CUSTOMER_CAN_CHANGE = ['pending', 'confirmed'];

export function customerView(order) {
  const o = billFor(order);
  const { history, payments, pieces, customer, nextLabel, billLocked, callCustomer, spottedAt, firstLine, ...rest } = o;
  const { code, ...who } = customer; // the code name is for staff only
  return {
    ...rest, customer: who,
    statusLabel: customerLabel(o.service, o.status),
    steps: o.steps.map((st) => ({ ...st, label: customerLabel(o.service, st.key) })),
    canChange: o.service === 'delivery' && CUSTOMER_CAN_CHANGE.includes(o.status),
    payments: payments.filter((p) => !p.fake).map(({ by, ...p }) => p),
    pieces: pieces && { list: pieces.list, total: pieces.total, at: pieces.at },
  };
}

function newNumber(db) {
  const day = nairobiDate();
  const prefix = `${day.slice(8, 10)}${day.slice(5, 7)}${day.slice(2, 4)}-`;
  // Compare the count as a number: as text, "99" sorts after "100" and the 101st order of a day would fail.
  const n = db.prepare('SELECT COALESCE(MAX(CAST(substr(number, ?) AS INTEGER)), 0) + 1 AS n FROM orders WHERE number LIKE ?')
    .get(prefix.length + 1, prefix + '%').n;
  return prefix + String(n).padStart(2, '0');
}

/** quantities: [{price: priceRow, qty}] ; keepPrices: {priceId: price already charged} */
function writeLines(db, orderId, quantities, keepPrices = {}) {
  db.prepare('DELETE FROM order_lines WHERE order_id = ?').run(orderId);
  const ins = db.prepare('INSERT INTO order_lines (order_id, price_id, name, unit, price, qty) VALUES (?, ?, ?, ?, ?, ?)');
  for (const { price, qty } of quantities) {
    ins.run(orderId, price.id, price.name, price.unit, keepPrices[price.id] ?? price.price, qty);
  }
}

export function createOrder(db, { customerId, service, quantities, userId = null, source = 'staff', location = '',
  pickupAt = null, deliverAt = null, deliveryFee = 0, discount = 0, offerId = null, notes = '', payment = null, weighLater = false }) {
  const status = service === 'drop' ? 'in_queue' : source === 'online' ? 'pending' : 'confirmed';
  const deliv = service === 'delivery';
  return tx(db, () => {
    const now = nowIso();
    const number = newNumber(db);
    const r = db.prepare(`INSERT INTO orders (number, customer_id, service, location, pickup_at, deliver_at, status,
        delivery_fee, discount, offer_id, notes, source, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      number, customerId, service, deliv ? location : '', deliv ? pickupAt : null, deliv ? deliverAt : null, status,
      deliv ? deliveryFee : 0, discount, offerId, notes, source, userId, now, now);
    const id = Number(r.lastInsertRowid);
    if (weighLater) db.prepare('UPDATE orders SET weigh_later = 1 WHERE id = ?').run(id);
    writeLines(db, id, quantities);
    db.prepare('INSERT INTO status_events (order_id, status, at, by_user) VALUES (?, ?, ?, ?)').run(id, status, now, userId);
    if (payment && payment.amount > 0) {
      db.prepare('INSERT INTO payments (order_id, amount, method, code, received_at, recorded_by) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, payment.amount, payment.method, payment.code || '', now, userId);
    }
    return number;
  });
}

/** True when these quantities are exactly what the order already has. */
export function sameItems(order, quantities) {
  const had = new Map(order.lines.map((l) => [l.priceId, l.qty]));
  return had.size === quantities.length && quantities.every(({ price, qty }) => had.get(price.id) === qty);
}

export function updateOrder(db, order, { service, location, pickupAt, deliverAt, deliveryFee, discount, notes, quantities }) {
  const deliv = service === 'delivery';
  tx(db, () => {
    let status = order.status;
    if (!CLOSED.includes(status) && !flowOf(service).includes(status)) status = flowOf(service)[0];
    db.prepare(`UPDATE orders SET service = ?, location = ?, pickup_at = ?, deliver_at = ?, delivery_fee = ?,
        discount = ?, notes = ?, status = ?, updated_at = ? WHERE id = ?`).run(
      service, deliv ? location : '', deliv ? pickupAt : null, deliv ? deliverAt : null, deliv ? deliveryFee : 0,
      discount, notes, status, nowIso(), order.id);
    const keep = {};
    for (const l of order.lines) if (l.priceId != null) keep[l.priceId] = l.price;
    writeLines(db, order.id, quantities, keep);
    if (quantities.length) db.prepare('UPDATE orders SET weigh_later = 0 WHERE id = ?').run(order.id);
    if (order.billLocked || !sameItems(order, quantities)) lockBill(db, order.id);
    dropStaleFinalPrice(db, order);
  });
}

/** Weigh and price: set an order's items and kilos (staff). Applies the customer's promo code if one is waiting. */
export function priceOrder(db, order, quantities, offer) {
  tx(db, () => {
    const keep = {};
    for (const l of order.lines) if (l.priceId != null) keep[l.priceId] = l.price;
    writeLines(db, order.id, quantities, keep);
    let discount = order.discount;
    if (offer && !order.discount) {
      const sub = quantities.reduce((a, { price, qty }) => a + Math.round((keep[price.id] ?? price.price) * qty), 0);
      discount = discountFor(offer, sub);
    }
    db.prepare('UPDATE orders SET weigh_later = 0, discount = ?, updated_at = ? WHERE id = ?').run(discount, nowIso(), order.id);
    lockBill(db, order.id);
    dropStaleFinalPrice(db, order);
  });
}
/** Marks the bill as set by the shop, so from now on only the owner can change it. */
function lockBill(db, orderId) {
  db.prepare('UPDATE orders SET priced_at = COALESCE(priced_at, ?) WHERE id = ?').run(nowIso(), orderId);
}

// ---------- final price agreed with a customer (owner only) ----------
/** Sets the order's final price, or removes it with null. The items keep their normal prices, so the reduction stays on record.
 *  If more was already paid, the difference counts as given back, taken off the latest payment first, so the Money page matches. */
export function setFinalPrice(db, order, price, userId) {
  tx(db, () => {
    writeFinalPrice(db, order.id, price, userId);
    lockBill(db, order.id);
  });
}
function writeFinalPrice(db, orderId, price, userId) {
  db.prepare('UPDATE orders SET final_price = ?, final_by = ?, final_at = ? WHERE id = ?')
    .run(price, price == null ? null : userId, price == null ? null : nowIso(), orderId);
  settleReturned(db, orderId);
}
/** Works out what was given back when a final price is below what was paid. Run again when a payment stops or starts counting. */
export function settleReturned(db, orderId) {
  db.prepare('UPDATE payments SET returned = 0 WHERE order_id = ?').run(orderId);
  const price = db.prepare('SELECT final_price FROM orders WHERE id = ?').get(orderId).final_price;
  if (price == null) return;
  const payments = db.prepare(`SELECT id, amount FROM payments p WHERE order_id = ? AND ${NOT_FAKE} ORDER BY received_at DESC, id DESC`).all(orderId);
  let over = payments.reduce((a, p) => a + p.amount, 0) - price;
  for (const p of payments) {
    if (over <= 0) break;
    const back = Math.min(over, p.amount);
    db.prepare('UPDATE payments SET returned = ? WHERE id = ?').run(back, p.id);
    over -= back;
  }
}
/** A final price was agreed for one bill. If the owner then changes that bill, it no longer applies. */
function dropStaleFinalPrice(db, before) {
  if (before.lowered && loadOrder(db, 'o.id = ?', before.id).lowered.from !== before.lowered.from) writeFinalPrice(db, before.id, null, null);
}
/** The bill for anyone but the owner, and for receipts. With a final price, only the total is shown:
 *  item prices, delivery and discount would add up to the old total and give the reduction away. */
export function billFor(o) {
  if (!o.lowered) return o;
  const { lowered, offerId, ...rest } = o;
  return {
    ...rest, lines: o.lines.map(({ price, amount, ...l }) => l),
    subtotal: o.total, deliveryFee: 0, discount: 0, offerTitle: null,
    payments: o.payments.filter((p) => p.amount > 0).map(({ returned, ...p }) => p),
  };
}

export function setStatus(db, order, status, userId) {
  if (!STATUSES[status] || status === order.status) return;
  tx(db, () => {
    const now = nowIso();
    db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(status, now, order.id);
    db.prepare('INSERT INTO status_events (order_id, status, at, by_user) VALUES (?, ?, ?, ?)').run(order.id, status, now, userId);
    // Once work starts the bill stays locked, even if the order is moved back a step.
    if (order.lines.length && (workStarted(order.service, status) || workStarted(order.service, order.status))) lockBill(db, order.id);
  });
}

/** Archives an order: it leaves every normal list and total, and its lines, payments and history are kept. */
export function deleteOrder(db, orderId, userId) {
  db.prepare('UPDATE orders SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL').run(nowIso(), userId, orderId);
}
/** SQL: this payment (p) belongs to an order that hasn't been deleted. */
export const NOT_DELETED = 'NOT EXISTS (SELECT 1 FROM orders d WHERE d.id = p.order_id AND d.deleted_at IS NOT NULL)';
/** A payment the owner marked fake under Check codes doesn't count anywhere until the owner changes the answer. */
const NOT_FAKE = "NOT EXISTS (SELECT 1 FROM code_checks k WHERE k.payment_id = p.id AND k.result = 'fake')";
export const LIVE_PAYMENT = `${NOT_DELETED} AND ${NOT_FAKE}`;

/** What an employee sees of an order: everything needed to do the work and collect payment. */
export function employeeView(o) {
  return billFor(o);
}

export const EXPENSE_CATEGORIES = ['Rent', 'Water', 'Electricity', 'Detergent and supplies', 'Salaries', 'Transport', 'Repairs and machines', 'Other'];

/** The order's receipt number, like RCT-00042. Given on the first print; printing again keeps the same one. */
export function issueReceipt(db, orderId) {
  return tx(db, () => {
    db.prepare(`UPDATE orders SET receipt_no = (SELECT COALESCE(MAX(receipt_no), 0) + 1 FROM orders), receipt_at = ?
      WHERE id = ? AND receipt_no IS NULL`).run(nowIso(), orderId);
    const r = db.prepare('SELECT receipt_no, receipt_at FROM orders WHERE id = ?').get(orderId);
    return { number: 'RCT-' + String(r.receipt_no).padStart(5, '0'), at: r.receipt_at };
  });
}

/** A customer code name: letters, numbers, spaces and - . _ ; up to 30 characters. '' clears it. */
export function cleanCode(raw) {
  const c = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!c) return '';
  if (c.length > 30 || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(c)) {
    throw Object.assign(new Error('Use up to 30 letters, numbers, spaces or - . _'), { field: 'code', bad: true });
  }
  return c;
}

// ---------- working hours (pickups and deliveries) ----------
// Day 0 = Sunday. Times are the shop's local time (Nairobi).
export const HOURS = {
  0: ['08:00', '14:00'],
  1: ['08:00', '20:30'], 2: ['08:00', '20:30'], 3: ['08:00', '20:30'],
  4: ['08:00', '20:30'], 5: ['08:00', '20:30'], 6: ['08:00', '20:30'],
};
export const HOURS_TEXT = 'Monday to Saturday 8:00 am to 8:30 pm, Sunday 8:00 am to 2:00 pm';
const weekday = (day) => new Date(day + 'T12:00:00Z').getUTCDay();

/**
 * Checks a pickup or delivery time like '2026-12-20T10:00'.
 * Returns '' if it's fine, or a message saying what's wrong.
 * now = the shop's local time now, 'YYYY-MM-DDTHH:MM'.
 */
export function slotProblem(local, now = nairobiNowLocal(), what = 'pickup') {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local || '') || isNaN(Date.parse(local))) return `Choose a ${what} date and time.`;
  const [day, time] = local.split('T');
  const [today, nowTime] = now.split('T');
  if (day < today) return `That date has passed. Choose today or a later date.`;
  const [open, close] = HOURS[weekday(day)];
  if (time < open || time > close) {
    return `We do ${what}s ${weekday(day) === 0 ? 'on Sundays from 8:00 am to 2:00 pm' : 'from 8:00 am to 8:30 pm'}. Choose a time in those hours.`;
  }
  if (day === today) {
    if (nowTime > close) return `We're closed for today. Choose tomorrow or a later date.`;
    if (time <= nowTime) return `That time has passed. Choose a later time.`;
  }
  return '';
}

/** True when a delivery is set for the same time as the pickup or earlier. Either may be empty. */
export const deliversTooEarly = (pickupAt, deliverAt) => !!pickupAt && !!deliverAt && deliverAt <= pickupAt;

/** A lighter order for lists: no history or payment rows, which lists don't show. */
export function listView(o) {
  const { history, payments, steps, ...rest } = o;
  return rest;
}

/** SQL that works out an order's balance, so unpaid orders can be found without loading every order. */
export const BALANCE_SQL = `(COALESCE(o.final_price, MAX(0, COALESCE((SELECT SUM(CAST(ROUND(l.price * l.qty) AS INTEGER)) FROM order_lines l WHERE l.order_id = o.id), 0)
  + o.delivery_fee - o.discount)) - COALESCE((SELECT SUM(p.amount - p.returned) FROM payments p WHERE p.order_id = o.id AND ${NOT_FAKE}), 0))`;

// ---------- M-Pesa codes ----------
// Safaricom codes look like ULJ9T6KXUO: 10 capital letters and numbers, starting with a letter.
const MPESA_RE = /\b([A-Z][A-Z0-9]{9})\b/g;
const looksLikeCode = (c) => /^[A-Z][A-Z0-9]{9}$/.test(c) && /\d/.test(c) && /[A-Z].*[A-Z]/.test(c);

// I&M Bank's own reference looks like 1234ABCD5678. Customers who pay from I&M may give that one instead.
const IM_REF = /^(?=(?:.*[A-Z]){2})\d{4}[A-Z0-9]{8}$/;

/** Takes what staff typed or pasted (just the code, or the whole SMS) and returns the code, or '' if none. */
export function findMpesaCode(raw) {
  const text = String(raw ?? '').toUpperCase().trim();
  const compact = text.replace(/\s+/g, '');
  if (looksLikeCode(compact) || IM_REF.test(compact)) return compact;
  for (const m of text.matchAll(MPESA_RE)) if (looksLikeCode(m[1])) return m[1];
  return '';
}
