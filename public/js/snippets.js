// Copy-ready snippets for the CLI, SDK, MCP clients and REST API, always built from
// the origin this dashboard is served from.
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
    pull: { code: on("pull"), said: "a file per language, in locales" },
    push: { code: on("push"), said: "sends your edits back" },
    set: { code: onString(`set ${k} --lang ${lang} --text "..."`), said: "writes one string" },
    // the key that `login --project` saves may read and write, not translate
    translate: { code: `${on(`translate --lang ${lang}`)} --token ldk_pat_...`, said: "fills the gaps, with a token from below" },
    review: { code: onString(`review ${k} approve --lang ${lang}`), said: "approves one string" },
    qa: { code: on(`qa --lang ${lang}`), said: "finds broken placeholders" },
    stats: { code: on("stats"), said: "how far every language is" },
    keys: { code: on("keys --q home"), said: "finds strings" },
    languages: { code: on("languages add fr"), said: "adds a language" },
    shot: { code: onString(`shot ${k} --file screen.png`), said: "pins a picture to a string" },
    webhooks: { code: on("webhooks list"), said: "who hears about changes" },
    init: { code: on("init"), said: "links this folder, so --project can go" },
    ci: { code: `${env}${on("pull")}`, said: "with a key from the project’s settings" },
    help: { code: `${run} help`, said: "everything it can do" },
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
    { id: "claude-code", label: "Claude Code", code: `claude mcp add --transport http locodeck ${url}`, lang: "shell", then: "Then type /mcp in Claude Code to sign in." },
    { id: "codex", label: "Codex", code: `codex mcp add locodeck --url ${url}`, lang: "shell", then: "Codex then asks you to sign in." },
    { id: "cursor", label: "Cursor", code: json("mcpServers", { url }), lang: "json", then: "Into ~/.cursor/mcp.json, then press Connect in Cursor." },
    { id: "vscode", label: "VS Code", code: json("servers", { type: "http", url }), lang: "json", then: "Into .vscode/mcp.json, then start it from the editor." },
    { id: "claude", label: "Claude", code: url, lang: "shell", then: "In Claude: Settings, Connectors, Add custom connector." },
    { id: "chatgpt", label: "ChatGPT", code: url, lang: "shell", then: "In ChatGPT: Settings, Apps and Connectors, with Developer mode on. Sign in with OAuth." },
    { id: "token", label: "With a token", code: json("mcpServers", { url, headers: { Authorization: "Bearer <token>" } }), lang: "json", also: `claude mcp add --transport http locodeck ${url} \\\n  --header "Authorization: Bearer <token>"`, then: "For apps that cannot sign in. A token from below, or a project’s API key." },
    {
      id: "stdio",
      label: "On this machine",
      code: json("mcpServers", { command: "locodeck", args: ["mcp"], env: { LOCODECK_API_KEY: "ldk_prj_..." } }),
      lang: "json",
      then: "For apps that only start local servers. The terminal tool is the server.",
    },
  ];
}

