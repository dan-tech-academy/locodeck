#!/usr/bin/env node
// locodeck CLI — zero-dependency, agent-friendly: all commands support --json, and a question comes on a
// terminal alone, before something takes away what the app shows, spends credits or cannot be undone
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, chmodSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join, basename, dirname, extname, resolve } from "node:path";
import { createInterface } from "node:readline";

const VERSION = "0.15.2";
// The Worker rewrites this line when it serves the CLI, so a downloaded copy defaults to its instance.
const DEFAULT_BASE_URL = "https://locodeck.app";
const CONFIG_DIR = join(homedir(), ".locodeck");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");
const LINK_FILE = ".locodeck.json";
// longest wait for one MCP message forwarded by `locodeck mcp` (machine translation can be slow)
const MCP_REQUEST_TIMEOUT_MS = 300_000;

// ---------- arg parsing ----------

// switches never take the next word as their value: `languages add --base vi` adds vi
const BOOLEAN_FLAGS = new Set(["json", "base", "help", "version", "wait", "replace", "missing", "prune", "dry-run", "force", "keep", "all", "only-missing", "yes", "ignored", "spelling", "fix", "undo", "comments", "manual", "automatic", "new-address"]);

// flags whose value can be several, with commas between
const LIST_FLAGS = ["tag", "lang", "keys", "state", "events", "code", "checks"];

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  const twice = [];
  const set = (name, value) => {
    if (Object.hasOwn(flags, name) && flags[name] !== value) twice.push([name, flags[name], value]);
    flags[name] = value;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) {
        set(a.slice(2, eq), a.slice(eq + 1));
      } else if (BOOLEAN_FLAGS.has(a.slice(2))) {
        set(a.slice(2), true);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        set(a.slice(2), argv[++i]);
      } else {
        set(a.slice(2), true);
      }
    } else {
      positional.push(a);
    }
  }
  return { flags, positional, twice };
}

// Of a flag that comes twice the last value counts, so that a script can be called with another one. Where that
// would take strings the other value leaves out, neither can be passed over: `--tag old --tag=-keep` is not
// every string without the tag keep.
const CHANGES_MANY = ["bulk", "trash", "undo", "members", "invite", "comment", "delivery"];
function refuseTwice(twice, cmd, jsonMode) {
  const found = twice.find(([name]) => LIST_FLAGS.includes(name) || CHANGES_MANY.includes(cmd));
  if (!found) return;
  const [name, first, second] = found;
  const several = LIST_FLAGS.includes(name) && first !== true && second !== true;
  const how = several ? `. Where it takes several values, put commas between them: --${name}="${first},${second}"` : "";
  die(`--${name} comes twice, with different values: give it once${how}`, 2, jsonMode);
}

// ---------- output ----------

// What the CLI prints holds texts that other people wrote. In a terminal, control characters in them could clear
// the screen or write over a line, so they are shown as \u001b. That is also how JSON writes them. What draws on
// the terminal by itself, and a file that goes to stdout, are written as they are.
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
const visible = (text) => text.replace(CONTROLS, (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, "0")}`);
const [writeAsIs, drawAsIs] = [process.stdout, process.stderr].map((stream) => {
  const write = stream.write.bind(stream);
  stream.write = (text, ...rest) => write(typeof text === "string" ? visible(text) : text, ...rest);
  return write;
});

// On a terminal, one line on stderr says how far a long command is. It is written over, and gone before
// anything else is said.
let progressShown = false;
function progress(text) {
  if (!process.stderr.isTTY || (!text && !progressShown)) return;
  drawAsIs(`\r\x1b[K${visible(text)}`);
  progressShown = text !== "";
}

const die = (msg, code = 1, jsonMode = false, extra = {}) => {
  progress("");
  if (jsonMode) {
    const error = { code: extra.code || "error", message: msg, ...(extra.details ? { details: extra.details } : {}) };
    process.stdout.write(JSON.stringify({ error }) + "\n");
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

// a text in a cell of a table
const shortText = (text) => ((text = (text ?? "").replace(/\s+/g, " ")).length > 40 ? `${text.slice(0, 39)}…` : text);

// What somebody else wrote, for a terminal: without the characters that would steer it.
const plain = (text) => String(text ?? "").replace(/[^\P{Cc}\n\t]/gu, "");
const plainLine = (text) => plain(text).replace(/\s+/g, " ").trim();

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
  // The mode below applies only to a new file. One made by hand or by another tool may be readable
  // by others, so it is narrowed before keys and tokens are written into it.
  if (existsSync(CONFIG_FILE)) chmodSync(CONFIG_FILE, 0o600);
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

// A 429 with code rate_limited means a credential or address used up its allowance for a window of
// a few seconds (Retry-After): wait that long and send the request again, a few times. Any other
// 429 is final, such as quota_exceeded: a daily limit (machine translation characters or database
// rows written) that lasts until 00:00 UTC. A 503 with code overloaded means that the database had too
// much to do. The instance may have begun by then, so only a request that can come twice (`again`) goes out again.
const MAX_RETRIES = 5;
const MAX_RETRY_WAIT_SECONDS = 60;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isOverloaded = (res, body) => res.status === 503 && body?.error?.code === "overloaded";

// seconds to wait before sending again, or null when the response is final
function retryWait(res, body, attempt, again) {
  const isLimited = res.status === 429 && (body?.error?.code ?? "rate_limited") === "rate_limited";
  if (attempt >= MAX_RETRIES || !(isLimited || (again && isOverloaded(res, body)))) return null;
  const header = res.headers.get("retry-after");
  const seconds = header !== null && header.trim() !== "" ? Number(header) : Number(body?.error?.details?.retry_after);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_RETRY_WAIT_SECONDS) return null;
  return Math.max(1, Math.ceil(seconds));
}

// Passwords, tokens, keys and sign-in codes never cross a network unencrypted: the CLI talks to an
// instance over HTTPS, or over plain HTTP only on this machine (a local `wrangler dev`). The same
// loopback names as for OAuth redirect URIs on the server.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function requireSecureInstance(url, jsonMode) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return; // not a URL: fetch says so
  }
  if (u.protocol !== "http:" || LOOPBACK_HOSTS.has(u.hostname)) return;
  die(
    `${u.origin} is plain HTTP, which would send passwords, tokens and keys unencrypted: use its https:// address ` +
      "(plain HTTP works only on this machine: localhost, 127.0.0.1 or [::1])",
    2,
    jsonMode,
    { code: "insecure_base_url" },
  );
}

// The CLI follows no redirect: one could take a request, with a password or translations in its
// body, to another host or to plain HTTP. An instance's API does not redirect, so one means the
// address is not the API of an instance, or no longer is. The message says where it pointed,
// without the query string, which could hold anything.
const isRedirect = (res) => [301, 302, 303, 307, 308].includes(res.status);

function redirectMessage(url, res) {
  const from = new URL(url).origin;
  let to = null;
  try {
    const location = res.headers.get("location");
    if (location) to = new URL(location, url);
  } catch {}
  if (!to) return `${from} answered with a redirect (HTTP ${res.status}), which the CLI does not follow`;
  const moved =
    to.origin !== from && (to.protocol === "https:" || (to.protocol === "http:" && LOOPBACK_HOSTS.has(to.hostname)))
      ? `; if the instance moved, use --base-url ${to.origin}`
      : "";
  return `${from} answered with a redirect to ${to.origin}${to.pathname}, which the CLI does not follow${moved}`;
}

// An API error as the CLI prints it. A plan limit (402 plan_limit) names where to upgrade the plan or
// buy AI credits, and a delivery that has another address but could not be published names that one; with --json
// the address is in the error's details.
function apiErrorMessage(res, body, jsonMode) {
  const message = body?.error?.message || `HTTP ${res.status}`;
  if (!jsonMode && ["would_be_empty", "too_large"].includes(body?.error?.code) && body.error.details?.url) {
    return `${message.replace(/\.$/, "")}. Its address is ${plainLine(body.error.details.url)} now, and the old one is gone within a minute`;
  }
  const upgrade = body?.error?.code === "plan_limit" ? body.error.details?.upgrade_url : null;
  return upgrade && !jsonMode ? `${message} (${upgrade})` : message;
}

// What was done before an error, behind its message.
const withDone = (message, after) => (after ? `${message.replace(/\.$/, "")}. ${after}` : message);

// Sends a request and waits when the instance says to. Dies on a network error, a redirect or any other
// failure, except for the statuses in `allow`, which the caller handles. `about` names the file the
// request is about, for the message of a refusal, and `after` says what was done before it. `again` says that the
// request may come twice, as one that only reads may.
async function request(url, init, { baseUrl, jsonMode, allow = [], about, after, operation, again = (init?.method ?? "GET") === "GET" }) {
  requireSecureInstance(url, jsonMode);
  const tell = (message) => withDone(message, after);
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, { ...init, redirect: "manual" });
    } catch (e) {
      die(tell(`cannot reach ${baseUrl}: ${e.message}`), 1, jsonMode, { code: "network", details: withOperation(undefined, operation) });
    }
    if (isRedirect(res)) die(tell(redirectMessage(url, res)), 2, jsonMode, { code: "redirected", details: withOperation(undefined, operation) });
    if (res.ok || allow.includes(res.status)) return res;
    const j = await res.json().catch(() => null);
    const wait = retryWait(res, j, attempt, again);
    if (wait === null) {
      const message = apiErrorMessage(res, j, jsonMode);
      die(tell(about && res.status === 400 ? `${about}: ${message}` : message), 1, jsonMode, { code: j?.error?.code || "http", details: withOperation(j?.error?.details, operation) });
    }
    progress("");
    process.stderr.write(`note: ${isOverloaded(res, j) ? `${baseUrl} has too much to do` : `rate limited by ${baseUrl}`}; retrying in ${wait}s\n`);
    await sleep(wait * 1000);
  }
}

// The operation that a run had begun when it stopped, for the details of its error.
const withOperation = (details, operation) => (operation ? { ...details, operation } : details);

// The response body, or null for a status in `allow`. A request that names an operation goes on with it, so an
// error leaves that one half done.
async function call(method, path, { token, body, baseUrl, raw = false, jsonMode, allow = [], about, after, operation = body?.operation, again = method === "GET" || body?.dry_run === true }) {
  const res = await request(
    `${baseUrl}${path}`,
    {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    { baseUrl, jsonMode, allow, about, after, operation, again },
  );
  if (!res.ok) return null;
  return raw ? res.text() : res.json().catch(() => null);
}

const trimSlash = (url) => String(url).replace(/\/+$/, "");

// ["read"] reads "read", ["read", "write", "translate"] reads "read, write and translate"
const words = (list, conjunction) =>
  list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} ${conjunction} ${list.at(-1)}`;

// The project a command is about, or null when nothing names one.
function contextProject(flags) {
  return flags.project || process.env.LOCODECK_PROJECT || loadLink()?.project || null;
}

// The key saved with `login --api-key` for this project on this instance, if any.
function savedKey(cfg, baseUrl, project) {
  const keys = project ? cfg.api_keys?.[baseUrl] : null;
  const key = keys && Object.hasOwn(keys, project) ? keys[project] : null;
  return typeof key === "string" && key ? key : null;
}

// The instance that holds the saved key for this project, or null when none does. The same slug
// can name different projects on different instances, so when keys for it are saved for several,
// the CLI asks instead of letting the saved login or its own default instance pick one.
function savedKeyInstance(cfg, project, jsonMode) {
  if (!project) return null;
  const hits = [...new Set(Object.keys(cfg.api_keys || {}).filter((url) => savedKey(cfg, url, project)).map(trimSlash))];
  if (hits.length <= 1) return hits[0] ?? null;
  die(
    `keys for project '${project}' are saved for more than one instance (${hits.join(", ")}): pass --base-url or set LOCODECK_BASE_URL`,
    2,
    jsonMode,
    { code: "base_url_required" },
  );
}

// A credential only ever goes to the instance it belongs to.
// - --api-key, LOCODECK_API_KEY or --token: the instance --base-url or LOCODECK_BASE_URL names, or
//   else the one instance everything else points to: where this copy of the CLI comes from, the
//   saved login and the linked project. When they differ, the CLI asks instead of guessing. With
//   LOCODECK_BASE_URL set, LOCODECK_API_KEY is that instance's key and never goes to another one
//   that --base-url names (an agent's MCP server inherits the environment it starts in).
// - a project key saved with `login --api-key`, or by `login --project` once approved in the
//   browser: its own project on its own instance. When keys for the project are saved for several
//   instances, --base-url, LOCODECK_BASE_URL or the linked project has to name one.
// - the saved login: the instance that issued it.
// Commands whose endpoints need a signed-in user (`user: true`) skip saved project keys. With a saved
// key comes `login`, the login on the same instance if there is one, for what the key may not do.
function resolveAuth(flags, { user = false } = {}) {
  const jsonMode = !!flags.json;
  const cfg = loadConfig();
  const given = flags["base-url"] || process.env.LOCODECK_BASE_URL;
  const loginBase = cfg.token && cfg.base_url ? trimSlash(cfg.base_url) : null;
  const linkBase = loadLink()?.base_url ? trimSlash(loadLink().base_url) : null;

  const apiKey = flags["api-key"] || process.env.LOCODECK_API_KEY;
  const envKeyBase = !flags["api-key"] && apiKey && process.env.LOCODECK_BASE_URL ? trimSlash(process.env.LOCODECK_BASE_URL) : null;
  if (envKeyBase && flags["base-url"] && trimSlash(flags["base-url"]) !== envKeyBase) {
    die(
      `LOCODECK_API_KEY is set with LOCODECK_BASE_URL=${envKeyBase}, so it is not sent to ${trimSlash(flags["base-url"])}: pass --api-key, or unset LOCODECK_API_KEY to use a key saved for that instance or your login`,
      2,
      jsonMode,
      { code: "base_url_required" },
    );
  }
  if (apiKey || flags.token) {
    const baseUrl = given ? trimSlash(given) : credentialInstance([DEFAULT_BASE_URL, loginBase, linkBase], jsonMode);
    return apiKey ? { token: apiKey, baseUrl, source: "api-key" } : { token: flags.token, baseUrl, source: "token" };
  }

  let baseUrl = trimSlash(given || loginBase || DEFAULT_BASE_URL);
  if (!user) {
    const project = contextProject(flags);
    baseUrl = trimSlash(given || linkBase || savedKeyInstance(cfg, project, jsonMode) || loginBase || DEFAULT_BASE_URL);
    const key = savedKey(cfg, baseUrl, project);
    if (key) return { token: key, baseUrl, source: "saved-key", project, login: baseUrl === loginBase ? cfg.token : null };
  }
  if (cfg.token && baseUrl === loginBase) return { token: cfg.token, baseUrl, source: "login" };
  if (cfg.token) {
    die(`not signed in to ${baseUrl} (your login is for ${loginBase}): run \`locodeck login --base-url ${baseUrl}\``, 1, jsonMode, {
      code: "unauthorized",
    });
  }
  die(`not authenticated: run \`locodeck login\` or ${user ? "pass --token with a personal access token" : "set LOCODECK_API_KEY"}`, 1, jsonMode, { code: "unauthorized" });
}

function credentialInstance(candidates, jsonMode) {
  const urls = [...new Set(candidates.filter(Boolean).map(trimSlash))];
  if (urls.length === 1) return urls[0];
  die(`which instance is this credential for: ${urls.join(" or ")}? Pass --base-url or set LOCODECK_BASE_URL`, 2, jsonMode, {
    code: "base_url_required",
  });
}

function resolveProject(flags, jsonMode) {
  const project = contextProject(flags);
  if (!project) die("no project: pass --project or run `locodeck init` in this directory", 2, jsonMode);
  return project;
}

// ---------- file format helpers ----------

// The formats that share an extension stand together, the plain one of it first.
const EXTENSION_FORMATS = {
  json: ["json", "flat-json", "i18next"],
  yaml: ["yaml", "flat-yaml", "rails-yaml"],
  yml: ["yaml", "flat-yaml", "rails-yaml"],
  csv: ["csv"],
  xlsx: ["xlsx"],
  po: ["po"],
  pot: ["po"],
  xlf: ["xliff", "apple-xliff"],
  xliff: ["xliff", "apple-xliff"],
  xml: ["android-xml", "compose-xml", "xliff", "apple-xliff"],
  properties: ["properties"],
  resx: ["resx"],
  strings: ["ios-strings"],
  stringsdict: ["ios-stringsdict"],
  xcstrings: ["xcstrings"],
  arb: ["arb"],
};
const extensionOf = (file) => extname(file).slice(1).toLowerCase();
const formatsOf = (file) => (Object.hasOwn(EXTENSION_FORMATS, extensionOf(file)) ? EXTENSION_FORMATS[extensionOf(file)] : []);

// A file's format: --format when given, or else its extension. Where several formats share that, the
// linked one counts when it is among them, and then what is in the file.
function fileFormat(file, explicit, linked) {
  if (explicit) return explicit;
  const formats = formatsOf(file);
  if (!formats.length || formats.includes(linked)) return linked || null;
  if (formats.length === 1) return formats[0];
  const text = textOf(file);
  return { yaml: yamlFormat, xliff: xliffFormat, "android-xml": xmlFormat }[formats[0]]?.(text, file) ?? formats[0];
}

