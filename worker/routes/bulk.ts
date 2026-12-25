// One action on many strings: those a request names, or everything a filter finds, 500 strings a request,
// or fewer when it writes their texts in more than ten languages.
// What each action does, and how it is taken back, is in worker/operations.ts.

import { Hono } from "hono";
import { hasScope, requireInsider, requireScope, type Actor } from "../auth.ts";
import { actorLabel, actorView, getBaseLanguage, getLanguage, getLanguages, getProjectForActor, type Language, type Project } from "../core.ts";
import { after, checkSearch, findNames, keysWhere, namesField, parseComments, parseStates, type KeyFilter } from "../filters.ts";
import { codeField, fixedTexts } from "../findings.ts";
import { checkTagRoom, parseTagFilter, tagPatternsField, tagsField } from "../key-tags.ts";
import { chargeWork, workUnits } from "../limits.ts";
import {
  RIGHT_FOR,
  ROWS_PER_TEXT,
  STRING_ACTIONS,
  TEXTS_AT_ONCE,
  TEXT_ACTIONS,
  changeStrings,
  changeTexts,
  countLanguages,
  countStringChange,
  countTextChange,
  deleteStrings,
  didIt,
  notMovedBy,
  openOperation,
  readOperation,
  replaceTexts,
  stringsAtOnce,
  undoOperation,
  undoSince,
  undoUntil,
  type Changed,
  type OperationRow,
  type StringAction,
  type StringChange,
  type TextAction,
  type TextChange,
} from "../operations.ts";
import { may, requireLanguage, requirePermission } from "../permissions.ts";
import { wordsAccount } from "../plans.ts";
import type { QaCode } from "../qa.ts";
import { inList, sql, type Sql } from "../sql.ts";
import type { Bindings, Variables } from "../types.ts";
import { D1_LIST_CHUNK, decodeKeyCursor, encodeKeyCursor, err, json, jsonObject, optBoolean, optString, reqString } from "../util.ts";
import { fireWebhookEvents } from "../webhooks.ts";

export const bulkRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

function actor(c: { get: (k: string) => unknown }): Actor {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as Actor;
}

// The origin the dashboard is served from, for the upgrade link of a plan_limit error.
const originOf = (c: { req: { url: string } }) => new URL(c.req.url).origin;

// ---------- what a request asks for ----------

type Body = Record<string, unknown>;

// `languages` are those whose texts it writes, null for an action on the strings themselves.
type Request =
  | { action: Exclude<TextAction, "fix">; languages: Language[]; change: TextChange }
  | { action: "fix"; languages: Language[]; codes: Set<QaCode> }
  | { action: "tag" | "untag" | "move"; languages: null; change: StringChange }
  | { action: "delete"; languages: null };

const isTextAction = (action: string): action is TextAction => Object.hasOwn(TEXT_ACTIONS, action);
const isStringAction = (action: string): action is StringAction => Object.hasOwn(STRING_ACTIONS, action);

function tagList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((tag) => typeof tag === "string" && tag !== "")) {
    throw err(400, "validation", `${field} must be a non-empty array of language tags`, { field });
  }
  return value;
}

// The checks whose findings a fix puts right. Leaving them out would mean every one of them, so it is refused.
function codesField(body: Body): Set<QaCode> {
  const { codes } = body;
  if (!Array.isArray(codes) || codes.length === 0) throw err(400, "validation", "codes must be a non-empty array of the codes of checks", { field: "codes" });
  return new Set(codes.map((code, i) => codeField(code, `codes[${i}]`)));
}

function readAction(body: Body): TextAction | StringAction {
  const action = reqString(body, "action", 20);
  if (isTextAction(action) || isStringAction(action)) return action;
  throw err(400, "validation", `action must be one of: ${[...Object.keys(TEXT_ACTIONS), ...Object.keys(STRING_ACTIONS)].join(", ")}. POST /translate fills with AI`, {
    field: "action",
  });
}