// The prompt behind "Set up with an AI agent": pasted into a coding agent, it installs the CLI
// and the MCP server, links the repository to this project and pushes the translations the
// repository already has. `key` is a project API key made for the agent. Every command in it is
// one the CLI runs as written (test/cli.test.mjs checks that).
export function agentSetupPrompt({ origin: o = origin(), project }) {
  const slug = project.slug;
  const base = project.languages.find((l) => l.is_base)?.tag || "en";
  const tags = project.languages.map((l) => l.tag);
  // every command that is not run inside the linked repository names the instance itself: the same
  // slug can be a different project on another instance this machine has a key or login for
  const login = `locodeck login --project ${slug} --base-url ${o}`;
  const mcpArgs = ["mcp", "--project", slug, "--base-url", o];
  const mcpCommand = `locodeck ${mcpArgs.join(" ")}`;
  const stdio = JSON.stringify({ mcpServers: { locodeck: { command: "locodeck", args: mcpArgs } } });
  const vscode = JSON.stringify({ servers: { locodeck: { type: "stdio", command: "locodeck", args: mcpArgs } } });
  return `Connect this repository to locodeck, my translation management system, and upload the translations it already has.

Project details
- locodeck instance: ${o}
- Project: ${project.name} (slug: ${slug})
- Base (source) language: ${base}
- Languages already in the project: ${tags.join(", ")}

You need no API key or password: in step 2 you ask for access to this one project, and I approve it in my browser. Never ask me to paste a key, a token or a password into this chat.

Run these steps yourself, from the root of the repository. If a step fails, stop and show me the command and its error instead of working around it.

1. Install the locodeck CLI (it needs Node.js 18 or newer).
   macOS, Linux or WSL: curl -fsSL ${o}/install.sh | sh
   Windows PowerShell: irm ${o}/install.ps1 | iex
   If locodeck is not on your PATH afterwards, call it by the full path the installer printed.

2. Ask me for access to the project:
   ${login}
   It prints a link and a code. Show me both, and ask me to open the link, check that the page shows the same code, and approve. If it says instead that this machine already has a working key for the project, go on with step 3. Then run:
   ${login} --wait
   It waits until I have decided, then saves a key for this project in ~/.locodeck/config.json, outside the repository, without printing it. If your tool stops the command before I decide, run it again: it continues the same request. If I deny the request, stop and ask me what to do. If the request expires (after 15 minutes), start again with the first command.

3. Add the locodeck MCP server to your own MCP settings, so you can work on these translations later. The server is the command ${mcpCommand}. It uses the key saved in step 2, so the configuration holds no secret.
   Claude Code: claude mcp add locodeck -- ${mcpCommand}
   Codex: codex mcp add locodeck -- ${mcpCommand}
   Cursor (.cursor/mcp.json), Windsurf, Gemini CLI and most other clients: ${stdio}
   VS Code (.vscode/mcp.json): ${vscode}
   If your app does not load your shell's PATH, use the full paths of locodeck and node. On Windows, start it through cmd /c. New MCP servers usually load after a restart; the remaining steps only need the CLI.

4. Find the translation files: for example locales/en.json, public/locales/en/common.json, src/i18n/vi.json, messages/*.json, *.po, *.xlf, *.csv, YAML files, Android values/strings.xml, iOS .strings or .xcstrings, Flutter .arb. Skip dependencies, build output and test fixtures. Work out which language each file holds and which language is the source.

5. Link the repository to the project:
   locodeck init --project ${slug} --base-url ${o} --dir <folder> --format <format>
   <folder> holds the files named <language>.<extension>, such as locales for locales/en.json. <format> is json for nested JSON, flat-json for JSON with dotted keys, or csv, po or xliff.
   For the files of a phone app, <format> and <folder> are android-xml and the res folder, ios-strings and the folder with the .lproj folders, xcstrings and the folder with Localizable.xcstrings, or arb and the folder with the .arb files.
   This writes .locodeck.json, which holds no secrets and keeps the next commands on this project and instance.

6. Add the languages the files hold (languages already in the project are skipped):
   locodeck languages add <tag> <tag> ...
   If the source language is not ${base}, make it the base language: locodeck languages add <tag> --base

7. Push the translations. Pushing again is safe: it only writes what changed.
   - Files named <language>.<extension>, or the files of a phone app, in the linked folder: locodeck push
     A line that starts with "left out" names a string locodeck has no place for, and why: list those in your summary.
   - Any other supported file: locodeck push --file <path> --lang <tag> --format <format>, with the format of that file (json, flat-json, csv, po, xliff, android-xml, ios-strings, xcstrings or arb), which can differ from the linked one. When one language is split over several files (as in i18next, or InfoPlist.strings on iOS), add --namespace <file name without extension>.
   - Formats the CLI cannot read (YAML, .stringsdict and others): convert each file to nested JSON in a temporary folder outside the repository, push it with --file <path> --lang <tag> --format json, then delete the temporary files. Keep keys and placeholders such as {name} or %s exactly as they are, and write plural forms as one ICU message, such as {count, plural, one {# file} other {# files}}.
   - Gettext plural entries (msgid_plural with msgstr[0], msgstr[1] and so on) are refused, so a .po file that has them does not upload. Convert those entries to ICU plural messages in nested JSON the same way, keyed by their msgid, and push a temporary copy of the .po file without them; if you cannot map the forms to plural categories with confidence, leave those entries out and list them in your summary.

8. Check the result: locodeck stats

When you are done, tell me which files you pushed, how many keys each language has, what you skipped and why, and whether I need to restart you before the locodeck MCP tools appear. Do not edit the existing translation files and do not commit anything; I will review the changes.
`;
}