// A name at the start of a line, and what follows it there
const YAML_ROOT = /^(["']?)([^\s"'#%][^"':\n]{0,200})\1[ \t]{0,20}:(?=\s|$)([^\n]*)$/gm;
const yamlRoots = (text) =>
  [...text.replace(/^\uFEFF/, "").matchAll(YAML_ROOT)].map(([, , name, value]) => ({ name, isGroup: /^(?:&\S+\s*)?(?:#.*)?$/.test(value.trim()) }));

// In a file of Rails, the names at the start of a line are languages with a group each.
function yamlFormat(text) {
  const roots = yamlRoots(text);
  if (roots.length && roots.every(({ name, isGroup }) => isGroup && isLanguage(name))) return "rails-yaml";
  return roots.some(({ name }) => name.includes(".")) && !roots.some(({ isGroup }) => isGroup) ? "flat-yaml" : "yaml";
}

// What Xcode writes: its name as the tool, the units of plurals, and the files that it takes texts from
const XCODE = /\btool-id\s*=\s*["']com\.apple\.|\bid\s*=\s*"[^"]*(?:\|==\||:dict\/:string")|\boriginal\s*=\s*"[^"]*\.(?:strings|stringsdict|xcstrings|storyboard|xib|plist)"/;
const xliffFormat = (text) => (XCODE.test(text) ? "apple-xliff" : "xliff");

function xmlFormat(text, file) {
  if (/<(?:[\w-]+:)?xliff[\s>]/.test(text.slice(0, 5000))) return xliffFormat(text);
  if (/[/\\]composeResources[/\\]/.test(resolve(file))) return "compose-xml";
  // Android takes no ' in a text that is neither escaped nor in quotes. In Compose it is a character like others.
  const texts = [...text.matchAll(/<(?:string|item)\b[^<>]*>([^<]*)</g)].map(([, content]) => content.replace(/"[^"]*"/g, ""));
  return texts.some((content) => /(?<!\\)'/.test(content)) ? "compose-xml" : "android-xml";
}

// {{name}} and the ends of its plurals, which JSON does not tell from other texts and keys
function looksLikeI18next(data) {
  const rest = [data];
  while (rest.length) {
    const group = rest.pop();
    for (const [name, value] of Object.entries(group)) {
      if (value !== null && typeof value === "object") rest.push(value);
      else if (typeof value === "string" && (/^[^{]*\{\{[^{}]+\}\}/.test(value) || (name.endsWith("_other") && `${name.slice(0, -"other".length)}one` in group))) return true;
    }
  }
  return false;
}

function readEntries(file, format, jsonMode) {
  if (!format) die(`cannot detect the format of ${file} (use --format)`, 2, jsonMode);
  // a workbook is no text: it goes up as base64
  if (format === "xlsx") return { format, data: readFileSync(file).toString("base64") };
  const content = readAppFile(file, jsonMode).text;
  if (format !== "json" && format !== "flat-json") return { format, data: content };
  try {
    return { format, data: JSON.parse(content) };
  } catch (e) {
    die(`${file} is not valid JSON (${e.message}); pass --format if it is another format`, 1, jsonMode, { code: "invalid_file" });
  }
}

// Text files are UTF-8, but Xcode long wrote .strings files in UTF-16, which starts with a mark. Such
// a file is written back as it was.
function readText(file) {
  const bytes = readFileSync(file);
  const mark = bytes.length % 2 === 0 ? bytes.toString("hex", 0, 2) : "";
  if (mark === "fffe") return { text: bytes.toString("utf16le"), encode: (text) => Buffer.from(text, "utf16le") };
  if (mark === "feff") return { text: bytes.swap16().toString("utf16le"), encode: (text) => Buffer.from(text, "utf16le").swap16() };
  const text = bytes.toString("utf8");
  return { text, encode: (text) => Buffer.from(text), broken: !Buffer.from(text).equals(bytes) };
}

// The file of an app, which is written back: in another encoding, its other characters would be lost.
function readAppFile(file, jsonMode) {
  const read = readText(file);
  if (read.broken) die(`${file} is not in UTF-8 or UTF-16: save it as UTF-8 first`, 1, jsonMode, { code: "encoding" });
  return read;
}

// The file that a pull hands over and what comes back for it, as they stand in JSON.
function fileThere(file, format, jsonMode) {
  if (!existsSync(file)) return null;
  if (format !== "xlsx") return readAppFile(file, jsonMode);
  const text = readFileSync(file).toString("base64");
  return { text, encode: (data) => Buffer.from(data, "base64") };
}

const languageNames = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

// Whether a part of a name is a language: messages_vi and values-pt-rBR have one there, and application_dev and
// nav/ do not. Three letters are more often a word, so they count where they name a language.
function isLanguage(part) {
  if (!/^[a-z]{2,3}(?:[-_][a-z]{4})?(?:[-_](?:[a-z]{2}|\d{3}))?$/i.test(part)) return false;
  try {
    return languageNames.of(part.replace(/_/g, "-")) !== undefined;
  } catch {
    return false;
  }
}

// The language of a file that has only that for a name, vi.json or pt_BR.po. The end of another name is none:
// product-id.json is about a product, and not Indonesian.
function langFromFilename(file) {
  const name = /^(.+)\.[a-z]+$/i.exec(basename(file))?.[1] ?? "";
  return /^[a-z]{2,3}(-[a-z\d]{2,8})*$/i.test(name) || (name.includes("_") && isLanguage(name)) ? name : null;
}

// got-it.json and new.json have the form of a tag too, and there is a language with the code `new`. Such a name
// counts where the project has that language, or where it is written as most are: vi, pt-BR, zh-Hant.
const isWrittenAsLanguage = (name) => isLanguage(name) && /^[a-z]{2}(?:[-_][A-Z][a-z]{3})?(?:[-_](?:[A-Z]{2}|\d{3}))?$/.test(name);

// ---------- where each format has its files ----------

const namesIn = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);
const folderOf = (file) => basename(dirname(resolve(file)));
const TAG = /^[a-z]{2,3}(?:[-_][a-z\d]{2,8})*$/i;

// A language tag as people write it, pt-BR, also for the old codes that Android still uses (iw is he).
function canonicalTag(tag) {
  try {
    return Intl.getCanonicalLocales(tag.replace(/_/g, "-"))[0];
  } catch {
    return tag;
  }
}
const sameLanguage = (a, b) => a.toLowerCase() === b.toLowerCase() || canonicalTag(a) === canonicalTag(b);

// values-vi, values-pt-rBR or values-b+zh+Hant. The names of other folders are about the device, such
// as values-night, values-v21 and values-car.
function androidLanguage(folder) {
  const m = /^values-(?:(?!car$)([a-z]{2,3})(?:-r([a-z]{2}))?|b\+([a-z\d+]+))$/i.exec(folder);
  const tag = m && (m[3]?.replace(/\+/g, "-") ?? [m[1], m[2]].filter(Boolean).join("-"));
  return tag && TAG.test(tag) ? canonicalTag(tag) : null;
}

function androidFolder(tag, oldCodes = { he: "iw", id: "in", yi: "ji" }) {
  const [language, ...rest] = tag.split("-");
  const code = oldCodes[language] ?? language;
  if (!rest.length) return `values-${code}`;
  if (rest.length === 1 && /^[a-z]{2}$/i.test(rest[0])) return `values-${code}-r${rest[0].toUpperCase()}`;
  return `values-b+${[code, ...rest].join("+")}`;
}

// app_pt_BR.arb is Portuguese and my_app_en.arb English: the language starts at the first part of the
// name that is one, as in Flutter.
function arbName(file) {
  const name = basename(file, ".arb");
  for (let at = 0; ; at = name.indexOf("_", at) + 1) {
    const tag = name.slice(at);
    if (/^[a-z]{2,3}(_[A-Za-z]{4})?(_([A-Za-z]{2}|\d{3}))?$/.test(tag) && languageNames.of(tag.split("_")[0])) return { prefix: name.slice(0, at), tag };
    if (!tag.includes("_")) return null;
  }
}

function jsonOf(text) {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return null; // the instance says what is wrong with it
  }
}
const textOf = (file) => (existsSync(file) ? readText(file).text : "");
const parsedFile = (file) => jsonOf(textOf(file));

// The first versions that read the files of phone apps, and those of the formats that came last.
const APP_FILES_VERSION = "0.3.0";
const FORMATS_VERSION = "0.10.0";

// <lang>.<extension> in one folder. A new file has the extension of those that are there.
const byLanguage = (dir, [extension, ...others], more) => ({
  dir,
  example: `en${extension}`,
  files: (dir) => namesIn(dir).filter((name) => [extension, ...others].includes(extname(name).toLowerCase()) && langFromFilename(name)).map((name) => join(dir, name)),
  languages: (file) => [langFromFilename(file)].filter(Boolean),
  path(dir, tag) {
    const [there] = this.files(dir);
    return join(dir, `${tag}${there ? extname(there) : extension}`);
  },
  ...more,
});

// values/strings.xml for the base language, which has no language in its name, and values-<lang>/strings.xml
const resourceFolders = (since, dir, folder) => ({
  since,
  dir,
  example: "values/strings.xml",
  files: (dir) => namesIn(dir).map((name) => join(dir, name, "strings.xml")),
  languages: (file) => (folderOf(file) === "values" ? [null] : [androidLanguage(folderOf(file))].filter(Boolean)),
  path: (dir, tag, isBase) => join(dir, isBase ? "values" : folder(tag), "strings.xml"),
});

const languageFolders = (since, name) => ({
  since,
  dir: ".",
  example: `en.lproj/${name}`,
  files: (dir) => namesIn(dir).map((folder) => join(dir, folder, name)),
  languages: (file) => [/^(.+)\.lproj$/.exec(folderOf(file))?.[1] ?? ""].filter((tag) => TAG.test(tag)),
  path: (dir, tag) => join(dir, `${tag}.lproj`, name),
});

// Files that share a name and have the language after it, none for the base language: messages.properties and
// messages_vi.properties, or Strings.resx and Strings.vi.resx. Another name than the usual one counts in a
// folder where it is the only one with a language, so application.properties is no file of texts.
function bundles(dir, usual, sign, extension) {
  const parse = (file) => {
    const name = basename(file, extension);
    for (let at = name.indexOf(sign); at > 0; at = name.indexOf(sign, at + 1)) if (isLanguage(name.slice(at + 1))) return { name: name.slice(0, at), tag: name.slice(at + 1) };
    return { name, tag: null };
  };
  const all = (dir) => namesIn(dir).filter((name) => name.endsWith(extension)).map((name) => ({ file: join(dir, name), ...parse(name) }));
  const nameIn = (dir) => {
    const there = all(dir);
    const names = new Set(there.filter(({ tag }) => tag).map(({ name }) => name));
    return names.size === 1 && !there.some(({ name }) => name === usual) ? [...names][0] : usual;
  };
  return {
    since: FORMATS_VERSION,
    dir,
    example: usual + extension,
    files: (dir) => all(dir).filter(({ name }) => name === nameIn(dir)).map(({ file }) => file),
    languages(file) {
      const { name, tag } = parse(file);
      // user_id.properties alone may as well be a file about the IDs of users
      const known = tag === null || name === usual || all(dirname(file)).filter((other) => other.name === name).length > 1;
      return known ? [tag] : [];
    },
    path: (dir, tag, isBase) => join(dir, `${nameIn(dir)}${isBase ? "" : sign + (sign === "_" ? tag.replace(/-/g, "_") : tag)}${extension}`),
  };
}

// One file for every language. Which ones it has is for the instance to read.
const oneTable = (name) => ({ since: FORMATS_VERSION, dir: "locales", example: name, holdsAll: true, files: (dir) => [join(dir, name)], path: (dir) => join(dir, name) });

// Where the tools of each format keep each language. `since` is the first version of an instance that reads
// it, when that is not every one. `dir` is where a project usually has the files, or the first of several
// places. `files` lists those under it, `languages` tells which ones a file holds (null for the base language,
// where its file does not name it), and `path` is where a new one goes.
const LAYOUTS = {
  json: byLanguage("locales", [".json"]),
  "flat-json": byLanguage("locales", [".json"]),
  csv: byLanguage("locales", [".csv"]),
  po: byLanguage("locales", [".po"]),
  xliff: byLanguage("locales", [".xlf", ".xliff"]),
  "android-xml": resourceFolders(APP_FILES_VERSION, "app/src/main/res", androidFolder),
  "ios-strings": languageFolders(APP_FILES_VERSION, "Localizable.strings"),
  xcstrings: {
    since: APP_FILES_VERSION,
    dir: ".",
    example: "Localizable.xcstrings",
    holdsAll: true,
    files: (dir) => [join(dir, "Localizable.xcstrings")],
    languages(file) {
      const { sourceLanguage, strings } = parsedFile(file) ?? {};
      const others = Object.values(strings ?? {}).flatMap((entry) => Object.keys(entry?.localizations ?? {}));
      return [...new Set([sourceLanguage, ...others])].filter((tag) => TAG.test(tag ?? ""));
    },
    path: (dir) => join(dir, "Localizable.xcstrings"),
  },
  arb: {
    since: APP_FILES_VERSION,
    dir: "lib/l10n",
    example: "app_en.arb",
    files: (dir) => namesIn(dir).filter((name) => name.endsWith(".arb")).map((name) => join(dir, name)),
    languages: (file) => [parsedFile(file)?.["@@locale"] ?? arbName(file)?.tag ?? ""].filter((tag) => TAG.test(tag)),
    path(dir, tag) {
      const named = this.files(dir).map(arbName).find(Boolean);
      return join(dir, `${named ? named.prefix : "app_"}${tag.replace(/-/g, "_")}.arb`);
    },
  },
  i18next: {
    since: FORMATS_VERSION,
    dir: ["public/locales", "locales"],
    example: (namespace) => `en/${namespace}.json`,
    // a folder for each language with a file for each namespace, or one file for each language
    flat: (dir) => LAYOUTS.json.files(dir).filter((file) => isLanguage(langFromFilename(file))),
    files(dir, namespace) {
      const flat = this.flat(dir);
      return flat.length ? flat : namesIn(dir).filter(isLanguage).map((folder) => join(dir, folder, this.name(dir, namespace)));
    },
    // the name i18next itself gives the namespace when an app names none
    name(dir, namespace) {
      const isThere = (name) => namesIn(dir).some((folder) => isLanguage(folder) && existsSync(join(dir, folder, name)));
      return namespace === "default" && !isThere("default.json") && isThere("translation.json") ? "translation.json" : `${namespace}.json`;
    },
    languages(file, namespace) {
      const own = langFromFilename(file);
      return [own && own !== namespace ? own : isLanguage(folderOf(file)) ? folderOf(file) : own].filter(Boolean);
    },
    path(dir, tag, isBase, namespace) {
      return this.flat(dir).length ? join(dir, `${tag}.json`) : join(dir, tag, this.name(dir, namespace));
    },
  },
  yaml: byLanguage("locales", [".yaml", ".yml"], { since: FORMATS_VERSION }),
  "flat-yaml": byLanguage("locales", [".yaml", ".yml"], { since: FORMATS_VERSION }),
  "rails-yaml": byLanguage("config/locales", [".yml", ".yaml"], {
    since: FORMATS_VERSION,
    // devise.vi.yml has its language inside
    languages: (file) => [langFromFilename(file) ?? yamlRoots(textOf(file))[0]?.name ?? ""].filter((tag) => TAG.test(tag)),
  }),
  properties: bundles("src/main/resources", "messages", "_", ".properties"),
  resx: bundles("Resources", "Strings", ".", ".resx"),
  xlsx: oneTable("translations.xlsx"),
  "ios-stringsdict": languageFolders(FORMATS_VERSION, "Localizable.stringsdict"),
  "compose-xml": resourceFolders(FORMATS_VERSION, "composeApp/src/commonMain/composeResources", (tag) => androidFolder(tag, {})),
  "apple-xliff": {
    since: FORMATS_VERSION,
    dir: ".",
    example: "en.xcloc/Localized Contents/en.xliff",
    // what Xcode exports is a folder for each language, and older versions wrote the file alone
    files(dir) {
      const folders = namesIn(dir).filter((name) => name.endsWith(".xcloc") && TAG.test(basename(name, ".xcloc")));
      const files = folders.map((name) => join(dir, name, "Localized Contents", `${basename(name, ".xcloc")}.xliff`)).filter((file) => existsSync(file));
      const exported = new Set(files.map((file) => basename(file)));
      return [...files, ...namesIn(dir).filter((name) => name.endsWith(".xliff") && langFromFilename(name) && !exported.has(name)).map((name) => join(dir, name))];
    },
    languages: (file) => [langFromFilename(file) ?? /\btarget-language\s*=\s*["']([^"']+)["']/.exec(textOf(file))?.[1] ?? ""].filter((tag) => TAG.test(tag)),
    path: (dir, tag) => join(dir, `${tag}.xliff`),
  },
};
const CSV_TABLE = oneTable("translations.csv");
const exampleOf = ({ example }, namespace) => (typeof example === "function" ? example(namespace) : example);

function checkFormat(format, jsonMode) {
  if (!Object.hasOwn(LAYOUTS, format)) die(`unknown format '${format}' (${Object.keys(LAYOUTS).join(", ")})`, 2, jsonMode);
}

// One entry for each language in these files of an app. A language the project has is named as the
// project names it.
function appFiles(layout, files, namespace, langs, jsonMode) {
  const base = langs?.find((l) => l.is_base)?.tag;
  const found = files.flatMap((file) => layout.languages(file, namespace).map((tag) => ({ file, tag })));
  const unnamed = found.findIndex((f) => f.tag === null);
  if (unnamed >= 0 && !base) {
    die(`${found[unnamed].file} holds the base language, which this key cannot look up: it needs the read scope`, 1, jsonMode, { code: "forbidden" });
  }
  const list = found.map(({ file, tag }) => ({ file, lang: tag === null ? base : projectTag(tag, langs) }));
  const named = unnamed < 0 ? undefined : list.find((f, i) => i !== unnamed && f.lang === base);
  if (!named) return list;
  const [plain, own] = [list[unnamed].file, named.file];
  // Java and .NET take the file without a language for whatever no other file has, next to one of the base language.
  if (folderOf(plain) !== "values") {
    process.stderr.write(`note: ${plain} is left alone, as ${own} has ${base}, the base language of the project\n`);
    return list.filter((f, i) => i !== unnamed);
  }
  // values has no language in its name. With a folder for the base language next to it, it is most
  // likely in another one, whose texts would go in as those of the base language.
  die(
    `${plain} and ${own} would both be ${base}, the base language of the project. If values is in another language, make that one the base: locodeck languages add <tag> --base. If not, remove ${own}`,
    1,
    jsonMode,
    { code: "ambiguous_language" },
  );
}
const projectTag = (tag, langs) => langs?.find((l) => sameLanguage(l.tag, tag))?.tag ?? canonicalTag(tag);

// The place where a format has its files: the first of its places that has some.
function defaultDir(format, namespace) {
  const layout = LAYOUTS[format];
  const places = [layout.dir].flat();
  return places.find((place) => layout.files(place, namespace).some((file) => existsSync(file))) ?? places[0];
}

// The folder of a link is where the files of its format are. Those that are not in `locales` have their own places.
function filesDir(format, flags, link, namespace) {
  const linked = link.format || "json";
  const elsewhere = linked !== format && [linked, format].some((id) => LAYOUTS[id]?.dir !== "locales");
  return flags.dir || (!elsewhere && link.dir) || defaultDir(format, namespace);
}

// ---------- files with many strings ----------

// The most strings of one part. An instance takes 2,000 in one import (worker/routes/transfer.ts), but it writes
// them in one go, and all others have to wait meanwhile. A dry run writes nothing, and reads the project once a part.
const PART_MAX = 500;
const DRY_PART_MAX = 2000;

// From FORMATS_VERSION on an instance takes the parts out of a file itself, by an offset. The formats that
// older ones read come apart here, so that such a file goes up to them too.
//
// How the files of each of these formats come apart. `strings` lists what is a string in the file by `key`, with
// `entries` where one makes several strings of the project, and `part` gives the file with only the
// strings whose key `here` takes. The keys only sort the strings into parts: what they and their texts
// mean is for the instance to read.
const isBranch = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const keep = (object, takes) => Object.fromEntries(Object.entries(object).filter(([name]) => takes(name)));

function jsonFile(data) {
  if (!isBranch(data)) return null;
  const under = (path, name) => (path ? `${path}.${name}` : name);
  const leaves = (node, path) =>
    Object.entries(node).flatMap(([name, value]) => (isBranch(value) ? leaves(value, under(path, name)) : [{ key: under(path, name) }]));
  const prune = (node, path, here) =>
    Object.fromEntries(
      Object.entries(node)
        .filter(([name, value]) => isBranch(value) || here(under(path, name)))
        .map(([name, value]) => [name, isBranch(value) ? prune(value, under(path, name), here) : value]),
    );
  return { strings: leaves(data, ""), part: (here) => prune(data, "", here) };
}

function catalogFile(text) {
  const catalog = jsonOf(text);
  if (!isBranch(catalog?.strings)) return null;
  return {
    strings: Object.keys(catalog.strings).map((key) => ({ key })),
    part: (here) => JSON.stringify({ ...catalog, strings: keep(catalog.strings, here) }),
  };
}

// What @title says about title goes along with it, and @@locale and the like are in every part.
function arbFile(text) {
  const file = jsonOf(text);
  if (!isBranch(file)) return null;
  return {
    strings: Object.keys(file).filter((name) => !name.startsWith("@")).map((key) => ({ key })),
    part: (here) => JSON.stringify(keep(file, (name) => name.startsWith("@@") || here(name.replace(/^@/, "")))),
  };
}

// In the other formats a part is the file without the strings of the other parts, so that the header
// of a .po file, the <file> around an XLIFF unit and whatever else a string needs are in each. The
// lines of the strings left out are there too, empty: a line that an error names is that of the file.
const textFile = (find) => (text) => {
  const strings = find(text);
  const part = (here) => {
    let out = "";
    let at = 0;
    for (const { key, start, end } of strings) {
      if (here(key)) continue;
      out += text.slice(at, start) + text.slice(start, end).replace(/[^\n]+/g, "");
      at = end;
    }
    return out + text.slice(at);
  };
  return { strings, part };
};

function csvStrings(text) {
  const rows = [];
  let [start, comma, quoted] = [0, -1, false];
  for (let at = 0; at <= text.length; at++) {
    if (text[at] === '"') quoted = !quoted;
    else if (text[at] === "," && !quoted && comma < 0) comma = at;
    else if (at === text.length || (text[at] === "\n" && !quoted)) {
      if (comma >= 0) rows.push({ start, end: at + 1, key: text.slice(start, comma).replace(/"("?)/g, "$1") });
      [start, comma] = [at + 1, -1];
    }
  }
  return rows.slice(1); // the first one names the columns
}

// An entry ends where the comments, the context or the msgid of the next begin. An empty line ends none:
// it can stand in an entry, or between one and the flag above it.
function poStrings(text) {
  const entries = [];
  let entry = null;
  let field = "";
  let at = 0;
  const close = () => {
    // the header is the entry whose msgid is empty
    if (entry?.key) entries.push(entry);
    [entry, field] = [null, ""];
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const start = at;
    at += raw.length + 1;
    const word = /^(?:#|[a-z_]+)/.exec(line)?.[0];
    const next = word === "#" ? entry?.ends : (word === "msgid" || word === "msgctxt") && typeof entry?.key === "string";
    if (!line) continue;
    if (next) close();
    entry ??= { start, end: at, key: null, ends: false };
    entry.end = at;
    if (word === "#") continue;
    field = word ?? field;
    if (field === "msgstr") entry.ends = true;
    if (field === "msgid") entry.key = (entry.key ?? "") + line.slice(line.indexOf('"') + 1, -1);
  }
  close();
  return entries;
}

const XML = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)([^\s\/>!?]+)((?:"[^"]*"|'[^']*'|[^"'>])*)>/g;
function xmlAttribute(attributes, wanted) {
  for (const [, name, double, single] of attributes.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) if (name === wanted) return double ?? single;
  return null;
}

// The elements that `keyOf` finds a key for, by their name and attributes.
const xmlStrings = (keyOf) => (text) => {
  const elements = [];
  let open = null;
  for (const { 0: token, 1: closing, 2: name, 3: attributes, index } of text.matchAll(XML)) {
    if (!name) continue;
    if (!open) {
      const key = closing ? null : keyOf(name, attributes);
      if (!key) continue;
      open = { name, key, start: index, items: 0 };
    } else if (name === "item" && !closing) open.items++;
    if (name !== open.name || !(closing || attributes.endsWith("/"))) continue;
    elements.push({ start: open.start, end: index + token.length, key: open.key, entries: name === "string-array" ? open.items : 1 });
    open = null;
  }
  return elements;
};

const ANDROID_STRINGS = new Set(["string", "plurals", "string-array"]);
const androidKey = (name, attributes) =>
  ANDROID_STRINGS.has(name) || (name === "item" && xmlAttribute(attributes, "type") === "string") ? xmlAttribute(attributes, "name") : null;

// key = value; or key; where the value may be a ( list ) or a { dictionary } with a ; of its own
const IOS_TOKEN = /\/\/[^\n\r\u2028\u2029]*|\/\*[\s\S]*?\*\/|"[^"\\]*(?:\\[\s\S][^"\\]*)*"|'[^'\\]*(?:\\[\s\S][^'\\]*)*'|[\w$\/:.-]+|[(){}<>;]/g;
function iosStrings(text) {
  const pairs = [];
  let [start, key, depth] = [0, null, 0];
  for (const { 0: token, index } of text.matchAll(IOS_TOKEN)) {
    if (token.startsWith("//") || token.startsWith("/*")) continue;
    if ("({<".includes(token)) depth++;
    else if (")}>".includes(token)) depth--;
    else if (token !== ";") key ??= token.replace(/^["']|["']$/g, "");
    else if (depth === 0) {
      const end = index + 1;
      if (key !== null) pairs.push({ start, end, key });
      [start, key] = [end, null];
    }
  }
  return pairs;
}

const LARGE_FILES = new Map([
  ["json", jsonFile],
  ["flat-json", jsonFile],
  ["csv", textFile(csvStrings)],
  ["po", textFile(poStrings)],
  ["xliff", textFile(xmlStrings((name, attributes) => (name === "trans-unit" ? xmlAttribute(attributes, "id") : null)))],
  ["android-xml", textFile(xmlStrings(androidKey))],
  ["ios-strings", textFile(iosStrings)],
  ["xcstrings", catalogFile],
  ["arb", arbFile],
]);

// What to send for a file, one import each. Strings with the same key go into the same part, in their
// order, so the instance decides between them as it does in a whole file. A file that cannot be read
// here goes up as it is, and the instance says what is wrong with it.
function importParts(format, data, most) {
  const file = LARGE_FILES.get(format)?.(data);
  if (!file) return [data];
  const sizes = new Map();
  for (const { key, entries = 1 } of file.strings) sizes.set(key, (sizes.get(key) ?? 0) + entries);
  const partOf = new Map();
  let [last, room] = [0, most];
  for (const [key, size] of sizes) {
    if (size > room && room < most) [last, room] = [last + 1, most];
    partOf.set(key, last);
    room -= size;
  }
  if (last === 0) return [data];
  return Array.from({ length: last + 1 }, (_, n) => file.part((key) => (partOf.get(key) ?? 0) === n));
}

// Whether a CSV file has more than the columns key and text, which are all that an older instance reads.
const isTable = (csv) => csv.trim() !== "" && !/^\s*"?key"?\s*,\s*"?text"?\s*(?:[,\n]|$)/.test(csv);

// The answers to the parts of a file, as one import of the whole file would answer.
function wholeAnswer([{ next_offset, ...first }, ...others]) {
  if (!others.length) return first;
  const all = { ...first };
  for (const { next_offset: more, ...answer } of others) {
    // where the instance takes the parts, each answer has the number of the whole file
    if (next_offset) delete answer.total_entries;
    for (const [name, value] of Object.entries(answer)) if (typeof value === "number") all[name] = (all[name] ?? 0) + value;
    if (answer.new_keys) all.new_keys = [...all.new_keys, ...answer.new_keys];
    if (answer.absent_keys) {
      // what one part lacks may be in another
      const absent = new Set(answer.absent_keys);
      all.absent_keys = all.absent_keys.filter((key) => absent.has(key));
    }
    if (answer.left_out) all.left_out = [...(all.left_out ?? []), ...answer.left_out];
  }
  // what stands around the strings is in every part, and is named once
  if (all.left_out) all.left_out = [...new Map(all.left_out.map((it) => [JSON.stringify([it.key, it.language, it.reason]), it])).values()];
  return all;
}

// What a file of the app or the project had no place for, below the line about the file.
const LEFT_OUT_SHOWN = 20;
function printLeftOut(list) {
  for (const { key, language, reason } of list.slice(0, LEFT_OUT_SHOWN)) process.stdout.write(`  left out: ${key} (${language}): ${reason}\n`);
  if (list.length > LEFT_OUT_SHOWN) process.stdout.write(`  and ${list.length - LEFT_OUT_SHOWN} more, which --json lists\n`);
}

// ---------- commands ----------

const commands = {};

const LOGIN_USAGE =
  "usage: locodeck login --project <slug> [--wait] [--replace] | --email <email> [--password <password>] | --code <6 digits> | --token <pat> | --api-key <ldk_prj_...> --project <slug>";

commands.login = async ({ flags, jsonMode }) => {
  const cfg = loadConfig();
  if (flags["api-key"]) return saveProjectKey(flags, cfg, jsonMode);
  if (!flags.token && !flags.email && !flags.password && !flags.code && contextProject(flags)) return deviceLogin(flags, jsonMode);
  if (flags.wait) die("--wait goes with --project: locodeck login --project <slug> --wait", 2, jsonMode);
  if (flags.replace) die("--replace goes with --project: locodeck login --project <slug> --replace", 2, jsonMode);
  if (flags.code) return finishCodeLogin(flags, cfg, jsonMode);
  const baseUrl = trimSlash(flags["base-url"] || process.env.LOCODECK_BASE_URL || DEFAULT_BASE_URL);
  if (typeof flags.email === "string" && flags.email && flags.password === undefined && !flags.token) return startCodeLogin(flags.email, baseUrl, jsonMode);
  let token = flags.token;
  let user;
  if (token) {
    if (token.startsWith("ldk_prj_")) {
      die("that is a project API key: run `locodeck login --api-key <key> --project <slug>`", 2, jsonMode);
    }
    user = (await call("GET", "/v1/me", { token, baseUrl, jsonMode })).user;
  } else {
    const { email, password } = flags;
    if (!email || !password) die(LOGIN_USAGE, 2, jsonMode);
    const res = await call("POST", "/v1/auth/login", { body: { email, password }, baseUrl, jsonMode });
    token = res.token;
    user = res.user;
  }
  // saved only once the server accepted it; project keys saved earlier stay
  saveConfig({ ...cfg, base_url: baseUrl, token });
  if (!jsonMode) process.stdout.write(`logged in as ${user.email}\n`);
  out({ user }, jsonMode);
};

// `login --email <email>` without a password asks for a code by email, and `login --code <digits>` signs
// in with it (worker/login-code.ts). The code works only with the secret this machine got when it asked,
// which waits in the config file.
async function startCodeLogin(email, baseUrl, jsonMode) {
  const asked = await call("POST", "/v1/auth/code", { body: { email }, baseUrl, jsonMode, allow: [404] });
  if (!asked) die(`${baseUrl} has no sign-in with a code: pass --password too`, 1, jsonMode, { code: "not_found" });
  const expires_at = new Date(Date.now() + asked.expires_in * 1000).toISOString();
  saveConfig({ ...loadConfig(), pending_code: { base_url: baseUrl, email, request: asked.request, expires_at } });
  const next = "locodeck login --code <6 digits>";
  if (!jsonMode) process.stdout.write(`if ${email} has an account on ${baseUrl}, 6 digits are on their way to it\nthen run: ${next}\n`);
  out({ status: "pending", email, base_url: baseUrl, expires_at, next }, jsonMode);
}

async function finishCodeLogin(flags, cfg, jsonMode) {
  const { code, "other-access": answer } = flags;
  if (typeof code !== "string" || (answer !== undefined && answer !== "keep" && answer !== "end")) {
    die("usage: locodeck login --code <6 digits> [--other-access keep|end]", 2, jsonMode);
  }
  const pending = cfg.pending_code;
  const given = flags["base-url"] || process.env.LOCODECK_BASE_URL;
  if (!pending?.request || (given && trimSlash(given) !== pending.base_url)) {
    die(`no code was asked for${given ? ` on ${trimSlash(given)}` : ""}: run \`locodeck login --email <email>\` first`, 2, jsonMode);
  }
  const { base_url: baseUrl, email } = pending;
  const res = await request(
    `${baseUrl}/v1/auth/code/verify`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ request: pending.request, code, ...(answer ? { other_access: answer } : {}) }),
    },
    { baseUrl, jsonMode, allow: [409, 410] },
  );
  const body = await res.json().catch(() => null);
  const { pending_code, ...rest } = loadConfig();
  if (res.status === 410) {
    saveConfig(rest);
    die(`that code no longer works: run \`locodeck login --email ${email}\` for a new one`, 1, jsonMode, { code: "expired" });
  }
  if (body?.error?.code === "confirm_access") {
    const { details } = body.error;
    const ways = [...(details.password ? ["a password"] : []), ...details.providers.map((p) => `${p.provider} (${p.label})`)];
    die(
      `the account of ${email} was made on ${details.created_at.slice(0, 10)}${ways.length ? ` and also opens with ${words(ways, "and")}` : ""}. ` +
        "Run the command again with --other-access keep if that was you, or with --other-access end to end every other way in",
      1,
      jsonMode,
      { code: "confirm_access", details },
    );
  }
  if (!res.ok) die(apiErrorMessage(res, body, jsonMode), 1, jsonMode, { code: body?.error?.code || "http", details: body?.error?.details });
  saveConfig({ ...rest, base_url: baseUrl, token: body.token });
  if (!jsonMode) process.stdout.write(`logged in as ${body.user.email}\n`);
  out({ user: body.user }, jsonMode);
}

// `login --api-key <key> --project <slug>`: keeps a project key on this machine, outside the
// repository, so the CLI and `locodeck mcp` use it for that project without an environment variable.
async function saveProjectKey(flags, cfg, jsonMode) {
  const key = flags["api-key"];
  const project = contextProject(flags);
  if (!project) die("usage: locodeck login --api-key <ldk_prj_...> --project <slug>", 2, jsonMode);
  if (!key.startsWith("ldk_prj_")) {
    die("--api-key takes a project API key (ldk_prj_...); sign in with --token for a personal access token", 2, jsonMode);
  }
  // the key is checked against, and saved for, the instance resolveAuth would send it to
  const { baseUrl } = resolveAuth(flags);
  const p = await call("GET", `/v1/projects/${encodeURIComponent(project)}`, { token: key, baseUrl, jsonMode });
  const apiKeys = { ...(cfg.api_keys || {}) };
  apiKeys[baseUrl] = { ...(apiKeys[baseUrl] || {}), [p.slug]: key };
  saveConfig({ ...cfg, api_keys: apiKeys });
  if (!jsonMode) process.stdout.write(`saved the API key for project '${p.slug}' (${p.name}) on ${baseUrl}\n`);
  out({ project: { slug: p.slug, name: p.name }, base_url: baseUrl }, jsonMode);
}

// `login --project <slug>` with no credential: a sign-in that the project's owner or a member approves in the
// browser (worker/device.ts), so nobody copies a key. The first run prints a link and a code and
// keeps the pending request in the config file. Running it again, or with --wait, collects a new
// project API key once the request is approved and saves it like `login --api-key`; --wait also
// waits for the decision. The key is never printed, not even with --json.
async function deviceLogin(flags, jsonMode) {
  const project = contextProject(flags);
  const link = loadLink();
  const unnamed = [process.env.LOCODECK_BASE_URL, link?.project === project && link?.base_url, DEFAULT_BASE_URL].filter(Boolean).map(trimSlash);
  const baseUrl = trimSlash(flags["base-url"] || unnamed[0]);
  // the commands shown leave the instance out only when nothing here points to another one
  const onBase = unnamed.every((url) => url === baseUrl) ? [] : ["--base-url", baseUrl];
  const again = ["locodeck login --project", project, ...onBase, ...(flags.replace ? ["--replace"] : [])].join(" ");

  // A key saved for the project that still works and may read and write is kept, so running a setup
  // again asks nobody. One the owner revoked is replaced, and so is one with fewer scopes, such as a
  // key saved to pull translations: the setup pushes. An approved key may read and write, nothing
  // else (worker/device.ts), so replacing a key that may also translate would take that away on this
  // machine: that needs --replace.
  const saved = savedKey(loadConfig(), baseUrl, project);
  if (saved) {
    const res = await request(
      `${baseUrl}/v1/projects/${encodeURIComponent(project)}`,
      { headers: { authorization: `Bearer ${saved}` } },
      { baseUrl, jsonMode, allow: [401, 403, 404] },
    );
    if (res.ok) {
      const p = await res.json();
      // an instance from before `access` does not say what the key may do: it is kept, as it was then
      const scopes = Array.isArray(p.access?.scopes) ? p.access.scopes : null;
      if (!scopes || (scopes.includes("read") && scopes.includes("write"))) {
        if (!jsonMode) process.stdout.write(`this machine already has a working key for project '${p.slug}' (${p.name}) on ${baseUrl}\n`);
        return out({ status: "approved", already: true, project: { slug: p.slug, name: p.name }, base_url: baseUrl }, jsonMode);
      }
      const lost = scopes.filter((s) => s !== "read" && s !== "write");
      if (lost.length && !flags.replace) {
        const missing = ["read", "write"].filter((s) => !scopes.includes(s));
        die(
          `the key saved for project '${p.slug}' on ${baseUrl} may ${words(scopes, "and")} but not ${words(missing, "or")}, ` +
            `and a key approved in the browser may not ${words(lost, "or")}: run \`${again} --replace\` to replace it anyway, ` +
            `or create a key that may ${words(["read", "write", ...lost], "and")} in the dashboard and save it ` +
            `with \`${["locodeck login --api-key <key> --project", p.slug, ...onBase].join(" ")}\``,
          2,
          jsonMode,
          { code: "replace_required" },
        );
      }
      if (!jsonMode) {
        const can = scopes.length ? `may only ${scopes.join(" and ")}` : "may do nothing";
        process.stdout.write(
          `the key saved for project '${p.slug}' on ${baseUrl} ${can}: asking for one that may read and write, to replace it` +
            (lost.length ? `; the new key may not ${words(lost, "or")}` : "") +
            "\n",
        );
      }
    }
  }

  // A request this machine started before: collected, reused, or dropped once it is over. The server
  // says whether it is over, not the deadline saved with it: an approval moves the deadline on, and
  // the clock here may differ from the server's.
  let pending = pendingLogin(loadConfig(), baseUrl, project);
  if (pending) {
    const res = await collectDeviceKey(baseUrl, pending, jsonMode);
    if (res.status === 200) return finishDeviceLogin(baseUrl, project, res.body, jsonMode);
    if (res.status === 403) {
      updatePending(baseUrl, project, null);
      // the server says why; the command to ask again is this machine's, with its base URL and flags
      const reason = noKeyReason(res, `someone with access to project '${project}' denied this sign-in request`);
      die(withAskAgain(reason, again), 1, jsonMode, { code: "access_denied" });
    }
    if (res.status === 202) {
      if (typeof res.body?.expires_at === "string") pending = { ...pending, expires_at: res.body.expires_at };
    } else {
      pending = null;
    }
  }
  if (!pending) {
    const res = await request(
      `${baseUrl}/v1/auth/device`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ project, client_name: `locodeck CLI on ${hostname()}` }),
      },
      { baseUrl, jsonMode, allow: [404] },
    );
    const body = await res.json().catch(() => null);
    if (res.status === 404 || !body?.device_code) {
      die(
        `${baseUrl} cannot approve sign-ins in the browser: create an API key for '${project}' in its dashboard and run \`locodeck login --api-key <key> --project ${project} --base-url ${baseUrl}\``,
        1,
        jsonMode,
        { code: "unsupported" },
      );
    }
    pending = {
      device_code: body.device_code,
      user_code: body.user_code,
      verification_uri: body.verification_uri,
      verification_uri_complete: body.verification_uri_complete,
      expires_at: body.expires_at,
      interval: body.interval,
    };
    updatePending(baseUrl, project, pending);
  }

  const minutes = Math.max(1, Math.round((Date.parse(pending.expires_at) - Date.now()) / 60_000));
  const steps =
    `To give this machine access to project '${project}' on ${baseUrl}, open this link in a browser where you ` +
    `are signed in to locodeck:\n\n  ${pending.verification_uri_complete}\n\n` +
    `Check that the page shows the code ${pending.user_code}, then approve. The request expires in ${minutes} minute${minutes === 1 ? "" : "s"}.\n`;
  if (!flags.wait) {
    if (!jsonMode) process.stdout.write(`${steps}Once it is approved, run: ${again} --wait\n`);
    return out(
      {
        status: "pending",
        project,
        base_url: baseUrl,
        user_code: pending.user_code,
        verification_uri: pending.verification_uri,
        verification_uri_complete: pending.verification_uri_complete,
        expires_at: pending.expires_at,
        next: `${again} --wait`,
      },
      jsonMode,
    );
  }

  // --wait: the steps go to stderr with --json, so stdout holds only the result
  (jsonMode ? process.stderr : process.stdout).write(`${steps}Waiting for the decision...\n`);
  for (;;) {
    await sleep(Math.max(1, Number(pending.interval) || 5) * 1000);
    const res = await collectDeviceKey(baseUrl, pending, jsonMode);
    if (res.status === 200) return finishDeviceLogin(baseUrl, project, res.body, jsonMode);
    if (res.status === 202) continue;
    updatePending(baseUrl, project, null);
    if (res.status === 403) {
      const reason = noKeyReason(res, `someone with access to project '${project}' denied this sign-in request`);
      die(withAskAgain(reason, again), 1, jsonMode, { code: "access_denied" });
    }
    die(`the sign-in request expired before it was approved; run \`${again}\` to start a new one`, 1, jsonMode, {
      code: "expired",
    });
  }
}

// One check of a pending request: 200 with the key, 202 still pending, 403 no key, 410 over.
async function collectDeviceKey(baseUrl, pending, jsonMode) {
  const res = await request(
    `${baseUrl}/v1/auth/device/token`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device_code: pending.device_code }) },
    { baseUrl, jsonMode, allow: [403, 404, 410] },
  );
  return { status: res.status === 404 ? 410 : res.status, body: await res.json().catch(() => null) };
}

