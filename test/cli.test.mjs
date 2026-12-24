import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { cliLines } from "../public/js/snippets.js";
import { LOG, waitForEmails } from "./local-emails.mjs";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const CLI = new URL("../cli/bin/locodeck.mjs", import.meta.url).pathname;
// the CLI saves credentials under $HOME/.locodeck: tests keep theirs away from the real one
const HOME = mkdtempSync(join(tmpdir(), "locodeck-home-"));

function cli(args, cwd) {
  const res = spawnSync("node", [CLI, ...args], {
    cwd,
    env: { ...process.env, LOCODECK_BASE_URL: BASE, HOME },
    encoding: "utf8",
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

function cliJson(args, cwd) {
  const res = cli([...args, "--json"], cwd);
  assert.equal(res.status, 0, `cli ${args.join(" ")} failed: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

async function api(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

const state = {};

test("cli setup: signup + project via api", async () => {
  const signup = await api("/v1/auth/signup", {
    method: "POST",
    body: { email: "cli@example.com", password: "password123", name: "CLI" },
  });
  assert.equal(signup.status, 201);
  state.token = signup.body.token;

  const proj = await api("/v1/projects", {
    method: "POST",
    token: state.token,
    body: { name: "CLI Demo", slug: "cli-demo", base_language: "en" },
  });
  assert.equal(proj.status, 201);

  const vi = await api("/v1/projects/cli-demo/languages", {
    method: "POST",
    token: state.token,
    body: { tag: "vi", name: "Tiếng Việt" },
  });
  assert.equal(vi.status, 201);

  state.dir = mkdtempSync(join(tmpdir(), "locodeck-cli-"));
});

test("cli login with token + whoami + projects", async () => {
  const login = cli(["login", "--token", state.token], state.dir);
  assert.equal(login.status, 0, login.stderr);
  assert.ok(login.stdout.includes("cli@example.com"));

  const me = cliJson(["whoami"], state.dir);
  assert.equal(me.user.email, "cli@example.com");

  const projects = cliJson(["projects"], state.dir);
  assert.equal(projects.data.length, 1);
  assert.equal(projects.data[0].slug, "cli-demo");
});

test("cli --help and --version answer without a command, as help and version do", async () => {
  for (const [flag, command] of [["--help", "help"], ["--version", "version"]]) {
    const asked = cli([flag], state.dir);
    assert.equal(asked.status, 0, asked.stderr);
    assert.equal(asked.stdout, cli([command], state.dir).stdout);
    assert.ok(asked.stdout.trim());
  }
});

test("cli init writes link file", async () => {
  const link = cliJson(["init", "--project", "cli-demo"], state.dir);
  assert.equal(link.project, "cli-demo");
  assert.ok(existsSync(join(state.dir, ".locodeck.json")));
});

test("cli push imports nested json, idempotent on re-push", async () => {
  mkdirSync(join(state.dir, "locales"), { recursive: true });
  writeFileSync(
    join(state.dir, "locales/en.json"),
    JSON.stringify({ app: { title: "CLI Demo" }, home: { start: "Start", stop: "Stop" } }, null, 2) + "\n",
  );

  const push1 = cliJson(["push"], state.dir);
  assert.equal(push1.results.length, 1);
  assert.equal(push1.results[0].language, "en");
  assert.equal(push1.results[0].inserted, 3);
  assert.equal(push1.results[0].created_keys, 3);

  const push2 = cliJson(["push"], state.dir);
  assert.equal(push2.results[0].inserted, 0);
  assert.equal(push2.results[0].updated, 0);
  assert.equal(push2.results[0].unchanged, 3);
});

test("cli set one translation + keys list", async () => {
  const set = cliJson(["set", "home.start", "--lang", "vi", "--text", "Bắt đầu"], state.dir);
  assert.equal(set.changed, true);

  const keys = cliJson(["keys"], state.dir);
  assert.equal(keys.data.length, 3);
});

test("cli pull writes locale files", async () => {
  const pulled = cliJson(["pull"], state.dir);
  assert.equal(pulled.written.length, 2); // en + vi
  const en = JSON.parse(readFileSync(join(state.dir, "locales/en.json"), "utf8"));
  assert.equal(en.app.title, "CLI Demo");
  const vi = JSON.parse(readFileSync(join(state.dir, "locales/vi.json"), "utf8"));
  assert.equal(vi.home.start, "Bắt đầu");
});

test("cli stats shows completion", async () => {
  const stats = cliJson(["stats"], state.dir);
  const en = stats.languages.find((l) => l.tag === "en");
  const vi = stats.languages.find((l) => l.tag === "vi");
  assert.equal(en.percent, 100);
  assert.equal(vi.translated, 1);
  assert.equal(vi.total_keys, 3);
});

test("cli api key auth without login", async () => {
  const keyRes = await api("/v1/projects/cli-demo/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "agent", scopes: "read,write" },
  });
  const dir2 = mkdtempSync(join(tmpdir(), "locodeck-cli2-"));
  const res = spawnSync("node", [CLI, "keys", "--project", "cli-demo", "--json"], {
    cwd: dir2,
    env: {
      ...process.env,
      LOCODECK_BASE_URL: BASE,
      LOCODECK_API_KEY: keyRes.body.key,
      HOME: dir2, // no saved login config
    },
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.data.length, 3);
});

test("cli review approve/reject", async () => {
  const approve = cliJson(["review", "home.start", "approve", "--lang", "vi"], state.dir);
  assert.equal(approve.state, "reviewed");

  const reject = cliJson(["review", "home.start", "reject", "--lang", "vi"], state.dir);
  assert.equal(reject.state, "translated");

  const bad = cli(["review", "home.start", "--lang", "vi"], state.dir);
  assert.equal(bad.status, 2);
});

test("cli shot upload + shots list", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  writeFileSync(join(state.dir, "pixel.png"), png);

  const up = cliJson(["shot", "home.start", "--file", "pixel.png"], state.dir);
  assert.equal(up.filename, "pixel.png");
  assert.equal(up.size, png.length);

  const list = cliJson(["shots", "home.start"], state.dir);
  assert.equal(list.data.length, 1);

  const badFile = cli(["shot", "home.start", "--file", "locales/en.json"], state.dir);
  assert.equal(badFile.status, 2);
});

test("a line copied from the Connect page reaches the string it is about, whatever the folder is linked to", async () => {
  const slug = "cli-lines";
  assert.equal((await api("/v1/projects", { method: "POST", token: state.token, body: { name: "CLI Lines", slug } })).status, 201);
  assert.equal((await api(`/v1/projects/${slug}/languages`, { method: "POST", token: state.token, body: { tag: "vi" } })).status, 201);
  // the same keys in every namespace, so that a line which leaves something open would still find a string
  const data = { "button.title": "Buy", "home.title": "Home", "Where to?": "Where to?" };
  for (const namespace of ["default", "web", "Checkout screen"]) {
    assert.equal((await api(`/v1/projects/${slug}/import`, { method: "POST", token: state.token, body: { language: "en", namespace, format: "flat-json", data } })).status, 200);
  }

  const dir = mkdtempSync(join(tmpdir(), "locodeck-lines-"));
  cliJson(["init", "--project", slug, "--namespace", "Checkout screen"], dir);
  const type = (line) => spawnSync("sh", ["-c", `locodeck() { node "$CLI" "$@"; }\n${line}`], { cwd: dir, env: { ...process.env, LOCODECK_BASE_URL: BASE, HOME, CLI }, encoding: "utf8" });
  const strings = [["default", "button.title"], ["web", "Where to?"], ["Checkout screen", "button.title"]];
  for (const [namespace, key] of strings) {
    const lines = cliLines({ slug, lang: "vi", key, namespace });
    for (const line of [lines.set.code.replace("...", `Mua, ${namespace}`), lines.review.code]) {
      const res = type(line);
      assert.equal(res.status, 0, `${line}: ${res.stderr}`);
    }
  }
  const { body } = await api(`/v1/projects/${slug}/translations/matrix?languages=vi&limit=200`, { token: state.token });
  const translated = body.data.filter((r) => r.translations.vi).map((r) => [r.namespace, r.key, r.translations.vi.text, r.translations.vi.state]);
  assert.deepEqual(translated.sort(), strings.map(([namespace, key]) => [namespace, key, `Mua, ${namespace}`, "reviewed"]).sort());
});

test("cli xliff pull/push roundtrip", async () => {
  const dirX = mkdtempSync(join(tmpdir(), "locodeck-clix-"));
  const link = cliJson(["init", "--project", "cli-demo", "--format", "xliff"], dirX);
  assert.equal(link.format, "xliff");

  const pulled = cliJson(["pull", "--lang", "vi"], dirX);
  assert.equal(pulled.written[0].file.endsWith("vi.xlf"), true);
  const xlf = readFileSync(join(dirX, "locales/vi.xlf"), "utf8");
  assert.ok(xlf.includes('<trans-unit id="home.start">'));

  const pushed = cliJson(["push", "--file", "locales/vi.xlf"], dirX);
  assert.equal(pushed.results[0].total_entries >= 1, true);
});

test("cli webhooks add/list/test/delete", async () => {
  const add = cliJson(["webhooks", "add", "--url", "http://127.0.0.1:1/unreachable", "--events", "translation.updated"], state.dir);
  assert.ok(add.secret.startsWith("whsec_"));

  const list = cliJson(["webhooks", "list"], state.dir);
  assert.equal(list.data.length, 1);

  const testRes = cliJson(["webhooks", "test", add.id], state.dir);
  assert.equal(testRes.ok, false); // unreachable target, but delivery was attempted

  const del = cliJson(["webhooks", "delete", add.id], state.dir);
  assert.equal(del.ok, true);

  const after = cliJson(["webhooks", "list"], state.dir);
  assert.equal(after.data.length, 0);
});

test("cli errors: usage exit 2, unauth exit 1", async () => {
  const noCmd = cli(["translate"], state.dir); // missing --lang
  assert.equal(noCmd.status, 2);

  const dir3 = mkdtempSync(join(tmpdir(), "locodeck-cli3-"));
  const unauth = spawnSync("node", [CLI, "projects", "--json"], {
    cwd: dir3,
    env: { ...process.env, LOCODECK_BASE_URL: BASE, HOME: dir3, LOCODECK_API_KEY: "" },
    encoding: "utf8",
  });
  assert.equal(unauth.status, 1);
  const parsed = JSON.parse(unauth.stdout);
  assert.equal(parsed.error.code, "unauthorized");
});

test("the instance serves an installable CLI that defaults to itself", async () => {
  const served = await fetch(`${BASE}/cli/locodeck.mjs`);
  assert.equal(served.status, 200);
  assert.match(served.headers.get("content-type"), /javascript/);
  assert.ok((await served.text()).includes(`const DEFAULT_BASE_URL = "${BASE}";`));

  const ps1 = await fetch(`${BASE}/install.ps1`);
  assert.equal(ps1.status, 200);
  assert.ok((await ps1.text()).includes(`$Origin = "${BASE}"`));

  const sh = await fetch(`${BASE}/install.sh`);
  assert.equal(sh.status, 200);
  const home = mkdtempSync(join(tmpdir(), "locodeck-install-"));
  writeFileSync(join(home, "install.sh"), await sh.text());
  const binDir = join(home, "bin");
  // Node.js 18 and 20 run a file as an ES module only for its .mjs extension or a package.json;
  // without syntax detection, this node behaves the same way
  const nodeDir = join(home, "node18");
  mkdirSync(nodeDir);
  writeFileSync(join(nodeDir, "node"), `#!/bin/sh\nexec "${process.execPath}" --no-experimental-detect-module "$@"\n`, { mode: 0o755 });
  const PATH = `${nodeDir}:${process.env.PATH}`;
  const install = spawnSync("sh", [join(home, "install.sh")], {
    cwd: home,
    env: { ...process.env, HOME: home, PATH, LOCODECK_INSTALL_DIR: binDir },
    encoding: "utf8",
  });
  assert.equal(install.status, 0, install.stderr + install.stdout);
  assert.ok(existsSync(join(binDir, "locodeck")) && existsSync(join(binDir, "locodeck.mjs")));
  assert.match(install.stdout, /Installed locodeck \d+\.\d+\.\d+ to /);

  // a download that is not the CLI fails the installer instead of reporting success: here the
  // "CLI" is the install script itself, which node cannot run
  const notCli = `${BASE}/install.sh?path=`;
  const badInstall = spawnSync("sh", ["-c", `sed 's#^ORIGIN=.*#ORIGIN="${notCli}"#' "$0" | sh`, join(home, "install.sh")], {
    cwd: home,
    env: { ...process.env, HOME: home, PATH, LOCODECK_INSTALL_DIR: join(home, "bin-bad") },
    encoding: "utf8",
  });
  assert.notEqual(badInstall.status, 0);
  assert.match(badInstall.stderr, /does not start/);
  assert.doesNotMatch(badInstall.stdout, /Installed locodeck/);

  // no --base-url, no LOCODECK_BASE_URL: the downloaded copy talks to the instance it came from
  const keyRes = await api("/v1/projects/cli-demo/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "installed", scopes: "read" },
  });
  const env = { ...process.env, HOME: home, LOCODECK_API_KEY: keyRes.body.key };
  delete env.LOCODECK_BASE_URL;
  const run = spawnSync(join(binDir, "locodeck"), ["keys", "--project", "cli-demo", "--json"], { cwd: home, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(JSON.parse(run.stdout).data.some((k) => k.key === "home.start"));
});

test("locodeck mcp bridges a local MCP client to the instance", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const keyRes = await api("/v1/projects/cli-demo/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "stdio agent", scopes: "read,write" },
  });
  const home = mkdtempSync(join(tmpdir(), "locodeck-mcp-"));
  const bridge = (apiKey) =>
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, "mcp"],
      env: { HOME: home, LOCODECK_BASE_URL: BASE, LOCODECK_API_KEY: apiKey },
      stderr: "pipe",
    });

  const client = new Client({ name: "stdio-test", version: "1.0.0" });
  await client.connect(bridge(keyRes.body.key));
  assert.equal(client.getServerVersion().name, "locodeck");
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes("set_translations"));
  assert.ok(!names.includes("create_project"), "project keys cannot create projects");
  const project = await client.callTool({ name: "get_project", arguments: {} });
  assert.ok(!project.isError, project.content[0].text);
  assert.equal(project.structuredContent.slug, "cli-demo");
  const written = await client.callTool({
    name: "set_translations",
    arguments: { language: "vi", items: [{ key: "home.start", text: "Bắt đầu nào" }] },
  });
  assert.ok(!written.isError, written.content[0].text);
  await client.close();

  const rejected = new Client({ name: "stdio-test", version: "1.0.0" });
  await assert.rejects(() => rejected.connect(bridge("ldk_prj_not_a_real_key")), /Unauthorized/);
  await rejected.close().catch(() => {});
});

