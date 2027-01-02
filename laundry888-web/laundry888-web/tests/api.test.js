// Run with: npm test   (uses a temporary in-memory database, never data/laundry.db)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, seedPrices } from '../lib/db.js';
import { hashPassword, ensureRootAdmin } from '../lib/auth.js';
import { createApp } from '../server.js';
import { smsFromEnv, deliveryText, ownerText } from '../lib/sms.js';
import { whatsappFromEnv, TEMPLATES } from '../lib/whatsapp.js';
import { nairobiDate, slotProblem, loadOrder, customerView } from '../lib/logic.js';

let server, base, db, mailDown = false, smsDown = false;
const mails = [], texts = [];
// A stand-in for Mobile Sasa's WhatsApp API, with the answers its documentation shows.
const wa = { joined: false, templates: [], sent: [], failed: [], approve: 'PENDING', refuse: '', forbid: false };
async function waApi(url, { method, body }) {
  const path = url.split('/whatsapp')[1].split('?')[0], b = body && JSON.parse(body);
  const ok = (data, status = 200) => new Response(JSON.stringify({ success: true, data }), { status });
  if (wa.forbid) return new Response('{"success":false,"error":"Forbidden"}', { status: 403 });
  if (path === '/platform') return ok({ available: true, joined: wa.joined });
  if (path === '/platform/join') { wa.joined = true; return ok({}); }
  if (path === '/accounts') return ok({ accounts: wa.joined ? [{ uuid: 'acc', is_platform: true, granted: true, status: true }] : [] });
  if (path === '/pricing') return ok({ utility: 2.5 });
  if (path === '/accounts/acc/templates' && method === 'POST') { wa.templates.push({ uuid: 't' + wa.templates.length, mine: true, ...b }); return ok({ status: 'PENDING' }, 201); }
  if (path === '/accounts/acc/templates') return ok({ templates: wa.templates.map((t) => ({ ...t, status: wa.approve })) });
  if (path === '/messages') return ok({ messages: wa.failed });
  if (path === '/send') {
    if (wa.refuse) return new Response(JSON.stringify({ success: false, error: wa.refuse }), { status: 422 });
    wa.sent.push({ key: wa.templates.find((t) => t.uuid === b.template_uuid).display_name, to: b.recipients[0], params: b.params });
    return ok({ accepted: 1, rejected: 0 });
  }
  throw new Error('unexpected ' + path);
}
before(async () => {
  db = openDb(':memory:');
  seedPrices(db);
  db.prepare("INSERT INTO users (username, password_hash, role, name) VALUES ('owner', ?, 'owner', 'Robert')").run(await hashPassword('Owner-pass-123'));
  db.prepare("INSERT INTO users (username, password_hash, role, name) VALUES ('jane', ?, 'staff', 'Jane')").run(await hashPassword('Jane-pass-123'));
  server = createApp(db, { sendMail: async (m) => { if (mailDown) throw new Error('down'); mails.push(m); },
    sendSms: async (phone, message) => { if (smsDown) throw new Error('the SMS account has no credit left'); texts.push({ phone, message }); },
    whatsapp: whatsappFromEnv({ SMS_TOKEN: 'mbs_x' }, waApi), recheckAfter: [20] }).listen(0);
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
    if (want === 'spotting') {
      // can't go to spotting before the clothes are counted
      const blocked = await s(`/api/staff/orders/${data.number}/status`, { method: 'POST', body: { action: 'next' } });
      assert.equal(blocked.status, 400);
      assert.match(blocked.data.error, /Count the clothes/);
      await s(`/api/staff/orders/${data.number}/pieces`, { method: 'PUT', body: { pieces: { shirts: 5, trousers: 3 } } });
    }
    const r = await s(`/api/staff/orders/${data.number}/status`, { method: 'POST', body: { action: 'next' } });
    // delivered but not paid: the employee can still see it to collect the money
    if (want === 'completed') { assert.equal(r.data.finished, true); assert.ok(r.data.order.balance > 0); }
    else assert.equal(r.data.order.status, want);
  }
  // Delivered and unpaid stays visible to employees until it's paid.
  assert.equal((await s(`/api/staff/orders/${data.number}`)).status, 200);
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
  assert.equal(r.data.order.statusLabel, 'Waiting to be washed'); // plain words for customers
});

test('order numbers count up within the day', async () => {
  const nums = db.prepare('SELECT number FROM orders ORDER BY id').all().map((r) => r.number);
  assert.equal(new Set(nums).size, nums.length);
  assert.ok(nums.at(-1).endsWith('-' + String(nums.length).padStart(2, '0')));
});

test('employees see each bill, take payments under their own name and see the Unpaid list, but no shop totals', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123');
  const { data } = await owner('/api/staff/orders', { method: 'POST', body: { name: 'Hana', phone: '0788000111', service: 'drop', items: { [priceId('Basket')]: 1 }, payAmount: 200, payMethod: 'cash' } });
  const s = await staffLogin();
  const list = await s('/api/staff/orders?filter=unpaid');
  const mine = list.data.orders.find((o) => o.number === data.number);
  assert.ok(mine, 'on the Unpaid list');
  assert.equal(mine.balance, 400);
  assert.ok(list.data.orders.every((o) => o.balance > 0));
  const one = (await s(`/api/staff/orders/${data.number}`)).data;
  assert.equal(one.order.total, 600);
  assert.ok(!one.statuses.some((x) => x.key === 'cancelled'));
  // the employee records a payment; their name is saved as who confirmed it
  const paid = await s(`/api/staff/orders/${data.number}/payments`, { method: 'POST', body: { amount: 400, method: 'mpesa', code: 'ULJ9T6AAAA' } });
  assert.equal(paid.status, 201);
  assert.equal(paid.data.order.balance, 0);
  const p = (await owner(`/api/staff/orders/${data.number}`)).data.order.payments.at(-1);
  const who = (await s('/api/me')).data.user.name;
  assert.equal(p.by, who);
  assert.equal((await s(`/api/staff/orders/${data.number}/payments`, { method: 'POST', body: { amount: 10, method: 'mpesa', code: 'xyz' } })).status, 400);
  // still owner-only: shop money, cancelling, finished list, discounts
  assert.equal((await s('/api/owner/money')).status, 403);
  assert.equal((await s(`/api/staff/orders/${data.number}/status`, { method: 'POST', body: { action: 'set', status: 'cancelled' } })).status, 400);
  const done = await s('/api/staff/orders?filter=done');
  assert.ok(done.data.orders.every((o) => !o.closed));
  await s(`/api/staff/orders/${data.number}`, { method: 'PUT', body: { name: 'Hana', service: 'drop', items: { [priceId('Basket')]: 1 }, discount: 600 } });
  assert.equal((await owner(`/api/staff/orders/${data.number}`)).data.order.discount, 0);
  // the owner sees totals per person
  const m = (await owner('/api/owner/money?show=today')).data;
  assert.ok(m.byPerson.some((b) => b.name === who && b.total >= 400));
});

