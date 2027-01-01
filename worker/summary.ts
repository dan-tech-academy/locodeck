// What whoever runs the instance gets each morning: how many people get how far, and who may be worth a personal
// email. It has numbers and addresses, never a string. It is off until the instance has SUMMARY_TO.
import { dateLocale, formatter } from "../public/js/i18n.js";
import { mailer, sendEmail, sendingError, summaryEmail } from "./email.ts";
import { guideMailer, provenAddress } from "./guide-emails.ts";
import { inLanguage } from "./i18n.ts";
import { LIVE_SQL, billingEnabled } from "./plans.ts";
import { inList, raw, sql, type Sql } from "./sql.ts";
import type { Bindings } from "./types.ts";
import { EMAIL_RE, isoAt } from "./util.ts";

// 08:00 in Vietnam, where the hosted instance is run. An email that cannot be sent is tried again in the same hour,
// and so is one that Cloudflare ended while it was being made.
const HOUR_UTC = 1;
const TRY_EVERY_MINUTES = 10;
const MAKING_MS = 300_000;

const DAY_MS = 86_400_000;
// strings of somebody who means it
const MANY_STRINGS = 300;
// whoever does not fit is named the next day
const PEOPLE_NAMED = 20;

// Addresses that anybody can have, by how their domain begins, and those of schools. Any other is a company's.
const PERSONAL =
  /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|rocketmail|icloud|me|mac|aol|proton|protonmail|pm|gmx|web|mail|email|inbox|zoho|zohomail|yandex|ya|bk|list|qq|163|126|sina|naver|daum|hanmail|fastmail|hey|tuta|tutanota|tutamail|duck|privaterelay|users\.noreply)\./;
const SCHOOL = /(^|\.)(edu|ac)(\.[a-z]{2})?$/;
function isCompany(email: string): boolean {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  return !PERSONAL.test(domain) && !SCHOOL.test(domain);
}

type Totals = { signedUp: number; withProject: number; withStrings: number; withTranslation: number; returned: number; withPlan: number };
type Person = { id: string; email: string; strings: number };

// Nothing says in which time zone somebody is, so whoever used locodeck 12 hours after sign-up or later came back.
const countPeople = (without: Sql, since: string): Sql => sql`SELECT COUNT(*) AS signedUp,
    COALESCE(SUM(EXISTS (SELECT 1 FROM projects p WHERE p.owner_id = u.id)), 0) AS withProject,
    COALESCE(SUM(EXISTS (SELECT 1 FROM projects p JOIN keys k ON k.project_id = p.id WHERE p.owner_id = u.id)), 0) AS withStrings,
    COALESCE(SUM(EXISTS (SELECT 1 FROM projects p JOIN languages l ON l.project_id = p.id AND l.is_base = 0
      JOIN translations t ON t.language_id = l.id AND t.text <> '' WHERE p.owner_id = u.id)), 0) AS withTranslation,
    COALESCE(SUM(EXISTS (SELECT 1 FROM tokens t WHERE t.user_id = u.id AND julianday(t.last_used_at) >= julianday(u.created_at) + 0.5)), 0) AS returned,
    COALESCE(SUM(EXISTS (SELECT 1 FROM account_plans a WHERE a.user_id = u.id AND a.subscription_status IN ${raw(LIVE_SQL)})), 0) AS withPlan,
    COALESCE(SUM(u.created_at > ${since}), 0) AS newPeople
  FROM users u WHERE u.id NOT IN ${without}`;

