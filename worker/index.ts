import { Hono } from "hono";
import { cors } from "hono/cors";
import { deleteAccountHandler, pruneDeletedAccounts } from "./account.ts";
import { deleteNotedImages, forgetFormerNames, purgeTrash } from "./deletion.ts";
import { cleanDeliveries, deleteNotedDeliveries } from "./delivery/clean.ts";
import { publishDue } from "./delivery/publish.ts";
import { serveDelivery } from "./delivery/serve.ts";
import { watchOf } from "./delivery/watch.ts";
import { internalActors, pausedKeyError, resolveActor } from "./auth.ts";
import { authRoutes, meHandler, updateMeHandler } from "./routes/auth.ts";
import { projectRoutes } from "./routes/projects.ts";
import { catalogRoutes } from "./routes/catalog.ts";
import { glossaryRoutes } from "./routes/glossary.ts";
import { transferRoutes } from "./routes/transfer.ts";
import { screenshotRoutes } from "./routes/screenshots.ts";
import { qaRoutes } from "./routes/qa.ts";
import { memoryRoutes, projectMemoryRoutes } from "./routes/memory.ts";
import { tagRoutes } from "./routes/tags.ts";
import { bulkRoutes } from "./routes/bulk.ts";
import { trashRoutes } from "./routes/trash.ts";
import { commentRoutes } from "./routes/comments.ts";
import { deliveryRoutes } from "./routes/deliveries.ts";
import { editRoutes, siteRoutes } from "./routes/sites.ts";
import { notificationRoutes } from "./routes/notifications.ts";
import { sendDueEmails } from "./notification-emails.ts";
import { pruneNotifications } from "./notifications.ts";
import { pruneOperations } from "./operations.ts";
import { webhookRoutes } from "./webhooks.ts";
import { billingRoutes, findUnreportedPacks, findUnreportedPlans, followOverdueSubscriptions, settleSeatHolds } from "./billing.ts";
import { inviteRoutes, projectMemberRoutes, teamRoutes } from "./team.ts";
import { openApiDocument } from "./openapi.ts";
import { cliDistRoutes } from "./cli-dist.ts";
import { cleanupOAuth, oauthApiRoutes, oauthProtocolRoutes } from "./oauth.ts";
import { cleanupDeviceLogins, deviceRoutes } from "./device.ts";
import { identityRoutes } from "./identities.ts";
import { cleanupLoginCodes, codeRoutes } from "./login-code.ts";
import { cleanupPasswordResets, passwordRoutes } from "./password-reset.ts";
import { handleMcp } from "./mcp.ts";
import { PAGES, movedTo } from "./site.ts";
import { missingPage, pageRoutes } from "./pages/routes.ts";
import { READ_UNITS, WriteMeter, chargeRequest, checkWriteBudget, isBudgetedWrite, meteredDb, pruneUsage, writeMetrics } from "./limits.ts";
import { billingEnabled, countUncountedWords, forgetWordsCursor, pruneBillingEvents, recountWords, wordsPerRun } from "./plans.ts";
import type { Bindings, Variables } from "./types.ts";
import { ApiError, VERSION, err, json } from "./util.ts";

export const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();

// SDK on customer sites calls the API cross-origin with bearer tokens (no cookies)
app.use(
  "/v1/*",
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["authorization", "content-type"],
    exposeHeaders: ["retry-after"],
    maxAge: 86400,
  }),
);

// MCP and OAuth endpoints are called by browser-based clients too (MCP Inspector, web agents).
// Credentials are bearer tokens and client secrets, never cookies, so any origin may call them.
app.use(
  "/mcp",
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowHeaders: ["authorization", "content-type", "accept", "mcp-protocol-version", "mcp-method", "mcp-name", "mcp-session-id", "last-event-id"],
    exposeHeaders: ["www-authenticate", "mcp-session-id", "mcp-protocol-version", "retry-after"],
    maxAge: 86400,
  }),
);
for (const path of ["/oauth/register", "/oauth/token", "/oauth/revoke", "/.well-known/*"]) {
  app.use(
    path,
    cors({ origin: "*", allowMethods: ["GET", "POST", "OPTIONS"], allowHeaders: ["authorization", "content-type"], maxAge: 86400 }),
  );
}

