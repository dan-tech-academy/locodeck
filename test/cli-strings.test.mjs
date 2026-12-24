// The commands of the CLI for tags, actions on many strings, undo, the trash and the people of a project.
// Each runs against the test server, which is then asked what changed. Filling with AI runs against the
// same routes in process, where the model is played by a function (test/sqlite-d1.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BASE, call, names, newProject, signUp } from "./strings-api.mjs";
import { NO_SQLITE, database, model, mounted } from "./sqlite-d1.mjs";

const CLI = fileURLToPath(new URL("../cli/bin/locodeck.mjs", import.meta.url));
const owner = await signUp("cli-owner");

// `script` runs a command on a terminal of its own; without it nothing can be asked
const NO_TERMINAL = (process.platform !== "linux" || spawnSync("script", ["--version"]).status !== 0) && "needs `script` of util-linux";

function start(command, args, { stdin = "", ...options }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    let [stdout, stderr] = ["", ""];
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

// The CLI of somebody signed in as `user`, in a folder and with a config of its own. `keys` are the project
// API keys saved there.
function shell(p, user, { base = BASE, keys = {}, link = null } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "locodeck-strings-"));
  mkdirSync(join(cwd, ".locodeck"));
  writeFileSync(join(cwd, ".locodeck", "config.json"), JSON.stringify({ base_url: base, token: user.token, api_keys: { [base]: keys } }));
  if (link) writeFileSync(join(cwd, ".locodeck.json"), JSON.stringify({ project: p.slug, base_url: base, ...link }));
  const env = { ...process.env, HOME: cwd, LOCODECK_BASE_URL: base, LOCODECK_PROJECT: p.slug };
  delete env.LOCODECK_API_KEY;
  const run = (...args) => start(process.execPath, [CLI, ...args], { cwd, env });
  return {
    run,
    // what a command that works says, with nothing on stderr
    text: async (...args) => {
      const res = await run(...args);
      assert.deepEqual([res.status, res.stderr], [0, ""], `${args.join(" ")}: ${res.stdout}`);
      return res.stdout;
    },
    json: async (...args) => {
      const res = await run(...args, "--json");
      assert.equal(res.status, 0, `${args.join(" ")}: ${res.stdout}${res.stderr}`);
      return JSON.parse(res.stdout);
    },
    fails: async (status, ...args) => {
      const res = await run(...args, "--json");
      assert.equal(res.status, status, `${args.join(" ")}: ${res.stdout}${res.stderr}`);
      return JSON.parse(res.stdout).error;
    },
    // what a terminal shows when this is typed there
    typed: (stdin, ...args) => {
      const line = [process.execPath, CLI, ...args].map((word) => `'${word}'`).join(" ");
      return start("script", ["-qefc", line, "/dev/null"], { cwd, env, stdin });
    },
  };
}

// Every string by its name: its tags, and "text state" in each language.
async function strings(p) {
  const { data } = await p.ok("GET", "/translations/matrix?languages=en,vi,ja&limit=200");
  const cell = (t) => (t?.text ? `${t.text} ${t.state}` : null);
  return Object.fromEntries(data.map((k) => [names([k])[0], { tags: k.tags, ...Object.fromEntries(Object.entries(k.translations).map(([tag, t]) => [tag, cell(t)])) }]));
}
const keysOf = async (p) => names((await p.ok("GET", "/keys?limit=200")).data);

async function shop(name) {
  const p = await newProject(owner, name, ["vi", "ja"]);
  await p.write({
    "default/a": { en: "Apple", vi: "Táo", ja: "りんご" },
    "default/b": { en: "Banana", vi: "Chuối" },
    "default/c": { en: "Cherry" },
    "web/a": { en: "Cart", vi: "Giỏ" },
  });
  return p;
}

// Takes an invite by its link, as the person it is for.
async function accept(url, user) {
  const link = new URL(url.replace("/#/", "/"));
  const { status, body } = await call(user.token, "POST", `/v1/invites/${link.pathname.split("/").pop()}/accept`, { token: link.searchParams.get("t") });
  assert.equal(status, 200, `${url} ${JSON.stringify(body)}`);
}

