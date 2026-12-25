// The deliveries of a project (worker/delivery/): which strings stand at an address of their own, publishing
// them, and going back to an older version.

import { Hono } from "hono";
import { requireScope, type Actor } from "../auth.ts";
import { actorLabel, actorView, getLanguages, getProjectForActor, type Project } from "../core.ts";
import { VERSIONS_KEPT, deleteNotedDeliveries, forgetDeliveries } from "../delivery/clean.ts";
import { bringBack, change, isSlow, publish, refused, waitsUntil, withDelivery, type Delivery, type Missing } from "../delivery/publish.ts";
import { parseStates, type State } from "../filters.ts";
import { FORMAT_IDS, fileFormat, type FormatId } from "../formats/index.ts";
import { parseTagFilter } from "../key-tags.ts";
import { chargeWork, workUnits } from "../limits.ts";
import { requirePermission } from "../permissions.ts";
import { sql, type Sql } from "../sql.ts";
import type { Bindings, Variables } from "../types.ts";
import { ApiError, err, inBackground, json, jsonObject, nowIso, optBoolean, optString, reqString, uuid } from "../util.ts";
import { fireWebhooks } from "../webhooks.ts";

export const deliveryRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

type Body = Record<string, unknown>;

export const DELIVERIES_MAX = 10;
const NAME_MAX = 100;
const NAMESPACES_MAX = 200;
// Those that hold one language in a file, which is what an address is for
export const DELIVERY_FORMATS = FORMAT_IDS.filter((id) => fileFormat(id).holds === "one");
const DEFAULT_STATES: State[] = ["translated", "reviewed"];

function actor(c: { get: (k: string) => unknown }): Actor {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as Actor;
}

// ---------- what a request says ----------

/** A list of texts, null for all of them, undefined when the request does not say. */
function listField(body: Body, field: string, most: number): string[] | null | undefined {
  const value = body[field];
  if (value === undefined || value === null) return value;
  if (!Array.isArray(value) || !value.length || value.some((it) => typeof it !== "string" || !it || it.length > 200)) {
    throw err(400, "validation", `${field} must be a list of names, or null for all of them`, { field });
  }
  if (value.length > most) throw err(400, "validation", `${field} takes at most ${most} names`, { field });
  return [...new Set(value as string[])];
}

type Chosen = Partial<Pick<Delivery, "name" | "format" | "languages" | "namespaces" | "tag" | "state" | "automatic">>;

// What the body sets, as the columns have it.
async function chosen(db: D1Database, project: Project, body: Body): Promise<Chosen> {
  const set: Chosen = {};
  if (body.name !== undefined) set.name = reqString(body, "name", NAME_MAX);
  if (body.format !== undefined) {
    const format = reqString(body, "format", 20);
    if (!DELIVERY_FORMATS.includes(format as FormatId)) throw err(400, "validation", `format must be one of: ${DELIVERY_FORMATS.join(", ")}`, { field: "format" });
    set.format = format as FormatId;
  }
  const languages = listField(body, "languages", 500);
  if (languages !== undefined) set.languages = languages && JSON.stringify((await getLanguages(db, project.id, languages)).map(({ id }) => id));
  const namespaces = listField(body, "namespaces", NAMESPACES_MAX);
  if (namespaces !== undefined) set.namespaces = namespaces && JSON.stringify(namespaces);
  if (body.tag !== undefined) {
    const tag = optString(body, "tag").trim();
    parseTagFilter(tag);
    set.tag = tag || null;
  }
  if (body.state !== undefined) {
    const states = parseStates(optString(body, "state", 100));
    if (states.includes("untranslated")) throw err(400, "validation", `state must be one of: ${DEFAULT_STATES.join(", ")}`, { field: "state" });
    set.state = states.sort().reverse().join(",") || DEFAULT_STATES.join(",");
  }
  if (body.automatic !== undefined) set.automatic = optBoolean(body, "automatic", true) ? 1 : 0;
  return set;
}

// 128 bits in base64url, which nobody can guess
function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---------- what an answer says ----------

type Row = Delivery & { files: number | null; strings: number | null; bytes: number | null; slow: number };

// with the size of the version that is live
const rowsOf = (where: Sql): Sql => sql`SELECT d.*, v.files, v.strings, v.bytes, ${isSlow()} AS slow FROM deliveries d
  LEFT JOIN delivery_versions v ON v.delivery_id = d.id AND v.number = d.live WHERE ${where} ORDER BY d.created_at, d.id`;

