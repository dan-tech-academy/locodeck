// Email the instance sends, through Cloudflare Email Sending
// (https://developers.cloudflare.com/email-service/). It is off until the instance has both the
// EMAIL binding (send_email in wrangler.jsonc) and EMAIL_FROM, an address on a domain that is set up
// for sending in the same Cloudflare account. It sends password reset links, login codes, and comments to the
// people they name or answer, nothing else.

import type { Bindings, EmailSender } from "./types.ts";
import { EMAIL_RE, cleanName } from "./util.ts";

const SENDER_NAME = "locodeck";

export type Mailer = { sender: EmailSender; from: { email: string; name: string } };
export type Email = { subject: string; text: string; html: string; headers?: Record<string, string> };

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

// What every email looks like: a heading, what it brings, and a note in smaller words. Those about an account
// name no one: its name is whatever the person who signed up typed, and they may have signed up with someone
// else's address. `body` and `note` are markup.
const page = ({ subject, heading, body, note }: { subject: string; heading: string; body: string; note: string }) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:32px 20px;background:#f1f0f9;color:#1a1f30;font:16px/1.5 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif">
<div style="max-width:440px;margin:0 auto;padding:36px 32px;background:#ffffff;border-radius:32px">
<h1 style="margin:0 0 24px;font-size:28px;line-height:1.15">${escapeHtml(heading)}</h1>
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

export type CommentInEmail = {
  kind: "mention" | "reply";
  // who wrote it, and the text with the names in it
  by: string;
  text: string;
  project: string;
  key: string;
  language: string | null;
  // where it opens in the dashboard
  url: string;
};

const NAME_LENGTH = 60;
/** A name of a person, a project or a string for an email. It is what somebody typed, so it is one line and not long. */
export function shortName(name: string): string {
  const letters = [...cleanName(name, "?")];
  return letters.length > NAME_LENGTH ? `${letters.slice(0, NAME_LENGTH - 1).join("").trimEnd()}…` : letters.join("");
}

// comments an email shows; it says how many more there are
const COMMENTS_SHOWN = 10;

/**
 * What people wrote to somebody. All that they typed goes in as text: no markup, no link made from it, and
 * in the text form each line of a comment has a mark in front, so that it cannot pass for the email's own
 * words. `off` is the link that turns these emails off, which mail programs show as a button of theirs.
 */
export function commentsEmail(comments: CommentInEmail[], off: string): Email {
  const shown = comments.slice(0, COMMENTS_SHOWN).map((c) => ({
    ...c,
    by: shortName(c.by),
    did: c.kind === "mention" ? "named you" : "answered you",
    key: shortName(c.key),
    where: `${c.language ? ` (${c.language})` : ""} in ${shortName(c.project)}`,
    lines: c.text.split("\n"),
  }));
  const [first] = shown;
  const subject =
    comments.length > 1
      ? `${comments.length} new comments for you`
      : first.kind === "mention"
        ? `You were named in a comment on ${first.key}`
        : `A new answer on ${first.key}`;
  const more = comments.length - shown.length;
  const rest = more ? `${more} more ${more === 1 ? "comment is" : "comments are"} waiting in locodeck.` : "";
  const why = "You get this because somebody named you or answered you in a project you are in.";
  return {
    subject,
    text: `${[
      ...shown.map((c) => `${c.by} ${c.did} on ${c.key}${c.where}:\n\n${c.lines.map((line) => `> ${line}`).join("\n")}\n\nOpen it: ${c.url}`),
      ...(rest ? [rest] : []),
      `${why} Turn these emails off, without signing in:\n${off}`,
    ].join("\n\n\n")}\n`,
    html: page({
      subject,
      heading: comments.length > 1 ? "New comments for you" : first.kind === "mention" ? "You were named" : "A new answer",
      body: [
        ...shown.map(
          (c) => `<p style="margin:0 0 12px"><b>${escapeHtml(c.by)}</b> ${c.did} on <b>${escapeHtml(c.key)}</b>${escapeHtml(c.where)}</p>
<blockquote dir="auto" style="margin:0 0 16px;padding:14px 18px;background:#f1f0f9;border-radius:18px;overflow-wrap:anywhere">${c.lines.map(escapeHtml).join("<br>")}</blockquote>
<p style="margin:0 0 32px"><a href="${escapeHtml(c.url)}" style="display:inline-block;padding:12px 22px;background:#0056e9;color:#ffffff;font-weight:700;text-decoration:none;border-radius:999px">Open it</a></p>`,
        ),
        ...(rest ? [`<p style="margin:0 0 28px">${rest}</p>`] : []),
      ].join("\n"),
      note: `${why} <a href="${escapeHtml(off)}" style="color:#55596a">Turn these emails off</a>`,
    }),
    // One press in the mail program, without a sign-in (RFC 8058). Cloudflare takes an https address only,
    // which a local instance has not.
    ...(off.startsWith("https://") ? { headers: { "List-Unsubscribe": `<${off}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } } : {}),
  };
}
