// The commands of the CLI for the checks, the translation memory, the settings of a project and the notes of
// its languages. Each runs against the test server, which is then asked what changed. What AI reads and fills
// runs against the same routes in process, where the model is played by a function (test/sqlite-d1.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE, call, newProject, signUp } from "./strings-api.mjs";
import { BILLING, NO_SQLITE, database, model } from "./sqlite-d1.mjs";
import { NO_TERMINAL, addString, bodyOf, instance, serve, shell } from "./cli-shell.mjs";

const owner = await signUp("cli-checks");
const operationIn = (text) => /^to undo it within 24 hours: locodeck undo ([0-9a-f-]{36})$/m.exec(text)?.[1];

// A person on the project with this right.
async function member(p, name, permission) {
  const user = await signUp(name);
  const { status, body } = await call(owner.token, "POST", "/v1/team/invites", { email: user.email, projects: [{ slug: p.slug, permission }] });
  assert.equal(status, 201, JSON.stringify(body));
  const link = new URL(body.url.replace("/#/", "/"));
  const taken = await call(user.token, "POST", `/v1/invites/${link.pathname.split("/").pop()}/accept`, { token: link.searchParams.get("t") });
  assert.equal(taken.status, 200, JSON.stringify(taken.body));
  return user;
}

async function bus(name) {
  const p = await newProject(owner, name, ["vi", "ja"]);
  await p.write({
    "default/title": { en: "Find your bus", vi: "Tìm  xe buýt", ja: "バスを探す" },
    "default/wait": { en: "in {min} min", vi: "phút", ja: "{min}分" },
    "default/pair": { en: "{a} and {b}", vi: "và", ja: "{a}と{b}" },
    "web/x": { en: "Hello ", vi: "Chào", ja: "こんにちは " },
  });
  return p;
}
const textsOf = async (p, language) => Object.fromEntries((await p.ok("GET", `/translations?language=${language}&limit=200`)).data.map((row) => [row.key, row.text]));

// ---------- the checks ----------

test("qa lists errors and warnings of every language, and ends with 1 for an error", async () => {
  const p = await bus("cli-qa-all");
  const me = shell(p, owner);
  const vi = `pair [vi]
  error missing_placeholder: {a} is missing
  error missing_placeholder: {b} is missing
title [vi]
  warning space_mismatch: There are 2 spaces in a row
wait [vi]
  error missing_placeholder: {min} is missing
x (web) [vi]
  warning trailing_space_mismatch: The space at the end is missing
`;
  const fixable = (part = "") => `. 2 have one right answer: \`locodeck qa --fix${part}\` puts them right\n`;
  const all = await me.run("qa");
  assert.deepEqual([all.status, all.stderr], [1, ""]);
  assert.equal(all.stdout, `x (web) [en]\n  warning untrimmed: The text ends with a space\n${vi}3 errors and 3 warnings in en, ja and vi${fixable()}`);
  assert.deepEqual(await me.run("qa", "--lang", "vi"), { status: 1, stdout: `${vi}3 errors and 2 warnings in vi${fixable(" --lang vi")}`, stderr: "" });
  assert.deepEqual(await me.run("qa", "--lang", "ja"), { status: 0, stdout: "no issues for ja\n", stderr: "" });

  // what ends a build is the caller's choice
  const status = async (...args) => (await me.run("qa", ...args)).status;
  assert.deepEqual([await status("--fail-on", "never"), await status("--fail-on", "warning", "--lang", "en"), await status("--lang", "en"), await status("--fail-on", "error", "--lang", "ja,vi")], [0, 1, 0, 1]);

  // a script that has one is called with another
  assert.equal(await status("--fail-on", "warning", "--fail-on", "never"), 0);

  const report = JSON.parse((await me.run("qa", "--lang", "ja,vi", "--namespace", "default", "--json")).stdout);
  assert.deepEqual(Object.keys(report), ["languages", "data", "next_cursor", "errors", "warnings"]);
  assert.deepEqual([report.languages, report.errors, report.warnings, report.data.map((row) => row.key)], [["ja", "vi"], 3, 1, ["pair", "title", "wait"]]);
  const [{ fix, at }] = report.data[1].issues;
  assert.deepEqual([fix, at], ["Tìm xe buýt", [3, 5]]);
});

test("what somebody wrote does not steer the terminal of who reads it", async () => {
  const p = await newProject(owner, "cli-qa-controls", ["vi"]);
  await p.write({ "default/title": { en: "Hi \u001b[2J", vi: "\u001b]0;Mine\u0007 {name}\u009b1A" } });
  await p.ok("PATCH", "/languages/vi", { note: "Say\u001b[2J bạn\r\nalways" });
  const me = shell(p, owner);
  // everything but the ends of lines and tabs
  const isPlain = (text) => assert.doesNotMatch(text, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/, JSON.stringify(text));
  const { stdout } = await me.run("qa", "--lang", "vi");
  isPlain(stdout);
  assert.match(stdout, /\{name\} is not in the base text/);
  assert.equal(await me.text("languages", "note", "vi"), "Say\\u001b[2J bạn\\u000d\nalways\n");
  // JSON says the same as before
  const { note } = await me.json("languages", "note", "vi");
  assert.equal(note, "Say\u001b[2J bạn\r\nalways");
});