/** Each minute (the scheduled handler in index.ts), and most of the time there is nothing to do. Returns whether it went out. */
export async function sendSummary(env: Bindings, now = Date.now()): Promise<boolean> {
  const at = new Date(now);
  if (at.getUTCHours() !== HOUR_UTC || at.getUTCMinutes() % TRY_EVERY_MINUTES) return false;
  const to = String(env.SUMMARY_TO ?? "").trim();
  const mail = mailer(env);
  if (!mail || !EMAIL_RE.test(to)) return false;
  const db = env.DB;
  const day = isoAt(now).slice(0, 10);
  const taken = await sql`INSERT INTO summaries (day, sent_at) VALUES (${day}, ${isoAt(now)})
    ON CONFLICT (day) DO UPDATE SET sent_at = excluded.sent_at WHERE totals = '{}' AND sent_at < ${isoAt(now - MAKING_MS)}`.on(db).run();
  if (!taken.meta.changes) return false;
  const mine = sql`day = ${day} AND sent_at = ${isoAt(now)}`;
  let handedOver = false;
  try {
    const last = await sql`SELECT totals, sent_at FROM summaries WHERE day < ${day} AND totals <> '{}' ORDER BY day DESC LIMIT 1`.on(db).first<{ totals: string; sent_at: string }>();
    const then: Partial<Totals> = last ? JSON.parse(last.totals) : {};
    const since = last?.sent_at ?? isoAt(now - DAY_MS);
    const ids = String(env.SUMMARY_WITHOUT ?? "").split(",").map((id) => id.trim());
    const without = inList(ids.filter(Boolean));
    const guide = guideMailer(env);
    const [counted, emailed, found] = await db.batch([
      countPeople(without, since).on(db),
      sql`SELECT (SELECT COUNT(*) FROM guide_emails WHERE sent_at > ${since} AND error IS NULL) AS sent,
        (SELECT COUNT(*) FROM guide_emails WHERE sent_at > ${since} AND error IS NOT NULL) AS failed,
        (SELECT COUNT(*) FROM notification_settings WHERE guide_off_at > ${since}) AS off`.on(db),
      // only those whom the privacy policy told that somebody may write to them: accounts made since the emails
      // that help people start are on
      sql`SELECT u.id, u.email, (SELECT COUNT(*) FROM projects p JOIN keys k ON k.project_id = p.id WHERE p.owner_id = u.id) AS strings
        FROM users u LEFT JOIN notification_settings s ON s.user_id = u.id
        WHERE ${Number(guide !== null)} AND u.created_at >= ${guide?.since ?? ""} AND ${provenAddress} AND s.guide_off_at IS NULL
          AND u.id NOT IN ${without} AND NOT EXISTS (SELECT 1 FROM summary_people n WHERE n.user_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM team_members m WHERE m.user_id = u.id)
        ORDER BY strings DESC, u.created_at`.on(db),
    ]);
    const { newPeople, ...totals } = counted.results[0] as Totals & { newPeople: number };
    const people = (found.results as Person[]).filter(({ email, strings }) => strings >= MANY_STRINGS || isCompany(email)).slice(0, PEOPLE_NAMED);
    const steps = (Object.entries(totals) as [keyof Totals, number][]).filter(([step]) => step !== "withPlan" || billingEnabled(env));
    const email = await inLanguage(env, "emails", env.SUMMARY_LANGUAGE ?? null, () =>
      summaryEmail({
        day: formatter(Intl.DateTimeFormat, dateLocale(), { day: "numeric", month: "numeric", timeZone: "UTC" }).format(at),
        newPeople,
        rows: steps.map(([step, n]) => ({ label: `summary.${step}`, n, change: n - (then[step] ?? n) })),
        people,
        emails: guide ? (emailed.results[0] as { sent: number; failed: number; off: number }) : null,
      }),
    );
    // before it goes out, so that a database that fails after that does not send it again
    const [saved] = await db.batch([
      sql`UPDATE summaries SET totals = ${JSON.stringify(totals)} WHERE ${mine}`.on(db),
      sql`INSERT INTO summary_people (user_id, named_at) SELECT id, ${isoAt(now)} FROM users
        WHERE id IN ${inList(people.map(({ id }) => id))} AND EXISTS (SELECT 1 FROM summaries WHERE ${mine}) ON CONFLICT DO NOTHING`.on(db),
    ]);
    // it took so long that another run makes it
    if (!saved.meta.changes) return false;
    handedOver = true;
    await sendEmail(mail, to, email);
    return true;
  } catch (e) {
    // The next try starts anew, unless this one may have gone out. The people in it are named again either way:
    // twice is better than never.
    await db.batch([
      sql`DELETE FROM summary_people WHERE named_at = ${isoAt(now)} AND EXISTS (SELECT 1 FROM summaries WHERE ${mine})`.on(db),
      ...(!handedOver || sendingError(e).refused ? [sql`DELETE FROM summaries WHERE ${mine}`.on(db)] : []),
    ]);
    throw e;
  }
}
