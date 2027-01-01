// Password reset by email. Someone who lost their password asks for a link with their account's
// address, opens it and chooses a new password, which signs them in. Mounted at /v1/auth/password.
//
// Asking answers the same whether an account has the address or not, and at the same time: the
// lookup, the limits and the email come after the answer. A link works once and for an hour. Setting
// the password ends every sign-in, personal token and connected app the account had, and disconnects
// its Google and GitHub accounts, since whoever knew the old password may have made them; project API
// keys belong to their projects and stay. An account made without a password gets its first one so.
//
// It is off until the instance can send email (worker/email.ts).

import { Hono } from "hono";
import { checkPassword, createPat, endAccess, hashPassword } from "./auth.ts";
import { inLanguage, languageOf } from "./i18n.ts";
import { mailer, resetEmail, sendEmail } from "./email.ts";
import type { Mailer } from "./email.ts";
import { limitAuthAttempt, resetEmailLimit } from "./limits.ts";
import { webOrigin } from "./site.ts";
import type { Bindings, Variables } from "./types.ts";
import { ApiError, emailField, err, inBackground, isoAt, json, jsonObject, randomSecret, reqString, sha256hex } from "./util.ts";

type Env = { Bindings: Bindings; Variables: Variables };

export const passwordRoutes = new Hono<Env>();

// minutes a link works
const RESET_TTL_MINUTES = 60;
// The links one account gets: at most one in this many minutes, and this many a day. A request past
// that answers as usual and sends nothing, so nobody can fill a mailbox.
const RESET_INTERVAL_MINUTES = 2;
const RESETS_PER_ACCOUNT = 5;
const DAY_MS = 86_400_000;

// The sender of the links, or null when password reset is off.
export function resetMailer(env: Bindings): Mailer | null {
  return resetEmailLimit(env) > 0 ? mailer(env) : null;
}

function requireResetMailer(env: Bindings): Mailer {
  const mail = resetMailer(env);
  if (!mail) throw err(503, "email_unavailable", "This instance sends no email, so it cannot reset passwords. Ask whoever runs it.");
  return mail;
}

passwordRoutes.post("/forgot", async (c) => {
  const mail = requireResetMailer(c.env);
  await limitAuthAttempt(c, "reset");
  const email = emailField(await jsonObject(c));
  inBackground(c, sendLink(c.env, mail, email, webOrigin(c.req.url), languageOf(c.req)));
  return json({ ok: true });
});

// Sends a link to the account with this address, if there is one and it may get another. The limits
// are part of the insert, so requests that race cannot pass them together. The instance's own limit
// goes to its log only: an answer that told it is reached would tell whose address used up the last
// link. A link whose email could not be sent is forgotten, so the person can ask again at once.
async function sendLink(env: Bindings, mail: Mailer, email: string, origin: string, language: string | null): Promise<void> {
  const db = env.DB;
  try {
    const user = await db.prepare("SELECT id, email, language FROM users WHERE email = ?").bind(email).first<{ id: string; email: string; language: string | null }>();
    if (!user) return;
    const token = randomSecret();
    const hash = await sha256hex(token);
    const now = Date.now();
    const dayAgo = isoAt(now - DAY_MS);
    const limit = resetEmailLimit(env);
    const stored = await db
      .prepare(
        `INSERT INTO password_resets (token_hash, user_id, created_at, expires_at)
         SELECT ?1, ?2, ?3, ?4
         WHERE (SELECT COUNT(*) FROM password_resets WHERE created_at > ?5) < ?6
           AND (SELECT COUNT(*) FROM password_resets WHERE user_id = ?2 AND created_at > ?5) < ?7
           AND NOT EXISTS (SELECT 1 FROM password_resets WHERE user_id = ?2 AND created_at > ?8)`,
      )
      .bind(
        hash,
        user.id,
        isoAt(now),
        isoAt(now + RESET_TTL_MINUTES * 60_000),
        dayAgo,
        limit,
        RESETS_PER_ACCOUNT,
        isoAt(now - RESET_INTERVAL_MINUTES * 60_000),
      )
      .run();
    if (!stored.meta.changes) {
      const sent = await db.prepare("SELECT COUNT(*) AS n FROM password_resets WHERE created_at > ?").bind(dayAgo).first<{ n: number }>();
      if ((sent?.n ?? 0) >= limit) {
        const message = "no more password reset links go out for now: the instance has sent all it may in 24 hours (RESET_EMAIL_DAILY_LIMIT)";
        console.warn(JSON.stringify({ level: "warn", message, limit }));
      }
      return;
    }
    try {
      // after the #, where neither a server log nor a referrer header sees the token
      await sendEmail(mail, user.email, await inLanguage(env, "emails", language ?? user.language, () => resetEmail(`${origin}/#/reset?token=${token}`)));
    } catch (e) {
      await db.prepare("DELETE FROM password_resets WHERE token_hash = ?").bind(hash).run();
      throw e;
    }
  } catch (e) {
    // never the address or the link
    const code = e !== null && typeof e === "object" && "code" in e ? String(e.code) : null;
    console.error(
      JSON.stringify({ level: "error", message: "a password reset link could not be sent", code, error: e instanceof Error ? e.name : "unknown" }),
    );
  }
}

