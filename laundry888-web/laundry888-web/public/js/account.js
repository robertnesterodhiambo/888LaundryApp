import { $, $$, api, esc, ksh, session, stepsHtml, progressHtml, pill, lineText, fmtTime, fmtLocal, showErrors, clearErrors, toast, emptyHtml, icon, piecesChipsHtml, slotsFor, firstOpenDay, timeLabel, passwordToggles } from './common.js';
import { holdToConfirm, skeleton, heartHtml } from './motion.js';

const me = await session();
if (!me.user) location.replace('/login?next=/account');
else if (me.user.role !== 'customer') location.replace('/staff');

const params = new URLSearchParams(location.search);
const booked = params.get('booked'), kept = Number(params.get('kept'));
if (booked || kept) {
  $('#booked').hidden = false;
  $('#booked').textContent = booked
    ? `Booking received. Your order number is ${booked}. We'll confirm your pickup soon, and you'll see each step here.`
    : `Welcome! Your account is ready, and your booking${kept > 1 ? 's are' : ' is'} saved here.`;
  $('#booked').insertAdjacentHTML('afterbegin', heartHtml());
  history.replaceState(null, '', '/account');
}

const c = me.customer || {};
$('#hi').textContent = `Hi ${(c.name || '').split(' ')[0]}`;
$('#phone').textContent = c.phone || '';
const pwf = $('#pwf');
passwordToggles(pwf);
pwf.addEventListener('submit', async (e) => {
  e.preventDefault(); clearErrors(pwf);
  try {
    await api('/my/password', { method: 'POST', body: { current: pwf.current.value, password: pwf.password.value } });
    pwf.reset(); toast('Password changed.');
  } catch (err) { showErrors(pwf, err); }
});
const emf = $('#emf');
passwordToggles(emf);
emf.email.value = me.user?.email || '';
emf.addEventListener('submit', async (e) => {
  e.preventDefault(); clearErrors(emf);
  try {
    const { email } = await api('/my/email', { method: 'POST', body: { email: emf.email.value, current: emf.current.value } });
    emf.reset(); emf.email.value = email; toast(email ? 'Email saved.' : 'Email removed.');
  } catch (err) { showErrors(emf, err); }
});
const pf = $('#profile');
pf.name.value = c.name || '';
pf.location.value = c.location || '';
pf.wantsOffers.checked = !!c.wantsOffers;
pf.wantsWhatsapp.checked = !!c.wantsWhatsapp;
const { whatsapp } = await api('/public');
$('#wa-box').hidden = !whatsapp;
pf.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearErrors(pf);
  try {
    await api('/my/profile', { method: 'PATCH', body: { name: pf.name.value, location: pf.location.value, wantsOffers: pf.wantsOffers.checked, ...(whatsapp ? { wantsWhatsapp: pf.wantsWhatsapp.checked } : {}) } });
    toast('Your details are saved.');
  } catch (err) { showErrors(pf, err); }
});

const card = (o) => `<div class="card">
  <div style="display:flex;justify-content:space-between;gap:10px;align-items:start">
    <div><span class="small muted">Order ${esc(o.number)}</span><h3 style="margin:2px 0 0">${esc(o.statusLabel)}</h3></div>${pill(o)}</div>
  ${progressHtml(o)}
  <p class="small muted" style="margin:10px 0">${o.lines.length ? esc(o.lines.map(lineText).join(', ')) : "We'll weigh it at pickup"}</p>
  ${o.pieces ? `<p class="small" style="margin:0 0 6px"><b>${o.pieces.total} pieces received</b></p><div style="margin-bottom:12px">${piecesChipsHtml(o.pieces)}</div>` : ''}
  <div style="display:flex;flex-wrap:wrap;gap:6px 18px;font-size:14px;margin-bottom:14px">
    ${o.pickupAt && ['pending', 'confirmed'].includes(o.status) ? `<span style="display:inline-flex;gap:6px;align-items:center">${icon('calendar')} Pickup ${esc(fmtLocal(o.pickupAt))}</span>` : ''}
    ${o.deliverAt && !o.closed ? `<span style="display:inline-flex;gap:6px;align-items:center">${icon('truck')} Delivery ${esc(fmtLocal(o.deliverAt))}</span>` : ''}
    ${o.total ? `<span>Total <b>${ksh(o.total)}</b>${o.balance ? ` · <span class="owe">to pay ${ksh(o.balance)}</span>` : ' · <span class="paid">paid</span>'}</span>` : '<span class="muted">Price confirmed after weighing</span>'}
  </div>
  ${o.canChange ? `<div class="order-actions" data-n="${esc(o.number)}">
    <button class="btn sm" type="button" data-act="move">${icon('calendar')} Change pickup time</button>
    <button class="btn sm danger" type="button" data-act="cancel">Hold to cancel booking</button></div>
    <form class="resched" data-n="${esc(o.number)}" hidden novalidate>
      <label>New date<input type="date" name="pickupDate"></label>
      <label data-field="pickupTime">New time<select name="pickupTime"></select></label>
      <button class="btn pri sm">Save new time</button>
      ${o.deliverAt ? `<p class="small muted" style="grid-column:1/-1;margin:0">Delivery is set for ${esc(fmtLocal(o.deliverAt))}, so the pickup must be before then. To move the delivery, call us on 0769 404 327.</p>` : ''}
    </form>` : ''}
  <details${o.status === 'pending' ? '' : ' open'}><summary class="small" style="cursor:pointer;font-weight:600;margin-bottom:10px">All steps</summary>${stepsHtml(o)}</details></div>`;

