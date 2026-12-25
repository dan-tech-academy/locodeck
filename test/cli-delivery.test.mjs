// The commands of the CLI for deliveries and sites. Each runs against the test server, which is then asked what
// changed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { BASE, join, newProject, signUp } from "./strings-api.mjs";
import { NO_TERMINAL, serve, shell } from "./cli-shell.mjs";

const owner = await signUp("cli-delivery");
const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
// what a command prints, with what is new in each run as <id>, <time> and <url>
const told = (text) =>
  text
    .replace(new RegExp(ID, "g"), "<id>")
    .replace(/\d{4}-\d\d-\d\d \d\d:\d\d UTC/g, "<time>")
    .replace(new RegExp(`${BASE}/p/[\\w-]{22}`, "g"), "<url>")
    .replace(/\d+ bytes/g, "<n> bytes");

async function shop(name) {
  const p = await newProject(owner, name, ["vi", "ja"]);
  await p.write({ "default/title": { en: "Welcome", vi: "Chào mừng" }, "web/pay": { en: "Pay now", vi: "Trả" } });
  return p;
}
const list = async (p) => (await p.ok("GET", "/deliveries")).data;
const titleAt = async (url) => (await fetch(`${url}/vi.json`).then((res) => res.json()).catch(() => ({}))).title;

test("a delivery is made with its address and how to get a file, listed, and published when somebody says so", async () => {
  const p = await shop("cli-delivery");
  const me = shell(p, owner);
  assert.equal(await me.text("delivery"), "no deliveries. `locodeck delivery add` puts the strings at a public address\n");

  const made = await me.text("delivery", "add");
  const all = "json; every language; every namespace; translated and reviewed texts";
  assert.equal(told(made), `made Website: <url>\n  ${all}\n  version 1, <time>: 4 texts in 6 files, <n> bytes\n  ID <id>\n  anybody can get its files: curl <url>/en.json\n`);
  const [, file] = /curl (.+)$/m.exec(made);
  assert.deepEqual(await (await fetch(file)).json(), { title: "Welcome" });

  const some = await me.text("delivery", "add", "Phone app", "--format", "arb", "--lang", "vi,JA", "--namespace", "web", "--tag", "-draft", "--state", "reviewed", "--manual");
  assert.equal(told(some), "made Phone app: <url>\n  arb; ja and vi; namespace web; tag -draft; reviewed texts; published by hand only\n  version 1, <time>: 0 texts in 2 files, <n> bytes\n  ID <id>\n  anybody can get its files: curl <url>/web/ja.arb\n");
  const app = (await list(p)).find((it) => it.name === "Phone app");
  assert.deepEqual([app.format, app.languages, app.namespaces, app.tag, app.state, app.automatic], ["arb", ["ja", "vi"], ["web"], "-draft", "reviewed", false]);

  await p.ok("PUT", "/translations", { namespace: "web", key: "pay", language: "vi", text: "Trả tiền", state: "reviewed" });
  const isThere = (it) => (it.automatic ? it.version === 2 : it.pending);
  for (let i = 0; i < 60 && !(await list(p)).every(isThere); i++) await delay(250);
  const listed = told(await me.text("delivery", "list"));
  assert.equal(listed, told(await me.text("delivery")));
  assert.ok(listed.includes("  ID <id>\n  changes since then wait: `locodeck delivery publish \"Phone app\"` brings them\n"), listed);
  assert.deepEqual((await me.json("delivery")).data, await list(p));

  assert.equal(told(await me.text("delivery", "publish", "Phone app")).split("\n")[0], "published Phone app: <url>");
  assert.equal(told(await me.text("delivery", "publish", "Phone app")).split("\n")[0], "nothing new in Phone app: <url>");
  assert.deepEqual([(await me.json("delivery", "publish", app.id)).version, (await list(p)).find((it) => it.id === app.id).strings], [2, 1]);
});

