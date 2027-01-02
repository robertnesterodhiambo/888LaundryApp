import { $, api, session, showErrors, clearErrors, passwordToggles } from './common.js';

const me = await session();
// Only go back to one of our own pages after logging in.
const nextParam = new URLSearchParams(location.search).get('next') || '';
const safeNext = /^\/(?![\/\\])[\w\-/#.?=&]*$/.test(nextParam) ? nextParam : '';
const home = (role) => (role === 'customer' ? '/account' : '/staff');
const fits = (role) => safeNext && (role === 'customer') !== safeNext.startsWith('/staff');
// A customer sent here by the staff page stays, to log in as staff. Sending them back would go round in circles.
if (me.user && !(me.user.role === 'customer' && safeNext.startsWith('/staff'))) location.replace(safeNext || home(me.user.role));

const form = $('#f');
passwordToggles(form);
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearErrors(form);
  try {
    const r = await api('/login', { method: 'POST', body: { username: form.username.value, password: form.password.value } });
    location.href = fits(r.role) ? safeNext : home(r.role);
  } catch (err) {
    showErrors(form, err);
    form.password.value = '';
  }
});