test("qa with a slip in it does not pass for a check without findings", async () => {
  const p = await bus("cli-qa-slips");
  const me = shell(p, owner);
  await p.ok("PATCH", "/keys/title", { tags: ["home"] });
  assert.equal((await me.run("qa", "--lang", "vi", "--tag", "home")).stdout.split("\n")[0], "title [vi]");
  for (const [args, message] of [
    [["vi"], /^usage: locodeck qa/],
    [["vi", "--fix"], /^usage: locodeck qa/],
    [["--fail-on", "errors"], /^--fail-on takes error, warning or never$/],
    [["--fail-on"], /^--fail-on needs a value$/],
    [["--failon", "warning"], /^qa has no --failon/],
    [["--lang", ""], /^--lang needs a value$/],
    [["--tag", ","], /^--tag needs a value$/],
    [["--fix", "--code", ""], /^--code needs a value$/],
    [["--fix", "--namespace", ""], /^--namespace needs a value$/],
    [["--code", "untrimmed"], /^--code goes with qa --fix and qa ignore$/],
    [["--fix", "--yes"], /^--yes goes with qa --spelling$/],
    [["--fix=no"], /^--fix takes no value$/],
    [["--lang", "vi", "--lang", "ja"], /^--lang comes twice/],
  ]) {
    assert.match((await me.fails(2, "qa", ...args)).message, message, args.join(" "));
  }
  assert.equal((await me.fails(1, "qa", "--tag", "hom")).code, "not_found");
  assert.equal((await me.fails(1, "qa", "--lang", "vi,fr")).code, "not_found");
  const unknown = await me.fails(1, "qa", "--fix", "--code", "spaces");
  assert.match(unknown.message, /^there is no check 'spaces'\. There are: missing_placeholder, /);
  const nowhere = await me.run("qa", "--lang", "vi", "--namespace", "wbe");
  assert.deepEqual([nowhere.status, nowhere.stdout, nowhere.stderr], [0, "no issues for vi\n", `note: 'wbe' of project '${p.slug}' has no strings\n`]);
  assert.equal((await textsOf(p, "vi")).title, "Tìm  xe buýt");
});

test("qa finds an inline tag that is gone, and a placeholder that one form of a plural lost", async () => {
  const p = await newProject(owner, "cli-qa-tags", ["pl"]);
  await p.write({
    "default/link": { en: 'Read <x id="1"/>the terms<x id="2"/>', pl: 'Przeczytaj <x id="1"/>regulamin' },
    "default/files": { en: "{n, plural, one {%d file} other {%d files}}", pl: "{n, plural, one {%d plik} few {pliki} many {%d plików} other {%d pliku}}" },
    // a form for one number alone can say it in words
    "default/one": { en: "{n, plural, one {%d file} other {%d files}}", pl: "{n, plural, =1 {jeden plik} one {%d plik} few {%d pliki} many {%d plików} other {%d pliku}}" },
  });
  const { status, stdout } = await shell(p, owner).run("qa", "--lang", "pl");
  assert.equal(status, 1);
  const [files, lost, link, tag, summary] = stdout.split("\n");
  assert.deepEqual([files, link], ["files [pl]", "link [pl]"], stdout);
  assert.ok(lost.startsWith("  error missing_placeholder: ") && lost.includes("%d") && lost.includes("few"), lost);
  assert.ok(tag.startsWith("  error missing_tag: ") && tag.includes('<x id="2"/>'), tag);
  assert.equal(summary, "2 errors and 0 warnings in pl");
});

