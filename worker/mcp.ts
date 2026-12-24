// Remote MCP server (Streamable HTTP, stateless, JSON responses) at /mcp.
//
// Every tool runs the matching /v1 route in-process with the caller's actor, so permissions,
// validation, webhooks and history behave exactly as they do for the REST API and the dashboard.
import type { Context } from "hono";
import { hasScope, internalActors, pausedKeyError, type Actor } from "./auth.ts";
import { OAUTH_SCOPES, resolveMcpActor } from "./oauth.ts";
import { chargeRequest } from "./limits.ts";
import { MOBILE_FORMATS, hasOneLanguage, isMobileFormat } from "./mobile/index.ts";
import type { Bindings, Variables } from "./types.ts";
import { VERSION, json } from "./util.ts";

type Env = { Bindings: Bindings; Variables: Variables };
export type Dispatch = (req: Request) => Promise<Response>;

export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST_PROTOCOL_VERSION = MCP_PROTOCOL_VERSIONS[0];
// A request without MCP-Protocol-Version comes from a client that predates the header.
const VERSION_WITHOUT_HEADER = "2025-03-26";

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

const INSTRUCTIONS = [
  "locodeck is a translation management system: projects hold languages, keys (grouped in namespaces, default \"default\") and one translation per key and language.",
  "Start with list_projects, then get_project for its languages and progress.",
  "Read strings with list_translations (missing: true lists keys still untranslated in the languages you pass; base_text is the source).",
  "Write with set_translations, which creates missing keys. Texts use ICU MessageFormat: keep placeholders such as {name} and plural blocks such as {count, plural, one {# item} other {# items}} intact.",
  "Check work with run_qa, and mark translations reviewed with review_translation.",
  "A tool error with code quota_exceeded means a daily limit is used up until 00:00 UTC: stop the writes it names and tell the user instead of retrying.",
].join(" ");

// ---------- JSON-RPC plumbing ----------

type JsonRpcId = string | number;
type RpcError = { code: number; message: string; data?: unknown };
type RpcResponse = { jsonrpc: "2.0"; id: JsonRpcId | null; result?: unknown; error?: RpcError };

class RpcFailure extends Error {
  constructor(public code: number, message: string, public data?: unknown) {
    super(message);
  }
}

// A tool ran but could not do what was asked: reported to the model as a tool result with
// isError, so it can correct itself (bad arguments, unknown key, missing permission, ...).
class ToolFailure extends Error {
  constructor(message: string, public data?: unknown) {
    super(message);
  }
}

const rpcError = (id: JsonRpcId | null, code: number, message: string, data?: unknown): RpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: data === undefined ? { code, message } : { code, message, data },
});

// ---------- argument schemas ----------

