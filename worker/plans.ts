// Account plans: what each account may store and spend on an instance that sells locodeck with
// Polar billing. Every plan has every feature; plans differ in the words an account stores, the AI
// credits it gets each month, the API keys it may have in each project and the seats of its team.
// Plans apply only when billing is configured (billingEnabled): a self-hosted instance without
// Polar has no plan limits, and nothing here refuses anything there.
//
// Words are those of every stored translation (base language, every target language, machine
// output included) in every project the account owns, whoever writes them: the user, a member of
// the owner's team, a project API key or a connected app. Strings in the trash (worker/deletion.ts) count
// nothing until they come back. Words are counted only while billing is on, so a write on an instance
// without plans costs what it did before plans existed: each translation's count
// (translations.words) is then NULL, as for rows from before counting, and the hourly cron counts
// those once billing is on. With billing on, the account's total (account_plans.words_used) moves by
// the exact difference in the same transaction as the write, worked out in SQL from the stored
// counts when the batch runs. Only a write that makes the texts it changes longer in words is ever
// refused: shortening, clearing, rewriting with as many words and changing a state always pass. The
// limit holds exactly, also for requests that run at the same time: the statement that moves the
// total aborts the write's whole batch when the write lengthens its texts and the new total would
// pass the limit. A check before the write, from the planning read, refuses most writes over the
// limit without sending the batch. Taking an action back (worker/operations.ts) is never refused.
//
// One AI credit is one source word machine translated into one language. The plan's credits renew
// each month, also on a plan paid by the year, and do not roll over; purchased credits never expire
// and are spent after the plan's. The credits an account starts with (WELCOME_CREDITS) are in the
// purchased balance too, so what tells a purchase is its grant (credit_grants.kind), never the balance.

import { writeLimits } from "./limits.ts";
import { inList, sql, type Sql } from "./sql.ts";
import { withoutInlineTags } from "./tags.ts";
import type { Bindings } from "./types.ts";
import { ApiError, err, uuid } from "./util.ts";

// ---------- plans ----------

export type PlanId = "free" | "plus" | "pro";
export const PLAN_IDS: readonly PlanId[] = ["free", "plus", "pro"];

// What a plan allows; null is unlimited. Every account on a plan has the plan's limits.
export type PlanLimits = { words: number | null; monthly_credits: number | null; api_keys_per_project: number | null };
export type Plan = PlanLimits & { id: PlanId; name: string };

export const PLANS: Readonly<Record<PlanId, Plan>> = {
  free: { id: "free", name: "Free", words: 20_000, monthly_credits: 100, api_keys_per_project: 1 },
  plus: { id: "plus", name: "Plus", words: 100_000, monthly_credits: 1_000, api_keys_per_project: 5 },
  pro: { id: "pro", name: "Pro", words: null, monthly_credits: 10_000, api_keys_per_project: null },
};

// The AI credits every account gets once, to try the translation on a small app: the plan's 100 a month
// do not cover one. They are in the balance that does not expire. The dashboard's pricing page says the
// same number (WELCOME_CREDITS in public/js/plans.js).
export const WELCOME_CREDITS = 1_000;

const isPlanId = (value: unknown): value is PlanId => typeof value === "string" && (PLAN_IDS as readonly string[]).includes(value);

// The plans Polar subscriptions sell.
export type SubscriptionPlanId = "plus" | "pro";

// How a subscription is paid.
export type BillingInterval = "month" | "year";
export const isBillingInterval = (value: unknown): value is BillingInterval => value === "month" || value === "year";

// The plans Polar subscriptions sell, in order: moving right is an upgrade.
const PLAN_RANK: Record<PlanId, number> = { free: 0, plus: 1, pro: 2 };

const isSet = (value: string | undefined) => typeof value === "string" && value.trim() !== "";

// Plans apply only when the instance can take payments: Polar's access token, the webhook secret and
// both subscription products are all set.
export function billingEnabled(env: Bindings): boolean {
  return (
    isSet(env.POLAR_ACCESS_TOKEN) &&
    isSet(env.POLAR_WEBHOOK_SECRET) &&
    isSet(env.POLAR_PRODUCT_PLUS) &&
    isSet(env.POLAR_PRODUCT_PRO)
  );
}

// ---------- counting words ----------

// Segmenters by language tag. A project has a handful of languages, so the cache stays small; it
// starts over past 64 tags rather than grow with every tag an instance ever sees.
const segmenters = new Map<string, Intl.Segmenter>();

function wordSegmenter(tag: string): Intl.Segmenter {
  const cached = segmenters.get(tag);
  if (cached) return cached;
  let segmenter: Intl.Segmenter;
  try {
    segmenter = new Intl.Segmenter(tag, { granularity: "word" });
  } catch {
    // a tag that passes checkLangTag but is not a valid locale, such as en-a1
    segmenter = new Intl.Segmenter("und", { granularity: "word" });
  }
  if (segmenters.size >= 64) segmenters.clear();
  segmenters.set(tag, segmenter);
  return segmenter;
}

// The words of a text in a language: the word-like segments of ICU's word boundaries, so Japanese,
// Chinese and Thai count dictionary words rather than whole runs of text, and punctuation and
// spaces count nothing. ICU messages count as written: placeholders and plural keywords are words. The
// inline tags of XLIFF, such as <x id="1"/>, are none.
export function countWords(text: string, tag: string): number {
  if (!text) return 0;
  let words = 0;
  for (const segment of wordSegmenter(tag).segment(withoutInlineTags(text))) if (segment.isWordLike) words++;
  return words;
}

// ---------- an account's plan ----------

export type AccountPlan = {
  user_id: string;
  plan: PlanId;
  // the plan's limits (null is unlimited)
  limits: PlanLimits;
  words_used: number;
  // the credit period: a UTC calendar month for Free; for Plus and Pro a month of the period the
  // subscription has been paid for, all of it when that is a month (creditMonth)
  period_start: string;
  period_end: string;
  // credits left of this period's allowance, and purchased credits left
  plan_credits: number;
  purchased_credits: number;
  // member seats bought through Polar: the subscription's seats less the owner's own
  seats_purchased: number;
  subscription_id: string | null;
  subscription_status: string | null;
  // the plan the subscription renews on: that of a change Polar scheduled for the next period, else
  // that of its product; null without a subscription
  subscription_plan: SubscriptionPlanId | null;
  // the end of the period the subscription has been paid for, how it is paid now, and how from its
  // next renewal, as subscription_plan is the plan from then. All null without a live subscription,
  // and for one Polar has not reported since migration 0015, which is paid by the month
  billing_end: string | null;
  billing_interval: BillingInterval | null;
  subscription_interval: BillingInterval | null;
  cancel_at_period_end: boolean;
  updated_at: string;
  // whether plan limits apply on this instance (billingEnabled)
  enforced: boolean;
};

type AccountPlanRow = {
  user_id: string;
  plan: string;
  words_used: number;
  period_start: string;
  period_end: string;
  plan_credits: number;
  purchased_credits: number;
  seats_purchased: number;
  subscription_id: string | null;
  subscription_status: string | null;
  subscription_plan: string | null;
  subscription_modified_at: string | null;
  billing_start: string | null;
  billing_end: string | null;
  billing_interval: string | null;
  subscription_interval: string | null;
  cancel_at_period_end: number;
  updated_at: string;
};

const COLUMNS = `user_id, plan, words_used, period_start, period_end, plan_credits, purchased_credits, seats_purchased,
  subscription_id, subscription_status, subscription_plan, subscription_modified_at, billing_start, billing_end,
  billing_interval, subscription_interval, cancel_at_period_end, updated_at`;