test("what is in a delivery changes, and the word all takes a limit away", async () => {
  const p = await shop("cli-delivery-set");
  const me = shell(p, owner);
  const { id, url } = await me.json("delivery", "add", "Web", "--lang", "vi", "--namespace", "default,web", "--tag", "x");
  assert.deepEqual([(await list(p))[0].namespaces, (await list(p))[0].strings], [["default", "web"], 0]);
  const now = await me.text("delivery", "set", "Web", "--lang", "all", "--namespace", "all", "--tag", "all", "--name", "App", "--format", "flat-yaml", "--manual");
  assert.equal(told(now), "changed App: <url>\n  flat-yaml; every language; every namespace; translated and reviewed texts; published by hand only\n  version 1, <time>: 0 texts in 2 files, <n> bytes\n  ID <id>\n  changes since then wait: `locodeck delivery publish App` brings them\n");
  const [row] = await list(p);
  assert.deepEqual([row.id, row.url, row.name, row.languages, row.namespaces, row.tag, row.automatic], [id, url, "App", null, null, null, false]);
  assert.deepEqual([(await me.json("delivery", "set", "App", "--automatic")).version, (await list(p))[0].strings], [2, 4]);
});

test("an older version comes back and stays, and publishing goes on", async () => {
  const p = await shop("cli-delivery-back");
  const me = shell(p, owner);
  const { url } = await me.json("delivery", "add", "--manual");
  await p.write({ "default/title": { vi: "Xin chào" } });
  await me.text("delivery", "publish");
  const [head, , newest, oldest] = (await me.text("delivery", "versions")).split("\n").map((line) => line.trimEnd().split(/ {2,}/));
  assert.deepEqual(head, ["version", "live", "published", "by", "files", "texts", "bytes", "changed"]);
  assert.deepEqual([newest[0], newest[1], newest[3], newest.at(-1)], ["2", "yes", "cli-delivery", "vi.json"]);
  assert.deepEqual([oldest[0], oldest[2], oldest.at(-1)], ["1", "cli-delivery", "en.json, ja.json, vi.json and 3 more"]);
  assert.deepEqual((await me.json("delivery", "versions", "Website")).data.map((it) => [it.version, it.live]), [[2, true], [1, false]]);

  const back = await me.text("delivery", "back", "1");
  assert.ok(told(back).startsWith("version 1 is back in Website: <url>\n"), back);
  const stays = "  it stays at version 1, though 2 is the newest: `locodeck delivery publish Website` goes on with what the project has now\n";
  assert.ok(back.endsWith(stays) && (await me.text("delivery")).endsWith(stays), back);
  for (let i = 0; i < 60 && (await titleAt(url)) !== "Chào mừng"; i++) await delay(400);
  assert.equal(await titleAt(url), "Chào mừng");
  assert.ok((await me.text("delivery", "publish")).startsWith("published Website: "));
  assert.deepEqual([(await list(p))[0].live_version, (await me.json("delivery", "back", "2", "Website")).held], [2, false]);
  assert.equal((await me.fails(1, "delivery", "back", "9")).code, "not_found");
});

test("a delivery is named by its ID, its name or its address, and is the only one without a word", async () => {
  const p = await shop("cli-delivery-names");
  const me = shell(p, owner);
  assert.match((await me.fails(1, "delivery", "publish")).message, /has no delivery: `locodeck delivery add` makes one$/);
  const one = await me.json("delivery", "add", "Web");
  assert.equal((await me.json("delivery", "publish")).id, one.id);
  const other = await me.json("delivery", "add", "Web");
  for (const word of [one.id, one.url, `${one.url}/`, `${one.url}/web/vi.json`, one.url.split("/").at(-1)]) {
    assert.equal((await me.json("delivery", "publish", word)).id, one.id, word);
  }
  const which = [one, other].map(({ id }) => `Web (${id})`).join(", ");
  assert.deepEqual(await me.fails(1, "delivery", "publish"), { code: "ambiguous", message: `project '${p.slug}' has 2 deliveries. Say which one: ${which}` });
  assert.deepEqual(await me.fails(1, "delivery", "rm", "Web", "--yes"), { code: "ambiguous", message: `2 deliveries are called 'Web'. Say which one by its ID: ${which}` });
  assert.deepEqual(await me.fails(1, "delivery", "versions", "Shop"), { code: "not_found", message: `project '${p.slug}' has no delivery 'Shop'. It has ${which}` });
});

