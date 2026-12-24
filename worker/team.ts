// Teams: a project owner invites people into the projects they own (migrations/0010_team_seats.sql).
//
// An invite goes to an email address; no email is sent. A person signed in with that address sees it
// (GET /v1/invites) and can decline it. Accepting also needs the secret in the link the owner copies
// and sends (<origin>/#/invites/<id>?t=<secret>), since sign-up does not prove that an account owns
// its address: whoever registered the address first sees the invite, but cannot join without the
// link. Only the owner's views of an invite carry the link. Accepting puts the person on the owner's team and into every project of the invite that the owner
// still owns. Each person on a team holds one seat of the owner's plan however many of the owner's
// projects they work in, and so does each pending invite; while billing is on, an invite needs a
// free seat (402 plan_limit, limit seats) and seats beyond the plan's suspend the people who joined
// last (worker/plans.ts). With billing off, teams are unlimited.
//
// In each project a person has one of five rights, for some of them held to languages
// (worker/permissions.ts). The owner gives them, with the invite or later, and changes them at any time.
// Renaming or deleting a project, managing its members and billing stay the owner's (worker/core.ts,
// requireOwner). What members write counts against the owner's plan. Managing a team needs a signed-in
// session or a personal token, not a connected app.
//
// Mounted at /v1/team (the caller's own team), /v1/invites (invites to the caller) and /v1/projects
// (the members of one project).

import { Hono } from "hono";
import type { Context } from "hono";
import { requireScope, requireSessionUser, requireUser } from "./auth.ts";
import { getProjectForActor, requireOwner } from "./core.ts";
import { FULL_ACCESS, PERMISSIONS, isPermission, readAccess, storedLanguages, takesLanguages } from "./permissions.ts";
import type { Access } from "./permissions.ts";
import {
  billingEnabled,
  countSeatsUsed,
  getAccountPlan,
  isSuspended,
  ownerSeatAllowance,
  seatPositionSql,
  seatsAllowed,
  seatsExceeded,
  seatsUsedSql,
} from "./plans.ts";
import type { PlanId } from "./plans.ts";
import type { Bindings, Variables } from "./types.ts";
import { EMAIL_RE, err, json, jsonObject, nowIso, randomSecret, sameSecret, uuid } from "./util.ts";

type Env = { Bindings: Bindings; Variables: Variables };
type Ctx = Context<Env>;

export const teamRoutes = new Hono<Env>();
export const inviteRoutes = new Hono<Env>();
export const projectMemberRoutes = new Hono<Env>();

type ProjectRef = { slug: string; name: string };
// a project with what a person may do in it, or what an invite lets them do
type ProjectAccess = ProjectRef & Access;
// A project a request puts a person into. Without `access` the request leaves what they may do there to
// what they have, or to FULL_ACCESS where they have nothing yet: what a member could do before there were
// rights, and what a client that names none expects.
type Grant = ProjectRef & { id: string; access?: Access };

// The rows of one statement of a batch; its SELECT gives them this shape.
const rowsOf = <T>(result: D1Result | undefined): T[] => (result?.results ?? []) as T[];

const originOf = (c: Ctx) => new URL(c.req.url).origin;
// The link the owner sends: the dashboard's invite page with the invite's secret, which accepting needs.
const inviteUrl = (origin: string, id: string, token: string) => `${origin}/#/invites/${id}?t=${token}`;

async function userEmail(db: D1Database, userId: string): Promise<string> {
  const user = await db.prepare("SELECT email FROM users WHERE id = ?").bind(userId).first<{ email: string }>();
  if (!user) throw err(401, "unauthorized", "Missing or invalid credentials");
  return user.email.toLowerCase();
}

function inviteEmail(value: unknown): string {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw err(400, "validation", "email must be the email address of the person to invite", { field: "email" });
  }
  return email;
}

const SLUG_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
// more than any owner is expected to share at once; keeps the statement's JSON parameter small
const MAX_PROJECTS = 500;

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * The right in a request, `{ permission, languages }`. The right has to be there: a request that misspells
 * it must not pass for one that names none and gives everything. Without `languages` it holds for every
 * language. Whether the languages are the project's is for inProjectLanguages to say.
 */
