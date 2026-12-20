import { Hono } from "hono";
import { requireScope } from "./auth.ts";
import type { Actor } from "./auth.ts";
import { CREATOR_COLUMNS_SQL, creatorAccess, creatorJoinsSql, creatorView, getProjectForActor } from "./core.ts";
import type { CreatorAccess, CreatorRow } from "./core.ts";
import { billingEnabled } from "./plans.ts";
import type { Bindings, Variables } from "./types.ts";
import { err, json, reqString, uuid, nowIso } from "./util.ts";

export const WEBHOOK_EVENTS = [
  "key.created",
  "key.updated",
  "key.deleted",
  "translation.updated",
  "import.completed",
  "translate.completed",
] as const;

const te = new TextEncoder();

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", te.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, te.encode(payload));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

type WebhookRow = { id: string; url: string; secret: string; events: string };

export type ExecutionCtxLike = { waitUntil: (p: Promise<unknown>) => void };

async function deliverOne(
  db: D1Database,
  w: WebhookRow,
  event: string,
  body: string,
): Promise<{ status: number | null; error: string | null }> {
  const sig = await hmacSha256Hex(w.secret, body);
  let status: number | null = null;
  let error: string | null = null;
  try {
    const res = await fetch(w.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-locodeck-event": event,
        "x-locodeck-signature": `sha256=${sig}`,
      },
      body,
    });
    status = res.status;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await db
    .prepare("INSERT INTO webhook_deliveries (id, webhook_id, event, status, error) VALUES (?, ?, ?, ?, ?)")
    .bind(uuid(), w.id, event, status, error)
    .run();
  await db
    .prepare(
      "DELETE FROM webhook_deliveries WHERE webhook_id = ? AND id NOT IN (SELECT id FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT 50)",
    )
    .bind(w.id, w.id)
    .run();
  return { status, error };
}

// A webhook with what tells whether its creator has access to the project now (creatorAccess).
const WEBHOOK_WITH_CREATOR = `SELECT w.id, w.url, w.secret, w.events, w.active, w.created_at, w.created_by, p.owner_id,
    u.name AS creator_name, ${CREATOR_COLUMNS_SQL}
  FROM webhooks w JOIN projects p ON p.id = w.project_id
  LEFT JOIN users u ON u.id = w.created_by AND w.created_by <> p.owner_id
  ${creatorJoinsSql("w", "p")}`;
type WebhookWithCreator = WebhookRow & CreatorRow & { active: number; created_at: string; creator_name: string | null };

// Why a webhook is on hold (`paused` in the API), by its creator's access; nothing for one that is
// delivered to. "On hold", since the dashboard calls a webhook turned off with its Active switch
// paused.
const WEBHOOK_PAUSED: Record<CreatorAccess, string | null> = {
  active: null,
  removed:
    "This webhook is on hold: the person who created it no longer has access to the project. It is delivered to again if they get access back.",
  suspended:
    "This webhook is on hold: the seat of the person who created it is suspended. It is delivered to again once the project's owner has a seat for them.",
};

/** Fire matching project webhooks without blocking the response. */
export function fireWebhooks(
  ctx: ExecutionCtxLike,
  env: Bindings,
  project: { id: string; slug: string },
  event: string,
  data: unknown,
): void {
  fireWebhookEvents(ctx, env, project, [{ event, data }]);
}

// Several events from one request: the project's webhooks are read once. A webhook whose creator
// has no access to the project now is paused: nothing is delivered to it, and it is kept.
export function fireWebhookEvents(
  ctx: ExecutionCtxLike,
  env: Bindings,
  project: { id: string; slug: string },
  events: { event: string; data: unknown }[],
): void {
  if (events.length === 0) return;
  const db = env.DB;
  const task = (async () => {
    const rows = await db
      .prepare(`${WEBHOOK_WITH_CREATOR} WHERE w.project_id = ? AND w.active = 1`)
      .bind(project.id)
      .all<WebhookWithCreator>();
    const enforced = billingEnabled(env);
    const hooks = (rows.results ?? []).filter((w) => creatorAccess(w, enforced) === "active");
    for (const { event, data } of events) {
      const targets = hooks.filter((w) => w.events.split(",").map((s) => s.trim()).includes(event));
      if (targets.length === 0) continue;
      const body = JSON.stringify({ event, project: project.slug, data, at: nowIso() });
      for (const w of targets) await deliverOne(db, w, event, body);
    }
  })().catch(() => {});
  try {
    ctx.waitUntil(task);
  } catch {
    // no execution context (tests); run inline
  }
}