test('employees can open a delivered order that still owes, to collect the money', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123');
  const { data } = await owner('/api/staff/orders', { method: 'POST', body: { name: 'Owes Later', phone: '0788000222', service: 'drop', items: { [priceId('Duvet')]: 1 } } });
  await owner(`/api/staff/orders/${data.number}/pieces`, { method: 'PUT', body: { pieces: { duvets: 1 } } });
  await owner(`/api/staff/orders/${data.number}/status`, { method: 'POST', body: { action: 'set', status: 'completed' } });
  const s = await staffLogin();
  const o = (await s(`/api/staff/orders/${data.number}`)).data.order;
  assert.equal(o.balance, 500);
  assert.equal((await s(`/api/staff/orders/${data.number}/payments`, { method: 'POST', body: { amount: 500, method: 'cash' } })).status, 201);
  assert.equal((await s(`/api/staff/orders/${data.number}`)).status, 404);   // paid and finished: owner only now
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

test('a pickup can never be moved to or past the delivery time', async () => {
  const day = (n) => nairobiDate(Date.now() + n * 86400e3);
  const c = await customer('0704111333', 'Lulu');
  const { number } = (await book(c)).data;
  const owner = await staffLogin('owner', 'Owner-pass-123');
  const edit = { name: 'Lulu', service: 'delivery', location: 'Base', items: { [priceId('Basket')]: 1 } };
  const save = (pickupAt, deliverAt) => owner(`/api/staff/orders/${number}`, { method: 'PUT', body: { ...edit, pickupAt, deliverAt } });
  const move = (pickupDate, pickupTime) => c(`/api/my/orders/${number}/reschedule`, { method: 'POST', body: { pickupDate, pickupTime } });
  assert.equal((await save(day(1) + 'T10:00', day(2) + 'T10:00')).status, 200);
  for (const [d, t] of [[day(3), '10:00'], [day(2), '10:30'], [day(2), '10:00']]) {
    const r = await move(d, t);
    assert.equal(r.status, 400, `${d} ${t}`);
    assert.equal(r.data.field, 'pickupTime');
    assert.match(r.data.error, /Your delivery is set for .*, 10:00\. Choose a pickup time before that/);
  }
  assert.equal((await c(`/api/my/orders/${number}`)).data.order.pickupAt, day(1) + 'T10:00'); // nothing was saved
  assert.equal((await move(day(2), '09:30')).status, 200); // same day, before the delivery, is fine
  // Staff can't save it on an edit either, and can correct an order that already has the wrong dates.
  let r = await save(day(3) + 'T10:00', day(2) + 'T10:00');
  assert.equal(r.data.field, 'deliverAt');
  db.prepare('UPDATE orders SET pickup_at = ? WHERE number = ?').run(day(3) + 'T10:00', number);
  r = await save(day(3) + 'T10:00', day(4) + 'T10:00');
  assert.equal(r.status, 200);
});

test('customer experience: plain words, weigh it for me, cancel and change pickup', async () => {
  const c = await customer('0705111222', 'Nia');
  let r = await book(c, { items: {} });
  assert.equal(r.data.field, 'items');
  r = await book(c, { items: {}, weighLater: true });
  assert.equal(r.status, 201);
  let o = (await c(`/api/my/orders/${r.data.number}`)).data.order;
  assert.equal(o.weighLater, true);
  assert.equal(o.total, 0);
  assert.equal(o.statusLabel, 'Booking received');
  assert.ok(o.steps.some((s) => s.label === 'Removing stains'));
  assert.ok(!o.steps.some((s) => /Spotting|En route|Pending/.test(s.label)));
  assert.equal(o.canChange, true);
  // move the pickup; a confirmed pickup goes back to waiting for confirmation
  const owner = await staffLogin('owner', 'Owner-pass-123');
  await owner(`/api/staff/orders/${o.number}/status`, { method: 'POST', body: { action: 'next' } });
  r = await c(`/api/my/orders/${o.number}/reschedule`, { method: 'POST', body: { pickupDate: tomorrow(), pickupTime: '23:00' } });
  assert.equal(r.status, 400);
  r = await c(`/api/my/orders/${o.number}/reschedule`, { method: 'POST', body: { pickupDate: tomorrow(), pickupTime: '12:30' } });
  assert.equal(r.data.order.pickupAt, tomorrow() + 'T12:30');
  assert.equal(r.data.order.status, 'pending');
  // cancel works before pickup, not after
  r = await c(`/api/my/orders/${o.number}/cancel`, { method: 'POST' });
  assert.equal(r.data.order.statusLabel, 'Cancelled');
  const { data } = await book(c);
  await owner(`/api/staff/orders/${data.number}/status`, { method: 'POST', body: { action: 'set', status: 'picked_up' } });
  r = await c(`/api/my/orders/${data.number}/cancel`, { method: 'POST' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /already have your laundry/);
  // another customer can't touch it
  const other = await customer('0705999000', 'Zed');
  assert.equal((await other(`/api/my/orders/${o.number}/cancel`, { method: 'POST' })).status, 400);
});

test('a guest who books and then signs up on the same phone keeps the booking', async () => {
  const g = browser();
  const body = { name: 'Olive', phone: '0706111222', location: 'Base', pickupDate: tomorrow(), pickupTime: '10:30', items: { [priceId('Basket')]: 1 } };
  const b = await g('/api/book', { method: 'POST', body });
  assert.equal(b.status, 201);
  // someone else signing up with that number on another phone does NOT get the booking
  const stranger = browser();
  // (same browser keeps the claim cookie)
  const r = await g('/api/signup', { method: 'POST', body: { name: 'Olive A', phone: '0706111222', password: 'Laundry-day-77' } });
  assert.equal(r.data.keptOrders, 1);
  const mine = (await g('/api/my/orders')).data.active;
  assert.equal(mine[0].number, b.data.number);
  // a guest booking by phone 0706222333 from one device; signup from another device starts empty
  const g2 = browser();
  await g2('/api/book', { method: 'POST', body: { ...body, phone: '0706222333' } });
  const r2 = await stranger('/api/signup', { method: 'POST', body: { name: 'Not Them', phone: '0706222333', password: 'Laundry-day-77' } });
  assert.equal(r2.data.keptOrders, 0);
  assert.equal((await stranger('/api/my/orders')).data.active.length, 0);
});

test('forgotten password: owner resets it, customer changes it', async () => {
  const c = await customer('0707111222', 'Pat');
  const owner = await staffLogin('owner', 'Owner-pass-123');
  const s = await staffLogin();
  const id = db.prepare("SELECT id FROM customers WHERE phone = '0707111222'").get().id;
  assert.equal((await s(`/api/owner/customers/${id}/password`, { method: 'POST' })).status, 403);
  const { password } = (await owner(`/api/owner/customers/${id}/password`, { method: 'POST' })).data;
  assert.match(password, /^[A-Za-z]+-\d{4}-[A-Za-z]+$/);
  assert.equal((await c('/api/my/orders')).status, 401); // old login ended
  const again = browser();
  assert.equal((await again('/api/login', { method: 'POST', body: { username: '0707111222', password } })).status, 200);
  let r = await again('/api/my/password', { method: 'POST', body: { current: 'wrong', password: 'Fresh-linen-55' } });
  assert.equal(r.data.field, 'current');
  r = await again('/api/my/password', { method: 'POST', body: { current: password, password: 'Fresh-linen-55' } });
  assert.equal(r.status, 200);
  assert.equal((await again('/api/my/orders')).status, 200); // still logged in on this phone
  assert.equal((await browser()('/api/login', { method: 'POST', body: { username: '0707111222', password: 'Fresh-linen-55' } })).status, 200);
});

test('guest booking limit is per phone number, not per shared mobile address', async () => {
  const g = browser();
  const body = { name: 'Quin', phone: '0708000111', location: 'Base', pickupDate: tomorrow(), pickupTime: '09:30', items: { [priceId('Duvet')]: 1 } };
  for (let i = 0; i < 6; i++) assert.equal((await g('/api/book', { method: 'POST', body })).status, 201);
  assert.equal((await g('/api/book', { method: 'POST', body })).status, 429);
  // a different customer on the same internet address can still book
  assert.equal((await g('/api/book', { method: 'POST', body: { ...body, phone: '0708000222' } })).status, 201);
});

test('weigh later: employee enters weights, price and promo are worked out, no washing before that', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123');
  await owner('/api/owner/offers', { method: 'POST', body: { title: 'Ten off', code: 'WEIGH10', kind: 'percent', value: 10, membersOnly: false } });
  const g = browser();
  const b = await g('/api/book', { method: 'POST', body: { name: 'Rose', phone: '0709111222', location: 'Base', pickupDate: tomorrow(), pickupTime: '10:00', weighLater: true, offerCode: 'weigh10' } });
  assert.equal(b.status, 201);
  const n = b.data.number;
  const s = await staffLogin();
  for (const step of ['confirmed', 'picked_up', 'in_queue']) {
    const r = await s(`/api/staff/orders/${n}/status`, { method: 'POST', body: { action: 'next' } });
    assert.equal(r.data.order.status, step);
  }
  // can't wash, finish or deliver an unpriced order
  let r = await s(`/api/staff/orders/${n}/status`, { method: 'POST', body: { action: 'next' } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Count the clothes/);   // counting comes first
  await s(`/api/staff/orders/${n}/pieces`, { method: 'PUT', body: { pieces: { towels: 4 } } });
  r = await s(`/api/staff/orders/${n}/status`, { method: 'POST', body: { action: 'next' } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Weigh and price/);       // then pricing
  r = await owner(`/api/staff/orders/${n}/status`, { method: 'POST', body: { action: 'set', status: 'completed' } });
  assert.equal(r.status, 400);
  // employee enters the weights
  r = await s(`/api/staff/orders/${n}/items`, { method: 'PUT', body: { items: {} } });
  assert.equal(r.data.field, 'items');
  r = await s(`/api/staff/orders/${n}/items`, { method: 'PUT', body: { items: { [priceId('Basket')]: 1, [priceId('Wash, fold and iron')]: 3.5 } } });
  assert.equal(r.status, 200);
  assert.ok(r.data.order.total > 0); // employees see the price to collect it
  assert.equal(r.data.order.weighLater, false);
  assert.equal(r.data.order.lines.length, 2);
  const priced = (await owner(`/api/staff/orders/${n}`)).data.order;
  assert.equal(priced.subtotal, 950);
  assert.equal(priced.discount, 95); // the customer's 10% code, applied on pricing
  assert.equal(priced.total, 855);
  r = await s(`/api/staff/orders/${n}/status`, { method: 'POST', body: { action: 'next' } });
  assert.equal(r.data.order.status, 'spotting');
  const t = await g('/api/track', { method: 'POST', body: { number: n, phone: '0709111222' } });
  assert.equal(t.data.order.total, 855);
});

test('owner switches offers off and on, and deletes them', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123');
  await owner('/api/owner/offers', { method: 'POST', body: { title: 'Switch me', code: 'SWITCH5', kind: 'fixed', value: 5, membersOnly: false } });
  const id = (await owner('/api/owner/offers')).data.offers.find((x) => x.code === 'SWITCH5').id;
  const g = browser();
  const codeWorks = async () => (await g('/api/book', { method: 'POST', body: { name: 'Sam', phone: '0710101010', location: 'Base', pickupDate: tomorrow(), pickupTime: '10:00', items: { [priceId('Basket')]: 1 }, offerCode: 'SWITCH5' } })).status === 201;
  assert.equal(await codeWorks(), true);
  assert.equal((await owner(`/api/owner/offers/${id}/active`, { method: 'PATCH', body: { active: false } })).status, 200);
  assert.equal(await codeWorks(), false);
  assert.ok(!(await browser()('/api/public')).data.offers.some((x) => x.code === 'SWITCH5'));
  await owner(`/api/owner/offers/${id}/active`, { method: 'PATCH', body: { active: true } });
  assert.equal(await codeWorks(), true);
  // switching off from the edit form works too
  const o = (await owner('/api/owner/offers')).data.offers.find((x) => x.id === id);
  await owner(`/api/owner/offers/${id}`, { method: 'PUT', body: { ...o, active: false } });
  assert.equal((await owner('/api/owner/offers')).data.offers.find((x) => x.id === id).active, false);
  // delete: past orders keep their discount
  const used = db.prepare('SELECT number, discount FROM orders WHERE offer_id = ?').all(id);
  assert.ok(used.length >= 2);
  assert.equal((await owner(`/api/owner/offers/${id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await owner('/api/owner/offers')).data.offers.some((x) => x.id === id), false);
  assert.equal(db.prepare('SELECT discount FROM orders WHERE number = ?').get(used[0].number).discount, 5);
  assert.equal((await (await staffLogin())(`/api/owner/offers/1`, { method: 'DELETE' })).status, 403); // employees cannot
});

test('M-Pesa codes: real format only, never twice, and a pasted SMS works', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123');
  const { data } = await owner('/api/staff/orders', { method: 'POST', body: { name: 'Mpesa Test', phone: '0711000999', service: 'drop', items: { [priceId('Basket')]: 3 } } });
  const pay = (code, amount = 100) => owner(`/api/staff/orders/${data.number}/payments`, { method: 'POST', body: { amount, method: 'mpesa', code } });
  for (const bad of ['abc', 'ABCDEFGHIJ', '1234567890', 'ULJ9T6KXU', 'ULJ9T6KXUOO', '']) {
    const r = await pay(bad);
    assert.equal(r.status, 400, bad);
    assert.equal(r.data.field, 'code');
  }
  assert.equal((await pay('ulj9t6kxuo')).status, 201);                 // lower case is fine
  const again = await pay('ULJ9T6KXUO');
  assert.equal(again.status, 400);
  assert.match(again.data.error, /already been recorded/);
  const sms = 'ULJ2V7CKHD Confirmed.You have received Ksh600.00 from Vivian  njoroge on 19/12/26 at 3:32 PM  New Pochi balance is Ksh1,300.00.';
  assert.equal((await pay(sms, 600)).status, 201);
  const o = (await owner(`/api/staff/orders/${data.number}`)).data.order;
  assert.deepEqual(o.payments.map((p) => p.code), ['ULJ9T6KXUO', 'ULJ2V7CKHD']);
  // cash needs no code
  assert.equal((await owner(`/api/staff/orders/${data.number}/payments`, { method: 'POST', body: { amount: 50, method: 'cash', code: '' } })).status, 201);
  // a new walk-in order with a payment is checked the same way
  const r = await owner('/api/staff/orders', { method: 'POST', body: { name: 'Mpesa Two', phone: '0711000888', service: 'drop', items: { [priceId('Duvet')]: 1 }, payAmount: 500, payMethod: 'mpesa', payCode: 'ULJ2V7CKHD' } });
  assert.equal(r.data.field, 'payCode');
});

test('more than 100 orders in a day keep counting up', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123');
  const prefix = nairobiDate().split('-').reverse().map((x) => x.slice(-2)).join('') + '-';
  const last = async () => (await owner('/api/staff/orders', { method: 'POST', body: { name: 'Busy', phone: '0744000001', service: 'drop', items: { [priceId('Basket')]: 1 } } }));
  const first = await last();
  db.prepare('UPDATE orders SET number = ? WHERE number = ?').run(prefix + '99', first.data.number);
  assert.equal((await last()).data.number, prefix + '100');
  assert.equal((await last()).data.number, prefix + '101');
});

test('orders can only be moved to steps of their own service', async () => {
  const jane = await staffLogin(), owner = await staffLogin('owner', 'Owner-pass-123');
  const { number } = (await owner('/api/staff/orders', { method: 'POST', body: { name: 'Busy', phone: '0744000001', service: 'drop', items: { [priceId('Basket')]: 1 } } })).data;
  for (const status of ['en_route', 'pending'])
    assert.equal((await jane(`/api/staff/orders/${number}/status`, { method: 'POST', body: { action: 'set', status } })).status, 400, status);
  const { data } = await jane(`/api/staff/orders/${number}`);
  assert.equal(data.order.status, 'in_queue');
  assert.ok(!data.statuses.some((s) => s.key === 'en_route'));
});

test('once the shop has priced an order, only the owner can change the bill', async () => {
  const jane = await staffLogin(), owner = await staffLogin('owner', 'Owner-pass-123');
  const B = priceId('Basket');
  const total = async (n) => (await owner(`/api/staff/orders/${n}`)).data.order.total;
  const edit = (who, n, items, extra = {}) => who(`/api/staff/orders/${n}`, { method: 'PUT', body: { name: 'Bill', service: 'delivery', location: 'Block D', items, ...extra } });
  const items = (who, n, q) => who(`/api/staff/orders/${n}/items`, { method: 'PUT', body: { items: { [B]: q } } });
  const { number: n } = (await owner('/api/staff/orders', { method: 'POST', body: { name: 'Bill', phone: '0744000002', service: 'delivery', location: 'Block C', deliveryFee: 100, items: { [B]: 3 } } })).data;
  assert.equal((await items(jane, n, 1)).status, 400);
  assert.equal((await edit(jane, n, { [B]: 1 })).status, 400);
  assert.equal((await edit(jane, n, { [B]: 3 }, { service: 'drop' })).status, 400, 'would drop the delivery fee');
  assert.equal(await total(n), 1900);
  assert.equal((await edit(jane, n, { [B]: 3 })).status, 200, 'other details can still be edited');
  assert.equal((await edit(owner, n, { [B]: 2 }, { deliveryFee: 100 })).status, 200);
  assert.equal(await total(n), 1300);

  // A customer's own online estimate can be corrected once by an employee, then it is locked.
  const c = await customer('0744000003', 'Estimate');
  const { number: e } = (await book(c, { items: { [B]: 1 } })).data;
  assert.equal((await edit(jane, e, { [B]: 2 })).status, 200);
  assert.equal((await edit(jane, e, { [B]: 1 })).status, 400);
  assert.equal(await total(e), 1200);

  // Starting work also locks it, and moving back a step doesn't unlock it.
  const { number: w } = (await book(c, { items: { [B]: 2 } })).data;
  await jane(`/api/staff/orders/${w}/pieces`, { method: 'PUT', body: { pieces: { shirts: 4 } } });
  for (const status of ['spotting', 'in_queue'])
    assert.equal((await jane(`/api/staff/orders/${w}/status`, { method: 'POST', body: { action: 'set', status } })).status, 200);
  assert.equal((await items(jane, w, 1)).status, 400);
  assert.equal((await c('/api/my/orders')).data.active[0].billLocked, undefined);
});

test('pricing a weigh-later order through Edit keeps the promo discount', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123');
  await owner('/api/owner/offers', { method: 'POST', body: { title: 'Edit ten', code: 'EDIT10', kind: 'percent', value: 10, membersOnly: false } });
  const c = await customer('0744000004', 'Promo');
  const { number } = (await book(c, { items: {}, weighLater: true, offerCode: 'EDIT10' })).data;
  const edit = (discount) => owner(`/api/staff/orders/${number}`, { method: 'PUT', body: { name: 'Promo', service: 'delivery', location: 'Block C', discount, items: { [priceId('Basket')]: 2 } } });
  assert.equal((await edit(0)).status, 200);
  assert.equal((await owner(`/api/staff/orders/${number}`)).data.order.discount, 120);
  await edit(0); // the owner can still remove it afterwards
  assert.equal((await owner(`/api/staff/orders/${number}`)).data.order.discount, 0);
});

test('employees see orders in progress with the first counted on top', async () => {
  const s = await staffLogin(), owner = await staffLogin('owner', 'Owner-pass-123');
  const [a, b, c, d] = ['Aa', 'Bb', 'Cc', 'Dd'].map((x) => `Line ${x}`);
  const num = {};
  for (const [i, name] of [a, b, c, d].entries()) {
    const r = await owner('/api/staff/orders', { method: 'POST', body: { name, phone: `070555000${i}`, service: 'drop', items: { [priceId('Basket')]: 1 } } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    num[name] = r.data.number;
  }
  const pause = () => new Promise((r) => setTimeout(r, 5)); // so each count gets its own time
  const count = async (name, shirts) => { await pause(); assert.equal((await s(`/api/staff/orders/${num[name]}/pieces`, { method: 'PUT', body: { pieces: { shirts } } })).status, 200); };
  const names = async (who) => (await who('/api/staff/orders?filter=active&q=Line')).data.orders.map((o) => o.customer.name);
  await count(c, 3); await count(a, 4); await count(d, 5);
  assert.deepEqual(await names(s), [c, a, d, b]); // b isn't counted yet
  await count(c, 6); // a correction keeps its place
  assert.deepEqual(await names(s), [c, a, d, b]);
  // A count saved by an older version of the app keeps its place too, even when corrected.
  db.prepare('UPDATE piece_counts SET first_counted_at = NULL WHERE order_id = (SELECT id FROM orders WHERE number = ?)').run(num[a]);
  await count(a, 7);
  assert.deepEqual(await names(s), [c, a, d, b]);
  assert.deepEqual(await names(owner), [a, b, c, d]); // the owner's list stays in the order received
});

test('the owner deletes an order at any step; it leaves every list and total but stays archived', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123'), jane = await staffLogin();
  const c = await customer('0766000001', 'Delia Gone');
  const money = async () => { const d = (await owner('/api/owner/money')).data; return [d.today, d.month, d.owingTotal, d.payments.length, d.byPerson.reduce((a, p) => a + p.total, 0), (await owner('/api/owner/expenses')).data.takings]; };
  const before = await money();
  const nums = [];
  for (const status of ['pending', 'washing', 'completed', 'cancelled']) {
    const { number } = (await book(c)).data;
    nums.push(number);
    await owner(`/api/staff/orders/${number}/pieces`, { method: 'PUT', body: { pieces: { shirts: 2 } } });
    if (status !== 'pending') assert.equal((await owner(`/api/staff/orders/${number}/status`, { method: 'POST', body: { action: 'set', status } })).status, 200, status);
  }
  const pay = (n) => owner(`/api/staff/orders/${n}/payments`, { method: 'POST', body: { amount: 500, method: 'mpesa', code: 'UDL9T6KXU1' } });
  assert.equal((await pay(nums[1])).status, 201);
  assert.notDeepEqual(await money(), before);

  assert.equal((await jane(`/api/owner/orders/${nums[0]}`, { method: 'DELETE' })).status, 403);
  assert.equal((await c(`/api/owner/orders/${nums[0]}`, { method: 'DELETE' })).status, 403);
  for (const n of nums) assert.equal((await owner(`/api/owner/orders/${n}`, { method: 'DELETE' })).status, 200);
  assert.equal((await owner(`/api/owner/orders/${nums[0]}`, { method: 'DELETE' })).status, 404);

  assert.deepEqual(await money(), before);
  for (const f of ['active', 'pending', 'unpaid', 'done', 'all']) assert.equal((await owner(`/api/staff/orders?filter=${f}&q=Delia`)).data.orders.length, 0, f);
  assert.equal((await owner(`/api/staff/orders/${nums[1]}`)).status, 404);
  assert.equal((await pay(nums[1])).status, 404);
  assert.deepEqual((await c('/api/my/orders')).data, { active: [], past: [] });
  assert.equal((await browser()('/api/track', { method: 'POST', body: { number: nums[0], phone: '0766000001' } })).status, 404);
  assert.equal((await owner('/api/owner/customers?q=Delia')).data.customers[0].orders, 0);

  // The number is not reused, and the M-Pesa code can go on the right order.
  const again = (await book(c)).data.number;
  assert.ok(!nums.includes(again));
  assert.equal((await pay(again)).status, 201);
  const kept = db.prepare('SELECT o.id, o.deleted_at, (SELECT COUNT(*) FROM payments p WHERE p.order_id = o.id) n FROM orders o WHERE number = ?').get(nums[1]);
  assert.ok(kept.deleted_at && kept.n === 1);
});

test('deleted orders open only for the owner with the Root_Admin login, on that login only', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123'), jane = await staffLogin();
  const unlock = (b, password, username = 'Root_Admin') => b('/api/owner/deleted/unlock', { method: 'POST', body: { username, password } });
  assert.match((await unlock(owner, 'test-root-1')).data.error, /not set up/);
  assert.equal(await ensureRootAdmin(db, ''), false);
  await ensureRootAdmin(db, 'test-root-1');
  assert.doesNotMatch(db.prepare('SELECT password_hash h FROM super_admins').get().h, /test-root/);

  assert.equal((await owner('/api/owner/deleted')).status, 423);
  assert.equal((await unlock(jane, 'test-root-1')).status, 403);
  assert.equal((await unlock(owner, 'wrong')).status, 400);
  assert.equal((await unlock(owner, 'Owner-pass-123', 'owner')).status, 400);
  assert.equal((await unlock(owner, 'test-root-1', 'root_admin')).status, 200);
  const { orders } = (await owner('/api/owner/deleted?q=Delia')).data;
  assert.equal(orders.length, 4);
  assert.equal(orders[0].deletedBy, 'Robert');
  const washed = orders.find((o) => o.status === 'washing');
  const full = (await owner(`/api/owner/deleted/${washed.number}`)).data.order;
  assert.ok(full.payments[0].code === 'UDL9T6KXU1' && full.pieces.total === 2 && full.history.length === 2);

  // Another login of the same owner stays locked; Lock, time running out and a new password all close it.
  assert.equal((await (await staffLogin('owner', 'Owner-pass-123'))('/api/owner/deleted')).status, 423);
  await owner('/api/owner/deleted/lock', { method: 'POST' });
  assert.equal((await owner(`/api/owner/deleted/${washed.number}`)).status, 423);
  await unlock(owner, 'test-root-1');
  db.exec("UPDATE sessions SET archive_until = '2020-01-01T00:00:00.000Z' WHERE archive_until IS NOT NULL");
  assert.equal((await owner('/api/owner/deleted')).status, 423);
  await unlock(owner, 'test-root-1');
  await ensureRootAdmin(db, 'test-root-1'); // a normal restart changes nothing
  assert.equal((await owner('/api/owner/deleted')).status, 200);
  await ensureRootAdmin(db, 'test-root-2');
  assert.equal((await owner('/api/owner/deleted')).status, 423);

  // It can't log in to the site, and guessing is stopped even when many guesses are sent at once.
  assert.equal((await browser()('/api/login', { method: 'POST', body: { username: 'Root_Admin', password: 'test-root-2' } })).status, 400);
  const tries = await Promise.all(Array.from({ length: 12 }, () => unlock(owner, 'nope')));
  assert.equal(tries.filter((r) => r.status === 400).length, 5);
  assert.equal((await unlock(owner, 'test-root-2')).status, 429);
});

test('a receipt gets its own number on the first print and keeps it', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123'), jane = await staffLogin();
  const make = async (phone) => (await owner('/api/staff/orders', { method: 'POST', body: { name: 'Rita', phone, service: 'drop', items: { [priceId('Basket')]: 1 } } })).data.number;
  const print = (b, n) => b(`/api/staff/orders/${n}/receipt`, { method: 'POST' });
  const a = await make('0711000801'), c = await make('0711000802'), d = await make('0711000803');
  const first = (await print(jane, c)).data;
  assert.equal(first.receipt.number, 'RCT-00001');
  assert.equal((await print(owner, a)).data.receipt.number, 'RCT-00002');
  // Printing again after a payment: same number and date, new balance.
  await jane(`/api/staff/orders/${c}/payments`, { method: 'POST', body: { amount: 200, method: 'cash' } });
  const again = (await print(owner, c)).data;
  assert.deepEqual(again.receipt, first.receipt);
  assert.equal(again.order.balance, 400);
  // A deleted order can't be printed, and its receipt number is never used again.
  await owner(`/api/owner/orders/${a}`, { method: 'DELETE' });
  assert.equal((await print(owner, a)).status, 404);
  assert.equal((await print(owner, d)).data.receipt.number, 'RCT-00003');
  assert.equal((await print(await customer('0711000804', 'Cara'), c)).status, 403);
  assert.equal((await print(browser(), c)).status, 401);
});

test('the owner lowers the final price; only the owner sees by how much, and the Money page follows', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123'), jane = await staffLogin();
  const phone = '0711000901', c = await customer(phone, 'Mzee');
  const make = async () => (await owner('/api/staff/orders', { method: 'POST', body: { name: 'Mzee', phone, service: 'delivery', location: 'Roysambu', deliveryFee: 100, discount: 50, items: { [priceId('Basket')]: 1 } } })).data.number;
  const set = (b, n, price) => b(`/api/owner/orders/${n}/final-price`, { method: 'PUT', body: { price } });
  const pay = (b, n, amount) => b(`/api/staff/orders/${n}/payments`, { method: 'POST', body: { amount, method: 'cash' } });
  const get = async (b, n) => (await b(`/api/staff/orders/${n}`)).data.order;
  const money = async () => (await owner('/api/owner/money')).data;
  const start = await money();
  const n = await make(); // 600 + 100 - 50 = 650

  for (const b of [jane, c, browser()]) assert.ok([401, 403].includes((await set(b, n, 500)).status));
  for (const bad of ['', 0, -5, 651, 'x']) assert.equal((await set(owner, n, bad)).status, 400, String(bad));
  assert.equal((await set(owner, n, 500)).status, 200);
  const mine = await get(owner, n);
  assert.deepEqual([mine.total, mine.balance, mine.lowered.from, mine.lowered.by, mine.lowered.who], [500, 500, 650, 150, 'Robert']);
  assert.equal(mine.lines[0].price, 600);
  assert.equal((await money()).owingTotal, start.owingTotal + 500);

  // Nobody else is sent the old total, the reduction, or prices that would add up to it. Receipts neither, whoever prints.
  const seen = [await get(jane, n), (await jane('/api/staff/orders?q=' + n)).data.orders[0], (await c(`/api/my/orders/${n}`)).data.order,
    (await c('/api/my/orders')).data.active.find((o) => o.number === n), (await browser()('/api/track', { method: 'POST', body: { number: n, phone } })).data.order,
    (await jane('/api/staff/pickups?all=1')).data.collect.find((o) => o.number === n),
    (await owner(`/api/staff/orders/${n}/receipt`, { method: 'POST' })).data.order];
  for (const o of seen) {
    assert.equal(o.total, 500);
    assert.doesNotMatch(JSON.stringify(o), /lowered|returned|"price"|:(600|650|150|100|50)[,}\]]/);
  }

  // A page opened before the change can't record the old amount.
  assert.match((await pay(jane, n, 650)).data.error, /Only KSh 500/);
  assert.equal((await pay(jane, n, 500)).data.order.balance, 0);
  assert.ok(!(await jane('/api/staff/orders?filter=unpaid')).data.orders.some((o) => o.number === n));
  assert.equal((await money()).today, start.today + 500);

  // Lowered after paying: the difference comes off the day, graph, method, person and expenses-page totals.
  const p = await make();
  await pay(jane, p, 400); await pay(jane, p, 250);
  const full = await money();
  await set(owner, p, 380);
  const low = await money();
  const jt = (d) => d.byPerson.find((x) => x.name === 'Jane').total;
  for (const f of [(d) => d.today, (d) => d.month, (d) => d.monthCash, (d) => d.profit, (d) => d.days.at(-1).total, jt, (d) => d.payments.reduce((a, x) => a + x.amount, 0)])
    assert.equal(f(full) - f(low), 270);
  assert.equal(low.days.at(-1).total, low.today);
  assert.equal(low.owingTotal, full.owingTotal);
  assert.equal((await owner('/api/owner/expenses')).data.takings, low.month);
  assert.deepEqual((await get(owner, p)).payments.map((x) => [x.amount, x.returned]), [[380, 20], [0, 250]]);
  assert.deepEqual((await get(jane, p)).payments.map((x) => x.amount), [380]);

  // Undo brings everything back.
  assert.equal((await owner(`/api/owner/orders/${p}/final-price`, { method: 'DELETE' })).data.order.total, 650);
  assert.equal((await money()).today, full.today);
  assert.equal((await get(jane, p)).lines[0].price, 600);

  // Saving other details keeps the final price; changing the bill removes it.
  const edit = (b, extra) => b(`/api/staff/orders/${n}`, { method: 'PUT', body: { name: 'Mzee', service: 'delivery', location: 'Kasarani', deliveryFee: 100, discount: 50, items: { [priceId('Basket')]: 1 }, ...extra } });
  assert.deepEqual((await edit(jane, { notes: 'gate 4' })).data, { number: n });
  assert.equal((await get(owner, n)).total, 500);
  assert.equal((await edit(owner, { items: { [priceId('Basket')]: 2 } })).data.finalRemoved, true);
  assert.equal((await get(owner, n)).total, 1250);
});

test('a database from before final prices is upgraded without losing records', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join((await import('node:os')).tmpdir(), 'laundry-')), file = join(dir, 'old.db');
  try {
    let old = openDb(file);
    old.exec(`INSERT INTO customers (id, name, phone) VALUES (1, 'A', '0711000999');
      INSERT INTO orders (id, number, customer_id, service, status, created_at, updated_at) VALUES (1, '010127-01', 1, 'drop', 'in_queue', '2027-01-01', '2027-01-01');
      INSERT INTO order_lines (order_id, name, unit, price, qty) VALUES (1, 'Basket', 'each', 600, 1);
      INSERT INTO payments (order_id, amount, method, received_at) VALUES (1, 250, 'cash', '2027-01-01T09:00:00Z');
      ALTER TABLE orders DROP COLUMN final_price; ALTER TABLE orders DROP COLUMN final_at; ALTER TABLE payments DROP COLUMN returned;`);
    old.close();
    old = openDb(file);
    const o = loadOrder(old, 'o.id = 1');
    assert.deepEqual([o.total, o.paid, o.balance, o.lowered], [600, 250, 350, undefined]);
    old.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the daily copy needs the exact backup token, and is a complete database', async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { DatabaseSync } = await import('node:sqlite');
  const token = 'test-backup-token-0123456789-abcdef';
  const ask = (sent) => fetch(base + '/api/backup', { headers: sent ? { 'X-Backup-Token': sent } : {} });
  const dir = mkdtempSync(join((await import('node:os')).tmpdir(), 'laundry-'));
  try {
    delete process.env.BACKUP_TOKEN;
    assert.equal((await ask(token)).status, 404);
    process.env.BACKUP_TOKEN = 'short';
    assert.equal((await ask('short')).status, 404);
    process.env.BACKUP_TOKEN = token;
    assert.equal((await ask()).status, 404);
    assert.equal((await ask(token + 'x')).status, 404);
    const owner = browser();
    await owner('/api/login', { method: 'POST', body: { username: 'owner', password: 'Owner-pass-123' } });
    assert.equal((await owner('/api/backup')).status, 404);
    const res = await ask(token);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /no-store/);
    writeFileSync(join(dir, 'copy.db'), Buffer.from(await res.arrayBuffer()));
    const copy = new DatabaseSync(join(dir, 'copy.db'));
    const count = (d, table) => d.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    for (const table of ['orders', 'customers', 'payments', 'users']) assert.equal(count(copy, table), count(db, table));
    copy.close();
  } finally { delete process.env.BACKUP_TOKEN; rmSync(dir, { recursive: true, force: true }); }
});

const codeIn = (m) => m.text.match(/\b\d{6}\b/)[0];
const forgot = (phone) => browser()('/api/password/forgot', { method: 'POST', body: { phone } });
const reset = (b, phone, code, password = 'New-linen-42') => b('/api/password/reset', { method: 'POST', body: { phone, code, password } });

test('forgotten password by email: one code, used once, sent only to the saved email', async () => {
  const phone = '0708000111';
  const old = browser();
  const signup = (email) => old('/api/signup', { method: 'POST', body: { name: 'Zawadi', phone, password: 'Laundry-day-77', email } });
  for (const bad of ['nope', 'a@b.com,c@d.com', 'a@b.com\nBcc: c@d.com']) assert.ok((await signup(bad)).data.errors.email, bad);
  assert.equal((await signup('zawadi@example.com')).status, 201);
  assert.equal((await old('/api/me')).data.user.email, 'zawadi@example.com');

  assert.equal((await forgot('0708999999')).data.field, 'phone'); // no such account
  const r = await forgot('+254 708 000 111');
  assert.equal(r.status, 200);
  assert.equal(r.data.sentTo, 'z•••@example.com');
  const first = mails.at(-1);
  assert.equal(first.to, 'zawadi@example.com');
  assert.ok(!JSON.stringify(r.data).includes(codeIn(first)));
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM password_codes').all()).includes(codeIn(first)));

  await forgot(phone);
  const code = codeIn(mails.at(-1));
  const b = browser();
  if (codeIn(first) !== code) assert.equal((await reset(b, phone, codeIn(first))).data.field, 'code'); // the older code stopped working
  assert.equal((await reset(b, phone, code, 'short')).data.field, 'password'); // right code, weak password: the code still works
  assert.equal((await reset(b, phone, code)).status, 200);
  assert.equal((await b('/api/my/orders')).status, 200);
  assert.equal((await old('/api/my/orders')).status, 401); // other phones are logged out
  assert.equal((await reset(browser(), phone, code)).data.field, 'code'); // used
  assert.equal((await browser()('/api/login', { method: 'POST', body: { username: phone, password: 'New-linen-42' } })).status, 200);

  assert.equal((await forgot(phone)).status, 200);
  assert.equal((await forgot(phone)).status, 429); // 3 an hour
});

test('password codes: wrong tries, expiry, failed email, no email and staff', async () => {
  const phone = '0708000222', b = await customer(phone, 'Njeri');
  assert.match((await forgot(phone)).data.error, /no email/);
  const save = (email, current) => b('/api/my/email', { method: 'POST', body: { email, current } });
  assert.equal((await save('njeri@example.com', 'wrong')).data.field, 'current');
  assert.equal((await save('njeri@example.com', 'Laundry-day-77')).status, 200);

  mailDown = true;
  assert.equal((await forgot(phone)).status, 502);
  mailDown = false;

  await forgot(phone);
  let code = codeIn(mails.at(-1));
  const wrong = code === '000000' ? '111111' : '000000';
  await Promise.all(Array.from({ length: 5 }, () => reset(browser(), phone, wrong)));
  assert.equal((await reset(browser(), phone, code)).data.field, 'code'); // 5 wrong tries kill it

  await forgot(phone);
  code = codeIn(mails.at(-1));
  db.prepare("UPDATE password_codes SET expires_at = '2020-01-01T00:00:00.000Z'").run();
  assert.equal((await reset(browser(), phone, code)).data.field, 'code');

  await forgot(phone);
  code = codeIn(mails.at(-1));
  await save('other@example.com', 'Laundry-day-77'); // changing the email cancels codes sent to the old one
  assert.equal((await reset(browser(), phone, code)).data.field, 'code');

  // A staff login that looks like a phone number can't be reset this way.
  db.prepare("INSERT INTO users (username, password_hash, role, name, email) VALUES ('0708000333', 'x', 'staff', 'S', 's@example.com')").run();
  assert.match((await forgot('0708000333')).data.error, /couldn't find/);
});

test('without a mailbox the site says to call', async () => {
  const plain = createApp(db).listen(0);
  await new Promise((r) => plain.once('listening', r));
  const url = `http://127.0.0.1:${plain.address().port}/api`;
  try {
    assert.equal((await (await fetch(url + '/public')).json()).resetByEmail, false);
    const r = await fetch(url + '/password/forgot', { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: '{"phone":"0708000111"}' });
    assert.equal(r.status, 503);
  } finally { plain.close(); }
});

test('new orders: the delivery person gets no customer details, the owner the whole booking', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123'), jane = await staffLogin();
  assert.equal((await jane('/api/owner/texts')).status, 403);
  assert.equal((await owner('/api/owner/texts', { method: 'PUT', body: { ownerPhone: '0711', deliveryPhone: '' } })).data.field, 'ownerPhone');
  const saved = await owner('/api/owner/texts', { method: 'PUT', body: { ownerPhone: '+254 711 000 001', deliveryPhone: '0711000002' } });
  assert.deepEqual([saved.data.ownerPhone, saved.data.deliveryPhone], ['0711000001', '0711000002']);

  texts.length = 0;
  const g = browser();
  const body = { name: 'Zawadi', phone: '0712000777', location: 'Zimmerman', house: 'Sunrise Apts', floor: '3', door: '12', pickupDate: tomorrow(), pickupTime: '11:30', items: { [priceId('Basket')]: 1 } };
  assert.equal((await g('/api/book', { method: 'POST', body: { ...body, house: ' ' } })).data.field, 'house');
  let r = await g('/api/book', { method: 'POST', body });
  assert.equal(r.status, 201);
  assert.equal(texts.length, 2);
  const theirs = texts.find((t) => t.phone === '0711000002').message;
  assert.match(theirs, /^Pickup \w+ \d+ \w+ 11:30, order \d{6}-\d+: Zimmerman, Sunrise Apts, floor 3, door 12$/);
  assert.ok(theirs.includes(r.data.number));
  const mine = texts.find((t) => t.phone === '0711000001').message;
  for (const part of [r.data.number, 'Zawadi', '0712000777', '11:30', 'door 12']) assert.ok(mine.includes(part), part);
  assert.equal(loadOrder(db, 'o.number = ?', r.data.number).location, 'Zimmerman, Sunrise Apts, floor 3, door 12');

  // An account's next booking starts from the same boxes, and a location changed elsewhere wins over them.
  const c = await customer('0712000778', 'Zuri');
  await book(c, { house: '5', floor: '', door: '2B' });
  assert.deepEqual((await c('/api/me')).data.customer.address, { place: 'Zimmerman, Block C', house: '5', floor: '', door: '2B' });
  await c('/api/my/profile', { method: 'PATCH', body: { name: 'Zuri', location: 'Roysambu' } });
  assert.equal((await c('/api/me')).data.customer.address.place, 'Roysambu');

  // A failed text doesn't touch the booking; the owner sees why.
  smsDown = true; texts.length = 0;
  r = await g('/api/book', { method: 'POST', body });
  assert.equal(r.status, 201);
  assert.ok(loadOrder(db, 'o.number = ?', r.data.number));
  assert.match((await owner('/api/owner/texts')).data.last.delivery.problem, /no credit/);
  assert.equal((await owner('/api/owner/texts/test', { method: 'POST', body: { to: 'owner' } })).status, 502);
  smsDown = false;
  assert.equal((await owner('/api/owner/texts/test', { method: 'POST', body: { to: 'owner' } })).status, 200);
  assert.equal(texts.length, 1);

  // An order added by an employee texts the owner only, pickup or not; the owner's own orders text nobody.
  texts.length = 0;
  const shop = { name: 'Zuri', phone: '0712000778', service: 'drop', items: { [priceId('Basket')]: 1 } };
  assert.equal((await jane('/api/staff/orders', { method: 'POST', body: shop })).status, 201);
  assert.equal((await jane('/api/staff/orders', { method: 'POST', body: { ...shop, service: 'delivery', location: 'Roysambu', pickupAt: `${tomorrow()}T10:00` } })).status, 201);
  assert.equal((await owner('/api/staff/orders', { method: 'POST', body: shop })).status, 201);
  assert.deepEqual(texts.map((t) => t.phone), ['0711000001', '0711000001']);
  assert.match(texts[0].message, / by Jane: Zuri 0712000778, at the shop /);
  assert.match(texts[1].message, /10:00, Roysambu /);
});

test('texts stay within 160 plain characters, and never give the delivery person a phone number', () => {
  const long = { place: 'Zimmerman, kwa “Mama Njoki” – '.repeat(8), house: 'B'.repeat(40), floor: '3', door: '12' };
  for (const t of [deliveryText({ number: '020127-101', when: 'Mon, 4 Jan, 10:00', address: long }), ownerText({ number: '020127-101', name: 'Wanjirũ 😀 '.repeat(9), phone: '0712345678', when: 'Mon, 4 Jan, 10:00', address: long })]) {
    assert.ok(t.length <= 160, t.length); assert.match(t, /^[\x20-\x7e]+$/); assert.match(t, /floor 3, door 12/);
  }
  for (const p of ['0712345678', '+254 712 345 678', '0712-345-678', '712345678'])
    assert.equal(deliveryText({ number: '020127-01', when: 'Mon, 4 Jan, 10:00', address: { place: `Zimmerman call ${p} please`, house: '4', floor: '', door: '' } }), 'Pickup Mon 4 Jan 10:00, order 020127-01: Zimmerman call please, house 4');
});

test('the SMS company: what is sent, and a refusal even with a 200 answer', async () => {
  assert.equal(smsFromEnv({}), null);
  let sent, answer = { status: true, responseCode: '0200' };
  const send = smsFromEnv({ SMS_TOKEN: 'mbs_x' }, async (url, o) => { sent = { url, ...o }; return new Response(JSON.stringify(answer)); });
  await send('0711000001', 'hi');
  assert.equal(sent.headers.Authorization, 'Bearer mbs_x');
  assert.deepEqual(JSON.parse(sent.body), { senderID: 'MOBILESASA', phone: '0711000001', message: 'hi' });
  answer = { status: false, responseCode: '0402', message: 'x' };
  await assert.rejects(send('0711000001', 'hi'), /no credit/);
});

test('WhatsApp: pickups go there once it works, with a text only when it does not; no customer details', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123'), g = browser();
  const settle = () => new Promise((r) => setTimeout(r, 90));
  await owner('/api/owner/texts', { method: 'PUT', body: { ownerPhone: '0711000001', deliveryPhone: '0711000002' } });
  let n = 0;
  const bookOne = async () => {
    texts.length = 0; wa.sent.length = 0;
    const r = await g('/api/book', { method: 'POST', body: { name: 'Wambui', phone: '07130001' + String(++n).padStart(2, '0'), location: 'Zimmerman 0713000999', house: '4', floor: '', door: '9', pickupDate: tomorrow(), pickupTime: '11:30', items: { [priceId('Basket')]: 1 } } });
    assert.equal(r.status, 201);
    await settle();
    return { number: r.data.number, sms: texts.filter((t) => t.phone === '0711000002').length, wa: wa.sent.filter((m) => m.to === '0711000002').length };
  };
  assert.equal((await g('/api/public')).data.whatsapp, false);
  wa.forbid = true;
  assert.match((await owner('/api/owner/whatsapp/setup', { method: 'POST' })).data.error, /isn't allowed to use WhatsApp/);
  wa.forbid = false;
  assert.equal((await owner('/api/owner/whatsapp/setup', { method: 'POST' })).status, 200);
  const d = (await owner('/api/owner/whatsapp/setup', { method: 'POST' })).data.whatsapp; // pressing twice sends nothing twice
  assert.equal(wa.templates.length, 4);
  assert.deepEqual([d.on, d.shared, d.price, d.messages.map((m) => m.status).join()], [true, true, 2.5, 'PENDING,PENDING,PENDING,PENDING']);

  let r = await bookOne();
  assert.deepEqual([r.sms, r.wa], [1, 0]); // not approved yet: text
  wa.approve = 'APPROVED';
  r = await bookOne();
  assert.deepEqual([r.sms, r.wa], [0, 1]); // approved: WhatsApp only, without anyone pressing anything
  const theirs = wa.sent.find((m) => m.to === '0711000002'), mine = wa.sent.filter((m) => m.to === '0711000001');
  assert.match(theirs.params[0], /^\w+ \d+ \w+ 11:30$/);
  assert.deepEqual(theirs.params.slice(1), [r.number, 'Zimmerman, house 4, door 9']);
  assert.deepEqual(texts.map((t) => t.phone), ['0711000001']); // the owner gets both
  assert.deepEqual([mine.length, mine[0].key, ...mine[0].params.slice(0, 2)], [1, TEMPLATES.new_order.name, r.number, 'Wambui']);
  assert.match(mine[0].params[3], /^Pickup \w+ \d+ \w+ 11:30, Zimmerman 0713000999, house 4, door 9$/);
  wa.refuse = 'Insufficient balance for +254 711 000 002';
  r = await bookOne();
  assert.deepEqual([r.sms, r.wa], [1, 0]);
  assert.equal((await owner('/api/owner/texts')).data.whatsapp.last.delivery.problem, 'Insufficient balance for (number)');
  wa.refuse = '';
  wa.failed = [{ status: 'failed', created_at: new Date(Date.now() + 1000).toISOString() }];
  r = await bookOne();
  assert.deepEqual([r.sms, r.wa], [1, 1]); // accepted, but never reached the phone
  wa.failed = [];
  for (const [to, phone] of [['owner', '0711000001'], ['delivery', '0711000002']]) {
    wa.sent.length = 0;
    assert.equal((await owner('/api/owner/whatsapp/test', { method: 'POST', body: { to } })).status, 200);
    assert.deepEqual(wa.sent.map((m) => m.to), [phone]);
  }
  const jane = await staffLogin();
  texts.length = 0; wa.sent.length = 0; // added by an employee: the owner only, on both
  const added = await jane('/api/staff/orders', { method: 'POST', body: { name: 'Wambui', phone: '0713000101', service: 'drop', items: { [priceId('Basket')]: 1 } } });
  assert.equal(added.status, 201, JSON.stringify(added.data));
  await settle();
  assert.deepEqual([...texts.map((t) => t.phone), ...wa.sent.map((m) => m.to)], ['0711000001', '0711000001']);
  assert.equal(wa.sent[0].params[3], 'Dropped at the shop, added by Jane');
  assert.equal((await jane('/api/owner/whatsapp/off', { method: 'POST' })).status, 403);
});

test('WhatsApp: a customer who agreed is told once when the laundry is ready', async () => {
  const jane = await staffLogin(), owner = await staffLogin('owner', 'Owner-pass-123');
  const order = async (phone, extra) => {
    const c = await customer(phone, 'Achieng Otieno');
    const shop = { name: 'Achieng Otieno', phone, service: 'drop', items: { [priceId('Basket')]: 1 }, pieces: { shirts: 3 }, ...extra };
    const { data } = await jane('/api/staff/orders', { method: 'POST', body: shop });
    return { c, number: data.number };
  };
  const move = (number, body) => jane(`/api/staff/orders/${number}/status`, { method: 'POST', body });
  const ready = { action: 'set', status: 'ready' };

  const no = await order('0713000201');
  wa.sent.length = 0;
  let r = await move(no.number, ready);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.told, /hasn't agreed/);
  assert.equal(wa.sent.length, 0);

  const yes = await order('0713000202', { wantsWhatsapp: true });
  assert.equal((await yes.c('/api/me')).data.customer.wantsWhatsapp, true);
  r = await move(yes.number, ready);
  assert.match(r.data.told, /Telling the customer/);
  await new Promise((f) => setTimeout(f, 30));
  const told = () => wa.sent.filter((m) => m.key === TEMPLATES.ready_shop.name);
  assert.deepEqual(told(), [{ key: TEMPLATES.ready_shop.name, to: '0713000202', params: ['Achieng', yes.number] }]);
  await move(yes.number, { action: 'back' });
  assert.equal((await move(yes.number, ready)).data.told, '');
  assert.equal(told().length, 1);

  // Refused at once, or failed a little later: staff are told to call until someone has.
  const settle = () => new Promise((f) => setTimeout(f, 90));
  const see = async (number) => (await jane('/api/staff/orders/' + number)).data.order.callCustomer;
  assert.equal(await see(yes.number), undefined);
  wa.refuse = 'no WhatsApp on this phone';
  const refused = await order('0713000203', { wantsWhatsapp: true });
  await move(refused.number, ready); await settle();
  wa.refuse = '';
  assert.equal(await see(refused.number), true);
  assert.equal((await refused.c('/api/my/orders/' + refused.number)).data.order.callCustomer, undefined);
  assert.equal((await jane(`/api/staff/orders/${refused.number}/called`, { method: 'POST' })).status, 200);
  assert.equal(await see(refused.number), undefined);
  wa.failed = [{ status: 'failed', error: 'No payment method.', created_at: new Date(Date.now() + 1000).toISOString() }];
  const late = await order('0713000204', { wantsWhatsapp: true });
  await move(late.number, ready); await settle();
  assert.equal(await see(late.number), true);
  assert.equal((await owner('/api/owner/texts')).data.whatsapp.last.customer.problem, 'No payment method');
  // The app was stopped before the follow-up: it is done at the next start.
  db.prepare('UPDATE orders SET ready_wa = ? WHERE number = ?').run(new Date().toISOString(), late.number);
  assert.equal(await see(late.number), undefined);
  createApp(db, { whatsapp: whatsappFromEnv({ SMS_TOKEN: 'mbs_x' }, waApi), recheckAfter: [20] });
  await settle();
  assert.equal(await see(late.number), true);
  wa.failed = [];

  // Saying no under My details is kept, and booking from a page without the box doesn't change it.
  await yes.c('/api/my/profile', { method: 'PATCH', body: { name: 'Achieng', location: 'Zimmerman', wantsWhatsapp: false } });
  await book(yes.c);
  assert.equal((await yes.c('/api/me')).data.customer.wantsWhatsapp, false);
  assert.equal((await owner('/api/owner/customers?q=0713000202')).data.customers[0].wantsWhatsapp, false);
});

test('Drying and folding lists orders by when they were spotted, and remembers the first line', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123'), jane = await staffLogin();
  const set = (n, status) => jane(`/api/staff/orders/${n}/status`, { method: 'POST', body: { action: 'set', status } });
  const nums = [];
  for (const phone of ['0711991901', '0711991902', '0711991903']) {
    const { data } = await owner('/api/staff/orders', { method: 'POST', body: { name: 'Lina Line', phone, service: 'drop', items: { [priceId('Basket')]: 1 } } });
    await jane(`/api/staff/orders/${data.number}/pieces`, { method: 'PUT', body: { pieces: { shirts: 2 } } });
    nums.push(data.number);
  }
  const [a, b, c] = nums, pause = () => new Promise((r) => setTimeout(r, 5));
  for (const n of [c, a]) { await set(n, 'spotting'); await pause(); }
  await set(b, 'drying'); // jumped over spotting
  await set(a, 'drying'); await set(c, 'washing');
  const list = async (who) => (await who('/api/staff/orders?filter=drying&q=Lina')).data.orders;
  assert.deepEqual((await list(jane)).map((o) => o.number), [a, b]); // washing isn't drying yet
  await set(c, 'drying');
  await set(c, 'spotting'); await set(c, 'drying'); // done again: keeps its place
  for (const who of [jane, owner]) assert.deepEqual((await list(who)).map((o) => o.number), [c, a, b]);
  assert.ok((await jane('/api/staff/orders')).data.counts.drying >= 3);

  const line = (who, firstLine) => who(`/api/staff/orders/${a}/first-line`, { method: 'PUT', body: { firstLine } });
  assert.equal((await line(jane, true)).status, 200);
  assert.deepEqual((await list(owner)).map((o) => o.firstLine), [false, true, false]);
  await line(jane, false);
  assert.ok((await list(owner)).every((o) => !o.firstLine));
  assert.equal((await line(browser(), true)).status, 401);
  const seen = customerView(loadOrder(db, 'o.number = ?', a));
  assert.ok(!('firstLine' in seen) && !('spottedAt' in seen));
});

test('Check codes: messages come in safely, and codes that do not match are flagged for the owner only', async () => {
  const owner = await staffLogin('owner', 'Owner-pass-123'), jane = await staffLogin();
  const stamp = Date.parse('2027-03-04T09:00:00Z');
  const sms = (code, rest) => `${code} Confirmed.${rest} New M-PESA balance is Ksh9,300.00. To reverse, forward this message to 456.`;
  const got = (code, n) => sms(code, `You have received Ksh${n}.00 from JANE  DOE 0712000111 on 4/3/27 at 12:00 PM`);
  assert.equal((await jane('/api/owner/codes')).status, 403);
  assert.equal((await browser()('/api/owner/codes')).status, 401);

  const { number } = (await owner('/api/staff/orders', { method: 'POST', body: { name: 'Code Check', phone: '0711000777', service: 'drop', items: { [priceId('Basket')]: 9 } } })).data;
  const pay = (code, amount) => jane(`/api/staff/orders/${number}/payments`, { method: 'POST', body: { amount, method: 'mpesa', code } });
  for (const [c, n] of [['UC41AAAAA1', 500], ['UC41AAAAA2', 600], ['UC41AAAAA3', 700], ['UC41AAAAA4', 800], ['UC41AAAAA5', 900], ['UC41AAAAA6', 100]]) assert.equal((await pay(c, n)).status, 201);
  db.prepare("UPDATE payments SET received_at = '2027-03-04T09:00:00.000Z' WHERE code LIKE 'UC41AAAAA%'").run();
  const flags = async () => Object.fromEntries((await owner('/api/owner/codes')).data.payments.filter((p) => p.code.startsWith('UC41') && p.toConfirm).map((p) => [p.code.slice(-1), p.status]));
  assert.deepEqual(await flags(), {}); // nothing is flagged before the first message

  // The phone: needs its key, and only the two senders count.
  const send = (key, body) => fetch(base + '/api/phone-messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, ...body }) });
  assert.equal((await send('', { from: 'MPESA', text: got('UC41AAAAA1', 500) })).status, 401);
  assert.equal((await jane('/api/owner/bank-phone', { method: 'POST' })).status, 403);
  const old = (await owner('/api/owner/bank-phone', { method: 'POST' })).data.key;
  const { key } = (await owner('/api/owner/bank-phone', { method: 'POST' })).data;
  assert.equal((await send(old, { from: 'MPESA', text: 'x' })).status, 401);
  const phone = async (from, text, sentStamp = stamp) => (await (await send(key, { from, text, sentStamp })).json()).result;
  assert.equal(await phone('+254712000111', got('UC41AAAAA2', 600)), 'sender'); // a customer's fake SMS
  assert.equal(await phone('MPESA', got('UC41AAAAA1', 500)), 'saved');
  assert.equal(await phone('MPESA', got('UC41AAAAA1', 500)), 'known');
  assert.equal(await phone('MPESA', got('ULJ9T6ZZZ1', 500), Date.parse('2026-12-31T20:59:00Z')), 'old');
  assert.equal(await phone('MPESA', got('UC41AAAAA3', 70)), 'saved');
  assert.equal(await phone('MPESA', sms('UC41AAAAA4', 'Ksh800.00 sent to JOHN 0722000111 on 4/3/27 at 1:00 PM.')), 'notin'); // money out is never kept
  await phone('MPESA', got('UC41AAAAA5', 900));
  assert.equal(await phone('MPESA', 'UC41BBBBB5 Confirmed. Reversal of transaction UC41AAAAA5 has been successfully reversed on 4/3/27 at 2:00 PM and Ksh900.00 is debited from your M-PESA account.'), 'saved');
  assert.equal(await phone('I&M Bank', 'Your OTP is 482913. Ref UC41OTP123'), 'notin');
  assert.equal(await phone('IMB-KE', 'KES 100.00 credited. Ref: UC41AAAAA6'), 'sender');
  assert.equal((await owner('/api/owner/codes')).data.phone.ignored, 'IMB-KE');
  await owner('/api/owner/bank-phone/im-name', { method: 'PUT', body: { imName: 'IMB-KE' } });
  assert.equal(await phone('IMB-KE', 'KES 100.00 credited to A/C XXXX1234 on 04-Mar-2027. Ref: UC41AAAAA6. Never share your OTP.'), 'saved');
  assert.deepEqual(await flags(), { 2: 'missing', 3: 'less', 4: 'missing', 5: 'reversed' });
  const money = (await owner('/api/owner/money?show=month')).data;
  assert.equal(money.codesToConfirm, (await owner('/api/owner/codes')).data.toConfirm);

  // Looking up any code, typed or inside a pasted message.
  const look = async (code) => (await owner('/api/owner/codes/look-up', { method: 'POST', body: { code } })).data;
  assert.deepEqual([(await look('uc41aaaaa6')).status, (await look('uc41aaaaa6')).messages[0].bank], ['found', 'im']);
  assert.equal((await look(got('UC41NEVER1', 50))).status, 'missing');
  assert.equal((await look('hello there')).field, 'code');

  // The owner's answer clears a flag, but not if the messages later say something else.
  const row = async (c) => (await owner('/api/owner/codes')).data.payments.find((p) => p.code === c);
  const id = (await row('UC41AAAAA2')).id, answer = { method: 'PUT', body: { result: 'real', note: 'Paid to my other number' } };
  assert.equal((await jane(`/api/owner/codes/${id}/answer`, answer)).status, 403);
  assert.equal((await owner(`/api/owner/codes/${id}/answer`, answer)).status, 200);
  assert.equal((await row('UC41AAAAA2')).answer.note, 'Paid to my other number');
  assert.equal((await flags())[2], undefined);
  const paste = (await owner('/api/owner/bank-messages/paste', { method: 'POST', body: { bank: 'mpesa', text: `${got('UC41AAAAA2', 60)}\n${got('UC41AAAAA1', 500)}\n${got('ULJ9T6ZZZ2', 5).replace('4/3/27', '30/12/26')}` } })).data;
  assert.deepEqual([paste.saved, paste.known, paste.old], [1, 1, 1]);
  assert.equal((await flags())[2], 'less');

  // An I&M message has two codes and no date. Either code works, but the same money can't be used twice.
  const im = (ref, code, n) => `You have received KES ${n}.00 from TEST PERSON. Transaction Ref ID: ${ref}. Mpesa Ref ID: ${code}. Bank to Mpesa Ni Sare Kabisa with I&M Bank. Visit https://example.com/?p=ABCD1234EF for more info.`;
  assert.equal(await phone('I&M Bank', im('1234ABCD5678', 'UC41IMAAA1', 300)), 'saved');
  assert.deepEqual([(await look('1234abcd5678')).status, (await look('UC41IMAAA1')).status, (await look('ABCD1234EF')).status], ['found', 'found', 'missing']);
  assert.equal((await pay('1234ABCD5678', 300)).status, 201);
  assert.match((await pay('UC41IMAAA1', 300)).data.error, /already been recorded as 1234ABCD5678/);
  assert.equal((await pay(im('1111ABCD2222', 'UC41IMAAA2', 200), 200)).status, 201);
  assert.equal((await pay('1111ABCD2222', 200)).status, 201); // the message isn't here yet
  await phone('I&M Bank', im('1111ABCD2222', 'UC41IMAAA2', 200));
  assert.deepEqual([(await row('UC41IMAAA2')).status, (await row('1111ABCD2222')).status], ['twice', 'twice']);

  // The code is right but the order is paid above its bill.
  const small = (await owner('/api/staff/orders', { method: 'POST', body: { name: 'Over Paid', phone: '0711000776', service: 'drop', items: { [priceId('Basket')]: 1 }, payAmount: 650, payMethod: 'mpesa', payCode: 'UC41OVERP1' } })).data.number;
  await phone('MPESA', got('UC41OVERP1', 650));
  assert.deepEqual([(await row('UC41OVERP1')).status, (await row('UC41OVERP1')).flag, (await row('UC41OVERP1')).bill], ['over', 'Paid KSh 50 more than the bill', 600]);
  assert.ok(small);

  // Marked fake: off the totals and unpaid everywhere, until the owner says it is legit.
  const { number: fk } = (await owner('/api/staff/orders', { method: 'POST', body: { name: 'Fake Payer', phone: '0711000775', service: 'drop', items: { [priceId('Basket')]: 1 }, payAmount: 600, payMethod: 'mpesa', payCode: 'UC41FAKEP1' } })).data;
  const state = async () => {
    const o = (await jane('/api/staff/orders/' + fk)).data.order, m = (await owner('/api/owner/money?show=month')).data;
    const unpaid = (await jane('/api/staff/orders?filter=unpaid&q=' + fk)).data.orders.length;
    const receipt = (await owner(`/api/staff/orders/${fk}/receipt`, { method: 'POST' })).data.order;
    return { balance: o.balance, month: m.month, unpaid, onReceipt: receipt.payments.length, takings: (await owner('/api/owner/expenses')).data.takings };
  };
  const before = await state(), fid = (await row('UC41FAKEP1')).id;
  const say = (result) => owner(`/api/owner/codes/${fid}/answer`, { method: 'PUT', body: { result } });
  assert.deepEqual([before.balance, before.unpaid, before.onReceipt], [0, 0, 1]);
  await say('fake');
  assert.deepEqual(await state(), { balance: 600, month: before.month - 600, unpaid: 1, onReceipt: 0, takings: before.takings - 600 });
  assert.equal((await row('UC41FAKEP1')).toConfirm, false);
  assert.match((await pay('UC41FAKEP1', 600)).data.error, /already been recorded/); // a fake code can't be tried again
  await say('real'); // not in the messages, but the owner says it is legit
  assert.deepEqual(await state(), before);
  assert.deepEqual([(await row('UC41FAKEP1')).toConfirm, (await row('UC41FAKEP1')).answer.result], [false, 'real']);
  await say('fake');
  await phone('MPESA', got('UC41FAKEP1', 600)); // the money turns up: asked again, still not counted
  assert.deepEqual([(await row('UC41FAKEP1')).status, (await row('UC41FAKEP1')).toConfirm, (await state()).balance], ['back', true, 600]);
  await say('real');
  assert.deepEqual([(await row('UC41FAKEP1')).toConfirm, (await state()).balance], [false, 0]);
  // With a final price, money given back is worked out again without the fake payment.
  await owner(`/api/owner/orders/${fk}/final-price`, { method: 'PUT', body: { price: 500 } });
  db.prepare("DELETE FROM bank_codes WHERE code = 'UC41FAKEP1'").run();
  await say('fake');
  assert.equal((await state()).balance, 500);
  await say('real');
  assert.deepEqual([(await state()).balance, (await state()).month], [0, before.month - 100]);
  // Cash needs no code and is only listed.
  await jane(`/api/staff/orders/${number}/payments`, { method: 'POST', body: { amount: 45, method: 'cash', code: '' } });
  assert.ok((await owner('/api/owner/codes')).data.cash.some((p) => p.amount === 45 && p.number === number && p.by === 'Jane'));

  // A backup file, and removing a message.
  const file = (await owner('/api/owner/bank-messages/file', { method: 'POST', body: { messages: [{ from: 'MPESA', text: got('UC41AAAAA7', 5), sentStamp: String(stamp) }, { from: '0712000111', text: got('UC41AAAAA8', 5), sentStamp: String(stamp) }, null] } })).data;
  assert.deepEqual([file.saved, file.sender], [1, 2]);
  const [m] = (await owner('/api/owner/codes?q=UC41AAAAA7')).data.messages;
  assert.equal(m.at, '2027-03-04T09:00:00.000Z');
  assert.equal((await owner('/api/owner/bank-messages/' + m.id, { method: 'DELETE' })).status, 200);
  assert.equal((await look('UC41AAAAA7')).status, 'missing');
  await owner('/api/owner/bank-phone', { method: 'DELETE' });
  assert.equal((await send(key, { from: 'MPESA', text: got('UC41AAAAA9', 5) })).status, 401);
});