type Schema = {
  type: "object" | "string" | "integer" | "boolean" | "array";
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: Schema;
  enum?: unknown[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
};

// Validates the subset of JSON Schema the tools use. Returns a message the model can act on.
function validate(schema: Schema, value: unknown, path: string): string | null {
  const at = path || "arguments";
  switch (schema.type) {
    case "object": {
      if (value === null || typeof value !== "object" || Array.isArray(value)) return `${at} must be an object`;
      const obj = value as Record<string, unknown>;
      const props = schema.properties ?? {};
      for (const name of schema.required ?? []) {
        const v = Object.hasOwn(obj, name) ? obj[name] : undefined;
        if (v === undefined || v === null) return `Missing required argument: ${path ? `${path}.` : ""}${name}`;
      }
      for (const [name, v] of Object.entries(obj)) {
        // own properties only: "constructor" or "toString" are unknown arguments, not inherited schemas
        const sub = Object.hasOwn(props, name) ? props[name] : undefined;
        if (!sub) {
          if (schema.additionalProperties === false) {
            const allowed = Object.keys(props);
            return `Unknown argument: ${path ? `${path}.` : ""}${name}${allowed.length ? ` (accepted: ${allowed.join(", ")})` : ""}`;
          }
          continue;
        }
        if (v === undefined || v === null) continue;
        const problem = validate(sub, v, path ? `${path}.${name}` : name);
        if (problem) return problem;
      }
      return null;
    }
    case "string": {
      if (typeof value !== "string") return `${at} must be a string`;
      if (schema.minLength !== undefined && value.length < schema.minLength) {
        return schema.minLength === 1 ? `${at} must not be empty` : `${at} must be at least ${schema.minLength} characters`;
      }
      if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${at} is too long (max ${schema.maxLength})`;
      if (schema.enum && !schema.enum.includes(value)) return `${at} must be one of: ${schema.enum.join(", ")}`;
      return null;
    }
    case "integer": {
      if (typeof value !== "number" || !Number.isInteger(value)) return `${at} must be an integer`;
      if (schema.minimum !== undefined && value < schema.minimum) return `${at} must be at least ${schema.minimum}`;
      if (schema.maximum !== undefined && value > schema.maximum) return `${at} must be at most ${schema.maximum}`;
      return null;
    }
    case "boolean": {
      if (typeof value !== "boolean") return `${at} must be true or false`;
      if (schema.enum && !schema.enum.includes(value)) return `${at} must be ${schema.enum.join(" or ")}`;
      return null;
    }
    case "array": {
      if (!Array.isArray(value)) return `${at} must be an array`;
      if (schema.minItems !== undefined && value.length < schema.minItems) return `${at} needs at least ${schema.minItems} item(s)`;
      if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${at} has too many items (max ${schema.maxItems})`;
      for (let i = 0; i < value.length; i++) {
        const problem = schema.items ? validate(schema.items, value[i], `${at}[${i}]`) : null;
        if (problem) return problem;
      }
      return null;
    }
  }
}

// Optional arguments sent as null mean "not given".
function dropNulls(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null && v !== undefined));
}

const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const PROJECT: Schema = {
  type: "string",
  maxLength: 64,
  description: "Project slug, from list_projects. Optional when connected with a project API key.",
};
const NAMESPACE: Schema = { type: "string", maxLength: 200, description: 'Key namespace. Default: "default".' };
const LANGUAGE: Schema = {
  type: "string",
  minLength: 1,
  maxLength: 20,
  description: 'Language tag of a project language, e.g. "vi" or "pt-BR".',
};
const KEY: Schema = { type: "string", minLength: 1, maxLength: 500, description: 'Translation key, e.g. "checkout.pay_button".' };
// A cursor is base64url of the JSON pair [namespace, key] (encodeKeyCursor). JSON spends at most 6
// bytes on a character of the 200 + 500 the two may hold, so a cursor never exceeds 5,610 characters.
const CURSOR: Schema = { type: "string", maxLength: 6000, description: "next_cursor from the previous page." };
const FORMAT: Schema = {
  type: "string",
  enum: ["json", "flat-json", "csv", "po", "xliff", ...MOBILE_FORMATS],
  description:
    "File format: json (nested), flat-json (key -> text), csv (key,text), po (gettext), xliff (1.2), android-xml (strings.xml), ios-strings (.strings), xcstrings (Xcode string catalog) or arb (Flutter).",
};

// ---------- tool runtime ----------

// clientIp: the caller's address, passed on to the API calls a tool makes so they count against
// the caller's rate limit allowance (worker/limits.ts)
type ToolCtx = { actor: Actor; origin: string; dispatch: Dispatch; db: D1Database; clientIp: string | null };
type Args = Record<string, any>;

type Tool = {
  name: string;
  title: string;
  description: string;
  scope: "read" | "write" | "translate";
  userOnly?: boolean;
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  inputSchema: Schema;
  run: (ctx: ToolCtx, args: Args) => Promise<Record<string, unknown>>;
};

// One URL path segment. Encoding keeps "/" inside the value; "." and ".." would be resolved
// away by URL parsing and reach a different route, so they are refused.
function seg(value: string): string {
  if (value === "" || value === "." || value === "..") throw new ToolFailure(`Invalid name: '${value}'`);
  return encodeURIComponent(value);
}

