// Sends the app's own emails (password codes) through an ordinary mailbox, set with the SMTP_ settings.
import nodemailer from 'nodemailer';
import { BUSINESS } from './logic.js';

/** Returns send({ to, subject, text }), or null while the mailbox isn't set up. */
export function mailerFromEnv(env = process.env) {
  const { SMTP_HOST: host, SMTP_USER: user, SMTP_PASS: pass } = env;
  if (!host || !user || !pass) return null;
  const port = Number(env.SMTP_PORT) || 587;
  const transport = nodemailer.createTransport({
    host, port,
    secure: port === 465,      // 465 is encrypted from the start; other ports must switch to TLS before the password is sent
    requireTLS: port !== 465,
    auth: { user, pass },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  });
  return ({ to, subject, text }) => transport.sendMail({
    from: { name: BUSINESS.name, address: user },
    to: { name: '', address: to },
    subject, text,
  });
}