// Serves `answer` on a port of its own.
async function serve(answer) {
  const server = createServer(answer);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
async function bodyOf(req) {
  let body = "";
  for await (const part of req) body += part;
  return body || undefined;
}

const operationIn = (text) => /^to undo it within 24 hours: locodeck undo ([0-9a-f-]{36})$/.exec(text.trimEnd().split("\n").at(-1))?.[1];

test("tags lists them with their strings, renames one everywhere, and takes one off every string", async () => {
  const p = await shop("cli-tags");
  const me = shell(p, owner);
  assert.equal(await me.text("tags"), "(empty)\n");
  await p.ok("PATCH", "/keys/a", { tags: ["ios", "release-1"] });
  await p.ok("PATCH", "/keys/b", { tags: ["iphone"] });
  assert.deepEqual((await me.json("tags")).data, [{ tag: "ios", keys: 1 }, { tag: "iphone", keys: 1 }, { tag: "release-1", keys: 1 }]);
  assert.equal(await me.text("tags", "list"), "tag        keys\n---------  ----\nios        1\niphone     1\nrelease-1  1\n");

  // the other tag is there already: they become one
  assert.equal(await me.text("tags", "rename", "iphone", "ios"), "'iphone' is now 'ios', on 2 strings\n");
  assert.deepEqual((await strings(p)).b.tags, ["ios"]);
  assert.equal(await me.text("tags", "rm", "ios"), "'ios' is off 2 strings\n");
  assert.deepEqual((await p.ok("GET", "/tags")).data, [{ tag: "release-1", keys: 1 }]);

  assert.equal((await me.fails(1, "tags", "rm", "ios")).code, "not_found");
  for (const args of [["rename", "a"], ["rm"], ["rm", "a", "b"], ["add", "a"], ["list", "a"]]) assert.match((await me.fails(2, "tags", ...args)).message, /^usage: locodeck tags/);
});

test("bulk approves, unapproves, copies, clears, tags, untags, moves and deletes, and undo takes each back", async () => {
  const p = await shop("cli-bulk");
  const me = shell(p, owner);
  // Runs an action after a dry run of it: `says` is its first line, `changes` what is different after it by
  // the name of the string, null for one that is gone. Then it is undone.
  const does = async (args, says, changes) => {
    const before = await strings(p);
    const counted = (await me.text("bulk", ...args, "--dry-run")).split("\n");
    assert.deepEqual(await strings(p), before, "a dry run changes nothing");
    assert.deepEqual(counted.slice(-2), ["dry run: nothing was changed", ""]);
    const said = await me.text("bulk", ...args);
    const [first] = said.split("\n");
    assert.equal(first, says);
    assert.equal(counted[0].replace(/^would \w+/, ""), first.replace(/^\w+/, ""), "the dry run counted the same");
    const after = await strings(p);
    const expected = Object.entries({ ...before, ...changes }).flatMap(([name, cells]) => (cells ? [[name, { ...before[name], ...cells }]] : []));
    assert.deepEqual(after, Object.fromEntries(expected), args.join(" "));
    assert.notDeepEqual(after, before);
    assert.match(await me.text("undo", operationIn(said)), new RegExp(`^undid ${args[0]}: \\d+ (text|string)s?\\n$`));
    assert.deepEqual(await strings(p), before);
  };

  await does(["approve", "--lang", "vi,ja", "--keys", "a,b,c"], "approved 3 texts in 2 of 3 strings", { a: { vi: "Táo reviewed", ja: "りんご reviewed" }, b: { vi: "Chuối reviewed" } });
  await p.ok("POST", "/translations/review", { key: "a", language: "vi", action: "approve" });
  await does(["unapprove", "--lang", "vi", "--all"], "unapproved 1 text in 1 of 4 strings", { a: { vi: "Táo translated" } });
  await does(["copy", "en", "--lang", "vi", "--only-missing", "--all"], "copied 1 text in 1 of 4 strings", { c: { vi: "Cherry translated" } });
  await does(["copy", "en", "--lang", "vi", "--state", "reviewed", "--yes"], "copied 1 text in 1 of 1 string", { a: { vi: "Apple translated" } });
  await does(["copy", "en", "--lang", "ja", "--missing", "--yes"], "copied 3 texts in 3 of 3 strings", { b: { ja: "Banana translated" }, c: { ja: "Cherry translated" }, "web/a": { ja: "Cart translated" } });
  await does(["clear", "--lang", "vi", "--search", "chuối", "--yes"], "cleared 1 text in 1 of 1 string", { b: { vi: null } });
  await does(["tag", "ios,release-1", "--namespace", "web"], "tagged 1 of 1 string", { "web/a": { tags: ["ios", "release-1"] } });
  await p.ok("POST", "/bulk", { action: "tag", tags: ["release-1", "release-2", "x"], filter: { namespace: "default" } });
  await does(["untag", "release-*", "--tag", "x"], "untagged 3 of 3 strings", { a: { tags: ["x"] }, b: { tags: ["x"] }, c: { tags: ["x"] } });
  const { a, b, c } = await strings(p);
  await does(["move", "shop", "--tag", "x,-ios", "--yes"], "moved 3 of 3 strings", { a: null, b: null, c: null, "shop/a": a, "shop/b": b, "shop/c": c });
  await does(["delete", "--state", "reviewed", "--lang", "vi", "--yes"], "deleted 1 of 1 string", { a: null });
});

test("bulk names the strings it passed over, and says when none is there", async () => {
  const p = await shop("cli-bulk-skipped");
  const me = shell(p, owner);
  const tagged = await me.text("bulk", "tag", "x", "--keys", "a,gone");
  assert.match(tagged, /^tagged 1 of 1 string\n {2}skipped: gone \(default\): there is no such string\nto undo it/);
  const said = await me.text("bulk", "move", "web", "--keys", "a,b");
  assert.match(said, /^moved 1 of 2 strings\n {2}skipped: a \(default\): its name is taken there\nto undo it/);
  assert.deepEqual(await keysOf(p), ["a", "c", "web/a", "web/b"]);
  for (const action of [["tag", "x"], ["delete"], ["fill", "--lang", "vi"]]) {
    const none = await me.fails(1, "bulk", ...action, "--keys", "gone,lost");
    assert.deepEqual([none.code, none.message], ["not_found", `not in 'default' of project '${p.slug}': gone, lost. Nothing was changed`], action[0]);
  }
  assert.equal(await me.text("bulk", "delete", "--tag", "nobody", "--yes"), "no string fits\n");
  assert.equal(await me.text("bulk", "delete", "--tag", "nobody"), "no string fits\n", "there is nothing to ask about");
  // nothing to change is no operation, so there is nothing to undo
  assert.equal(await me.text("bulk", "unapprove", "--lang", "vi", "--all"), "unapproved 0 texts in 0 of 4 strings\n");
  const answer = await me.json("bulk", "tag", "x", "--keys", "b", "--namespace", "web");
  assert.deepEqual(
    { ...answer, operation: typeof answer.operation, undo_until: Date.parse(answer.undo_until) > Date.now() },
    { project: p.slug, action: "tag", operation: "string", matched: 1, changed: 1, changed_keys: 1, skipped: [], undo_until: true },
  );
});

test("a name that is not there keeps delete, clear, move and copy from changing any, and a comma can be in a name", async () => {
  const p = await shop("cli-comma");
  await p.write({ "default/Save": { en: "Save", vi: "Lưu" }, "default/Save, then close": { en: "Save, then close", vi: "Lưu rồi đóng" }, "default/a,b": { en: "Both" } });
  const me = shell(p, owner);
  const before = await strings(p);
  // the names go up in parts, and the one that is missing is in the second
  const many = [...Array.from({ length: 499 }, (_, i) => `n${i}`), "a", "typo"];
  await p.ok("POST", "/import", { language: "en", namespace: "many", format: "flat-json", data: Object.fromEntries(many.slice(0, 500).map((key) => [key, key])) });
  for (const action of [["delete"], ["clear", "--lang", "vi"], ["move", "web"], ["copy", "en", "--lang", "vi"]]) {
    for (const more of [[], ["--yes"], ["--dry-run"]]) {
      const refused = await me.fails(1, "bulk", ...action, "--keys", "Save, then close", ...more);
      assert.deepEqual([refused.code, refused.details], ["not_found", { keys: ["then close"] }], action.join(" "));
      assert.match(refused.message, /: then close\. Nothing was changed\. Write a comma inside a name as \\,$/);
    }
    assert.deepEqual((await me.fails(1, "bulk", ...action, "--namespace", "many", "--keys", many.join(","))).details, { keys: ["typo"] });
  }
  const now = await strings(p);
  // web/a stands on another page of the list, behind the 500
  for (const name of ["Save", "Save, then close", "a", "a,b", "b", "c"]) assert.deepEqual(now[name], before[name], name);
  assert.equal((await p.ok("GET", "/operations")).data.length, 0, "nothing was changed");

  const both = await me.json("bulk", "clear", "--lang", "vi", "--keys", "Save\\, then close, a\\,b");
  assert.deepEqual([both.matched, both.changed], [2, 1]);
  assert.equal((await strings(p)).Save.vi, "Lưu translated");
  assert.equal((await me.json("bulk", "delete", "--keys", "Save\\, then close")).changed, 1);
  assert.ok((await keysOf(p)).includes("Save"));
  assert.match((await me.fails(1, "bulk", "delete", "--keys", "Save\\, then close,a")).message, /: "Save, then close"\. Nothing/);
});

test("bulk goes through all pages of a filter as one operation, which one undo takes back", async () => {
  const p = await newProject(owner, "cli-bulk-pages", ["vi", "ja"]);
  const texts = Object.fromEntries(Array.from({ length: 1100 }, (_, i) => [`k${String(i).padStart(4, "0")}`, `Text ${i}`]));
  for (const language of ["en", "vi"]) await p.ok("POST", "/import", { language, format: "flat-json", data: texts });
  const me = shell(p, owner);
  const count = async (query) => (await p.ok("GET", `/translations/matrix?languages=vi&limit=1&count=1&${query}`)).total;

  const said = await me.text("bulk", "approve", "--lang", "vi", "--state", "translated");
  assert.equal(said.split("\n")[0], "approved 1100 texts in 1100 of 1100 strings");
  assert.equal(await count("state=reviewed"), 1100);
  assert.deepEqual((await p.ok("GET", "/operations")).data.map((o) => [o.id, o.changed]), [[operationIn(said), 1100]]);
  assert.equal(await me.text("undo"), "undid approve: 1100 texts\n");
  assert.equal(await count("state=reviewed"), 0);

  // names go up in parts too, and stay one operation
  const deleted = await me.json("bulk", "delete", "--keys", Object.keys(texts).slice(0, 700).join(","));
  assert.deepEqual([deleted.changed, await count("")], [700, 400]);
  assert.equal((await me.json("undo")).undone, 700);
  assert.equal(await count(""), 1100);

  // an instance that breaks down half-way: what is done is said, and how to take it back
  let requests = 0;
  const broken = await serve(async (req, res) => {
    const body = await bodyOf(req);
    const headers = { "content-type": "application/json", authorization: req.headers.authorization ?? "" };
    const down = req.url.endsWith("/bulk") && ++requests === 2;
    const answer = down
      ? Response.json({ error: { code: "internal", message: "Internal error" } }, { status: 500 })
      : await fetch(`${BASE}${req.url}`, { method: req.method, headers, body });
    res.writeHead(answer.status, { "content-type": "application/json" }).end(await answer.text());
  });
  try {
    const { message, code, details } = await shell(p, owner, { base: broken.base }).fails(1, "bulk", "approve", "--lang", "vi", "--all");
    const operation = /^Internal error\. 500 texts in 500 strings are approved\. Run it again for the rest, or undo it: locodeck undo (\S+)$/.exec(message)?.[1];
    assert.ok(operation, message);
    assert.deepEqual([code, details], ["internal", { operation }], "a script finds it without reading the message");
    assert.equal((await me.json("undo", operation)).undone, 500);
  } finally {
    broken.close();
  }
});

test("deleting, clearing and moving by a filter takes --yes where nobody can be asked", async () => {
  const p = await shop("cli-bulk-yes");
  const me = shell(p, owner);
  const before = await strings(p);
  for (const [args, what] of [
    [["delete", "--all"], /^this would delete 4 strings of '\S+': pass --yes to do it, or --dry-run to only count$/],
    [["clear", "--lang", "vi", "--namespace", "default"], /^this would clear 2 texts in 2 strings of/],
    [["move", "shop", "--search", "Cherry"], /^this would move 1 string of '\S+' to 'shop':/],
  ]) {
    const refused = await me.fails(2, "bulk", ...args);
    assert.equal(refused.code, "yes_required");
    assert.match(refused.message, what);
  }
  assert.deepEqual(await strings(p), before);
  assert.equal((await me.json("bulk", "delete", "--all", "--yes")).changed, 4);
  assert.deepEqual(await keysOf(p), []);
});

test("copying over texts asks like clearing them, and not with --only-missing or for strings that are named", async () => {
  const p = await shop("cli-copy-asks");
  const me = shell(p, owner);
  await p.ok("POST", "/translations/review", { key: "a", language: "vi", action: "approve" });
  const before = await strings(p);
  const refused = await me.fails(2, "bulk", "copy", "en", "--lang", "vi", "--all");
  assert.deepEqual([refused.code, refused.message], [
    "yes_required",
    `this would copy 4 texts in 4 strings of '${p.slug}', over the texts that are there: pass --yes to do it, or --dry-run to only count`,
  ]);
  assert.deepEqual(await strings(p), before);
  assert.equal((await me.json("bulk", "copy", "en", "--lang", "vi", "--all", "--only-missing")).changed, 1);
  assert.equal((await me.json("bulk", "copy", "en", "--lang", "vi", "--keys", "b")).changed, 1);
  assert.equal((await strings(p)).a.vi, "Táo reviewed");
  assert.equal((await me.json("bulk", "copy", "en", "--lang", "vi", "--all", "--yes")).changed, 2);
});

test("keys and qa look at the strings that a tag filter finds", async () => {
  const p = await shop("cli-list-tag");
  const me = shell(p, owner);
  await p.ok("PATCH", "/keys/a", { tags: ["release-1"] });
  await p.ok("PATCH", "/keys/b", { tags: ["release-2", "old"] });
  const listed = async (tag) => names((await me.json("keys", "--tag", tag)).data);
  assert.deepEqual([await listed("release-*"), await listed("release-*,-old"), await listed("nobody")], [["a", "b"], ["a"], []]);
  await p.write({ "default/a": { vi: "Táo " }, "default/b": { vi: "Chuối " } });
  const found = async (...args) => [...new Set((await me.json("qa", "--lang", "vi", ...args)).data.map((row) => row.key))].sort();
  assert.deepEqual([await found(), await found("--tag", "release-*"), await found("--tag", "old")], [["a", "b", "c"], ["a", "b"], ["b"]]);
  for (const command of [["keys"], ["qa", "--lang", "vi"]]) assert.equal((await me.fails(2, ...command, "--tag", ",")).message, "--tag needs a value");
});

test("on a terminal bulk asks before it deletes, and shows how far it is", { skip: NO_TERMINAL }, async () => {
  const p = await shop("cli-bulk-asks");
  await p.ok("POST", "/import", { language: "en", namespace: "many", format: "flat-json", data: Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`k${i}`, "Text"])) });
  const me = shell(p, owner);
  for (const answer of ["n\n", "\n", "yesterday\n"]) {
    const kept = await me.typed(answer, "bulk", "delete", "--namespace", "many");
    assert.ok(kept.stdout.includes(`delete 600 strings of '${p.slug}'? It can be undone for 24 hours. [y/N]`), kept.stdout);
    assert.match(kept.stdout, /error: nothing was changed/);
    assert.equal(kept.status, 1);
  }
  assert.equal((await p.ok("GET", "/translations/matrix?languages=en&count=1&limit=1")).total, 604);
  const gone = await me.typed("y\n", "bulk", "delete", "--namespace", "many");
  assert.equal(gone.status, 0, gone.stdout);
  assert.ok(gone.stdout.includes("\r\x1b[Kdelete: 500 of 600 strings done\r\x1b[Kdelete: 600 of 600 strings done\r\x1b[Kdeleted 600 of 600 strings"), JSON.stringify(gone.stdout));
  assert.deepEqual(await keysOf(p), ["a", "b", "c", "web/a"]);
  // what is named needs no question
  const named = await me.typed("", "bulk", "delete", "--keys", "a");
  assert.equal(named.status, 0, named.stdout);
  assert.ok(!named.stdout.includes("[y/N]"), named.stdout);
});