test("an address ends only when somebody means it", async () => {
  const p = await shop("cli-delivery-end");
  const me = shell(p, owner);
  const { url } = await me.json("delivery", "add", "Web");
  const moves = await me.fails(2, "delivery", "set", "Web", "--new-address");
  assert.deepEqual(moves, { code: "yes_required", message: `this would give 'Web' another address, and take ${url} away from every app that uses it: pass --yes to do it. The old address does not come back` });
  const ends = await me.fails(2, "delivery", "rm", "Web");
  assert.deepEqual(ends, { code: "yes_required", message: `this would delete the delivery 'Web', and take ${url} away from every app that uses it: pass --yes to do it. This cannot be undone` });
  assert.equal((await list(p))[0].url, url);

  const moved = told(await me.text("delivery", "set", "Web", "--new-address", "--name", "Shop", "--yes"));
  assert.ok(moved.startsWith("changed Shop: <url>\n") && moved.endsWith("\n  the old address is gone within a minute\n"), moved);
  assert.notEqual((await list(p))[0].url, url);
  // also when nothing can be published there
  const refused = await me.fails(1, "delivery", "set", "Shop", "--new-address", "--tag", "nothing", "--yes");
  assert.equal(refused.code, "would_be_empty");
  assert.equal((await list(p))[0].url, refused.details.url);
  const words = await me.run("delivery", "set", "Shop", "--new-address", "--tag", "nothing-*", "--yes");
  assert.equal(words.status, 1);
  assert.ok(words.stderr.includes(`Its address is ${(await list(p))[0].url} now, and the old one is gone within a minute`), words.stderr);
  assert.equal(await me.text("delivery", "rm", "Shop", "--yes"), "deleted Shop. Its address is gone within a minute\n");
  assert.deepEqual(await list(p), []);
});

test("on a terminal it asks first", { skip: NO_TERMINAL }, async () => {
  const p = await shop("cli-delivery-asks");
  const me = shell(p, owner);
  const { url } = await me.json("delivery", "add", "Web");
  const no = await me.typed("n\n", "delivery", "rm", "Web");
  assert.equal(no.status, 1);
  const question = `delete the delivery 'Web', and take ${url} away from every app that uses it? This cannot be undone. [y/N] `;
  assert.ok(no.stdout.includes(question) && no.stdout.includes("nothing was changed"), no.stdout);
  assert.equal((await list(p)).length, 1);
  assert.equal((await me.typed("y\n", "delivery", "rm", "Web")).status, 0);
  assert.deepEqual(await list(p), []);
});

test("what the format cannot hold is said, and why publishing failed", async () => {
  const p = await shop("cli-delivery-left");
  const me = shell(p, owner);
  const two = (n, m) => `{n, plural, one {# ${n}} other {# ${n}s}} of {m, plural, one {# ${m}} other {# ${m}es}}`;
  await p.write({ "web/files": { en: two("file", "box"), vi: two("tệp", "hộp") } });
  const made = await me.text("delivery", "add", "Android", "--format", "android-xml", "--lang", "vi");
  assert.match(made, /\n  1 text left out:\n    files \(web\) \[vi\]: \S.+\n  anybody can get/);

  await p.ok("PATCH", "/keys/title", { tags: ["web"] });
  await me.text("delivery", "set", "Android", "--tag", "web");
  await p.ok("DELETE", "/tags/web");
  for (let i = 0; i < 60 && !(await list(p))[0].error; i++) await delay(250);
  const why = "It would have no strings any more, so the last version stays. Publish it yourself if that is meant";
  const said = await me.text("delivery");
  assert.ok(said.includes(`\n  the last publishing failed: ${why}\n`), said);
});

