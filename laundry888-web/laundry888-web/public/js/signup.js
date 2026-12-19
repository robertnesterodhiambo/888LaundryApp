import { $, api, session, showErrors, clearErrors } from './common.js';

const me = await session();
if (me.user) location.replace(me.user.role === 'customer' ? '/account' : '/staff');

const form = $('#f');
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearErrors(form);
  try {
    await api('/signup', { method: 'POST', body: {
      name: form.name.value, phone: form.phone.value, location: form.location.value,
      password: form.password.value, wantsOffers: form.wantsOffers.checked } });
    location.href = '/account';
  } catch (err) { showErrors(form, err); }
});
