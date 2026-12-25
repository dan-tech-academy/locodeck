// Comments on the strings of a project (worker/comments.ts). Whoever can open the project reads them,
// writes, answers, and changes or deletes their own. Closing a thread and opening it again is for the one
// who began it and for whoever may write the texts it is about, and deleting what somebody else wrote for
// whoever manages the project.

import { Hono } from "hono";
import { requireInsider, requireScope, type Actor } from "../auth.ts";
import {
  COMMENTS,
  COMMENT_MAX_LENGTH,
  MAX_ANSWERS,
  THERE,
  answerThread,
  beginThread,
  deleteComment,
  type CommentRow,
  type NewComment,
  type PlacedRow,
} from "../comments.ts";
import { actorLabel, getKey, getLanguage, getProjectForActor, type Project } from "../core.ts";
import { chargeComment } from "../limits.ts";
import { byView, mentionsOf, peopleOf, readMentions, written, type People, type Reader } from "../mentions.ts";
import { emailSoon } from "../notification-emails.ts";
import { tellAbout } from "../notifications.ts";
import { didIt } from "../operations.ts";
import { requireLanguage, requirePermission } from "../permissions.ts";
import { allOf, inList, sql, type Sql } from "../sql.ts";
import type { Bindings, Variables } from "../types.ts";
import { MAX_KEY_LENGTH, decodeKeyCursor, encodeKeyCursor, err, json, jsonObject, limitParam, nowIso, optString, reqString, uuid } from "../util.ts";
import { fireWebhooks } from "../webhooks.ts";

export const commentRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

function actor(c: { get: (k: string) => unknown }): Actor {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as Actor;
}

// Writing answers with the whole thread, so it takes reading as well.
const requireReadAndWrite = (a: Actor): Actor => requireScope(requireScope(a, "read"), "write");

const readerOf = async (db: D1Database, project: Project, a: Actor): Promise<Reader> => ({
  actor: a,
  people: a.type === "user" ? (await peopleOf(db, [project.id])).get(project.id)! : null,
});

// ---------- threads as they are shown ----------

const commentView = (row: CommentRow, reader: Reader) => ({
  id: row.id,
  by: byView(row.actor_type, row.actor_id, row.actor_name, reader),
  // whether the caller wrote it, and so may change it
  yours: didIt(row, reader.actor),
  ...written(row, reader),
  created_at: row.created_at,
  edited_at: row.edited_at,
});

const threadView = (first: PlacedRow, answers: CommentRow[], reader: Reader) => ({
  id: first.id,
  namespace: first.namespace,
  key: first.key,
  language: first.language,
  resolved_at: first.resolved_at,
  resolved_by: first.resolved_type === null ? null : byView(first.resolved_type, first.resolved_id, first.resolved_name, reader),
  comments: [first, ...answers].map((row) => commentView(row, reader)),
});

const THREADS = 50;
const MAX_THREADS = 100;
// Comments a page holds, each up to COMMENT_MAX_LENGTH: a page ends before a thread that would not fit any
// more, as long threads on every string would be too much for one answer.
const COMMENTS_A_PAGE = 500;

type Place = [createdAt: string, id: string];