// What `locodeck mcp` writes for these messages, once it has read them all.
const throughBridge = (messages, { base, key }) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, "mcp"], {
      env: { HOME: mkdtempSync(join(tmpdir(), "locodeck-bridge-")), LOCODECK_BASE_URL: base, LOCODECK_API_KEY: key },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`the bridge did not finish; output so far: ${out}`));
    }, 20_000);
    child.on("exit", () => {
      clearTimeout(timer);
      resolve(out.split("\n").filter(Boolean).map((line) => JSON.parse(line)));
    });
    child.stdin.end(messages.map((m) => JSON.stringify(m)).join("\n") + "\n");
  });

test("locodeck mcp answers every request, even when the server does not", async () => {
  // a stand-in for a wrong base URL or a failing network, one behavior per request
  let mode = "html";
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (mode === "html") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<!doctype html><title>dashboard</title>");
      } else if (mode === "partial") {
        const [first] = JSON.parse(body);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify([{ jsonrpc: "2.0", id: first.id, result: {} }]));
      } else {
        res.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
        res.write('{"jsonrpc":"2.0",');
        setTimeout(() => res.destroy(), 20);
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const bridge = (messages) => throughBridge(messages, { base: `http://127.0.0.1:${server.address().port}`, key: "ldk_prj_stand_in" });
  try {
    mode = "html";
    const [html] = await bridge([{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    assert.equal(html.id, 1);
    assert.match(html.error.message, /did not answer with JSON-RPC/);

    mode = "partial";
    const partial = await bridge([
      [
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { jsonrpc: "2.0", id: 2, method: "ping" },
      ],
    ]);
    assert.deepEqual(partial.map((r) => r.id).sort(), [1, 2]);
    assert.deepEqual(partial.find((r) => r.id === 1).result, {});
    assert.match(partial.find((r) => r.id === 2).error.message, /no reply/);

    mode = "broken";
    const [broken] = await bridge([{ jsonrpc: "2.0", id: "b", method: "ping" }]);
    assert.equal(broken.id, "b");
    assert.equal(broken.error.code, -32603);
  } finally {
    server.close();
  }
});

// ---------- the dashboard's "Set up with an AI agent" prompt ----------

// Runs the CLI as an agent would in a fresh shell: no LOCODECK_API_KEY, only what is saved in HOME.
function agentShell(home, cwd) {
  const env = { ...process.env, HOME: home, LOCODECK_BASE_URL: BASE };
  delete env.LOCODECK_API_KEY;
  delete env.LOCODECK_PROJECT;
  return (line) => {
    const [bin, ...args] = line.trim().split(/\s+/);
    assert.equal(bin, "locodeck", `not a locodeck command: ${line}`);
    const res = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: "utf8" });
    return { status: res.status, stdout: res.stdout, stderr: res.stderr };
  };
}

const promptLine = (prompt, re) => {
  const m = prompt.match(re);
  assert.ok(m, `the prompt has no line matching ${re}`);
  return m[1].trim();
};

// Step 2 of the prompt: the first login command prints a link and a code, the project's owner
// approves the code as the dashboard's #/device page does, and the --wait command collects the key.
// Returns the saved key, after checking that no output shows it.
async function promptSignIn(prompt, run, cfgFile, slug) {
  const ask = await run(promptLine(prompt, /^\s*(locodeck login --project \S+ --base-url \S+)$/m));
  assert.equal(ask.status, 0, ask.stderr);
  const link = ask.stdout.match(/^ {2}(\S+\/device\?code=([A-Z]{4}-[A-Z]{4}))$/m);
  assert.ok(link, `no approval link in: ${ask.stdout}`);
  assert.equal(link[1], `${BASE}/device?code=${link[2]}`);
  assert.ok(ask.stdout.includes(`shows the code ${link[2]}`), ask.stdout);
  const approved = await api(`/v1/auth/device/${link[2]}/approve`, { method: "POST", token: state.token });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const collect = await run(promptLine(prompt, /^\s*(locodeck login --project \S+ --base-url \S+ --wait)$/m));
  assert.equal(collect.status, 0, collect.stderr);
  assert.match(collect.stdout, new RegExp(`^approved: saved a key for project '${slug}'`, "m"));
  assert.equal(statSync(cfgFile).mode & 0o777, 0o600);
  const cfg = JSON.parse(readFileSync(cfgFile, "utf8"));
  const key = cfg.api_keys[BASE][slug];
  assert.match(key, /^ldk_prj_[0-9a-f]{48}$/);
  assert.equal(cfg.pending_logins, undefined);
  for (const out of [ask.stdout, ask.stderr, collect.stdout, collect.stderr]) assert.ok(!out.includes(key), "the key is never printed");
  return key;
}

