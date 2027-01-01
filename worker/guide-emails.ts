// Emails that help somebody start: to people who signed up and have no string yet, or no translation. Each goes
// to them once at most, and a first translation ends them.
//
// They are off until the instance has GUIDE_EMAIL_FROM, GUIDE_EMAILS_SINCE and SITE_URL. Only accounts made since
// then get them, as the privacy policy said something else to those before.
//
// The hourly job sends them. An email has its row in guide_emails before it goes out, and goes out again only after
// an error that says for certain that it did not. So one that broke off midway may never arrive, and none arrives
// twice.
import { languageEmail, mailer, sendEmail, startEmail, stuckEmail, type Mailer } from "./email.ts";
import { inLanguage } from "./i18n.ts";
import { addToday, guideEmailLimit, recordWrites } from "./limits.ts";
import { billingEnabled, creditsLeft, getAccountPlan } from "./plans.ts";
import { siteOf, webAddress } from "./site.ts";
import { inList, raw, sql, type Sql } from "./sql.ts";
import type { Bindings } from "./types.ts";
import { isoAt, randomSecret } from "./util.ts";

const TIME = /^\d{4}-\d{2}-\d{2}(t\d{2}:\d{2}(:\d{2}(\.\d+)?)?(z|[+-]\d{2}:\d{2}))?$/i;

export type GuideMailer = Mailer & {
  // accounts made before it get none
  since: string;
  // where the links lead, since the hourly job has no request to take an address from
  origin: string;
};

/** What the emails that help somebody start need, or null on an instance that sends none. */
export function guideMailer(env: Bindings): GuideMailer | null {
  // An address of their own. Cloudflare stops sending to whoever marks an email as spam by the domain it came
  // from, and a login code still has to reach them.
  const mail = mailer(env, env.GUIDE_EMAIL_FROM ?? "");
  const time = String(env.GUIDE_EMAILS_SINCE ?? "").trim();
  // Date.parse makes some time out of almost anything, and an early one would write to people from before
  const since = TIME.test(time) ? Date.parse(time) : NaN;
  const address = webAddress(env.SITE_URL);
  if (!mail || Number.isNaN(since) || address?.protocol !== "https:" || guideEmailLimit(env) === 0) return null;
  return { ...mail, replyTo: siteOf(env)?.contact ?? undefined, since: isoAt(since), origin: address.origin };
}

/**
 * Whether the address of the user `u` is known to be theirs. Somebody showed that they read its mail, or the
 * account was made with Google or GitHub, which vouch for the address: only such an account has neither that nor
 * a password.
 */
export const provenAddress: Sql = raw("(u.email_confirmed_at IS NOT NULL OR u.password_hash = '')");

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const STUCK_DAYS = 7;
// whoever is here for longer is not new any more
const NEW_DAYS = 14;

// emails that go out side by side, and how often a run goes on with the next ones
const PEOPLE_AT_ONCE = 10;
const ROUNDS = 10;
const METRIC = "guide_emails";

// Errors of Cloudflare that are not about the person and say that it did not take the email: the next run tries
// again, for a day. After any other, such as a connection that broke, the email may be on its way.
const NOT_TAKEN = new Set([
  "E_RATE_LIMIT_EXCEEDED",
  "E_DAILY_LIMIT_EXCEEDED",
  "E_EMAIL_SENDING_NOT_READY",
  "E_SENDER_NOT_VERIFIED",
  "E_SENDER_DOMAIN_NOT_AVAILABLE",
  "E_SENDER_DOMAIN_NOT_CONFIGURED",
  "E_ACCOUNT_SUSPENDED",
]);
const TRIES = 24;

type Kind = "start" | "language" | "stuck";
type Due = { id: string; kind: Kind };

// Whether the project `p` has a translation, in the trash or not.
const translated = raw(`(EXISTS (SELECT 1 FROM languages l JOIN translations t ON t.language_id = l.id AND t.text <> ''
    WHERE l.project_id = p.id AND l.is_base = 0)
  OR EXISTS (SELECT 1 FROM trashed_keys k JOIN trashed_translations t ON t.key_id = k.id AND t.text <> ''
    JOIN languages l ON l.id = t.language_id AND l.is_base = 0 WHERE k.project_id = p.id))`);

/** Before something of a project is deleted for good: remembers that its owner had a translation. */
export const noteTranslated = (projectId: string): Sql =>
  sql`UPDATE users SET translated_at = ${isoAt(Date.now())} WHERE translated_at IS NULL
    AND id IN (SELECT p.owner_id FROM projects p WHERE p.id = ${projectId} AND ${translated})`;