test("bulk refuses what is unclear before it asks the instance", async () => {
  // nothing listens there, so an error with another exit code than 2 would be about the network
  const me = shell({ slug: "nowhere" }, owner, { base: "http://127.0.0.1:9" });
  for (const [args, message] of [
    [["approve", "--lang", "vi"], /^which strings\?/],
    [["approve", "--all"], /needs --lang/],
    [["approve", "--lang", ",", "--all"], /needs --lang/],
    [["delete", "--keys", "a", "--tag", "x"], /leave out --tag/],
    [["delete", "--keys", "a", "--all"], /leave out --all/],
    [["delete", "--keys", ","], /--keys needs a value/],
    [["delete", "--all", "--namespace", "web"], /--all means every string of the project: leave out --namespace/],
    [["delete", "--tga", "old"], /^bulk has no --tga/],
    [["delete", "--all", "--dryrun"], /^bulk has no --dryrun/],
    [["delete", "--all", "--dry-run=no"], /--dry-run takes no value/],
    [["delete", "--all", "--yes=no"], /--yes takes no value/],
    // an action on whole strings is one in every language
    [["delete", "--keys", "a", "--lang", "vi"], /^bulk delete changes whole strings, in every language: leave out --lang/],
    [["move", "shop", "--namespace", "web", "--lang", "vi", "--yes"], /^bulk move changes whole strings/],
    [["tag", "x", "--all", "--lang", "vi"], /^bulk tag changes whole strings/],
    [["untag", "x", "--tag", "x", "--lang", "vi"], /^bulk untag changes whole strings/],
    // the second value would take the place of the first
    [["delete", "--tag", "old", "--tag=-keep"], /^--tag comes twice, with different values: give it once\. Where it takes several values, put commas between them: --tag="old,-keep"$/],
    [["delete", "--namespace", "a", "--namespace", "b"], /^--namespace comes twice, with different values: give it once$/],
    [["delete", "--all", "--yes", "--yes=no"], /^--yes comes twice/],
    [["delete", "--tag"], /--tag needs a value/],
    // as from a variable that is not set: none of these may come to mean every string
    [["delete", "--tag", ""], /^--tag needs a value$/],
    [["delete", "--tag=", "--namespace", "web"], /^--tag needs a value$/],
    [["delete", "--tag", " , "], /^--tag needs a value$/],
    [["delete", "--state", ""], /^--state needs a value$/],
    [["delete", "--search", " "], /^--search needs a value$/],
    [["delete", "--namespace", ""], /^--namespace needs a value$/],
    [["delete", "--keys", "a", "--namespace", ""], /^--namespace needs a value$/],
    [["delete", "--missing", "--lang", ""], /^--lang needs a value$/],
    [["fill", "--lang", "vi", "--tag", ""], /^--tag needs a value$/],
    [["fill", "--lang", "vi", "--search", ""], /^--search needs a value$/],
    [["clear", "--lang", "vi", "--all", "--only-missing"], /goes with bulk copy/],
    [["tag", "--all"], /^usage: locodeck bulk/],
    [["delete", "a", "--all"], /^usage: locodeck bulk/],
    [["explode", "--all"], /^usage: locodeck bulk/],
    [["constructor", "--all"], /^usage: locodeck bulk/],
    [[], /^usage: locodeck bulk/],
  ]) {
    assert.match((await me.fails(2, "bulk", ...args)).message, message, args.join(" "));
  }
  assert.match((await me.fails(2, "undo", "")).message, /^usage: locodeck undo/, "an empty ID is not the last action");
  assert.equal((await me.fails(2, "trash", "--namespace", "")).message, "--namespace needs a value");
});

