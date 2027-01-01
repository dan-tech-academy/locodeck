// Signing in with a code sent by email, without a password. Someone gives their address, gets 6 digits
// by email and types them in. For a sign-up the code makes the account. Mounted at /v1/auth/code.
//
// Asking answers the same whether an account has the address or not, and at the same time: every
// address gets a row and counts against the same limits, and the lookup and the email come after the
// answer. The answer holds a secret, `request`, and the code works only together with it. So a code
// seen by someone else opens nothing, and wrong guesses use up the tries of the guesser's own code.
//
// The code proves that the person reads the mail of the address, which signing up with a password does
// not. So whoever made an account may have used an address that is not theirs, and wait in it for its
// owner. The first time a code opens such an account, the person says whether the other ways into it
// are theirs (`other_access`): "end" removes them, as a password reset does.
//
// It is off until the instance can send email (worker/email.ts).

import { Hono } from "hono";
import type { Context } from "hono";
import { connectedAccounts, endAccess } from "./auth.ts";
import { codeEmail, mailer, sendEmail } from "./email.ts";
import type { Mailer } from "./email.ts";
import { limitedAddress } from "./client-address.ts";
import { inLanguage, languageOf, ownLanguageOf } from "./i18n.ts";
import { checkSignupBudget, codeEmailLimit, limitAuthAttempt, tooManyRequests } from "./limits.ts";
import { accountPlanInserts, billingEnabled } from "./plans.ts";
import { requireBrowserCheck } from "./turnstile.ts";
import type { Bindings, Variables } from "./types.ts";
import { ApiError, emailField, err, inBackground, isoAt, json, jsonObject, optBoolean, optString, randomSecret, randomToken, reqString, sha256hex, uuid } from "./util.ts";

type Env = { Bindings: Bindings; Variables: Variables };

export const codeRoutes = new Hono<Env>();

const CODE_TTL_MINUTES = 10;
const CODE_TRIES = 5;
const DAY_MS = 86_400_000;
// How many codes may be asked for in 24 hours: for one address from one network, for one address from
// everywhere, and by one network for all addresses. The second one keeps a mailbox from being filled,
// and is above the first, so that nobody can keep someone else from getting a code from one place. The
// third one, and the share of the instance's emails that sign-ups may take, keep a few networks from
// using up the codes of everyone.
const INTERVAL_SECONDS = 30;
const CODES_PER_ASKER = 10;
const CODES_PER_ADDRESS = 30;
const CODES_PER_NETWORK = 20;
const signupLimit = (limit: number) => Math.ceil(limit / 2);

// The sender of the codes, or null when signing in with a code is off.
export function codeMailer(env: Bindings): Mailer | null {
  return codeEmailLimit(env) > 0 ? mailer(env) : null;
}

// Six digits, each code as likely as any other.
function randomCode(): string {
  const fair = Math.floor(2 ** 32 / 1_000_000) * 1_000_000;
  let n: number;
  do n = crypto.getRandomValues(new Uint32Array(1))[0];
  while (n >= fair);
  return String(n % 1_000_000).padStart(6, "0");
}

const codeHash = (request: string, code: string) => sha256hex(`${request}:${code}`);

codeRoutes.post("/", async (c) => {
  const mail = codeMailer(c.env);
  if (!mail) throw err(503, "email_unavailable", "This instance sends no email, so it cannot send a code. Log in another way.");
  await limitAuthAttempt(c, "code");
  const body = await jsonObject(c);
  const email = emailField(body);
  const signup = optBoolean(body, "signup", false);
  const name = optString(body, "name", 100);
  if (signup) {
    await checkSignupBudget(c.env.DB, c.env);
    await requireBrowserCheck(c.env, c.req, body);
  }
  const request = randomSecret();
  const code = randomCode();
  const hash = await sha256hex(request);
  await storeCode(c, { hash, email, codeHash: await codeHash(request, code), signupName: signup ? name || email.split("@")[0] : null });
  inBackground(c, sendCode(c.env, mail, { hash, email, code, signup, language: languageOf(c.req) }));
  return json({ request, expires_in: CODE_TTL_MINUTES * 60 });
});

