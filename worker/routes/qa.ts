// The checks of a language: what they find (worker/findings.ts), what somebody wants to see no more, and
// spelling and grammar, which AI reads when somebody asks for it (worker/proofread.ts).

import { Hono } from "hono";
import { requireScope, type Actor } from "../auth.ts";
import { commentsFilter } from "../comments.ts";
import { getBaseLanguage, getKey, getLanguage, getProjectForActor, type Language } from "../core.ts";
import { after, findNames, keysWhere, namesField } from "../filters.ts";
import { Checker, codeField, keptDetail, type Listed, type Stored } from "../findings.ts";
import { TAGS_COLUMN, parseTagFilter } from "../key-tags.ts";
import { chargeWork, mtAllowance, mtChars, mtLeft, mtQuotaExceeded, reserveMt, spendMt, workUnits } from "../limits.ts";
import { requireLanguage } from "../permissions.ts";
import { billingEnabled, countWords, creditsExceeded, creditsLeft, creditsSummary, getAccountPlan, refundCredits, reserveCredits } from "../plans.ts";
import { proofread, type Mistake } from "../proofread.ts";
import { inList, sql, type Sql } from "../sql.ts";
import { TooLate, inTime } from "../translate.ts";
import type { Bindings, Variables } from "../types.ts";
import { D1_LIST_CHUNK, decodeKeyCursor, encodeKeyCursor, err, json, jsonObject, limitParam, nowIso, optBoolean, optString, reqString, sha256hex, toItsEnd } from "../util.ts";
import { glossaryTerms } from "./glossary.ts";

export const qaRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

function actor(c: { get: (k: string) => unknown }): Actor {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as Actor;
}

// ---------- the texts of a language ----------

type Row = { key_id: string; namespace: string; key: string; max_length: number | null; source_text: string | null; text: string | null; tags: string };

// Strings (k) with their text in a language (tt) and, for a translation, the base text that it goes with (bt):
// one without a base text has nothing to be a translation of. A base text has no source.
const textsIn = (target: Language, base: Language): Sql => sql`keys k
    ${target.id === base.id ? sql`` : sql`JOIN translations bt ON bt.key_id = k.id AND bt.language_id = ${base.id} AND bt.text <> ''`}
    LEFT JOIN translations tt ON tt.key_id = k.id AND tt.language_id = ${target.id}`;

// Those that `where` picks, in the order of the lists.
const textsOf = (target: Language, base: Language, where: Sql, most: number): Sql =>
  sql`SELECT k.id AS key_id, k.namespace, k.key, k.max_length, ${target.id === base.id ? sql`NULL` : sql`bt.text`} AS source_text, tt.text, ${TAGS_COLUMN} AS tags
    FROM ${textsIn(target, base)} WHERE ${where} ORDER BY k.namespace, k.key LIMIT ${most}`;

const storedOf = (row: Row): Stored => ({ keyId: row.key_id, source: row.source_text ?? "", text: row.text ?? "", maxLength: row.max_length });

const issuesOf = (row: Row, language: Language, issues: Listed[]) => ({
  key: row.key,
  namespace: row.namespace,
  tags: JSON.parse(row.tags) as string[],
  language: language.tag,
  issues,
});

// strings a page goes over for each one it may list
const SCAN = 5;
// strings that a request can name, as many as the largest page lists
const MOST_NAMED = 200;

