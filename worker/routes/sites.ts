// Editing on the page: the sites that use a project, and what the window needs that such a site opens. The
// site says which of its strings somebody pressed (packages/react/EDITING.md). What that person may do is
// decided here and by the routes that save, never by the site.

import { Hono } from "hono";
import { requireScope, requireSessionUser, type Actor } from "../auth.ts";
import { getProjectForActor } from "../core.ts";
import { stringsOf, type Delivery } from "../delivery/publish.ts";
import { namesField, parseStates } from "../filters.ts";
import { may, mayWrite, requirePermission } from "../permissions.ts";
import { sql } from "../sql.ts";
import type { Bindings, Variables } from "../types.ts";
import { err, json, jsonObject, nowIso, reqString } from "../util.ts";

export const siteRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();
export const editRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

export const SITES_MAX = 20;
// Strings that one press can mean, and languages that a page looks for a text in
const STRINGS_MAX = 20;
const LANGUAGES_MAX = 10;

const signedIn = (c: { get: (k: string) => unknown }): Actor => {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as Actor;
};

// As a browser names it: https, or http on the machine that the app is made on.
function originField(body: Record<string, unknown>): string {
  const text = reqString(body, "origin", 300);
  const url = URL.canParse(text) ? new URL(text) : null;
  const isLocal = url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!url || !url.hostname || (url.protocol !== "https:" && !isLocal)) {
    throw err(400, "validation", "origin must be the address of a site, such as https://example.com. Only localhost goes without https", { field: "origin" });
  }
  return url.origin;
}

