// The owner's M-PESA and I&M Bank messages: reading them, and checking payment codes against them.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { bankOf, BANK_SINCE } from '../public/js/bank-senders.js';
import { LIVE_PAYMENT, NOT_DELETED, BALANCE_SQL, nowIso } from './logic.js';

const SINCE = new Date(BANK_SINCE).toISOString();
const sha = (v) => createHash('sha256').update(String(v)).digest('hex');

// ---------- reading one message ----------
// One-time passwords are never kept. (A warning such as "never share your OTP" doesn't count.)
const SECRET = /\b(otp|one[- ]time (pin|password|passcode|code)|verification code|passcode|activation code)\b\W+(\w+\W+){0,3}\d{4,8}\b|\b\d{4,8}\b\W+(is|as)\s+(your|the)\b.{0,40}\b(otp|one[- ]time|code|passcode|pin)\b/i;
const REVERSAL = /\breversal of\b|\b(been|was|were)\s+(successfully\s+)?reversed\b/i;
const IN = /\byou have received\b|\breceived from\b|\bcredited\b|\bdeposited\b/i;
const OUT = /\bsent to\b|\bpaid to\b|\bwithdraw|\bbought\b|\bdebited\b|\btransferred to\b/i;
const at = (re, s) => { const i = s.search(re); return i < 0 ? Infinity : i; };
const LABELLED = /\b(?:ref(?:erence)?|txn|trans(?:action)?|receipt)\b\.?\s*(?:no|number|id|code)?\s*[.:#-]*\s*(?:is\s+)?([A-Z0-9]{6,25})\b/gi;
const isCode = (c) => /\d/.test(c) && !/^(KES|KSHS?)\d+$/.test(c) && !/^\d{1,2}[A-Z]{3}\d{2,4}$/.test(c) && !/^X{2,}\d*$/.test(c);

/** The transaction codes of a message. An M-PESA message starts with its code. I&M gives its own reference and
 *  the M-PESA one, and a customer may show either. Other words in a message are never taken as its code,
 *  because a sender can choose some of them (an account name, for example). */
export function codesIn(raw, { reversal = false } = {}) {
  const body = raw.replace(/https?:\S+/gi, ' ').trim();
  const first = /^([A-Z][A-Z0-9]{9})\s+Confirmed/i.exec(body)?.[1].toUpperCase();
  if (first && !reversal) return [first];
  const named = [...body.matchAll(LABELLED)].map((m) => m[1].toUpperCase()).filter(isCode);
  const all = named.length ? named : [...body.matchAll(/(?<![A-Za-z0-9*])[A-Z0-9]{8,25}(?![A-Za-z0-9*])/g)].map((m) => m[0]).filter((c) => /[A-Z].*[A-Z]/.test(c) && isCode(c));
  return [...new Set([...(first ? [first] : []), ...all])];
}

const MONTHS = 'janfebmaraprmayjunjulaugsepoctnovdec';
/** The date and time written in a message ("on 2/1/27 at 3:32 PM", "02-Jan-2027 15:32"), or null. */
export function dateIn(body) {
  const m = /\b(\d{1,2})[/-](\d{1,2}|[A-Za-z]{3})[/-](\d{4}|\d{2})\b(?:,?\s*(?:at\s*)?(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?)?/i.exec(body);
  if (!m) return null;
  const mon = /\d/.test(m[2]) ? Number(m[2]) : MONTHS.indexOf(m[2].toLowerCase()) / 3 + 1;
  const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  let h = Number(m[4] ?? 12);
  if (m[6]) h = h % 12 + (/p/i.test(m[6]) ? 12 : 0);
  const d = new Date(Date.UTC(year, mon - 1, Number(m[1]), h - 3, Number(m[5] ?? 0)));
  return Number.isInteger(mon) && mon >= 1 && mon <= 12 && !isNaN(d) ? d.toISOString() : null;
}

/** What a message says: its codes, its amount, and whether it is money in ('in'), money sent back ('reversal') or neither (''). */
export function readBankMessage(body) {
  const amount = /\b(?:KES|KSHS?)\.?\s*(\d[\d,]*(?:\.\d{1,2})?)/i.exec(body);
  const kind = REVERSAL.test(body) ? 'reversal' : at(IN, body) < at(OUT, body) ? 'in' : '';
  return { codes: codesIn(body, { reversal: kind === 'reversal' }), amount: amount ? Number(amount[1].replace(/,/g, '')) : null, kind };
}

const stampIso = (v) => {
  const n = Number(v);
  return v != null && v !== '' && n > 1e12 && n < 4e12 ? new Date(n).toISOString() : null;
};

/** Saves one message. Returns 'saved', 'known' (already here), or why it was left out: 'sender', 'old' or 'notin' (not money in). */
export function saveBankMessage(db, { sender, body, stamp, day, via, imName = '' }) {
  const bank = bankOf(sender, imName);
  if (!bank) return 'sender';
  const text = String(body ?? '').replace(/\uFFFD/g, '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  const sentAt = stampIso(stamp) ?? dateIn(text) ?? (day ? `${day}T09:00:00.000Z` : nowIso()); // I&M messages have no date in them
  if (sentAt < SINCE) return 'old';
  const { codes, amount, kind } = readBankMessage(text);
  if (!kind || !codes.length || SECRET.test(text)) return 'notin';
  const r = db.prepare(`INSERT INTO bank_messages (bank, body, kind, amount, sent_at, added_at, via, fingerprint)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(fingerprint) DO NOTHING`).run(bank, text, kind, amount, sentAt, nowIso(), via, sha([bank, kind, amount, ...codes.toSorted()].join(' ')));
  if (!r.changes) return 'known';
  const add = db.prepare('INSERT INTO bank_codes (message_id, code) VALUES (?, ?)');
  for (const c of codes) add.run(r.lastInsertRowid, c);
  return 'saved';
}

/** Splits what the owner pasted into single messages: M-PESA ones start with "CODE Confirmed", others are split at empty lines. */
export const splitPasted = (bank, text) => String(text ?? '').split(bank === 'mpesa' ? /(?=\b[A-Z][A-Z0-9]{9}\s+Confirmed)/i : /\n\s*\n/).map((s) => s.trim()).filter(Boolean);

// ---------- checking codes ----------
const ksh = (n) => 'KSh ' + Math.round(n).toLocaleString('en-KE');

/** What the messages say about one code. paid = the amount recorded in the app, if any. */
function verdict(msgs, paid) {
  if (!msgs.length) return { status: 'missing', flag: 'Not in your messages' };
  const got = msgs.find((m) => m.kind === 'in');
  const received = got?.amount ?? null;
  if (msgs.some((m) => m.kind === 'reversal')) return { status: 'reversed', flag: 'Money was sent back', received };
  const diff = paid == null || received == null ? 0 : Math.round(received) - paid;
  if (diff) return { status: diff > 0 ? 'more' : 'less', flag: `${ksh(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} came in than recorded`, received };
  return { status: 'found', flag: '', received };
}
const waiting = { status: 'waiting', flag: '' };

const msgDto = (m) => ({ id: m.id, bank: m.bank, body: m.body, kind: m.kind, amount: m.amount, at: m.sent_at, via: m.via });
const hasMessages = (db) => !!db.prepare('SELECT 1 FROM bank_messages LIMIT 1').get();

/** Every M-Pesa payment recorded since 1 January 2027, with what the messages say about its code.
 *  Nothing is flagged until the first message is in, because then every code would be. */
export function checkedPayments(db) {
  const started = hasMessages(db);
  const rows = db.prepare(`SELECT p.id, p.amount, p.code, p.received_at AS at, o.number, o.status AS step, c.name AS customer, u.name AS by,
      ${BALANCE_SQL} AS balance, (SELECT COALESCE(SUM(p.amount - p.returned), 0) FROM payments p WHERE p.order_id = o.id AND ${LIVE_PAYMENT}) AS paid,
      (o.final_price IS NOT NULL OR EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = o.id)) AS priced,
      k.result, k.status AS seen, k.note, k.at AS checked_at
    FROM payments p JOIN orders o ON o.id = p.order_id JOIN customers c ON c.id = o.customer_id
    LEFT JOIN users u ON u.id = p.recorded_by LEFT JOIN code_checks k ON k.payment_id = p.id
    WHERE p.method = 'mpesa' AND p.received_at >= ? AND ${NOT_DELETED} ORDER BY p.received_at DESC, p.id DESC`).all(SINCE);
  const byCode = new Map(), usedBy = new Map(), overSeen = new Set();
  for (const m of db.prepare(`SELECT b.code, m.* FROM bank_codes b JOIN bank_messages m ON m.id = b.message_id
      WHERE b.code IN (SELECT code FROM payments WHERE method = 'mpesa')`).all()) byCode.set(m.code, [...(byCode.get(m.code) || []), m]);
  for (const p of rows) if (p.result !== 'fake') for (const m of byCode.get(p.code) || []) if (m.kind === 'in') usedBy.set(m.id, [...(usedBy.get(m.id) || []), p]);
  return rows.map((p) => {
    const msgs = byCode.get(p.code) || [];
    let v = started ? verdict(msgs, p.amount) : waiting;
    const twin = msgs.flatMap((m) => usedBy.get(m.id) || []).find((x) => x.id !== p.id);
    if (twin && p.result !== 'fake' && v.status !== 'reversed') v = { ...v, status: 'twice', flag: `Same money also recorded on ${twin.number}` };
    // The code is right, but the order now has more money than its bill. Only its newest payment says so.
    else if (v.status === 'found' && p.result !== 'fake' && p.priced && p.step !== 'cancelled' && p.balance < 0 && !overSeen.has(p.number)) {
      overSeen.add(p.number);
      v = { ...v, status: 'over', flag: `Paid ${ksh(-p.balance)} more than the bill` };
    }
    // "Legit" holds only while the messages still say the same. "Fake" holds until the owner changes it,
    // but it comes back to be confirmed if the money turns up after all.
    const back = p.result === 'fake' && v.status === 'found' && p.seen !== 'found';
    if (back) v = { ...v, status: 'back', flag: 'Marked fake, but now in your messages' };
    const answer = p.result && !back && (p.result === 'fake' || p.seen === v.status) ? { result: p.result, note: p.note, at: p.checked_at } : null;
    return { id: p.id, amount: p.amount, code: p.code, at: p.at, number: p.number, customer: p.customer, by: p.by,
      bill: p.priced ? p.balance + p.paid : null, owes: Math.max(0, p.priced ? p.balance : 0),
      ...v, answer, fake: p.result === 'fake', toConfirm: !!v.flag && !answer, messages: msgs.map(msgDto) };
  });
}

/** The payment that already used this money, under this code or the other code of the same message. */
export const moneyUsed = (db, code) => db.prepare(`SELECT p.code FROM payments p WHERE ${NOT_DELETED} AND (p.code = ?1 OR p.code IN (
    SELECT b.code FROM bank_codes a JOIN bank_messages m ON m.id = a.message_id AND m.kind = 'in' JOIN bank_codes b ON b.message_id = m.id WHERE a.code = ?1)) LIMIT 1`).get(code)?.code;

/** Looks up any code, typed or inside a pasted message. Returns null when there is no code in it. */
export function lookUpCode(db, raw) {
  const typed = String(raw ?? '').slice(0, 1000).trim();
  const one = typed.toUpperCase().replace(/\s+/g, '');
  const code = /^(?=.*\d)[A-Z0-9]{6,25}$/.test(one) ? one : codesIn(typed)[0] ?? codesIn(typed.toUpperCase())[0];
  if (!code) return null;
  const msgs = db.prepare('SELECT m.* FROM bank_messages m JOIN bank_codes b ON b.message_id = m.id WHERE b.code = ? ORDER BY m.id').all(code);
  const orders = db.prepare(`SELECT p.amount, p.received_at AS at, o.number, c.name AS customer, NOT (${LIVE_PAYMENT}) AS fake FROM payments p JOIN orders o ON o.id = p.order_id
    JOIN customers c ON c.id = o.customer_id WHERE p.code = ? AND ${NOT_DELETED}`).all(moneyUsed(db, code) ?? code);
  return { code, ...(hasMessages(db) ? verdict(msgs, orders[0]?.amount) : waiting), messages: msgs.map(msgDto), orders };
}

export function listMessages(db, q = '', limit = 100) {
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  return db.prepare("SELECT * FROM bank_messages WHERE body LIKE ? ESCAPE '\\' ORDER BY sent_at DESC, id DESC LIMIT ?").all(like, limit).map(msgDto);
}

// ---------- the key the owner's phone sends with each message ----------
/** A new key. Only its hash is stored; with it a phone can add messages, never read anything. */
export const newPhoneKey = () => { const key = randomBytes(32).toString('base64url'); return { key, hash: sha(key) }; };
export const phoneKeyOk = (sent, hash) => !!sent && !!hash && timingSafeEqual(Buffer.from(sha(sent)), Buffer.from(hash));
