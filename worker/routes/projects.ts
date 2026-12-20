import { Hono } from "hono";
import { grantedScopes, requireUser, requireSessionUser, requireScope } from "../auth.ts";
import {
  CREATOR_COLUMNS_SQL,
  actorLabel,
  creatorAccess,
  creatorJoinsSql,
  creatorView,
  getProjectForActor,
  requireOwner,
  type CreatorRow,
} from "../core.ts";
import {
  apiKeyLimit,
  apiKeysExceeded,
  billingEnabled,
  countApiKeys,
  memberSeatSql,
  memberSuspended,
  releaseWords,
  wordsAccount,
  type MemberSeat,
} from "../plans.ts";
import type { Bindings, Variables } from "../types.ts";
import { err, json, reqString, optString, uuid, slugify, randomToken, sha256hex, checkLangTag } from "../util.ts";

export const projectRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

// For member projects, the seat columns are the caller's seat on the owner's team; for owned
// projects they are NULL.
type ProjectListRow = Omit<MemberSeat, "position"> & {
  id: string;
  slug: string;
  name: string;
  created_at: string;
  role: "owner" | "member";
  owner_id: string;
  owner_name: string;
  position: number | null;
};

// The projects the user owns and those of the owners whose team they work in, newest first. A
// member project whose seat is suspended is listed too, so a client can say why it does not open.
projectRoutes.get("/", async (c) => {
  const actor = requireUser(c.get("actor"));
  requireScope(actor, "read");
  // the ORDER BY of a compound SELECT names result columns, so each is given its name
  const rows = await c.env.DB
    .prepare(
      `SELECT p.id AS id, p.slug AS slug, p.name AS name, p.created_at AS created_at, 'owner' AS role, p.owner_id, u.name AS owner_name,
         NULL AS position, NULL AS plan, NULL AS seats_purchased, NULL AS seats_limit
       FROM projects p JOIN users u ON u.id = p.owner_id WHERE p.owner_id = ?1
       UNION ALL
       SELECT p.id AS id, p.slug AS slug, p.name AS name, p.created_at AS created_at, 'member' AS role, p.owner_id, u.name AS owner_name,
         ${memberSeatSql("tm", "a")}
       FROM project_members pm
       JOIN projects p ON p.id = pm.project_id
       JOIN team_members tm ON tm.owner_id = p.owner_id AND tm.user_id = pm.user_id
       JOIN users u ON u.id = p.owner_id
       LEFT JOIN account_plans a ON a.user_id = p.owner_id
       WHERE pm.user_id = ?1 AND p.owner_id <> ?1
       ORDER BY created_at DESC, id`,
    )
    .bind(actor.userId)
    .all<ProjectListRow>();
  const enforced = billingEnabled(c.env);
  const data = (rows.results ?? []).map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    created_at: r.created_at,
    role: r.role,
    owner: { id: r.owner_id, name: r.owner_name },
    suspended: r.role === "member" && memberSuspended({ ...r, position: r.position ?? 0 }, enforced),
  }));
  return json({ data });
});

projectRoutes.post("/", async (c) => {
  const actor = requireUser(c.get("actor"));
  requireScope(actor, "write");
  const body = await c.req.json().catch(() => ({}));
  const name = reqString(body, "name", 200);
  let slug = optString(body, "slug", 64);
  if (slug) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(slug)) {
      throw err(
        400,
        "validation",
        "Slug must be lowercase letters, digits and hyphens, and start and end with a letter or digit",
        { field: "slug" },
      );
    }
  } else {
    slug = slugify(name) || "project";
  }
  const baseTag = optString(body, "base_language", 20) || "en";
  checkLangTag(baseTag);

  const taken = await c.env.DB.prepare("SELECT id FROM projects WHERE slug = ?").bind(slug).first();
  if (taken) throw err(409, "conflict", `Slug '${slug}' is already taken`, { slug });

  const id = uuid();
  const langId = uuid();
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO projects (id, slug, name, owner_id) VALUES (?, ?, ?, ?)").bind(id, slug, name, actor.userId),
    c.env.DB
      .prepare("INSERT INTO languages (id, project_id, tag, name, is_base) VALUES (?, ?, ?, ?, 1)")
      .bind(langId, id, baseTag, baseTag),
  ]);
  return json(
    { id, slug, name, base_language: baseTag, created_at: new Date().toISOString() },
    201,
  );
});