test("named strings are cut to what one request may write, and all of it is one action", async () => {
  const languages = ["af", "ar", "bg", "bn", "ca", "cs", "da", "de", "el", "es", "et", "fa", "fi", "fr", "he", "hi", "hr", "hu", "id", "it", "ja", "ko", "lt", "lv", "vi"];
  const p = await newProject(owner, "cli-many-languages", languages);
  const all = Array.from({ length: 210 }, (_, i) => `k${String(i).padStart(3, "0")}`);
  // 25 languages leave room for 200 strings a request: the last one is in the second
  await p.write(Object.fromEntries(all.map((key) => [`default/${key}`, { en: key === "k000" || key === "k209" ? `Text of ${key}` : "" }])));
  const me = shell(p, owner);
  const asked = ["bulk", "copy", "en", "--lang", languages.join(","), "--keys", all.join(",")];
  const would = await me.json(...asked, "--dry-run");
  assert.deepEqual([would.matched, would.changed, would.changed_keys], [210, 50, 2]);
  const did = await me.json(...asked);
  assert.deepEqual([did.matched, did.changed, did.changed_keys], [210, 50, 2]);
  const texts = async () => (await p.ok("GET", "/translations?language=vi&state=translated")).data.map((row) => row.text);
  assert.deepEqual(await texts(), ["Text of k000", "Text of k209"]);
  assert.equal((await p.ok("GET", "/operations")).data.length, 1);
  assert.equal((await me.json("undo")).undone, 50);
  assert.deepEqual(await texts(), []);
  // an action on the strings themselves goes over as many as before
  assert.equal((await me.json("bulk", "tag", "many", "--keys", all.join(","))).changed, 210);
});

