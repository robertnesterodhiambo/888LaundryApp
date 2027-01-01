// The printed receipt. Its look is in style.css, under "receipt (printing)".
import { esc, ksh, qty } from './common.js';

/** Date and time in Nairobi, with the year: a receipt may be kept for a long time. */
const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' });
const phoneText = (p) => String(p).replace(/^(\d{4})(\d{3})(\d{3})$/, '$1 $2 $3');
/** Addresses that only work in the shop (this computer or its Wi-Fi) are no use to a customer. */
const onlineHost = (h) => !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)/.test(h) && h.includes('.');

/** With an agreed final price the server sends the items without prices, and only the total is printed.
 *  o = the order, receipt = {number, at}, shop = the business details from the server. */
export function receiptHtml(o, receipt, shop, host = location.host) {
  const priced = o.lines.length > 0;
  const fact = (a, b) => `<dt>${a}</dt><dd>${esc(b)}</dd>`;
  const sum = (a, b, cls = '') => `<div${cls ? ` class="${cls}"` : ''}><span>${a}</span><span>${b}</span></div>`;
  const row = (a, small, b) => `<tr><td>${esc(a)}${small ? `<small>${esc(small)}</small>` : ''}</td><td>${b}</td></tr>`;
  const stamp = o.status === 'cancelled' ? ['Cancelled', 'due'] : !priced ? ['Not priced yet', 'due'] : o.balance ? [o.paid ? 'Part paid' : 'Not paid', 'due'] : ['Paid in full', 'paid'];
  return `<header class="rc-top"><span class="rc-mark">888</span><div><div class="rc-name">${esc(shop.name)}</div>
      <p>${esc(shop.location)}<br>Tel: ${esc(phoneText(shop.phone))}</p></div></header>
    <div class="rc-no"><div><small>Receipt number</small><b>${esc(receipt.number)}</b></div><span class="rc-stamp rc-${stamp[1]}">${stamp[0]}</span></div>
    <div class="rc-facts"><dl>${fact('Customer', o.customer.name)}${fact('Phone', phoneText(o.customer.phone))}${fact('Service', o.service === 'delivery' ? 'Pickup and delivery' : 'Drop-off')}</dl>
      <dl>${fact('Receipt date', when(receipt.at))}${fact('Order number', o.number)}${fact('Order date', when(o.createdAt))}</dl></div>
    <h3>Items</h3>
    ${priced ? `<table><tbody>${o.lines.map((l) => l.price == null ? row(l.name, '', l.unit === 'kg' ? qty(l.qty) + ' kg' : '× ' + qty(l.qty))
      : row(l.name, l.unit === 'kg' ? `${qty(l.qty)} kg at ${ksh(l.price)} per kg` : `${qty(l.qty)} × ${ksh(l.price)}`, ksh(l.amount))).join('')}</tbody></table>
    <div class="rc-sum">${o.deliveryFee || o.discount ? sum('Subtotal', ksh(o.subtotal)) : ''}${o.deliveryFee ? sum('Delivery', ksh(o.deliveryFee)) : ''}${o.discount ? sum('Discount', '−' + ksh(o.discount)) : ''}
      ${sum('Total', ksh(o.total), 'rc-total')}${sum('Paid', ksh(o.paid))}${sum('Balance', ksh(o.balance), 'rc-bal')}</div>`
    : '<p>The price is set after your laundry is weighed.</p>'}
    ${o.payments.length ? `<h3>Payments</h3><table><tbody>${o.payments.map((p) => row(p.method === 'mpesa' ? 'M-Pesa ' + p.code : 'Cash', `${when(p.at)}${p.by ? ', confirmed by ' + p.by : ''}`, ksh(p.amount))).join('')}</tbody></table>` : ''}
    ${o.pieces ? `<h3>Clothes received: ${esc(o.pieces.total)} ${o.pieces.total === 1 ? 'piece' : 'pieces'}</h3><p class="rc-pieces">${o.pieces.list.map((p) => `${esc(p.qty)} ${esc(p.label)}`).join(', ')}</p>` : ''}
    <footer class="rc-foot"><p class="rc-thanks">Thank you for choosing ${esc(shop.name)}</p>
      ${onlineHost(host) ? `<p>Track your order at <b>${esc(host)}/track</b> with your order number and phone.</p>` : ''}
      <p>Questions? Call ${esc(phoneText(shop.phone))}</p><p>${esc(shop.hoursText)}</p></footer>`;
}