test("whoever may not manage the project reads them, and a saved key that only reads leaves it to the login", async () => {
  const p = await shop("cli-delivery-rights");
  const editor = shell(p, await join(owner, p, "cli-delivery-editor", "edit"));
  assert.equal((await editor.fails(1, "delivery", "add")).code, "forbidden");
  const me = shell(p, owner, { keys: { [p.slug]: await p.key("read") } });
  assert.ok((await me.text("delivery", "add")).startsWith("made Website: "));
  assert.equal((await editor.json("delivery")).data.length, 1);
  assert.equal((await editor.fails(1, "delivery", "rm", "Website", "--yes")).code, "forbidden");
  // the address shows the texts, so a key that may only write makes none
  const writer = shell(p, { token: undefined }, { keys: { [p.slug]: await p.key("write") } });
  assert.equal((await writer.fails(1, "delivery", "add", "By key")).code, "forbidden");
  assert.equal((await writer.fails(1, "delivery")).code, "forbidden");
  const both = shell(p, { token: undefined }, { keys: { [p.slug]: await p.key("read,write") } });
  assert.match(await both.text("delivery", "add", "By key"), /\n  anybody can get its files: curl http\S+\/en\.json\n$/);
});

test("the sites of a project", async () => {
  const p = await shop("cli-delivery-sites");
  const me = shell(p, owner);
  assert.equal(await me.text("sites"), "(empty)\n");
  assert.equal(await me.text("sites", "add", "https://Shop.example/cart"), "https://shop.example is on the list\n");
  assert.equal((await me.json("sites", "add", "http://localhost:3000")).origin, "http://localhost:3000");
  const { data } = await p.ok("GET", "/sites");
  const rows = (await me.text("sites")).trimEnd().split("\n").map((line) => line.split(/ {2,}/));
  assert.deepEqual([rows[0], rows.slice(2)], [["origin", "added"], data.map((it) => [it.origin, it.created_at.slice(0, 10)])]);
  assert.deepEqual((await me.json("sites", "list")).data, data);
  assert.equal(await me.text("sites", "rm", "https://shop.example"), "https://shop.example is off the list\n");
  assert.equal((await me.fails(1, "sites", "rm", "https://shop.example")).code, "not_found");
  assert.equal((await me.fails(1, "sites", "add", "http://shop.example")).code, "validation");
  assert.deepEqual((await p.ok("GET", "/sites")).data.map((it) => it.origin), ["http://localhost:3000"]);
});

test("what is unclear is refused before the instance is asked", async () => {
  const nowhere = shell({ slug: "none" }, { token: "a-token" }, { base: "http://127.0.0.1:9" });
  for (const [args, message] of [
    [["delivery", "resume"], /^usage: locodeck delivery/],
    [["delivery", "add", "My", "app"], /^usage: locodeck delivery/],
    [["delivery", "publish", ""], /^usage: locodeck delivery/],
    [["delivery", "set", "--name", "x"], /^usage: locodeck delivery/],
    [["delivery", "rm"], /^usage: locodeck delivery/],
    [["delivery", "back"], /^usage: locodeck delivery/],
    [["delivery", "back", "Website"], /^'Website' is not the number of a version/],
    [["delivery", "set", "Web"], /^nothing to change: usage: locodeck delivery/],
    [["delivery", "set", "Web", "--yes"], /^nothing to change: usage: locodeck delivery/],
    [["delivery", "add", "--lang", ","], /^--lang needs a value$/],
    [["delivery", "add", "--tag", ""], /^--tag needs a value$/],
    [["delivery", "add", "--namespace", " "], /^--namespace needs a value$/],
    [["delivery", "add", "--manual=no"], /^--manual takes no value$/],
    [["delivery", "add", "--automatic"], /^delivery add has no --automatic/],
    [["delivery", "set", "Web", "--manual", "--automatic"], /^--manual and --automatic do not go together$/],
    [["delivery", "add", "--namespace", "a", "--namespace", "b"], /^--namespace comes twice/],
    [["delivery", "publish", "--lang", "vi"], /^delivery publish has no --lang/],
    [["sites", "https://a.example"], /^usage: locodeck sites/],
    [["sites", "add"], /^usage: locodeck sites/],
    [["sites", "add", "a", "b"], /^usage: locodeck sites/],
    [["sites", "rm", ""], /^usage: locodeck sites/],
    [["sites", "list", "a"], /^usage: locodeck sites/],
    [["sites", "--all"], /^sites has no --all/],
  ]) {
    assert.match((await nowhere.fails(2, ...args)).message, message, args.join(" "));
  }
});

