// Keeping a repository's files and a project in step without losing either side's work: the options
// of an import, deleting named keys, and push --missing, --prune and --dry-run of the CLI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    format: "flat-json",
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
    format: "flat-json",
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
    format: "flat-json",
    dry_run: true,
    file_languages: null,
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
    const { operation, ...deletion } = res.body;
    assert.deepEqual([res.status, deletion, typeof operation], [200, { namespace: "default", deleted: ["a", "b"] }, "string"]);
    const left = await p.all();
    assert.deepEqual(left.keys.map((k) => [k.namespace, k.key]), [["default", "c"], ["other", "a"]]);
    assert.deepEqual([left.en, left.vi, await p.texts("en", "other")], [{ c: "C" }, {}, { a: "Another A" }]);
    // the key of the same name that comes later starts without the old one's texts and history
    await p.load("en", { a: "New A" });
    assert.deepEqual(await p.texts("vi"), {});
    assert.equal((await p.history("a", "en")).length, 1);

    // sent again, there is nothing to delete and nothing to announce
    assert.deepEqual((await send({ keys: ["b"] })).body, { namespace: "default", deleted: [], operation: null });
    assert.deepEqual((await send({ namespace: "other", keys: ["a"] })).body.deleted, ["a"]);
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

test("push --prune keeps the key that an entry with a context had before", async () => {
  // as an earlier version stored the file below: without its contexts
  const p = await project("sync-context", { en: { Open: "Open", Home: "Home", old: "Old" }, vi: { Open: "Mở", Home: "Nhà", old: "Cũ" } });
  const repo = repository(p, await p.key("read,write"));
  repo.write("en.po", 'msgctxt "menu"\nmsgid "Open"\nmsgstr "Open"\n\nmsgid "Home"\nmsgstr "Home"\n');
  const pushed = await repo.json("push", "--missing", "--prune");
  assert.deepEqual(pushed.pruned_keys, ["old"]);
  const after = await p.all();
  assert.deepEqual(after.keys.map((k) => k.key).sort(), ["Home", "Open", "menu␄Open"].sort());
  assert.deepEqual(after.vi, { Home: "Nhà", Open: "Mở" });

  // the way to the new key: the old one goes from the project before a pull adds it to the files
  await p.load("vi", { "menu␄Open": "Mở" });
  await ok(`${p.at}/keys/Open`, { method: "DELETE" });
  await repo.json("pull", "--format", "po");
  assert.deepEqual((await repo.json("push", "--missing", "--prune")).pruned_keys, []);
  const moved = await p.all();
  assert.deepEqual(moved.keys.map((k) => k.key).sort(), ["Home", "menu␄Open"].sort());
  assert.deepEqual(moved.vi, { Home: "Nhà", "menu␄Open": "Mở" });
});

test("push --prune says that the strings are in the trash, and one undo brings all of them back", async () => {
  const old = Object.fromEntries(Array.from({ length: 620 }, (_, i) => [`old_${String(i).padStart(3, "0")}`, `Old ${i}`]));
  const p = await project("sync-prune-undo", { en: { title: "Find a bus", ...old }, vi: { title: "Tìm xe", old_000: "Cũ" } });
  const repo = repository(p, await p.key("read,write"));
  repo.write("en.json", { title: "Find a bus" });
  const pushed = await repo.run("push", "--prune", "--force");
  assert.equal(pushed.status, 0, pushed.stderr);
  const said = /deleted 620 keys not in en:\n[\s\S]*\nthey stay in the trash for 30 days\. To undo it within 24 hours: locodeck undo (\S+)\n$/.exec(pushed.stdout);
  assert.ok(said, pushed.stdout.slice(-300));
  assert.deepEqual(await p.texts("en"), { title: "Find a bus" });
  assert.equal((await ok(`${p.at}/trash`)).total, 620);
  // more than one request deletes, and still one operation
  assert.deepEqual((await ok(`${p.at}/operations`)).data.map((o) => [o.id, o.changed]), [[said[1], 620]]);
  assert.equal((await repo.json("undo", said[1])).undone, 620);
  assert.deepEqual([await p.texts("en"), await p.texts("vi")], [{ title: "Find a bus", ...old }, { title: "Tìm xe", old_000: "Cũ" }]);

  const { pruned_keys, operation } = await repo.json("push", "--prune", "--force");
  assert.deepEqual([pruned_keys.length, typeof operation], [620, "string"]);
});

