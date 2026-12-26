// Emails to people who are named or answered in a comment (worker/notifications.ts).
//
// A Worker has no clock of its own between the runs of its hourly job. So the request that wrote a comment
// stays after its answer, waits for EMAIL_DELAY_MS and sends what is due, and what came for the same person
// meanwhile goes into the same email. Whoever comes first takes the lines of a person out of the table, so
// several requests that wake up at once send one email.
//
// What can be lost: when Cloudflare ends the request while it waits, the email goes out with the next
// comment on the instance or with the hourly job, up to an hour late. When it ends it in the moment between
// taking the lines and sending, that email never goes out. The other order would send some emails twice. The
// bell has every line in either case, and it is the bell that people are promised.
//
// Everything is looked at again when the email goes out: that the person can still open the project and wants
// the email, that nobody deleted the comment, and that they have not read it at the bell already.

import { COMMENTS, THERE, type PlacedRow } from "./comments.ts";
import { commentsEmail, sendEmail, shortName, type CommentInEmail, type Mailer } from "./email.ts";
import { inLanguage } from "./i18n.ts";
import { addToday, notificationEmailLimit, recordWrites } from "./limits.ts";
import { byView, peopleOf, written, type Reader } from "./mentions.ts";
import { EMAIL_DELAY_MS, commentMailer, openProjects, wantsEmail } from "./notifications.ts";
import { sql } from "./sql.ts";
import type { Bindings } from "./types.ts";
import { inBackground, isoAt, randomSecret } from "./util.ts";

// Emails one person gets per UTC day. What comes after is at the bell.
export const EMAILS_A_PERSON = 30;
// People that get their email at once, and how often a run goes on with the next ones: a request has to be
// done in the seconds it has left. Whoever is after them is still due.
const PEOPLE_AT_ONCE = 40;
const ROUNDS = 5;
// An email that could not be sent is tried again an hour later. After a day it is no news any more, also when
// the instance could not send email until then.
const RETRY_MS = 3_600_000;
const GIVE_UP_MS = 86_400_000;

/** After a comment that somebody is to hear of by email: sends what is due once the wait is over. */
export function emailSoon(c: { env: Bindings; executionCtx: { waitUntil(work: Promise<unknown>): void } }): void {
  const { env } = c;
  inBackground(
    c,
    new Promise((resolve) => setTimeout(resolve, EMAIL_DELAY_MS))
      .then(() => sendDueEmails(env))
      .catch((e: unknown) => failed("emails about comments wait for the hourly job", e)),
  );
}

// never an address, a name or what was written
const failed = (message: string, e: unknown) => {
  const code = e !== null && typeof e === "object" && "code" in e ? String(e.code) : null;
  console.error(JSON.stringify({ level: "error", message, code, error: e instanceof Error ? e.name : "unknown" }));
};

type Taken = { user_id: string; comment_id: string; email_origin: string };
type Row = PlacedRow & { reader_id: string; reader_language: string | null; email: string; unsubscribe: string; kind: "mention" | "reply" };

/**
 * Sends one email to each person for whom one is due, with everything there is to tell them. Also hourly (the
 * scheduled handler in index.ts), for what a request could not send. Returns how many went out.
 */
export async function sendDueEmails(env: Bindings, now = Date.now()): Promise<number> {
  const mail = commentMailer(env);
  let sent = 0;
  for (let round = 0; mail && round < ROUNDS; round++) {
    const done = await sendRound(env, mail, now);
    sent += done.sent;
    if (done.people < PEOPLE_AT_ONCE) break;
  }
  return sent;
}

