import { CREATOR_COLUMNS_SQL, SEAT_SUSPENDED_MESSAGE, creatorAccess, creatorJoinsSql, creatorRights } from "./core.ts";
import type { CreatorAccess, CreatorRow } from "./core.ts";
import type { Access } from "./permissions.ts";
import { billingEnabled } from "./plans.ts";
import type { Bindings } from "./types.ts";
import { ApiError, err, isoAt, randomToken, reqString, sha256hex } from "./util.ts";

// workerd caps PBKDF2 at 100k iterations
const PBKDF2_ITERATIONS = 100_000;
const te = new TextEncoder();

function b64encode(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function b64decode(s: string): Uint8Array {
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey("raw", te.encode(password), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    key,
    256,
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64encode(salt)}$${b64encode(bits)}`;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1) return false;
  const salt = b64decode(parts[2]);
  const expected = b64decode(parts[3]);
  const bits = new Uint8Array(await pbkdf2(password, salt, iterations));
  return timingSafeEqual(bits, expected);
}

// The new password in a sign-up or a password reset.
export function checkPassword(body: Record<string, unknown>): string {
  const password = reqString(body, "password", 1024);
  if (password.length < 8) throw err(400, "validation", "Password must be at least 8 characters", { field: "password" });
  return password;
}

// A user actor with `scopes` is delegated: it comes from an OAuth access token granted to a
// connected app and may only do what those scopes allow. Without `scopes` it is a full session.
export type Actor =
  | { type: "user"; userId: string; tokenId: string; scopes?: string[]; oauthClientId?: string; oauthClientName?: string }
  // ownerId: the project owner, whose account the key's requests count against (worker/limits.ts).
  // createdBy: who created the key (null: the owner, from before creators were recorded), and
  // creator whether that person has access to the project now: a key whose creator has none is
  // refused before any route runs (pausedKeyError). access: what they may do in it now, which the key
  // can do at most, within its scopes.
  | {
      type: "api_key";
      projectId: string;
      apiKeyId: string;
      ownerId: string;
      scopes: string[];
      createdBy: string | null;
      creator: CreatorAccess;
      access: Access;
    };

// Requests built in-process by the MCP endpoint carry the caller's already-resolved actor here.
// Only code holding the Request object can add an entry, so nothing from the network can set it.
export const internalActors = new WeakMap<Request, Actor>();

// Token, key and connected-app lists show when each was last used. A D1 write costs far more than
// a read, so the time is written at most once per interval, not on every request.
export const ACTIVITY_UPDATE_INTERVAL = 5 * 60 * 1000;

export function activityIsStale(lastUsedAt: string | null): boolean {
  return !lastUsedAt || Date.parse(lastUsedAt) < Date.now() - ACTIVITY_UPDATE_INTERVAL;
}

// `waitUntil` keeps the activity update alive after the response is sent. A project API key's lookup
// also reads whether the person who created it has access to its project now, and what they may do in
// it, in the same query.
export async function resolveActor(
  env: Bindings,
  authHeader: string | null,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<Actor | null> {
  const db = env.DB;
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token.startsWith("ldk_")) return null;
  const hash = await sha256hex(token);
  const touch = (table: "tokens" | "api_keys", id: string, lastUsedAt: string | null) => {
    if (!activityIsStale(lastUsedAt)) return;
    const update = db
      .prepare(`UPDATE ${table} SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
      .bind(id)
      .run()
      .catch(() => {});
    waitUntil?.(update);
  };

  if (token.startsWith("ldk_pat_")) {
    const row = await db
      .prepare("SELECT id, user_id, last_used_at FROM tokens WHERE token_hash = ?")
      .bind(hash)
      .first<{ id: string; user_id: string; last_used_at: string | null }>();
    if (!row) return null;
    touch("tokens", row.id, row.last_used_at);
    return { type: "user", userId: row.user_id, tokenId: row.id };
  }

  if (token.startsWith("ldk_prj_")) {
    const row = await db
      .prepare(
        `SELECT a.id, a.project_id, a.scopes, a.last_used_at, a.created_by, p.owner_id, ${CREATOR_COLUMNS_SQL}
         FROM api_keys a JOIN projects p ON p.id = a.project_id
         ${creatorJoinsSql("a", "p")}
         WHERE a.key_hash = ?`,
      )
      .bind(hash)
      .first<{ id: string; project_id: string; scopes: string; last_used_at: string | null } & CreatorRow>();
    if (!row) return null;
    const creator = creatorAccess(row, billingEnabled(env));
    // a refused key was not used
    if (creator === "active") touch("api_keys", row.id, row.last_used_at);
    return {
      type: "api_key",
      projectId: row.project_id,
      apiKeyId: row.id,
      ownerId: row.owner_id,
      scopes: row.scopes.split(","),
      createdBy: row.created_by,
      creator,
      access: creatorRights(row),
    };
  }

  return null;
}

export const KEY_CREATOR_REMOVED_MESSAGE =
  "This API key does not work: the person who created it no longer has access to the project. It works again if they get access back; ask the project's owner for another key.";

/**
 * The refusal for a project API key whose creator has no access to its project now, or null for
 * any other credential: 401 when the creator was removed or left, 403 seat_suspended while their
 * seat is suspended, as their own requests get.
 */
export function pausedKeyError(actor: Actor | null): ApiError | null {
  if (actor?.type !== "api_key" || actor.creator === "active") return null;
  if (actor.creator === "suspended") return err(403, "seat_suspended", SEAT_SUSPENDED_MESSAGE);
  return err(401, "unauthorized", KEY_CREATOR_REMOVED_MESSAGE);
}