type NewCode = { hash: string; email: string; codeHash: string; signupName: string | null };

// Stores a code, or refuses with 429. The limits are part of the insert, so requests that race cannot
// pass them together. They are the same for an address without an account.
async function storeCode(c: Context<Env>, row: NewCode): Promise<void> {
  const db = c.env.DB;
  const now = Date.now();
  const dayAgo = isoAt(now - DAY_MS);
  // The instance's own limit is told openly, unlike that of the reset links: people who have no
  // password have to know that they need another way in today.
  const limit = codeEmailLimit(c.env);
  const sent = await db
    .prepare("SELECT COUNT(*) AS n, COUNT(signup_name) AS signups FROM login_codes WHERE sent_at > ?")
    .bind(dayAgo)
    .first<{ n: number; signups: number }>();
  if (sent && (sent.n >= limit || (row.signupName !== null && sent.signups >= signupLimit(limit)))) {
    const message = "no more login codes go out for now: the instance has sent all it may in 24 hours (CODE_EMAIL_DAILY_LIMIT)";
    console.warn(JSON.stringify({ level: "warn", message, limit }));
    throw tooManyRequests(3600, "This instance has sent all the codes it may today. Log in another way, or try again later.", "quota_exceeded");
  }
  const address = limitedAddress(c.req.raw.headers);
  const network = address && (await sha256hex(`network:${address}`));
  const stored = await db
    .prepare(
      `INSERT INTO login_codes (request_hash, email, code_hash, signup_name, network, created_at, expires_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
       WHERE NOT EXISTS (SELECT 1 FROM login_codes WHERE email = ?2 AND network IS ?5 AND created_at > ?8)
         AND (SELECT COUNT(*) FROM login_codes WHERE email = ?2 AND network IS ?5 AND created_at > ?9) < ?10
         AND (SELECT COUNT(*) FROM login_codes WHERE email = ?2 AND created_at > ?9) < ?11
         AND (?5 IS NULL OR (SELECT COUNT(*) FROM login_codes WHERE network = ?5 AND created_at > ?9) < ?12)`,
    )
    .bind(
      row.hash,
      row.email,
      row.codeHash,
      row.signupName,
      network,
      isoAt(now),
      isoAt(now + CODE_TTL_MINUTES * 60_000),
      isoAt(now - INTERVAL_SECONDS * 1000),
      dayAgo,
      CODES_PER_ASKER,
      CODES_PER_ADDRESS,
      CODES_PER_NETWORK,
    )
    .run();
  if (stored.meta.changes) return;
  const last = await db
    .prepare("SELECT MAX(created_at) AS at FROM login_codes WHERE email = ? AND network IS ?")
    .bind(row.email, network)
    .first<{ at: string | null }>();
  const wait = last?.at ? Math.ceil((Date.parse(last.at) + INTERVAL_SECONDS * 1000 - now) / 1000) : 0;
  if (wait > 0) throw tooManyRequests(wait, `A code was asked for a moment ago. Ask for another in ${wait} seconds.`);
  throw tooManyRequests(3600, "Too many codes were asked for today. Log in another way, or try again later.");
}

// Sends the code, for a sign-up to any address and otherwise only to one that has an account. A code
// whose email could not be sent never works, like one that was not meant to go out, so the answers
// stay the same for every address then too.
async function sendCode(env: Bindings, mail: Mailer, { hash, email, code, signup, language }: { hash: string; email: string; code: string; signup: boolean; language: string | null }): Promise<void> {
  const db = env.DB;
  try {
    if (!signup && !(await db.prepare("SELECT 1 AS found FROM users WHERE email = ?").bind(email).first())) return;
    // counted before it goes out, so requests that race cannot pass the instance's limits together
    const now = Date.now();
    const limit = codeEmailLimit(env);
    const counted = await db
      .prepare(
        `UPDATE login_codes SET sent_at = ?2 WHERE request_hash = ?1
         AND (SELECT COUNT(*) FROM login_codes WHERE sent_at > ?3) < ?4
         AND (signup_name IS NULL OR (SELECT COUNT(signup_name) FROM login_codes WHERE sent_at > ?3) < ?5)`,
      )
      .bind(hash, isoAt(now), isoAt(now - DAY_MS), limit, signupLimit(limit))
      .run();
    if (!counted.meta.changes) return;
    try {
      await sendEmail(mail, email, await inLanguage(env, "emails", language, () => codeEmail(code)));
    } catch (e) {
      await db.prepare("UPDATE login_codes SET sent_at = NULL WHERE request_hash = ?").bind(hash).run();
      throw e;
    }
  } catch (e) {
    // never the address or the code
    const reason = e !== null && typeof e === "object" && "code" in e ? String(e.code) : null;
    console.error(JSON.stringify({ level: "error", message: "a login code could not be sent", code: reason, error: e instanceof Error ? e.name : "unknown" }));
  }
}

