import { $, api, esc, session, stepsHtml, progressHtml, summaryHtml, pill, showErrors, clearErrors, piecesChipsHtml } from './common.js';

await session();
const form = $('#f');
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearErrors(form);
  try {
    const { order: o } = await api('/track', { method: 'POST', body: { number: form.number.value, phone: form.phone.value } });
    $('#result').innerHTML = `<div class="page-head"><div><h1>Order ${esc(o.number)}</h1><p>${esc(o.statusLabel)}</p></div>${pill(o)}</div>
      <div class="two"><section class="card">${progressHtml(o)}<h3 style="margin-top:16px">Progress</h3>${stepsHtml(o)}</section>
      <aside class="card">${summaryHtml(o)}${o.pieces ? `<h3 style="margin-top:18px">${o.pieces.total} pieces received</h3>${piecesChipsHtml(o.pieces)}` : ''}</aside></div><p style="margin-top:18px"><a href="/track">Track another order</a></p>`;
    $('#result').hidden = false;
    $('#ask').hidden = true;
  } catch (err) { showErrors(form, err); }
});
