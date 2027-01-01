// Rate limits and the daily limits of AI translation. They bound what one client can make this
// instance spend (Worker requests, D1 rows written, Workers AI inference) and slow down password
// guessing.
//
// The per-minute limits use Workers Rate Limiting bindings (ratelimits in wrangler.jsonc). They
// cost nothing extra, count separately in each Cloudflare location and are approximate. A binding
// window is at most a minute, so the daily limits are counters in D1 instead.

import type { Context } from "hono";
import type { Actor } from "./auth.ts";
import { limitedAddress } from "./client-address.ts";
import { frontierModels, mayBePaid, mostWritten, usageOf, type FrontierModel } from "./frontier.ts";
import { TooLate, type TranslationAi } from "./translate.ts";
import type { Bindings, RateLimiter, Variables } from "./types.ts";
import { ApiError } from "./util.ts";

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

// windows of the bindings in wrangler.jsonc, sent back as Retry-After
const AUTH_WINDOW_SECONDS = 60;
const API_WINDOW_SECONDS = 10;

// ---------- shared ----------

// Takes `units` from an allowance. A limiter that fails lets the request through: it guards the
// service and must not take it down.
export async function take(limiter: RateLimiter | undefined, key: string, units = 1): Promise<boolean> {
  if (!limiter) return true;
  try {
    return (await limiter.limit({ key, delta: Math.max(1, Math.ceil(units)) })).success;
  } catch {
    return true;
  }
}

export function tooManyRequests(
  seconds: number,
  message: string,
  code = "rate_limited",
  details: Record<string, unknown> = {},
): ApiError {
  return new ApiError(429, code, message, { retry_after: seconds, ...details }, { "retry-after": String(seconds) });
}

// ---------- sign-in and sign-up: AUTH_RATE_LIMITER, 10 units a minute ----------

// Per client address. A sign-up, a sign-in request for browser approval (worker/device.ts) or a
// request for a password reset link or a login code costs 2 units: ten sign-in attempts, or five of any
// of these, a minute from one address.
export async function limitAuthAttempt(c: Ctx, kind: "login" | "signup" | "device" | "reset" | "code"): Promise<void> {
  const address = limitedAddress(c.req.raw.headers);
  if (!address) return;
  if (await take(c.env.AUTH_RATE_LIMITER, `${kind}:${address}`, kind === "login" ? 1 : 2)) return;
  const what = { login: "sign-in attempts", signup: "sign-ups", device: "sign-in requests", reset: "password reset requests", code: "login codes asked for" }[kind];
  throw tooManyRequests(AUTH_WINDOW_SECONDS, `Too many ${what} from your network. Wait a minute, then try again.`);
}

// Per user: looking up, approving or denying a sign-in code (worker/device.ts) costs 1 unit, so a
// signed-in account checks at most ten codes a minute and cannot guess other people's codes.
export async function limitCodeCheck(c: Ctx, userId: string): Promise<void> {
  if (!limitedAddress(c.req.raw.headers)) return;
  if (await take(c.env.AUTH_RATE_LIMITER, `device-code:${userId}`, 1)) return;
  throw tooManyRequests(AUTH_WINDOW_SECONDS, "Too many sign-in codes checked from your account. Wait a minute, then try again.");
}

// ---------- REST API and MCP calls: API_RATE_LIMITER, 100 units per 10 seconds ----------

// A read costs 1 unit and a write 2. Work whose size shows only once it is done adds units
// afterwards (chargeWork), so the next requests wait instead of a large one failing halfway.
export const READ_UNITS = 1;
const WRITE_UNITS = 2;

export const workUnits = {
  // translations and keys an import inserted or changed: 20 per unit
  imported: (rows: number) => Math.floor(rows / 20),
  // keys one request deleted, each with its translations and their history: 5 per unit
  keysDeleted: (keys: number) => Math.floor(keys / 5),
  // strings sent to the translation model: 2 per unit
  machineTranslated: (strings: number) => Math.ceil(strings / 2),
  // bytes of a stored screenshot: 256 KiB per unit
  stored: (bytes: number) => Math.floor(bytes / (256 * 1024)),
  // a look into the translation memory, which reads every base text that the caller can see
  memorySearched: 4,
};