projectRoutes.get("/:slug", async (c) => {
  const actor = c.get("actor");
  if (!actor) throw err(401, "unauthorized", "Missing or invalid credentials");
  const project = await getProjectForActor(c.env, actor, c.req.param("slug"));
  const langs = await c.env.DB
    .prepare("SELECT tag, name, is_base FROM languages WHERE project_id = ? ORDER BY is_base DESC, tag ASC")
    .bind(project.id)
    .all<{ tag: string; name: string; is_base: number }>();
  const counts = await c.env.DB
    .prepare("SELECT (SELECT COUNT(*) FROM keys WHERE project_id = ?1) AS n, (SELECT name FROM users WHERE id = ?2) AS owner_name")
    .bind(project.id, project.owner_id)
    .first<{ n: number; owner_name: string | null }>();
  return json({
    id: project.id,
    slug: project.slug,
    name: project.name,
    auto_mt: !!project.auto_mt,
    languages: (langs.results ?? []).map((l) => ({ ...l, is_base: l.is_base === 1 })),
    key_count: counts?.n ?? 0,
    // what the credential of this request may do here, so a client can tell whether a key it holds
    // is enough for a job before it starts (the CLI replaces a saved key that cannot write)
    access: { scopes: grantedScopes(actor) },
    // owner or member for a user, null for a project API key
    role: project.role,
    owner: { name: counts?.owner_name ?? "" },
  });
});

projectRoutes.patch("/:slug", async (c) => {
  const actor = requireUser(c.get("actor"));
  requireScope(actor, "write");
  const project = await getProjectForActor(c.env, actor, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const name = optString(body, "name", 200);
  const autoMt = body["auto_mt"];
  if (!name && autoMt === undefined) throw err(400, "validation", "Nothing to update (supported: name, auto_mt)");
  if (autoMt !== undefined && typeof autoMt !== "boolean") throw err(400, "validation", "auto_mt must be a boolean");
  // members may turn auto_mt on or off; the name is the owner's
  if (name) requireOwner(project, "rename it");
  // automatic machine translation spends Workers AI on every later base-language edit, which is
  // what the translate scope gates
  if (autoMt === true) requireScope(actor, "translate");
  if (name) await c.env.DB.prepare("UPDATE projects SET name = ? WHERE id = ?").bind(name, project.id).run();
  if (autoMt !== undefined) {
    await c.env.DB.prepare("UPDATE projects SET auto_mt = ? WHERE id = ?").bind(autoMt ? 1 : 0, project.id).run();
  }
  return json({ ok: true });
});

projectRoutes.delete("/:slug", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const project = await getProjectForActor(c.env, actor, c.req.param("slug"));
  requireOwner(project, "delete it");
  if (c.env.SCREENSHOTS) {
    const shots = await c.env.DB
      .prepare("SELECT id, key_id FROM screenshots WHERE project_id = ?")
      .bind(project.id)
      .all<{ id: string; key_id: string }>();
    for (const s of shots.results ?? []) {
      await c.env.SCREENSHOTS.delete(`${project.id}/${s.key_id}/${s.id}`);
    }
  }
  // explicit cascades in dependency order (D1 does not enforce FK actions)
  await c.env.DB.batch([
    // the words of the project's translations come off the owner's total in the same transaction
    ...releaseWords(c.env.DB, wordsAccount(c.env, project, new URL(c.req.url).origin), { projectId: project.id }),
    c.env.DB
      .prepare(
        "DELETE FROM translation_history WHERE translation_id IN (SELECT t.id FROM translations t JOIN keys k ON k.id = t.key_id WHERE k.project_id = ?)",
      )
      .bind(project.id),
    c.env.DB
      .prepare("DELETE FROM translations WHERE key_id IN (SELECT id FROM keys WHERE project_id = ?)")
      .bind(project.id),
    c.env.DB.prepare("DELETE FROM screenshots WHERE project_id = ?").bind(project.id),
    c.env.DB.prepare("DELETE FROM keys WHERE project_id = ?").bind(project.id),
    c.env.DB.prepare("DELETE FROM languages WHERE project_id = ?").bind(project.id),
    c.env.DB.prepare("DELETE FROM api_keys WHERE project_id = ?").bind(project.id),
    c.env.DB.prepare("DELETE FROM device_logins WHERE project_id = ? OR project_slug = ?").bind(project.id, project.slug),
    c.env.DB
      .prepare("DELETE FROM webhook_deliveries WHERE webhook_id IN (SELECT id FROM webhooks WHERE project_id = ?)")
      .bind(project.id),
    c.env.DB.prepare("DELETE FROM webhooks WHERE project_id = ?").bind(project.id),
    // the project's members keep their seats on the owner's team; only their place in it goes
    c.env.DB.prepare("DELETE FROM project_members WHERE project_id = ?").bind(project.id),
    c.env.DB.prepare("DELETE FROM team_invite_projects WHERE project_id = ?").bind(project.id),
    c.env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(project.id),
  ]);
  return json({ ok: true });
});