// Threads that fit the conditions on `comments c`, `keys k` and `languages l`, newest first. The first
// condition holds them to the project, by its own ID or that of something in it.
async function readThreads(db: D1Database, reader: Reader, conditions: Sql[], limit: number, cursor: Place | null = null) {
  const where = allOf([
    sql`c.thread_id IS NULL AND ${THERE}`,
    ...(cursor ? [sql`(c.created_at, c.id) < (${cursor[0]}, ${cursor[1]})`] : []),
    ...conditions,
  ]);
  const { results } = await sql`SELECT c.*, k.namespace, k.key, l.tag AS language, (SELECT COUNT(*) FROM comments a WHERE a.thread_id = c.id) AS answers
    FROM ${COMMENTS} WHERE ${where} ORDER BY c.created_at DESC, c.id DESC LIMIT ${limit + 1}`
    .on(db)
    .all<PlacedRow & { answers: number }>();
  const page: PlacedRow[] = [];
  let room = COMMENTS_A_PAGE;
  for (const row of results.slice(0, limit)) {
    room -= 1 + row.answers;
    if (page.length && room < 0) break;
    page.push(row);
  }
  const answers = page.length
    ? (await sql`SELECT * FROM comments WHERE thread_id IN ${inList(page.map((row) => row.id))} ORDER BY created_at, id`.on(db).all<CommentRow>()).results
    : [];
  const byThread = Map.groupBy(answers, (row) => row.thread_id);
  const last = page[page.length - 1];
  return {
    data: page.map((row) => threadView(row, byThread.get(row.id) ?? [], reader)),
    next: results.length > page.length ? encodeKeyCursor(last.created_at, last.id) : null,
  };
}

const readThread = async (db: D1Database, project: Project, reader: Reader, id: string) =>
  (await readThreads(db, reader, [sql`c.project_id = ${project.id}`, sql`c.id = ${id}`], 1)).data[0] ?? null;

commentRoutes.get("/:slug/comments", async (c) => {
  const a = requireInsider(actor(c));
  const db = c.env.DB;
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const query = (name: string) => url.searchParams.get(name);
  const conditions: Sql[] = [];
  const key = query("key");
  const namespace = query("namespace");
  if (key) {
    const row = await getKey(db, project.id, namespace || "default", key);
    if (!row) throw err(404, "not_found", "Key not found");
    // alone, as with the project's ID beside it SQLite reads all comments of the project
    conditions.push(sql`c.key_id = ${row.id}`);
  } else {
    conditions.push(sql`c.project_id = ${project.id}`);
    if (namespace) conditions.push(sql`k.namespace = ${namespace}`);
  }
  // By any comment in it, as an answer names it. A link has this ID, and its string can have another name by now.
  const thread = query("thread");
  if (thread) conditions.push(sql`c.id = COALESCE((SELECT thread_id FROM comments WHERE id = ${thread}), ${thread})`);
  const language = query("language");
  if (language) conditions.push(sql`c.language_id = ${(await getLanguage(db, project.id, language)).id}`);
  else if (language === "") conditions.push(sql`c.language_id IS NULL`);
  const state = query("state");
  if (state && state !== "open" && state !== "resolved") throw err(400, "validation", "state must be one of: open, resolved", { field: "state" });
  if (state) conditions.push(state === "open" ? sql`c.resolved_at IS NULL` : sql`c.resolved_at IS NOT NULL`);
  const cursor = query("cursor");
  const place = cursor ? decodeKeyCursor(cursor) : null;
  const { data, next } = await readThreads(db, await readerOf(db, project, a), conditions, limitParam(url, THREADS, MAX_THREADS), place);
  return json({ data, next_cursor: next });
});

// ---------- writing ----------

type Body = Record<string, unknown>;

// The text as it is kept: lines stay lines, however they ended, and what no keyboard types goes. Letters
// with their accents are one character each, as a name is only found where it is written the same way.
function textField(body: Body): string {
  const sent = reqString(body, "text", 2 * COMMENT_MAX_LENGTH);
  const text = sent.replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/[^\P{Cc}\n\t]|\p{Cs}/gu, "").normalize("NFC").trim();
  if (!text) throw err(400, "validation", "A comment needs a text", { field: "text" });
  if (text.length > COMMENT_MAX_LENGTH) throw err(400, "validation", `Field too long: text (max ${COMMENT_MAX_LENGTH})`, { field: "text" });
  return text;
}

// The ids of the people meant, for a name that two of them have.
function meantField(body: Body): string[] | null {
  const ids = body.mentions;
  if (ids == null) return null;
  if (!Array.isArray(ids) || ids.length > 100 || !ids.every((id) => typeof id === "string" && id.length <= 100)) {
    throw err(400, "validation", "mentions must be a list of the ids of people in the project", { field: "mentions" });
  }
  return ids;
}