function parseEvents(raw: unknown): string {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : null;
  if (!list) throw err(400, "validation", "Missing or invalid field: events", { field: "events" });
  const clean = [...new Set(list.map((s) => String(s).trim()).filter(Boolean))];
  if (clean.length === 0) throw err(400, "validation", "events must be a non-empty list");
  for (const e of clean) {
    if (!(WEBHOOK_EVENTS as readonly string[]).includes(e)) {
      throw err(400, "validation", `Unknown event '${e}'. Supported: ${WEBHOOK_EVENTS.join(", ")}`);
    }
  }
  return clean.join(",");
}

function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h === "[::1]" || h === "::1") return true;
  // only IP literals count — a public DNS name like '10.example.com' is fine
  return (
    /^0\.0\.0\.0$/.test(h) ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) ||
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) ||
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(h) ||
    /^172\.(1[6-9]|2[0-9]|3[01])\.\d{1,3}\.\d{1,3}$/.test(h)
  );
}

// Checks a webhook URL and returns it as it is stored: serialized by the URL parser (u.href), so
// spaces around it are gone and two spellings of one address are one string. Whether a PATCH
// points a webhook somewhere else compares these strings.
function checkUrl(url: string, allowPrivate: boolean): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw err(400, "validation", "Invalid webhook url", { field: "url" });
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw err(400, "validation", "webhook url must be http(s)", { field: "url" });
  }
  const host = u.hostname.toLowerCase();
  // link-local / cloud metadata endpoints are never legitimate targets
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(host)) {
    throw err(400, "validation", "webhook url must not target link-local addresses", { field: "url" });
  }
  // loopback/RFC1918 targets only make sense against a locally-run instance
  if (!allowPrivate && isPrivateHost(host)) {
    throw err(400, "validation", "webhook url must be a public host", { field: "url" });
  }
  // the parser percent-encodes what needs it, so the stored form can be longer than the one sent: the
  // message says so, since the URL sent may be within the limit
  if (u.href.length > 1000) {
    throw err(400, "validation", "Field too long: url (max 1000 characters once encoded)", { field: "url" });
  }
  return u.href;
}

// A stored URL in the form checkUrl stores it, or null when it does not parse.
function normalizedUrl(url: string): string | null {
  try {
    return new URL(url).href;
  } catch {
    return null;
  }
}

function allowPrivateWebhookTargets(requestUrl: string): boolean {
  try {
    const h = new URL(requestUrl).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
  } catch {
    return false;
  }
}

export const webhookRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

function actor(c: { get: (k: string) => unknown }): Actor {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as Actor;
}

// Each webhook with who created it, or last pointed it at its URL (null for the owner, or one from
// before creators were recorded), and whether it is paused because that person has no access to the
// project now. Who that is goes only to people: a project API key, which may sit in a public web
// page for the SDK, gets whether each webhook is paused but no member's name or ID.
webhookRoutes.get("/:slug/webhooks", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const rows = await c.env.DB
    .prepare(`${WEBHOOK_WITH_CREATOR} WHERE w.project_id = ? ORDER BY w.created_at ASC`)
    .bind(project.id)
    .all<WebhookWithCreator>();
  const enforced = billingEnabled(c.env);
  const showCreator = a.type === "user";
  // events are stored comma-separated; responses always use an array and a boolean, as on creation
  return json({
    data: (rows.results ?? []).map((w) => ({
      id: w.id,
      url: w.url,
      events: w.events.split(",").filter(Boolean),
      active: w.active === 1,
      created_at: w.created_at,
      ...(showCreator ? { created_by: creatorView(w) } : {}),
      paused: creatorAccess(w, enforced) !== "active",
    })),
  });
});