function requestedAccess(value: Record<string, unknown>): Access {
  const { permission, languages } = value;
  if (!isPermission(permission)) {
    throw err(400, "validation", `permission must be one of: ${PERMISSIONS.join(", ")}`, { field: "permission" });
  }
  if (languages === undefined || languages === null) return { permission, languages: null };
  if (!Array.isArray(languages) || !languages.every((tag): tag is string => typeof tag === "string" && tag.length <= 20)) {
    throw err(400, "validation", "languages must be a list of language tags, or null for every language", { field: "languages" });
  }
  if (!takesLanguages(permission)) {
    throw err(400, "validation", `The right to ${permission} holds for every language: leave languages out`, { field: "languages" });
  }
  if (languages.length === 0) {
    throw err(400, "validation", "languages must name at least one language, or be null for every language", { field: "languages" });
  }
  return { permission, languages };
}

// The same grants with their languages as the projects spell them, each once. One that is no language of
// its project is refused.
async function inProjectLanguages(db: D1Database, grants: Grant[]): Promise<Grant[]> {
  const held = grants.filter((g) => g.access?.languages);
  if (!held.length) return grants;
  const { results } = await db
    .prepare("SELECT project_id, tag FROM languages WHERE project_id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(held.map((g) => g.id)))
    .all<{ project_id: string; tag: string }>();
  const spelled = new Map(results.map((l) => [`${l.project_id} ${l.tag.toLowerCase()}`, l.tag]));
  return grants.map((grant) => {
    if (!grant.access?.languages) return grant;
    const languages = grant.access.languages.map((sent) => {
      const tag = spelled.get(`${grant.id} ${sent.toLowerCase()}`);
      if (tag) return tag;
      throw err(400, "validation", `'${sent}' is not a language of '${grant.slug}'`, { field: "languages", slug: grant.slug, language: sent });
    });
    return { ...grant, access: { ...grant.access, languages: [...new Set(languages)] } };
  });
}

/**
 * The caller's projects a body's `projects` names: a list with at least one unless `allowEmpty`, each its
 * slug or `{ slug, permission, languages }`. A slug of a project the caller does not own is refused like
 * one that does not exist.
 */
async function ownedProjects(db: D1Database, ownerId: string, value: unknown, allowEmpty: boolean): Promise<Grant[]> {
  const shape = `a list of projects you own, each its slug or { slug, permission, languages }${allowEmpty ? "" : ", at least one"}`;
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0) || value.length > MAX_PROJECTS) {
    throw err(400, "validation", `projects must be ${shape}`, { field: "projects" });
  }
  const wanted = new Map<string, Access | undefined>();
  for (const item of value as unknown[]) {
    const slug = isObject(item) ? item.slug : item;
    if (typeof slug !== "string" || slug.length > 64 || !SLUG_RE.test(slug)) {
      throw err(400, "validation", `projects must be ${shape}`, { field: "projects" });
    }
    const access = isObject(item) ? requestedAccess(item) : undefined;
    if (wanted.has(slug) && (access || wanted.get(slug))) {
      throw err(400, "validation", `projects names '${slug}' twice: say once what the person can do there`, { field: "projects", slug });
    }
    wanted.set(slug, access);
  }
  const slugs = [...wanted.keys()];
  if (slugs.length === 0) return [];
  const { results } = await db
    .prepare("SELECT id, slug, name FROM projects WHERE owner_id = ?1 AND slug IN (SELECT value FROM json_each(?2)) ORDER BY slug")
    .bind(ownerId, JSON.stringify(slugs))
    .all<ProjectRef & { id: string }>();
  const found = results ?? [];
  const owned = new Set(found.map((p) => p.slug));
  const missing = slugs.find((slug) => !owned.has(slug));
  if (missing) throw err(400, "validation", `'${missing}' is not a project you own`, { field: "projects", slug: missing });
  return inProjectLanguages(db, found.map((p) => ({ ...p, access: wanted.get(p.slug) })));
}