async function call(
  ctx: ToolCtx,
  method: string,
  path: string,
  opts: { query?: Record<string, unknown>; body?: unknown } = {},
): Promise<{ payload: any; contentType: string }> {
  const url = new URL(path, ctx.origin);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const headers: Record<string, string> = {};
  if (ctx.clientIp) headers["cf-connecting-ip"] = ctx.clientIp;
  const init: RequestInit = { method, headers };
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  }
  const req = new Request(url, init);
  internalActors.set(req, ctx.actor);
  const res = await ctx.dispatch(req);
  const contentType = res.headers.get("content-type") ?? "";
  const text = await res.text();
  let payload: any = text;
  if (contentType.includes("application/json")) {
    try {
      payload = JSON.parse(text);
    } catch {
      /* keep the text */
    }
  }
  if (!res.ok) {
    const e = payload?.error;
    const message = typeof e?.message === "string" ? e.message : `Request failed with HTTP ${res.status}`;
    throw new ToolFailure(e?.code ? `${message} (${e.code})` : message, { status: res.status, error: e ?? payload });
  }
  return { payload, contentType };
}

async function api(ctx: ToolCtx, method: string, path: string, opts?: { query?: Record<string, unknown>; body?: unknown }) {
  return (await call(ctx, method, path, opts)).payload;
}

// A project API key works on its own project only, so the slug can be implied.
async function projectPath(ctx: ToolCtx, args: Args): Promise<string> {
  const given: string | undefined = args.project;
  if (ctx.actor.type === "api_key") {
    const row = await ctx.db
      .prepare("SELECT slug FROM projects WHERE id = ?")
      .bind(ctx.actor.projectId)
      .first<{ slug: string }>();
    if (!row) throw new ToolFailure("The project of this API key no longer exists");
    if (given && given !== row.slug) throw new ToolFailure(`This API key works only with project '${row.slug}'`);
    return `/v1/projects/${seg(row.slug)}`;
  }
  if (!given) throw new ToolFailure("project is required: pass a project slug (call list_projects to see them)");
  return `/v1/projects/${seg(given)}`;
}

// ---------- tools ----------

const read = { readOnlyHint: true, openWorldHint: false };

