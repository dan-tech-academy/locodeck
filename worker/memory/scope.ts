// Which texts of a translation memory a request may see. The memory is the owner's, and the people on their team
// often work in some of the projects only: what is in the others must not reach them, neither as a match nor as
// a text that fills an empty translation.
import type { Actor } from "../auth.ts";
import type { Project } from "../core.ts";
import { sql } from "../sql.ts";
import type { MemoryScope } from "./find.ts";

/**
 * The memory as the caller of a request sees it, to translate in `project`, which they have opened
 * (getProjectForActor): the projects of its owner that they can open too and that share their texts, and this one
 * itself, whether it shares its own or not. A project API key belongs to its project, so it sees no other. The
 * entries of files are the owner's, and everyone who gets here sees them (worker/memory/find.ts).
 */
export async function memoryScope(db: D1Database, actor: Actor, project: Project, base: { tag: string }): Promise<MemoryScope> {
  const scope = { ownerId: project.owner_id, baseLanguage: base.tag };
  if (actor.type !== "user") return { ...scope, projectIds: [project.id] };
  // Somebody whose seat is on hold did not open `project` either: a seat is for all projects of an owner.
  const mayOpen =
    actor.userId === project.owner_id
      ? sql`true`
      : sql`EXISTS (SELECT 1 FROM project_members pm JOIN team_members tm ON tm.owner_id = p.owner_id AND tm.user_id = pm.user_id
          WHERE pm.project_id = p.id AND pm.user_id = ${actor.userId})`;
  const { results } = await sql`SELECT p.id FROM projects p
    WHERE p.owner_id = ${project.owner_id} AND (p.id = ${project.id} OR (p.shares_memory = 1 AND ${mayOpen}))`.on(db).all<{ id: string }>();
  return { ...scope, projectIds: results.map((row) => row.id) };
}
