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
import { deleteNotedImages, deleteProjects } from "../deletion.ts";
import { checksField, chosenSeverities, severitiesOf } from "../findings.ts";
import { may, readAccess, requirePermission } from "../permissions.ts";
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
import { MAX_SLUG_LENGTH, err, inBackground, json, reqString, optString, uuid, slugsFor, randomToken, sha256hex, checkLangTag } from "../util.ts";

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
  permission: string;
  languages: string | null;
};

// The projects the user owns and those of the owners whose team they work in, newest first, each with
// what the user may do in it. A member project whose seat is suspended is listed too, so a client can
// say why it does not open.
projectRoutes.get("/", async (c) => {
  const actor = requireUser(c.get("actor"));
  requireScope(actor, "read");
  // the ORDER BY of a compound SELECT names result columns, so each is given its name
  const rows = await c.env.DB
    .prepare(
      `SELECT p.id AS id, p.slug AS slug, p.name AS name, p.created_at AS created_at, 'owner' AS role, p.owner_id, u.name AS owner_name,
         NULL AS position, NULL AS plan, NULL AS seats_purchased, 'manage' AS permission, NULL AS languages
       FROM projects p JOIN users u ON u.id = p.owner_id WHERE p.owner_id = ?1
       UNION ALL
       SELECT p.id AS id, p.slug AS slug, p.name AS name, p.created_at AS created_at, 'member' AS role, p.owner_id, u.name AS owner_name,
         ${memberSeatSql("tm", "a")}, pm.permission, pm.languages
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
    ...readAccess(r),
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
  const wanted = optString(body, "slug", MAX_SLUG_LENGTH);
  if (wanted && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(wanted)) {
    throw err(
      400,
      "validation",
      "Slug must be lowercase letters, digits and hyphens, and start and end with a letter or digit",
      { field: "slug" },
    );
  }
  const baseTag = optString(body, "base_language", 20) || "en";
  checkLangTag(baseTag);

  // The insert itself takes the first slug that is free, so that requests at the same moment never want
  // the same one. It writes nothing when none is, and then there is no project to add the language to.
  const slugs = wanted ? [wanted] : slugsFor(name);
  const id = uuid();
  const [made] = await c.env.DB.batch<{ slug: string }>([
    c.env.DB
      .prepare(
        `INSERT INTO projects (id, slug, name, owner_id)
         SELECT ?1, s.value, ?2, ?3 FROM json_each(?4) s
         WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.slug = s.value) ORDER BY s.key LIMIT 1
         RETURNING slug`,
      )
      .bind(id, name, actor.userId, JSON.stringify(slugs)),
    c.env.DB
      .prepare("INSERT INTO languages (id, project_id, tag, name, is_base) SELECT ?1, id, ?3, ?3, 1 FROM projects WHERE id = ?2")
      .bind(uuid(), id, baseTag),
  ]);
  const slug = made.results[0]?.slug;
  if (!slug) throw err(409, "conflict", `Slug '${slugs[0]}' is already taken`, { slug: slugs[0] });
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
    .prepare("SELECT tag, name, is_base, checks, note FROM languages WHERE project_id = ? ORDER BY is_base DESC, tag ASC")
    .bind(project.id)
    .all<{ tag: string; name: string; is_base: number; checks: string; note: string }>();
  const counts = await c.env.DB
    .prepare("SELECT (SELECT COUNT(*) FROM keys WHERE project_id = ?1) AS n, (SELECT name FROM users WHERE id = ?2) AS owner_name")
    .bind(project.id, project.owner_id)
    .first<{ n: number; owner_name: string | null }>();
  return json({
    id: project.id,
    slug: project.slug,
    name: project.name,
    auto_mt: !!project.auto_mt,
    about: project.about,
    memory_fill: project.memory_fill === 1,
    shares_memory: project.shares_memory === 1,
    // every check with its severity here; a language names those that it has another one for
    checks: severitiesOf(project),
    languages: (langs.results ?? []).map((l) => ({ ...l, is_base: l.is_base === 1, checks: chosenSeverities(l) })),
    key_count: counts?.n ?? 0,
    // what the credential of this request may do here, and the person behind it, so a client can tell
    // whether a key it holds is enough for a job before it starts (the CLI replaces a saved key that
    // cannot write)
    access: { scopes: grantedScopes(actor), ...project.access },
    // owner or member for a user, null for a project API key
    role: project.role,
    owner: { name: counts?.owner_name ?? "" },
  });
});

export const ABOUT_MAX_LENGTH = 500;

projectRoutes.patch("/:slug", async (c) => {
  const actor = requireUser(c.get("actor"));
  requireScope(actor, "write");
  const project = await getProjectForActor(c.env, actor, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const name = optString(body, "name", 200);
  const autoMt = body["auto_mt"];
  // what the app is, which AI translation reads; an empty text takes it away
  const about = body["about"] === undefined ? undefined : optString(body, "about", ABOUT_MAX_LENGTH).trim();
  // whether empty translations are filled from the memory, and whether the owner's other projects get the texts
  // of this one from it
  const memoryFill = body["memory_fill"];
  const sharesMemory = body["shares_memory"];
  const checks = checksField(body);
  if (!name && [autoMt, about, memoryFill, sharesMemory, checks].every((it) => it === undefined)) {
    throw err(400, "validation", "Nothing to update (supported: name, auto_mt, about, memory_fill, shares_memory, checks)");
  }
  if (autoMt !== undefined && typeof autoMt !== "boolean") throw err(400, "validation", "auto_mt must be a boolean");
  if (memoryFill !== undefined && typeof memoryFill !== "boolean") throw err(400, "validation", "memory_fill must be a boolean", { field: "memory_fill" });
  if (sharesMemory !== undefined && typeof sharesMemory !== "boolean") throw err(400, "validation", "shares_memory must be a boolean", { field: "shares_memory" });
  // whoever manages the project may change its settings; the name is the owner's
  if (name) requireOwner(project, "rename it");
  requirePermission(project, "manage");
  // automatic machine translation spends Workers AI on every later base-language edit, which is
  // what the translate scope gates
  if (autoMt === true) requireScope(actor, "translate");
  if (name) await c.env.DB.prepare("UPDATE projects SET name = ? WHERE id = ?").bind(name, project.id).run();
  if (autoMt !== undefined) {
    await c.env.DB.prepare("UPDATE projects SET auto_mt = ? WHERE id = ?").bind(autoMt ? 1 : 0, project.id).run();
  }
  if (about !== undefined) await c.env.DB.prepare("UPDATE projects SET about = ? WHERE id = ?").bind(about, project.id).run();
  if (memoryFill !== undefined) await c.env.DB.prepare("UPDATE projects SET memory_fill = ? WHERE id = ?").bind(memoryFill ? 1 : 0, project.id).run();
  if (sharesMemory !== undefined) await c.env.DB.prepare("UPDATE projects SET shares_memory = ? WHERE id = ?").bind(sharesMemory ? 1 : 0, project.id).run();
  if (checks !== undefined) await c.env.DB.prepare("UPDATE projects SET checks = json_patch(checks, ?) WHERE id = ?").bind(checks, project.id).run();
  return json({ ok: true });
});

projectRoutes.delete("/:slug", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const project = await getProjectForActor(c.env, actor, c.req.param("slug"));
  requireOwner(project, "delete it");
  const scope = { projectId: project.id };
  await c.env.DB.batch([
    // the words of the project's translations come off the owner's total in the same transaction
    ...releaseWords(c.env.DB, wordsAccount(c.env, project, new URL(c.req.url).origin), scope),
    ...deleteProjects(c.env.DB, scope),
  ]);
  inBackground(c, deleteNotedImages(c.env));
  return json({ ok: true });
});

// ---------- project API keys ----------

// Making a key takes the right to edit. Whoever manages the project sees and deletes every key in it, and
// everyone else only their own.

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
       WHERE k.project_id = ?1 AND (?2 IS NULL OR k.created_by = ?2) ORDER BY k.created_at DESC`,
    )
    .bind(project.id, may(project.access, "manage") ? null : actor.userId)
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
  requirePermission(project, "edit");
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
  // project (creatorAccess in worker/core.ts), and does at most what they may do there.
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
  // whoever made a key can take it away, also when they could not make one any more
  const id = c.req.param("id");
  const res = await c.env.DB
    .prepare("DELETE FROM api_keys WHERE id = ?1 AND project_id = ?2 AND (?3 IS NULL OR created_by = ?3)")
    .bind(id, project.id, may(project.access, "manage") ? null : actor.userId)
    .run();
  if (!res.meta.changes) {
    // the key may be somebody else's, which takes the right to manage
    const found = await c.env.DB.prepare("SELECT 1 AS found FROM api_keys WHERE id = ? AND project_id = ?").bind(id, project.id).first();
    if (found) requirePermission(project, "manage");
    throw err(404, "not_found", "API key not found");
  }
  return json({ ok: true });
});

export { actorLabel };
