// Shared helpers for every page: talking to the server, safe text, money and dates, the top menu.
import { magneticButtons } from './motion.js';

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

/** Escape text before it goes into HTML. Use for EVERY value that came from the server or a user. */
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const ksh = (n) => 'KSh ' + Math.round(Number(n) || 0).toLocaleString('en-KE');
export const qty = (n) => String(Math.round(Number(n) * 100) / 100);
export const lineText = (l) => (l.unit === 'kg' ? `${qty(l.qty)} kg ${l.name}` : `${qty(l.qty)} × ${l.name}`);


// ---------- icons (simple line icons, drawn in code) ----------
const ICONS = {
  basket: '<path d="M4 10h16l-1.6 9.2a2 2 0 0 1-2 1.8H7.6a2 2 0 0 1-2-1.8z"/><path d="M8.5 10 12 4l3.5 6"/><path d="M9.5 14v3M14.5 14v3"/>',
  truck: '<path d="M2 6h12v10H2z"/><path d="M14 9h4l4 4v3h-8"/><circle cx="6.5" cy="17.5" r="2"/><circle cx="17.5" cy="17.5" r="2"/>',
  shirt: '<path d="M8 3 4 5.5 2 10l3 1.5V21h14v-9.5L22 10l-2-4.5L16 3c-.5 1.7-2 3-4 3s-3.5-1.3-4-3z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  phone: '<path d="M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2"/>',
  pin: '<path d="M12 21s7-6.5 7-12a7 7 0 0 0-14 0c0 5.5 7 12 7 12z"/><circle cx="12" cy="9" r="2.5"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  wallet: '<rect x="3" y="6" width="18" height="14" rx="2.5"/><path d="M3 10h18"/><path d="M16 15h2"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/><path d="M21.5 20a6.5 6.5 0 0 0-4-6"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8" r="1.5"/>',
  list: '<path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  print: '<path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
  logout: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="m10 8-4 4 4 4"/><path d="M6 12h11"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5M12 16.5h.01"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  sparkle: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14"/><path d="M10 11v6M14 11v6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z"/>',
  receipt: '<path d="M6 2h12v20l-3-2-3 2-3-2-3 2z"/><path d="M9 7h6M9 11h6M9 15h4"/>',
};
export const icon = (name) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
export const logoHtml = (href = '/') => `<a class="logo" href="${href}"><span class="logo-mark">888</span><span>888 Laundry Mart<small>Laundry pickup and delivery</small></span></a>`;

const TZ = 'Africa/Nairobi';
/** A server time (ISO, UTC) shown in Nairobi time. */
export function fmtTime(iso, withDate = true) {
  if (!iso) return '';
  const d = new Date(iso);
  const opts = withDate ? { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: TZ }
    : { hour: '2-digit', minute: '2-digit', timeZone: TZ };
  return d.toLocaleString('en-KE', opts);
}
/** A shop-local time like '2026-12-20T10:00' (pickup/delivery), shown as written. */
export function fmtLocal(s) {
  if (!s) return '';
  const [day, time] = s.split('T');
  const d = new Date(day + 'T12:00:00Z');
  return d.toLocaleDateString('en-KE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) + (time ? ', ' + time : '');
}
export const fmtDay = (day) => new Date(day + 'T12:00:00Z').toLocaleDateString('en-KE', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
export const todayNairobi = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);

/** Call the server. Throws an Error with .field and .status when the server says no. */
export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: { 'X-Requested-With': 'fetch', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty reply */ }
  if (!res.ok) {
    const e = new Error(data.error || (data.errors ? 'Please check the form.' : 'Something went wrong.'));
    Object.assign(e, { status: res.status, field: data.field, errors: data.errors });
    throw e;
  }
  return data;
}