qaRoutes.get("/:slug/qa", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const langTag = url.searchParams.get("language");
  if (!langTag) throw err(400, "validation", "Missing required query param: language");
  const limit = limitParam(url);
  const withIgnored = url.searchParams.get("ignored") === "1";

  const target = await getLanguage(c.env.DB, project.id, langTag);
  const base = await getBaseLanguage(c.env.DB, project.id);
  const where = keysWhere(project.id, {
    namespace: url.searchParams.get("namespace"),
    tag: parseTagFilter(url.searchParams.get("tag")),
    comments: commentsFilter(a, url.searchParams.get("comments")),
    languages: [target.id],
  });
  // a gap is a finding too, and a language with many of them would leave no room for the others
  const there = url.searchParams.get("missing") === "0" ? sql`tt.text <> ''` : sql`true`;
  const cursor = url.searchParams.get("cursor");
  // of the strings that a page shows, for example
  const ids = url.searchParams.get("ids")?.split(",").filter(Boolean);
  if (ids && (!ids.length || ids.length > MOST_NAMED)) throw err(400, "validation", `ids must be 1-${MOST_NAMED} comma-separated key ids`, { field: "ids" });
  const named = ids ? sql`k.id IN ${inList(ids)}` : sql`true`;
  const scan = limit * SCAN;
  const { results: list } = await textsOf(target, base, sql`${there} AND ${after(cursor ? decodeKeyCursor(cursor) : null)} AND ${named} AND ${where}`, scan + 1)
    .on(c.env.DB)
    .all<Row>();

  const page = list.slice(0, scan);
  const checker = await Checker.of(c.env.DB, project, base, [target], page.map((row) => row.key_id));
  const data = [];
  let read = 0;
  while (read < page.length && data.length < limit) {
    const row = page[read++];
    const found = await checker.findings(target, storedOf(row));
    const shown = withIgnored ? found : found.filter((it) => !it.ignored);
    if (shown.length > 0) data.push(issuesOf(row, target, shown));
  }
  const last = page[read - 1];
  return json({
    language: target.tag,
    data,
    next_cursor: read < list.length ? encodeKeyCursor(last.namespace, last.key) : null,
  });
});

// ---------- what somebody ignores ----------

qaRoutes.put("/:slug/qa/ignored", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const db = c.env.DB;
  const body = await jsonObject(c);
  const namespace = optString(body, "namespace", 200) || "default";
  const key = reqString(body, "key", 500);
  const code = codeField(body.code, "code");
  const detail = reqString(body, "detail", 200_000);
  if (typeof body.ignored !== "boolean") throw err(400, "validation", "ignored must be true or false", { field: "ignored" });
  const language = await getLanguage(db, project.id, reqString(body, "language", 20));
  requireLanguage(project, language);
  const row = await getKey(db, project.id, namespace, key);
  if (!row) throw err(404, "not_found", `Key '${key}' not found in namespace '${namespace}'`);

  if (body.ignored) {
    // Only what is there can be ignored: other words would stay without effect, and nobody would notice.
    const base = await getBaseLanguage(db, project.id);
    const text = await textsOf(language, base, sql`k.id = ${row.id}`, 1).on(db).first<Row>();
    const checker = await Checker.of(db, project, base, [language], [row.id]);
    const found = text ? await checker.findings(language, storedOf(text)) : [];
    if (!found.some((it) => it.code === code && it.detail === detail)) {
      throw err(404, "not_found", "The checks find no such thing in this text now. Send code and detail as GET /qa answers them.", { code });
    }
    // the string and the language can go meanwhile
    await sql`INSERT INTO ignored_findings (key_id, language_id, code, detail) SELECT k.id, l.id, ${code}, ${keptDetail(detail)}
      FROM keys k JOIN languages l ON l.project_id = k.project_id WHERE k.id = ${row.id} AND l.id = ${language.id} ON CONFLICT DO NOTHING`.on(db).run();
  } else {
    await sql`DELETE FROM ignored_findings WHERE key_id = ${row.id} AND language_id = ${language.id} AND code = ${code} AND detail = ${keptDetail(detail)}`
      .on(db)
      .run();
  }
  return json({ ok: true, namespace, key, language: language.tag, code, detail, ignored: body.ignored });
});

// ---------- spelling and grammar ----------

