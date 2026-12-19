import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  const install = spawnSync("sh", [join(home, "install.sh")], {
    cwd: home,
    env: { ...process.env, HOME: home, LOCODECK_INSTALL_DIR: binDir },
    encoding: "utf8",
  });
  assert.equal(install.status, 0, install.stderr + install.stdout);
  assert.ok(existsSync(join(binDir, "locodeck")));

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
  const home = mkdtempSync(join(tmpdir(), "locodeck-bridge-"));
  const bridge = (messages) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, "mcp"], {
        env: { HOME: home, LOCODECK_BASE_URL: `http://127.0.0.1:${server.address().port}`, LOCODECK_API_KEY: "ldk_prj_stand_in" },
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

test("the agent setup prompt's commands link an empty project and push the repository's files", async () => {
  const created = await api("/v1/projects", {
    method: "POST",
    token: state.token,
    body: { name: "Agent Repo", slug: "agent-repo", base_language: "en" },
  });
  assert.equal(created.status, 201);
  const keyRes = await api("/v1/projects/agent-repo/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "AI agent setup", scopes: "read,write" },
  });
  const key = keyRes.body.key;
  const project = (await api("/v1/projects/agent-repo", { token: state.token })).body;
  const { agentSetupPrompt } = await import("../public/js/snippets.js");
  const prompt = agentSetupPrompt({ origin: BASE, project, key });
  assert.ok(prompt.includes(`${BASE}/install.sh`) && prompt.includes(`${BASE}/install.ps1`));
  assert.equal(prompt.split(key).length - 1, 2, "the key appears in the details and the login command only");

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

  // step 2: save the key, exactly as the prompt writes it
  const login = run(promptLine(prompt, /^\s*(locodeck login .+)$/m));
  assert.equal(login.status, 0, login.stderr);
  assert.ok(!login.stdout.includes(key) && !login.stderr.includes(key), "the key is never printed");
  const cfgFile = join(home, ".locodeck/config.json");
  assert.equal(statSync(cfgFile).mode & 0o777, 0o600);
  const cfg = JSON.parse(readFileSync(cfgFile, "utf8"));
  assert.equal(cfg.api_keys[BASE]["agent-repo"], key);
  assert.equal(cfg.token, undefined);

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
  assert.equal(mcpCommand, "locodeck mcp --project agent-repo");
  assert.equal(promptLine(prompt, /^\s*Codex: codex mcp add locodeck -- (.+)$/m), mcpCommand);
  const cursor = JSON.parse(promptLine(prompt, /^\s*Cursor .*?: (\{.+\})$/m));
  assert.deepEqual(cursor.mcpServers.locodeck, { command: "locodeck", args: ["mcp", "--project", "agent-repo"] });
  const vscode = JSON.parse(promptLine(prompt, /^\s*VS Code .*?: (\{.+\})$/m));
  assert.deepEqual(vscode.servers.locodeck, { type: "stdio", command: "locodeck", args: ["mcp", "--project", "agent-repo"] });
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
  const fileLine = promptLine(prompt, /: (locodeck push --file <path> --lang <tag>)\./m)
    .replace("<path>", "public/locales/en/common.json")
    .replace("<tag>", "en");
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
