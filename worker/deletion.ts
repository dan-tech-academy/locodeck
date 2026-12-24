// Deleting keys (worker/routes/catalog.ts), and projects with everything in them: one project from
// its settings (worker/routes/projects.ts), or all the projects of an account that goes
// (worker/account.ts).
//
// The images of screenshots are in R2, which no D1 transaction covers. So the batch that deletes the
// rows notes where the images are (deleted_images), and they go once it is through: a deletion that
// fails leaves every image where it was, and one that storage refuses is not forgotten.

import { releaseWords, type WordsAccount } from "./plans.ts";
import type { Bindings } from "./types.ts";

export type ProjectScope = { projectId: string } | { ownerId: string };

const projectsIn = (scope: ProjectScope): [where: string, id: string] =>
  "projectId" in scope ? ["id = ?1", scope.projectId] : ["owner_id = ?1", scope.ownerId];

// Notes where the images of these screenshots are stored, as worker/routes/screenshots.ts names them.
const noteImages = (where: string) =>
  `INSERT INTO deleted_images (object_key) SELECT project_id || '/' || key_id || '/' || id FROM screenshots WHERE ${where}
   ON CONFLICT (object_key) DO NOTHING`;

/**
 * For one batch: the statements that delete keys, by their IDs, with their translations in every
 * language, the history of those and the screenshots. `account` is the project owner's words account
 * (wordsAccount), null when billing is off: the words come off its total in the same transaction.
 * Call deleteNotedImages after the batch.
 */
export function deleteKeys(db: D1Database, account: WordsAccount | null, keyIds: string[]): D1PreparedStatement[] {
  const keys = "(SELECT value FROM json_each(?1))";
  return [
    ...releaseWords(db, account, { keyIds }),
    ...[
      noteImages(`key_id IN ${keys}`),
      `DELETE FROM translation_history WHERE translation_id IN (SELECT id FROM translations WHERE key_id IN ${keys})`,
      `DELETE FROM translations WHERE key_id IN ${keys}`,
      `DELETE FROM screenshots WHERE key_id IN ${keys}`,
      `DELETE FROM keys WHERE id IN ${keys}`,
    ].map((sql) => db.prepare(sql).bind(JSON.stringify(keyIds))),
  ];
}

/**
 * For one batch: the statements that delete the projects and everything in them, in dependency
 * order, so nothing relies on foreign key actions. The projects' members keep their seats on the
 * owner's team; only their place in these projects goes. Call deleteNotedImages after the batch.
 */
export function deleteProjects(db: D1Database, scope: ProjectScope): D1PreparedStatement[] {
  const [where, id] = projectsIn(scope);
  const projects = `(SELECT id FROM projects WHERE ${where})`;
  return [
    noteImages(`project_id IN ${projects}`),
    `DELETE FROM translation_history WHERE translation_id IN
       (SELECT t.id FROM translations t JOIN keys k ON k.id = t.key_id WHERE k.project_id IN ${projects})`,
    `DELETE FROM translations WHERE key_id IN (SELECT id FROM keys WHERE project_id IN ${projects})`,
    `DELETE FROM screenshots WHERE project_id IN ${projects}`,
    `DELETE FROM keys WHERE project_id IN ${projects}`,
    `DELETE FROM glossary_translations WHERE term_id IN (SELECT id FROM glossary_terms WHERE project_id IN ${projects})`,
    `DELETE FROM glossary_terms WHERE project_id IN ${projects}`,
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
// Calls made at once, so that a request or the hourly job keeps to the D1 calls one may make on the
// Workers Free plan (see D1_LIST_CHUNK in worker/util.ts). What is left goes the next time.
const R2_DELETE_CALLS = 10;

/**
 * Deletes the noted images from storage and forgets them: in the background of a request that noted
 * some, and hourly (the scheduled handler in index.ts) for what was left. Nothing shows these images
 * any more, so a failure is only logged.
 */
export async function deleteNotedImages(env: Bindings): Promise<void> {
  if (!env.SCREENSHOTS) return;
  try {
    for (let call = 0; call < R2_DELETE_CALLS; call++) {
      const noted = await env.DB.prepare("SELECT object_key FROM deleted_images LIMIT ?").bind(R2_DELETE_KEYS).all<{ object_key: string }>();
      const images = (noted.results ?? []).map((row) => row.object_key);
      if (images.length === 0) return;
      await env.SCREENSHOTS.delete(images);
      await env.DB.prepare("DELETE FROM deleted_images WHERE object_key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(images)).run();
      if (images.length < R2_DELETE_KEYS) return;
    }
  } catch (e) {
    console.error(
      JSON.stringify({
        level: "error",
        message: "images of deleted screenshots are still in storage; the hourly job tries again",
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}