/** Reads what the action is about, and refuses it when the caller's right is not enough for it. */
async function readRequest(db: D1Database, project: Project, action: TextAction | StringAction, body: Body): Promise<Request> {
  if (isTextAction(action)) {
    let languages = await getLanguages(db, project.id, tagList(body.languages, "languages"));
    if (action === "fix") {
      for (const language of languages) requireLanguage(project, language, TEXT_ACTIONS[action]);
      return { action, languages, codes: codesField(body) };
    }
    let change: TextChange;
    if (action === "copy") {
      const from = await getLanguage(db, project.id, reqString(body, "from", 20));
      languages = languages.filter((l) => l.id !== from.id);
      if (!languages.length) throw err(400, "validation", `languages must name another language than '${from.tag}', where the texts come from`, { field: "languages" });
      change = { action, languageIds: languages.map((l) => l.id), from: from.id, onlyMissing: optBoolean(body, "only_missing", false) };
    } else {
      change = { action, languageIds: languages.map((l) => l.id) };
    }
    for (const language of languages) requireLanguage(project, language, TEXT_ACTIONS[action]);
    return { action, languages, change };
  }
  requirePermission(project, STRING_ACTIONS[action]);
  if (action === "tag") {
    const tags = tagsField(body) ?? [];
    if (!tags.length) throw err(400, "validation", "tags must be a non-empty array of tags", { field: "tags" });
    await checkTagRoom(db, project.id, tags);
    return { action, languages: null, change: { action, tags } };
  }
  if (action === "untag") return { action, languages: null, change: { action, tags: tagPatternsField(body) } };
  if (action === "move") return { action, languages: null, change: { action, namespace: reqString(body, "namespace", 200) } };
  return { action, languages: null };
}

const FILTER_FIELDS = ["namespace", "q", "search", "tag", "state", "missing", "comments", "languages"];

// The filter of the lists (GET /translations/matrix), as JSON. A field that is not known, or that says
// nothing, is refused: passed over, it would mean more strings than the caller wanted, and often every one.
// `languages` are the ones looked at by default.
async function readFilter(db: D1Database, project: Project, raw: unknown, languages: Language[] | null): Promise<KeyFilter> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw err(400, "validation", "filter must be an object; {} means every string", { field: "filter" });
  }
  const filter = raw as Body;
  const unknown = Object.keys(filter).find((field) => !FILTER_FIELDS.includes(field));
  if (unknown !== undefined) {
    throw err(400, "validation", `filter has no field '${unknown.slice(0, 100)}' (it takes: ${FILTER_FIELDS.join(", ")})`, { field: "filter" });
  }
  const read: KeyFilter = {
    namespace: optString(filter, "namespace", 200) || null,
    q: optString(filter, "q"),
    search: checkSearch(optString(filter, "search")),
    tag: parseTagFilter(optString(filter, "tag")),
    states: parseStates(optString(filter, "state", 100)),
    missing: optBoolean(filter, "missing", false),
    comments: parseComments(optString(filter, "comments", 20)),
  };
  const says = { namespace: read.namespace, q: read.q?.trim(), search: read.search?.trim(), tag: read.tag, state: read.states?.length, comments: read.comments };
  const empty = Object.entries(says).find(([field, value]) => Object.hasOwn(filter, field) && !value);
  if (empty) {
    throw err(400, "validation", `filter.${empty[0]} is empty. Leave it out to look at strings whatever theirs is; {} means every string`, { field: `filter.${empty[0]}` });
  }
  const looksAtTexts = Boolean(read.search || read.states?.length || read.missing || read.comments);
  if (filter.languages != null && !looksAtTexts) {
    throw err(400, "validation", "filter.languages says where state, missing, comments and search look, and none of them is there. Alone it would mean every string", { field: "filter.languages" });
  }
  if (Object.keys(filter).length && !looksAtTexts && !read.namespace && !read.q && !read.tag) {
    throw err(400, "validation", "This filter leaves nothing out. Send {} to mean every string", { field: "filter" });
  }
  if (!looksAtTexts) return read;
  const named = filter.languages == null ? languages : await getLanguages(db, project.id, tagList(filter.languages, "filter.languages"));
  if (named) return { ...read, languages: named.map((l) => l.id) };
  const all = await sql`SELECT id FROM languages WHERE project_id = ${project.id}`.on(db).all<{ id: string }>();
  return { ...read, languages: all.results.map((l) => l.id) };
}

// ---------- doing it ----------