// Grants as rows for json_each: the project's ID, the right and the languages. The statements that store
// them come in two kinds, since a grant that names a right replaces the one that is there, and a grant
// that names none leaves it.
const GRANTED = "json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]') FROM json_each(?3) j";
function storeGrants(grants: Grant[], statement: (onConflict: string, rows: string) => D1PreparedStatement): D1PreparedStatement[] {
  const kinds: [Grant[], string][] = [
    [grants.filter((g) => g.access), "DO UPDATE SET permission = excluded.permission, languages = excluded.languages"],
    [grants.filter((g) => !g.access), "DO NOTHING"],
  ];
  return kinds
    .filter(([some]) => some.length)
    .map(([some, onConflict]) => {
      const rows = some.map(({ id, access = FULL_ACCESS }) => [id, access.permission, storedLanguages(access.languages)]);
      return statement(onConflict, JSON.stringify(rows));
    });
}

// Puts a person who is on the owner's team into these projects of the owner.
const addToProjects = (db: D1Database, ownerId: string, userId: string, grants: Grant[]): D1PreparedStatement[] =>
  storeGrants(grants, (onConflict, rows) =>
    db
      .prepare(
        `INSERT INTO project_members (user_id, added_at, project_id, permission, languages) SELECT ?1, ?4, ${GRANTED}
         WHERE EXISTS (SELECT 1 FROM team_members WHERE owner_id = ?2 AND user_id = ?1)
         ON CONFLICT (project_id, user_id) ${onConflict}`,
      )
      .bind(userId, ownerId, rows, nowIso()),
  );

// Puts these projects into an invite, for as long as it is there and the owner's.
const addToInvite = (db: D1Database, ownerId: string, inviteId: string, grants: Grant[]): D1PreparedStatement[] =>
  storeGrants(grants, (onConflict, rows) =>
    db
      .prepare(
        `INSERT INTO team_invite_projects (invite_id, project_id, permission, languages) SELECT ?1, ${GRANTED}
         WHERE EXISTS (SELECT 1 FROM team_invites WHERE id = ?1 AND owner_id = ?2)
         ON CONFLICT (invite_id, project_id) ${onConflict}`,
      )
      .bind(inviteId, ownerId, rows),
  );

// ---------- the caller's team ----------

type MemberView = { user_id: string; name: string; email: string; joined_at: string; suspended: boolean; projects: ProjectAccess[] };
type InviteView = { id: string; email: string; created_at: string; url: string; projects: ProjectAccess[] };
type TeamView = {
  seats: { allowed: number | null; used: number; enforced: boolean };
  members: MemberView[];
  invites: InviteView[];
};

// a project of a member or an invite, whose ID is `owner`, with the columns that hold the right
type ProjectRow = ProjectRef & { owner: string; permission: string; languages: string | null };

function groupProjects(rows: ProjectRow[]): Map<string, ProjectAccess[]> {
  const byOwner = new Map<string, ProjectAccess[]>();
  for (const { owner, slug, name, ...right } of rows) {
    const list = byOwner.get(owner) ?? [];
    list.push({ slug, name, ...readAccess(right) });
    byOwner.set(owner, list);
  }
  return byOwner;
}

/**
 * An owner's team: the seats, the people on it in seat order with whether each is suspended and the
 * owner's projects they work in, and the pending invites with the owner's projects they name, each
 * project with what the person may do in it. One batch of reads, and one more query while billing is on.
 */
