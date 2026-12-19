import { Hono } from "hono";
import { hashPassword, verifyPassword, createPat, requireUser, requireSessionUser } from "../auth.ts";
import { isAdminEmail } from "../billing.ts";
import { checkSignupBudget, limitAuthAttempt } from "../limits.ts";
import { accountPlanInsert, billingEnabled } from "../plans.ts";
import { turnstileConfig, verifyTurnstile } from "../turnstile.ts";
import type { Bindings, Variables } from "../types.ts";
import { err, json, reqString, optString, uuid } from "../util.ts";

export const authRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// What a sign-up form needs to know: the Turnstile site key when sign-ups need a browser check, and
// whether the instance sells plans, so the dashboard links its pricing and billing pages.
authRoutes.get("/config", (c) =>
  json({ turnstile_site_key: turnstileConfig(c.env)?.siteKey ?? null, billing: billingEnabled(c.env) }),
);

authRoutes.post("/signup", async (c) => {
  await limitAuthAttempt(c, "signup");
  await checkSignupBudget(c.env.DB, c.env);
  const body = await c.req.json().catch(() => ({}));
  const email = reqString(body, "email", 254).toLowerCase();
  if (!EMAIL_RE.test(email)) throw err(400, "validation", "Invalid email address");
  const password = reqString(body, "password", 1024);
  if (password.length < 8) throw err(400, "validation", "Password must be at least 8 characters");
  const name = optString(body, "name", 100) || email.split("@")[0];

  // With Turnstile configured, the browser check comes before anything is looked up or stored.
  const turnstile = turnstileConfig(c.env);
  if (turnstile) {
    const outcome = await verifyTurnstile(turnstile, body["turnstile_token"], {
      requestHost: new URL(c.req.url).hostname,
      remoteIp: c.req.header("cf-connecting-ip") ?? null,
    });
    if (outcome === "missing") {
      throw err(400, "validation", "Complete the browser check on the sign-up form first", { field: "turnstile_token" });
    }
    if (outcome === "failed") {
      throw err(403, "captcha_failed", "The browser check did not pass or has expired. Complete it again and resubmit");
    }
    if (outcome === "unavailable") {
      throw err(503, "captcha_unavailable", "The browser check cannot be verified right now. Try again in a minute");
    }
  }

  // An address listed in ADMIN_EMAILS gets the very answer a taken one gets, after the same lookup:
  // admin rights go to an account that existed before its address was listed, never to whoever
  // registers a listed address first, and the answer does not tell which addresses are listed.
  const existing = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (existing || isAdminEmail(c.env, email)) throw err(409, "conflict", "Email already registered");

  const id = uuid();
  const pwHash = await hashPassword(password);
  // With billing on, the account starts on the Free plan in the same transaction as the user. With
  // billing off a sign-up writes what it wrote before plans existed: the plan's row is created when
  // something needs it, and the hourly cron adds missing rows once billing is on (worker/plans.ts).
  const user = c.env.DB.prepare("INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, ?)").bind(id, email, name, pwHash);
  await c.env.DB.batch(billingEnabled(c.env) ? [user, accountPlanInsert(c.env.DB, id)] : [user]);

  const pat = await createPat(c.env.DB, id, "signup");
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

  const pat = await createPat(c.env.DB, user.id, "login");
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
    .prepare("SELECT id, email, name, created_at FROM users WHERE id = ?")
    .bind(actor.userId)
    .first();
  if (!user) throw err(404, "not_found", "User not found");
  return json({ user });
}

authRoutes.get("/tokens", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const rows = await c.env.DB
    .prepare("SELECT id, name, created_at, last_used_at FROM tokens WHERE user_id = ? ORDER BY created_at DESC")
    .bind(actor.userId)
    .all();
  return json({ data: rows.results ?? [] });
});

authRoutes.post("/tokens", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const body = await c.req.json().catch(() => ({}));
  const name = optString(body, "name", 100) || "token";
  const pat = await createPat(c.env.DB, actor.userId, name);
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