const isRead = (method: string) => method === "GET" || method === "HEAD";

// Whose allowance a request uses: a signed-in user (all their tokens and connected apps together),
// a project API key, or the client address when there are no valid credentials. Reads with a
// project API key count per client address as well: a read key can ship in a public web page (the
// SDK), where every visitor has an allowance of their own. Writes with the key share one.
function allowanceFor(actor: Actor | null, method: string, address: string): string {
  if (!actor) return `ip:${address}`;
  if (actor.type === "user") return `user:${actor.userId}`;
  return isRead(method) ? `key:${actor.apiKeyId}:${address}` : `key:${actor.apiKeyId}`;
}

function whose(allowance: string): string {
  if (allowance.startsWith("user:")) return "your account";
  if (allowance.startsWith("key:")) return "this API key";
  return "your network";
}

// Counts one request, before it does any work. `units` overrides the read/write cost.
export async function chargeRequest(c: Ctx, actor: Actor | null, units?: number): Promise<void> {
  const address = limitedAddress(c.req.raw.headers);
  if (!address || !c.env.API_RATE_LIMITER) return;
  const allowance = allowanceFor(actor, c.req.method, address);
  c.set("allowance", allowance);
  const cost = units ?? (isRead(c.req.method) ? READ_UNITS : WRITE_UNITS);
  if (await take(c.env.API_RATE_LIMITER, allowance, cost)) return;
  throw tooManyRequests(
    API_WINDOW_SECONDS,
    `Too many requests for ${whose(allowance)}. Wait ${API_WINDOW_SECONDS} seconds, then try again.`,
  );
}

// Counts work a request has done, against the allowance chargeRequest picked for it.
export async function chargeWork(c: Ctx, units: number): Promise<void> {
  const allowance = c.get("allowance");
  if (!allowance || units < 1) return;
  await take(c.env.API_RATE_LIMITER, allowance, units);
}

// ---------- daily limits of AI translation: D1 table usage_daily ----------

// Characters of source text sent to AI per UTC day: for each account, counted for the owner of the project
// whoever translates, and for the whole instance. The first keeps one account from using up the second, which
// bounds what AI can cost.
export const DEFAULT_ACCOUNT_MT_DAILY_CHARS = 3_000_000;
export const DEFAULT_MT_DAILY_CHARS = 6_000_000;

// A daily limit from a var: a whole number of at least 0, or the default when unset or invalid.
function dailyLimit(value: unknown, fallback: number): number {
  const raw = String(value ?? "").trim();
  const n = Number(raw);
  return raw !== "" && Number.isInteger(n) && n >= 0 ? n : fallback;
}

// Password reset links the instance sends in 24 hours (worker/password-reset.ts). Cloudflare counts
// every email of the account against one daily quota, which the instance may share with other apps.
export const DEFAULT_RESET_EMAILS = 100;

export function resetEmailLimit(env: Bindings): number {
  return dailyLimit(env.RESET_EMAIL_DAILY_LIMIT, DEFAULT_RESET_EMAILS);
}

// Login codes the instance sends in 24 hours (worker/login-code.ts), from the same quota. It also
// bounds how many codes anyone can guess at in a day.
export const DEFAULT_CODE_EMAILS = 200;

export function codeEmailLimit(env: Bindings): number {
  return dailyLimit(env.CODE_EMAIL_DAILY_LIMIT, DEFAULT_CODE_EMAILS);
}

// Emails about comments the instance sends per UTC day (worker/notification-emails.ts), from the same quota.
// What does not go out stays at the bell.
export const DEFAULT_NOTIFICATION_EMAILS = 500;

export function notificationEmailLimit(env: Bindings): number {
  return dailyLimit(env.NOTIFICATION_EMAIL_DAILY_LIMIT, DEFAULT_NOTIFICATION_EMAILS);
}