async function viewsOf(db: D1Database, origin: string, projectId: string, where: Sql) {
  const [{ results }, languages] = await Promise.all([
    rowsOf(sql`d.project_id = ${projectId} AND ${where}`).on(db).all<Row>(),
    sql`SELECT id, tag FROM languages WHERE project_id = ${projectId}`.on(db).all<{ id: string; tag: string }>(),
  ]);
  const tags = new Map(languages.results.map(({ id, tag }) => [id, tag]));
  return results.map((row) => ({
    id: row.id,
    name: row.name,
    url: `${origin}/p/${row.key}`,
    format: row.format,
    extension: fileFormat(row.format).extension,
    languages: row.languages === null ? null : (JSON.parse(row.languages) as string[]).flatMap((id) => tags.get(id) ?? []).sort(),
    namespaces: row.namespaces === null ? null : (JSON.parse(row.namespaces) as string[]),
    tag: row.tag,
    state: row.state,
    automatic: !!row.automatic,
    version: row.version,
    live_version: row.live,
    // An older version was brought back, and stays until somebody publishes
    held: row.live !== row.version,
    // whether strings changed since the newest version
    pending: row.changes > row.built,
    // when they go out, once the deliveries of the account have read so much today that they do it more seldom
    waits_until: row.slow ? waitsUntil(row) : null,
    published_at: row.published_at,
    files: row.files ?? 0,
    strings: row.strings ?? 0,
    bytes: row.bytes ?? 0,
    // texts that the format cannot hold, the first of them with the reason
    missing_strings: row.missing_strings,
    missing: JSON.parse(row.missing) as Missing[],
    error: row.error,
    created_at: row.created_at,
  }));
}

const originOf = (env: Bindings, url: string) => (env.DELIVERY_URL || new URL(url).origin).replace(/\/+$/, "");

async function deliveryOf(db: D1Database, project: Project, id: string): Promise<Delivery> {
  const row = await sql`SELECT * FROM deliveries WHERE id = ${id} AND project_id = ${project.id}`.on(db).first<Delivery>();
  if (!row) throw err(404, "not_found", "There is no such delivery");
  return row;
}

// ---------- routes ----------

// The texts of the project stand at an address, so whoever makes one, changes it or hears of it has to be allowed
// to read them. A key that only reads hears of none: it may stand in a public page, for every visitor to use.
const requireReadAndWrite = (a: Actor): Actor => requireScope(requireScope(a, "write"), "read");

deliveryRoutes.get("/:slug/deliveries", async (c) => {
  const a = requireReadAndWrite(actor(c));
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  return json({ data: await viewsOf(c.env.DB, originOf(c.env, c.req.url), project.id, sql`true`) });
});

// Everything but reading is for whoever manages the project: what is published is public.
async function managed(c: { env: Bindings; get: (k: string) => unknown; req: { param: (name: string) => string | undefined } }, withScope = requireReadAndWrite) {
  const a = withScope(actor(c));
  const project = await getProjectForActor(c.env, a, c.req.param("slug")!);
  requirePermission(project, "manage");
  if (!c.env.SCREENSHOTS) throw err(503, "storage_unavailable", "R2 binding is not configured");
  return { a, project };
}

deliveryRoutes.post("/:slug/deliveries", async (c) => {
  const { a, project } = await managed(c);
  const db = c.env.DB;
  const body = await jsonObject(c);
  const { name = "Website", format = "json", languages = null, namespaces = null, tag = null, state = DEFAULT_STATES.join(","), automatic = 1 } = await chosen(db, project, body);
  const id = uuid();
  const { meta } = await sql`INSERT INTO deliveries (id, project_id, key, name, format, languages, namespaces, tag, state, automatic, created_at, created_by)
    SELECT ${id}, ${project.id}, ${newKey()}, ${name}, ${format}, ${languages}, ${namespaces}, ${tag}, ${state}, ${automatic}, ${nowIso()}, ${a.type === "user" ? a.userId : null}
    WHERE (SELECT COUNT(*) FROM deliveries WHERE project_id = ${project.id}) < ${DELIVERIES_MAX}`
    .on(db)
    .run();
  if (!meta.changes) throw err(409, "limit_reached", `A project has at most ${DELIVERIES_MAX} deliveries`, { limit: DELIVERIES_MAX });
  try {
    const { strings } = await publishNow(c, project, id, a);
    await chargeWork(c, workUnits.imported(strings));
  } catch (e) {
    // one that cannot be published is none
    await db.batch(forgetDeliveries(sql`id = ${id}`).map((statement) => statement.on(db)));
    inBackground(c, deleteNotedDeliveries(c.env).catch(() => {}));
    throw e;
  }
  return json((await viewsOf(db, originOf(c.env, c.req.url), project.id, sql`d.id = ${id}`))[0], 201);
});

type Ctx = { env: Bindings; readonly executionCtx: { waitUntil(work: Promise<unknown>): void } };

/** With `changed`, after somebody changed what the delivery has: one that would be empty then is refused, and the list says why. */
async function publishNow(c: Ctx, project: Project, id: string, a: Actor, { changed = false } = {}): Promise<{ strings: number }> {
  const db = c.env.DB;
  const { version, name, isNew } = await withDelivery(db, id, async (delivery) => {
    const { version, live } = delivery;
    const after = await publish(c.env, delivery, actorLabel(a), { mayBeEmpty: !changed }).catch(async (e: Error & { status?: number }) => {
      if (changed && e.status === 400) await refused(db, delivery, e.message);
      throw e;
    });
    return { ...after, isNew: after.version !== version || after.live !== live };
  });
  if (isNew) fireWebhooks(c.executionCtx, c.env, project, "delivery.published", { id, name, version });
  const row = await sql`SELECT strings FROM delivery_versions WHERE delivery_id = ${id} AND number = ${version}`.on(db).first<{ strings: number }>();
  return { strings: row?.strings ?? 0 };
}