const writerOf = (project: Project, a: Actor, people: People | null) =>
  a.type === "user" && people ? { people, userId: a.userId, owns: project.role === "owner" } : null;

const notFound = () => err(404, "not_found", "Comment not found");

async function findComment(db: D1Database, project: Project, id: string): Promise<PlacedRow> {
  const row = await sql`SELECT c.*, k.namespace, k.key, l.tag AS language FROM ${COMMENTS} WHERE c.id = ${id} AND c.project_id = ${project.id} AND ${THERE}`
    .on(db)
    .first<PlacedRow>();
  if (!row) throw notFound();
  return row;
}

commentRoutes.post("/:slug/comments", async (c) => {
  const a = requireReadAndWrite(actor(c));
  const db = c.env.DB;
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const body = await jsonObject(c);
  const text = textField(body);
  const meant = meantField(body);
  const threadId = optString(body, "thread", 100);
  let place: { threadId: string } | { keyId: string; languageId: string | null };
  if (threadId) {
    if (body.key != null || body.language != null || body.namespace != null) {
      throw err(400, "validation", "Send thread for an answer, or key for a new thread, not both", { field: "thread" });
    }
    // answering an answer goes on in its thread
    const row = await findComment(db, project, threadId);
    place = { threadId: row.thread_id ?? row.id };
  } else {
    const key = reqString(body, "key", MAX_KEY_LENGTH);
    const namespace = optString(body, "namespace", 200) || "default";
    const tag = optString(body, "language", 20);
    const keyRow = await getKey(db, project.id, namespace, key);
    if (!keyRow) throw err(404, "not_found", `Key '${key}' not found in namespace '${namespace}'`);
    place = { keyId: keyRow.id, languageId: tag ? (await getLanguage(db, project.id, tag)).id : null };
  }

  const reader = await readerOf(db, project, a);
  const named = readMentions(text, writerOf(project, a, reader.people), meant ?? []);
  await chargeComment(db, a);
  const comment: NewComment = {
    id: uuid(),
    text: named.text,
    mentions: named.mentions,
    by: actorLabel(a),
    userId: a.type === "user" ? a.userId : null,
    now: nowIso(),
  };
  const write = "threadId" in place ? answerThread(place.threadId, comment) : [beginThread(project.id, place.keyId, place.languageId, comment)];
  const told = tellAbout({ env: c.env, url: c.req.url }, project, a, comment, "threadId" in place ? "answer" : "thread");
  const results = await db.batch([...write, ...told.statements].map((statement) => statement.on(db)));
  if (!results[0].meta.changes) {
    // the string, the language or the thread went meanwhile, or the thread is full
    if ("threadId" in place && (await readThread(db, project, reader, place.threadId))) {
      throw err(409, "conflict", `A thread has at most ${MAX_ANSWERS} answers. Begin a new one.`);
    }
    throw "threadId" in place ? notFound() : err(404, "not_found", "The string or the language was deleted meanwhile");
  }
  if (told.emails(results.slice(write.length))) emailSoon(c);

  const thread = await readThread(db, project, reader, "threadId" in place ? place.threadId : comment.id);
  const { namespace, key, language } = thread ?? {};
  const shown = written({ text: comment.text, mentions: JSON.stringify(comment.mentions) }, { actor: a, people: null });
  fireWebhooks(c.executionCtx, c.env, project, "comment.created", { id: comment.id, thread: thread?.id ?? comment.id, namespace, key, language, text: shown.text });
  return json({ id: comment.id, thread, not_found: named.notFound }, 201);
});

