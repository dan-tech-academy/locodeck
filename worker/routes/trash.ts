// The trash of a project: the strings deleted in the last 30 days, bringing them back, and deleting them
// for good. How strings get there and back is in worker/deletion.ts.

import { Hono } from "hono";
import { requireInsider, requireScope, type Actor } from "../auth.ts";
import { actorView, getProjectForActor } from "../core.ts";
import { deleteNotedImages, deleteTrashed, deletesAt, emptyTrash, restoreKeys, trashSince } from "../deletion.ts";
import { checkSearch, searchIn } from "../filters.ts";
import { chargeWork, workUnits } from "../limits.ts";
import { requirePermission } from "../permissions.ts";
import { wordsAccount } from "../plans.ts";
import { sql, type Sql } from "../sql.ts";
import type { Bindings, Variables } from "../types.ts";
import { D1_LIST_CHUNK, checkKey, decodeKeyCursor, encodeKeyCursor, err, inBackground, json, jsonObject, limitParam, optString } from "../util.ts";
import { fireWebhooks } from "../webhooks.ts";

export const trashRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

function actor(c: { get: (k: string) => unknown }): Actor {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as Actor;
}

type TrashRow = {
  id: string;
  namespace: string;
  key: string;
  description: string;
  tags: string;
  base_text: string | null;
  languages: string;
  deleted_at: string;
  actor_type: string;
  actor_id: string | null;
  actor_name: string | null;
  user_name: string | null;
};

// The text is in the string's name or in one of its texts.
function showsText(search: string): Sql {
  const has = searchIn(search);
  return sql`(${has("d.key")} OR EXISTS (SELECT 1 FROM trashed_translations st WHERE st.key_id = d.id AND ${has("st.text")}))`;
}

trashRoutes.get("/:slug/trash", async (c) => {
  const a = requireInsider(actor(c));
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const limit = limitParam(url);
  const search = checkSearch(url.searchParams.get("search"));
  const cursor = url.searchParams.get("cursor");
  // the last string of the page before: when it was deleted, and its ID
  const before = cursor ? decodeKeyCursor(cursor) : null;
  const inTrash = sql`d.project_id = ${project.id} AND d.deleted_at > ${trashSince()}${search ? sql` AND ${showsText(search)}` : sql``}`;
  const [rows, count] = await c.env.DB.batch<TrashRow | { total: number }>([
    sql`SELECT d.id, d.namespace, d.key, d.description, d.tags, d.deleted_at, d.actor_type, d.actor_id, d.actor_name, u.name AS user_name,
        (SELECT t.text FROM trashed_translations t JOIN languages l ON l.id = t.language_id WHERE t.key_id = d.id AND l.is_base = 1) AS base_text,
        (SELECT json_group_array(tag) FROM (SELECT l.tag FROM trashed_translations t JOIN languages l ON l.id = t.language_id
          WHERE t.key_id = d.id AND t.text <> '' ORDER BY l.is_base DESC, l.tag)) AS languages
      FROM trashed_keys d LEFT JOIN users u ON d.actor_type = 'user' AND u.id = d.actor_id
      WHERE ${before ? sql`(d.deleted_at, d.id) < (${before[0]}, ${before[1]})` : sql`true`} AND ${inTrash}
      ORDER BY d.deleted_at DESC, d.id DESC LIMIT ${limit + 1}`.on(c.env.DB),
    sql`SELECT COUNT(*) AS total FROM trashed_keys d WHERE ${inTrash}`.on(c.env.DB),
  ]);
  const found = rows.results as TrashRow[];
  const page = found.slice(0, limit);
  const last = page[page.length - 1];
  return json({
    data: page.map((row) => ({
      id: row.id,
      namespace: row.namespace,
      key: row.key,
      description: row.description,
      tags: JSON.parse(row.tags),
      base_text: row.base_text,
      languages: JSON.parse(row.languages),
      deleted_at: row.deleted_at,
      deletes_at: deletesAt(row.deleted_at),
      by: actorView(row, a),
    })),
    total: (count.results[0] as { total: number }).total,
    next_cursor: found.length > limit ? encodeKeyCursor(last.deleted_at, last.id) : null,
  });
});

function idsField(body: Record<string, unknown>): string[] {
  const { ids } = body;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === "string" && id !== "" && id.length <= 100)) {
    throw err(400, "validation", "ids must be a non-empty array of the IDs that the trash lists", { field: "ids" });
  }
  if (ids.length > D1_LIST_CHUNK) throw err(400, "validation", `Too many ids in one request (max ${D1_LIST_CHUNK}); split them`, { field: "ids" });
  return [...new Set(ids)];
}

trashRoutes.post("/:slug/trash/restore", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "edit");
  const body = await jsonObject(c);
  const ids = idsField(body);
  const key = optString(body, "key", 500) || undefined;
  const namespace = optString(body, "namespace", 200) || undefined;
  if (key !== undefined) checkKey(key);
  const name = key !== undefined || namespace !== undefined ? { key, namespace } : undefined;
  if (name && ids.length > 1) throw err(400, "validation", "key and namespace name one string: send them with a single id", { field: key === undefined ? "namespace" : "key" });

  const account = wordsAccount(c.env, project, new URL(c.req.url).origin);
  const restored = await restoreKeys(c.env.DB, project.id, account, ids, { name });
  if (restored.length) {
    await chargeWork(c, workUnits.keysDeleted(restored.length));
    fireWebhooks(c.executionCtx, c.env, project, "key.restored", { keys: restored.map((k) => ({ namespace: k.namespace, key: k.key })) });
  }
  const back = new Set(restored.map((k) => k.id));
  return json({ restored, missing: ids.filter((id) => !back.has(id)) });
});

trashRoutes.delete("/:slug/trash", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "manage");
  const body = await jsonObject(c);
  // passed over, a search beside all: true would not keep the rest from going for good
  const unknown = Object.keys(body).find((field) => field !== "ids" && field !== "all");
  if (unknown !== undefined) {
    const field = unknown.slice(0, 100);
    throw err(400, "validation", `There is no field '${field}' here (a request takes ids or all)`, { field });
  }
  const all = body.all === true;
  if (all === (body.ids !== undefined)) throw err(400, "validation", "Send either ids, or all: true to empty the trash", { field: "ids" });
  const deleted = all ? await emptyTrash(c.env.DB, project.id) : await deleteTrashed(c.env.DB, project.id, idsField(body));
  if (deleted) {
    inBackground(c, deleteNotedImages(c.env));
    await chargeWork(c, workUnits.keysDeleted(deleted));
  }
  return json({ deleted });
});
