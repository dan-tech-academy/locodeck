// Signing in with Google or GitHub, and which ways lead into an account. Mounted at /v1/auth. How the
// Worker learns who came back from a provider is in worker/providers.ts.
//
// A person is known by the id the provider gives them, never by their address: an address can change
// hands, and what a provider says about it may be years old. So when the address of someone new here
// already has an account, nothing is joined. They log in to that account once, the way they already
// can, and connect the provider to it from inside. An account has at most one of each provider.

import { Hono } from "hono";
import { RECENT_MINUTES, connectedAccounts, createPat, requireSessionUser, signedInRecently } from "./auth.ts";
import type { ConnectedAccount } from "./auth.ts";
import { ownLanguageOf } from "./i18n.ts";
import { checkSignupBudget, limitAuthAttempt } from "./limits.ts";
import { codeMailer } from "./login-code.ts";
import type { NewSession } from "./login-code.ts";
import { accountPlanInserts, billingEnabled } from "./plans.ts";
import { enabledProviders, noVerifiedEmail, personFrom, providerName, requireProvider } from "./providers.ts";
import type { Person, ProviderId } from "./providers.ts";
import { webOrigin } from "./site.ts";
import type { Bindings, Variables } from "./types.ts";
import { type ApiError, err, json, jsonObject, nowIso, reqString, uuid } from "./util.ts";

type Env = { Bindings: Bindings; Variables: Variables };

export const identityRoutes = new Hono<Env>();

// What a provider's answer to the browser may carry on to the page.
const CALLBACK_PARAMS = ["code", "state", "error"];

// Where Google and GitHub send the browser. The page that takes over is behind the hash, which
// neither of them can address, so this only passes the answer on. The part after the hash is never
// sent to a server, and the page takes the code out of the address before it does anything else.
identityRoutes.get("/providers/:provider/callback", (c) => {
  const to = new URLSearchParams({ provider: requireProvider(c.env, c.req.param("provider")) });
  const sent = new URL(c.req.url).searchParams;
  for (const name of CALLBACK_PARAMS) {
    const value = sent.get(name);
    if (value) to.set(name, value);
  }
  const res = c.redirect(`/#/continue?${to}`, 302);
  res.headers.set("cache-control", "no-store");
  res.headers.set("referrer-policy", "no-referrer");
  return res;
});

// The person who came back from the provider with this code.
export async function provenPerson(c: { env: Bindings; req: { url: string } }, id: ProviderId, body: Record<string, unknown>): Promise<Person> {
  return personFrom(c.env, id, {
    code: reqString(body, "code", 2048),
    verifier: reqString(body, "code_verifier", 128),
    origin: webOrigin(c.req.url),
  });
}

identityRoutes.post("/providers/:provider", async (c) => {
  const id = requireProvider(c.env, c.req.param("provider"));
  await limitAuthAttempt(c, "login");
  const person = await provenPerson(c, id, await jsonObject(c));
  const session = (await logIn(c.env.DB, id, person)) ?? (await signUp(c.env, id, person, ownLanguageOf(c.req)));
  return json(session);
});

async function logIn(db: D1Database, provider: ProviderId, person: Person): Promise<NewSession | null> {
  const user = await db
    .prepare("SELECT u.id, u.email, u.name FROM identities i JOIN users u ON u.id = i.user_id WHERE i.provider = ? AND i.subject = ?")
    .bind(provider, person.subject)
    .first<{ id: string; email: string; name: string }>();
  if (!user) return null;
  // a GitHub login or an address may have changed since
  await db
    .prepare("UPDATE identities SET label = ?3 WHERE provider = ?1 AND subject = ?2 AND label <> ?3")
    .bind(provider, person.subject, person.label)
    .run();
  const pat = await createPat(db, user.id, "login", { provider, subject: person.subject });
  return { user, token: pat.token, created: false };
}