// Emails that help new people start, per UTC day (worker/guide-emails.ts), from the same quota. Whoever gets
// none today gets theirs tomorrow.
export const DEFAULT_GUIDE_EMAILS = 500;

export function guideEmailLimit(env: Bindings): number {
  return dailyLimit(env.GUIDE_EMAIL_DAILY_LIMIT, DEFAULT_GUIDE_EMAILS);
}

const utcDay = (now: Date) => now.toISOString().slice(0, 10);
const nextUtcMidnight = (now: Date) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));

// ---------- shared by the daily totals: D1 table usage_daily ----------

export type DailyTotal = { metric: string; limit: number };

/**
 * The statement that adds `amount` to all of these totals of today, or to none (no rows come back) where it does
 * not fit one of the limits. Requests that race cannot pass a limit together.
 */
export const addToday = (db: D1Database, totals: DailyTotal[], amount: number, now = new Date()): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO usage_daily (day, metric, used)
       SELECT ?1, json_extract(value, '$.metric'), ?2 FROM json_each(?3)
       WHERE NOT EXISTS (
         SELECT 1 FROM json_each(?3) l LEFT JOIN usage_daily u ON u.day = ?1 AND u.metric = json_extract(l.value, '$.metric')
         WHERE COALESCE(u.used, 0) + ?2 > json_extract(l.value, '$.limit'))
       ON CONFLICT (day, metric) DO UPDATE SET used = usage_daily.used + excluded.used
       RETURNING metric, used`,
    )
    .bind(utcDay(now), amount, JSON.stringify(totals));

// ---------- comments ----------

// Comments one account writes or changes per UTC day, for a project API key the account of the project's
// owner. People hear of them, so this bounds what one account can fill the bells of a project with.
export const COMMENTS_A_DAY = 500;
// The people told by email of what one account wrote, per UTC day. Past it they are told at the bell alone.
// It keeps one account from using up the emails of the whole instance.
export const EMAILED_A_DAY = 150;

const actingAccount = (actor: Actor): string => (actor.type === "user" ? actor.userId : actor.ownerId);
export const emailedTotal = (actor: Actor): DailyTotal => ({ metric: `emailed:user:${actingAccount(actor)}`, limit: EMAILED_A_DAY });
export const today = (now = new Date()): string => utcDay(now);

/** Counts a comment that is written or changed, and refuses it with 429 past the day's number. */
export async function chargeComment(db: D1Database, actor: Actor, now = new Date()): Promise<void> {
  const metric = `comments:user:${actingAccount(actor)}`;
  const { results } = await addToday(db, [{ metric, limit: COMMENTS_A_DAY }], 1, now).all();
  if (results.length) return;
  const whose = actor.type === "user" ? "Your account" : "The account that owns this project";
  const resets = nextUtcMidnight(now);
  throw tooManyRequests(
    Math.max(1, Math.ceil((resets.getTime() - now.getTime()) / 1000)),
    `${whose} has written ${COMMENTS_A_DAY} comments today, which is all it may. Go on after 00:00 UTC.`,
    "quota_exceeded",
    { metric: "comments", scope: "account", limit: COMMENTS_A_DAY, used: COMMENTS_A_DAY, resets_at: resets.toISOString() },
  );
}

// ---------- the characters of AI translation ----------

// Characters as the cap counts them: Unicode code points, the way SQLite's length() counts, so an
// emoji is one character.
export function mtChars(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

type Scope = "account" | "instance";
export type MtQuota = { limit: number; used: number; resets_at: string };
// `scope` is whose limit it is
export type MtAllowance = MtQuota & { scope: Scope };
// `frontier` says whether the day has anything left for the dearer models
export type MtReservation = { day: string; limits: DailyTotal[]; chars: number; frontier: boolean };

const mtLimits = (env: Bindings, ownerId: string): { scope: Scope; metric: string; limit: number }[] => [
  { scope: "account", metric: `mt_chars:user:${ownerId}`, limit: dailyLimit(env.ACCOUNT_MT_DAILY_CHAR_LIMIT, DEFAULT_ACCOUNT_MT_DAILY_CHARS) },
  { scope: "instance", metric: "mt_chars", limit: dailyLimit(env.MT_DAILY_CHAR_LIMIT, DEFAULT_MT_DAILY_CHARS) },
];

export const mtLeft = (quota: MtQuota): number => Math.max(0, quota.limit - quota.used);

// What is left today for the projects of an account: the limit with less left, its own or the instance's.
export async function mtAllowance(env: Bindings, ownerId: string, now = new Date()): Promise<MtAllowance> {
  const limits = mtLimits(env, ownerId);
  const { results } = await env.DB.prepare("SELECT metric, used FROM usage_daily WHERE day = ? AND metric IN (?, ?)")
    .bind(utcDay(now), ...limits.map((l) => l.metric))
    .all<{ metric: string; used: number }>();
  const resets_at = nextUtcMidnight(now).toISOString();
  const [account, instance] = limits.map(({ scope, metric, limit }): MtAllowance => ({
    scope,
    limit,
    used: results.find((r) => r.metric === metric)?.used ?? 0,
    resets_at,
  }));
  // a limit of 0 turns AI translation off, which waiting does not change
  if (instance.limit === 0 || mtLeft(instance) < mtLeft(account)) return instance;
  return account;
}

// Takes `chars` from what is left of both limits today before the model is called: all of them, or none
// (null) where they do not fit one of the two.
export async function reserveMt(env: Bindings, ownerId: string, chars: number, now = new Date()): Promise<MtReservation | null> {
  const day = utcDay(now);
  const limits = mtLimits(env, ownerId);
  if (chars < 1) return { day, limits, chars: 0, frontier: false };
  const { results } = await addToday(env.DB, limits, chars, now).all<{ metric: string; used: number }>();
  if (!results.length) return null;
  const frontier = limits.every(({ metric, limit }) => results.find((it) => it.metric === metric)!.used <= limit * FRONTIER_PART);
  return { day, limits, chars, frontier };
}

// Changes the count of a day by `chars`: below 0 for what goes back.
async function correctMt(env: Bindings, { day, limits }: MtReservation, chars: number): Promise<void> {
  if (!chars) return;
  try {
    await env.DB.prepare("UPDATE usage_daily SET used = max(0, used + ?) WHERE day = ? AND metric IN (?, ?)")
      .bind(chars, day, ...limits.map(({ metric }) => metric))
      .run();
  } catch {
    // the counts stay a little wrong until the day ends; nothing else depends on them
  }
}

// The model reads more than the text: how to translate, the key and its description, the words of the
// glossary, and all of it again when an answer was wrong. For ordinary texts that comes to fewer tokens
// than these for each character. A second look with pictures, near strings and memory takes a short text to about
// two and a half times as many, and one that a frontier model looks at to many times more. What costs more counts for as
// many characters as it costs, or the limits would not bound the bill: at these numbers 1,000,000 characters are
// about $0.80.
const READ_TOKENS_PER_CHAR = 8;
// What a million tokens cost, in USD, as for a frontier model (worker/frontier.ts)
type Price = Pick<FrontierModel, "read" | "written">;
const GEMMA: Price = { read: 0.1, written: 0.3 };
// The frontier models have the last word until this part of a daily limit is used. The rest is for Gemma alone, which
// does with it many times as many texts, so that no text stays missing because the dear models used up the day.
const FRONTIER_PART = 0.8;

const asChars = (tokens: number): number => Math.ceil(tokens / READ_TOKENS_PER_CHAR);
// How many tokens that Gemma reads cost as much; whole ones, as prices such as 0.3 are not exact.
const inGemma = (price: Price, tokens: { read: number; written: number }): number =>
  Math.round((price.read * tokens.read + price.written * tokens.written) / GEMMA.read);
// What a call to a frontier model can come to at most, in characters: all that it may write, most of which it seldom
// needs.
const mostOf = (price: Price, input: unknown): number => asChars(inGemma(price, { read: JSON.stringify(input).length / 4, written: mostWritten(input) }));

// Asks the model for what the characters are reserved for. They are used once it was asked, whatever it
// answered. Only when it failed do they go back, and those that `ask` gives back because it did not get to them.
// A call to a frontier model takes the most that it can cost before it begins, and gives back the rest at its end. So
// calls that run at the same time cannot pass the limits together, and one that nobody waits for any more stays
// counted until it ends: it is paid for all the same. `keep` lets it end after the request.
export async function spendMt<T>(
  env: Bindings,
  reservation: MtReservation,
  ask: (ai: TranslationAi, giveBack: (chars: number) => void) => Promise<T>,
  keep: (work: Promise<unknown>) => void = () => {},
): Promise<T> {
  let tokens = 0;
  const call = (args: unknown[]) => (env.AI!.run as (...args: unknown[]) => Promise<unknown>).call(env.AI, ...args);
  const askDearly = async (price: Price, args: unknown[]): Promise<unknown> => {
    const most = mostOf(price, args[1]);
    const parts = reservation.limits.map(({ metric, limit }) => ({ metric, limit: limit * FRONTIER_PART }));
    const { results } = await addToday(env.DB, parts, most, new Date(reservation.day)).all();
    if (!results.length) throw new Error("too little is left of a daily limit");
    // one that does not say what it cost is taken to have cost the most
    let chars = most;
    try {
      const result = await call(args);
      const used = usageOf(result);
      if (used) chars = asChars(inGemma(price, used));
      return result;
    } catch (e) {
      if (!mayBePaid(e)) chars = 0;
      throw e;
    } finally {
      await correctMt(env, reservation, chars - most);
    }
  };
  const models = reservation.frontier ? frontierModels(env) : [];
  const run = async (...args: unknown[]): Promise<unknown> => {
    const model = models.find(({ id }) => id === args[0]);
    if (model) {
      const work = askDearly(model, args);
      keep(work.catch(() => {}));
      return work;
    }
    const result = await call(args);
    const used = usageOf(result);
    if (used) tokens += inGemma(GEMMA, used);
    return result;
  };
  const ai = { run, gateway: models.length ? env.AI_GATEWAY : undefined, frontier: models } as TranslationAi;
  let { chars } = reservation;
  try {
    return await ask(ai, (unused) => void (chars -= unused));
  } catch (e) {
    if (!(e instanceof TooLate)) chars = 0;
    throw e;
  } finally {
    await correctMt(env, reservation, Math.max(chars, asChars(tokens)) - reservation.chars);
  }
}

export function mtQuotaExceeded({ scope, ...quota }: MtAllowance, now = new Date()): ApiError {
  if (quota.limit === 0) {
    const name = scope === "account" ? "ACCOUNT_MT_DAILY_CHAR_LIMIT" : "MT_DAILY_CHAR_LIMIT";
    return new ApiError(503, "mt_unavailable", `Machine translation is turned off on this instance (${name} is 0)`);
  }
  const seconds = Math.max(1, Math.ceil((Date.parse(quota.resets_at) - now.getTime()) / 1000));
  const characters = `${quota.limit.toLocaleString("en-US")} characters`;
  const which = scope === "account" ? `the daily limit of ${characters} for the account that owns this project` : `this instance's daily limit of ${characters}`;
  return tooManyRequests(
    seconds,
    `Machine translation is paused until 00:00 UTC: ${which} is used up.`,
    "quota_exceeded",
    { metric: "mt_characters", scope, ...quota },
  );
}

