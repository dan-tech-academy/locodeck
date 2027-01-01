// Email the instance sends, through Cloudflare Email Sending
// (https://developers.cloudflare.com/email-service/). It is off until the instance has both the
// EMAIL binding (send_email in wrangler.jsonc) and EMAIL_FROM, an address on a domain that is set up
// for sending in the same Cloudflare account. It sends password reset links, login codes, comments to the
// people they name or answer, a few emails that help somebody start (worker/guide-emails.ts), and a summary to
// whoever runs the instance (worker/summary.ts), nothing else.

import { formatter, language, numberLocale, rich, t } from "../public/js/i18n.js";
import { directionOf } from "../public/js/languages.js";
import { raw } from "../public/js/ui/markup.js";
import type { Bindings, EmailSender } from "./types.ts";
import { EMAIL_RE, cleanName } from "./util.ts";

const SENDER_NAME = "locodeck";

// `replyTo` is where answers go, when that is another address than the one the email comes from
export type Mailer = { sender: EmailSender; from: { email: string; name: string }; replyTo?: string };
// without `html` it is plain text, like one that somebody wrote by hand
export type Email = { subject: string; text: string; html?: string; headers?: Record<string, string> };

export function mailer(env: Bindings, address = env.EMAIL_FROM): Mailer | null {
  const email = String(address ?? "").trim();
  if (!env.EMAIL || !EMAIL_RE.test(email)) return null;
  return { sender: env.EMAIL, from: { email, name: SENDER_NAME } };
}

// Sends one email. A failure throws the binding's error, whose `code` (such as
// E_SENDER_DOMAIN_NOT_AVAILABLE) says what is wrong.
export async function sendEmail(mail: Mailer, to: string, email: Email): Promise<void> {
  await mail.sender.send({ to, from: mail.from, ...(mail.replyTo ? { replyTo: mail.replyTo } : {}), ...email });
}

// Errors that are not about who gets the email and say that Cloudflare did not take it, so that it can be sent
// again (https://developers.cloudflare.com/email-service/api/send-emails/workers-api/#error-codes).
const NOT_TAKEN = new Set([
  "E_RATE_LIMIT_EXCEEDED",
  "E_DAILY_LIMIT_EXCEEDED",
  "E_EMAIL_SENDING_NOT_READY",
  "E_SENDER_NOT_VERIFIED",
  "E_SENDER_DOMAIN_NOT_AVAILABLE",
  "E_SENDER_DOMAIN_NOT_CONFIGURED",
  "E_ACCOUNT_SUSPENDED",
]);
// Cloudflare names these for what went wrong on its own side or on the way, so the email may have gone out.
const MAY_BE_OUT = new Set(["E_INTERNAL_SERVER_ERROR", "E_DELIVERY_FAILED"]);
/**
 * What to note of an error of sendEmail, never an address. `refused` is whether the email surely did not go out,
 * and `notTaken` whether that is also not about its words or who gets it, so that the same one may pass later.
 */