// Why a 403 gives no key: the request was denied, or whoever approved it has lost access to the
// project. The server's message says which; an instance that gives none was denied.
function noKeyReason(res, fallback) {
  const message = res.body?.error?.message;
  return typeof message === "string" && message ? message : fallback;
}

// The reason with the command that asks again on this machine (its project, base URL and flags):
// it takes the place of the generic command a server's message names, or else follows the reason.
function withAskAgain(reason, again) {
  const generic = "`locodeck login --project <slug>`";
  if (reason.includes(generic)) return reason.replace(generic, `\`${again}\``);
  return `${reason.replace(/\.$/, "")}; run \`${again}\` to ask again`;
}

function finishDeviceLogin(baseUrl, project, got, jsonMode) {
  const slug = got.project?.slug || project;
  // read again: another command may have saved something while this one waited
  const cfg = loadConfig();
  const apiKeys = { ...(cfg.api_keys || {}) };
  apiKeys[baseUrl] = { ...(apiKeys[baseUrl] || {}), [slug]: got.key };
  saveConfig(withPending({ ...cfg, api_keys: apiKeys }, baseUrl, project, null));
  if (!jsonMode) {
    process.stdout.write(
      `approved: saved a key for project '${slug}' (${got.project?.name ?? slug}) on ${baseUrl} in ${CONFIG_FILE}, ` +
        `named "${got.name}" with the ${got.scopes.join(" and ")} scopes\n`,
    );
  }
  out({ status: "approved", project: got.project, base_url: baseUrl, key_name: got.name, scopes: got.scopes }, jsonMode);
}

// Pending sign-in requests live in the config file, by instance and project. The device code in
// them collects the key, so it stays in the file, which only this user can read.
function pendingLogin(cfg, baseUrl, project) {
  const forBase = cfg.pending_logins?.[baseUrl];
  const entry = forBase && Object.hasOwn(forBase, project) ? forBase[project] : null;
  return entry && typeof entry.device_code === "string" && typeof entry.expires_at === "string" ? entry : null;
}

function withPending(cfg, baseUrl, project, entry) {
  const all = { ...(cfg.pending_logins || {}) };
  const forBase = { ...(all[baseUrl] || {}) };
  if (entry) forBase[project] = entry;
  else delete forBase[project];
  if (Object.keys(forBase).length) all[baseUrl] = forBase;
  else delete all[baseUrl];
  const next = { ...cfg, pending_logins: all };
  if (!Object.keys(all).length) delete next.pending_logins;
  return next;
}

function updatePending(baseUrl, project, entry) {
  saveConfig(withPending(loadConfig(), baseUrl, project, entry));
}

