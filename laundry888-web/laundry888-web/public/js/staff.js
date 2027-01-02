// Staff and owner pages. One page, with views chosen by the part after # in the address.
import {
  $, $$, api, esc, ksh, session, stepsHtml, progressHtml, summaryHtml, pill, lineText, fmtTime, fmtLocal, fmtDay,
  showErrors, clearErrors, toast, estimate, itemRowsHtml, readItems, icon, logoHtml, logout, emptyHtml,
  pieceInputsHtml, readPieceInputs, pieceTotal, piecesChipsHtml, slotsFor, firstOpenDay, timeLabel, mpesaBox, cashHidesCode,
} from './common.js';
import { bankOf, BANK_SINCE } from './bank-senders.js';
import { receiptHtml } from './receipt.js';
import { glide, holdToConfirm, openMenu, skeleton, withProgress } from './motion.js';

const nowLocal = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 16); // shop time (Nairobi)

/** A date box plus a list of open times. Only times in working hours and after now can be picked.
 *  An order's existing time stays selectable so old orders can still be saved unchanged.
 *  after = another picker whose time must come first (delivery after pickup). A time already chosen stays
 *  on the list if the pickup is moved past it, so saving shows the problem instead of dropping the delivery. */
const timePickerHtml = (key, label, current) => `
  <label class="deliv">${label} date<input type="date" data-tp="${key}-date" value="${esc(current ? current.slice(0, 10) : '')}"></label>
  <label class="deliv" data-field="${key}">${label} time<select data-tp="${key}-time"></select></label>`;
function wireTimePicker(f, key, current, hours, after) {
  const date = $(`[data-tp="${key}-date"]`, f), time = $(`[data-tp="${key}-time"]`, f);
  const fill = () => {
    const now = nowLocal();
    const open = firstOpenDay(hours, now), first = after?.date.value || '';
    date.min = first > open ? first : open;
    const keep = time.value || (current && date.value === current.slice(0, 10) ? current.slice(11, 16) : '');
    const slots = date.value ? slotsFor(date.value, hours, now)
      .filter((t) => t === keep || !first || `${date.value}T${t}` > `${first}T${after.time.value}`) : [];
    if (keep && current && date.value === current.slice(0, 10) && keep === current.slice(11, 16) && !slots.includes(keep)) slots.unshift(keep);
    time.innerHTML = !date.value ? '<option value="">Choose a date first</option>'
      : slots.length ? '<option value="">No time set</option>' + slots.map((t) => `<option value="${t}"${t === keep ? ' selected' : ''}>${timeLabel(t)}</option>`).join('')
      : `<option value="">${date.value < first ? 'Choose a day after the pickup' : 'No open times on this day'}</option>`;
  };
  date.addEventListener('change', () => { time.value = ''; fill(); });
  time.addEventListener('focus', fill);
  for (const el of after ? [after.date, after.time] : []) el.addEventListener('change', fill);
  fill();
  setInterval(fill, 60_000); // times that pass while the page is open drop off the list
  return { date, time, value: () => (date.value && time.value ? `${date.value}T${time.value}` : '') };
}

const codeChip = (c) => (c?.code ? ` <span class="code-chip" title="Customer code (staff only)">${esc(c.code)}</span>` : '');
let pieceKinds = null; // the kinds of pieces to count, loaded once
const loadPieceKinds = async () => (pieceKinds ??= (await api('/staff/pieces')).pieces);

const me = await session();
if (!me.user || me.user.role === 'customer') location.replace('/login?next=/staff');
const owner = me.user?.role === 'owner';
// Everyone sees each order's bill so they can collect payment. Shop totals and owner pages stay with the owner.
const bills = true;
const view = $('#view');

// ---------- menus: side menu on computers, tab bar on phones ----------
const MENU = [
  ['orders', 'Orders', 'list'], ['pickups', 'Pickups', 'truck'],
  ...(owner ? [['money', 'Money', 'wallet'], ['codes', 'Check codes', 'shield'], ['expenses', 'Expenses', 'receipt'], ['customers', 'Customers', 'users'], ['prices', 'Prices', 'tag'], ['offers', 'Offers', 'sparkle'], ['team', 'Staff', 'settings'], ['texts', 'Order texts', 'phone'], ['deleted', 'Deleted orders', 'trash']] : []),
];
let closeMore = () => {}; // closes the phone menu if it is open
if (me.user && me.user.role !== 'customer') {
  $('#side').innerHTML = `${logoHtml('/staff')}
    <a class="new" href="#new">${icon('plus')} New order</a>
    <span class="group-label">Shop</span>
    ${MENU.slice(0, 2).map(([k, l, i]) => `<a href="#${k}" data-k="${k}">${icon(i)} ${l}</a>`).join('')}
    ${owner ? `<span class="group-label">Owner</span>${MENU.slice(2).map(([k, l, i]) => `<a href="#${k}" data-k="${k}">${icon(i)} ${l}</a>`).join('')}` : ''}
    <span class="group-label">Website</span><a href="/" target="_blank" rel="noopener">${icon('arrow')} Customer site</a>
    <div class="me"><b>${esc(me.user.name)}</b><span class="muted">${owner ? 'Owner' : 'Employee'}</span>
      <button type="button" class="js-logout" style="margin-top:8px;padding-left:0">${icon('logout')} Log out</button></div>`;
  const tabs = [['orders', 'Orders', 'list'], ['new', 'New', 'plus'], ['pickups', 'Pickups', 'truck']];
  $('#tabbar').innerHTML = tabs.map(([k, l, i]) => `<a href="#${k}" data-k="${k}">${icon(i)}${l}</a>`).join('') +
    `<a href="#" id="more" role="button" aria-expanded="false">${icon('menu')}More</a>`;
  $$('.js-logout').forEach((b) => b.addEventListener('click', logout));
  $('#more').addEventListener('click', (e) => {
    e.preventDefault();
    if (e.currentTarget.getAttribute('aria-expanded') === 'true') return closeMore();
    const m = document.createElement('div');
    m.className = 'more-menu';
    m.innerHTML = MENU.slice(2).map(([k, l, i]) => `<a href="#${k}">${icon(i)} ${l}</a>`).join('') +
      `<a href="/" target="_blank" rel="noopener">${icon('arrow')} Customer site</a><button type="button" class="js-logout">${icon('logout')} Log out (${esc(me.user.name)})</button>`;
    closeMore = openMenu(e.currentTarget, m);
    $('.js-logout', m).addEventListener('click', logout);
    m.addEventListener('click', (ev) => { if (ev.target.closest('a')) closeMore(); });
  });
}
const head = (title, sub = '', actions = '', crumb = '') => `${crumb}<div class="page-head"><div><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div>${actions ? `<div class="row-btns">${actions}</div>` : ''}</div>`;

const routes = {
  orders: ordersView, order: orderView, new: () => orderFormView(null), edit: orderFormView,
  pickups: pickupsView, money: ownerOnly(moneyView), expenses: ownerOnly(expensesView), customers: ownerOnly(customersView),
  prices: ownerOnly(pricesView), offers: ownerOnly(offersView), team: ownerOnly(teamView), texts: ownerOnly(textsView), codes: ownerOnly(() => codesView()), deleted: ownerOnly(deletedView),
};
function ownerOnly(fn) {
  return (...a) => (owner ? fn(...a) : (view.innerHTML = '<p class="msg">Only the owner can open this page.</p>'));
}

