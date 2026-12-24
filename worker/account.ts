// Deleting an account (DELETE /v1/me). The signed-in person confirms with their password or with a code
// sent to their address, or, where they can do neither, with Google or GitHub once more. Then
// everything of theirs goes at once: the projects they own with every key, translation, screenshot,
// API key and webhook in them and all that is in their trash, the files in their translation memory, their
// team and its invites, their place in other people's projects, their sign-ins, tokens and connected apps,
// what they were told at the bell and their settings for it, and their plan and credits. Nothing is kept to
// undo it.
//
// With plans, Polar goes first: it ends the subscription at once and removes the customer's personal
// details, and nothing is refunded. If Polar cannot do that now, nothing is deleted, so nobody keeps
// paying for an account that is gone. Once begun, a deletion goes on when the person closes the page.
//
// What stays belongs to someone else. In other people's projects the translations remain, and so do the
// comments the person wrote, without their name (worker/mentions.ts), and the API
// keys and webhooks the person made there stay on hold, as when a member leaves (creatorAccess in
// worker/core.ts), until the project's owner deletes them or points a webhook elsewhere. They and the
// history hold the account's random id, which leads to no name any more. For 30 days that id stays in
// deleted_accounts, for a checkout paid after the account went (worker/billing.ts), and in the daily
// usage totals. For a day the address stays with the login codes asked for it, which the limits on codes
// count (worker/login-code.ts). An invite someone else sent to the address stays theirs until it is answered or
// cancelled.

import type { Context } from "hono";
import { requireSessionUser, verifyPassword } from "./auth.ts";
import { deleteNotedImages, deleteProjects } from "./deletion.ts";
import { provenPerson } from "./identities.ts";
import { limitAuthAttempt } from "./limits.ts";
import { forgetNotificationsOf } from "./notifications.ts";
import { checkCode, codeMailer, endCodesOf } from "./login-code.ts";
import { LIVE_SUBSCRIPTION_STATUSES, billingEnabled } from "./plans.ts";
import { endCustomer } from "./polar.ts";
import { providerName, requireProvider } from "./providers.ts";
import type { Bindings, Variables } from "./types.ts";
import { err, inBackground, json, jsonObject, nowIso, reqString } from "./util.ts";

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

export async function deleteAccountHandler(c: Ctx): Promise<Response> {
  const actor = requireSessionUser(c.get("actor"));
  // counted as sign-in attempts are, so a stolen token does not help to guess the password
  await limitAuthAttempt(c, "login");
  const body = await jsonObject(c);
  const user = await c.env.DB
    .prepare("SELECT id, email, password_hash FROM users WHERE id = ?")
    .bind(actor.userId)
    .first<Owner>();
  if (!user) throw err(401, "unauthorized", "Missing or invalid credentials");
  await requireOwner(c, user, body);
  // Cloudflare may stop a request whose client is gone, and this one must not stop halfway.
  const deletion = endPayments(c.env, user.id).then((ended) => deleteEverything(c.env, user.id, ended));
  inBackground(c, deletion.then(() => deleteNotedImages(c.env)).catch(() => {}));
  await deletion;
  return json({ ok: true });
}

type Owner = { id: string; email: string; password_hash: string };

// Whoever holds a token is signed in, which is not enough here. Refused with 403, not 401: the caller
// stays signed in.
async function requireOwner(c: Ctx, user: Owner, body: Record<string, unknown>): Promise<void> {
  if (body.provider !== undefined) {
    const provider = requireProvider(c.env, reqString(body, "provider", 20));
    // whoever got into a session early may have connected it, so it counts only for want of a better proof
    if (user.password_hash) throw err(403, "forbidden", "Confirm with your password", { field: "password" });
    if (codeMailer(c.env)) throw err(403, "forbidden", "Confirm with a code sent to your address", { field: "code" });
    const person = await provenPerson(c, provider, body);
    const connected = await c.env.DB
      .prepare("SELECT 1 AS found FROM identities WHERE provider = ? AND subject = ? AND user_id = ?")
      .bind(provider, person.subject, user.id)
      .first();
    if (!connected) throw err(403, "forbidden", `That ${providerName(provider)} account is not connected to this one`, { field: "provider" });
    return;
  }
  if (body.request !== undefined) {
    const proven = await checkCode(c.env.DB, body);
    if (proven.email !== user.email.toLowerCase()) throw err(403, "forbidden", "That code was sent to another address", { field: "code" });
    return;
  }
  if (!(await verifyPassword(reqString(body, "password", 1024), user.password_hash))) {
    throw err(403, "forbidden", "That is not your password", { field: "password" });
  }
}