test("the agent setup prompt's commands link an empty project and push the repository's files", async () => {
  const created = await api("/v1/projects", {
    method: "POST",
    token: state.token,
    body: { name: "Agent Repo", slug: "agent-repo", base_language: "en" },
  });
  assert.equal(created.status, 201);
  const project = (await api("/v1/projects/agent-repo", { token: state.token })).body;
  const { agentSetupPrompt } = await import("../public/js/snippets.js");
  const prompt = agentSetupPrompt({ origin: BASE, project });
  assert.ok(prompt.includes(`${BASE}/install.sh`) && prompt.includes(`${BASE}/install.ps1`));
  assert.ok(!prompt.includes("ldk_") && !prompt.includes("--api-key"), "the prompt holds no key");

  // a repository with flat <lang>.json files and an i18next-style namespace file
  const home = mkdtempSync(join(tmpdir(), "locodeck-agent-home-"));
  const repo = mkdtempSync(join(tmpdir(), "locodeck-agent-repo-"));
  mkdirSync(join(repo, "locales"));
  writeFileSync(join(repo, "locales/en.json"), JSON.stringify({ home: { title: "Find your bus", go: "Go" } }));
  writeFileSync(join(repo, "locales/vi.json"), JSON.stringify({ home: { title: "Tìm xe buýt", go: "Đi" } }));
  writeFileSync(join(repo, "locales/ja.json"), JSON.stringify({ home: { title: "バスを探す" } }));
  mkdirSync(join(repo, "public/locales/en"), { recursive: true });
  writeFileSync(join(repo, "public/locales/en/common.json"), JSON.stringify({ ok: "OK", cancel: "Cancel" }));
  const run = agentShell(home, repo);

  // step 2: ask for access, approve it as the owner, collect the key, exactly as the prompt says
  const cfgFile = join(home, ".locodeck/config.json");
  const key = await promptSignIn(prompt, run, cfgFile, "agent-repo");
  assert.equal(JSON.parse(readFileSync(cfgFile, "utf8")).token, undefined);
  // the key is listed in the project's settings, named after the machine, without machine translation
  const listed = (await api("/v1/projects/agent-repo/api-keys", { token: state.token })).body.data;
  assert.deepEqual(
    listed.map((k) => [k.name, k.scopes]),
    [[`locodeck CLI on ${hostname()}`, ["read", "write"]]],
  );

  // a wrong key is refused and nothing is saved
  const bad = run("locodeck login --api-key ldk_prj_wrong --project agent-repo");
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(readFileSync(cfgFile, "utf8")).api_keys[BASE]["agent-repo"], key);

  // the saved key serves only its own project
  const other = run("locodeck keys --project cli-demo --json");
  assert.equal(other.status, 1);
  assert.equal(JSON.parse(other.stdout).error.code, "unauthorized");

  // step 3: every client gets the same stdio command, which works with the saved key alone
  const mcpCommand = promptLine(prompt, /^\s*Claude Code: claude mcp add locodeck -- (.+)$/m);
  assert.equal(mcpCommand, `locodeck mcp --project agent-repo --base-url ${BASE}`);
  assert.equal(promptLine(prompt, /^\s*Codex: codex mcp add locodeck -- (.+)$/m), mcpCommand);
  const mcpArgs = ["mcp", "--project", "agent-repo", "--base-url", BASE];
  const cursor = JSON.parse(promptLine(prompt, /^\s*Cursor .*?: (\{.+\})$/m));
  assert.deepEqual(cursor.mcpServers.locodeck, { command: "locodeck", args: mcpArgs });
  const vscode = JSON.parse(promptLine(prompt, /^\s*VS Code .*?: (\{.+\})$/m));
  assert.deepEqual(vscode.servers.locodeck, { type: "stdio", command: "locodeck", args: mcpArgs });
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const client = new Client({ name: "agent-setup-test", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, ...mcpCommand.split(" ").slice(1)],
      env: { HOME: home, LOCODECK_BASE_URL: BASE },
      stderr: "pipe",
    }),
  );
  const viaMcp = await client.callTool({ name: "get_project", arguments: {} });
  assert.ok(!viaMcp.isError, viaMcp.content[0].text);
  assert.equal(viaMcp.structuredContent.slug, "agent-repo");
  await client.close();

  // step 5: link the repository
  const init = run(promptLine(prompt, /^\s*(locodeck init .+)$/m).replace("<folder>", "locales").replace("<format>", "json"));
  assert.equal(init.status, 0, init.stderr);
  const whoami = run("locodeck whoami --json");
  assert.equal(whoami.status, 0, whoami.stderr);
  assert.equal(JSON.parse(whoami.stdout).api_key.project.slug, "agent-repo");

  // pushing before the languages exist stops before anything is written, and names the fix
  const early = run("locodeck push");
  assert.equal(early.status, 1);
  assert.match(early.stderr, /locodeck languages add (vi ja|ja vi)/);
  assert.equal((await api("/v1/projects/agent-repo", { token: state.token })).body.key_count, 0);

  // step 6: add the languages; running it again changes nothing
  const addLine = promptLine(prompt, /^\s*(locodeck languages add <tag> <tag> \.\.\.)$/m).replace("<tag> <tag> ...", "vi ja");
  const add = run(`${addLine} --json`);
  assert.equal(add.status, 0, add.stderr);
  assert.deepEqual(JSON.parse(add.stdout).results.map((r) => [r.tag, r.created]), [["vi", true], ["ja", true]]);
  const again = run(`${addLine} --json`);
  assert.deepEqual(JSON.parse(again.stdout).results.map((r) => r.created), [false, false]);

  // step 7: push the linked folder (base language first), then the namespace file
  const push = run("locodeck push --json");
  assert.equal(push.status, 0, push.stderr);
  const pushed = JSON.parse(push.stdout).results;
  assert.equal(pushed[0].language, "en");
  assert.deepEqual(pushed.map((r) => r.language).sort(), ["en", "ja", "vi"]);
  const fileLine = promptLine(prompt, /: (locodeck push --file <path> --lang <tag> --format <format>), with/m)
    .replace("<path>", "public/locales/en/common.json")
    .replace("<tag>", "en")
    .replace("<format>", "json");
  const ns = run(`${fileLine} --namespace common --json`);
  assert.equal(ns.status, 0, ns.stderr);
  assert.equal(JSON.parse(ns.stdout).results[0].created_keys, 2);

  // step 8
  const stats = run("locodeck stats --json");
  assert.equal(stats.status, 0, stats.stderr);
  const byTag = Object.fromEntries(JSON.parse(stats.stdout).languages.map((l) => [l.tag, l]));
  assert.equal(byTag.en.translated, 4);
  assert.equal(byTag.vi.translated, 2);
  assert.equal(byTag.ja.translated, 1);

  // the prompt's way to change the source language, with the switch written before the tag
  const baseLine = promptLine(prompt, /make it the base language: (locodeck languages add <tag> --base)$/m);
  const rebase = run(baseLine.replace("<tag> --base", "--base vi"));
  assert.equal(rebase.status, 0, rebase.stderr);
  const langs = JSON.parse(run("locodeck languages --json").stdout).data;
  assert.equal(langs.find((l) => l.is_base).tag, "vi");

  // signing in later keeps the project key; logging out forgets both (and revokes only the
  // session this login made, not the token the other tests use)
  const signIn = run("locodeck login --email cli@example.com --password password123");
  assert.equal(signIn.status, 0, signIn.stderr);
  const both = JSON.parse(readFileSync(cfgFile, "utf8"));
  assert.ok(both.token && both.token !== state.token);
  assert.equal(both.api_keys[BASE]["agent-repo"], key);
  const logout = run("locodeck logout --json");
  assert.equal(logout.status, 0, logout.stderr);
  assert.equal(JSON.parse(logout.stdout).removed_project_keys, 1);
  assert.deepEqual(JSON.parse(readFileSync(cfgFile, "utf8")), {});
});

test("the agent setup prompt keeps the agent on its instance when another one has a project with the same slug", async () => {
  const created = await api("/v1/projects", {
    method: "POST",
    token: state.token,
    body: { name: "Twin Repo", slug: "twin-repo", base_language: "en" },
  });
  assert.equal(created.status, 201);
  const project = (await api("/v1/projects/twin-repo", { token: state.token })).body;
  const { agentSetupPrompt } = await import("../public/js/snippets.js");
  const prompt = agentSetupPrompt({ origin: BASE, project });

  // This machine is signed in to another instance and keeps a key for that instance's own
  // twin-repo. The other instance records every request that reaches it.
  const seen = [];
  const other = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "internal", message: "not this instance" } }));
  });
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  const otherUrl = `http://127.0.0.1:${other.address().port}`;
  const home = mkdtempSync(join(tmpdir(), "locodeck-twin-home-"));
  const repo = mkdtempSync(join(tmpdir(), "locodeck-twin-repo-"));
  mkdirSync(join(home, ".locodeck"));
  // written as another tool might, readable by others: the CLI narrows it before saving a key in it
  writeFileSync(
    join(home, ".locodeck/config.json"),
    JSON.stringify({ base_url: otherUrl, token: "ldk_pat_other_instance", api_keys: { [otherUrl]: { "twin-repo": "ldk_prj_other_instance" } } }),
  );
  // the CLI as the prompt installs it: the copy this instance serves, which defaults to it
  const served = join(home, "locodeck.mjs");
  writeFileSync(served, await (await fetch(`${BASE}/cli/locodeck.mjs`)).text());
  const env = { ...process.env, HOME: home };
  delete env.LOCODECK_BASE_URL;
  delete env.LOCODECK_API_KEY;
  delete env.LOCODECK_PROJECT;
  const run = (line) => {
    const [bin, ...args] = line.trim().split(/\s+/);
    assert.equal(bin, "locodeck", `not a locodeck command: ${line}`);
    return runNode(served, args, { cwd: repo, env });
  };

  try {
    // step 2 asks this instance, and saves its key next to the other one
    await promptSignIn(prompt, run, join(home, ".locodeck/config.json"), "twin-repo");
    const cfg = JSON.parse(readFileSync(join(home, ".locodeck/config.json"), "utf8"));
    assert.deepEqual(Object.keys(cfg.api_keys).sort(), [BASE, otherUrl].sort());
    assert.equal(cfg.api_keys[otherUrl]["twin-repo"], "ldk_prj_other_instance");

    // a command that names neither the instance nor a linked repository asks which one: neither
    // the login nor the instance the CLI comes from decides
    const asked = await run("locodeck whoami --project twin-repo --json");
    assert.equal(asked.status, 2, asked.stderr);
    const error = JSON.parse(asked.stdout).error;
    assert.equal(error.code, "base_url_required");
    assert.ok(error.message.includes(BASE) && error.message.includes(otherUrl), error.message);

    // step 3: the MCP server the prompt configures talks to this instance
    const mcpCommand = promptLine(prompt, /^\s*Claude Code: claude mcp add locodeck -- (.+)$/m);
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
    const client = new Client({ name: "twin-setup-test", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [served, ...mcpCommand.split(" ").slice(1)], env, stderr: "pipe" }),
    );
    const viaMcp = await client.callTool({ name: "get_project", arguments: {} });
    assert.ok(!viaMcp.isError, viaMcp.content[0].text);
    assert.equal(viaMcp.structuredContent.name, "Twin Repo");
    await client.close();

    // step 5 links this instance, and the next steps follow the link
    const init = await run(promptLine(prompt, /^\s*(locodeck init .+)$/m).replace("<folder>", "locales").replace("<format>", "json"));
    assert.equal(init.status, 0, init.stderr);
    assert.equal(JSON.parse(readFileSync(join(repo, ".locodeck.json"), "utf8")).base_url, BASE);
    mkdirSync(join(repo, "locales"));
    writeFileSync(join(repo, "locales/en.json"), JSON.stringify({ hello: "Hello" }));
    const push = await run("locodeck push --json");
    assert.equal(push.status, 0, push.stderr);
    assert.equal(JSON.parse(push.stdout).results[0].created_keys, 1);
    assert.equal((await api("/v1/projects/twin-repo", { token: state.token })).body.key_count, 1);

    assert.deepEqual(seen, [], "nothing reached the other instance");
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
});

test("a login at another instance than the folder's names that instance in the next command", async () => {
  const slug = "moved-repo";
  const created = await api("/v1/projects", { method: "POST", token: state.token, body: { name: "Moved Repo", slug, base_language: "en" } });
  assert.equal(created.status, 201);
  const home = mkdtempSync(join(tmpdir(), "locodeck-moved-home-"));
  const repo = mkdtempSync(join(tmpdir(), "locodeck-moved-repo-"));
  const linkTo = (base_url) => writeFileSync(join(repo, ".locodeck.json"), JSON.stringify({ project: slug, base_url }));
  const served = join(home, "locodeck.mjs");
  writeFileSync(served, await (await fetch(`${BASE}/cli/locodeck.mjs`)).text());
  const env = { PATH: process.env.PATH, HOME: home };
  const run = (...args) => runNode(served, args, { cwd: repo, env });

  // linked while the instance had another address, where nothing answers here
  linkTo("http://127.0.0.1:9");
  const asked = await run("login", "--project", slug, "--base-url", BASE, "--json");
  assert.equal(asked.status, 0, asked.stderr);
  const { next, user_code } = JSON.parse(asked.stdout);
  assert.equal(next, `locodeck login --project ${slug} --base-url ${BASE} --wait`);
  assert.equal((await api(`/v1/auth/device/${user_code}/approve`, { method: "POST", token: state.token })).status, 200);
  const done = await run(...next.split(" ").slice(1), "--json");
  assert.equal(done.status, 0, done.stderr);
  assert.equal(JSON.parse(done.stdout).base_url, BASE);

  // once the folder is linked to the instance the CLI comes from, nothing needs to name it
  assert.equal((await run("logout")).status, 0);
  linkTo(BASE);
  const again = await run("login", "--project", slug, "--json");
  assert.equal(again.status, 0, again.stderr);
  assert.equal(JSON.parse(again.stdout).next, `locodeck login --project ${slug} --wait`);
});