const SKELETONS = { orders: 'list', order: 'split', new: 'split', edit: 'split', expenses: 'split' };
async function route() {
  const [name, arg] = decodeURIComponent(location.hash.slice(1) || 'orders').split('/');
  const fn = routes[name] || ordersView;
  const active = name === 'order' || name === 'edit' ? 'orders' : name;
  $$('#side a[data-k], #tabbar a[data-k]').forEach((a) => { if (a.dataset.k === active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  glide($('#side'), 'side');
  closeMore();
  const ready = skeleton(view, SKELETONS[name] || (routes[name] ? 'table' : 'list'));
  try { await fn(arg); ready(); } catch (e) {
    if (e.status === 401) return location.replace('/login?next=/staff');
    view.innerHTML = `<p class="msg">${esc(e.message)}</p>`;
  }
  scrollTo({ top: 0 });
}

// ---------------- orders list ----------------
let listState = { filter: 'active', q: '' };
async function ordersView() {
  const { orders, counts } = await api(`/staff/orders?filter=${listState.filter}&q=${encodeURIComponent(listState.q)}`);
  const tabs = owner ? [['active', 'Active'], ['pending', 'New bookings'], ['drying', 'Drying and folding'], ['ready', 'Ready'], ['unpaid', 'Unpaid'], ['done', 'Finished']]
    : [['active', 'In progress'], ['pending', 'New bookings'], ['drying', 'Drying and folding'], ['ready', 'Ready'], ['unpaid', 'Unpaid']];
  const drying = listState.filter === 'drying';
  const hour = Number(new Date().toLocaleString('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Africa/Nairobi' }));
  const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const n = { active: counts.active, pending: counts.pending, drying: counts.drying, ready: counts.ready };
  view.innerHTML = `${head('Orders', `${hello}, ${esc(me.user.name.split(' ')[0])}.`, `<a class="btn pri" data-magnetic href="#new">${icon('plus')} New order</a>`)}
    <div class="kpis orders-kpis">
      <a class="kpi" href="#orders" data-f="active"><span class="ic">${icon('basket')}</span><div><b>${counts.active}</b><span>Active orders</span></div></a>
      <a class="kpi warn" href="#orders" data-f="pending"><span class="ic">${icon('alert')}</span><div><b>${counts.pending}</b><span>New bookings</span></div></a>
      <a class="kpi" href="#orders" data-f="drying"><span class="ic">${icon('shirt')}</span><div><b>${counts.drying}</b><span>Drying and folding</span></div></a>
      <a class="kpi ok" href="#orders" data-f="ready"><span class="ic">${icon('check')}</span><div><b>${counts.ready}</b><span>Ready</span></div></a>
    </div>
    <div class="tabs"><div class="seg" id="otabs">
      ${tabs.map(([k, l]) => `<a href="#orders" data-f="${k}" data-k="${k}" aria-current="${k === listState.filter}">${l}${n[k] != null ? ` <span class="n">${n[k]}</span>` : ''}</a>`).join('')}</div>
      <form id="search" class="grow-search${listState.q ? ' has-text' : ''}"><div class="search">${icon('search')}<input type="search" name="q" value="${esc(listState.q)}" placeholder="Name, code, phone or order number" aria-label="Search orders"></div><button class="btn sm">Search</button></form>
    </div>
    ${drying && orders.length ? '<p class="small muted" style="margin:0 0 12px">First spotted is at the top.</p>' : ''}
    ${orders.length ? `<div class="cards${drying ? ' line-list' : ''}">${orders.map(drying ? dryingCard : orderCard).join('')}</div>` : emptyHtml(listState.q ? 'No orders match your search.' : 'No orders here.', 'list')}`;
  $$('[data-f]', view).forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); listState.filter = a.dataset.f; pickTab($('#otabs'), 'orders', a.dataset.f); ordersView(); }));
  $$('[data-line]', view).forEach((b) => b.addEventListener('change', async () => {
    b.disabled = true;
    try { await api(`/staff/orders/${encodeURIComponent(b.dataset.line)}/first-line`, { method: 'PUT', body: { firstLine: b.checked } }); }
    catch (e) { b.checked = !b.checked; toast(e.message); } finally { b.disabled = false; }
  }));
  glide($('#otabs'), 'orders');
  $('#search').addEventListener('submit', (e) => { e.preventDefault(); listState.q = e.target.q.value.trim(); ordersView(); });
  $('#search').q.addEventListener('input', (e) => {
    e.target.form.classList.toggle('has-text', !!e.target.value);
    if (!e.target.value && listState.q) { listState.q = ''; ordersView(); } // cleared: show everything again
  });
}
/** Moves the tab highlight at once, before the server answers. */
function pickTab(box, key, k) {
  $$('a', box).forEach((a) => a.setAttribute('aria-current', a.dataset.k === k));
  glide(box, key);
}
const orderCard = (o) => `<a class="card ocard" href="#order/${encodeURIComponent(o.number)}">
  <div class="head"><div><span class="meta">${esc(o.number)} · ${o.service === 'delivery' ? 'Pickup and delivery' : 'Drop-off'}${o.source === 'online' ? ' · booked online' : ''}</span>
    <div class="who">${esc(o.customer.name)}${codeChip(o.customer)}</div><span class="meta">${esc(o.customer.phone)}${o.location ? ' · ' + esc(o.location) : ''}</span></div>${pill(o)}</div>
  <span class="small">${esc(o.lines.map(lineText).join(', '))}${!o.lines.length ? ` <span class="pill st-pending">Weigh and price</span>` : ''}</span>
  <span class="meta" style="display:flex;gap:6px;align-items:center">${icon('shirt')} ${o.pieces ? `${o.pieces.total} piece${o.pieces.total === 1 ? '' : 's'} counted` : '<span style="color:var(--warn)">Not counted yet</span>'}</span>
  ${o.pickupAt && ['pending', 'confirmed'].includes(o.status) ? `<span class="meta" style="display:flex;gap:6px;align-items:center">${icon('calendar')} Pickup ${esc(fmtLocal(o.pickupAt))}</span>` : ''}
  ${o.callCustomer ? `<span class="owe small" style="display:flex;gap:6px;align-items:center">${icon('phone')} Call the customer: it's ready</span>` : ''}
  <div class="foot">${bills ? `<span>Total <b>${ksh(o.total)}</b>${o.lowered ? ` <span class="small muted">lowered by ${ksh(o.lowered.by)}</span>` : ''}</span>${o.balance ? `<span class="owe">Owes ${ksh(o.balance)}</span>` : '<span class="paid">Paid</span>'}`
    : `<span class="meta">Received ${esc(fmtTime(o.createdAt))}</span><span class="meta">${esc(o.nextLabel ? 'Next: ' + o.nextLabel : '')}</span>`}</div></a>`;

/** In Drying and folding: the normal card, with a tick box under it for where on the line the clothes were aired. */
const dryingCard = (o) => `<div class="line-item">${orderCard(o)}
  <div class="line-foot"><label class="check"><input type="checkbox" data-line="${esc(o.number)}"${o.firstLine ? ' checked' : ''}> Aired on the first line</label>
  <span class="small muted">${o.spottedAt ? `Spotted ${esc(fmtTime(o.spottedAt))}` : 'Spotting was skipped'}</span></div></div>`;

// ---------------- one order ----------------
async function orderView(number) {
  const [{ order: o, statuses }, kinds, pub] = await Promise.all([api('/staff/orders/' + encodeURIComponent(number)), loadPieceKinds(), api('/public')]);
  const unpriced = !o.lines.length;
  view.innerHTML = `${head(esc(o.customer.name), `Order ${esc(o.number)} · ${o.service === 'delivery' ? 'Pickup and delivery' : 'Drop-off'}`,
      `${pill(o)}${bills ? `<button class="btn sm" type="button" id="print">${icon('print')} Receipt</button>` : ''}<a class="btn sm" href="#edit/${encodeURIComponent(o.number)}">Edit</a>`,
      `<a class="crumb" href="#orders">${icon('back')} All orders</a>`)}
    <div class="card" style="display:flex;flex-wrap:wrap;gap:10px 28px;margin-bottom:22px;font-size:15px">
      <span style="display:inline-flex;gap:8px;align-items:center">${icon('phone')} ${esc(o.customer.phone)}</span>
      ${o.location ? `<span style="display:inline-flex;gap:8px;align-items:center">${icon('pin')} ${esc(o.location)}</span>` : ''}
      ${o.pickupAt ? `<span style="display:inline-flex;gap:8px;align-items:center">${icon('calendar')} Pickup ${esc(fmtLocal(o.pickupAt))}</span>` : ''}
      ${o.deliverAt ? `<span style="display:inline-flex;gap:8px;align-items:center">${icon('truck')} Delivery ${esc(fmtLocal(o.deliverAt))}</span>` : ''}
      ${o.firstLine && ['drying', 'ready'].includes(o.status) ? `<span style="display:inline-flex;gap:8px;align-items:center">${icon('shirt')} Aired on the first line</span>` : ''}
      <span style="display:inline-flex;gap:8px;align-items:center">${icon('user')} ${o.customer.hasAccount ? '<span class="paid">Sees updates in their account</span>' : 'No account yet'}</span>
      <form id="codef" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0" novalidate>
        <span style="display:inline-flex;gap:8px;align-items:center">${icon('tag')} Code:</span>
        <span id="code-show">${o.customer.code ? `<span class="code-chip">${esc(o.customer.code)}</span>` : '<span class="muted">none</span>'}</span>
        <button type="button" class="btn sm" id="code-edit">${o.customer.code ? 'Change' : 'Add code'}</button>
        <label data-field="code" id="code-box" hidden style="margin:0"><input name="code" value="${esc(o.customer.code || '')}" maxlength="30" placeholder="e.g. MAMA-JOY" aria-label="Customer code" style="margin:0;min-height:38px;width:170px"></label>
        <button class="btn sm pri" id="code-save" hidden>Save</button>
      </form>
      ${o.callCustomer ? `<p class="msg" style="margin:6px 0 0;width:100%;background:var(--warn-soft)"><b>Call the customer.</b> The WhatsApp message saying the laundry is ready didn't reach them. Call ${esc(o.customer.phone)}. <button class="btn sm" type="button" id="called" style="margin-left:6px">I've called them</button></p>` : ''}
      ${!o.pieces && !o.closed ? `<p class="msg" style="margin:6px 0 0;width:100%;background:var(--warn-soft)"><b>Not counted yet.</b> Count the clothes in <b>Clothes count</b> before spotting and washing. The order can't move past "In queue" until the count is saved.</p>` : ''}
      ${unpriced ? `<p class="msg" style="margin:6px 0 0;width:100%;background:var(--warn-soft)"><b>Not priced yet.</b> ${o.weighLater ? 'The customer asked us to weigh it. ' : ''}After pickup, weigh it and enter the kilos and items in <b>Weigh and price</b>. It can't go to washing until then.${o.offerTitle && bills ? ` Their promo "${esc(o.offerTitle)}" is applied automatically.` : ''}</p>` : ''}
      ${o.notes ? `<p class="msg" style="margin:6px 0 0;width:100%">Note: ${esc(o.notes)}</p>` : ''}
    </div>
    <div class="two">
      <section class="card">
        <h2>Update status</h2>${progressHtml(o)}<div style="height:10px"></div>
        <div class="row-btns">
          ${o.next ? `<button class="btn pri" data-act="next">Mark as ${esc(o.nextLabel.toLowerCase())}</button>` : ''}
          ${o.previous ? '<button class="btn" data-act="back">Undo last step</button>' : ''}
        </div>
        <form id="set" class="row-btns" style="margin-top:10px;align-items:end">
          <label style="flex:1 1 200px">Jump to any step<select name="status">${statuses.map((s) =>
            `<option value="${s.key}"${s.key === o.status ? ' selected' : ''}>${esc(s.label)}</option>`).join('')}</select></label>
          <button class="btn">Set</button>
        </form>
        <h3 style="margin-top:22px">Progress</h3>${stepsHtml(o)}
        <h3>History</h3>
        <table class="small"><tbody>${o.history.map((h) => `<tr><td>${esc(fmtTime(h.at))}</td><td>${esc(h.label)}</td><td class="muted">${esc(h.by || '—')}</td></tr>`).join('')}</tbody></table>
      </section>
      <aside>
        ${unpriced ? `<form id="weigh" class="card" novalidate style="margin-bottom:14px;border-color:var(--warn)">
          <h3 style="margin-bottom:4px">Weigh and price</h3>
          <p class="small muted" style="margin:0 0 12px">Enter the kilos and items. ${bills ? 'The price is worked out from your price list.' : 'The price is worked out automatically.'}</p>
          <p class="msg form-msg" hidden></p>
          <div class="group" data-field="items">${itemRowsHtml(pub.prices, {}, bills)}</div>
          <div class="count-total"><span id="wtotal">${bills ? 'KSh 0' : ''}</span><button class="btn pri">Save weights</button></div>
        </form>` : ''}
        <form id="count" class="card" novalidate style="margin-bottom:14px">
          <div style="display:flex;justify-content:space-between;gap:10px;align-items:start;flex-wrap:wrap">
            <h3 style="margin:0">Clothes count</h3>
            <span class="small muted">${o.pieces ? `Counted by ${esc(o.pieces.by || '—')}, ${esc(fmtTime(o.pieces.at))}` : '<span style="color:var(--warn);font-weight:600">Not counted yet</span>'}</span>
          </div>
          <p class="small muted" style="margin:6px 0 12px">Count each piece when the laundry arrives. The customer sees this count.</p>
          <p class="msg form-msg" hidden></p>
          ${pieceInputsHtml(kinds, o.pieces?.counts)}
          <div class="count-total"><span>Total <b id="ptotal">0</b> pieces</span><button class="btn pri">Save count</button></div>
        </form>
        ${bills ? `<div class="card"><h3>Bill</h3>${unpriced ? '<p class="muted" style="margin:0">Not priced yet. Weigh it first.</p>' : summaryHtml(o) + (owner && o.status !== 'cancelled' ? finalPriceHtml(o) : '')}</div>` : `<div class="card"><h3>Items</h3><table><tbody>${o.lines.map((l) => `<tr><td>${esc(lineText(l))}</td></tr>`).join('')}</tbody></table></div>`}
        ${bills && o.balance && !unpriced ? `<form id="pay" class="card" style="margin-top:14px" novalidate>
          <h3>Record a payment</h3><p class="msg form-msg" hidden></p>
          <div class="fields">
            <label>Amount (KSh)<input name="amount" data-field="amount" type="number" min="1" inputmode="numeric" value="${o.balance}"></label>
            <label>Method<select name="method"><option value="mpesa">M-Pesa</option><option value="cash">Cash</option></select></label>
            <label class="full">M-Pesa code<input name="code" data-field="code" autocapitalize="characters"></label>
          </div><p><button class="btn pri">Save payment</button></p></form>` : ''}
        ${bills && o.payments.length ? `<div class="card" style="margin-top:14px"><h3>Payments</h3><table class="small"><tbody>${o.payments.map((p) =>
          `<tr><td>${esc(fmtTime(p.at))}<br><span class="muted">${p.method === 'mpesa' ? 'M-Pesa' : 'Cash'} ${esc(p.code)}</span></td><td class="num">${p.fake ? `<s>${ksh(p.amount)}</s><br><span class="small owe">Fake, not counted</span>` : `<b>${ksh(p.amount)}</b>`}${p.returned ? `<br><span class="small muted">${ksh(p.returned)} given back</span>` : ''}<br><span class="small muted">Confirmed by ${esc(p.by || '—')}</span></td></tr>`).join('')}</tbody></table></div>` : ''}
        ${owner ? `<div class="card" style="margin-top:14px"><h3>Delete this order</h3>
          <p class="small muted" style="margin:0 0 12px">It leaves every list, and the customer no longer sees it. A copy is kept under Deleted orders.${o.paid ? ` <b>The ${ksh(o.paid)} paid on it also leaves the Money totals.</b>` : ''}</p>
          <button class="btn sm danger" type="button" id="del-order">Hold to delete order</button></div>` : ''}
      </aside>
    </div>`;
  const status = async (body) => {
    try {
      const r = await api(`/staff/orders/${encodeURIComponent(o.number)}/status`, { method: 'POST', body });
      if (!r.order) { toast(`Order ${o.number} is finished.`); location.hash = 'orders'; return; }
      if (r.told) toast(r.told);
      orderView(number);
    }
    catch (e) { toast(e.message); }
  };
  $$('[data-act]', view).forEach((b) => b.addEventListener('click', () => { b.disabled = true; status({ action: b.dataset.act }); }));
  $('#set').addEventListener('submit', (e) => { e.preventDefault(); status({ action: 'set', status: e.target.status.value }); });
  const wf = $('#weigh');
  if (wf) {
    const sum = () => { if (bills) $('#wtotal').textContent = 'Total ' + ksh($$('input.qty', wf).reduce((a, i) => a + Math.round((Number(i.value) || 0) * Number(i.dataset.price)), 0)); };
    wf.addEventListener('input', sum);
    wf.addEventListener('submit', async (e) => {
      e.preventDefault(); clearErrors(wf);
      try {
        const r = await withProgress($('.btn.pri', wf), () => api(`/staff/orders/${encodeURIComponent(o.number)}/items`, { method: 'PUT', body: { items: readItems(wf) } }));
        toast(bills ? `Priced: ${ksh(r.order.total)}` : 'Weights saved. The order is priced.'); orderView(number);
      } catch (err) { showErrors(wf, err); }
    });
  }
  const cf = $('#codef');
  $('#called')?.addEventListener('click', async () => {
    try { await api(`/staff/orders/${encodeURIComponent(o.number)}/called`, { method: 'POST' }); $('#called').closest('.msg').remove(); } catch (e) { toast(e.message); }
  });
  $('#code-edit').addEventListener('click', () => { $('#code-box').hidden = false; $('#code-save').hidden = false; $('#code-edit').hidden = true; cf.code.focus(); });
  cf.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(cf);
    try {
      await api(`/staff/customers/${o.customer.id}/code`, { method: 'PUT', body: { code: cf.code.value } });
      toast(cf.code.value.trim() ? 'Customer code saved.' : 'Customer code removed.'); orderView(number);
    } catch (err) { showErrors(cf, err); }
  });
  const count = $('#count');
  const showTotal = () => { $('#ptotal').textContent = pieceTotal(count); };
  count.addEventListener('input', showTotal); showTotal();
  count.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(count);
    try {
      await withProgress($('.btn.pri', count), () => api(`/staff/orders/${encodeURIComponent(o.number)}/pieces`, { method: 'PUT', body: { pieces: readPieceInputs(count) } }));
      toast(`Count saved: ${pieceTotal(count)} pieces.`); orderView(number);
    } catch (err) { showErrors(count, err); }
  });
  wireFinalPrice(o, () => orderView(number));
  const del = $('#del-order');
  if (del) holdToConfirm(del, async () => {
    try { await api('/owner/orders/' + encodeURIComponent(o.number), { method: 'DELETE' }); toast(`Order ${o.number} deleted.`); location.hash = 'orders'; }
    catch (e) { toast(e.message); }
  }, 'Keep holding to delete');
  $('#print')?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true; // a double tap must not open two print windows
    try {
      const r = await api(`/staff/orders/${encodeURIComponent(o.number)}/receipt`, { method: 'POST' });
      $('#receipt').innerHTML = receiptHtml(r.order, r.receipt, pub.business);
      window.print();
    } catch (err) { toast(err.message); } finally { b.disabled = false; }
  });
  const pay = $('#pay');
  if (pay) { mpesaBox(pay.code, pay.amount); cashHidesCode(pay.method, pay.code); }
  pay?.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(pay);
    try {
      await withProgress($('.btn.pri', pay), () => api(`/staff/orders/${encodeURIComponent(o.number)}/payments`, { method: 'POST', body: { amount: pay.amount.value, method: pay.method.value, code: pay.code.value } }));
      toast(`Payment of ${ksh(pay.amount.value)} recorded.`); orderView(number);
    } catch (err) { showErrors(pay, err); }
  });
}

/** Owner: agree a lower final price with a customer who bargains. Employees and customers only see the new total. */
function finalPriceHtml(o) {
  const l = o.lowered;
  return `${l ? `<p class="small muted" style="margin:12px 0 0">Set by ${esc(l.who || '—')}, ${esc(fmtTime(l.at))}. Only you see the normal total and the amount lowered.</p>` : ''}
    <div class="row-btns" id="fp-btns" style="margin-top:12px"><button class="btn sm" type="button" id="fp-open">${l ? 'Change final price' : 'Lower final price'}</button>${l ? '<button class="btn sm" type="button" id="fp-clear">Back to normal total</button>' : ''}</div>
    <form id="fp" hidden novalidate style="margin-top:14px"><p class="msg form-msg" hidden></p>
      <label>Final price (KSh)<input name="price" data-field="finalPrice" type="number" min="1" max="${l ? l.from : o.total}" inputmode="numeric" value="${o.total}"></label>
      <p class="small muted" id="fp-note" style="margin:8px 0 12px" aria-live="polite"></p>
      <div class="row-btns"><button class="btn pri">Save final price</button><button class="btn" type="button" id="fp-cancel">Cancel</button></div></form>`;
}
function wireFinalPrice(o, reload) {
  const f = $('#fp');
  if (!f) return;
  const url = `/owner/orders/${encodeURIComponent(o.number)}/final-price`;
  const normal = o.lowered ? o.lowered.from : o.total;
  const received = o.payments.reduce((a, p) => a + (p.fake ? 0 : p.amount + (p.returned || 0)), 0);
  const note = () => {
    const v = Math.round(Number(f.price.value) || 0);
    $('#fp-note').innerHTML = v > 0 && v < normal
      ? `Normal total ${ksh(normal)}, lowered by <b>${ksh(normal - v)}</b>.${received > v ? ` The customer already paid ${ksh(received)}, so <b>${ksh(received - v)}</b> will count as given back and leave the Money totals.` : ''}`
      : `Normal total ${ksh(normal)}.`;
  };
  const show = (open) => { f.hidden = !open; $('#fp-btns').hidden = open; };
  $('#fp-open').addEventListener('click', () => { show(true); note(); f.price.focus(); f.price.select(); });
  $('#fp-cancel').addEventListener('click', () => { clearErrors(f); f.reset(); show(false); });
  f.addEventListener('input', note);
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(f);
    try {
      const r = await withProgress($('.btn.pri', f), () => api(url, { method: 'PUT', body: { price: f.price.value } }));
      toast(`Final price: ${ksh(r.order.total)}.`); reload();
    } catch (err) { showErrors(f, err); }
  });
  $('#fp-clear')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try { await api(url, { method: 'DELETE' }); toast(`Back to the normal total: ${ksh(normal)}.`); } catch (err) { toast(err.message); }
    reload();
  });
}

// ---------------- new / edit order ----------------
async function orderFormView(number) {
  const [pub, kinds] = await Promise.all([api('/public'), loadPieceKinds()]);
  let o = null;
  if (number) o = (await api('/staff/orders/' + encodeURIComponent(number))).order;
  const values = {};
  let prices = pub.prices;
  if (o) {
    for (const l of o.lines) {
      if (l.priceId == null) continue;
      values[l.priceId] = l.qty;
      if (!prices.some((p) => p.id === l.priceId)) prices = [...prices, { id: l.priceId, name: l.name, price: l.price, unit: l.unit, note: 'no longer on the price list' }];
    }
  }
  const svc = o?.service || 'delivery';
  const locked = !owner && !!o?.billLocked; // once priced, only the owner changes the bill
  view.innerHTML = `
    ${head(o ? 'Edit order ' + esc(o.number) : 'New order', o ? esc(o.customer.name) : 'For walk-ins and phone bookings.', '',
      o ? `<a class="crumb" href="#order/${encodeURIComponent(o.number)}">${icon('back')} Back to order</a>` : '')}
    <form id="of" class="two" novalidate>
      <div>
        <p class="msg form-msg" hidden></p>
        ${!o ? `<div class="card" style="margin-bottom:18px">
          <h3>Customer</h3>
          <div class="finder" id="finder" data-field="customer">
            <label>Find a returning customer<div class="search">${icon('search')}<input id="find" type="search" autocomplete="off" placeholder="Code name, name or phone" aria-label="Find a customer"></div></label>
            <div class="results" id="results" hidden></div>
          </div>
          <div class="picked" id="picked" hidden></div>
          <p class="small muted" style="margin:10px 0 0" id="find-help">${owner ? 'Not on the list? Type their name and phone below to add them.' : "Not on the list? Ask the owner to add them, or the customer can book on the website."}</p>
        </div>` : ''}
        <div class="fields">
          <label id="name-box"${!o && !owner ? ' hidden' : ''}>Customer name<input name="name" data-field="name" value="${esc(o?.customer.name || '')}"></label>
          <label id="phone-box"${!o && !owner ? ' hidden' : ''}>Phone<input name="phone" data-field="phone" type="tel" inputmode="tel" value="${esc(o?.customer.phone || '')}" ${o ? 'readonly' : ''}></label>
          <div class="full radios"><label>Service</label><ul>
            <li><label><input type="radio" name="service" value="delivery"${svc === 'delivery' ? ' checked' : ''}> Pickup and delivery</label></li>
            <li><label><input type="radio" name="service" value="drop"${svc === 'drop' ? ' checked' : ''}> Drop-off at shop</label></li></ul></div>
          <label class="full deliv">Pickup location<input name="location" data-field="location" value="${esc(o?.location || '')}"></label>
          ${timePickerHtml('pickupAt', 'Pickup', o?.pickupAt)}
          ${timePickerHtml('deliverAt', 'Delivery', o?.deliverAt)}
          <p class="small muted full deliv" style="margin:0">Working hours: ${esc(pub.business.hoursText)}. Only open times after now can be chosen.</p>
        </div>
        <h3 style="margin-top:22px">Items</h3>
        ${locked ? '<p class="small muted">This order is already priced. Ask the owner if the bill needs to change.</p>' : ''}
        <div class="group" data-field="items">${itemRowsHtml(prices, values, bills && !locked)}</div>
        <div class="fields">
          ${owner ? `<label class="deliv">Delivery fee (KSh)<input name="deliveryFee" data-field="deliveryFee" type="number" min="0" value="${o?.deliveryFee ?? 0}"></label>
          <label>Discount (KSh)<input name="discount" data-field="discount" type="number" min="0" value="${o?.discount ?? 0}"></label>` : ''}
          <label class="full">Notes<textarea name="notes" rows="2">${esc(o?.notes || '')}</textarea></label>
          ${!o && pub.whatsapp ? '<label class="checkrow full"><input type="checkbox" name="wantsWhatsapp"> Customer agreed to a WhatsApp message when the laundry is ready</label>' : ''}
        </div>
        ${!o ? `<h3 style="margin-top:22px">Clothes count <span class="small muted" style="font-weight:500">(optional, you can count later)</span></h3>
        <div id="pcount">${pieceInputsHtml(kinds)}</div>` : ''}
        ${!o && bills ? `<h3 style="margin-top:22px">Payment now (optional)</h3>
        <div class="fields">
          <label>Amount paid now (KSh)<input name="payAmount" data-field="payAmount" type="number" min="0" inputmode="numeric"></label>
          <label>Method<select name="payMethod"><option value="mpesa">M-Pesa</option><option value="cash">Cash</option></select></label>
          <label class="full">M-Pesa code<input name="payCode" data-field="payCode" autocapitalize="characters"></label>
        </div>` : ''}
      </div>
      <aside class="sum">
        <div id="lines"></div>
        <div class="line tot"><span>Items</span><span id="tot">KSh 0</span></div>
        ${owner ? '<p class="small" style="opacity:.85">Delivery fee and discount are added when you save.</p>' : ''}
        ${o?.lowered ? `<p class="small" style="opacity:.85">You lowered this order to ${ksh(o.total)}. If you change the items, delivery fee or discount, set the final price again.</p>` : ''}
        <button class="btn white round" style="width:100%;margin-top:12px">${o ? 'Save changes' : 'Save order'}</button>
        ${o ? `<a class="btn round" style="width:100%;margin-top:8px" href="#order/${encodeURIComponent(o.number)}">Cancel</a>` : ''}
      </aside>
    </form>`;
  const f = $('#of');
  if (locked) $$('input.qty', f).forEach((i) => { i.readOnly = true; });
  let picked = null;
  if (!o) {
    const find = $('#find'), results = $('#results'), pick = $('#picked');
    let timer = null, seq = 0;
    const choose = (c) => {
      picked = c; results.hidden = true; find.value = '';
      $('#finder').hidden = true; $('#find-help').hidden = true;
      $('#name-box').hidden = true; $('#phone-box').hidden = true;
      pick.hidden = false;
      pick.innerHTML = `<div><b style="font-size:17px">${esc(c.name)}</b>${codeChip(c)}<br><span class="small muted">${esc(c.phone)}${c.location ? ' · ' + esc(c.location) : ''}</span></div>
        <button type="button" class="btn sm" id="unpick">Change</button>`;
      if (!f.location.value && c.location) f.location.value = c.location;
      $('#unpick').addEventListener('click', () => {
        picked = null; pick.hidden = true; $('#finder').hidden = false; $('#find-help').hidden = false;
        $('#name-box').hidden = !owner; $('#phone-box').hidden = !owner; find.focus();
      });
    };
    find.addEventListener('input', () => {
      clearTimeout(timer);
      const q = find.value.trim();
      if (q.length < 2) { results.hidden = true; return; }
      timer = setTimeout(async () => {
        const my = ++seq;
        const { customers } = await api('/staff/customers/search?q=' + encodeURIComponent(q));
        if (my !== seq) return; // a newer search is on its way
        results.hidden = false;
        results.innerHTML = customers.length ? customers.map((c, i) => `<button type="button" data-i="${i}"><b>${esc(c.name)}</b>${codeChip(c)}<br>
          <span class="small muted">${esc(c.phone)}${c.location ? ' · ' + esc(c.location) : ''}</span></button>`).join('')
          : `<div class="none">No customer matches "${esc(q)}".</div>`;
        $$('button[data-i]', results).forEach((b) => b.addEventListener('click', () => choose(customers[Number(b.dataset.i)])));
      }, 250);
    });
    find.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('button[data-i]', results)?.click(); } });
  }
  if (f.payCode) { mpesaBox(f.payCode, f.payAmount); cashHidesCode(f.payMethod, f.payCode); }
  const showDeliv = () => $$('.deliv', f).forEach((el) => { el.hidden = f.service.value !== 'delivery'; });
  const upd = () => estimate(f, $('#lines'), $('#tot'), bills && !locked);
  f.addEventListener('input', upd); f.addEventListener('change', showDeliv); upd(); showDeliv();
  const pickup = wireTimePicker(f, 'pickupAt', o?.pickupAt, pub.business.hours);
  const delivery = wireTimePicker(f, 'deliverAt', o?.deliverAt, pub.business.hours, pickup);
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(f);
    if (!o && !picked && !owner) { showErrors(f, Object.assign(new Error('Find and choose the customer first.'), { field: 'customer' })); return; }
    // A day before the pickup has no times to choose, so stop here or the delivery would be saved as not set.
    if (f.service.value === 'delivery' && delivery.date.value && delivery.date.value < pickup.date.value) {
      showErrors(f, Object.assign(new Error('Delivery must be after pickup.'), { field: 'deliverAt' })); return;
    }
    const body = {
      ...(picked ? { customerId: picked.id } : { name: f.name.value, phone: f.phone.value }),
      service: f.service.value, location: f.location.value,
      pickupAt: pickup.value(), deliverAt: delivery.value(), notes: f.notes.value, items: readItems(f),
      ...(owner ? { deliveryFee: f.deliveryFee.value, discount: f.discount.value } : {}),
      ...(o ? {} : { payAmount: f.payAmount.value, payMethod: f.payMethod.value, payCode: f.payCode.value }),
      ...(f.wantsWhatsapp?.checked ? { wantsWhatsapp: true } : {}),
      ...(o ? {} : { pieces: readPieceInputs($('#pcount')) }),
    };
    try {
      const r = await withProgress($('.sum button', f), () => api(o ? '/staff/orders/' + encodeURIComponent(o.number) : '/staff/orders', { method: o ? 'PUT' : 'POST', body }));
      toast(r.finalRemoved ? 'Saved. The bill changed, so the final price was removed. Set it again if it still applies.' : o ? 'Changes saved.' : `Order ${r.number} saved.`);
      location.hash = 'order/' + encodeURIComponent(r.number);
    } catch (err) { showErrors(f, err); }
  });
}

// ---------------- pickups ----------------
let pickupsAll = false;
async function pickupsView() {
  const d = await api('/staff/pickups' + (pickupsAll ? '?all=1' : ''));
  const late = (t) => t && t < d.now ? ' <span class="owe">late</span>' : '';
  const table = (rows, field, last) => rows.length ? `<table class="stack"><thead><tr><th>When</th><th>Customer</th><th>Location</th><th>${last}</th></tr></thead><tbody>${rows.map((o) => `
    <tr><td>${o[field] ? esc(fmtLocal(o[field])) + late(o[field]) : 'No time set'}</td>
    <td><a href="#order/${encodeURIComponent(o.number)}"><b>${esc(o.customer.name)}</b></a><br><span class="small muted">${esc(o.number)} · ${esc(o.customer.phone)}</span></td>
    <td>${esc(o.location || '—')}</td>
    <td>${field === 'pickupAt' || !bills ? pill(o) : o.balance ? `<span class="owe">${ksh(o.balance)}</span>` : '<span class="paid">Paid</span>'}</td></tr>`).join('')}</tbody></table>`
    : emptyHtml('Nothing here.', 'truck');
  view.innerHTML = `${head('Pickups and deliveries', 'Where the team needs to go.')}
    <div class="tabs"><div class="seg" id="ptabs"><a href="#pickups" data-all="0" data-k="0" aria-current="${!pickupsAll}">Today and late</a><a href="#pickups" data-all="1" data-k="1" aria-current="${pickupsAll}">All upcoming</a></div></div>
    <div class="two" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr))">
      <section><h2>To pick up (${d.collect.length})</h2>${table(d.collect, 'pickupAt', 'Status')}</section>
      <section style="margin-top:0"><h2>To deliver (${d.deliver.length})</h2>${table(d.deliver, 'deliverAt', bills ? 'To collect' : 'Status')}</section></div>`;
  $$('[data-all]', view).forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); pickupsAll = a.dataset.all === '1'; pickTab($('#ptabs'), 'pickups', a.dataset.all); pickupsView(); }));
  glide($('#ptabs'), 'pickups');
}

// ---------------- owner: money ----------------
let moneyShow = 'today';
const codeCheck = (c) => (!c || c.status === 'waiting' ? '' : '<br>' + (c.status === 'found' ? '<span class="small paid">Found</span>' : c.answer ? '<span class="small paid">Legit, confirmed by you</span>'
  : `<a class="small owe" href="#codes">${esc(c.flag)}</a>`));
async function moneyView() {
  const d = await api('/owner/money?show=' + moneyShow);
  const top = Math.max(1, ...d.days.map((x) => x.total));
  view.innerHTML = `${head('Money', 'Payments recorded in the shop and on deliveries.')}
    <div class="big"><div><b>${ksh(d.today)}</b><span>Today</span></div><div><b>${ksh(d.month)}</b><span>This month</span></div>
      <div><b>${ksh(d.monthMpesa)}</b><span>M-Pesa this month</span></div><div><b>${ksh(d.monthCash)}</b><span>Cash this month</span></div></div>
    <div class="kpis" style="grid-template-columns:repeat(3,minmax(0,1fr))">
      <a class="kpi bad" href="#expenses"><span class="ic">${icon('receipt')}</span><div><b>${ksh(d.monthExpenses)}</b><span>Expenses this month</span></div></a>
      <a class="kpi ${d.profit >= 0 ? 'ok' : 'bad'}" href="#expenses"><span class="ic">${icon('wallet')}</span><div><b>${ksh(d.profit)}</b><span>Profit this month</span></div></a>
      <a class="kpi warn" href="#money"><span class="ic">${icon('alert')}</span><div><b>${ksh(d.owingTotal)}</b><span>Still owed</span></div></a>
    </div>
    ${d.codesToConfirm ? `<p class="notice">${icon('alert')}<span><a href="#codes"><b>${d.codesToConfirm} M-Pesa code${d.codesToConfirm === 1 ? '' : 's'} to confirm</b></a>, because of what your M-PESA and I&M messages say.</span></p>` : ''}
    <div class="two" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr))">
      <section><h2>Last 14 days</h2><div class="bars">${d.days.map((x) =>
        `<div class="bar"><span>${esc(fmtDay(x.day))}</span><i style="width:${(x.total / top) * 100}%"></i><em>${ksh(x.total)}</em></div>`).join('')}</div></section>
      <section style="margin-top:0"><h2>Still owed (${ksh(d.owingTotal)})</h2>${d.owing.length ? `<table class="stack"><thead><tr><th>Order</th><th>Customer</th><th>Status</th><th>Owes</th></tr></thead><tbody>${d.owing.map((o) =>
        `<tr><td><a href="#order/${encodeURIComponent(o.number)}">${esc(o.number)}</a></td><td>${esc(o.customer)}</td><td>${esc(o.status)}</td><td class="owe">${ksh(o.balance)}</td></tr>`).join('')}</tbody></table>` : '<p class="msg">Everyone has paid.</p>'}</section></div>
    <section><h2>Payments</h2>
      <div class="tabs"><div class="seg" id="mtabs"><a href="#money" data-s="today" data-k="today" aria-current="${moneyShow === 'today'}">Today</a><a href="#money" data-s="month" data-k="month" aria-current="${moneyShow === 'month'}">This month</a></div></div>
      ${d.payments.length ? `<div class="scroll"><table><thead><tr><th>Time</th><th>Order</th><th>Customer</th><th>Method</th><th>M-Pesa code</th><th class="num">Amount</th><th>Confirmed by</th></tr></thead><tbody>${d.payments.map((p) =>
        `<tr><td>${esc(fmtTime(p.at))}</td><td><a href="#order/${encodeURIComponent(p.number)}">${esc(p.number)}</a></td><td>${esc(p.customer)}</td><td>${p.method === 'mpesa' ? 'M-Pesa' : 'Cash'}</td><td>${esc(p.code || '—')}${codeCheck(p.check)}</td><td class="num"><b>${ksh(p.amount)}</b>${p.returned ? `<br><span class="small muted">${ksh(p.returned)} given back</span>` : ''}</td><td>${esc(p.by || '—')}</td></tr>`).join('')}</tbody></table></div>` : emptyHtml('No payments recorded yet.', 'wallet')}
      ${d.byPerson.length ? `<h3 style="margin-top:18px">Confirmed by each person (${moneyShow === 'today' ? 'today' : 'this month'})</h3><div class="scroll"><table><thead><tr><th>Person</th><th class="num">Payments</th><th class="num">M-Pesa</th><th class="num">Cash</th><th class="num">Total</th></tr></thead><tbody>${d.byPerson.map((b) =>
        `<tr><td><b>${esc(b.name)}</b></td><td class="num">${b.n}</td><td class="num">${ksh(b.mpesa)}</td><td class="num">${ksh(b.cash)}</td><td class="num"><b>${ksh(b.total)}</b></td></tr>`).join('')}</tbody></table></div>` : ''}
    </section>`;
  $$('[data-s]', view).forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); moneyShow = a.dataset.s; pickTab($('#mtabs'), 'money', moneyShow); moneyView(); }));
  glide($('#mtabs'), 'money');
}

// ---------------- owner: M-PESA and I&M messages, and checking codes against them ----------------
const BANKS = { mpesa: 'M-PESA', im: 'I&M Bank' };
const KINDS = { in: ['Received', 'st-ready'], reversal: ['Sent back', 'st-cancelled'] };
const bankMessageHtml = (m, extra = '') => `<div class="bank-msg"><div><b>${esc(BANKS[m.bank])}</b> <span class="pill ${KINDS[m.kind][1]}">${KINDS[m.kind][0]}</span>
  <span class="small muted">${esc(fmtTime(m.at))}${m.via === 'paste' ? ' · pasted by you' : ''}</span>${extra}</div><p>${esc(m.body)}</p></div>`;
const FLAG_HELP = {
  missing: 'None of your money-in messages has this code. It may be fake, typed wrongly, or the money went to another account.',
  reversed: 'The money for this code was sent back.',
  more: 'The customer overpaid, or the amount was recorded wrongly.',
  less: 'The customer paid less than was recorded, or you agreed a lower price that is not on the order yet.',
  over: 'The customer overpaid, or you agreed a higher price that is not on the order yet.',
  twice: 'One payment is recorded twice.',
  back: 'It still counts as unpaid. Confirm it to count it again.',
};
let codesQ = '';
async function codesView(key = '') {
  const d = await api('/owner/codes?q=' + encodeURIComponent(codesQ));
  const todo = d.payments.filter((p) => p.toConfirm), faked = d.payments.filter((p) => p.answer?.result === 'fake'), answered = d.payments.filter((p) => p.answer?.result === 'real');
  const site = location.origin + '/api/phone-messages', template = `{"key":"${key}","from":"%from%","text":"%text%","sentStamp":%sentStamp%}`;
  const pay = (p) => `<p style="margin:0"><b class="code">${esc(p.code)}</b> · <b>${ksh(p.amount)}</b> · <a href="#order/${encodeURIComponent(p.number)}">${esc(p.number)}</a> ${esc(p.customer)}<br>
    <span class="small muted">Recorded ${esc(fmtTime(p.at))} by ${esc(p.by || '—')}${p.bill == null ? '' : ` · Bill ${ksh(p.bill)}${p.owes ? `, still owes ${ksh(p.owes)}` : ''}`}</span></p>`;
  const codeDoubt = (p) => p.fake || ['missing', 'reversed', 'twice'].includes(p.status);
  const answeredHtml = (p) => `<div class="card flagged">${pay(p)}
    <p style="margin:10px 0 0"><span class="pill ${p.fake ? 'st-cancelled' : 'st-ready'}">${p.fake ? 'Fake' : 'Legit'}</span> ${esc(p.flag || '')}${p.answer.note ? ' · ' + esc(p.answer.note) : ''}</p>
    <p class="row-btns" style="margin:10px 0 0">${p.fake ? `<button class="btn sm pri" type="button" data-legit="${p.id}" data-note="${esc(p.answer.note)}">It is legit after all</button>` : `<button class="btn sm" type="button" data-undo="${p.id}">Undo</button>`}</p></div>`;
  view.innerHTML = `${head('Check codes', 'Codes recorded on orders, checked against your own M-PESA and I&M money-in messages from 1 January 2027. Only you can open this page.')}
    <form id="look" class="card" novalidate style="margin-bottom:18px"><p class="msg form-msg" hidden></p>
      <label>Check a code<input name="code" data-field="code" autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="Type a code, or paste the message the customer showed you"></label>
      <button class="btn pri" style="margin-top:12px">${icon('shield')} Check</button><div id="look-out" role="status"></div></form>
    <div class="kpis" style="grid-template-columns:repeat(3,minmax(0,1fr))">
      <div class="kpi ${d.toConfirm ? 'bad' : ''}"><span class="ic">${icon('alert')}</span><div><b>${d.toConfirm}</b><span>To confirm</span></div></div>
      <div class="kpi ok"><span class="ic">${icon('check')}</span><div><b>${d.legit}</b><span>Legit payments</span></div></div>
      <div class="kpi"><span class="ic">${icon('phone')}</span><div><b>${d.total}</b><span>Messages</span></div></div></div>
    <section><h2>To confirm (${todo.length})</h2>
      ${!d.total ? '<p class="msg">No messages are in yet, so nothing is checked. Add them below.</p>' : todo.length ? todo.map((p) => `<form class="card flagged" data-id="${p.id}" novalidate>
        <p class="msg form-msg" hidden></p>${pay(p)}<p style="margin:10px 0"><span class="pill st-cancelled">${esc(p.flag)}</span> ${FLAG_HELP[p.status]}</p>
        ${p.messages.map((m) => bankMessageHtml(m)).join('')}
        <label>Note (optional)<input name="note" maxlength="200" placeholder="For example: paid to my other number"></label>
        <p class="row-btns" style="margin:12px 0 0"><button class="btn sm pri" value="real">${codeDoubt(p) ? 'It is legit' : 'I checked it'}</button>${codeDoubt(p) ? '<button class="btn sm danger" value="fake">It is fake</button>' : ''}</p>${codeDoubt(p) ? '<p class="small muted" style="margin:10px 0 0">Fake takes it off your totals and shows the order as unpaid, until you change it here.</p>' : ''}</form>`).join('') : '<p class="msg">Nothing to confirm.</p>'}
      ${faked.length ? `<h3 style="margin-top:22px">Marked fake, not counted (${faked.length})</h3>${faked.map(answeredHtml).join('')}` : ''}
      ${answered.length ? `<details style="margin-top:12px"><summary>Confirmed by you (${answered.length})</summary>${answered.map(answeredHtml).join('')}</details>` : ''}</section>
    <section><h2>Cash payments</h2><p class="small muted">Cash has no code, so it is never flagged.${d.cash.length === 50 ? ' The newest 50 are shown.' : ''}</p>
      ${d.cash.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Time</th><th>Order</th><th>Customer</th><th class="num">Amount</th><th>Received by</th></tr></thead><tbody>${d.cash.map((p) =>
        `<tr><td>${esc(fmtTime(p.at))}</td><td><a href="#order/${encodeURIComponent(p.number)}">${esc(p.number)}</a></td><td>${esc(p.customer)}</td><td class="num"><b>${ksh(p.amount)}</b></td><td>${esc(p.by || '—')}</td></tr>`).join('')}</tbody></table></div>` : emptyHtml('No cash payments yet.', 'wallet')}</section>
    <section><h2>Add messages</h2>
      <div class="two" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr))">
      <div class="card"><h3>From your phone, by itself (Android)</h3>
        <p class="small muted">${d.phone.on ? `Connected. ${d.phone.last ? `Last message came ${esc(fmtTime(d.phone.last))}.` : 'No message has come yet.'}` : 'Not connected.'}${d.phone.ignored ? ` Left out a message from "${esc(d.phone.ignored)}".` : ''}</p>
        ${key ? `<div class="notice" style="display:block"><b>Copy these two into the app now.</b> The second holds your key and is shown only once.
          <p class="small" style="margin:10px 0 4px">Address (URL)</p><code class="key">${esc(site)}</code> <button class="btn sm" type="button" data-copy="${esc(site)}">Copy</button>
          <p class="small" style="margin:10px 0 4px">Message format (JSON)</p><code class="key">${esc(template)}</code> <button class="btn sm" type="button" data-copy="${esc(template)}">Copy</button></div>` : ''}
        <details${key ? ' open' : ''}><summary>How to connect a Samsung phone</summary><ol class="small">
          <li>Open this page on the phone that gets your M-PESA and I&amp;M messages.</li>
          <li>In Settings, Security and privacy, switch <b>Auto Blocker</b> off while you install.</li>
          <li>Install <a href="https://f-droid.org/en/packages/tech.bogomolov.incomingsmsgateway" target="_blank" rel="noopener">SMS to URL Forwarder</a> (press Download APK) and allow it to receive SMS. If the phone refuses, open Settings, Apps, the app, the three dots, <b>Allow restricted settings</b>, and try again. Then switch Auto Blocker back on.</li>
          <li>Press <b>${d.phone.on ? 'Make a new key' : 'Make a key'}</b> below.</li>
          <li>In the app add a rule: sender <b>MPESA</b>, then paste the address and the message format.</li>
          <li>Add a second rule the same way for I&amp;M, with the sender name exactly as your phone shows it.</li>
          <li>In Settings, Battery, Background usage limits, add the app to <b>Never sleeping apps</b>.</li></ol></details>
        <p class="row-btns"><button class="btn sm pri" type="button" id="newkey">${d.phone.on ? 'Make a new key' : 'Make a key'}</button>${d.phone.on ? '<button class="btn sm danger" type="button" id="nokey">Hold to disconnect</button>' : ''}</p>
        <form id="im" novalidate><p class="msg form-msg" hidden></p><label>Name on I&amp;M messages, if it isn't "I&amp;M Bank"<input name="imName" data-field="imName" value="${esc(d.imName)}"></label><button class="btn sm" style="margin-top:10px">Save name</button></form></div>
      <div class="card"><h3>Paste messages</h3><form id="paste" novalidate><p class="msg form-msg" hidden></p>
          <label>From<select name="bank"><option value="mpesa">M-PESA</option><option value="im">I&amp;M Bank</option></select></label>
          <label>Date received (used only when the message has no date, like I&amp;M)<input type="date" name="day" data-field="day" min="2027-01-01" max="${nowLocal().slice(0, 10)}" value="${nowLocal().slice(0, 10)}"></label>
          <label>Messages<textarea name="text" data-field="text" rows="5" placeholder="Copy them from your own M-PESA or I&amp;M chat, never from a customer's message"></textarea></label>
          <button class="btn sm pri" style="margin-top:10px">Add</button></form>
        <h3 style="margin-top:24px">Older messages from a backup file</h3>
        <p class="small muted">On Android, the app SMS Backup &amp; Restore makes an .xml file. Choose it here: only M-PESA and I&amp;M messages from 2027 leave this device.</p>
        <input type="file" id="xml" accept=".xml,text/xml" aria-label="Backup file"></div></div></section>
    <section><h2>Messages (${d.total})</h2>
      <form id="mq" class="row-btns" style="margin-bottom:12px"><input type="search" name="q" value="${esc(codesQ)}" placeholder="Code, name or amount" aria-label="Search messages" style="flex:1 1 220px;width:auto;margin:0"><button class="btn sm">Search</button></form>
      ${d.messages.length ? `<div class="card">${d.messages.map((m) => bankMessageHtml(m, ` <button class="btn sm danger" type="button" data-delmsg="${m.id}">Hold to remove</button>`)).join('')}</div>${d.messages.length === 100 ? '<p class="small muted">The newest 100 are shown. Search to find older ones.</p>' : ''}` : emptyHtml(codesQ ? 'No message matches.' : 'No messages yet.', 'phone')}</section>`;

  const look = $('#look');
  look.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(look); $('#look-out').innerHTML = '';
    try {
      const r = await api('/owner/codes/look-up', { method: 'POST', body: { code: look.code.value } });
      $('#look-out').innerHTML = `<p style="margin:16px 0 10px"><b class="code">${esc(r.code)}</b> ${r.status === 'waiting' ? 'No messages are in yet, so this can\'t be checked.'
        : r.flag ? `<span class="pill st-cancelled">${esc(r.flag)}</span> ${FLAG_HELP[r.status]}` : '<span class="pill st-ready">Found</span> This code is in your messages.'}</p>
        ${r.messages.map((m) => bankMessageHtml(m)).join('')}
        <p class="small muted">${r.orders.length ? r.orders.map((o) => `Recorded on <a href="#order/${encodeURIComponent(o.number)}">${esc(o.number)}</a> ${esc(o.customer)}, ${ksh(o.amount)}${o.fake ? '. You marked it fake, so it isn\'t counted' : ''}.`).join(' ') : 'Not recorded on any order.'}</p>`;
    } catch (err) { showErrors(look, err); }
  });
  $$('form.flagged', view).forEach((f) => f.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(f);
    try { await api(`/owner/codes/${f.dataset.id}/answer`, { method: 'PUT', body: { result: e.submitter?.value || 'real', note: f.note.value } }); toast('Saved.'); codesView(); }
    catch (err) { showErrors(f, err); }
  }));
  $$('[data-legit]', view).forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/owner/codes/${b.dataset.legit}/answer`, { method: 'PUT', body: { result: 'real', note: b.dataset.note } }); toast('Counted as paid again.'); codesView(); } catch (err) { toast(err.message); }
  }));
  $$('[data-undo]', view).forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/owner/codes/${b.dataset.undo}/answer`, { method: 'DELETE' }); codesView(); } catch (err) { toast(err.message); }
  }));
  $$('[data-delmsg]', view).forEach((b) => holdToConfirm(b, async () => {
    try { await api('/owner/bank-messages/' + b.dataset.delmsg, { method: 'DELETE' }); toast('Message removed.'); codesView(); } catch (err) { toast(err.message); }
  }));
  $$('[data-copy]', view).forEach((b) => b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); toast('Copied.'); } catch { toast('Press and hold the text to copy it.'); }
  }));
  $('#newkey').addEventListener('click', async () => {
    try { codesView((await api('/owner/bank-phone', { method: 'POST' })).key); } catch (err) { toast(err.message); }
  });
  if ($('#nokey')) holdToConfirm($('#nokey'), async () => {
    try { await api('/owner/bank-phone', { method: 'DELETE' }); toast('Phone disconnected.'); codesView(); } catch (err) { toast(err.message); }
  });
  const im = $('#im');
  im.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(im);
    try { await api('/owner/bank-phone/im-name', { method: 'PUT', body: { imName: im.imName.value } }); toast('Name saved.'); codesView(); } catch (err) { showErrors(im, err); }
  });
  const added = (n) => `${n.saved} added${n.known ? `, ${n.known} already here` : ''}${n.old ? `, ${n.old} from before 2027 left out` : ''}${n.notin ? `, ${n.notin} that aren't money in left out` : ''}.`;
  const paste = $('#paste');
  paste.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(paste);
    try { toast(added(await api('/owner/bank-messages/paste', { method: 'POST', body: { bank: paste.bank.value, day: paste.day.value, text: paste.text.value } }))); codesView(); } catch (err) { showErrors(paste, err); }
  });
  $('#xml').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.disabled = true;
    try {
      const list = await readSmsBackup(file, d.imName);
      const n = { saved: 0, known: 0, old: 0, notin: 0 };
      for (let i = 0; i < list.length; i += 50) {
        const r = await api('/owner/bank-messages/file', { method: 'POST', body: { messages: list.slice(i, i + 50) } });
        for (const k in n) n[k] += r[k];
      }
      toast(list.length ? added(n) : 'That file has no M-PESA or I&M messages from 2027.');
      codesView();
    } catch (err) { toast(err.message); e.target.disabled = false; }
  });
  $('#mq').addEventListener('submit', (e) => { e.preventDefault(); codesQ = e.target.q.value.trim(); codesView(); });
}

