import { Hono } from "hono";
import { requireScope } from "../auth.ts";
import type { Actor } from "../auth.ts";
import {
  getProjectForActor,
  getLanguage,
  getBaseLanguage,
  bulkUpsertTranslations,
  actorLabel,
  MACHINE,
} from "../core.ts";
import { fireWebhooks } from "../webhooks.ts";
import { chargeWork, mtChars, mtQuota, mtQuotaExceeded, refundMt, reserveMt, workUnits } from "../limits.ts";
import { parseEntries, serializeEntries, checkFormat } from "../formats.ts";
import { validateIcu } from "../icu.ts";
import type { Bindings, Variables } from "../types.ts";
import { err, json, reqString, optString, uuid, checkKey, D1_BATCH_CHUNK, D1_LIST_CHUNK } from "../util.ts";

export const transferRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

function actor(c: { get: (k: string) => unknown }): Actor {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as Actor;
}

// ---------- import ----------

transferRoutes.post("/:slug/import", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const langTag = reqString(body, "language", 20);
  const format = checkFormat(reqString(body, "format", 20));
  const namespace = optString(body, "namespace", 200) || "default";
  if (body["data"] === undefined) throw err(400, "validation", "Missing field: data");

  const lang = await getLanguage(c.env.DB, project.id, langTag);
  const parsed = parseEntries(format, body["data"]);

  const byKey = new Map<string, string>();
  for (const e of parsed) {
    checkKey(e.key);
    if (e.key === "") continue;
    validateIcu(e.text);
    byKey.set(e.key, e.text);
  }
  const entries = [...byKey.entries()];
  if (entries.length > 2000) {
    throw err(400, "validation", "Too many entries in one request (max 2000); split the file and import in chunks");
  }

  // ensure keys exist
  const keyIdByKey = new Map<string, string>();
  for (let i = 0; i < entries.length; i += D1_LIST_CHUNK) {
    const chunk = entries.slice(i, i + D1_LIST_CHUNK).map(([k]) => k);
    const rows = await c.env.DB
      .prepare("SELECT id, key FROM keys WHERE project_id = ? AND namespace = ? AND key IN (SELECT value FROM json_each(?))")
      .bind(project.id, namespace, JSON.stringify(chunk))
      .all<{ id: string; key: string }>();
    for (const r of rows.results ?? []) keyIdByKey.set(r.key, r.id);
  }

  let createdKeys = 0;
  const insertStmts: D1PreparedStatement[] = [];
  for (const [key] of entries) {
    if (!keyIdByKey.has(key)) {
      const id = uuid();
      keyIdByKey.set(key, id);
      insertStmts.push(
        c.env.DB
          .prepare("INSERT INTO keys (id, project_id, namespace, key, description) VALUES (?, ?, ?, ?, '')")
          .bind(id, project.id, namespace, key),
      );
      createdKeys++;
    }
  }
  for (let i = 0; i < insertStmts.length; i += D1_BATCH_CHUNK) {
    await c.env.DB.batch(insertStmts.slice(i, i + D1_BATCH_CHUNK));
  }

  // state left unspecified: bulkUpsertTranslations preserves review approvals
  // when the text is unchanged and resets to 'translated' when it changed.
  const items = entries.map(([key, text]) => ({
    keyId: keyIdByKey.get(key)!,
    text,
    mt: 0,
  }));
  const counts = await bulkUpsertTranslations(c.env.DB, lang.id, items, actorLabel(a));
  // rows written count against the caller's rate limit allowance; unchanged entries cost nothing
  await chargeWork(c, workUnits.imported(createdKeys + counts.inserted + counts.updated));

  const summary = {
    language: lang.tag,
    namespace,
    total_entries: entries.length,
    created_keys: createdKeys,
    inserted: counts.inserted,
    updated: counts.updated,
    unchanged: counts.unchanged,
  };
  fireWebhooks(c.executionCtx, c.env.DB, project, "import.completed", summary);
  return json(summary);
});

// ---------- export ----------

