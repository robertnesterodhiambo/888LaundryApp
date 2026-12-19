import { $, api, esc, ksh, session, stepsHtml, progressHtml, pill, lineText, fmtTime, fmtLocal, showErrors, clearErrors, toast, emptyHtml, icon, piecesChipsHtml } from './common.js';

const me = await session();
if (!me.user) location.replace('/login?next=/account');
else if (me.user.role !== 'customer') location.replace('/staff');

const booked = new URLSearchParams(location.search).get('booked');
if (booked) {
  $('#booked').hidden = false;
  $('#booked').textContent = `Booking received. Your order number is ${booked}. We'll confirm your pickup soon, and you'll see each step here.`;
  history.replaceState(null, '', '/account');
}

const c = me.customer || {};
$('#hi').textContent = `Hi ${(c.name || '').split(' ')[0]}`;
$('#phone').textContent = c.phone || '';
const pf = $('#profile');
pf.name.value = c.name || '';
pf.location.value = c.location || '';
pf.wantsOffers.checked = !!c.wantsOffers;
pf.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearErrors(pf);
  try {
    await api('/my/profile', { method: 'PATCH', body: { name: pf.name.value, location: pf.location.value, wantsOffers: pf.wantsOffers.checked } });
    toast('Your details are saved.');
  } catch (err) { showErrors(pf, err); }
});

const card = (o) => `<div class="card">
  <div style="display:flex;justify-content:space-between;gap:10px;align-items:start">
    <div><span class="small muted">Order ${esc(o.number)}</span><h3 style="margin:2px 0 0">${esc(o.statusLabel)}</h3></div>${pill(o)}</div>
  ${progressHtml(o)}
  <p class="small muted" style="margin:10px 0">${esc(o.lines.map(lineText).join(', '))}</p>
  ${o.pieces ? `<p class="small" style="margin:0 0 6px"><b>${o.pieces.total} pieces received</b></p><div style="margin-bottom:12px">${piecesChipsHtml(o.pieces)}</div>` : ''}
  <div style="display:flex;flex-wrap:wrap;gap:6px 18px;font-size:14px;margin-bottom:14px">
    ${o.pickupAt && ['pending', 'confirmed'].includes(o.status) ? `<span style="display:inline-flex;gap:6px;align-items:center">${icon('calendar')} Pickup ${esc(fmtLocal(o.pickupAt))}</span>` : ''}
    ${o.deliverAt && !o.closed ? `<span style="display:inline-flex;gap:6px;align-items:center">${icon('truck')} Delivery ${esc(fmtLocal(o.deliverAt))}</span>` : ''}
    <span>Total <b>${ksh(o.total)}</b>${o.balance ? ` · <span class="owe">to pay ${ksh(o.balance)}</span>` : ' · <span class="paid">paid</span>'}</span>
  </div>
  <details${o.status === 'pending' ? '' : ' open'}><summary class="small" style="cursor:pointer;font-weight:600;margin-bottom:10px">All steps</summary>${stepsHtml(o)}</details></div>`;

async function load() {
  const [mine, pub] = await Promise.all([api('/my/orders'), api('/public')]);
  $('#active').innerHTML = mine.active.length ? `<div class="cards">${mine.active.map(card).join('')}</div>`
    : emptyHtml('Nothing in progress right now. Book a pickup and it will show here.');
  $('#past-section').hidden = !mine.past.length;
  $('#past').innerHTML = mine.past.map((o) => `<tr><td>${esc(o.number)}</td><td>${esc(fmtTime(o.createdAt))}</td>
    <td>${esc(o.lines.map(lineText).join(', '))}</td><td class="num">${ksh(o.total)}</td><td>${pill(o)}</td></tr>`).join('');
  $('#offers-section').hidden = !pub.offers.length;
  $('#offers').innerHTML = pub.offers.map((o) => `<div class="offer"><b>${esc(o.title)}</b><div>${esc(o.summary)}</div>
    ${o.description ? `<p class="small">${esc(o.description)}</p>` : ''}${o.code ? `<span class="code">Code: ${esc(o.code)}</span>` : ''}
    ${o.endsOn ? `<p class="small">Until ${esc(o.endsOn)}</p>` : ''}</div>`).join('');
}
if (me.user?.role === 'customer') {
  await load();
  $('#refresh').addEventListener('click', () => load().then(() => toast('Up to date.')));
  // Keep the status fresh while the page is open.
  setInterval(() => { if (!document.hidden) load().catch(() => {}); }, 60_000);
}
