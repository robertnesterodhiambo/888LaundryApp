import { $, api, session, showErrors, clearErrors, passwordToggles } from './common.js';

const me = await session();
// Only go back to one of our own pages after logging in.
const nextParam = new URLSearchParams(location.search).get('next') || '';
const safeNext = /^\/(?![\/\\])[\w\-/#.?=&]*$/.test(nextParam) ? nextParam : '';
const home = (role) => (role === 'customer' ? '/account' : '/staff');
if (me.user) location.replace(safeNext || home(me.user.role));

const form = $('#f');
passwordToggles(form);
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearErrors(form);
  try {
    const r = await api('/login', { method: 'POST', body: { username: form.username.value, password: form.password.value } });
    const fits = safeNext && (r.role === 'customer' ? !safeNext.startsWith('/staff') : safeNext.startsWith('/staff'));
    location.href = fits ? safeNext : home(r.role);
  } catch (err) {
    showErrors(form, err);
    form.password.value = '';
  }
});