// ---------- daily write budget: D1 table usage_daily ----------

// D1 rows written per UTC day by REST API and MCP requests, background work they start included.
// D1 counts every table row and index entry an insert, update or delete touches (meta.rows_written),
// and that is what it bills. Each account has a budget, and the whole instance one more, which
// bounds what any number of accounts can cost. A request that finds a budget used up is refused
// before it does any work. One that starts with budget left runs to the end, so a large import can
// go over by its own size.
export const DEFAULT_ACCOUNT_DAILY_WRITES = 200_000;
export const DEFAULT_DAILY_WRITES = 1_000_000;

export type WriteLimits = { account: number; instance: number };

export function writeLimits(env: Bindings): WriteLimits {
  return {
    account: dailyLimit(env.ACCOUNT_DAILY_WRITE_LIMIT, DEFAULT_ACCOUNT_DAILY_WRITES),
    instance: dailyLimit(env.DAILY_WRITE_LIMIT, DEFAULT_DAILY_WRITES),
  };
}

// The usage_daily metric of one account's total.
const accountMetric = (userId: string) => `rows:user:${userId}`;

// The usage_daily metrics a request's writes add to: the instance total and, with credentials, the
// total of the account they act for. A project API key acts for the project's owner.
export function writeMetrics(actor: Actor | null): string[] {
  if (!actor) return ["rows"];
  return ["rows", accountMetric(actor.type === "user" ? actor.userId : actor.ownerId)];
}