// How many texts a request reads, and their characters. In some languages each text takes a call of its own, and
// four run at once: of 60 requests for this many texts 58 ended within 25 seconds.
const MOST_READ = 20;
const READ_CHARS = 20_000;
// How long a request waits for the model. One that does not answer is asked again, which can take minutes, and
// whoever waits for the answer has left by then.
const READ_SECONDS = 30;
// How many strings, in chunks of 500, a request goes over to find some that were not read yet.
const LOOKS = 4;

type Unread = { row: Row; text: string; hash: string };
type Place = [namespace: string, key: string];

/**
 * The next texts after a cursor that nobody had read as they are now, as many as a request takes. `next` is where
 * the request after it goes on, null when there is nothing left.
 */
async function unreadTexts(
  db: D1Database,
  target: Language,
  base: Language,
  where: Sql,
  { cursor, limit }: { cursor: Place | null; limit: number },
): Promise<{ unread: Unread[]; next: Place | null }> {
  const unread: Unread[] = [];
  let chars = 0;
  let at = cursor;
  for (let look = 0; look < LOOKS; look++) {
    const { results } = await textsOf(target, base, sql`tt.text <> '' AND ${after(at)} AND ${where}`, D1_LIST_CHUNK).on(db).all<Row>();
    const { results: read } = await sql`SELECT key_id, text_hash FROM readings WHERE language_id = ${target.id} AND key_id IN ${inList(results.map((row) => row.key_id))}`
      .on(db)
      .all<{ key_id: string; text_hash: string }>();
    const known = new Map(read.map((it) => [it.key_id, it.text_hash]));
    for (const row of results) {
      const text = row.text!;
      const hash = await sha256hex(text);
      if (known.get(row.key_id) !== hash) {
        if (unread.length === limit || (unread.length && chars + text.length > READ_CHARS)) return { unread, next: at };
        unread.push({ row, text, hash });
        chars += text.length;
      }
      at = [row.namespace, row.key];
    }
    if (results.length < D1_LIST_CHUNK) return { unread, next: null };
  }
  return { unread, next: at };
}

// texts that a request may have to look at itself to say how many are unread, in one call to the database
const UNSURE_AT_ONCE = 5_000;

/**
 * All texts that `where` picks and nobody had read as they are now, and their words, which are null when no
 * account pays. A text without a reading is counted where it is stored, by the count of words it has there. One
 * that changed after it was read may be the same again, and only for such a one its hash is worked out.
 */
async function countUnread(db: D1Database, target: Language, base: Language, where: Sql, paid: boolean): Promise<{ texts: number; credits: number | null }> {
  const from = sql`${textsIn(target, base)} LEFT JOIN readings r ON r.key_id = k.id AND r.language_id = ${target.id}`;
  const sure = sql`r.key_id IS NULL AND ${paid ? sql`tt.words IS NOT NULL` : sql`true`}`;
  // an approval writes the row as well, and the history tells that it left the text alone
  const unsure = sql`CASE WHEN r.key_id IS NULL THEN ${paid ? sql`tt.words IS NULL` : sql`false`}
    ELSE r.read_at < tt.updated_at AND EXISTS (SELECT 1 FROM translation_history h WHERE h.translation_id = tt.id AND h.created_at > r.read_at AND h.old_text IS NOT h.new_text) END`;
  const sum = await sql`SELECT COUNT(*) FILTER (WHERE ${sure}) AS texts, COALESCE(SUM(tt.words) FILTER (WHERE ${sure}), 0) AS words,
      COUNT(*) FILTER (WHERE ${unsure}) AS unsure
    FROM ${from} WHERE tt.text <> '' AND ${where}`.on(db).first<{ texts: number; words: number; unsure: number }>();
  let { texts, words } = sum!;
  if (!sum!.unsure) return { texts, credits: paid ? words : null };
  let last = "";
  for (;;) {
    const { results } = await sql`SELECT k.id, tt.text, tt.words, r.text_hash FROM ${from}
      WHERE tt.text <> '' AND k.id > ${last} AND ${unsure} AND ${where} ORDER BY k.id LIMIT ${UNSURE_AT_ONCE}`
      .on(db)
      .all<{ id: string; text: string; words: number | null; text_hash: string | null }>();
    for (const row of results) {
      if (row.text_hash !== null && row.text_hash === (await sha256hex(row.text))) continue;
      texts++;
      if (paid) words += row.words ?? countWords(row.text, target.tag);
    }
    if (results.length < UNSURE_AT_ONCE) return { texts, credits: paid ? words : null };
    last = results[results.length - 1].id;
  }
}