type StoredSubscription = { subscription_id: string | null; subscription_status: string | null };
const subscriptionOf = (db: D1Database, userId: string) =>
  db.prepare("SELECT subscription_id, subscription_status FROM account_plans WHERE user_id = ?").bind(userId);
// the subscription that keeps charging, if there is one
const liveSubscription = (row: StoredSubscription | null | undefined): string | null =>
  row && LIVE_SUBSCRIPTION_STATUSES.has(row.subscription_status ?? "") ? row.subscription_id : null;

// Polar is asked whenever plans are sold, also for an account on Free: a checkout may have been paid
// a moment ago, and a credit pack leaves a customer without a subscription. With billing turned off
// since, it is asked only about a subscription that was live, which must not keep charging. Returns
// the subscription that ended here.
async function endPayments(env: Bindings, userId: string): Promise<string | null> {
  const live = liveSubscription(await subscriptionOf(env.DB, userId).first<StoredSubscription>());
  if (live !== null || billingEnabled(env)) await endCustomer(env, userId, live);
  return live;
}

async function deleteEverything(env: Bindings, userId: string, ended: string | null): Promise<void> {
  const db = env.DB;
  const grants = "(SELECT id FROM oauth_grants WHERE user_id = ?1)";
  const [plan] = await db.batch<unknown>([
    subscriptionOf(db, userId),
    ...deleteProjects(db, { ownerId: userId }),
    ...[
      "DELETE FROM memory_entries WHERE owner_id = ?1",
      "DELETE FROM team_invite_projects WHERE invite_id IN (SELECT id FROM team_invites WHERE owner_id = ?1)",
      "DELETE FROM team_invites WHERE owner_id = ?1",
      "DELETE FROM project_members WHERE user_id = ?1",
      "DELETE FROM team_members WHERE owner_id = ?1 OR user_id = ?1",
      "DELETE FROM device_logins WHERE user_id = ?1",
      `DELETE FROM oauth_tokens WHERE grant_id IN ${grants}`,
      `DELETE FROM oauth_codes WHERE grant_id IN ${grants}`,
      "DELETE FROM oauth_grants WHERE user_id = ?1",
      "DELETE FROM password_resets WHERE user_id = ?1",
      "DELETE FROM identities WHERE user_id = ?1",
      "DELETE FROM tokens WHERE user_id = ?1",
      "DELETE FROM credit_grants WHERE user_id = ?1",
      "DELETE FROM account_plans WHERE user_id = ?1",
    ].map((sql) => db.prepare(sql).bind(userId)),
    ...forgetNotificationsOf(db, userId),
    endCodesOf(db, userId),
    db.prepare("INSERT INTO deleted_accounts (id, deleted_at) VALUES (?1, ?2) ON CONFLICT (id) DO NOTHING").bind(userId, nowIso()),
    db.prepare("DELETE FROM users WHERE id = ?1").bind(userId),
  ]);
  // A checkout begun before the account went may have left a customer in Polar since it was asked, and
  // a subscription, if it was paid. One that makes its customer from here on forgets it again, and one
  // paid from here on ends when Polar reports it (billing.ts).
  const live = liveSubscription((plan.results as StoredSubscription[] | undefined)?.[0]);
  const late = live === ended ? null : live;
  if (late !== null || billingEnabled(env)) await forgetDeleted(env, userId, late);
}

// Ends what Polar still has of an account that is gone: its customer, and a subscription if one is
// named. Nobody is there to try again, so a failure is only logged, with what is left to do in Polar.
// Returns whether Polar had the customer, null after a failure.
export async function forgetDeleted(env: Bindings, userId: string, subscriptionId: string | null): Promise<boolean | null> {
  return endCustomer(env, userId, subscriptionId).catch(() => {
    const left = subscriptionId === null
      ? { message: "Polar may still have the customer of a deleted account: delete it there", external_customer_id: userId }
      : { message: "a subscription of a deleted account may still charge: end it in Polar", subscription_id: subscriptionId };
    console.error(JSON.stringify({ level: "error", ...left }));
    return null;
  });
}

// Whether the id is that of an account deleted in the last 30 days.
export async function wasDeleted(db: D1Database, userId: string): Promise<boolean> {
  return (await db.prepare("SELECT 1 AS found FROM deleted_accounts WHERE id = ?").bind(userId).first()) !== null;
}

// Hourly (the scheduled handler in index.ts): ids of accounts deleted more than 30 days ago, when no
// checkout of theirs can still be open.
export async function pruneDeletedAccounts(db: D1Database, now = new Date()): Promise<void> {
  await db.prepare("DELETE FROM deleted_accounts WHERE deleted_at < ?").bind(new Date(now.getTime() - 30 * 86_400_000).toISOString()).run();
}
