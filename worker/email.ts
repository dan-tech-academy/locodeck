// Email the instance sends, through Cloudflare Email Sending
// (https://developers.cloudflare.com/email-service/). It is off until the instance has both the
// EMAIL binding (send_email in wrangler.jsonc) and EMAIL_FROM, an address on a domain that is set up
// for sending in the same Cloudflare account. It sends password reset links and login codes, nothing else.

import type { Bindings, EmailSender } from "./types.ts";
import { EMAIL_RE } from "./util.ts";

const SENDER_NAME = "locodeck";

export type Mailer = { sender: EmailSender; from: { email: string; name: string } };
export type Email = { subject: string; text: string; html: string };

export function mailer(env: Bindings): Mailer | null {
  const email = String(env.EMAIL_FROM ?? "").trim();
  if (!env.EMAIL || !EMAIL_RE.test(email)) return null;
  return { sender: env.EMAIL, from: { email, name: SENDER_NAME } };
}

// Sends one email. A failure throws the binding's error, whose `code` (such as
// E_SENDER_DOMAIN_NOT_AVAILABLE) says what is wrong.
export async function sendEmail(mail: Mailer, to: string, email: Email): Promise<void> {
  await mail.sender.send({ to, from: mail.from, ...email });
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

// What every email looks like: a heading, what it brings, and a note in smaller words. It names no
// one: an account's name is whatever the person who signed up typed, and they may have signed up with
// someone else's address. `body` is markup.
const page = ({ subject, heading, body, note }: { subject: string; heading: string; body: string; note: string }) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${subject}</title></head>
<body style="margin:0;padding:32px 20px;background:#f1f0f9;color:#1a1f30;font:16px/1.5 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif">
<div style="max-width:440px;margin:0 auto;padding:36px 32px;background:#ffffff;border-radius:32px">
<h1 style="margin:0 0 24px;font-size:28px;line-height:1.15">${heading}</h1>
${body}
<p style="margin:0;color:#55596a">${note}</p>
</div>
</body>
</html>
`;

export function resetEmail(url: string): Email {
  const subject = "Choose a new locodeck password";
  const note = "The link works once, for one hour. Not you? Ignore this email and nothing changes.";
  return {
    subject,
    text: `Choose a new password for your locodeck account:\n\n${url}\n\n${note}\n`,
    html: page({
      subject,
      heading: "Choose a new password",
      body: `<p style="margin:0 0 28px"><a href="${escapeHtml(url)}" style="display:inline-block;padding:16px 28px;background:#0056e9;color:#ffffff;font-weight:700;text-decoration:none;border-radius:999px">Set password</a></p>`,
      note,
    }),
  };
}

// A login code. It stands in the subject too, where a phone shows it without opening the email, and in
// one piece, so that a tap selects all of it.
export function codeEmail(code: string): Email {
  const subject = `${code} is your locodeck code`;
  const note = "The code works once, for 10 minutes. Never give it to anyone. Not you? Ignore this email and nothing changes.";
  return {
    subject,
    text: `Your code to get into locodeck:\n\n${code}\n\n${note}\n`,
    html: page({
      subject,
      heading: "Your code",
      body: `<p style="margin:0 0 28px;font-size:40px;line-height:1.2;font-weight:800;letter-spacing:6px">${code}</p>`,
      note,
    }),
  };
}
