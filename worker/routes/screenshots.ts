import { Hono } from "hono";
import { requireScope } from "../auth.ts";
import type { Actor } from "../auth.ts";
import { getProjectForActor, getKey } from "../core.ts";
import { chargeWork, workUnits } from "../limits.ts";
import { requirePermission } from "../permissions.ts";
import type { Bindings, Variables } from "../types.ts";
import { err, json, uuid } from "../util.ts";

export const screenshotRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

const MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function actor(c: { get: (k: string) => unknown }): Actor {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as Actor;
}

function requireR2(c: { env: Bindings }): R2Bucket {
  if (!c.env.SCREENSHOTS) throw err(503, "storage_unavailable", "R2 binding is not configured");
  return c.env.SCREENSHOTS;
}

type ShotRow = {
  id: string;
  project_id: string;
  key_id: string;
  filename: string;
  content_type: string;
  size: number;
  created_at: string;
};

function r2Key(row: Pick<ShotRow, "project_id" | "key_id" | "id">): string {
  return `${row.project_id}/${row.key_id}/${row.id}`;
}

screenshotRoutes.post("/:slug/keys/:key/screenshots", async (c) => {
  const a = requireScope(actor(c), "write");
  const bucket = requireR2(c);
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "edit");
  const url = new URL(c.req.url);
  const namespace = url.searchParams.get("namespace") || "default";
  const keyRow = await getKey(c.env.DB, project.id, namespace, c.req.param("key"));
  if (!keyRow) throw err(404, "not_found", "Key not found");

  const contentType = (c.req.header("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!IMAGE_TYPES.has(contentType)) {
    throw err(400, "validation", "content-type must be one of: image/png, image/jpeg, image/webp, image/gif");
  }
  // reject oversize uploads before buffering the whole body into memory
  const declared = Number(c.req.header("content-length") || 0);
  if (declared > MAX_BYTES) throw err(400, "validation", "Screenshot too large (max 5 MB)");
  const body = await c.req.arrayBuffer();
  if (body.byteLength === 0) throw err(400, "validation", "Empty body");
  if (body.byteLength > MAX_BYTES) throw err(400, "validation", "Screenshot too large (max 5 MB)");

  const filename = url.searchParams.get("filename") || `screenshot.${contentType.split("/")[1] === "jpeg" ? "jpg" : contentType.split("/")[1]}`;
  const id = uuid();
  const row: ShotRow = {
    id,
    project_id: project.id,
    key_id: keyRow.id,
    filename,
    content_type: contentType,
    size: body.byteLength,
    created_at: "",
  };
  await bucket.put(r2Key(row), body, { httpMetadata: { contentType } });
  // The key may have gone while the image was being stored, alone or with its project or its owner's
  // account. An image without its row would stay in storage for good, so it goes too.
  try {
    const stored = await c.env.DB
      .prepare(
        `INSERT INTO screenshots (id, project_id, key_id, filename, content_type, size)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM keys WHERE id = ?3)`,
      )
      .bind(id, project.id, keyRow.id, filename, contentType, body.byteLength)
      .run();
    if (!stored.meta.changes) throw err(404, "not_found", "Key not found");
  } catch (e) {
    await bucket.delete(r2Key(row)).catch(() => {});
    throw e;
  }
  // stored bytes count against the caller's rate limit allowance
  await chargeWork(c, workUnits.stored(body.byteLength));
  return json({ id, key: keyRow.key, namespace, filename, content_type: contentType, size: body.byteLength, seen: null }, 201);
});

screenshotRoutes.get("/:slug/keys/:key/screenshots", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const namespace = url.searchParams.get("namespace") || "default";
  const keyRow = await getKey(c.env.DB, project.id, namespace, c.req.param("key"));
  if (!keyRow) throw err(404, "not_found", "Key not found");
  const rows = await c.env.DB
    .prepare(
      "SELECT id, filename, content_type, size, created_at, seen FROM screenshots WHERE key_id = ? ORDER BY created_at ASC",
    )
    .bind(keyRow.id)
    .all();
  return json({ data: rows.results ?? [] });
});

screenshotRoutes.get("/:slug/screenshots/:id", async (c) => {
  const a = requireScope(actor(c), "read");
  const bucket = requireR2(c);
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const row = await c.env.DB
    .prepare("SELECT * FROM screenshots WHERE id = ? AND project_id = ?")
    .bind(c.req.param("id"), project.id)
    .first<ShotRow>();
  if (!row) throw err(404, "not_found", "Screenshot not found");
  const obj = await bucket.get(r2Key(row));
  if (!obj) throw err(404, "not_found", "Screenshot object missing");
  return new Response(obj.body, {
    headers: {
      "content-type": row.content_type,
      "cache-control": "private, no-cache",
      "content-disposition": `inline; filename="${row.filename}"`,
    },
  });
});

screenshotRoutes.delete("/:slug/screenshots/:id", async (c) => {
  const a = requireScope(actor(c), "write");
  const bucket = requireR2(c);
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "edit");
  const row = await c.env.DB
    .prepare("SELECT * FROM screenshots WHERE id = ? AND project_id = ?")
    .bind(c.req.param("id"), project.id)
    .first<ShotRow>();
  if (!row) throw err(404, "not_found", "Screenshot not found");
  await bucket.delete(r2Key(row));
  await c.env.DB.prepare("DELETE FROM screenshots WHERE id = ?").bind(row.id).run();
  return json({ ok: true });
});
