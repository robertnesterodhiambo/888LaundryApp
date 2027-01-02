// Texts about new orders. Online orders: one to the owner, and one to the delivery person unless WhatsApp reached them. Orders added by employees: the owner only.
// Sent through Mobile Sasa (docs.mobilesasa.com), set with the SMS_ settings. Another company only needs a new smsFromEnv.
const MAX = 160; // a longer text is charged as two
const SITE = '888laundrymart.co.ke';

const REASONS = {
  '0401': 'the SMS token is wrong (SMS_TOKEN)',
  '0402': 'the SMS account has no credit left',
  '0403': "the SMS token isn't allowed to send",
  '0409': 'the same text already went to this phone today',
  '0422': "the SMS company refused this phone number or sender name",
};

/** Returns send(phone, text), or null while the SMS account isn't set up. Errors never contain the phone or the text. */
export function smsFromEnv(env = process.env, fetcher = fetch) {
  const { SMS_TOKEN: token } = env;
  if (!token) return null;
  return async (phone, message) => {
    let res, data;
    try {
      res = await fetcher('https://api.mobilesasa.com/v1/send/message', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ senderID: env.SMS_SENDER || 'MOBILESASA', phone, message }),
        signal: AbortSignal.timeout(15_000),
      });
      data = await res.json().catch(() => ({}));
    } catch { throw new Error("the SMS company's server didn't answer"); } // not retried: it may have been sent and charged
    if (!res.ok || data?.status !== true) {
      const code = String(data?.responseCode ?? res.status).slice(0, 10);
      throw new Error(REASONS[code] || `the SMS company refused it (code ${code})`);
    }
  };
}

/** Plain letters only: one emoji or curly quote would cut a text from 160 characters to 70. */
export const plain = (s) => String(s ?? '').normalize('NFKD').replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]|[\^{}[\]~\\|]/g, ' ').replace(/\s+/g, ' ').trim();
const cut = (s, max) => (s.length <= max ? s : s.slice(0, Math.max(0, max - 2)).replace(/[. ]+$/, '') + '..');

/** {place, house, floor, door} -> ['Zimmerman', 'Sunrise Apts', 'floor 3', 'door 12'], without the empty ones */
export function addressParts({ place, house, floor, door }) {
  const named = (word, v) => (!v ? '' : new RegExp(word, 'i').test(v) ? v : `${word} ${v}`);
  return [place, /^\d+\s?[a-z]?$/i.test(house || '') ? `house ${house}` : house, named('floor', floor), named('door', door)].filter(Boolean);
}
/** The address in at most max characters. A long place or house is shortened first, so floor and door stay readable. */
function fitAddress({ place, house, floor, door }, max, clean = (s) => s) {
  const tidy = (p) => clean(plain(p));
  let a = tidy(place), b = tidy(house);
  const join = () => addressParts({ place: a, house: b, floor: tidy(floor), door: tidy(door) }).join(', ');
  while (join().length > max && Math.max(a.length, b.length) > 4) {
    if (a.length >= b.length) a = cut(a, a.length - 1); else b = cut(b, b.length - 1);
  }
  return cut(join(), max);
}

/** Customers sometimes type their number into the address. The delivery person must not get it. */
const noPhones = (s) => s.replace(/(?:\+?254|0)?[\s().-]*[17](?:[\s().-]*\d){8}(?!\d)/g, ' ').replace(/\s+/g, ' ').trim();

/** Robert's rule: the location, house, floor and door, plus the pickup time and order number. No name, phone number, or link to the order. */
export function deliveryText({ number, when, address }) {
  const start = `Pickup ${plain(when).replaceAll(',', '')}, order ${number}: `;
  return start + fitAddress(address, MAX - start.length, noPhones);
}

/** The same address for the delivery person's WhatsApp message, which has no 160 limit. */
export const deliveryAddress = (address) => fitAddress(address, 200, noPhones);

/** by = the employee who added the order, or empty for an online one. Without a pickup it came to the shop. */
export function ownerText({ number, name, phone, when, address, by = '' }) {
  const who = by ? ` by ${cut(plain(by), 12)}` : '';
  const start = `New order ${number}${who}: ${cut(plain(name), 20)} ${phone}, ${when ? plain(when) + ', ' : ''}`;
  const end = ` ${SITE}/staff#order/${number}`;
  return start + (address ? fitAddress(address, MAX - start.length - end.length) : 'at the shop') + end;
}
