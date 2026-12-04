import { Hono } from "hono";
import { requireScope } from "../auth.ts";
import { getProjectForActor, getLanguage, getKey, bulkUpsertTranslations, actorLabel } from "../core.ts";
import type { Bindings, Variables } from "../types.ts";
import {
  err,
  json,
  reqString,
  optString,
  uuid,
  checkLangTag,
  checkKey,
  limitParam,
  encodeCursor,
  decodeCursor,
} from "../util.ts";

export const catalogRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

function actor(c: { get: (k: string) => unknown }) {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as import("../auth.ts").Actor;
}

function validState(state: string): string {
  if (state === "untranslated" || state === "translated" || state === "reviewed") return state;
  throw err(400, "validation", "state must be one of: untranslated, translated, reviewed");
}

// ---------- languages ----------

catalogRoutes.get("/:slug/languages", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const rows = await c.env.DB
    .prepare("SELECT tag, name, is_base, created_at FROM languages WHERE project_id = ? ORDER BY is_base DESC, tag ASC")
    .bind(project.id)
    .all();
  return json({ data: rows.results ?? [] });
});

catalogRoutes.post("/:slug/languages", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const tag = reqString(body, "tag", 20);
  checkLangTag(tag);
  const name = optString(body, "name", 100) || tag;

  const existing = await c.env.DB
    .prepare("SELECT id FROM languages WHERE project_id = ? AND tag = ?")
    .bind(project.id, tag)
    .first();
  if (existing) throw err(409, "conflict", `Language '${tag}' already exists`);

  const count = await c.env.DB
    .prepare("SELECT COUNT(*) AS n FROM languages WHERE project_id = ?")
    .bind(project.id)
    .first<{ n: number }>();
  const isBase = (count?.n ?? 0) === 0 ? 1 : 0;

  const id = uuid();
  await c.env.DB
    .prepare("INSERT INTO languages (id, project_id, tag, name, is_base) VALUES (?, ?, ?, ?, ?)")
    .bind(id, project.id, tag, name, isBase)
    .run();
  return json({ id, tag, name, is_base: isBase }, 201);
});

catalogRoutes.patch("/:slug/languages/:tag", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const lang = await getLanguage(c.env.DB, project.id, c.req.param("tag"));
  const body = await c.req.json().catch(() => ({}));
  const name = optString(body, "name", 100);
  const makeBase = body["is_base"] === true;

  const stmts = [];
  if (name) {
    stmts.push(c.env.DB.prepare("UPDATE languages SET name = ? WHERE id = ?").bind(name, lang.id));
  }
  if (makeBase) {
    stmts.push(c.env.DB.prepare("UPDATE languages SET is_base = 0 WHERE project_id = ?").bind(project.id));
    stmts.push(c.env.DB.prepare("UPDATE languages SET is_base = 1 WHERE id = ?").bind(lang.id));
  }
  if (stmts.length === 0) throw err(400, "validation", "Nothing to update (supported: name, is_base)");
  await c.env.DB.batch(stmts);
  return json({ ok: true });
});

catalogRoutes.delete("/:slug/languages/:tag", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const lang = await getLanguage(c.env.DB, project.id, c.req.param("tag"));
  if (lang.is_base) throw err(409, "conflict", "Cannot delete the base language");
  await c.env.DB.batch([
    c.env.DB
      .prepare(
        "DELETE FROM translation_history WHERE translation_id IN (SELECT id FROM translations WHERE language_id = ?)",
      )
      .bind(lang.id),
    c.env.DB.prepare("DELETE FROM translations WHERE language_id = ?").bind(lang.id),
    c.env.DB.prepare("DELETE FROM languages WHERE id = ?").bind(lang.id),
  ]);
  return json({ ok: true });
});

// ---------- keys ----------