// The UTC calendar month around `now`, the credit period of Free.
export function calendarMonth(now: Date): { start: string; end: string } {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(),
    end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
  };
}

// `months` months after `start` at the same time of day, on the last day of a month too short for
// its date: a month after 31 January is 28 February, and two months after it 31 March.
function addMonths(start: Date, months: number): Date {
  const at = new Date(start);
  at.setUTCDate(1);
  at.setUTCMonth(at.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)).getUTCDate();
  at.setUTCDate(Math.min(start.getUTCDate(), lastDay));
  return at;
}

// What is left of a paid period after its last whole month is a credit month of its own from this
// many days on; a shorter rest belongs to the month before it.
const SHORTEST_CREDIT_MONTH_DAYS = 15;

/**
 * The credit month `now` falls in, of a period a subscription has been paid for: a year gives its
 * plan's credits month by month. Months count from the period's own start, so they keep its day and
 * time. A period of about a month is one credit month, exactly the period, also when Polar makes it
 * a few days longer than the calendar month (28 February to 31 March). Before the period the answer
 * is its first month and after it its last, so a state from an older period never starts a month
 * later than those of the current one. A period without a start or an end stays as it is.
 */
export function creditMonth(start: string, end: string, now: Date): { start: string; end: string };
export function creditMonth(start: string | null, end: string | null, now: Date): { start: string | null; end: string | null };
export function creditMonth(start: string | null, end: string | null, now: Date): { start: string | null; end: string | null } {
  if (start === null || end === null) return { start, end };
  const paidFrom = new Date(start);
  const paidUntil = Date.parse(end);
  const endOf = (month: number) => {
    const next = addMonths(paidFrom, month + 1).getTime();
    return paidUntil - next < SHORTEST_CREDIT_MONTH_DAYS * 86_400_000 ? paidUntil : next;
  };
  let month = 0;
  while (endOf(month) < paidUntil && endOf(month) <= now.getTime()) month++;
  return { start: addMonths(paidFrom, month).toISOString(), end: new Date(endOf(month)).toISOString() };
}

const planOf = (row: { plan: string }): PlanId => (isPlanId(row.plan) ? row.plan : "free");

function limitsOf(plan: PlanId): PlanLimits {
  const { words, monthly_credits, api_keys_per_project } = PLANS[plan];
  return { words, monthly_credits, api_keys_per_project };
}

function toAccountPlan(row: AccountPlanRow, enforced: boolean): AccountPlan {
  const plan = planOf(row);
  return {
    user_id: row.user_id,
    plan,
    limits: limitsOf(plan),
    words_used: row.words_used,
    period_start: row.period_start,
    period_end: row.period_end,
    plan_credits: row.plan_credits,
    purchased_credits: row.purchased_credits,
    seats_purchased: row.seats_purchased,
    subscription_id: row.subscription_id,
    subscription_status: row.subscription_status,
    subscription_plan: row.subscription_plan === "plus" || row.subscription_plan === "pro" ? row.subscription_plan : null,
    billing_end: row.billing_end,
    billing_interval: isBillingInterval(row.billing_interval) ? row.billing_interval : null,
    subscription_interval: isBillingInterval(row.subscription_interval) ? row.subscription_interval : null,
    cancel_at_period_end: row.cancel_at_period_end === 1,
    updated_at: row.updated_at,
    enforced,
  };
}

/**
 * The statements that make a new account's row, for a batch: Free, with this month's credits and the
 * welcome credits. While billing is on, sign-up sends them in the same batch as the user, and code
 * that needs the row and finds none sends them then; they do nothing when the row exists. With billing
 * off sign-up writes no row: the hourly recount adds the rows of those accounts once billing is on
 * (recountWords). It passes null for `userId`, which stands for every account without a row.
 *
 * The welcome credits are recorded first, as a grant whose external ID an account can have only once,
 * and the row then holds what this batch recorded, found by the grant's ID. So an account whose grant
 * is there already gets no second one, whatever became of its row. Accounts whose row is older than
 * the welcome credits have them from migration 0018.
 */
export function accountPlanInserts(db: D1Database, userId: string | null, now = new Date()): D1PreparedStatement[] {
  const month = calendarMonth(now);
  const stamp = now.toISOString();
  const batch = `${uuid()}:`;
  const withoutRow = `${userId === null ? "" : "u.id = ?1 AND "}NOT EXISTS (SELECT 1 FROM account_plans a WHERE a.user_id = u.id)`;
  return [
    db
      .prepare(
        `INSERT INTO credit_grants (id, user_id, kind, credits, external_id, note, created_at)
         SELECT ?2 || u.id, u.id, 'welcome', ?3, 'welcome:' || u.id, 'Credits to start with', ?4 FROM users u
         WHERE ${withoutRow} ON CONFLICT (external_id) DO NOTHING`,
      )
      .bind(userId, batch, WELCOME_CREDITS, stamp),
    db
      .prepare(
        `INSERT INTO account_plans (user_id, plan, period_start, period_end, plan_credits, purchased_credits, updated_at)
         SELECT u.id, 'free', ?3, ?4, ?5, COALESCE((SELECT g.credits FROM credit_grants g WHERE g.id = ?2 || u.id), 0), ?6 FROM users u
         WHERE ${withoutRow}`,
      )
      .bind(userId, batch, month.start, month.end, PLANS.free.monthly_credits ?? 0, stamp),
  ];
}

const readRow = (db: D1Database, userId: string) =>
  db.prepare(`SELECT ${COLUMNS} FROM account_plans WHERE user_id = ?`).bind(userId).first<AccountPlanRow>();

// Polar subscription statuses in which the subscription gives its plan and Polar renews the period it
// is paid for. Every other status gives no access. Billing (worker/billing.ts) uses the same set to tell
// a subscription that ended and one it can switch in place.
const LIVE_STATUSES = ["active", "trialing", "past_due"] as const;
export const LIVE_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set(LIVE_STATUSES);

// Statuses after which Polar never makes the subscription live again: canceled, a first payment that
// never came (incomplete_expired), and unpaid, which Polar's revocation after failed payment retries
// leaves.
const FINAL_STATUSES = ["canceled", "incomplete_expired", "unpaid"] as const;
const FINAL_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set(FINAL_STATUSES);

// Free periods are calendar months that renew whenever an account is next used; so does a Plus or
// Pro plan without a live Polar subscription, such as one written into the database, also after a
// subscription of the account ended. The others follow the period Polar reports as paid for.
const renewsByCalendar = (row: AccountPlanRow) =>
  planOf(row) === "free" || row.subscription_id === null || !LIVE_SUBSCRIPTION_STATUSES.has(row.subscription_status ?? "");

/**
 * The credit period to start now that the stored one is over, or null when there is none to start: it
 * still lasts, or the next one is Polar's to report. A live subscription goes on to the next month of
 * the period it has been paid for (creditMonth) by itself; after that period's end, and while the row
 * does not know it (migration 0015), it waits for Polar's word that it renewed. Only a month that
 * starts after the stored period is new, as in applySubscription, so a stored period that began later
 * than the paid one (migration 0013) gives no credits twice for the same month.
 */
function nextPeriod(row: AccountPlanRow, now: Date): { start: string; end: string } | null {
  if (!(Date.parse(row.period_end) <= now.getTime())) return null;
  if (renewsByCalendar(row)) return calendarMonth(now);
  if (row.billing_start === null || row.billing_end === null || !(now.getTime() < Date.parse(row.billing_end))) return null;
  const month = creditMonth(row.billing_start, row.billing_end, now);
  return Date.parse(month.start) > Date.parse(row.period_start) ? month : null;
}

