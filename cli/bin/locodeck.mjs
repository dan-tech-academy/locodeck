#!/usr/bin/env node
// locodeck CLI — zero-dependency, agent-friendly (all commands support --json, no interactive prompts)
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, basename } from "node:path";

const VERSION = "0.2.0";
// The Worker rewrites this line when it serves the CLI, so a downloaded copy defaults to its instance.
const DEFAULT_BASE_URL = "https://locodeck.dan-tran.workers.dev";
const CONFIG_DIR = join(homedir(), ".locodeck");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");
const LINK_FILE = ".locodeck.json";
// longest wait for one MCP message forwarded by `locodeck mcp` (machine translation can be slow)
const MCP_REQUEST_TIMEOUT_MS = 300_000;

// ---------- arg parsing ----------

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        flags[a.slice(2)] = argv[++i];
      } else {
        flags[a.slice(2)] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

// ---------- output ----------

const die = (msg, code = 1, jsonMode = false, extra = {}) => {
  if (jsonMode) {
    process.stdout.write(JSON.stringify({ error: { code: extra.code || "error", message: msg } }) + "\n");
  } else {
    process.stderr.write(`error: ${msg}\n`);
  }
  process.exit(code);
};

const out = (data, jsonMode) => {
  if (jsonMode) {
    process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  }
  return data;
};

function printTable(rows, columns) {
  if (rows.length === 0) {
    process.stdout.write("(empty)\n");
    return;
  }
  const widths = columns.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? "").length)));
  const line = (cols) => cols.map((v, i) => String(v ?? "").padEnd(widths[i])).join("  ").trimEnd();
  process.stdout.write(line(columns) + "\n");
  process.stdout.write(widths.map((w) => "-".repeat(w)).join("  ") + "\n");
  for (const r of rows) process.stdout.write(line(columns.map((c) => r[c])) + "\n");
}

// ---------- config & link ----------

function loadConfig() {
  if (!existsSync(CONFIG_FILE)) return {};
  try {
    return JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    return {};
  }
}

function saveConfig(cfg) {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
}

function loadLink() {
  if (!existsSync(LINK_FILE)) return null;
  try {
    return JSON.parse(readFileSync(LINK_FILE, "utf8"));
  } catch {
    return null;
  }
}

// ---------- http ----------

async function call(method, path, { token, body, baseUrl, raw = false, jsonMode }) {
  const url = `${baseUrl}${path}`;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    die(`cannot reach ${baseUrl}: ${e.message}`, 1, jsonMode, { code: "network" });
  }
  if (raw) {
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      die(j?.error?.message || `HTTP ${res.status}`, 1, jsonMode, { code: j?.error?.code || "http" });
    }
    return res.text();
  }
  const j = await res.json().catch(() => null);
  if (!res.ok) {
    die(j?.error?.message || `HTTP ${res.status}`, 1, jsonMode, { code: j?.error?.code || "http" });
  }
  return j;
}

function resolveAuth(flags) {
  const jsonMode = !!flags.json;
  const baseUrl = flags["base-url"] || process.env.LOCODECK_BASE_URL || loadConfig().base_url || DEFAULT_BASE_URL;
  const apiKey = flags["api-key"] || process.env.LOCODECK_API_KEY;
  const token = apiKey || flags.token || loadConfig().token;
  if (!token) {
    die("not authenticated: run `locodeck login` or set LOCODECK_API_KEY", 1, jsonMode, { code: "unauthorized" });
  }
  return { token, baseUrl };
}

function resolveProject(flags, jsonMode) {
  const project = flags.project || process.env.LOCODECK_PROJECT || loadLink()?.project;
  if (!project) die("no project: pass --project or run `locodeck init` in this directory", 2, jsonMode);
  return project;
}

// ---------- file format helpers ----------

function readEntries(file, format) {
  const content = readFileSync(file, "utf8");
  if (format === "json" || format === "flat-json" || file.endsWith(".json")) {
    const obj = JSON.parse(content);
    return { format: file.endsWith(".json") && format !== "flat-json" ? "json" : format, data: obj };
  }
  if (format === "csv" || file.endsWith(".csv")) return { format: "csv", data: content };
  if (format === "po" || file.endsWith(".po")) return { format: "po", data: content };
  if (format === "xliff" || file.endsWith(".xlf") || file.endsWith(".xliff")) return { format: "xliff", data: content };
  die(`cannot detect format of ${file} (use --format)`);
}