catalogRoutes.get("/:slug/keys", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const limit = limitParam(url);
  const namespace = url.searchParams.get("namespace");
  const q = url.searchParams.get("q");
  const cursor = url.searchParams.get("cursor");

  const conds = ["project_id = ?"];
  const params: string[] = [project.id];
  if (namespace) {
    conds.push("namespace = ?");
    params.push(namespace);
  }
  if (q) {
    conds.push("key LIKE ?");
    params.push(`%${q}%`);
  }
  if (cursor) {
    conds.push("id > ?");
    params.push(decodeCursor(cursor));
  }
  const rows = await c.env.DB
    .prepare(
      `SELECT id, namespace, key, description, created_at FROM keys WHERE ${conds.join(" AND ")} ORDER BY id LIMIT ?`,
    )
    .bind(...params, String(limit + 1))
    .all<{ id: string; namespace: string; key: string; description: string; created_at: string }>();

  const list = rows.results ?? [];
  const hasMore = list.length > limit;
  const page = hasMore ? list.slice(0, limit) : list;
  return json({ data: page, next_cursor: hasMore ? encodeCursor(page[page.length - 1].id) : null });
});

catalogRoutes.post("/:slug/keys", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const key = reqString(body, "key", 500);
  checkKey(key);
  const namespace = optString(body, "namespace", 200) || "default";
  const description = optString(body, "description", 1000);

  const existing = await getKey(c.env.DB, project.id, namespace, key);
  if (existing) throw err(409, "conflict", `Key '${key}' already exists in namespace '${namespace}'`);

  const id = uuid();
  await c.env.DB
    .prepare("INSERT INTO keys (id, project_id, namespace, key, description) VALUES (?, ?, ?, ?, ?)")
    .bind(id, project.id, namespace, key, description)
    .run();
  return json({ id, namespace, key, description }, 201);
});

catalogRoutes.patch("/:slug/keys/:key", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const namespace = url.searchParams.get("namespace") || "default";
  const row = await getKey(c.env.DB, project.id, namespace, c.req.param("key"));
  if (!row) throw err(404, "not_found", "Key not found");

  const body = await c.req.json().catch(() => ({}));
  const newKey = optString(body, "key", 500);
  if (newKey) checkKey(newKey);
  const newNamespace = optString(body, "namespace", 200);
  const description = optString(body, "description", 1000);
  if (!newKey && !newNamespace && body["description"] === undefined) {
    throw err(400, "validation", "Nothing to update (supported: key, namespace, description)");
  }

  const targetKey = newKey || row.key;
  const targetNs = newNamespace || row.namespace;
  if (targetKey !== row.key || targetNs !== row.namespace) {
    const clash = await getKey(c.env.DB, project.id, targetNs, targetKey);
    if (clash) throw err(409, "conflict", `Key '${targetKey}' already exists in namespace '${targetNs}'`);
  }
  await c.env.DB
    .prepare("UPDATE keys SET key = ?, namespace = ?, description = ? WHERE id = ?")
    .bind(targetKey, targetNs, body["description"] === undefined ? row.description : description, row.id)
    .run();
  return json({ ok: true });
});

catalogRoutes.delete("/:slug/keys/:key", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const namespace = url.searchParams.get("namespace") || "default";
  const row = await getKey(c.env.DB, project.id, namespace, c.req.param("key"));
  if (!row) throw err(404, "not_found", "Key not found");
  await c.env.DB.batch([
    c.env.DB
      .prepare(
        "DELETE FROM translation_history WHERE translation_id IN (SELECT id FROM translations WHERE key_id = ?)",
      )
      .bind(row.id),
    c.env.DB.prepare("DELETE FROM translations WHERE key_id = ?").bind(row.id),
    c.env.DB.prepare("DELETE FROM keys WHERE id = ?").bind(row.id),
  ]);
  return json({ ok: true });
});

// ---------- translations ----------