transferRoutes.get("/:slug/export", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const langTag = url.searchParams.get("language");
  if (!langTag) throw err(400, "validation", "Missing required query param: language");
  const format = checkFormat(url.searchParams.get("format") || "json");
  const namespace = url.searchParams.get("namespace");
  const lang = await getLanguage(c.env.DB, project.id, langTag);

  const conds = ["k.project_id = ?"];
  if (namespace) conds.push("k.namespace = ?");

  let sourceTag: string | undefined;
  type ExportRow = { key: string; text: string; source_text?: string; ns: string };
  let rows: { results?: ExportRow[] };
  if (format === "xliff") {
    const base = await c.env.DB
      .prepare("SELECT id, tag FROM languages WHERE project_id = ? AND is_base = 1")
      .bind(project.id)
      .first<{ id: string; tag: string }>();
    sourceTag = base?.tag;
    rows = await c.env.DB
      .prepare(
        `SELECT k.key, k.namespace AS ns, t.text${base ? ", bt.text AS source_text" : ""} FROM keys k
         JOIN translations t ON t.key_id = k.id AND t.language_id = ?
         ${base ? "LEFT JOIN translations bt ON bt.key_id = k.id AND bt.language_id = ?" : ""}
         WHERE ${conds.join(" AND ")} AND t.text <> ''
         ORDER BY k.key`,
      )
      .bind(...[lang.id, ...(base ? [base.id] : []), project.id, ...(namespace ? [namespace] : [])])
      .all<ExportRow>();
  } else {
    rows = await c.env.DB
      .prepare(
        `SELECT k.key, k.namespace AS ns, t.text FROM keys k
         JOIN translations t ON t.key_id = k.id AND t.language_id = ?
         WHERE ${conds.join(" AND ")} AND t.text <> ''
         ORDER BY k.key`,
      )
      .bind(...[lang.id, project.id, ...(namespace ? [namespace] : [])])
      .all<ExportRow>();
  }

  const entries = (rows.results ?? []).map((r) => ({ key: r.key, text: r.text, source: r.source_text, ns: r.ns }));
  const { body, contentType } = serializeEntries(format, entries, lang.tag, sourceTag);
  const headers: Record<string, string> = { "content-type": contentType };
  if (url.searchParams.get("download") === "1") {
    const ext = format === "json" || format === "flat-json" ? "json" : format === "csv" ? "csv" : format === "po" ? "po" : "xlf";
    headers["content-disposition"] = `attachment; filename="${project.slug}-${lang.tag}${namespace ? `-${namespace}` : ""}.${ext}"`;
  }
  return new Response(body, { headers });
});

// ---------- stats ----------

transferRoutes.get("/:slug/stats", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  const totalKeys = await c.env.DB
    .prepare("SELECT COUNT(*) AS n FROM keys WHERE project_id = ?")
    .bind(project.id)
    .first<{ n: number }>();
  const total = totalKeys?.n ?? 0;

  const langs = await c.env.DB
    .prepare("SELECT id, tag, name, is_base FROM languages WHERE project_id = ? ORDER BY is_base DESC, tag ASC")
    .bind(project.id)
    .all<{ id: string; tag: string; name: string; is_base: number }>();

  const out = [];
  for (const l of langs.results ?? []) {
    const row = await c.env.DB
      .prepare(
        `SELECT
           SUM(CASE WHEN t.text <> '' THEN 1 ELSE 0 END) AS translated,
           SUM(CASE WHEN t.text <> '' AND t.state = 'reviewed' THEN 1 ELSE 0 END) AS reviewed,
           SUM(CASE WHEN t.text <> '' AND t.mt = 1 THEN 1 ELSE 0 END) AS machine
         FROM keys k LEFT JOIN translations t ON t.key_id = k.id AND t.language_id = ?
         WHERE k.project_id = ?`,
      )
      .bind(l.id, project.id)
      .first<{ translated: number | null; reviewed: number | null; machine: number | null }>();
    const translated = row?.translated ?? 0;
    out.push({
      tag: l.tag,
      name: l.name,
      is_base: l.is_base === 1,
      total_keys: total,
      translated,
      reviewed: row?.reviewed ?? 0,
      machine: row?.machine ?? 0,
      percent: total === 0 ? 100 : Math.round((translated / total) * 100),
    });
  }
  return json({ project: project.slug, total_keys: total, languages: out });
});

// ---------- machine translation ----------