test("qa --fix puts right what has one right answer, and undo takes it back", async () => {
  const p = await bus("cli-qa-fix");
  const me = shell(p, owner);
  const before = await textsOf(p, "vi");
  const some = await me.run("qa", "--fix", "--code", "space_mismatch,too_long");
  assert.equal(some.status, 1, "the errors stay");
  assert.ok(some.stdout.startsWith("fixed 1 text in 1 string\n  title [vi]: space_mismatch\nto undo it within 24 hours: locodeck undo "), some.stdout);
  assert.ok(!some.stdout.includes("space_mismatch: There"), "what is fixed is not in the list");
  assert.deepEqual(await textsOf(p, "vi"), { ...before, title: "Tìm xe buýt" });
  assert.equal(await me.text("undo", operationIn(some.stdout)), "undid fix: 1 text\n");
  assert.deepEqual(await textsOf(p, "vi"), before);

  const report = JSON.parse((await me.run("qa", "--fix", "--json")).stdout);
  assert.deepEqual([report.fixed.changed, report.fixed.changed_keys, report.errors, report.warnings], [2, 2, 3, 1]);
  assert.deepEqual(report.fixed.texts, [
    { namespace: "default", key: "title", language: "vi", codes: ["space_mismatch"] },
    { namespace: "web", key: "x", language: "vi", codes: ["trailing_space_mismatch"] },
  ]);
  assert.deepEqual(await textsOf(p, "vi"), { ...before, title: "Tìm xe buýt", x: "Chào " });
  const again = await me.run("qa", "--fix", "--fail-on", "never");
  assert.ok(again.stdout.startsWith("nothing to fix: no finding has one right answer\n"), again.stdout);
  assert.equal(again.status, 0);
  assert.ok((await me.run("qa", "--fix", "--code", "spelling")).stdout.startsWith("nothing to fix: no finding of spelling has one right answer\n"));

  // the same over chosen strings, for one who knows what to look for
  await me.json("undo");
  assert.equal(await me.text("bulk", "fix", "--code", "space_mismatch,trailing_space_mismatch", "--lang", "vi", "--all", "--dry-run"), "would fix 2 texts in 2 of 4 strings\ndry run: nothing was changed\n");
  assert.deepEqual(await textsOf(p, "vi"), before);
  const said = await me.text("bulk", "fix", "--code", "space_mismatch", "--lang", "vi,ja", "--keys", "title,wait");
  assert.ok(said.startsWith("fixed 1 text in 1 of 2 strings\n"), said);
  assert.equal(await me.text("undo", operationIn(said)), "undid fix: 1 text\n");
  assert.match((await me.fails(2, "bulk", "fix", "--lang", "vi", "--all")).message, /^bulk fix needs --code/);
  assert.match((await me.fails(2, "bulk", "approve", "--code", "untrimmed", "--lang", "vi", "--all")).message, /^--code goes with bulk fix$/);
  assert.equal((await me.fails(1, "bulk", "fix", "--code", "spaces", "--lang", "vi", "--all")).code, "validation");
});

test("a look that fails after a fix says what was fixed and how to undo it", async () => {
  const p = await bus("cli-qa-fix-cut");
  // the instance as it is, until something was fixed
  let isFixed = false;
  const cut = await serve(async (req, res) => {
    const body = await bodyOf(req);
    if (isFixed && req.url.includes("/qa?")) {
      res.writeHead(500, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { code: "internal", message: "Internal error" } }));
    }
    const { authorization } = req.headers;
    const answer = await fetch(BASE + req.url, { method: req.method, headers: { authorization, ...(body ? { "content-type": "application/json" } : {}) }, body });
    isFixed ||= req.url.endsWith("/bulk");
    res.writeHead(answer.status, { "content-type": "application/json" });
    res.end(await answer.text());
  });
  try {
    const me = shell(p, owner, { base: cut.base });
    const said = await me.run("qa", "--fix");
    assert.deepEqual([said.status, said.stdout], [1, ""]);
    assert.match(said.stderr, /^error: Internal error\. 2 texts in 2 strings were fixed before that\. Undo it with: locodeck undo \S+$/m);
    await shell(p, owner).json("undo");
    isFixed = false;
    const { message, details } = await me.fails(1, "qa", "--fix");
    assert.ok(message.endsWith(`locodeck undo ${details.operation}`), message);
  } finally {
    cut.close();
  }
});

test("bulk fix goes over more texts than a request checks, as one action", async () => {
  const p = await newProject(owner, "cli-fix-many", ["vi", "ja", "de"]);
  const keys = Array.from({ length: 1100 }, (_, i) => `k${String(i).padStart(4, "0")}`);
  for (const [language, text] of [["en", "Save the file"], ["vi", "Lưu  tệp"], ["ja", "保存"], ["de", "Datei  speichern"]]) {
    await p.ok("POST", "/import", { language, format: "flat-json", data: Object.fromEntries(keys.map((key) => [key, text])) });
  }
  const me = shell(p, owner);
  const wanted = ["bulk", "fix", "--code", "space_mismatch", "--lang", "vi,ja,de"];
  assert.equal(await me.text(...wanted, "--all", "--dry-run"), "would fix 2200 texts in 1100 of 1100 strings\ndry run: nothing was changed\n");
  const named = await me.json(...wanted, "--keys", keys.slice(0, 700).join(","));
  assert.deepEqual([named.matched, named.changed, named.changed_keys], [700, 1400, 700]);
  const all = await me.json("qa", "--fix", "--fail-on", "never");
  assert.deepEqual([all.fixed.changed, all.fixed.changed_keys, all.data.length], [800, 400, 0]);
  assert.equal((await me.json("undo", all.fixed.operation)).undone, 800);
  assert.equal((await me.json("undo", named.operation)).undone, 1400);
});