test("login --project gets a key that the owner approves in the browser, and never prints it", async () => {
  const created = await api("/v1/projects", {
    method: "POST",
    token: state.token,
    body: { name: "Approved Repo", slug: "approved-repo", base_language: "en" },
  });
  assert.equal(created.status, 201);
  const CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/;
  const home = mkdtempSync(join(tmpdir(), "locodeck-device-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "locodeck-device-cwd-"));
  const env = { ...process.env, HOME: home, LOCODECK_BASE_URL: BASE };
  delete env.LOCODECK_API_KEY;
  delete env.LOCODECK_PROJECT;
  const run = (...args) => runNode(CLI, args, { cwd, env });
  const cfgFile = join(home, ".locodeck/config.json");
  const config = () => JSON.parse(readFileSync(cfgFile, "utf8"));
  const outputs = [];
  const keep = (res) => (outputs.push(res.stdout, res.stderr), res);

  // the first run prints a link and a code, and keeps the request for the next run
  const first = keep(await run("login", "--project", "approved-repo", "--json"));
  assert.equal(first.status, 0, first.stderr);
  const started = JSON.parse(first.stdout);
  assert.equal(started.status, "pending");
  assert.match(started.user_code, CODE);
  assert.equal(started.verification_uri_complete, `${BASE}/device?code=${started.user_code}`);
  assert.equal(started.next, `locodeck login --project approved-repo --base-url ${BASE} --wait`);
  const pending = config().pending_logins[BASE]["approved-repo"];
  assert.match(pending.device_code, /^ldk_dev_[0-9a-f]{48}$/);
  assert.ok(!first.stdout.includes(pending.device_code), "the device code stays in the config file");
  assert.equal(statSync(cfgFile).mode & 0o777, 0o600);

  // running it again shows the same request
  const second = keep(await run("login", "--project", "approved-repo"));
  assert.equal(second.status, 0, second.stderr);
  assert.ok(second.stdout.includes(`  ${BASE}/device?code=${started.user_code}\n`), second.stdout);
  assert.ok(second.stdout.includes(`Once it is approved, run: locodeck login --project approved-repo --base-url ${BASE} --wait`));
  assert.equal(config().pending_logins[BASE]["approved-repo"].device_code, pending.device_code);

  // --wait waits for the decision: the owner approves while it runs
  const waiting = run("login", "--project", "approved-repo", "--wait", "--json");
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const approved = await api(`/v1/auth/device/${started.user_code}/approve`, { method: "POST", token: state.token });
  assert.equal(approved.status, 200);
  const done = keep(await waiting);
  assert.equal(done.status, 0, done.stderr);
  const result = JSON.parse(done.stdout);
  assert.equal(result.status, "approved");
  assert.deepEqual(result.project, { slug: "approved-repo", name: "Approved Repo" });
  assert.deepEqual(result.scopes, ["read", "write"]);
  assert.ok(done.stderr.includes(started.user_code), "with --json the steps go to stderr");
  const key = config().api_keys[BASE]["approved-repo"];
  assert.match(key, /^ldk_prj_[0-9a-f]{48}$/);
  assert.equal(config().pending_logins, undefined);
  assert.equal(statSync(cfgFile).mode & 0o777, 0o600);
  const whoami = await run("whoami", "--project", "approved-repo", "--json");
  assert.equal(JSON.parse(whoami.stdout).api_key.project.slug, "approved-repo");

  // with a working key saved, running the login again asks nobody
  const already = keep(await run("login", "--project", "approved-repo"));
  assert.equal(already.status, 0, already.stderr);
  assert.match(already.stdout, /already has a working key for project 'approved-repo'/);
  assert.equal(config().pending_logins, undefined);

  // once the owner revokes it, the login asks again; a denial ends the wait and drops the request
  const keys = (await api("/v1/projects/approved-repo/api-keys", { token: state.token })).body.data;
  for (const k of keys) await api(`/v1/projects/approved-repo/api-keys/${k.id}`, { method: "DELETE", token: state.token });
  const asked = JSON.parse(keep(await run("login", "--project", "approved-repo", "--json")).stdout);
  assert.equal(asked.status, "pending");
  assert.notEqual(asked.user_code, started.user_code);
  assert.equal((await api(`/v1/auth/device/${asked.user_code}/deny`, { method: "POST", token: state.token })).status, 200);
  const denied = keep(await run("login", "--project", "approved-repo", "--wait", "--json"));
  assert.equal(denied.status, 1);
  assert.deepEqual(JSON.parse(denied.stdout).error, {
    code: "access_denied",
    message:
      "The project's owner or one of its members denied this sign-in request; " +
      `run \`locodeck login --project approved-repo --base-url ${BASE}\` to ask again`,
  });
  assert.equal(config().pending_logins, undefined);

  // a request that is over (here: collected elsewhere) is replaced by a new one
  const third = JSON.parse(keep(await run("login", "--project", "approved-repo", "--json")).stdout);
  assert.equal((await api(`/v1/auth/device/${third.user_code}/approve`, { method: "POST", token: state.token })).status, 200);
  const elsewhere = await api("/v1/auth/device/token", {
    method: "POST",
    body: { device_code: config().pending_logins[BASE]["approved-repo"].device_code },
  });
  assert.equal(elsewhere.status, 200);
  const fourth = JSON.parse(keep(await run("login", "--project", "approved-repo", "--json")).stdout);
  assert.equal(fourth.status, "pending");
  assert.notEqual(fourth.user_code, third.user_code);

  // without a project there is nothing to ask for
  const usage = await runNode(CLI, ["login", "--wait"], { cwd, env: { ...env, HOME: mkdtempSync(join(tmpdir(), "locodeck-device-empty-")) } });
  assert.equal(usage.status, 2);

  for (const text of outputs) assert.ok(!text.includes(key), "the key is never printed");
});

// a fresh HOME, so each test starts with no saved login, keys or requests
function deviceSandbox(name) {
  const home = mkdtempSync(join(tmpdir(), `locodeck-${name}-home-`));
  const cwd = mkdtempSync(join(tmpdir(), `locodeck-${name}-cwd-`));
  const env = { ...process.env, HOME: home, LOCODECK_BASE_URL: BASE };
  delete env.LOCODECK_API_KEY;
  delete env.LOCODECK_PROJECT;
  const cfgFile = join(home, ".locodeck/config.json");
  return {
    run: (...args) => runNode(CLI, args, { cwd, env }),
    cfgFile,
    config: () => JSON.parse(readFileSync(cfgFile, "utf8")),
  };
}

test("login --project asks for a new key when the saved one cannot write, and the new key replaces it", async () => {
  const created = await api("/v1/projects", {
    method: "POST",
    token: state.token,
    body: { name: "Pull Only", slug: "pull-only", base_language: "en" },
  });
  assert.equal(created.status, 201);
  const reader = await api("/v1/projects/pull-only/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "pull", scopes: "read" },
  });
  assert.equal(reader.status, 201);
  const { run, config } = deviceSandbox("read-only");
  const outputs = [];
  const keep = (res) => (outputs.push(res.stdout, res.stderr), res);

  // a key saved to pull translations works, but a setup that pushes needs one that may also write
  assert.equal((await run("login", "--api-key", reader.body.key, "--project", "pull-only")).status, 0);
  const asked = keep(await run("login", "--project", "pull-only"));
  assert.equal(asked.status, 0, asked.stderr);
  assert.ok(
    asked.stdout.includes(`the key saved for project 'pull-only' on ${BASE} may only read: asking for one that may read and write, to replace it\n`),
    asked.stdout,
  );
  const code = asked.stdout.match(/\/device\?code=([A-Z]{4}-[A-Z]{4})/)?.[1];
  assert.ok(code, asked.stdout);
  assert.equal((await api(`/v1/auth/device/${code}/approve`, { method: "POST", token: state.token })).status, 200);
  const done = keep(await run("login", "--project", "pull-only", "--wait", "--json"));
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(JSON.parse(done.stdout).scopes, ["read", "write"]);

  const replaced = config().api_keys[BASE]["pull-only"];
  assert.notEqual(replaced, reader.body.key);
  assert.deepEqual((await api("/v1/projects/pull-only", { token: replaced })).body.access, { scopes: ["read", "write"], permission: "manage", languages: null });
  // the setup's next steps work with it, and a login run again keeps it
  const added = keep(await run("languages", "add", "fr", "--project", "pull-only"));
  assert.equal(added.status, 0, added.stderr);
  const again = keep(await run("login", "--project", "pull-only"));
  assert.match(again.stdout, /already has a working key for project 'pull-only'/);
  for (const text of outputs) assert.ok(!text.includes(replaced), "the key is never printed");
});

test("login --project collects an approved request after the deadline saved with it has passed", async () => {
  const created = await api("/v1/projects", {
    method: "POST",
    token: state.token,
    body: { name: "Late Approval", slug: "late-approval", base_language: "en" },
  });
  assert.equal(created.status, 201);
  const { run, cfgFile, config } = deviceSandbox("late");
  const first = await run("login", "--project", "late-approval", "--json");
  assert.equal(first.status, 0, first.stderr);
  const started = JSON.parse(first.stdout);
  assert.equal((await api(`/v1/auth/device/${started.user_code}/approve`, { method: "POST", token: state.token })).status, 200);

  // The server keeps an approved request for at least 5 minutes after the approval, past the
  // deadline the CLI saved when the request started; that deadline has passed here (an approval
  // in the last minutes, or a clock that runs ahead).
  const cfg = config();
  cfg.pending_logins[BASE]["late-approval"].expires_at = new Date(Date.now() - 60_000).toISOString();
  writeFileSync(cfgFile, JSON.stringify(cfg, null, 2));

  const rerun = await run("login", "--project", "late-approval", "--json");
  assert.equal(rerun.status, 0, rerun.stderr);
  const result = JSON.parse(rerun.stdout);
  assert.equal(result.status, "approved", "the approved request is collected instead of a new one started");
  assert.deepEqual(result.project, { slug: "late-approval", name: "Late Approval" });
  assert.match(config().api_keys[BASE]["late-approval"], /^ldk_prj_[0-9a-f]{48}$/);
  assert.equal(config().pending_logins, undefined);
});

test("login --email without a password sends a code, and login --code signs in with it", { skip: !LOG && "needs the server's log (run through npm test)" }, async () => {
  const email = "cli-code@example.com";
  const made = await api("/v1/auth/signup", { method: "POST", body: { email, password: "password123", name: "Code" } });
  assert.equal(made.status, 201);
  const { run, config, cfgFile } = deviceSandbox("code");

  const early = await run("login", "--code", "123456");
  assert.equal(early.status, 2);
  assert.ok(early.stderr.includes(`no code was asked for on ${BASE}: run \`locodeck login --email <email>\` first`), early.stderr);

  const asked = await run("login", "--email", email, "--json");
  assert.equal(asked.status, 0, asked.stderr);
  const started = JSON.parse(asked.stdout);
  assert.deepEqual([started.status, started.email, started.base_url, started.next], ["pending", email, BASE, "locodeck login --code <6 digits>"]);
  // what the code works with stays in the file
  const secret = config().pending_code.request;
  assert.ok(secret && !asked.stdout.includes(secret));
  assert.equal(statSync(cfgFile).mode & 0o777, 0o600);

  const code = (await waitForEmails(email, 1))[0].subject.slice(0, 6);
  const wrong = await run("login", "--code", String((Number(code) + 1) % 1e6).padStart(6, "0"));
  assert.equal(wrong.status, 1);
  assert.ok(wrong.stderr.includes("That is not the code. 4 tries left"), wrong.stderr);

  // nobody has shown yet that the address is theirs, so the first code asks
  const question = await run("login", "--code", code);
  assert.equal(question.status, 1);
  assert.ok(question.stderr.includes("also opens with a password. Run the command again with --other-access keep if that was you"), question.stderr);
  assert.equal(config().token, undefined);
  assert.equal((await run("login", "--code", code, "--other-access", "maybe")).status, 2);

  const done = await run("login", "--code", code, "--other-access", "keep");
  assert.equal(done.status, 0, done.stderr);
  assert.equal(done.stdout, `logged in as ${email}\n`);
  assert.equal(config().pending_code, undefined);
  assert.equal(JSON.parse((await run("whoami", "--json")).stdout).user.email, email);
  assert.equal((await run("login", "--code", code)).status, 2);
});

test("login --project says so when the member who approved the request has lost access, instead of calling it denied", async () => {
  const created = await api("/v1/projects", {
    method: "POST",
    token: state.token,
    body: { name: "Gone Approver", slug: "gone-approver", base_language: "en" },
  });
  assert.equal(created.status, 201);
  const signup = await api("/v1/auth/signup", {
    method: "POST",
    body: { email: "cli-member@example.com", password: "password123", name: "CLI Member" },
  });
  assert.equal(signup.status, 201);
  const member = { id: signup.body.user.id, token: signup.body.token };
  const sent = await api("/v1/team/invites", {
    method: "POST",
    token: state.token,
    body: { email: "cli-member@example.com", projects: ["gone-approver"] },
  });
  assert.equal(sent.status, 201);
  const secret = new URLSearchParams(sent.body.url.split("?")[1]).get("t");
  const accepted = await api(`/v1/invites/${sent.body.id}/accept`, { method: "POST", token: member.token, body: { token: secret } });
  assert.equal(accepted.status, 200);

  const { run, config } = deviceSandbox("gone-approver");
  const first = await run("login", "--project", "gone-approver", "--json");
  assert.equal(first.status, 0, first.stderr);
  const started = JSON.parse(first.stdout);
  assert.equal((await api(`/v1/auth/device/${started.user_code}/approve`, { method: "POST", token: member.token })).status, 200);
  assert.equal((await api(`/v1/team/members/${member.id}`, { method: "DELETE", token: state.token })).status, 200);

  // the request this machine saved is collected, gives no key, and is dropped; the message names
  // the command that asks again on this instance in place of the server's generic one
  const rerun = await run("login", "--project", "gone-approver", "--json");
  assert.equal(rerun.status, 1, rerun.stderr);
  const { error } = JSON.parse(rerun.stdout);
  assert.equal(error.code, "access_denied");
  assert.match(error.message, /^The person who approved this sign-in request no longer has access to the project, so it gives no key\./);
  assert.ok(
    error.message.includes(`Start a new one with \`locodeck login --project gone-approver --base-url ${BASE}\` and ask`) &&
      !error.message.includes("<slug>"),
    error.message,
  );
  assert.equal(config().pending_logins, undefined);
  assert.equal(config().api_keys, undefined);
});

test("the CLI sends nothing to a plain HTTP instance that is not on this machine", async () => {
  const home = mkdtempSync(join(tmpdir(), "locodeck-plain-http-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "locodeck-plain-http-cwd-"));
  const env = { ...process.env, HOME: home };
  delete env.LOCODECK_BASE_URL;
  delete env.LOCODECK_API_KEY;
  delete env.LOCODECK_PROJECT;
  const run = (...args) => runNode(CLI, args, { cwd, env });
  const remote = "http://locodeck.example.invalid";
  const key = `ldk_prj_${"0".repeat(48)}`;

  // a password, a token, a key or a browser sign-in: refused before anything is sent (exit 2, not a
  // network error), and nothing is saved
  for (const args of [
    ["login", "--email", "cli@example.com", "--password", "password123"],
    ["login", "--token", `ldk_pat_${"0".repeat(48)}`],
    ["login", "--api-key", key, "--project", "plain-http"],
    ["login", "--project", "plain-http"],
    ["whoami", "--api-key", key, "--project", "plain-http"],
  ]) {
    const res = await run(...args, "--base-url", `${remote}/`, "--json");
    assert.equal(res.status, 2, `${args.join(" ")}: ${res.stdout}${res.stderr}`);
    const { error } = JSON.parse(res.stdout);
    assert.equal(error.code, "insecure_base_url");
    assert.equal(
      error.message,
      `${remote} is plain HTTP, which would send passwords, tokens and keys unencrypted: use its https:// address ` +
        "(plain HTTP works only on this machine: localhost, 127.0.0.1 or [::1])",
    );
  }
  assert.ok(!existsSync(join(home, ".locodeck/config.json")), "nothing is saved");

  // the same for the environment, and for the MCP bridge, which an agent starts without a terminal
  const fromEnv = await runNode(CLI, ["whoami", "--api-key", key, "--project", "plain-http"], {
    cwd,
    env: { ...env, LOCODECK_BASE_URL: remote },
  });
  assert.equal(fromEnv.status, 2);
  assert.match(fromEnv.stderr, /^error: http:\/\/locodeck\.example\.invalid is plain HTTP/);
  const bridge = await run("mcp", "--api-key", key, "--base-url", remote);
  assert.equal(bridge.status, 2);
  assert.match(bridge.stderr, /^error: http:\/\/locodeck\.example\.invalid is plain HTTP/);

  // plain HTTP on this machine is fine, by name as well as by address
  const local = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ slug: "plain-http", name: "Plain HTTP", access: { scopes: ["read", "write"] } }));
  });
  await new Promise((resolve) => local.listen(0, "localhost", resolve));
  try {
    const port = local.address().port;
    const saved = await run("login", "--api-key", key, "--project", "plain-http", "--base-url", `http://localhost:${port}`, "--json");
    assert.equal(saved.status, 0, saved.stdout + saved.stderr);
    assert.equal(JSON.parse(saved.stdout).base_url, `http://localhost:${port}`);
  } finally {
    local.close();
  }
});