commentRoutes.patch("/:slug/comments/:id", async (c) => {
  const a = requireReadAndWrite(actor(c));
  const db = c.env.DB;
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const body = await jsonObject(c);
  if ((body.text == null) === (body.resolved == null)) {
    throw err(400, "validation", "Send either text, to change a comment, or resolved, to close a thread or open it again", { field: "text" });
  }
  const row = await findComment(db, project, c.req.param("id"));
  const reader = await readerOf(db, project, a);
  if (body.text != null) return json(await changeText(c, project, a, row, reader, body));

  if (typeof body.resolved !== "boolean") throw err(400, "validation", "Invalid field: resolved (true or false)", { field: "resolved" });
  if (row.thread_id !== null) {
    throw err(400, "validation", "This comment is an answer. Close the thread it is in, by the id of its first comment.", { field: "resolved", thread: row.thread_id });
  }
  if (!didIt(row, a)) {
    if (row.language_id === null) requirePermission(project, "edit");
    else requireLanguage(project, await getLanguage(db, project.id, row.language!));
  }
  const by = actorLabel(a);
  const change = body.resolved
    ? sql`UPDATE comments SET resolved_at = ${nowIso()}, resolved_type = ${by.actorType}, resolved_id = ${by.actorId}, resolved_name = ${by.actorName}
        WHERE id = ${row.id} AND resolved_at IS NULL`
    : sql`UPDATE comments SET resolved_at = NULL, resolved_type = NULL, resolved_id = NULL, resolved_name = NULL WHERE id = ${row.id} AND resolved_at IS NOT NULL`;
  const { meta } = await change.on(db).run();
  if (meta.changes && body.resolved) {
    fireWebhooks(c.executionCtx, c.env, project, "comment.resolved", { thread: row.id, namespace: row.namespace, key: row.key, language: row.language });
  }
  const thread = await readThread(db, project, reader, row.id);
  if (!thread) throw notFound();
  return json({ id: row.id, thread });
});

type Ctx = Parameters<typeof emailSoon>[0] & { req: { url: string } };

async function changeText(c: Ctx, project: Project, a: Actor, row: PlacedRow, reader: Reader, body: Body) {
  const db = c.env.DB;
  if (!didIt(row, a)) throw err(403, "forbidden", "Somebody else wrote this comment, and only they can change it.");
  if (row.text === "") throw notFound();
  const before = mentionsOf(row).map(([id]) => id);
  // whoever has one of two equal names stays the one who is meant, unless the request says otherwise
  const named = readMentions(textField(body), writerOf(project, a, reader.people), meantField(body) ?? before);
  const mentions = JSON.stringify(named.mentions);
  if (named.text !== row.text || mentions !== row.mentions) {
    await chargeComment(db, a);
    const comment: NewComment = { id: row.id, text: named.text, mentions: named.mentions, by: actorLabel(a), userId: row.user_id, now: nowIso() };
    const change = sql`UPDATE comments SET text = ${comment.text}, mentions = ${mentions}, edited_at = ${comment.now} WHERE id = ${row.id} AND text <> ''`;
    const told = tellAbout({ env: c.env, url: c.req.url }, project, a, comment, "change");
    const results = await db.batch([change, ...told.statements].map((statement) => statement.on(db)));
    if (!results[0].meta.changes) throw notFound();
    if (told.emails(results.slice(1))) emailSoon(c);
  }
  const thread = await readThread(db, project, reader, row.thread_id ?? row.id);
  if (!thread) throw notFound();
  return { id: row.id, thread, not_found: named.notFound };
}

commentRoutes.delete("/:slug/comments/:id", async (c) => {
  const a = requireReadAndWrite(actor(c));
  const db = c.env.DB;
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const row = await findComment(db, project, c.req.param("id"));
  if (!didIt(row, a)) requirePermission(project, "manage");
  if (row.text === "") throw notFound();
  await db.batch(deleteComment(row.id, row.thread_id).map((statement) => statement.on(db)));
  return json({ ok: true, thread: await readThread(db, project, await readerOf(db, project, a), row.thread_id ?? row.id) });
});
