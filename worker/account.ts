// Deleting an account (DELETE /v1/me). The signed-in person confirms with their password, and
// everything of theirs goes at once: the projects they own with every key, translation, screenshot,
// API key and webhook in them, their team and its invites, their place in other people's projects,
// their sign-ins, tokens and connected apps, and their plan and credits. Nothing is kept to undo it.
//
// With plans, Polar goes first: it ends the subscription at once and removes the customer's personal
// details, and nothing is refunded. If Polar cannot do that now, nothing is deleted, so nobody keeps
// paying for an account that is gone. Once begun, a deletion goes on when the person closes the page.
//
// What stays belongs to someone else. In other people's projects the translations remain, and the API
// keys and webhooks the person made there stay on hold, as when a member leaves (creatorAccess in
// worker/core.ts), until the project's owner deletes them or points a webhook elsewhere. They and the
// history hold the account's random id, which leads to no name any more. For 30 days that id stays in
// deleted_accounts, for a checkout paid after the account went (worker/billing.ts), and in the daily
// usage totals. An invite someone else sent to the address stays theirs until it is answered or
// cancelled.

import type { Context } from "hono";
import { requireSessionUser, verifyPassword } from "./auth.ts";
import { deleteProjects, deleteScreenshotObjects, screenshotsOf } from "./deletion.ts";
import type { StoredScreenshot } from "./deletion.ts";
import { limitAuthAttempt } from "./limits.ts";
import { LIVE_SUBSCRIPTION_STATUSES, billingEnabled } from "./plans.ts";
import { endCustomer } from "./polar.ts";
import type { Bindings, Variables } from "./types.ts";
import { err, inBackground, json, jsonObject, nowIso, reqString } from "./util.ts";

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

export async function deleteAccountHandler(c: Ctx): Promise<Response> {
  const actor = requireSessionUser(c.get("actor"));
  // counted as sign-in attempts are, so a stolen token does not help to guess the password
  await limitAuthAttempt(c, "login");
  const password = reqString(await jsonObject(c), "password", 1024);
  const user = await c.env.DB
    .prepare("SELECT id, password_hash FROM users WHERE id = ?")
    .bind(actor.userId)
    .first<{ id: string; password_hash: string }>();
  if (!user) throw err(401, "unauthorized", "Missing or invalid credentials");
  // 403, not 401: the caller is still signed in
  if (!(await verifyPassword(password, user.password_hash))) {
    throw err(403, "forbidden", "That is not your password", { field: "password" });
  }
  // Cloudflare may stop a request whose client is gone, and this one must not stop halfway.
  const deletion = endPayments(c.env, user.id).then((ended) => deleteEverything(c.env, user.id, ended));
  inBackground(c, deletion.catch(() => {}));
  await deletion;
  return json({ ok: true });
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
  const owned = { ownerId: userId };
  // The images go first: if storage fails, the account is still there to try again with.
  const before = await screenshotsOf(db, owned).all<StoredScreenshot>();
  await deleteScreenshotObjects(env, before.results ?? []);
  const grants = "(SELECT id FROM oauth_grants WHERE user_id = ?1)";
  const [shots, plan] = await db.batch<unknown>([
    screenshotsOf(db, owned),
    subscriptionOf(db, userId),
    ...deleteProjects(db, owned),
    ...[
      "DELETE FROM team_invite_projects WHERE invite_id IN (SELECT id FROM team_invites WHERE owner_id = ?1)",
      "DELETE FROM team_invites WHERE owner_id = ?1",
      "DELETE FROM project_members WHERE user_id = ?1",
      "DELETE FROM team_members WHERE owner_id = ?1 OR user_id = ?1",
      "DELETE FROM device_logins WHERE user_id = ?1",
      `DELETE FROM oauth_tokens WHERE grant_id IN ${grants}`,
      `DELETE FROM oauth_codes WHERE grant_id IN ${grants}`,
      "DELETE FROM oauth_grants WHERE user_id = ?1",
      "DELETE FROM password_resets WHERE user_id = ?1",
      "DELETE FROM tokens WHERE user_id = ?1",
      "DELETE FROM credit_grants WHERE user_id = ?1",
      "DELETE FROM account_plans WHERE user_id = ?1",
    ].map((sql) => db.prepare(sql).bind(userId)),
    db.prepare("INSERT INTO deleted_accounts (id, deleted_at) VALUES (?1, ?2) ON CONFLICT (id) DO NOTHING").bind(userId, nowIso()),
    db.prepare("DELETE FROM users WHERE id = ?1").bind(userId),
  ]);
  // What came in between: an image someone added, a checkout that was paid. The account is gone by
  // now, so a failure is only logged. One paid from here on ends when Polar reports it (billing.ts).
  const removed = new Set((before.results ?? []).map((s) => s.id));
  const late = ((shots.results ?? []) as StoredScreenshot[]).filter((s) => !removed.has(s.id));
  await deleteScreenshotObjects(env, late).catch(() => {
    const objects = late.map((s) => `${s.project_id}/${s.key_id}/${s.id}`);
    console.error(JSON.stringify({ level: "error", message: "screenshots of a deleted account are still in storage", objects }));
  });
  const live = liveSubscription((plan.results as StoredSubscription[] | undefined)?.[0]);
  if (live === null || live === ended) return;
  await endCustomer(env, userId, live).catch(() => {
    console.error(JSON.stringify({ level: "error", message: "a subscription of a deleted account may still charge: end it in Polar", subscription_id: live }));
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