test("push --prune deletes on an instance from before the trash as it did", async () => {
  const asked = [];
  const older = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    if (req.method !== "GET") asked.push([req.method, req.url.split("/").at(-1), JSON.parse(body).keys]);
    const counts = { language: "en", namespace: "default", total_entries: 3, created_keys: 0, inserted: 0, updated: 0, unchanged: 3 };
    const answer = {
      "/v1/health": { ok: true, version: "0.7.0" },
      "GET languages": { data: [{ tag: "en", is_base: true }] },
      "POST import": { ...counts, new_keys: [], absent_keys: ["old"] },
      "DELETE keys": { namespace: "default", deleted: ["old"] },
    };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(answer[req.url] ?? answer[`${req.method} ${req.url.split("/").at(-1)}`]));
  });
  await new Promise((resolve) => older.listen(0, "127.0.0.1", resolve));
  try {
    const repo = repository({ slug: "elsewhere" }, "a-test-key", `http://127.0.0.1:${older.address().port}`);
    repo.write("en.json", { a: "A", b: "B", c: "C" });
    const pushed = await repo.json("push", "--prune");
    assert.deepEqual([pushed.pruned_keys, pushed.operation], [["old"], undefined]);
    assert.deepEqual(asked.at(-1), ["DELETE", "keys", ["old"]]);
    asked.length = 0;
    // what that instance would ignore is not sent
    for (const args of [["push", "--tag", "x"], ["pull", "--tag", "x"], ["pull", "--state", "reviewed"]]) assert.equal((await repo.fails(1, ...args)).code, "instance_outdated", args.join(" "));
    assert.deepEqual(asked, []);
  } finally {
    older.close();
  }
});

test("push --tag tags the strings it creates, and pull --tag and --state write only what fits", async () => {
  const p = await project("sync-tags", { en: { title: "Find a bus" }, vi: { title: "Tìm xe" } });
  const repo = repository(p, await p.key("read,write"));
  repo.write("en.json", { title: "Find a bus", save: "Save", cancel: "Cancel" });
  repo.write("vi.json", { title: "Tìm xe", save: "Lưu", cancel: "Hủy" });
  const pushed = await repo.json("push", "--tag", "release-2, ios");
  assert.equal(pushed.results[0].created_keys, 2);
  const tags = async () => Object.fromEntries((await ok(`${p.at}/keys`)).data.map((k) => [k.key, k.tags]));
  assert.deepEqual(await tags(), { cancel: ["ios", "release-2"], save: ["ios", "release-2"], title: [] });
  assert.match((await repo.fails(1, "push", "--tag", "release-*")).message, /asterisk/);

  await ok(`${p.at}/translations/review`, { method: "POST", body: { key: "save", language: "vi", action: "approve" } });
  await ok(`${p.at}/translations/review`, { method: "POST", body: { key: "title", language: "vi", action: "approve" } });
  // a new file has what fits alone
  const fresh = async (...filter) => {
    await repo.json("pull", "--lang", "vi", "--file", join("locales", "new.json"), ...filter);
    const texts = repo.read("new.json");
    rmSync(join(repo.cwd, "locales", "new.json"));
    return texts;
  };
  assert.deepEqual(await fresh("--tag", "release-*"), { cancel: "Hủy", save: "Lưu" });
  assert.deepEqual(await fresh("--state", "reviewed"), { save: "Lưu", title: "Tìm xe" });
  assert.deepEqual(await fresh("--tag", "-ios", "--state", "reviewed"), { title: "Tìm xe" });
  // in one that is there, a text that the project has in another state goes, and a string without the tag stays
  repo.write("vi.json", { title: "Cũ", save: "Cũ", cancel: "Cũ" });
  await repo.json("pull", "--lang", "vi", "--tag", "release-*");
  assert.deepEqual(repo.read("vi.json"), { title: "Cũ", save: "Lưu", cancel: "Hủy" });
  await repo.json("pull", "--lang", "vi", "--state", "reviewed");
  assert.deepEqual(repo.read("vi.json"), { title: "Tìm xe", save: "Lưu" });
  assert.equal((await repo.fails(1, "pull", "--state", "done")).code, "validation");
});