// Starts a credit period with the plan's full allowance. The update holds only for the row that was
// read: with the old end, two requests that find the period over renew it once, and with the plan, one
// that changed meanwhile does not get the allowance of the plan before it.
async function renewPeriod(db: D1Database, row: AccountPlanRow, period: { start: string; end: string }, now: Date): Promise<AccountPlanRow> {
  const allowance = limitsOf(planOf(row)).monthly_credits;
  const renewed = await db
    .prepare(
      `UPDATE account_plans SET period_start = ?, period_end = ?, plan_credits = ?, updated_at = ?
       WHERE user_id = ? AND period_end = ? AND plan = ? RETURNING ${COLUMNS}`,
    )
    .bind(period.start, period.end, allowance ?? 0, now.toISOString(), row.user_id, row.period_end, row.plan)
    .first<AccountPlanRow>();
  return renewed ?? (await readRow(db, row.user_id)) ?? row;
}

/**
 * The account's plan with the limits that apply, creating its row when it has none (an account that
 * signed up while billing was off, before the hourly recount added its row). A credit period that has
 * ended is renewed here, the first time the account is used after it ends, when the next one is known
 * (nextPeriod): a calendar month, or the next month of a year the subscription has been paid for.
 */
export async function getAccountPlan(db: D1Database, env: Bindings, userId: string, now = new Date()): Promise<AccountPlan> {
  let row = await readRow(db, userId);
  if (!row) {
    await db.batch(accountPlanInserts(db, userId, now));
    row = await readRow(db, userId);
    if (!row) throw new Error("account_plans: the account's row could not be created");
  }
  const next = nextPeriod(row, now);
  if (next) row = await renewPeriod(db, row, next, now);
  return toAccountPlan(row, billingEnabled(env));
}

// ---------- the 402 plan_limit error ----------

export type PlanLimitKind = "words" | "credits" | "api_keys" | "seats";

export type PlanLimitFigures = {
  plan: PlanId;
  // words stored, plan credits spent this period, API keys in the project, or seats held (team
  // members and pending invites)
  used: number;
  // the plan's limit; null is unlimited
  allowed: number | null;
  // what the refused request needed: words it would add, credits it would spend, keys or seats it
  // would add
  needed: number;
  // credits: the plan's and purchased credits left, for the message
  left?: number;
};

const figure = (n: number | null) => (n === null ? "unlimited" : n.toLocaleString("en-US"));
const counted = (n: number, one: string, many: string) => `${figure(n)} ${n === 1 ? one : many}`;

// HTTP 402 with code plan_limit: what was refused, the figures behind it and where to upgrade.
export function planLimitError(kind: PlanLimitKind, figures: PlanLimitFigures, origin: string): ApiError {
  const name = PLANS[figures.plan].name;
  const { used, allowed, needed } = figures;
  let message: string;
  if (kind === "words") {
    message =
      `This change would add ${counted(needed, "word", "words")}, but the account that owns this project stores ` +
      `${figure(used)} of the ${figure(allowed)} words its ${name} plan allows. Upgrade the plan, or delete or ` +
      "shorten translations to make room; reading, exporting and deleting still work.";
  } else if (kind === "credits") {
    message =
      `Machine translation needs ${counted(needed, "AI credit", "AI credits")}, but the account that owns this ` +
      `project has ${figure(figures.left ?? 0)} left. Buy a credit pack or upgrade the plan; the ${name} plan's ` +
      `${figure(allowed)} monthly credits renew every month.`;
  } else if (kind === "api_keys") {
    message =
      `This project already has ${counted(used, "API key", "API keys")}, the most the ${name} plan allows per ` +
      "project. Revoke a key or upgrade the plan to add another.";
  } else if (figures.plan === "free") {
    message =
      "Inviting people needs the Plus or Pro plan: each person on a team holds a seat, which those plans sell. " +
      "Upgrade on the Plan page, then add a seat for each person.";
  } else if (!allowed && (figures.plan === "plus" || figures.plan === "pro")) {
    // Plus and Pro include no seats: the owner buys one for each person
    message =
      `The ${name} plan has no seats yet: each person on a team and each pending invite holds one. ` +
      "Add a seat on the Plan page to invite someone.";
  } else {
    message =
      `All ${counted(allowed ?? 0, "seat is", "seats are")} in use: each person on the team and each pending ` +
      "invite holds one. Add a seat on the Plan page or cancel a pending invite.";
  }
  return new ApiError(402, "plan_limit", message, {
    limit: kind,
    plan: figures.plan,
    used,
    allowed,
    needed,
    upgrade_url: `${origin}/#/billing`,
  });
}

// ---------- words ----------

// The account a translation write counts words for: the project's owner. Null when billing is off:
// then no words are counted and no account total is checked or moved, so a write costs the CPU and
// D1 rows it cost before plans existed. Each translation it writes or changes stores NULL words, so
// a count from an earlier text never outlives it; the hourly cron counts those rows once billing is
// on.
export type WordsAccount = { env: Bindings; ownerId: string; origin: string };

export function wordsAccount(env: Bindings, project: { owner_id: string }, origin: string): WordsAccount | null {
  return billingEnabled(env) ? { env, ownerId: project.owner_id, origin } : null;
}

/** The words the owner's plan allows, null when unlimited: the limit for moveWords. */
export async function allowedWords(db: D1Database, { env, ownerId }: WordsAccount): Promise<number | null> {
  return (await getAccountPlan(db, env, ownerId)).limits.words;
}

// What a write does to the words, as two figures that differ only for rows never counted:
// - delta, what it does to the account's total. A row whose words were never counted (NULL) was
//   never part of the total, so changing it adds its new words in full and takes nothing off.
// - growth, how much longer in words it makes the texts it changes, together: the new words less
//   the old text's, which for a row never counted are counted from its text. Only a write that
//   grows its texts can be refused, so shortening, clearing, rewriting with as many words and
//   changing only a state always pass, whatever the account's total.
export type WordsChange = { delta: number; growth: number };

/**
 * The check before a write: refuses it (402 plan_limit) when the write, estimated from its planning
 * read, grows its texts and its delta would raise the account's words above its plan's limit.
 * Returns the limit (null when unlimited) for the guard in the write's batch (wordsDeltaStatement),
 * which holds it exactly when other writes change the total between this check and the batch.
 */
export async function checkWords(db: D1Database, account: WordsAccount, change: WordsChange, now = new Date()): Promise<number | null> {
  const plan = await getAccountPlan(db, account.env, account.ownerId, now);
  const allowed = plan.limits.words;
  if (allowed !== null && change.growth > 0 && plan.words_used + change.delta > allowed) {
    throw planLimitError("words", { plan: plan.plan, used: plan.words_used, allowed, needed: change.delta }, account.origin);
  }
  return allowed;
}

// A cell a write plans to change: its key and language, the words of its new text, 1 when the plan
// inserts it (0 when it updates a row the read found), the words of the text the read found: its
// stored count, or for a row never counted the count of its text then (0 for a cell not found), and 1
// when the write may only fill the cell while it is empty (0 when it replaces what is there). A cell that was made
// from a base text comes with it, and counts nothing once the base text is another one.
export type WordsCell = [keyId: string, languageId: string, words: number, inserts: 0 | 1, found: number, fills: 0 | 1, source?: string];

/** Whether a key has this text in a language when a statement runs. */
export const hasText = (keyId: Sql, languageId: string, text: Sql): Sql =>
  sql`EXISTS (SELECT 1 FROM translations b WHERE b.key_id = ${keyId} AND b.language_id = ${languageId} AND b.text = ${text})`;