test("qa ignore puts one finding out of sight, and --undo brings it back", async () => {
  const p = await bus("cli-ignore");
  const me = shell(p, owner);
  const wait = ["qa", "ignore", "wait", "--lang", "vi", "--code", "missing_placeholder"];
  const pair = ["qa", "ignore", "pair", "--lang", "vi", "--code", "missing_placeholder"];
  const found = async (...args) => {
    const { data } = JSON.parse((await me.run("qa", "--lang", "vi", "--json", ...args)).stdout);
    return data.flatMap((row) => row.issues.map((it) => `${row.key} ${it.detail}${it.ignored ? " ignored" : ""}`));
  };
  assert.equal(await me.text(...wait), "wait [vi] is ignored from now on: missing_placeholder: {min} is missing\n");
  assert.ok(!(await found()).some((it) => it.startsWith("wait")));
  assert.ok((await found("--ignored")).includes("wait {min} is missing ignored"));
  assert.ok((await me.run("qa", "--lang", "vi", "--ignored")).stdout.includes("\nwait [vi]\n  ignored missing_placeholder: {min} is missing\n"));
  assert.equal(await me.text(...wait), "wait [vi] is ignored already: missing_placeholder: {min} is missing\n");

  // two findings of one check: it does not pick one
  const both = await me.fails(1, ...pair);
  assert.deepEqual([both.code, both.details], ["ambiguous", { details: ["{a} is missing", "{b} is missing"] }]);
  const one = await me.json(...pair, "--detail", "{a} is missing");
  assert.deepEqual([one.key, one.detail, one.ignored], ["pair", "{a} is missing", true]);
  // of the two, one is left to mean
  assert.equal((await me.json(...pair)).detail, "{b} is missing");
  // with every error out of sight the build passes
  assert.equal((await me.run("qa", "--lang", "vi")).status, 0);

  assert.equal(await me.text(...wait, "--undo"), "wait [vi] is back: missing_placeholder: {min} is missing\n");
  assert.equal(await me.text(...wait, "--undo"), "wait [vi] is not ignored: missing_placeholder: {min} is missing\n");
  assert.ok((await found()).includes("wait {min} is missing"));

  assert.match((await me.fails(1, "qa", "ignore", "wait", "--lang", "vi", "--code", "too_long")).message, /^the checks find no such too_long in 'wait' \[vi\]\. They find missing_placeholder$/);
  assert.match((await me.fails(1, "qa", "ignore", "wiat", "--lang", "vi", "--code", "too_long")).message, /^there is no string 'wiat' in 'default'/);
  assert.match((await me.fails(1, "qa", "ignore", "wait", "--lang", "vi", "--code", "long")).message, /^there is no check 'long'/);
  for (const args of [[], ["wait"], ["wait", "--lang", "vi"], ["wait", "--code", "too_long"], ["wait", "more", "--lang", "vi", "--code", "too_long"]]) {
    assert.match((await me.fails(2, "qa", "ignore", ...args)).message, /^usage: locodeck qa/);
  }

  // one who only looks changes nothing
  const viewer = shell(p, await member(p, "cli-viewer", "view"));
  assert.equal((await viewer.run("qa", "--lang", "vi")).status, 1);
  const refused = await viewer.fails(1, ...wait);
  assert.deepEqual([refused.code, refused.details], ["forbidden", { permission: "translate" }]);
  assert.equal((await viewer.fails(1, "qa", "--fix")).code, "forbidden");
});

// Reads each text as `said` answers it: [wrong, right] for a mistake, null when it breaks down.
function reader(said) {
  return {
    async run(_name, { messages }) {
      const mistakes = [];
      for (const { n, text } of JSON.parse(messages[1].content)) {
        const answer = said(text);
        if (answer === null) throw new Error("out of order");
        if (answer) mistakes.push({ n, wrong: answer[0], right: answer[1], kind: "spelling", why: "a rule" });
      }
      return { choices: [{ message: { content: JSON.stringify({ mistakes }) } }] };
    },
  };
}

test("qa --spelling says what a reading costs, asks, and reads what nobody had read", { skip: NO_SQLITE }, async () => {
  const db = database();
  for (let i = 0; i < 45; i++) addString(db, "default", `k${String(i).padStart(2, "0")}`, { en: "The street", vi: i === 44 ? "Die Strase" : "Das schöne Haus" });
  const { me, readings, close } = await instance(db, reader((text) => (text.includes("Strase") ? ["Strase", "Straße"] : undefined)), BILLING);
  try {
    // 44 texts of three words and one of two; without a terminal nobody can be asked
    const asked = await me.fails(2, "qa", "--lang", "vi", "--spelling");
    assert.deepEqual([asked.code, asked.message], ["yes_required", "this would read 45 texts in vi with AI, for 134 AI credits: pass --yes to do it"]);
    assert.ok(readings.length > 0 && readings.every((body) => body.dry_run), "nothing was read");
    if (!NO_TERMINAL) {
      const no = await me.typed("n\n", "qa", "--lang", "vi", "--spelling");
      assert.ok(no.stdout.includes("read 45 texts in vi with AI, for 134 AI credits? [y/N]"), no.stdout);
      assert.ok(no.stdout.includes("nothing was read"), no.stdout);
      assert.equal(no.status, 1);
      assert.ok(readings.every((body) => body.dry_run));
    }

    readings.length = 0;
    const said = await me.text("qa", "--lang", "vi", "--spelling", "--yes");
    assert.deepEqual(said.split("\n"), [
      "this will read 45 texts in vi with AI, for 134 AI credits",
      "45 texts are read, for 134 AI credits",
      "k44 [vi]",
      '  warning spelling: "Strase" should be "Straße": a rule',
      "0 errors and 1 warning in vi. 1 has one right answer: `locodeck qa --fix --lang vi` puts it right",
      "",
    ]);
    assert.equal(readings.length, 4, "one look at the costs, and three pages");
    assert.equal((await me.text("qa", "--lang", "vi", "--spelling")).split("\n")[0], "AI has read every text already");

    // with every language, and put right at once
    const report = await me.json("qa", "--spelling", "--yes", "--fix");
    assert.deepEqual(report.read, { texts: 45, credits_spent: 90, failed_keys: [] }, "the texts of the base language, of two words each");
    assert.deepEqual([report.fixed.changed, report.warnings], [1, 0]);
    assert.equal(db.sqlite.prepare("SELECT text FROM translations WHERE id = 'vi-default-k44'").get().text, "Die Straße");

    // what is off would not be shown
    db.sqlite.exec(`UPDATE projects SET checks = '{"spelling":"off","grammar":"off"}'`);
    const off = await me.fails(1, "qa", "--lang", "vi", "--spelling", "--yes");
    assert.equal(off.code, "checks_off");
    assert.match(off.message, /^spelling and grammar are off in vi, so AI does not read it/);
  } finally {
    close();
  }
});