async function sendRound(env: Bindings, mail: Mailer, now: number): Promise<{ people: number; sent: number }> {
  const db = env.DB;
  // the + keeps SQLite from reading the lines of everybody, which lie in the order it groups them by
  const taken = (
    await sql`UPDATE notifications SET email_at = NULL WHERE email_at IS NOT NULL AND user_id IN (
        SELECT user_id FROM notifications WHERE email_at <= ${isoAt(now)} GROUP BY +user_id ORDER BY MIN(email_at) LIMIT ${PEOPLE_AT_ONCE})
      RETURNING user_id, comment_id, email_origin`
      .on(db)
      .all<Taken>()
  ).results;
  const userIds = [...new Set(taken.map((t) => t.user_id))];
  const people = userIds.length;
  if (!people) return { people, sent: 0 };
  const lines = JSON.stringify(taken.map((t) => [t.user_id, t.comment_id]));
  const [, found] = await db.batch<Row>([
    // the secret of their link, for those who get their first email
    sql`INSERT INTO notification_settings (user_id, unsubscribe)
      SELECT u.id, json_extract(j.value, '$[1]') FROM json_each(${JSON.stringify(userIds.map((id) => [id, randomSecret()]))}) j
        JOIN users u ON u.id = json_extract(j.value, '$[0]') WHERE true
      ON CONFLICT (user_id) DO UPDATE SET unsubscribe = excluded.unsubscribe WHERE unsubscribe IS NULL`.on(db),
    sql`SELECT c.*, k.namespace, k.key, l.tag AS language, n.kind, u.id AS reader_id, u.email, u.language AS reader_language, s.unsubscribe
      FROM json_each(${lines}) j
      JOIN notifications n ON n.user_id = json_extract(j.value, '$[0]') AND n.comment_id = json_extract(j.value, '$[1]') AND n.read_at IS NULL
      JOIN users u ON u.id = n.user_id JOIN notification_settings s ON s.user_id = u.id, ${COMMENTS}
      WHERE c.id = n.comment_id AND ${THERE} AND ${wantsEmail("n.kind")} AND n.created_at > ${isoAt(now - GIVE_UP_MS)} ORDER BY n.created_at, n.comment_id`.on(db),
  ]);
  const open = new Map((await openProjects(env, userIds)).filter((p) => !p.muted).map((p) => [`${p.user_id} ${p.id}`, p]));
  const byProject = await peopleOf(db, [...new Set(found.results.map((row) => row.project_id))]);
  // the names in the text of a comment too
  for (const members of byProject.values()) for (const person of members.values()) person.name = shortName(person.name);

  const emails = userIds.flatMap((userId) => {
    const rows = found.results.filter((row) => row.reader_id === userId && open.has(`${userId} ${row.project_id}`));
    if (!rows.length) return [];
    const { email_origin: origin } = taken.findLast((t) => t.user_id === userId)!;
    const comments = rows.map((row): CommentInEmail => {
      const project = open.get(`${userId} ${row.project_id}`)!;
      const reader: Reader = { actor: { type: "user", userId, tokenId: "" }, people: byProject.get(row.project_id)! };
      const { type, name } = byView(row.actor_type, row.actor_id, row.actor_name, reader);
      return {
        kind: row.kind,
        by: name ?? { unnamed: type === "api_key" ? "comments.anApiKey" : "comments.somebody" },
        text: written(row, reader).text,
        project: project.name,
        key: row.key,
        language: row.language,
        url: stringUrl(origin, project.slug, row),
      };
    });
    return [{ userId, to: rows[0].email, language: rows[0].reader_language, ids: rows.map((row) => row.id), comments, off: `${origin}/v1/notifications/unsubscribe?t=${rows[0].unsubscribe}` }];
  });
  if (!emails.length) return { people, sent: 0 };

  // counted before they go out, so runs at the same time cannot pass a limit together
  const totals = (userId: string) => [
    { metric: "notification_emails", limit: notificationEmailLimit(env) },
    { metric: `notification_emails:user:${userId}`, limit: EMAILS_A_PERSON },
  ];
  const counted = await db.batch(emails.map(({ userId }) => addToday(db, totals(userId), 1)));
  const allowed = emails.filter((_, i) => counted[i].results.length > 0);
  if (allowed.length < emails.length) {
    const message = "some people were told of comments at the bell only: the emails they or the instance may get in a day are used up (NOTIFICATION_EMAIL_DAILY_LIMIT)";
    console.warn(JSON.stringify({ level: "warn", message, emails: emails.length - allowed.length }));
  }
  const sent = await Promise.all(
    allowed.map(async ({ userId, to, language, ids, comments, off }) => {
      try {
        await sendEmail(mail, to, await inLanguage(env, "emails", language, () => commentsEmail(comments, off)));
        return 1;
      } catch (e) {
        failed("an email about comments could not be sent", e);
        await recordWrites(db, totals(userId).map((t) => t.metric), -1);
        await sql`UPDATE notifications SET email_at = ${isoAt(now + RETRY_MS)}
          WHERE user_id = ${userId} AND comment_id IN (SELECT value FROM json_each(${JSON.stringify(ids)})) AND created_at > ${isoAt(now - GIVE_UP_MS)}`
          .on(db)
          .run();
        return 0;
      }
    }),
  );
  return { people, sent: sent.reduce<number>((n, one) => n + one, 0) };
}

// The string in the dashboard, opened in its language with the thread.
function stringUrl(origin: string, slug: string, row: PlacedRow): string {
  const query = new URLSearchParams({ q: row.key, open: row.namespace, ...(row.language ? { langs: row.language } : {}), thread: row.thread_id ?? row.id });
  return `${origin}/#/p/${encodeURIComponent(slug)}/translations?${query}`;
}