webhookRoutes.post("/:slug/webhooks", async (c) => {
  // webhook payloads carry translation text, so creating one requires read
  // scope too — a write-only key must not be able to exfiltrate content
  const a = requireScope(requireScope(actor(c), "write"), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const url = checkUrl(reqString(body, "url", 1000), allowPrivateWebhookTargets(c.req.url));
  const events = parseEvents(body["events"]);
  const secret = typeof body["secret"] === "string" && body["secret"] ? body["secret"] : `whsec_${crypto.randomUUID().replace(/-/g, "")}`;

  // The webhook records who created it: one a member creates is delivered to only while they have
  // access to the project. Created with a project API key, it takes the key's creator.
  const createdBy = a.type === "user" ? a.userId : a.createdBy;
  const id = uuid();
  await c.env.DB
    .prepare("INSERT INTO webhooks (id, project_id, url, secret, events, created_by) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, project.id, url, secret, events, createdBy)
    .run();
  return json({ id, url, events: events.split(","), active: true, secret }, 201);
});

webhookRoutes.patch("/:slug/webhooks/:id", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const row = await c.env.DB
    .prepare("SELECT id, url FROM webhooks WHERE id = ? AND project_id = ?")
    .bind(c.req.param("id"), project.id)
    .first<{ id: string; url: string }>();
  if (!row) throw err(404, "not_found", "Webhook not found");

  // Only the fields the body has change: an omitted (or empty) url, and an omitted events or
  // active, bind NULL and keep the value stored when the update runs, so a change another request
  // made meanwhile is not written over with what was read before it.
  const body = await c.req.json().catch(() => ({}));
  const sentUrl = typeof body["url"] === "string" && body["url"] ? body["url"] : null;
  if (sentUrl !== null && sentUrl.length > 1000) throw err(400, "validation", "Field too long: url (max 1000)", { field: "url" });
  const url = sentUrl === null ? null : checkUrl(sentUrl, allowPrivateWebhookTargets(c.req.url));
  const events = body["events"] === undefined ? null : parseEvents(body["events"]);
  const active = body["active"] === undefined ? null : body["active"] ? 1 : 0;
  // Whoever points a webhook somewhere else becomes its creator, as if they had created it there:
  // one a member points at their own server is delivered to only while they have access to the
  // project, and the owner pointing it elsewhere makes it the owner's again. Changing only its events,
  // turning it on or off, or sending the URL it has leaves its creator as it is. The URL sent is
  // normalized and compared with the stored one, so spaces around it or another spelling of the same
  // address change nothing. A webhook stored before URLs were normalized can hold its URL as it was
  // sent, so a URL sent that equals the normalized form of the stored one changes nothing either; that
  // form is then written over the stored one. SQLite evaluates every SET expression on the row as it
  // was before the update, so both comparisons are with the URL stored when the update runs: the
  // normalized form computed here (?7) counts only while the row still holds the URL read above (?6).
  // It is NULL when that URL does not parse, hence IS rather than =, which would make the whole
  // condition NULL and keep the creator whatever URL is sent.
  const editor = a.type === "user" ? a.userId : a.createdBy;
  await c.env.DB
    .prepare(
      `UPDATE webhooks SET
         created_by = CASE WHEN ?1 IS NOT NULL AND ?1 <> url AND NOT (url = ?6 AND ?1 IS ?7) THEN ?4 ELSE created_by END,
         url = COALESCE(?1, url), events = COALESCE(?2, events), active = COALESCE(?3, active)
       WHERE id = ?5`,
    )
    .bind(url, events, active, editor, row.id, row.url, normalizedUrl(row.url))
    .run();
  return json({ ok: true });
});

webhookRoutes.delete("/:slug/webhooks/:id", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  // verify ownership before touching anything: delivery rows are keyed by
  // webhook id alone, so deleting without the project check would erase
  // another project's delivery history
  const row = await c.env.DB
    .prepare("SELECT id FROM webhooks WHERE id = ? AND project_id = ?")
    .bind(c.req.param("id"), project.id)
    .first<{ id: string }>();
  if (!row) throw err(404, "not_found", "Webhook not found");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM webhook_deliveries WHERE webhook_id = ?").bind(row.id),
    c.env.DB.prepare("DELETE FROM webhooks WHERE id = ?").bind(row.id),
  ]);
  return json({ ok: true });
});

webhookRoutes.get("/:slug/webhooks/:id/deliveries", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const rows = await c.env.DB
    .prepare(
      `SELECT d.id, d.event, d.status, d.error, d.created_at FROM webhook_deliveries d
       JOIN webhooks w ON w.id = d.webhook_id
       WHERE d.webhook_id = ? AND w.project_id = ?
       ORDER BY d.created_at DESC LIMIT 50`,
    )
    .bind(c.req.param("id"), project.id)
    .all();
  return json({ data: rows.results ?? [] });
});

webhookRoutes.post("/:slug/webhooks/:id/test", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const row = await c.env.DB
    .prepare(`${WEBHOOK_WITH_CREATOR} WHERE w.id = ? AND w.project_id = ?`)
    .bind(c.req.param("id"), project.id)
    .first<WebhookWithCreator>();
  if (!row) throw err(404, "not_found", "Webhook not found");
  const pausedBecause = WEBHOOK_PAUSED[creatorAccess(row, billingEnabled(c.env))];
  if (pausedBecause) throw err(409, "conflict", pausedBecause);
  const body = JSON.stringify({ event: "test", project: project.slug, data: { message: "locodeck webhook test" }, at: nowIso() });
  const result = await deliverOne(c.env.DB, row, "test", body);
  return json({ ok: result.error === null, status: result.status, error: result.error });
});