/** Keeps what was read, for the texts that are still the same, and returns the IDs of the strings that it was new for. */
async function keepReadings(db: D1Database, language: Language, read: (Unread & { mistakes: Mistake[] })[]): Promise<Set<string>> {
  if (!read.length) return new Set();
  // another request may have read the same text at the same time: it counts once
  const { results } = await sql`INSERT INTO readings (key_id, language_id, text_hash, mistakes, read_at)
    SELECT t.key_id, t.language_id, json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), ${nowIso()}
    FROM json_each(${JSON.stringify(read.map(({ row, hash, mistakes, text }) => [row.key_id, hash, JSON.stringify(mistakes), text]))}) j
    CROSS JOIN translations t ON t.key_id = json_extract(j.value, '$[0]') AND t.language_id = ${language.id}
    WHERE t.text = json_extract(j.value, '$[3]')
    ON CONFLICT (key_id, language_id) DO UPDATE SET text_hash = excluded.text_hash, mistakes = excluded.mistakes, read_at = excluded.read_at
      WHERE readings.text_hash <> excluded.text_hash
    RETURNING key_id`
    .on(db)
    .all<{ key_id: string }>();
  return new Set(results.map((it) => it.key_id));
}

/** Workers AI until the time is up: a call without an answer by then fails, and it gets no other. */
function forSeconds(ai: Pick<Ai, "run">, seconds: number): Pick<Ai, "run"> {
  const end = Date.now() + seconds * 1000;
  const ask = ai.run as (model: string, input: unknown) => Promise<unknown>;
  const run = async (model: string, input: unknown): Promise<unknown> => {
    const left = end - Date.now();
    if (left <= 0) throw new TooLate("the time for this request is up");
    return inTime(ask.call(ai, model, input), left);
  };
  return { run } as Pick<Ai, "run">;
}