const TOOLS: Tool[] = [
  {
    name: "list_projects",
    title: "List projects",
    description: "List the translation projects you can access, with their slugs. Other tools take a project slug.",
    scope: "read",
    annotations: read,
    inputSchema: obj({}),
    async run(ctx) {
      if (ctx.actor.type === "api_key") {
        const p = await api(ctx, "GET", await projectPath(ctx, {}));
        return { data: [{ id: p.id, slug: p.slug, name: p.name }] };
      }
      return api(ctx, "GET", "/v1/projects");
    },
  },
  {
    name: "get_project",
    title: "Get project",
    description:
      "Show a project: its languages (the base language first) with translation progress per language, key count and whether automatic machine translation is on.",
    scope: "read",
    annotations: read,
    inputSchema: obj({ project: PROJECT }),
    async run(ctx, a) {
      const path = await projectPath(ctx, a);
      const project = await api(ctx, "GET", path);
      const stats = await api(ctx, "GET", `${path}/stats`);
      return {
        id: project.id,
        slug: project.slug,
        name: project.name,
        auto_mt: project.auto_mt,
        key_count: project.key_count,
        languages: stats.languages,
      };
    },
  },
  {
    name: "create_project",
    title: "Create project",
    description: "Create a translation project. Its base language (the source strings) defaults to en.",
    scope: "write",
    userOnly: true,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: obj(
      {
        name: { type: "string", minLength: 1, maxLength: 200, description: "Display name." },
        slug: { type: "string", maxLength: 64, description: "URL slug (lowercase letters, digits, hyphens). Derived from the name when omitted." },
        base_language: { type: "string", maxLength: 20, description: 'Language tag of the source strings. Default: "en".' },
      },
      ["name"],
    ),
    async run(ctx, a) {
      return api(ctx, "POST", "/v1/projects", { body: { name: a.name, slug: a.slug, base_language: a.base_language } });
    },
  },
  {
    name: "update_project",
    title: "Update project",
    description: "Rename a project, or turn automatic machine translation of new base-language strings on or off.",
    scope: "write",
    userOnly: true,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: obj({
      project: PROJECT,
      name: { type: "string", minLength: 1, maxLength: 200, description: "New display name." },
      auto_mt: {
        type: "boolean",
        description:
          "Fill other languages by machine translation when a base-language string changes. Turning it on needs the translate scope.",
      },
    }),
    async run(ctx, a) {
      return api(ctx, "PATCH", await projectPath(ctx, a), { body: { name: a.name, auto_mt: a.auto_mt } });
    },
  },
  {
    name: "add_language",
    title: "Add language",
    description: "Add a target language to a project.",
    scope: "write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: obj(
      {
        project: PROJECT,
        tag: { type: "string", minLength: 2, maxLength: 20, description: 'BCP 47 tag, e.g. "fr", "pt-BR", "zh-Hant".' },
        name: { type: "string", maxLength: 100, description: 'Display name, e.g. "French". Defaults to the tag.' },
      },
      ["tag"],
    ),
    async run(ctx, a) {
      return api(ctx, "POST", `${await projectPath(ctx, a)}/languages`, { body: { tag: a.tag, name: a.name } });
    },
  },
  {
    name: "list_translations",
    title: "List translations",
    description:
      "List keys with their base text and translations side by side, 50 per page by default. Filter by namespace, key text, state, or only keys still missing a translation. Pass next_cursor back as cursor for the next page.",
    scope: "read",
    annotations: read,
    inputSchema: obj({
      project: PROJECT,
      languages: {
        type: "array",
        minItems: 1,
        maxItems: 10,
        items: { type: "string", minLength: 1, maxLength: 20 },
        description: "Language tags to include (1-10). Default: every non-base language, up to 10.",
      },
      missing: { type: "boolean", description: "Only keys whose translation is empty in at least one of the languages." },
      state: {
        type: "string",
        enum: ["untranslated", "translated", "reviewed"],
        description: "Only keys with this state in at least one of the languages.",
      },
      q: { type: "string", maxLength: 200, description: "Substring of the key name." },
      namespace: NAMESPACE,
      limit: { type: "integer", minimum: 1, maximum: 200, description: "Page size (default 50)." },
      cursor: CURSOR,
    }),
    async run(ctx, a) {
      const path = await projectPath(ctx, a);
      let languages: string[] = a.languages ?? [];
      if (!languages.length) {
        const project = await api(ctx, "GET", path);
        const all = (project.languages ?? []) as { tag: string; is_base: boolean }[];
        const targets = all.filter((l) => !l.is_base).map((l) => l.tag);
        languages = (targets.length ? targets : all.map((l) => l.tag)).slice(0, 10);
      }
      return api(ctx, "GET", `${path}/translations/matrix`, {
        query: {
          languages: languages.join(","),
          missing: a.missing ? "1" : undefined,
          state: a.state,
          q: a.q,
          namespace: a.namespace,
          limit: a.limit,
          cursor: a.cursor,
        },
      });
    },
  },
  {
    name: "set_translations",
    title: "Set translations",
    description:
      "Create or update translations in bulk: up to 500 items in at most 10 language and namespace combinations. Keys that do not exist yet are created. A changed text becomes 'translated'; an unchanged one keeps its state, so approvals survive. An empty text clears the translation. Everything is written in one transaction: when the call fails, nothing is written. When the project translates automatically and you have the translate scope, changed base-language texts are machine translated in the background into the languages where their translation is empty, at most 40 model calls per call, one per empty translation; auto_mt.skipped_keys counts the keys left for machine_translate.",
    scope: "write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: obj(
      {
        project: PROJECT,
        language: { ...LANGUAGE, description: "Default language for items that do not name one." },
        namespace: { ...NAMESPACE, description: 'Default namespace for items that do not name one. Default: "default".' },
        items: {
          type: "array",
          minItems: 1,
          maxItems: 500,
          description: "Translations to write.",
          items: obj(
            {
              key: KEY,
              text: { type: "string", maxLength: 100000, description: "Translated text (ICU MessageFormat)." },
              language: LANGUAGE,
              namespace: NAMESPACE,
            },
            ["key", "text"],
          ),
        },
      },
      ["items"],
    ),
    async run(ctx, a) {
      const path = await projectPath(ctx, a);
      const items = (a.items as Args[]).map((item, i) => {
        const language = item.language ?? a.language;
        if (!language) throw new ToolFailure(`items[${i}] has no language and no default language was given`);
        return { key: item.key, text: item.text, language, namespace: item.namespace || a.namespace || "default" };
      });
      // one request for every language and namespace, so the work fits the D1 queries a request
      // may make on the Workers Free plan
      return api(ctx, "PUT", `${path}/translations/batch`, { body: { items } });
    },
  },
  {
    name: "update_key",
    title: "Update key",
    description: "Rename a key, move it to another namespace, or set its description (context shown to translators).",
    scope: "write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: obj(
      {
        project: PROJECT,
        key: KEY,
        namespace: NAMESPACE,
        new_key: { ...KEY, description: "New key name." },
        new_namespace: { type: "string", minLength: 1, maxLength: 200, description: "Namespace to move the key to." },
        description: { type: "string", maxLength: 1000, description: "Context for translators: where the string appears, length limits, tone." },
      },
      ["key"],
    ),
    async run(ctx, a) {
      if (a.new_key === undefined && a.new_namespace === undefined && a.description === undefined) {
        throw new ToolFailure("Nothing to change: pass new_key, new_namespace or description");
      }
      return api(ctx, "PATCH", `${await projectPath(ctx, a)}/keys/${seg(a.key)}`, {
        query: { namespace: a.namespace },
        body: { key: a.new_key, namespace: a.new_namespace, description: a.description },
      });
    },
  },
  {
    name: "delete_key",
    title: "Delete key",
    description: "Delete a key with all its translations, history and screenshots. This cannot be undone.",
    scope: "write",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: obj(
      {
        project: PROJECT,
        key: KEY,
        namespace: NAMESPACE,
        confirm: { type: "boolean", enum: [true], description: "Must be true: deleting cannot be undone." },
      },
      ["key", "confirm"],
    ),
    async run(ctx, a) {
      return api(ctx, "DELETE", `${await projectPath(ctx, a)}/keys/${seg(a.key)}`, { query: { namespace: a.namespace } });
    },
  },
  {
    name: "machine_translate",
    title: "Machine translate",
    description:
      "Fill translations of one language by machine translation from the base language. Without keys it fills up to `limit` keys that are still empty; with keys it (re)translates those keys. Results are marked as machine translations for review. failed_keys lists keys the model gave no answer for, or one with broken braces or plurals: nothing is stored for them and they would fail again, so write them with set_translations. The instance caps the characters sent to the model per UTC day: the result's mt_quota shows the limit and what is used, deferred_keys lists keys left for after the reset, and a quota_exceeded error means nothing fits until 00:00 UTC. On an instance with plans, each string also costs the project owner's AI credits, one per word of its source text: credits shows what is left, deferred_keys also lists keys the credits did not cover, and a plan_limit error means the credits cover none.",
    scope: "translate",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: obj(
      {
        project: PROJECT,
        language: LANGUAGE,
        namespace: NAMESPACE,
        keys: { type: "array", minItems: 1, maxItems: 100, items: KEY, description: "Keys to translate. Default: keys still empty." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum keys to translate (default 50)." },
      },
      ["language"],
    ),
    async run(ctx, a) {
      return api(ctx, "POST", `${await projectPath(ctx, a)}/translate`, {
        body: { language: a.language, namespace: a.namespace, keys: a.keys, limit: a.limit },
      });
    },
  },
  {
    name: "review_translation",
    title: "Review translation",
    description: "Approve a translation (state becomes 'reviewed') or send it back (state becomes 'translated').",
    scope: "write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: obj(
      {
        project: PROJECT,
        key: KEY,
        language: LANGUAGE,
        namespace: NAMESPACE,
        action: { type: "string", enum: ["approve", "reject"], description: "approve or reject." },
      },
      ["key", "language", "action"],
    ),
    async run(ctx, a) {
      return api(ctx, "POST", `${await projectPath(ctx, a)}/translations/review`, {
        body: { key: a.key, language: a.language, namespace: a.namespace, action: a.action },
      });
    },
  },
  {
    name: "run_qa",
    title: "Run QA checks",
    description:
      "Check one language against the base language: empty translations, missing or extra placeholders, plurals and braces that no app can read, plural forms the language needs and the text lacks, plural forms that no language has, trailing whitespace that differs from the source, and unusually long text.",
    scope: "read",
    annotations: read,
    inputSchema: obj(
      {
        project: PROJECT,
        language: LANGUAGE,
        namespace: NAMESPACE,
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Maximum issues to return (default 50)." },
      },
      ["language"],
    ),
    async run(ctx, a) {
      return api(ctx, "GET", `${await projectPath(ctx, a)}/qa`, {
        query: { language: a.language, namespace: a.namespace, limit: a.limit },
      });
    },
  },
  {
    name: "import_translations",
    title: "Import translations",
    description:
      "Import a translation file for one language (at most 2000 entries). Keys that do not exist yet are created. Texts that differ from the file are overwritten, unless only_missing is true. For the files of phone apps (android-xml, ios-strings, xcstrings, arb), left_out names the strings that could not be read, with the reason; for po and xliff, the entries that are not translated yet (fuzzy, or without a target).",
    scope: "write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: obj(
      {
        project: PROJECT,
        language: LANGUAGE,
        format: FORMAT,
        data: { type: "string", minLength: 1, maxLength: 2_000_000, description: "File content." },
        namespace: NAMESPACE,
        only_missing: {
          type: "boolean",
          description: "true writes only texts that are missing or empty and keeps every other one, such as a translator's edit. Default: false.",
        },
      },
      ["language", "format", "data"],
    ),
    async run(ctx, a) {
      return api(ctx, "POST", `${await projectPath(ctx, a)}/import`, {
        body: { language: a.language, format: a.format, data: a.data, namespace: a.namespace, only_missing: a.only_missing },
      });
    },
  },
  {
    name: "export_translations",
    title: "Export translations",
    description:
      "Export the non-empty translations of one language as a file (returned as text in `content`). For the files of phone apps (android-xml, ios-strings, xcstrings, arb), pass the file the app has now as data: only the texts that differ change in it, and left_out names the strings the format cannot hold.",
    scope: "read",
    annotations: read,
    inputSchema: obj({
      project: PROJECT,
      language: { ...LANGUAGE, description: `${LANGUAGE.description} Required, except for xcstrings, which holds every language.` },
      format: FORMAT,
      namespace: NAMESPACE,
      data: {
        type: "string",
        maxLength: 2_000_000,
        description: "The app's current file, for android-xml, ios-strings, xcstrings and arb. Without it a new file is written.",
      },
    }),
    async run(ctx, a) {
      const format = a.format ?? "json";
      if (!a.language && hasOneLanguage(format)) throw new ToolFailure("Missing required argument: language");
      if (isMobileFormat(format)) {
        const { data, ...rest } = await api(ctx, "POST", `${await projectPath(ctx, a)}/export`, {
          body: { language: a.language, format, namespace: a.namespace, data: a.data },
        });
        return { ...rest, content: data };
      }
      if (a.data) throw new ToolFailure(`A file of format ${format} is written anew: leave out data`);
      const { payload } = await call(ctx, "GET", `${await projectPath(ctx, a)}/export`, {
        query: { language: a.language, format, namespace: a.namespace },
      });
      return {
        language: a.language,
        format,
        namespace: a.namespace ?? null,
        content: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2),
      };
    },
  },
  {
    name: "get_translation_history",
    title: "Get translation history",
    description: "Show who changed a translation and when, newest first, with old and new text.",
    scope: "read",
    annotations: read,
    inputSchema: obj({ project: PROJECT, key: KEY, language: LANGUAGE, namespace: NAMESPACE }, ["key", "language"]),
    async run(ctx, a) {
      return api(ctx, "GET", `${await projectPath(ctx, a)}/translations/history`, {
        query: { key: a.key, language: a.language, namespace: a.namespace },
      });
    },
  },
];

