// The tags of a project (worker/key-tags.ts): the list with how many strings have each, renaming one
// everywhere, and taking one off every string. A string's own tags are set with the string
// (worker/routes/catalog.ts), and those of many at once with an action (worker/routes/bulk.ts).

import { Hono } from "hono";
import { requireScope, type Actor } from "../auth.ts";
import { getProjectForActor } from "../core.ts";
import { renameTagInDeliveries } from "../delivery/publish.ts";
import { addTags, foldAscii, tagField } from "../key-tags.ts";
import { chargeWork, workUnits } from "../limits.ts";
import { requirePermission } from "../permissions.ts";
import { sql } from "../sql.ts";
import type { Bindings, Variables } from "../types.ts";
import { err, json, jsonObject } from "../util.ts";

export const tagRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

function actor(c: { get: (k: string) => unknown }): Actor {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as Actor;
}

const notFound = (tag: string) => err(404, "not_found", `No string has the tag '${tag}'`);

tagRoutes.get("/:slug/tags", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const { results } = await sql`SELECT tag, COUNT(*) AS keys FROM key_tags WHERE project_id = ${project.id} GROUP BY tag ORDER BY tag`
    .on(c.env.DB)
    .all<{ tag: string; keys: number }>();
  return json({ data: results });
});

tagRoutes.patch("/:slug/tags/:tag", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "edit");
  const from = c.req.param("tag");
  const to = tagField(await jsonObject(c), "tag");
  const old = sql`project_id = ${project.id} AND tag = ${from}`;
  const renaming =
    foldAscii(from) === foldAscii(to)
      ? // the same tag in another spelling
        [sql`UPDATE key_tags SET tag = ${to} WHERE ${old}`]
      : // where the other tag exists they become one, in its spelling
        [addTags(sql`SELECT key_id, ${to} AS tag FROM key_tags WHERE ${old}`), sql`DELETE FROM key_tags WHERE ${old}`];
  const results = await c.env.DB.batch<{ tag: string; keys: number }>([
    ...renaming.map((statement) => statement.on(c.env.DB)),
    sql`SELECT tag, COUNT(*) AS keys FROM key_tags WHERE project_id = ${project.id} AND tag = ${to} GROUP BY tag`.on(c.env.DB),
    ...(await renameTagInDeliveries(c.env.DB, project.id, from, to)),
  ]);
  const { changes } = results[renaming.length - 1].meta;
  if (!changes) throw notFound(from);
  await chargeWork(c, workUnits.imported(changes));
  return json(results[renaming.length].results[0]);
});

tagRoutes.delete("/:slug/tags/:tag", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "edit");
  const tag = c.req.param("tag");
  const { meta } = await sql`DELETE FROM key_tags WHERE project_id = ${project.id} AND tag = ${tag}`.on(c.env.DB).run();
  if (!meta.changes) throw notFound(tag);
  await chargeWork(c, workUnits.imported(meta.changes));
  return json({ ok: true, keys: meta.changes });
});