// Requests the budget can refuse: those that create or change something. Reading is never
// refused, and neither is deleting, which only takes away what earlier writes were counted for.
export const isBudgetedWrite = (method: string) => method === "POST" || method === "PUT" || method === "PATCH";

// Refuses the request when the budget of the actor's account or of the instance is used up today, or for
// one that may go past it, used up that many `times`.
export async function checkWriteBudget(db: D1Database, env: Bindings, actor: Actor, { times = 1, now = new Date() } = {}): Promise<void> {
  const limits = writeLimits(env);
  const [instanceMetric, accountMetric] = writeMetrics(actor);
  const { results } = await db
    .prepare("SELECT metric, used FROM usage_daily WHERE day = ? AND metric IN (?, ?)")
    .bind(utcDay(now), instanceMetric, accountMetric)
    .all<{ metric: string; used: number }>();
  const used = (metric: string) => results.find((r) => r.metric === metric)?.used ?? 0;
  if (used(accountMetric) >= times * limits.account) {
    const whose = actor.type === "user" ? "Your account" : "The account that owns this project";
    throw writeBudgetExceeded("account", whose, limits.account, used(accountMetric), now);
  }
  if (used(instanceMetric) >= times * limits.instance) {
    throw writeBudgetExceeded("instance", "This instance", limits.instance, used(instanceMetric), now);
  }
}