async function readTeam(env: Bindings, ownerId: string, origin: string): Promise<TeamView> {
  const db = env.DB;
  const [members, memberProjects, invites, inviteProjects] = await db.batch([
    db
      .prepare(
        `SELECT tm.user_id, u.name, u.email, tm.joined_at FROM team_members tm JOIN users u ON u.id = tm.user_id
         WHERE tm.owner_id = ?1 ORDER BY tm.seat_order, tm.user_id`,
      )
      .bind(ownerId),
    db
      .prepare(
        `SELECT pm.user_id AS owner, p.slug, p.name, pm.permission, pm.languages
         FROM project_members pm JOIN projects p ON p.id = pm.project_id
         WHERE p.owner_id = ?1 ORDER BY p.slug`,
      )
      .bind(ownerId),
    db.prepare("SELECT id, email, token, created_at FROM team_invites WHERE owner_id = ?1 ORDER BY created_at, id").bind(ownerId),
    db
      .prepare(
        `SELECT tip.invite_id AS owner, p.slug, p.name, tip.permission, tip.languages FROM team_invites i
         JOIN team_invite_projects tip ON tip.invite_id = i.id
         JOIN projects p ON p.id = tip.project_id AND p.owner_id = i.owner_id
         WHERE i.owner_id = ?1 ORDER BY p.slug`,
      )
      .bind(ownerId),
  ]);
  const allowed = await ownerSeatAllowance(db, env, ownerId);
  const projectsOf = groupProjects(rowsOf<ProjectRow>(memberProjects));
  const invitedTo = groupProjects(rowsOf<ProjectRow>(inviteProjects));
  const people = rowsOf<{ user_id: string; name: string; email: string; joined_at: string }>(members);
  const pending = rowsOf<{ id: string; email: string; token: string; created_at: string }>(invites);
  return {
    seats: { allowed, used: people.length + pending.length, enforced: billingEnabled(env) },
    members: people.map((m, position) => ({
      user_id: m.user_id,
      name: m.name,
      email: m.email,
      joined_at: m.joined_at,
      suspended: isSuspended(position, allowed),
      projects: projectsOf.get(m.user_id) ?? [],
    })),
    invites: pending.map((i) => ({
      id: i.id,
      email: i.email,
      created_at: i.created_at,
      url: inviteUrl(origin, i.id, i.token),
      projects: invitedTo.get(i.id) ?? [],
    })),
  };
}

teamRoutes.get("/", async (c) => {
  const actor = requireUser(c.get("actor"));
  requireScope(actor, "read");
  return json(await readTeam(c.env, actor.userId, originOf(c)));
});

const UNIQUE_INVITE = /UNIQUE constraint failed: team_invites\./;

const pendingInvite = (email: string) =>
  err(409, "conflict", `${email} already has a pending invite to your team. Change its projects or cancel it.`);

/**
 * Invites a person by email into some of the caller's projects, with what they may do in each: one named
 * by its slug alone they may manage.
 *
 * The invite holds a seat until it is answered or canceled, so while billing is on it needs a free one: the insert counts the seats in
 * its own condition, so invites sent at the same time cannot pass the limit together. It also checks
 * that the account still has at least the member seats read: lowering seats (POST /v1/billing/seats)
 * stores the new count in a statement that counts the people holding seats, so an invite and a
 * decrease that race cannot both pass. Seats lowered meanwhile are read again, up to three times.
 */
teamRoutes.post("/invites", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const body = await jsonObject(c);
  const email = inviteEmail(body.email);
  const db = c.env.DB;
  const projects = await ownedProjects(db, actor.userId, body.projects, false);
  if ((await userEmail(db, actor.userId)) === email) {
    throw err(409, "conflict", "That is your own address: you already have every project you own.");
  }
  const onTeam = await db
    .prepare("SELECT 1 AS found FROM team_members tm JOIN users u ON u.id = tm.user_id WHERE tm.owner_id = ? AND u.email = ?")
    .bind(actor.userId, email)
    .first<{ found: number }>();
  if (onTeam) throw err(409, "conflict", `${email} is already on your team. Add them to more projects instead.`);
  const pending = await db.prepare("SELECT id FROM team_invites WHERE owner_id = ? AND email = ?").bind(actor.userId, email).first();
  if (pending) throw pendingInvite(email);

  const origin = originOf(c);
  const id = uuid();
  const token = randomSecret();
  const createdAt = nowIso();
  for (let attempt = 1; ; attempt++) {
    let allowed: number | null = null;
    let purchased: number | null = null;
    let plan: PlanId = "free";
    if (billingEnabled(c.env)) {
      const account = await getAccountPlan(db, c.env, actor.userId);
      plan = account.plan;
      allowed = seatsAllowed(account);
      if (allowed !== null) {
        purchased = account.seats_purchased;
        const used = await countSeatsUsed(db, actor.userId);
        if (used >= allowed) throw seatsExceeded(plan, used, allowed, origin);
      }
    }
    let results: D1Result[];
    try {
      results = await db.batch([
        db
          .prepare(
            `INSERT INTO team_invites (id, owner_id, email, token, created_at) SELECT ?1, ?2, ?3, ?6, ?4
             WHERE (?5 IS NULL OR ${seatsUsedSql("?2")} < ?5)
               AND (?7 IS NULL OR (SELECT seats_purchased FROM account_plans WHERE user_id = ?2) >= ?7)`,
          )
          .bind(id, actor.userId, email, createdAt, allowed, token, purchased),
        ...addToInvite(db, actor.userId, id, projects),
      ]);
    } catch (e) {
      if (UNIQUE_INVITE.test(e instanceof Error ? e.message : String(e))) throw pendingInvite(email);
      throw e;
    }
    if (results[0]?.meta?.changes || allowed === null) break;
    if (attempt === 3) throw seatsExceeded(plan, await countSeatsUsed(db, actor.userId), allowed, origin);
  }
  const view: InviteView = {
    id,
    email,
    created_at: createdAt,
    url: inviteUrl(origin, id, token),
    projects: projects.map(({ slug, name, access = FULL_ACCESS }) => ({ slug, name, ...access })),
  };
  return json(view, 201);
});