const BODY_FIELDS = ["action", "keys", "filter", "dry_run", "cursor", "operation"];
const ACTION_FIELDS: Record<TextAction | StringAction, string[]> = {
  approve: ["languages"],
  unapprove: ["languages"],
  clear: ["languages"],
  copy: ["languages", "from", "only_missing"],
  fix: ["languages", "codes"],
  tag: ["tags"],
  untag: ["tags"],
  move: ["namespace"],
  delete: [],
};

// Refuses what would be passed over: dryRun for dry_run would do what somebody only wanted to look at, and a
// namespace beside "delete" would not hold it to that namespace.
function checkFields(body: Body, action: TextAction | StringAction): void {
  const takes = [...BODY_FIELDS, ...ACTION_FIELDS[action]];
  const unknown = Object.keys(body).find((field) => !takes.includes(field));
  if (unknown !== undefined) {
    const field = unknown.slice(0, 100);
    const hint = FILTER_FIELDS.includes(field) ? ". What says which strings goes into filter" : "";
    throw err(400, "validation", `'${action}' takes no ${field} (it takes: ${takes.join(", ")})${hint}`, { field });
  }
  // null reads as false elsewhere, which here is to do it, or to write over the texts that are there
  const open = ["dry_run", "only_missing"].find((field) => body[field] === null);
  if (open) throw err(400, "validation", `${open} must be true or false`, { field: open });
}

// Texts that one request checks to put them right, which takes the Worker much longer than writing them.
const FIXES_AT_ONCE = 1000;

// A copy may make the text, and a review leaves it as it is.
const ROWS_FOR: Record<TextAction | "fix", number> = {
  approve: ROWS_PER_TEXT.marked,
  unapprove: ROWS_PER_TEXT.marked,
  copy: ROWS_PER_TEXT.made,
  clear: ROWS_PER_TEXT.changed,
  fix: ROWS_PER_TEXT.changed,
};

