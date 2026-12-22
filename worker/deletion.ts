// Deleting projects with everything in them: one project from its settings
// (worker/routes/projects.ts), or all the projects of an account that goes (worker/account.ts).

import type { Bindings } from "./types.ts";

export type ProjectScope = { projectId: string } | { ownerId: string };
export type StoredScreenshot = { id: string; key_id: string; project_id: string };

const projectsIn = (scope: ProjectScope): [where: string, id: string] =>
  "projectId" in scope ? ["id = ?1", scope.projectId] : ["owner_id = ?1", scope.ownerId];

// The screenshots stored for the projects, for deleteScreenshotObjects.
export function screenshotsOf(db: D1Database, scope: ProjectScope): D1PreparedStatement {
  const [where, id] = projectsIn(scope);
  return db.prepare(`SELECT id, key_id, project_id FROM screenshots WHERE project_id IN (SELECT id FROM projects WHERE ${where})`).bind(id);
}

/**
 * For one batch: the statements that delete the projects and everything in them, in dependency
 * order, so nothing relies on foreign key actions. The projects' members keep their seats on the
 * owner's team; only their place in these projects goes.
 */
export function deleteProjects(db: D1Database, scope: ProjectScope): D1PreparedStatement[] {
  const [where, id] = projectsIn(scope);
  const projects = `(SELECT id FROM projects WHERE ${where})`;
  return [
    `DELETE FROM translation_history WHERE translation_id IN
       (SELECT t.id FROM translations t JOIN keys k ON k.id = t.key_id WHERE k.project_id IN ${projects})`,
    `DELETE FROM translations WHERE key_id IN (SELECT id FROM keys WHERE project_id IN ${projects})`,
    `DELETE FROM screenshots WHERE project_id IN ${projects}`,
    `DELETE FROM keys WHERE project_id IN ${projects}`,
    `DELETE FROM languages WHERE project_id IN ${projects}`,
    `DELETE FROM api_keys WHERE project_id IN ${projects}`,
    `DELETE FROM device_logins WHERE project_id IN ${projects} OR project_slug IN (SELECT slug FROM projects WHERE ${where})`,
    `DELETE FROM webhook_deliveries WHERE webhook_id IN (SELECT id FROM webhooks WHERE project_id IN ${projects})`,
    `DELETE FROM webhooks WHERE project_id IN ${projects}`,
    `DELETE FROM project_members WHERE project_id IN ${projects}`,
    `DELETE FROM team_invite_projects WHERE project_id IN ${projects}`,
    `DELETE FROM projects WHERE ${where}`,
  ].map((sql) => db.prepare(sql).bind(id));
}

// R2 deletes at most this many objects a call.
const R2_DELETE_KEYS = 1000;

// Removes the images of screenshots from storage.
export async function deleteScreenshotObjects(env: Bindings, shots: StoredScreenshot[]): Promise<void> {
  if (!env.SCREENSHOTS) return;
  for (let i = 0; i < shots.length; i += R2_DELETE_KEYS) {
    await env.SCREENSHOTS.delete(shots.slice(i, i + R2_DELETE_KEYS).map((s) => `${s.project_id}/${s.key_id}/${s.id}`));
  }
}
