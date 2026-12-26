// Copy-ready snippets for the CLI, SDK, MCP clients and REST API, always built from
// the origin this dashboard is served from, with what each is for in the language of the page.
import { t } from "./i18n.js";

export const origin = () => location.origin;
export const mcpUrl = () => `${origin()}/mcp`;

// How to get the CLI: its installers, or the one file it is. All of them come from this instance,
// and the CLI they bring talks to it.
export function cliInstall() {
  const o = origin();
  return {
    unix: `curl -fsSL ${o}/install.sh | sh`,
    windows: `irm ${o}/install.ps1 | iex`,
    file: `curl -fsSLo locodeck.mjs ${o}/cli/locodeck.mjs`,
  };
}

// A string's key or namespace as one word of a line. They can hold anything: one that every shell, sh,
// PowerShell and cmd alike, takes as it is between double quotes stands there. Any other is left to fill
// in, in the brackets of a usage line, which no shell runs.
const word = (name, gap) =>
  /^\w[\w.-]*$/.test(name) ? name : /^[\p{L}\p{N}_][\p{L}\p{M}\p{N} _.,:;?/()'’+-]*$/u.test(name) ? `"${name}"` : gap;

// What to type once the CLI is there: `login`, which asks for access to one project in the browser,
// then any of the commands, each { code, said }. `os` is how it was installed (see cliInstall).
export function cliLines({ slug = "my-app", lang = "vi", key = "home.title", namespace = "default" } = {}, os = "unix") {
  const run = os === "file" ? "node locodeck.mjs" : "locodeck";
  const on = (rest) => `${run} ${rest} --project ${slug}`;
  // Another namespace may have the same key, and a linked folder has one of its own, so a line about one
  // string names both.
  const k = word(key, "<key>");
  const onString = (rest) => on(`${rest} --namespace ${word(namespace, "<namespace>")}`);
  const env = os === "windows" ? '$env:LOCODECK_API_KEY="ldk_prj_..."; ' : "LOCODECK_API_KEY=ldk_prj_... ";
  return {
    login: `${on("login")} --wait`,
    pull: { code: on("pull"), said: t("connect.said.pull") },
    push: { code: on("push"), said: t("connect.said.push") },
    set: { code: onString(`set ${k} --lang ${lang} --text "..."`), said: t("connect.said.set") },
    // the key that `login --project` saves may read and write, not translate
    translate: { code: `${on(`translate --lang ${lang}`)} --token ldk_pat_...`, said: t("connect.said.translate") },
    review: { code: onString(`review ${k} approve --lang ${lang}`), said: t("connect.said.review") },
    qa: { code: on(`qa --lang ${lang}`), said: t("connect.said.qa") },
    stats: { code: on("stats"), said: t("connect.said.stats") },
    keys: { code: on("keys --q home"), said: t("connect.said.keys") },
    languages: { code: on("languages add fr"), said: t("connect.said.languages") },
    shot: { code: onString(`shot ${k} --file screen.png`), said: t("connect.said.shot") },
    webhooks: { code: on("webhooks list"), said: t("connect.said.webhooks") },
    init: { code: on("init"), said: t("connect.said.init") },
    ci: { code: `${env}${on("pull")}`, said: t("connect.said.ci") },
    help: { code: `${run} help`, said: t("connect.said.help") },
  };
}

// The snippet gets pasted into someone's site, and the sample key and text come from the project,
// which a connected app or an API key can write: escape them for where they land, so the sample
// shows up as text and never as markup or script.
const htmlText = (s) =>
  String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
// a JavaScript string literal that cannot end the inline <script> it sits in
const jsString = (s) =>
  JSON.stringify(String(s)).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

export function sdkSnippet(slug = "my-app", lang = "vi", key = "home.title", text = "Welcome", namespace = "default") {
  const o = origin();
  return [
    `<script src="${o}/sdk/locodeck.js"></script>`,
    "<script>",
    "  Locodeck.init({",
    `    baseUrl: ${jsString(o)},`,
    `    project: ${jsString(slug)},`,
    `    apiKey: "ldk_prj_...", // read scope on public pages`,
    `    language: ${jsString(lang)},`,
    // the SDK loads the "default" namespace unless told otherwise
    ...(namespace && namespace !== "default" ? [`    namespace: ${jsString(namespace)},`] : []),
    "  });",
    "  Locodeck.load();",
    "</script>",
    "",
    `<span data-lk="${htmlText(key)}">${htmlText(text)}</span>`,
  ].join("\n");
}

export function restCurl(path = "/v1/projects") {
  return `curl "${origin()}${path}" \\\n  -H "Authorization: Bearer $LOCODECK_TOKEN"`;
}

// How each AI app takes the MCP server: what to paste, and what to do with it. `also` is the same for
// an app that takes a command instead.
export function mcpApps() {
  const url = mcpUrl();
  const json = (root, server) => JSON.stringify({ [root]: { locodeck: server } }, null, 2);
  return [
    { id: "claude-code", label: "Claude Code", code: `claude mcp add --transport http locodeck ${url}`, lang: "shell", then: t("connect.then.claude-code") },
    { id: "codex", label: "Codex", code: `codex mcp add locodeck --url ${url}`, lang: "shell", then: t("connect.then.codex") },
    { id: "cursor", label: "Cursor", code: json("mcpServers", { url }), lang: "json", then: t("connect.then.cursor") },
    { id: "vscode", label: "VS Code", code: json("servers", { type: "http", url }), lang: "json", then: t("connect.then.vscode") },
    { id: "claude", label: "Claude", code: url, lang: "shell", then: t("connect.then.claude") },
    { id: "chatgpt", label: "ChatGPT", code: url, lang: "shell", then: t("connect.then.chatgpt") },
    { id: "token", label: t("connect.withToken"), code: json("mcpServers", { url, headers: { Authorization: "Bearer <token>" } }), lang: "json", also: `claude mcp add --transport http locodeck ${url} \\\n  --header "Authorization: Bearer <token>"`, then: t("connect.then.token") },
    {
      id: "stdio",
      label: t("connect.thisMachine"),
      code: json("mcpServers", { command: "locodeck", args: ["mcp"], env: { LOCODECK_API_KEY: "ldk_prj_..." } }),
      lang: "json",
      then: t("connect.then.stdio"),
    },
  ];
}