siteRoutes.get("/:slug/sites", async (c) => {
  const a = requireScope(signedIn(c), "read");
  // a key that only reads may stand in a public page, where the list would name the sites that are not public
  if (a.type === "api_key") requireScope(a, "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const { results } = await sql`SELECT origin, created_at FROM project_sites WHERE project_id = ${project.id} ORDER BY origin`.on(c.env.DB).all<{ origin: string; created_at: string }>();
  return json({ data: results });
});

siteRoutes.post("/:slug/sites", async (c) => {
  const a = requireScope(signedIn(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "manage");
  const origin = originField(await jsonObject(c));
  const site = sql`project_id = ${project.id} AND origin = ${origin}`;
  const [, found] = await c.env.DB.batch<{ origin: string; created_at: string }>(
    [
      sql`INSERT INTO project_sites (project_id, origin, created_at, created_by) SELECT ${project.id}, ${origin}, ${nowIso()}, ${a.type === "user" ? a.userId : null}
        WHERE (SELECT COUNT(*) FROM project_sites WHERE project_id = ${project.id}) < ${SITES_MAX} ON CONFLICT DO NOTHING`,
      sql`SELECT origin, created_at FROM project_sites WHERE ${site}`,
    ].map((statement) => statement.on(c.env.DB)),
  );
  if (!found.results.length) throw err(409, "limit_reached", `A project has at most ${SITES_MAX} sites`, { limit: SITES_MAX });
  return json(found.results[0], 201);
});

siteRoutes.delete("/:slug/sites", async (c) => {
  const a = requireScope(signedIn(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "manage");
  const origin = originField({ origin: new URL(c.req.url).searchParams.get("origin") ?? "" });
  const { meta } = await sql`DELETE FROM project_sites WHERE project_id = ${project.id} AND origin = ${origin}`.on(c.env.DB).run();
  if (!meta.changes) throw err(404, "not_found", "This site is not on the list");
  return json({ ok: true });
});

// ---------- the window ----------

/**
 * What the window shows for a press on a site: the project behind the address that the site has its strings
 * from, and those strings as the project has them. Somebody without access to the project hears the same as
 * about an address that is none.
 */
editRoutes.post("/", async (c) => {
  const user = requireSessionUser(signedIn(c));
  const db = c.env.DB;
  const body = await jsonObject(c);
  const origin = originField(body);
  const names = namesField(body, STRINGS_MAX, "strings");
  const languages = body.languages;
  if (!Array.isArray(languages) || !languages.length || languages.length > LANGUAGES_MAX || languages.some((it) => typeof it !== "string" || it.length > 100)) {
    throw err(400, "validation", `languages must be a list of 1 to ${LANGUAGES_MAX} language tags`, { field: "languages" });
  }
  const none = () => err(404, "not_found", "There is no project behind this address that you can open");
  const key = /\/p\/([A-Za-z0-9_-]{22})\/*$/.exec(reqString(body, "address", 500))?.[1];
  if (!key) throw none();
  const delivery = await sql`SELECT d.*, p.slug FROM deliveries d JOIN projects p ON p.id = d.project_id WHERE d.key = ${key}`.on(db).first<Delivery & { slug: string }>();
  if (!delivery) throw none();
  const project = await getProjectForActor(c.env, user, delivery.slug).catch((e) => {
    throw e.status === 404 ? none() : e;
  });

  const wanted = (languages as string[]).map((tag) => tag.toLowerCase());
  const named = sql`project_id = ${project.id} AND (namespace, key) IN (SELECT value ->> 0, value ->> 1 FROM json_each(${JSON.stringify(names.map((it) => [it.namespace, it.key]))}))`;
  const [site, tongues, keys, texts] = (await db.batch(
    [
      sql`SELECT origin FROM project_sites WHERE project_id = ${project.id} AND origin = ${origin}`,
      sql`SELECT id, tag, is_base FROM languages WHERE project_id = ${project.id} ORDER BY is_base DESC, tag`,
      sql`SELECT k.id, k.namespace, k.key, k.description, k.max_length, (${stringsOf(delivery)}) AS shows FROM keys k WHERE k.id IN (SELECT id FROM keys WHERE ${named})`,
      sql`SELECT key_id, language_id, text, state FROM translations WHERE key_id IN (SELECT id FROM keys WHERE ${named})`,
    ].map((statement) => statement.on(db)),
  )) as [
    D1Result<{ origin: string }>,
    D1Result<{ id: string; tag: string; is_base: number }>,
    D1Result<{ id: string; namespace: string; key: string; description: string; max_length: number | null; shows: number }>,
    D1Result<{ key_id: string; language_id: string; text: string; state: string }>,
  ];
  const chosen = delivery.languages === null ? null : (JSON.parse(delivery.languages) as string[]);
  // the languages of the page in its order, and the base text for whoever translates
  const shown = tongues.results
    .filter((it) => it.is_base || wanted.includes(it.tag.toLowerCase()))
    .sort((x, y) => (wanted.indexOf(x.tag.toLowerCase()) + 1 || 99) - (wanted.indexOf(y.tag.toLowerCase()) + 1 || 99));
  const order = new Map(names.map((it, i) => [JSON.stringify([it.namespace, it.key]), i]));
  return json({
    project: { slug: project.slug, name: project.name },
    site: { origin, listed: site.results.length > 0 },
    may_manage: may(project.access, "manage"),
    // A saved text is on the site within a minute only when both hold
    delivery: { id: delivery.id, name: delivery.name, states: parseStates(delivery.state), automatic: !!delivery.automatic, held: delivery.live !== delivery.version },
    strings: keys.results
      .map(({ id, shows, ...string }) => ({
        ...string,
        texts: shown.map((language) => {
          const text = texts.results.find((it) => it.key_id === id && it.language_id === language.id);
          return {
            language: language.tag,
            is_base: !!language.is_base,
            text: text?.text ?? "",
            state: text?.state ?? "untranslated",
            may_write: mayWrite(project.access, language),
            may_review: mayWrite(project.access, language, "review"),
            // whether the address has this string in this language, once its state is one of the delivery's
            delivered: !!shows && (chosen === null || chosen.includes(language.id)),
          };
        }),
      }))
      .sort((x, y) => order.get(JSON.stringify([x.namespace, x.key]))! - order.get(JSON.stringify([y.namespace, y.key]))!),
  });
});