// The account a link belongs to while it works, for the statements that spend it: ?1 is the hash of
// its token and ?2 now. They all run in one transaction and the last one marks the link used, so of
// two requests with one link only the first finds it working.
const LINK_OWNER = "(SELECT user_id FROM password_resets WHERE token_hash = ?1 AND used_at IS NULL AND expires_at > ?2)";

const linkExpired = () => new ApiError(410, "expired", "This link has expired or was already used. Ask for a new one.");

passwordRoutes.post("/reset", async (c) => {
  await limitAuthAttempt(c, "login");
  const body = await jsonObject(c);
  const token = reqString(body, "token", 200);
  const password = checkPassword(body);
  const db = c.env.DB;
  const hash = await sha256hex(token);
  const now = isoAt(Date.now());
  const user = await db
    .prepare(`SELECT id, email, name FROM users WHERE id = ${LINK_OWNER}`)
    .bind(hash, now)
    .first<{ id: string; email: string; name: string }>();
  if (!user) throw linkExpired();
  const passwordHash = await hashPassword(password);
  const [, changed] = await db.batch([
    // Until now nobody had shown that the address is theirs, so somebody else may have asked for news. Google or
    // GitHub showed it for an account without a password.
    db
      .prepare(`UPDATE notification_settings SET news_at = NULL WHERE user_id = (SELECT id FROM users WHERE id = ${LINK_OWNER} AND email_confirmed_at IS NULL AND password_hash <> '')`)
      .bind(hash, now),
    // the link came by email, so whoever has it reads the mail of this address
    db.prepare(`UPDATE users SET password_hash = ?3, email_confirmed_at = ?2 WHERE id = ${LINK_OWNER}`).bind(hash, now, passwordHash),
    ...endAccess(db, LINK_OWNER, hash, now),
    // every link of the account, this one included
    db.prepare(`UPDATE password_resets SET used_at = ?2 WHERE used_at IS NULL AND user_id = ${LINK_OWNER}`).bind(hash, now),
  ]);
  if (!changed.meta.changes) throw linkExpired();
  const pat = await createPat(db, user.id, "login", { passwordHash });
  return json({ user: { id: user.id, email: user.email, name: user.name }, token: pat.token });
});

// Hourly (the scheduled handler in index.ts): links older than the day the limits look back on.
// Every use checks expiry on its own, so this only frees space.
export async function cleanupPasswordResets(db: D1Database, now = Date.now()): Promise<void> {
  await db.prepare("DELETE FROM password_resets WHERE created_at <= ?").bind(isoAt(now - DAY_MS)).run();
}
