import { $, api, session, showErrors, clearErrors, passwordToggles, toast } from './common.js';

const me = await session();
if (me.user) location.replace(me.user.role === 'customer' ? '/account' : '/staff');

const ask = $('#ask'), set = $('#set');
passwordToggles(set);

// Until the shop's mailbox is set up, the only way is to call.
const pub = await api('/public').catch(() => null);
if (pub && !pub.resetByEmail) { ask.hidden = true; $('#help').hidden = true; $('#call').hidden = false; }

/** Runs fn with the button off, so a slow email isn't asked for twice. */
async function busy(button, fn) {
  button.disabled = true;
  try { await fn(); } finally { button.disabled = false; }
}
async function send() {
  const r = await api('/password/forgot', { method: 'POST', body: { phone: ask.phone.value } });
  $('#sent').textContent = `We sent a code to ${r.sentTo}. It works for ${r.minutes} minutes. If you can't see it, check your spam folder.`;
}
ask.addEventListener('submit', (e) => {
  e.preventDefault(); clearErrors(ask);
  busy($('button[type=submit]', ask), async () => {
    try { await send(); ask.hidden = true; set.hidden = false; set.code.focus(); }
    catch (err) { showErrors(ask, err); }
  });
});
$('#again').addEventListener('click', (e) => {
  clearErrors(set);
  busy(e.currentTarget, async () => {
    try { await send(); set.code.value = ''; toast('New code sent.'); }
    catch (err) { showErrors(set, err); }
  });
});
set.addEventListener('submit', (e) => {
  e.preventDefault(); clearErrors(set);
  busy($('button[type=submit]', set), async () => {
    try {
      await api('/password/reset', { method: 'POST', body: { phone: ask.phone.value, code: set.code.value, password: set.password.value } });
      location.href = '/account';
    } catch (err) { showErrors(set, err); }
  });
});