// The change a write's cells make to the words (WordsChange), from
// the rows as they are when it runs: a cell another request saved since the read counts with its
// words, a cell planned as an update that is gone by then counts nothing, nor does one planned as an
// insert whose key is gone, and one planned as an insert that exists by then is updated by the write, so
// it counts as an update. After a batch that failed, the keys it creates are not there: `newKeys` counts
// their cells all the same. A cell the write may
// only fill counts nothing once it holds a text, which the write then keeps. A row still not
// counted when the write runs holds the text the read counted, since every write while billing is
// on stores a count.
const cellsChange = (cells: WordsCell[], newKeys = false, baseId: string | null = null): Sql => sql`SELECT COALESCE(SUM(CASE WHEN t.id IS NULL THEN (k.id IS NOT NULL OR ${newKeys ? 1 : 0}) * c.inserts * c.words
                                       WHEN c.fills = 1 AND t.text <> '' THEN 0
                                       WHEN t.words IS NULL THEN c.words
                                       ELSE c.words - t.words END), 0) AS delta,
                             COALESCE(SUM(CASE WHEN t.id IS NULL THEN (k.id IS NOT NULL OR ${newKeys ? 1 : 0}) * c.inserts * c.words
                                       WHEN c.fills = 1 AND t.text <> '' THEN 0
                                       WHEN t.words IS NULL THEN c.words - c.found
                                       ELSE c.words - t.words END), 0) AS growth
  FROM (SELECT json_extract(value, '$[0]') AS key_id, json_extract(value, '$[1]') AS language_id,
               json_extract(value, '$[2]') AS words, json_extract(value, '$[3]') AS inserts,
               json_extract(value, '$[4]') AS found, json_extract(value, '$[5]') AS fills, json_extract(value, '$[6]') AS source
        FROM json_each(${JSON.stringify(cells)})) c
  LEFT JOIN keys k ON k.id = c.key_id
  LEFT JOIN translations t ON t.key_id = c.key_id AND t.language_id = c.language_id
  WHERE ${baseId ? hasText(sql`c.key_id`, baseId, sql`c.source`) : sql`true`}`;

/**
 * The statement that moves an account's total by what a write does to the words, for the start of the
 * write's batch, before its cells change. `change` selects one row with `delta` and `growth`
 * (WordsChange). When the write grows its texts and would take the total past `allowed`, the plan's
 * limit (null: unlimited), it sets words_used to NULL. That column is NOT NULL, so this aborts the
 * statement and with it the whole batch, which D1 runs as one transaction: nothing of the write is
 * stored. The guard sees the total as the batch runs, so requests that run at the same time cannot pass
 * the limit together.
 */
export function moveWords(db: D1Database, ownerId: string, change: Sql, allowed: number | null): D1PreparedStatement {
  return sql`UPDATE account_plans SET words_used = CASE
      WHEN ${allowed} IS NOT NULL AND d.growth > 0 AND account_plans.words_used + d.delta > ${allowed} THEN NULL
      ELSE max(0, account_plans.words_used + d.delta) END
    FROM (${change}) AS d WHERE account_plans.user_id = ${ownerId}`.on(db);
}

// `baseId` is the language of the texts that the cells were made from, when they come with those.
export const wordsDeltaStatement = (db: D1Database, ownerId: string, cells: WordsCell[], allowed: number | null, baseId: string | null = null): D1PreparedStatement =>
  moveWords(db, ownerId, cellsChange(cells, false, baseId), allowed);

// Whether a batch failed because the words guard of moveWords refused it, in which case
// nothing of it was written.
export function wordsLimitAborted(e: unknown): boolean {
  return /NOT NULL constraint failed: account_plans\.words_used/.test(e instanceof Error ? e.message : String(e));
}

/**
 * The 402 plan_limit for a write whose batch the words guard aborted, with the figures read after
 * the failure: the account's words and limit, and what the write would add now.
 */
export async function wordsRefusal(db: D1Database, account: WordsAccount, change: Sql): Promise<ApiError> {
  const plan = await getAccountPlan(db, account.env, account.ownerId);
  const row = await change.on(db).first<{ delta: number }>();
  return planLimitError(
    "words",
    { plan: plan.plan, used: plan.words_used, allowed: plan.limits.words, needed: Math.max(1, row?.delta ?? 1) },
    account.origin,
  );
}

export const wordsLimitRefusal = (db: D1Database, account: WordsAccount, cells: WordsCell[]): Promise<ApiError> =>
  wordsRefusal(db, account, cellsChange(cells, true));

/**
 * Counts the texts of these strings that have no count, from before migration 0009 or while billing was
 * off, and adds them to the owner's total, as if they were written now. Copying a text and bringing one
 * back take over the count it has, and the hourly pass (countUncountedWords) may have gone past its
 * place. Does nothing when billing is off.
 */
export async function countTexts(db: D1Database, account: WordsAccount | null, keyIds: string[]): Promise<void> {
  if (!account) return;
  const { results } = await sql`SELECT t.id, t.text, l.tag FROM translations t JOIN languages l ON l.id = t.language_id
    WHERE t.key_id IN ${inList(keyIds)} AND t.words IS NULL`.on(db).all<{ id: string; text: string; tag: string }>();
  if (!results.length) return;
  const counts = sql`(SELECT json_extract(value, '$[0]') AS id, json_extract(value, '$[1]') AS words
    FROM json_each(${JSON.stringify(results.map((t) => [t.id, countWords(t.text, t.tag)]))}))`;
  await db.batch([
    moveWords(
      db,
      account.ownerId,
      sql`SELECT COALESCE(SUM(c.words), 0) AS delta, 0 AS growth FROM ${counts} c JOIN translations t ON t.id = c.id WHERE t.words IS NULL`,
      null,
    ),
    sql`UPDATE translations SET words = c.words FROM ${counts} AS c WHERE translations.id = c.id AND translations.words IS NULL`.on(db),
  ]);
}

export type WordsScope = { keyIds: string[] } | { languageId: string } | { projectId: string };

/**
 * For a delete's batch, before the rows go: takes the words of the translations it removes off the
 * owner's total. None when billing is off. Rows not counted yet were never added to the total, so
 * they take nothing off it.
 */
export function releaseWords(db: D1Database, account: WordsAccount | null, scope: WordsScope): D1PreparedStatement[] {
  if (!account) return [];
  const [where, id] =
    "keyIds" in scope
      ? ["key_id IN (SELECT value FROM json_each(?1))", JSON.stringify(scope.keyIds)]
      : "languageId" in scope
        ? ["language_id = ?1", scope.languageId]
        : ["key_id IN (SELECT id FROM keys WHERE project_id = ?1)", scope.projectId];
  return [
    db
      .prepare(
        `UPDATE account_plans SET words_used = max(0, words_used - (SELECT COALESCE(SUM(words), 0) FROM translations WHERE ${where}))
         WHERE user_id = ?2`,
      )
      .bind(id, account.ownerId),
  ];
}

// ---------- API keys ----------

export type ApiKeyLimit = { plan: PlanId; allowed: number };

// The most API keys the owner's plan allows in one project, or null when nothing limits them.
export async function apiKeyLimit(db: D1Database, env: Bindings, ownerId: string, now = new Date()): Promise<ApiKeyLimit | null> {
  if (!billingEnabled(env)) return null;
  const account = await getAccountPlan(db, env, ownerId, now);
  const allowed = account.limits.api_keys_per_project;
  return allowed === null ? null : { plan: account.plan, allowed };
}

