// Comments on strings: threads of a first comment and its answers, on a string in one language or on the
// string as a whole. Here is how they are stored, counted in the lists of strings and deleted; the routes
// are in worker/routes/comments.ts, the names in them in worker/mentions.ts, and who is told in
// worker/notifications.ts.
//
// The comments of a string stay in their table while it is in the trash (worker/deletion.ts). All that
// reads them joins the string, so they are out of sight until it is back.

import { isInsider, requireInsider, type Actor } from "./auth.ts";
import type { HistoryActor } from "./core.ts";
import { OPEN_THREAD, parseComments } from "./filters.ts";
import { inList, raw, sql, type Sql } from "./sql.ts";

export const COMMENT_MAX_LENGTH = 5000;
export const MAX_ANSWERS = 100;

export type CommentRow = {
  id: string;
  project_id: string;
  key_id: string;
  language_id: string | null;
  thread_id: string | null;
  text: string;
  mentions: string;
  actor_type: string;
  actor_id: string | null;
  actor_name: string | null;
  user_id: string | null;
  created_at: string;
  edited_at: string | null;
  resolved_at: string | null;
  resolved_type: string | null;
  resolved_id: string | null;
  resolved_name: string | null;
};
// a comment with the name of its string and the tag of its language
export type PlacedRow = CommentRow & { namespace: string; key: string; language: string | null };

// Comments `c` with their strings `k` and languages `l`, for the end of a FROM and a WHERE that has THERE in
// it. One on a string in the trash is not there, nor one in a language that is gone.
export const COMMENTS = sql`comments c JOIN keys k ON k.id = c.key_id LEFT JOIN languages l ON l.id = c.language_id`;
export const THERE = sql`(c.language_id IS NULL OR l.id IS NOT NULL)`;

// ---------- in the lists of strings ----------
//
// Threads about the base language count with those about the string as a whole wherever that language was not
// asked for: whoever translates would not learn otherwise that somebody asked about the text they work from.

/** The filter `comments` of a request. What is asked about strings is for people of the project only. */
export function commentsFilter(actor: Actor, value: string | null): "open" | null {
  const filter = parseComments(value);
  if (filter) requireInsider(actor);
  return filter;
}

/**
 * A column of a list of `keys k`: how many open threads each string has, in the languages with these IDs and on
 * the string as a whole, or without them in every language. A key that may be public gets no such column.
 */
export function commentsColumn(actor: Actor, languageIds?: string[]): Sql {
  if (!isInsider(actor)) return sql``;
  const about = languageIds ? sql`(oc.language_id IS NULL OR oc.language_id IN ${inList(languageIds)})` : sql`true`;
  return sql`, (SELECT COUNT(*) FROM comments oc WHERE oc.project_id = k.project_id AND oc.key_id = k.id AND ${OPEN_THREAD} AND ${about}) AS comments`;
}

/** The same for a list with these languages: a JSON object with the count for each ID, and "" for the string as a whole. */
export function commentsByLanguage(actor: Actor, languages: { is_base: number }[]): Sql {
  if (!isInsider(actor)) return sql``;
  const base = raw("(SELECT id FROM languages WHERE project_id = k.project_id AND is_base = 1)");
  const about = languages.some((l) => l.is_base) ? sql`oc.language_id` : sql`NULLIF(oc.language_id, ${base})`;
  return sql`, (SELECT json_group_object(oc.about, oc.n) FROM (SELECT COALESCE(${about}, '') AS about, COUNT(*) AS n FROM comments oc
    WHERE oc.project_id = k.project_id AND oc.key_id = k.id AND ${OPEN_THREAD} GROUP BY 1) oc) AS comments`;
}

/** That column as the API shows it, with a count for "" and for the tag of each language asked for. */
export function commentCounts(column: string | undefined, languages: { id: string; tag: string }[]): { comments?: Record<string, number> } {
  if (column === undefined) return {};
  const counts: Record<string, number> = JSON.parse(column);
  return { comments: Object.fromEntries([{ id: "", tag: "" }, ...languages].map(({ id, tag }) => [tag, counts[id] ?? 0])) };
}

// ---------- writing ----------

export type NewComment = { id: string; text: string; mentions: [userId: string, at: number][]; by: HistoryActor; userId: string | null; now: string };

const COLUMNS = sql`(id, project_id, key_id, language_id, thread_id, text, mentions, actor_type, actor_id, actor_name, user_id, created_at)`;
const values = (c: NewComment) =>
  sql`${c.text}, ${JSON.stringify(c.mentions)}, ${c.by.actorType}, ${c.by.actorId}, ${c.by.actorName}, ${c.userId}, ${c.now}`;

/** Begins a thread, unless the string or the language went meanwhile. */
export const beginThread = (projectId: string, keyId: string, languageId: string | null, comment: NewComment): Sql =>
  sql`INSERT INTO comments ${COLUMNS} SELECT ${comment.id}, k.project_id, k.id, ${languageId}, NULL, ${values(comment)}
    FROM keys k WHERE k.id = ${keyId} AND k.project_id = ${projectId}
      AND (${languageId} IS NULL OR EXISTS (SELECT 1 FROM languages WHERE id = ${languageId}))`;

/** Answers in a thread that is still there and has room, and opens it again. */
export const answerThread = (threadId: string, comment: NewComment): Sql[] => [
  sql`INSERT INTO comments ${COLUMNS} SELECT ${comment.id}, t.project_id, t.key_id, t.language_id, t.id, ${values(comment)}
    FROM comments t JOIN keys k ON k.id = t.key_id
    WHERE t.id = ${threadId} AND t.thread_id IS NULL AND (SELECT COUNT(*) FROM comments a WHERE a.thread_id = t.id) < ${MAX_ANSWERS}`,
  sql`UPDATE comments SET resolved_at = NULL, resolved_type = NULL, resolved_id = NULL, resolved_name = NULL
    WHERE id = ${threadId} AND resolved_at IS NOT NULL AND EXISTS (SELECT 1 FROM comments WHERE id = ${comment.id})`,
];

/**
 * Deletes a comment. A first one takes its thread along when nobody answered; with answers only its text
 * goes, and the thread goes with the last of them.
 */
export const deleteComment = (id: string, threadId: string | null): Sql[] => {
  const alone = (first: string) => sql`id = ${first} AND NOT EXISTS (SELECT 1 FROM comments a WHERE a.thread_id = ${first})`;
  return [
    sql`DELETE FROM notifications WHERE comment_id = ${id}`,
    sql`DELETE FROM comments WHERE ${alone(id)}`,
    sql`UPDATE comments SET text = '', mentions = '[]' WHERE id = ${id}`,
    ...(threadId ? [sql`DELETE FROM comments WHERE text = '' AND ${alone(threadId)}`] : []),
  ];
};

// ---------- what goes with a string, a language or a project ----------

/** Deletes comments for good, with what people were told of them; `where` is about `comments`. */
export const forgetComments = (where: Sql): Sql[] => [
  sql`DELETE FROM notifications WHERE comment_id IN (SELECT id FROM comments WHERE ${where})`,
  sql`DELETE FROM comments WHERE ${where}`,
];

/** For the batch that deletes a language: what was said about texts in it, also of strings in the trash. */
export const forgetCommentsIn = (db: D1Database, language: { id: string; project_id: string }): D1PreparedStatement[] =>
  forgetComments(sql`project_id = ${language.project_id} AND language_id = ${language.id}`).map((statement) => statement.on(db));