test("login --project keeps a saved key that may translate unless --replace says to replace it", async () => {
  const created = await api("/v1/projects", {
    method: "POST",
    token: state.token,
    body: { name: "Translate Only", slug: "mt-reader", base_language: "en" },
  });
  assert.equal(created.status, 201);
  const translator = await api("/v1/projects/mt-reader/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "mt", scopes: "read,translate" },
  });
  assert.equal(translator.status, 201);
  const { run, config } = deviceSandbox("translate");
  const outputs = [];
  const keep = (res) => (outputs.push(res.stdout, res.stderr), res);
  assert.equal((await run("login", "--api-key", translator.body.key, "--project", "mt-reader")).status, 0);

  // An approved key may read and write but not translate, so replacing this key would take
  // something away: the CLI says so and starts no request, unless --replace says to go ahead.
  const stopped = keep(await run("login", "--project", "mt-reader", "--json"));
  assert.equal(stopped.status, 2, stopped.stdout + stopped.stderr);
  assert.deepEqual(JSON.parse(stopped.stdout).error, {
    code: "replace_required",
    message:
      `the key saved for project 'mt-reader' on ${BASE} may read and translate but not write, and a key approved in the ` +
      `browser may not translate: run \`locodeck login --project mt-reader --base-url ${BASE} --replace\` to replace it anyway, ` +
      "or create a key that may read, write and translate in the dashboard and save it with " +
      `\`locodeck login --api-key <key> --project mt-reader --base-url ${BASE}\``,
  });
  assert.equal(config().api_keys[BASE]["mt-reader"], translator.body.key);
  assert.equal(config().pending_logins, undefined, "no request was started");

  const asked = keep(await run("login", "--project", "mt-reader", "--replace"));
  assert.equal(asked.status, 0, asked.stderr);
  assert.ok(
    asked.stdout.includes(
      `the key saved for project 'mt-reader' on ${BASE} may only read and translate: asking for one that may read and write, ` +
        "to replace it; the new key may not translate\n",
    ),
    asked.stdout,
  );
  // the command to run next carries the choice
  assert.ok(
    asked.stdout.includes(`Once it is approved, run: locodeck login --project mt-reader --base-url ${BASE} --replace --wait\n`),
    asked.stdout,
  );
  const code = asked.stdout.match(/\/device\?code=([A-Z]{4}-[A-Z]{4})/)?.[1];
  assert.ok(code, asked.stdout);
  assert.equal((await api(`/v1/auth/device/${code}/approve`, { method: "POST", token: state.token })).status, 200);

  // the approved request waits for a run that says --replace
  const without = keep(await run("login", "--project", "mt-reader", "--wait", "--json"));
  assert.equal(without.status, 2, without.stdout + without.stderr);
  assert.equal(JSON.parse(without.stdout).error.code, "replace_required");
  assert.equal(config().api_keys[BASE]["mt-reader"], translator.body.key);
  assert.ok(config().pending_logins?.[BASE]?.["mt-reader"], "the approved request is kept");

  const done = keep(await run("login", "--project", "mt-reader", "--replace", "--wait", "--json"));
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(JSON.parse(done.stdout).scopes, ["read", "write"]);
  const replaced = config().api_keys[BASE]["mt-reader"];
  assert.notEqual(replaced, translator.body.key);
  assert.deepEqual((await api("/v1/projects/mt-reader", { token: replaced })).body.access, { scopes: ["read", "write"], permission: "manage", languages: null });
  for (const text of outputs) {
    assert.ok(!text.includes(replaced) && !text.includes(translator.body.key), "no key is printed");
  }
});

test("the CLI follows no redirect, so a request and what it carries go nowhere else", async () => {
  // where the redirects point: anything that arrives here was sent there
  const hits = [];
  const target = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    req.resume();
    res.writeHead(500).end();
  });
  await new Promise((resolve) => target.listen(0, "127.0.0.1", resolve));
  const targetBase = `http://127.0.0.1:${target.address().port}`;
  let location = (path) => `${targetBase}${path}`;
  const redirector = createServer((req, res) => {
    req.resume();
    res.writeHead(307, { location: location(req.url) }).end();
  });
  await new Promise((resolve) => redirector.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${redirector.address().port}`;
  const home = mkdtempSync(join(tmpdir(), "locodeck-redirect-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "locodeck-redirect-cwd-"));
  const env = { ...process.env, HOME: home, LOCODECK_BASE_URL: base };
  delete env.LOCODECK_API_KEY;
  delete env.LOCODECK_PROJECT;
  const run = (...args) => runNode(CLI, args, { cwd, env });
  const key = `ldk_prj_${"0".repeat(48)}`;
  try {
    // a password, a key and a browser sign-in: the redirect ends the command with exit code 2
    for (const [args, path] of [
      [["login", "--email", "cli@example.com", "--password", "password123"], "/v1/auth/login"],
      [["whoami", "--api-key", key, "--project", "redirected"], "/v1/projects/redirected"],
      [["login", "--project", "redirected"], "/v1/auth/device"],
    ]) {
      const res = await run(...args, "--json");
      assert.equal(res.status, 2, `${args.join(" ")}: ${res.stdout}${res.stderr}`);
      assert.deepEqual(JSON.parse(res.stdout).error, {
        code: "redirected",
        message: `${base} answered with a redirect to ${targetBase}${path}, which the CLI does not follow; if the instance moved, use --base-url ${targetBase}`,
      });
    }
    assert.ok(!existsSync(join(home, ".locodeck/config.json")), "nothing is saved");

    // a redirect to plain HTTP on another machine, as a misconfigured instance could send: named
    // without its query string, and not offered as the instance's new address
    location = (path) => `http://locodeck.example.invalid${path}?session=abc`;
    const plain = await run("login", "--email", "cli@example.com", "--password", "password123", "--json");
    assert.equal(plain.status, 2);
    assert.equal(
      JSON.parse(plain.stdout).error.message,
      `${base} answered with a redirect to http://locodeck.example.invalid/v1/auth/login, which the CLI does not follow`,
    );
    location = (path) => `https://moved.example.invalid${path}`;
    const moved = await run("whoami", "--api-key", key, "--project", "redirected", "--json");
    assert.match(JSON.parse(moved.stdout).error.message, /; if the instance moved, use --base-url https:\/\/moved\.example\.invalid$/);

    // the MCP bridge answers the client with the reason
    location = (path) => `${targetBase}${path}`;
    const replies = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, "mcp"], {
        env: { HOME: home, LOCODECK_BASE_URL: base, LOCODECK_API_KEY: key },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("error", reject);
      child.on("exit", () => resolve(out.split("\n").filter(Boolean).map((line) => JSON.parse(line))));
      child.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) + "\n");
    });
    assert.equal(replies.length, 1);
    assert.equal(replies[0].id, 1);
    assert.equal(
      replies[0].error.message,
      `${base} answered with a redirect to ${targetBase}/mcp, which the CLI does not follow; if the instance moved, use --base-url ${targetBase}`,
    );

    // logout asks the instance to revoke a saved login, does not follow the redirect, and says so
    mkdirSync(join(home, ".locodeck"), { recursive: true });
    writeFileSync(join(home, ".locodeck/config.json"), JSON.stringify({ base_url: base, token: `ldk_pat_${"0".repeat(48)}` }));
    const logout = await run("logout", "--json");
    assert.equal(logout.status, 0, logout.stderr);
    const result = JSON.parse(logout.stdout);
    assert.equal(result.revoked, false);
    assert.ok(result.warning.startsWith(`${base} did not confirm that it revoked the login (HTTP 307)`), result.warning);

    assert.deepEqual(hits, [], "nothing reached where the redirects pointed");
  } finally {
    redirector.close();
    target.close();
  }
});

