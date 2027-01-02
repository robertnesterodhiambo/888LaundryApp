// 888 Laundry Mart web server: serves the pages in public/ and the JSON API they use.
import express from 'express';
import compression from 'compression';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, seedPrices, tx } from './lib/db.js';
import { mailerFromEnv } from './lib/mail.js';
import { smsFromEnv, deliveryText, deliveryAddress, ownerText, addressParts } from './lib/sms.js';
import { whatsappFromEnv, TEMPLATES } from './lib/whatsapp.js';
import { saveBankMessage, splitPasted, checkedPayments, lookUpCode, listMessages, moneyUsed, newPhoneKey, phoneKeyOk } from './lib/bank.js';
import { BANK_SINCE } from './public/js/bank-senders.js';
import { startBackups, snapshot, backupAllowed } from './lib/backup.js';
import {
  BUSINESS, normalizePhone, validPhone, nairobiDate, nowIso, STATUSES, CLOSED,
  COUNTED_FIRST_SQL, SPOTTED_FIRST_SQL, liveOffers, publicOffer, offerIsLive, discountFor, loadOrder, loadOrders, customerView, employeeView, CUSTOMER_CAN_CHANGE,
  createOrder, updateOrder, setStatus, EXPENSE_CATEGORIES, PIECES, readPieces, savePieces, cleanCode, findMpesaCode, listView, BALANCE_SQL, priceOrder, workStarted, sameItems, flowOf, slotProblem, deliversTooEarly, HOURS, HOURS_TEXT, nairobiNowLocal, deleteOrder, LIVE_PAYMENT, settleReturned, issueReceipt, setFinalPrice, billFor,
} from './lib/logic.js';
import {
  hashPassword, checkPassword, passwordProblem, startSession, endSession, loadUser, isStaff,
  requireCustomer, requireStaff, requireOwner, sameOriginOnly, tooManyTries, noteFail, clearFails,
  parseCookies, hashToken, tempPassword, ROOT_ADMIN, ensureRootAdmin, openArchive, closeArchive, requireArchive,
  CODE_MINUTES, maySendCode, newCode, cancelCodes, checkCode, useCode,
} from './lib/auth.js';

const here = dirname(fileURLToPath(import.meta.url));