/** Reads an "SMS Backup & Restore" file piece by piece (they can be very big) and keeps only received M-PESA and I&M messages from 2027. */
async function readSmsBackup(file, imName) {
  const out = [], since = Date.parse(BANK_SINCE);
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  for (let buf = ''; ;) {
    const { value, done } = await reader.read();
    if (done) return out;
    buf += value;
    let end = 0;
    for (const m of buf.matchAll(/<sms\s(?:[^"'>]|"[^"]*"|'[^']*')*>/g)) {
      end = m.index + m[0].length;
      const el = new DOMParser().parseFromString(m[0], 'text/html').body.firstElementChild;
      const get = (k) => el?.getAttribute(k) ?? '';
      if (get('type') === '1' && Number(get('date')) >= since && bankOf(get('address'), imName)) out.push({ from: get('address'), text: get('body').slice(0, 1000), sentStamp: get('date') });
    }
    const open = buf.indexOf('<sms ', end);
    buf = open >= 0 ? buf.slice(open) : buf.slice(Math.max(end, buf.length - 5));
  }
}

// ---------------- owner: customers ----------------
let custState = { offers: false, q: '' };
async function customersView() {
  const d = await api(`/owner/customers?offers=${custState.offers ? 1 : 0}&q=${encodeURIComponent(custState.q)}`);
  const accountPhones = new Set(d.customers.filter((c) => c.hasAccount).map((c) => c.phone));
  view.innerHTML = `${head('Customers', `${d.customers.length} shown · ${d.withAccounts} with an account · ${d.optedIn} want offers.`, `<a class="btn pri" href="#customers" id="add-btn">${icon('plus')} Add customer</a>`)}
    <form id="cust" class="card" hidden novalidate style="margin-bottom:20px">
      <h3 id="cust-title">Add a customer</h3><p class="msg form-msg" hidden></p>
      <div class="fields">
        <label>Name<input name="name" data-field="name"></label>
        <label>Phone number<input name="phone" data-field="phone" type="tel" inputmode="tel" placeholder="07..."></label>
        <label>Code name (staff only)<input name="code" data-field="code" maxlength="30" placeholder="e.g. MAMA-JOY"></label>
        <label>Building or location<input name="location" placeholder="Estate, building, house number"></label>
        <label class="checkrow full"><input type="checkbox" name="wantsOffers"> Wants to hear about offers</label>
        <label class="checkrow full"><input type="checkbox" name="wantsWhatsapp"> Agreed to WhatsApp messages about their orders</label>
      </div>
      <p class="row-btns" style="margin:8px 0 0"><button class="btn pri">Save customer</button><button class="btn" type="button" id="cust-cancel">Cancel</button></p>
    </form>
    <form id="cf" class="tabs" style="align-items:end">
      <label class="checkrow"><input type="checkbox" name="offers"${custState.offers ? ' checked' : ''}> Only customers who want offers</label>
      <div class="search" style="flex:1 1 220px">${icon('search')}<input type="search" name="q" value="${esc(custState.q)}" placeholder="Name, code or phone" aria-label="Search customers"></div>
      <button class="btn">Show</button></form>
    ${d.customers.length ? `<div class="card flush"><div class="scroll"><table class="stack"><thead><tr><th>Name</th><th>Code</th><th>Phone</th><th>Building or location</th><th>Orders</th><th>Account</th><th>Offers</th><th></th></tr></thead><tbody>${d.customers.map((c) =>
      `<tr><td><b>${esc(c.name)}</b></td><td>${c.code ? `<span class="code-chip">${esc(c.code)}</span>` : '—'}</td><td>${esc(c.phone)}</td><td>${esc(c.location || '—')}</td><td>${c.orders}</td><td>${c.hasAccount ? 'Yes' : '—'}</td><td>${c.wantsOffers ? 'Yes' : 'No'}</td>
       <td><div class="row-btns"><button class="btn sm" data-edit="${c.id}">Edit</button>${c.hasAccount ? `<button class="btn sm" data-reset="${c.id}" title="For a customer who forgot their password">Hold to reset password</button>` : ''}${!c.hasAccount && accountPhones.has(c.phone) ? `<button class="btn sm" data-link="${c.id}" title="Moves this walk-in's orders into the account with the same phone">Hold to move orders to account</button>` : ''}</div></td></tr>`).join('')}</tbody></table></div></div>` : emptyHtml('No customers match.', 'users')}
    <p class="small muted" style="margin-top:12px">Customers with an account log in with their phone number, so their phone can't be changed here. "Hold to move orders to account" appears when a walk-in has the same phone as an account: check in person first.</p>`;
  const cf = $('#cust');
  const open = (c) => {
    cf.hidden = false; cf.dataset.id = c?.id ?? '';
    $('#cust-title').textContent = c ? `Edit ${c.name}` : 'Add a customer';
    cf.name.value = c?.name ?? ''; cf.phone.value = c?.phone ?? ''; cf.code.value = c?.code ?? ''; cf.location.value = c?.location ?? ''; cf.wantsOffers.checked = !!c?.wantsOffers; cf.wantsWhatsapp.checked = !!c?.wantsWhatsapp;
    cf.phone.readOnly = !!c?.hasAccount;
    clearErrors(cf); cf.name.focus();
  };
  $('#add-btn').addEventListener('click', (e) => { e.preventDefault(); open(null); });
  $('#cust-cancel').addEventListener('click', () => { cf.hidden = true; });
  $$('[data-edit]', view).forEach((b) => b.addEventListener('click', () => open(d.customers.find((c) => String(c.id) === b.dataset.edit))));
  cf.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(cf);
    const body = { name: cf.name.value, phone: cf.phone.value, code: cf.code.value, location: cf.location.value, wantsOffers: cf.wantsOffers.checked, wantsWhatsapp: cf.wantsWhatsapp.checked };
    try {
      await api('/owner/customers' + (cf.dataset.id ? '/' + cf.dataset.id : ''), { method: cf.dataset.id ? 'PUT' : 'POST', body });
      toast(cf.dataset.id ? 'Customer updated.' : 'Customer added.'); customersView();
    } catch (err) { showErrors(cf, err); }
  });
  $('#cf').addEventListener('submit', (e) => { e.preventDefault(); custState = { offers: e.target.offers.checked, q: e.target.q.value.trim() }; customersView(); });
  $$('[data-reset]', view).forEach((b) => holdToConfirm(b, async () => {
    try {
      const { password } = await api(`/owner/customers/${b.dataset.reset}/password`, { method: 'POST' });
      const cell = b.closest('td');
      cell.innerHTML = `<div class="notice" style="margin:0"><span>New password: <b style="font-size:16px;letter-spacing:.02em">${esc(password)}</b><br><span class="small muted">Tell the customer on the phone. They can keep it or call again to change it. It won't be shown again.</span></span></div>`;
    } catch (e) { toast(e.message); }
  }, 'Keep holding to reset'));
  $$('[data-link]', view).forEach((b) => holdToConfirm(b, async () => {
    try { await api(`/owner/customers/${b.dataset.link}/link`, { method: 'POST' }); toast('Orders moved to the account.'); customersView(); }
    catch (e) { toast(e.message); }
  }, 'Keep holding to move'));
}

// ---------------- owner: expenses ----------------
let expMonth = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 7);
async function expensesView() {
  const d = await api('/owner/expenses?month=' + expMonth);
  const monthName = new Date(d.month + '-15T12:00:00Z').toLocaleDateString('en-KE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const top = Math.max(1, ...d.byCategory.map((c) => c.total));
  const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
  const shift = (n) => { const [y, m] = expMonth.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + n, 15)); return t.toISOString().slice(0, 7); };
  view.innerHTML = `${head('Expenses', 'What the shop spends, and what is left after costs.',
      `<button class="btn sm" id="prev" aria-label="Previous month">${icon('back')}</button><b style="min-width:150px;text-align:center">${esc(monthName)}</b><button class="btn sm" id="next" aria-label="Next month" style="transform:scaleX(-1)">${icon('back')}</button>`)}
    <div class="kpis" style="grid-template-columns:repeat(3,minmax(0,1fr))">
      <div class="kpi ok"><span class="ic">${icon('wallet')}</span><div><b>${ksh(d.takings)}</b><span>Money in</span></div></div>
      <div class="kpi bad"><span class="ic">${icon('receipt')}</span><div><b>${ksh(d.total)}</b><span>Expenses</span></div></div>
      <div class="kpi ${d.profit >= 0 ? 'ok' : 'bad'}"><span class="ic">${icon(d.profit >= 0 ? 'check' : 'alert')}</span><div><b>${ksh(d.profit)}</b><span>${d.profit >= 0 ? 'Profit' : 'Loss'}</span></div></div>
    </div>
    <div class="two">
      <section style="margin:0">
        <h2>Spending</h2>
        ${d.expenses.length ? `<div class="card flush"><div class="scroll"><table class="stack"><thead><tr><th>Date</th><th>Category</th><th>Details</th><th>Paid by</th><th class="num">Amount</th><th></th></tr></thead><tbody>${d.expenses.map((x) =>
          `<tr><td class="nowrap">${esc(fmtDay(x.day))}</td><td><b>${esc(x.category)}</b></td><td>${esc(x.description || '—')}</td><td>${x.method === 'mpesa' ? 'M-Pesa' : x.method === 'bank' ? 'Bank' : 'Cash'}</td>
           <td class="num"><b>${ksh(x.amount)}</b></td><td><button class="btn sm danger" data-del="${x.id}">Hold to delete</button></td></tr>`).join('')}</tbody></table></div></div>`
          : emptyHtml(`No expenses recorded for ${monthName}.`, 'receipt')}
        ${d.byCategory.length ? `<h3 style="margin-top:24px">By category</h3><div class="card"><div class="bars">${d.byCategory.map((c) =>
          `<div class="bar" style="grid-template-columns:150px minmax(0,1fr) 100px"><span>${esc(c.category)}</span><i style="width:${(c.total / top) * 100}%"></i><em>${ksh(c.total)}</em></div>`).join('')}</div></div>` : ''}
      </section>
      <form id="ef" class="card" novalidate>
        <h3>Add an expense</h3><p class="msg form-msg" hidden></p>
        <div class="fields">
          <label>Date<input name="day" data-field="day" type="date" value="${today}" max="${today}"></label>
          <label>Amount (KSh)<input name="amount" data-field="amount" type="number" min="1" inputmode="numeric"></label>
          <label class="full">Category<select name="category" data-field="category">${d.categories.map((c) => `<option>${esc(c)}</option>`).join('')}</select></label>
          <label class="full">Details<input name="description" placeholder="e.g. 20 L detergent, December rent"></label>
          <label class="full">Paid by<select name="method"><option value="cash">Cash</option><option value="mpesa">M-Pesa</option><option value="bank">Bank</option></select></label>
        </div>
        <p style="margin:16px 0 0"><button class="btn pri block">Save expense</button></p>
      </form>
    </div>`;
  $('#prev').addEventListener('click', () => { expMonth = shift(-1); expensesView(); });
  $('#next').addEventListener('click', () => { expMonth = shift(1); expensesView(); });
  const ef = $('#ef');
  ef.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(ef);
    try {
      await api('/owner/expenses', { method: 'POST', body: { day: ef.day.value, amount: ef.amount.value, category: ef.category.value, description: ef.description.value, method: ef.method.value } });
      toast('Expense saved.'); expMonth = ef.day.value.slice(0, 7) || expMonth; expensesView();
    } catch (err) { showErrors(ef, err); }
  });
  $$('[data-del]', view).forEach((b) => holdToConfirm(b, async () => {
    try { await api('/owner/expenses/' + b.dataset.del, { method: 'DELETE' }); toast('Expense deleted.'); expensesView(); } catch (err) { toast(err.message); }
  }));
}