const codeExpired = () => new ApiError(410, "expired", "This code no longer works. Ask for a new one.");

export type ProvenAddress = { hash: string; email: string; signupName: string | null };

// Checks the `request` and `code` someone sent and says which address they prove. Every try is counted
// before the code is compared, so tries that race cannot get past their number. The code stays usable
// until whoever checks it spends it.
export async function checkCode(db: D1Database, body: Record<string, unknown>): Promise<ProvenAddress> {
  const request = reqString(body, "request", 200);
  const code = reqString(body, "code", 40).normalize("NFKC").replace(/[\s-]/g, "");
  if (!/^\d{6}$/.test(code)) throw err(400, "validation", "A code is 6 digits", { field: "code" });
  const hash = await sha256hex(request);
  const row = await db
    .prepare(
      `UPDATE login_codes SET attempts = attempts + 1
       WHERE request_hash = ?1 AND used_at IS NULL AND expires_at > ?2 AND attempts < ?3
       RETURNING email, code_hash, signup_name, sent_at, attempts`,
    )
    .bind(hash, isoAt(Date.now()), CODE_TRIES)
    .first<{ email: string; code_hash: string; signup_name: string | null; sent_at: string | null; attempts: number }>();
  if (!row) throw codeExpired();
  // a code that never went out is no proof, however well it was guessed
  if (row.sent_at === null || row.code_hash !== (await codeHash(request, code))) {
    const left = CODE_TRIES - row.attempts;
    if (left < 1) throw codeExpired();
    throw err(403, "wrong_code", `That is not the code. ${left} ${left === 1 ? "try" : "tries"} left.`, { field: "code", left });
  }
  // the right code is no failed try, and may have to be sent once more with an answer
  await db.prepare("UPDATE login_codes SET attempts = attempts - 1 WHERE request_hash = ?").bind(hash).run();
  return { hash, email: row.email, signupName: row.signup_name };
}

// The account a code opens while it works, for the statements that spend it: ?1 is the hash of its
// request, ?2 now and ?3 the account the request was let in for. They all run in one transaction and the
// last one marks the code used, so of two requests with one code only the first signs in.
const CODE_WORKS = "request_hash = ?1 AND used_at IS NULL AND expires_at > ?2";
const CODE_OWNER = `(SELECT u.id FROM login_codes l JOIN users u ON u.email = l.email WHERE ${CODE_WORKS} AND u.id = ?3)`;

type Account = { id: string; email: string; name: string; password_hash: string; email_confirmed_at: string | null; created_at: string };

codeRoutes.post("/verify", async (c) => {
  await limitAuthAttempt(c, "login");
  const body = await jsonObject(c);
  const answer = optString(body, "other_access", 10);
  if (answer && answer !== "keep" && answer !== "end") throw err(400, "validation", "Invalid field: other_access (keep or end)", { field: "other_access" });
  const db = c.env.DB;
  const proven = await checkCode(db, body);
  const account = await db
    .prepare("SELECT id, email, name, password_hash, email_confirmed_at, created_at FROM users WHERE email = ?")
    .bind(proven.email)
    .first<Account>();
  if (!account) {
    // the account went while its code was on the way
    if (proven.signupName === null) throw codeExpired();
    await checkSignupBudget(db, c.env);
    return json(await signUp(c.env, proven.hash, proven.email, proven.signupName, ownLanguageOf(c.req)));
  }
  if (account.email_confirmed_at === null && !answer) {
    throw err(409, "confirm_access", "This account can be opened in other ways too. Say whether they are yours: send other_access as keep or end.", {
      field: "other_access",
      password: account.password_hash !== "",
      providers: await connectedAccounts(db, account.id),
      created_at: account.created_at,
    });
  }
  return json(await logIn(db, proven.hash, account, answer === "end"));
});

