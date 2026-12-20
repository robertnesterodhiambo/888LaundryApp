// Run with: npm test   (uses a temporary in-memory database, never data/laundry.db)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, seedPrices } from '../lib/db.js';
import { hashPassword } from '../lib/auth.js';
import { createApp } from '../server.js';
import { nairobiDate, slotProblem } from '../lib/logic.js';

let server, base, db;
before(async () => {
  db = openDb(':memory:');
  seedPrices(db);
  db.prepare("INSERT INTO users (username, password_hash, role, name) VALUES ('owner', ?, 'owner', 'Robert')").run(hashPassword('Owner-pass-123'));
  db.prepare("INSERT INTO users (username, password_hash, role, name) VALUES ('jane', ?, 'staff', 'Jane')").run(hashPassword('Jane-pass-123'));
  server = createApp(db).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

/** A tiny browser: keeps its own login cookie. */
function browser() {
  let cookie = '';
  return async (path, { method = 'GET', body, raw = false } = {}) => {
    const res = await fetch(base + path, {
      method, redirect: 'manual',
      headers: { ...(raw ? {} : { 'X-Requested-With': 'fetch' }), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, data: ct.includes('json') ? await res.json() : await res.text() };
  };
}
const priceId = (name) => db.prepare('SELECT id FROM prices WHERE name = ?').get(name).id;
const today = () => nairobiDate();
const tomorrow = () => nairobiDate(Date.now() + 86400e3); // 10:00 tomorrow is always open (Sundays too)

async function customer(phone = '0712345678', name = 'Amina') {
  const b = browser();
  const r = await b('/api/signup', { method: 'POST', body: { name, phone, password: 'Laundry-day-77', wantsOffers: true } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return b;
}
async function staffLogin(username = 'jane', password = 'Jane-pass-123') {
  const b = browser();
  assert.equal((await b('/api/login', { method: 'POST', body: { username, password } })).status, 200);
  return b;
}
const book = (b, extra = {}) => b('/api/my/orders', { method: 'POST', body: {
  location: 'Zimmerman, Block C', pickupDate: tomorrow(), pickupTime: '10:00',
  items: { [priceId('Basket')]: 1, [priceId('Wash, fold and iron')]: 2.5 }, ...extra } });

test('pages and public data load', async () => {
  const b = browser();
  for (const p of ['/', '/login', '/signup', '/account', '/track', '/staff']) assert.equal((await b(p, { raw: true })).status, 200, p);
  const pub = await b('/api/public');
  assert.equal(pub.data.prices.length, 6);
  assert.equal(pub.data.business.name, '888 Laundry Mart');
});

test('changes without the fetch header are blocked', async () => {
  const b = browser();
  const r = await b('/api/login', { method: 'POST', body: { username: 'owner', password: 'Owner-pass-123' }, raw: true });
  assert.equal(r.status, 403);
});

test('guests cannot book; customers can, and see the order with its steps', async () => {
  const guest = browser();
  assert.equal((await book(guest)).status, 401);
  const c = await customer();
  const r = await book(c);
  assert.equal(r.status, 201);
  assert.match(r.data.number, /^\d{6}-01$/);
  const mine = await c('/api/my/orders');
  const o = mine.data.active[0];
  assert.equal(o.status, 'pending');
  assert.equal(o.total, 850);
  assert.equal(o.steps[0].current, true);
  assert.equal(o.history, undefined); // staff names are not shown to customers
});

test('customers only ever see their own orders', async () => {
  const a = await customer('0711000001', 'Ann');
  const { data } = await book(a);
  const other = await customer('0711000002', 'Ben');
  assert.equal((await other(`/api/my/orders/${data.number}`)).status, 404);
  assert.equal((await other('/api/my/orders')).data.active.length, 0);
  assert.equal((await other('/api/staff/orders')).status, 403);
});

test('signup checks phone, duplicates and passwords; login works with +254 format', async () => {
  const b = browser();
  let r = await b('/api/signup', { method: 'POST', body: { name: 'X', phone: '123', password: 'short' } });
  assert.equal(r.status, 400);
  assert.ok(r.data.errors.phone && r.data.errors.password);
  await customer('0722111222', 'Brian');
  r = await b('/api/signup', { method: 'POST', body: { name: 'Brian', phone: '0722 111 222', password: 'Laundry-day-77' } });
  assert.match(r.data.errors.phone, /already exists/);
  r = await b('/api/login', { method: 'POST', body: { username: '+254 722 111 222', password: 'Laundry-day-77' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.role, 'customer');
  r = await b('/api/login', { method: 'POST', body: { username: '0722111222', password: 'wrong-password' } });
  assert.equal(r.status, 400);
});

test('employee moves an order through every step; history records who', async () => {
  const c = await customer('0733000111', 'Cate');
  const { data } = await book(c);
  const s = await staffLogin();
  const steps = ['confirmed', 'picked_up', 'in_queue', 'spotting', 'washing', 'drying', 'ready', 'en_route', 'completed'];
  for (const want of steps) {
    const r = await s(`/api/staff/orders/${data.number}/status`, { method: 'POST', body: { action: 'next' } });
    if (want === 'completed') { assert.equal(r.data.order, null); assert.equal(r.data.finished, true); }
    else assert.equal(r.data.order.status, want);
  }
  // Finished orders disappear for employees; the owner still sees them.
  assert.equal((await s(`/api/staff/orders/${data.number}`)).status, 404);
  const owner = await staffLogin('owner', 'Owner-pass-123');
  const o = (await owner(`/api/staff/orders/${data.number}`)).data.order;
  assert.equal(o.statusLabel, 'Delivered');
  assert.equal(o.history.length, 10);
  assert.equal(o.history.at(-1).by, 'Jane');
  assert.equal(o.history[0].by, 'Customer (online)');
  const r = await owner(`/api/staff/orders/${data.number}/status`, { method: 'POST', body: { action: 'set', status: 'washing' } });
  assert.equal(r.data.order.status, 'washing');
  const mine = (await c('/api/my/orders')).data.active[0];
  assert.equal(mine.statusLabel, 'Washing'); // the customer sees the change
});

test('walk-in drop-off: skips pickup steps, payment needs M-Pesa code, shows in account with same phone', async () => {
  const c = await customer('0744555666', 'Dan');
  const s = await staffLogin('owner', 'Owner-pass-123');
  const body = { name: 'Dan', phone: '0744 555 666', service: 'drop', items: { [priceId('Basket')]: 2 }, payAmount: 500, payMethod: 'mpesa' };
  let r = await s('/api/staff/orders', { method: 'POST', body });
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'payCode');
  r = await s('/api/staff/orders', { method: 'POST', body: { ...body, payCode: 'slk4h7xq2p' } });
  assert.equal(r.status, 201);
  const o = (await s(`/api/staff/orders/${r.data.number}`)).data.order;
  assert.equal(o.status, 'in_queue');
  assert.equal(o.balance, 700);
  assert.equal(o.payments[0].code, 'SLK4H7XQ2P');
  assert.equal(o.steps.length, 6);
  assert.equal((await c('/api/my/orders')).data.active.length, 1);
});

test('editing keeps the price an order was charged', async () => {
  const s = await staffLogin('owner', 'Owner-pass-123');
  const { data } = await s('/api/staff/orders', { method: 'POST', body: { name: 'Eve', phone: '0755000111', service: 'drop', items: { [priceId('Basket')]: 1 } } });
  const owner = await staffLogin('owner', 'Owner-pass-123');
  const bid = priceId('Basket');
  await owner(`/api/owner/prices/${bid}`, { method: 'PUT', body: { name: 'Basket', price: 650, unit: 'each', note: '', sortOrder: 0, active: true } });
  await s(`/api/staff/orders/${data.number}`, { method: 'PUT', body: { name: 'Eve', phone: '0755000111', service: 'drop', items: { [bid]: 2 } } });
  const o = (await s(`/api/staff/orders/${data.number}`)).data.order;
  assert.equal(o.total, 1200);
  await owner(`/api/owner/prices/${bid}`, { method: 'PUT', body: { name: 'Basket', price: 600, unit: 'each', note: 'One size only, up to 13 kg', sortOrder: 0, active: true } });
});

test('offers: members-only codes, minimums and expiry', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123');
  let r = await owner('/api/owner/offers', { method: 'POST', body: { title: 'Festive 10%', code: 'xmas10', kind: 'percent', value: 10, membersOnly: true } });
  assert.equal(r.status, 201);
  await owner('/api/owner/offers', { method: 'POST', body: { title: 'Old', code: 'OLD', kind: 'percent', value: 5, membersOnly: false, endsOn: '2020-01-01' } });
  const guestView = await browser()('/api/public');
  assert.equal(guestView.data.offers.length, 0);
  assert.equal(guestView.data.memberOffers, 1);
  const c = await customer('0766000111', 'Faith');
  assert.equal((await c('/api/public')).data.offers[0].code, 'XMAS10');
  r = await book(c, { offerCode: 'old' });
  assert.equal(r.data.field, 'offerCode');
  r = await book(c, { offerCode: 'xmas10' });
  const o = (await c(`/api/my/orders/${r.data.number}`)).data.order;
  assert.equal(o.discount, 85);
  assert.equal(o.total, 765);
});

test('employees cannot open owner pages; owner can', async () => {
  const s = await staffLogin();
  for (const p of ['/api/owner/money', '/api/owner/customers', '/api/owner/prices', '/api/owner/offers', '/api/owner/staff', '/api/owner/expenses'])
    assert.equal((await s(p)).status, 403, p);
  assert.equal((await s('/api/staff/pickups')).status, 200);
  const owner = await staffLogin('owner', 'Owner-pass-123');
  const m = await owner('/api/owner/money');
  assert.ok(m.data.today >= 500);
  assert.equal(m.data.days.length, 14);
  assert.ok((await owner('/api/owner/customers?offers=1')).data.customers.every((c) => c.wantsOffers));
});

test('owner adds and switches off an employee', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123');
  let r = await owner('/api/owner/staff', { method: 'POST', body: { name: 'Peter', username: 'Peter', password: 'Shop-floor-99' } });
  assert.equal(r.status, 201);
  const p = await staffLogin('peter', 'Shop-floor-99');
  assert.equal((await p('/api/staff/orders')).status, 200);
  const id = db.prepare("SELECT id FROM users WHERE username = 'peter'").get().id;
  await owner(`/api/owner/staff/${id}`, { method: 'PUT', body: { active: false } });
  assert.equal((await p('/api/staff/orders')).status, 401);
});

test('track by order number needs the matching phone', async () => {
  const s = await staffLogin('owner', 'Owner-pass-123');
  const { data } = await s('/api/staff/orders', { method: 'POST', body: { name: 'Gina', phone: '0777000111', service: 'drop', items: { [priceId('Duvet')]: 1 } } });
  const b = browser();
  assert.equal((await b('/api/track', { method: 'POST', body: { number: data.number, phone: '0799999999' } })).status, 404);
  const r = await b('/api/track', { method: 'POST', body: { number: data.number, phone: '+254777000111' } });
  assert.equal(r.data.order.statusLabel, 'In queue');
});

test('order numbers count up within the day', async () => {
  const nums = db.prepare('SELECT number FROM orders ORDER BY id').all().map((r) => r.number);
  assert.equal(new Set(nums).size, nums.length);
  assert.ok(nums.at(-1).endsWith('-' + String(nums.length).padStart(2, '0')));
});

test('employees see orders in progress but no money, and cannot take payments', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123');
  const { data } = await owner('/api/staff/orders', { method: 'POST', body: { name: 'Hana', phone: '0788000111', service: 'drop', items: { [priceId('Basket')]: 1 }, payAmount: 200, payMethod: 'cash' } });
  const s = await staffLogin();
  const list = await s('/api/staff/orders?filter=unpaid');      // not allowed: falls back to in-progress
  const mine = list.data.orders.find((o) => o.number === data.number);
  assert.ok(mine);
  for (const k of ['total', 'paid', 'balance', 'payments', 'deliveryFee', 'discount']) assert.equal(mine[k], undefined, k);
  assert.equal(mine.lines[0].price, undefined);
  const one = (await s(`/api/staff/orders/${data.number}`)).data;
  assert.equal(one.order.balance, undefined);
  assert.ok(!one.statuses.some((x) => x.key === 'cancelled'));
  assert.equal((await s(`/api/staff/orders/${data.number}/payments`, { method: 'POST', body: { amount: 100, method: 'cash' } })).status, 403);
  assert.equal((await s(`/api/staff/orders/${data.number}/status`, { method: 'POST', body: { action: 'set', status: 'cancelled' } })).status, 400);
  const done = await s('/api/staff/orders?filter=done');
  assert.ok(done.data.orders.every((o) => !o.closed));
  // Employees can't change money when editing
  await s(`/api/staff/orders/${data.number}`, { method: 'PUT', body: { name: 'Hana', service: 'drop', items: { [priceId('Basket')]: 1 }, discount: 600 } });
  assert.equal((await owner(`/api/staff/orders/${data.number}`)).data.order.discount, 0);
});

test('only the owner adds customers; employees can only order for listed customers', async () => {
  const s = await staffLogin();
  let r = await s('/api/staff/orders', { method: 'POST', body: { name: 'New Person', phone: '0790111222', service: 'drop', items: { [priceId('Duvet')]: 1 } } });
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'phone');
  assert.equal((await s('/api/owner/customers', { method: 'POST', body: { name: 'X', phone: '0790111222' } })).status, 403);
  const owner = await staffLogin('owner', 'Owner-pass-123');
  r = await owner('/api/owner/customers', { method: 'POST', body: { name: 'New Person', phone: '0790 111 222', location: 'Block D, house 4', wantsOffers: true } });
  assert.equal(r.status, 201);
  assert.equal((await owner('/api/owner/customers', { method: 'POST', body: { name: 'Again', phone: '0790111222' } })).status, 400);
  const listed = (await owner('/api/owner/customers?q=New')).data.customers[0];
  assert.equal(listed.location, 'Block D, house 4');
  r = await s('/api/staff/orders', { method: 'POST', body: { name: 'New Person', phone: '0790111222', service: 'drop', items: { [priceId('Duvet')]: 1 } } });
  assert.equal(r.status, 201);
  r = await owner(`/api/owner/customers/${listed.id}`, { method: 'PUT', body: { name: 'New Person', phone: '0790111222', location: 'Block E' } });
  assert.equal(r.status, 200);
});

test('anyone can book without an account; members-only codes need an account', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123');
  await owner('/api/owner/offers', { method: 'POST', body: { title: 'Everyone 50 off', code: 'ALL50', kind: 'fixed', value: 50, membersOnly: false } });
  const g = browser();
  const body = { name: 'Ivy', phone: '0712 000 333', location: 'Zimmerman', pickupDate: tomorrow(), pickupTime: '11:30', items: { [priceId('Basket')]: 1 } };
  let r = await g('/api/book', { method: 'POST', body: { ...body, offerCode: 'XMAS10' } });
  assert.equal(r.data.field, 'offerCode');
  r = await g('/api/book', { method: 'POST', body: { ...body, offerCode: 'all50' } });
  assert.equal(r.status, 201);
  const t = await g('/api/track', { method: 'POST', body: { number: r.data.number, phone: '0712000333' } });
  assert.equal(t.data.order.status, 'pending');
  assert.equal(t.data.order.total, 550);
  r = await g('/api/book', { method: 'POST', body: { ...body, name: 'Ivy W' } });
  assert.equal(r.status, 201);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM customers WHERE phone = '0712000333'").get().n, 1); // reused, not duplicated
  assert.equal((await g('/api/book', { method: 'POST', body: { ...body, phone: '12' } })).data.field, 'phone');
});

test('owner records expenses and sees profit', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123');
  let r = await owner('/api/owner/expenses', { method: 'POST', body: { day: today(), category: 'Detergent and supplies', amount: 1500, method: 'mpesa', description: '20 L detergent' } });
  assert.equal(r.status, 201);
  r = await owner('/api/owner/expenses', { method: 'POST', body: { day: today(), category: 'Rent', amount: 0 } });
  assert.equal(r.data.field, 'amount');
  const e = (await owner('/api/owner/expenses')).data;
  assert.equal(e.total, 1500);
  assert.equal(e.profit, e.takings - 1500);
  const m = (await owner('/api/owner/money')).data;
  assert.equal(m.monthExpenses, 1500);
  assert.equal((await owner('/api/owner/expenses/' + e.expenses[0].id, { method: 'DELETE' })).status, 200);
  assert.equal((await owner('/api/owner/expenses')).data.total, 0);
});

test('employees count clothes; customers see the count but not who counted', async () => {
  const c = await customer('0701222333', 'Kim');
  const { data } = await book(c);
  const s = await staffLogin();
  const kinds = (await s('/api/staff/pieces')).data.pieces.map((p) => p.key);
  assert.deepEqual(kinds, ['shirts', 'trousers', 'socks', 'odd_socks', 'towels', 'bedding', 'curtains', 'duvets', 'mats', 'shoes', 'bags', 'carpets']);
  let r = await s(`/api/staff/orders/${data.number}/pieces`, { method: 'PUT', body: { pieces: { shirts: 2.5 } } });
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'piece_shirts');
  r = await s(`/api/staff/orders/${data.number}/pieces`, { method: 'PUT', body: { pieces: { shirts: 12, trousers: '5', socks: 4, odd_socks: 1, towels: 0, hacked: 99 } } });
  assert.equal(r.status, 200);
  assert.equal(r.data.order.pieces.total, 22);
  assert.equal(r.data.order.pieces.by, 'Jane');
  assert.equal(r.data.order.pieces.counts.hacked, undefined);
  const mine = (await c(`/api/my/orders/${data.number}`)).data.order;
  assert.equal(mine.pieces.total, 22);
  assert.equal(mine.pieces.list[0].label, 'Shirts and tops');
  assert.equal(mine.pieces.by, undefined);
  // Counting while entering a new order
  const owner = await staffLogin('owner', 'Owner-pass-123');
  r = await owner('/api/staff/orders', { method: 'POST', body: { name: 'Lee', phone: '0701999888', service: 'drop', items: { [priceId('Basket')]: 1 }, pieces: { towels: 3, bags: 1 } } });
  const o = (await owner(`/api/staff/orders/${r.data.number}`)).data.order;
  assert.equal(o.pieces.total, 4);
  // Clearing every box removes the count
  r = await owner(`/api/staff/orders/${r.data.number}/pieces`, { method: 'PUT', body: { pieces: {} } });
  assert.equal(r.data.order.pieces, null);
});