// ---------------- owner: prices ----------------
async function pricesView() {
  const { prices } = await api('/owner/prices');
  const row = (p) => `<form class="prow" data-id="${p?.id ?? ''}" novalidate>
    <label>Item<input name="name" data-field="name" value="${esc(p?.name ?? '')}"></label>
    <label>Price (KSh)<input name="price" data-field="price" type="number" min="0" value="${p?.price ?? ''}"></label>
    <label>Charged<select name="unit"><option value="each"${p?.unit !== 'kg' ? ' selected' : ''}>Each</option><option value="kg"${p?.unit === 'kg' ? ' selected' : ''}>Per kg</option></select></label>
    <label>Note<input name="note" value="${esc(p?.note ?? '')}"></label>
    <label>Order<input name="sortOrder" type="number" min="0" value="${p?.sortOrder ?? prices.length}"></label>
    <label class="checkrow"><input type="checkbox" name="active"${p?.active !== false ? ' checked' : ''}> Shown</label>
    <button class="btn sm ${p ? '' : 'pri'}">${p ? 'Save' : 'Add item'}</button></form>`;
  view.innerHTML = `${head('Prices', 'Changes apply to new orders. Old orders keep the price they were charged.')}
    <div class="card">${prices.map(row).join('')}<p class="small muted" style="margin:12px 0 0">Switch off "Shown" to hide an item without deleting it.</p></div>
    <div class="card" style="margin-top:18px"><h3>Add an item</h3>${row(null)}</div>`;
  $$('.prow', view).forEach((f) => f.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(f);
    const body = { name: f.name.value, price: f.price.value, unit: f.unit.value, note: f.note.value, sortOrder: f.sortOrder.value, active: f.active.checked };
    try {
      await api('/owner/prices' + (f.dataset.id ? '/' + f.dataset.id : ''), { method: f.dataset.id ? 'PUT' : 'POST', body });
      toast('Price list saved.'); if (!f.dataset.id) pricesView();
    } catch (err) { showErrors(f, err); }
  }));
}