export function requireUser(actor: Actor | null): Extract<Actor, { type: "user" }> {
  if (!actor || actor.type !== "user") {
    throw err(401, "unauthorized", "A user token is required (login or PAT)");
  }
  return actor;
}

// Full user session (PAT from login/signup or a personal token), never a delegated OAuth actor.
// Used where a connected app must not act: approving consents and managing connected apps.
export function requireSessionUser(actor: Actor | null): Extract<Actor, { type: "user" }> {
  const user = requireUser(actor);
  if (user.scopes) throw err(403, "forbidden", "This action needs a signed-in session, not a connected app");
  return user;
}

export function hasScope(actor: Actor, scope: string): boolean {
  return !actor.scopes || actor.scopes.includes(scope);
}

// What a credential may do, in this order: every scope for a signed-in session, those of the key or
// the connected app otherwise.
export function grantedScopes(actor: Actor): string[] {
  return ["read", "write", "translate"].filter((scope) => hasScope(actor, scope));
}

export function requireScope(actor: Actor | null, scope: "read" | "write" | "translate"): Actor {
  if (!actor) throw err(401, "unauthorized", "Missing or invalid credentials");
  if (!hasScope(actor, scope)) {
    const who = actor.type === "api_key" ? "API key" : "Connected app";
    throw err(403, "forbidden", `${who} lacks the '${scope}' scope`);
  }
  return actor;
}

// Whether a credential is one that only people of the project have. A key that only reads can stand in a
// public page, for in-context editing (site/docs/in-context-editing.md), where every visitor has it.
export const isInsider = (actor: Actor): boolean => actor.type === "user" || hasScope(actor, "write") || hasScope(actor, "translate");

// For what people deleted and did, which a project's strings do not show any more, and for what they say
// about them.
export function requireInsider(actor: Actor | null): Actor {
  const a = requireScope(actor, "read");
  if (!isInsider(a)) {
    throw err(403, "forbidden", "An API key that only reads cannot see this, as such a key may be public. Use a key that may also write, or sign in.");
  }
  return a;
}

// What a personal token is made on: the password the person just proved they know, by the hash it
// was checked against, the Google or GitHub account they just signed in with, or the session that asks.
export type TokenGround = { passwordHash: string } | { provider: string; subject: string } | { tokenId: string };

// how long after signing in a person may connect a Google or GitHub account
export const RECENT_MINUTES = 15;

const GROUND_GONE = "Missing or invalid credentials";

// The statement that stores the token checks its ground once more. A password reset, a log-out or
// the account's deletion may have happened since the request was let in, and must leave no token
// behind that was asked for with the old password, account or session. Only a token made from another
// one is no sign-in (signed_in_at stays null).
export async function createPat(db: D1Database, userId: string, name: string, ground: TokenGround): Promise<{ id: string; token: string }> {
  const id = crypto.randomUUID();
  const token = randomToken("pat");
  const [holds, gone, ...binds] =
    "passwordHash" in ground
      ? ["SELECT 1 FROM users WHERE id = ?2 AND password_hash = ?5", "Invalid email or password", ground.passwordHash]
      : "subject" in ground
        ? ["SELECT 1 FROM identities WHERE user_id = ?2 AND provider = ?5 AND subject = ?6", GROUND_GONE, ground.provider, ground.subject]
        : ["SELECT 1 FROM tokens WHERE id = ?5 AND user_id = ?2", GROUND_GONE, ground.tokenId];
  const signedIn = "tokenId" in ground ? "NULL" : "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
  const stored = await db
    .prepare(`INSERT INTO tokens (id, user_id, name, token_hash, signed_in_at) SELECT ?1, ?2, ?3, ?4, ${signedIn} WHERE EXISTS (${holds})`)
    .bind(id, userId, name, await sha256hex(token), ...binds)
    .run();
  if (!stored.meta.changes) throw err(401, "unauthorized", gone);
  return { id, token };
}

// The statements that end what opens an account besides its password: every sign-in, personal token
// and connected app, and the Google and GitHub accounts connected to it. `owner` is SQL for the
// account's id, with `binds` as its parameters. For a password reset, and for someone who proves that
// the address is theirs and does not know who else can get in.
export function endAccess(db: D1Database, owner: string, ...binds: unknown[]): D1PreparedStatement[] {
  const grants = `(SELECT id FROM oauth_grants WHERE user_id = ${owner})`;
  return [
    `DELETE FROM tokens WHERE user_id = ${owner}`,
    `DELETE FROM oauth_tokens WHERE grant_id IN ${grants}`,
    `DELETE FROM oauth_codes WHERE grant_id IN ${grants}`,
    `DELETE FROM oauth_grants WHERE user_id = ${owner}`,
    `DELETE FROM identities WHERE user_id = ${owner}`,
  ].map((sql) => db.prepare(sql).bind(...binds));
}

// Whether the person signed in on this token a moment ago. For what a stolen token must not do.
export async function signedInRecently(db: D1Database, tokenId: string): Promise<boolean> {
  const since = isoAt(Date.now() - RECENT_MINUTES * 60_000);
  return (await db.prepare("SELECT 1 AS found FROM tokens WHERE id = ? AND signed_in_at > ?").bind(tokenId, since).first()) !== null;
}

export type ConnectedAccount = { provider: string; label: string; connected_at: string };

// The Google and GitHub accounts that open an account (worker/identities.ts).
export async function connectedAccounts(db: D1Database, userId: string): Promise<ConnectedAccount[]> {
  const rows = await db
    .prepare("SELECT provider, label, created_at AS connected_at FROM identities WHERE user_id = ? ORDER BY provider")
    .bind(userId)
    .all<ConnectedAccount>();
  return rows.results;
}