app.use("/v1/*", async (c, next) => {
  const waitUntil = (p: Promise<unknown>) => {
    try {
      c.executionCtx.waitUntil(p);
    } catch {
      /* no execution context (in-process callers): the work still runs, unawaited */
    }
  };
  const db = c.env.DB;
  // While billing is on, Polar's webhook deliveries are neither rate limited nor held to a write
  // budget here. They come from a few Polar addresses that would share one client allowance, and a
  // delivery refused with 429 counts as failed: Polar retries it only so many times, and stops
  // sending to an endpoint that keeps failing. No account's budget may decide whether a payment is
  // recorded either, so no credentials are looked up for it. The route checks the body and the
  // signature before it touches the database, and charges every request it refuses before the
  // signature passes against its client address (worker/billing.ts), so unsigned floods are still
  // limited. With billing off the path is charged here like any other, before its 404.
  const polarWebhook = c.req.method === "POST" && c.req.path === "/v1/billing/webhook" && billingEnabled(c.env);
  const actor = polarWebhook
    ? null
    : (internalActors.get(c.req.raw) ?? (await resolveActor(c.env, c.req.header("authorization") ?? null, waitUntil)));
  c.set("actor", actor);
  // Signing out with a valid token only takes that token away, once, so it is never refused: a
  // client that used up its allowance can still end its session. Without one it counts as usual.
  const signOut = actor?.type === "user" && c.req.method === "POST" && c.req.path === "/v1/auth/logout";
  // An export is a POST when the app's file comes with it, and the window for editing on a page asks with one.
  // They write nothing, so they count as a read.
  const onlyReads = c.req.method === "POST" && /^\/v1\/(projects\/[^/]+\/export|edit)$/.test(c.req.path);
  // Taking an action back, or strings out of the trash, goes on past the budget, since the action itself may
  // be what used it up. It ends at twice the budget: deleting is never refused, and deleting and bringing
  // back in turns would write without end.
  const bringsBack = c.req.method === "POST" && /^\/v1\/projects\/[^/]+\/(operations\/[^/]+\/undo|trash\/restore)$/.test(c.req.path);
  if (!signOut && !polarWebhook) {
    // per credential, or per client address without valid credentials (worker/limits.ts)
    await chargeRequest(c, actor, onlyReads ? READ_UNITS : undefined);
    // a project API key whose creator has no access to the project now is refused, once counted
    const paused = pausedKeyError(actor);
    if (paused) throw paused;
    if (actor && !onlyReads && isBudgetedWrite(c.req.method)) await checkWriteBudget(db, c.env, actor, { times: bringsBack ? 2 : 1 });
  }
  // The D1 rows this request and its background work write count against today's write budgets, and what they
  // write of a project's strings goes to its deliveries.
  const watch = watchOf(c.env, c.req.path, { waitUntil });
  const meter = new WriteMeter(db, writeMetrics(actor), waitUntil, (statement) => watch?.wrote(statement));
  c.set("writeMeter", meter);
  c.env = { ...c.env, DB: meteredDb(db, meter) };
  try {
    await next();
  } finally {
    meter.finish();
  }
});

app.onError((e, c) => {
  if (e instanceof ApiError) {
    const res = json({ error: { code: e.code, message: e.message, details: e.details } }, e.status);
    for (const [name, value] of Object.entries(e.headers ?? {})) res.headers.set(name, value);
    return res;
  }
  console.error(JSON.stringify({ level: "error", message: e instanceof Error ? e.message : String(e), stack: e instanceof Error ? e.stack : undefined }));
  return json({ error: { code: "internal", message: "Internal error" } }, 500);
});