// ---------------- owner: offers ----------------
async function offersView(editId) {
  const { offers } = await api('/owner/offers');
  const o = editId ? offers.find((x) => String(x.id) === editId) : null;
  view.innerHTML = `${head('Offers', '"Members only" offers show only to logged-in customers, and only they can use the code.')}
    ${offers.length ? `<div class="card flush"><div class="scroll"><table class="stack"><thead><tr><th>Offer</th><th>Status</th><th>Code</th><th>Discount</th><th>Dates</th><th>Who</th><th>Used</th><th></th></tr></thead><tbody>${offers.map((x) => {
      const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
      const state = !x.active ? ['Switched off', 'st-completed'] : x.live ? ['Live', 'st-ready'] : x.endsOn && x.endsOn < today ? ['Ended', 'st-cancelled'] : ['Starts later', 'st-pending'];
      return `<tr><td><b>${esc(x.title)}</b></td><td><span class="pill ${state[1]}">${state[0]}</span></td><td>${esc(x.code || '—')}</td><td>${esc(x.summary)}</td>
       <td class="nowrap">${esc(x.startsOn || '…')} to ${esc(x.endsOn || '…')}</td><td>${x.membersOnly ? 'Members' : 'Everyone'}</td><td>${x.used}</td>
       <td><div class="row-btns">
         <button class="btn sm" data-toggle="${x.id}" data-on="${x.active ? 0 : 1}">${x.active ? 'Switch off' : 'Switch on'}</button>
         <a class="btn sm" href="#offers/${x.id}">Edit</a>
         <button class="btn sm danger" data-del="${x.id}" data-used="${x.used}">Hold to delete</button></div></td></tr>`;
    }).join('')}</tbody></table></div></div>
    <p class="small muted" style="margin-top:10px">Switching off hides an offer and stops its code working; switch it back on any time. Deleting removes it for good. Orders that already used it keep their discount.</p>` : emptyHtml('No offers yet. Create one below.', 'sparkle')}
    <h2 style="margin-top:28px">${o ? 'Edit offer' : 'New offer'}</h2>
    <form id="off" class="card" style="max-width:760px" novalidate>
      <p class="msg form-msg" hidden></p>
      <div class="fields">
        <label class="full">Title<input name="title" data-field="title" value="${esc(o?.title ?? '')}" placeholder="Festive 10% off"></label>
        <label class="full">Description<input name="description" value="${esc(o?.description ?? '')}"></label>
        <label>Promo code (optional)<input name="code" data-field="code" value="${esc(o?.code ?? '')}" autocapitalize="characters" placeholder="XMAS10"></label>
        <label>Type<select name="kind"><option value="percent"${o?.kind !== 'fixed' ? ' selected' : ''}>% off</option><option value="fixed"${o?.kind === 'fixed' ? ' selected' : ''}>KSh off</option></select></label>
        <label>Amount<input name="value" data-field="value" type="number" min="0" value="${o?.value ?? ''}"></label>
        <label>Minimum order (KSh)<input name="minTotal" data-field="minTotal" type="number" min="0" value="${o?.minTotal ?? 0}"></label>
        <label>Starts<input name="startsOn" data-field="startsOn" type="date" value="${esc(o?.startsOn ?? '')}"></label>
        <label>Ends<input name="endsOn" data-field="endsOn" type="date" value="${esc(o?.endsOn ?? '')}"></label>
        <label class="checkrow"><input type="checkbox" name="membersOnly"${o ? (o.membersOnly ? ' checked' : '') : ' checked'}> Members only</label>
        <label class="checkrow"><input type="checkbox" name="active"${o?.active === false ? '' : ' checked'}> Switched on</label>
      </div>
      <p class="row-btns"><button class="btn pri">${o ? 'Save offer' : 'Create offer'}</button>${o ? '<a class="btn" href="#offers">Cancel</a>' : ''}</p>
    </form>`;
  $$('[data-toggle]', view).forEach((b) => b.addEventListener('click', async () => {
    try {
      await api(`/owner/offers/${b.dataset.toggle}/active`, { method: 'PATCH', body: { active: b.dataset.on === '1' } });
      toast(b.dataset.on === '1' ? 'Offer switched on.' : 'Offer switched off.'); offersView(editId);
    } catch (err) { toast(err.message); }
  }));
  $$('[data-del]', view).forEach((b) => holdToConfirm(b, async () => {
    try {
      await api('/owner/offers/' + b.dataset.del, { method: 'DELETE' });
      toast('Offer deleted.');
      if (editId === b.dataset.del) location.hash = 'offers'; else offersView(editId);
    } catch (err) { toast(err.message); }
  }, Number(b.dataset.used) ? `Used ${b.dataset.used}×. Keep holding to delete` : 'Keep holding to delete'));
  const f = $('#off');
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(f);
    const body = { title: f.title.value, description: f.description.value, code: f.code.value, kind: f.kind.value, value: f.value.value,
      minTotal: f.minTotal.value, startsOn: f.startsOn.value, endsOn: f.endsOn.value, membersOnly: f.membersOnly.checked, active: f.active.checked };
    try {
      await api('/owner/offers' + (o ? '/' + o.id : ''), { method: o ? 'PUT' : 'POST', body });
      toast('Offer saved.'); location.hash = 'offers'; if (!o) offersView();
    } catch (err) { showErrors(f, err); }
  });
}

