// Which sender names count as M-PESA and I&M Bank. Used by the server and by the Check codes page,
// so a backup file is filtered on the owner's own device before anything is sent.
export const BANK_SINCE = '2027-01-01T00:00:00+03:00'; // older messages are never read

const plain = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** 'mpesa', 'im' or ''. A message from an ordinary phone number is never accepted, whatever it says.
 *  imName = the name the owner's phone shows on I&M messages, when it isn't one of the usual ones. */
export function bankOf(sender, imName = '') {
  const s = String(sender ?? '').trim();
  if (/^m-?pesa$/i.test(s)) return 'mpesa';
  if (!/[a-z]/i.test(s)) return '';
  if (/^(im|iandm|inm)(bank[a-z]*)?$/.test(plain(s))) return 'im';
  return imName && plain(s) === plain(imName) ? 'im' : '';
}