/** Show server errors next to the right fields (inputs carry data-field="name"). */
export function showErrors(form, e) {
  $$('.err', form).forEach((x) => x.remove());
  $$('.field-err', form).forEach((x) => x.classList.remove('field-err'));
  const all = e.errors || (e.field ? { [e.field]: e.message } : {});
  let placed = false;
  for (const [field, msg] of Object.entries(all)) {
    const input = $(`[data-field="${field}"]`, form);
    const holder = input?.closest('label, .item, .group');
    if (holder) {
      holder.classList.add('field-err');
      const p = document.createElement('p');
      p.className = 'err';
      p.textContent = msg;
      holder.append(p);
      placed = true;
    }
  }
  if (!placed) {
    const box = $('.form-msg', form);
    if (box) { box.hidden = false; box.textContent = e.message; }
    else toast(e.message);
  }
}
export function clearErrors(form) {
  $$('.err', form).forEach((x) => x.remove());
  $$('.field-err', form).forEach((x) => x.classList.remove('field-err'));
  const box = $('.form-msg', form);
  if (box) box.hidden = true;
}

export function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  t.innerHTML = icon('check');
  t.append(document.createTextNode(msg));
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}

/** Who is logged in, and the top menu that fits them (public pages). */
export async function session() {
  let me = { user: null };
  try { me = await api('/me'); } catch { /* offline */ }
  fillIcons();
  magneticButtons();
  const nav = $('#nav');
  if (nav) {
    const u = me.user;
    const links = !u ? [['/#prices', 'Prices', 'hide-sm'], ['/#how', 'How it works', 'hide-sm'], ['/track', 'Track'], ['/login', 'Log in'], ['/#book', 'Book a pickup', 'cta']]
      : u.role === 'customer' ? [['/account', 'My orders'], ['/#book', 'Book a pickup', 'cta']]
      : [['/staff', 'Staff dashboard', 'cta']];
    nav.innerHTML = links.map(([href, label, cls]) => `<a href="${href}"${cls ? ` class="${cls}"` : ''}>${esc(label)}</a>`).join('') +
      (u ? `<button type="button" id="logout" aria-label="Log out">${icon('logout')}<span>Log out</span></button>` : '');
    const here = location.pathname;
    $$('a', nav).forEach((a) => { if (!a.classList.contains('cta') && !a.classList.contains('x') && a.getAttribute('href') === here) a.setAttribute('aria-current', 'page'); });
    $('#logout')?.addEventListener('click', logout);
  }
  return me;
}
export async function logout() {
  try { await api('/logout', { method: 'POST' }); } finally { location.href = '/login'; }
}

/** How far along an order is, as a bar. */
export function progressHtml(order) {
  if (!order.steps?.length) return '';
  const i = order.steps.findIndex((s) => s.current);
  const pct = Math.round((Math.max(0, i) / (order.steps.length - 1)) * 100);
  return `<div class="progress" role="progressbar" aria-label="Progress" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${Math.max(pct, 4)}%"></i></div>`;
}

/** Elements written as <span data-i="truck"> get that icon. */
export function fillIcons(root = document) {
  $$('[data-i]', root).forEach((el) => { if (!el.querySelector('svg')) el.insertAdjacentHTML('afterbegin', icon(el.dataset.i)); });
}

export const emptyHtml = (text, ic = 'basket') => `<div class="empty">${icon(ic)}<p style="margin:0">${esc(text)}</p></div>`;

/** The progress timeline for an order. */
export function stepsHtml(order) {
  if (order.status === 'cancelled') return '<p class="pill st-cancelled">Cancelled</p>';
  return '<ol class="steps">' + order.steps.map((s) =>
    `<li class="${s.done ? 'done' : s.current ? 'current' : ''}">${esc(s.label)}${s.at ? `<time>${esc(fmtTime(s.at))}</time>` : ''}</li>`).join('') + '</ol>';
}

export function summaryHtml(o) {
  const row = (a, b, cls = '') => `<tr><td${cls}>${a}</td><td style="text-align:right;white-space:nowrap"${cls}>${b}</td></tr>`;
  return `<table><tbody>
    ${o.lines.map((l) => row(esc(lineText(l)), l.amount == null ? '' : ksh(l.amount))).join('')}
    ${o.deliveryFee ? row('Delivery', ksh(o.deliveryFee)) : ''}
    ${o.discount ? row(`Discount${o.offerTitle ? ' (' + esc(o.offerTitle) + ')' : ''}`, '−' + ksh(o.discount)) : ''}
    ${o.lowered ? row('Normal total', ksh(o.lowered.from)) + row('Lowered by', '−' + ksh(o.lowered.by)) : ''}
    ${row(o.lowered ? '<b>Final price</b>' : '<b>Total</b>', `<b>${ksh(o.total)}</b>`)}
    ${row('Paid', ksh(o.paid))}
    ${o.balance ? row('<span class="owe">Balance</span>', `<span class="owe">${ksh(o.balance)}</span>`) : row('<span class="paid">Paid in full</span>', '')}
  </tbody></table>`;
}