catalogRoutes.get("/:slug/translations", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const langTag = url.searchParams.get("language");
  if (!langTag) throw err(400, "validation", "Missing required query param: language");
  const lang = await getLanguage(c.env.DB, project.id, langTag);
  const limit = limitParam(url);
  const namespace = url.searchParams.get("namespace");
  const q = url.searchParams.get("q");
  const cursor = url.searchParams.get("cursor");
  const missingOnly = url.searchParams.get("missing") === "1";

  const conds = ["k.project_id = ?"];
  const params: string[] = [project.id];
  if (namespace) {
    conds.push("k.namespace = ?");
    params.push(namespace);
  }
  if (q) {
    conds.push("k.key LIKE ?");
    params.push(`%${q}%`);
  }
  if (cursor) {
    conds.push("k.id > ?");
    params.push(decodeCursor(cursor));
  }
  if (missingOnly) {
    conds.push("(t.text IS NULL OR t.text = '')");
  }
  const baseLang = await c.env.DB
    .prepare("SELECT id FROM languages WHERE project_id = ? AND is_base = 1")
    .bind(project.id)
    .first<{ id: string }>();
  const baseJoin = baseLang
    ? "LEFT JOIN translations bt ON bt.key_id = k.id AND bt.language_id = ?"
    : "";
  const rows = await c.env.DB
    .prepare(
      `SELECT k.id AS key_id, k.namespace, k.key, k.description, t.text, t.state, t.mt, t.updated_at${baseLang ? ", bt.text AS base_text" : ""}
       FROM keys k LEFT JOIN translations t ON t.key_id = k.id AND t.language_id = ?
       ${baseJoin}
       WHERE ${conds.join(" AND ")} ORDER BY k.id LIMIT ?`,
    )
    .bind(...(baseLang ? [lang.id, baseLang.id] : [lang.id]), ...params, String(limit + 1))
    .all();

  const list = rows.results ?? [];
  const hasMore = list.length > limit;
  const page = hasMore ? list.slice(0, limit) : list;
  const lastId = (page[page.length - 1] as Record<string, string> | undefined)?.key_id;
  return json({
    language: lang.tag,
    data: page,
    next_cursor: hasMore && lastId ? encodeCursor(lastId) : null,
  });
});

catalogRoutes.put("/:slug/translations", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const key = reqString(body, "key", 500);
  checkKey(key);
  const namespace = optString(body, "namespace", 200) || "default";
  const langTag = reqString(body, "language", 20);
  const text = reqString(body, "text", 100000);
  const state = validState(optString(body, "state", 20) || "translated");

  const lang = await getLanguage(c.env.DB, project.id, langTag);
  const keyRow = await getKey(c.env.DB, project.id, namespace, key);
  if (!keyRow) throw err(404, "not_found", `Key '${key}' not found in namespace '${namespace}'`);

  const { actorType, actorId } = actorLabel(a);
  const result = await bulkUpsertTranslations(
    c.env.DB,
    lang.id,
    [{ keyId: keyRow.id, text, state, mt: 0 }],
    actorType,
    actorId,
  );
  return json({ ok: true, changed: result.inserted + result.updated > 0 });
});

catalogRoutes.get("/:slug/translations/history", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const langTag = url.searchParams.get("language");
  const key = url.searchParams.get("key");
  if (!langTag || !key) throw err(400, "validation", "Required query params: language, key");
  const namespace = url.searchParams.get("namespace") || "default";
  const lang = await getLanguage(c.env.DB, project.id, langTag);
  const keyRow = await getKey(c.env.DB, project.id, namespace, key);
  if (!keyRow) throw err(404, "not_found", "Key not found");
  const rows = await c.env.DB
    .prepare(
      `SELECT h.old_text, h.new_text, h.actor_type, h.created_at
       FROM translation_history h
       JOIN translations t ON t.id = h.translation_id
       WHERE t.key_id = ? AND t.language_id = ?
       ORDER BY h.created_at DESC LIMIT 50`,
    )
    .bind(keyRow.id, lang.id)
    .all();
  return json({ data: rows.results ?? [] });
});