commands.logout = async ({ jsonMode }) => {
  const cfg = loadConfig();
  const keys = Object.values(cfg.api_keys || {}).reduce((n, byProject) => n + Object.keys(byProject || {}).length, 0);
  // The saved login is removed here whatever the instance answers. Asking the instance that issued
  // it to revoke it goes out even over plain HTTP (a login saved by an older CLI), since that only
  // takes access away; when the instance does not confirm, the user is told to revoke it there.
  let revoked = null;
  let warning = null;
  if (cfg.token) {
    const base = trimSlash(cfg.base_url || DEFAULT_BASE_URL);
    let why = null;
    try {
      const res = await fetch(`${base}/v1/auth/logout`, {
        method: "POST",
        headers: { authorization: `Bearer ${cfg.token}` },
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      // 401: the instance no longer knows the token, so nothing is left to revoke
      if (!res.ok && res.status !== 401) why = `HTTP ${res.status}`;
    } catch (e) {
      why = e?.name === "TimeoutError" ? "no answer within 10 seconds" : e.message;
    }
    revoked = why === null;
    if (why) {
      warning =
        `${base} did not confirm that it revoked the login (${why}), so it is only gone from this machine: ` +
        `revoke it in the dashboard, under Connect, Tokens (${base}/#/developers/tokens)`;
    }
  }
  saveConfig({});
  if (!jsonMode) {
    process.stdout.write(keys ? `logged out and removed ${keys} saved project key${keys === 1 ? "" : "s"}\n` : "logged out\n");
    if (warning) process.stderr.write(`warning: ${warning}\n`);
  }
  out({ ok: true, removed_project_keys: keys, ...(revoked === null ? {} : { revoked }), ...(warning ? { warning } : {}) }, jsonMode);
};

commands.whoami = async ({ flags, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  if (token.startsWith("ldk_prj_")) {
    const project = contextProject(flags);
    if (!project) {
      if (!jsonMode) process.stdout.write(`a project API key on ${baseUrl} (pass --project <slug> to check it)\n`);
      return out({ api_key: { project: null }, base_url: baseUrl }, jsonMode);
    }
    const p = await call("GET", `/v1/projects/${encodeURIComponent(project)}`, { token, baseUrl, jsonMode });
    if (!jsonMode) process.stdout.write(`API key for project '${p.slug}' (${p.name}) on ${baseUrl}\n`);
    return out({ api_key: { project: { slug: p.slug, name: p.name } }, base_url: baseUrl }, jsonMode);
  }
  const me = await call("GET", "/v1/me", { token, baseUrl, jsonMode });
  if (!jsonMode) process.stdout.write(`${me.user.email} (${me.user.name}) on ${baseUrl}\n`);
  out(me, jsonMode);
};

commands.projects = async ({ flags, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags, { user: true });
  const res = await call("GET", "/v1/projects", { token, baseUrl, jsonMode });
  if (jsonMode) return out(res, jsonMode);
  printTable(res.data, ["slug", "name", "created_at"]);
};

commands.init = async ({ flags, jsonMode }) => {
  const project = flags.project;
  if (!project) die("usage: locodeck init --project <slug>", 2, jsonMode);
  const format = flags.format || "json";
  checkFormat(format, jsonMode);
  const { token, baseUrl } = resolveAuth(flags);
  await call("GET", `/v1/projects/${encodeURIComponent(project)}`, { token, baseUrl, jsonMode });
  const { since } = LAYOUTS[format];
  if (since) await requireInstanceVersion(since, `init with --format ${format}`, { baseUrl, jsonMode });
  const namespace = flags.namespace || "default";
  const link = {
    project,
    base_url: baseUrl,
    namespace,
    format,
    dir: flags.dir || defaultDir(format, namespace),
  };
  writeFileSync(LINK_FILE, JSON.stringify(link, null, 2) + "\n");
  if (!jsonMode) process.stdout.write(`linked ${process.cwd()} to project '${project}' (${LINK_FILE})\n`);
  out(link, jsonMode);
};

commands.languages = async ({ flags, positional, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const sub = positional[0] || "list";
  if (sub === "note") return languageNote({ flags, words: positional.slice(1), project, token, baseUrl, jsonMode });
  const path = `/v1/projects/${encodeURIComponent(project)}/languages`;
  const list = async () => (await call("GET", path, { token, baseUrl, jsonMode })).data;

  if (sub === "list") {
    const langs = await list();
    if (jsonMode) return out({ data: langs }, jsonMode);
    printTable(langs.map((l) => ({ ...l, base: l.is_base ? "yes" : "" })), ["tag", "name", "base"]);
    return;
  }
  if (sub === "add") {
    const tags = positional.slice(1);
    if (tags.length === 0) die("usage: locodeck languages add <tag>... [--name <name>] [--base]", 2, jsonMode);
    if (tags.length > 1 && (flags.name || flags.base)) die("--name and --base take a single language", 2, jsonMode);
    // adding a language the project already has is a no-op, so a setup script can run again safely.
    // A key without the read scope cannot list them: then the server's conflict answer tells.
    const existing = new Set(((await listLanguages(project, { token, baseUrl, jsonMode })) ?? []).map((l) => l.tag));
    const results = [];
    for (const tag of tags) {
      if (existing.has(tag)) {
        results.push({ tag, created: false });
        continue;
      }
      const body = flags.name ? { tag, name: flags.name } : { tag };
      const res = await call("POST", path, { token, baseUrl, jsonMode, body, allow: [409] });
      if (!res) {
        existing.add(tag);
        results.push({ tag, created: false });
        continue;
      }
      existing.add(res.tag);
      results.push({ tag: res.tag, name: res.name, created: true });
    }
    if (flags.base) {
      await call("PATCH", `${path}/${encodeURIComponent(tags[0])}`, { token, baseUrl, jsonMode, body: { is_base: true } });
      results[0].is_base = true;
    }
    if (!jsonMode) {
      for (const r of results) process.stdout.write(r.created ? `added ${r.tag}\n` : `${r.tag} is already in '${project}'\n`);
      if (flags.base) process.stdout.write(`${tags[0]} is now the base language\n`);
    }
    out({ project, results }, jsonMode);
    return;
  }
  die(`unknown languages subcommand '${sub}' (list, add, note)`, 2, jsonMode);
};

// What a translator into a language has to know: shown, or changed when there is a text.
async function languageNote({ flags, words: [tag, note, ...rest], project, token, baseUrl, jsonMode }) {
  onlyFlags("languages note", flags, GLOBAL_FLAGS, jsonMode);
  if (!tag || rest.length) die('usage: locodeck languages note <tag> ["<text>"]. Put quotes around the text; an empty one takes the note away', 2, jsonMode);
  await requireInstanceVersion(MEMORY_VERSION, "languages note", { baseUrl, jsonMode });
  const path = `/v1/projects/${encodeURIComponent(project)}/languages`;
  if (note === undefined) {
    const { data } = await call("GET", path, { token, baseUrl, jsonMode });
    const language = data.find((l) => sameLanguage(l.tag, tag));
    if (!language) die(`not in project '${project}': ${tag}`, 1, jsonMode, { code: "not_found" });
    if (!jsonMode) process.stdout.write(`${language.note || `no note for ${language.tag}`}\n`);
    return out({ project, language: language.tag, note: language.note }, jsonMode);
  }
  const text = note.trim();
  await call("PATCH", `${path}/${encodeURIComponent(tag)}`, { token, baseUrl, jsonMode, body: { note: text } });
  if (!jsonMode) process.stdout.write(`note ${text ? "saved" : "cleared"} for ${tag}\n`);
  out({ project, language: tag, note: text }, jsonMode);
}

const GLOBAL_FLAGS = ["project", "base-url", "api-key", "token", "json"];
const PULL_FLAGS = ["file", "lang", "dir", "format", "namespace", "tag", "state", ...GLOBAL_FLAGS];

commands.pull = async ({ flags, jsonMode }) => {
  // a mistyped --tag must not write everything into the files
  onlyFlags("pull", flags, PULL_FLAGS, jsonMode);
  needValues(flags, ["tag", "state"], jsonMode);
  const { token, baseUrl } = resolveAuth(flags);
  const link = loadLink() || {};
  const project = resolveProject(flags, jsonMode);
  const instance = { baseUrl, jsonMode };
  const format = flags.file ? await formatFor(instance, flags.file, flags.format, link.format) : flags.format || link.format || "json";
  if (!format) die(`cannot detect the format of ${flags.file} (use --format)`, 2, jsonMode);
  checkFormat(format, jsonMode);
  const namespace = flags.namespace || link.namespace || "default";
  const dir = filesDir(format, flags, link, namespace);
  // an older instance would pass these over, and everything would be written
  const only = Object.fromEntries(["tag", "state"].filter((name) => flags[name] !== undefined).map((name) => [name, flags[name]]));
  if (Object.keys(only).length) await requireInstanceVersion(TAGS_VERSION, "pull with --tag or --state", instance);
  const { since } = LAYOUTS[format];
  if (since) await requireInstanceVersion(since, `pull with --format ${format}`, instance);
  if (only.tag !== undefined) {
    // a tag that no string has would empty the files
    await requireStrings({ tag: only.tag, namespace }, ": no file was written", { token, baseUrl, project, jsonMode });
  }
  const pullFiles = since || isFrom(await instanceVersion(instance), FORMATS_VERSION) ? pullInto : pullAnew;
  return pullFiles({ flags, only, format, dir, namespace, project, token, baseUrl, jsonMode });
};

// Writes the files of the formats that every instance knows from nothing, for one that cannot write into the
// files that are there.
async function pullAnew({ flags, only, format, dir, namespace, project, token, baseUrl, jsonMode }) {
  const ext = format === "json" || format === "flat-json" ? "json" : format === "xliff" ? "xlf" : format;
  const fileOf = (lang) => flags.file || join(dir, `${lang}.${ext}`);
  let languages;
  let spared = null;
  if (flags.file) {
    const lang = flags.lang || langFromFilename(flags.file);
    if (!lang) die("cannot detect language from filename; pass --lang", 2, jsonMode);
    if (lang.includes(",")) die("--file takes a single language", 2, jsonMode);
    languages = [lang];
  } else if (flags.lang) {
    languages = String(flags.lang).split(",");
  }
  if (!languages || sparesBase(flags)) {
    const res = await call("GET", `/v1/projects/${encodeURIComponent(project)}/languages`, { token, baseUrl, jsonMode });
    languages ??= res.data.map((l) => l.tag);
    if (sparesBase(flags)) {
      const base = res.data.find((l) => l.is_base)?.tag;
      spared = languages.find((lang) => sameLanguage(lang, base));
      languages = languages.filter((lang) => lang !== spared);
    }
  }

  if (!flags.file) mkdirSync(dir, { recursive: true });
  const written = [];
  for (const lang of languages) {
    const text = await call(
      "GET",
      `/v1/projects/${encodeURIComponent(project)}/export?${new URLSearchParams({ language: lang, format, namespace, ...only })}`,
      { token, baseUrl, raw: true, jsonMode },
    );
    const file = fileOf(lang);
    writeFileSync(file, text);
    written.push({ language: lang, file, bytes: text.length });
  }
  if (!jsonMode) for (const w of written) process.stdout.write(`wrote ${w.file} (${w.bytes} bytes)\n`);
  out({ project, written, ...leftAlone(spared, spared && fileOf(spared), jsonMode) }, jsonMode);
}

// Hardly a text of the base language is ever approved, so with --state its file would lose most of what the
// others are translated from. It is left alone unless --lang names the language.
const sparesBase = (flags) => flags.state !== undefined && !flags.lang;
function leftAlone(language, file, jsonMode) {
  if (!language) return {};
  if (!jsonMode) process.stderr.write(`note: ${file} is left alone, as --state would take texts of the base language out of it: name it with --lang ${language} to write it\n`);
  return { skipped: [{ language, file, reason: "base_language" }] };
}

// Writes the project's texts into the files that are there, so that comments, order and everything that
// is no translation stay. A language without a file gets one, for most formats once it has a text.
async function pullInto({ flags, only, format, dir, namespace, project, token, baseUrl, jsonMode }) {
  const api = `/v1/projects/${encodeURIComponent(project)}`;
  const langs = (await call("GET", `${api}/languages`, { token, baseUrl, jsonMode })).data;
  const wanted = flags.lang ? String(flags.lang).split(",").map((tag) => langs.find((l) => sameLanguage(l.tag, tag))?.tag ?? tag) : null;
  let layout = LAYOUTS[format];
  if (format === "csv") {
    // One file for each language where there are such files or one is named, else one with a column for each.
    const single = flags.file ? langFromFilename(flags.file) || wanted?.length === 1 : layout.files(dir).length && !existsSync(CSV_TABLE.path(dir));
    if (!single) layout = CSV_TABLE;
  }

  // The file of the base language goes along with the others: a translation leaves its file when the
  // string is gone from there and from the project, not when the project could not take it.
  let source = null;
  const base = langs.find((l) => l.is_base)?.tag;
  let targets;
  if (layout.holdsAll) {
    const file = flags.file || layout.path(dir);
    // asked for at once unless some languages are named, which older instances write into a catalog one by one
    targets = format === "xcstrings" ? (wanted ?? [null]).map((lang) => ({ lang, file })) : [{ lang: wanted, file }];
  } else if (flags.file) {
    const [found] = wanted ? wanted.map((lang) => ({ lang })) : appFiles(layout, [flags.file], namespace, langs, jsonMode);
    if (!found) die(`cannot tell the language of ${flags.file}; pass --lang`, 2, jsonMode);
    if (wanted?.length > 1) die("--file takes a single language", 2, jsonMode);
    targets = [{ lang: found.lang, file: flags.file }];
  } else {
    const there = appFiles(layout, layout.files(dir, namespace).filter((file) => existsSync(file)), namespace, langs, jsonMode);
    const origin = there.find((f) => f.lang === base);
    // With --tag the project answers with some of its strings, and one it left out would pass for gone: then no
    // string leaves a file. With --state it names all of them, and a text in another state leaves its file.
    if (origin && !Object.keys(only).length) source = readAppFile(origin.file, jsonMode).text;
    targets = (wanted ?? langs.map((l) => l.tag)).map((lang) => ({
      lang,
      file: there.find((f) => f.lang === lang)?.file ?? layout.path(dir, lang, lang === base, namespace),
    }));
  }
  // a file for all languages has the base texts whatever their state
  const spared = sparesBase(flags) && !layout.holdsAll ? targets.find(({ lang }) => lang === base) : null;
  targets = targets.filter((target) => target !== spared);

  const written = [];
  for (const { lang, file } of targets) {
    const now = fileThere(file, format, jsonMode);
    const res = await call("POST", `${api}/export`, {
      again: true,
      token,
      baseUrl,
      jsonMode,
      about: file,
      body: {
        format,
        namespace,
        ...only,
        ...(lang ? { language: lang } : {}),
        ...(now ? { data: now.text } : {}),
        ...(now && source !== null && lang !== base ? { source } : {}),
      },
    });
    // JSON and the like always got a file for each language, which the code that loads them may count on
    if (!now && !res.total_entries && layout.since) {
      if (!jsonMode) {
        process.stdout.write(`${lang ?? project}: no texts for ${file} yet\n`);
        printLeftOut(res.left_out);
      }
      continue;
    }
    const bytes = now ? now.encode(res.data) : Buffer.from(res.data, res.encoding === "base64" ? "base64" : "utf8");
    const changed = now?.text !== res.data;
    if (changed) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    }
    written.push({ language: lang, file, bytes: bytes.length, changed, left_out: res.left_out });
    if (!jsonMode) {
      process.stdout.write(changed ? `wrote ${file} (${bytes.length} bytes)\n` : `${file} is up to date\n`);
      printLeftOut(res.left_out);
    }
  }
  out({ project, written, ...leftAlone(spared?.lang, spared?.file, jsonMode) }, jsonMode);
}

// The project's languages, or null when this credential may not list them.
async function listLanguages(project, { token, baseUrl, jsonMode }) {
  const res = await call("GET", `/v1/projects/${encodeURIComponent(project)}/languages`, { token, baseUrl, jsonMode, allow: [401, 403, 404] });
  return res?.data ?? null;
}

// What a push keeps, deletes or only shows.
const PUSH_SWITCHES = ["missing", "prune", "dry-run", "force"];
const PUSH_FLAGS = [...PUSH_SWITCHES, "file", "lang", "dir", "format", "namespace", "tag", ...GLOBAL_FLAGS];
// The first version whose import knows these switches, the first one with a glossary and a text about the
// app, the first one with tags, actions on many strings, the trash and rights, the first one with the
// translation memory, notes of languages and checks that are errors or warnings, the first one with comments
// and an inbox, the first one with deliveries and sites, and the keys one request deletes at most.
const SAFE_PUSH_VERSION = "0.3.0";
const GLOSSARY_VERSION = "0.6.0";
const TAGS_VERSION = "0.8.0";
const MEMORY_VERSION = "0.9.0";
const COMMENTS_VERSION = "0.10.0";
const DELIVERY_VERSION = "0.11.0";
const DELETE_KEYS_MAX = 500;

// Where a mistyped flag would do more than was meant, it stops the command instead of being passed over.
function onlyFlags(command, flags, known, jsonMode) {
  const unknown = Object.keys(flags).find((name) => !known.includes(name));
  if (unknown !== undefined) die(`${command} has no --${unknown} (run 'locodeck help')`, 2, jsonMode);
}

// An instance ignores request fields it does not know, so an older one would overwrite what a switch
// is there to keep: it is asked for its version before anything is sent.
const isFrom = (running, version) => running.localeCompare(version, "en", { numeric: true }) >= 0;
const instanceVersion = async (instance) => (instance.running ||= String((await call("GET", "/v1/health", { baseUrl: instance.baseUrl, jsonMode: instance.jsonMode }))?.version ?? ""));
async function requireInstanceVersion(version, what, instance) {
  const running = await instanceVersion(instance);
  const { baseUrl, jsonMode } = instance;
  if (isFrom(running, version)) return running;
  die(`${what} needs locodeck ${version} or newer, and ${baseUrl} runs ${running || "an older version"}: update the instance first`, 1, jsonMode, {
    code: "instance_outdated",
  });
}

// The format of a file for this instance. What only the content of the file told, an older one takes for what
// it knows with this extension.
async function formatFor(instance, file, explicit, linked) {
  const format = fileFormat(file, explicit, linked);
  const older = explicit || format === linked ? null : { "apple-xliff": "xliff", "compose-xml": "android-xml" }[format];
  return older && !isFrom(await instanceVersion(instance), FORMATS_VERSION) ? older : format;
}

const count = (n, noun, nouns = `${noun}s`) => `${n} ${n === 1 ? noun : nouns}`;

commands.push = async ({ flags, positional, jsonMode }) => {
  needValues(flags, ["tag"], jsonMode);
  const { missing = false, prune = false, force = false, "dry-run": dryRun = false } = flags;
  const careful = missing || prune || dryRun;
  onlyFlags("push", flags, PUSH_FLAGS, jsonMode);
  const stray = positional.find((word) => careful || word.startsWith("-"));
  if (stray !== undefined) die(`push does not take '${stray}': name a file with --file or a directory with --dir`, 2, jsonMode);
  if (force && !prune) die("--force goes with --prune", 2, jsonMode);

  const { token, baseUrl } = resolveAuth(flags);
  const link = loadLink() || {};
  const project = resolveProject(flags, jsonMode);
  const linkedFormat = link.format || "json";
  if (flags.file && !existsSync(flags.file)) die(`file '${flags.file}' does not exist`, 2, jsonMode);
  const instance = { baseUrl, jsonMode };
  const format = flags.file ? await formatFor(instance, flags.file, flags.format, linkedFormat) : flags.format || linkedFormat;
  checkFormat(format, jsonMode);
  const namespace = flags.namespace || link.namespace || "default";
  const dir = filesDir(format, flags, link, namespace);
  const only = flags.lang ? String(flags.lang).split(",") : null;
  let layout = LAYOUTS[format];
  if (format === "csv" && (flags.file ? !only && !langFromFilename(flags.file) : existsSync(CSV_TABLE.path(dir)))) layout = CSV_TABLE;

  let files = [];
  let paths = [];
  if (layout.since) {
    paths = flags.file ? [flags.file] : layout.files(dir, namespace).filter((file) => existsSync(file));
    if (!paths.length) {
      die(`no files found: ${format} reads ${join(dir, exampleOf(layout, namespace))}. Name another place with --dir, or a file with --file and --lang`, 2, jsonMode);
    }
  } else if (flags.file) {
    if (only?.length > 1 && format !== "csv") die("--file takes a single language", 2, jsonMode);
    files = (only ?? [langFromFilename(flags.file)]).map((lang) => ({ file: flags.file, lang }));
    if (!files[0].lang) die("cannot detect language from filename; pass --lang", 2, jsonMode);
  } else {
    if (!existsSync(dir)) die(`directory '${dir}' does not exist`, 2, jsonMode);
    const names = readdirSync(dir).filter(langFromFilename);
    const ofFormat = flags.format ? names.filter((name) => formatsOf(name).includes(format)) : [];
    files = (ofFormat.length ? ofFormat : names).map((name) => ({ file: join(dir, name), lang: langFromFilename(name) }));
    if (files.length === 0) die(`no locale files found in '${dir}'`, 2, jsonMode);
  }

  const api = `/v1/projects/${encodeURIComponent(project)}`;
  const tags = flags.tag === undefined ? null : listed(flags.tag);
  if (tags) await requireInstanceVersion(TAGS_VERSION, "push with --tag", instance);
  else if (careful) await requireInstanceVersion(SAFE_PUSH_VERSION, "push with --missing, --prune or --dry-run", instance);
  if (layout.since) await requireInstanceVersion(layout.since, `push with --format ${format}`, instance);

  // Every language is checked before anything is written, so a missing one stops the push with
  // the command that adds it, and the base language goes first. Listing languages needs the read
  // scope: with a key that may only write, the push goes ahead unchecked, as the server still
  // refuses a language the project lacks. Pruning reads the project, so there a refusal ends it.
  const langs = prune
    ? (await call("GET", `${api}/languages`, { token, baseUrl, jsonMode })).data
    : await listLanguages(project, { token, baseUrl, jsonMode });
  const base = langs?.find((l) => l.is_base)?.tag;
  const isOnly = ({ lang }) => !only || only.some((tag) => sameLanguage(tag, lang));
  if (!layout.since) {
    files = files.map((f) => ({ ...f, lang: langs?.find((l) => sameLanguage(l.tag, f.lang))?.tag ?? (f.lang.includes("_") ? canonicalTag(f.lang) : f.lang) }));
    if (!flags.file) files = files.filter(isOnly);
    if (!files.length) die(`no file for ${only.join(", ")} in '${dir}'`, 2, jsonMode);
  } else if (only && (flags.file || !layout.languages)) {
    files = only.flatMap((tag) => paths.map((file) => ({ file, lang: projectTag(tag, langs) })));
  } else if (!layout.languages) {
    // the instance reads which languages a table has
    const [file] = paths;
    if (!langs) die(`which languages ${file} has is for a key that may read the project: name them with --lang`, 1, jsonMode, { code: "forbidden" });
    const { data } = readEntries(file, format, jsonMode);
    const { file_languages: found } = await call("POST", `${api}/import`, { token, baseUrl, jsonMode, about: file, body: { format, data, dry_run: true } });
    if (!found.length) die(`${file} names no language in its first row; pass --lang`, 2, jsonMode);
    files = found.map(({ tag, language }) => ({ file, lang: language ?? canonicalTag(tag) }));
  } else {
    files = appFiles(layout, paths, namespace, langs, jsonMode).filter(isOnly);
    if (!files.length) die(`no language found in ${paths.join(", ")}${only ? ` for ${only.join(", ")}` : "; pass --lang"}`, 2, jsonMode);
  }
  if (langs && !(flags.file && only)) {
    const passed = files.filter(({ file, lang }) => {
      const name = langFromFilename(file);
      if (!name || langs.some((l) => l.tag === lang)) return false;
      // earlier versions passed over pt_BR.json, so it stops no push that went through
      return !isWrittenAsLanguage(name) || (!flags.file && !layout.since && name.includes("_"));
    });
    if (passed.length && flags.file) die("cannot detect language from filename; pass --lang", 2, jsonMode);
    for (const { file, lang } of passed) {
      const add = isWrittenAsLanguage(langFromFilename(file)) ? `. Add it with: locodeck languages add ${lang}` : "";
      process.stderr.write(`note: ${file} is left alone, as '${project}' has no language ${lang}${add}\n`);
    }
    files = files.filter((f) => !passed.includes(f));
    if (!files.length) die(`no locale files found in '${dir}'`, 2, jsonMode);
  }
  if (langs) {
    const known = new Set(langs.map((l) => l.tag));
    const absent = [...new Set(files.map((f) => f.lang).filter((tag) => !known.has(tag)))];
    if (absent.length) {
      die(
        `not in project '${project}': ${absent.join(", ")}. Add ${absent.length === 1 ? "it" : "them"} first: locodeck languages add ${absent.join(" ")}`,
        1,
        jsonMode,
        { code: "unknown_language" },
      );
    }
    files.sort((a, b) => (b.lang === base) - (a.lang === base));
  }

  // all files are read first, so one that cannot be parsed stops the push before it wrote anything
  const contents = new Map();
  for (const { file } of files) {
    if (contents.has(file)) continue;
    const { format: as, data } = readEntries(file, layout.since || flags.file ? format : await formatFor(instance, file, flags.format, linkedFormat), jsonMode);
    // `whole` where the instance takes the parts out of the file
    const isNew = LAYOUTS[as]?.since === FORMATS_VERSION || (as === "csv" && isTable(data));
    if (isNew) await requireInstanceVersion(FORMATS_VERSION, as === "csv" ? `a CSV file with other columns than key,text (${file})` : `push of ${file} as ${as}`, instance);
    contents.set(file, { format: as, data, whole: isNew });
    if (!flags.format && isBranch(data) && looksLikeI18next(data)) {
      process.stderr.write(`note: ${file} looks like a file of i18next. As JSON its plurals and {{placeholders}} are texts like any other: to have them checked and translated as such, use --format i18next\n`);
    }
  }
  files = files.map((f) => ({ ...f, ...contents.get(f.file) }));
  const large = new Set();
  const sayLarge = (file, parts, most) => {
    if (parts > 1 && !large.has(file)) process.stderr.write(`note: ${file} has more than ${most} strings, so it goes up in ${parts} parts\n`);
    large.add(file);
  };
  // How many parts an instance takes of a file, which its first answer tells
  const partsOf = ({ total_entries: total, next_offset: most }) => (most ? Math.ceil(total / most) : 1);
  const send = async ({ file, lang, format, data, whole }, options) => {
    const parts = whole ? null : importParts(format, data, options.dry_run ? DRY_PART_MAX : PART_MAX);
    if (parts && !options.dry_run) sayLarge(file, parts.length, PART_MAX);
    const answers = [];
    // the next part, or the string that it starts at
    let next = 0;
    while (next !== null) {
      const sent = answers.length;
      const strings = parts ? answers.reduce((n, answer) => n + answer.total_entries, 0) : next;
      const all = parts ? parts.length : partsOf(answers[0] ?? {});
      const after =
        `${sent} of the ${all} parts of ${file} ${sent === 1 ? "is" : "are"} in, with ${count(strings, "string")}. ` +
        "Once that is solved, run the same push again for the rest: what is in stays as it is";
      const answer = await call("POST", `${api}/import`, {
        again: true,
        token,
        baseUrl,
        jsonMode,
        about: file,
        after: sent && !options.dry_run ? after : undefined,
        body: { language: lang, format, namespace, ...(parts ? { data: parts[next] } : { data, offset: next }), ...(tags ? { tags } : {}), ...options },
      });
      answers.push(answer);
      if (parts) next = sent + 1 < parts.length ? sent + 1 : null;
      else next = answer.next_offset;
      if (!parts && !options.dry_run) sayLarge(file, partsOf(answers[0]), answers[0].next_offset);
    }
    return wholeAnswer(answers);
  };

  // --prune: the keys that the file of the base language does not have, listed before anything is
  // written and deleted by name once every file went through. Keys created meanwhile are not on it.
  let pruned = [];
  if (prune) {
    const sources = files.filter((f) => f.lang === base);
    if (!sources.length) die(`--prune compares with the file of the base language (${base}), which is not in this push`, 2, jsonMode);
    let total = 0;
    for (const [i, f] of sources.entries()) {
      const seen = await send(f, { dry_run: true });
      if (seen.total_entries === 0) die(`${f.file} has no strings: --prune would delete every key`, 1, jsonMode, { code: "empty_source" });
      const absent = new Set(seen.absent_keys);
      pruned = i === 0 ? seen.absent_keys : pruned.filter((key) => absent.has(key));
      total = absent.size + seen.total_entries - seen.new_keys.length;
    }
    if (pruned.length * 2 > total && !force) {
      const what = `${count(pruned.length, "key")} of ${total} in '${namespace}' ${pruned.length === 1 ? "is" : "are"} not in ${sources.map((f) => f.file).join(", ")}`;
      const hint = "--prune deletes more than half only with --force";
      if (!dryRun) die(`${what}: ${hint}. See them with --dry-run`, 1, jsonMode, { code: "prune_needs_force" });
      process.stderr.write(`note: ${what}: ${hint}\n`);
    }
  }

  const results = [];
  // in a dry run, the keys that the files before would have created
  const coming = new Set();
  for (const f of files) {
    // with --prune, only the file of the base language brings new keys
    const creates = !prune || f.lang === base;
    const res = await send(f, {
      ...(missing ? { only_missing: true } : {}),
      ...(creates ? {} : { create_keys: false }),
      ...(dryRun ? { dry_run: true } : {}),
    });
    if (dryRun) {
      const fresh = res.new_keys.filter((key) => !coming.has(key));
      if (creates) {
        res.created_keys = fresh.length;
        for (const key of fresh) coming.add(key);
      } else {
        res.inserted += res.skipped - fresh.length;
        res.skipped = fresh.length;
      }
      delete res.new_keys;
      delete res.absent_keys;
      delete res.file_languages;
    }
    results.push({ language: f.lang, file: f.file, ...res });
    if (!jsonMode) {
      process.stdout.write(
        `${f.lang}: ${res.total_entries} entries, ${res.created_keys} new keys, ${res.inserted} inserted, ${res.updated} updated, ${res.unchanged} unchanged` +
          `${missing ? `, ${res.kept} kept` : ""}${res.skipped ? `, ${res.skipped} skipped (not in ${base})` : ""}\n`,
      );
      printLeftOut(res.left_out ?? []);
    }
  }

  // from TAGS_VERSION on they go to the trash, however many there are in one operation to undo
  let operation = null;
  const inTrash = prune && isFrom(await instanceVersion(instance), TAGS_VERSION);
  if (prune && !dryRun) {
    const names = chunksOf(pruned, DELETE_KEYS_MAX);
    pruned = [];
    for (const keys of names) {
      if (!inTrash) {
        pruned.push(...(await call("DELETE", `${api}/keys`, { token, baseUrl, jsonMode, body: { namespace, keys } })).deleted);
        continue;
      }
      const res = await call("POST", `${api}/bulk`, {
        token,
        baseUrl,
        jsonMode,
        after: operation ? `${count(pruned.length, "key")} went to the trash before that. Undo it with: ${undoWith(operation)}` : undefined,
        body: { action: "delete", keys: keys.map((key) => ({ namespace, key })), ...(operation ? { operation } : {}) },
      });
      operation = res.operation ?? operation;
      const gone = new Set(res.skipped.map(({ key }) => key));
      pruned.push(...keys.filter((key) => !gone.has(key)));
    }
  }
  if (!jsonMode) {
    if (prune) {
      const what = pruned.length ? `${count(pruned.length, "key")} not in ${base}:` : "no keys";
      process.stdout.write(`${dryRun ? "would delete" : "deleted"} ${what}\n${pruned.map((key) => `  ${key}\n`).join("")}`);
      if (operation) process.stdout.write(`they stay in the trash for 30 days. To undo it within 24 hours: ${undoWith(operation)}\n`);
    }
    if (dryRun) process.stdout.write("dry run: nothing was changed\n");
  }
  out({ project, ...(dryRun ? { dry_run: true } : {}), results, ...(prune ? { pruned_keys: pruned } : {}), ...(operation ? { operation } : {}) }, jsonMode);
};

const hasStrings = async (filter, { token, baseUrl, project, jsonMode }) =>
  (await call("GET", `/v1/projects/${encodeURIComponent(project)}/keys?${new URLSearchParams({ ...filter, limit: "1" })}`, { token, baseUrl, jsonMode })).data.length > 0;

// Whether a string has this very name.
async function isString(key, namespace, { token, baseUrl, project, jsonMode }) {
  if (key.length > 500) return false;
  const rows = await allRows(`/v1/projects/${encodeURIComponent(project)}/keys?${new URLSearchParams({ namespace, q: key })}`, { token, baseUrl, jsonMode });
  return rows.some((row) => row.key === key);
}

// A tag that no string has, such as one with a slip in it, is not the same as nothing to say.
async function requireStrings({ tag, namespace }, after, options) {
  if (await hasStrings({ tag, ...(namespace ? { namespace } : {}) }, options)) return;
  die(`no string in ${namespace ? `'${namespace}' of ` : ""}project '${options.project}' fits --tag ${tag}${after}`, 1, options.jsonMode, { code: "not_found" });
}

// An older instance would pass over --tag and --comments, and answer with everything.
async function listFilter(command, flags, { baseUrl, jsonMode }) {
  needValues(flags, ["tag"], jsonMode);
  switchesOnly(flags, ["comments"], jsonMode);
  const { tag, comments } = flags;
  if (comments) await requireInstanceVersion(COMMENTS_VERSION, `${command} --comments`, { baseUrl, jsonMode });
  else if (tag !== undefined) await requireInstanceVersion(TAGS_VERSION, `${command} --tag`, { baseUrl, jsonMode });
  return { ...(tag === undefined ? {} : { tag }), ...(comments ? { comments: "open" } : {}) };
}

commands.keys = async ({ flags, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const link = loadLink() || {};
  const namespace = flags.namespace || link.namespace;
  const only = await listFilter("keys", flags, { baseUrl, jsonMode });
  let cursor = null;
  const all = [];
  do {
    const qs = new URLSearchParams(only);
    if (namespace) qs.set("namespace", namespace);
    if (flags.q) qs.set("q", flags.q);
    qs.set("limit", "200");
    if (cursor) qs.set("cursor", cursor);
    const res = await call("GET", `/v1/projects/${encodeURIComponent(project)}/keys?${qs}`, { token, baseUrl, jsonMode });
    all.push(...res.data);
    cursor = res.next_cursor;
  } while (cursor);
  if (jsonMode) return out({ data: all }, jsonMode);
  printTable(all, ["namespace", "key", "description", ...(only.comments ? ["comments"] : [])]);
};

commands.stats = async ({ flags, jsonMode }) => {
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const res = await call("GET", `/v1/projects/${encodeURIComponent(project)}/stats`, { token, baseUrl, jsonMode });
  if (jsonMode) return out(res, jsonMode);
  printTable(res.languages, ["tag", "translated", "total_keys", "percent", "reviewed", "machine"]);
};

// Why `translate` stopped with keys left: the characters for today, or, when the instance has plans and
// the owner's monthly credits are limited, possibly the owner's AI credits as well.
function deferredNote(count, res, baseUrl) {
  const resets = res.mt_quota?.resets_at ?? "00:00 UTC";
  const credits = res.credits;
  if (!credits || credits.plan === null) {
    return `note: the daily machine translation limit is reached; translate the rest after ${resets}\n`;
  }
  const left = credits.plan + credits.purchased;
  return (
    `note: ${count} ${count === 1 ? "key was" : "keys were"} left for later: they did not fit today's machine translation ` +
    `limit (it resets at ${resets}) or the AI credits the project's owner has left (${left}; the plan's monthly ` +
    `credits renew at ${credits.period_end}, and credit packs are at ${baseUrl}/#/billing)\n`
  );
}

const onlyFromMemory = ({ translated, from_memory: known }) => known > 0 && known === translated;
const memoryNote = (known) => (known ? ` (${known} from the memory, without credits)` : "");

// The most calls of one run, the most strings one call takes, and the most it passes over.
const TRANSLATE_CALLS = 50;
const TRANSLATE_KEYS = 100;
const TRANSLATE_SKIPPED = 1000;

// Translates strings with AI, and answers `stopped_at` for one that was too much for the model.
//
// A key from `login --project` may read and write but not translate. Where the instance refuses a saved key
// for that, the login on this machine takes its place. A key given for this run is not swapped for the
// login, which nobody asked to use: the message says what to do.
function translator({ auth, project, jsonMode }) {
  const { baseUrl } = auth;
  let token = auth.token;
  let stopped = false; // whether the model failed at the last call, so that at the next one it is down
  return async function translate(body, after) {
    const asLogin = token === auth.login;
    const res = await request(
      `${baseUrl}/v1/projects/${encodeURIComponent(project)}/translate`,
      { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) },
      { baseUrl, jsonMode, allow: asLogin ? [401, 403, 404, 502] : [403, 502], after, operation: body.operation },
    );
    if (res.ok) {
      stopped = false;
      return res.json();
    }
    const answer = await res.json().catch(() => null);
    const message = apiErrorMessage(res, answer, jsonMode);
    if (res.status === 502) {
      const { code = "http", details } = answer?.error ?? {};
      if (code === "mt_unavailable" && details?.key !== undefined && !stopped) {
        stopped = true;
        return { stopped_at: details.key };
      }
      die(withDone(message, after), 1, jsonMode, { code, details: withOperation(details, body.operation) });
    }
    // refused for another reason than what the key may do, such as a paused seat
    if (!asLogin && answer?.error?.code !== "forbidden") {
      die(withDone(message, after), 1, jsonMode, { code: answer?.error?.code || "http", details: withOperation(answer?.error?.details, body.operation) });
    }
    if (!asLogin && auth.login) {
      token = auth.login;
      return translate(body, after);
    }
    // the person's right in the project is not enough, which another credential of theirs does not change
    if (answer?.error?.details?.permission !== undefined) {
      die(withDone(message, after), 1, jsonMode, { ...answer.error, details: withOperation(answer.error.details, body.operation) });
    }
    const on = baseUrl === DEFAULT_BASE_URL ? "" : ` --base-url ${baseUrl}`;
    const saved = `the key saved for project '${project}' on ${baseUrl} may not translate`;
    const why = asLogin ? `${saved}, and your login was refused (${message})` : auth.source === "saved-key" ? saved : `${message}. Pass a key that may translate here, or pass none`;
    die(
      `${why}: sign in to your account with \`locodeck login --email <email>${on}\`, or save a key that has the translate scope ` +
        `with \`locodeck login --api-key <key> --project ${project}${on}\``,
      1,
      jsonMode,
      { code: "forbidden" },
    );
  };
}

commands.translate = async ({ flags, jsonMode }) => {
  const auth = resolveAuth(flags);
  const { baseUrl } = auth;
  const project = resolveProject(flags, jsonMode);
  const lang = flags.lang;
  if (!lang) die("usage: locodeck translate --lang <tag> [--namespace ns]", 2, jsonMode);
  const link = loadLink() || {};
  const namespace = flags.namespace || link.namespace || "default";
  const translate = translator({ auth, project, jsonMode });

  // The instance picks what is missing, in the same order each time. Strings that failed stay missing
  // and would come first again, so the calls after that pass over them.
  const failed = new Set();
  let total = 0;
  let fromMemory = 0;
  let left = Infinity;
  // every call adds to what the first one began, so that one undo takes the whole run back; null on an
  // instance without undo
  let operation = null;
  let res;
  for (let calls = 0; calls < TRANSLATE_CALLS && failed.size <= TRANSLATE_SKIPPED; calls++) {
    const known = failed.size;
    const answer = await translate(
      { language: lang, namespace, limit: TRANSLATE_KEYS, skip_keys: [...failed], ...(operation ? { operation } : {}) },
      soFar(true, { operation, changed: total }, "filled"),
    );
    if (answer.stopped_at !== undefined) {
      failed.add(answer.stopped_at);
      continue;
    }
    res = answer;
    operation = res.operation ?? operation;
    total += res.translated;
    fromMemory += res.from_memory ?? 0;
    for (const key of res.failed_keys ?? []) failed.add(key);
    // deferred keys mean today's machine translation limit is reached, or, on an instance with plans,
    // the AI credits of the project's owner ran short: another call would fail. An answer with nothing done
    // says that nothing can be, unless another call did the same strings.
    // Where only the memory gave something, AI may have been refused: the next call, for which it has nothing
    // left, says why.
    const refused = res.deferred_keys?.length && !onlyFromMemory(res);
    if (res.remaining_missing <= failed.size || refused || !(res.translated || failed.size > known || res.remaining_missing < left)) break;
    left = res.remaining_missing;
  }

  const deferred = res.deferred_keys ?? [];
  const names = [...failed];
  out(
    {
      language: lang,
      namespace,
      translated: total,
      from_memory: fromMemory,
      remaining_missing: res.remaining_missing,
      failed_keys: names,
      deferred_keys: deferred,
      operation,
      mt_quota: res.mt_quota,
      credits: res.credits ?? null,
    },
    jsonMode,
  );
  if (jsonMode) return;
  process.stdout.write(`${lang}: ${total} translated${memoryNote(fromMemory)}, ${res.remaining_missing} still missing\n`);
  if (operation) process.stdout.write(undoHint(operation));
  if (names.length) {
    process.stdout.write(`${count(names.length, "key")} could not be translated. Another run tries again:\n`);
    for (const key of names.slice(0, LEFT_OUT_SHOWN)) process.stdout.write(`  ${key}\n`);
    if (names.length > LEFT_OUT_SHOWN) process.stdout.write(`  and ${names.length - LEFT_OUT_SHOWN} more, which --json lists\n`);
  }
  if (deferred.length) process.stderr.write(deferredNote(deferred.length, res, baseUrl));
};

const SETTINGS_USAGE =
  "usage: locodeck settings [--about <text>] [--auto-mt on|off] [--memory-fill on|off] [--shares-memory on|off], or locodeck settings --checks <check>=error|warning|off|default,... [--lang <tag>]";
const SEVERITIES = ["error", "warning", "off", "default"];

commands.settings = async ({ flags, positional, jsonMode }) => {
  // a slip in a flag must not pass for a look at the settings
  onlyFlags("settings", flags, ["about", "auto-mt", "memory-fill", "shares-memory", "checks", "lang", ...GLOBAL_FLAGS], jsonMode);
  if (positional.length) die(SETTINGS_USAGE, 2, jsonMode);
  const switched = (name) => {
    const value = flags[name];
    if (value === undefined) return undefined;
    if (value === true || value === "on" || value === "true") return true;
    if (["off", "false", "no", "0"].includes(value)) return false;
    return die(`--${name} takes on or off`, 2, jsonMode);
  };
  const body = { auto_mt: switched("auto-mt"), about: flags.about?.trim(), memory_fill: switched("memory-fill"), shares_memory: switched("shares-memory"), checks: chosenChecks(flags, jsonMode) };
  const changed = Object.keys(body).filter((name) => body[name] !== undefined);
  if (flags.lang !== undefined) {
    needValues(flags, ["lang"], jsonMode);
    if (!body.checks || changed.length > 1) die("--lang says for which language --checks holds: use it with --checks alone", 2, jsonMode);
    if (listed(flags.lang).length > 1) die("--lang takes one language here", 2, jsonMode);
  }
  // project settings belong to a signed-in user, the owner or a member; a project API key cannot change them
  const { token, baseUrl } = resolveAuth(flags, { user: true });
  const project = resolveProject(flags, jsonMode);
  const path = `/v1/projects/${encodeURIComponent(project)}`;
  if (!changed.length) return showSettings(await call("GET", path, { token, baseUrl, jsonMode }), jsonMode);

  const recent = ["memory-fill", "shares-memory", "checks"].find((name) => flags[name] !== undefined);
  if (recent) await requireInstanceVersion(MEMORY_VERSION, `settings --${recent}`, { baseUrl, jsonMode });
  else if (body.about !== undefined) await requireInstanceVersion(GLOSSARY_VERSION, "--about", { baseUrl, jsonMode });
  await call("PATCH", flags.lang === undefined ? path : `${path}/languages/${encodeURIComponent(flags.lang)}`, { token, baseUrl, jsonMode, body });
  if (!jsonMode) {
    const onOff = (name, on) => on !== undefined && process.stdout.write(`${name} ${on ? "on" : "off"} for ${project}\n`);
    onOff("auto-mt", body.auto_mt);
    if (body.about !== undefined) process.stdout.write(`about ${body.about ? "saved" : "cleared"} for ${project}\n`);
    onOff("memory-fill", body.memory_fill);
    onOff("shares-memory", body.shares_memory);
    const where = flags.lang === undefined ? project : `${flags.lang} in ${project}`;
    for (const [code, severity] of Object.entries(body.checks ?? {})) process.stdout.write(`${code}: ${severity ?? (flags.lang === undefined ? "default" : "as the project has it")} for ${where}\n`);
  }
  out({ project, ...(flags.lang === undefined ? {} : { language: flags.lang }), ...body }, jsonMode);
};

// --checks missing_number=off,spelling=error as the API takes it, where null puts one back.
function chosenChecks(flags, jsonMode) {
  if (flags.checks === undefined) return undefined;
  const checks = {};
  for (const pair of listed(flags.checks)) {
    const [, code, severity] = /^([^=\s]+)\s*=\s*(\S+)$/.exec(pair) ?? [];
    if (!SEVERITIES.includes(severity)) die(`--checks takes <check>=${SEVERITIES.join("|")}, and '${pair}' is not that`, 2, jsonMode);
    if (Object.hasOwn(checks, code)) die(`--checks names ${code} twice`, 2, jsonMode);
    checks[code] = severity === "default" ? null : severity;
  }
  if (!Object.keys(checks).length) die("--checks needs a value", 2, jsonMode);
  return checks;
}

function showSettings({ slug, about, auto_mt, memory_fill, shares_memory, checks, languages }, jsonMode) {
  if (jsonMode) return out({ project: slug, about, auto_mt, memory_fill, shares_memory, checks, languages }, jsonMode);
  const shown = { about: about || "(nothing)", "auto-mt": auto_mt, "memory-fill": memory_fill, "shares-memory": shares_memory };
  for (const [name, value] of Object.entries(shown)) {
    if (value !== undefined) process.stdout.write(`${name.padEnd(13)}  ${value === true ? "on" : value === false ? "off" : value}\n`);
  }
  if (!checks) return;
  // a column for each language that has a severity of its own
  const own = languages.filter((l) => Object.keys(l.checks).length);
  process.stdout.write("\n");
  printTable(Object.entries(checks).map(([check, severity]) => ({ check, severity, ...Object.fromEntries(own.map((l) => [l.tag, l.checks[check]])) })), ["check", "severity", ...own.map((l) => l.tag)]);
}

const GLOSSARY_USAGE =
  "usage: locodeck glossary [list], locodeck glossary set <term> [--note <text>] [--keep] [--lang <tag> --text <text>], or locodeck glossary rm <term>";

commands.glossary = async ({ flags, positional, jsonMode }) => {
  const [sub = "list", term, ...rest] = positional;
  if (!["list", "set", "rm"].includes(sub) || (sub === "list") === (term !== undefined)) die(GLOSSARY_USAGE, 2, jsonMode);
  if (rest.length) die(`glossary ${sub} takes one term: put quotes around one of several words`, 2, jsonMode);
  const { note, keep, lang, text } = flags;
  if (sub === "set") {
    if (keep !== undefined && keep !== true) die("--keep takes no value", 2, jsonMode);
    if ((lang === undefined) !== (text === undefined)) die("--lang and --text go together: the language, and the term in it", 2, jsonMode);
    if (keep && text) die("--keep means that the term is never translated: leave out --lang and --text", 2, jsonMode);
  }
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  await requireInstanceVersion(GLOSSARY_VERSION, "glossary", { baseUrl, jsonMode });
  const path = `/v1/projects/${encodeURIComponent(project)}/glossary`;

  if (sub === "list") {
    const res = await call("GET", path, { token, baseUrl, jsonMode });
    if (jsonMode) return out(res, jsonMode);
    const inWords = (entry) => (entry.keep ? "(never translated)" : Object.entries(entry.translations).map(([tag, word]) => `${tag}: ${word}`).join(", "));
    printTable(res.data.map((entry) => ({ ...entry, translations: inWords(entry) })), ["term", "translations", "note"]);
    return;
  }
  const change = sub === "rm" ? { remove: [term] } : { set: [{ term, note, keep, ...(lang === undefined ? {} : { translations: { [lang]: text } }) }] };
  const res = await call("PATCH", path, { token, baseUrl, jsonMode, body: change });
  if (!jsonMode) process.stdout.write(sub === "rm" ? `'${term}' is out of the glossary\n` : `'${term}' saved\n`);
  out(res, jsonMode);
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
  const res = await request(
    url,
    { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": mime }, body: bytes },
    { baseUrl, jsonMode },
  );
  const j = await res.json().catch(() => null);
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

// ---------- tags and actions on many strings ----------

const listed = (text) => String(text).split(",").map((item) => item.trim()).filter(Boolean);

// The names in --keys. Sentences serve as keys too, and a comma inside one is written \,
const listedNames = (text) => (String(text).match(/(?:\\,|[^,])+/g) ?? []).map((name) => name.replaceAll("\\,", ",").trim()).filter(Boolean);
const shownNames = (names) => names.map((name) => (name.includes(",") ? `"${name}"` : name)).join(", ");

// A filter that says nothing, such as --tag "$TAG" where TAG is not set, would mean every string.
const LISTS = ["tag", "state", "lang", "code"];
function needValues(flags, names, jsonMode) {
  const empty = names.find((name) => flags[name] !== undefined && !(LISTS.includes(name) ? listed(flags[name]).length : String(flags[name]).trim()));
  if (empty) die(`--${empty} needs a value`, 2, jsonMode);
}

function switchesOnly(flags, names, jsonMode) {
  const valued = names.find((name) => flags[name] !== undefined && flags[name] !== true);
  if (valued) die(`--${valued} takes no value`, 2, jsonMode);
}

// Calls as the credential in use, and answers with the one that did it. A key saved for the project may be one
// that only reads, which sees no trash: the login on this machine takes its place then, as for translate. A key
// given for this run is not swapped for the login, which nobody asked to use.
async function callAs({ token, login }, method, path, options) {
  if (login && login !== token) {
    const res = await call(method, path, { ...options, token, allow: [403] });
    if (res) return { res, token };
    const second = await call(method, path, { ...options, token: login, allow: [401, 403, 404] });
    if (second) return { res: second, token: login };
  }
  // the refusal of the key says more than that of the login
  return { res: await call(method, path, { ...options, token }), token };
}

function chunksOf(list, size) {
  return Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
}

// Every row of a list that comes in pages, of `size` rows at most.
async function allRows(path, options, size = 200) {
  const rows = [];
  let cursor = null;
  do {
    const page = await call("GET", `${path}${path.includes("?") ? "&" : "?"}limit=${size}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, options);
    rows.push(...page.data);
    cursor = page.next_cursor;
  } while (cursor);
  return rows;
}

const TAGS_USAGE = "usage: locodeck tags [list], locodeck tags rename <old> <new>, or locodeck tags rm <tag>";

commands.tags = async ({ flags, positional, jsonMode }) => {
  onlyFlags("tags", flags, GLOBAL_FLAGS, jsonMode);
  const [sub = "list", tag, to] = positional;
  const takes = { list: 1, rename: 3, rm: 2 };
  if (!Object.hasOwn(takes, sub) || Math.max(positional.length, 1) !== takes[sub]) die(TAGS_USAGE, 2, jsonMode);
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  await requireInstanceVersion(TAGS_VERSION, "tags", { baseUrl, jsonMode });
  const path = `/v1/projects/${encodeURIComponent(project)}/tags`;
  if (sub === "list") {
    const res = await call("GET", path, { token, baseUrl, jsonMode });
    if (jsonMode) return out(res, jsonMode);
    printTable(res.data, ["tag", "keys"]);
    return;
  }
  const one = `${path}/${encodeURIComponent(tag)}`;
  const res = await (sub === "rm" ? call("DELETE", one, { token, baseUrl, jsonMode }) : call("PATCH", one, { token, baseUrl, jsonMode, body: { tag: to } }));
  if (!jsonMode) process.stdout.write(sub === "rm" ? `'${tag}' is off ${count(res.keys, "string")}\n` : `'${tag}' is now '${res.tag}', on ${count(res.keys, "string")}\n`);
  out(res, jsonMode);
};

// What `bulk` does. `texts` writes texts in the languages of --lang, the others change the strings
// themselves. `value` stands after the name of the action. What `asks` takes away what the app shows, or
// writes over it: it is asked about first when a filter picks the strings, and does nothing at all when one of
// those that are named is not there. A copy that only fills empty texts is not one of them.
const BULK_ACTIONS = {
  approve: { done: "approved", texts: true },
  unapprove: { done: "unapproved", texts: true },
  copy: { done: "copied", texts: true, value: "from", asks: true },
  clear: { done: "cleared", texts: true, asks: true },
  fill: { done: "filled", texts: true },
  fix: { done: "fixed", texts: true },
  tag: { done: "tagged", value: "tags" },
  untag: { done: "untagged", value: "tags" },
  move: { done: "moved", value: "namespace", asks: true },
  delete: { done: "deleted", asks: true },
};
const BULK_FILTERS = ["namespace", "tag", "state", "search", "missing", "comments"];
const BULK_SWITCHES = ["missing", "comments", "all", "only-missing", "dry-run", "yes"];
const BULK_FLAGS = [...BULK_SWITCHES, ...BULK_FILTERS, "keys", "lang", "code", ...GLOBAL_FLAGS];
const BULK_USAGE =
  "usage: locodeck bulk approve|unapprove|clear|fill --lang <tags> <which strings>, bulk copy <from> [--only-missing] --lang <tags> <which strings>, bulk fix --code <checks> --lang <tags> <which strings>, " +
  "or bulk tag <tags>|untag <tags>|move <namespace>|delete <which strings>. Which strings: --keys <names>, --namespace, --tag, --state, --missing, --search, --comments, or --all";
const SKIPPED_BECAUSE = {
  not_found: "there is no such string",
  name_taken: "its name is taken there",
  too_many_tags: "it would have too many tags",
  failed: "no translation that an app could show; another run tries again",
  deferred: "left for later",
};

// The strings that `bulk` is for: named ones of one namespace, those a filter finds, or every one of the
// project. A filter looks into the namespace this folder is linked to, as `keys` and `qa` do.
function chosenStrings(flags, jsonMode) {
  needValues(flags, ["namespace", "tag", "state", "search", "lang", "code"], jsonMode);
  const linked = loadLink()?.namespace || undefined;
  const used = BULK_FILTERS.filter((name) => flags[name] !== undefined);
  if (flags.keys !== undefined) {
    const other = flags.all ? "all" : used.find((name) => name !== "namespace");
    if (other) die(`--keys names the strings: leave out --${other}`, 2, jsonMode);
    const names = [...new Set(listedNames(flags.keys))];
    if (!names.length) die("--keys needs a value", 2, jsonMode);
    return { keys: names.map((key) => ({ namespace: flags.namespace || linked || "default", key })) };
  }
  if (flags.all) {
    if (used.length) die(`--all means every string of the project: leave out --${used[0]}`, 2, jsonMode);
    return { filter: {} };
  }
  if (!used.length) {
    die("which strings? Name them with --keys, pick them with --namespace, --tag, --state, --missing, --search or --comments, or pass --all for every string of the project", 2, jsonMode);
  }
  const { namespace = linked, tag, state, search, missing } = flags;
  return { filter: { namespace, tag, state, search, missing, comments: flags.comments ? "open" : undefined } };
}

const undoWith = (operation) => `locodeck undo ${operation}`;
const undoHint = (operation) => `to undo it within 24 hours: ${undoWith(operation)}\n`;
// "80 texts in 40 strings", or "40 strings" for an action on the strings themselves
const amount = (texts, { changed, changed_keys: keys }) => (texts ? `${count(changed, "text")}${keys === undefined ? "" : ` in ${count(keys, "string")}`}` : count(changed, "string"));
// The same out of the strings that were looked at, some of which had nothing to change
const amountOf = (texts, all) => {
  const of = `of ${count(all.matched, "string")}`;
  if (!texts) return `${all.changed} ${of}`;
  return all.changed_keys === undefined ? amount(texts, all) : `${count(all.changed, "text")} in ${all.changed_keys} ${of}`;
};

function printSkipped(list) {
  for (const { key, namespace, language, reason } of list.slice(0, LEFT_OUT_SHOWN)) {
    process.stdout.write(`  skipped: ${key} (${[namespace, language].filter(Boolean).join(", ")}): ${SKIPPED_BECAUSE[reason] ?? reason}\n`);
  }
  if (list.length > LEFT_OUT_SHOWN) process.stdout.write(`  and ${list.length - LEFT_OUT_SHOWN} more, which --json lists\n`);
}

// Asks on the terminal whether to go on. Without one there is nobody to ask, and then it takes --yes. `after`
// is what the question says besides, and `or` another way than --yes.
async function confirmed(what, jsonMode, { after = "It can be undone for 24 hours. ", or = ", or --dry-run to only count" } = {}) {
  if (jsonMode || !process.stdin.isTTY || !process.stderr.isTTY) {
    die(`this would ${what}: pass --yes to do it${or}`, 2, jsonMode, { code: "yes_required" });
  }
  // the terminal does the editing of the line itself, which takes no control characters
  const lines = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
  const answer = await new Promise((resolve) => {
    lines.once("close", () => resolve(""));
    lines.question(`${what}? ${after}[y/N] `, resolve);
  });
  lines.close();
  return /^y(es)?$/i.test(answer.trim());
}

commands.bulk = async ({ flags, positional, jsonMode }) => {
  // a mistyped --dry-run or --tag must not change more than was meant
  onlyFlags("bulk", flags, BULK_FLAGS, jsonMode);
  switchesOnly(flags, BULK_SWITCHES, jsonMode);
  const [action = "", value, ...rest] = positional;
  const kind = Object.hasOwn(BULK_ACTIONS, action) ? BULK_ACTIONS[action] : null;
  if (!kind || rest.length || (value === undefined) !== (kind.value === undefined)) die(BULK_USAGE, 2, jsonMode);
  const languages = flags.lang === undefined ? null : [...new Set(listed(flags.lang))];
  if (kind.texts && !languages?.length) die(`bulk ${action} needs --lang, the languages whose texts it changes`, 2, jsonMode);
  if (flags["only-missing"] && action !== "copy") die("--only-missing goes with bulk copy", 2, jsonMode);
  if ((flags.code === undefined) === (action === "fix")) {
    die(action === "fix" ? "bulk fix needs --code, the checks whose findings it puts right. `locodeck qa` lists what they find" : "--code goes with bulk fix", 2, jsonMode);
  }
  const strings = chosenStrings(flags, jsonMode);
  if (languages && !kind.texts && !["state", "missing", "search", "comments"].some((name) => flags[name] !== undefined)) {
    die(`bulk ${action} changes whole strings, in every language: leave out --lang. It only says where --state, --missing, --search and --comments look`, 2, jsonMode);
  }
  const dryRun = !!flags["dry-run"];
  const asks = kind.asks && !flags["only-missing"];

  const auth = resolveAuth(flags);
  const { baseUrl } = auth;
  const project = resolveProject(flags, jsonMode);
  if (flags.comments) await requireInstanceVersion(COMMENTS_VERSION, "bulk --comments", { baseUrl, jsonMode });
  else await requireInstanceVersion(action === "fix" ? MEMORY_VERSION : TAGS_VERSION, action === "fix" ? "bulk fix" : "bulk", { baseUrl, jsonMode });
  const to = { api: `/v1/projects/${encodeURIComponent(project)}`, auth, baseUrl, project, jsonMode };

  // one that names strings which are not there did not do what it was asked to
  const refuseAbsent = ({ skipped }, some) => {
    const absent = skipped.filter(({ reason }) => reason === "not_found").map(({ key }) => key);
    if (!strings.keys || !absent.length || (absent.length < strings.keys.length && !some)) return;
    const comma = strings.keys.length > 1 && /,\s/.test(flags.keys) ? ". Write a comma inside a name as \\," : "";
    die(`not in '${strings.keys[0].namespace}' of project '${project}': ${shownNames(absent)}. Nothing was changed${comma}`, 1, jsonMode, { code: "not_found", details: { keys: absent } });
  };

  let res;
  if (action === "fill") {
    res = await fillStrings(strings, languages, dryRun, to);
  } else {
    const body = {
      action,
      ...(kind.texts ? { languages } : {}),
      ...(kind.value ? { [kind.value]: kind.value === "tags" ? listed(value) : value } : {}),
      ...(flags["only-missing"] ? { only_missing: true } : {}),
      ...(action === "fix" ? { codes: listed(flags.code) } : {}),
    };
    // for an action on whole strings, --lang says where --state, --missing, --search and --comments look
    if (strings.filter && languages && !kind.texts) strings.filter.languages = languages;
    let total;
    if (asks && !dryRun && (strings.keys || !flags.yes)) {
      // a key that may only write cannot look first, and what it names itself needs no number
      const would = await changeStrings({ ...body, dry_run: true }, strings, to, { allow: strings.keys ? [403] : [] });
      if (would) refuseAbsent(would, true);
      const where = { move: ` to '${value}'`, copy: ", over the texts that are there" }[action] ?? "";
      const what = would && `${action} ${amount(kind.texts, would)} of '${project}'${where}`;
      if (strings.filter && would.changed && !(await confirmed(what, jsonMode))) die("nothing was changed", 1, jsonMode, { code: "cancelled" });
      total = would?.matched;
    }
    res = await changeStrings({ ...body, ...(dryRun ? { dry_run: true } : {}) }, strings, to, { total });
  }

  refuseAbsent(res, asks && dryRun);
  if (!jsonMode) {
    if (res.matched) process.stdout.write(`${dryRun ? `would ${action}` : kind.done} ${amountOf(kind.texts, res)}${memoryNote(res.from_memory)}\n`);
    else if (action === "fill") process.stdout.write(`nothing to fill: none of the strings lacks a text in ${words(languages, "or")} that the base language has\n`);
    else process.stdout.write("no string fits\n");
    printSkipped(res.skipped);
    if (res.note) process.stderr.write(res.note);
    if (dryRun) process.stdout.write("dry run: nothing was changed\n");
    else if (res.operation) {
      if (action === "delete") process.stdout.write("they stay in the trash for 30 days: locodeck trash\n");
      process.stdout.write(undoHint(res.operation));
    }
  }
  const { note, ...answer } = res;
  out({ project, action, ...(dryRun ? { dry_run: true } : {}), ...answer }, jsonMode);
};

// How far an action got, for the message of an error that stops it.
const soFar = (texts, all, what) =>
  all.operation ? `${amount(texts, all)} ${all.changed === 1 ? "is" : "are"} ${what}. Run it again for the rest, or undo it: ${undoWith(all.operation)}` : undefined;

// One action on many strings. A request goes over 500 of them and writes 5,000 texts at most, or checks 1,000 to
// put them right: an instance finds the page of a filter that fits, and named strings are cut to it here. All the
// requests are one operation.
const BULK_KEYS_MAX = 500;
const BULK_TEXTS_MAX = 5_000;
const FIX_TEXTS_MAX = 1_000;
// `allow` as for call(): null when the instance refused with one of these.
async function changeStrings(body, { keys, filter }, { api, auth, baseUrl, jsonMode }, { total, allow } = {}) {
  const { texts, done } = BULK_ACTIONS[body.action];
  const all = { operation: null, matched: 0, changed: 0, changed_keys: 0, skipped: [], undo_until: null };
  const atOnce = texts ? Math.max(1, Math.min(BULK_KEYS_MAX, Math.floor((body.action === "fix" ? FIX_TEXTS_MAX : BULK_TEXTS_MAX) / body.languages.length))) : BULK_KEYS_MAX;
  const parts = keys && chunksOf(keys, atOnce);
  let cursor = null;
  let requests = 0;
  do {
    const part = parts ? { keys: parts[requests] } : { filter, ...(cursor ? { cursor } : {}) };
    const res = await call("POST", `${api}/bulk`, {
      token: auth.token,
      baseUrl,
      jsonMode,
      allow,
      after: soFar(texts, all, done),
      body: { ...body, ...part, ...(all.operation ? { operation: all.operation } : {}) },
    });
    if (!res) return null;
    for (const name of ["matched", "changed", "changed_keys"]) all[name] += res[name];
    all.skipped.push(...res.skipped);
    all.operation = res.operation ?? all.operation;
    all.undo_until = res.undo_until ?? all.undo_until;
    cursor = res.next_cursor;
    requests++;
    progress(`${body.action}: ${all.matched}${total === undefined ? "" : ` of ${total}`} strings done`);
  } while (parts ? requests < parts.length : cursor);
  progress("");
  return all;
}

// Fills the empty texts of these strings with AI. The instance translates strings by name, so the ones
// that lack a text are looked up first. Those without a text in the base language have nothing to translate.
async function fillStrings({ keys, filter }, languages, dryRun, { api, auth, baseUrl, project, jsonMode }) {
  const named = keys && new Set(keys.map(({ key }) => key));
  const { namespace, tag, state, search, comments } = filter ?? keys[0];
  const wanted = Object.entries({ namespace, tag, state, search, comments }).filter(([, text]) => text !== undefined);
  const jobs = [];
  const found = new Set();
  const there = new Set();
  let lacking = 0;
  for (const language of languages) {
    const rows = await allRows(`${api}/translations/matrix?${new URLSearchParams([["languages", language], ["missing", "1"], ...wanted])}`, { token: auth.token, baseUrl, jsonMode });
    const byNamespace = new Map();
    for (const row of rows) {
      if (named?.has(row.key)) there.add(row.key);
      if (!row.base_text || (named && !named.has(row.key))) continue;
      byNamespace.set(row.namespace, [...(byNamespace.get(row.namespace) ?? []), row.key]);
      found.add(row.key_id);
      lacking++;
    }
    for (const [space, names] of byNamespace) for (const part of chunksOf(names, TRANSLATE_KEYS)) jobs.push({ language, namespace: space, keys: part });
  }
  const all = { operation: null, matched: found.size, changed: 0, from_memory: 0, skipped: [] };
  if (keys && there.size < named.size) {
    // the others lack no text, or are not there at all
    const known = new Set((await allRows(`${api}/keys?${new URLSearchParams({ namespace })}`, { token: auth.token, baseUrl, jsonMode })).map(({ key }) => key));
    all.skipped.push(...keys.filter(({ key }) => !known.has(key)).map((name) => ({ ...name, reason: "not_found" })));
  }
  if (dryRun) return { ...all, changed: lacking, changed_keys: found.size };

  const translate = translator({ auth, project, jsonMode });
  const skip = ({ language, namespace }, names, reason) => all.skipped.push(...names.map((key) => ({ namespace, key, language, reason })));
  while (jobs.length) {
    const job = jobs.shift();
    const res = await translate(
      { ...job, only_missing: true, limit: TRANSLATE_KEYS, ...(all.operation ? { operation: all.operation } : {}) },
      soFar(true, all, "filled"),
    );
    if (res.stopped_at !== undefined) {
      skip(job, [res.stopped_at], "failed");
      const left = job.keys.filter((key) => key !== res.stopped_at);
      if (left.length) jobs.unshift({ ...job, keys: left });
      continue;
    }
    all.operation = res.operation ?? all.operation;
    all.changed += res.translated;
    all.from_memory += res.from_memory ?? 0;
    all.mt_quota = res.mt_quota;
    all.credits = res.credits ?? null;
    skip(job, res.failed_keys ?? [], "failed");
    if (res.deferred_keys?.length && onlyFromMemory(res)) {
      // asked alone, they are translated, or refused with the reason
      jobs.unshift({ ...job, keys: res.deferred_keys });
    } else if (res.deferred_keys?.length) {
      // the day's limit or the owner's credits ran out: another call would be refused
      skip(job, res.deferred_keys, "deferred");
      for (const later of jobs.splice(0)) skip(later, later.keys, "deferred");
      all.note = deferredNote(all.skipped.filter(({ reason }) => reason === "deferred").length, res, baseUrl);
    }
    progress(`fill: ${all.changed} of ${count(lacking, "text")} done`);
  }
  progress("");
  return all;
}

// ---------- the checks ----------

const QA_USAGE =
  "usage: locodeck qa [--lang <tags>] [--namespace ns] [--tag <tags>] [--comments] [--ignored] [--fail-on error|warning|never] [--spelling [--yes]] [--fix [--code <checks>]], " +
  'or locodeck qa ignore <key> --lang <tag> --code <check> [--detail "<what it says>"] [--namespace ns] [--undo]';
const QA_SWITCHES = ["ignored", "spelling", "fix", "yes", "comments"];
const QA_FLAGS = [...QA_SWITCHES, "lang", "namespace", "tag", "code", "fail-on", ...GLOBAL_FLAGS];
// which findings end the command with 1
const FAIL_ON = { error: ["error"], warning: ["error", "warning"], never: [] };

commands.qa = async ({ flags, positional, jsonMode }) => {
  if (positional[0] === "ignore") return ignoreFinding({ flags, names: positional.slice(1), jsonMode });
  // a slip in --fail-on or --tag must not let a build pass
  onlyFlags("qa", flags, QA_FLAGS, jsonMode);
  switchesOnly(flags, QA_SWITCHES, jsonMode);
  const { fix = false, spelling = false } = flags;
  needValues(flags, ["lang", "tag", "code", ...(fix || spelling ? ["namespace"] : [])], jsonMode);
  const failOn = flags["fail-on"] ?? "error";
  if (!Object.hasOwn(FAIL_ON, failOn)) die("--fail-on takes error, warning or never", 2, jsonMode);
  if (flags.code !== undefined && !fix) die("--code goes with qa --fix and qa ignore", 2, jsonMode);
  if (flags.yes && !spelling) die("--yes goes with qa --spelling", 2, jsonMode);
  const named = flags.lang === undefined ? null : [...new Set(listed(flags.lang))];
  const fresh = ["fail-on", "ignored", "spelling", "fix"].find((name) => flags[name] !== undefined);
  // `qa vi` does not mean every language. Beside --lang, scripts of earlier versions may have such a word.
  if (positional.length && (!named || fresh)) die(QA_USAGE, 2, jsonMode);

  const auth = resolveAuth(flags);
  const { token, baseUrl } = auth;
  const project = resolveProject(flags, jsonMode);
  const to = { api: `/v1/projects/${encodeURIComponent(project)}`, auth, token, baseUrl, project, jsonMode };
  if (fresh || !named) await requireInstanceVersion(MEMORY_VERSION, fresh ? `qa --${fresh}` : "qa without --lang", to);
  const namespace = flags.namespace || loadLink()?.namespace;
  const where = { ...(namespace ? { namespace } : {}), ...(await listFilter("qa", flags, to)) };
  if (where.tag !== undefined) await requireStrings(where, "", to);
  const codes = flags.code === undefined ? null : listed(flags.code);
  if (codes) await requireChecks(codes, to);
  const languages = named ?? (await call("GET", `${to.api}/languages`, to)).data.map((l) => l.tag);

  const read = spelling ? await readTexts(languages, where, flags.yes, to) : null;
  let report = await findingsOf(languages, where, flags.ignored, to);
  let fixed = null;
  if (fix) {
    fixed = await fixFindings(report.data, codes, to);
    if (fixed.changed) {
      const after = `${amount(true, fixed)} ${fixed.changed === 1 ? "was" : "were"} fixed before that. Undo it with: ${undoWith(fixed.operation)}`;
      report = await findingsOf(languages, where, flags.ignored, { ...to, after, operation: fixed.operation });
      // one that somebody changed meanwhile has its finding still
      const left = new Map(report.data.map((row) => [textName(row), row.issues]));
      fixed.texts = fixed.texts.filter((it) => !left.get(textName(it))?.some(({ code, fix }) => fix !== undefined && it.codes.includes(code)));
    }
    if (!jsonMode) printFixed(fixed, codes, namespace);
  }

  const issues = report.data.flatMap((row) => row.issues).filter((issue) => !issue.ignored);
  const times = (severity) => issues.filter((issue) => issue.severity === severity).length;
  const [errors, warnings] = [times("error"), times("warning")];
  // an instance from before severities has findings and no word on how much they matter
  const untold = issues.some((issue) => issue.severity === undefined);
  if (!untold && FAIL_ON[failOn].some(times)) process.exitCode = 1;
  if (untold) {
    process.stderr.write(`note: ${baseUrl} runs a version before ${MEMORY_VERSION}, which does not tell errors from warnings. So this ends with 0, whatever it found\n`);
  }
  if (jsonMode) {
    return out(
      {
        // as it was when a run had one language
        ...(named?.length === 1 ? { language: report.languages[0] } : {}),
        languages: report.languages,
        data: report.data,
        next_cursor: null,
        ...(untold ? {} : { errors, warnings }),
        ...(read ? { read } : {}),
        ...(fixed ? { fixed } : {}),
      },
      jsonMode,
    );
  }
  for (const row of report.data) {
    process.stdout.write(`${placeOf(row, namespace)}\n`);
    for (const { code, detail, severity, ignored } of row.issues) {
      process.stdout.write(`  ${ignored ? "ignored " : severity ? `${severity} ` : ""}${code}: ${detail}\n`);
    }
  }
  if (!issues.length) {
    process.stdout.write(`no issues for ${inWords(report.languages)}\n`);
    if (namespace && !report.data.length && !(await hasStrings({ namespace }, to))) process.stderr.write(`note: '${namespace}' of project '${project}' has no strings\n`);
  } else if (!untold) {
    const certain = issues.filter((issue) => issue.fix !== undefined).length;
    // the same part of the project that was looked at, and no more
    const part = ["lang", "tag", "namespace", "project", "base-url"].filter((name) => flags[name] !== undefined).map((name) => ` --${name} ${inShell(flags[name])}`).join("");
    const hint = certain ? `. ${certain === 1 ? "1 has" : `${certain} have`} one right answer: \`locodeck qa --fix${part}\` puts ${certain === 1 ? "it" : "them"} right` : "";
    process.stdout.write(`${count(errors, "error")} and ${count(warnings, "warning")} in ${inWords(report.languages)}${hint}\n`);
  }
};

// "title (web) [vi]", without the namespace where all of them are of one
const placeOf = (row, namespace) => `${row.key}${namespace || row.namespace === "default" ? "" : ` (${row.namespace})`} [${row.language}]`;
const textName = ({ namespace, key, language }) => JSON.stringify([namespace, key, language]);
const inShell = (value) => (/^[\w.,:/-]+$/.test(value) ? value : `"${String(value).replace(/["\\$`]/g, "\\$&")}"`);

const inWords = (languages) => (languages.length > 8 ? count(languages.length, "language") : words(languages, "and"));

// What the checks find in some languages, with the languages as the project spells them.
async function findingsOf(languages, where, ignored, { api, token, baseUrl, jsonMode, after, operation }) {
  const all = { languages: [], data: [] };
  for (const [i, language] of languages.entries()) {
    let cursor = null;
    let res;
    do {
      progress(`qa: ${language}${languages.length > 1 ? `, ${i + 1} of ${languages.length} languages` : ""}`);
      // a page of 200 findings looks at up to 1,000 keys, so a large project takes few requests
      const query = new URLSearchParams({ language, limit: "200", ...where, ...(ignored ? { ignored: "1" } : {}), ...(cursor ? { cursor } : {}) });
      res = await call("GET", `${api}/qa?${query}`, { token, baseUrl, jsonMode, after, operation });
      all.data.push(...res.data);
      cursor = res.next_cursor;
    } while (cursor);
    all.languages.push(res.language);
  }
  progress("");
  return all;
}

// A check that does not exist would find nothing, and nobody would learn why.
async function requireChecks(codes, { api, token, baseUrl, jsonMode }) {
  const { checks } = await call("GET", api, { token, baseUrl, jsonMode });
  const unknown = codes.find((code) => !Object.hasOwn(checks, code));
  if (unknown !== undefined) die(`there is no check '${unknown}'. There are: ${Object.keys(checks).join(", ")}`, 1, jsonMode, { code: "validation" });
}

// Puts right what these findings have a certain answer for, in the strings where they were found.
async function fixFindings(rows, codes, to) {
  const strings = new Map();
  const [languages, found] = [new Set(), new Set()];
  const texts = [];
  for (const { namespace, key, language, issues } of rows) {
    const own = [...new Set(issues.filter(({ code, fix }) => fix !== undefined && (!codes || codes.includes(code))).map(({ code }) => code))];
    if (!own.length) continue;
    strings.set(JSON.stringify([namespace, key]), { namespace, key });
    languages.add(language);
    for (const code of own) found.add(code);
    texts.push({ namespace, key, language, codes: own });
  }
  const { operation, changed, changed_keys, undo_until } = strings.size
    ? await changeStrings({ action: "fix", languages: [...languages], codes: [...found] }, { keys: [...strings.values()] }, to, { total: strings.size })
    : { operation: null, changed: 0, changed_keys: 0, undo_until: null };
  return { operation, changed, changed_keys, undo_until, texts: changed ? texts : [] };
}

// Which texts are other ones now, since somebody may have approved them as they were.
function printFixed({ operation, changed, changed_keys, texts }, codes, namespace) {
  if (!changed) {
    process.stdout.write(`nothing to fix: no finding${codes ? ` of ${words(codes, "or")}` : ""} has one right answer\n`);
    return;
  }
  process.stdout.write(`fixed ${amount(true, { changed, changed_keys })}\n`);
  for (const text of texts.slice(0, LEFT_OUT_SHOWN)) process.stdout.write(`  ${placeOf(text, namespace)}: ${text.codes.join(", ")}\n`);
  if (texts.length > LEFT_OUT_SHOWN) process.stdout.write(`  and ${texts.length - LEFT_OUT_SHOWN} more, which --json lists\n`);
  process.stdout.write(undoHint(operation));
}

// Has AI read the texts that it did not read yet, and says before that what it costs. A request reads 20.
const READ_TEXTS_MAX = 20;
const READING = ["spelling", "grammar"];
async function readTexts(languages, where, yes, { api, auth, baseUrl, jsonMode }) {
  const path = `${api}/qa/read`;
  let { token } = auth;
  // what is off is not shown, however much it cost to find
  const project = await call("GET", api, { token, baseUrl, jsonMode });
  const isOff = (tag) => {
    const own = project.languages.find((l) => sameLanguage(l.tag, tag))?.checks;
    return READING.every((code) => (own?.[code] ?? project.checks[code]) === "off");
  };
  const off = languages.filter(isOff);
  if (off.length) {
    const why = `${words(READING, "and")} are off in ${words(off, "and")}, so AI does not read ${off.length === 1 ? "it" : "them"}`;
    if (off.length === languages.length) die(`${why}. Turn them on with: locodeck settings --checks spelling=warning,grammar=warning`, 1, jsonMode, { code: "checks_off" });
    process.stderr.write(`note: ${why}\n`);
  }
  const costs = [];
  for (const language of languages.filter((tag) => !off.includes(tag))) {
    // a key from `login --project` may not have AI do anything, and the login takes its place
    const { res, token: used } = await callAs({ token, login: auth.login }, "POST", path, { baseUrl, jsonMode, body: { language, ...where, dry_run: true } });
    token = used;
    if (res.texts) costs.push(res);
  }
  const plans = costs.some(({ credits }) => credits !== null);
  const all = { texts: 0, credits_spent: plans ? 0 : null, failed_keys: [] };
  if (!costs.length) {
    if (!jsonMode) process.stdout.write("AI has read every text already\n");
    return all;
  }
  const texts = costs.reduce((n, it) => n + it.texts, 0);
  const what = `read ${count(texts, "text")} in ${words(costs.map(({ language }) => language), "and")} with AI${plans ? `, for ${count(costs.reduce((n, it) => n + it.credits, 0), "AI credit")}` : ""}`;
  if (!yes) {
    if (!(await confirmed(what, jsonMode, { after: "", or: "" }))) die("nothing was read", 1, jsonMode, { code: "cancelled" });
  } else if (!jsonMode) {
    process.stdout.write(`this will ${what}\n`);
  }

  const spent = () => `${count(all.texts, "text")} ${all.texts === 1 ? "is" : "are"} read${plans ? `, for ${count(all.credits_spent, "AI credit")}` : ""}`;
  const send = async (body, allow = []) => {
    const after = all.texts ? `${spent()}. What AI found is kept: run it again for the rest` : undefined;
    const res = await call("POST", path, { token, baseUrl, jsonMode, allow, after, body });
    if (!res) return null;
    all.texts += res.read;
    if (plans) all.credits_spent += res.credits_spent ?? 0;
    progress(`spelling: ${all.texts} of ${count(texts, "text")} read`);
    return res;
  };
  for (const { language } of costs) {
    const failed = [];
    let cursor = null;
    do {
      const body = { language, ...where, ...(cursor ? { cursor } : {}) };
      // the model can fail once; when it does so again, it is down
      const res = (await send(body, [502])) ?? (await send(body));
      failed.push(...res.failed_keys);
      cursor = res.next_cursor;
    } while (cursor);
    // those whose turn did not come in time are asked for once more
    for (const keys of chunksOf(failed, READ_TEXTS_MAX)) {
      const res = await send({ language, keys }, [502]);
      all.failed_keys.push(...(res?.failed_keys ?? keys).map((name) => ({ ...name, language })));
    }
  }
  progress("");
  if (!jsonMode) {
    process.stdout.write(`${spent()}\n`);
    if (all.failed_keys.length) {
      process.stdout.write(`${count(all.failed_keys.length, "text")} could not be read, which cost nothing. Another run tries again:\n`);
      for (const { key, namespace, language } of all.failed_keys.slice(0, LEFT_OUT_SHOWN)) process.stdout.write(`  ${key} (${namespace}, ${language})\n`);
      if (all.failed_keys.length > LEFT_OUT_SHOWN) process.stdout.write(`  and ${all.failed_keys.length - LEFT_OUT_SHOWN} more, which --json lists\n`);
    }
  }
  return all;
}

// Puts one finding out of sight, or brings it back.
async function ignoreFinding({ flags, names: [key, ...rest], jsonMode }) {
  onlyFlags("qa ignore", flags, ["lang", "code", "detail", "namespace", "undo", ...GLOBAL_FLAGS], jsonMode);
  switchesOnly(flags, ["undo"], jsonMode);
  needValues(flags, ["lang", "code", "detail", "namespace"], jsonMode);
  const { lang, code, detail, undo = false } = flags;
  if (!key || rest.length || lang === undefined || code === undefined) die(QA_USAGE, 2, jsonMode);
  if (listed(lang).length > 1 || listed(code).length > 1) die("qa ignore takes one language and one check", 2, jsonMode);
  const { token, baseUrl } = resolveAuth(flags);
  const project = resolveProject(flags, jsonMode);
  const to = { api: `/v1/projects/${encodeURIComponent(project)}`, token, baseUrl, project, jsonMode };
  await requireInstanceVersion(MEMORY_VERSION, "qa ignore", to);
  await requireChecks([code], to);
  const namespace = flags.namespace || loadLink()?.namespace || "default";

  // the instance knows a finding by its words, so those are looked up
  let row;
  let cursor = null;
  do {
    const page = await call("GET", `${to.api}/qa?${new URLSearchParams({ language: lang, namespace, ignored: "1", limit: "200", ...(cursor ? { cursor } : {}) })}`, to);
    row = page.data.find((it) => it.key === key);
    cursor = page.next_cursor;
  } while (!row && cursor);
  const found = [...new Map((row?.issues ?? []).filter((it) => it.code === code && (detail === undefined || it.detail === detail)).map((it) => [it.detail, it])).values()];
  if (!found.length) {
    const there = row || (await isString(key, namespace, to));
    const others = row ? `. They find ${words([...new Set(row.issues.map((it) => it.code))], "and")}` : "";
    die(there ? `the checks find no such ${code} in '${key}' [${lang}]${others}` : `there is no string '${key}' in '${namespace}' of project '${project}'`, 1, jsonMode, { code: "not_found" });
  }
  const todo = found.filter((it) => it.ignored === undo);
  if (todo.length > 1) {
    const which = todo.map((it) => `--detail ${JSON.stringify(it.detail)}`).join(", or ");
    die(`'${key}' [${lang}] has ${todo.length} of these. Say which: ${which}`, 1, jsonMode, { code: "ambiguous", details: { details: todo.map((it) => it.detail) } });
  }
  const [one = found[0]] = todo;
  const body = { namespace, key, language: lang, code, detail: one.detail, ignored: !undo };
  const res = todo.length ? await call("PUT", `${to.api}/qa/ignored`, { ...to, body }) : { ok: true, ...body };
  const now = undo ? (todo.length ? "is back" : "is not ignored") : todo.length ? "is ignored from now on" : "is ignored already";
  if (!jsonMode) process.stdout.write(`${key} [${lang}] ${now}: ${code}: ${one.detail}\n`);
  out(res, jsonMode);
}

commands.undo = async ({ flags, positional, jsonMode }) => {
  onlyFlags("undo", flags, GLOBAL_FLAGS, jsonMode);
  // an ID that is there but empty, as from a variable that is not set, is not "the last one"
  if (positional.length > 1 || positional[0] === "") die("usage: locodeck undo [operation]", 2, jsonMode);
  const auth = resolveAuth(flags);
  const { baseUrl } = auth;
  const project = resolveProject(flags, jsonMode);
  await requireInstanceVersion(TAGS_VERSION, "undo", { baseUrl, jsonMode });
  const api = `/v1/projects/${encodeURIComponent(project)}`;

  // `bulk fill` may have used the login in place of a saved key that may not translate. Whoever did an
  // action takes it back, so both are asked for theirs.
  const [id] = positional;
  const mine = [];
  const login = auth.login && auth.login !== auth.token ? auth.login : null;
  // only one's own: of everybody's, an instance lists the newest 50
  const list = (token, allow) => call("GET", `${api}/operations?mine=1`, { token, baseUrl, jsonMode, allow });
  // a key that may only write cannot list them, and takes back one that is named; one that only reads does neither
  const ofKey = await list(auth.token, login || id !== undefined ? [403] : []);
  const ofLogin = login && (await list(login, [401, 403, 404]));
  if (!ofKey && !ofLogin && id === undefined) await list(auth.token, []);
  for (const [token, res] of [[auth.token, ofKey], [login, ofLogin]]) {
    mine.push(...(res?.data ?? []).filter((operation) => operation.yours).map((operation) => ({ ...operation, token })));
  }
  const last = mine.filter(({ undone_at }) => !undone_at).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  // one of somebody else can take the login, where the saved key may not
  const chosen = id === undefined ? last : (mine.find((operation) => operation.id === id) ?? { id, token: auth.token, other: ofLogin && login });
  if (!chosen) die("nothing to undo: you did no action on many strings here in the last 24 hours that still stands", 1, jsonMode, { code: "not_found" });

  const all = { undone: 0, kept: 0, renamed: [] };
  let cursor = null;
  const takeBack = (token, allow = []) =>
    call("POST", `${api}/operations/${encodeURIComponent(chosen.id)}/undo`, {
      token,
      baseUrl,
      jsonMode,
      allow,
      after: cursor ? `Part of it is undone. Run it again for the rest: ${undoWith(chosen.id)}` : undefined,
      operation: cursor ? chosen.id : undefined,
      body: cursor ? { cursor } : {},
    });
  let { token, other } = chosen;
  do {
    let res = await takeBack(token, other ? [403] : []);
    if (!res) res = await takeBack((token = other));
    other = null;
    all.undone += res.undone;
    all.kept += res.kept;
    all.renamed.push(...(res.renamed ?? []));
    cursor = res.next_cursor;
    progress(`undo: ${all.undone + all.kept} done`);
  } while (cursor);
  progress("");
  // the server calls it by the route that fills
  const action = chosen.action === "translate" ? "fill" : chosen.action;
  if (!jsonMode) {
    const noun = !action ? "change" : BULK_ACTIONS[action]?.texts ? "text" : "string";
    process.stdout.write(`undid ${action ? `${action}: ` : ""}${count(all.undone, noun)}\n`);
    if (all.kept) process.stdout.write(`  ${count(all.kept, noun)} changed since, and stayed so\n`);
    for (const { key, namespace, renamed_from: before } of all.renamed) process.stdout.write(`  ${before} (${namespace}) is now ${key}: its name was taken\n`);
  }
  out({ project, operation: chosen.id, ...(action ? { action } : {}), ...all }, jsonMode);
};

// ---------- the translation memory ----------

const MEMORY_USAGE =
  "usage: locodeck memory <text or key> --lang <tag> [--namespace ns]. For the entries that came from files: locodeck memory [list] [--lang <tag>] [--search <text>], " +
  "memory import <file.tmx> [--replace] [--source <tag>], memory export [--lang <tag>] [--project <slug>] [--out <file>], or memory delete <id>... | --all";
const MEMORY_FLAGS = {
  look: ["lang", "namespace", "text"],
  list: ["lang", "search"],
  import: ["replace", "source"],
  export: ["lang", "out"],
  delete: ["all", "yes"],
};

commands.memory = async ({ flags, positional, jsonMode }) => {
  const [first, ...rest] = positional;
  // --text is for one that is called as one of these, or as a key
  const sub = flags.text !== undefined ? "look" : first === undefined ? "list" : ["list", "import", "export", "delete"].includes(first) ? first : "look";
  onlyFlags(sub === "look" ? "memory" : `memory ${sub}`, flags, [...MEMORY_FLAGS[sub], ...GLOBAL_FLAGS], jsonMode);
  switchesOnly(flags, ["replace", "all", "yes"], jsonMode);
  needValues(flags, ["lang", "namespace", "search", "source", "out", "text"], jsonMode);
  if (listed(flags.lang ?? "").length > 1) die("memory takes one language", 2, jsonMode);
  const takes = { look: flags.text === undefined ? 1 : 0, list: positional.length && 1, import: 2, export: 1 };
  if (Object.hasOwn(takes, sub) && positional.length !== takes[sub]) die(sub === "look" ? `${MEMORY_USAGE}. Put quotes around a text of several words` : MEMORY_USAGE, 2, jsonMode);
  if (sub === "look") return lookInMemory(flags.text ?? first, { flags, jsonMode });
  if (sub === "delete" && !rest.length === !flags.all) die("memory delete takes the IDs of entries, which `memory list` shows, or --all", 2, jsonMode);
  const file = sub === "import" ? rest[0] : null;
  if (file !== null && !existsSync(file)) die(`file '${file}' does not exist`, 2, jsonMode);

  // the entries belong to an account, which a project key does not have
  const { token, baseUrl } = resolveAuth(flags, { user: true });
  const to = { token, baseUrl, jsonMode };
  await requireInstanceVersion(MEMORY_VERSION, "memory", to);
  if (sub === "list") return listMemory(flags, to);
  if (sub === "import") return importMemory(file, flags, to);
  if (sub === "export") return exportMemory(flags, to);
  return deleteFromMemory(rest, flags, to);
};

// What the memory has for a string of the project, or for a text that is no key of it.
async function lookInMemory(wanted, { flags, jsonMode }) {
  const lang = flags.lang;
  if (lang === undefined) die(MEMORY_USAGE, 2, jsonMode);
  if (!wanted.trim()) die("which text? It is empty", 2, jsonMode);
  const auth = resolveAuth(flags);
  const { baseUrl } = auth;
  const project = resolveProject(flags, jsonMode);
  await requireInstanceVersion(MEMORY_VERSION, "memory", { baseUrl, jsonMode });
  const namespace = flags.namespace || loadLink()?.namespace || "default";
  const isKey = flags.text === undefined && (await isString(wanted, namespace, { token: auth.token, baseUrl, project, jsonMode }));
  const about = isKey ? { namespace, key: wanted } : { text: wanted };
  // a saved key that only reads sees no memory, and the login takes its place
  const { res } = await callAs(auth, "GET", `/v1/projects/${encodeURIComponent(project)}/memory?${new URLSearchParams({ language: lang, ...about })}`, { baseUrl, jsonMode });
  if (jsonMode) return out({ language: lang, ...about, data: res.data }, jsonMode);
  if (!res.data.length) {
    const none = !isKey && flags.text === undefined ? `no string is called '${wanted}' in '${namespace}', and the memory has nothing like it` : "the memory has nothing like it";
    process.stdout.write(`${none} in ${lang}\n`);
    return;
  }
  const oneLine = (text) => text.replace(/\s*\n\s*/g, " ");
  for (const { source, text, score, state, updated_at, from } of res.data) {
    const place = from.type === "file" ? `the file ${from.name}` : `${from.key} (${from.namespace}) in ${from.project}`;
    process.stdout.write(`${`${Math.round(score * 100)}%`.padStart(4)}  ${oneLine(text)}\n      for "${oneLine(source)}": ${place}, ${state === "reviewed" ? "approved" : "not approved"}, ${updated_at.slice(0, 10)}\n`);
  }
}

async function listMemory(flags, to) {
  const query = new URLSearchParams(Object.entries({ language: flags.lang, search: flags.search }).filter(([, value]) => value !== undefined));
  const rows = [];
  let page;
  do {
    page = await call("GET", `/v1/memory?${query}&limit=200${page ? `&cursor=${encodeURIComponent(page.next_cursor)}` : ""}`, to);
    rows.push(...page.data);
    progress(`memory: ${rows.length} of ${count(page.total, "entry", "entries")}`);
  } while (page.next_cursor);
  progress("");
  if (to.jsonMode) return out({ data: rows, total: page.total, max: page.max }, to.jsonMode);
  printTable(rows.map((row) => ({ ...row, source: shortText(row.source), text: shortText(row.text), changed: row.updated_at.slice(0, 10) })), ["id", "source", "language", "text", "file", "changed"]);
}

async function importMemory(file, flags, to) {
  const { text } = readAppFile(file, to.jsonMode);
  const res = await call("POST", "/v1/memory/import", {
    ...to,
    about: file,
    body: { data: text, name: basename(file), conflict: flags.replace ? "replace" : "keep", ...(flags.source === undefined ? {} : { source_language: flags.source }) },
  });
  const left = res.unread.map(({ reason, count: n }) => `  ${n} left out: it ${reason}\n`).join("");
  if (!res.added && !res.replaced && !res.kept) die(`${file} has no translation that could be read${left ? `:\n${left.trimEnd()}` : ""}`, 1, to.jsonMode, { code: "invalid_file", details: { unread: res.unread } });
  if (!to.jsonMode) {
    process.stdout.write(`${file}: ${res.added} added, ${res.replaced} replaced, ${res.kept} kept as they were${res.kept && !flags.replace ? " (--replace takes the translations of the file)" : ""}\n${left}`);
    if (res.unformatted) process.stdout.write(`  ${res.unformatted} without their formatting, as the file does not hold its code\n`);
    process.stdout.write(`the memory has ${count(res.total, "entry", "entries")} from files\n`);
  }
  out(res, to.jsonMode);
}

async function exportMemory(flags, to) {
  // the project of a linked folder is not meant by itself: without --project it is the memory of the account
  const query = new URLSearchParams(Object.entries({ project: flags.project, language: flags.lang }).filter(([, value]) => value !== undefined));
  const text = await call("GET", `/v1/memory/export?${query}`, { ...to, raw: true });
  if (flags.out === undefined) {
    if (to.jsonMode) return out({ data: text }, to.jsonMode);
    writeAsIs(text);
    return;
  }
  mkdirSync(dirname(flags.out), { recursive: true });
  writeFileSync(flags.out, text);
  const bytes = Buffer.byteLength(text);
  const what = flags.project === undefined ? "the approved texts of your projects and the entries from files" : `the approved texts of '${flags.project}'`;
  if (!to.jsonMode) process.stdout.write(`wrote ${flags.out} (${bytes} bytes): ${what}\n`);
  out({ file: flags.out, bytes }, to.jsonMode);
}

async function deleteFromMemory(names, flags, to) {
  if (flags.all) {
    const { total } = await call("GET", "/v1/memory?limit=1", to);
    if (total && !flags.yes) {
      const sure = await confirmed(`delete ${total === 1 ? "the only entry" : `all ${total} entries`} from files in the memory of your account`, to.jsonMode, {
        after: "This cannot be undone. ",
        or: ". It cannot be undone, and `locodeck memory export` keeps a copy",
      });
      if (!sure) die("nothing was changed", 1, to.jsonMode, { code: "cancelled" });
    }
    const { deleted } = total ? await call("DELETE", "/v1/memory", { ...to, body: { all: true } }) : { deleted: 0 };
    if (!to.jsonMode) process.stdout.write(`deleted ${count(deleted, "entry", "entries")}\n`);
    return out({ deleted }, to.jsonMode);
  }
  const ids = [...new Set(names)];
  let deleted = 0;
  for (const part of chunksOf(ids, BULK_KEYS_MAX)) {
    const after = deleted ? `${count(deleted, "entry", "entries")} went before that` : undefined;
    deleted += (await call("DELETE", "/v1/memory", { ...to, after, body: { ids: part } })).deleted;
  }
  if (!deleted) die(`not in the memory: ${ids.join(", ")}`, 1, to.jsonMode, { code: "not_found" });
  if (!to.jsonMode) {
    process.stdout.write(`deleted ${count(deleted, "entry", "entries")}\n`);
    if (deleted < ids.length) process.stderr.write(`note: ${ids.length - deleted} of the ${ids.length} were not there\n`);
  }
  out({ deleted, missing: ids.length - deleted }, to.jsonMode);
}

// ---------- the trash and the people of a project ----------

const TRASH_USAGE = "usage: locodeck trash [list], or locodeck trash restore <id or key>... [--as <name>] [--namespace ns]";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

commands.trash = async ({ flags, positional, jsonMode }) => {
  onlyFlags("trash", flags, ["as", "namespace", ...GLOBAL_FLAGS], jsonMode);
  const [sub = "list", ...wanted] = positional;
  if (!["list", "restore"].includes(sub) || (sub === "list") !== !wanted.length) die(TRASH_USAGE, 2, jsonMode);
  if (flags.as !== undefined && wanted.length !== 1) die("--as names one string: trash restore <id or key> --as <name>", 2, jsonMode);
  needValues(flags, ["namespace"], jsonMode);
  const auth = resolveAuth(flags);
  const { baseUrl } = auth;
  const project = resolveProject(flags, jsonMode);
  await requireInstanceVersion(TAGS_VERSION, "trash", { baseUrl, jsonMode });
  const path = `/v1/projects/${encodeURIComponent(project)}/trash`;
  // Which credential sees the trash. A key that may only write does not, and brings back what is named by its ID.
  const looks = sub === "list" || wanted.some((name) => !UUID.test(name));
  const { token } = looks && auth.login ? await callAs(auth, "GET", `${path}?limit=1`, { baseUrl, jsonMode }) : auth;
  const inNamespace = (row) => flags.namespace === undefined || row.namespace === flags.namespace;

  if (sub === "list") {
    const data = (await allRows(path, { token, baseUrl, jsonMode })).filter(inNamespace);
    if (jsonMode) return out({ data }, jsonMode);
    printTable(
      data.map((row) => ({ ...row, text: shortText(row.base_text), deleted: row.deleted_at.slice(0, 10), "kept until": row.deletes_at.slice(0, 10), by: row.by.name ?? row.by.type })),
      ["id", "namespace", "key", "text", "deleted", "kept until", "by"],
    );
    return;
  }

  const ids = [];
  for (const name of new Set(wanted)) {
    if (UUID.test(name)) {
      ids.push(name);
      continue;
    }
    const found = (await allRows(`${path}?search=${encodeURIComponent(name)}`, { token, baseUrl, jsonMode })).filter((row) => row.key === name && inNamespace(row));
    if (!found.length) die(`'${name}' is not in the trash${flags.namespace === undefined ? "" : ` of '${flags.namespace}'`}`, 1, jsonMode, { code: "not_found" });
    if (found.length > 1) {
      const which = found.map((row) => `${row.id} (${row.namespace}, deleted ${row.deleted_at.slice(0, 16).replace("T", " ")} UTC)`);
      die(`${found.length} strings called '${name}' are in the trash. Name one by its ID: ${which.join(", ")}`, 1, jsonMode, { code: "ambiguous" });
    }
    ids.push(found[0].id);
  }
  const all = { restored: [], missing: [] };
  for (const part of chunksOf(ids, BULK_KEYS_MAX)) {
    const after = all.restored.length ? `${count(all.restored.length, "string")} came back before that` : undefined;
    const { res } = await callAs({ token, login: auth.login }, "POST", `${path}/restore`, { baseUrl, jsonMode, after, body: { ids: part, ...(flags.as === undefined ? {} : { key: flags.as }) } });
    all.restored.push(...res.restored);
    all.missing.push(...res.missing);
  }
  if (!all.restored.length) die(`not in the trash: ${all.missing.join(", ")}`, 1, jsonMode, { code: "not_found" });
  if (!jsonMode) {
    for (const { key, namespace, renamed_from: before } of all.restored) {
      process.stdout.write(before === undefined || flags.as !== undefined ? `restored ${key} (${namespace})\n` : `restored ${before} (${namespace}) as ${key}: its name was taken\n`);
    }
    if (all.missing.length) process.stderr.write(`note: not in the trash: ${all.missing.join(", ")}\n`);
  }
  out(all, jsonMode);
};

const MEMBERS_USAGE = "usage: locodeck members [list], or locodeck members set <email> --can view|translate|review|edit|manage [--lang <tags>|all]";

// The rights that can hold for some languages only. The others are for every one.
const HELD_TO_LANGUAGES = ["translate", "review", "edit"];

// What somebody may do in the project, as --can and --lang say. One that was mistyped must not give more
// than was meant, so flags that are not known are refused, and so is an instance that would pass them over.
function rightOf(command, usage, flags, jsonMode) {
  onlyFlags(command, flags, ["can", "lang", ...GLOBAL_FLAGS], jsonMode);
  if (flags.can === undefined) die(usage, 2, jsonMode);
  return { permission: flags.can, languages: flags.lang === undefined || flags.lang === "all" ? null : listed(flags.lang) };
}
const inLanguages = ({ permission, languages }) => (languages ? ` in ${words(languages, "and")}` : HELD_TO_LANGUAGES.includes(permission) ? " in every language" : "");

commands.members = async ({ flags, positional, jsonMode }) => {
  const [sub = "list", email, ...rest] = positional;
  if (rest.length || (sub !== "list" && sub !== "set") || (sub === "list") !== (email === undefined)) die(MEMBERS_USAGE, 2, jsonMode);
  const right = sub === "set" ? rightOf("members set", MEMBERS_USAGE, flags, jsonMode) : null;
  // people are not for project API keys to see
  const { token, baseUrl } = resolveAuth(flags, { user: true });
  const project = resolveProject(flags, jsonMode);
  await requireInstanceVersion(TAGS_VERSION, "members", { baseUrl, jsonMode });
  const path = `/v1/projects/${encodeURIComponent(project)}/members`;
  const { data } = await call("GET", path, { token, baseUrl, jsonMode });
  if (!right) {
    if (jsonMode) return out({ data }, jsonMode);
    const shown = data.map((m) => ({ ...m, can: m.role === "owner" ? "owner" : m.permission, languages: m.languages?.join(", ") ?? "all", note: m.suspended ? "paused: no seat" : "" }));
    printTable(shown, ["name", ...(data.some((m) => m.email) ? ["email"] : []), "can", "languages", "note"]);
    return;
  }
  const wanted = email.toLowerCase();
  const is = (person) => person.email?.toLowerCase() === wanted;
  if (data.some((m) => m.role === "owner" && is(m))) die(`${email} owns project '${project}' and may do everything in it`, 1, jsonMode);
  // only the owner is told the addresses; somebody on the team who is not in this project yet is put into it
  let person = data.find(is);
  if (!person && data.some((m) => m.role === "owner" && m.email)) {
    const team = await call("GET", "/v1/team", { token, baseUrl, jsonMode });
    person = team.members.find(is);
    if (!person) {
      const invited = team.invites.some(is);
      die(
        invited
          ? `${email} has not accepted the invite yet. To change what it gives, open the Team page: ${baseUrl}/#/team`
          : `${email} is not on your team: locodeck invite ${email} --can ${flags.can}${flags.lang === undefined ? "" : ` --lang ${flags.lang}`}`,
        1,
        jsonMode,
        { code: "not_found" },
      );
    }
  }
  if (!person) die(`only the owner of project '${project}' says what people may do in it`, 1, jsonMode, { code: "forbidden" });
  // --can alone would let somebody who works in some languages write in every one
  if (flags.lang === undefined && person.languages && HELD_TO_LANGUAGES.includes(right.permission)) {
    const now = person.languages.length ? words(person.languages, "and") : "no language of this project";
    die(`${email} can ${person.permission} in ${now} only. Say which languages: ${person.languages.length ? `--lang ${person.languages.join(",")} keeps them, and ` : ""}--lang all gives every one`, 2, jsonMode, {
      code: "languages_required",
      details: { languages: person.languages },
    });
  }
  const res = await call("PUT", `${path}/${encodeURIComponent(person.user_id)}`, { token, baseUrl, jsonMode, body: right });
  if (!jsonMode) process.stdout.write(`${email} can ${res.permission}${inLanguages(res)} in '${project}'\n`);
  out(res, jsonMode);
};

const INVITE_USAGE = "usage: locodeck invite <email> --can view|translate|review|edit|manage [--lang <tags>|all]";

commands.invite = async ({ flags, positional, jsonMode }) => {
  const [email, ...rest] = positional;
  if (!email || rest.length) die(INVITE_USAGE, 2, jsonMode);
  const right = rightOf("invite", INVITE_USAGE, flags, jsonMode);
  const { token, baseUrl } = resolveAuth(flags, { user: true });
  const project = resolveProject(flags, jsonMode);
  await requireInstanceVersion(TAGS_VERSION, "invite", { baseUrl, jsonMode });
  const res = await call("POST", "/v1/team/invites", { token, baseUrl, jsonMode, body: { email, projects: [{ slug: project, ...right }] } });
  if (!jsonMode) {
    const [given] = res.projects;
    process.stdout.write(`invited ${res.email}, who can ${given.permission}${inLanguages(given)} in '${project}' after accepting\n`);
    process.stdout.write(`no email is sent, so send them this link: ${res.url}\n`);
  }
  out(res, jsonMode);
};

// ---------- comments and the inbox ----------

const COMMENTS_USAGE = "usage: locodeck comments [key] [--lang <tag>] [--all] [--namespace ns]";
const COMMENT_USAGE =
  'usage: locodeck comment <key> "<text>" [--lang <tag>] [--namespace ns], comment --reply <id> "<text>", comment --edit <id> "<text>", ' +
  "or comment --resolve <id>, --reopen <id> or --delete <id>. Put quotes around the text";
// What `comment` does with one that is there, by its ID, and whether that takes a text.
const COMMENT_ACTIONS = { reply: true, edit: true, resolve: false, reopen: false, delete: false };

// Comments are what people say, so the login on this machine speaks, also where a key is saved for the project:
// a key names nobody and is told no names. The key does where there is no login, or one that cannot open the
// project. One that was given for this run is not swapped.
async function speaker(what, flags, jsonMode) {
  const auth = resolveAuth(flags);
  const { baseUrl } = auth;
  const api = `/v1/projects/${encodeURIComponent(resolveProject(flags, jsonMode))}`;
  await requireInstanceVersion(COMMENTS_VERSION, what, { baseUrl, jsonMode });
  const opens = auth.login && (await call("GET", api, { token: auth.login, baseUrl, jsonMode, allow: [401, 403, 404] }));
  return { api, token: opens ? auth.login : auth.token, baseUrl, jsonMode };
}
const isProjectKey = (token) => token.startsWith("ldk_prj_");

const minuteOf = (time) => `${time.slice(0, 16).replace("T", " ")} UTC`;
// A name is null where a project key asks, which is told none.
const whoIs = ({ type, name }) => (name ? plainLine(name) : ({ user: "someone", api_key: "an API key" }[type] ?? plainLine(type)));
const stringOf = ({ key, namespace, language }) => `${plainLine(key)}${namespace === "default" ? "" : ` (${plainLine(namespace)})`}${language ? ` [${language}]` : ""}`;
const indented = (text) => plain(text).split("\n").map((line) => `    ${line}`.trimEnd() + "\n").join("");

commands.comments = async ({ flags, positional, jsonMode }) => {
  onlyFlags("comments", flags, ["lang", "namespace", "all", ...GLOBAL_FLAGS], jsonMode);
  switchesOnly(flags, ["all"], jsonMode);
  needValues(flags, ["lang", "namespace"], jsonMode);
  const [key, ...rest] = positional;
  if (rest.length || key === "") die(COMMENTS_USAGE, 2, jsonMode);
  if (listed(flags.lang ?? "").length > 1) die("comments takes one language", 2, jsonMode);
  const to = await speaker("comments", flags, jsonMode);
  const namespace = flags.namespace || loadLink()?.namespace || undefined;
  const query = Object.entries({ key, namespace, language: flags.lang, state: flags.all ? undefined : "open" }).filter(([, value]) => value !== undefined);
  const data = await allRows(`${to.api}/comments?${new URLSearchParams(query)}`, to, 100);
  if (jsonMode) return out({ data }, jsonMode);
  for (const thread of data) {
    const { resolved_at: at, resolved_by: by } = thread;
    process.stdout.write(`${stringOf(thread)}${at ? `, resolved by ${whoIs(by)}, ${minuteOf(at)}` : ""}\n`);
    for (const { id, by, yours, text, created_at, edited_at } of thread.comments) {
      process.stdout.write(`  ${yours ? "you" : whoIs(by)}, ${minuteOf(created_at)}${edited_at ? ", edited" : ""}: ${id}\n${indented(text || "(deleted)")}`);
    }
  }
  const open = data.filter((thread) => !thread.resolved_at).length;
  if (!data.length) process.stdout.write(flags.all ? "no comments\n" : "no open comments. --all shows resolved ones too\n");
  else process.stdout.write(`${flags.all ? `${count(data.length, "thread")}, ${open} open` : count(open, "open thread")}\n`);
};

commands.comment = async ({ flags, positional, jsonMode }) => {
  const actions = Object.keys(COMMENT_ACTIONS);
  onlyFlags("comment", flags, ["lang", "namespace", "mention", ...actions, ...GLOBAL_FLAGS], jsonMode);
  needValues(flags, ["lang", "namespace", "mention", ...actions], jsonMode);
  const [action, another] = actions.filter((name) => flags[name] !== undefined);
  if (another) die(`--${action} and --${another} do not go together`, 2, jsonMode);
  const place = ["lang", "namespace"].find((name) => flags[name] !== undefined);
  if (action && place) die(`--${place} goes with a new comment: --${action} takes the string from the thread`, 2, jsonMode);
  const takesText = !action || COMMENT_ACTIONS[action];
  if (!takesText && flags.mention !== undefined) die(`--mention goes with a text, and --${action} takes none`, 2, jsonMode);
  if (positional.length !== (action ? 0 : 1) + (takesText ? 1 : 0) || (!action && !positional[0])) die(COMMENT_USAGE, 2, jsonMode);
  if (listed(flags.lang ?? "").length > 1) die("a comment is about one language, or without --lang about the string as a whole", 2, jsonMode);
  const text = takesText ? positional.at(-1) : undefined;
  if (takesText && !text.trim()) die("which text? It is empty", 2, jsonMode);

  const to = await speaker("comment", flags, jsonMode);
  const said = { text, ...(flags.mention === undefined ? {} : { mentions: listed(flags.mention) }) };
  let res;
  if (!action) {
    const [key] = positional;
    const namespace = flags.namespace || loadLink()?.namespace || "default";
    res = await call("POST", `${to.api}/comments`, { ...to, body: { namespace, key, language: flags.lang, ...said } });
  } else if (action === "reply") {
    res = await call("POST", `${to.api}/comments`, { ...to, body: { thread: flags.reply, ...said } });
  } else if (action === "edit") {
    res = await call("PATCH", `${to.api}/comments/${encodeURIComponent(flags.edit)}`, { ...to, body: said });
  } else if (action === "delete") {
    res = await call("DELETE", `${to.api}/comments/${encodeURIComponent(flags.delete)}`, to);
  } else {
    res = await setResolved(flags[action], action === "resolve", to);
  }
  if (jsonMode) return out(res, jsonMode);
  // it is null when the string or the thread went meanwhile, or with the comment
  const on = res.thread ? ` on ${stringOf(res.thread)}` : "";
  const done = {
    reply: `answered${on}: ${res.id}`,
    edit: `changed your comment${on}`,
    resolve: `resolved the thread${on}`,
    reopen: `the thread${on} is open again`,
    delete: res.thread ? `deleted the comment${on}. The rest of the thread stays` : "deleted the comment and its thread",
  };
  process.stdout.write(`${action ? done[action] : `commented${on}: ${res.id}`}\n`);
  if (res.not_found?.length) await tellNotFound(res, to);
};

// Closes a thread or opens it again. The inbox and `comments` name every comment by its ID, and that of an answer
// is good for its thread too: the instance refuses it with the ID of the first comment.
async function setResolved(id, resolved, { api, token, baseUrl, jsonMode }) {
  const send = (one, allow) =>
    request(
      `${baseUrl}${api}/comments/${encodeURIComponent(one)}`,
      { method: "PATCH", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ resolved }) },
      { baseUrl, jsonMode, allow },
    );
  const first = await send(id, [400]);
  const body = await first.json().catch(() => null);
  if (first.ok) return body;
  const thread = body?.error?.details?.thread;
  if (!thread) die(apiErrorMessage(first, body, jsonMode), 1, jsonMode, { code: body?.error?.code || "http", details: body?.error?.details });
  return (await send(thread, [])).json();
}

// Says which names in a comment reached nobody, and for one that several people have, how to say who is meant.
async function tellNotFound({ id, not_found: names }, to) {
  const note = (text) => process.stderr.write(`note: ${text}\n`);
  if (isProjectKey(to.token)) return note(`a project API key names nobody, so ${words(names.map(plainLine), "and")} stayed text. Sign in with \`locodeck login\` to name people`);
  const people = (await call("GET", `${to.api}/members`, { ...to, allow: [403, 404] }))?.data ?? [];
  const same = (a, b) => plainLine(a).normalize("NFC").toLowerCase() === plainLine(b).normalize("NFC").toLowerCase();
  const nobody = [];
  for (const name of names) {
    const called = people.filter((person) => same(person.name, name.slice(1)));
    if (called.length < 2) {
      nobody.push(plainLine(name));
      continue;
    }
    // only the owner is told the addresses
    const which = called.map((person) => `  ${person.user_id}  ${plainLine(person.email ?? (person.role === "owner" ? "the owner" : `can ${person.permission}${inLanguages(person)}`))}\n`).join("");
    note(`${called.length} people are called ${plainLine(name.slice(1))}, so none of them was told. Say who, with their ID:\n${which}  locodeck comment --edit ${id} "<the text>" --mention <id>`);
  }
  if (!nobody.length) return;
  const byAddress = nobody.some((name) => name.indexOf("@", 1) > 0) ? ". Only the owner of a project can name others by their email" : "";
  note(`not found among the people of the project, so not told: ${nobody.join(", ")}${byAddress}`);
}

const INBOX_USAGE = "usage: locodeck inbox [--all], or locodeck inbox read <id>... | --all";

// The time of the newest line that `inbox` showed last, for each instance and login on this machine. What came
// after it nobody has seen, so `inbox read --all` leaves it unread. A line about texts that wait has no time.
const INBOX_FILE = join(CONFIG_DIR, "inbox.json");
const INBOXES_KEPT = 10;
const newestOf = (lines) => lines.map((line) => line.created_at ?? "").reduce((a, b) => (a > b ? a : b), new Date(0).toISOString());
const inboxOf = ({ baseUrl, token }) => createHash("sha256").update(`${baseUrl} ${token}`).digest("hex").slice(0, 16);
function inboxesShown() {
  try {
    return Object.entries(JSON.parse(readFileSync(INBOX_FILE, "utf8")));
  } catch {
    return [];
  }
}
function keepShown(to, lines) {
  const others = inboxesShown().filter(([of]) => of !== inboxOf(to));
  try {
    mkdirSync(CONFIG_DIR, { recursive: true });
    writeFileSync(INBOX_FILE, JSON.stringify(Object.fromEntries([...others.slice(1 - INBOXES_KEPT), [inboxOf(to), newestOf(lines)]]), null, 2) + "\n");
  } catch {
    // where nothing can be written, `inbox read --all` takes what there is when it runs
  }
}

commands.inbox = async ({ flags, positional, jsonMode }) => {
  // it goes over every project of the person: --project would promise less
  onlyFlags("inbox", flags, ["all", ...GLOBAL_FLAGS.filter((name) => name !== "project")], jsonMode);
  switchesOnly(flags, ["all"], jsonMode);
  const [sub, ...wanted] = positional;
  if ((sub !== undefined && sub !== "read") || (sub === "read" && !wanted.length === !flags.all) || wanted.includes("")) die(INBOX_USAGE, 2, jsonMode);
  const { token, baseUrl } = resolveAuth(flags, { user: true });
  if (isProjectKey(token)) {
    const without = flags["api-key"] ? "leave out --api-key" : "unset LOCODECK_API_KEY";
    die(`the inbox is a person's, and a project API key has none: ${without}, and sign in with \`locodeck login\` or pass --token with a personal access token`, 1, jsonMode, { code: "forbidden" });
  }
  const to = { token, baseUrl, jsonMode };
  await requireInstanceVersion(COMMENTS_VERSION, "inbox", to);
  const lines = async (query) => {
    const all = [];
    let res;
    do {
      res = await call("GET", `/v1/notifications?${new URLSearchParams({ limit: "100", ...query, ...(res ? { cursor: res.next_cursor } : {}) })}`, to);
      all.push(...res.data);
    } while (res.next_cursor);
    return { data: all, unread: res.unread };
  };

  if (sub === "read") {
    const ids = [...new Set(wanted)];
    const { data } = await lines({ unread: "1" });
    const missing = ids.filter((id) => !data.some((line) => line.id === id));
    if (missing.length && missing.length === ids.length) die(`not among what you have not read: ${ids.join(", ")}`, 1, jsonMode, { code: "not_found" });
    const until = Object.fromEntries(inboxesShown())[inboxOf(to)] ?? newestOf(data);
    const newer = flags.all ? data.filter((line) => line.created_at > until).length : 0;
    const read = flags.all ? data.length - newer : ids.length - missing.length;
    for (const body of flags.all ? [{ all: true, until }] : chunksOf(ids, BULK_KEYS_MAX).map((ids) => ({ ids }))) await call("POST", "/v1/notifications/read", { ...to, body });
    if (!jsonMode) {
      process.stdout.write(`${read} marked as read\n`);
      if (missing.length) process.stderr.write(`note: not among what you have not read: ${missing.join(", ")}\n`);
      if (newer) process.stderr.write(`note: ${newer} came after you last looked, and stayed unread. \`locodeck inbox\` shows what is new\n`);
    }
    return out({ read, missing, ...(newer ? { newer } : {}) }, jsonMode);
  }

  const { data, unread } = await lines(flags.all ? {} : { unread: "1" });
  keepShown(to, data);
  if (jsonMode) return out({ data, unread }, jsonMode);
  for (const line of data) process.stdout.write(inboxLine(line, baseUrl));
  if (!data.length) process.stdout.write(flags.all ? "nothing here\n" : "nothing new\n");
  else process.stdout.write(`${unread} unread${unread ? ". `locodeck inbox read <id>` marks one as read, and `locodeck inbox read --all` every one" : ""}\n`);
};

const projectIn = ({ slug, name }) => (plainLine(name) === slug ? slug : `${plainLine(name)} (${slug})`);
const TOLD = { mention: "named you", reply: "answered", comment: "began a thread" };

function inboxLine(line, baseUrl) {
  const seen = line.read_at ? ", read" : "";
  if (line.kind === "strings") {
    const { waiting, count: n, languages } = line;
    const each = languages.length > 1 ? `, ${words(languages.map((l) => `${l.count} in ${l.language}`), "and")}` : ` in ${languages[0]?.language}`;
    return `${projectIn(line.project)}: ${count(n, "text")} to ${waiting === "review" ? "approve" : "translate"}${each}${seen}: ${line.id}\n`;
  }
  const when = `, ${minuteOf(line.created_at)}${seen}: ${line.id}\n`;
  if (line.kind === "invite") return `${whoIs(line.by)} invited you to ${words(line.projects.map(projectIn), "and")}${when}    answer in the browser: ${baseUrl}/#/invites\n`;
  return `${whoIs(line.by)} ${TOLD[line.kind]} on ${stringOf(line)} in ${projectIn(line.project)}${when}${indented(line.text)}`;
}

// ---------- deliveries, and the sites of a project ----------

const DELIVERY_USAGE =
  "usage: locodeck delivery [list], delivery add [name] [--format f] [--lang <tags>] [--namespace <names>] [--tag <tags>] [--state <states>] [--manual], " +
  "delivery set <delivery> with these flags, --name, --automatic or --new-address, delivery publish [delivery], delivery versions [delivery], " +
  "delivery back <version> [delivery], or delivery rm <delivery>. A delivery is named by its name, its ID or its address";
const DELIVERY_VALUES = ["format", "lang", "namespace", "tag", "state"];
const DELIVERY_SWITCHES = ["manual", "automatic", "new-address", "yes"];
// How many words stand after each, and the flags it takes.
const DELIVERY_SUBS = {
  list: { words: [0, 0] },
  add: { words: [0, 1], flags: [...DELIVERY_VALUES, "manual"] },
  set: { words: [1, 1], flags: [...DELIVERY_VALUES, "name", ...DELIVERY_SWITCHES] },
  publish: { words: [0, 1] },
  versions: { words: [0, 1] },
  back: { words: [1, 2] },
  rm: { words: [1, 1], flags: ["yes"] },
};

commands.delivery = async ({ flags, positional, jsonMode }) => {
  const [sub = "list", ...given] = positional;
  const takes = Object.hasOwn(DELIVERY_SUBS, sub) ? DELIVERY_SUBS[sub] : null;
  // a name that is there but empty, as from a variable that is not set, is not "the only one"
  if (!takes || given.length < takes.words[0] || given.length > takes.words[1] || given.includes("")) die(DELIVERY_USAGE, 2, jsonMode);
  onlyFlags(`delivery ${sub}`, flags, [...(takes.flags ?? []), ...GLOBAL_FLAGS], jsonMode);
  switchesOnly(flags, DELIVERY_SWITCHES, jsonMode);
  needValues(flags, [...DELIVERY_VALUES, "name"], jsonMode);
  if (flags.manual && flags.automatic) die("--manual and --automatic do not go together", 2, jsonMode);
  if (sub === "back" && !/^\d+$/.test(given[0])) die(`'${given[0]}' is not the number of a version, which \`locodeck delivery versions\` shows`, 2, jsonMode);
  const body = deliveryBody(flags);
  if (sub === "set" && !Object.keys(body).length) die(`nothing to change: ${DELIVERY_USAGE}`, 2, jsonMode);

  const auth = resolveAuth(flags);
  const { baseUrl } = auth;
  const project = resolveProject(flags, jsonMode);
  await requireInstanceVersion(DELIVERY_VERSION, "delivery", { baseUrl, jsonMode });
  const path = `/v1/projects/${encodeURIComponent(project)}/deliveries`;
  // it takes a key that reads and writes, as the address shows the texts; the login takes the place of a saved one that may not
  const ask = async (method, rest = "", body) => (await callAs(auth, method, `${path}${rest}`, { baseUrl, jsonMode, body })).res;

  if (sub === "add") {
    const { res: made, token } = await callAs(auth, "POST", path, { baseUrl, jsonMode, body: { name: given[0], ...body } });
    if (jsonMode) return out(made, jsonMode);
    printDelivery(made, "made ");
    // the first version names its files
    const versions = await call("GET", `${path}/${encodeURIComponent(made.id)}/versions`, { token, baseUrl, jsonMode });
    const files = versions.data[0]?.changed ?? [];
    const file = files.find((name) => !name.includes("/")) ?? files[0];
    const place = file ? file.split("/").map(encodeURIComponent).join("/") : `<language>.${made.extension}`;
    process.stdout.write(`  anybody can get its files: curl ${inShell(`${plainLine(made.url)}/${place}`)}\n`);
    return;
  }
  const { data } = await ask("GET");
  if (sub === "list") {
    if (jsonMode) return out({ data }, jsonMode);
    for (const delivery of data) printDelivery(delivery);
    if (!data.length) process.stdout.write("no deliveries. `locodeck delivery add` puts the strings at a public address\n");
    return;
  }

  const before = namedDelivery(data, sub === "back" ? given[1] : given[0], project, jsonMode);
  const one = `/${encodeURIComponent(before.id)}`;
  const [name, url] = [plainLine(before.name), plainLine(before.url)];
  const sure = async (what, after) => {
    if (flags.yes || (await confirmed(what, jsonMode, { after: `${after}. `, or: `. ${after}` }))) return;
    die("nothing was changed", 1, jsonMode, { code: "cancelled" });
  };
  if (sub === "versions") {
    const res = await ask("GET", `${one}/versions`);
    if (jsonMode) return out(res, jsonMode);
    const rows = res.data.map((row) => ({
      ...row,
      live: row.live ? "yes" : "",
      published: minuteOf(row.created_at),
      by: row.by.type === "delivery" ? "itself" : whoIs(row.by),
      texts: row.strings,
      changed: `${row.changed.slice(0, 3).map(plainLine).join(", ")}${row.changed_files > 3 ? ` and ${row.changed_files - 3} more` : ""}`,
    }));
    printTable(rows, ["version", "live", "published", "by", "files", "texts", "bytes", "changed"]);
    return;
  }
  if (sub === "rm") {
    await sure(`delete the delivery '${name}', and take ${url} away from every app that uses it`, "This cannot be undone");
    const res = await ask("DELETE", one);
    if (!jsonMode) process.stdout.write(`deleted ${name}. Its address is gone within a minute\n`);
    return out(res, jsonMode);
  }

  if (body.new_address) await sure(`give '${name}' another address, and take ${url} away from every app that uses it`, "The old address does not come back");
  const after = await (sub === "set" ? ask("PATCH", one, body) : ask("POST", sub === "publish" ? `${one}/publish` : `${one}/versions/${given[0]}/live`));
  if (jsonMode) return out(after, jsonMode);
  const isNew = after.live_version !== before.live_version;
  printDelivery(after, { set: "changed ", publish: isNew ? "published " : "nothing new in ", back: `version ${after.live_version} is back in ` }[sub]);
  if (body.new_address) process.stdout.write("  the old address is gone within a minute\n");
};

// What the flags say of a delivery, as the API takes it. The word `all` takes a limit away.
function deliveryBody({ format, lang, namespace, tag, state, name, manual, automatic, "new-address": moves }) {
  const unless = (value, list) => (value === undefined ? undefined : value === "all" ? null : list(value));
  const body = {
    name,
    format,
    languages: unless(lang, listed),
    namespaces: unless(namespace, listedNames),
    tag: unless(tag, String),
    state,
    automatic: manual || automatic ? !!automatic : undefined,
    new_address: moves,
  };
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));
}