export const pill = (o) => `<span class="pill st-${esc(o.status)}">${esc(o.statusLabel)}</span>`;

/** The live estimate box used by booking and order forms. */
export function estimate(form, linesEl, totEl, showPrices = true) {
  let tot = 0;
  const rows = [];
  for (const b of $$('input.qty', form)) {
    const q = Math.max(0, Number(b.value) || 0);
    if (!q) continue;
    const p = Number(b.dataset.price) || 0;
    tot += Math.round(q * p);
    rows.push(`<div class="line"><span>${esc(b.dataset.unit === 'kg' ? qty(q) + ' kg ' + b.dataset.name : qty(q) + ' × ' + b.dataset.name)}</span><span>${showPrices ? ksh(q * p) : ''}</span></div>`);
  }
  linesEl.innerHTML = rows.join('') || '<div class="line"><span style="opacity:.8">No items yet</span></div>';
  totEl.textContent = showPrices ? ksh(tot) : `${rows.length} item${rows.length === 1 ? '' : 's'}`;
}

/** sliders: adds a slider under items charged by the kilo (wire it with kiloSliders). */
export function itemRowsHtml(prices, values = {}, showPrices = true, sliders = false) {
  return prices.map((p) => `<div class="item"><div><b>${esc(p.name)}</b><span class="muted">${[showPrices ? ksh(p.price) + (p.unit === 'kg' ? ' per kg' : '') : p.unit === 'kg' ? 'Weighed in kg' : '', p.note ? esc(p.note) : ''].filter(Boolean).join(' · ')}</span></div>
    <label style="display:flex;align-items:center;gap:8px">${p.unit === 'kg' ? 'kg' : 'How many'}
    <input class="qty" type="number" min="0" step="${p.unit === 'kg' ? '0.1' : '1'}" inputmode="${p.unit === 'kg' ? 'decimal' : 'numeric'}" placeholder="0"
      name="item_${p.id}" data-field="item_${p.id}" data-id="${p.id}" data-price="${p.price}" data-unit="${esc(p.unit)}" data-name="${esc(p.name)}"
      value="${values[p.id] != null ? esc(values[p.id]) : ''}" aria-label="${esc(p.name)}"></label>${sliders && p.unit === 'kg' ? `<div class="slide"><output aria-hidden="true"></output><input type="range" min="0" max="30" step="0.5" value="0" aria-label="${esc(p.name)}, kilos"></div>` : ''}</div>`).join('');
}
export function readItems(form) {
  const items = {};
  for (const b of $$('input.qty', form)) if (b.value !== '') items[b.dataset.id] = b.value;
  return items;
}

// ---------- clothes count ----------
/** Number boxes for each kind of piece. pieces = [{key,label,hint}], counts = {key: n} */
export function pieceInputsHtml(pieces, counts = {}) {
  return `<div class="pieces">${pieces.map((p) => `<label class="piece" data-field="piece_${esc(p.key)}"><span>${esc(p.label)}${p.hint ? `<small>${esc(p.hint)}</small>` : ''}</span>
    <input type="number" min="0" max="999" step="1" inputmode="numeric" placeholder="0" data-piece="${esc(p.key)}" value="${counts[p.key] ? esc(counts[p.key]) : ''}" aria-label="${esc(p.label)}"></label>`).join('')}</div>`;
}
export function readPieceInputs(root) {
  const out = {};
  for (const i of $$('input[data-piece]', root)) if (i.value !== '') out[i.dataset.piece] = i.value;
  return out;
}
export function pieceTotal(root) {
  return $$('input[data-piece]', root).reduce((a, i) => a + (Math.max(0, parseInt(i.value, 10)) || 0), 0);
}
/** The counted pieces as small chips, e.g. "12 Shirts and tops". */
export function piecesChipsHtml(pieces) {
  if (!pieces?.list?.length) return '';
  return `<div class="chips">${pieces.list.map((p) => `<span class="chip">${esc(p.qty)} ${esc(p.label)}</span>`).join('')}</div>`;
}