export async function countApiKeys(db: D1Database, projectId: string): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE project_id = ?").bind(projectId).first<{ n: number }>();
  return row?.n ?? 0;
}

export function apiKeysExceeded(limit: ApiKeyLimit, used: number, origin: string): ApiError {
  return planLimitError("api_keys", { plan: limit.plan, used, allowed: limit.allowed, needed: 1 }, origin);
}

// Refuses a new API key in a project that has as many as its owner's plan allows. Keys that exist
// keep working after a downgrade; only adding one is refused. The insert that follows repeats the
// count in its own condition, so requests that race cannot pass the limit together.
export async function checkApiKeys(db: D1Database, env: Bindings, project: { id: string; owner_id: string }, origin: string): Promise<void> {
  const limit = await apiKeyLimit(db, env, project.owner_id);
  if (!limit) return;
  const used = await countApiKeys(db, project.id);
  if (used >= limit.allowed) throw apiKeysExceeded(limit, used, origin);
}

// ---------- seats ----------

// An owner invites people into the projects they own (worker/team.ts). Each person on the owner's
// team holds one seat of the owner's plan, however many of the owner's projects they work in, and
// so does each pending invite. While billing is on, an account has the seats of its plan: none on
// Free, those bought through Polar on Plus and Pro. With billing off, teams are unlimited.
//
// Whether a person is active is worked out at each access from the seat order and never stored: the
// first `allowed` team members by seat_order (ties by user_id) are active, the others suspended until
// seats return. So seat counts that Polar's webhooks apply in any order never leave a stale state.

// The account_plans columns the seats of an account follow.
export type SeatColumns = { plan: string; seats_purchased: number };

/**
 * The seats an account has, null for unlimited. `row` is its account_plans row, null for an account
 * without one yet (a new account on Free); `enforced` whether billing is on (billingEnabled).
 */
export function seatAllowance(row: SeatColumns | null, enforced: boolean): number | null {
  if (!enforced) return null;
  const plan = row ? planOf(row) : "free";
  return plan === "plus" || plan === "pro" ? Math.max(0, row?.seats_purchased ?? 0) : 0;
}

// The seats of an account read with getAccountPlan.
export function seatsAllowed(account: AccountPlan): number | null {
  return seatAllowance({ plan: account.plan, seats_purchased: account.seats_purchased }, account.enforced);
}

// The seats of an owner, read without writing anything: one query while billing is on, none while
// it is off.
export async function ownerSeatAllowance(db: D1Database, env: Bindings, ownerId: string): Promise<number | null> {
  if (!billingEnabled(env)) return null;
  const row = await db
    .prepare("SELECT plan, seats_purchased FROM account_plans WHERE user_id = ?")
    .bind(ownerId)
    .first<SeatColumns>();
  return seatAllowance(row, true);
}

// SQL for the 0-based seat position of the team_members row named `member` on its owner's team.
export const seatPositionSql = (member: string): string =>
  `(SELECT COUNT(*) FROM team_members ahead WHERE ahead.owner_id = ${member}.owner_id
     AND (ahead.seat_order < ${member}.seat_order OR (ahead.seat_order = ${member}.seat_order AND ahead.user_id < ${member}.user_id)))`;

// SQL for the seats an owner holds, `owner` being a parameter or a column: the people on the team
// and the pending invites.
export const seatsUsedSql = (owner: string): string =>
  `((SELECT COUNT(*) FROM team_members WHERE owner_id = ${owner}) + (SELECT COUNT(*) FROM team_invites WHERE owner_id = ${owner}))`;

export const isSuspended = (position: number, allowed: number | null): boolean => allowed !== null && position >= allowed;

// A member's seat as a query reads it (memberSeatSql): their 0-based position on the owner's team
// and the owner's seat columns, which are null for an owner without an account_plans row.
export type MemberSeat = { position: number; plan: string | null; seats_purchased: number | null };

// SQL for the MemberSeat columns of the team_members row named `member`, with `account` the owner's
// account_plans row, LEFT JOINed.
export const memberSeatSql = (member: string, account: string): string =>
  `${seatPositionSql(member)} AS position, ${account}.plan, ${account}.seats_purchased`;

// Whether the member whose seat a query read is suspended; `enforced` is whether billing is on.
export function memberSuspended(seat: MemberSeat, enforced: boolean): boolean {
  const row = seat.plan === null ? null : { plan: seat.plan, seats_purchased: seat.seats_purchased ?? 0 };
  return isSuspended(seat.position, seatAllowance(row, enforced));
}

export async function countSeatsUsed(db: D1Database, ownerId: string): Promise<number> {
  const row = await db.prepare(`SELECT ${seatsUsedSql("?1")} AS n`).bind(ownerId).first<{ n: number }>();
  return row?.n ?? 0;
}

// HTTP 402 plan_limit for an invite the owner's seats have no room for.
export function seatsExceeded(plan: PlanId, used: number, allowed: number, origin: string): ApiError {
  return planLimitError("seats", { plan, used, allowed, needed: 1 }, origin);
}

// ---------- AI credits ----------

// Credits taken for model calls, and the buckets they came from. Refunds take from it, so it always
// holds what is still reserved.
export type CreditReservation = {
  userId: string;
  // taken from the allowance of the period that started at periodStart
  plan: number;
  purchased: number;
  periodStart: string;
};

// What an account can spend now; unlimited when its plan has no monthly limit.
export function creditsLeft(account: AccountPlan): number {
  return account.limits.monthly_credits === null ? Infinity : account.plan_credits + account.purchased_credits;
}

// The balance a machine translation result reports.
export function creditsSummary(account: AccountPlan): { plan: number | null; purchased: number; period_end: string } {
  return {
    plan: account.limits.monthly_credits === null ? null : account.plan_credits,
    purchased: account.purchased_credits,
    period_end: account.period_end,
  };
}

export function creditsExceeded(account: AccountPlan, needed: number, origin: string): ApiError {
  const allowed = account.limits.monthly_credits;
  return planLimitError(
    "credits",
    {
      plan: account.plan,
      used: allowed === null ? 0 : Math.max(0, allowed - account.plan_credits),
      allowed,
      needed,
      left: account.plan_credits + account.purchased_credits,
    },
    origin,
  );
}

/**
 * Takes `credits` from the account before model calls: the plan's credits first, then purchased
 * ones; all of them, or none (null) when the account has too few. One transaction reads the
 * balances and takes the credits, so the reservation knows exactly which buckets they came from.
 * An account whose plan has unlimited monthly credits spends none. `account` must come from
 * getAccountPlan, which renews an ended period first.
 */
export async function reserveCredits(db: D1Database, account: AccountPlan, credits: number): Promise<CreditReservation | null> {
  const none: CreditReservation = { userId: account.user_id, plan: 0, purchased: 0, periodStart: account.period_start };
  if (credits < 1 || account.limits.monthly_credits === null) return none;
  const [before, taken] = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT plan_credits, period_start FROM account_plans WHERE user_id = ?").bind(account.user_id),
    db
      .prepare(
        `UPDATE account_plans SET plan_credits = plan_credits - min(max(plan_credits, 0), ?1),
           purchased_credits = purchased_credits - (?1 - min(max(plan_credits, 0), ?1))
         WHERE user_id = ?2 AND max(plan_credits, 0) + purchased_credits >= ?1
         RETURNING plan_credits`,
      )
      .bind(credits, account.user_id),
  ]);
  const found = before.results?.[0] as { plan_credits: number; period_start: string } | undefined;
  if (!found || !taken.results?.length) return null;
  const fromPlan = Math.min(Math.max(found.plan_credits, 0), credits);
  return { userId: account.user_id, plan: fromPlan, purchased: credits - fromPlan, periodStart: found.period_start };
}