export const TOOL_NAMES = TOOLS.map((t) => t.name);

function visibleTools(actor: Actor): Tool[] {
  return TOOLS.filter((t) => hasScope(actor, t.scope) && !(t.userOnly && actor.type !== "user"));
}

function describeTool(t: Tool) {
  return { name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { title: t.title, ...t.annotations } };
}

async function callTool(ctx: ToolCtx, params: Record<string, unknown>) {
  const name = params.name;
  if (typeof name !== "string") throw new RpcFailure(INVALID_PARAMS, "params.name must be a string");
  const tool = visibleTools(ctx.actor).find((t) => t.name === name);
  if (!tool) throw new RpcFailure(INVALID_PARAMS, `Unknown tool: ${name}`);
  const raw = params.arguments ?? {};
  const fail = (message: string) => ({ content: [{ type: "text", text: message }], isError: true });
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return fail("arguments must be an object");
  const args = dropNulls(raw as Record<string, unknown>);
  const problem = validate(tool.inputSchema, args, "");
  if (problem) return fail(problem);
  try {
    const out = await tool.run(ctx, args);
    return { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out };
  } catch (e) {
    if (e instanceof ToolFailure) return fail(e.message);
    throw e;
  }
}

async function handleMessage(ctx: ToolCtx, msg: unknown): Promise<RpcResponse | null> {
  if (msg === null || typeof msg !== "object" || Array.isArray(msg)) {
    return rpcError(null, INVALID_REQUEST, "Invalid request: expected a JSON-RPC 2.0 object");
  }
  const m = msg as Record<string, unknown>;
  const rawId = m.id;
  const id: JsonRpcId | null = typeof rawId === "string" || typeof rawId === "number" ? rawId : null;
  if (m.jsonrpc !== "2.0") return rpcError(id, INVALID_REQUEST, 'Invalid request: jsonrpc must be "2.0"');
  // responses to server requests and notifications need no answer
  if (m.method === undefined) return null;
  if (typeof m.method !== "string") return rpcError(id, INVALID_REQUEST, "Invalid request: method must be a string");
  if (rawId === undefined) return null;
  if (id === null) return rpcError(null, INVALID_REQUEST, "Invalid request: id must be a string or number");
  const params = m.params ?? {};
  if (params === null || typeof params !== "object" || Array.isArray(params)) {
    return rpcError(id, INVALID_PARAMS, "params must be an object");
  }
  const p = params as Record<string, unknown>;
  try {
    let result: unknown;
    switch (m.method) {
      case "initialize": {
        const asked = typeof p.protocolVersion === "string" ? p.protocolVersion : "";
        result = {
          protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "locodeck", title: "locodeck", version: VERSION, websiteUrl: ctx.origin },
          instructions: INSTRUCTIONS,
        };
        break;
      }
      case "ping":
        result = {};
        break;
      case "tools/list":
        result = { tools: visibleTools(ctx.actor).map(describeTool) };
        break;
      case "tools/call":
        result = await callTool(ctx, p);
        break;
      // not offered (see capabilities), answered empty for clients that list them anyway
      case "resources/list":
        result = { resources: [] };
        break;
      case "resources/templates/list":
        result = { resourceTemplates: [] };
        break;
      case "prompts/list":
        result = { prompts: [] };
        break;
      default:
        return rpcError(id, METHOD_NOT_FOUND, `Method not found: ${m.method}`);
    }
    return { jsonrpc: "2.0", id, result };
  } catch (e) {
    if (e instanceof RpcFailure) return rpcError(id, e.code, e.message, e.data);
    console.error(JSON.stringify({ level: "error", where: "mcp", method: m.method, message: e instanceof Error ? e.message : String(e) }));
    return rpcError(id, INTERNAL_ERROR, "Internal error");
  }
}

