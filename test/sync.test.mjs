// Keeping a repository's files and a project in step without losing either side's work: the options
// of an import, deleting named keys, and push --missing, --prune and --dry-run of the CLI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const CLI = fileURLToPath(new URL("../cli/bin/locodeck.mjs", import.meta.url));

let token;

async function api(path, { method = "GET", as = token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(as ? { authorization: `Bearer ${as}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function ok(path, options) {
  const res = await api(path, options);
  assert.ok(res.status < 300, `${options?.method ?? "GET"} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

// A project in English and Vietnamese holding these texts, and a way to read them back.
async function project(slug, { en = {}, vi = {} } = {}) {
  const at = `/v1/projects/${slug}`;
  await ok("/v1/projects", { method: "POST", body: { name: slug, slug, base_language: "en" } });
  await ok(`${at}/languages`, { method: "POST", body: { tag: "vi", name: "Vietnamese" } });
  const load = (language, data, options = {}) =>
    ok(`${at}/import`, { method: "POST", body: { language, format: "flat-json", data, ...options } });
  await load("en", en);
  await load("vi", vi);
  const texts = (language, namespace = "default") => ok(`${at}/export?language=${language}&format=flat-json&namespace=${namespace}`);
  return {
    slug,
    at,
    load,
    texts,
    // everything a push may change, to see that something changed nothing
    all: async () => ({ keys: (await ok(`${at}/keys?limit=200`)).data, en: await texts("en"), vi: await texts("vi") }),
    history: async (key, language) => (await ok(`${at}/translations/history?key=${key}&language=${language}`)).data,
    key: async (scopes) => (await ok(`${at}/api-keys`, { method: "POST", body: { name: scopes, scopes } })).key,
  };
}

function start(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    let [stdout, stderr] = ["", ""];
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

// The CLI in a directory of its own with these files, using a project API key as a CI job does.
function repository(p, credential, base = BASE) {
  const cwd = mkdtempSync(join(tmpdir(), "locodeck-sync-"));
  mkdirSync(join(cwd, "locales"));
  const env = { ...process.env, HOME: cwd, LOCODECK_BASE_URL: base, LOCODECK_API_KEY: credential, LOCODECK_PROJECT: p.slug };
  const run = (...args) => start(process.execPath, [CLI, ...args], { cwd, env });
  return {
    cwd,
    run,
    write: (name, data) => writeFileSync(join(cwd, "locales", name), typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n"),
    read: (name) => JSON.parse(readFileSync(join(cwd, "locales", name), "utf8")),
    // the answer of a command that must work
    json: async (...args) => {
      const res = await run(...args, "--json");
      assert.equal(res.status, 0, `${args.join(" ")}: ${res.stderr}${res.stdout}`);
      return JSON.parse(res.stdout);
    },
    // the error of a command that must fail with this exit code
    fails: async (status, ...args) => {
      const res = await run(...args, "--json");
      assert.equal(res.status, status, `${args.join(" ")}: ${res.stderr}${res.stdout}`);
      return JSON.parse(res.stdout).error;
    },
  };
}

test("sync setup: a user", async () => {
  const signup = await api("/v1/auth/signup", { method: "POST", as: null, body: { email: "sync@example.com", password: "password123", name: "Sync" } });
  assert.equal(signup.status, 201);
  token = signup.body.token;
});

test("an import with only_missing fills what is empty and keeps every text that is there", async () => {
  const p = await project("sync-missing", { en: { title: "Find a bus", cancel: "Cancel" }, vi: { title: "Tìm xe buýt", cancel: "" } });
  await ok(`${p.at}/translations/review`, { method: "POST", body: { key: "title", language: "vi", action: "approve" } });
  const before = await p.history("title", "vi");

  const res = await p.load("vi", { title: "Tim xe", cancel: "Huỷ", save: "Lưu" }, { only_missing: true });
  assert.deepEqual(res, {
    language: "vi",
    namespace: "default",
    total_entries: 3,
    created_keys: 1,
    inserted: 1,
    updated: 1,
    unchanged: 0,
    kept: 1,
  });
  assert.deepEqual(await p.texts("vi"), { cancel: "Huỷ", save: "Lưu", title: "Tìm xe buýt" });
  assert.deepEqual(await p.history("title", "vi"), before, "a kept text gets no history");
  const rows = await ok(`${p.at}/translations?language=vi&state=reviewed`);
  assert.deepEqual(rows.data.map((r) => r.key), ["title"], "and stays reviewed");

  // an empty text in the file clears nothing, and the same text counts as unchanged
  const again = await p.load("vi", { title: "", cancel: "Huỷ" }, { only_missing: true });
  assert.deepEqual([again.kept, again.unchanged, again.updated], [1, 1, 0]);
  assert.equal((await p.texts("vi")).title, "Tìm xe buýt");

  // without the option an import replaces texts and answers as it always did
  assert.deepEqual(await p.load("vi", { title: "Tim xe" }), {
    language: "vi",
    namespace: "default",
    total_entries: 1,
    created_keys: 0,
    inserted: 0,
    updated: 1,
    unchanged: 0,
  });
  // a switch in quotes is refused instead of guessed at
  for (const field of ["only_missing", "create_keys", "dry_run"]) {
    const bad = await api(`${p.at}/import`, { method: "POST", body: { language: "vi", format: "flat-json", data: { title: "x" }, [field]: "false" } });
    assert.deepEqual([bad.status, bad.body.error.details], [400, { field }]);
  }
});

test("an import with create_keys false passes over keys the project does not have", async () => {
  const p = await project("sync-known", { en: { title: "Find a bus" } });
  const res = await p.load("vi", { title: "Tìm xe buýt", old: "Cũ" }, { create_keys: false });
  assert.deepEqual([res.created_keys, res.inserted, res.skipped], [0, 1, 1]);
  assert.deepEqual((await p.all()).keys.map((k) => k.key), ["title"]);
  assert.deepEqual(await p.texts("vi"), { title: "Tìm xe buýt" });
});

test("a dry run writes nothing and names the keys only one side has", async () => {
  const p = await project("sync-dry", { en: { title: "Find a bus", cancel: "Cancel", old: "Old" }, vi: { title: "Tìm xe" } });
  await p.load("en", { elsewhere: "Another namespace" }, { namespace: "other" });
  const before = await p.all();
  const res = await p.load("en", { title: "Find your bus", cancel: "Cancel", save: "Save" }, { dry_run: true });
  assert.deepEqual(res, {
    language: "en",
    namespace: "default",
    total_entries: 3,
    created_keys: 1,
    inserted: 1,
    updated: 1,
    unchanged: 1,
    dry_run: true,
    new_keys: ["save"],
    absent_keys: ["old"],
  });
  assert.deepEqual(await p.all(), before);
  assert.equal((await p.history("title", "en")).length, 1);

  // it names keys of the project, so a key that may only write cannot run one
  const refused = await api(`${p.at}/import`, {
    method: "POST",
    as: await p.key("write"),
    body: { language: "en", format: "flat-json", data: {}, dry_run: true },
  });
  assert.deepEqual([refused.status, refused.body.error.code], [403, "forbidden"]);
});

test("deleting several keys takes the named ones of one namespace, with one webhook", async () => {
  const p = await project("sync-delete", { en: { a: "A", b: "B", c: "C" }, vi: { a: "Một", b: "Hai" } });
  await p.load("en", { a: "Another A" }, { namespace: "other" });
  const events = [];
  const receiver = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      events.push(JSON.parse(body));
      res.end("ok");
    });
  });
  await new Promise((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${receiver.address().port}/hook`;
    await ok(`${p.at}/webhooks`, { method: "POST", body: { url, events: ["key.deleted"] } });
    const send = (body, as) => api(`${p.at}/keys`, { method: "DELETE", body, as });

    const res = await send({ keys: ["b", "a", "nope", "a"] }, await p.key("write"));
    assert.deepEqual([res.status, res.body], [200, { namespace: "default", deleted: ["a", "b"] }]);
    const left = await p.all();
    assert.deepEqual(left.keys.map((k) => [k.namespace, k.key]), [["default", "c"], ["other", "a"]]);
    assert.deepEqual([left.en, left.vi, await p.texts("en", "other")], [{ c: "C" }, {}, { a: "Another A" }]);
    // the key of the same name that comes later starts without the old one's texts and history
    await p.load("en", { a: "New A" });
    assert.deepEqual(await p.texts("vi"), {});
    assert.equal((await p.history("a", "en")).length, 1);

    // sent again, there is nothing to delete and nothing to announce
    assert.deepEqual((await send({ keys: ["b"] })).body, { namespace: "default", deleted: [] });
    assert.deepEqual((await send({ namespace: "other", keys: ["a"] })).body, { namespace: "other", deleted: ["a"] });
    for (let i = 0; i < 80 && events.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(
      events.map((e) => [e.event, e.project, e.data]).sort((x, y) => x[2].namespace.localeCompare(y[2].namespace)),
      [
        ["key.deleted", "sync-delete", { namespace: "default", keys: ["a", "b"] }],
        ["key.deleted", "sync-delete", { namespace: "other", keys: ["a"] }],
      ],
    );

    const before = await p.all();
    for (const body of [{}, { keys: [] }, { keys: "a" }, { keys: ["a", 1] }, { keys: [""] }, { keys: ["x".repeat(501)] }, { keys: Array(501).fill("a") }]) {
      const bad = await send(body);
      assert.deepEqual([bad.status, bad.body.error.details], [400, { field: "keys" }], JSON.stringify(body).slice(0, 60));
    }
    assert.equal((await send({ keys: ["a"] }, await p.key("read"))).status, 403);
    assert.deepEqual(await p.all(), before);
  } finally {
    receiver.close();
  }
});

test("push --missing keeps what translators changed and brings what the project lacks", async () => {
  const p = await project("sync-push", { en: { title: "Find a bus", cancel: "Cancel" }, vi: { title: "Tìm xe buýt (translator)", cancel: "Huỷ" } });
  const repo = repository(p, await p.key("read,write"));
  repo.write("en.json", { title: "Find a bus", cancel: "Cancel", save: "Save" });
  repo.write("vi.json", { title: "Tim xe", cancel: "Huỷ", save: "Lưu (developer)" });
  const pushed = await repo.json("push", "--missing");
  assert.deepEqual(
    pushed.results.map((r) => [r.language, r.created_keys, r.inserted, r.updated, r.unchanged, r.kept]),
    [["en", 1, 1, 0, 2, 0], ["vi", 0, 1, 0, 1, 1]],
  );
  assert.deepEqual(await p.texts("vi"), { cancel: "Huỷ", save: "Lưu (developer)", title: "Tìm xe buýt (translator)" });

  // a key that may only write can fill, too
  const writer = repository(p, await p.key("write"));
  writer.write("vi.json", { title: "Tim xe" });
  assert.match((await writer.run("push", "--missing")).stdout, /^vi: 1 entries, 0 new keys, 0 inserted, 0 updated, 0 unchanged, 1 kept$/m);
});

test("push --prune deletes what its dry run listed, and nothing in another namespace", async () => {
  const p = await project("sync-prune", { en: { title: "Find a bus", cancel: "Cancel", old: "Old" }, vi: { title: "Tìm xe", old: "Cũ" } });
  await p.load("en", { old: "Another old" }, { namespace: "other" });
  const repo = repository(p, await p.key("read,write"));
  repo.write("en.json", { title: "Find a bus", cancel: "Cancel", save: "Save" });
  // the Vietnamese file still has the key that went, and one that never was in English
  repo.write("vi.json", { title: "Tìm xe", old: "Cũ", save: "Lưu", stray: "Lạc" });

  const before = await p.all();
  const seen = await repo.json("push", "--prune", "--dry-run");
  assert.deepEqual([seen.dry_run, seen.pruned_keys], [true, ["old"]]);
  assert.deepEqual(await p.all(), before, "a dry run changes nothing");
  const shown = await repo.run("push", "--prune", "--dry-run");
  assert.equal(
    shown.stdout,
    "en: 3 entries, 1 new keys, 1 inserted, 0 updated, 2 unchanged\n" +
      "vi: 4 entries, 0 new keys, 1 inserted, 0 updated, 2 unchanged, 1 skipped (not in en)\n" +
      "would delete 1 key not in en:\n  old\n" +
      "dry run: nothing was changed\n",
  );

  const pushed = await repo.json("push", "--prune");
  assert.deepEqual([pushed.dry_run, pushed.pruned_keys], [undefined, ["old"]]);
  const after = await p.all();
  assert.deepEqual(after.keys.map((k) => [k.namespace, k.key]), [["default", "cancel"], ["default", "save"], ["default", "title"], ["other", "old"]]);
  assert.deepEqual(after.vi, { save: "Lưu", title: "Tìm xe" });

  // once in step, there is nothing to delete
  const same = await repo.run("push", "--prune");
  assert.match(same.stdout, /^deleted no keys$/m);
  assert.deepEqual(await p.all(), after);
});

test("a dry run counts what the push then does, whatever the switches", async () => {
  for (const [i, switches] of [[], ["--missing"], ["--prune"], ["--missing", "--prune"]].entries()) {
    const p = await project(`sync-count-${i}`, { en: { a: "A", b: "B", c: "C", d: "D", old: "Old" }, vi: { a: "Một", b: "", old: "Cũ" } });
    const repo = repository(p, await p.key("read,write"));
    repo.write("en.json", { a: "A", b: "B changed", c: "", d: "D", new1: "New", new2: "New" });
    repo.write("vi.json", { a: "Một khác", b: "Hai", old: "Cũ khác", new1: "Mới", stray: "Lạc" });
    const seen = await repo.json("push", ...switches, "--dry-run");
    const done = await repo.json("push", ...switches);
    const counts = (answer) => answer.results.map(({ dry_run, ...rest }) => rest);
    assert.deepEqual(counts(seen), counts(done), switches.join(" "));
    assert.deepEqual(seen.pruned_keys, done.pruned_keys);
  }
});

test("push --prune stops before it writes when the source file looks wrong", async () => {
  const p = await project("sync-guard", { en: { a: "A", b: "B", c: "C" }, vi: { a: "Một" } });
  const repo = repository(p, await p.key("read,write"));
  const before = await p.all();

  repo.write("vi.json", { a: "Một mới" });
  assert.match((await repo.fails(2, "push", "--prune")).message, /compares with the file of the base language \(en\)/);

  repo.write("en.json", {});
  assert.equal((await repo.fails(1, "push", "--prune")).code, "empty_source");
  assert.equal((await repo.fails(1, "push", "--prune", "--force")).code, "empty_source", "--force does not empty a project");

  repo.write("en.json", { a: "A changed" });
  const stopped = await repo.fails(1, "push", "--prune");
  assert.equal(stopped.code, "prune_needs_force");
  assert.match(stopped.message, /^2 keys of 3 in 'default' are not in locales\/en\.json/);
  assert.deepEqual(await p.all(), before);
  // a dry run still shows them, and says what they need
  const seen = await repo.run("push", "--prune", "--dry-run");
  assert.equal(seen.status, 0);
  assert.match(seen.stdout, /would delete 2 keys not in en:\n {2}b\n {2}c\n/);
  assert.match(seen.stderr, /only with --force/);

  // a file that cannot be read stops the push before the one in front of it is sent
  repo.write("vi.json", "{ not json");
  assert.equal((await repo.fails(1, "push", "--prune", "--force")).code, "invalid_file");
  assert.deepEqual(await p.all(), before);

  repo.write("vi.json", { a: "Một mới" });
  assert.deepEqual((await repo.json("push", "--prune", "--force")).pruned_keys, ["b", "c"]);
  assert.deepEqual((await p.all()).en, { a: "A changed" });

  // reading the project is part of pruning
  const writer = repository(p, await p.key("write"));
  writer.write("en.json", { a: "A" });
  assert.equal((await writer.fails(1, "push", "--prune")).code, "forbidden");
});

test("push refuses what it does not know, so a mistyped --dry-run does not push", async () => {
  const p = await project("sync-flags", { en: { a: "A", b: "B" } });
  const repo = repository(p, await p.key("read,write"));
  repo.write("en.json", { a: "Changed" });
  const before = await p.all();
  for (const args of [["--dryrun"], ["--dry_run"], ["-dry-run"], ["--dry-run=false"], ["--missing=no"], ["--force"], ["--missing", "locales/en.json"]]) {
    await repo.fails(2, "push", ...args);
  }
  assert.deepEqual(await p.all(), before);
  // the switches mean nothing to other commands, which say so instead of ignoring them
  for (const args of [["pull", "--dry-run"], ["translate", "--lang", "en", "--dry-run"], ["set", "a", "--lang", "en", "--text", "x", "--missing"]]) {
    assert.match((await repo.fails(2, ...args)).message, /goes with push$/);
  }
  assert.deepEqual(await p.all(), before);
});

test("an instance from before these switches is not pushed to with them", async () => {
  const asked = [];
  const older = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/health") return res.end(JSON.stringify({ ok: true, version: "0.2.0" }));
    if (req.url.endsWith("/languages")) return res.end(JSON.stringify({ data: [{ tag: "en", is_base: true }] }));
    res.end(JSON.stringify({ language: "en", namespace: "default", total_entries: 1, created_keys: 0, inserted: 0, updated: 1, unchanged: 0 }));
  });
  await new Promise((resolve) => older.listen(0, "127.0.0.1", resolve));
  try {
    const repo = repository({ slug: "elsewhere" }, "a-test-key", `http://127.0.0.1:${older.address().port}`);
    repo.write("en.json", { a: "A" });
    for (const args of [["--missing"], ["--prune"], ["--dry-run"]]) {
      const error = await repo.fails(1, "push", ...args);
      assert.equal(error.code, "instance_outdated");
      assert.match(error.message, /needs locodeck 0\.3\.0 or newer, and .* runs 0\.2\.0/);
    }
    assert.deepEqual([...new Set(asked)], ["GET /v1/health"], "nothing was sent");
    // a plain push works there as before
    assert.equal((await repo.json("push")).results[0].updated, 1);
  } finally {
    older.close();
  }
});

// The workflow file in the docs and the scripts its steps run, in order.
function docsWorkflow() {
  const page = readFileSync(new URL("../site/docs/github-actions.md", import.meta.url), "utf8");
  const yaml = /```yaml\n(# \.github\/workflows\/translations\.yml\n[\s\S]*?)```/.exec(page)[1];
  const scripts = [...yaml.matchAll(/^( +)run: \|\n((?:\1 {2}.*\n)+)/gm)].map(([, indent, body]) => body.replaceAll(new RegExp(`^${indent} {2}`, "gm"), ""));
  return { yaml, scripts };
}

test("the GitHub Action in the docs keeps translators' work, brings developers' strings and drops dead keys", async () => {
  const { yaml, scripts } = docsWorkflow();
  assert.equal(scripts.length, 3);
  const vars = [.../^env:\n((?: {2}.*\n)+)/m.exec(yaml)[1].matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
  assert.deepEqual(vars, ["LOCODECK_BASE_URL", "LOCODECK_PROJECT", "LOCODECK_API_KEY"]);

  const p = await project("sync-action");
  const home = mkdtempSync(join(tmpdir(), "locodeck-action-"));
  const at = (...path) => join(home, ...path);
  const git = async (cwd, ...args) => {
    const env = { ...process.env, HOME: home };
    const res = await start("git", ["-c", "user.name=Dev", "-c", "user.email=dev@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, env });
    assert.equal(res.status, 0, `git ${args.join(" ")}: ${res.stderr}`);
    return res.stdout;
  };
  // GitHub: the repository, and a gh that notes the pull requests it is asked to open
  mkdirSync(at("bin"));
  writeFileSync(
    at("bin", "gh"),
    `#!/bin/sh\nif [ "$1 $2" = "pr list" ]; then [ -f "${at("open")}" ] && echo 7; exit 0; fi\necho "$*" >> "${at("asked")}"\ntouch "${at("open")}"\n`,
  );
  chmodSync(at("bin", "gh"), 0o755);
  const asked = () => (existsSync(at("asked")) ? readFileSync(at("asked"), "utf8").trim().split("\n") : []);
  await git(home, "init", "--quiet", "--bare", "github.git");
  await git(home, "clone", "--quiet", at("github.git"), "dev");
  mkdirSync(at("dev", "locales"));
  const commit = async (files, message) => {
    for (const [name, data] of Object.entries(files)) writeFileSync(at("dev", "locales", name), JSON.stringify(data, null, 2) + "\n");
    await git(at("dev"), "add", "--all");
    await git(at("dev"), "commit", "--quiet", "--message", message);
    await git(at("dev"), "push", "--quiet", "origin", "HEAD:refs/heads/main");
  };

  // One run: a fresh runner that checks out main and runs the steps as GitHub does.
  let runs = 0;
  const credential = await p.key("read,write");
  const run = async () => {
    const runner = at(`runner-${++runs}`);
    mkdirSync(runner);
    await git(runner, "clone", "--quiet", "--branch", "main", at("github.git"), "work");
    const paths = join(runner, "path");
    writeFileSync(paths, "");
    const env = { ...process.env, HOME: runner, GITHUB_PATH: paths, LOCODECK_BASE_URL: BASE, LOCODECK_PROJECT: p.slug, LOCODECK_API_KEY: credential };
    let log = "";
    for (const script of scripts) {
      const added = readFileSync(paths, "utf8").split("\n").filter(Boolean);
      const PATH = [...added, at("bin"), env.PATH].join(":");
      const res = await start("bash", ["-e", "-c", script], { cwd: join(runner, "work"), env: { ...env, PATH } });
      assert.equal(res.status, 0, `${script}\n${res.stdout}${res.stderr}`);
      log += res.stdout;
    }
    return log;
  };
  const proposed = async (file) => JSON.parse(await git(at("github.git"), "show", `locodeck-translations:locales/${file}`));

  // the first run brings an empty project everything, and finds nothing to propose
  await commit({ "en.json": { cancel: "Cancel", old: "Old", title: "Find a bus" }, "vi.json": { cancel: "Huỷ", old: "Cũ", title: "Tim xe" } }, "Start");
  await run();
  assert.deepEqual(await p.texts("vi"), { cancel: "Huỷ", old: "Cũ", title: "Tim xe" });
  assert.deepEqual(asked(), []);

  // a translator fixes a text in locodeck, while a developer adds a string, changes an English text
  // and removes a string from the English file only
  await ok(`${p.at}/translations`, { method: "PUT", body: { key: "title", language: "vi", text: "Tìm xe buýt" } });
  await commit({ "en.json": { cancel: "Dismiss", save: "Save", title: "Find a bus" }, "vi.json": { cancel: "Huỷ", old: "Cũ", save: "Lưu", title: "Tim xe" } }, "Change strings");
  assert.match(await run(), /^deleted 1 key not in en:\n {2}old$/m);
  assert.deepEqual(await p.texts("en"), { cancel: "Dismiss", save: "Save", title: "Find a bus" });
  assert.deepEqual(await p.texts("vi"), { cancel: "Huỷ", save: "Lưu", title: "Tìm xe buýt" });
  assert.deepEqual(await proposed("en.json"), await p.texts("en"));
  assert.deepEqual(await proposed("vi.json"), await p.texts("vi"));
  assert.deepEqual(asked(), ["pr create --base main --head locodeck-translations --title Update translations --body Translations from locodeck."]);

  // with that pull request open, more work goes into it
  await ok(`${p.at}/translations`, { method: "PUT", body: { key: "save", language: "vi", text: "Lưu lại" } });
  await run();
  assert.equal((await proposed("vi.json")).save, "Lưu lại");
  assert.equal(asked().length, 1);

  // once it is merged both sides agree, and a run changes nothing
  await git(at("dev"), "fetch", "--quiet", "origin");
  await git(at("dev"), "merge", "--quiet", "--no-edit", "origin/locodeck-translations");
  await git(at("dev"), "push", "--quiet", "origin", "HEAD:refs/heads/main");
  const before = [await p.all(), await git(at("github.git"), "rev-parse", "locodeck-translations")];
  assert.match(await run(), /^deleted no keys$/m);
  assert.deepEqual([await p.all(), await git(at("github.git"), "rev-parse", "locodeck-translations")], before);
});