test("what other people wrote does not steer the terminal", async () => {
  const bad = "a\u001b[2J\u009b1m\u0007b\r\nc";
  const at = "2026-12-24T10:00:00.000Z";
  const row = {
    id: "d", name: bad, url: `https://x.example/p/${"k".repeat(22)}`, format: "json", extension: "json", languages: ["vi"], namespaces: [bad], tag: bad, state: "translated", automatic: true,
    version: 2, live_version: 1, held: true, pending: false, waits_until: null, published_at: at, files: 1, strings: 1, bytes: 1,
    missing_strings: 1, missing: [{ namespace: bad, key: bad, language: "vi", reason: bad }], error: bad, created_at: at,
  };
  const version = { version: 1, live: true, created_at: at, by: { type: "user", name: bad }, files: 1, strings: 1, bytes: 1, changed: [`${bad}/vi.json`], changed_files: 1 };
  const answers = {
    "GET /v1/health": { ok: true, version: "0.11.0" },
    "GET /v1/projects/x/deliveries": { data: [row] },
    "POST /v1/projects/x/deliveries": row,
    "GET /v1/projects/x/deliveries/d/versions": { data: [version] },
    "DELETE /v1/projects/x/deliveries/d": { ok: true },
    "GET /v1/projects/x/sites": { data: [{ origin: bad, created_at: at }] },
  };
  const played = await serve((req, res) => {
    const answer = answers[`${req.method} ${req.url}`];
    res.writeHead(answer ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(answer ?? { error: { code: "not_found", message: "no" } }));
  });
  try {
    const me = shell({ slug: "x" }, { token: "a-token" }, { base: played.base });
    for (const args of [["delivery"], ["delivery", "add"], ["delivery", "versions"], ["delivery", "rm", "d", "--yes"], ["delivery", "rm", "d"], ["delivery", "publish", "none"], ["sites"]]) {
      const { stdout, stderr } = await me.run(...args);
      const codes = (stdout + stderr).match(/\p{Cc}/gu).filter((code) => code !== "\n");
      assert.deepEqual([codes, (stdout + stderr).includes("a[2J1mb c")], [[], true], JSON.stringify(stdout + stderr));
    }
  } finally {
    played.close();
  }
});

test("an instance from before deliveries is told apart, and nothing is sent to it", async () => {
  const asked = [];
  const older = await serve((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, version: "0.10.0" }));
  });
  try {
    const me = shell({ slug: "elsewhere" }, { token: "a-token" }, { base: older.base });
    for (const args of [["delivery"], ["delivery", "add"], ["delivery", "publish"], ["sites"], ["sites", "add", "https://a.example"]]) {
      const error = await me.fails(1, ...args);
      assert.equal(error.code, "instance_outdated", args.join(" "));
      assert.match(error.message, /needs locodeck 0\.11\.0 or newer, and .* runs 0\.10\.0/);
    }
    assert.deepEqual([...new Set(asked)], ["GET /v1/health"]);
  } finally {
    older.close();
  }
});