test("a linked folder without a namespace adds none to a filter", async () => {
  const p = await shop("cli-linked-nowhere");
  assert.equal((await shell(p, owner, { link: { namespace: "" } }).json("bulk", "tag", "x", "--search", "a", "--lang", "vi")).matched, 3);
});

test("in a linked folder a filter looks into its namespace, and --all into the whole project", async () => {
  const p = await shop("cli-bulk-linked");
  const me = shell(p, owner, { link: { namespace: "web" } });
  assert.equal((await me.json("bulk", "tag", "x", "--search", "a")).matched, 1);
  assert.equal((await me.json("bulk", "tag", "y", "--keys", "a")).matched, 1);
  assert.deepEqual((await strings(p))["web/a"].tags, ["x", "y"]);
  assert.equal((await me.json("bulk", "tag", "z", "--search", "an", "--namespace", "default")).matched, 1);
  assert.equal((await me.json("bulk", "tag", "all", "--all")).matched, 4);
});

test("undo without a name takes back the last action, keeps what changed since, and says when there is none", async () => {
  const p = await shop("cli-undo");
  const me = shell(p, owner);
  assert.equal((await me.fails(1, "undo")).code, "not_found");
  await me.json("bulk", "copy", "en", "--lang", "vi", "--all", "--yes");
  await me.json("bulk", "delete", "--keys", "a,b");
  await p.ok("PUT", "/translations", { key: "c", language: "vi", text: "Anh đào" });
  await p.ok("POST", "/keys", { key: "a", description: "another one" });

  assert.equal(await me.text("undo"), "undid delete: 2 strings\n  a (default) is now a_2: its name was taken\n");
  const last = await me.run("undo");
  assert.equal(last.stdout, "undid copy: 3 texts\n  1 text changed since, and stayed so\n");
  const now = await strings(p);
  assert.deepEqual([now.a_2.vi, now.b.vi, now.c.vi, now["web/a"].vi], ["Táo translated", "Chuối translated", "Anh đào translated", "Giỏ translated"]);

  assert.equal((await me.fails(1, "undo")).code, "not_found", "both are undone");
  const [{ id }] = (await p.ok("GET", "/operations")).data;
  assert.equal((await me.fails(1, "undo", id)).code, "conflict");
  assert.equal((await me.fails(1, "undo", "00000000-0000-4000-8000-000000000000")).code, "not_found");
  assert.match((await me.fails(2, "undo", "a", "b")).message, /^usage: locodeck undo/);
});

test("undo takes back what the login did where a project key is saved, and what the key did", async () => {
  const p = await shop("cli-undo-key");
  const both = shell(p, owner, { keys: { [p.slug]: await p.key("read,write") } });
  await p.ok("POST", "/bulk", { action: "tag", tags: ["login"], filter: {} });
  const { operation } = await both.json("bulk", "tag", "key", "--all");
  const tags = async () => (await p.ok("GET", "/tags")).data.map(({ tag }) => tag);
  assert.deepEqual(await tags(), ["key", "login"]);
  assert.equal((await both.json("undo")).operation, operation);
  assert.deepEqual(await tags(), ["login"]);
  await both.json("undo");
  assert.deepEqual(await tags(), []);

  // one's own action is found behind more than a list of what others did since
  const mine = await shell(p, owner).json("bulk", "tag", "mine", "--keys", "a");
  const other = await p.key("read,write");
  for (let n = 0; n < 51; n++) await p.ok("POST", "/bulk", { action: n % 2 ? "untag" : "tag", tags: ["other"], keys: [{ key: "c" }] }, other);
  assert.equal((await p.ok("GET", "/operations")).data.some(({ yours }) => yours), false);
  assert.equal((await shell(p, owner).json("undo")).operation, mine.operation);
  assert.equal((await shell(p, owner).fails(1, "undo")).code, "not_found");

  // a key that may only write cannot list what was done, and takes back what is named
  const writer = shell(p, { token: undefined }, { keys: { [p.slug]: await p.key("write") } });
  const named = await writer.json("bulk", "tag", "named", "--keys", "a,b");
  assert.equal((await writer.fails(1, "undo")).code, "forbidden");
  assert.equal((await writer.json("undo", named.operation)).undone, 2);
  // nor look first at what an action would do to the strings that it is told by name
  assert.equal((await writer.json("bulk", "move", "web", "--keys", "b")).changed, 1);
  assert.equal((await writer.json("bulk", "delete", "--keys", "c")).changed, 1);
  assert.equal((await writer.fails(1, "bulk", "delete", "--tag", "named")).code, "forbidden");
});

