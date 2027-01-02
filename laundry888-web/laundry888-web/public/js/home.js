import { $, api, esc, ksh, session, showErrors, clearErrors, estimate, itemRowsHtml, readItems, slotsFor, firstOpenDay, timeLabel, lastBooking } from './common.js';
import { kiloSliders, withProgress, heartHtml } from './motion.js';

const offerCard = (o) => `<div class="offer"><b>${esc(o.title)}</b><div>${esc(o.summary)}</div>
  ${o.description ? `<p class="small">${esc(o.description)}</p>` : ''}
  ${o.code ? `<span class="code">Code: ${esc(o.code)}</span>` : ''}${o.endsOn ? `<p class="small">Until ${esc(o.endsOn)}</p>` : ''}</div>`;

const [me, pub] = await Promise.all([session(), api('/public')]);

$('#price-rows').innerHTML = pub.prices.map((p) =>
  `<div class="row"><span>${esc(p.name)}${p.note ? `<small>${esc(p.note)}</small>` : ''}</span><b>${ksh(p.price)}${p.unit === 'kg' ? '<small style="display:inline;font:600 13px Inter,sans-serif"> /kg</small>' : ''}</b></div>`).join('');

const cards = pub.offers.map(offerCard);
if (pub.memberOffers) cards.push(`<div class="card"><h3>${pub.memberOffers} more offer${pub.memberOffers > 1 ? 's' : ''} for members</h3>
  <p class="muted">Create a free account to see them and track your orders.</p><a class="btn pri" href="/signup">Sign up free</a></div>`);
if (cards.length) { $('#offers').innerHTML = cards.join(''); $('#offers-section').hidden = false; }

const form = $('#book-form');
const guest = !me.user;
if (me.user && me.user.role !== 'customer') $('#book-staff').hidden = false;
else {
  form.hidden = false;
  if (guest) {
    $('#guest-note').hidden = false;
    $('#guest-fields').hidden = false;
    $('#who-line').hidden = true;
  } else {
    $('#who').textContent = `${me.customer.name} (${me.customer.phone})`;
    const a = me.customer.address;
    form.location.value = a.place; form.house.value = a.house; form.floor.value = a.floor; form.door.value = a.door;
    form.wantsWhatsapp.checked = me.customer.wantsWhatsapp;
  }
  $('#wa-box').hidden = !pub.whatsapp;
  // Only open days and times can be chosen. After closing time, the first choice is tomorrow.
  const hours = pub.business.hours;
  const nowLocal = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 16);
  form.pickupDate.value = firstOpenDay(hours, nowLocal());
  $('#hours-note').textContent = `Pickup hours: ${pub.business.hoursText}.`;
  const fillTimes = () => {
    // Recheck against the clock each time: a page left open must not offer times that have passed.
    form.pickupDate.min = firstOpenDay(hours, nowLocal());
    if (form.pickupDate.value && form.pickupDate.value < form.pickupDate.min) form.pickupDate.value = form.pickupDate.min;
    const day = form.pickupDate.value;
    const slots = day && day >= form.pickupDate.min ? slotsFor(day, hours, nowLocal()) : [];
    const keep = form.pickupTime.value;
    form.pickupTime.innerHTML = slots.length
      ? '<option value="">Choose a time</option>' + slots.map((t) => `<option value="${t}"${t === keep ? ' selected' : ''}>${timeLabel(t)}</option>`).join('')
      : `<option value="">${day && day < form.pickupDate.min ? 'Choose a later date' : 'No times left on this day'}</option>`;
  };
  form.pickupDate.addEventListener('change', fillTimes);
  form.pickupTime.addEventListener('focus', fillTimes);
  fillTimes();
  setInterval(fillTimes, 60_000);
  $('#items').innerHTML = itemRowsHtml(pub.prices, {}, true, true);
  kiloSliders($('#items'));
  const upd = () => {
    estimate(form, $('#lines'), $('#tot'));
    if (form.weighLater.checked) {
      const nothing = !readItems(form) || !Object.values(readItems(form)).some((v) => Number(v) > 0);
      $('#lines').insertAdjacentHTML('beforeend', '<div class="line"><span>We weigh and price it at pickup</span><span>✓</span></div>');
      if (nothing) { $('#lines').firstElementChild?.remove(); $('#tot').textContent = 'After weighing'; }
    }
  };
  form.addEventListener('input', upd);
  upd();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(form);
    const btn = form.querySelector('button[type=submit]');
    const body = {
      location: form.location.value, house: form.house.value, floor: form.floor.value, door: form.door.value,
      pickupDate: form.pickupDate.value, pickupTime: form.pickupTime.value,
      ...(pub.whatsapp ? { wantsWhatsapp: form.wantsWhatsapp.checked } : {}),
      notes: form.notes.value, offerCode: form.offerCode.value, items: readItems(form), weighLater: form.weighLater.checked,
      ...(guest ? { name: form.name.value, phone: form.phone.value } : {}),
    };
    try {
      const r = await withProgress(btn, () => api(guest ? '/book' : '/my/orders', { method: 'POST', body }));
      if (!guest) { location.href = '/account?booked=' + encodeURIComponent(r.number); return; }
      lastBooking.save({ number: r.number, phone: r.phone, name: r.name });
      form.hidden = true;
      const done = $('#done');
      done.hidden = false;
      done.innerHTML = `<div class="two" style="align-items:start">
        <div class="card" style="padding:26px">
          <span style="display:flex;align-items:center;gap:10px">${heartHtml()}<span class="pill st-ready">Booking received</span></span>
          <h3 style="margin-top:14px">Your order number is <span style="color:var(--acc)">${esc(r.number)}</span></h3>
          <p class="muted">Write it down. We'll confirm your pickup time soon.
          To see where your laundry is, open <a href="/track">Track an order</a> and enter this number with your phone number.</p>
          <p class="row-btns"><a class="btn pri" href="/track">Track my order</a><a class="btn" href="/">Done</a></p>
          <p class="small muted" style="margin:0">Questions? Call <a href="tel:+254769404327">0769 404 327</a>.</p>
        </div>
        <aside class="offer"><b>Keep this booking in a free account</b>
          <ul><li>See every step without typing your order number</li><li>Member-only offers and discounts</li><li>Change or cancel your pickup yourself</li></ul>
          <p style="margin-top:14px"><a class="btn white" href="/signup">Create account, keep booking</a></p></aside></div>`;
      done.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      showErrors(form, err);
    }
  });
}
if (location.hash === '#book') $('#book').scrollIntoView();
