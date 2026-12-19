import { $, api, esc, ksh, session, showErrors, clearErrors, estimate, itemRowsHtml, readItems, todayNairobi } from './common.js';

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
    form.location.value = me.customer.location || '';
  }
  form.pickupDate.value = todayNairobi();
  form.pickupDate.min = todayNairobi();
  $('#items').innerHTML = itemRowsHtml(pub.prices);
  const upd = () => estimate(form, $('#lines'), $('#tot'));
  form.addEventListener('input', upd);
  upd();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(form);
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    const body = {
      location: form.location.value, pickupDate: form.pickupDate.value, pickupTime: form.pickupTime.value,
      notes: form.notes.value, offerCode: form.offerCode.value, items: readItems(form),
      ...(guest ? { name: form.name.value, phone: form.phone.value } : {}),
    };
    try {
      const r = await api(guest ? '/book' : '/my/orders', { method: 'POST', body });
      if (!guest) { location.href = '/account?booked=' + encodeURIComponent(r.number); return; }
      form.hidden = true;
      const done = $('#done');
      done.hidden = false;
      done.innerHTML = `<div class="two" style="align-items:start">
        <div class="card" style="padding:26px">
          <span class="pill st-ready">Booking received</span>
          <h3 style="margin-top:14px">Your order number is <span style="color:var(--acc)">${esc(r.number)}</span></h3>
          <p class="muted">Write it down. We'll confirm your pickup time soon.
          To see where your laundry is, open <a href="/track">Track an order</a> and enter this number with your phone number.</p>
          <p class="row-btns"><a class="btn pri" href="/track">Track my order</a><a class="btn" href="/">Done</a></p>
        </div>
        <aside class="offer"><b>Don't miss out next time</b>
          <ul><li>Member-only offers and discounts</li><li>See every step without typing your order number</li><li>Your details filled in when you book</li></ul>
          <p style="margin-top:14px"><a class="btn white" href="/signup">Create a free account</a></p></aside></div>`;
      done.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      showErrors(form, err);
    } finally { btn.disabled = false; }
  });
}
if (location.hash === '#book') $('#book').scrollIntoView();