// ---------- small input helpers ----------
class Bad extends Error {
  constructor(message, field) { super(message); this.field = field; }
}
const text = (v, max = 200) => String(v ?? '').trim().slice(0, max);
function money(v, field, { required = false } = {}) {
  if (v === '' || v == null) { if (required) throw new Bad('Enter an amount.', field); return 0; }
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new Bad('Enter a valid amount.', field);
  return Math.round(n);
}
function dateOnly(v, field) {
  const s = text(v, 10);
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s))) throw new Bad('Enter a valid date.', field);
  return s;
}
function localDateTime(v, field) {
  const s = text(v, 16);
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) || isNaN(Date.parse(s))) throw new Bad('Enter a valid date and time.', field);
  return s;
}
/** '2026-12-20T10:00' -> 'Sun, 20 Dec, 10:00' */
const localWords = (s) => new Date(s + ':00Z').toLocaleDateString('en-KE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) + ', ' + s.slice(11);
/** items: {priceId: qty} -> [{price, qty}] using the given price rows */
function quantities(items, priceRows) {
  const out = [];
  for (const p of priceRows) {
    const raw = items?.[p.id];
    if (raw === '' || raw == null) continue;
    const q = Number(raw);
    if (!Number.isFinite(q) || q < 0 || q > 1000) throw new Bad(`Check the amount for ${p.name}.`, `item_${p.id}`);
    if (p.unit === 'each' && !Number.isInteger(q)) throw new Bad(`${p.name} must be a whole number.`, `item_${p.id}`);
    if (q > 0) out.push({ price: p, qty: Math.round(q * 100) / 100 });
  }
  if (!out.length) throw new Bad('Add at least one item.', 'items');
  return out;
}
/** An email address, or '' if left empty. Only plain addresses, so one field can never name several people. */
function emailAddress(v) {
  const s = text(v, 255);
  if (s && (s.length > 254 || !/^[\w.%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(s))) throw new Bad('Enter a valid email, like name@gmail.com.', 'email');
  return s;
}
/** The parts of a customer's location for the booking form. If the location was changed elsewhere since, it all goes in place. */
function savedAddress({ location, address }) {
  const a = address ? JSON.parse(address) : null;
  return a && addressParts(a).join(', ') === location ? a : { place: location, house: '', floor: '', door: '' };
}
/** 'amina@gmail.com' -> 'a•••@gmail.com' */
const maskEmail = (e) => e[0] + '•••' + e.slice(e.lastIndexOf('@'));
const subtotalOf = (qs) => qs.reduce((a, { price, qty }) => a + Math.round(price.price * qty), 0);

const TEXTED_ORDERS_A_DAY = 100; // fake bookings must not be able to use up the SMS credit

/** sendMail sends the password codes; null = no mailbox set up, so customers call the shop instead.
 *  sendSms sends the texts about new orders; null = no SMS account set up, so none are sent.
 *  whatsapp is the WhatsApp client; it is used once the owner has set it up and WhatsApp has approved the messages. */
export function createApp(db, { sendMail = null, sendSms = null, whatsapp = null, recheckAfter = [60_000, 300_000] } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(compression()); // smaller downloads on mobile data
  app.use(express.json({ limit: '100kb' }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });
  app.use(loadUser(db));

  // The owner's phone sends each M-PESA and I&M message here with its own key. The key can only add messages.
  // Messages left out also get a normal answer, so the phone doesn't keep trying to send them.
  app.post('/api/phone-messages', (req, res) => {
    if (!phoneKeyOk(req.body?.key, setting('bank_phone_key'))) return res.status(401).json({ error: 'Wrong key.' });
    const sender = text(req.body?.from, 40);
    const result = tx(db, () => saveBankMessage(db, { sender, body: req.body?.text, stamp: req.body?.sentStamp, via: 'phone', imName: setting('bank_im_name') }));
    saveSetting('bank_phone_last', nowIso());
    if (result === 'sender' && /[a-z]/i.test(sender)) saveSetting('bank_ignored', sender); // helps the owner find the name I&M uses
    res.json({ result });
  });

  app.use('/api', sameOriginOnly);

  // Pages for staff need a staff login; others are public files.
  // Phones keep a copy of each file but ask if it changed (a tiny check), so updates show at once.
  app.use(express.static(join(here, 'public'), { extensions: ['html'], setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

  const api = express.Router();
  app.use('/api', api);

  const activePrices = () => db.prepare('SELECT * FROM prices WHERE active = 1 ORDER BY sort_order, name').all();
  const priceDto = (p) => ({ id: p.id, name: p.name, price: p.price, unit: p.unit, note: p.note, sortOrder: p.sort_order, active: !!p.active });

  // ---------- texts about new orders ----------
  const setting = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? '';
  const saveSetting = (key, value) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  const PHONE_SETTING = { owner: 'sms_owner_phone', delivery: 'sms_delivery_phone' };
  /** Sends one text and keeps how it went, for the owner's Order texts page. Never throws. Returns the problem, or ''. */
  async function textTo(who, message) {
    const phone = setting(PHONE_SETTING[who]);
    if (!sendSms || !phone) return '';
    let problem = '';
    try { await sendSms(phone, message); } catch (e) { problem = e.message; console.error(`Order text to ${who} not sent:`, problem); }
    try { saveSetting('sms_last_' + who, JSON.stringify({ at: nowIso(), problem })); } catch (e) { console.error(e); }
    return problem;
  }
  // ---------- WhatsApp ----------
  const waState = () => JSON.parse(setting('whatsapp') || 'null');
  const saveWa = (state) => { saveSetting('whatsapp', JSON.stringify(state)); return state; };
  const waLast = (who, problem) => saveSetting('wa_last_' + who, JSON.stringify({ at: nowIso(), problem }));
  /** Sends one WhatsApp message. Never throws. Returns '' if it was accepted, else the problem. */
  async function whatsappTo(who, key, phone, params) {
    let problem = '';
    try {
      let state = waState();
      // Not approved when last seen: look again, so messages start by themselves once WhatsApp approves them.
      if (state.templates[key]?.status !== 'APPROVED') state = saveWa(await whatsapp.refresh(state));
      if (state.templates[key]?.status !== 'APPROVED') throw new Error("WhatsApp hasn't approved this message yet");
      await whatsapp.send(state, key, phone, params);
    } catch (e) { problem = e.message; console.error(`WhatsApp to ${who} not sent:`, problem); }
    try { waLast(who, problem); } catch (e) { console.error(e); }
    return problem;
  }
  /** Accepted isn't delivered: a phone without WhatsApp is only reported a little later.
   *  Returns why it failed, '' if nothing failed, or null if Mobile Sasa couldn't be asked. */
  async function laterFailure(phone, since, waits = recheckAfter) {
    let why = null;
    for (const ms of waits) {
      await new Promise((r) => setTimeout(r, ms).unref());
      why = await whatsapp.failed(waState(), phone, since).catch(() => null);
      if (why) return why;
    }
    return why;
  }
  /** A new online pickup: WhatsApp if it works, otherwise a text, so a pickup is never missed. */
  async function tellDelivery({ number, when, address }) {
    const phone = setting(PHONE_SETTING.delivery);
    if (!phone) return;
    const sms = () => textTo('delivery', deliveryText({ number, when, address }));
    if (!whatsapp || !waState()) return sms();
    const since = Date.now();
    if (await whatsappTo('delivery', 'pickup', phone, [when.replaceAll(',', ''), number, deliveryAddress(address)])) return sms();
    const why = await laterFailure(phone, since);
    if (why) { waLast('delivery', `${why}. A text was sent instead`); return sms(); }
  }
  /** The owner's own WhatsApp copy of a new order. The text goes out either way, so a failure is only noted. */
  async function tellOwner(params) {
    const phone = setting(PHONE_SETTING.owner);
    if (!phone || !whatsapp || !waState()) return;
    const since = Date.now();
    if (await whatsappTo('owner', 'new_order', phone, params)) return;
    const why = await laterFailure(phone, since);
    if (why) waLast('owner', why);
  }
  const saveReadyWa = (orderId, v) => db.prepare('UPDATE orders SET ready_wa = ? WHERE id = ?').run(v, orderId);
  /** Follows up an accepted "laundry ready" message. If it failed, staff see on the order that they must call. */
  async function checkReady(orderId, phone, since, waits) {
    const why = await laterFailure(phone, since, waits);
    if (why === null) return; // couldn't ask: looked at again when the app next starts
    saveReadyWa(orderId, why ? 'failed' : 'ok');
    if (why) waLast('customer', why);
  }
  // The host may stop the app before a follow-up is due, so unfinished ones are looked at when it starts.
  if (whatsapp && waState()) (async () => {
    for (const o of db.prepare(`SELECT o.id, o.ready_wa, c.phone FROM orders o JOIN customers c ON c.id = o.customer_id
      WHERE o.ready_wa LIKE '2%' AND o.status = 'ready' AND o.deleted_at IS NULL`).all()) await checkReady(o.id, o.phone, Date.parse(o.ready_wa), recheckAfter.slice(0, 1));
  })().catch((e) => console.error(e));
  /** Tells the customer once, the first time the order is Ready. Returns what staff should know, or '' when WhatsApp isn't used. */
  function tellReady(o) {
    if (!whatsapp || !waState()) return '';
    if (db.prepare("SELECT COUNT(*) n FROM status_events WHERE order_id = ? AND status = 'ready'").get(o.id).n > 1) return '';
    if (!db.prepare('SELECT wants_whatsapp w FROM customers WHERE id = ?').get(o.customer.id).w) return "The customer hasn't agreed to WhatsApp messages, so call them.";
    const since = Date.now();
    whatsappTo('customer', o.service === 'delivery' ? 'ready_delivery' : 'ready_shop', o.customer.phone, [o.customer.name.split(' ')[0], o.number]).then((problem) => {
      saveReadyWa(o.id, problem ? 'failed' : new Date(since).toISOString());
      if (!problem) return checkReady(o.id, o.customer.phone, since);
    }).catch((e) => console.error(e));
    return "Telling the customer on WhatsApp. If it doesn't reach them, this order will say so.";
  }
  /** Only a clear yes or no changes what the customer agreed to; pages without the tick box send neither. */
  const saveConsent = (customerId, v) => { if (typeof v === 'boolean') db.prepare('UPDATE customers SET wants_whatsapp = ? WHERE id = ?').run(v ? 1 : 0, customerId); };

  let texted = { day: '', n: 0 };
  /** Runs after the answer is sent, so a slow or failed text can't hold up or lose an order.
   *  by = the employee who added it: those go to the owner only, because many of those customers are at the shop. */
  function textNewOrder(number, address, by = '') {
    try {
      if (texted.day !== nairobiDate()) texted = { day: nairobiDate(), n: 0 };
      if (!by && ++texted.n > TEXTED_ORDERS_A_DAY) return console.error(`No text for order ${number}: more than ${TEXTED_ORDERS_A_DAY} online orders today.`);
      const o = loadOrder(db, 'o.number = ?', number);
      if (!by) tellDelivery({ number, when: localWords(o.pickupAt), address }).catch((e) => console.error(e));
      tellOwner([number, o.customer.name, o.customer.phone,
        (o.service === 'delivery' ? `Pickup ${o.pickupAt ? localWords(o.pickupAt).replaceAll(',', '') + ', ' : ''}${o.location}` : 'Dropped at the shop') + (by ? `, added by ${by}` : ''),
      ]).catch((e) => console.error(e));
      textTo('owner', ownerText({
        number, by, name: o.customer.name, phone: o.customer.phone,
        when: o.pickupAt && localWords(o.pickupAt), address: o.service === 'delivery' ? address : null,
      }));
    } catch (e) { console.error(e); }
  }

  // ---------------- public ----------------
  api.get('/public', (req, res) => {
    const member = !!req.user?.customer_id;
    const offers = liveOffers(db);
    res.json({
      business: { ...BUSINESS, hours: HOURS, hoursText: HOURS_TEXT },
      now: nairobiNowLocal(),
      resetByEmail: !!sendMail,
      whatsapp: !!whatsapp && !!waState(),
      prices: activePrices().map(priceDto),
      offers: offers.filter((o) => member || !o.members_only).map(publicOffer),
      memberOffers: member ? 0 : offers.filter((o) => o.members_only).length,
    });
  });

  api.get('/me', (req, res) => {
    if (!req.user) return res.json({ user: null });
    const u = req.user;
    const customer = u.customer_id ? db.prepare('SELECT id, name, phone, location, address, wants_offers, wants_whatsapp FROM customers WHERE id = ?').get(u.customer_id) : null;
    res.json({
      user: { name: u.name, username: u.username, role: u.role, email: db.prepare('SELECT email FROM users WHERE id = ?').get(u.id).email },
      customer: customer && { name: customer.name, phone: customer.phone, location: customer.location, address: savedAddress(customer), wantsOffers: !!customer.wants_offers, wantsWhatsapp: !!customer.wants_whatsapp },
    });
  });

  api.post('/signup', async (req, res) => {
    const name = text(req.body.name, 100);
    const phone = normalizePhone(req.body.phone);
    const location = text(req.body.location);
    const password = String(req.body.password ?? '');
    const errors = {};
    let email = '';
    try { email = emailAddress(req.body.email); } catch (e) { errors.email = e.message; }
    if (!name) errors.name = 'Enter your name.';
    if (!validPhone(phone)) errors.phone = 'Enter a Kenyan mobile number, like 0712 345 678.';
    else if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(phone)) errors.phone = 'An account with this number already exists. Try logging in.';
    const pwErr = passwordProblem(password, { username: phone, name });
    if (pwErr) errors.password = pwErr;
    if (Object.keys(errors).length) return res.status(400).json({ errors });
    const userId = Number(db.prepare("INSERT INTO users (username, password_hash, role, name, email) VALUES (?, ?, 'customer', ?, ?)")
      .run(phone, await hashPassword(password), name, email).lastInsertRowid);
    // If this phone just booked as a guest (proved by the claim cookie on this device) and used the same
    // number, the account takes over those bookings. Otherwise it starts fresh: a phone number alone
    // isn't proof, so other people's walk-in orders are never attached; the owner can link them.
    const claim = parseCookies(req.headers.cookie).claim;
    const claimed = claim && db.prepare(`SELECT c.id FROM claims k JOIN customers c ON c.id = k.customer_id
      WHERE k.token = ? AND k.expires_at > ? AND c.user_id IS NULL AND c.phone = ?`).get(hashToken(claim), new Date().toISOString(), phone);
    let kept = 0;
    if (claimed) {
      db.prepare('UPDATE customers SET user_id = ?, name = ?, location = CASE WHEN ? <> \'\' THEN ? ELSE location END, wants_offers = ? WHERE id = ?')
        .run(userId, name, location, location, req.body.wantsOffers ? 1 : 0, claimed.id);
      db.prepare('DELETE FROM claims WHERE customer_id = ?').run(claimed.id);
      kept = db.prepare('SELECT COUNT(*) n FROM orders WHERE customer_id = ? AND deleted_at IS NULL').get(claimed.id).n;
    } else {
      db.prepare('INSERT INTO customers (user_id, name, phone, location, wants_offers) VALUES (?, ?, ?, ?, ?)')
        .run(userId, name, phone, location, req.body.wantsOffers ? 1 : 0);
    }
    startSession(db, res, userId);
    res.status(201).json({ ok: true, role: 'customer', keptOrders: kept });
  });

  api.post('/login', async (req, res) => {
    const raw = text(req.body.username, 60);
    const phone = normalizePhone(raw);
    const username = /^[\d\s+-]+$/.test(raw) && validPhone(phone) ? phone : raw.toLowerCase();
    const key = 'login:' + username;
    if (tooManyTries(key)) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes and try again.' });
    const u = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(username);
    if (!u || !await checkPassword(String(req.body.password ?? ''), u.password_hash)) {
      noteFail(key);
      return res.status(400).json({ error: 'Wrong phone number, username or password.' });
    }
    clearFails(key);
    startSession(db, res, u.id);
    res.json({ ok: true, role: u.role });
  });

  api.post('/logout', (req, res) => { endSession(db, req, res); res.json({ ok: true }); });

  // ---------- forgotten password: a one-time code by email ----------
  // Customers only. The phone number finds the account; the code goes to the email saved on it, never to one typed here.
  const customerByPhone = (raw) => {
    const phone = normalizePhone(raw);
    if (!validPhone(phone)) throw new Bad('Enter a Kenyan mobile number, like 0712 345 678.', 'phone');
    return db.prepare("SELECT * FROM users WHERE username = ? AND role = 'customer' AND active = 1").get(phone);
  };
  api.post('/password/forgot', async (req, res) => {
    if (!sendMail) return res.status(503).json({ error: "We can't email codes right now. Call us on 0769 404 327 and we'll reset your password." });
    const ipKey = 'forgot:' + req.ip;
    if (tooManyTries(ipKey, 20)) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes and try again.' });
    noteFail(ipKey);
    const u = customerByPhone(req.body.phone);
    if (!u) throw new Bad("We couldn't find an account with this number. Check it, or create a free account.", 'phone');
    if (!u.email) throw new Bad("This account has no email saved. Call us on 0769 404 327 and we'll reset your password.", 'phone');
    if (!maySendCode(db, u.id)) return res.status(429).json({ error: 'Too many codes were sent. Try again in an hour, or call us on 0769 404 327.' });
    const { id, code } = await newCode(db, u.id);
    try {
      await sendMail({
        to: u.email,
        subject: `Your ${BUSINESS.name} password code`,
        text: `Your code to set a new password is ${code}\n\nIt works once, for ${CODE_MINUTES} minutes. Nobody from ${BUSINESS.name} will ever ask you for it.\n\nIf you didn't ask for a new password, ignore this email. Your password stays the same.\n\n${BUSINESS.name}\n0769 404 327\n`,
      });
    } catch (err) {
      console.error('Password email not sent:', err.message);
      db.prepare('DELETE FROM password_codes WHERE id = ?').run(id);
      return res.status(502).json({ error: "We couldn't send the email. Try again, or call us on 0769 404 327." });
    }
    res.json({ sentTo: maskEmail(u.email), minutes: CODE_MINUTES });
  });

  api.post('/password/reset', async (req, res) => {
    const u = customerByPhone(req.body.phone);
    const codeId = u && await checkCode(db, u.id, text(req.body.code, 20).replace(/\s/g, ''));
    if (!codeId) throw new Bad('That code is wrong or has expired. Check the latest email, or send a new code.', 'code');
    const pw = String(req.body.password ?? '');
    const problem = passwordProblem(pw, { username: u.username, name: u.name });
    if (problem) {
      db.prepare('UPDATE password_codes SET tries = tries - 1 WHERE id = ?').run(codeId); // the code was right, so this isn't a guess
      throw new Bad(problem, 'password');
    }
    const hash = await hashPassword(pw);
    if (!useCode(db, codeId)) throw new Bad('That code was already used. Send a new one.', 'code');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id); // log out every phone
    clearFails('login:' + u.username);
    startSession(db, res, u.id);
    res.json({ ok: true });
  });

  api.post('/track', (req, res) => {
    const number = text(req.body.number, 20);
    const phone = normalizePhone(req.body.phone);
    const key = 'track:' + req.ip;
    if (tooManyTries(key)) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes and try again.' });
    const o = number && validPhone(phone) ? loadOrder(db, 'o.number = ? AND c.phone = ?', number, phone) : null;
    if (!o) { noteFail(key); return res.status(404).json({ error: "We couldn't find an order with that number and phone. Check both and try again." }); }
    res.json({ order: customerView(o) });
  });

  // ---------------- customers ----------------
  api.get('/my/orders', requireCustomer, (req, res) => {
    const orders = loadOrders(db, 'o.customer_id = ?', [req.user.customer_id], 'o.created_at DESC').map(customerView);
    res.json({ active: orders.filter((o) => !o.closed), past: orders.filter((o) => o.closed).slice(0, 30) });
  });

  api.get('/my/orders/:number', requireCustomer, (req, res) => {
    const o = loadOrder(db, 'o.number = ? AND o.customer_id = ?', req.params.number, req.user.customer_id);
    if (!o) return res.status(404).json({ error: 'Order not found.' });
    res.json({ order: customerView(o) });
  });

  /** Reads a booking form. member = logged-in customer (may use members-only offers). */
  function readBooking(b, member) {
    const address = { place: text(b.location), house: text(b.house, 40), floor: text(b.floor, 20), door: text(b.door, 20) };
    if (!address.place) throw new Bad('Add the pickup location.', 'location');
    // Missing altogether = a page opened before these boxes existed, so let that booking through.
    if (b.house !== undefined && !address.house) throw new Bad('Add the house or building, so we can find you.', 'house');
    const location = addressParts(address).join(', ');
    const day = dateOnly(b.pickupDate, 'pickupDate');
    if (!day) throw new Bad('Choose a pickup date.', 'pickupDate');
    const time = text(b.pickupTime, 5);
    if (!/^\d{2}:\d{2}$/.test(time)) throw new Bad('Choose a pickup time.', 'pickupTime');
    const problem = slotProblem(`${day}T${time}`);
    if (problem) throw new Bad(problem, /date/.test(problem) && !/time\./.test(problem) ? 'pickupDate' : 'pickupTime');
    // "Weigh it for me": customers who don't know the weight can book without items; staff price it at pickup.
    const weighLater = !!b.weighLater;
    let qs;
    try { qs = quantities(b.items, activePrices()); } catch (e) {
      if (!(e instanceof Bad && e.field === 'items')) throw e;
      if (!weighLater) throw new Bad("Add what you're sending, or tick \"Not sure? We'll weigh it\".", 'items');
      qs = [];
    }
    let offer = null, discount = 0;
    const code = text(b.offerCode, 30).toUpperCase();
    if (code) {
      offer = db.prepare('SELECT * FROM offers WHERE code = ?').get(code);
      if (!offer || !offerIsLive(offer)) throw new Bad("That promo code isn't valid right now.", 'offerCode');
      if (offer.members_only && !member) throw new Bad('This offer is for account holders. Create a free account to use it.', 'offerCode');
      const sub = subtotalOf(qs);
      if (qs.length) {
        if (sub < offer.min_total) throw new Bad(`This offer needs an order of at least KSh ${offer.min_total.toLocaleString('en-KE')}.`, 'offerCode');
        discount = discountFor(offer, sub);
      } // with nothing priced yet, the code is kept and the shop applies it after weighing
    }
    return { location, address, pickupAt: `${day}T${time}`, quantities: qs, offerId: offer?.id ?? null, discount, notes: text(b.notes, 1000), weighLater };
  }

  api.post('/my/orders', requireCustomer, (req, res) => {
    const d = readBooking(req.body, true);
    db.prepare('UPDATE customers SET location = ?, address = ? WHERE id = ?').run(d.location, JSON.stringify(d.address), req.user.customer_id);
    saveConsent(req.user.customer_id, req.body.wantsWhatsapp);
    const number = createOrder(db, { customerId: req.user.customer_id, service: 'delivery', userId: req.user.id, source: 'online', ...d });
    res.status(201).json({ number });
    textNewOrder(number, d.address);
  });

  // Booking without an account. The order can be followed on the Track page with its number and phone.
  api.post('/book', (req, res) => {
    if (req.user) return res.status(400).json({ error: 'You are logged in. Book from your account.' });
    // Many phones share one internet address on mobile data, so the address limit is generous;
    // the tighter limit is per phone number.
    const ipKey = 'book-ip:' + req.ip, HOUR = 3600e3, DAY = 24 * HOUR;
    if (tooManyTries(ipKey, 60, HOUR)) return res.status(429).json({ error: 'We are getting a lot of bookings right now. Please try again in a few minutes, or call us on 0769 404 327.' });
    const name = text(req.body.name, 100);
    const phone = normalizePhone(req.body.phone);
    if (!name) throw new Bad('Enter your name.', 'name');
    if (!validPhone(phone)) throw new Bad('Enter a Kenyan mobile number, like 0712 345 678.', 'phone');
    const phoneKey = 'book-phone:' + phone;
    if (tooManyTries(phoneKey, 6, DAY)) return res.status(429).json({ error: 'This number already has several bookings today. Please call us on 0769 404 327.' });
    const d = readBooking(req.body, false);
    // Reuse this phone's guest record if there is one. Never attach to an account: the phone isn't verified.
    let c = db.prepare('SELECT id FROM customers WHERE phone = ? AND user_id IS NULL ORDER BY id DESC').get(phone);
    if (c) db.prepare('UPDATE customers SET name = ?, location = ? WHERE id = ?').run(name, d.location, c.id);
    else c = { id: Number(db.prepare('INSERT INTO customers (name, phone, location) VALUES (?, ?, ?)').run(name, phone, d.location).lastInsertRowid) };
    saveConsent(c.id, req.body.wantsWhatsapp);
    noteFail(ipKey, HOUR); noteFail(phoneKey, DAY); // counts bookings, to stop spam
    const number = createOrder(db, { customerId: c.id, service: 'delivery', source: 'online', ...d });
    // Remember on this phone that the guest made this booking, so a new account can keep it.
    const token = randomBytes(24).toString('hex');
    db.prepare('INSERT INTO claims (token, customer_id, expires_at) VALUES (?, ?, ?)')
      .run(hashToken(token), c.id, new Date(Date.now() + 30 * DAY).toISOString());
    res.append('Set-Cookie', `claim=${token}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${process.env.COOKIE_SECURE === '1' ? '; Secure' : ''}`);
    res.status(201).json({ number, phone, name });
    textNewOrder(number, d.address);
  });

  // Customers can cancel or move a pickup until the laundry has been collected.
  function ownChangeableOrder(req) {
    const o = loadOrder(db, 'o.number = ? AND o.customer_id = ?', req.params.number, req.user.customer_id);
    if (!o) throw new Bad('Order not found.', 'number');
    if (o.service !== 'delivery' || !CUSTOMER_CAN_CHANGE.includes(o.status))
      throw new Bad('This order can no longer be changed online, because we already have your laundry. Please call us on 0769 404 327.', 'status');
    return o;
  }
  api.post('/my/orders/:number/cancel', requireCustomer, (req, res) => {
    const o = ownChangeableOrder(req);
    setStatus(db, o, 'cancelled', req.user.id);
    res.json({ order: customerView(loadOrder(db, 'o.id = ?', o.id)) });
  });
  api.post('/my/orders/:number/reschedule', requireCustomer, (req, res) => {
    const o = ownChangeableOrder(req);
    const day = dateOnly(req.body.pickupDate, 'pickupDate');
    const time = text(req.body.pickupTime, 5);
    if (!day) throw new Bad('Choose a pickup date.', 'pickupDate');
    if (!/^\d{2}:\d{2}$/.test(time)) throw new Bad('Choose a pickup time.', 'pickupTime');
    const problem = slotProblem(`${day}T${time}`);
    if (problem) throw new Bad(problem, 'pickupTime');
    // The shop sets the delivery time, so a customer can't move the pickup past it.
    if (deliversTooEarly(`${day}T${time}`, o.deliverAt))
      throw new Bad(`Your delivery is set for ${localWords(o.deliverAt)}. Choose a pickup time before that, or call us on 0769 404 327 to move the delivery.`, 'pickupTime');
    db.prepare('UPDATE orders SET pickup_at = ?, updated_at = ? WHERE id = ?').run(`${day}T${time}`, nowIso(), o.id);
    // A confirmed pickup at a new time needs the shop to confirm again.
    if (o.status === 'confirmed') setStatus(db, o, 'pending', req.user.id);
    res.json({ order: customerView(loadOrder(db, 'o.id = ?', o.id)) });
  });

  api.post('/my/password', requireCustomer, async (req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!await checkPassword(String(req.body.current ?? ''), u.password_hash)) throw new Bad('Your current password is not right.', 'current');
    const pw = String(req.body.password ?? '');
    const problem = passwordProblem(pw, { username: u.username, name: u.name });
    if (problem) throw new Bad(problem, 'password');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(pw), u.id);
    cancelCodes(db, u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id); // log out other phones
    startSession(db, res, u.id);
    res.json({ ok: true });
  });

  // Whoever controls this email can set a new password, so changing it needs the current one.
  api.post('/my/email', requireCustomer, async (req, res) => {
    const email = emailAddress(req.body.email);
    const key = 'email:' + req.user.id;
    if (tooManyTries(key)) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes and try again.' });
    const u = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!await checkPassword(String(req.body.current ?? ''), u.password_hash)) { noteFail(key); throw new Bad('Your current password is not right.', 'current'); }
    clearFails(key);
    db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, req.user.id);
    cancelCodes(db, req.user.id);
    res.json({ email });
  });

  api.patch('/my/profile', requireCustomer, (req, res) => {
    const name = text(req.body.name, 100);
    if (!name) throw new Bad('Enter your name.', 'name');
    db.prepare('UPDATE customers SET name = ?, location = ?, wants_offers = ? WHERE id = ?')
      .run(name, text(req.body.location), req.body.wantsOffers ? 1 : 0, req.user.customer_id);
    saveConsent(req.user.customer_id, req.body.wantsWhatsapp);
    db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, req.user.id);
    res.json({ ok: true });
  });

  // ---------------- staff ----------------
  const staff = express.Router();
  api.use('/staff', requireStaff, staff);
  // Employees see the work (orders not yet delivered, plus delivered orders still owing) and each order's bill,
  // so they can collect and record payments. Shop totals, expenses and the customer list stay with the owner.
  const isOwner = (req) => req.user.role === 'owner';
  const shown = (req, o) => (isOwner(req) ? o : employeeView(o));
  const stillOwing = (o) => o.status !== 'cancelled' && o.balance > 0;
  const notForEmployee = (req, o) => !isOwner(req) && o.closed && !stillOwing(o);

  staff.get('/orders', (req, res) => {
    let f = text(req.query.filter, 10) || 'active';
    if (!isOwner(req) && !['active', 'pending', 'drying', 'ready', 'unpaid'].includes(f)) f = 'active';
    const q = text(req.query.q, 60);
    const where = [], args = [];
    if (q) { where.push('(o.number LIKE ? OR c.name LIKE ? OR c.phone LIKE ? OR c.code LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
    if (f === 'active') where.push(`o.status NOT IN ('completed','cancelled')`);
    if (f === 'pending') where.push(`o.status = 'pending'`);
    if (f === 'drying') where.push(`o.status = 'drying'`);
    if (f === 'ready') where.push(`o.status = 'ready'`);
    if (f === 'done') where.push(`o.status IN ('completed','cancelled')`);
    // Unpaid and finished are found by the database, so these lists stay fast after years of orders.
    if (f === 'unpaid') where.push(`o.status <> 'cancelled' AND ${BALANCE_SQL} > 0`);
    const order = f === 'done' ? 'o.updated_at DESC' : f === 'active' && !isOwner(req) ? COUNTED_FIRST_SQL : f === 'drying' ? SPOTTED_FIRST_SQL : 'o.created_at ASC';
    const orders = loadOrders(db, where.join(' AND ') || '1=1', args, order, f === 'done' || f === 'unpaid' ? 200 : 500);
    const count = (w) => db.prepare(`SELECT COUNT(*) n FROM orders WHERE deleted_at IS NULL AND ${w}`).get().n;
    res.json({
      orders: orders.map((o) => listView(shown(req, o))),
      counts: { active: count(`status NOT IN ('completed','cancelled')`), pending: count(`status = 'pending'`), drying: count(`status = 'drying'`), ready: count(`status = 'ready'`) },
    });
  });

  staff.get('/orders/:number', (req, res) => {
    const o = loadOrder(db, 'o.number = ?', req.params.number);
    if (!o || notForEmployee(req, o)) return res.status(404).json({ error: 'Order not found. Finished, paid orders are only shown to the owner.' });
    const statuses = Object.entries(STATUSES).filter(([key]) => (key === 'cancelled' ? isOwner(req) : flowOf(o.service).includes(key))).map(([key, label]) => ({ key, label }));
    res.json({ order: shown(req, o), statuses });
  });

  /** Staff pickup/delivery times must be in working hours and not in the past (unless unchanged). */
  function checkTimes(d, before = {}) {
    for (const [field, what] of [['pickupAt', 'pickup'], ['deliverAt', 'delivery']]) {
      if (d.service !== 'delivery' || !d[field] || d[field] === before[field]) continue;
      const problem = slotProblem(d[field], nairobiNowLocal(), what);
      if (problem) throw new Bad(problem, field);
    }
    if (d.service === 'delivery' && deliversTooEarly(d.pickupAt, d.deliverAt)) throw new Bad('Delivery must be after pickup.', 'deliverAt');
  }

  function readStaffOrder(b, priceRows) {
    const name = text(b.name, 100);
    const phone = normalizePhone(b.phone);
    if (!name) throw new Bad("Enter the customer's name.", 'name');
    if (!validPhone(phone)) throw new Bad('Enter a Kenyan mobile number, like 0712 345 678.', 'phone');
    const service = b.service === 'drop' ? 'drop' : 'delivery';
    const location = text(b.location);
    if (service === 'delivery' && !location) throw new Bad('Add the pickup location.', 'location');
    return {
      name, phone, service, location,
      pickupAt: localDateTime(b.pickupAt, 'pickupAt'), deliverAt: localDateTime(b.deliverAt, 'deliverAt'),
      deliveryFee: money(b.deliveryFee, 'deliveryFee'), discount: money(b.discount, 'discount'),
      notes: text(b.notes, 1000), quantities: quantities(b.items, priceRows),
    };
  }

  staff.post('/orders', (req, res) => {
    // A customer picked from the search box (by code name, name or phone).
    let picked = null;
    if (req.body.customerId) {
      picked = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(req.body.customerId));
      if (!picked) throw new Bad('That customer was not found. Search again.', 'customer');
    }
    const d = readStaffOrder(picked ? { ...req.body, name: picked.name, phone: picked.phone, location: text(req.body.location) || picked.location } : req.body, activePrices());
    // Prefer the customer's account (so the order shows when they log in), else a walk-in record.
    let c = picked || db.prepare('SELECT * FROM customers WHERE phone = ? AND user_id IS NOT NULL').get(d.phone)
      || db.prepare('SELECT * FROM customers WHERE phone = ? ORDER BY id DESC').get(d.phone);
    if (!c) {
      // Only the owner adds new customers.
      if (!isOwner(req)) throw new Bad("This phone number isn't on the customer list. Ask the owner to add the customer, or the customer can book on the website.", 'phone');
      const id = db.prepare('INSERT INTO customers (name, phone, location) VALUES (?, ?, ?)').run(d.name, d.phone, d.location).lastInsertRowid;
      c = { id: Number(id) };
    }
    let payment = null;
    const payAmount = money(req.body.payAmount, 'payAmount');
    if (payAmount > 0) {
      const method = req.body.payMethod === 'cash' ? 'cash' : 'mpesa';
      const code = method === 'mpesa' ? checkMpesa(String(req.body.payCode ?? '').slice(0, 400), 'payCode') : '';
      payment = { amount: payAmount, method, code };
    }
    if (!isOwner(req)) {
      d.deliveryFee = 0;
      d.discount = 0;
    }
    checkTimes(d);
    const pieces = readPieces(req.body.pieces);
    const number = createOrder(db, { customerId: c.id, ...d, userId: req.user.id, source: 'staff', payment });
    if (pieces) savePieces(db, db.prepare('SELECT id FROM orders WHERE number = ?').get(number).id, pieces, req.user.id);
    res.status(201).json({ number });
    if (req.body.wantsWhatsapp === true) saveConsent(c.id, true); // not ticked = not asked, so an earlier yes stays
    if (!isOwner(req)) textNewOrder(number, { place: d.location }, req.user.name);
  });

  staff.put('/orders/:number', (req, res) => {
    const o = loadOrder(db, 'o.number = ?', req.params.number);
    if (!o || notForEmployee(req, o)) return res.status(404).json({ error: 'Order not found.' });
    const usedIds = o.lines.map((l) => l.priceId).filter((x) => x != null);
    const rows = db.prepare(`SELECT * FROM prices WHERE active = 1 OR id IN (${usedIds.map(() => '?').join(',') || 'NULL'}) ORDER BY sort_order, name`).all(...usedIds);
    const d = readStaffOrder({ ...req.body, phone: o.customer.phone }, rows);
    checkTimes(d, { pickupAt: o.pickupAt, deliverAt: o.deliverAt });
    if (isOwner(req)) db.prepare('UPDATE customers SET name = ? WHERE id = ?').run(d.name, o.customer.id);
    else {
      d.deliveryFee = o.deliveryFee; d.discount = o.discount; // employees can't change money
      if (o.billLocked && !sameItems(o, d.quantities)) throw new Bad(BILL_LOCKED, 'items');
      if (o.billLocked && o.deliveryFee && d.service !== o.service) throw new Bad(BILL_LOCKED, 'service'); // would drop the delivery fee
    }
    // First pricing of a "weigh it for me" order: use the promo code the customer booked with.
    if (!o.lines.length && o.offerId && !d.discount) {
      const offer = db.prepare('SELECT * FROM offers WHERE id = ?').get(o.offerId);
      if (offer) d.discount = discountFor(offer, subtotalOf(d.quantities));
    }
    updateOrder(db, o, d);
    const finalRemoved = isOwner(req) && !!o.lowered && !loadOrder(db, 'o.id = ?', o.id).lowered;
    res.json({ number: o.number, ...(finalRemoved ? { finalRemoved } : {}) });
  });

  const BILL_LOCKED = 'This order is already priced. Only the owner can change the bill.';

  /** Checks an M-Pesa code: right shape, and not already used for another payment. */
  function checkMpesa(raw, field) {
    if (!String(raw ?? '').trim()) throw new Bad('Add the M-Pesa code so the payment can be checked.', field);
    const code = findMpesaCode(raw);
    if (!code) throw new Bad('That is not an M-Pesa code. It has 10 capital letters and numbers, like ULJ9T6KXUO.', field);
    const used = moneyUsed(db, code);
    if (used) throw new Bad(`The M-Pesa code ${code} has already been recorded${used === code ? '' : ` as ${used}`}. Check it isn't the same payment twice.`, field);
    return code;
  }

  // Find a returning customer for a new order. Employees get a few matches, never the whole list,
  // and only the last 3 digits of the phone; the owner sees full numbers.
  staff.get('/customers/search', (req, res) => {
    const q = text(req.query.q, 40);
    if (q.length < 2) return res.json({ customers: [] });
    const digits = q.replace(/\D/g, '');
    const byPhone = digits.length >= 4;
    const phoneLike = `%${(digits.startsWith('254') ? '0' + digits.slice(3) : digits)}%`;
    const rows = db.prepare(`SELECT id, name, phone, code, location FROM customers
      WHERE lower(code) = lower(?) OR code LIKE ? OR name LIKE ?${byPhone ? ' OR phone LIKE ?' : ''}
      ORDER BY (lower(code) = lower(?)) DESC, (user_id IS NOT NULL) DESC, name LIMIT 8`)
      .all(q, `%${q}%`, `%${q}%`, ...(byPhone ? [phoneLike] : []), q);
    res.json({ customers: rows.map((c) => ({ id: c.id, name: c.name, code: c.code, location: c.location,
      phone: isOwner(req) ? c.phone : '••• ••• ' + c.phone.slice(-3) })) });
  });

  // Set a customer's code name (employees and owner). Customers never see it.
  staff.put('/customers/:id/code', (req, res) => {
    const c = db.prepare('SELECT id FROM customers WHERE id = ?').get(Number(req.params.id));
    if (!c) return res.status(404).json({ error: 'Customer not found.' });
    const code = cleanCode(req.body.code);
    if (code && db.prepare('SELECT 1 FROM customers WHERE lower(code) = lower(?) AND id <> ?').get(code, c.id))
      throw new Bad('Another customer already has this code.', 'code');
    db.prepare('UPDATE customers SET code = ? WHERE id = ?').run(code, c.id);
    res.json({ ok: true, code });
  });

  // Weigh and price an order (employees and owner). Employees enter weights; prices come from the price list.
  staff.put('/orders/:number/items', (req, res) => {
    const o = loadOrder(db, 'o.number = ?', req.params.number);
    if (!o || notForEmployee(req, o)) return res.status(404).json({ error: 'Order not found.' });
    const usedIds = o.lines.map((l) => l.priceId).filter((x) => x != null);
    const rows = db.prepare(`SELECT * FROM prices WHERE active = 1 OR id IN (${usedIds.map(() => '?').join(',') || 'NULL'}) ORDER BY sort_order, name`).all(...usedIds);
    const qs = quantities(req.body.items, rows);
    if (!isOwner(req) && o.billLocked) throw new Bad(BILL_LOCKED, 'items');
    const offer = o.offerId ? db.prepare('SELECT * FROM offers WHERE id = ?').get(o.offerId) : null;
    priceOrder(db, o, qs, offer);
    res.json({ order: shown(req, loadOrder(db, 'o.id = ?', o.id)) });
  });

  // The list of pieces staff count (shirts, trousers, socks...).
  staff.get('/pieces', (req, res) => res.json({ pieces: PIECES.map(([key, label, hint]) => ({ key, label, hint })) }));

  staff.put('/orders/:number/pieces', (req, res) => {
    const o = loadOrder(db, 'o.number = ?', req.params.number);
    if (!o || notForEmployee(req, o)) return res.status(404).json({ error: 'Order not found.' });
    savePieces(db, o.id, readPieces(req.body.pieces), req.user.id);
    res.json({ order: shown(req, loadOrder(db, 'o.id = ?', o.id)) });
  });

  staff.post('/orders/:number/status', (req, res) => {
    const o = loadOrder(db, 'o.number = ?', req.params.number);
    if (!o) return res.status(404).json({ error: 'Order not found.' });
    if (notForEmployee(req, o)) return res.status(404).json({ error: 'Order not found.' });
    const a = req.body.action;
    const target = a === 'next' ? o.next : a === 'back' ? o.previous : a === 'set' && STATUSES[req.body.status] ? req.body.status : null;
    if (target && target !== 'cancelled' && !flowOf(o.service).includes(target))
      throw new Bad(`${STATUSES[target]} is not a step for ${o.service === 'drop' ? 'a drop-off' : 'this'} order.`, 'status');
    if (!target) throw new Bad('That step is not available for this order.', 'status');
    if (target === 'cancelled' && !isOwner(req)) throw new Bad('Only the owner can cancel an order.', 'status');
    // Laundry can't be washed, made ready or delivered until it has been weighed and priced.
    const pastQueue = workStarted(o.service, target);
    // Clothes are counted before any work starts, so nothing can go missing unnoticed.
    if (pastQueue && !o.pieces?.total)
      throw new Bad('Count the clothes first: fill in the Clothes count and save it, then continue to spotting.', 'status');
    if (pastQueue && !o.lines.length)
      throw new Bad('Weigh and price this order first: enter the kilos and items in "Weigh and price", then continue.', 'status');
    setStatus(db, o, target, req.user.id);
    const after = loadOrder(db, 'o.id = ?', o.id);
    const told = target === 'ready' && o.status !== 'ready' ? tellReady(after) : '';
    res.json({ order: notForEmployee(req, after) ? null : shown(req, after), finished: after.closed, told });
  });

  // Someone has called the customer whose "laundry ready" message failed.
  staff.post('/orders/:number/called', (req, res) => {
    const o = loadOrder(db, 'o.number = ?', req.params.number);
    if (!o || notForEmployee(req, o)) return res.status(404).json({ error: 'Order not found.' });
    if (o.callCustomer) saveReadyWa(o.id, 'ok');
    res.json({ ok: true });
  });

  // Which part of the clothes line an order was aired on: ticked = the first line.
  staff.put('/orders/:number/first-line', (req, res) => {
    const o = loadOrder(db, 'o.number = ?', req.params.number);
    if (!o || notForEmployee(req, o)) return res.status(404).json({ error: 'Order not found.' });
    db.prepare('UPDATE orders SET first_line = ? WHERE id = ?').run(req.body.firstLine === true ? 1 : 0, o.id);
    res.json({ ok: true });
  });

  // Owner and employees can record payments. Whoever is logged in is saved as "Confirmed by", and can't change it later.
  staff.post('/orders/:number/payments', (req, res) => {
    const o = loadOrder(db, 'o.number = ?', req.params.number);
    if (!o || notForEmployee(req, o)) return res.status(404).json({ error: 'Order not found.' });
    if (o.status === 'cancelled') throw new Bad('This order was cancelled. Ask the owner.', 'amount');
    const amount = money(req.body.amount, 'amount', { required: true });
    if (amount <= 0) throw new Bad('Enter an amount above zero.', 'amount');
    // The price may have been lowered while this page was open, so the old amount must not go through.
    if (o.lowered && amount > o.balance) throw new Bad(o.balance ? `Only KSh ${o.balance.toLocaleString('en-KE')} is left to pay on this order.` : 'This order is already paid in full.', 'amount');
    const method = req.body.method === 'cash' ? 'cash' : 'mpesa';
    const code = method === 'mpesa' ? checkMpesa(String(req.body.code ?? '').slice(0, 400), 'code') : '';
    db.prepare('INSERT INTO payments (order_id, amount, method, code, received_at, recorded_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(o.id, amount, method, code, nowIso(), req.user.id);
    res.status(201).json({ order: shown(req, loadOrder(db, 'o.id = ?', o.id)) });
  });

  // Printing a receipt: gives the order its receipt number the first time, and returns the bill as it is now.
  staff.post('/orders/:number/receipt', (req, res) => {
    const o = loadOrder(db, 'o.number = ?', req.params.number);
    if (!o || notForEmployee(req, o)) return res.status(404).json({ error: 'Order not found.' });
    res.json({ receipt: issueReceipt(db, o.id), order: billFor({ ...o, payments: o.payments.filter((p) => !p.fake) }) });
  });

  staff.get('/pickups', (req, res) => {
    const all = req.query.all === '1';
    const endToday = nairobiDate() + 'T23:59';
    const due = (field) => (all ? '' : ` AND (o.${field} IS NULL OR o.${field} <= '${endToday}')`);
    res.json({
      now: new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 16),
      collect: loadOrders(db, `o.service = 'delivery' AND o.status IN ('pending','confirmed')` + due('pickup_at'), [], 'o.pickup_at IS NULL, o.pickup_at').map((o) => listView(shown(req, o))),
      deliver: loadOrders(db, `o.service = 'delivery' AND o.status IN ('ready','en_route')` + due('deliver_at'), [], 'o.deliver_at IS NULL, o.deliver_at').map((o) => listView(shown(req, o))),
    });
  });

  // ---------------- owner ----------------
  const owner = express.Router();
  api.use('/owner', requireOwner, owner);

  // ---- deleting orders, and the archive of deleted orders ----
  owner.delete('/orders/:number', (req, res) => {
    const o = loadOrder(db, 'o.number = ?', req.params.number);
    if (!o) return res.status(404).json({ error: 'Order not found.' });
    deleteOrder(db, o.id, req.user.id);
    res.json({ ok: true });
  });
  // ---- final price agreed with a customer who bargained ----
  owner.put('/orders/:number/final-price', (req, res) => {
    const o = loadOrder(db, 'o.number = ?', req.params.number);
    if (!o) return res.status(404).json({ error: 'Order not found.' });
    if (!o.lines.length) throw new Bad('Weigh and price this order first.', 'finalPrice');
    if (o.status === 'cancelled') throw new Bad('This order was cancelled.', 'finalPrice');
    const normal = o.lowered ? o.lowered.from : o.total;
    const price = money(req.body.price, 'finalPrice', { required: true });
    if (price <= 0) throw new Bad('Enter an amount above zero.', 'finalPrice');
    if (price > normal) throw new Bad(`The final price can't be more than the normal total of KSh ${normal.toLocaleString('en-KE')}. To charge more, edit the order.`, 'finalPrice');
    setFinalPrice(db, o, price === normal ? null : price, req.user.id);
    res.json({ order: loadOrder(db, 'o.id = ?', o.id) });
  });
  owner.delete('/orders/:number/final-price', (req, res) => {
    const o = loadOrder(db, 'o.number = ?', req.params.number);
    if (!o) return res.status(404).json({ error: 'Order not found.' });
    if (o.lowered) setFinalPrice(db, o, null, req.user.id);
    res.json({ order: loadOrder(db, 'o.id = ?', o.id) });
  });

  // The owner also has to enter the Root_Admin login, which opens the archive on that login for a few minutes.
  owner.post('/deleted/unlock', async (req, res) => {
    if (!db.prepare('SELECT 1 FROM super_admins').get())
      return res.status(400).json({ error: `${ROOT_ADMIN} is not set up on this computer yet. Add ROOT_ADMIN_PASSWORD to the .env file and restart the app.` });
    const key = 'archive:' + req.user.id;
    if (tooManyTries(key, 5)) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes and try again.' });
    noteFail(key); // counted before the check, so many guesses sent at once can't slip past the limit
    if (!await openArchive(db, req.user, text(req.body.username, 60), String(req.body.password ?? '')))
      return res.status(400).json({ error: 'Wrong username or password.' });
    clearFails(key);
    res.json({ ok: true });
  });
  owner.post('/deleted/lock', (req, res) => { closeArchive(db, req.user); res.json({ ok: true }); });
  owner.get('/deleted', requireArchive, (req, res) => {
    const q = `%${text(req.query.q, 60)}%`;
    res.json({
      until: req.user.archive_until,
      orders: loadOrders(db, 'o.number LIKE ? OR c.name LIKE ? OR c.phone LIKE ? OR c.code LIKE ?', [q, q, q, q], 'o.deleted_at DESC', 200, true).map(listView),
    });
  });
  owner.get('/deleted/:number', requireArchive, (req, res) => {
    const [o] = loadOrders(db, 'o.number = ?', [req.params.number], 'o.id', 1, true);
    if (!o) return res.status(404).json({ error: 'Order not found.' });
    res.json({ until: req.user.archive_until, order: o });
  });

  // ---- M-PESA and I&M messages, and checking codes against them ----
  const codesDto = (q = '') => {
    const payments = checkedPayments(db);
    return {
      payments: payments.filter((p) => p.toConfirm || p.answer),
      legit: payments.filter((p) => !p.fake && (p.status === 'found' || p.answer)).length,
      cash: db.prepare(`SELECT p.amount - p.returned AS amount, p.received_at AS at, o.number, c.name AS customer, u.name AS by FROM payments p
        JOIN orders o ON o.id = p.order_id JOIN customers c ON c.id = o.customer_id LEFT JOIN users u ON u.id = p.recorded_by
        WHERE p.method = 'cash' AND p.received_at >= ? AND ${LIVE_PAYMENT} ORDER BY p.received_at DESC LIMIT 50`).all(new Date(BANK_SINCE).toISOString()),
      toConfirm: payments.filter((p) => p.toConfirm).length,
      total: db.prepare('SELECT COUNT(*) n FROM bank_messages').get().n,
      messages: listMessages(db, q),
      phone: { on: !!setting('bank_phone_key'), last: setting('bank_phone_last'), ignored: setting('bank_ignored') },
      imName: setting('bank_im_name'),
    };
  };
  owner.get('/codes', (req, res) => res.json(codesDto(text(req.query.q, 60))));
  owner.post('/codes/look-up', (req, res) => {
    const found = lookUpCode(db, req.body.code);
    if (!found) throw new Bad('There is no transaction code in that. An M-PESA code has 10 letters and numbers, like ULJ9T6KXUO.', 'code');
    res.json(found);
  });
  const settleOrder = (paymentId) => { const p = db.prepare('SELECT order_id FROM payments WHERE id = ?').get(paymentId); if (p) settleReturned(db, p.order_id); };
  owner.put('/codes/:id/answer', (req, res) => {
    const p = checkedPayments(db).find((x) => x.id === Number(req.params.id));
    if (!p) return res.status(404).json({ error: 'Payment not found.' });
    if (!p.flag && !p.answer) throw new Bad('This code is no longer flagged.');
    const result = req.body.result;
    if (!['real', 'fake'].includes(result)) throw new Bad('Choose an answer.');
    // A confirmed payment that was marked fake is checked again as if it never was, so remember what it will show then.
    tx(db, () => {
      db.prepare('DELETE FROM code_checks WHERE payment_id = ?').run(p.id);
      const { status } = checkedPayments(db).find((x) => x.id === p.id);
      db.prepare('INSERT INTO code_checks (payment_id, result, status, note, checked_by, at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(p.id, result, status, text(req.body.note), req.user.id, nowIso());
      settleOrder(p.id);
    });
    res.json({ ok: true });
  });
  owner.delete('/codes/:id/answer', (req, res) => {
    tx(db, () => {
      db.prepare('DELETE FROM code_checks WHERE payment_id = ?').run(Number(req.params.id));
      settleOrder(Number(req.params.id));
    });
    res.json({ ok: true });
  });
  /** Adds several messages and counts what happened to them. */
  const addMessages = (list) => tx(db, () => {
    const n = { saved: 0, known: 0, old: 0, notin: 0, sender: 0 };
    for (const m of list) n[saveBankMessage(db, { ...m, imName: setting('bank_im_name') })]++;
    return n;
  });
  owner.post('/bank-messages/paste', (req, res) => {
    const bank = req.body.bank === 'im' ? 'im' : 'mpesa';
    const day = dateOnly(req.body.day, 'day') || nairobiDate();
    if (day > nairobiDate()) throw new Bad("The date can't be in the future.", 'day');
    const list = splitPasted(bank, String(req.body.text ?? ''));
    if (!list.length) throw new Bad('Paste at least one message.', 'text');
    res.json(addMessages(list.map((body) => ({ sender: bank, body, day, via: 'paste' }))));
  });
  // From a phone backup file. The page reads the file and sends only these senders' messages.
  owner.post('/bank-messages/file', (req, res) => {
    const list = Array.isArray(req.body.messages) ? req.body.messages.slice(0, 200) : [];
    res.json(addMessages(list.map((m) => ({ sender: m?.from, body: m?.text, stamp: m?.sentStamp, via: 'file' }))));
  });
  owner.delete('/bank-messages/:id', (req, res) => {
    db.prepare('DELETE FROM bank_codes WHERE message_id = ?').run(Number(req.params.id));
    const r = db.prepare('DELETE FROM bank_messages WHERE id = ?').run(Number(req.params.id));
    if (!r.changes) return res.status(404).json({ error: 'Not found.' });
    res.json({ ok: true });
  });
  owner.put('/bank-phone/im-name', (req, res) => {
    const name = text(req.body.imName, 40);
    if (name && !/[a-z]/i.test(name)) throw new Bad('Enter the name shown on the messages, not a phone number.', 'imName');
    saveSetting('bank_im_name', name);
    saveSetting('bank_ignored', '');
    res.json({ ok: true });
  });
  owner.post('/bank-phone', (req, res) => { // a new key stops the old one
    const { key, hash } = newPhoneKey();
    saveSetting('bank_phone_key', hash);
    saveSetting('bank_phone_last', '');
    res.json({ key });
  });
  owner.delete('/bank-phone', (req, res) => { saveSetting('bank_phone_key', ''); res.json({ ok: true }); });

  owner.get('/money', (req, res) => {
    const today = nairobiDate();
    const month = today.slice(0, 7);
    const local = "date(p.received_at, '+3 hours')";
    const sum = (w, ...a) => db.prepare(`SELECT COALESCE(SUM(p.amount - p.returned),0) s FROM payments p WHERE ${w} AND ${LIVE_PAYMENT}`).get(...a).s;
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const d = nairobiDate(Date.now() - i * 86400e3);
      days.push({ day: d, total: sum(`${local} = ?`, d) });
    }
    const owing = loadOrders(db, `o.status <> 'cancelled' AND ${BALANCE_SQL} > 0`, [], `${BALANCE_SQL} DESC`, 300);
    const show = req.query.show === 'month' ? 'month' : 'today';
    const payments = db.prepare(`SELECT p.id, p.amount - p.returned AS amount, p.returned, p.method, p.code, p.received_at AS at, o.number, c.name AS customer, u.name AS by
      FROM payments p JOIN orders o ON o.id = p.order_id JOIN customers c ON c.id = o.customer_id LEFT JOIN users u ON u.id = p.recorded_by
      WHERE ${show === 'today' ? `${local} = ?` : `substr(${local},1,7) = ?`} AND ${LIVE_PAYMENT} ORDER BY p.received_at DESC`).all(show === 'today' ? today : month);
    const checks = new Map(checkedPayments(db).map((p) => [p.id, p]));
    for (const p of payments) { const k = checks.get(p.id); if (k) p.check = { status: k.status, flag: k.flag, answer: k.answer?.result }; }
    const spent = (w, ...a) => db.prepare(`SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE ${w}`).get(...a).s;
    const monthIn = sum(`substr(${local},1,7) = ?`, month);
    const monthOut = spent('substr(spent_on,1,7) = ?', month);
    res.json({
      monthExpenses: monthOut, todayExpenses: spent('spent_on = ?', today), profit: monthIn - monthOut,
      today: sum(`${local} = ?`, today),
      month: monthIn,
      monthMpesa: sum(`substr(${local},1,7) = ? AND method = 'mpesa'`, month),
      monthCash: sum(`substr(${local},1,7) = ? AND method = 'cash'`, month),
      days, owing: owing.map((o) => ({ number: o.number, customer: o.customer.name, status: o.statusLabel, balance: o.balance })),
      owingTotal: db.prepare(`SELECT COALESCE(SUM(b), 0) t FROM (SELECT ${BALANCE_SQL} AS b FROM orders o WHERE o.status <> 'cancelled' AND o.deleted_at IS NULL) WHERE b > 0`).get().t,
      payments, show, codesToConfirm: [...checks.values()].filter((p) => p.toConfirm).length,
      byPerson: db.prepare(`SELECT COALESCE(u.name, '—') AS name, COUNT(*) AS n, SUM(p.amount - p.returned) AS total,
          SUM(CASE WHEN p.method = 'mpesa' THEN p.amount - p.returned ELSE 0 END) AS mpesa, SUM(CASE WHEN p.method = 'cash' THEN p.amount - p.returned ELSE 0 END) AS cash
        FROM payments p LEFT JOIN users u ON u.id = p.recorded_by
        WHERE ${show === 'today' ? `${local} = ?` : `substr(${local},1,7) = ?`} AND ${LIVE_PAYMENT} GROUP BY p.recorded_by ORDER BY total DESC`).all(show === 'today' ? today : month),
    });
  });

  owner.get('/customers', (req, res) => {
    const q = text(req.query.q, 60);
    const where = ['1=1'], args = [];
    if (req.query.offers === '1') where.push('c.wants_offers = 1');
    if (q) { where.push('(c.name LIKE ? OR c.phone LIKE ? OR c.code LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    const rows = db.prepare(`SELECT c.id, c.name, c.phone, c.code, c.location, c.wants_offers, c.wants_whatsapp, c.user_id IS NOT NULL AS has_account,
        (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id AND o.deleted_at IS NULL) AS orders
      FROM customers c WHERE ${where.join(' AND ')} ORDER BY c.name LIMIT 500`).all(...args);
    res.json({
      customers: rows.map((r) => ({ id: r.id, name: r.name, phone: r.phone, code: r.code, location: r.location, wantsOffers: !!r.wants_offers, wantsWhatsapp: !!r.wants_whatsapp, hasAccount: !!r.has_account, orders: r.orders })),
      withAccounts: db.prepare('SELECT COUNT(*) n FROM customers WHERE user_id IS NOT NULL').get().n,
      optedIn: db.prepare('SELECT COUNT(*) n FROM customers WHERE wants_offers = 1').get().n,
    });
  });

  function readCustomer(b, { phoneEditable = true } = {}) {
    const name = text(b.name, 100);
    if (!name) throw new Bad('Enter the name.', 'name');
    const phone = normalizePhone(b.phone);
    if (phoneEditable && !validPhone(phone)) throw new Bad('Enter a Kenyan mobile number, like 0712 345 678.', 'phone');
    return { name, phone, location: text(b.location), wantsOffers: b.wantsOffers ? 1 : 0, code: cleanCode(b.code) };
  }
  const codeTaken = (code, id = 0) => code && db.prepare('SELECT 1 FROM customers WHERE lower(code) = lower(?) AND id <> ?').get(code, id);
  owner.post('/customers', (req, res) => {
    const c = readCustomer(req.body);
    if (db.prepare('SELECT 1 FROM customers WHERE phone = ?').get(c.phone)) throw new Bad('A customer with this phone number is already on the list.', 'phone');
    if (codeTaken(c.code)) throw new Bad('Another customer already has this code.', 'code');
    saveConsent(db.prepare('INSERT INTO customers (name, phone, location, wants_offers, code) VALUES (?, ?, ?, ?, ?)').run(c.name, c.phone, c.location, c.wantsOffers, c.code).lastInsertRowid, req.body.wantsWhatsapp);
    res.status(201).json({ ok: true });
  });
  owner.put('/customers/:id', (req, res) => {
    const cur = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(req.params.id));
    if (!cur) return res.status(404).json({ error: 'Customer not found.' });
    // A customer with an account logs in with their phone, so their phone isn't changed here.
    const c = readCustomer(req.body, { phoneEditable: !cur.user_id });
    const phone = cur.user_id ? cur.phone : c.phone;
    if (phone !== cur.phone && db.prepare('SELECT 1 FROM customers WHERE phone = ? AND id <> ?').get(phone, cur.id)) throw new Bad('Another customer already uses this phone number.', 'phone');
    if (codeTaken(c.code, cur.id)) throw new Bad('Another customer already has this code.', 'code');
    db.prepare('UPDATE customers SET name = ?, phone = ?, location = ?, wants_offers = ?, code = ? WHERE id = ?').run(c.name, phone, c.location, c.wantsOffers, c.code, cur.id);
    saveConsent(cur.id, req.body.wantsWhatsapp);
    if (cur.user_id) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(c.name, cur.user_id);
    res.json({ ok: true });
  });

  // Forgotten password: the customer calls the shop, the owner gives them a temporary one.
  owner.post('/customers/:id/password', async (req, res) => {
    const c = db.prepare('SELECT user_id FROM customers WHERE id = ?').get(Number(req.params.id));
    if (!c?.user_id) throw new Bad('This customer has no account, so there is no password to reset.', 'id');
    const pw = tempPassword();
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(pw), c.user_id);
    cancelCodes(db, c.user_id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(c.user_id);
    clearFails('login:' + db.prepare('SELECT username FROM users WHERE id = ?').get(c.user_id).username);
    res.json({ password: pw });
  });

  // ---- texts about new orders ----
  const waDto = () => {
    const state = waState();
    return {
      ready: !!whatsapp, on: !!state, shared: state?.shared, price: state?.price,
      messages: state && Object.entries(TEMPLATES).map(([key, t]) => ({ key, label: t.label, body: t.body.replace(/{{(\d)}}/g, (_, i) => t.examples[i - 1]), status: state.templates[key]?.status ?? 'MISSING', reason: state.templates[key]?.reason })),
      last: Object.fromEntries(['owner', 'delivery', 'customer'].map((w) => [w, JSON.parse(setting('wa_last_' + w) || 'null')])),
    };
  };
  /** Runs one of the owner's WhatsApp buttons and shows the company's own reason if it fails. */
  const waAction = (fn) => async (req, res) => {
    if (!whatsapp) throw new Bad("The Mobile Sasa account isn't set up yet (SMS_TOKEN).");
    try { await fn(req); } catch (e) {
      if (e instanceof Bad) throw e;
      return res.status(502).json({ error: `That didn't work: ${e.message}.` });
    }
    res.json(textsDto());
  };
  owner.post('/whatsapp/setup', waAction(async () => saveWa(await whatsapp.setup())));
  owner.post('/whatsapp/refresh', waAction(async () => { if (waState()) saveWa(await whatsapp.refresh(waState())); }));
  owner.post('/whatsapp/off', waAction(async () => saveSetting('whatsapp', 'null')));
  owner.post('/whatsapp/test', waAction(async (req) => {
    const who = req.body?.to === 'owner' ? 'owner' : 'delivery';
    const phone = setting(PHONE_SETTING[who]);
    if (!phone) throw new Bad('Save a phone number first.');
    if (!waState()) throw new Bad("WhatsApp isn't set up yet.");
    const problem = who === 'owner' ? await whatsappTo(who, 'new_order', phone, ['TEST', 'TEST', 'none', 'This is only a test'])
      : await whatsappTo(who, 'pickup', phone, ['TEST, nothing to collect', 'TEST', BUSINESS.location]);
    if (problem) throw new Error(problem);
  }));
  const textsDto = () => ({
    whatsapp: waDto(),
    ready: !!sendSms, ownerPhone: setting(PHONE_SETTING.owner), deliveryPhone: setting(PHONE_SETTING.delivery),
    last: Object.fromEntries(Object.keys(PHONE_SETTING).map((w) => [w, JSON.parse(setting('sms_last_' + w) || 'null')])),
  });
  owner.get('/texts', (req, res) => res.json(textsDto()));
  owner.put('/texts', (req, res) => {
    const phones = { owner: normalizePhone(req.body.ownerPhone), delivery: normalizePhone(req.body.deliveryPhone) };
    for (const [who, p] of Object.entries(phones)) // empty = no texts to that person
      if (!validPhone(p) && String(req.body[who + 'Phone'] ?? '').trim()) throw new Bad('Enter a Kenyan mobile number, like 0712 345 678.', who + 'Phone');
    for (const [who, p] of Object.entries(phones)) {
      if (p !== setting(PHONE_SETTING[who])) for (const k of ['sms_last_', 'wa_last_']) saveSetting(k + who, 'null');
      saveSetting(PHONE_SETTING[who], p);
    }
    res.json(textsDto());
  });
  owner.post('/texts/test', async (req, res) => {
    const who = req.body.to === 'owner' ? 'owner' : 'delivery';
    if (!sendSms) throw new Bad("The SMS account isn't set up yet.");
    if (!setting(PHONE_SETTING[who])) throw new Bad('Save a phone number first.', who + 'Phone');
    const problem = await textTo(who, `Test from ${BUSINESS.name} at ${nairobiNowLocal().slice(11, 16)}. New orders will be texted to this phone.`);
    if (problem) return res.status(502).json({ error: `Not sent: ${problem}.` });
    res.json(textsDto());
  });

  // ---- expenses ----
  owner.get('/expenses', (req, res) => {
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : nairobiDate().slice(0, 7);
    const rows = db.prepare(`SELECT e.*, u.name AS by FROM expenses e LEFT JOIN users u ON u.id = e.recorded_by
      WHERE substr(e.spent_on,1,7) = ? ORDER BY e.spent_on DESC, e.id DESC`).all(month);
    const byCategory = db.prepare(`SELECT category, SUM(amount) total FROM expenses WHERE substr(spent_on,1,7) = ? GROUP BY category ORDER BY total DESC`).all(month);
    const takings = db.prepare(`SELECT COALESCE(SUM(p.amount - p.returned),0) s FROM payments p WHERE substr(date(p.received_at,'+3 hours'),1,7) = ? AND ${LIVE_PAYMENT}`).get(month).s;
    const total = rows.reduce((a, r) => a + r.amount, 0);
    res.json({
      month, categories: EXPENSE_CATEGORIES, total, takings, profit: takings - total, byCategory,
      expenses: rows.map((r) => ({ id: r.id, day: r.spent_on, category: r.category, description: r.description, amount: r.amount, method: r.method, by: r.by })),
    });
  });
  owner.post('/expenses', (req, res) => {
    const day = dateOnly(req.body.day, 'day') || nairobiDate();
    if (day > nairobiDate()) throw new Bad("The date can't be in the future.", 'day');
    const category = text(req.body.category, 40);
    if (!category) throw new Bad('Choose a category.', 'category');
    const amount = money(req.body.amount, 'amount', { required: true });
    if (amount <= 0) throw new Bad('Enter an amount above zero.', 'amount');
    const method = ['mpesa', 'cash', 'bank'].includes(req.body.method) ? req.body.method : 'cash';
    db.prepare('INSERT INTO expenses (spent_on, category, description, amount, method, recorded_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(day, category, text(req.body.description, 200), amount, method, req.user.id);
    res.status(201).json({ ok: true });
  });
  owner.delete('/expenses/:id', (req, res) => {
    const r = db.prepare('DELETE FROM expenses WHERE id = ?').run(Number(req.params.id));
    if (!r.changes) return res.status(404).json({ error: 'Not found.' });
    res.json({ ok: true });
  });

  // Link a walk-in customer's orders to an account, after checking in person that the phone is theirs.
  owner.post('/customers/:id/link', (req, res) => {
    const walkIn = db.prepare('SELECT * FROM customers WHERE id = ? AND user_id IS NULL').get(Number(req.params.id));
    if (!walkIn) throw new Bad('Choose a walk-in customer without an account.', 'id');
    const acct = db.prepare('SELECT * FROM customers WHERE phone = ? AND user_id IS NOT NULL').get(walkIn.phone);
    if (!acct) throw new Bad('No account uses this phone number yet.', 'id');
    db.prepare('UPDATE orders SET customer_id = ? WHERE customer_id = ?').run(acct.id, walkIn.id);
    db.prepare('DELETE FROM customers WHERE id = ?').run(walkIn.id);
    res.json({ ok: true });
  });

  owner.get('/prices', (req, res) => {
    res.json({ prices: db.prepare('SELECT * FROM prices ORDER BY sort_order, name').all().map(priceDto) });
  });
  function readPrice(b) {
    const name = text(b.name, 80);
    if (!name) throw new Bad('Enter a name.', 'name');
    return [name, money(b.price, 'price', { required: true }), b.unit === 'kg' ? 'kg' : 'each', text(b.note, 120),
      Math.max(0, Math.round(Number(b.sortOrder) || 0)), b.active === false ? 0 : 1];
  }
  owner.post('/prices', (req, res) => {
    db.prepare('INSERT INTO prices (name, price, unit, note, sort_order, active) VALUES (?, ?, ?, ?, ?, ?)').run(...readPrice(req.body));
    res.status(201).json({ ok: true });
  });
  owner.put('/prices/:id', (req, res) => {
    const r = db.prepare('UPDATE prices SET name = ?, price = ?, unit = ?, note = ?, sort_order = ?, active = ? WHERE id = ?')
      .run(...readPrice(req.body), Number(req.params.id));
    if (!r.changes) return res.status(404).json({ error: 'Not found.' });
    res.json({ ok: true });
  });

  owner.get('/offers', (req, res) => {
    const used = db.prepare('SELECT COUNT(*) n FROM orders WHERE offer_id = ? AND deleted_at IS NULL');
    res.json({ offers: db.prepare('SELECT * FROM offers ORDER BY created_at DESC').all().map((o) => ({
      ...publicOffer(o), kind: o.kind, value: o.value, minTotal: o.min_total, startsOn: o.starts_on, active: !!o.active,
      live: offerIsLive(o), used: used.get(o.id).n })) });
  });
  function readOffer(b, id = null) {
    const title = text(b.title, 100);
    if (!title) throw new Bad('Enter a title.', 'title');
    const code = text(b.code, 30).toUpperCase().replace(/\s+/g, '');
    if (code && db.prepare('SELECT 1 FROM offers WHERE code = ? AND id IS NOT ?').get(code, id)) throw new Bad('Another offer already uses this code.', 'code');
    const kind = b.kind === 'fixed' ? 'fixed' : 'percent';
    const value = money(b.value, 'value', { required: true });
    if (kind === 'percent' && value > 100) throw new Bad("A percentage can't be more than 100.", 'value');
    const startsOn = dateOnly(b.startsOn, 'startsOn'), endsOn = dateOnly(b.endsOn, 'endsOn');
    if (startsOn && endsOn && endsOn < startsOn) throw new Bad('The end date is before the start date.', 'endsOn');
    return [title, text(b.description, 500), code, kind, value, money(b.minTotal, 'minTotal'), b.membersOnly ? 1 : 0, startsOn, endsOn, b.active === false ? 0 : 1];
  }
  owner.post('/offers', (req, res) => {
    db.prepare(`INSERT INTO offers (title, description, code, kind, value, min_total, members_only, starts_on, ends_on, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...readOffer(req.body));
    res.status(201).json({ ok: true });
  });
  owner.patch('/offers/:id/active', (req, res) => {
    const r = db.prepare('UPDATE offers SET active = ? WHERE id = ?').run(req.body.active ? 1 : 0, Number(req.params.id));
    if (!r.changes) return res.status(404).json({ error: 'Offer not found.' });
    res.json({ ok: true });
  });
  // Deleting an offer keeps the discounts already given on past orders; those orders just lose the offer's name.
  owner.delete('/offers/:id', (req, res) => {
    const r = db.prepare('DELETE FROM offers WHERE id = ?').run(Number(req.params.id));
    if (!r.changes) return res.status(404).json({ error: 'Offer not found.' });
    res.json({ ok: true });
  });
  owner.put('/offers/:id', (req, res) => {
    const id = Number(req.params.id);
    const r = db.prepare(`UPDATE offers SET title = ?, description = ?, code = ?, kind = ?, value = ?, min_total = ?,
      members_only = ?, starts_on = ?, ends_on = ?, active = ? WHERE id = ?`).run(...readOffer(req.body, id), id);
    if (!r.changes) return res.status(404).json({ error: 'Not found.' });
    res.json({ ok: true });
  });

  owner.get('/staff', (req, res) => {
    res.json({ staff: db.prepare(`SELECT id, username, name, role, active FROM users WHERE role IN ('staff','owner') ORDER BY role DESC, name`).all()
      .map((u) => ({ ...u, active: !!u.active })) });
  });
  owner.post('/staff', async (req, res) => {
    const username = text(req.body.username, 40).toLowerCase();
    const name = text(req.body.name, 100);
    if (!/^[a-z][a-z0-9._-]{2,39}$/.test(username)) throw new Bad('Use 3–40 letters or numbers, starting with a letter.', 'username');
    if (!name) throw new Bad('Enter their name.', 'name');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new Bad('That username is taken.', 'username');
    const pw = String(req.body.password ?? '');
    const pwErr = passwordProblem(pw, { username, name });
    if (pwErr) throw new Bad(pwErr, 'password');
    db.prepare("INSERT INTO users (username, password_hash, role, name) VALUES (?, ?, 'staff', ?)").run(username, await hashPassword(pw), name);
    res.status(201).json({ ok: true });
  });
  owner.put('/staff/:id', async (req, res) => {
    const u = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'staff'").get(Number(req.params.id));
    if (!u) return res.status(404).json({ error: 'Employee not found.' });
    if (typeof req.body.active === 'boolean') {
      db.prepare('UPDATE users SET active = ? WHERE id = ?').run(req.body.active ? 1 : 0, u.id);
      if (!req.body.active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    }
    if (req.body.password) {
      const pwErr = passwordProblem(String(req.body.password), { username: u.username, name: u.name });
      if (pwErr) throw new Bad(pwErr, 'password');
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(String(req.body.password)), u.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    }
    res.json({ ok: true });
  });

  // The daily copy for Google Drive (scripts/google-drive-backup). Without the right token it looks like any missing page.
  api.get('/backup', (req, res, next) => {
    if (!backupAllowed(req.get('X-Backup-Token'))) return next();
    res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store, no-transform' });
    res.send(snapshot(db));
  });

  api.use((req, res) => res.status(404).json({ error: 'Not found.' }));

  // Errors: validation problems become 400 with the field name; anything else is logged.
  app.use((err, req, res, _next) => {
    if (err instanceof Bad || err.bad) return res.status(400).json({ error: err.message, field: err.field });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Bad request.' });
    // Two people saving the same phone or username at the same instant.
    if (/UNIQUE constraint failed/.test(err.message)) return res.status(400).json({ error: 'That is already taken. Please check and try again.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });

  return app;
}

/** Opens the database and starts listening. Used by npm start and by app.cjs (cPanel hosting). */
export async function start() {
  const dbFile = process.env.DB_FILE || join(here, 'data', 'laundry.db');
  const db = openDb(dbFile);
  seedPrices(db);
  startBackups(db, dbFile);
  const rootAdmin = await ensureRootAdmin(db);
  const hasOwner = db.prepare("SELECT 1 FROM users WHERE role = 'owner'").get();
  const port = Number(process.env.PORT) || 3000;
  const sendMail = mailerFromEnv();
  const sendSms = smsFromEnv();
  return createApp(db, { sendMail, sendSms, whatsapp: whatsappFromEnv() }).listen(port, () => {
    console.log(`${BUSINESS.name} is running: http://localhost:${port}`);
    if (!hasOwner) console.log('No owner login yet. Stop the server and run: npm run setup');
    if (!sendMail) console.log("Password codes can't be emailed yet: add SMTP_HOST, SMTP_USER and SMTP_PASS, then restart.");
    if (!sendSms) console.log('No texts are sent for new orders yet: add SMS_TOKEN, then restart.');
    if (!rootAdmin) console.log(`Deleted orders can't be opened yet: add ROOT_ADMIN_PASSWORD to the .env file and restart.`);
  });
}

// Start the server when run directly (npm start).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await start();