// ---------------- owner: staff accounts ----------------
async function teamView() {
  const { staff } = await api('/owner/staff');
  view.innerHTML = `${head('Staff', "Employees update orders, record payments and see pickups. They can't see money, customers, prices or offers.")}
    <div class="scroll"><table class="stack"><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>${staff.map((u) =>
      `<tr><td><b>${esc(u.name)}</b></td><td>${esc(u.username)}</td><td>${u.role === 'owner' ? 'Owner' : 'Employee'}</td><td>${u.active ? 'Can log in' : '<span class="owe">Switched off</span>'}</td>
       <td>${u.role === 'staff' ? `<div class="row-btns"><button class="btn sm" data-toggle="${u.id}" data-on="${u.active ? 0 : 1}">${u.active ? 'Switch off' : 'Switch on'}</button>
       <button class="btn sm" data-reset="${u.id}">New password</button></div>` : ''}</td></tr>`).join('')}</tbody></table></div>
    <h2 style="margin-top:28px">Add an employee</h2>
    <form id="tf" class="card" style="max-width:640px" novalidate>
      <p class="msg form-msg" hidden></p>
      <div class="fields">
        <label>Name<input name="name" data-field="name"></label>
        <label>Username<input name="username" data-field="username" placeholder="jane" autocomplete="off"></label>
        <label class="full">Password (give it to them, they log in at /login)<input name="password" data-field="password" type="text" autocomplete="off"></label>
      </div>
      <button class="btn pri">Add employee</button>
    </form>
    <form id="rf" class="card" style="max-width:640px;margin-top:14px" hidden novalidate>
      <h3>New password for <span id="rname"></span></h3><p class="msg form-msg" hidden></p>
      <label>New password<input name="password" data-field="password" type="text" autocomplete="off"></label>
      <p class="row-btns"><button class="btn pri">Save password</button><button class="btn" type="button" id="rcancel">Cancel</button></p>
    </form>`;
  const tf = $('#tf');
  tf.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(tf);
    try { await api('/owner/staff', { method: 'POST', body: { name: tf.name.value, username: tf.username.value, password: tf.password.value } }); toast('Employee added.'); teamView(); }
    catch (err) { showErrors(tf, err); }
  });
  $$('[data-toggle]', view).forEach((b) => b.addEventListener('click', async () => {
    try { await api('/owner/staff/' + b.dataset.toggle, { method: 'PUT', body: { active: b.dataset.on === '1' } }); teamView(); } catch (e) { toast(e.message); }
  }));
  const rf = $('#rf');
  $$('[data-reset]', view).forEach((b) => b.addEventListener('click', () => {
    rf.hidden = false; rf.dataset.id = b.dataset.reset;
    $('#rname').textContent = b.closest('tr').querySelector('b').textContent; rf.password.focus();
  }));
  $('#rcancel').addEventListener('click', () => { rf.hidden = true; });
  rf.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(rf);
    try { await api('/owner/staff/' + rf.dataset.id, { method: 'PUT', body: { password: rf.password.value } }); toast('Password changed. They need to log in again.'); rf.hidden = true; }
    catch (err) { showErrors(rf, err); }
  });
}