// What signing in answers. `created` tells whether the account is new.
export type NewSession = { user: { id: string; email: string; name: string }; token: string; created: boolean };

async function logIn(db: D1Database, hash: string, account: Account, end: boolean): Promise<NewSession> {
  const now = isoAt(Date.now());
  const proof = [hash, now, account.id];
  const token = randomToken("pat");
  const results = await db.batch([
    ...(end
      ? [
          db.prepare(`UPDATE users SET password_hash = '' WHERE id = ${CODE_OWNER}`).bind(...proof),
          // whoever made the account may have asked for news, which its owner did not
          db.prepare(`UPDATE notification_settings SET news_at = NULL WHERE user_id = ${CODE_OWNER}`).bind(...proof),
          ...endAccess(db, CODE_OWNER, ...proof),
        ]
      : []),
    db.prepare(`UPDATE users SET email_confirmed_at = ?2 WHERE id = ${CODE_OWNER}`).bind(...proof),
    db
      .prepare(`INSERT INTO tokens (id, user_id, name, token_hash, signed_in_at) SELECT ?4, id, 'login', ?5, ?2 FROM users WHERE id = ${CODE_OWNER}`)
      .bind(...proof, uuid(), await sha256hex(token)),
    db.prepare("UPDATE login_codes SET used_at = ?2 WHERE request_hash = ?1 AND used_at IS NULL").bind(hash, now),
  ]);
  if (!results[results.length - 2].meta.changes) throw codeExpired();
  return { user: { id: account.id, email: account.email, name: account.name }, token, created: false };
}

// Makes the account. When another request made one with this address meanwhile, nothing is written and
// the code still works: sent again, it opens that account, with the question it may need.
async function signUp(env: Bindings, hash: string, email: string, name: string, language: string | null): Promise<NewSession> {
  const db = env.DB;
  const now = isoAt(Date.now());
  const id = uuid();
  const tokenId = uuid();
  const token = randomToken("pat");
  const [made] = await db.batch([
    db
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, email_confirmed_at, language)
         SELECT ?3, email, ?4, '', ?2, ?5 FROM login_codes WHERE ${CODE_WORKS} ON CONFLICT (email) DO NOTHING`,
      )
      .bind(hash, now, id, name, language),
    ...(billingEnabled(env) ? accountPlanInserts(db, id) : []),
    db
      .prepare("INSERT INTO tokens (id, user_id, name, token_hash, signed_in_at) SELECT ?1, id, 'signup', ?2, ?4 FROM users WHERE id = ?3")
      .bind(tokenId, await sha256hex(token), id, now),
    db.prepare("UPDATE login_codes SET used_at = ?2 WHERE request_hash = ?1 AND EXISTS (SELECT 1 FROM users WHERE id = ?3)").bind(hash, now, id),
  ]);
  if (!made.meta.changes) throw err(409, "conflict", "This address got an account a moment ago. Send the code again to log in to it.");
  return { user: { id, email, name }, token, created: true };
}

// For the account's deletion: a code still out no longer works, and forgets the name. The rows stay for
// their day, since otherwise making and deleting accounts would get around the limits.
export const endCodesOf = (db: D1Database, userId: string): D1PreparedStatement =>
  db
    .prepare("UPDATE login_codes SET used_at = COALESCE(used_at, ?2), signup_name = CASE WHEN signup_name IS NULL THEN NULL ELSE '' END WHERE email = (SELECT email FROM users WHERE id = ?1)")
    .bind(userId, isoAt(Date.now()));

// Hourly (the scheduled handler in index.ts): codes older than the day the limits look back on. Every
// use checks expiry on its own, so this only frees space.
export async function cleanupLoginCodes(db: D1Database, now = Date.now()): Promise<void> {
  await db.prepare("DELETE FROM login_codes WHERE created_at <= ?").bind(isoAt(now - DAY_MS)).run();
}