// The delivery that a word means: its ID, its address or the key in it, or else its name. Without a word it is
// the only one of the project.
function namedDelivery(all, word, project, jsonMode) {
  if (!all.length) die(`project '${project}' has no delivery: \`locodeck delivery add\` makes one`, 1, jsonMode, { code: "not_found" });
  const key = /\/p\/([\w-]+)/.exec(word ?? "")?.[1] ?? word;
  const exact = all.filter(({ id, url }) => id === word || url.endsWith(`/p/${key}`));
  const found = word === undefined ? all : exact.length ? exact : all.filter(({ name }) => name === word);
  if (found.length === 1) return found[0];
  const which = (found.length ? found : all).map(({ id, name }) => `${plainLine(name)} (${id})`).join(", ");
  if (!found.length) die(`project '${project}' has no delivery '${word}'. It has ${which}`, 1, jsonMode, { code: "not_found" });
  const several = word === undefined ? `project '${project}' has ${found.length} deliveries. Say which one` : `${found.length} deliveries are called '${word}'. Say which one by its ID`;
  die(`${several}: ${which}`, 1, jsonMode, { code: "ambiguous" });
}

function printDelivery(delivery, done = "") {
  const { id, url, format, languages, namespaces, tag, state, automatic, version, live_version: live, held, pending, waits_until: next, published_at: at, files, strings, bytes, missing_strings: left, missing, error } = delivery;
  const name = plainLine(delivery.name);
  const publish = `\`locodeck delivery publish ${inShell(name)}\``;
  const line = (text) => process.stdout.write(`  ${text}\n`);
  process.stdout.write(`${done}${name}: ${plainLine(url)}\n`);
  line(
    [
      format,
      languages ? inWords(languages) : "every language",
      namespaces ? `${namespaces.length === 1 ? "namespace" : "namespaces"} ${namespaces.map(plainLine).join(", ")}` : "every namespace",
      ...(tag ? [`tag ${plainLine(tag)}`] : []),
      `${words(state.split(","), "and")} texts`,
      ...(automatic ? [] : ["published by hand only"]),
    ].join("; "),
  );
  line(at ? `version ${live}, ${minuteOf(at)}: ${count(strings, "text")} in ${count(files, "file")}, ${bytes} bytes` : "not published yet");
  line(`ID ${id}`);
  if (held) line(`it stays at version ${live}, though ${version} is the newest: ${publish} goes on with what the project has now`);
  else if (pending) line(next ? `changes since then follow at ${minuteOf(next)}, as much was published today: ${publish} brings them now` : automatic ? "changes since then follow by themselves" : `changes since then wait: ${publish} brings them`);
  if (error) line(`the last publishing failed: ${plainLine(error)}`);
  if (left) line(`${count(left, "text")} left out:`);
  for (const it of missing) line(`  ${stringOf(it)}: ${plainLine(it.reason)}`);
  if (left > missing.length) line(`  and ${left - missing.length} more`);
}