test('customer code names: staff set them, search finds them, customers never see them', async () => {
  const c = await customer('0702333444', 'Joy Achieng');
  const { data } = await book(c);
  const s = await staffLogin();
  const order = (await s(`/api/staff/orders/${data.number}`)).data.order;
  let r = await s(`/api/staff/customers/${order.customer.id}/code`, { method: 'PUT', body: { code: '<b>bad</b>' } });
  assert.equal(r.data.field, 'code');
  r = await s(`/api/staff/customers/${order.customer.id}/code`, { method: 'PUT', body: { code: 'Mama Joy' } });
  assert.equal(r.data.code, 'Mama Joy');
  // Codes are unique, ignoring capitals
  const owner = await staffLogin('owner', 'Owner-pass-123');
  r = await owner('/api/owner/customers', { method: 'POST', body: { name: 'Other', phone: '0702555666', code: 'MAMA JOY' } });
  assert.equal(r.data.field, 'code');
  r = await owner('/api/owner/customers', { method: 'POST', body: { name: 'Old Client', phone: '0702555666', code: 'OLD-7', location: 'Block F' } });
  assert.equal(r.status, 201);
  // Employee search: by code, by name, by phone digits; a few matches, phones masked
  let found = (await s('/api/staff/customers/search?q=mama joy')).data.customers;
  assert.equal(found[0].name, 'Joy Achieng');
  assert.equal(found[0].phone, '••• ••• 444');
  found = (await s('/api/staff/customers/search?q=old-7')).data.customers;
  assert.equal(found[0].location, 'Block F');
  found = (await s('/api/staff/customers/search?q=0702555')).data.customers;
  assert.equal(found[0].code, 'OLD-7');
  assert.equal((await s('/api/staff/customers/search?q=a')).data.customers.length, 0);
  assert.equal((await owner('/api/staff/customers/search?q=OLD-7')).data.customers[0].phone, '0702555666');
  // An employee places an order by picking the customer, without typing the phone
  r = await s('/api/staff/orders', { method: 'POST', body: { customerId: found[0].id, service: 'delivery', items: { [priceId('Basket')]: 1 } } });
  assert.equal(r.status, 201);
  const o2 = (await s(`/api/staff/orders/${r.data.number}`)).data.order;
  assert.equal(o2.customer.code, 'OLD-7');
  assert.equal(o2.location, 'Block F'); // taken from the customer
  // Order search finds the code too
  assert.ok((await s('/api/staff/orders?q=OLD-7')).data.orders.some((o) => o.number === r.data.number));
  // The customer never sees their code
  const mine = (await c(`/api/my/orders/${data.number}`)).data.order;
  assert.equal(mine.customer.code, undefined);
  assert.ok(!JSON.stringify((await c('/api/my/orders')).data).includes('Mama Joy'));
});