app.get("/v1/health", (c) => json({ ok: true, version: VERSION }));
// Whether the database answers too, for whoever watches the instance from outside: /v1/health never asks it.
app.get("/v1/health/db", async (c) => {
  try {
    await c.env.DB.prepare("SELECT id FROM projects LIMIT 1").first();
  } catch (e) {
    console.error(JSON.stringify({ level: "error", message: "the database does not answer", error: e instanceof Error ? e.message : String(e) }));
    throw err(503, "database_unavailable", "The database does not answer");
  }
  return json({ ok: true });
});
app.get("/v1/openapi.json", (c) => json(openApiDocument(new URL(c.req.url).origin)));
app.get("/v1/me", meHandler);
app.patch("/v1/me", updateMeHandler);
app.delete("/v1/me", deleteAccountHandler);

app.route("/v1/auth/device", deviceRoutes);
app.route("/v1/auth/password", passwordRoutes);
app.route("/v1/auth/code", codeRoutes);
app.route("/v1/auth", identityRoutes);
app.route("/v1/auth", authRoutes);
app.route("/v1/oauth", oauthApiRoutes);
app.route("/v1/projects", projectRoutes);
app.route("/v1/projects", catalogRoutes);
app.route("/v1/projects", qaRoutes);
app.route("/v1/projects", projectMemoryRoutes);
app.route("/v1/projects", glossaryRoutes);
app.route("/v1/projects", transferRoutes);
app.route("/v1/projects", screenshotRoutes);
app.route("/v1/projects", tagRoutes);
app.route("/v1/projects", bulkRoutes);
app.route("/v1/projects", trashRoutes);
app.route("/v1/projects", commentRoutes);
app.route("/v1/projects", deliveryRoutes);
app.route("/v1/projects", siteRoutes);
app.route("/v1/edit", editRoutes);
app.route("/v1/projects", webhookRoutes);
app.route("/v1/projects", projectMemberRoutes);
app.route("/v1/memory", memoryRoutes);
app.route("/v1/team", teamRoutes);
app.route("/v1/invites", inviteRoutes);
app.route("/v1/notifications", notificationRoutes);
app.route("/v1/billing", billingRoutes);

app.all("/v1/*", (c) => json({ error: { code: "not_found", message: "Unknown endpoint" } }, 404));

// The files of deliveries, for an instance that has no Worker of its own for them (cdn/).
app.all("/p/*", (c) =>
  serveDelivery(c.req.raw, {
    storage: c.env.SCREENSHOTS,
    cache: typeof caches === "undefined" ? undefined : caches.default,
    limiter: c.env.DELIVERY_RATE_LIMITER,
    waitUntil: (work) => c.executionCtx.waitUntil(work),
  }),
);

app.route("/", oauthProtocolRoutes);
// A page asked for at an address this instance had before moves to the one it has now (worker/site.ts).
for (const page of PAGES) {
  app.get(page, async (c, next) => {
    const to = movedTo(c.env, new URL(c.req.url));
    if (!to) return next();
    const res = c.redirect(to, 301);
    res.headers.set("cache-control", "public, max-age=3600");
    return res;
  });
}
// The short link `locodeck login` shows for approving a sign-in in the browser (worker/device.ts):
// the dashboard page is /#/device, which a person would have to type with the hash.
app.get("/device", (c) => {
  const code = new URL(c.req.url).searchParams.get("code");
  return c.redirect(code ? `/#/device?code=${encodeURIComponent(code)}` : "/#/device", 302);
});
// The window that a site opens to edit its texts in place (public/js/views/edit.js), without a query: the
// site says there what was pressed.
app.get("/edit", (c) => c.redirect("/#/edit", 302));
// The public pages (worker/site.ts): the four of the dashboard, those written in site/, and what search
// engines and AI assistants read of them.
app.route("/", pageRoutes);
app.all("/mcp", (c) => handleMcp(c, async (req) => app.fetch(req, c.env, c.executionCtx)));
app.route("/", cliDistRoutes);

// everything else -> static dashboard assets
app.all("*", async (c) => {
  const file = await c.env.ASSETS?.fetch(c.req.raw);
  if (file && file.status !== 404) return file;
  return (await missingPage(c)) ?? file ?? json({ error: { code: "not_found", message: "Not found" } }, 404);
});

