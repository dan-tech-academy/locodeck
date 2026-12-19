import type { Actor } from "./auth.ts";
import { err, uuid, nowIso, D1_BATCH_CHUNK, D1_LIST_CHUNK } from "./util.ts";

export type Project = { id: string; slug: string; name: string; owner_id: string; auto_mt: number };
export type Language = { id: string; project_id: string; tag: string; name: string; is_base: number };
export type KeyRow = { id: string; project_id: string; namespace: string; key: string; description: string };

export async function getProjectForActor(db: D1Database, actor: Actor, slug: string): Promise<Project> {
  const project = await db
    .prepare("SELECT id, slug, name, owner_id, auto_mt FROM projects WHERE slug = ?")
    .bind(slug)
    .first<Project>();
  if (!project) throw err(404, "not_found", "Project not found");
  if (actor.type === "user") {
    if (project.owner_id !== actor.userId) throw err(404, "not_found", "Project not found");
  } else if (actor.projectId !== project.id) {
    throw err(403, "forbidden", "API key does not belong to this project");
  }
  return project;
}

export async function getLanguage(db: D1Database, projectId: string, tag: string): Promise<Language> {
  const lang = await db
    .prepare("SELECT id, project_id, tag, name, is_base FROM languages WHERE project_id = ? AND tag = ?")
    .bind(projectId, tag)
    .first<Language>();
  if (!lang) throw err(404, "not_found", `Language '${tag}' not found`);
  return lang;
}

export async function getBaseLanguage(db: D1Database, projectId: string): Promise<Language> {
  const lang = await db
    .prepare("SELECT id, project_id, tag, name, is_base FROM languages WHERE project_id = ? AND is_base = 1")
    .bind(projectId)
    .first<Language>();
  if (!lang) throw err(409, "conflict", "Project has no base language");
  return lang;
}

export async function getKey(
  db: D1Database,
  projectId: string,
  namespace: string,
  key: string,
): Promise<KeyRow | null> {
  return db
    .prepare(
      "SELECT id, project_id, namespace, key, description FROM keys WHERE project_id = ? AND namespace = ? AND key = ?",
    )
    .bind(projectId, namespace, key)
    .first<KeyRow>();
}

async function batchRun(db: D1Database, stmts: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < stmts.length; i += D1_BATCH_CHUNK) {
    await db.batch(stmts.slice(i, i + D1_BATCH_CHUNK));
  }
}

export type TranslationWrite = { keyId: string; languageId: string; text: string; state?: string; mt: number };
export type WriteOutcome = "inserted" | "updated" | "unchanged";

/**
 * Idempotent bulk upsert of translations in any number of languages. Returns what happened to
 * each item, in order. Records history for inserts and updates. Items name each key and language
 * once; the reads take one query per 500 keys and the writes go out in batches.
 */
export async function upsertTranslations(db: D1Database, items: TranslationWrite[], by: HistoryActor): Promise<WriteOutcome[]> {
  const pair = (keyId: string, languageId: string) => `${keyId}\n${languageId}`;
  const languageIds = JSON.stringify([...new Set(items.map((it) => it.languageId))]);
  const keyIds = [...new Set(items.map((it) => it.keyId))];
  const existingByPair = new Map<string, { id: string; text: string; state: string }>();
  for (let i = 0; i < keyIds.length; i += D1_LIST_CHUNK) {
    const chunk = keyIds.slice(i, i + D1_LIST_CHUNK);
    const rows = await db
      .prepare(
        `SELECT id, key_id, language_id, text, state FROM translations
         WHERE key_id IN (SELECT value FROM json_each(?)) AND language_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(JSON.stringify(chunk), languageIds)
      .all<{ id: string; key_id: string; language_id: string; text: string; state: string }>();
    for (const r of rows.results ?? []) existingByPair.set(pair(r.key_id, r.language_id), r);
  }

  const now = nowIso();
  const stmts: D1PreparedStatement[] = [];
  const outcomes: WriteOutcome[] = [];
  for (const it of items) {
    const existing = existingByPair.get(pair(it.keyId, it.languageId));
    if (!existing) {
      const id = uuid();
      // empty text can never be reviewed/translated: it is untranslated by definition
      const state = it.text === "" ? "untranslated" : (it.state ?? "translated");
      stmts.push(
        db
          .prepare(
            "INSERT INTO translations (id, key_id, language_id, text, state, mt, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(id, it.keyId, it.languageId, it.text, state, it.mt, now),
        db
          .prepare(
            "INSERT INTO translation_history (id, translation_id, old_text, new_text, actor_type, actor_id, actor_name) VALUES (?, ?, NULL, ?, ?, ?, ?)",
          )
          .bind(uuid(), id, it.text, by.actorType, by.actorId, by.actorName),
      );
      outcomes.push("inserted");
      continue;
    }
    // When the caller does not specify a state: preserve the existing one if the
    // text is unchanged (re-imports must not wipe review approvals); when the
    // text changed it needs re-review — 'translated', or 'untranslated' if the
    // new text is empty.
    const textChanged = existing.text !== it.text;
    const state =
      it.text === ""
        ? "untranslated"
        : (it.state ?? (textChanged ? "translated" : existing.state));
    if (textChanged || existing.state !== state) {
      stmts.push(
        db
          .prepare("UPDATE translations SET text = ?, state = ?, mt = ?, updated_at = ? WHERE id = ?")
          .bind(it.text, state, it.mt, now, existing.id),
        db
          .prepare(
            "INSERT INTO translation_history (id, translation_id, old_text, new_text, actor_type, actor_id, actor_name) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(uuid(), existing.id, existing.text, it.text, by.actorType, by.actorId, by.actorName),
      );
      outcomes.push("updated");
    } else {
      outcomes.push("unchanged");
    }
  }
  await batchRun(db, stmts);
  return outcomes;
}

export function countOutcomes(outcomes: WriteOutcome[]): { inserted: number; updated: number; unchanged: number } {
  const counts = { inserted: 0, updated: 0, unchanged: 0 };
  for (const o of outcomes) counts[o]++;
  return counts;
}

/**
 * Idempotent bulk upsert of translations for one language.
 * Returns counts: inserted, updated, unchanged. Records history for inserts/updates.
 */
export async function bulkUpsertTranslations(
  db: D1Database,
  languageId: string,
  items: { keyId: string; text: string; state?: string; mt: number }[],
  by: HistoryActor,
): Promise<{ inserted: number; updated: number; unchanged: number }> {
  return countOutcomes(await upsertTranslations(db, items.map((it) => ({ ...it, languageId })), by));
}

// Who a history entry names. A connected app acts for its user, but history records the app (its
// client ID, and its name as it was then), so its edits can be told apart from the user's own.
export type HistoryActor = { actorType: string; actorId: string | null; actorName: string | null };

export const MACHINE: HistoryActor = { actorType: "machine", actorId: null, actorName: null };

export function actorLabel(actor: Actor | null): HistoryActor {
  if (!actor) return { actorType: "user", actorId: null, actorName: null };
  if (actor.type === "user") {
    if (actor.oauthClientId) {
      return { actorType: "oauth_app", actorId: actor.oauthClientId, actorName: actor.oauthClientName ?? null };
    }
    return { actorType: "user", actorId: actor.userId, actorName: null };
  }
  return { actorType: "api_key", actorId: actor.apiKeyId, actorName: null };
}