test('payments record which logged-in account confirmed them', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123');
  const { data } = await owner('/api/staff/orders', { method: 'POST', body: { name: 'Pay Test', phone: '0703000111', service: 'drop', items: { [priceId('Duvet')]: 1 } } });
  await owner(`/api/staff/orders/${data.number}/payments`, { method: 'POST', body: { amount: 500, method: 'mpesa', code: 'ab12cd34ef', by: 'Someone Else' } });
  const o = (await owner(`/api/staff/orders/${data.number}`)).data.order;
  assert.equal(o.payments[0].by, 'Robert'); // from the login, not from anything typed
  const m = (await owner('/api/owner/money')).data;
  assert.equal(m.payments.find((p) => p.number === data.number).by, 'Robert');
});

test('pickup times: working hours, no past dates, after closing means tomorrow', () => {
  // 2026-12-19 is a Saturday, 2026-12-20 a Sunday, 2026-12-21 a Monday.
  const sat10 = '2026-12-19T10:00';
  assert.equal(slotProblem('2026-12-19T12:00', sat10), '');
  assert.equal(slotProblem('2026-12-19T20:30', sat10), '');                 // last slot of the day
  assert.match(slotProblem('2026-12-19T20:31', sat10), /8:00 am to 8:30 pm/);
  assert.match(slotProblem('2026-12-19T07:30', sat10), /8:00 am to 8:30 pm/);
  assert.match(slotProblem('2026-12-19T09:00', sat10), /time has passed/);
  assert.match(slotProblem('2026-12-18T12:00', sat10), /date has passed/);
  assert.equal(slotProblem('2026-12-20T14:00', sat10), '');                 // Sunday until 2 pm
  assert.match(slotProblem('2026-12-20T15:00', sat10), /Sundays from 8:00 am to 2:00 pm/);
  const sat2045 = '2026-12-19T20:45';                                       // after closing
  assert.match(slotProblem('2026-12-19T20:30', sat2045), /closed for today/);
  assert.equal(slotProblem('2026-12-20T08:00', sat2045), '');               // next day is fine
  assert.match(slotProblem('2026-12-20T09:00', '2026-12-20T14:30'), /closed for today/);
  assert.equal(slotProblem('2026-12-21T08:00', '2026-12-20T14:30'), '');
  assert.match(slotProblem('', sat10), /Choose a pickup/);
});