/**
 * Gives back up to `credits` of a reservation that bought nothing: the model failed or returned
 * nothing, or the write was refused. The last credits taken go back first: purchased ones, then the
 * plan's, which go back only while the period they were taken from lasts. A refund that fails is
 * logged; the credits stay spent.
 */
export async function refundCredits(db: D1Database, reservation: CreditReservation, credits: number): Promise<void> {
  const n = Math.min(Math.max(0, credits), reservation.plan + reservation.purchased);
  if (!(n >= 1)) return;
  const purchased = Math.min(n, reservation.purchased);
  const plan = n - purchased;
  reservation.purchased -= purchased;
  reservation.plan -= plan;
  try {
    await db
      .prepare(
        `UPDATE account_plans SET purchased_credits = purchased_credits + ?1,
           plan_credits = plan_credits + CASE WHEN period_start = ?2 THEN ?3 ELSE 0 END
         WHERE user_id = ?4`,
      )
      .bind(purchased, reservation.periodStart, plan, reservation.userId)
      .run();
  } catch (e) {
    console.error(JSON.stringify({ level: "error", message: "AI credit refund failed", credits: n, error: e instanceof Error ? e.message : String(e) }));
  }
}

// ---------- plan changes (billing webhooks) ----------

// A Polar subscription as billing reads it from Polar when a webhook reports a change.
export type SubscriptionUpdate = {
  // the plan of the subscription's product; null only for a subscription that ended, whose product
  // the instance may no longer sell
  plan: SubscriptionPlanId | null;
  // the plan of a change Polar scheduled for the start of the next period (a switch to a smaller
  // plan), when there is one: the account keeps `plan` until then
  nextPlan?: SubscriptionPlanId | null;
  // how the subscription is paid now, and from the next period when a change Polar scheduled pays it
  // another way; null or absent when neither the subscription nor its product says
  interval?: BillingInterval | null;
  nextInterval?: BillingInterval | null;
  subscriptionId: string;
  // Polar's status: active, trialing, past_due, canceled, unpaid, ...
  status: string;
  cancelAtPeriodEnd: boolean;
  // the period the subscription has been paid for, as Polar sends it: a month or a year
  periodStart: string | null;
  periodEnd: string | null;
  // true when the subscription no longer gives access (revoked or ended): the account goes back to Free
  ended: boolean;
  // When the subscription last changed in Polar, as of this state. A state of the stored
  // subscription that changed before the stored one is older and changes nothing. Null or absent
  // when that is not known.
  modifiedAt?: string | null;
  // When Polar was asked for this state. It tells states apart that modified_at does not: a change
  // scheduled for the next period leaves modified_at as it was.
  askedAt?: string | null;
  // true when Polar reported the subscription revoked (subscription.revoked). Revocation is final in
  // Polar, so it ends the account's subscription even when the state read still looks live, as a
  // read from before the revocation would; a subscription the account does not hold changes nothing
  // then.
  revoked?: boolean;
  // the subscription's seats, the owner's own first seat included; null or absent for a product
  // without a seat-based price. The account's member seats are one fewer (seatsBought).
  seats?: number | null;
  // When set, the state applies only while the account still holds this subscription and the seat
  // decrease that started at this time (seats_pending_at): the hourly task's read for a hold that
  // ended (settleSeatHolds in worker/billing.ts). A newer state that settled the hold while Polar
  // was read cleared it, and the read, which may come from before that state, then changes nothing.
  holdStartedAt?: string | null;
  // When true, a live state applies only while the account has no other live subscription: that of a
  // purchase the hourly task found (findUnreportedPlans in worker/billing.ts), which a webhook that
  // brought the account a subscription meanwhile has overtaken.
  unlessAnotherLive?: boolean;
};

// The member seats a subscription state pays for: its seats less the owner's own, none for a
// subscription without seats.
export function seatsBought(seats: number | null | undefined): number {
  return typeof seats === "number" && Number.isSafeInteger(seats) ? Math.max(0, seats - 1) : 0;
}

function isoTime(value: string | null, field: string): string | null {
  if (value === null) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw err(400, "validation", `${field} is not a date and time`, { field });
  return new Date(ms).toISOString();
}

// The subscription statuses as SQL lists, from the sets above.
const sqlList = (values: readonly string[]) => `(${values.map((v) => `'${v}'`).join(", ")})`;
export const LIVE_SQL = sqlList(LIVE_STATUSES);
const FINAL_SQL = sqlList(FINAL_STATUSES);
// A stored plan's rank, in SQL, to tell an upgrade when the statement runs.
const RANK_SQL = `CASE plan ${Object.entries(PLAN_RANK)
  .map(([id, rank]) => `WHEN '${id}' THEN ${rank}`)
  .join(" ")} ELSE 0 END`;

// Whether a state of subscription `id` is no older than the row's, which is true for another
// subscription. The one Polar changed later (`modified`) is newer. Where that does not tell them
// apart, being the same or missing, the one asked for later (`asked`) is; and where that is unknown,
// one from an earlier paid period (`start`) is older. The same state is not older than itself, so it
// applies again (without its credits twice).
const notOlder = (id: string, modified: string, asked: string, start = "NULL") =>
  `(subscription_id IS NOT ${id} OR CASE
    WHEN julianday(${modified}) <> julianday(subscription_modified_at) THEN julianday(${modified}) > julianday(subscription_modified_at)
    ELSE COALESCE(julianday(${asked}) >= julianday(subscription_asked_at), julianday(${start}) >= julianday(billing_start), 1) END)`;
// How long a seat decrease in flight holds (seats_pending, set by POST /v1/billing/seats): longer
// than any read of Polar that started before Polar applied the decrease takes to arrive, as the
// change times out after 10 seconds and a read after 5. A state no newer than the one the decrease
// started from arriving after that is Polar's word that the decrease never applied. A hold that
// ends without any such state is settled by the hourly task, which reads the subscription from
// Polar (settleSeatHolds in worker/billing.ts). Kept short because while it holds, the account may
// hold fewer seats than Polar bills when the decrease's answer was lost.
export const SEAT_DECREASE_HOLD_MINUTES = 2;
// Whether a state of subscription `id` modified at `modified`, applied at `now`, is held to the
// seat decrease in flight: the decrease is for this subscription, started less than
// SEAT_DECREASE_HOLD_MINUTES ago, and the state is no newer than the stored one, which is the one
// the decrease started from (a newer state settles the decrease and clears it). A state that does not
// say when it changed is no newer than any, and one that does is newer than a row that does not know:
// Polar's answer to the decrease itself says so.
const holdsDecrease = (id: string, modified: string, now: string) =>
  `(seats_pending IS NOT NULL AND subscription_id = ${id}
    AND julianday(${now}) < julianday(seats_pending_at) + ${SEAT_DECREASE_HOLD_MINUTES} / 1440.0
    AND (${modified} IS NULL OR (subscription_modified_at IS NOT NULL
      AND julianday(${modified}) <= julianday(subscription_modified_at))))`;
// The time of change to store with a state: the later of the stored and the new one for the same
// subscription, the new one for another.
const latestModified = (id: string, modified: string) =>
  `CASE WHEN subscription_id IS NOT ${id} THEN ${modified}
        WHEN ${modified} IS NULL THEN subscription_modified_at
        WHEN subscription_modified_at IS NULL OR julianday(${modified}) >= julianday(subscription_modified_at) THEN ${modified}
        ELSE subscription_modified_at END`;