deliveryRoutes.patch("/:slug/deliveries/:id", async (c) => {
  const { a, project } = await managed(c);
  const db = c.env.DB;
  const { id } = await deliveryOf(db, project, c.req.param("id"));
  const body = await jsonObject(c);
  const set = await chosen(db, project, body);
  const newAddress = optBoolean(body, "new_address", false);
  const goesOut = await withDelivery(db, id, async (delivery) => {
    const next = { ...delivery, ...set };
    // Everything but the name and whether it goes out by itself makes other files, and what was refused before is
    // tried again when somebody asks for the same once more.
    const isOther = (["format", "languages", "namespaces", "tag", "state"] as const).some(
      (column) => next[column] !== delivery[column] || (delivery.error !== null && set[column] !== undefined),
    );
    const columns = sql`name = ${next.name}, format = ${next.format}, languages = ${next.languages}, namespaces = ${next.namespaces}, tag = ${next.tag},
      state = ${next.state}, automatic = ${next.automatic}, changes = changes + ${isOther ? 1 : 0}, error = ${isOther ? null : delivery.error}`;
    await change(c.env, delivery, columns, newAddress ? newKey() : null);
    return isOther || next.automatic > delivery.automatic;
  });
  const row = await deliveryOf(db, project, id);
  if (newAddress) await deleteNotedDeliveries(c.env);
  // strings that wait go out without this request, which would answer for them otherwise
  if (goesOut && row.automatic && row.live === row.version && row.changes > row.built) {
    // A tag that no key has is mistyped more often than meant. The change stays, and so does the version at the
    // address, until somebody publishes.
    const { strings } = await publishNow(c, project, id, a, { changed: true }).catch((e: unknown) => {
      // whoever asked for another address has it by now, and no other answer says so
      if (newAddress && e instanceof ApiError) e.details = { ...(e.details as object | undefined), url: `${originOf(c.env, c.req.url)}/p/${row.key}` };
      throw e;
    });
    await chargeWork(c, workUnits.imported(strings));
  }
  return json((await viewsOf(db, originOf(c.env, c.req.url), project.id, sql`d.id = ${id}`))[0]);
});

deliveryRoutes.delete("/:slug/deliveries/:id", async (c) => {
  const { project } = await managed(c, (a) => requireScope(a, "write"));
  const db = c.env.DB;
  const { id } = await deliveryOf(db, project, c.req.param("id"));
  await db.batch(forgetDeliveries(sql`id = ${id}`).map((statement) => statement.on(db)));
  inBackground(c, deleteNotedDeliveries(c.env).catch(() => {}));
  return json({ ok: true });
});

// Publishes what the project has now, also after an older version was brought back.
deliveryRoutes.post("/:slug/deliveries/:id/publish", async (c) => {
  const { a, project } = await managed(c);
  const { id } = await deliveryOf(c.env.DB, project, c.req.param("id"));
  const { strings } = await publishNow(c, project, id, a);
  await chargeWork(c, workUnits.imported(strings));
  return json((await viewsOf(c.env.DB, originOf(c.env, c.req.url), project.id, sql`d.id = ${id}`))[0]);
});

deliveryRoutes.get("/:slug/deliveries/:id/versions", async (c) => {
  const a = requireScope(actor(c), "read");
  const db = c.env.DB;
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const { id, live } = await deliveryOf(db, project, c.req.param("id"));
  const { results } = await sql`SELECT v.*, u.name AS user_name FROM delivery_versions v
    LEFT JOIN users u ON v.actor_type = 'user' AND u.id = v.actor_id
    WHERE v.delivery_id = ${id} ORDER BY v.number DESC LIMIT ${VERSIONS_KEPT}`
    .on(db)
    .all<{ number: number; created_at: string; files: number; strings: number; bytes: number; changed: string; changed_files: number; actor_type: string; actor_id: string | null; actor_name: string | null; user_name: string | null }>();
  return json({
    data: results.map((row) => ({
      version: row.number,
      live: row.number === live,
      created_at: row.created_at,
      by: actorView(row, a),
      files: row.files,
      strings: row.strings,
      bytes: row.bytes,
      changed: JSON.parse(row.changed) as string[],
      changed_files: row.changed_files,
    })),
  });
});

deliveryRoutes.post("/:slug/deliveries/:id/versions/:version/live", async (c) => {
  const { project } = await managed(c);
  const db = c.env.DB;
  const { id } = await deliveryOf(db, project, c.req.param("id"));
  const version = Number(c.req.param("version"));
  if (!Number.isSafeInteger(version) || version < 1) throw err(400, "validation", "version must be the number of a version", { field: "version" });
  const { name, isNew } = await withDelivery(db, id, async (delivery) => ({ isNew: delivery.live !== version, ...(await bringBack(c.env, delivery, version)) }));
  if (isNew) fireWebhooks(c.executionCtx, c.env, project, "delivery.published", { id, name, version });
  return json((await viewsOf(db, originOf(c.env, c.req.url), project.id, sql`d.id = ${id}`))[0]);
});