async function signUp(env: Bindings, provider: ProviderId, person: Person, language: string | null): Promise<NewSession> {
  const db = env.DB;
  const { email, name, subject, label } = person;
  if (!email) throw noVerifiedEmail(providerName(provider));
  if (await db.prepare("SELECT 1 AS found FROM users WHERE email = ?").bind(email).first()) throw await accountExists(db, provider, email);
  await checkSignupBudget(db, env);
  const id = uuid();
  const now = nowIso();
  // One transaction, which writes nothing when another request made this account a moment ago.
  const [made] = await db.batch([
    db
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, language) SELECT ?1, ?2, ?3, '', ?6
         WHERE NOT EXISTS (SELECT 1 FROM identities WHERE provider = ?4 AND subject = ?5) ON CONFLICT (email) DO NOTHING`,
      )
      .bind(id, email, name, provider, subject, language),
    ...(billingEnabled(env) ? accountPlanInserts(db, id) : []),
    db
      .prepare("INSERT INTO identities (provider, subject, user_id, label, created_at) SELECT ?1, ?2, id, ?4, ?5 FROM users WHERE id = ?3")
      .bind(provider, subject, id, label, now),
  ]);
  if (!made.meta.changes) {
    const session = await logIn(db, provider, person);
    if (session) return session;
    throw await accountExists(db, provider, email);
  }
  const pat = await createPat(db, id, "signup", { provider, subject });
  return { user: { id, email, name }, token: pat.token, created: true };
}

// Names the providers that do open the account, since signing in with any other would make a new one.
async function accountExists(db: D1Database, provider: ProviderId, email: string): Promise<ApiError> {
  const open = await db
    .prepare("SELECT i.provider FROM identities i JOIN users u ON u.id = i.user_id WHERE u.email = ? ORDER BY i.provider")
    .bind(email)
    .all<{ provider: string }>();
  return err(409, "account_exists", `This address already has an account. Log in to it once, then connect ${providerName(provider)} to it.`, {
    provider,
    email,
    open: open.results.map((row) => row.provider),
  });
}

type Methods = { email: string; password: boolean; email_code: boolean; providers: ConnectedAccount[]; can_connect: boolean };

async function methodsOf(env: Bindings, { userId, tokenId }: { userId: string; tokenId: string }): Promise<Methods> {
  const user = await env.DB
    .prepare("SELECT email, password_hash <> '' AS password FROM users WHERE id = ?")
    .bind(userId)
    .first<{ email: string; password: number }>();
  if (!user) throw err(401, "unauthorized", "Missing or invalid credentials");
  return {
    email: user.email,
    password: user.password === 1,
    email_code: codeMailer(env) !== null,
    providers: await connectedAccounts(env.DB, userId),
    can_connect: await signedInRecently(env.DB, tokenId),
  };
}

// The ways that lead into the signed-in person's account.
identityRoutes.get("/methods", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  return json(await methodsOf(c.env, actor));
});

// Whoever connects an account can come back with it, even once the token they did it with is gone. So
// it takes a recent sign-in, which a personal token never is.
identityRoutes.post("/methods/:provider", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const provider = requireProvider(c.env, c.req.param("provider"));
  await limitAuthAttempt(c, "login");
  if (!(await signedInRecently(c.env.DB, actor.tokenId))) {
    throw err(403, "sign_in_again", `Log in again to connect ${providerName(provider)}: that takes a sign-in from the last ${RECENT_MINUTES} minutes.`, { provider });
  }
  const person = await provenPerson(c, provider, await jsonObject(c));
  const db = c.env.DB;
  // The session is checked once more as it is stored: a password reset meanwhile must leave nothing
  // behind that was asked for before it.
  const stored = await db
    .prepare(
      `INSERT INTO identities (provider, subject, user_id, label, created_at)
       SELECT ?1, ?2, user_id, ?4, ?5 FROM tokens WHERE id = ?6 AND user_id = ?3 ON CONFLICT DO NOTHING`,
    )
    .bind(provider, person.subject, actor.userId, person.label, nowIso(), actor.tokenId)
    .run();
  if (!stored.meta.changes) {
    const name = providerName(provider);
    const owner = await db.prepare("SELECT user_id FROM identities WHERE provider = ? AND subject = ?").bind(provider, person.subject).first<{ user_id: string }>();
    if (owner && owner.user_id !== actor.userId) {
      throw err(409, "conflict", `This ${name} account already opens another locodeck account.`, { provider });
    }
    if (!owner) {
      const other = (await connectedAccounts(db, actor.userId)).find((a) => a.provider === provider);
      if (!other) throw err(401, "unauthorized", "Missing or invalid credentials");
      throw err(409, "conflict", `Your account is already connected to ${name} as ${other.label}. Disconnect that first.`, { provider });
    }
  }
  return json(await methodsOf(c.env, actor));
});

// Disconnecting keeps a way in: a password, a code by email, or another provider the instance still
// has. That is part of the delete, so two requests at once cannot take the last two.
identityRoutes.delete("/methods/:provider", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const provider = c.req.param("provider");
  const db = c.env.DB;
  const others = enabledProviders(c.env).filter((id) => id !== provider);
  const gone = await db
    .prepare(
      `DELETE FROM identities WHERE user_id = ?1 AND provider = ?2
       AND (?3 = 1 OR EXISTS (SELECT 1 FROM users WHERE id = ?1 AND password_hash <> '')
            OR EXISTS (SELECT 1 FROM identities WHERE user_id = ?1 AND provider IN (SELECT value FROM json_each(?4))))`,
    )
    .bind(actor.userId, provider, codeMailer(c.env) ? 1 : 0, JSON.stringify(others))
    .run();
  if (!gone.meta.changes) {
    const connected = (await connectedAccounts(db, actor.userId)).some((a) => a.provider === provider);
    if (!connected) throw err(404, "not_found", "Your account is not connected to this provider");
    throw err(409, "last_method", `${providerName(provider)} is the only way into your account. Connect another one first.`, { provider });
  }
  return json(await methodsOf(c.env, actor));
});