export function sendingError(e: unknown): { code: string; refused: boolean; notTaken: boolean } {
  const code = e !== null && typeof e === "object" && "code" in e ? String(e.code) : e instanceof Error ? e.name : "unknown";
  return { code, refused: code.startsWith("E_") && !MAY_BE_OUT.has(code), notTaken: NOT_TAKEN.has(code) };
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const button = (url: string, label: string) =>
  `<p style="margin:0 0 28px"><a href="${escapeHtml(url)}" style="display:inline-block;padding:16px 28px;background:#0056e9;color:#ffffff;font-weight:700;text-decoration:none;border-radius:999px">${escapeHtml(label)}</a></p>`;

// One press in the mail program turns the emails off, without a sign-in (RFC 8058). Cloudflare takes an https
// address only, which a local instance has not.
const offHeaders = (off: string): Pick<Email, "headers"> =>
  off.startsWith("https://") ? { headers: { "List-Unsubscribe": `<${off}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } } : {};

// What every email looks like: a heading, what it brings, and a note in smaller words. Those about an account
// name no one: its name is whatever the person who signed up typed, and they may have signed up with someone
// else's address. `body` and `note` are markup. An email is in the language that is spoken while it is made:
// inLanguage() in worker/i18n.ts.
const page = ({ subject, heading, body, note }: { subject: string; heading: string; body: string; note: string }) => `<!doctype html>
<html lang="${language()}" dir="${directionOf(language())}">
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
  const subject = t("reset.subject");
  const note = t("reset.note");
  return {
    subject,
    text: `${t("reset.text")}\n\n${url}\n\n${note}\n`,
    html: page({
      subject,
      heading: t("reset.heading"),
      body: button(url, t("reset.button")),
      note: escapeHtml(note),
    }),
  };
}

// A login code. It stands in the subject too, where a phone shows it without opening the email, and in
// one piece, so that a tap selects all of it.
export function codeEmail(code: string): Email {
  const subject = t("code.subject", { code });
  const note = t("code.note");
  return {
    subject,
    text: `${t("code.text")}\n\n${code}\n\n${note}\n`,
    html: page({
      subject,
      heading: t("code.heading"),
      body: `<p style="margin:0 0 28px;font-size:40px;line-height:1.2;font-weight:800;letter-spacing:6px">${code}</p>`,
      note: escapeHtml(note),
    }),
  };
}

export type CommentInEmail = {
  kind: "mention" | "reply";
  // who wrote it, by name or as the key of a text, and the text with the names in it
  by: string | { unnamed: string };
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
  const shown = comments.slice(0, COMMENTS_SHOWN).map((c) => {
    const names = { by: typeof c.by === "string" ? shortName(c.by) : t(c.by.unnamed), key: shortName(c.key), language: c.language, project: shortName(c.project) };
    const says = `comments.${c.kind}${c.language ? "In" : ""}`;
    const bold = (name: string) => raw(`<b>${escapeHtml(name)}</b>`);
    return { ...c, ...names, says: t(says, names), saysBold: rich(says, { ...names, by: bold(names.by), key: bold(names.key) }), lines: c.text.split("\n") };
  });
  const [first] = shown;
  const named = first.kind === "mention";
  const subject = comments.length > 1 ? t("comments.many", { n: comments.length }) : t(named ? "comments.named" : "comments.answered", { key: first.key });
  const more = comments.length - shown.length;
  const rest = more ? t("comments.more", { n: more }) : "";
  const why = t("comments.why");
  const open = t("comments.open");
  return {
    subject,
    text: `${[
      ...shown.map((c) => `${c.says}:\n\n${c.lines.map((line) => `> ${line}`).join("\n")}\n\n${open}: ${c.url}`),
      ...(rest ? [rest] : []),
      `${why} ${t("comments.offText")}\n${off}`,
    ].join("\n\n\n")}\n`,
    html: page({
      subject,
      heading: t(comments.length > 1 ? "comments.manyHeading" : named ? "comments.namedHeading" : "comments.answeredHeading"),
      body: [
        ...shown.map(
          (c) => `<p style="margin:0 0 12px">${c.saysBold}</p>
<blockquote dir="auto" style="margin:0 0 16px;padding:14px 18px;background:#f1f0f9;border-radius:18px;overflow-wrap:anywhere">${c.lines.map(escapeHtml).join("<br>")}</blockquote>
<p style="margin:0 0 32px"><a href="${escapeHtml(c.url)}" style="display:inline-block;padding:12px 22px;background:#0056e9;color:#ffffff;font-weight:700;text-decoration:none;border-radius:999px">${escapeHtml(open)}</a></p>`,
        ),
        ...(rest ? [`<p style="margin:0 0 28px">${escapeHtml(rest)}</p>`] : []),
      ].join("\n"),
      note: `${escapeHtml(why)} <a href="${escapeHtml(off)}" style="color:#55596a">${escapeHtml(t("comments.off"))}</a>`,
    }),
    ...offHeaders(off),
  };
}

// ---------- to help somebody start ----------

function guideEmail({ subject, heading, says, open, url, off }: { subject: string; heading: string; says: string; open: string; url: string; off: string }): Email {
  const why = t("guide.why");
  const stop = t("guide.off");
  return {
    subject,
    text: `${heading}\n\n${says}\n\n${open}:\n${url}\n\n${why} ${stop}:\n${off}\n`,
    html: page({
      subject,
      heading,
      body: `<p style="margin:0 0 28px">${escapeHtml(says)}</p>\n${button(url, open)}`,
      note: `${escapeHtml(why)} <a href="${escapeHtml(off)}" style="color:#55596a">${escapeHtml(stop)}</a>`,
    }),
    ...offHeaders(off),
  };
}

/** To somebody without a string, in their newest project or, without one, where they make it. */
export function startEmail({ project, url, off }: { project: string | null; url: string; off: string }): Email {
  const name = project === null ? null : shortName(project);
  return guideEmail({
    subject: name === null ? t("guide.start.newSubject") : t("guide.start.subject", { project: name }),
    heading: t("guide.start.heading"),
    says: t("guide.start.text"),
    open: name === null ? t("guide.start.newButton") : t("guide.start.button", { project: name }),
    url,
    off,
  });
}

/** To somebody with strings and no translation. `cost` is what one language takes and what they have, where credits count. */
export function languageEmail({ strings, cost, url, off }: { strings: number; cost: { words: number; credits: number } | null; url: string; off: string }): Email {
  return guideEmail({
    subject: t("guide.language.subject", { n: strings }),
    heading: t("guide.language.heading"),
    says: cost ? t("guide.language.text", cost) : t("guide.language.free"),
    open: t("guide.language.button"),
    url,
    off,
  });
}

/** A question from a person, in words alone, as they would write it. */
export function stuckEmail({ name, off }: { name: string; off: string }): Email {
  return {
    subject: t("guide.stuck.subject"),
    text: `${t("guide.stuck.hello", { name })}\n\n${t("guide.stuck.ask")}\n\n${t("guide.stuck.last")}\n\n${t("guide.off")}:\n${off}\n`,
    ...offHeaders(off),
  };
}

// ---------- to whoever runs the instance ----------

export type SummaryRow = { label: string; n: number; change: number };
export type SummaryInEmail = {
  day: string;
  newPeople: number;
  rows: SummaryRow[];
  people: { email: string; strings: number }[];
  emails: { sent: number; failed: number; off: number } | null;
};

export function summaryEmail({ day, newPeople, rows, people, emails }: SummaryInEmail): Email {
  const subject = t("summary.subject", { day, n: newPeople, write: people.length });
  const heading = t("summary.heading", { n: newPeople });
  const figures = rows.map(({ label, n, change }): [string, string] => [
    t(label),
    change > 0 ? t("summary.more", { n, more: change }) : change < 0 ? t("summary.fewer", { n, fewer: -change }) : formatter(Intl.NumberFormat, numberLocale()).format(n),
  ]);
  const write = people.map(({ email, strings }): [string, string] => [email, t("summary.strings", { n: strings })]);
  const told = emails ? t("summary.emails", emails) : "";
  const lines = (pairs: [string, string][]) => pairs.map(([name, value]) => `${name}: ${value}`).join("\n");
  const table = (pairs: [string, string][]) =>
    `<table role="presentation" style="width:100%;margin:0 0 28px;border-collapse:collapse">${pairs
      .map(
        ([name, value]) =>
          `<tr><td style="padding:6px 16px 6px 0;overflow-wrap:anywhere">${escapeHtml(name)}</td><td style="padding:6px 0;text-align:end;white-space:nowrap;font-weight:700">${escapeHtml(value)}</td></tr>`,
      )
      .join("")}</table>`;
  return {
    subject,
    text: `${[heading, lines(figures), ...(write.length ? [`${t("summary.write")}:\n${lines(write)}`] : []), ...(told ? [told] : [])].join("\n\n")}\n`,
    html: page({
      subject,
      heading,
      body: `${table(figures)}${write.length ? `\n<h2 style="margin:0 0 12px;font-size:18px">${escapeHtml(t("summary.write"))}</h2>\n${table(write)}` : ""}`,
      note: escapeHtml(told),
    }),
  };
}