test("a saved key that only reads leaves undo and the trash to the login, and says why without one", async () => {
  const p = await shop("cli-reader");
  const keys = { [p.slug]: await p.key("read") };
  const [both, alone] = [shell(p, owner, { keys }), shell(p, { token: undefined }, { keys })];
  const { operation } = await p.ok("POST", "/bulk", { action: "tag", tags: ["x"], filter: {} });
  await p.ok("DELETE", "/keys/c");
  for (const args of [["undo"], ["trash"], ["trash", "restore", "c"]]) {
    const { code, message } = await alone.fails(1, ...args);
    assert.deepEqual([code, /^An API key that only reads cannot see this/.test(message)], ["forbidden", true], message);
  }
  assert.equal((await alone.fails(1, "undo", operation)).code, "forbidden");
  assert.equal((await p.ok("GET", "/tags")).data[0].keys, 3);

  assert.deepEqual((await both.json("trash")).data.map((row) => row.key), ["c"]);
  assert.equal((await both.json("trash", "restore", "c")).restored[0].key, "c");
  assert.equal((await both.json("undo", operation)).undone, 4);
  await p.ok("POST", "/bulk", { action: "tag", tags: ["y"], filter: {} });
  assert.equal((await both.json("undo")).undone, 4);

  // a key that was given for this run is the one to use, and no other
  const given = await both.run("trash", "--json", "--api-key", keys[p.slug]);
  assert.deepEqual([given.status, JSON.parse(given.stdout).error.code], [1, "forbidden"]);

  // one that may only write brings back what is named by its ID
  const writer = shell(p, { token: undefined }, { keys: { [p.slug]: await p.key("write") } });
  await p.ok("DELETE", "/keys/c");
  const [{ id }] = (await p.ok("GET", "/trash")).data;
  assert.equal((await writer.json("trash", "restore", id)).restored[0].key, "c");
});