// Refuses a sign-up, or a sign-in request for browser approval, when the instance's budget is used
// up today: the new account or key could not write anything, and these requests, which no account's
// budget covers, would keep writing past it. Signing in with a password stays open, so people can
// still read.
export async function checkSignupBudget(
  db: D1Database,
  env: Bindings,
  { now = new Date(), paused = "Sign-ups are paused until 00:00 UTC." } = {},
): Promise<void> {
  const limit = writeLimits(env).instance;
  const row = await db
    .prepare("SELECT used FROM usage_daily WHERE day = ? AND metric = ?")
    .bind(utcDay(now), writeMetrics(null)[0])
    .first<{ used: number }>();
  const used = row?.used ?? 0;
  if (used >= limit) {
    throw writeBudgetExceeded("instance", "This instance", limit, used, now, paused);
  }
}

function writeBudgetExceeded(
  scope: "account" | "instance",
  whose: string,
  limit: number,
  used: number,
  now: Date,
  paused = "Changes are paused until 00:00 UTC; reading still works.",
): ApiError {
  if (limit === 0) {
    const name = scope === "account" ? "ACCOUNT_DAILY_WRITE_LIMIT" : "DAILY_WRITE_LIMIT";
    return new ApiError(503, "read_only", `Changes are turned off on this instance (${name} is 0). Reading still works.`);
  }
  const resets = nextUtcMidnight(now);
  const seconds = Math.max(1, Math.ceil((resets.getTime() - now.getTime()) / 1000));
  return tooManyRequests(
    seconds,
    `${whose} has used its daily budget of ${limit.toLocaleString("en-US")} database rows written. ${paused}`,
    "quota_exceeded",
    { metric: "writes", scope, limit, used, resets_at: resets.toISOString() },
  );
}