test("qa --spelling names what AI could not read, and says how far it came when it stops", { skip: NO_SQLITE }, async () => {
  const strings = (n) => {
    const db = database();
    for (let i = 0; i < n; i++) addString(db, "default", `k${String(i).padStart(2, "0")}`, { en: `Word ${i}`, vi: `Wort ${i}` });
    return db;
  };
  const some = await instance(strings(14), reader((text) => (text === "Wort 13" ? null : undefined)), BILLING);
  try {
    const said = await some.me.text("qa", "--lang", "vi", "--spelling", "--yes");
    const [, read, unread, name] = said.split("\n");
    assert.deepEqual([read, unread, name], ["13 texts are read, for 26 AI credits", "1 text could not be read, which cost nothing. Another run tries again:", "  k13 (default, vi)"]);
  } finally {
    some.close();
  }

  // the first page is read, and then the model breaks down for good
  let left = 20;
  const down = await instance(strings(30), reader(() => (left-- > 0 ? undefined : null)), BILLING);
  try {
    const error = await down.me.fails(1, "qa", "--lang", "vi", "--spelling", "--yes");
    assert.equal(error.code, "mt_unavailable");
    assert.ok(error.message.endsWith("20 texts are read, for 40 AI credits. What AI found is kept: run it again for the rest"), error.message);
    assert.equal(down.readings.filter((body) => !body.dry_run).length, 3, "a page that fails is asked for twice");
  } finally {
    down.close();
  }
});

// ---------- settings and notes ----------

test("settings shows what a project has, and changes the memory and how much a check matters", async () => {
  const p = await bus("cli-settings");
  const me = shell(p, owner);
  const first = await me.text("settings");
  assert.match(first, /^about +\(nothing\)\nauto-mt +off\nmemory-fill +on\nshares-memory +on\n\ncheck +severity\n/);
  assert.match(first, /\nmissing_placeholder +error\n/);

  assert.equal(await me.text("settings", "--memory-fill", "off", "--shares-memory", "off"), `memory-fill off for ${p.slug}\nshares-memory off for ${p.slug}\n`);
  assert.equal(await me.text("settings", "--checks", "missing_placeholder=warning,space_mismatch=off"), `missing_placeholder: warning for ${p.slug}\nspace_mismatch: off for ${p.slug}\n`);
  assert.equal(await me.text("settings", "--checks", "trailing_space_mismatch=error", "--lang", "vi"), `trailing_space_mismatch: error for vi in ${p.slug}\n`);
  let project = await p.ok("GET", "");
  assert.deepEqual([project.memory_fill, project.shares_memory, project.checks.missing_placeholder, project.checks.space_mismatch], [false, false, "warning", "off"]);
  assert.deepEqual(project.languages.find((l) => l.tag === "vi").checks, { trailing_space_mismatch: "error" });
  const table = await me.text("settings");
  assert.match(table, /\ncheck +severity +vi\n/);
  assert.match(table, /\ntrailing_space_mismatch +warning +error\n/);
  const { stdout, status } = await me.run("qa", "--lang", "vi");
  assert.deepEqual([status, stdout.split("\n").at(-2).split(".")[0]], [1, "1 error and 3 warnings in vi"]);

  assert.equal(await me.text("settings", "--checks", "missing_placeholder=default"), `missing_placeholder: default for ${p.slug}\n`);
  assert.equal(await me.text("settings", "--checks", "trailing_space_mismatch=default", "--lang", "vi"), `trailing_space_mismatch: as the project has it for vi in ${p.slug}\n`);
  project = await p.ok("GET", "");
  assert.deepEqual([project.checks.missing_placeholder, project.checks.space_mismatch, project.languages.find((l) => l.tag === "vi").checks], ["error", "off", {}]);

  for (const [args, message] of [
    [["now"], /^usage: locodeck settings/],
    [["--memory-fil", "off"], /^settings has no --memory-fil/],
    [["--memory-fill", "of"], /^--memory-fill takes on or off$/],
    [["--checks", "spelling"], /^--checks takes <check>=error\|warning\|off\|default, and 'spelling' is not that$/],
    [["--checks", "spelling=hint"], /'spelling=hint' is not that$/],
    [["--checks", ""], /^--checks needs a value$/],
    [["--checks", "spelling=off,spelling=error"], /^--checks names spelling twice$/],
    [["--lang", "vi"], /^--lang says for which language --checks holds/],
    [["--lang", "vi", "--checks", "spelling=off", "--memory-fill", "on"], /^--lang says for which language --checks holds/],
    [["--lang", "vi,ja", "--checks", "spelling=off"], /^--lang takes one language here$/],
  ]) {
    assert.match((await me.fails(2, "settings", ...args)).message, message, args.join(" "));
  }
  assert.equal((await me.fails(1, "settings", "--checks", "speling=off")).code, "validation");
  assert.equal((await me.fails(1, "settings", "--checks", "spelling=off", "--lang", "fr")).code, "not_found");
  assert.equal((await p.ok("GET", "")).memory_fill, false);

  const editor = shell(p, await member(p, "cli-editor", "edit"));
  assert.match(await editor.text("settings"), /^about /);
  assert.deepEqual((await editor.fails(1, "settings", "--checks", "spelling=off")).details, { permission: "manage" });
});