bulkRoutes.post("/:slug/bulk", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const db = c.env.DB;
  const body = await jsonObject(c);
  const action = readAction(body);
  checkFields(body, action);
  const dryRun = optBoolean(body, "dry_run", false);
  const byName = body.keys != null;
  if (byName === (body.filter != null)) {
    throw err(400, "validation", "Send either keys or filter; an empty filter, {}, means every string", { field: byName ? "filter" : "keys" });
  }
  // these tell which strings there are, which a credential that may only write must not learn
  if (dryRun || !byName) requireScope(a, "read");
  const cursor = optString(body, "cursor", 5000);
  if (byName && cursor) throw err(400, "validation", "cursor goes with filter only", { field: "cursor" });
  const request = await readRequest(db, project, action, body);
  const given = optString(body, "operation", 100) || null;
  const names = byName ? namesField(body, D1_LIST_CHUNK) : null;
  const filter = byName ? null : await readFilter(db, project, body.filter, request.languages);

  const textsAtOnce = request.action === "fix" ? FIXES_AT_ONCE : TEXTS_AT_ONCE;
  const atOnce = stringsAtOnce(request.languages?.length ?? (request.action === "delete" ? await countLanguages(db, project.id) : 1), textsAtOnce);
  if (names && request.languages && names.length > atOnce) {
    const texts = `${names.length} strings in ${request.languages.length} languages`;
    throw err(400, "validation", `A request ${request.action === "fix" ? "checks" : "changes"} at most ${textsAtOnce} texts, and these are ${texts}. Send at most ${atOnce} strings, and the rest in further requests with the operation of the first answer`, {
      field: "keys",
      max: atOnce,
    });
  }

  const named = names ? await findNames(db, project.id, names) : null;
  const missing = (named?.missing ?? []).map((name) => ({ ...name, reason: "not_found" }));

  if (dryRun && request.action !== "fix") {
    const selection = named ? sql`k.id IN ${inList(named.ids)}` : keysWhere(project.id, filter!);
    const matched = named ? named.ids.length : await countKeys(db, selection);
    const would = await look(db, project.id, request, selection, matched);
    return json({
      action: request.action,
      operation: null,
      dry_run: true,
      matched,
      changed: would.changed,
      changed_keys: would.changed_keys,
      skipped: [...missing, ...would.skipped],
      next_cursor: null,
      undo_until: null,
    });
  }

  const operation = dryRun ? null : await openOperation(db, project, a, request.action, request.languages?.map((l) => l.tag) ?? null, given);
  let ids = named?.ids ?? [];
  let next: string | null = null;
  if (filter) {
    const more = request.action === "move" && operation ? sql`${notMovedBy(operation)} AND ` : sql``;
    const { results } = await sql`SELECT k.id, k.namespace, k.key FROM keys k
      WHERE ${more}${after(cursor ? decodeKeyCursor(cursor) : null)} AND ${keysWhere(project.id, filter)}
      ORDER BY k.namespace, k.key LIMIT ${atOnce + 1}`.on(db).all<{ id: string; namespace: string; key: string }>();
    const page = results.slice(0, atOnce);
    ids = page.map((k) => k.id);
    const last = page[page.length - 1];
    if (results.length > page.length) next = encodeKeyCursor(last.namespace, last.key);
  }

  // What a fix would write is known only once the texts were checked, so a look at it beforehand goes from page
  // to page, as the fix does.
  const fixes = request.action === "fix" ? await fixedTexts(db, project, await getBaseLanguage(db, project.id), request.languages, ids, request.codes) : [];
  if (!operation) {
    return json({
      action: request.action,
      operation: null,
      dry_run: true,
      matched: ids.length,
      changed: fixes.length,
      changed_keys: new Set(fixes.map((it) => it.keyId)).size,
      skipped: missing,
      next_cursor: next,
      undo_until: null,
    });
  }

  const account = wordsAccount(c.env, project, originOf(c));
  const events: { event: string; data: unknown }[] = [];
  let done: Changed = { changed: 0, changed_keys: 0, skipped: [] };
  // takes from the day's budget only what there is to write, so that a request with little to do is never in the way
  const writeTexts = async ({ action, change }: { action: TextAction; change: TextChange }): Promise<Changed> => {
    const due = await countTextChange(db, sql`k.id IN ${inList(ids)}`, change);
    if (!due.changed) return due;
    await c.get("writeMeter")?.reserve(c.env, a, due.changed * ROWS_FOR[action]);
    return changeTexts(db, account, operation, ids, change);
  };
  if (ids.length && request.action === "delete") {
    const deleted = await deleteStrings(db, account, operation, ids);
    done = { changed: deleted.length, changed_keys: deleted.length, skipped: [] };
    const byNamespace = new Map<string, string[]>();
    for (const { namespace, key } of deleted) byNamespace.set(namespace, [...(byNamespace.get(namespace) ?? []), key]);
    for (const [namespace, keys] of byNamespace) events.push({ event: "key.deleted", data: { namespace, keys: keys.sort() } });
  } else if (request.action === "fix") {
    if (fixes.length) await c.get("writeMeter")?.reserve(c.env, a, fixes.length * ROWS_FOR.fix);
    done = await replaceTexts(db, account, operation, fixes);
  } else if (ids.length && request.action !== "delete") {
    done = request.languages ? await writeTexts(request) : await changeStrings(db, operation, ids, request.change);
  }
  const { changed, changed_keys, skipped } = done;
  const id = changed || given ? operation.id : null;
  if (changed) {
    await chargeWork(c, request.action === "delete" ? workUnits.keysDeleted(changed) : workUnits.imported(changed));
    const data = { action: request.action, operation: id, languages: operation.languages, matched: ids.length, changed };
    fireWebhookEvents(c.executionCtx, c.env, project, [{ event: "bulk.completed", data }, ...events]);
  }
  return json({
    action: request.action,
    operation: id,
    matched: ids.length,
    changed,
    changed_keys,
    skipped: [...missing, ...skipped],
    next_cursor: next,
    undo_until: id === null ? null : undoUntil(operation.createdAt),
  });
});

async function countKeys(db: D1Database, selection: Sql): Promise<number> {
  const row = await sql`SELECT COUNT(*) AS n FROM keys k WHERE ${selection}`.on(db).first<{ n: number }>();
  return row?.n ?? 0;
}