transferRoutes.post("/:slug/translate", async (c) => {
  const a = requireScope(actor(c), "translate");
  const project = await getProjectForActor(c.env.DB, a, c.req.param("slug"));
  if (!c.env.AI) throw err(503, "mt_unavailable", "Workers AI binding is not configured");

  const body = await c.req.json().catch(() => ({}));
  const langTag = reqString(body, "language", 20);
  const namespace = optString(body, "namespace", 200) || "default";
  const rawKeys = body["keys"];
  if (rawKeys != null && (!Array.isArray(rawKeys) || rawKeys.some((k) => typeof k !== "string"))) {
    throw err(400, "validation", "keys must be an array of key names (strings)", { field: "keys" });
  }
  const keysFilter = Array.isArray(rawKeys) ? (rawKeys as string[]).slice(0, 100) : null;
  let limit = 50;
  if (body["limit"] !== undefined) {
    const n = Number(body["limit"]);
    if (!Number.isInteger(n) || n < 1 || n > 100) throw err(400, "validation", "limit must be 1-100");
    limit = n;
  }

  const target = await getLanguage(c.env.DB, project.id, langTag);
  const base = await getBaseLanguage(c.env.DB, project.id);
  if (target.id === base.id) throw err(400, "validation", "Target language is the base language");

  const conds = ["k.project_id = ?", "k.namespace = ?"];
  const params: string[] = [project.id, namespace];
  if (keysFilter) {
    for (const k of keysFilter) checkKey(k);
    conds.push("k.key IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(keysFilter));
  } else {
    conds.push("(tt.text IS NULL OR tt.text = '')");
  }
  // The instance-wide daily cap on characters sent to the model (worker/limits.ts). Strings that
  // fit what is left today come first, so near the cap a long string cannot keep shorter ones out
  // of the page (SQLite's length() counts characters the way mtChars does).
  const quota = await mtQuota(c.env);
  const left = Math.max(0, quota.limit - quota.used);
  const rows = await c.env.DB
    .prepare(
      `SELECT k.id AS key_id, k.key, bt.text AS source_text
       FROM keys k
       JOIN translations bt ON bt.key_id = k.id AND bt.language_id = ?
       LEFT JOIN translations tt ON tt.key_id = k.id AND tt.language_id = ?
       WHERE ${conds.join(" AND ")} AND bt.text <> ''
       ORDER BY length(bt.text) > ?, k.id LIMIT ?`,
    )
    .bind(base.id, target.id, ...params, left, String(limit))
    .all<{ key_id: string; key: string; source_text: string }>();

  const candidates = rows.results ?? [];
  const items: { keyId: string; text: string; state: string; mt: number }[] = [];
  const failures: string[] = [];

  // take the strings that fit, reserved before the first call; the rest wait for tomorrow
  const batch: typeof candidates = [];
  const deferred: string[] = [];
  let batchChars = 0;
  for (const r of candidates) {
    const chars = mtChars(r.source_text);
    if (batchChars + chars > left) {
      deferred.push(r.key);
      continue;
    }
    batch.push(r);
    batchChars += chars;
  }
  if (candidates.length && !batch.length) throw mtQuotaExceeded(quota);
  const reservation = await reserveMt(c.env, batchChars);
  if (!reservation) throw mtQuotaExceeded(await mtQuota(c.env));

  const srcLang = base.tag.split("-")[0].toLowerCase();
  const tgtLang = target.tag.split("-")[0].toLowerCase();
  let translatedChars = 0;
  try {
    for (const r of batch) {
      try {
        const result = (await c.env.AI.run("@cf/meta/m2m100-1.2b", {
          text: r.source_text,
          source_lang: srcLang,
          target_lang: tgtLang,
        })) as { translated_text?: string };
        const text = result?.translated_text ?? "";
        if (text) {
          items.push({ keyId: r.key_id, text, state: "translated", mt: 1 });
          translatedChars += mtChars(r.source_text);
        } else {
          failures.push(r.key);
        }
      } catch (e) {
        failures.push(r.key);
        if (items.length === 0 && failures.length === 1) {
          throw err(
            502,
            "mt_unavailable",
            `Machine translation backend failed: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
    }
  } finally {
    // characters of strings that failed or came back empty go back to today's allowance
    await refundMt(c.env, reservation, batchChars - translatedChars);
  }
  await chargeWork(c, workUnits.machineTranslated(batch.length));
  // read again: other calls may have used some of today's allowance meanwhile
  const quotaAfter = await mtQuota(c.env);

  const counts = await bulkUpsertTranslations(c.env.DB, target.id, items, MACHINE);

  const remaining = await c.env.DB
    .prepare(
      `SELECT COUNT(*) AS n FROM keys k
       LEFT JOIN translations tt ON tt.key_id = k.id AND tt.language_id = ?
       JOIN translations bt ON bt.key_id = k.id AND bt.language_id = ?
       WHERE k.project_id = ? AND k.namespace = ? AND bt.text <> '' AND (tt.text IS NULL OR tt.text = '')`,
    )
    .bind(target.id, base.id, project.id, namespace)
    .first<{ n: number }>();

  const result = {
    language: target.tag,
    namespace,
    translated: counts.inserted + counts.updated,
    failed_keys: failures,
    deferred_keys: deferred,
    remaining_missing: remaining?.n ?? 0,
    mt_quota: quotaAfter,
  };
  if (result.translated > 0) {
    fireWebhooks(c.executionCtx, c.env.DB, project, "translate.completed", result);
  }
  return json(result);
});