/**
 * Applies a Polar subscription, in the state Polar reports for it now, to the account. The credit
 * period is the month `now` falls in of the period the state has been paid for (creditMonth). A new
 * one (one that starts after the stored one) or an upgrade gives the plan's full monthly credits, and
 * a downgrade caps what is left; a change within the same period may move its end. A paid period that
 * is over starts no month any more: the next one comes with the renewal. A subscription
 * that ended puts the account on Free with a calendar-month period when it is the subscription that
 * gave the account its plan; the end of one the account has left since changes nothing, and the end
 * of one that never gave the plan (one written into the database) only records the subscription. The
 * stored subscription fields include the plan it renews on and how it is paid from then, so the
 * account shows a switch Polar scheduled for the next period while the plan stays until then.
 *
 * The paid period goes with the state. One that names no period leaves the stored subscription's as
 * it is, and a subscription that ended has none.
 *
 * Deliveries read states that may reach this function in another order than Polar changed them in:
 * - A state of the stored subscription that is older than the stored one changes nothing (notOlder).
 * - A subscription that ended for good (canceled, incomplete_expired, unpaid) is never live again,
 *   so a live state of it applied afterwards changes nothing.
 * - A revocation (update.revoked) ends the stored subscription whatever the state read says and
 *   however old it is, since revocation is final in Polar. A state that still reads live is then
 *   stored as canceled.
 *
 * Each decision is taken in SQL against the row as the statement finds it, so applying the same
 * state twice, one after the other or at the same time, gives its credits once, and deliveries that
 * run at the same time cannot interleave.
 *
 * The member seats the account has bought (seats_purchased) are the state's seats less the owner's
 * own (seatsBought) and go with the state's other subscription fields: a state that applies sets
 * them, one that changes nothing leaves them, and a subscription that ended pays for none. While a
 * seat decrease is in flight (holdsDecrease), a state no newer than the one it started from sets no
 * more seats than the decrease lowers to: Polar has not reported the change yet, and the previous
 * count would let an invite take a seat that is going away. A newer state, a subscription that
 * ended and another subscription clear the decrease. A state read for a decrease's hold that ended
 * (holdStartedAt) applies only while that hold is still stored, and one of a purchase the hourly task
 * found (unlessAnotherLive) only while the account has no other live subscription, checked in the same
 * statement.
 */
export async function applySubscription(
  db: D1Database,
  env: Bindings,
  userId: string,
  update: SubscriptionUpdate,
  now = new Date(),
): Promise<AccountPlan> {
  const plan = update.plan;
  const revoked = update.revoked === true;
  if (plan === null ? !(update.ended || revoked) : plan !== "plus" && plan !== "pro") {
    throw err(400, "validation", "A subscription's plan is plus or pro; only one that ended may have none", { field: "plan" });
  }
  const nextPlan = update.nextPlan ?? plan;
  if (nextPlan !== null && nextPlan !== "plus" && nextPlan !== "pro") {
    throw err(400, "validation", "A subscription's next plan is plus or pro", { field: "nextPlan" });
  }
  const periodStart = isoTime(update.periodStart, "periodStart");
  const periodEnd = isoTime(update.periodEnd, "periodEnd");
  const modifiedAt = isoTime(update.modifiedAt ?? null, "modifiedAt");
  const askedAt = isoTime(update.askedAt ?? null, "askedAt");
  const holdStartedAt = update.holdStartedAt ?? null;
  // creates the row when the account has none, and renews a credit period that has ended
  await getAccountPlan(db, env, userId, now);
  const stamp = now.toISOString();

  if (update.ended || revoked) {
    // back to Free only from the plan this subscription gave while it was live
    const ends = `plan IN ('plus', 'pro') AND subscription_id = ?1 AND subscription_status IN ${LIVE_SQL}`;
    const month = calendarMonth(now);
    // A revocation leaves a status Polar never makes live again, also when the state read is older.
    const status = revoked && !FINAL_SUBSCRIPTION_STATUSES.has(update.status) ? "canceled" : update.status;
    // The end of a subscription the account does not hold is recorded for an account without one,
    // when the state read says it ended; a revocation whose state still reads live changes only the
    // subscription the account holds. A revocation applies however old the state read is.
    await db
      .prepare(
        `UPDATE account_plans SET plan = CASE WHEN ${ends} THEN 'free' ELSE plan END,
           period_start = CASE WHEN ${ends} THEN ?2 ELSE period_start END,
           period_end = CASE WHEN ${ends} THEN ?3 ELSE period_end END,
           plan_credits = CASE WHEN ${ends} THEN ?4 ELSE plan_credits END,
           subscription_id = ?1, subscription_status = ?5, subscription_plan = ?6,
           subscription_modified_at = ${latestModified("?1", "?9")}, subscription_asked_at = ?13,
           cancel_at_period_end = 0, updated_at = ?7,
           billing_start = NULL, billing_end = NULL, billing_interval = NULL, subscription_interval = NULL,
           seats_purchased = 0, seats_pending = NULL, seats_pending_at = NULL
         WHERE user_id = ?8 AND (subscription_id = ?1 OR (subscription_id IS NULL AND ?10 = 1))
           AND (?11 = 1 OR ${notOlder("?1", "?9", "?13")})
           AND (?12 IS NULL OR (subscription_id = ?1 AND seats_pending_at = ?12))`,
      )
      .bind(
        update.subscriptionId,
        month.start,
        month.end,
        limitsOf("free").monthly_credits ?? 0,
        status,
        nextPlan,
        stamp,
        userId,
        modifiedAt,
        update.ended ? 1 : 0,
        revoked ? 1 : 0,
        holdStartedAt,
        askedAt,
      )
      .run();
    return getAccountPlan(db, env, userId, now);
  }

  if (plan === null) throw err(400, "validation", "A live subscription's plan is plus or pro", { field: "plan" });
  // A credit period that starts later than the stored one is new. One that starts at the same time
  // is the same period, whose end Polar may have moved; an earlier one comes from an older state. A
  // state whose paid period is over, not renewed yet, names none, as in nextPeriod.
  const over = periodEnd !== null && Date.parse(periodEnd) <= now.getTime();
  const month = over ? { start: null, end: null } : creditMonth(periodStart, periodEnd, now);
  const newPeriod = "julianday(?2) > julianday(period_start)";
  const paid = periodStart !== null && periodEnd !== null;
  const namesPaid = "(subscription_id IS NOT ?6 OR ?15 IS NOT NULL)";
  const interval = update.interval ?? null;
  const upgrade = `?3 > ${RANK_SQL}`;
  // every SET reads the row as it was, so the hold is decided once for all three seat columns
  const held = holdsDecrease("?6", "?12", "?10");
  await db
    .prepare(
      `UPDATE account_plans SET plan = ?1,
         plan_credits = CASE WHEN ${newPeriod} OR ${upgrade} THEN ?4 ELSE min(plan_credits, ?4) END,
         period_start = CASE WHEN ${newPeriod} THEN ?2 ELSE period_start END,
         period_end = CASE WHEN ?5 IS NOT NULL AND julianday(?2) >= julianday(period_start) THEN ?5 ELSE period_end END,
         billing_start = CASE WHEN ${namesPaid} THEN ?15 ELSE billing_start END,
         billing_end = CASE WHEN ${namesPaid} THEN ?16 ELSE billing_end END,
         billing_interval = ?17, subscription_interval = ?18,
         subscription_id = ?6, subscription_status = ?7, subscription_plan = ?8,
         subscription_modified_at = ${latestModified("?6", "?12")}, subscription_asked_at = ?19,
         cancel_at_period_end = ?9, updated_at = ?10,
         seats_purchased = CASE WHEN ${held} THEN min(?13, seats_pending) ELSE ?13 END,
         seats_pending = CASE WHEN ${held} THEN seats_pending END,
         seats_pending_at = CASE WHEN ${held} THEN seats_pending_at END
       WHERE user_id = ?11 AND (subscription_id IS NOT ?6 OR COALESCE(subscription_status, '') NOT IN ${FINAL_SQL})
         AND ${notOlder("?6", "?12", "?19", "?15")}
         AND (?14 IS NULL OR (subscription_id = ?6 AND seats_pending_at = ?14))
         AND (?20 = 0 OR subscription_id = ?6 OR COALESCE(subscription_status, '') NOT IN ${LIVE_SQL})`,
    )
    .bind(
      plan,
      month.start,
      PLAN_RANK[plan],
      limitsOf(plan).monthly_credits ?? 0,
      month.end,
      update.subscriptionId,
      update.status,
      nextPlan,
      update.cancelAtPeriodEnd ? 1 : 0,
      stamp,
      userId,
      modifiedAt,
      seatsBought(update.seats),
      holdStartedAt,
      paid ? periodStart : null,
      paid ? periodEnd : null,
      interval,
      update.nextInterval ?? interval,
      askedAt,
      update.unlessAnotherLive === true ? 1 : 0,
    )
    .run();
  return getAccountPlan(db, env, userId, now);
}