async function ownInvite(c: Ctx, ownerId: string): Promise<InviteView> {
  const id = c.req.param("id") ?? "";
  const invite = (await readTeam(c.env, ownerId, originOf(c))).invites.find((i) => i.id === id);
  if (!invite) throw err(404, "not_found", "Invite not found");
  return invite;
}

// Replaces the projects an invite adds its person to. One named by its slug alone keeps the right the
// invite has there.
teamRoutes.patch("/invites/:id", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const body = await jsonObject(c);
  const db = c.env.DB;
  const id = c.req.param("id");
  const found = await db.prepare("SELECT 1 AS found FROM team_invites WHERE id = ? AND owner_id = ?").bind(id, actor.userId).first();
  if (!found) throw err(404, "not_found", "Invite not found");
  const projects = await ownedProjects(db, actor.userId, body.projects, false);
  const ids = JSON.stringify(projects.map((p) => p.id));
  await db.batch([
    db
      .prepare(
        `DELETE FROM team_invite_projects WHERE invite_id = ?1 AND project_id NOT IN (SELECT value FROM json_each(?2))`,
      )
      .bind(id, ids),
    ...addToInvite(db, actor.userId, id, projects),
  ]);
  return json(await ownInvite(c, actor.userId));
});

// Cancels an invite, which frees its seat.
teamRoutes.delete("/invites/:id", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const db = c.env.DB;
  const id = c.req.param("id");
  const results = await db.batch([
    db
      .prepare("DELETE FROM team_invite_projects WHERE invite_id = ?1 AND EXISTS (SELECT 1 FROM team_invites WHERE id = ?1 AND owner_id = ?2)")
      .bind(id, actor.userId),
    db.prepare("DELETE FROM team_invites WHERE id = ?1 AND owner_id = ?2").bind(id, actor.userId),
  ]);
  if (!results[1]?.meta?.changes) throw err(404, "not_found", "Invite not found");
  return json({ ok: true });
});

async function ownMember(c: Ctx, ownerId: string, userId: string): Promise<MemberView> {
  const member = (await readTeam(c.env, ownerId, originOf(c))).members.find((m) => m.user_id === userId);
  if (!member) throw err(404, "not_found", "This person is not on your team");
  return member;
}

/**
 * Changes a person on the caller's team: `projects` replaces the caller's projects they work in, with
 * what they may do in each (one named by its slug alone keeps the right they have there, and an empty
 * list keeps their seat), and `keep: true` moves them to the front of the seat order, so they stay active
 * when the plan has fewer seats than people and someone else is suspended instead.
 */