test("languages note shows, changes and takes away what a translator has to know", async () => {
  const p = await bus("cli-notes");
  const me = shell(p, owner);
  assert.equal(await me.text("languages", "note", "vi"), "no note for vi\n");
  assert.equal(await me.text("languages", "note", "vi", " Say bạn, never quý khách. "), "note saved for vi\n");
  assert.equal(await me.text("languages", "note", "VI"), "Say bạn, never quý khách.\n");
  assert.equal((await p.ok("GET", "")).languages.find((l) => l.tag === "vi").note, "Say bạn, never quý khách.");
  assert.equal(await me.text("languages", "note", "vi", ""), "note cleared for vi\n");
  assert.equal((await me.json("languages", "note", "vi")).note, "");
  assert.match((await me.fails(2, "languages", "note")).message, /^usage: locodeck languages note/);
  assert.match((await me.fails(2, "languages", "note", "vi", "Say", "bạn")).message, /Put quotes around the text/);
  assert.equal((await me.fails(1, "languages", "note", "fr")).code, "not_found");
  assert.equal((await me.fails(1, "languages", "note", "fr", "Tutoyer")).code, "not_found");
  assert.equal((await me.fails(1, "languages", "note", "vi", "x".repeat(501))).code, "validation");
  const editor = shell(p, await member(p, "cli-note-editor", "edit"));
  assert.deepEqual((await editor.fails(1, "languages", "note", "vi", "Say bạn")).details, { permission: "manage" });
});

// ---------- the memory ----------

const TMX = `<?xml version="1.0" encoding="UTF-8"?>
<tmx version="1.4"><header srclang="en" segtype="sentence" o-tmf="x" adminlang="en" creationtool="x" creationtoolversion="1" datatype="plaintext"/><body>
<tu><tuv xml:lang="en"><seg>Cancel the trip</seg></tuv><tuv xml:lang="vi"><seg>Hủy chuyến đi</seg></tuv><tuv xml:lang="ja"><seg>旅行をキャンセル</seg></tuv></tu>
<tu><tuv xml:lang="en"><seg>Only English</seg></tuv></tu>
</body></tmx>`;

test("memory shows what was translated before for a string or a text, best first", async () => {
  // a person of their own, whose memory nobody else fills
  const person = await signUp("cli-memory");
  const p = await newProject(person, "cli-memory", ["vi"]);
  await p.write({ "default/save": { en: "Save changes", vi: "Lưu thay đổi" }, "default/save-all": { en: "Save all changes" }, "web/list": { en: "List" } });
  await p.ok("POST", "/translations/review", { key: "save", language: "vi", action: "approve" });
  const me = shell(p, person);
  const said = await me.text("memory", "save-all", "--lang", "vi");
  assert.match(said, new RegExp(`^ [5-9]\\d%  Lưu thay đổi\\n {6}for "Save changes": save \\(default\\) in ${p.slug}, approved, 20\\d\\d-\\d\\d-\\d\\d\\n$`));
  assert.match(await me.text("memory", "Save changes", "--lang", "vi"), /^100% {2}Lưu thay đổi\n/);
  const byKey = await me.json("memory", "save-all", "--lang", "vi");
  assert.deepEqual([byKey.key, byKey.namespace, byKey.data[0].from.key], ["save-all", "default", "save"]);
  assert.equal((await me.json("memory", "--text", "save-all", "--lang", "vi")).text, "save-all");
  assert.equal(await me.text("memory", "zebra", "--lang", "vi"), "no string is called 'zebra' in 'default', and the memory has nothing like it in vi\n");
  // a text that is called as a command
  assert.equal(await me.text("memory", "--text", "list", "--lang", "vi"), "the memory has nothing like it in vi\n");

  for (const args of [["Save", "changes", "--lang", "vi"], ["save-all"]]) assert.match((await me.fails(2, "memory", ...args)).message, /^usage: locodeck memory/);
  assert.match((await me.fails(2, "memory", "save", "--lang", "vi,ja")).message, /^memory takes one language$/);
  assert.match((await me.fails(2, "memory", "save", "--language", "vi")).message, /^memory has no --language/);
  assert.equal((await me.fails(1, "memory", "save", "--lang", "en")).code, "validation");

  // a key that only reads sees none of it; the login on this machine does
  const keys = { [p.slug]: await p.key("read") };
  assert.equal((await shell(p, {}, { keys }).fails(1, "memory", "save-all", "--lang", "vi")).code, "forbidden");
  assert.equal((await shell(p, person, { keys }).json("memory", "save-all", "--lang", "vi")).data.length, 1);
});