// ---------- the hourly cron ----------

// Translations the count of uncounted words reads and stores at a time.
const WORDS_BATCH_ROWS = 1000;

/**
 * How many translations one run of the hourly cron goes over while it counts uncounted words: a
 * fiftieth of the rows the instance may write a day (DAILY_WRITE_LIMIT), 20,000 by default, so that a
 * day of runs takes no more than half of them, and one batch at least. A budget lowered for the
 * Workers Free plan, 50,000 rows as site/docs/self-hosting.md has it, leaves one batch, which is what a run has CPU time
 * for there: segmenting 1,000 UI strings takes 5 to 10 ms. A larger budget is not followed past 100
 * batches, which stay far from the queries, the 15 minutes and the CPU time a run has on the Paid plan.
 */
export const wordsPerRun = (env: Bindings): number =>
  Math.min(Math.max(Math.floor(writeLimits(env).instance / 50), WORDS_BATCH_ROWS), 100 * WORDS_BATCH_ROWS);

// billing_state's row that keeps the place of the pass counting uncounted words: the last
// translations rowid read, or PASS_COMPLETE.
const WORDS_CURSOR = "words_cursor";
const PASS_COMPLETE = "complete";

// What a run of countUncountedWords, or one batch of it, did: the rows it read and counted, and
// whether the pass is complete.
export type WordsBackfill = { read: number; counted: number; complete: boolean };

/**
 * For the hourly cron while billing is on: counts the words of translations stored without them,
 * before migration 0009 or while billing was off. One pass goes over the table in rowid order, at
 * most `limit` rows a run, `batch` at a time, and counts those whose words are NULL; billing_state
 * keeps its place, saved in the same transaction as each batch's counts, so a run that is cut short
 * loses nothing it stored. The batch that finds fewer rows than it may read completes the pass, and
 * later runs read nothing more: rows written while billing is on are counted as they are written, so
 * one pass after billing is switched on is enough. A row a write counted since the read is left alone.
 */
export async function countUncountedWords(db: D1Database, limit: number, batch = Math.min(limit, WORDS_BATCH_ROWS)): Promise<WordsBackfill> {
  const run: WordsBackfill = { read: 0, counted: 0, complete: false };
  while (!run.complete && run.read + batch <= limit) {
    const { read, counted, complete } = await countBatch(db, batch);
    run.read += read;
    run.counted += counted;
    run.complete = complete;
  }
  return run;
}

async function countBatch(db: D1Database, limit: number): Promise<WordsBackfill> {
  const cursor = await db.prepare("SELECT value FROM billing_state WHERE name = ?").bind(WORDS_CURSOR).first<{ value: string }>();
  if (cursor?.value === PASS_COMPLETE) return { read: 0, counted: 0, complete: true };
  // a place that is no rowid starts the pass over, which counts nothing twice
  const stored = Number(cursor?.value ?? 0);
  const after = Number.isSafeInteger(stored) && stored > 0 ? stored : 0;
  // the text and tag only of rows to count, so counted rows cost no transfer
  const { results } = await db
    .prepare(
      `SELECT t.rowid AS rid,
              CASE WHEN t.words IS NULL THEN t.text END AS text,
              CASE WHEN t.words IS NULL THEN (SELECT l.tag FROM languages l WHERE l.id = t.language_id) END AS tag
       FROM translations t WHERE t.rowid > ?1 ORDER BY t.rowid LIMIT ?2`,
    )
    .bind(after, limit)
    .all<{ rid: number; text: string | null; tag: string | null }>();
  const rows = results ?? [];
  const counts = rows.flatMap((r) => (r.text === null ? [] : [[r.rid, countWords(r.text, r.tag ?? "und")]]));
  const complete = rows.length < limit;
  const statements: D1PreparedStatement[] = [];
  if (counts.length) {
    statements.push(
      db
        .prepare(
          `UPDATE translations SET words = c.words
           FROM (SELECT json_extract(value, '$[0]') AS rid, json_extract(value, '$[1]') AS words FROM json_each(?)) AS c
           WHERE translations.rowid = c.rid AND translations.words IS NULL`,
        )
        .bind(JSON.stringify(counts)),
    );
  }
  statements.push(
    db
      .prepare("INSERT INTO billing_state (name, value) VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET value = excluded.value")
      .bind(WORDS_CURSOR, complete ? PASS_COMPLETE : String(rows[rows.length - 1].rid)),
  );
  await db.batch(statements);
  return { read: rows.length, counted: counts.length, complete };
}

/**
 * For the hourly cron while billing is off, when nothing counts words: forgets the place of the
 * counting pass, so that switching billing on again starts a new pass from the beginning, which
 * counts the rows written meanwhile. Writes nothing when there is no place to forget.
 */
export async function forgetWordsCursor(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM billing_state WHERE name = ?").bind(WORDS_CURSOR).run();
}

// Sets every account's words to the sum over its projects, where it drifted: rows the cron counted
// after their account's total was set, totals from while billing was off, and anything a failed
// statement left. Rows not counted yet add nothing. One statement, so it reads one state. Accounts
// that signed up while billing was off get their Free row and welcome credits first, in the same batch.
export async function recountWords(db: D1Database, now = new Date()): Promise<void> {
  await db.batch([
    ...accountPlanInserts(db, null, now),
    db.prepare(
      `UPDATE account_plans SET words_used = totals.words
       FROM (SELECT a.user_id, COALESCE(SUM(t.words), 0) AS words FROM account_plans a
             LEFT JOIN projects p ON p.owner_id = a.user_id
             LEFT JOIN keys k ON k.project_id = p.id
             LEFT JOIN translations t ON t.key_id = k.id
             GROUP BY a.user_id) AS totals
       WHERE account_plans.user_id = totals.user_id AND account_plans.words_used <> totals.words`,
    ),
  ]);
}

// Webhook deliveries are remembered for 30 days, far longer than Polar retries one.
export async function pruneBillingEvents(db: D1Database, now = new Date()): Promise<void> {
  await db.prepare("DELETE FROM billing_events WHERE received_at < ?").bind(new Date(now.getTime() - 30 * 86_400_000).toISOString()).run();
}