// ---------- project API keys ----------

// Each key with who created it (null for the owner, or a key from before creators were recorded)
// and whether it is paused because that person has no access to the project now.
projectRoutes.get("/:slug/api-keys", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const project = await getProjectForActor(c.env, actor, c.req.param("slug"));
  const rows = await c.env.DB
    .prepare(
      `SELECT k.id, k.name, k.scopes, k.created_at, k.last_used_at, k.created_by, p.owner_id, u.name AS creator_name,
         ${CREATOR_COLUMNS_SQL}
       FROM api_keys k JOIN projects p ON p.id = k.project_id
       LEFT JOIN users u ON u.id = k.created_by AND k.created_by <> p.owner_id
       ${creatorJoinsSql("k", "p")}
       WHERE k.project_id = ? ORDER BY k.created_at DESC`,
    )
    .bind(project.id)
    .all<{ id: string; name: string; scopes: string; created_at: string; last_used_at: string | null; creator_name: string | null } & CreatorRow>();
  const enforced = billingEnabled(c.env);
  // scopes are stored comma-separated; responses always use an array, as on creation
  return json({
    data: (rows.results ?? []).map((k) => ({
      id: k.id,
      name: k.name,
      scopes: k.scopes.split(",").filter(Boolean),
      created_at: k.created_at,
      last_used_at: k.last_used_at,
      created_by: creatorView(k),
      paused: creatorAccess(k, enforced) !== "active",
    })),
  });
});

projectRoutes.post("/:slug/api-keys", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const project = await getProjectForActor(c.env, actor, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const name = optString(body, "name", 100) || "key";
  const scopesRaw = optString(body, "scopes", 100) || "read,write";
  const scopes = scopesRaw.split(",").map((s) => s.trim()).filter(Boolean);
  const valid = new Set(["read", "write", "translate"]);
  for (const s of scopes) {
    if (!valid.has(s)) throw err(400, "validation", `Invalid scope '${s}' (valid: read, write, translate)`);
  }
  const id = uuid();
  const token = randomToken("prj");
  const hash = await sha256hex(token);
  // With plans on, a project has at most the API keys its owner's plan allows. The insert counts
  // the keys in its own condition, so two requests that race cannot both pass the limit. Keys that
  // exist keep working after a downgrade; only adding one is refused.
  // The key records who created it: one a member creates works only while they have access to the
  // project (creatorAccess in worker/core.ts).
  const limit = await apiKeyLimit(c.env.DB, c.env, project.owner_id);
  const res = await c.env.DB
    .prepare(
      limit
        ? `INSERT INTO api_keys (id, project_id, name, key_hash, scopes, created_by)
           SELECT ?1, ?2, ?3, ?4, ?5, ?7 WHERE (SELECT COUNT(*) FROM api_keys WHERE project_id = ?2) < ?6`
        : "INSERT INTO api_keys (id, project_id, name, key_hash, scopes, created_by) VALUES (?1, ?2, ?3, ?4, ?5, ?7)",
    )
    .bind(id, project.id, name, hash, scopes.join(","), limit ? limit.allowed : null, actor.userId)
    .run();
  if (limit && !res.meta.changes) {
    throw apiKeysExceeded(limit, await countApiKeys(c.env.DB, project.id), new URL(c.req.url).origin);
  }
  return json({ id, name, scopes, key: token }, 201);
});

projectRoutes.delete("/:slug/api-keys/:id", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const project = await getProjectForActor(c.env, actor, c.req.param("slug"));
  const res = await c.env.DB
    .prepare("DELETE FROM api_keys WHERE id = ? AND project_id = ?")
    .bind(c.req.param("id"), project.id)
    .run();
  if (!res.meta.changes) throw err(404, "not_found", "API key not found");
  return json({ ok: true });
});

export { actorLabel };