const SITES_USAGE = "usage: locodeck sites [list], locodeck sites add <origin>, or locodeck sites rm <origin>. An origin is https://example.com";

commands.sites = async ({ flags, positional, jsonMode }) => {
  onlyFlags("sites", flags, GLOBAL_FLAGS, jsonMode);
  const [sub = "list", origin, ...rest] = positional;
  if (!["list", "add", "rm"].includes(sub) || rest.length || !origin !== (sub === "list")) die(SITES_USAGE, 2, jsonMode);
  const auth = resolveAuth(flags);
  const { baseUrl } = auth;
  const project = resolveProject(flags, jsonMode);
  await requireInstanceVersion(DELIVERY_VERSION, "sites", { baseUrl, jsonMode });
  const ask = async (method, rest = "", body) => (await callAs(auth, method, `/v1/projects/${encodeURIComponent(project)}/sites${rest}`, { baseUrl, jsonMode, body })).res;
  if (sub === "list") {
    const res = await ask("GET");
    if (jsonMode) return out(res, jsonMode);
    printTable(res.data.map((site) => ({ origin: plainLine(site.origin), added: site.created_at.slice(0, 10) })), ["origin", "added"]);
    return;
  }
  const res = await (sub === "add" ? ask("POST", "", { origin }) : ask("DELETE", `?origin=${encodeURIComponent(origin)}`));
  if (!jsonMode) process.stdout.write(sub === "add" ? `${plainLine(res.origin)} is on the list\n` : `${origin} is off the list\n`);
  out(res, jsonMode);
};

