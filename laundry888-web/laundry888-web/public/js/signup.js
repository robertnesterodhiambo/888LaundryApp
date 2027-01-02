import { $, api, session, showErrors, clearErrors, passwordToggles, lastBooking, fillIcons } from './common.js';

const me = await session();
if (me.user) location.replace(me.user.role === 'customer' ? '/account' : '/staff');

const form = $('#f');
passwordToggles(form);
const last = lastBooking.get();
if (last) {
  form.name.value = last.name || '';
  form.phone.value = last.phone || '';
  $('#keep-note').hidden = false;
  fillIcons();
}
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearErrors(form);
  try {
    const r = await api('/signup', { method: 'POST', body: {
      name: form.name.value, phone: form.phone.value, email: form.email.value, location: form.location.value,
      password: form.password.value, wantsOffers: form.wantsOffers.checked } });
    location.href = r.keptOrders ? '/account?kept=' + r.keptOrders : '/account';
  } catch (err) { showErrors(form, err); }
});