// Adds rows to today's totals of the given metrics, in one statement. Fewer than none are rows that were
// taken ahead (WriteMeter.reserve) and not written.
export async function recordWrites(db: D1Database, metrics: string[], rows: number, now = new Date()): Promise<void> {
  if (!rows || metrics.length === 0) return;
  const day = utcDay(now);
  if (rows < 0) {
    await db
      .prepare(`UPDATE usage_daily SET used = max(0, used + ?) WHERE day = ? AND metric IN (${metrics.map(() => "?").join(", ")})`)
      .bind(rows, day, ...metrics)
      .run();
    return;
  }
  await db
    .prepare(
      `INSERT INTO usage_daily (day, metric, used) VALUES ${metrics.map(() => "(?, ?, ?)").join(", ")}
       ON CONFLICT (day, metric) DO UPDATE SET used = usage_daily.used + excluded.used`,
    )
    .bind(...metrics.flatMap((metric) => [day, metric, rows]))
    .run();
}

// Counts the rows one request writes and adds them to its metrics: once the response is ready, and
// for background work that writes later (machine translation, webhook deliveries) at most once a
// second while it runs. The totals are written with the database the meter does not wrap.
export class WriteMeter {
  private rows = 0;
  private finished = false;
  private pending = false;
  // the day that rows were taken from ahead, which gets back what is not written
  private day: Date | undefined;
  private release: (() => void) | undefined;
  private readonly metrics: string[];
  // plain fields, not constructor parameter properties: Node runs this file's tests by stripping
  // the types, which only removes syntax that erases cleanly
  private readonly db: D1Database;
  private readonly waitUntil: (p: Promise<unknown>) => void;
  // hears of each statement that wrote something, once it did (worker/delivery/watch.ts)
  private readonly onWrite: ((sql: string) => void) | undefined;

  constructor(db: D1Database, metrics: string[], waitUntil: (p: Promise<unknown>) => void, onWrite?: (sql: string) => void) {
    this.onWrite = onWrite;
    this.db = db;
    this.metrics = [...metrics];
    this.waitUntil = waitUntil;
  }

  // Counts the request's rows for this account too, once: for a request without credentials that
  // acts for an account, such as collecting a key that the project's owner approved.
  addAccount(userId: string): void {
    const metric = accountMetric(userId);
    if (!this.metrics.includes(metric)) this.metrics.push(metric);
  }

  add(rows: unknown, sql: string): void {
    if (typeof rows !== "number" || !(rows > 0)) return;
    this.onWrite?.(sql);
    this.rows += rows;
    if (!this.finished || this.pending) return;
    this.pending = true;
    this.waitUntil(
      new Promise((resolve) => setTimeout(resolve, 1000)).then(() => {
        this.pending = false;
        return this.flush();
      }),
    );
  }

  // Takes `rows` from today's budgets before a request writes about that many. checkWriteBudget reads what is
  // written already, so of many large requests sent at the same time each would pass it, and together they
  // would go far past the budget. What the request writes in the end replaces them when it finishes.
  async reserve(env: Bindings, actor: Actor, rows: number, now = new Date()): Promise<void> {
    const limits = writeLimits(env);
    const [instance, account] = writeMetrics(actor);
    const budgets = JSON.stringify([{ metric: instance, limit: limits.instance }, { metric: account, limit: limits.account }]);
    const taken = await this.db
      .prepare(
        `INSERT INTO usage_daily (day, metric, used)
         SELECT ?1, json_extract(value, '$.metric'), ?2 FROM json_each(?3)
         WHERE NOT EXISTS (
           SELECT 1 FROM json_each(?3) l JOIN usage_daily u ON u.day = ?1 AND u.metric = json_extract(l.value, '$.metric')
           WHERE u.used >= json_extract(l.value, '$.limit'))
         ON CONFLICT (day, metric) DO UPDATE SET used = usage_daily.used + excluded.used`,
      )
      .bind(utcDay(now), rows, budgets)
      .run();
    // used up since the request began, which this says as it says it at the beginning
    if (!taken.meta?.changes) return checkWriteBudget(this.db, env, actor, { now });
    this.rows -= rows;
    this.day = now;
    // Cloudflare may end a request whose client has left, and then nobody would give the rows back
    if (!this.release) this.waitUntil(new Promise<void>((resolve) => (this.release = resolve)));
  }

