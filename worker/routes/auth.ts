import { Hono, type Context } from "hono";
import { LANGUAGES, isLanguage } from "../../public/js/languages.js";
import { checkPassword, hashPassword, verifyPassword, createPat, requireUser, requireSessionUser } from "../auth.ts";
import { frontierMakers } from "../frontier.ts";
import { guideMailer } from "../guide-emails.ts";
import { ownLanguageOf } from "../i18n.ts";
import { checkSignupBudget, limitAuthAttempt } from "../limits.ts";
import { codeMailer } from "../login-code.ts";
import { resetMailer } from "../password-reset.ts";
import { accountPlanInserts, billingEnabled } from "../plans.ts";
import { providerLinks } from "../providers.ts";
import { siteOf, webOrigin } from "../site.ts";
import { requireBrowserCheck, turnstileConfig } from "../turnstile.ts";
import type { Bindings, Variables } from "../types.ts";
import { EMAIL_RE, err, json, jsonObject, reqString, optString, uuid } from "../util.ts";

type Env = { Bindings: Bindings; Variables: Variables };
export const authRoutes = new Hono<Env>();

// What the pages before sign-in need to know: the Turnstile site key when sign-ups need a browser
// check, whether the instance sells plans, whether it can email a password reset link and a login code, whether
// new people get emails that help them start, which of Google and GitHub it has and where they start, whose models beside those at Cloudflare read what AI
// translates, and who runs it, for the public pages (null on an instance without them). The public pages carry the
// same (worker/pages/app-pages.ts).
export const authConfig = (env: Bindings, requestUrl: string) => ({
  turnstile_site_key: turnstileConfig(env)?.siteKey ?? null,
  billing: billingEnabled(env),
  password_reset: resetMailer(env) !== null,
  email_code: codeMailer(env) !== null,
  guide_emails: guideMailer(env) !== null,
  providers: providerLinks(env, webOrigin(requestUrl)),
  ai_makers: frontierMakers(env),
  site: siteOf(env),
});
export type AuthConfig = ReturnType<typeof authConfig>;

authRoutes.get("/config", (c) => json(authConfig(c.env, c.req.url)));

authRoutes.post("/signup", async (c) => {
  await limitAuthAttempt(c, "signup");
  await checkSignupBudget(c.env.DB, c.env);
  const body = await c.req.json().catch(() => ({}));
  const email = reqString(body, "email", 254).toLowerCase();
  if (!EMAIL_RE.test(email)) throw err(400, "validation", "Invalid email address");
  const password = checkPassword(body);
  const name = optString(body, "name", 100) || email.split("@")[0];

  // With Turnstile configured, the browser check comes before anything is looked up or stored.
  await requireBrowserCheck(c.env, c.req, body);

  const existing = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (existing) throw err(409, "conflict", "Email already registered");

  const id = uuid();
  const pwHash = await hashPassword(password);
  // With billing on, the account starts on the Free plan, with its welcome credits, in the same
  // transaction as the user. With billing off a sign-up writes what it wrote before plans existed: the
  // plan's row is created when something needs it, and the hourly cron adds missing rows once billing is
  // on (worker/plans.ts).
  const user = c.env.DB.prepare("INSERT INTO users (id, email, name, password_hash, language) VALUES (?, ?, ?, ?, ?)").bind(id, email, name, pwHash, ownLanguageOf(c.req));
  await c.env.DB.batch(billingEnabled(c.env) ? [user, ...accountPlanInserts(c.env.DB, id)] : [user]);

  const pat = await createPat(c.env.DB, id, "signup", { passwordHash: pwHash });
  return json({ user: { id, email, name }, token: pat.token }, 201);
});

authRoutes.post("/login", async (c) => {
  // counted before the password check, so failed guesses count too
  await limitAuthAttempt(c, "login");
  const body = await c.req.json().catch(() => ({}));
  const email = reqString(body, "email", 254).toLowerCase();
  const password = reqString(body, "password", 1024);

  const user = await c.env.DB
    .prepare("SELECT id, email, name, password_hash FROM users WHERE email = ?")
    .bind(email)
    .first<{ id: string; email: string; name: string; password_hash: string }>();
  if (!user) throw err(401, "unauthorized", "Invalid email or password");

  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) throw err(401, "unauthorized", "Invalid email or password");

  const pat = await createPat(c.env.DB, user.id, "login", { passwordHash: user.password_hash });
  return json({ user: { id: user.id, email: user.email, name: user.name }, token: pat.token });
});

authRoutes.post("/logout", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  await c.env.DB.prepare("DELETE FROM tokens WHERE id = ?").bind(actor.tokenId).run();
  return json({ ok: true });
});

export async function meHandler(c: {
  get: (k: string) => unknown;
  env: { DB: D1Database };
}): Promise<Response> {
  const actor = requireUser(c.get("actor") as import("../auth.ts").Actor | null);
  const user = await c.env.DB
    .prepare("SELECT id, email, name, language, created_at FROM users WHERE id = ?")
    .bind(actor.userId)
    .first();
  if (!user) throw err(404, "not_found", "User not found");
  return json({ user });
}

export async function updateMeHandler(c: Context<Env>): Promise<Response> {
  const actor = requireSessionUser(c.get("actor"));
  const { language } = await jsonObject(c);
  if (typeof language !== "string" || !isLanguage(language)) {
    throw err(400, "validation", `language must be one of ${Object.keys(LANGUAGES).join(", ")}`, { field: "language" });
  }
  await c.env.DB.prepare("UPDATE users SET language = ? WHERE id = ?").bind(language, actor.userId).run();
  return meHandler(c);
}

authRoutes.get("/tokens", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const rows = await c.env.DB
    .prepare("SELECT id, name, created_at, last_used_at FROM tokens WHERE user_id = ? ORDER BY created_at DESC")
    .bind(actor.userId)
    .all<{ id: string; name: string; created_at: string; last_used_at: string | null }>();
  return json({ data: (rows.results ?? []).map((t) => ({ ...t, current: t.id === actor.tokenId })) });
});

authRoutes.post("/tokens", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const body = await c.req.json().catch(() => ({}));
  const name = optString(body, "name", 100) || "token";
  const pat = await createPat(c.env.DB, actor.userId, name, { tokenId: actor.tokenId });
  return json({ id: pat.id, token: pat.token }, 201);
});

authRoutes.delete("/tokens/:id", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const res = await c.env.DB
    .prepare("DELETE FROM tokens WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), actor.userId)
    .run();
  if (!res.meta.changes) throw err(404, "not_found", "Token not found");
  return json({ ok: true });
});