test("logout says when the instance did not confirm that it revoked the login", async () => {
  // confirmed: the instance revokes the token, which then stops working
  const pat = await api("/v1/auth/tokens", { method: "POST", token: state.token, body: { name: "logout check" } });
  assert.equal(pat.status, 201);
  const { run, cfgFile } = deviceSandbox("logout");
  assert.equal((await run("login", "--token", pat.body.token)).status, 0);
  const confirmed = await run("logout", "--json");
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.deepEqual(JSON.parse(confirmed.stdout), { ok: true, removed_project_keys: 0, revoked: true });
  assert.equal((await api("/v1/me", { token: pat.body.token })).status, 401);

  // a token the instance no longer knows: nothing is left to revoke
  writeFileSync(cfgFile, JSON.stringify({ base_url: BASE, token: pat.body.token }));
  const unknown = await run("logout", "--json");
  assert.deepEqual(JSON.parse(unknown.stdout), { ok: true, removed_project_keys: 0, revoked: true });

  // An error, or no answer: the login is gone from this machine all the same, and the user is told
  // where to revoke it.
  const failing = createServer((req, res) => {
    req.resume();
    res.writeHead(500, { "content-type": "application/json" }).end('{"error":{"code":"internal","message":"down"}}');
  });
  await new Promise((resolve) => failing.listen(0, "127.0.0.1", resolve));
  const failingBase = `http://127.0.0.1:${failing.address().port}`;
  try {
    writeFileSync(cfgFile, JSON.stringify({ base_url: failingBase, token: pat.body.token }));
    const text = await run("logout");
    assert.equal(text.status, 0, text.stderr);
    assert.equal(text.stdout, "logged out\n");
    assert.equal(
      text.stderr,
      `warning: ${failingBase} did not confirm that it revoked the login (HTTP 500), so it is only gone from this machine: ` +
        `revoke it in the dashboard, under Connect, Tokens (${failingBase}/#/developers/tokens)\n`,
    );
    assert.deepEqual(JSON.parse(readFileSync(cfgFile, "utf8")), {});
  } finally {
    await new Promise((resolve) => failing.close(resolve));
  }
  writeFileSync(cfgFile, JSON.stringify({ base_url: failingBase, token: pat.body.token }));
  const unreachable = await run("logout", "--json");
  assert.equal(unreachable.status, 0, unreachable.stderr);
  const result = JSON.parse(unreachable.stdout);
  assert.equal(result.revoked, false);
  assert.ok(result.warning.startsWith(`${failingBase} did not confirm that it revoked the login (`), result.warning);
});

test("login --project explains what to do on an instance that cannot approve sign-ins", async () => {
  const old = createServer((req, res) => {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "not_found", message: "Unknown endpoint" } }));
  });
  await new Promise((resolve) => old.listen(0, "127.0.0.1", resolve));
  const oldUrl = `http://127.0.0.1:${old.address().port}`;
  try {
    const home = mkdtempSync(join(tmpdir(), "locodeck-device-old-"));
    const res = await runNode(CLI, ["login", "--project", "shop", "--base-url", oldUrl, "--json"], { cwd: home, env: { ...process.env, HOME: home } });
    assert.equal(res.status, 1);
    const error = JSON.parse(res.stdout).error;
    assert.equal(error.code, "unsupported");
    assert.match(error.message, /locodeck login --api-key <key> --project shop/);
  } finally {
    await new Promise((resolve) => old.close(resolve));
  }
});

test("a key the environment pairs with one instance is never sent to another that --base-url names", async () => {
  const keyRes = await api("/v1/projects/cli-demo/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "env pair", scopes: "read" },
  });
  assert.equal(keyRes.status, 201);
  const seen = [];
  const other = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "internal", message: "not this instance" } }));
  });
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  const otherUrl = `http://127.0.0.1:${other.address().port}`;
  const home = mkdtempSync(join(tmpdir(), "locodeck-env-pair-"));
  // what an MCP server inherits from a shell that works with this instance
  const env = { ...process.env, HOME: home, LOCODECK_BASE_URL: BASE, LOCODECK_API_KEY: keyRes.body.key };
  delete env.LOCODECK_PROJECT;
  const run = (args) => runNode(CLI, args, { cwd: home, env });
  try {
    for (const args of [
      ["whoami", "--project", "cli-demo", "--base-url", otherUrl, "--json"],
      ["mcp", "--project", "cli-demo", "--base-url", `${otherUrl}/`],
    ]) {
      const res = await run(args);
      assert.equal(res.status, 2, `${args[0]}: ${res.stderr}`);
      const message = args.includes("--json") ? JSON.parse(res.stdout).error.message : res.stderr;
      assert.match(message, /LOCODECK_API_KEY is set with LOCODECK_BASE_URL=/);
      if (args.includes("--json")) assert.equal(JSON.parse(res.stdout).error.code, "base_url_required");
    }
    assert.deepEqual(seen, [], "the key reached no other instance");
    // the pair still works for its own instance, named or not
    for (const args of [["whoami", "--project", "cli-demo", "--json"], ["whoami", "--project", "cli-demo", "--base-url", `${BASE}/`, "--json"]]) {
      const res = await run(args);
      assert.equal(res.status, 0, res.stderr);
    }
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
});

test("cli flags that need a value say so instead of falling back", async () => {
  const res = cli(["keys", "--project"], state.dir);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /--project needs a value/);
  const prjAsToken = cli(["login", "--token", "ldk_prj_abc"], state.dir);
  assert.equal(prjAsToken.status, 2);
  assert.match(prjAsToken.stderr, /login --api-key/);
});

test("cli push with a key that may only write still pushes, without the language check", async () => {
  const keyRes = await api("/v1/projects/cli-demo/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "write only", scopes: "write" },
  });
  const dir = mkdtempSync(join(tmpdir(), "locodeck-cli-wo-"));
  mkdirSync(join(dir, "locales"));
  writeFileSync(join(dir, "locales/vi.json"), JSON.stringify({ home: { stop: "Dừng" } }));
  writeFileSync(join(dir, "locales/xx.json"), JSON.stringify({ home: { stop: "?" } }));
  const env = { ...process.env, HOME: dir, LOCODECK_BASE_URL: BASE, LOCODECK_API_KEY: keyRes.body.key };
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env, encoding: "utf8" });
  const ok = run(["push", "--project", "cli-demo", "--file", "locales/vi.json", "--json"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).results[0].updated + JSON.parse(ok.stdout).results[0].inserted, 1);
  // the server still refuses a language the project lacks
  const missing = run(["push", "--project", "cli-demo", "--file", "locales/xx.json", "--json"]);
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).error.code, "not_found");
});

// ---------- which instance gets a credential ----------

// Runs a CLI file without blocking this process, so a stand-in server here can still answer.
function runNode(file, args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("a key given on the command line goes only to the instance everything agrees on", async () => {
  const keyRes = await api("/v1/projects/cli-demo/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "explicit", scopes: "read" },
  });
  const key = keyRes.body.key;
  // the copy of the CLI this instance serves, which defaults to it
  const home = mkdtempSync(join(tmpdir(), "locodeck-instances-"));
  const served = join(home, "locodeck.mjs");
  writeFileSync(served, await (await fetch(`${BASE}/cli/locodeck.mjs`)).text());
  // signed in to another instance, which records every request that reaches it
  const seen = [];
  const other = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "internal", message: "not this instance" } }));
  });
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  const otherUrl = `http://127.0.0.1:${other.address().port}`;
  mkdirSync(join(home, ".locodeck"));
  writeFileSync(join(home, ".locodeck/config.json"), JSON.stringify({ base_url: otherUrl, token: "ldk_pat_other_instance" }));
  const env = { ...process.env, HOME: home };
  delete env.LOCODECK_BASE_URL;
  delete env.LOCODECK_API_KEY;

  try {
    // the CLI's own instance and the login's disagree: it asks instead of guessing
    const asked = await runNode(served, ["keys", "--project", "cli-demo", "--api-key", key, "--json"], { cwd: home, env });
    assert.equal(asked.status, 2, asked.stderr);
    const error = JSON.parse(asked.stdout).error;
    assert.equal(error.code, "base_url_required");
    assert.ok(error.message.includes(BASE) && error.message.includes(otherUrl), error.message);
    const fromEnv = await runNode(served, ["keys", "--project", "cli-demo", "--json"], {
      cwd: home,
      env: { ...env, LOCODECK_API_KEY: key },
    });
    assert.equal(fromEnv.status, 2, fromEnv.stderr);

    // naming the instance settles it
    const named = await runNode(served, ["keys", "--project", "cli-demo", "--api-key", key, "--base-url", BASE, "--json"], {
      cwd: home,
      env,
    });
    assert.equal(named.status, 0, named.stderr);
    assert.ok(JSON.parse(named.stdout).data.some((k) => k.key === "home.start"));
    assert.deepEqual(seen, [], "the key never reached the other instance");
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
});

test("account commands use the login even where a project key is saved", async () => {
  const keyRes = await api("/v1/projects/cli-demo/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "saved for the repository", scopes: "read,write" },
  });
  const home = mkdtempSync(join(tmpdir(), "locodeck-both-"));
  const repo = mkdtempSync(join(tmpdir(), "locodeck-both-repo-"));
  const env = { ...process.env, HOME: home, LOCODECK_BASE_URL: BASE };
  delete env.LOCODECK_API_KEY;
  delete env.LOCODECK_PROJECT;
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: repo, env, encoding: "utf8" });
  assert.equal(run(["login", "--api-key", keyRes.body.key, "--project", "cli-demo"]).status, 0);
  const signIn = run(["login", "--email", "cli@example.com", "--password", "password123"]);
  assert.equal(signIn.status, 0, signIn.stderr);
  assert.equal(run(["init", "--project", "cli-demo"]).status, 0);

  try {
    // commands about the linked project use its saved key...
    const who = run(["whoami", "--json"]);
    assert.equal(who.status, 0, who.stderr);
    assert.equal(JSON.parse(who.stdout).api_key.project.slug, "cli-demo");
    // ...and those only a signed-in user may run use the login
    const projects = run(["projects", "--json"]);
    assert.equal(projects.status, 0, projects.stderr);
    assert.ok(JSON.parse(projects.stdout).data.some((p) => p.slug === "cli-demo"));
    const settings = run(["settings", "--auto-mt", "off", "--json"]);
    assert.equal(settings.status, 0, settings.stderr);

    // a project named like a property every object has is just a project with no saved key
    const odd = run(["keys", "--project", "constructor", "--json"]);
    assert.equal(odd.status, 1);
    assert.equal(JSON.parse(odd.stdout).error.code, "not_found");
  } finally {
    run(["logout"]);
  }
});