test("trash lists deleted strings, and restore brings them back by their ID or name, also under another", async () => {
  const p = await shop("cli-trash");
  const me = shell(p, owner);
  assert.deepEqual((await me.json("trash")).data, []);
  assert.equal((await me.json("bulk", "delete", "--all", "--yes")).changed, 4);
  const { data } = await me.json("trash");
  assert.deepEqual(names(data), ["a", "b", "c", "web/a"]);
  const id = (name) => data.find((row) => names([row])[0] === name).id;
  const [head, , ...rows] = (await me.text("trash")).trimEnd().split("\n");
  assert.match(head, /^id +namespace +key +text +deleted +kept until +by$/);
  assert.ok(rows.some((row) => / web +a +Cart +20\d\d-\d\d-\d\d +20\d\d-\d\d-\d\d +cli-owner$/.test(row)), rows.join("\n"));

  assert.equal(await me.text("trash", "restore", "b", id("web/a")), "restored b (default)\nrestored a (web)\n");
  assert.deepEqual((await strings(p)).b, { tags: [], en: "Banana translated", vi: "Chuối translated", ja: null });
  await p.ok("POST", "/keys", { key: "a" });
  assert.equal(await me.text("trash", "restore", "a"), "restored a (default) as a_2: its name was taken\n");
  assert.equal(await me.text("trash", "restore", "c", "--as", "fruit.cherry"), "restored fruit.cherry (default)\n");
  assert.deepEqual(await keysOf(p), ["a", "a_2", "b", "fruit.cherry", "web/a"]);

  // two strings of one name: the CLI does not pick one
  await me.json("bulk", "delete", "--keys", "a");
  await me.json("bulk", "delete", "--keys", "a", "--namespace", "web");
  const unclear = await me.fails(1, "trash", "restore", "a");
  assert.equal(unclear.code, "ambiguous");
  assert.match(unclear.message, /^2 strings called 'a' are in the trash\. Name one by its ID: [0-9a-f-]{36} \(web, deleted 20/);
  assert.equal((await me.json("trash", "restore", "a", "--namespace", "web")).restored[0].namespace, "web");

  assert.equal((await me.fails(1, "trash", "restore", "gone")).code, "not_found");
  assert.equal((await me.fails(1, "trash", "restore", id("b"))).code, "not_found", "it is back already");
  assert.equal((await me.fails(1, "trash", "restore", "a", "--as", "b")).code, "conflict");
  for (const args of [["restore"], ["empty"], ["list", "a"]]) assert.match((await me.fails(2, "trash", ...args)).message, /^usage: locodeck trash/);
  assert.match((await me.fails(2, "trash", "restore", "a", "b", "--as", "c")).message, /--as names one string/);
});

test("invite and members say who can do what, and only the owner can say it", async () => {
  const p = await shop("cli-members");
  const me = shell(p, owner);
  const ana = await signUp("cli-ana");

  const invited = await me.text("invite", ana.email, "--can", "translate", "--lang", "VI");
  const [first, link] = invited.split("no email is sent, so send them this link: ");
  assert.equal(first, `invited ${ana.email}, who can translate in vi in '${p.slug}' after accepting\n`);
  assert.match((await me.fails(1, "members", "set", ana.email, "--can", "edit")).message, /has not accepted the invite yet/);
  await accept(link.trim(), ana);

  const rights = async () => (await p.ok("GET", "/members")).data.map((m) => [m.name, m.permission, m.languages]);
  assert.deepEqual(await rights(), [["cli-owner", "manage", null], ["cli-ana", "translate", ["vi"]]]);
  const [head, , ...rows] = (await me.text("members")).trimEnd().split("\n");
  assert.match(head, /^name +email +can +languages +note$/);
  assert.match(rows[0], /^cli-owner +\S+ +owner +all$/);
  assert.match(rows[1], /^cli-ana +\S+ +translate +vi$/);
  assert.deepEqual((await me.json("members")).data.map((m) => m.permission), ["manage", "translate"]);

  const loud = ana.email.toUpperCase();
  assert.match(await me.text("members", "set", loud, "--can", "review", "--lang", "vi,ja"), /^\S+ can review in (vi and ja|ja and vi) in '/);
  assert.deepEqual((await rights())[1].flat().sort(), ["cli-ana", "ja", "review", "vi"]);
  // the limit to languages goes only when somebody says so
  const limited = await me.fails(2, "members", "set", ana.email, "--can", "edit");
  assert.equal(limited.code, "languages_required");
  assert.deepEqual(limited.details.languages.sort(), ["ja", "vi"]);
  assert.match(limited.message, /^\S+ can review in (vi and ja|ja and vi) only\. Say which languages: --lang (vi,ja|ja,vi) keeps them, and --lang all gives every one$/);
  assert.equal((await rights())[1][1], "review");
  assert.equal(await me.text("members", "set", ana.email, "--can", "edit", "--lang", "all"), `${ana.email} can edit in every language in '${p.slug}'\n`);
  assert.deepEqual((await rights())[1], ["cli-ana", "edit", null]);
  assert.equal((await me.json("members", "set", ana.email, "--can", "review")).languages, null, "nothing limits her any more");
  await me.json("members", "set", ana.email, "--can", "review", "--lang", "vi");
  assert.equal((await me.json("members", "set", ana.email, "--can", "manage")).languages, null, "this one is for every language");
  await me.json("members", "set", ana.email, "--can", "edit");
  assert.equal((await me.json("invite", "cli-new@example.com", "--can", "translate", "--lang", "all")).projects[0].languages, null);
  await call(owner.token, "DELETE", `/v1/team/invites/${(await call(owner.token, "GET", "/v1/team")).body.invites[0].id}`);

  // a slip must not give more than was meant
  assert.match((await me.fails(2, "members", "set", ana.email, "--can", "view", "--langs", "vi")).message, /has no --langs/);
  assert.match((await me.fails(2, "members", "set", ana.email)).message, /^usage: locodeck members/);
  assert.match((await me.fails(2, "invite", "x@example.com")).message, /^usage: locodeck invite/);
  assert.equal((await me.fails(1, "members", "set", ana.email, "--can", "everything")).code, "validation");
  assert.equal((await me.fails(1, "members", "set", ana.email, "--can", "view", "--lang", "vi")).code, "validation");
  assert.match((await me.fails(1, "members", "set", owner.email, "--can", "view")).message, /owns project/);
  const stranger = `nobody-${ana.email}`;
  assert.ok((await me.fails(1, "members", "set", stranger, "--can", "edit", "--lang", "vi")).message.endsWith(`is not on your team: locodeck invite ${stranger} --can edit --lang vi`));
  assert.deepEqual((await rights())[1], ["cli-ana", "edit", null]);

  // a member sees the people without their addresses, and gives nobody a right
  const theirs = shell(p, ana);
  assert.match(await theirs.text("members"), /^name +can +languages +note\n/);
  assert.equal((await theirs.fails(1, "members", "set", ana.email, "--can", "manage")).code, "forbidden");
  assert.notEqual((await theirs.run("invite", "x@example.com", "--can", "view")).status, 0, "the project is not theirs");
  assert.deepEqual((await call(owner.token, "GET", "/v1/team")).body.invites, []);

  // somebody on the team is put into another project of the owner's by the same command
  const other = await shop("cli-members-2");
  assert.equal(await shell(other, owner).text("members", "set", ana.email, "--can", "view"), `${ana.email} can view in '${other.slug}'\n`);
  assert.equal((await call(ana.token, "GET", `/v1/projects/${other.slug}`)).body.access.permission, "view");
});

test("what a person's right does not allow is refused with the reason, and changes nothing", async () => {
  const p = await shop("cli-rights");
  const translator = await signUp("cli-translator");
  await accept((await shell(p, owner).json("invite", translator.email, "--can", "translate", "--lang", "vi")).url, translator);
  const me = shell(p, translator);
  const before = await strings(p);
  for (const [args, details] of [
    [["bulk", "delete", "--keys", "a"], { permission: "edit" }],
    [["bulk", "approve", "--lang", "vi", "--all"], { permission: "review" }],
    [["bulk", "clear", "--lang", "ja", "--all", "--yes"], { permission: "translate", language: "ja" }],
    [["bulk", "copy", "en", "--lang", "ja", "--keys", "b"], { permission: "translate", language: "ja" }],
    [["tags", "rm", "x"], { permission: "edit" }],
  ]) {
    const refused = await me.fails(1, ...args);
    assert.equal(refused.code, "forbidden", args.join(" "));
    assert.deepEqual(refused.details, details, args.join(" "));
    assert.match(refused.message, /Ask the project's owner/);
  }
  assert.deepEqual(await strings(p), before);
  assert.equal((await me.json("bulk", "copy", "en", "--lang", "vi", "--only-missing", "--all")).changed, 1);
});

// The real routes with the AI played by `ai`, served as an instance.
async function instance(db, ai, vars = {}) {
  const { Hono } = await import("hono");
  const [{ catalogRoutes }, { transferRoutes }, { bulkRoutes }] = await Promise.all(["catalog", "transfer", "bulk"].map((file) => import(`../worker/routes/${file}.ts`)));
  const app = mounted("/v1/projects", new Hono().route("/", catalogRoutes).route("/", transferRoutes).route("/", bulkRoutes));
  const asked = [];
  const server = await serve(async (req, res) => {
    const body = await bodyOf(req);
    if (req.url === "/v1/health") return res.end(JSON.stringify({ ok: true, version: "0.8.0" }));
    if (req.url.endsWith("/translate")) asked.push(JSON.parse(body));
    const background = [];
    const bindings = { ...vars, DB: db, AI: ai };
    const answer = await app.request(req.url, { method: req.method, headers: { "content-type": "application/json" }, body }, bindings, {
      waitUntil: (work) => background.push(work),
      passThroughOnException() {},
    });
    const text = await answer.text();
    await Promise.all(background);
    res.writeHead(answer.status, { "content-type": "application/json" }).end(text);
  });
  return { ...server, asked, me: shell({ slug: "core" }, { token: "anything" }, { base: server.base }) };
}
function addString(db, namespace, key, texts) {
  const id = `${namespace}-${key}`;
  db.sqlite.prepare("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, 'project-1', ?, ?)").run(id, namespace, key);
  const add = db.sqlite.prepare("INSERT INTO translations (id, key_id, language_id, text, state) VALUES (?, ?, ?, ?, 'translated')");
  for (const [tag, text] of Object.entries(texts)) add.run(`${tag}-${id}`, id, `lang-${tag}`, text);
}

test("bulk fill has the AI write what is missing, language by language, as one operation", { skip: NO_SQLITE }, async () => {
  const db = database();
  db.sqlite.exec("INSERT INTO languages (id, project_id, tag, name, is_base) VALUES ('lang-ja', 'project-1', 'ja', 'Japanese', 0)");
  addString(db, "default", "a", { en: "Apple", vi: "Táo" });
  addString(db, "default", "b", { en: "Banana" });
  addString(db, "default", "bad", { en: "Bad one" });
  addString(db, "default", "nothing", { en: "" });
  for (let i = 0; i < 130; i++) addString(db, "web", `k${String(i).padStart(3, "0")}`, { en: `Text ${i}` });
  const texts = (tag) => {
    const rows = db.sqlite.prepare("SELECT k.namespace || '/' || k.key AS name, t.text FROM translations t JOIN keys k ON k.id = t.key_id WHERE t.language_id = ? AND t.text <> '' ORDER BY 1");
    return Object.fromEntries(rows.all(`lang-${tag}`).map((r) => [r.name, r.text]));
  };
  const { me, asked, close } = await instance(db, model({ "Bad one": "" }));
  try {
    const seen = await me.json("bulk", "fill", "--lang", "vi,ja", "--all", "--dry-run");
    assert.deepEqual([seen.dry_run, seen.operation, seen.matched, seen.changed], [true, null, 133, 132 + 133]);
    assert.deepEqual([asked.length, texts("ja")], [0, {}], "a dry run asks no model");

    const named = await me.json("bulk", "fill", "--lang", "vi", "--keys", "a,b");
    assert.deepEqual([named.matched, named.changed, texts("vi")], [1, 1, { "default/a": "Táo", "default/b": "vi: Banana" }]);
    assert.equal((await me.json("undo")).undone, 1);

    const said = await me.text("bulk", "fill", "--lang", "vi,ja", "--all");
    const failed = (language) => `  skipped: bad (default, ${language}): no translation that an app could show; another run tries again\n`;
    assert.ok(said.startsWith(`filled 263 texts\n${failed("vi")}${failed("ja")}to undo it`), said);
    assert.deepEqual([Object.keys(texts("vi")).length, Object.keys(texts("ja")).length, texts("vi")["default/a"], texts("vi")["web/k129"]], [132, 132, "Táo", "vi: Text 129"]);
    assert.ok(asked.every((body) => body.only_missing === true && body.keys.length <= 100), "nobody's text is written over");
    const operation = operationIn(said);
    assert.equal(await me.text("undo"), "undid fill: 263 texts\n");
    assert.deepEqual([texts("vi"), texts("ja")], [{ "default/a": "Táo" }, {}]);
    assert.equal((await me.fails(1, "undo", operation)).code, "conflict");

    const partly = await me.json("bulk", "fill", "--lang", "vi", "--keys", "b,typo");
    assert.deepEqual([partly.changed, partly.skipped], [1, [{ namespace: "default", key: "typo", reason: "not_found" }]]);
    assert.equal((await me.fails(1, "bulk", "fill", "--lang", "vi", "--keys", "typo")).code, "not_found");
    assert.equal(await me.text("bulk", "fill", "--lang", "vi", "--keys", "a"), "nothing to fill: none of the strings lacks a text in vi that the base language has\n");
  } finally {
    close();
  }
});

test("a run of translate is one action, however many calls it takes, and undo takes all of it back", { skip: NO_SQLITE }, async () => {
  const db = database();
  for (let i = 0; i < 130; i++) addString(db, "default", `k${String(i).padStart(3, "0")}`, { en: `Text ${i}` });
  const stored = () => db.sqlite.prepare("SELECT count(*) AS n FROM translations WHERE language_id = 'lang-vi' AND text <> ''").get().n;
  const { me, asked, close } = await instance(db, model({}));
  try {
    const said = await me.text("translate", "--lang", "vi");
    assert.ok(said.startsWith("vi: 130 translated, 0 still missing\nto undo it within 24 hours: locodeck undo "), said);
    assert.deepEqual([asked.length, stored()], [2, 130]);
    assert.equal(await me.text("undo"), "undid fill: 130 texts\n");
    assert.equal(stored(), 0);

    const { operation, translated } = await me.json("translate", "--lang", "vi");
    assert.deepEqual([translated, (await me.json("undo", operation)).undone], [130, 130]);
  } finally {
    close();
  }
});

test("bulk fill stops when the model is down, and leaves the rest where the day's limit ends", { skip: NO_SQLITE }, async () => {
  const filled = (count) => {
    const db = database();
    for (let i = 0; i < count; i++) addString(db, "default", `k${String(i).padStart(3, "0")}`, { en: "Ten chars." });
    return db;
  };
  // one string can be too much for the model; when the next call fails too, it is down
  const down = await instance(filled(3), model(new Error("out of order")));
  try {
    const { code, message } = await down.me.fails(1, "bulk", "fill", "--lang", "vi", "--all");
    assert.equal(code, "mt_unavailable");
    assert.match(message, /out of order/);
    assert.deepEqual(down.asked.map((body) => body.keys.length), [3, 2]);
  } finally {
    down.close();
  }

  const db = filled(150);
  const short = await instance(db, model(), { MT_DAILY_CHAR_LIMIT: "1200" });
  try {
    const res = await short.me.run("bulk", "fill", "--lang", "vi", "--all", "--json");
    const all = JSON.parse(res.stdout);
    assert.equal(res.status, 0, res.stdout);
    assert.equal(all.changed + all.skipped.length, 150);
    assert.ok(all.changed > 0 && all.skipped.every(({ reason }) => reason === "deferred"), JSON.stringify(all));
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM translations WHERE language_id = 'lang-vi' AND text <> ''").get().n, all.changed);
    const again = await short.me.fails(1, "bulk", "fill", "--lang", "vi", "--all");
    assert.equal(again.code, "quota_exceeded");
  } finally {
    short.close();
  }
});

test("an instance from before these commands is told apart, and nothing is sent to it", async () => {
  const asked = [];
  const older = await serve((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url === "/v1/health" ? { ok: true, version: "0.7.0" } : { data: [] }));
  });
  try {
    const me = shell({ slug: "elsewhere" }, { token: "a-token" }, { base: older.base });
    for (const args of [["tags"], ["bulk", "delete", "--all", "--yes"], ["undo"], ["trash"], ["members"], ["members", "set", "x@example.com", "--can", "view"], ["invite", "x@example.com", "--can", "view"]]) {
      const error = await me.fails(1, ...args);
      assert.equal(error.code, "instance_outdated", args.join(" "));
      assert.match(error.message, /needs locodeck 0\.8\.0 or newer, and .* runs 0\.7\.0/);
    }
    assert.deepEqual([...new Set(asked)], ["GET /v1/health"]);
  } finally {
    older.close();
  }
});