// ---------------- owner: texts about new orders ----------------
async function textsView() {
  const d = await api('/owner/texts');
  const last = (who) => { const l = d.last[who]; return !l ? '' : l.problem
    ? `<span class="owe">Last text not sent (${esc(fmtTime(l.at))}): ${esc(l.problem)}.</span>` : `Last text accepted for sending ${esc(fmtTime(l.at))}.`; };
  const phone = (who, label, what) => `<div class="full"><label>${label}<input name="${who}Phone" data-field="${who}Phone" type="tel" inputmode="tel" placeholder="07... (empty = no texts)" value="${esc(d[who + 'Phone'])}"></label>
    <p class="small muted" style="margin:6px 0">${what} ${last(who)}</p>
    <button class="btn sm" type="button" data-test="${who}"${d.ready && d[who + 'Phone'] ? '' : ' disabled'}>Send a test text</button></div>`;
  view.innerHTML = `${head('Order texts', 'A customer books online: you and the delivery person are told. An employee adds an order: only you are.')}
    ${d.ready ? '' : '<p class="msg">The SMS account isn\'t set up yet, so no texts are sent. You can already save the phone numbers.</p>'}
    <form id="xf" class="card" style="max-width:640px" novalidate><p class="msg form-msg" hidden></p>
      <div class="fields">
        ${phone('delivery', 'Delivery person', 'Gets the pickup time, order number, location, house, floor and door number. Never the customer\'s name or phone.')}
        ${phone('owner', 'Your phone', "Gets the order number, the customer's name and phone, the pickup time and place, and a link.")}
      </div><button class="btn pri" style="margin-top:16px">Save numbers</button></form>`;
  const wa = d.whatsapp;
  const STATE = { APPROVED: 'Approved', PENDING: 'Waiting for WhatsApp', REJECTED: 'Refused by WhatsApp', PAUSED: 'Paused by WhatsApp', DISABLED: 'Switched off by WhatsApp', MISSING: 'Not sent for approval' };
  const waLast = (who, name) => { const l = wa.last[who]; return l ? `<p class="small muted" style="margin:6px 0">${name}: ${l.problem ? `<span class="owe">not sent ${esc(fmtTime(l.at))}, ${esc(l.problem)}.</span>` : `accepted ${esc(fmtTime(l.at))}.`}</p>` : ''; };
  const approved = (key) => wa.messages.some((m) => m.key === key && m.status === 'APPROVED');
  view.insertAdjacentHTML('beforeend', `<h2 style="margin-top:28px">WhatsApp</h2>
    <div class="card" id="wa" style="max-width:640px"><p class="msg form-msg" hidden></p>
      <p>You get each new order on WhatsApp as well as by text. The delivery person gets new pickups on WhatsApp, with a text only if WhatsApp fails. Customers who agreed are told when their laundry is ready.</p>
      ${!wa.ready ? '<p class="msg">The Mobile Sasa account isn\'t set up yet.</p>' : !wa.on
        ? `<p class="small muted">Setting up uses Mobile Sasa's shared WhatsApp number, unless you have registered your own, and sends its messages to WhatsApp for approval. Nothing is sent to customers until they agree.</p>
          <button class="btn pri" type="button" data-wa="setup">Set up WhatsApp</button>`
        : `${wa.messages.map((m) => `<div style="margin:0 0 14px"><b>${esc(m.label)}</b> <span class="pill ${m.status === 'APPROVED' ? 'st-ready' : 'st-pending'}">${STATE[m.status] || esc(m.status)}</span>
            <p class="small muted" style="margin:4px 0 0">Example: ${esc(m.body)}${m.reason ? ` <span class="owe">Reason: ${esc(m.reason)}</span>` : ''}</p></div>`).join('')}
          <p class="small muted">Sent from ${wa.shared ? "Mobile Sasa's shared number" : 'your own number'}${wa.price ? `, KSh ${wa.price.toFixed(2)} a message` : ''}.</p>
          ${waLast('owner', 'Last to you')}${waLast('delivery', 'Last to the delivery person')}${waLast('customer', 'Last to a customer')}
          <div class="row-btns"><button class="btn sm" type="button" data-wa="refresh">Check approval</button>
            <button class="btn sm" type="button" data-wa="test" data-to="delivery"${approved('pickup') && d.deliveryPhone ? '' : ' disabled'}>Send a test to the delivery person</button>
            <button class="btn sm" type="button" data-wa="test" data-to="owner"${approved('new_order') && d.ownerPhone ? '' : ' disabled'}>Send a test to you</button>
            ${wa.messages.some((m) => m.status === 'MISSING') ? '<button class="btn sm" type="button" data-wa="setup">Send missing messages for approval</button>' : ''}
            <button class="btn sm" type="button" data-wa="off">Stop using WhatsApp</button></div>`}
    </div>`);
  const DONE = { setup: 'Sent to WhatsApp for approval.', refresh: 'Checked.', test: 'Test sent. It should arrive in a minute.', off: 'WhatsApp is off. New orders go out by text only.' };
  $$('[data-wa]', view).forEach((b) => b.addEventListener('click', async () => {
    clearErrors($('#wa'));
    try { await withProgress(b, () => api('/owner/whatsapp/' + b.dataset.wa, { method: 'POST', body: { to: b.dataset.to } })); toast(DONE[b.dataset.wa]); textsView(); }
    catch (err) { showErrors($('#wa'), err); }
  }));
  const f = $('#xf');
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(f);
    try { await api('/owner/texts', { method: 'PUT', body: { ownerPhone: f.ownerPhone.value, deliveryPhone: f.deliveryPhone.value } }); toast('Numbers saved.'); textsView(); }
    catch (err) { showErrors(f, err); }
  });
  $$('[data-test]', f).forEach((b) => {
    f[b.dataset.test + 'Phone'].addEventListener('input', () => { b.disabled = true; }); // the test goes to the saved number
    b.addEventListener('click', async () => {
      clearErrors(f); b.disabled = true;
      try { await api('/owner/texts/test', { method: 'POST', body: { to: b.dataset.test } }); toast('Test text sent. It should arrive in a minute.'); textsView(); }
      catch (err) { showErrors(f, err); b.disabled = false; }
    });
  });
}