test("cli glossary lists, sets and removes terms, and settings --about says what the app is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "locodeck-glossary-"));
  // a project key is enough for the glossary
  const key = await api("/v1/projects/cli-demo/api-keys", { method: "POST", token: state.token, body: { name: "glossary", scopes: "read,write" } });
  const glossary = (...args) => cli(["glossary", ...args, "--project", "cli-demo", "--api-key", key.body.key], dir);
  const json = (...args) => {
    const res = glossary(...args, "--json");
    assert.equal(res.status, 0, res.stderr || res.stdout);
    return JSON.parse(res.stdout);
  };
  assert.deepEqual(json(), { data: [], limit: 500 });
  assert.equal(glossary().stdout, "(empty)\n");

  const saved = glossary("set", "bus stop", "--lang", "vi", "--text", "trạm xe buýt", "--note", "where a bus halts");
  assert.deepEqual([saved.status, saved.stdout], [0, "'bus stop' saved\n"], saved.stderr);
  assert.deepEqual(json("set", "Locodeck", "--keep").data.map(({ term, keep }) => [term, keep]), [["bus stop", false], ["Locodeck", true]]);
  // what is not given stays, and an empty text takes a language away
  assert.deepEqual(json("set", "BUS STOP", "--note", "").data[0].translations, { vi: "trạm xe buýt" });
  const table = glossary("list");
  assert.match(table.stdout, /^term +translations +note\n/);
  assert.match(table.stdout, /^bus stop +vi: trạm xe buýt$/m);
  assert.match(table.stdout, /^Locodeck +\(never translated\)$/m);
  assert.deepEqual(json("set", "bus stop", "--lang", "vi", "--text", "").data[0].translations, {});

  assert.deepEqual(json("rm", "locodeck").data.map(({ term }) => term), ["bus stop"]);
  const gone = glossary("rm", "locodeck");
  assert.deepEqual([gone.status, gone.stdout], [0, "'locodeck' is out of the glossary\n"], "a term that is not there is no error");

  for (const [args, message] of [
    [["set"], /usage: locodeck glossary/],
    [["rm"], /usage: locodeck glossary/],
    [["list", "stop"], /usage: locodeck glossary/],
    [["add", "stop"], /usage: locodeck glossary/],
    [["set", "bus", "stop"], /takes one term/],
    [["set", "stop", "--lang", "vi"], /--lang and --text go together/],
    [["set", "stop", "--keep", "--lang", "vi", "--text", "trạm"], /never translated/],
    [["set", "stop", "--keep=no"], /--keep takes no value/],
    [["set", "stop", "--note"], /--note needs a value/],
  ]) {
    const res = glossary(...args);
    assert.equal(res.status, 2, args.join(" "));
    assert.match(res.stderr, message);
  }
  const unknown = glossary("set", "stop", "--lang", "xx", "--text", "x", "--json");
  assert.equal(unknown.status, 1);
  assert.equal(JSON.parse(unknown.stdout).error.code, "not_found");

  const settings = (...args) => cli(["settings", "--project", "cli-demo", "--token", state.token, ...args], dir);
  const about = async () => (await api("/v1/projects/cli-demo", { token: state.token })).body.about;
  const said = settings("--about", " A bus app ");
  assert.deepEqual([said.status, said.stdout], [0, "about saved for cli-demo\n"], said.stderr);
  assert.equal(await about(), "A bus app");
  assert.deepEqual(JSON.parse(settings("--about", "", "--auto-mt", "off", "--json").stdout), { project: "cli-demo", auto_mt: false, about: "" });
  assert.equal(await about(), "");
  assert.match(settings().stdout, /^about +\(nothing\)\nauto-mt +off\n/);
  assert.equal(settings("--about", "x".repeat(501)).status, 1);
});

test("cli glossary and settings --about say when the instance is too old for them", async () => {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, version: "0.5.0" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const home = mkdtempSync(join(tmpdir(), "locodeck-old-"));
    for (const args of [["glossary"], ["settings", "--about", "x"]]) {
      const res = await runNode(CLI, [...args, "--project", "p", "--token", "ldk_pat_x", "--base-url", url, "--json"], { cwd: home, env: { HOME: home } });
      assert.equal(res.status, 1, res.stderr);
      assert.equal(JSON.parse(res.stdout).error.code, "instance_outdated");
    }
    assert.deepEqual(seen, ["/v1/health", "/v1/health"], "nothing else was sent");
  } finally {
    server.close();
  }
});

test("cli languages add works with a key that may only write, and runs again safely", async () => {
  const keyRes = await api("/v1/projects/cli-demo/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "write only languages", scopes: "write" },
  });
  const dir = mkdtempSync(join(tmpdir(), "locodeck-cli-lang-"));
  const env = { ...process.env, HOME: dir, LOCODECK_BASE_URL: BASE, LOCODECK_API_KEY: keyRes.body.key };
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env, encoding: "utf8" });
  // the key cannot list the languages: the server's conflict answer tells which exist
  const first = run(["languages", "add", "fr", "--project", "cli-demo", "--json"]);
  assert.equal(first.status, 0, first.stderr + first.stdout);
  assert.deepEqual(JSON.parse(first.stdout).results.map((r) => [r.tag, r.created]), [["fr", true]]);
  const again = run(["languages", "add", "fr", "vi", "--project", "cli-demo", "--json"]);
  assert.equal(again.status, 0, again.stderr + again.stdout);
  assert.deepEqual(JSON.parse(again.stdout).results, [
    { tag: "fr", created: false },
    { tag: "vi", created: false },
  ]);
});

test("cli push --file takes a .po file in a repository linked to JSON files", async () => {
  const keyRes = await api("/v1/projects/cli-demo/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "po push", scopes: "read,write" },
  });
  const dir = mkdtempSync(join(tmpdir(), "locodeck-cli-po-"));
  const env = { ...process.env, HOME: dir, LOCODECK_BASE_URL: BASE, LOCODECK_API_KEY: keyRes.body.key };
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env, encoding: "utf8" });
  const link = run(["init", "--project", "cli-demo", "--json"]);
  assert.equal(JSON.parse(link.stdout).format, "json");

  writeFileSync(join(dir, "messages.po"), 'msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n\nmsgid "home.stop"\nmsgstr "Dừng lại"\n');
  const pushed = run(["push", "--file", "messages.po", "--lang", "vi", "--json"]);
  assert.equal(pushed.status, 0, pushed.stderr + pushed.stdout);
  assert.equal(JSON.parse(pushed.stdout).results[0].total_entries, 1);
  const exported = await api("/v1/projects/cli-demo/export?language=vi&format=flat-json", { token: state.token });
  assert.equal(exported.body["home.stop"], "Dừng lại");

  // the server refuses Gettext plural entries, and the CLI passes the reason on
  writeFileSync(
    join(dir, "plural.po"),
    'msgid "home.files"\nmsgid_plural "home.files"\nmsgstr[0] "tệp"\n',
  );
  const plural = run(["push", "--file", "plural.po", "--lang", "vi", "--json"]);
  assert.equal(plural.status, 1);
  const error = JSON.parse(plural.stdout).error;
  assert.equal(error.code, "validation");
  assert.match(error.message, /Gettext plural entries are not supported/);
});

// A request of protocol version 2026-07-28, which says in its body what it speaks.
const modernRequest = (id, method, params = {}, version = "2026-07-28") => ({
  jsonrpc: "2.0",
  id,
  method,
  params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} } },
});

test("locodeck mcp takes clients of protocol version 2026-07-28 too, which open without a handshake", async () => {
  const { body } = await api("/v1/projects/cli-demo/api-keys", { method: "POST", token: state.token, body: { name: "modern agent", scopes: "read" } });
  const replies = await throughBridge(
    [
      modernRequest(1, "server/discover"),
      modernRequest(2, "tools/list"),
      modernRequest(3, "tools/call", { name: "get_project", arguments: {} }),
      modernRequest(4, "tools/call", { name: "dịch", arguments: {} }),
      modernRequest(5, "ping"),
      modernRequest(6, "server/discover", {}, "2099-01-01"),
      // a client of an earlier version is still answered in its own way
      { jsonrpc: "2.0", id: 7, method: "ping" },
    ],
    { base: BASE, key: body.key },
  );
  const reply = new Map(replies.map((r) => [r.id, r]));
  assert.deepEqual([...reply.keys()].sort(), [1, 2, 3, 4, 5, 6, 7]);
  assert.ok(reply.get(1).result.supportedVersions.includes("2026-07-28"));
  assert.ok(reply.get(2).result.tools.length > 0);
  assert.equal(reply.get(3).result.structuredContent.slug, "cli-demo");
  assert.match(reply.get(4).error.message, /Unknown tool: dịch/);
  // what the server refuses reaches the client as it is: this is how it learns what is spoken here
  assert.equal(reply.get(5).error.code, -32601);
  assert.equal(reply.get(6).error.code, -32022);
  assert.ok(reply.get(6).error.data.supported.includes("2025-11-25"));
  assert.deepEqual(reply.get(7), { jsonrpc: "2.0", id: 7, result: {} });

  const [refused] = await throughBridge([modernRequest(1, "server/discover")], { base: BASE, key: "ldk_prj_not_a_real_key" });
  assert.match(refused.error.message, /^Unauthorized .*Run 'locodeck login'/);
});

test("locodeck mcp writes nothing more for a request that a client of 2026-07-28 cancelled", async () => {
  // never answers a tool call
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const { id, method } = JSON.parse(body);
      if (method === "tools/call") return;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const replies = await throughBridge(
      [
        modernRequest("slow", "tools/call", { name: "translate_missing", arguments: {} }),
        { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "slow" } },
        modernRequest("next", "tools/list"),
      ],
      { base: `http://127.0.0.1:${server.address().port}`, key: "ldk_prj_stand_in" },
    );
    assert.deepEqual(replies.map((r) => r.id), ["next"]);
  } finally {
    server.close();
  }
});

// ---------- commands that take more than one request ----------