test('bookings and staff orders refuse times outside working hours', async () => {
  const c = await customer('0704111222', 'Mo');
  let r = await book(c, { pickupTime: '21:00' });
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'pickupTime');
  r = await book(c, { pickupDate: '2020-01-01' });
  assert.equal(r.data.field, 'pickupDate');
  r = await book(c, { pickupTime: '' });
  assert.equal(r.data.field, 'pickupTime');
  const owner = await staffLogin('owner', 'Owner-pass-123');
  const base = { name: 'Hours Test', phone: '0704999000', service: 'delivery', location: 'Base', items: { [priceId('Basket')]: 1 } };
  r = await owner('/api/staff/orders', { method: 'POST', body: { ...base, pickupAt: tomorrow() + 'T22:00' } });
  assert.equal(r.data.field, 'pickupAt');
  r = await owner('/api/staff/orders', { method: 'POST', body: { ...base, pickupAt: tomorrow() + 'T10:00', deliverAt: tomorrow() + 'T09:00' } });
  assert.equal(r.data.field, 'deliverAt');
  r = await owner('/api/staff/orders', { method: 'POST', body: { ...base, pickupAt: tomorrow() + 'T10:00', deliverAt: tomorrow() + 'T13:30' } });
  assert.equal(r.status, 201);
  // Editing an order with an old pickup time still works, as long as the time isn't changed.
  db.prepare("UPDATE orders SET pickup_at = '2020-01-01T10:00' WHERE number = ?").run(r.data.number);
  const e = await owner(`/api/staff/orders/${r.data.number}`, { method: 'PUT', body: { ...base, pickupAt: '2020-01-01T10:00', deliverAt: tomorrow() + 'T13:30', notes: 'edited' } });
  assert.equal(e.status, 200);
  const pub = (await browser()('/api/public')).data;
  assert.deepEqual(pub.business.hours[0], ['08:00', '14:00']);
});