teamRoutes.patch("/members/:userId", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const body = await jsonObject(c);
  const db = c.env.DB;
  const userId = c.req.param("userId");
  const onTeam = await db
    .prepare("SELECT 1 AS found FROM team_members WHERE owner_id = ? AND user_id = ?")
    .bind(actor.userId, userId)
    .first();
  if (!onTeam) throw err(404, "not_found", "This person is not on your team");
  if (body.projects === undefined && body.keep === undefined) {
    throw err(400, "validation", "Nothing to update (supported: projects, keep)");
  }
  if (body.keep !== undefined && body.keep !== true) {
    throw err(400, "validation", "keep must be true: it moves the person to the front of the seat order", { field: "keep" });
  }
  const statements: D1PreparedStatement[] = [];
  if (body.projects !== undefined) {
    const projects = await ownedProjects(db, actor.userId, body.projects, true);
    statements.push(
      db
        .prepare(
          `DELETE FROM project_members WHERE user_id = ?1 AND project_id IN (SELECT id FROM projects WHERE owner_id = ?2)
             AND project_id NOT IN (SELECT value FROM json_each(?3))`,
        )
        .bind(userId, actor.userId, JSON.stringify(projects.map((p) => p.id))),
      ...addToProjects(db, actor.userId, userId, projects),
    );
  }
  if (body.keep === true) {
    statements.push(
      db
        .prepare(
          `UPDATE team_members SET seat_order = (SELECT MIN(seat_order) FROM team_members WHERE owner_id = ?1) - 1
           WHERE owner_id = ?1 AND user_id = ?2`,
        )
        .bind(actor.userId, userId),
    );
  }
  await db.batch(statements);
  return json(await ownMember(c, actor.userId, userId));
});

// Takes a person off the caller's team and out of all the caller's projects, which frees their seat.
teamRoutes.delete("/members/:userId", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const db = c.env.DB;
  const userId = c.req.param("userId");
  const results = await db.batch([
    db
      .prepare("DELETE FROM project_members WHERE user_id = ?2 AND project_id IN (SELECT id FROM projects WHERE owner_id = ?1)")
      .bind(actor.userId, userId),
    db.prepare("DELETE FROM team_members WHERE owner_id = ?1 AND user_id = ?2").bind(actor.userId, userId),
  ]);
  if (!results[1]?.meta?.changes) throw err(404, "not_found", "This person is not on your team");
  return json({ ok: true });
});

// ---------- invites to the caller ----------

type ReceivedInvite = { id: string; owner: { name: string; email: string }; projects: ProjectAccess[]; created_at: string };

// The pending invites to the caller's email address, ignoring case, with what they would let the caller do.
// They carry no link: accepting needs the one the owner sent.
inviteRoutes.get("/", async (c) => {
  const actor = requireUser(c.get("actor"));
  requireScope(actor, "read");
  const db = c.env.DB;
  const email = await userEmail(db, actor.userId);
  const [invites, projects] = await db.batch([
    db
      .prepare(
        `SELECT i.id, i.created_at, u.name AS owner_name, u.email AS owner_email FROM team_invites i
         JOIN users u ON u.id = i.owner_id WHERE i.email = ?1 AND i.owner_id <> ?2 ORDER BY i.created_at, i.id`,
      )
      .bind(email, actor.userId),
    db
      .prepare(
        `SELECT tip.invite_id AS owner, p.slug, p.name, tip.permission, tip.languages FROM team_invites i
         JOIN team_invite_projects tip ON tip.invite_id = i.id
         JOIN projects p ON p.id = tip.project_id AND p.owner_id = i.owner_id
         WHERE i.email = ?1 ORDER BY p.slug`,
      )
      .bind(email),
  ]);
  const projectsOf = groupProjects(rowsOf<ProjectRow>(projects));
  const data: ReceivedInvite[] = rowsOf<{ id: string; created_at: string; owner_name: string; owner_email: string }>(invites).map(
    (i) => ({
      id: i.id,
      owner: { name: i.owner_name, email: i.owner_email },
      projects: projectsOf.get(i.id) ?? [],
      created_at: i.created_at,
    }),
  );
  return json({ data });
});

const inviteNotFound = () =>
  err(404, "not_found", "Invite not found: it was canceled or answered already, or it is for another email address");

const INVITE_LINK_NEEDED = "Open the invite link the project owner sent you to accept this invite.";

/**
 * Accepts an invite to the caller's address with the secret of its link (`token`): the caller joins
 * the owner's team, last in the seat order, and every project of the invite the owner still owns, with
 * the right the invite has there when it is accepted.
 * An invite to another address is not found (404), and without the link's secret the invite is
 * refused (403): sign-up does not prove an address, so the link the owner sent is what shows the
 * caller was invited. Accepting always works otherwise, since the invite held a seat; if the
 * owner's seats shrank since, the new member is the one suspended until seats return. One
 * transaction joins and removes the invite, so an invite is accepted once.
 */