test("cli qa checks every key of a project, however many there are", async () => {
  await api("/v1/projects", { method: "POST", token: state.token, body: { name: "CLI QA", slug: "cli-qa", base_language: "en" } });
  await api("/v1/projects/cli-qa/languages", { method: "POST", token: state.token, body: { tag: "vi", name: "Tiếng Việt" } });
  const names = Array.from({ length: 1100 }, (_, i) => `k${String(i).padStart(4, "0")}`);
  const load = (language, text) =>
    api("/v1/projects/cli-qa/import", { method: "POST", token: state.token, body: { language, format: "flat-json", data: Object.fromEntries(names.map((key) => [key, text(key)])) } });
  assert.equal((await load("en", () => "Hi {name}")).status, 200);
  // one lost placeholder at the start, one at the very end, and more findings in between than a page holds
  const lost = ["k0000", ...names.slice(300, 560), "k1099"];
  assert.equal((await load("vi", (key) => (lost.includes(key) ? "Chào" : "Chào {name}"))).status, 200);

  const run = cli(["qa", "--project", "cli-qa", "--lang", "vi", "--json"], state.dir);
  assert.equal(run.status, 1, "a lost placeholder is an error");
  const report = JSON.parse(run.stdout);
  // the first three are what a script of an earlier version reads
  assert.deepEqual([report.language, report.next_cursor, report.languages, report.errors, report.warnings], ["vi", null, ["vi"], lost.length, 0]);
  assert.deepEqual(report.data.map((row) => row.key), lost);
  assert.deepEqual(report.data[0].issues, [{ code: "missing_placeholder", severity: "error", detail: "{name} is missing", ignored: false }]);
  const shown = cli(["qa", "--project", "cli-qa", "--lang", "vi"], state.dir);
  assert.ok(shown.stdout.endsWith(`k1099 [vi]\n  error missing_placeholder: {name} is missing\n${lost.length} errors and 0 warnings in vi\n`), shown.stdout.slice(-200));

  assert.equal((await load("vi", () => "Chào {name}")).status, 200);
  assert.equal(cli(["qa", "--project", "cli-qa", "--lang", "vi"], state.dir).stdout, "no issues for vi\n");
});

// An instance with a project whose strings are translated as the real one does it: `strings` are all
// missing at first, in the order it takes them, and those that `fails` picks never get a text. Where
// `stops` picks the first string of a call, the model breaks down there. Those that `theirs` picks are done by
// someone else while the model is at them. `may` says what each credential can do.
async function translating({ strings, fails = () => false, stops = () => false, theirs = () => false, may, budget = Infinity }) {
  const missing = new Set(strings);
  const calls = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const credential = req.headers.authorization?.slice("Bearer ".length);
      const answer = (status, data) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(data));
      };
      const refuse = (status, code, message, details) => answer(status, { error: { code, message, details } });
      const what = url.pathname.split("/").at(-1);
      calls.push({ what, credential, ...(body ? { body: JSON.parse(body) } : {}) });
      const scopes = may[credential];
      if (!scopes) return refuse(401, "unauthorized", "Missing or invalid credentials");
      if (scopes === "no access") return refuse(404, "not_found", "Project not found");
      if (scopes === "paused") return refuse(403, "seat_suspended", "The seat is paused");
      if (!scopes.includes(what)) return refuse(403, "forbidden", `API key lacks the '${what}' scope`);
      const sent = JSON.parse(body);
      const wanted = [...missing].filter((key) => !sent.skip_keys.includes(key)).slice(0, sent.limit);
      if (wanted.length && stops(wanted[0])) return refuse(502, "mt_unavailable", "Machine translation backend failed", { key: wanted[0] });
      const batch = wanted.slice(0, budget);
      budget -= batch.length;
      const failed_keys = batch.filter(fails);
      for (const key of batch) if (!fails(key)) missing.delete(key);
      const translated = batch.filter((key) => !theirs(key)).length - failed_keys.length;
      answer(200, { language: "vi", namespace: "default", translated, failed_keys, deferred_keys: wanted.slice(batch.length), remaining_missing: missing.size, mt_quota: null, credits: null });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const home = mkdtempSync(join(tmpdir(), "locodeck-translate-"));
  mkdirSync(join(home, ".locodeck"));
  const saved = (config) => writeFileSync(join(home, ".locodeck", "config.json"), JSON.stringify(config));
  const run = (args = [], vars = {}) => {
    const env = { ...process.env, HOME: home, LOCODECK_BASE_URL: base, ...vars };
    if (!("LOCODECK_API_KEY" in vars)) delete env.LOCODECK_API_KEY;
    delete env.LOCODECK_PROJECT;
    return runNode(CLI, ["translate", "--project", "app", "--lang", "vi", ...args], { cwd: home, env });
  };
  // who sent each translate call
  const senders = () => calls.splice(0).filter((c) => c.what === "translate").map((c) => c.credential);
  return { base, calls, missing, saved, run, senders, login: { base_url: base, token: "login" }, close: () => server.close() };
}

test("translate goes on past strings that fail every time, and names them", async () => {
  const strings = Array.from({ length: 330 }, (_, i) => `k${String(i).padStart(3, "0")}`);
  // more of them than one call takes, in front of the others: picking what is missing never gets past them
  const fails = (key) => key < "k120" || key === "k329";
  const app = await translating({ strings, fails, stops: (key) => key === "k100", may: { login: ["translate"] } });
  try {
    app.saved(app.login);
    const done = await app.run(["--json"]);
    assert.equal(done.status, 0, done.stderr);
    const answer = JSON.parse(done.stdout);
    const failed = strings.filter(fails);
    assert.deepEqual([answer.translated, answer.remaining_missing], [209, 121]);
    assert.deepEqual(answer.failed_keys.sort(), failed);
    assert.equal(app.calls.length, 5, "none of them is tried twice");

    // nothing but those is left: another run tries them again, and ends
    app.calls.length = 0;
    const again = await app.run();
    assert.equal(again.status, 0, again.stderr);
    assert.equal(
      again.stdout,
      `vi: 0 translated, 121 still missing\n121 keys could not be translated. Another run tries again:\n${failed.slice(0, 20).map((key) => `  ${key}\n`).join("")}  and 101 more, which --json lists\n`,
    );
    assert.equal(app.calls.length, 3);
  } finally {
    app.close();
  }
});

test("translate goes on when someone else fills the same language", async () => {
  const strings = Array.from({ length: 250 }, (_, i) => `k${String(i).padStart(3, "0")}`);
  const app = await translating({ strings, theirs: (key) => key < "k200", may: { login: ["translate"] } });
  try {
    app.saved(app.login);
    const done = await app.run();
    assert.deepEqual([done.status, done.stdout], [0, "vi: 50 translated, 0 still missing\n"], done.stderr);
  } finally {
    app.close();
  }
});

test("translate stops with an error when the model is down", async () => {
  const app = await translating({ strings: ["a", "b", "c"], stops: () => true, may: { login: ["translate"] } });
  try {
    app.saved(app.login);
    const run = await app.run(["--json"]);
    assert.equal(run.status, 1);
    assert.equal(JSON.parse(run.stdout || run.stderr).error.code, "mt_unavailable");
    assert.equal(app.calls.length, 2, "one string can be the reason, two are not");
  } finally {
    app.close();
  }
});

test("translate without failures picks what is missing, call by call, and stops at the daily limit", async () => {
  const strings = Array.from({ length: 250 }, (_, i) => `k${i}`);
  const app = await translating({ strings, may: { "translate-only": ["translate"] }, budget: 230 });
  try {
    // a CI job that has a key and nothing else
    const done = await app.run(["--json"], { LOCODECK_API_KEY: "translate-only" });
    assert.equal(done.status, 0, done.stderr);
    const { translated, remaining_missing, failed_keys, deferred_keys } = JSON.parse(done.stdout);
    assert.deepEqual([translated, remaining_missing, failed_keys, deferred_keys.length], [230, 20, [], 20]);
    assert.deepEqual(app.calls.map((c) => [c.what, c.body.limit]), Array(3).fill(["translate", 100]));
  } finally {
    app.close();
  }
});

test("translate uses the login where the saved key may not translate, and any key that may", async () => {
  const app = await translating({
    strings: ["a", "b"],
    fails: () => true,
    may: { login: ["read", "write", "translate"], approved: ["read", "write"], full: ["read", "write", "translate"], outside: "no access", paused: "paused" },
  });
  const keys = (key) => ({ api_keys: { [app.base]: { app: key } } });
  const fails = async (...args) => {
    const res = await app.run(["--json"], ...args);
    assert.equal(res.status, 1, res.stdout);
    return JSON.parse(res.stdout).error;
  };
  const ways =
    `sign in to your account with \`locodeck login --email <email> --base-url ${app.base}\`, or save a key that has the translate scope ` +
    `with \`locodeck login --api-key <key> --project app --base-url ${app.base}\``;
  const refused = `the key saved for project 'app' on ${app.base} may not translate`;
  try {
    // the key that `login --project` saves, next to a login
    app.saved({ ...app.login, ...keys("approved") });
    assert.equal((await app.run()).status, 0);
    assert.deepEqual(app.senders(), ["approved", "login"]);
    // a key that may translate is used, wherever it comes from
    app.saved({ ...app.login, ...keys("full") });
    assert.equal((await app.run()).status, 0);
    app.saved({ ...app.login, ...keys("approved") });
    assert.equal((await app.run([], { LOCODECK_API_KEY: "full" })).status, 0);
    assert.equal((await app.run(["--api-key", "full"])).status, 0);
    assert.deepEqual(new Set(app.senders()), new Set(["full"]));

    // a key given for this run is not swapped for the login
    assert.deepEqual(await fails({ LOCODECK_API_KEY: "approved" }), { code: "forbidden", message: `API key lacks the 'translate' scope. Pass a key that may translate here, or pass none: ${ways}` });
    assert.deepEqual(app.senders(), ["approved"]);
    // no login, or one that is for another instance, over, or without access to the project
    app.saved(keys("approved"));
    assert.deepEqual(await fails(), { code: "forbidden", message: `${refused}: ${ways}` });
    app.saved({ base_url: "https://other.example", token: "login", ...keys("approved") });
    assert.deepEqual(await fails(), { code: "forbidden", message: `${refused}: ${ways}` });
    assert.deepEqual(app.senders(), ["approved", "approved"], "a login goes to its own instance only");
    app.saved({ ...app.login, token: "over", ...keys("approved") });
    assert.equal((await fails()).message, `${refused}, and your login was refused (Missing or invalid credentials): ${ways}`);
    app.saved({ ...app.login, token: "outside", ...keys("approved") });
    assert.equal((await fails()).message, `${refused}, and your login was refused (Project not found): ${ways}`);
    // refused for another reason, the answer stays what it was
    app.saved({ ...app.login, ...keys("paused") });
    assert.deepEqual(await fails(), { code: "seat_suspended", message: "The seat is paused" });
  } finally {
    app.close();
  }
});

test("translate falls back from a key approved in the browser on the instance itself", async () => {
  const { body } = await api("/v1/projects/cli-demo/api-keys", { method: "POST", token: state.token, body: { name: "approved", scopes: "read,write" } });
  const home = mkdtempSync(join(tmpdir(), "locodeck-fallback-"));
  mkdirSync(join(home, ".locodeck"));
  const env = { ...process.env, HOME: home, LOCODECK_BASE_URL: BASE };
  delete env.LOCODECK_API_KEY;
  // the base language, which nobody can translate into: the login gets that far, the key does not
  const run = (config) => {
    writeFileSync(join(home, ".locodeck", "config.json"), JSON.stringify(config));
    const res = spawnSync(process.execPath, [CLI, "translate", "--project", "cli-demo", "--lang", "en", "--json"], { cwd: home, env, encoding: "utf8" });
    return JSON.parse(res.stdout).error;
  };
  const api_keys = { [BASE]: { "cli-demo": body.key } };
  assert.equal(run({ api_keys }).code, "forbidden");
  assert.notEqual(run({ base_url: BASE, token: state.token, api_keys }).code, "forbidden");
});