// What a request would do, without doing it.
async function look(db: D1Database, projectId: string, request: Exclude<Request, { action: "fix" }>, selection: Sql, matched: number): Promise<Changed> {
  if (request.action === "delete") return { changed: matched, changed_keys: matched, skipped: [] };
  return request.languages ? countTextChange(db, selection, request.change) : countStringChange(db, projectId, selection, request.change);
}

// ---------- taking it back ----------

bulkRoutes.get("/:slug/operations", async (c) => {
  const a = requireInsider(actor(c));
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const own = a.type === "user" ? sql`o.user_id = ${a.userId}` : sql`o.actor_type = 'api_key' AND o.actor_id = ${a.apiKeyId}`;
  const mine = c.req.query("mine") === "1" ? sql`AND ${own}` : sql``;
  const { results } = await sql`SELECT o.id, o.action, o.languages, o.changed, o.created_at, o.undone_at, o.user_id,
      o.actor_type, o.actor_id, o.actor_name, u.name AS user_name
    FROM operations o LEFT JOIN users u ON o.actor_type = 'user' AND u.id = o.actor_id
    WHERE o.project_id = ${project.id} AND o.created_at > ${undoSince()} ${mine} ORDER BY o.created_at DESC, o.id LIMIT 50`
    .on(c.env.DB)
    .all<OperationRow & { changed: number; undone_at: string | null; actor_name: string | null; user_name: string | null }>();
  return json({
    data: results.map((o) => ({
      id: o.id,
      action: o.action,
      languages: tagsOf(o),
      changed: o.changed,
      created_at: o.created_at,
      by: actorView(o, a),
      // whether the caller did it, and so may take it back without the right to manage
      yours: didIt(o, a),
      undone_at: o.undone_at,
    })),
  });
});

const tagsOf = (operation: { languages: string | null }): string[] | null => (operation.languages === null ? null : JSON.parse(operation.languages));

// The right that the action took, in the languages it wrote that are still there.
async function requireRightFor(db: D1Database, project: Project, operation: OperationRow): Promise<void> {
  const right = RIGHT_FOR[operation.action];
  if (right !== "translate" && right !== "review") return requirePermission(project, right);
  const { results } = await sql`SELECT tag, is_base FROM languages WHERE project_id = ${project.id} AND tag IN ${inList(tagsOf(operation) ?? [])}`
    .on(db)
    .all<{ tag: string; is_base: number }>();
  requirePermission(project, right);
  for (const language of results) requireLanguage(project, language, right);
}

function positionField(body: Body): number {
  const cursor = optString(body, "cursor", 20);
  if (!cursor) return 0;
  if (!/^[1-9]\d{0,14}$/.test(cursor)) throw err(400, "validation", "Invalid cursor", { field: "cursor" });
  return Number(cursor);
}

bulkRoutes.post("/:slug/operations/:id/undo", async (c) => {
  // a key that may only fill with AI may take that back
  const a = hasScope(actor(c), "translate") ? actor(c) : requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const position = positionField(await jsonObject(c));
  const operation = await readOperation(c.env.DB, project.id, c.req.param("id"));
  if (operation.action !== "translate") requireScope(a, "write");
  if (!didIt(operation, a) && !may(project.access, "manage")) {
    throw err(403, "forbidden", "Somebody else did this action. They can take it back, or anyone with the right to manage this project.", { permission: "manage" });
  }
  await requireRightFor(c.env.DB, project, operation);

  const account = wordsAccount(c.env, project, originOf(c));
  const { undone, kept, next, restored } = await undoOperation(c.env.DB, project.id, account, operation, actorLabel(a), position);
  if (undone) {
    await chargeWork(c, restored.length ? workUnits.keysDeleted(undone) : workUnits.imported(undone));
    const data = { action: "undo", operation: operation.id, languages: tagsOf(operation), matched: undone + kept, changed: undone };
    const back = restored.map(({ namespace, key }) => ({ namespace, key }));
    fireWebhookEvents(c.executionCtx, c.env, project, [
      { event: "bulk.completed", data },
      ...(back.length ? [{ event: "key.restored", data: { keys: back } }] : []),
    ]);
  }
  // strings that came back under another name, as theirs was taken
  const renamed = restored.filter((k) => k.renamed_from !== undefined);
  return json({ undone, kept, next_cursor: next === null ? null : String(next), ...(renamed.length ? { renamed } : {}) });
});