inviteRoutes.post("/:id/accept", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const body = await jsonObject(c);
  const db = c.env.DB;
  const id = c.req.param("id");
  const email = await userEmail(db, actor.userId);
  const invite = await db
    .prepare("SELECT owner_id, token FROM team_invites WHERE id = ? AND email = ? AND owner_id <> ?")
    .bind(id, email, actor.userId)
    .first<{ owner_id: string; token: string }>();
  if (!invite) throw inviteNotFound();
  const token = typeof body.token === "string" && body.token.length <= 200 ? body.token : "";
  if (!(await sameSecret(token, invite.token))) throw err(403, "forbidden", INVITE_LINK_NEEDED);
  const projects = await db
    .prepare(
      `SELECT p.slug, p.name FROM team_invite_projects tip JOIN projects p ON p.id = tip.project_id AND p.owner_id = ?2
       WHERE tip.invite_id = ?1 ORDER BY p.slug`,
    )
    .bind(id, invite.owner_id)
    .all<ProjectRef>();
  const now = nowIso();
  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO team_members (owner_id, user_id, seat_order, joined_at)
         SELECT i.owner_id, ?2, COALESCE((SELECT MAX(seat_order) FROM team_members WHERE owner_id = i.owner_id), 0) + 1, ?3
         FROM team_invites i WHERE i.id = ?1
         ON CONFLICT (owner_id, user_id) DO NOTHING`,
      )
      .bind(id, actor.userId, now),
    db
      .prepare(
        `INSERT INTO project_members (project_id, user_id, added_at, permission, languages)
         SELECT tip.project_id, ?2, ?3, tip.permission, tip.languages FROM team_invite_projects tip
         JOIN team_invites i ON i.id = tip.invite_id
         JOIN projects p ON p.id = tip.project_id AND p.owner_id = i.owner_id
         WHERE tip.invite_id = ?1
         ON CONFLICT (project_id, user_id) DO UPDATE SET permission = excluded.permission, languages = excluded.languages`,
      )
      .bind(id, actor.userId, now),
    db.prepare("DELETE FROM team_invite_projects WHERE invite_id = ?").bind(id),
    db.prepare("DELETE FROM team_invites WHERE id = ?").bind(id),
  ]);
  if (!results[3]?.meta?.changes) throw inviteNotFound();
  return json({ projects: projects.results ?? [] });
});

// Declines an invite to the caller's address, which frees the seat it held. It needs no link: the
// invite goes away, which gives nobody access.
inviteRoutes.post("/:id/decline", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const db = c.env.DB;
  const id = c.req.param("id");
  const email = await userEmail(db, actor.userId);
  const results = await db.batch([
    db
      .prepare("DELETE FROM team_invite_projects WHERE invite_id = ?1 AND EXISTS (SELECT 1 FROM team_invites WHERE id = ?1 AND email = ?2)")
      .bind(id, email),
    db.prepare("DELETE FROM team_invites WHERE id = ?1 AND email = ?2").bind(id, email),
  ]);
  if (!results[1]?.meta?.changes) throw inviteNotFound();
  return json({ ok: true });
});

// ---------- the members of a project ----------

type ProjectMemberView = {
  user_id: string;
  name: string;
  email?: string;
  role: "owner" | "member";
  suspended: boolean;
  added_at: string;
} & Access;

/**
 * A project's people with what each may do in it: its owner first, then its members in the order they
 * were added. Members see the list too, without email addresses.
 */
async function projectMembers(env: Bindings, project: { id: string; owner_id: string }, withEmail: boolean): Promise<ProjectMemberView[]> {
  const db = env.DB;
  const [owner, members] = await db.batch([
    db
      .prepare("SELECT u.id, u.name, u.email, p.created_at FROM projects p JOIN users u ON u.id = p.owner_id WHERE p.id = ?")
      .bind(project.id),
    db
      .prepare(
        `SELECT pm.user_id, u.name, u.email, pm.added_at, pm.permission, pm.languages, ${seatPositionSql("tm")} AS position
         FROM project_members pm
         JOIN team_members tm ON tm.owner_id = ?1 AND tm.user_id = pm.user_id
         JOIN users u ON u.id = pm.user_id
         WHERE pm.project_id = ?2 ORDER BY pm.added_at, pm.user_id`,
      )
      .bind(project.owner_id, project.id),
  ]);
  const allowed = await ownerSeatAllowance(db, env, project.owner_id);
  const email = (address: string) => (withEmail ? { email: address } : {});
  const people: ProjectMemberView[] = rowsOf<{ id: string; name: string; email: string; created_at: string }>(owner).map((o) => ({
    user_id: o.id,
    name: o.name,
    ...email(o.email),
    role: "owner",
    ...FULL_ACCESS,
    suspended: false,
    added_at: o.created_at,
  }));
  type MemberRow = { user_id: string; name: string; email: string; added_at: string; position: number; permission: string; languages: string | null };
  for (const m of rowsOf<MemberRow>(members)) {
    people.push({
      user_id: m.user_id,
      name: m.name,
      ...email(m.email),
      role: "member",
      ...readAccess(m),
      suspended: isSuspended(m.position, allowed),
      added_at: m.added_at,
    });
  }
  return people;
}

projectMemberRoutes.get("/:slug/members", async (c) => {
  const actor = requireUser(c.get("actor"));
  requireScope(actor, "read");
  const project = await getProjectForActor(c.env, actor, c.req.param("slug"));
  return json({ data: await projectMembers(c.env, project, project.role === "owner") });
});

/**
 * What PUT /members/{userId} says of rights, or undefined for a body that is empty or an empty object. A body
 * that cannot be read is refused: it must not pass for an empty one, which lets a new member manage.
 */
async function memberAccess(c: Ctx): Promise<Access | undefined> {
  const text = await c.req.text();
  if (!text.trim()) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (!isObject(body)) throw err(400, "validation", "The body must be a JSON object: { permission, languages }, or empty");
  return Object.keys(body).length ? requestedAccess(body) : undefined;
}

// Puts a person already on the owner's team into this project with the right the body names, or changes
// the one they have there; it takes no new seat. Without a body someone new may manage the project, and a
// person who is in it stays as they are, so the request can be repeated.
projectMemberRoutes.put("/:slug/members/:userId", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const project = await getProjectForActor(c.env, actor, c.req.param("slug"));
  requireOwner(project, "add people to it");
  const userId = c.req.param("userId");
  const db = c.env.DB;
  const { id, slug, name } = project;
  const grants = await inProjectLanguages(db, [{ id, slug, name, access: await memberAccess(c) }]);
  await db.batch(addToProjects(db, project.owner_id, userId, grants));
  const member = (await projectMembers(c.env, project, true)).find((m) => m.role === "member" && m.user_id === userId);
  if (!member) {
    throw err(404, "not_found", "This person is not on your team: invite them from the Team page first");
  }
  return json(member);
});

/**
 * Removes a member from the project: the owner removes anyone, a member removes themselves (Leave),
 * a suspended member too. A member left with none of the owner's projects leaves the owner's team,
 * which frees their seat. The owner cannot leave their own project.
 */
projectMemberRoutes.delete("/:slug/members/:userId", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const project = await getProjectForActor(c.env, actor, c.req.param("slug"), { allowSuspended: true });
  const userId = c.req.param("userId");
  if (project.role === "owner") {
    if (userId === actor.userId) throw err(400, "validation", "The owner cannot leave or be removed from their own project");
  } else if (userId !== actor.userId) {
    throw err(403, "forbidden", "Only the project's owner can remove other members");
  }
  const db = c.env.DB;
  const found = await db
    .prepare("SELECT 1 AS found FROM project_members WHERE project_id = ? AND user_id = ?")
    .bind(project.id, userId)
    .first();
  if (!found) throw err(404, "not_found", "This person is not a member of this project");
  await db.batch([
    db.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?").bind(project.id, userId),
    db
      .prepare(
        `DELETE FROM team_members WHERE owner_id = ?1 AND user_id = ?2 AND NOT EXISTS (
           SELECT 1 FROM project_members pm JOIN projects p ON p.id = pm.project_id WHERE pm.user_id = ?2 AND p.owner_id = ?1)`,
      )
      .bind(project.owner_id, userId),
  ]);
  return json({ ok: true });
});