const newSince = (since: string, now: number): Sql => sql`u.created_at >= ${since} AND u.created_at > ${isoAt(now - NEW_DAYS * DAY_MS)}`;

// The same for everybody who is new.
const noteNewcomers = (since: string, now: number): Sql =>
  sql`UPDATE users AS u SET translated_at = ${isoAt(now)} WHERE ${newSince(since, now)} AND u.translated_at IS NULL
    AND EXISTS (SELECT 1 FROM projects p WHERE p.owner_id = u.id AND ${translated})`;

// Who is to get which email now. Members of a team have somebody who shows them around.
function dueNow(since: string, now: number, signed: boolean): Sql {
  const dayAgo = isoAt(now - DAY_MS);
  const open = (kind: Kind) => sql`NOT EXISTS (SELECT 1 FROM guide_emails g WHERE g.user_id = n.id AND g.kind = ${kind} AND g.again = 0)`;
  return sql`WITH newcomers AS (
      SELECT u.id, u.created_at FROM users u LEFT JOIN notification_settings s ON s.user_id = u.id
      WHERE ${newSince(since, now)} AND u.created_at <= ${dayAgo} AND ${provenAddress}
        AND u.translated_at IS NULL AND s.guide_off_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM team_members m WHERE m.user_id = u.id)
        -- the last one is the last, and so is one that failed for good. No two come within a day, and one that is
        -- to be tried again waits for the next run
        AND NOT EXISTS (SELECT 1 FROM guide_emails g WHERE g.user_id = u.id AND CASE g.again
          WHEN 0 THEN g.kind = 'stuck' OR g.error IS NOT NULL OR g.sent_at > ${dayAgo}
          ELSE g.sent_at > ${isoAt(now - HOUR_MS / 2)} END)
    ), due AS (
      SELECT n.id, n.created_at, CASE
        WHEN EXISTS (SELECT 1 FROM projects p JOIN keys k ON k.project_id = p.id WHERE p.owner_id = n.id) THEN
          CASE WHEN ${open("language")} AND EXISTS (SELECT 1 FROM projects p JOIN keys k ON k.project_id = p.id
            WHERE p.owner_id = n.id AND k.created_at <= ${dayAgo}) THEN 'language' END
        -- they had strings, which are in the trash now
        WHEN EXISTS (SELECT 1 FROM projects p JOIN trashed_keys k ON k.project_id = p.id WHERE p.owner_id = n.id) THEN NULL
        WHEN EXISTS (SELECT 1 FROM projects p WHERE p.owner_id = n.id AND p.created_at > ${dayAgo}) THEN NULL
        -- or went with their project
        WHEN EXISTS (SELECT 1 FROM guide_emails g WHERE g.user_id = n.id AND g.kind = 'language') THEN NULL
        WHEN ${open("start")} THEN 'start'
        WHEN ${Number(signed)} AND n.created_at <= ${isoAt(now - STUCK_DAYS * DAY_MS)} AND ${open("stuck")} THEN 'stuck'
      END AS kind FROM newcomers n
    )
    SELECT id, kind FROM due WHERE kind IS NOT NULL ORDER BY created_at, id LIMIT ${PEOPLE_AT_ONCE}`;
}

/** Hourly (the scheduled handler in index.ts). Returns how many went out. */
export async function sendGuideEmails(env: Bindings, now = Date.now()): Promise<number> {
  const mail = guideMailer(env);
  if (mail) await noteNewcomers(mail.since, now).on(env.DB).run();
  let sent = 0;
  for (let round = 0; mail && round < ROUNDS; round++) {
    const done = await sendRound(env, mail, now);
    sent += done.sent;
    if (done.allowed < PEOPLE_AT_ONCE) break;
  }
  return sent;
}

type Person = { id: string; email: string; language: string | null; unsubscribe: string };
type Project = { owner_id: string; slug: string; name: string; strings: number; words: number | null };