test("the entries that came from files are imported, listed, written out and deleted", async () => {
  const person = await signUp("cli-tmx");
  const me = shell({ slug: "none" }, person);
  assert.equal(await me.text("memory"), "(empty)\n");
  writeFileSync(join(me.cwd, "old.tmx"), TMX);
  assert.equal(await me.text("memory", "import", "old.tmx"), "old.tmx: 2 added, 0 replaced, 0 kept as they were\n  1 left out: it has no translation\nthe memory has 2 entries from files\n");
  assert.match(await me.text("memory", "import", "old.tmx"), /^old\.tmx: 0 added, 0 replaced, 2 kept as they were/);
  // a file of a Windows tool
  writeFileSync(join(me.cwd, "utf16.tmx"), Buffer.from(`\ufeff${TMX.replace("UTF-8", "UTF-16").replace("Hủy chuyến đi", "Bỏ chuyến đi")}`, "utf16le"));
  const changed = await me.json("memory", "import", "utf16.tmx", "--replace");
  assert.deepEqual([changed.added, changed.replaced, changed.total], [0, 1, 2]);

  const table = await me.text("memory", "list");
  assert.match(table, /^id +source +language +text +file +changed\n/);
  assert.match(table, /[0-9a-f-]{36} +Cancel the trip +vi +Bỏ chuyến đi +utf16\.tmx +20\d\d-\d\d-\d\d\n/);
  const found = await me.json("memory", "--search", "bỏ chuyến");
  assert.deepEqual([found.total, found.data.length, found.data[0].language], [1, 1, "vi"]);
  assert.equal((await me.json("memory", "list", "--lang", "ja")).data[0].text, "旅行をキャンセル");

  const written = await me.text("memory", "export");
  assert.ok(written.startsWith("<?xml") && written.includes("<seg>Bỏ chuyến đi</seg>"), written);
  assert.match(await me.text("memory", "export", "--lang", "ja", "--out", "to/new.tmx"), /^wrote to\/new\.tmx \(\d+ bytes\): the approved texts of your projects and the entries from files\n$/);
  const file = readFileSync(join(me.cwd, "to/new.tmx"), "utf8");
  assert.ok(file.includes("旅行をキャンセル") && !file.includes("Bỏ"), file);

  assert.match((await me.fails(2, "memory", "delete")).message, /takes the IDs of entries/);
  assert.match((await me.fails(2, "memory", "delete", "--all", found.data[0].id)).message, /takes the IDs of entries/);
  assert.equal((await me.fails(1, "memory", "delete", "no-such")).code, "not_found");
  assert.match((await me.fails(2, "memory", "delete", "--all")).message, /^this would delete all 2 entries from files in the memory of your account: pass --yes to do it\. It cannot be undone/);
  const one = await me.run("memory", "delete", found.data[0].id, "no-such");
  assert.deepEqual([one.status, one.stdout, one.stderr], [0, "deleted 1 entry\n", "note: 1 of the 2 were not there\n"]);
  if (!NO_TERMINAL) {
    const no = await me.typed("\n", "memory", "delete", "--all");
    assert.ok(no.stdout.includes("delete the only entry from files in the memory of your account? This cannot be undone. [y/N]"), no.stdout);
    assert.equal((await me.json("memory")).total, 1);
  }
  assert.equal(await me.text("memory", "delete", "--all", "--yes"), "deleted 1 entry\n");
  assert.equal((await me.json("memory")).total, 0);

  assert.match((await me.fails(2, "memory", "import", "no.tmx")).message, /^file 'no\.tmx' does not exist$/);
  assert.match((await me.fails(2, "memory", "import")).message, /^usage: locodeck memory/);
  assert.match((await me.fails(2, "memory", "list", "--mine")).message, /^memory list has no --mine/);
  const nothing = await me.fails(1, "memory", "import", "old.tmx", "--source", "fr");
  assert.deepEqual([nothing.code, nothing.details.unread.length > 0], ["invalid_file", true]);
  writeFileSync(join(me.cwd, "broken.tmx"), "not a tmx");
  assert.match((await me.fails(1, "memory", "import", "broken.tmx")).message, /broken\.tmx/);
});