// ---------------- owner: deleted orders (behind the Root_Admin login) ----------------
let delQ = '', lockTimer = null;
async function deletedView(number) {
  let d;
  try { d = await api(number ? '/owner/deleted/' + encodeURIComponent(number) : '/owner/deleted?q=' + encodeURIComponent(delQ)); } catch (e) {
    if (e.status !== 423) throw e;
    return deletedLogin(number);
  }
  // When the time is up, hide what is on the screen too.
  clearTimeout(lockTimer);
  lockTimer = setTimeout(() => { if (/^#deleted/.test(location.hash)) route(); }, Math.max(0, new Date(d.until) - Date.now()) + 1000);
  if (number) return deletedOrder(d.order);
  view.innerHTML = `${head('Deleted orders', 'Kept for your records. They are not in any other list or total.', `<button class="btn sm" type="button" id="lock">${icon('shield')} Lock</button>`)}
    <form id="dq" class="tabs"><div class="search" style="flex:1 1 220px">${icon('search')}<input type="search" name="q" value="${esc(delQ)}" placeholder="Name, code, phone or order number" aria-label="Search deleted orders"></div><button class="btn">Search</button></form>
    ${d.orders.length ? `<div class="card flush"><div class="scroll"><table class="stack"><thead><tr><th>Order</th><th>Customer</th><th>Was at</th><th>Bill</th><th>Deleted</th></tr></thead><tbody>${d.orders.map((o) =>
      `<tr><td><a href="#deleted/${encodeURIComponent(o.number)}">${esc(o.number)}</a></td><td><b>${esc(o.customer.name)}</b><br><span class="small muted">${esc(o.customer.phone)}</span></td><td>${pill(o)}</td>
       <td>${ksh(o.total)}<br><span class="small muted">Paid ${ksh(o.paid)}</span></td><td>${esc(fmtTime(o.deletedAt))}<br><span class="small muted">by ${esc(o.deletedBy || '—')}</span></td></tr>`).join('')}</tbody></table></div></div>`
      : emptyHtml(delQ ? 'No deleted orders match your search.' : 'No deleted orders.', 'trash')}`;
  $('#dq').addEventListener('submit', (e) => { e.preventDefault(); delQ = e.target.q.value.trim(); deletedView(); });
  $('#lock').addEventListener('click', async () => {
    try { await api('/owner/deleted/lock', { method: 'POST' }); delQ = ''; location.hash = 'orders'; } catch (e) { toast(e.message); }
  });
}
function deletedLogin(number) {
  view.innerHTML = `${head('Deleted orders', 'Enter the Root_Admin login to open them. They lock again after 15 minutes.')}
    <form id="dl" class="card" style="max-width:420px" novalidate autocomplete="off">
      <p class="msg form-msg" hidden></p>
      <label>Username<input name="username" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
      <label>Password<input name="password" type="password" autocomplete="new-password"></label>
      <p style="margin:16px 0 0"><button class="btn pri">Open deleted orders</button></p>
    </form>`;
  const f = $('#dl');
  f.username.focus();
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); clearErrors(f);
    try { await api('/owner/deleted/unlock', { method: 'POST', body: { username: f.username.value, password: f.password.value } }); await deletedView(number); }
    catch (err) { showErrors(f, err); f.password.value = ''; }
  });
}
function deletedOrder(o) {
  const row = (a, b) => (b ? `<tr><td class="muted">${a}</td><td>${b}</td></tr>` : '');
  view.innerHTML = `${head(esc(o.customer.name), `Order ${esc(o.number)} · ${o.service === 'delivery' ? 'Pickup and delivery' : 'Drop-off'}`, pill(o), `<a class="crumb" href="#deleted">${icon('back')} Deleted orders</a>`)}
    <p class="msg">Deleted ${esc(fmtTime(o.deletedAt))} by ${esc(o.deletedBy || '—')}. This is a record only and can't be changed.</p>
    <div class="two">
      <section class="card"><h2>Details</h2><table class="small"><tbody>
        ${row('Phone', esc(o.customer.phone))}${row('Code', esc(o.customer.code))}${row('Location', esc(o.location))}${row('Received', esc(fmtTime(o.createdAt)))}
        ${row('Pickup', esc(fmtLocal(o.pickupAt)))}${row('Delivery', esc(fmtLocal(o.deliverAt)))}${row('Notes', esc(o.notes))}</tbody></table>
        ${o.pieces ? `<h3 style="margin-top:22px">Clothes count (${o.pieces.total})</h3>${piecesChipsHtml(o.pieces)}` : ''}
        <h3 style="margin-top:22px">History</h3><table class="small"><tbody>${o.history.map((h) => `<tr><td>${esc(fmtTime(h.at))}</td><td>${esc(h.label)}</td><td class="muted">${esc(h.by || '—')}</td></tr>`).join('')}</tbody></table>
      </section>
      <aside><div class="card"><h3>Bill</h3>${o.lines.length ? summaryHtml(o) : '<p class="muted" style="margin:0">It was never priced.</p>'}</div>
        ${o.payments.length ? `<div class="card" style="margin-top:14px"><h3>Payments</h3><table class="small"><tbody>${o.payments.map((p) =>
          `<tr><td>${esc(fmtTime(p.at))}<br><span class="muted">${p.method === 'mpesa' ? 'M-Pesa' : 'Cash'} ${esc(p.code)}</span></td><td class="num">${p.fake ? `<s>${ksh(p.amount)}</s><br><span class="small owe">Fake, not counted</span>` : `<b>${ksh(p.amount)}</b>`}${p.returned ? `<br><span class="small muted">${ksh(p.returned)} given back</span>` : ''}<br><span class="small muted">Confirmed by ${esc(p.by || '—')}</span></td></tr>`).join('')}</tbody></table></div>` : ''}
      </aside></div>`;
}

// Start once everything above is defined.
if (me.user && me.user.role !== 'customer') {
  addEventListener('hashchange', () => { $('#receipt').replaceChildren(); route(); }); // an old receipt must not print from another page
  route();
}