test("pull --state leaves the file of the base language alone unless --lang names it", async () => {
  const p = await project("sync-state-base", { en: { title: "Find a bus" }, vi: { title: "Tìm xe" } });
  await ok(`${p.at}/translations/review`, { method: "POST", body: { key: "title", language: "vi", action: "approve" } });
  const repo = repository(p, await p.key("read"));
  repo.write("en.json", { title: "Find a bus" });
  const res = await repo.json("pull", "--state", "reviewed");
  assert.deepEqual(res.written.map((w) => w.language), ["vi"]);
  assert.deepEqual(res.skipped, [{ language: "en", file: join("locales", "en.json"), reason: "base_language" }]);
  assert.deepEqual([repo.read("en.json"), repo.read("vi.json")], [{ title: "Find a bus" }, { title: "Tìm xe" }]);
  const said = await repo.run("pull", "--state", "reviewed");
  assert.match(said.stderr, /^note: locales\/en\.json is left alone, .*--lang en to write it\n$/);
  assert.doesNotMatch(said.stdout, /en\.json/);
  // named, it is written, and without --state it always was
  const named = await repo.json("pull", "--state", "reviewed", "--lang", "en");
  assert.deepEqual([named.skipped, named.written.map((w) => w.language)], [undefined, ["en"]]);
  repo.write("en.json", { title: "Old title" });
  assert.deepEqual((await repo.json("pull")).written.map((w) => w.language).sort(), ["en", "vi"]);
  assert.deepEqual(repo.read("en.json"), { title: "Find a bus" });

  // the files of an app go the same way
  const dir = join(repo.cwd, "lib", "l10n");
  mkdirSync(dir, { recursive: true });
  const old = JSON.stringify({ "@@locale": "en", title: "Old title" });
  writeFileSync(join(dir, "app_en.arb"), old);
  const app = await repo.json("pull", "--format", "arb", "--state", "translated,reviewed");
  assert.deepEqual([app.written.map((w) => w.language), app.skipped.map((s) => s.language)], [["vi"], ["en"]]);
  assert.equal(readFileSync(join(dir, "app_en.arb"), "utf8"), old);
  // a text in another state leaves its file, and one that the project does not know stays
  await ok(`${p.at}/translations/review`, { method: "POST", body: { key: "title", language: "vi", action: "reject" } });
  writeFileSync(join(dir, "app_vi.arb"), JSON.stringify({ "@@locale": "vi", title: "Tìm xe", own: "Riêng" }));
  await repo.json("pull", "--format", "arb", "--state", "reviewed");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "app_vi.arb"), "utf8")), { "@@locale": "vi", own: "Riêng" });
});

test("a pull that is mistyped, or whose tag no string has, writes no file", async () => {
  const p = await project("sync-mistyped-pull", { en: { title: "Find a bus" }, vi: { title: "Tìm xe" } });
  await ok(`${p.at}/keys/title`, { method: "PATCH", body: { tags: ["ios"] } });
  const repo = repository(p, await p.key("read"));
  repo.write("en.json", { title: "Mine" });
  for (const [args, message] of [
    [["--tagg", "ios"], /^pull has no --tagg/],
    [["--stat", "reviewed"], /^pull has no --stat/],
    [["--lang", "vi", "--lang", "ja"], /^--lang comes twice, .*--lang="vi,ja"$/],
  ]) assert.match((await repo.fails(2, "pull", ...args)).message, message);
  for (const format of ["json", "arb"]) {
    const none = await repo.fails(1, "pull", "--format", format, "--tag", "nobody");
    assert.deepEqual([none.code, none.message], ["not_found", `no string in 'default' of project '${p.slug}' fits --tag nobody: no file was written`]);
  }
  assert.equal((await repo.fails(1, "pull", "--tag", "ios", "--namespace", "web")).code, "not_found");
  assert.deepEqual(repo.read("en.json"), { title: "Mine" });
  assert.deepEqual([existsSync(join(repo.cwd, "locales", "vi.json")), existsSync(join(repo.cwd, "lib"))], [false, false]);
  assert.equal((await repo.json("pull", "--lang", "en", "--lang", "en", "--tag", "ios")).written.length, 1, "the same value twice is no other one");
  // as from `npm run pull -- --dir two`
  await repo.json("pull", "--dir", "one", "--lang", "en", "--dir", "two");
  assert.deepEqual([existsSync(join(repo.cwd, "one")), existsSync(join(repo.cwd, "two", "en.json"))], [false, true]);
});