test("memory export of one project is for its owner, and the entries for somebody signed in", async () => {
  const p = await newProject(owner, "cli-export", ["vi"]);
  await p.write({ "default/save": { en: "Save", vi: "Lưu" } });
  await p.ok("POST", "/translations/review", { key: "save", language: "vi", action: "approve" });
  const mine = await shell(p, owner).text("memory", "export", "--project", p.slug);
  assert.ok(mine.includes("<seg>Lưu</seg>"), mine);
  const manager = shell(p, await member(p, "cli-manager", "manage"));
  assert.equal((await manager.fails(1, "memory", "export", "--project", p.slug)).code, "forbidden");
  // the folder's project is not what is written out by itself
  assert.ok(!(await manager.text("memory", "export")).includes("Lưu"));
  assert.notEqual((await shell(p, {}, { keys: { [p.slug]: await p.key("read,write") } }).run("memory")).status, 0);
});

// Strings without a translation, of which the memory has one for the first.
function halfKnown(others = ["Buy a ticket"]) {
  const db = database();
  db.sqlite.exec("UPDATE projects SET memory_fill = 1");
  addString(db, "default", "old", { en: "Save changes", vi: "Lưu thay đổi" });
  db.sqlite.exec("UPDATE translations SET state = 'reviewed'");
  addString(db, "default", "same", { en: "Save changes" });
  others.forEach((en, i) => addString(db, "default", `new-${i}`, { en }));
  return db;
}

test("translate and bulk fill say how many texts came from the memory", { skip: NO_SQLITE }, async () => {
  const ai = model({});
  const { me, close } = await instance(halfKnown(), ai);
  try {
    assert.ok((await me.text("translate", "--lang", "vi")).startsWith("vi: 2 translated (1 from the memory, without credits), 0 still missing\n"));
    assert.deepEqual(ai.texts(), ["Buy a ticket"]);
    await me.json("undo");
    assert.ok((await me.text("bulk", "fill", "--lang", "vi", "--all")).startsWith("filled 2 texts (1 from the memory, without credits)\n"));
    await me.json("undo");
    const report = await me.json("translate", "--lang", "vi");
    assert.deepEqual([report.translated, report.from_memory], [2, 1]);
  } finally {
    close();
  }
});

test("where only the memory gives something, the reason why AI does not comes with it", { skip: NO_SQLITE }, async () => {
  for (const args of [["translate", "--lang", "vi"], ["bulk", "fill", "--lang", "vi", "--all"]]) {
    const db = halfKnown(["Buy a ticket", "Choose a seat", "Pay by card"]);
    const { me, close } = await instance(db, model(new Error("out of order")));
    try {
      const error = await me.fails(1, ...args);
      assert.equal(error.code, "mt_unavailable", args.join(" "));
      assert.match(error.message, /\b1 (text|key|translated)/, "it says what was done before that");
      assert.equal(db.sqlite.prepare("SELECT text FROM translations WHERE key_id = 'default-same' AND language_id = 'lang-vi'").get().text, "Lưu thay đổi");
    } finally {
      close();
    }
  }
});

// ---------- older instances ----------

test("an instance without the memory and severities is told apart, and qa --lang works with it as before", async () => {
  const asked = [];
  const rows = [{ key: "wait", namespace: "default", language: "vi", issues: [{ code: "missing_placeholder", detail: "{min} is missing" }] }];
  let found = rows;
  const older = await serve((req, res) => {
    asked.push(`${req.method} ${req.url.split("?")[0]}`);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url === "/v1/health" ? { ok: true, version: "0.8.0" } : { language: "vi", data: found, next_cursor: null }));
  });
  try {
    const me = shell({ slug: "elsewhere" }, { token: "a-token" }, { base: older.base });
    for (const args of [
      ["qa"],
      ["qa", "--lang", "vi", "--fail-on", "warning"],
      ["qa", "--lang", "vi", "--ignored"],
      ["qa", "--lang", "vi", "--fix"],
      ["qa", "--lang", "vi", "--spelling", "--yes"],
      ["qa", "ignore", "wait", "--lang", "vi", "--code", "missing_placeholder"],
      ["bulk", "fix", "--code", "untrimmed", "--lang", "vi", "--all"],
      ["memory"],
      ["memory", "Save", "--lang", "vi"],
      ["memory", "export"],
      ["memory", "delete", "--all", "--yes"],
      ["settings", "--checks", "spelling=off"],
      ["settings", "--memory-fill", "on"],
      ["settings", "--shares-memory", "off"],
      ["languages", "note", "vi"],
      ["languages", "note", "vi", "Say bạn"],
    ]) {
      const error = await me.fails(1, ...args);
      assert.equal(error.code, "instance_outdated", args.join(" "));
      assert.match(error.message, /needs locodeck 0\.9\.0 or newer, and .* runs 0\.8\.0/);
    }
    assert.deepEqual([...new Set(asked)], ["GET /v1/health"]);

    const said = await me.run("qa", "--lang", "vi");
    assert.deepEqual([said.status, said.stdout], [0, "wait [vi]\n  missing_placeholder: {min} is missing\n"]);
    assert.match(said.stderr, /^note: .* runs a version before 0\.9\.0, which does not tell errors from warnings\. So this ends with 0/);
    assert.deepEqual(await me.json("qa", "--lang", "vi"), { language: "vi", languages: ["vi"], data: rows, next_cursor: null });
    found = [];
    assert.equal(await me.text("qa", "--lang", "vi"), "no issues for vi\n");
  } finally {
    older.close();
  }
});