// ---------- working hours ----------
const addDays = (day, n) => new Date(Date.parse(day + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
/** Open pickup times on a day, every 30 minutes, leaving out times that have passed today. */
export function slotsFor(day, hours, now) {
  const range = hours[new Date(day + 'T12:00:00Z').getUTCDay()];
  if (!range) return [];
  const [open, close] = range;
  const [today, nowTime] = now.split('T');
  if (day < today) return [];
  const out = [];
  for (let m = toMin(open); m <= toMin(close); m += 30) {
    const t = String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    if (day > today || t > nowTime) out.push(t);
  }
  return out;
}
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
/** The first day (today or later) that still has a free pickup time. */
export function firstOpenDay(hours, now) {
  let day = now.slice(0, 10);
  for (let i = 0; i < 8; i++, day = addDays(day, 1)) if (slotsFor(day, hours, now).length) return day;
  return day;
}
export const timeLabel = (t) => {
  const h = Number(t.slice(0, 2)), m = t.slice(3);
  return `${h % 12 || 12}:${m} ${h < 12 ? 'am' : 'pm'}`;
};

/** Adds a Show/Hide button to password boxes on the page. */
export function passwordToggles(root = document) {
  for (const input of $$('input[type=password]', root)) {
    const wrap = document.createElement('div');
    wrap.className = 'pw';
    input.replaceWith(wrap);
    wrap.append(input);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'pw-btn'; b.textContent = 'Show';
    b.setAttribute('aria-label', 'Show password');
    b.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      b.textContent = show ? 'Hide' : 'Show';
      b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });
    wrap.append(b);
  }
}
/** Small memory for the guest's last booking, on this phone only, until the tab is closed. */
export const lastBooking = {
  save: (v) => { try { sessionStorage.setItem('lastBooking', JSON.stringify(v)); } catch { /* private mode */ } },
  get: () => { try { return JSON.parse(sessionStorage.getItem('lastBooking') || 'null'); } catch { return null; } },
};

// ---------- M-Pesa messages ----------
/** Reads a pasted M-Pesa SMS: the code (e.g. ULJ9T6KXUO) and, for money received, the amount. */
export function readMpesaSms(text) {
  const t = String(text || '');
  const up = t.toUpperCase();
  let code = '';
  for (const m of up.matchAll(/\b([A-Z][A-Z0-9]{9})\b/g)) {
    if (/\d/.test(m[1]) && /[A-Z].*[A-Z]/.test(m[1])) { code = m[1]; break; }
  }
  const got = /received\s+(?:Ksh|KES)\s?([\d,]+(?:\.\d{1,2})?)/i.exec(t);
  return { code, amount: got ? Math.round(Number(got[1].replace(/,/g, ''))) : null, sender: (/from\s+([A-Za-z][A-Za-z ]+?)\s+(?:0\d|on\s)/i.exec(t) || [])[1]?.replace(/\s+/g, ' ') || '' };
}
/** Makes an M-Pesa code box accept a pasted SMS: keeps just the code and fills the amount box. */
export function mpesaBox(codeInput, amountInput) {
  const tidy = () => {
    const v = codeInput.value;
    if (v.length <= 12) { codeInput.value = v.toUpperCase().replace(/\s+/g, ''); return; }
    const { code, amount, sender } = readMpesaSms(v);
    if (!code) return;
    codeInput.value = code;
    if (amount && amountInput) amountInput.value = amount;
    toast(`From the message: code ${code}${amount ? ', KSh ' + amount.toLocaleString('en-KE') : ''}${sender ? ' from ' + sender : ''}. Check it matches.`);
  };
  codeInput.addEventListener('input', tidy);
  codeInput.setAttribute('placeholder', 'e.g. ULJ9T6KXUO, or paste the M-Pesa message');
  codeInput.setAttribute('autocomplete', 'off');
  codeInput.setAttribute('spellcheck', 'false');
}
/** Cash has no code, so the M-Pesa code box shows only for M-Pesa. */
export function cashHidesCode(method, codeInput) {
  const fit = () => { const cash = method.value === 'cash'; codeInput.closest('label').hidden = cash; if (cash) codeInput.value = ''; };
  method.addEventListener('change', fit);
  fit();
}
