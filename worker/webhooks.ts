import { Hono } from "hono";
import { requireScope } from "./auth.ts";
import type { Actor } from "./auth.ts";
import { getProjectForActor } from "./core.ts";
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

/** Fire matching project webhooks without blocking the response. */
export function fireWebhooks(
  ctx: ExecutionCtxLike,
  db: D1Database,
  project: { id: string; slug: string },
  event: string,
  data: unknown,
): void {
  fireWebhookEvents(ctx, db, project, [{ event, data }]);
}

// Several events from one request: the project's webhooks are read once.
export function fireWebhookEvents(
  ctx: ExecutionCtxLike,
  db: D1Database,
  project: { id: string; slug: string },
  events: { event: string; data: unknown }[],
): void {
  if (events.length === 0) return;
  const task = (async () => {
    const rows = await db
      .prepare("SELECT id, url, secret, events FROM webhooks WHERE project_id = ? AND active = 1")
      .bind(project.id)
      .all<WebhookRow>();
    const hooks = rows.results ?? [];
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

function checkUrl(url: string, allowPrivate: boolean): void {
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

webhookRoutes.get("/:slug/webhooks", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const rows = await c.env.DB
    .prepare("SELECT id, url, events, active, created_at FROM webhooks WHERE project_id = ? ORDER BY created_at ASC")
    .bind(project.id)
    .all<{ id: string; url: string; events: string; active: number; created_at: string }>();
  // events are stored comma-separated; responses always use an array and a boolean, as on creation
  return json({
    data: (rows.results ?? []).map((w) => ({ ...w, events: w.events.split(",").filter(Boolean), active: w.active === 1 })),
  });
});

webhookRoutes.post("/:slug/webhooks", async (c) => {
  // webhook payloads carry translation text, so creating one requires read
  // scope too — a write-only key must not be able to exfiltrate content
  const a = requireScope(requireScope(actor(c), "write"), "read");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const url = reqString(body, "url", 1000);
  checkUrl(url, allowPrivateWebhookTargets(c.req.url));
  const events = parseEvents(body["events"]);
  const secret = typeof body["secret"] === "string" && body["secret"] ? body["secret"] : `whsec_${crypto.randomUUID().replace(/-/g, "")}`;

  const id = uuid();
  await c.env.DB
    .prepare("INSERT INTO webhooks (id, project_id, url, secret, events) VALUES (?, ?, ?, ?, ?)")
    .bind(id, project.id, url, secret, events)
    .run();
  return json({ id, url, events: events.split(","), active: true, secret }, 201);
});

webhookRoutes.patch("/:slug/webhooks/:id", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const row = await c.env.DB
    .prepare("SELECT id, url, events, active FROM webhooks WHERE id = ? AND project_id = ?")
    .bind(c.req.param("id"), project.id)
    .first<{ id: string; url: string; events: string; active: number }>();
  if (!row) throw err(404, "not_found", "Webhook not found");

  const body = await c.req.json().catch(() => ({}));
  const url = typeof body["url"] === "string" && body["url"] ? body["url"] : row.url;
  if (url.length > 1000) throw err(400, "validation", "Field too long: url (max 1000)", { field: "url" });
  checkUrl(url, allowPrivateWebhookTargets(c.req.url));
  const events = body["events"] === undefined ? row.events : parseEvents(body["events"]);
  const active = body["active"] === undefined ? row.active : body["active"] ? 1 : 0;
  await c.env.DB
    .prepare("UPDATE webhooks SET url = ?, events = ?, active = ? WHERE id = ?")
    .bind(url, events, active, row.id)
    .run();
  return json({ ok: true });
});

webhookRoutes.delete("/:slug/webhooks/:id", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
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
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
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
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const row = await c.env.DB
    .prepare("SELECT id, url, secret, events FROM webhooks WHERE id = ? AND project_id = ?")
    .bind(c.req.param("id"), project.id)
    .first<WebhookRow>();
  if (!row) throw err(404, "not_found", "Webhook not found");
  const body = JSON.stringify({ event: "test", project: project.slug, data: { message: "locodeck webhook test" }, at: nowIso() });
  const result = await deliverOne(c.env.DB, row, "test", body);
  return json({ ok: result.error === null, status: result.status, error: result.error });
});