test("a value of --tag or --state that says nothing is refused, and no file is touched", async () => {
  const p = await project("sync-empty-filter", { en: { title: "Find a bus" }, vi: { title: "Tìm xe" } });
  const repo = repository(p, await p.key("read,write"));
  repo.write("vi.json", { title: "Mine" });
  for (const args of [["pull", "--tag", ""], ["pull", "--tag", ","], ["pull", "--state", ""], ["pull", "--format", "arb", "--tag", ""], ["push", "--tag", ""]]) {
    assert.match((await repo.fails(2, ...args)).message, /^--(tag|state) needs a value$/, args.join(" "));
  }
  assert.deepEqual(repo.read("vi.json"), { title: "Mine" });
  assert.deepEqual((await ok(`${p.at}/translations?language=vi`)).data.map((row) => row.text), ["Tìm xe"]);
});

test("pull --tag changes what fits in the files of an app, and leaves the other texts there", async () => {
  const p = await project("sync-tags-arb", { en: { title: "Find a bus", save: "Save" }, vi: { title: "Tìm xe", save: "Lưu", later: "Để sau" } });
  await ok(`${p.at}/keys/save`, { method: "PATCH", body: { tags: ["ios"] } });
  const repo = repository(p, await p.key("read"));
  const dir = join(repo.cwd, "lib", "l10n");
  mkdirSync(dir, { recursive: true });
  const read = (tag) => JSON.parse(readFileSync(join(dir, `app_${tag}.arb`), "utf8"));
  writeFileSync(join(dir, "app_en.arb"), JSON.stringify({ "@@locale": "en", title: "Old title", save: "Old save" }));
  // the string `later` is in the project and not in the app's file of the base language
  writeFileSync(join(dir, "app_vi.arb"), JSON.stringify({ "@@locale": "vi", title: "Cũ", save: "Cũ", later: "Cũ" }));
  await repo.json("pull", "--format", "arb", "--tag", "ios");
  assert.deepEqual([read("en"), read("vi")], [
    { "@@locale": "en", title: "Old title", save: "Save" },
    { "@@locale": "vi", title: "Cũ", save: "Lưu", later: "Cũ" },
  ]);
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
  // the switches mean nothing to most other commands, which say so instead of ignoring them
  for (const args of [["pull", "--dry-run"], ["translate", "--lang", "en", "--dry-run"], ["set", "a", "--lang", "en", "--text", "x", "--missing"]]) {
    assert.match((await repo.fails(2, ...args)).message, /goes with push and bulk$/);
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

// ---------- files with more strings than one import takes ----------

const range = (n) => Array.from({ length: n }, (_, i) => i);

// An account writes so many rows a day, which one of these tests uses a good part of: each has its own.
async function ownAccount(name, run) {
  const signup = await api("/v1/auth/signup", { method: "POST", as: null, body: { email: `sync-${name}@example.com`, password: "password123", name } });
  assert.equal(signup.status, 201);
  const shared = token;
  token = signup.body.token;
  try {
    await run();
  } finally {
    token = shared;
  }
}

test("push sends a file of more than 500 strings in parts, and answers as for one", () => ownAccount("parts", async () => {
  const p = await project("sync-parts", { en: { old: "Old", "list.k0000": "Before" }, vi: { "list.k0000": "Trước" } });
  const repo = repository(p, await p.key("read,write"));
  const list = Object.fromEntries(range(2500).map((i) => [`k${String(i).padStart(4, "0")}`, `Text ${i}`]));
  // the same key twice, far apart: the last one counts, as in a file that goes up in one piece
  repo.write("en.json", { "same.key": "First", list, same: { key: "Last" } });
  repo.write("vi.json", { list: { k0000: "Một", k2499: "Cuối" }, stray: "Lạc" });
  const en = { ...Object.fromEntries(Object.entries(list).map(([key, text]) => [`list.${key}`, text])), "same.key": "Last" };

  // each part alone would call the keys of the others absent
  const seen = await repo.json("push", "--prune", "--dry-run");
  assert.deepEqual(seen.pruned_keys, ["old"]);
  assert.deepEqual(await p.texts("en"), { "list.k0000": "Before", old: "Old" }, "a dry run changes nothing");
  const done = await repo.json("push", "--prune");
  assert.deepEqual(done.results.map(({ dry_run, ...rest }) => rest), seen.results.map(({ dry_run, ...rest }) => rest));
  const counts = { total_entries: 2501, created_keys: 2500, inserted: 2500, updated: 1, unchanged: 0 };
  assert.deepEqual(done.results[0], { language: "en", file: join("locales", "en.json"), namespace: "default", ...counts, format: "json" });
  assert.deepEqual(done.pruned_keys, ["old"]);
  assert.deepEqual(await p.texts("en"), en);
  assert.deepEqual(await p.texts("vi"), { "list.k0000": "Một", "list.k2499": "Cuối" });
  assert.equal((await p.history("same.key", "en")).length, 1, "the text that does not count was never written");

  const again = await repo.run("push");
  assert.match(again.stdout, /^en: 2501 entries, 0 new keys, 0 inserted, 0 updated, 2501 unchanged$/m);
  assert.match(again.stderr, /^note: locales\/en\.json has more than 500 strings, so it goes up in 6 parts$/m);
}));

// 2,100 strings of each format with what makes a file hard to cut, and the texts the project then has
const many = Object.fromEntries(range(2100).map((i) => [`key_${i}`, `Text ${i}`]));
const each = (line) => Object.entries(many).map(([key, text]) => line(key, text)).join("");
const LARGE = {
  csv: {
    file: "en.csv",
    data: `key,text\r\ntwice,First\r\n"a ""b"", c","One,\r\n\r\n""two"""\r\n${each((key, text) => `${key},${text}\r\n`)}\r\nno text\r\ntwice,Last`,
    texts: { ...many, twice: "Last", 'a "b", c': 'One,\r\n\r\n"two"' },
    left_out: [
      { key: "no text", language: "en", reason: "is not translated" },
      { key: "twice", language: "en", reason: "is in more than one row, and the last one counts" },
    ],
  },
  po: {
    file: "en.po",
    data:
      '# Translators\nmsgid ""\nmsgstr ""\n"Language: en\\n"\n\nmsgid "twice"\nmsgstr "First"\n' +
      // an empty line in an entry, and one between a flag and its entry
      '\nmsgid "apart"\n\nmsgstr "Apart"\n\n#, fuzzy\n\nmsgid "guess"\nmsgstr "A guess"\n' +
      // no blank line between the entries: a comment, a context or a msgid starts the next one
      each((key, text) => `#: src/${key}.c\nmsgid ""\n"${key}"\nmsgstr "Text "\n"${text.slice(5)}"\n`) +
      'msgctxt "menu"\nmsgid "twice"\nmsgstr "Last"\n\n#~ msgid "gone"\n#~ msgstr "Gone"\n',
    texts: { ...many, twice: "First", apart: "Apart", "menu\u2404twice": "Last" },
    left_out: [{ key: "guess", language: "en", reason: "is marked fuzzy" }],
  },
  xliff: {
    file: "en.xlf",
    data:
      '<?xml version="1.0"?>\n<xliff version="1.2">\n<file original="a"><header><note>one > two</note></header><body>\n' +
      '<trans-unit id="twice"><source>First</source></trans-unit>\n<!-- one text a unit -->\n' +
      each((key, text) => `<trans-unit note="id='x' > y" id="${key}"><source>S</source><target>${text}</target></trans-unit>\n`) +
      '</body></file>\n<file original="b"><body><group><trans-unit id="a&amp;b"><target>One &lt; two</target></trans-unit>\n' +
      '<trans-unit id="twice"><source>Last</source></trans-unit></group></body></file>\n</xliff>\n',
    texts: { ...many, twice: "Last", "a&b": "One < two" },
  },
  "android-xml": {
    file: "values/strings.xml",
    data:
      '<resources>\n    <!-- <string name="no">No</string> -->\n    <string name="tip" product="tv">x</string>\n    <string name="tip">y</string>\n' +
      '    <string name="html"><![CDATA[Hi </string> there]]></string>\n    <style name="S"><item name="size">1</item></style>\n' +
      each((key, text) => `    <string name="${key}">${text}</string>\n`) +
      '    <string name="own" translatable="false">Own</string>\n    <item type="string" name="odd">Odd</item>\n' +
      '    <string-array name="days"><item>Mon</item><item>Tue</item></string-array>\n' +
      '    <plurals name="buses"><item quantity="one">%d bus</item><item quantity="other">%d buses</item></plurals>\n</resources>\n',
    texts: {
      ...many,
      html: "Hi &lt;/string> there",
      odd: "Odd",
      "days[0]": "Mon",
      "days[1]": "Tue",
      buses: "{count, plural, one {%d bus} other {%d buses}}",
    },
    left_out: [{ key: "tip", language: "en", reason: "differs by product" }],
  },
  "ios-strings": {
    file: "en.lproj/Localizable.strings",
    data: `/* "a" = "b"; */\ntwice = "First";\nlist = ( "x;", { a = "b;"; } );\n"quote \\" ; // no" = 'It\\'s; so';\n${each((key, text) => `// ${key};\n"${key}" = "${text}";\n`)}short;\n"twice" = "Last";\n`,
    texts: { ...many, twice: "Last", 'quote " ; // no': "It's; so", short: "short" },
    left_out: [{ key: "list", language: "en", reason: "is not plain text" }],
  },
  xcstrings: {
    file: "Localizable.xcstrings",
    data: JSON.stringify({
      sourceLanguage: "en",
      strings: {
        ...Object.fromEntries(Object.entries(many).map(([key, text]) => [key, { localizations: { en: { stringUnit: { state: "translated", value: text } } } }])),
        "Its own key": { localizations: { vi: { stringUnit: { state: "translated", value: "Khoá" } } } },
      },
      version: "1.0",
    }),
    texts: { ...many, "Its own key": "Its own key" },
    vi: { "Its own key": "Khoá" },
  },
  arb: {
    file: "app_en.arb",
    data: JSON.stringify({ "@@locale": "en", ...Object.fromEntries(Object.entries(many).flatMap(([key, text]) => [[key, text], [`@${key}`, { description: `About ${key}` }]])), list: 1 }),
    texts: many,
    left_out: [{ key: "list", language: "en", reason: "is not a text" }],
  },
};

for (const [format, { file, data, texts, vi = {}, left_out = [] }] of Object.entries(LARGE)) {
  test(`push sends a large ${format} file in parts that hold what the whole file does`, () => ownAccount(format, async () => {
    const before = { old: "Old", twice: "Before", list: "Before", tip: "Before" };
    const p = await project(`sync-large-${format}`, { en: before });
    const repo = repository(p, await p.key("read,write"));
    mkdirSync(join(repo.cwd, "app", file, ".."), { recursive: true });
    writeFileSync(join(repo.cwd, "app", file), data);
    const push = (...switches) => repo.json("push", "--format", format, "--dir", "app", ...switches);

    // a key that the file has in a form the project cannot take is not absent from it
    const absent = Object.keys(before).filter((key) => !(key in texts) && !left_out.some((s) => s.key === key));
    const seen = await push("--prune", "--dry-run");
    assert.deepEqual(seen.pruned_keys, absent.sort());

    const [first] = (await push()).results;
    const total = Object.keys(texts).length;
    assert.deepEqual([first.total_entries, first.created_keys + first.updated, first.left_out ?? []], [total, total, left_out]);
    assert.deepEqual([seen.results[0].created_keys, seen.results[0].updated], [first.created_keys, first.updated]);
    assert.deepEqual(await p.texts("en"), { ...before, ...texts });
    assert.deepEqual(await p.texts("vi"), vi);
    assert.equal((await push()).results[0].unchanged, total);
  }));
}

// An instance that answers each import with what `answer` gives for its number and body. The first question for its
// languages gets `first`, if there is one.
async function importing(answer, { first = null, version = "0.5.0" } = {}) {
  const parts = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/health") return res.end(JSON.stringify({ ok: true, version }));
      if (req.url.endsWith("/languages") && first) {
        const { status, headers, body: said } = first;
        first = null;
        return res.writeHead(status, headers).end(JSON.stringify(said));
      }
      if (req.url.endsWith("/languages")) return res.end(JSON.stringify({ data: [{ tag: "en", is_base: true }] }));
      const sent = JSON.parse(body);
      const { status = 200, headers = {}, ...rest } = answer(parts.push(sent), sent);
      res.writeHead(status, headers);
      res.end(JSON.stringify(rest.body));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { parts, base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

const counted = (total_entries, more = {}) => ({ language: "en", namespace: "default", total_entries, created_keys: total_entries, inserted: total_entries, updated: 0, unchanged: 0, ...more });

const refused = (status, code, message) => ({ status, headers: { "retry-after": "1" }, body: { error: { code, message, details: { retry_after: 1 } } } });

test("a push waits for a database that has too much to do, and stops when that does not end", async () => {
  let busy = [1, 3];
  const instance = await importing((n, { data }) => (busy.includes(n) ? refused(503, "overloaded", "The database has too much to do at the moment.") : { body: counted(Object.keys(data).length) }));
  try {
    const repo = repository({ slug: "elsewhere" }, "a-test-key", instance.base);
    repo.write("en.json", Object.fromEntries(range(600).map((i) => [`k${i}`, "x"])));
    const pushed = await repo.run("push");
    assert.equal(pushed.status, 0, pushed.stderr);
    assert.match(pushed.stdout, /^en: 600 entries, 600 new keys/m);
    assert.equal(pushed.stderr.match(new RegExp(`^note: ${instance.base} has too much to do; retrying in 1s$`, "gm")).length, 2);
    assert.deepEqual(instance.parts.map(({ data }) => Object.keys(data).length), [500, 500, 100, 100]);

    instance.parts.length = 0;
    busy = range(20);
    repo.write("en.json", { a: "x" });
    assert.equal((await repo.fails(1, "push")).code, "overloaded");
    assert.equal(instance.parts.length, 6, "it tries five times more");
  } finally {
    instance.close();
  }
});

test("a pull waits for a database that has too much to do", async () => {
  const instance = await importing((n) => (n === 1 ? refused(503, "overloaded", "The database has too much to do at the moment.") : { body: { language: "en", format: "json", total_entries: 1, left_out: [], data: '{"a":"x"}' } }), { version: "0.15.0" });
  try {
    const pulled = await repository({ slug: "elsewhere" }, "a-test-key", instance.base).run("pull");
    assert.equal(pulled.status, 0, pulled.stderr);
    assert.match(pulled.stderr, /has too much to do; retrying in 1s/);
    assert.equal(instance.parts.length, 2);
  } finally {
    instance.close();
  }
});

test("a push that has to wait for the languages of the project still looks at them before it sends anything", async () => {
  const instance = await importing((n, { data }) => ({ body: counted(Object.keys(data).length) }), { first: refused(503, "overloaded", "The database has too much to do") });
  try {
    const repo = repository({ slug: "elsewhere" }, "a-test-key", instance.base);
    repo.write("en.json", { a: "x" });
    repo.write("fr.json", { a: "x" });
    const pushed = await repo.run("push");
    assert.equal(pushed.status, 1);
    assert.match(pushed.stderr, /has too much to do; retrying in 1s\n[\s\S]*not in project 'elsewhere': fr/);
    assert.equal(instance.parts.length, 0);
  } finally {
    instance.close();
  }
});

test("the note about parts goes by what the instance takes, and a dry run has none", async () => {
  // as instances before 0.15.1 cut a file
  const total = 4100;
  const instance = await importing((n, { offset }) => ({ body: counted(total, { next_offset: offset + 2000 < total ? offset + 2000 : null, new_keys: [], absent_keys: [] }) }), { version: "0.15.0" });
  try {
    const repo = repository({ slug: "elsewhere" }, "a-test-key", instance.base);
    writeFileSync(join(repo.cwd, "locales", "en.yaml"), range(total).map((i) => `k${i}: x\n`).join(""));
    const seen = await repo.run("push", "--format", "yaml", "--dry-run");
    assert.deepEqual([seen.status, seen.stderr], [0, ""]);
    const pushed = await repo.run("push", "--format", "yaml");
    assert.equal(pushed.stderr, "note: locales/en.yaml has more than 2000 strings, so it goes up in 3 parts\n");
    // a dry run reads the whole project for each part, so it has fewer of them
    instance.parts.length = 0;
    repo.write("en.json", Object.fromEntries(range(total).map((i) => [`k${i}`, "x"])));
    await repo.run("push", "--format", "json", "--dry-run");
    assert.deepEqual(instance.parts.map(({ data }) => Object.keys(data).length), [2000, 2000, 100]);
  } finally {
    instance.close();
  }
});

test("a push that stops half-way says how much is in and that it can run again", async () => {
  let refusal = { status: 402, body: { error: { code: "plan_limit", message: "The plan is full", details: { upgrade_url: "https://x.example/#/billing" } } } };
  const instance = await importing((n, { data }) => {
    if (n === 2) return refused(429, "rate_limited", "Too many requests");
    return n > 3 ? refusal : { body: counted(Object.keys(data).length) };
  });
  const HALF = "2 of the 3 parts of locales/en.json are in, with 1000 strings. Once that is solved, run the same push again for the rest: what is in stays as it is";
  try {
    const repo = repository({ slug: "elsewhere" }, "a-test-key", instance.base);
    repo.write("en.json", Object.fromEntries(range(1250).map((i) => [`k${i}`, "x"])));
    const stopped = await repo.run("push");
    assert.equal(stopped.status, 1);
    assert.match(stopped.stderr, /^note: rate limited by .+; retrying in 1s$/m);
    assert.equal(stopped.stderr.trim().split("\n").at(-1), `error: The plan is full (https://x.example/#/billing). ${HALF}`);
    assert.equal(stopped.stdout, "", "no counts for a file that is not in");
    assert.deepEqual(instance.parts.map(({ data }) => Object.keys(data).length), [500, 500, 500, 250], "a part that had to wait goes up again");

    instance.parts.length = 0;
    refusal = { status: 400, body: { error: { code: "validation", message: "Text of 'k1000': Unbalanced braces in translation text", details: { key: "k1000" } } } };
    const error = await repo.fails(1, "push");
    assert.deepEqual(error, { code: "validation", message: `locales/en.json: Text of 'k1000': Unbalanced braces in translation text. ${HALF}`, details: { key: "k1000" } });

    // before anything is in, there is nothing to say about it
    instance.parts.length = 3;
    assert.equal((await repo.fails(1, "push")).message, "locales/en.json: Text of 'k1000': Unbalanced braces in translation text");
  } finally {
    instance.close();
  }
});

test("push names what was left out of a file of any format, once", async () => {
  const lost = (key) => ({ key, language: "en", reason: "has no text" });
  const instance = await importing((n) => ({ body: counted(500, { left_out: [lost("note"), lost(`only-${n}`)] }) }));
  try {
    const repo = repository({ slug: "elsewhere" }, "a-test-key", instance.base);
    repo.write("en.po", LARGE.po.data);
    const shown = await repo.run("push", "--format", "po");
    assert.equal(
      shown.stdout,
      "en: 2500 entries, 2500 new keys, 2500 inserted, 0 updated, 0 unchanged\n" +
        ["note", ...range(5).map((i) => `only-${i + 1}`)].map((key) => `  left out: ${key} (en): has no text\n`).join(""),
    );
    const header = LARGE.po.data.slice(0, LARGE.po.data.indexOf("\n\n"));
    for (const { data } of instance.parts) assert.ok(data.startsWith(header), "each part has the header");
    instance.parts.length = 0;
    assert.deepEqual((await repo.json("push", "--format", "po")).results[0].left_out, [lost("note"), ...range(5).map((i) => lost(`only-${i + 1}`))]);
  } finally {
    instance.close();
  }
});

test("an error in a large file names the line in the file, whatever the part", async () => {
  const p = await project("sync-lines");
  const repo = repository(p, await p.key("read,write"));
  mkdirSync(join(repo.cwd, "app", "values"), { recursive: true });
  const app = (text) => writeFileSync(join(repo.cwd, "app", "values", "strings.xml"), text);
  const push = () => repo.fails(1, "push", "--format", "android-xml", "--dir", "app", "--dry-run");
  const { data } = LARGE["android-xml"];
  const line = (text) => data.slice(0, data.indexOf(text)).split("\n").length;
  // around the strings, and in a string of the second part
  app(data.replace("</resources>", "</resource>"));
  assert.match((await push()).message, new RegExp(`is not valid XML \\(line ${line("</resources>")}\\)$`));
  app(data.replace("Text 2050<", "<b>Text 2050<"));
  assert.match((await push()).message, new RegExp(`is not valid XML \\(line ${line("Text 2050<")}\\)$`));

  // a JSON file that is no JSON goes up as it is
  writeFileSync(join(repo.cwd, "app", "Localizable.xcstrings"), `${LARGE.xcstrings.data}}`);
  const wrong = await repo.fails(1, "push", "--format", "xcstrings", "--file", join("app", "Localizable.xcstrings"), "--lang", "en");
  assert.match(wrong.message, /is not valid JSON \(line 1\)$/);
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