// ---------- mcp: stdio bridge to the instance's remote MCP endpoint ----------

// For agents that launch MCP servers as local commands (Claude Desktop, Cursor, Windsurf, ...).
// Reads newline-delimited JSON-RPC on stdin, posts each message to <base-url>/mcp with the
// saved login or API key, and writes the replies to stdout. Logs go to stderr only.
// A client of protocol version 2026-07-28 or later names the version in every message, where one of an
// earlier version settles it in `initialize`. Over HTTP the same goes into headers, along with the
// method and the name of a tool; a name that is not plain ASCII goes there in Base64.
const namedVersion = (msg) => msg?.params?._meta?.["io.modelcontextprotocol/protocolVersion"];
const plainHeader = (text) => /^[!-~]([ -~]*[!-~])?$/.test(text) && !text.startsWith("=?base64?");
const headerText = (text) => (plainHeader(text) ? text : `=?base64?${Buffer.from(text).toString("base64")}?=`);

commands.mcp = async ({ flags }) => {
  const { token, baseUrl, source, project } = resolveAuth({ ...flags, json: false });
  const endpoint = `${baseUrl}/mcp`;
  requireSecureInstance(endpoint, false);
  const credential = {
    "api-key": "the API key from --api-key or LOCODECK_API_KEY",
    token: "the --token value",
    "saved-key": `the saved API key for '${project}'`,
    login: "your saved login",
  }[source];
  const unauthorizedHint =
    source === "saved-key"
      ? `The saved key for '${project}' may have been revoked: run 'locodeck login --api-key <new key> --project ${project}'.`
      : "Run 'locodeck login' or set LOCODECK_API_KEY.";
  const log = (msg) => process.stderr.write(`[locodeck mcp] ${msg}\n`);
  const write = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
  let protocolVersion = null;
  // the running requests of clients that name the version, by id: each with a function that ends it
  const running = new Map();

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
    const named = namedVersion(msg);
    const control = new AbortController();
    if (msg?.method === "notifications/cancelled" && running.has(msg.params?.requestId)) {
      // such a client wants to hear nothing more of the request, and over HTTP closing it cancels it
      running.get(msg.params.requestId)();
      return;
    }
    if (named && requests.length) running.set(msg.id, () => control.abort());
    try {
      const headers = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        "user-agent": `locodeck-cli/${VERSION}`,
      };
      if (named) {
        headers["mcp-protocol-version"] = named;
        headers["mcp-method"] = msg.method;
        if (msg.method === "tools/call" && typeof msg.params.name === "string") headers["mcp-name"] = headerText(msg.params.name);
      } else if (protocolVersion) headers["mcp-protocol-version"] = protocolVersion;
      let res;
      let text;
      // an error the server sent outside JSON-RPC, such as a rate limit: { error: { code, message } }
      let failure = null;
      for (let attempt = 0; ; attempt++) {
        let late = false;
        const timer = setTimeout(() => {
          late = true;
          control.abort();
        }, MCP_REQUEST_TIMEOUT_MS);
        try {
          res = await fetch(endpoint, { method: "POST", headers, body: line, redirect: "manual", signal: control.signal });
          text = await res.text();
        } catch (e) {
          if (control.signal.aborted && !late) return; // cancelled
          const why = late ? `no answer within ${MCP_REQUEST_TIMEOUT_MS / 1000} seconds` : e.message;
          log(`request to ${endpoint} failed: ${why}`);
          failAll(requests, `Request to ${endpoint} failed: ${why}`);
          return;
        } finally {
          clearTimeout(timer);
        }
        try {
          failure = res.ok ? null : JSON.parse(text);
        } catch {
          failure = null;
        }
        // such an answer comes before a tool runs
        const wait = retryWait(res, failure, attempt, true);
        if (wait === null) break;
        log(`${isOverloaded(res, failure) ? "the instance has too much to do" : "rate limited"}; retrying in ${wait}s`);
        await sleep(wait * 1000);
      }
      const contentType = res.headers.get("content-type") || "";
      const replies = parseReplies(text, contentType);
      // for a client that names the version, a refusal has an HTTP status of its own, and says what the
      // client needs to go on, such as the versions that are spoken here
      const refusal = named && requests.length ? replies.find((r) => r.error && r.id === msg.id) : undefined;
      if (!res.ok && !refusal) {
        const first = replies[0] || {};
        let message = first.error?.message || failure?.error?.message || `HTTP ${res.status}`;
        if (res.status === 401) message = `Unauthorized (${message}). ${unauthorizedHint}`;
        if (isRedirect(res)) message = redirectMessage(endpoint, res);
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
    } finally {
      if (named) running.delete(msg.id);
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
  log(`forwarding MCP messages to ${endpoint} with ${credential}`);
};

// ---------- main ----------

const USAGE = `locodeck ${VERSION} — translation management CLI

usage: locodeck <command> [flags]

commands:
  login --project <slug> [--wait] [--replace]        get a key for one project by approving in the browser
  login --email <e> --password <p> | --token <pat>   sign in (saved in ~/.locodeck/config.json)
  login --email <e>, then login --code <6 digits>    sign in with a code sent by email
  login --api-key <ldk_prj_..> --project <slug>      save a project API key, used for that project only
  logout                                             revoke the login and forget saved keys
  whoami                                             show the account or project key in use
  projects                                           list your projects
  init --project <slug> [--format f] [--dir d]       link this directory to a project
  languages [add <tag>... [--name n] [--base]]       list or add languages (add skips existing ones)
  languages note <tag> ["text"]                      what a translator into this language has to know: AI translation reads it
  pull [--lang vi] [--file f]                        write translations to the locale files
    --tag release-* --state reviewed                 only strings with this tag, or texts in this state
  push [--file f --lang vi]                          import locale files (idempotent upsert)
    --missing                                        fill empty translations only, never overwrite one
    --prune [--force]                                delete the keys the base language's file no longer has
    --tag <tags>                                     tag the strings that the push creates
    --dry-run                                        show what a push would do and change nothing
  keys [--q text] [--namespace ns] [--tag <tags>]    list keys; --comments: only those with an open thread
  stats                                              per-language completion
  translate --lang vi                                machine-translate missing keys, and name those that fail
  qa [--lang vi,de] [--tag <tags>] [--ignored]       check every string, in every language unless --lang names some
    --fail-on error|warning|never                    what ends it with exit code 1: errors, unless this says otherwise
    --comments                                       only strings with an open thread
    --spelling [--yes]                               AI reads the texts for spelling and grammar first, for credits: it says how many
    --fix [--code <checks>]                          put right what has one right answer
  qa ignore <key> --lang vi --code <check> [--undo]  put one finding out of sight, or bring it back
  glossary                                           list the words that are translated one way everywhere, or never
  glossary set <term> [--lang vi --text "..."]       add a term, or change it: how it is translated,
    [--keep] [--note "..."]                          that it never is (a product name), what it means
  glossary rm <term>                                 delete a term
  settings                                           show the settings of the project
  settings --auto-mt on|off                          auto machine-translate on base-language edits
  settings --about "..."                             what your app is and how it speaks to people: AI translation reads it
  settings --memory-fill on|off                      fill empty translations from the memory, without credits
  settings --shares-memory on|off                    whether your other projects get the texts of this one from it
  settings --checks <check>=off,... [--lang vi]      make a check an error, a warning or off, or default again
  memory <text or key> --lang vi                     what was translated before for a text like this, best first
  memory list | import <file.tmx> [--replace] | export [--lang vi] [--out f] | delete <id>... | --all
                                                     the entries that came from TMX files of other tools
  set <key> --lang vi --text "..."                   upsert one translation
  review <key> approve|reject --lang vi              review workflow state transition
  tags                                               list the tags and how many strings have each
  tags rename <old> <new> | tags rm <tag>            rename a tag, or take it off every string
  bulk <action> <which strings> [--dry-run]          change many strings at once:
    approve | unapprove | clear --lang vi,ja           review texts, take that back, or empty them
    copy <from> --lang vi [--only-missing]             copy the texts of a language into others
    fill --lang vi,ja                                  translate empty texts with AI
    fix --code <checks> --lang vi,ja                   put right what these checks find, where there is one right answer
    tag <tags> | untag <tags> | move <namespace> | delete
    which strings: --keys a,b | --all | any of --namespace n --tag release-* --state translated --missing --search text --comments
    clear, move, delete and a copy over texts ask first when they do not go by --keys; without a terminal they take --yes
  undo [operation]                                   take back the last bulk action, or the one named, for 24 hours
  trash                                              list deleted strings, which stay for 30 days
  trash restore <id or key>... [--as name]           bring them back
  members                                            list the people of the project and what they can do
  members set <email> --can translate [--lang vi]    say what somebody can do: view, translate, review, edit or manage;
                                                     --lang all is every language
  invite <email> --can translate [--lang vi]         make a link that invites somebody to the project
  comments [key] [--lang vi] [--all]                 what people ask about the strings: open threads, or resolved ones too
  comment <key> "text" [--lang vi]                   ask about a string, in one language or as a whole; @Name tells somebody
  comment --reply <id> "text" | --edit <id> "text"   answer, or change what you wrote
  comment --resolve <id> | --reopen <id> | --delete <id>
                                                     close a thread, open it again, or delete a comment
  inbox [--all]                                      what is new for you: comments, strings that wait, invites
  inbox read <id>... | --all                         mark it as read, --all: what \`inbox\` showed last
  shot <key> --file image.png                        attach a screenshot to a key
  shots <key>                                        list screenshots of a key
  delivery [list]                                    the strings at a public address, where an app gets them without a key
  delivery add [name]                                make one of every translated and reviewed text; for less, or in another way:
    [--format json] [--lang vi,ja] [--namespace web] [--tag <tags>] [--state reviewed] [--manual]
                                                     --manual publishes it when you say so, not with each change;
                                                     xliff always has the base texts too, also when --lang leaves them out
  delivery set <delivery> [the same] [--name n]      change it; --lang all, --namespace all or --tag all takes that limit away
    --automatic | --new-address [--yes]              publish each change again, or give it another address and end the old one
  delivery publish [delivery]                        publish what the project has now
  delivery versions [delivery]                       list what was published before
  delivery back <version> [delivery]                 show an older version, until you publish again
  delivery rm <delivery> [--yes]                     delete it and end its address
                                                     <delivery>: its name, ID or address; not needed where there is one only
  sites | sites add <origin> | sites rm <origin>     the sites that show the strings of the project
  webhooks list|add|delete|test|deliveries           manage project webhooks
  mcp [--project <slug>]                             MCP server on stdio for AI agents (Claude Desktop, Cursor, ...)

global flags:
  --json                 machine-readable output on stdout
  --base-url <url>       or LOCODECK_BASE_URL
  --api-key <ldk_prj_..> or LOCODECK_API_KEY (project key, replaces login)
  --project <slug>       or LOCODECK_PROJECT or .locodeck.json

file formats (--format, --dir):
  json, flat-json, po, xliff        <lang>.<ext> in locales
  yaml, flat-yaml                   <lang>.yaml or .yml in locales
  csv, xlsx                         translations.csv or .xlsx in locales, one file for every language; or <lang>.csv
  i18next                           <lang>/<namespace>.json in public/locales, or <lang>.json in locales
  rails-yaml                        <lang>.yml in config/locales
  properties                        messages.properties (base language), messages_<lang>.properties in src/main/resources
  resx                              Strings.resx (base language), Strings.<lang>.resx in Resources
  android-xml                       values/strings.xml (base language), values-<lang>/strings.xml in app/src/main/res
  compose-xml                       the same in composeApp/src/commonMain/composeResources
  ios-strings, ios-stringsdict      <lang>.lproj/Localizable.strings or .stringsdict
  xcstrings                         Localizable.xcstrings, one file for every language
  apple-xliff                       <lang>.xcloc/Localized Contents/<lang>.xliff, or <lang>.xliff
  arb                               app_<lang>.arb in lib/l10n
  pull changes only the texts that differ in a file that is there; comments, order and the rest stay

exit codes: 0 ok, 1 error (details on stderr / error envelope with --json) or an error that qa found, 2 usage
`;

// Flags that carry a value. Written without one (`--project` at the end of a line), they are a
// mistake to report, never a switch that silently falls back to other credentials or defaults.
const VALUE_FLAGS = [
  "api-key", "token", "base-url", "project", "email", "password", "file", "lang", "format", "dir",
  "namespace", "q", "text", "state", "url", "events", "secret", "action", "name", "about", "note",
  "tag", "keys", "search", "can", "as", "code", "fail-on", "detail", "checks", "source", "out",
  "reply", "edit", "resolve", "reopen", "delete", "mention",
];

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const { flags, positional, twice } = parseArgs(argv.slice(1));
  const jsonMode = !!flags.json;
  if (!cmd || cmd === "help" || cmd === "--help" || flags.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }
  if (cmd === "version" || cmd === "--version" || flags.version) {
    process.stdout.write(VERSION + "\n");
    process.exit(0);
  }
  const fn = commands[cmd];
  if (!fn) die(`unknown command '${cmd}' (run 'locodeck help')`, 2, jsonMode);
  refuseTwice(twice, cmd, jsonMode);
  for (const f of VALUE_FLAGS) if (flags[f] === true) die(`--${f} needs a value`, 2, jsonMode);
  for (const f of PUSH_SWITCHES) {
    if (flags[f] === undefined) continue;
    if (cmd === "bulk" && BULK_FLAGS.includes(f)) continue;
    if (cmd !== "push") die(`--${f} goes with push${BULK_FLAGS.includes(f) ? " and bulk" : ""}`, 2, jsonMode);
    if (flags[f] !== true) die(`--${f} takes no value`, 2, jsonMode);
  }
  await fn({ flags, positional, jsonMode });
}

main().catch((e) => die(e.message || String(e)));