qaRoutes.use("/:slug/qa/read", toItsEnd);
qaRoutes.post("/:slug/qa/read", async (c) => {
  // it spends what AI translation spends, and tells what is in the texts
  const a = requireScope(requireScope(actor(c), "translate"), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const db = c.env.DB;
  const body = await jsonObject(c);
  const language = await getLanguage(db, project.id, reqString(body, "language", 20));
  requireLanguage(project, language);
  if (!c.env.AI) throw err(503, "mt_unavailable", "Workers AI binding is not configured");
  const limit = body.limit ?? MOST_READ;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MOST_READ) {
    throw err(400, "validation", `limit must be 1-${MOST_READ}`, { field: "limit" });
  }
  const names = body.keys == null ? null : namesField(body, D1_LIST_CHUNK);
  const cursor = optString(body, "cursor", 5000);
  const base = await getBaseLanguage(db, project.id);
  const where = keysWhere(project.id, {
    namespace: optString(body, "namespace", 200) || null,
    tag: parseTagFilter(optString(body, "tag")),
    comments: commentsFilter(a, optString(body, "comments", 20)),
    languages: [language.id],
    ids: names ? (await findNames(db, project.id, names)).ids : undefined,
  });
  // what all of it would cost, whatever fits into one request
  if (optBoolean(body, "dry_run", false)) return json({ language: language.tag, dry_run: true, ...(await countUnread(db, language, base, where, billingEnabled(c.env))) });

  let { unread, next } = await unreadTexts(db, language, base, where, { cursor: cursor ? decodeKeyCursor(cursor) : null, limit });

  // Reading costs one of the owner's credits for each word of the text, and counts toward the characters that AI
  // may get today. What does not fit is left for the next request, which is told why it cannot go on.
  const origin = new URL(c.req.url).origin;
  const allowance = await mtAllowance(c.env, project.owner_id);
  const account = billingEnabled(c.env) ? await getAccountPlan(db, c.env, project.owner_id) : null;
  const creditsOf = ({ text }: Unread) => (account ? countWords(text, language.tag) : 0);
  let chars = 0;
  let credits = 0;
  for (const [i, it] of unread.entries()) {
    const fitsToday = chars + mtChars(it.text) <= mtLeft(allowance);
    if (fitsToday && credits + creditsOf(it) <= (account ? creditsLeft(account) : Infinity)) {
      chars += mtChars(it.text);
      credits += creditsOf(it);
      continue;
    }
    if (i === 0) throw account && fitsToday ? creditsExceeded(account, creditsOf(it), origin) : mtQuotaExceeded(allowance);
    const last = unread[i - 1].row;
    unread = unread.slice(0, i);
    next = [last.namespace, last.key];
    break;
  }

  const held = account ? await reserveCredits(db, account, credits) : null;
  if (account && !held) throw creditsExceeded(await getAccountPlan(db, c.env, account.user_id), credits, origin);
  let answers: (Mistake[] | null)[] = [];
  let spent = 0;
  let kept = new Set<string>();
  try {
    if (unread.length) {
      const terms = (await glossaryTerms(db, project.id, [language.id])).get(language.id)!;
      const reservation = await reserveMt(c.env, project.owner_id, chars);
      if (!reservation) throw mtQuotaExceeded(await mtAllowance(c.env, project.owner_id));
      const texts = unread.map(({ row, text }) => ({ text, source: row.source_text ?? undefined }));
      // the texts that were not read when the time is up have no answer, like those that the model fails at
      answers = await spendMt(c.env, reservation, (ai) => proofread(forSeconds(ai, READ_SECONDS), texts, { language: language.tag, about: project.about, terms })).catch((e) => {
        throw err(502, "mt_unavailable", `AI could not read the texts: ${e instanceof Error ? e.message : String(e)}`);
      });
      await chargeWork(c, workUnits.machineTranslated(unread.length));
      kept = await keepReadings(db, language, unread.flatMap((it, i) => {
        const mistakes = answers[i];
        return mistakes ? [{ ...it, mistakes }] : [];
      }));
    }
  } finally {
    // credits pay for texts that were read: not for those without an answer, nor for one that changed meanwhile
    spent = unread.reduce((n, it) => n + (kept.has(it.row.key_id) ? creditsOf(it) : 0), 0);
    if (held) await refundCredits(db, held, credits - spent);
  }

  const checker = await Checker.of(db, project, base, [language], [...kept]);
  const data = [];
  for (const { row } of unread) {
    if (!kept.has(row.key_id)) continue;
    const found = (await checker.findings(language, storedOf(row))).filter((it) => !it.ignored && (it.code === "spelling" || it.code === "grammar"));
    if (found.length) data.push(issuesOf(row, language, found));
  }
  const { scope: _, ...quota } = await mtAllowance(c.env, project.owner_id);
  return json({
    language: language.tag,
    read: kept.size,
    // the strings whose texts were not read, which cost nothing
    failed_keys: unread.flatMap(({ row: { namespace, key } }, i) => (answers[i] === null ? [{ namespace, key }] : [])),
    data,
    next_cursor: next && encodeKeyCursor(...next),
    mt_quota: quota,
    // what this call took of the owner's AI credits, and what they have after it; null when the instance has no plans
    credits_spent: account ? spent : null,
    credits: account ? creditsSummary(await getAccountPlan(db, c.env, account.user_id)) : null,
  });
});