let hours = null, now = '';
const nowLocal = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 16);

function wireActions(orders) {
  for (const box of $$('.order-actions')) {
    const n = box.dataset.n;
    const deliverAt = orders.find((o) => o.number === n)?.deliverAt || '';
    const form = $(`form.resched[data-n="${CSS.escape(n)}"]`);
    holdToConfirm($('[data-act=cancel]', box), async () => {
      try { await api(`/my/orders/${encodeURIComponent(n)}/cancel`, { method: 'POST' }); toast('Your booking is cancelled.'); await load(); }
      catch (err) { toast(err.message); }
    }, 'Keep holding to cancel');
    $('[data-act=move]', box).addEventListener('click', () => {
      form.hidden = !form.hidden;
      if (form.hidden) return;
      const fill = () => {
        form.pickupDate.min = firstOpenDay(hours, nowLocal());
        form.pickupDate.max = deliverAt.slice(0, 10);
        if (!form.pickupDate.value || form.pickupDate.value < form.pickupDate.min) form.pickupDate.value = form.pickupDate.min;
        const slots = slotsFor(form.pickupDate.value, hours, nowLocal())
          .filter((t) => !deliverAt || `${form.pickupDate.value}T${t}` < deliverAt);
        form.pickupTime.innerHTML = slots.length ? '<option value="">Choose a time</option>' + slots.map((t) => `<option value="${t}">${timeLabel(t)}</option>`).join('')
          : `<option value="">${deliverAt && form.pickupDate.value >= form.pickupDate.max ? 'No times before your delivery' : 'No times left on this day'}</option>`;
      };
      form.pickupDate.onchange = fill;
      fill();
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); clearErrors(form);
      try {
        await api(`/my/orders/${encodeURIComponent(n)}/reschedule`, { method: 'POST', body: { pickupDate: form.pickupDate.value, pickupTime: form.pickupTime.value } });
        toast('Pickup time changed. We will confirm it.'); load();
      } catch (err) { showErrors(form, err); }
    });
  }
}

let editing = false; // don't redraw while a customer is changing a pickup time
async function load() {
  if (editing) return;
  const [mine, pub] = await Promise.all([api('/my/orders'), api('/public')]);
  hours = pub.business.hours;
  $('#active').innerHTML = mine.active.length ? `<div class="cards">${mine.active.map(card).join('')}</div>`
    : emptyHtml('Nothing in progress right now. Book a pickup and it will show here.');
  wireActions(mine.active);
  $$('form.resched').forEach((f) => { f.addEventListener('focusin', () => { editing = true; }); f.addEventListener('focusout', () => setTimeout(() => { editing = f.contains(document.activeElement); }, 0)); });
  $('#past-section').hidden = !mine.past.length;
  $('#past').innerHTML = mine.past.map((o) => `<tr><td>${esc(o.number)}</td><td>${esc(fmtTime(o.createdAt))}</td>
    <td>${esc(o.lines.map(lineText).join(', '))}</td><td class="num">${ksh(o.total)}</td><td>${pill(o)}</td></tr>`).join('');
  $('#offers-section').hidden = !pub.offers.length;
  $('#offers').innerHTML = pub.offers.map((o) => `<div class="offer"><b>${esc(o.title)}</b><div>${esc(o.summary)}</div>
    ${o.description ? `<p class="small">${esc(o.description)}</p>` : ''}${o.code ? `<span class="code">Code: ${esc(o.code)}</span>` : ''}
    ${o.endsOn ? `<p class="small">Until ${esc(o.endsOn)}</p>` : ''}</div>`).join('');
}
if (me.user?.role === 'customer') {
  const ready = skeleton($('#active'), 'cards', false);
  await load();
  ready();
  // Keep the status fresh while the page is open.
  setInterval(() => { if (!document.hidden) load().catch(() => {}); }, 60_000);
}
