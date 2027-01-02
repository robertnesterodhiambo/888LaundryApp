// WhatsApp messages through Mobile Sasa (docs.mobilesasa.com/whatsapp): new orders to the owner and the delivery person, "your laundry is ready" to customers.
// WhatsApp only lets a business start a chat with wording it has approved, so each message is a template with blanks.
import { BUSINESS } from './logic.js';

const API = 'https://api.mobilesasa.com/api/v1/whatsapp';
const CALL = `0${BUSINESS.phone.replace(/\D/g, '').slice(-9)}`.replace(/(\d{4})(\d{3})(\d{3})/, '$1 $2 $3');

/** The messages. WhatsApp approves the exact words, so a changed wording needs a new name (v2...). */
export const TEMPLATES = {
  pickup: {
    label: 'New pickup, to the delivery person', name: '888 new pickup v1',
    body: `New laundry pickup for ${BUSINESS.name}. Pickup time: {{1}}. Order: {{2}}. Address: {{3}}. Please collect it on time.`,
    examples: ['Mon 4 Jan 10:00', '040127-02', 'Zimmerman, Sunrise Apts, floor 3, door 12'],
  },
  new_order: {
    label: 'New order, to you', name: '888 new order v1',
    body: `New order {{1}} for ${BUSINESS.name}. Customer: {{2}}, phone {{3}}. Details: {{4}}. Open Orders in the staff app to see the rest.`,
    examples: ['040127-02', 'Amina', '0712 345 678', 'Pickup Mon 4 Jan 10:00, Zimmerman, Sunrise Apts, floor 3, door 12'],
  },
  ready_delivery: {
    label: 'Laundry ready, we deliver it', name: '888 ready for delivery v1',
    body: `Hello {{1}}, this is ${BUSINESS.name}. Your laundry, order {{2}}, is ready and we will bring it to you. Questions? Call ${CALL}.`,
    examples: ['Amina', '040127-02'], footer: `To stop these messages, call ${CALL}`,
  },
  ready_shop: {
    label: 'Laundry ready, customer collects it', name: '888 ready at shop v1',
    body: `Hello {{1}}, this is ${BUSINESS.name}. Your laundry, order {{2}}, is ready. You can collect it at our shop in ${BUSINESS.location}. Questions? Call ${CALL}.`,
    examples: ['Amina', '040127-02'], footer: `To stop these messages, call ${CALL}`,
  },
};

/** WhatsApp refuses line breaks, long gaps and its own formatting marks inside a blank, and an empty blank. */
const blank = (s) => String(s ?? '').replace(/[*_~`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || '-';
/** The company's own explanation, without anything that looks like a phone number or a key. */
const safe = (s) => String(s ?? '').replace(/mbs_\w+/g, '').replace(/\+?\d[\d\s]{7,}/g, '(number)').replace(/\s+/g, ' ').trim().slice(0, 160).replace(/[.\s]+$/, '');

/** Returns the WhatsApp client, or null without a token. "state" is what setup() and refresh() return; the app saves it. */
export function whatsappFromEnv(env = process.env, fetcher = fetch) {
  const token = env.SMS_TOKEN;
  if (!token) return null;

  async function call(method, path, body) {
    let res, data;
    try {
      res = await fetcher(API + path, {
        method, signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      data = await res.json().catch(() => ({}));
    } catch { throw new Error("Mobile Sasa's server didn't answer"); }
    if (res.status === 401) throw new Error('the Mobile Sasa token is wrong (SMS_TOKEN)');
    if (res.status === 403) throw new Error("the Mobile Sasa token isn't allowed to use WhatsApp. Create one that has the WhatsApp and the message permissions, and put it in SMS_TOKEN");
    if (!res.ok || data?.success !== true) {
      const why = data?.error?.message ?? data?.error ?? data?.message;
      throw new Error((typeof why === 'string' && safe(why)) || `Mobile Sasa refused it (code ${res.status})`);
    }
    return data.data ?? {};
  }

  /** Looks up which of our messages WhatsApp has approved. */
  async function refresh(state) {
    const { templates = [] } = await call('GET', `/accounts/${state.account}/templates`);
    const found = {};
    for (const [key, t] of Object.entries(TEMPLATES)) {
      const m = templates.find((x) => x.display_name === t.name && x.mine !== false);
      if (m) found[key] = { uuid: m.uuid, status: m.status, reason: safe(m.rejected_reason) };
    }
    return { ...state, templates: found };
  }

  return {
    refresh,
    /** Chooses the number to send from and sends the missing messages for approval. Safe to run again. */
    async setup() {
      const list = async () => (await call('GET', '/accounts')).accounts ?? [];
      // The shop's own number once it has one, else Mobile Sasa's shared number.
      let from = (await list()).find((a) => !a.is_platform && a.status);
      if (!from) {
        const shared = await call('GET', '/platform');
        if (!shared.joined) {
          if (!shared.available) throw new Error("Mobile Sasa's shared WhatsApp number isn't available right now");
          await call('POST', '/platform/join');
        }
        from = (await list()).find((a) => a.is_platform);
      }
      if (!from) throw new Error('Mobile Sasa shows no WhatsApp number for this account');
      const { utility } = await call('GET', '/pricing').catch(() => ({}));
      let state = await refresh({ account: from.uuid, shared: !!from.is_platform, price: Number(utility) || null });
      for (const [key, t] of Object.entries(TEMPLATES)) {
        if (state.templates[key]) continue;
        await call('POST', `/accounts/${from.uuid}/templates`, {
          display_name: t.name, category: 'UTILITY', language: 'en', body_text: t.body, body_examples: t.examples,
          ...(t.footer ? { footer_text: t.footer } : {}),
        });
      }
      return refresh(state);
    },
    async send(state, key, phone, params) {
      const r = await call('POST', '/send', { account_uuid: state.account, template_uuid: state.templates[key].uuid, recipients: [phone], params: params.map(blank) });
      if (!(Number(r.accepted) > 0)) throw new Error('WhatsApp refused this phone number');
    },
    /** Why a message to this phone, sent at or after "since", couldn't be delivered (for example no WhatsApp on that phone), or '' if nothing has failed. */
    async failed(state, phone, since) {
      const data = await call('GET', `/messages?account_uuid=${state.account}&status=failed&search=${phone.slice(-9)}`);
      const rows = Object.values(data).find(Array.isArray) ?? [];
      const m = rows.find((x) => x.status === 'failed' && Date.parse(x.created_at) >= since - 5000);
      return m ? safe(m.error) || "it couldn't be delivered to this phone" : '';
    },
  };
}