function langFromFilename(file) {
  const m = basename(file).match(/^([a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*)\.[a-z]+$/);
  return m ? m[1] : null;
}

// ---------- commands ----------

const commands = {};

commands.login = async ({ flags, jsonMode }) => {
  const baseUrl = flags["base-url"] || process.env.LOCODECK_BASE_URL || DEFAULT_BASE_URL;
  let token = flags.token;
  if (!token) {
    const email = flags.email;
    const password = flags.password;
    if (!email || !password) die("usage: locodeck login --email <email> --password <password> | --token <pat>", 2, jsonMode);
    const res = await call("POST", "/v1/auth/login", { body: { email, password }, baseUrl, jsonMode });
    token = res.token;
    saveConfig({ base_url: baseUrl, token });
    if (!jsonMode) process.stdout.write(`logged in as ${res.user.email}\n`);
    out({ user: res.user }, jsonMode);
    return;
  }
  saveConfig({ base_url: baseUrl, token });
  const me = await call("GET", "/v1/me", { token, baseUrl, jsonMode });
  if (!jsonMode) process.stdout.write(`logged in as ${me.user.email}\n`);
  out({ user: me.user }, jsonMode);
};

commands.logout = async ({ flags, jsonMode }) => {
  const cfg = loadConfig();
  if (cfg.token) {
    await call("POST", "/v1/auth/logout", { token: cfg.token, baseUrl: cfg.base_url, jsonMode }).catch(() => {});
  }
  saveConfig({});
  if (!jsonMode) process.stdout.write("logged out\n");
  out({ ok: true }, jsonMode);
};

commands.whoami = async ({ flags, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const me = await call("GET", "/v1/me", { token, baseUrl, jsonMode });
  if (!jsonMode) process.stdout.write(`${me.user.email} (${me.user.name}) on ${baseUrl}\n`);
  out(me, jsonMode);
};

commands.projects = async ({ flags, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const res = await call("GET", "/v1/projects", { token, baseUrl, jsonMode });
  if (jsonMode) return out(res, jsonMode);
  printTable(res.data, ["slug", "name", "created_at"]);
};

commands.init = async ({ flags, jsonMode }) => {
  const project = flags.project;
  if (!project) die("usage: locodeck init --project <slug>", 2, jsonMode);
  const { token, baseUrl } = resolveAuth(flags);
  await call("GET", `/v1/projects/${encodeURIComponent(project)}`, { token, baseUrl, jsonMode });
  const link = {
    project,
    base_url: baseUrl,
    namespace: flags.namespace || "default",
    format: flags.format || "json",
    dir: flags.dir || "locales",
  };
  writeFileSync(LINK_FILE, JSON.stringify(link, null, 2) + "\n");
  if (!jsonMode) process.stdout.write(`linked ${process.cwd()} to project '${project}' (${LINK_FILE})\n`);
  out(link, jsonMode);
};

commands.pull = async ({ flags, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const link = loadLink() || {};
  const project = resolveProject(flags, jsonMode);
  const format = flags.format || link.format || "json";
  const dir = flags.dir || link.dir || "locales";
  const namespace = flags.namespace || link.namespace || "default";

  let languages;
  if (flags.lang) {
    languages = String(flags.lang).split(",");
  } else {
    const res = await call("GET", `/v1/projects/${encodeURIComponent(project)}/languages`, { token, baseUrl, jsonMode });
    languages = res.data.map((l) => l.tag);
  }

  mkdirSync(dir, { recursive: true });
  const written = [];
  for (const lang of languages) {
    const ext = format === "json" || format === "flat-json" ? "json" : format === "xliff" ? "xlf" : format;
    const text = await call(
      "GET",
      `/v1/projects/${encodeURIComponent(project)}/export?language=${encodeURIComponent(lang)}&format=${format}&namespace=${encodeURIComponent(namespace)}`,
      { token, baseUrl, raw: true, jsonMode },
    );
    const file = join(dir, `${lang}.${ext}`);
    writeFileSync(file, text);
    written.push({ language: lang, file, bytes: text.length });
  }
  if (!jsonMode) for (const w of written) process.stdout.write(`wrote ${w.file} (${w.bytes} bytes)\n`);
  out({ project, written }, jsonMode);
};

commands.push = async ({ flags, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const link = loadLink() || {};
  const project = resolveProject(flags, jsonMode);
  const format = flags.format || link.format || "json";
  const dir = flags.dir || link.dir || "locales";
  const namespace = flags.namespace || link.namespace || "default";

  let files = [];
  if (flags.file) {
    const lang = flags.lang || langFromFilename(flags.file);
    if (!lang) die("cannot detect language from filename; pass --lang", 2, jsonMode);
    files.push({ file: flags.file, lang });
  } else {
    if (!existsSync(dir)) die(`directory '${dir}' does not exist`, 2, jsonMode);
    for (const f of readdirSync(dir)) {
      const lang = langFromFilename(f);
      if (lang) files.push({ file: join(dir, f), lang });
    }
    if (files.length === 0) die(`no locale files found in '${dir}'`, 2, jsonMode);
  }

  const results = [];
  for (const { file, lang } of files) {
    const parsed = readEntries(file, format);
    const res = await call("POST", `/v1/projects/${encodeURIComponent(project)}/import`, {
      token,
      baseUrl,
      jsonMode,
      body: { language: lang, format: parsed.format, namespace, data: parsed.data },
    });
    results.push({ language: lang, file, ...res });
    if (!jsonMode) {
      process.stdout.write(
        `${lang}: ${res.total_entries} entries, ${res.created_keys} new keys, ${res.inserted} inserted, ${res.updated} updated, ${res.unchanged} unchanged\n`,
      );
    }
  }
  out({ project, results }, jsonMode);
};

commands.keys = async ({ flags, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const link = loadLink() || {};
  const namespace = flags.namespace || link.namespace;
  let cursor = null;
  const all = [];
  do {
    const qs = new URLSearchParams();
    if (namespace) qs.set("namespace", namespace);
    if (flags.q) qs.set("q", flags.q);
    qs.set("limit", "200");
    if (cursor) qs.set("cursor", cursor);
    const res = await call("GET", `/v1/projects/${encodeURIComponent(project)}/keys?${qs}`, { token, baseUrl, jsonMode });
    all.push(...res.data);
    cursor = res.next_cursor;
  } while (cursor);
  if (jsonMode) return out({ data: all }, jsonMode);
  printTable(all, ["namespace", "key", "description"]);
};

commands.stats = async ({ flags, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const res = await call("GET", `/v1/projects/${encodeURIComponent(project)}/stats`, { token, baseUrl, jsonMode });
  if (jsonMode) return out(res, jsonMode);
  printTable(res.languages, ["tag", "translated", "total_keys", "percent", "reviewed", "machine"]);
};

commands.translate = async ({ flags, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const lang = flags.lang;
  if (!lang) die("usage: locodeck translate --lang <tag> [--namespace ns]", 2, jsonMode);
  const link = loadLink() || {};
  const namespace = flags.namespace || link.namespace || "default";

  let total = 0;
  let rounds = 0;
  for (;;) {
    const res = await call("POST", `/v1/projects/${encodeURIComponent(project)}/translate`, {
      token,
      baseUrl,
      jsonMode,
      body: { language: lang, namespace, limit: 100 },
    });
    total += res.translated;
    rounds++;
    if (res.remaining_missing === 0 || res.translated === 0 || rounds >= 50) {
      out({ language: lang, namespace, translated: total, remaining_missing: res.remaining_missing, failed_keys: res.failed_keys }, jsonMode);
      if (!jsonMode) {
        process.stdout.write(
          `${lang}: ${total} translated, ${res.remaining_missing} still missing\n`,
        );
      }
      return;
    }
  }
};

commands.qa = async ({ flags, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const lang = flags.lang;
  if (!lang) die("usage: locodeck qa --lang <tag> [--namespace ns]", 2, jsonMode);
  const link = loadLink() || {};
  const namespace = flags.namespace || link.namespace;
  const qs =
    `?language=${encodeURIComponent(lang)}` +
    (namespace ? `&namespace=${encodeURIComponent(namespace)}` : "");
  const res = await call("GET", `/v1/projects/${encodeURIComponent(project)}/qa${qs}`, { token, baseUrl, jsonMode });
  if (jsonMode) return out(res, jsonMode);
  if (res.data.length === 0) {
    process.stdout.write(`no issues for ${lang}\n`);
    return;
  }
  for (const row of res.data) {
    process.stdout.write(`${row.key} [${row.language}]\n`);
    for (const i of row.issues) process.stdout.write(`  ${i.code}: ${i.detail}\n`);
  }
};

commands.settings = async ({ flags, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const autoMt = flags["auto-mt"];
  if (autoMt === undefined) die("usage: locodeck settings --auto-mt on|off", 2, jsonMode);
  const val = autoMt === true || autoMt === "on" || autoMt === "true";
  await call("PATCH", `/v1/projects/${encodeURIComponent(project)}`, {
    token,
    baseUrl,
    jsonMode,
    body: { auto_mt: val },
  });
  if (!jsonMode) process.stdout.write(`auto-mt ${val ? "on" : "off"} for ${project}\n`);
  out({ project, auto_mt: val }, jsonMode);
};

commands.set = async ({ flags, jsonMode, positional }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const key = positional[0];
  const lang = flags.lang;
  const text = flags.text;
  if (!key || !lang || text === undefined) {
    die("usage: locodeck set <key> --lang <tag> --text <text> [--namespace ns] [--state translated|reviewed]", 2, jsonMode);
  }
  const link = loadLink() || {};
  const namespace = flags.namespace || link.namespace || "default";
  const body = { namespace, key, language: lang, text };
  if (flags.state) body.state = flags.state;
  const res = await call("PUT", `/v1/projects/${encodeURIComponent(project)}/translations`, {
    token,
    baseUrl,
    jsonMode,
    body,
  });
  if (!jsonMode) process.stdout.write(`${key} [${lang}] ${res.changed ? "saved" : "unchanged"}\n`);
  out(res, jsonMode);
};

commands.review = async ({ flags, positional, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const key = positional[0];
  const action = positional[1] || flags.action;
  const lang = flags.lang;
  if (!key || !lang || !action) {
    die("usage: locodeck review <key> <approve|reject> --lang <tag> [--namespace ns]", 2, jsonMode);
  }
  const link = loadLink() || {};
  const namespace = flags.namespace || link.namespace || "default";
  const res = await call("POST", `/v1/projects/${encodeURIComponent(project)}/translations/review`, {
    token,
    baseUrl,
    jsonMode,
    body: { key, namespace, language: lang, action },
  });
  if (!jsonMode) process.stdout.write(`${key} [${lang}] -> ${res.state}\n`);
  out(res, jsonMode);
};

commands.shot = async ({ flags, positional, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const key = positional[0];
  const file = flags.file;
  if (!key || !file) die("usage: locodeck shot <key> --file <image.png> [--namespace ns]", 2, jsonMode);
  if (!existsSync(file)) die(`file '${file}' does not exist`, 2, jsonMode);
  const link = loadLink() || {};
  const namespace = flags.namespace || link.namespace || "default";
  const ext = file.toLowerCase().split(".").pop();
  const mime = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" }[ext];
  if (!mime) die(`unsupported image type '.${ext}' (png, jpg, webp, gif)`, 2, jsonMode);

  const bytes = readFileSync(file);
  const url = `${baseUrl}/v1/projects/${encodeURIComponent(project)}/keys/${encodeURIComponent(key)}/screenshots?namespace=${encodeURIComponent(namespace)}&filename=${encodeURIComponent(basename(file))}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": mime },
    body: bytes,
  });
  const j = await res.json().catch(() => null);
  if (!res.ok) die(j?.error?.message || `HTTP ${res.status}`, 1, jsonMode, { code: j?.error?.code || "http" });
  if (!jsonMode) process.stdout.write(`uploaded ${j.filename} (${j.size} bytes) for key '${key}'\n`);
  out(j, jsonMode);
};

commands.shots = async ({ flags, positional, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const key = positional[0];
  if (!key) die("usage: locodeck shots <key> [--namespace ns]", 2, jsonMode);
  const link = loadLink() || {};
  const namespace = flags.namespace || link.namespace || "default";
  const res = await call(
    "GET",
    `/v1/projects/${encodeURIComponent(project)}/keys/${encodeURIComponent(key)}/screenshots?namespace=${encodeURIComponent(namespace)}`,
    { token, baseUrl, jsonMode },
  );
  if (jsonMode) return out(res, jsonMode);
  printTable(res.data, ["id", "filename", "size", "created_at"]);
};

commands.webhooks = async ({ flags, positional, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const sub = positional[0] || "list";
  const base = `/v1/projects/${encodeURIComponent(project)}/webhooks`;

  if (sub === "list") {
    const res = await call("GET", base, { token, baseUrl, jsonMode });
    if (jsonMode) return out(res, jsonMode);
    printTable(res.data, ["id", "url", "events", "active"]);
    return;
  }
  if (sub === "add") {
    if (!flags.url || !flags.events) {
      die("usage: locodeck webhooks add --url <https://...> --events key.created,translation.updated [--secret s]", 2, jsonMode);
    }
    const body = { url: flags.url, events: flags.events };
    if (flags.secret) body.secret = flags.secret;
    const res = await call("POST", base, { token, baseUrl, jsonMode, body });
    if (!jsonMode) {
      process.stdout.write(`webhook ${res.id} created\nsecret (store it, shown once): ${res.secret}\n`);
    }
    out(res, jsonMode);
    return;
  }
  if (sub === "delete" || sub === "test" || sub === "deliveries") {
    const id = positional[1];
    if (!id) die(`usage: locodeck webhooks ${sub} <id>`, 2, jsonMode);
    if (sub === "delete") {
      const res = await call("DELETE", `${base}/${encodeURIComponent(id)}`, { token, baseUrl, jsonMode });
      if (!jsonMode) process.stdout.write(`webhook ${id} deleted\n`);
      return out(res, jsonMode);
    }
    if (sub === "test") {
      const res = await call("POST", `${base}/${encodeURIComponent(id)}/test`, { token, baseUrl, jsonMode });
      if (!jsonMode) process.stdout.write(`test delivery: ${res.ok ? `HTTP ${res.status}` : `failed: ${res.error}`}\n`);
      return out(res, jsonMode);
    }
    const res = await call("GET", `${base}/${encodeURIComponent(id)}/deliveries`, { token, baseUrl, jsonMode });
    if (jsonMode) return out(res, jsonMode);
    printTable(res.data, ["event", "status", "error", "created_at"]);
    return;
  }
  die(`unknown webhooks subcommand '${sub}' (list, add, delete, test, deliveries)`, 2, jsonMode);
};

// ---------- mcp: stdio bridge to the instance's remote MCP endpoint ----------

// For agents that launch MCP servers as local commands (Claude Desktop, Cursor, Windsurf, ...).
// Reads newline-delimited JSON-RPC on stdin, posts each message to <base-url>/mcp with the
// saved login or API key, and writes the replies to stdout. Logs go to stderr only.
commands.mcp = async ({ flags }) => {
  const { token, baseUrl } = resolveAuth({ ...flags, json: false });
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/mcp`;
  const log = (msg) => process.stderr.write(`[locodeck mcp] ${msg}\n`);
  const write = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
  let protocolVersion = null;

  const failAll = (requests, message) => {
    for (const r of requests) write({ jsonrpc: "2.0", id: r.id, error: { code: -32603, message } });
  };

  function parseReplies(text, contentType) {
    const replies = [];
    const add = (value) => {
      for (const r of Array.isArray(value) ? value : [value]) {
        if (r && typeof r === "object" && !Array.isArray(r) && r.jsonrpc === "2.0") replies.push(r);
      }
    };
    if (contentType.includes("text/event-stream")) {
      for (const event of text.split(/\r?\n\r?\n/)) {
        const data = event
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (!data) continue;
        try {
          add(JSON.parse(data));
        } catch {}
      }
    } else if (text) {
      try {
        add(JSON.parse(text));
      } catch {}
    }
    return replies;
  }

  // Every request read from stdin gets exactly one reply: the server's, or an error saying why
  // there is none. A client waiting on an id that never comes back would hang.
  async function forward(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: not valid JSON" } });
      return;
    }
    const requests = (Array.isArray(msg) ? msg : [msg]).filter(
      (m) => m && typeof m.method === "string" && (typeof m.id === "string" || typeof m.id === "number"),
    );
    const answered = new Set();
    try {
      const headers = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        "user-agent": `locodeck-cli/${VERSION}`,
      };
      if (protocolVersion) headers["mcp-protocol-version"] = protocolVersion;
      let res;
      let text;
      try {
        res = await fetch(endpoint, { method: "POST", headers, body: line, signal: AbortSignal.timeout(MCP_REQUEST_TIMEOUT_MS) });
        text = await res.text();
      } catch (e) {
        const why = e?.name === "TimeoutError" ? `no answer within ${MCP_REQUEST_TIMEOUT_MS / 1000} seconds` : e.message;
        log(`request to ${endpoint} failed: ${why}`);
        failAll(requests, `Request to ${endpoint} failed: ${why}`);
        return;
      }
      const contentType = res.headers.get("content-type") || "";
      const replies = parseReplies(text, contentType);
      if (!res.ok) {
        const first = replies[0] || {};
        let message = first.error?.message || `HTTP ${res.status}`;
        if (res.status === 401) message = `Unauthorized (${message}). Run 'locodeck login' or set LOCODECK_API_KEY.`;
        log(message);
        failAll(requests, message);
        return;
      }
      for (const r of replies) {
        const init = requests.find((q) => q.method === "initialize" && q.id === r.id);
        if (init && r.result?.protocolVersion) protocolVersion = r.result.protocolVersion;
        if (typeof r.id === "string" || typeof r.id === "number") answered.add(r.id);
        write(r);
      }
      const missing = requests.filter((q) => !answered.has(q.id));
      if (missing.length) {
        const message = replies.length
          ? "The server sent no reply for this request"
          : `${endpoint} did not answer with JSON-RPC (HTTP ${res.status}, ${contentType || "no content type"}); check the base URL`;
        log(message);
        failAll(missing, message);
      }
    } catch (e) {
      log(`unexpected error: ${e.message}`);
      failAll(requests.filter((q) => !answered.has(q.id)), `Unexpected error in the bridge: ${e.message}`);
    }
  }

  // Messages are forwarded concurrently and replies matched by id, so a slow tool call does not
  // hold up pings or other calls.
  let buffer = "";
  const inflight = new Set();
  const enqueue = (line) => {
    const task = forward(line)
      .catch((e) => log(`unexpected error: ${e.message}`))
      .finally(() => inflight.delete(task));
    inflight.add(task);
  };
  process.stdout.on("error", () => process.exit(0));
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) enqueue(line);
    }
  });
  process.stdin.on("end", () => {
    if (buffer.trim()) enqueue(buffer.trim());
    Promise.allSettled([...inflight]).then(() => process.exit(0));
  });
  log(`forwarding MCP messages to ${endpoint}`);
};

// ---------- main ----------

const USAGE = `locodeck ${VERSION} — translation management CLI

usage: locodeck <command> [flags]

commands:
  login --email <e> --password <p> | --token <pat>   authenticate (saved in ~/.locodeck/config.json)
  logout                                             revoke token and clear config
  whoami                                             show current user
  projects                                           list your projects
  init --project <slug> [--dir locales]              link this directory to a project
  pull [--lang vi] [--format json]                   export translations to <dir>/<lang>.<ext>
  push [--file f --lang vi]                          import locale files (idempotent upsert)
  keys [--q text] [--namespace ns]                   list keys
  stats                                              per-language completion
  translate --lang vi                                machine-translate missing keys (loops until done)
  qa --lang vi                                       report QA issues (placeholder/brace/trailing-space mismatches)
  settings --auto-mt on|off                          auto machine-translate on base-language edits
  set <key> --lang vi --text "..."                   upsert one translation
  review <key> approve|reject --lang vi              review workflow state transition
  shot <key> --file image.png                        attach a screenshot to a key
  shots <key>                                        list screenshots of a key
  webhooks list|add|delete|test|deliveries           manage project webhooks
  mcp                                                MCP server on stdio for AI agents (Claude Desktop, Cursor, ...)

global flags:
  --json                 machine-readable output on stdout
  --base-url <url>       or LOCODECK_BASE_URL
  --api-key <ldk_prj_..> or LOCODECK_API_KEY (project key, replaces login)
  --project <slug>       or LOCODECK_PROJECT or .locodeck.json

exit codes: 0 ok, 1 error (details on stderr / error envelope with --json), 2 usage
`;

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const { flags, positional } = parseArgs(argv.slice(1));
  const jsonMode = !!flags.json;
  if (!cmd || cmd === "help" || flags.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }
  if (cmd === "version" || flags.version) {
    process.stdout.write(VERSION + "\n");
    process.exit(0);
  }
  const fn = commands[cmd];
  if (!fn) die(`unknown command '${cmd}' (run 'locodeck help')`, 2, jsonMode);
  await fn({ flags, positional, jsonMode });
}

main().catch((e) => die(e.message || String(e)));