  finish(): void {
    if (this.finished) return;
    this.finished = true;
    if (this.rows || this.release) this.waitUntil(this.flush().then(this.release));
  }

  private async flush(): Promise<void> {
    const { rows, day } = this;
    this.rows = 0;
    this.day = undefined;
    try {
      await recordWrites(this.db, this.metrics, rows, day);
    } catch {
      // the totals stay a little low; the budget is a guard, not a bill
    }
  }
}

// The original statement behind each metered one, for batch(), and its SQL.
const unmetered = new WeakMap<object, { inner: D1PreparedStatement; sql: string }>();

// Statements that start with SELECT only read. Any other statement read with first() runs through
// all(), which reports the rows it wrote. raw() and exec() pass through uncounted: nothing here
// writes with them.
const SELECT_ONLY = /^\s*select\b/i;

class MeteredStatement {
  private readonly sql: string;
  private readonly inner: D1PreparedStatement;
  private readonly meter: WriteMeter;

  constructor(sql: string, inner: D1PreparedStatement, meter: WriteMeter) {
    this.sql = sql;
    this.inner = inner;
    this.meter = meter;
    unmetered.set(this, { inner, sql });
  }

  bind(...values: unknown[]): MeteredStatement {
    return new MeteredStatement(this.sql, this.inner.bind(...values), this.meter);
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const res = await this.inner.run<T>();
    this.meter.add(res.meta?.rows_written, this.sql);
    return res;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const res = await this.inner.all<T>();
    this.meter.add(res.meta?.rows_written, this.sql);
    return res;
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    if (SELECT_ONLY.test(this.sql)) return column === undefined ? this.inner.first<T>() : this.inner.first<T>(column);
    const res = await this.all<Record<string, unknown>>();
    const row = res.results[0] ?? null;
    return (column === undefined ? row : row === null ? null : (row[column] ?? null)) as T | null;
  }

  raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[] | [string[], ...T[]]> {
    return options?.columnNames ? this.inner.raw<T>({ columnNames: true }) : this.inner.raw<T>();
  }
}

// The database as a request sees it: the same D1 database, with the rows every statement writes
// added to `meter`.
export function meteredDb(db: D1Database, meter: WriteMeter): D1Database {
  const metered = {
    prepare: (sql: string) => new MeteredStatement(sql, db.prepare(sql), meter),
    batch: async <T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> => {
      const results = await db.batch<T>(statements.map((s) => unmetered.get(s)?.inner ?? s));
      for (const [i, res] of results.entries()) meter.add(res.meta?.rows_written, unmetered.get(statements[i])?.sql ?? "");
      return results;
    },
    exec: (sql: string) => db.exec(sql),
    withSession: (...args: Parameters<D1Database["withSession"]>) => db.withSession(...args),
    dump: () => (db as unknown as { dump(): Promise<ArrayBuffer> }).dump(),
  };
  return metered as unknown as D1Database;
}

// The hourly cron keeps 30 days of daily totals.
export async function pruneUsage(db: D1Database, now = new Date()): Promise<void> {
  await db.prepare("DELETE FROM usage_daily WHERE day < ?").bind(utcDay(new Date(now.getTime() - 30 * 86_400_000))).run();
}