async function sendRound(env: Bindings, mail: GuideMailer, now: number): Promise<{ allowed: number; sent: number }> {
  const db = env.DB;
  const at = new Date(now);
  const name = String(env.GUIDE_EMAIL_NAME ?? "").trim();
  const due = (await dueNow(mail.since, now, name !== "").on(db).all<Due>()).results;
  if (!due.length) return { allowed: 0, sent: 0 };
  // counted before they go out, so runs at the same time cannot pass the limit together
  const total = [{ metric: METRIC, limit: guideEmailLimit(env) }];
  const counted = await db.batch(due.map(() => addToday(db, total, 1, at)));
  const allowed = due.filter((_, i) => counted[i].results.length > 0);
  if (allowed.length < due.length) {
    console.warn(JSON.stringify({ level: "warn", message: "some new people wait for their email until tomorrow: those of today are used up (GUIDE_EMAIL_DAILY_LIMIT)" }));
  }
  if (!allowed.length) return { allowed: 0, sent: 0 };

  const ids = inList(allowed.map(({ id }) => id));
  const [, taken, people, projects] = await db.batch([
    // the secret of their link, for those who get their first email
    sql`INSERT INTO notification_settings (user_id, unsubscribe)
      SELECT u.id, json_extract(j.value, '$[1]') FROM json_each(${JSON.stringify(allowed.map(({ id }) => [id, randomSecret()]))}) j
        JOIN users u ON u.id = json_extract(j.value, '$[0]') WHERE true
      ON CONFLICT (user_id) DO UPDATE SET unsubscribe = excluded.unsubscribe WHERE unsubscribe IS NULL`.on(db),
    // not for whoever turned them off a moment ago, and none that another run has taken
    sql`INSERT INTO guide_emails (user_id, kind, sent_at)
      SELECT s.user_id, json_extract(j.value, '$.kind'), ${isoAt(now)} FROM json_each(${JSON.stringify(allowed)}) j
        JOIN notification_settings s ON s.user_id = json_extract(j.value, '$.id') WHERE s.guide_off_at IS NULL
      ON CONFLICT (user_id, kind) DO UPDATE SET sent_at = excluded.sent_at, error = NULL, again = 0, tries = tries + 1 WHERE again = 1
      RETURNING user_id AS id`.on(db),
    sql`SELECT u.id, u.email, u.language, s.unsubscribe FROM users u JOIN notification_settings s ON s.user_id = u.id WHERE u.id IN ${ids}`.on(db),
    // the one with the most strings first, and of those without any the newest
    sql`SELECT p.owner_id, p.slug, p.name, (SELECT COUNT(*) FROM keys k WHERE k.project_id = p.id) AS strings,
        (SELECT SUM(t.words) FROM languages l JOIN translations t ON t.language_id = l.id WHERE l.project_id = p.id AND l.is_base = 1) AS words
      FROM projects p WHERE p.owner_id IN ${ids} ORDER BY strings DESC, p.created_at DESC`.on(db),
  ]);
  const going = allowed.filter(({ id }) => (taken.results as { id: string }[]).some((row) => row.id === id));

  const sent = await Promise.all(
    going.map(async ({ id, kind }) => {
      let handedOver = false;
      try {
        const person = (people.results as Person[]).find((row) => row.id === id)!;
        const project = (projects.results as Project[]).find((row) => row.owner_id === id);
        const url = `${mail.origin}/#${project ? `/p/${encodeURIComponent(project.slug)}` : "/projects/new"}`;
        const off = `${mail.origin}/v1/notifications/unsubscribe?emails=guide&t=${person.unsubscribe}`;
        const cost = kind === "language" && project ? await costOf(env, id, project, at) : null;
        const email = await inLanguage(env, "emails", person.language, () => {
          if (kind === "stuck") return stuckEmail({ name, off });
          if (kind === "start") return startEmail({ project: project?.name ?? null, url, off });
          return languageEmail({ strings: project?.strings ?? 0, cost, url, off });
        });
        handedOver = true;
        await sendEmail(mail, person.email, email);
        return 1;
      } catch (e) {
        // never an address
        const code = e !== null && typeof e === "object" && "code" in e ? String(e.code) : e instanceof Error ? e.name : "unknown";
        console.error(JSON.stringify({ level: "error", message: "an email that helps somebody start could not be sent", kind, code }));
        const again = !handedOver || NOT_TAKEN.has(code);
        await sql`UPDATE guide_emails SET error = ${code}, again = ${Number(again)} AND tries < ${TRIES} WHERE user_id = ${id} AND kind = ${kind}`.on(db).run();
        return 0;
      }
    }),
  );
  const gone = sent.reduce<number>((n, one) => n + one, 0);
  await recordWrites(db, [METRIC], gone - allowed.length, at);
  return { allowed: allowed.length, sent: gone };
}

// What one more language takes of their credits. Null where credits do not count, and while the words are not counted yet.
async function costOf(env: Bindings, userId: string, { words }: Project, now: Date): Promise<{ words: number; credits: number } | null> {
  if (!billingEnabled(env) || !words) return null;
  const credits = creditsLeft(await getAccountPlan(env.DB, env, userId, now));
  return Number.isFinite(credits) ? { words, credits } : null;
}