// one of the two in wrangler.jsonc; the other one is the hourly
const EACH_MINUTE = "* * * * *";

export default {
  fetch: app.fetch,
  // hourly (triggers.crons in wrangler.jsonc): removes expired OAuth requests, codes and tokens,
  // grants with nothing left and clients nobody uses, expired sign-in requests, password reset links and
  // login codes older than a day, strings that were in the trash for 30 days and the images of deleted
  // screenshots that storage still has (worker/deletion.ts), what is kept for a day to take actions on many
  // strings back (worker/operations.ts), notifications older than 90 days (worker/notifications.ts), and
  // daily usage totals and the ids of deleted accounts older than 30 days; sends the emails about comments
  // that no request could send (worker/notification-emails.ts); while billing is on, counts the words of
  // translations stored without them, a chunk at a time,
  // recounts every account's words (worker/plans.ts), settles seat decreases whose answer from Polar was lost, reads the
  // subscriptions whose renewal or end Polar never reported, and finds the plans and credit packs whose
  // purchase it never reported (worker/billing.ts); and forgets billing webhook deliveries older than
  // 30 days. With billing off, the words tasks write nothing but forget the counting pass's place once.
  // Each task runs on its own: one that fails is logged and the others still run. The purchases, which
  // may take many calls when a lot was bought unnoticed, and the counting come last.
  // And each minute: takes the addresses of deliveries down that are gone (worker/delivery/), and publishes the
  // changes that a request which ended early left to the others. That comes last, as a large one can use up the
  // calls to storage and the database that Cloudflare gives a run.
  async scheduled(controller: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    const since = Date.now();
    const billing = billingEnabled(env);
    const each: [name: string, run: () => Promise<unknown>][] = [
      ["deleted delivery cleanup", () => deleteNotedDeliveries(env)],
      ["publishing", () => publishDue(env, null, { ctx, since })],
    ];
    const tasks: [name: string, run: () => Promise<unknown>][] = controller.cron === EACH_MINUTE ? each : [
      ["emails about comments", () => sendDueEmails(env)],
      ["OAuth cleanup", () => cleanupOAuth(env.DB)],
      ["sign-in request cleanup", () => cleanupDeviceLogins(env.DB)],
      ["password reset cleanup", () => cleanupPasswordResets(env.DB)],
      ["login code cleanup", () => cleanupLoginCodes(env.DB)],
      ["deleted account pruning", () => pruneDeletedAccounts(env.DB)],
      ["operation pruning", () => pruneOperations(env.DB)],
      ["notification pruning", () => pruneNotifications(env.DB)],
      // the trash first, which notes the images of its strings
      ["trash cleanup", () => purgeTrash(env.DB)],
      ["former name cleanup", () => forgetFormerNames(env.DB)],
      ["deleted image cleanup", () => deleteNotedImages(env)],
      ["old version cleanup", () => cleanDeliveries(env)],
      ["usage pruning", () => pruneUsage(env.DB)],
      ["seat hold settling", () => settleSeatHolds(env)],
      ["overdue subscription reading", () => followOverdueSubscriptions(env)],
      ["billing event pruning", () => pruneBillingEvents(env.DB)],
      ["unreported plan finding", () => findUnreportedPlans(env)],
      ["unreported credit pack finding", () => findUnreportedPacks(env)],
      // last, since counting is what may take a run to its limits, and then only the recount waits
      ["word counting", () => (billing ? countUncountedWords(env.DB, wordsPerRun(env)) : forgetWordsCursor(env.DB))],
      ["word recount", async () => (billing ? recountWords(env.DB) : undefined)],
    ];
    for (const [name, run] of tasks) {
      try {
        await run();
      } catch (e) {
        console.error(JSON.stringify({ level: "error", message: `hourly task failed: ${name}`, error: e instanceof Error ? e.message : String(e) }));
      }
    }
  },
};