// ---------- HTTP transport ----------

function unauthorized(origin: string, tokenPresented: boolean): Response {
  const params = [
    ...(tokenPresented ? ['error="invalid_token"', 'error_description="The token is invalid, expired or revoked"'] : []),
    `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
    `scope="${OAUTH_SCOPES.join(" ")}"`,
  ];
  const res = json(
    {
      error: {
        code: "unauthorized",
        message: "Connect with OAuth, or send a locodeck personal access token or project API key as a Bearer token",
      },
    },
    401,
  );
  res.headers.set("www-authenticate", `Bearer ${params.join(", ")}`);
  return res;
}

export async function handleMcp(c: Context<Env>, dispatch: Dispatch): Promise<Response> {
  const origin = new URL(c.req.url).origin;
  const authHeader = c.req.header("authorization") ?? null;
  const actor = await resolveMcpActor(c.env, authHeader, origin, (p) => {
    try {
      c.executionCtx.waitUntil(p);
    } catch {
      /* no execution context (in-process callers): the update still runs, unawaited */
    }
  });
  // One unit per request, per caller (or per client address without valid credentials). The API
  // calls a tool makes count on their own, at the cost of the same REST calls.
  await chargeRequest(c, actor, 1);
  if (!actor) return unauthorized(origin, !!authHeader && /^bearer\s+\S/i.test(authHeader));
  // a project API key whose creator has no access to the project now, refused as on /v1
  const paused = pausedKeyError(actor);
  if (paused) throw paused;

  if (c.req.method !== "POST") {
    // stateless server: no server-to-client stream (GET) and no sessions to end (DELETE)
    const res = json(
      { error: { code: "method_not_allowed", message: "This MCP endpoint takes JSON-RPC over POST; it has no event stream or sessions" } },
      405,
    );
    res.headers.set("allow", "POST, OPTIONS");
    return res;
  }

  const headerVersion = c.req.header("mcp-protocol-version");
  if (headerVersion && !MCP_PROTOCOL_VERSIONS.includes(headerVersion)) {
    return json(
      rpcError(null, INVALID_REQUEST, `Unsupported MCP-Protocol-Version: ${headerVersion} (supported: ${MCP_PROTOCOL_VERSIONS.join(", ")})`),
      400,
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(await c.req.text());
  } catch {
    return json(rpcError(null, PARSE_ERROR, "Parse error: the body is not valid JSON"), 400);
  }

  const batch = Array.isArray(body);
  if (batch) {
    // JSON-RPC batching existed only in protocol version 2025-03-26
    if ((headerVersion ?? VERSION_WITHOUT_HEADER) !== "2025-03-26") {
      return json(rpcError(null, INVALID_REQUEST, "JSON-RPC batches are not supported in this protocol version"), 400);
    }
    if ((body as unknown[]).length === 0) return json(rpcError(null, INVALID_REQUEST, "Empty batch"), 400);
    if ((body as unknown[]).length > 50) return json(rpcError(null, INVALID_REQUEST, "Batch too large (max 50)"), 400);
  }

  const ctx: ToolCtx = { actor, origin, dispatch, db: c.env.DB, clientIp: c.req.header("cf-connecting-ip") ?? null };
  const responses: RpcResponse[] = [];
  for (const msg of batch ? (body as unknown[]) : [body]) {
    const r = await handleMessage(ctx, msg);
    if (r) responses.push(r);
  }
  if (!responses.length) return new Response(null, { status: 202 });
  return json(batch ? responses : responses[0]);
}
