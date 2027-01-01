// Dashboard helpers that need no browser: language detection for imported files, the code
// snippets the dashboard shows, the plan, price and plan-limit helpers of the pricing and plan pages,
// the team and seat helpers, and what the page of API calls reads out of an OpenAPI document. They run
// in Node directly, without the test server.
import "./speak.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// snippets read the instance origin from location, as in the browser
globalThis.location = { origin: "https://locodeck.test" };
const { sdkSnippet, cliLines, mcpApps, restCurl } = await import("../public/js/snippets.js");
const { agentSetupPrompt } = await import("../public/js/agent-prompt.js");
const { detectLanguage, languageInName } = await import("../public/js/views/file-in.js");
const { FORMATS } = await import("../public/js/views/formats.js");
const { translateLine } = await import("../public/js/views/first-line.js");
const { addString, fillLanguage, keyFor, markWords, mtErrorMessage, patiently, placeholdersOf, withHoles, wordsIn } = await import("../public/js/views/shared.js");
const plans = await import("../public/js/plans.js");
const team = await import("../public/js/team.js");
const { errorDetail, errorState, isSeatSuspended } = await import("../public/js/ui/widgets.js");
const billing = await import("../public/js/views/billing.js");
const { portalButton, seatsPanel, seatFormState, seatChange, seatsAfterConflict } = billing;
const openapi = await import("../public/js/openapi.js");
const { fmtDay } = await import("../public/js/ui/dom.js");

// the API error envelope as api.js turns it into an error: { status, code, details }
function apiError(message, code, status, details) {
  return Object.assign(new Error(message), { status, code, details });
}

test("an imported file's name picks the most specific project language", () => {
  const tags = ["en", "en-GB", "de", "ch", "fr", "pt-BR", "zh-Hant", "vi"];
  const cases = {
    "en_GB.json": "en-GB",
    "en-gb.json": "en-GB",
    "de_CH.json": "de",
    "pt_BR.json": "pt-BR",
    "messages_fr.json": "fr",
    "messages.fr.json": "fr",
    "fr/messages.json": "fr",
    "app_en_GB.json": "en-GB",
    "zh-Hant-TW.json": "zh-Hant",
    "en-US.json": "en",
    "VI.json": "vi",
    "strings.xml": null,
  };
  for (const [name, tag] of Object.entries(cases)) assert.equal(detectLanguage(name, tags), tag, name);
  // a regional tag the project lacks falls back to its language, not to the region
  assert.equal(detectLanguage("pt_PT.json", ["pt", "en"]), "pt");
});

test("an exact locale in the name wins, and a region or script is never taken for a language", () => {
  // a whole dot segment that is a project tag beats a partial match elsewhere in the name
  assert.equal(detectLanguage("en_US.fr.po", ["en", "fr"]), "fr");
  assert.equal(detectLanguage("fr.en_US.po", ["en", "fr"]), "fr");
  // Canadian English, Brazilian Portuguese and Swiss French name no Catalan, Breton or Chamorro
  assert.equal(detectLanguage("en-CA.json", ["ca", "vi"]), null);
  assert.equal(detectLanguage("en_ca.json", ["ca", "vi"]), null);
  assert.equal(detectLanguage("pt-br.json", ["br", "en"]), null);
  assert.equal(detectLanguage("messages_fr_CH.json", ["ch", "en"]), null);
  assert.equal(detectLanguage("zh_Hant_TW.json", ["tw", "en"]), null);
  // falling back toward the language
  assert.equal(detectLanguage("messages_fr_CA.json", ["fr", "fr-CA", "ca"]), "fr-CA");
  assert.equal(detectLanguage("messages_fr_CA.json", ["fr", "ca"]), "fr");
  assert.equal(detectLanguage("es-419.json", ["es", "en"]), "es");
  // a language inside a longer name, in either case
  assert.equal(detectLanguage("app_en.arb", ["en", "vi"]), "en");
  assert.equal(detectLanguage("messages_EN.json", ["en", "vi"]), "en");
  assert.equal(detectLanguage("values-fr-rCA/strings.xml", ["fr", "en"]), "fr");
  // after a short word that is no language, an upper-case code is the language, not a region
  assert.equal(detectLanguage("app_FR.json", ["en", "fr"]), "fr");
  assert.equal(detectLanguage("web-DE.json", ["en", "de"]), "de");
  assert.equal(detectLanguage("ios_ES_MX.json", ["en", "es"]), "es");
  // an English word is no language beside other words, but where files are named that way or a region follows
  const words = ["en", "id", "it", "no"];
  for (const name of ["product-id.json", "user_id.json", "got-it.json", "yes-or-no.json", "no-results.csv", "app_id.json"]) assert.equal(detectLanguage(name, words), null, name);
  for (const [name, tag] of Object.entries({ "id.json": "id", "messages.it.json": "it", "it/home.json": "it", "app_id.arb": "id", "messages_no.properties": "no", "django_it.po": "it", "id_ID.json": "id", "home_it_IT.json": "it" })) assert.equal(detectLanguage(name, words), tag, name);
  // a three-letter language before its region is still one
  assert.equal(detectLanguage("fil_PH.json", ["en", "fil"]), "fil");
  assert.equal(detectLanguage("fil_PH.json", ["en", "ph"]), null);
  assert.equal(detectLanguage("xyz_DE.json", ["en", "de", "xyz"]), "xyz");
});

test("the SDK snippet escapes the sample key and text, and names a namespace other than default", () => {
  const snippet = sdkSnippet("my-app", "vi", 'a"b<c>', "</script><b>&'", "errors");
  assert.ok(snippet.includes('<span data-lk="a&quot;b&lt;c&gt;">&lt;/script&gt;&lt;b&gt;&amp;&#39;</span>'), snippet);
  assert.ok(snippet.includes('    namespace: "errors",'), snippet);
  assert.ok(snippet.includes('    project: "my-app",'), snippet);
  assert.ok(snippet.includes('baseUrl: "https://locodeck.test"'), snippet);
  // a slug or tag cannot end the inline script
  const hostile = sdkSnippet("x</script>", "vi\u2028");
  assert.ok(!hostile.includes("x</script>"), hostile);
  assert.ok(hostile.includes('"x\\u003c/script>"') && hostile.includes('"vi\\u2028"'), hostile);
  // the default namespace is what the SDK loads anyway
  assert.ok(!sdkSnippet("my-app", "vi", "k", "t").includes("namespace:"));
});

test("the agent setup prompt holds no key, pins the sign-in, the link and the MCP server to its instance, and names the file format", () => {
  const prompt = agentSetupPrompt({
    origin: "https://locodeck.test",
    project: { slug: "my-app", name: "My app", base_language: "en", languages: [{ tag: "en", is_base: true }] },
  });
  assert.ok(!/ldk_|--api-key|--token|--password/.test(prompt), "the prompt holds no secret and asks for none");
  // the agent asks for access, then waits for the owner's approval in the browser
  assert.match(prompt, /^ {3}locodeck login --project my-app --base-url https:\/\/locodeck\.test$/m);
  assert.match(prompt, /^ {3}locodeck login --project my-app --base-url https:\/\/locodeck\.test --wait$/m);
  assert.match(prompt, /^ {3}locodeck init --project my-app --base-url https:\/\/locodeck\.test --dir <folder> --format <format>$/m);
  // the commands that run before the repository is linked name the instance themselves
  const unlinked = prompt.match(/locodeck (login|init|mcp) --[^\n]*/g);
  assert.equal(unlinked.length, 6, unlinked.join("\n"));
  for (const command of unlinked) assert.match(command, / --base-url https:\/\/locodeck\.test(?=\s|\.\s|\.?$)/, command);
  for (const line of prompt.split("\n").filter((l) => /^ {3}(Cursor|VS Code) /.test(l))) {
    const config = JSON.parse(line.slice(line.indexOf("{")));
    const server = (config.mcpServers || config.servers).locodeck;
    assert.deepEqual(server.args, ["mcp", "--project", "my-app", "--base-url", "https://locodeck.test"]);
  }
  assert.match(prompt, /locodeck push --file <path> --lang <tag> --format <format>/);
  for (const { id } of FORMATS) assert.match(prompt, new RegExp(`(?<![\\w-])${id}(?![\\w-])`), id);
});

test("placeholders of web and phone apps are holes, the words of a plural's cases are not", () => {
  const cases = {
    "in {min} min, { name }": ["{min}", "{name}"],
    "Hello, %1$s. %d of %@, %lld": ["%1$s", "%d", "%@", "%lld"],
    "100% sure, 50%off, 5%% off": [],
    "%(count)d files": [],
    "{count, plural, one {file} other {{n} files, %d}}": ["{n}", "%d"],
    "{who, select, he {He} other {They}} and {he}": ["{he}"],
    "{open, {name}": ["{name}"],
    "": [],
  };
  for (const [text, holes] of Object.entries(cases)) assert.deepEqual(placeholdersOf(text), holes, text);
  assert.equal(withHoles("a {b} <c>").map(String).join(""), 'a <span class="hole">{b}</span> &lt;c&gt;');
  // nothing of the text is lost, whatever is in it
  for (const text of Object.keys(cases)) assert.equal(withHoles(text).map(String).join("").replace(/<[^>]*>/g, ""), text);
});

// Plays POST /translate for a namespace: `strings` holds what the model makes of each one that is
// missing, "ok", "broken" or "error". `asked` lists the keys that each call sent to the model.
// `meanwhile` hears of each call before the answer, as someone else who is at work there.
function translating(t, strings, meanwhile = () => {}) {
  const missing = new Map(Object.entries(strings));
  const asked = [];
  globalThis.localStorage = { getItem: () => null };
  t.after(() => delete globalThis.localStorage);
  t.mock.method(globalThis, "fetch", async (_path, { body }) => {
    const { limit, skip_keys = [] } = JSON.parse(body);
    const page = [...missing.keys()].filter((key) => !skip_keys.includes(key)).slice(0, limit);
    asked.push(page);
    if (asked.length > 50) throw new Error("it goes round and round");
    meanwhile(page, missing);
    if (missing.get(page[0]) === "error") {
      return Response.json({ error: { code: "mt_unavailable", message: "Machine translation backend failed", details: { key: page[0] } } }, { status: 502 });
    }
    const own = page.filter((key) => missing.has(key));
    const failed_keys = own.filter((key) => missing.get(key) !== "ok");
    for (const key of own) if (missing.get(key) === "ok") missing.delete(key);
    return Response.json({ translated: own.length - failed_keys.length, failed_keys, deferred_keys: [], remaining_missing: missing.size });
  });
  return { asked, missing };
}
const keysOf = (n, how, name) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${name}${i}`, how]));

test("filling a language gets past the strings that the model cannot do, and asks for each of them once", async (t) => {
  // more broken ones than a page holds, before the good ones
  const { asked, missing } = translating(t, { ...keysOf(12, "broken", "bad"), ...keysOf(15, "ok", "good"), last: "broken" });
  const steps = [];
  const failed = await fillLanguage("app", "vi", { missing: 28, only: "default", onStep: (res) => steps.push(res.translated) });
  assert.equal(failed, 13);
  assert.deepEqual([...missing.keys()], [...Object.keys(keysOf(12, "", "bad")), "last"]);
  const sent = asked.flat();
  assert.equal(new Set(sent).size, sent.length, "no string goes to the model twice");
  assert.deepEqual(steps, [0, 8, 7, 0]);
});

test("filling is one action from its first request to its last, also across languages", async (t) => {
  const named = [];
  const remaining = [1, 0, 0];
  globalThis.localStorage = { getItem: () => null };
  t.after(() => delete globalThis.localStorage);
  t.mock.method(globalThis, "fetch", async (_path, { body }) => {
    const { language, operation } = JSON.parse(body);
    named.push([language, operation]);
    return Response.json({ translated: 1, failed_keys: [], deferred_keys: [], remaining_missing: remaining.shift(), operation: operation || "op-1" });
  });
  const action = {};
  await fillLanguage("app", "vi", { missing: 2, only: "default", action });
  await fillLanguage("app", "ja", { missing: 1, only: "default", action });
  assert.deepEqual(named, [["vi", undefined], ["vi", "op-1"], ["ja", "op-1"]]);
});

test("filling a language goes on when someone else fills it at the same time", async (t) => {
  // the first two pages are done by the other one while the model is at them
  const { asked, missing } = translating(t, keysOf(45, "ok", "a"), (page, all) => asked.length < 3 && page.forEach((key) => all.delete(key)));
  assert.equal(await fillLanguage("app", "vi", { missing: 45, only: "default" }), 0);
  assert.deepEqual([missing.size, asked.length], [0, 5]);
  // strings that nobody can do are asked for once more and no longer
  const stuck = translating(t, { a: "gone" }, (page) => (page.length = 0));
  await fillLanguage("app", "vi", { only: "default" });
  assert.deepEqual([stuck.missing.size, stuck.asked.length], [1, 2]);
});

test("one string that stops the model does not stop the others, and a model that is down does", async (t) => {
  const one = translating(t, { bad: "error", good: "ok" });
  assert.equal(await fillLanguage("app", "vi", { only: "default" }), 1);
  assert.deepEqual([...one.missing.keys()], ["bad"]);
  const down = translating(t, keysOf(30, "error", "a"));
  await assert.rejects(fillLanguage("app", "vi", { only: "default" }), { code: "mt_unavailable", status: 502 });
  assert.equal(down.asked.length, 2);
});

test("the dashboard waits for a database that has too much to do, and does not take it for AI that is silent", async () => {
  const busy = apiError("The database has too much to do at the moment. Wait 10 seconds, and look whether a change went in before you make it again.", "overloaded", 503, { retry_after: 0.01 });
  let asked = 0;
  const waits = [];
  const answer = await patiently(async () => { if (asked++ < 2) throw busy; return "in"; }, { going: () => true, onWait: (on) => waits.push(on) });
  assert.deepEqual([answer, asked, waits], ["in", 3, [true, false, true, false]]);
  asked = -10;
  await assert.rejects(patiently(async () => { asked++; throw busy; }, { going: () => true }), { code: "overloaded" });
  assert.equal(asked, -4, "the first try and five more");
  assert.equal(mtErrorMessage(busy).detail, busy.message);
});

test("a daily limit says what is used up and by whom, and AI is not taken for changes", async () => {
  const resets_at = "2026-12-25T00:00:00.000Z";
  const time = new Date(resets_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const refused = (scope, limit) => mtErrorMessage(apiError("Paused until 00:00 UTC.", "quota_exceeded", 429, { metric: "mt_characters", scope, limit, used: limit, resets_at }));
  assert.deepEqual(refused("account", 600_000), { title: "Enough AI for today", detail: `This project’s account has used its 600,000 characters. More at ${time}.` });
  assert.deepEqual(refused("instance", 6_000_000), { title: "Enough AI for today", detail: `This server has used its 6,000,000 characters. More at ${time}.` });

  // the budget of database rows answers with the same code and scopes: this is what the server says
  const { checkWriteBudget } = await import("../worker/limits.ts");
  const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [{ metric: "rows", used: 10 }, { metric: "rows:user:u1", used: 10 }] }) }) }) };
  for (const env of [{ ACCOUNT_DAILY_WRITE_LIMIT: "10" }, { DAILY_WRITE_LIMIT: "10" }]) {
    const err = await checkWriteBudget(db, env, { type: "user", userId: "u1" }).then(() => null, (e) => e);
    assert.equal(err?.code, "quota_exceeded");
    const { title, detail } = mtErrorMessage(err);
    assert.equal(title, "Enough changes for today");
    assert.ok(detail.startsWith(err.message), detail);
  }
});

test("a string gets its key from the first words of its text, in a form that every app can use", () => {
  const cases = {
    "Good morning": "good_morning",
    "Buy ticket!": "buy_ticket",
    "Your ticket is valid until midnight, on every bus": "your_ticket_is_valid_until",
    "Hello, {name}": "hello_name",
    "Chào buổi sáng": "chao_buoi_sang",
    "Đặt vé": "dat_ve",
    "{count, plural, one {# seat left} other {# seats left}}": "one_seat_left_other_seats",
    // an Android resource, a Dart getter and a Java field cannot be called these, nor start with a digit
    Continue: "continue_text",
    New: "new_text",
    "Continue now": "continue_now",
    "2 seats left": "text_2_seats_left",
    "おはよう": "text",
    "🎉": "text",
    "": "text",
  };
  for (const [text, key] of Object.entries(cases)) {
    assert.equal(keyFor(text), key, text);
    assert.match(keyFor(text), /^[a-z][a-z0-9_]*$/);
  }
});

test("a key made from a text takes a number when it is in use, and a key someone wrote does not", async (t) => {
  const asked = [];
  const used = new Set(["good_morning", "good_morning_2"]);
  globalThis.localStorage = { getItem: () => null };
  t.after(() => delete globalThis.localStorage);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { key } = JSON.parse(init.body);
    asked.push(key);
    const body = used.has(key) ? { error: { code: "conflict", message: `Key '${key}' already exists` } } : { id: "k1", namespace: "default", key };
    return new Response(JSON.stringify(body), { status: used.has(key) ? 409 : 201, headers: { "Content-Type": "application/json" } });
  });
  assert.equal((await addString("bus", { text: "Good morning" })).key, "good_morning_3");
  assert.deepEqual(asked, ["good_morning", "good_morning_2", "good_morning_3"]);
  asked.length = 0;
  await assert.rejects(addString("bus", { key: "good_morning", text: "Good morning" }), { status: 409 });
  assert.deepEqual(asked, ["good_morning"]);
  // where the small numbers are gone too, it does not walk through all of them
  for (let n = 1; n < 100; n++) used.add(n === 1 ? "text" : `text_${n}`);
  asked.length = 0;
  assert.match((await addString("bus", { text: "おはよう" })).key, /^text_\d{4}$/);
  assert.ok(asked.length < 8);
});

// Stands in for a project with one string. `now` is its translation, `model` what the model writes and
// `lost` drops the answer of the first call after its work is done. `asked` counts the model's calls.
function lineOf(t, { now = "", model = "Chào", lost = false, later = 0 } = {}) {
  const world = { now, asked: 0, looked: 0 };
  globalThis.localStorage = { getItem: () => null };
  t.after(() => delete globalThis.localStorage);
  t.mock.method(globalThis, "fetch", async (url, { method = "GET", body }) => {
    if (method === "GET") {
      world.looked++;
      if (later && world.looked === later) world.now = model;
      return Response.json({ data: [{ key: "hi_there", translations: {} }, { key: "hi", translations: { vi: world.now ? { text: world.now } : null } }], next_cursor: null });
    }
    assert.deepEqual(JSON.parse(body), { language: "vi", namespace: "default", keys: ["hi"], only_missing: true });
    world.asked++;
    const translated = model && model !== world.now ? 1 : 0;
    world.now = model || world.now;
    if (lost && world.asked === 1) throw new TypeError("Failed to fetch");
    return Response.json({ translated, credits: { plan_left: 99, purchased: 0 } });
  });
  return world;
}
const line = { key: "hi", namespace: "default" };

test("a typed line is translated once, and what is stored counts", async (t) => {
  const world = lineOf(t);
  const left = [];
  assert.equal(await translateLine("app", line, "vi", { onCredits: (c) => left.push(c.plan_left) }), "Chào");
  assert.deepEqual([world.asked, left], [1, [99]]);
  // the same words again count as nothing translated, and the translation is there all the same
  assert.equal(await translateLine("app", line, "vi"), "Chào");
});

test("trying a line again after a lost answer finds the translation and does not pay for it twice", async (t) => {
  const world = lineOf(t, { lost: true });
  await assert.rejects(translateLine("app", line, "vi"));
  assert.equal(await translateLine("app", line, "vi", { look: true }), "Chào");
  assert.equal(world.asked, 1);
});

test("a line waits for the project that translates by itself, and asks the model only when nothing came", async (t) => {
  const world = lineOf(t, { later: 3 });
  assert.equal(await translateLine("app", line, "vi", { look: true, until: Date.now() + 5000, every: 1 }), "Chào");
  assert.deepEqual([world.looked, world.asked], [3, 0]);
  const never = lineOf(t);
  assert.equal(await translateLine("app", line, "vi", { look: true, until: Date.now() + 20, every: 5 }), "Chào");
  assert.equal(never.asked, 1);
  assert.ok(never.looked >= 3);
  const silent = lineOf(t, { model: "" });
  assert.equal(await translateLine("app", line, "vi"), "");
  assert.equal(silent.asked, 1);
});

test("a file name tells a language that the project lacks", () => {
  const common = ["vi", "ja", "pt-BR", "zh-Hans", "zh-Hant", "fil", "de"];
  const cases = {
    "vi.json": "vi", "zh-CN.json": "zh-CN", "zh_TW.json": "zh-TW", "zh.json": "zh", "zh-cn.json": "zh-CN", "app_zh_Hant.arb": "zh-Hant", "app.ka.po": "ka",
    "no.json": "no", "app_vi.arb": "vi", "home-de.json": "de", "vi_home.json": "vi", "fil.json": "fil", "pt-br.json": "pt-BR",
    "strings.xml": null, "messages.po": null, "my-app.json": null, "to-do.json": null, "sign-up.json": null, "sign-in.json": null, "in.json": "id", "product-id.json": null, "got-it.json": null, "id.json": "id", "app_id.arb": "id", "en-GB.json": "en-GB", "main.json": null, "i18n.json": null, "v2.csv": null,
  };
  for (const [name, tag] of Object.entries(cases)) assert.equal(languageInName(name, common), tag, name);
});

// What the CLI gets when this line is typed into a shell, or null when the shell runs nothing.
const EMPTY = mkdtempSync(join(tmpdir(), "locodeck-typed-"));
function typed(line) {
  const { status, stdout } = spawnSync("sh", ["-c", `locodeck() { printf '%s\\n' "$@"; }\n${line}`], { cwd: EMPTY, encoding: "utf8" });
  return status === 0 ? stdout.split("\n").slice(0, -1) : null;
}

test("the lines for the terminal name the project, and those about one string its key and namespace", () => {
  const lines = cliLines({ slug: "my-app", lang: "vi", key: "home.title" });
  assert.equal(lines.login, "locodeck login --project my-app --wait");
  assert.equal(lines.pull.code, "locodeck pull --project my-app");
  assert.equal(lines.set.code, 'locodeck set home.title --lang vi --text "..." --namespace default --project my-app');
  // the key that login saves may not translate, so that line brings a token
  assert.match(lines.translate.code, / --token ldk_pat_\.\.\.$/);

  // two namespaces can hold the same key, and a linked folder has a namespace of its own: the line says which is meant
  const about = (key, namespace) => ({
    set: ["set", key, "--lang", "vi", "--text", "...", "--namespace", namespace, "--project", "my-app"],
    review: ["review", key, "approve", "--lang", "vi", "--namespace", namespace, "--project", "my-app"],
    shot: ["shot", key, "--file", "screen.png", "--namespace", namespace, "--project", "my-app"],
  });
  for (const [key, namespace] of [["title", "default"], ["button.title", "Checkout screen"], ["Where to?", "web"], ["Don't go", "it’s"], ["Đặt vé (1)", "màn hình"]]) {
    for (const [cmd, words] of Object.entries(about(key, namespace))) assert.deepEqual(typed(cliLines({ slug: "my-app", lang: "vi", key, namespace })[cmd].code), words);
  }
  // a name that quotes do not carry through every shell is left to fill in, and that line runs nothing as it is
  for (const name of ["a; rm -rf ~", "$(id)", "$HOME", "`id`", 'say "hi"', "say “hi”", "Hi!there", "100%", "a&b", "a\\b", "a\nb", "--all", " a", ""]) {
    for (const [facts, gap] of [[{ key: name }, "set <key> --lang vi"], [{ key: "title", namespace: name }, "--namespace <namespace> --project"]]) {
      for (const cmd of ["set", "review", "shot"]) assert.equal(typed(cliLines({ slug: "my-app", ...facts })[cmd].code), null, `${cmd}, ${JSON.stringify(facts)}`);
      assert.ok(cliLines({ slug: "my-app", ...facts }).set.code.includes(gap), JSON.stringify(facts));
    }
  }
  // the one file is run with node, and PowerShell sets a variable its own way
  assert.equal(cliLines({ slug: "my-app" }, "file").pull.code, "node locodeck.mjs pull --project my-app");
  assert.equal(cliLines({ slug: "my-app" }, "windows").ci.code, '$env:LOCODECK_API_KEY="ldk_prj_..."; locodeck pull --project my-app');
  assert.equal(cliLines({ slug: "my-app" }).ci.code, "LOCODECK_API_KEY=ldk_prj_... locodeck pull --project my-app");
});

test("every app gets the MCP server of this instance, in the form it reads", () => {
  const apps = mcpApps();
  assert.ok(apps.find((a) => a.id === "token").also, "Claude Code takes a token too");
  assert.equal(new Set(apps.map((a) => a.id)).size, apps.length);
  for (const app of apps) {
    assert.ok(app.label && app.then, app.id);
    if (app.lang === "json") {
      const server = Object.values(JSON.parse(app.code))[0].locodeck;
      assert.ok(server.command ? server.command === "locodeck" : server.url === "https://locodeck.test/mcp", app.id);
    } else assert.ok(app.code.includes("https://locodeck.test/mcp"), app.id);
    if (app.also) assert.match(app.also, /^claude mcp add --transport http locodeck https:\/\/locodeck\.test\/mcp \\\n {2}--header "Authorization: Bearer <token>"$/, app.id);
  }
  assert.equal(restCurl("/v1/projects/a/export?language=vi&format=csv").split(" \\\n")[0], 'curl "https://locodeck.test/v1/projects/a/export?language=vi&format=csv"', "a shell would cut an address with & in two");
});

test("prices read from the currency's smallest unit and drop decimals only when whole", () => {
  const { formatMoney, priceParts, priceLabel } = plans;
  assert.equal(formatMoney(900, "usd"), "$9");
  assert.equal(formatMoney(2900, "USD"), "$29");
  assert.equal(formatMoney(999, "usd"), "$9.99");
  assert.equal(formatMoney(950, "usd"), "$9.50");
  assert.equal(formatMoney(6000, "usd"), "$60");
  // zero-decimal currencies are whole units already
  assert.equal(formatMoney(1000, "jpy"), "¥1,000");
  assert.equal(formatMoney(900, "cad"), "CA$9", "the dollars of another country");
  // an unknown or missing currency shows the number, never a made-up symbol
  assert.equal(formatMoney(900, "not-a-currency"), "9");
  assert.equal(formatMoney(950, undefined), "9.50");
  assert.equal(formatMoney("abc", "usd"), "");

  assert.deepEqual(priceParts({ amount: 900, currency: "usd", interval: "month" }), { amount: "$9", period: "a month" });
  assert.deepEqual(priceParts({ amount: 0, currency: "usd", interval: "month" }), { amount: "$0", period: "" });
  assert.equal(priceLabel({ amount: 2900, currency: "usd", interval: "year" }), "$29 a year");
  // a credit pack is paid once
  assert.equal(priceLabel({ amount: 500, currency: "usd", interval: null }), "$5");
  assert.equal(priceParts(null), null);
  assert.equal(priceLabel(null), "");
});

test("unlimited figures read as Unlimited, and usage stays between 0 and 100 percent", () => {
  const { limitLabel, isUnlimited, usagePercent } = plans;
  assert.equal(limitLabel(null), "Unlimited");
  assert.equal(limitLabel(20000), "20,000");
  assert.equal(limitLabel(1), "1");
  assert.equal(limitLabel(0), "0");
  assert.equal(limitLabel(undefined), "Unknown", "a missing figure is not unlimited");
  assert.equal(limitLabel("abc"), "Unknown");
  assert.ok(isUnlimited(null) && !isUnlimited(undefined) && !isUnlimited(0));

  assert.equal(usagePercent(5000, 20000), 25);
  assert.equal(usagePercent(25000, 20000), 100, "over the limit fills the bar, no further");
  assert.equal(usagePercent(-3, 100), 0);
  assert.equal(usagePercent(0, 0), 100, "a limit of nothing is full");
  assert.equal(usagePercent(5000, null), null);
  assert.equal(usagePercent(5000, undefined), null);
});

test("the words gauge measures what the account holds against the plan being looked at", () => {
  const { wordsGauge } = billing;
  const account = { usage: { words: 17420 } };
  assert.deepEqual(wordsGauge(account, { words: 20000 }), { level: 87.1, n: "17,420", line: "of 20,000 in all languages", full: false });
  assert.deepEqual(wordsGauge({ usage: { words: 20000 } }, { words: 20000 }), { level: 100, n: "20,000", line: "Full until you delete some", full: true });
  assert.deepEqual(wordsGauge(account, { words: 10000 }), { level: 100, n: "17,420", line: "over 10,000 until you delete some", full: true });
  assert.equal(wordsGauge(account, { words: null }).line, "no limit");
  assert.equal(wordsGauge(account, { words: null }).full, false);
  assert.equal(wordsGauge({}, { words: 20000 }).n, "0");
});

test("the credits gauge shows what is left of the account's own, bought ones apart, and what another plan gives", () => {
  const { creditsGauge } = billing;
  const end = new Date(Date.now() + 9 * 86400e3).toISOString();
  const day = fmtDay(end);
  assert.match(day, /^\d+ \w+$/, "a day of this year needs no year");
  const account = { plan: { id: "plus" }, credits: { plan_left: 400, plan_allowance: 1000, purchased: 0, period_end: end } };
  const plus = { id: "plus", monthly_credits: 1000 };
  assert.deepEqual(creditsGauge(account, plus), { level: 40, n: "400", line: `left until ${day}`, empty: false });
  const packs = { ...account, credits: { ...account.credits, purchased: 5000 } };
  assert.deepEqual(creditsGauge(packs, plus), { level: 90, n: "5,400", line: `400 until ${day}, 5,000 to keep`, empty: false });
  assert.deepEqual(creditsGauge({ ...account, credits: { ...account.credits, plan_left: 0 } }, plus), { level: 0, n: "0", line: `1,000 more on ${day}`, empty: true });
  assert.deepEqual(creditsGauge(account, { id: "pro", monthly_credits: 10000 }), { level: 100, n: "10,000", line: "a month", empty: false });
  assert.equal(creditsGauge({ plan: { id: "plus" }, credits: { plan_left: null, plan_allowance: null } }, plus).n, "No limit");
});

test("a plan_limit error is known by its code and offers the way to the billing page", () => {
  const { isPlanLimit, planLimitTitle, BILLING_HREF } = plans;
  const details = { limit: "words", plan: "free", used: 19990, allowed: 20000, needed: 400, upgrade_url: "https://locodeck.test/#/billing" };
  const limited = apiError("This change would store more words than the Free plan allows.", "plan_limit", 402, details);
  assert.equal(BILLING_HREF, "#/billing");
  assert.ok(isPlanLimit(limited));
  assert.ok(!isPlanLimit(apiError("Too many requests", "rate_limited", 429)));
  assert.ok(!isPlanLimit(apiError("Payment required", "http", 402)), "the code decides, not the status alone");
  assert.ok(!isPlanLimit("plan_limit") && !isPlanLimit(null));

  assert.equal(planLimitTitle(limited), "Word limit reached");
  assert.equal(planLimitTitle({ code: "plan_limit", details: { limit: "credits" } }), "Not enough AI credits");
  assert.equal(planLimitTitle({ code: "plan_limit", details: { limit: "api_keys" } }), "API key limit reached");
  assert.equal(planLimitTitle({ code: "plan_limit" }), "Plan limit reached");

  // boxes and dialogs: the message and the Upgrade action
  const callout = String(errorDetail(limited));
  assert.match(callout, /This change would store more words than the Free plan allows\./);
  assert.match(callout, /<a class="btn btn--primary btn--sm" href="#\/billing">Upgrade<\/a>/);
  // a field error keeps to one line with a link
  assert.match(String(errorDetail(limited, { inline: true })), /allows\. <a class="link" href="#\/billing">Upgrade<\/a>$/);
  // other errors and plain messages stay as they were, escaped
  assert.equal(String(errorDetail(apiError("Bad <input>", "validation", 400))), "Bad &lt;input&gt;");
  assert.equal(String(errorDetail("Choose at least one scope.")), "Choose at least one scope.");
  assert.ok(!String(errorDetail(apiError("Nope", "forbidden", 403))).includes("Upgrade"));

  const state = String(errorState(limited));
  assert.match(state, /Word limit reached/);
  assert.match(state, /href="#\/billing">Upgrade</);
  assert.match(state, /data-action="retry"/);
  assert.ok(!String(errorState(apiError("Server error", "internal", 500))).includes("Upgrade"));
});

test("a whole number typed by a person may group its digits, and nothing else passes", () => {
  const { parseWholeNumber } = plans;
  assert.equal(parseWholeNumber("500000"), 500000);
  assert.equal(parseWholeNumber("5,000"), 5000);
  assert.equal(parseWholeNumber(" 1 000 000 "), 1000000);
  assert.equal(parseWholeNumber("0"), 0);
  for (const bad of ["", "   ", null, "-1", "1.5", "1e6", "ten", "99999999999999999999"]) assert.ok(Number.isNaN(parseWholeNumber(bad)), String(bad));
});

test("addresses from the API are followed only with web schemes", () => {
  const { safeUrl } = plans;
  assert.equal(safeUrl("https://sandbox.polar.sh/checkout/abc"), "https://sandbox.polar.sh/checkout/abc");
  assert.equal(safeUrl("http://127.0.0.1:8790/checkout/abc"), "http://127.0.0.1:8790/checkout/abc");
  assert.equal(safeUrl("javascript:alert(1)"), "");
  assert.equal(safeUrl("data:text/html,hi"), "");
  assert.equal(safeUrl("/relative"), "");
  assert.equal(safeUrl(undefined), "");
  assert.equal(safeUrl("mailto:sales@example.test"), "", "a payment page is never an email");
});

test("a payment counts as confirmed when the plan, the subscription, the seats or purchased credits change, not when credits are spent", () => {
  const { billingChanged } = plans;
  const base = {
    plan: { id: "free", name: "Free" },
    credits: { plan_left: 80, plan_allowance: 100, purchased: 0, period_end: "2027-01-01T00:00:00Z" },
    usage: { words: 100 },
    subscription: null,
  };
  const copy = (patch) => ({ ...structuredClone(base), ...patch });
  assert.equal(billingChanged(base, structuredClone(base)), false);
  assert.equal(billingChanged(base, copy({ usage: { words: 900 } })), false, "words written meanwhile");
  assert.equal(billingChanged(base, copy({ credits: { ...base.credits, plan_left: 10 } })), false, "credits spent meanwhile");
  assert.equal(billingChanged(base, copy({ credits: { ...base.credits, purchased: 5000 } })), true, "a credit pack");
  assert.equal(billingChanged(base, copy({ plan: { id: "plus", name: "Plus" } })), true, "a new plan");
  const sub = { status: "active", plan: "plus", cancel_at_period_end: false, current_period_end: "2027-01-19T00:00:00Z" };
  assert.equal(billingChanged(base, copy({ subscription: sub })), true, "a new subscription");
  const subscribed = copy({ subscription: sub });
  assert.equal(billingChanged(subscribed, copy({ subscription: { ...sub, plan: "pro" } })), true, "a switch");
  assert.equal(billingChanged(subscribed, copy({ subscription: { ...sub, cancel_at_period_end: true } })), true, "a cancellation");
  const team = copy({ seats: { used: 1, purchased: 2, allowed: 2 } });
  assert.equal(billingChanged(team, copy({ seats: { used: 2, purchased: 2, allowed: 2 } })), false, "somebody joined");
  assert.equal(billingChanged(team, copy({ seats: { used: 1, purchased: 4, allowed: 4 } })), true, "seats bought");
  assert.equal(billingChanged(null, base), false);
});

test("another way to pay confirms a payment too, and a new month of the plan's credits does not", () => {
  const { billingChanged, billingMarks } = plans;
  const account = {
    plan: { id: "plus", interval: "month" },
    credits: { plan_left: 12, plan_allowance: 1000, purchased: 0, period_start: "2026-12-22T00:00:00Z", period_end: "2027-01-22T00:00:00Z" },
    subscription: { status: "active", plan: "plus", interval: "month", cancel_at_period_end: false, current_period_end: "2027-01-22T00:00:00Z" },
    seats: { used: 1, purchased: 2, allowed: 2 },
  };
  // what stays in the browser while it is on Polar's page
  const left = JSON.parse(JSON.stringify(billingMarks(account)));
  const later = (patch) => ({ ...account, ...patch });
  assert.equal(billingChanged(left, account), false);
  assert.equal(billingChanged(left, later({ plan: { id: "plus", interval: "year" } })), true, "paid by the year now");
  assert.equal(billingChanged(left, later({ subscription: { ...account.subscription, interval: "year" } })), true, "and from the renewal");
  const month = { ...account.credits, plan_left: 1000, period_start: "2027-01-22T00:00:00Z", period_end: "2027-02-22T00:00:00Z" };
  assert.equal(billingChanged(left, later({ credits: month })), false, "a credit month starts by itself");
  assert.equal(billingChanged(left, later({ credits: { ...month, purchased: 5000 } })), true, "a credit pack");
  assert.equal(billingChanged(left, later({ seats: { used: 1, purchased: 3, allowed: 3 } })), true, "a seat");
});

test("the key to Polar's portal that a return from Polar carries is taken out of the address, and nothing else", () => {
  const { withoutPolarToken } = plans;
  const at = "https://locodeck.test/";
  assert.equal(withoutPolarToken(`${at}?customer_session_token=polar_cst_x#/billing?checkout=1`), `${at}#/billing?checkout=1`);
  assert.equal(withoutPolarToken(`${at}?a=1&customer_session_token=polar_cst_x&b=2#/pricing`), `${at}?a=1&b=2#/pricing`);
  assert.equal(withoutPolarToken(`${at}?customer_session_token=`), at);
  for (const clean of [at, `${at}#/billing?checkout=1`, `${at}?a=1#/billing`]) assert.equal(withoutPolarToken(clean), "", `nothing to do for ${clean}`);
});

test("the billing page offers the customer portal whenever the API says the account has one, subscribed or not", () => {
  const live = { status: "active", plan: "plus", cancel_at_period_end: false, current_period_end: "2027-01-19T00:00:00Z" };
  assert.equal(String(portalButton({ portal: false, subscription: null })), "");
  assert.equal(String(portalButton({ subscription: null })), "", "no button without the API's word for it");
  const subscribed = String(portalButton({ portal: true, subscription: live }));
  assert.match(subscribed, /<button type="button" class="[^"]*" data-action="portal">/);
  assert.match(subscribed, /<span>Invoices, card, cancel<\/span>/);
  // credit packs bought without a subscription, or after it ended: the portal keeps their invoices
  for (const subscription of [null, { ...live, status: "canceled" }]) {
    const packs = String(portalButton({ portal: true, subscription }));
    assert.match(packs, /data-action="portal"/, JSON.stringify(subscription));
    assert.match(packs, /<span>Invoices<\/span>/);
  }
});

test("a plan card shows the live price and Unlimited limits, and escapes what the API names", () => {
  const { planCard } = plans;
  const pro = String(planCard({ id: "pro", name: "Pro", price: { amount: 2900, currency: "usd", interval: "month" }, words: null, monthly_credits: 10000, api_keys_per_project: null }));
  assert.match(pro, /<span class="plan__amount" data-amount>\$29<\/span><span class="plan__period" data-period>a month<\/span>/);
  assert.match(pro, /<b>Unlimited<\/b><span>words<\/span>/);
  assert.match(pro, /<b>10,000<\/b><span>AI credits a month<\/span>/);
  assert.match(pro, /<b>Unlimited<\/b><span>API keys<\/span>/);
  assert.ok(!pro.includes("Your plan"));

  const current = String(planCard({ id: "plus", name: "Plus <b>", price: null, words: 100000, api_keys_per_project: 1 }, { current: true, cta: "Go" }));
  assert.match(current, /Your plan/);
  assert.match(current, /Plus &lt;b&gt;/);
  assert.match(current, /Price not available/);
  assert.match(current, /<b>1<\/b><span>API key per project<\/span>/);
  assert.match(current, /data-do>Go</);
});

test("the plan page says first what needs a hand: a card Polar could not charge, then a plan that ends", () => {
  const { standing } = billing;
  const end = new Date(Date.now() + 20 * 86400e3).toISOString();
  const plus = { plan: { id: "plus", name: "Plus" } };
  assert.equal(standing({ ...plus, subscription: null }), null);
  assert.equal(standing({ ...plus, subscription: { status: "active" } }), null);
  assert.deepEqual(standing({ ...plus, subscription: { status: "past_due", cancel_at_period_end: true, current_period_end: end } }), { bad: true, title: "Card declined", act: "Fix card" });
  assert.deepEqual(standing({ ...plus, subscription: { status: "active", cancel_at_period_end: true, current_period_end: end } }), { bad: false, title: `Plus ends ${fmtDay(end)}`, act: "Keep Plus" });
});

test("the button of a plan fits where the subscription is going", () => {
  const { planDo } = billing;
  const end = new Date(Date.now() + 20 * 86400e3).toISOString();
  const [free, plus, pro] = seatPlans;
  const sub = { status: "active", plan: "plus", cancel_at_period_end: false, current_period_end: end };
  const on = (patch) => ({ plan: { id: "plus" }, portal: true, subscription: { ...sub, ...patch } });
  const say = (account, plan) => String(planDo(account, plan));

  assert.match(say({ plan: { id: "free" }, portal: false, subscription: null }, free), /Your plan</);
  assert.match(say({ plan: { id: "free" }, portal: false, subscription: null }, plus), /data-action="plan" data-product="plus"><span data-word>Switch to Plus</);
  assert.ok(say(on(), plus).includes(`Your plan, renews ${fmtDay(end)}`));
  assert.match(say(on(), pro), /data-product="pro"><span data-word>Switch to Pro</);
  assert.match(say(on(), free), /data-action="portal"><span data-word>Cancel Plus</);
  // a switch down that waits for the end of the period
  const down = { plan: { id: "pro" }, portal: true, subscription: { ...sub, plan: "plus" } };
  assert.ok(say(down, pro).includes(`Your plan until ${fmtDay(end)}`));
  assert.match(say(down, pro), /data-action="plan" data-product="pro"><span data-word>Keep Pro</);
  assert.ok(say(down, plus).includes(`Yours from ${fmtDay(end)}`));
  assert.ok(!say(down, plus).includes("<button"));
  // set to end: kept first, in Polar's portal, before another plan can be taken
  const ending = on({ cancel_at_period_end: true });
  assert.ok(say(ending, free).includes(`Yours from ${fmtDay(end)}`));
  assert.match(say(ending, pro), /data-action="portal"><span data-word>Keep Plus first</);
  assert.equal(say({ ...on(), portal: false }, free), "", "nowhere to cancel, no button");
});

test("the button of a plan fits how it is paid, by the month or by the year", () => {
  const { planDo } = billing;
  const [free, plus, pro] = bothWays;
  const end = new Date(Date.now() + 364 * 86400e3).toISOString();
  const [day, month, year] = fmtDay(end).split(" ");
  assert.match(year, /^\d{4}$/, "a day that far away comes with its year");
  const till = `${day} ${month.slice(0, 3)} ${year}`;
  const on = (id, interval, next = {}) => ({ plan: { id, interval }, portal: true, subscription: { status: "active", plan: id, interval, cancel_at_period_end: false, current_period_end: end, ...next } });
  const say = (account, plan, interval) => String(planDo(account, plan, interval));
  const said = (account, plan, interval, text) => {
    const shown = say(account, plan, interval);
    assert.ok(shown.includes(`<span>${text}</span>`), `${plan.id} by the ${interval}: ${shown}`);
    assert.ok(!shown.includes("<button"), "nothing to press");
  };
  const offers = (account, plan, interval, label) =>
    assert.ok(say(account, plan, interval).includes(`data-pays="${interval}" data-action="plan" data-product="${plan.id}"><span data-word>${label}</span>`), `${plan.id} by the ${interval}: ${say(account, plan, interval)}`);
  // the account's own plan while a change waits: until when it runs, and the way to call the change off
  const keeps = (account, plan, label) => {
    assert.ok(say(account, plan, "year").includes(`<span>Your plan until ${till}</span>`), say(account, plan, "year"));
    offers(account, plan, "year", label);
  };

  // paid by the year: the other way to pay, and the other plan both ways
  const yearly = on("plus", "year");
  said(yearly, plus, "year", `Your plan, renews ${till}`);
  offers(yearly, plus, "month", "Switch to monthly");
  offers(yearly, pro, "year", "Switch to Pro");
  offers(yearly, pro, "month", "Switch to Pro");
  assert.match(say(yearly, free, "month"), /data-action="portal"><span data-word>Cancel Plus</);
  // and by the month
  said(on("plus", "month"), plus, "month", `Your plan, renews ${till}`);
  offers(on("plus", "month"), plus, "year", "Switch to yearly");
  // a card that was declined leaves the plan where it is
  said(on("plus", "year", { status: "past_due" }), plus, "year", `Your plan, renews ${till}`);

  // on its way to the other way to pay
  const toMonthly = on("plus", "year", { interval: "month" });
  keeps(toMonthly, plus, "Keep yearly");
  said(toMonthly, plus, "month", `Yours from ${till}`);
  offers(toMonthly, pro, "month", "Switch to Pro");
  // to another plan
  const toPlus = on("pro", "year", { plan: "plus" });
  keeps(toPlus, pro, "Keep Pro");
  said(toPlus, plus, "year", `Yours from ${till}`);
  offers(toPlus, plus, "month", "Switch to Plus");
  offers(toPlus, pro, "month", "Switch to monthly");
  // and to both at once
  const toBoth = on("pro", "year", { plan: "plus", interval: "month" });
  keeps(toBoth, pro, "Keep Pro");
  said(toBoth, plus, "month", `Yours from ${till}`);
  offers(toBoth, plus, "year", "Switch to Plus");

  // set to end: kept first, whatever is looked at
  const ending = on("plus", "year", { cancel_at_period_end: true });
  said(ending, plus, "year", `Your plan until ${till}`);
  said(ending, free, "month", `Yours from ${till}`);
  for (const [plan, interval] of [[plus, "month"], [pro, "year"], [pro, "month"]]) assert.match(say(ending, plan, interval), /data-action="portal"><span data-word>Keep Plus first</, `${plan.id} by the ${interval}`);

  // on Free, and back on it after a subscription that ended
  const ended = { plan: { id: "free", interval: null }, portal: true, subscription: { status: "canceled", plan: "plus", interval: null, cancel_at_period_end: false, current_period_end: null } };
  for (const account of [{ ...ended, portal: false, subscription: null }, ended]) {
    said(account, free, "month", "Your plan");
    offers(account, plus, "year", "Switch to Plus");
    offers(account, plus, "month", "Switch to Plus");
  }
  // a plan that was given, not bought, is the account's whichever way is pressed
  const given = { plan: { id: "pro", interval: null }, portal: false, subscription: null };
  for (const interval of ["month", "year"]) said(given, pro, interval, "Your plan");
});

test("a change is charged at once for a plan as large or larger that is not paid for a shorter time, and only after a question", () => {
  const { appliesNow, planOrder } = billing;
  const current_period_end = "2027-01-22T00:00:00Z";
  for (const [id, interval, to, pays, now] of [
    ["plus", "month", "pro", "month", true],
    ["plus", "month", "plus", "year", true],
    ["plus", "month", "pro", "year", true],
    ["plus", "year", "pro", "year", true],
    ["pro", "month", "pro", "year", true],
    ["pro", "month", "plus", "month", false],
    ["pro", "month", "plus", "year", false],
    ["pro", "year", "plus", "year", false],
    ["pro", "year", "plus", "month", false],
    ["pro", "year", "pro", "month", false],
    ["plus", "year", "plus", "month", false],
    ["plus", "year", "pro", "month", false],
  ]) {
    const why = `${id} by the ${interval} to ${to} by the ${pays}`;
    const account = { plan: { id, interval }, subscription: { status: "active", current_period_end }, seats: { purchased: 2 } };
    assert.equal(appliesNow(account, to, pays), now, why);
    // the request says what the question did, and for how many seats when the card is charged
    assert.deepEqual(planOrder(account, to, pays), now
      ? { ask: "Charge the card now?", body: { product: to, interval: pays, expected: "now", seats: 2 } }
      : { ask: `From ${fmtDay(current_period_end)}?`, body: { product: to, interval: pays, expected: "next_period" } }, why);
  }
  // no day to name
  assert.equal(planOrder({ plan: { id: "pro", interval: "month" }, subscription: { status: "past_due" } }, "plus", "month").ask, "From the next renewal?");

  // the plan as the account has it, while a change waits: that is called off, which charges nothing and
  // needs no question, but is refused when the account has moved on
  for (const waits of [{ plan: "plus", interval: "year" }, { plan: "pro", interval: "month" }, { plan: "plus", interval: "month" }]) {
    const account = { plan: { id: "pro", interval: "year" }, subscription: { status: "active", current_period_end, ...waits }, seats: { purchased: 2 } };
    assert.deepEqual(planOrder(account, "pro", "year"), { ask: "", body: { product: "pro", interval: "year", expected: "keep" } }, JSON.stringify(waits));
  }

  // without a live subscription Polar's page opens, which the request says too: a page older than the
  // account asks no question, and must not switch what it does not know of
  const opens = { ask: "", body: { product: "plus", interval: "year", expected: "checkout" } };
  assert.deepEqual(planOrder({ plan: { id: "free", interval: null }, subscription: null }, "plus", "year"), opens);
  assert.deepEqual(planOrder({ plan: { id: "free", interval: null }, subscription: { status: "canceled" } }, "plus", "year"), opens);
  assert.deepEqual(planOrder({ plan: { id: "pro", interval: null }, subscription: null }, "plus", "year"), opens, "a plan that was given");
});

test("a change charged at once may have gone through unless the answer says that it did not", () => {
  const { mayHaveCharged } = billing;
  for (const [why, err] of Object.entries({
    "Polar's answer never came": apiError("Polar did not say", "billing_unavailable", 502, { unconfirmed: true }),
    "the server's own never came": apiError("Cannot reach the server.", "network", 0),
    "the server failed, maybe after the charge": apiError("Internal error", "internal", 500),
    "the database had too much to do, maybe after the charge": apiError("The database has too much to do", "overloaded", 503),
    "a page of Cloudflare's stands in for the answer": apiError("Request failed (HTTP 503)", "http", 503),
  }))
    assert.equal(mayHaveCharged(err), true, why);
  for (const [why, err] of Object.entries({
    "Polar was not reached to ask": apiError("Polar did not answer", "billing_unavailable", 502),
    "too many presses": apiError("Too many requests", "rate_limited", 429),
    "a refusal without words": apiError("Request failed (HTTP 403)", "http", 403),
    "the card was refused": apiError("The card could not be charged", "conflict", 409),
    "the account is another one now": apiError("The plan has changed", "conflict", 409, { effective: "now" }),
    "an error of the page": new Error("odd"),
    nothing: null,
  }))
    assert.equal(mayHaveCharged(err), false, why);
});

test("a wait for a switch ends with that switch and with no other change", () => {
  const { isSwitched } = billing;
  const on = (id, interval, purchased = 1) => ({ plan: { id, interval }, subscription: { status: "active", plan: id }, seats: { purchased } });
  const toYearly = { product: "plus", interval: "year" };
  assert.equal(isSwitched(on("plus", "month"), toYearly), false);
  assert.equal(isSwitched(on("plus", "month", 2), toYearly), false, "a seat was added meanwhile");
  assert.equal(isSwitched(on("pro", "year"), toYearly), false);
  assert.equal(isSwitched(on("plus", "year"), toYearly), true);
  assert.equal(isSwitched(on("pro", "month"), { product: "pro", interval: "month" }), true);
});

test("after a refusal the page takes the account as it is now, with the seats Polar has", async (t) => {
  const { accountAfterConflict } = billing;
  const account = { plan: { id: "free", interval: null }, subscription: null, seats: { allowed: 0, used: 0, purchased: 0, for_sale: false } };
  const plus = { plan: { id: "plus", interval: "month" }, subscription: { status: "active" }, seats: { allowed: 2, used: 0, purchased: 2, for_sale: true } };
  let answer = plus;
  globalThis.localStorage = { getItem: () => null };
  t.after(() => delete globalThis.localStorage);
  const asked = t.mock.method(globalThis, "fetch", async () => {
    if (!answer) throw new TypeError("offline");
    return Response.json(answer);
  });
  const moved = apiError("The plan has changed since this was confirmed", "conflict", 409, { effective: "now" });
  assert.deepEqual(await accountAfterConflict(account, moved), plus);
  // the count the server read from Polar is newer than the one stored
  const seats = apiError("The subscription has 5 seats in Polar", "conflict", 409, { purchased: 5 });
  assert.deepEqual((await accountAfterConflict(account, seats)).seats, { allowed: 5, used: 0, purchased: 5, for_sale: true });
  // the account cannot be read: what the page knows stays, with that count
  answer = null;
  assert.equal(await accountAfterConflict(plus, moved), plus);
  assert.deepEqual((await accountAfterConflict(plus, seats)).seats.purchased, 5);
  // only a refusal says the page may be old
  asked.mock.resetCalls();
  for (const err of [apiError("Polar did not answer", "billing_unavailable", 502), new Error("odd"), null]) assert.equal(await accountAfterConflict(plus, err), null);
  assert.equal(asked.mock.callCount(), 0);
});

test("the plan page starts with the way to pay chosen on Pricing, else the account's own, else the year", async () => {
  const { startInterval, intervalFor } = billing;
  const { planHref } = await import("../public/js/views/pricing.js");
  const { safeNext } = await import("../public/js/router.js");
  const [free, plus] = bothWays;
  // the choice travels in the plan's link, through signing up for a visitor
  assert.equal(planHref(plus, { interval: "year", signedIn: true }), "#/billing?plan=plus&interval=year");
  assert.equal(planHref(plus, { interval: "month", signedIn: true }), "#/billing?plan=plus&interval=month");
  assert.equal(planHref(plus, { signedIn: true }), "#/billing?plan=plus", "nothing to choose from");
  const signup = planHref(plus, { interval: "year" });
  assert.match(signup, /^#\/signup\?next=/);
  assert.equal(safeNext(new URLSearchParams(signup.split("?").slice(1).join("?")).get("next")), "#/billing?plan=plus&interval=year");

  const none = { plan: { id: "free", interval: null }, subscription: null };
  const paying = (interval) => ({ plan: { id: "plus", interval }, subscription: { status: "active" } });
  assert.equal(startInterval(none, "month"), "month");
  assert.equal(startInterval(paying("month"), "year"), "year");
  assert.equal(startInterval(paying("month"), null), "month");
  assert.equal(startInterval(paying("year"), "week"), "year", "only the two there are");
  assert.equal(startInterval(none, null), "year");
  // a plan sold one way is shown that way, and the account's own as it is paid
  assert.equal(intervalFor(none, plus, "year"), "year");
  assert.equal(intervalFor(none, free, "year"), "month");
  assert.equal(intervalFor(none, seatPlans[1], "year"), "month");
  assert.equal(intervalFor(paying("year"), seatPlans[1], "month"), "year", "bought by the year before that went off sale");
});

test("a row of credit packs tells the styles how wide each pack is and all of them together", () => {
  const { packRow } = plans;
  const packs = (n) => Array.from({ length: n }, () => ({}));
  assert.deepEqual(packRow(packs(3), [104, 140, 184]), { row: "--n:3;--all:428", each: ["--px:104", "--px:140", "--px:184"] });
  // every pack after the last size has that size
  assert.deepEqual(packRow(packs(4), [100, 200]), { row: "--n:4;--all:700", each: ["--px:100", "--px:200", "--px:200", "--px:200"] });
  assert.deepEqual(packRow([], [100]), { row: "--n:0;--all:0", each: [] });
});

test("without Polar the pricing page shows the list prices and its own packs, and with Polar only what it sells", () => {
  const { priceList, planFigures, packLabel } = plans;
  const limits = [{ id: "free", words: 20000 }, { id: "plus", words: 100000 }, { id: "pro", words: null }];
  const off = priceList({ enabled: false, plans: limits, credit_packs: [] });
  assert.equal(off.selling, false);
  assert.deepEqual(off.plans.map((p) => planFigures(p).amount), ["$0", "$9", "$29"]);
  assert.equal(off.plans[1].words, 100000, "the limits stay the API's");
  assert.deepEqual(off.packs.map((p) => packLabel(p.credits)), ["5k", "25k", "100k"]);
  assert.equal(packLabel(1500), "1,500");
  // a year costs 30% less, and the card says what is paid at once
  assert.deepEqual(planFigures(off.plans[1], { yearly: true }), { amount: "$6.30", period: "a month, $75.60 a year", shut: false });
  assert.equal(planFigures(off.plans[0], { yearly: true }).amount, "$0");

  const sold = { enabled: true, plans: [{ id: "plus", price: usd(1200), seat_price: null }], credit_packs: [{ id: "x", credits: 10, price: usd(100, null) }] };
  assert.deepEqual(priceList(sold), { selling: true, plans: sold.plans, packs: sold.credit_packs });
  assert.deepEqual(priceList(undefined).plans, []);
});

test("a year is told by the month with its total, the list prices and Polar's alike", () => {
  const { priceList, planFigures } = plans;
  const listed = priceList({ enabled: false, plans: seatPlans.map(({ id }) => ({ id, yearly: null })), credit_packs: [] }).plans;
  assert.deepEqual(listed.map((p) => p.yearly), bothWays.map((p) => p.yearly), "in the shape the API gives them");
  for (const [whose, list] of [["listed", listed], ["sold", priceList({ enabled: true, plans: bothWays }).plans]]) {
    assert.deepEqual(list.map((p) => planFigures(p)), [
      { amount: "$0", period: "", shut: false },
      { amount: "$9", period: "a month", shut: false },
      { amount: "$29", period: "a month", shut: false },
    ], whose);
    assert.deepEqual(list.map((p) => planFigures(p, { yearly: true })), [
      { amount: "$0", period: "", shut: false },
      { amount: "$6.30", period: "a month, $75.60 a year", shut: false },
      { amount: "$20.30", period: "a month, $243.60 a year", shut: false },
    ], whose);
    assert.deepEqual(list.map((p) => planFigures(p, { yearly: true, people: 3 })), [
      { amount: "$0", period: "", shut: true },
      { amount: "$18.90", period: "a month, $226.80 a year", shut: false },
      { amount: "$32.90", period: "a month, $394.80 a year", shut: false },
    ], whose);
  }
  // sold by the month only: that price, whichever way is pressed
  assert.deepEqual(planFigures(seatPlans[1], { yearly: true }), { amount: "$9", period: "a month", shut: false });
  assert.deepEqual(planFigures({ ...seatPlans[1], yearly: null }, { yearly: true, people: 2 }), { amount: "$18", period: "a month", shut: false });
  // Polar did not answer
  const silent = { ...bothWays[1], price: null, seat_price: null, yearly: { price: null, seat_price: null } };
  for (const yearly of [true, false]) assert.deepEqual(planFigures(silent, { yearly }), { amount: "", period: "Price not available", shut: false });
});

test("what a year takes off comes from the prices shown: the least of the plans sold both ways, never rounded up", () => {
  const { intervalSwitch, yearlyOff } = plans;
  const plus = (price, seat = price) => ({ ...seatPlans[1], yearly: { price: usd(price, "year"), seat_price: usd(seat, "year") } });
  assert.equal(yearlyOff(bothWays), "−30%");
  assert.equal(yearlyOff(bothWays, { people: 7 }), "−30%");
  assert.equal(yearlyOff([bothWays[2], plus(9000)]), "−16%", "16.7% is not 17%");
  assert.equal(yearlyOff([bothWays[1], seatPlans[2]]), "−30%", "a plan sold by the month only has no say");
  // seats with a discount of their own count for the people the prices are for
  assert.equal(yearlyOff([plus(7560, 10800)]), "−30%");
  assert.equal(yearlyOff([plus(7560, 10800)], { people: 2 }), "−15%");
  for (const [list, why] of [
    [[], "no plans"],
    [seatPlans, "sold by the month only"],
    [[plus(10800)], "twelve months cost the same"],
    [[plus(12000)], "a year costs more"],
    [[bothWays[2], plus(10800)], "one of them takes nothing off"],
    [[{ ...bothWays[1], price: null }], "no monthly price"],
    [[{ ...bothWays[1], yearly: { price: null, seat_price: null } }], "no yearly price"],
    [[{ ...bothWays[1], price: { ...usd(900), currency: "eur" } }], "another currency"],
  ]) assert.equal(yearlyOff(list), "", why);

  const pressed = (interval) => String(intervalSwitch({ interval, off: "−30%" }));
  assert.match(pressed("year"), /data-interval="month" aria-pressed="false">Monthly<.*data-interval="year" aria-pressed="true">Yearly<span class="off" data-off>−30%</);
  assert.match(pressed("month"), /data-interval="month" aria-pressed="true">Monthly<.*data-interval="year" aria-pressed="false">Yearly</);
});

// ---------- teams and seats ----------

const usd = (amount, interval = "month") => ({ amount, currency: "usd", interval });
const seatPlans = [
  { id: "free", name: "Free", price: usd(0), seat_price: null },
  { id: "plus", name: "Plus", price: usd(900), seat_price: usd(900) },
  { id: "pro", name: "Pro", price: usd(2900), seat_price: usd(900) },
];
// the same plans, sold by the year as well
const bothWays = seatPlans.map((p) => ({ ...p, yearly: { free: null, plus: { price: usd(7560, "year"), seat_price: usd(7560, "year") }, pro: { price: usd(24360, "year"), seat_price: usd(7560, "year") } }[p.id] }));

test("a seat count is a whole number up to the maximum and never below the seats in use", () => {
  const { readSeatCount, MAX_SEATS } = plans;
  assert.deepEqual(readSeatCount("3", { used: 2 }), { seats: 3, error: "" });
  assert.deepEqual(readSeatCount(" 1,000 ", { used: 0 }), { seats: 1000, error: "" });
  assert.deepEqual(readSeatCount("0"), { seats: 0, error: "" });
  assert.equal(MAX_SEATS, 1000);
  for (const bad of ["", "abc", "-1", "2.5", "1001"]) {
    const r = readSeatCount(bad);
    assert.equal(r.seats, null, bad);
    assert.equal(r.error, "Enter a number from 0 to 1,000.", bad);
  }
  const low = readSeatCount("1", { used: 2 });
  assert.equal(low.seats, 1);
  assert.equal(low.error, "2 seats are taken. Free one on the Team page first.");
  assert.match(readSeatCount("0", { used: 1 }).error, /^1 seat is taken\./);
});

test("the monthly price adds the plan, which holds the owner's seat, and each member seat", () => {
  const { seatTotal, planFigures } = plans;
  const { planPrice } = billing;
  const [free, plus, pro] = seatPlans;
  assert.deepEqual(seatTotal(usd(900), usd(900), 3), { plan: 900, seats: 2700, total: 3600, currency: "usd", interval: "month" });
  assert.deepEqual(planPrice(plus, 3), { amount: "$36", line: "a month with 3 seats" });
  assert.deepEqual(planPrice(pro, 1), { amount: "$38", line: "a month with 1 seat" });
  assert.deepEqual(planPrice(plus, 0), { amount: "$9", line: "a month for one person" });
  // the pricing page counts people, the owner first
  assert.equal(planFigures(plus, { people: 4 }).amount, "$36");
  assert.equal(planFigures(plus, { people: 1 }).amount, "$9");
  // prices that cannot be added up give no sum rather than a wrong one
  assert.equal(seatTotal(usd(900), null, 3), null);
  assert.equal(seatTotal(usd(900), { amount: 900, currency: "eur", interval: "month" }, 3), null);
  assert.equal(seatTotal(usd(900), usd(900, "year"), 3), null);
  assert.equal(seatTotal(usd(900), usd(900), -1), null);
  assert.equal(seatTotal(usd(900), usd(900), 1.5), null);
  assert.deepEqual(planPrice({ id: "plus", price: null }, 2), { amount: "", line: "Price not available" });
  // Free sells no seats, whatever the count
  assert.deepEqual(planPrice(free, 3), { amount: "$0", line: "for one person" });
});

test("a plan paid by the year costs what is paid at once", () => {
  const { planPrice } = billing;
  const [free, plus, pro] = bothWays;
  assert.deepEqual(planPrice(plus, 0, "year"), { amount: "$75.60", line: "a year for one person" });
  assert.deepEqual(planPrice(plus, 2, "year"), { amount: "$226.80", line: "a year with 2 seats" });
  assert.deepEqual(planPrice(pro, 1, "year"), { amount: "$319.20", line: "a year with 1 seat" });
  assert.deepEqual(planPrice(plus, 2, "month"), { amount: "$27", line: "a month with 2 seats" });
  assert.deepEqual(planPrice(free, 0, "year"), { amount: "", line: "Price not available" }, "Free is never paid by the year");
  assert.deepEqual(planPrice(seatPlans[1], 0, "year"), { amount: "", line: "Price not available" }, "nor does a monthly price stand in for a yearly one");
});

test("the Free card tells the credits an account starts with", () => {
  const { planCard } = plans;
  const [free, plus] = seatPlans.map((plan) => String(planCard({ ...plan, monthly_credits: 100 })));
  assert.match(free, /<b>100<\/b><span>AI credits a month, 1,000 to start<\/span>/);
  assert.match(plus, /<b>100<\/b><span>AI credits a month<\/span>/);
});

test("a card for more than one person carries the price of all of them, and Free says it is for one", () => {
  const { planCard } = plans;
  const team = String(planCard(seatPlans[1], { people: 3, cta: "Go" }));
  assert.match(team, /data-amount>\$27</);
  assert.match(team, /data-do>Go</);
  const alone = String(planCard(seatPlans[0], { people: 3, cta: "Go" }));
  assert.match(alone, /class="plan [^"]*is-shut"/);
  assert.match(alone, /One person only/);
  assert.ok(!alone.includes(">Go<"), "nothing to press on a plan that does not fit");
});

test("a seats refusal offers seats on Plus and Pro and an upgrade on Free", () => {
  const { planLimitTitle, planLimitActionLabel } = plans;
  const full = apiError("All 3 seats are in use. Add a seat on the Plan page or cancel a pending invite.", "plan_limit", 402, {
    limit: "seats",
    plan: "plus",
    used: 3,
    allowed: 3,
    needed: 1,
    upgrade_url: "https://locodeck.test/#/billing",
  });
  const free = apiError("Inviting people needs the Plus or Pro plan.", "plan_limit", 402, { limit: "seats", plan: "free", used: 0, allowed: 0, needed: 1 });
  assert.equal(planLimitTitle(full), "No seat available");
  assert.equal(planLimitActionLabel(full), "Add seats");
  assert.equal(planLimitActionLabel(free), "Upgrade");
  assert.equal(planLimitActionLabel({ code: "plan_limit", details: { limit: "words", plan: "plus" } }), "Upgrade");
  const callout = String(errorDetail(full));
  assert.match(callout, /All 3 seats are in use\./);
  assert.match(callout, /<a class="btn btn--primary btn--sm" href="#\/billing">Add seats<\/a>/);
  assert.match(String(errorDetail(free)), /href="#\/billing">Upgrade<\/a>/);
  assert.match(String(errorDetail(full, { inline: true })), /<a class="link" href="#\/billing">Add seats<\/a>$/);
  assert.match(String(errorState(full)), /href="#\/billing">Add seats</);
});

test("a paused project shows the server's explanation and the way back, not a generic error", () => {
  const paused = apiError(
    "Your access to this project is paused: its owner's plan has fewer seats than people on the team. Ask the owner to add a seat.",
    "seat_suspended",
    403,
  );
  assert.ok(isSeatSuspended(paused));
  assert.ok(!isSeatSuspended(apiError("Only the project's owner can rename it", "forbidden", 403)));
  assert.ok(!isSeatSuspended(null));
  const state = String(errorState(paused));
  assert.match(state, /<p class="state__title[^"]*">Access paused<\/p>/);
  assert.match(state, /its owner&#39;s plan has fewer seats than people on the team\. Ask the owner to add a seat\./);
  assert.match(state, /href="#\/projects">Go to projects</);
  assert.match(state, /data-action="retry"/);
  assert.ok(!state.includes("Didn’t load"));
  assert.ok(!state.includes("#/billing"), "a member cannot add seats to the owner's plan");
});

test("projects say whether the user owns them or works in them for their owner", () => {
  const { roleLabel, isMemberProject, ownedProjects, personLabel, projectNames, inviteTitle, nameSaid } = team;
  assert.equal(roleLabel({ role: "owner", owner: { id: "u1", name: "Me" } }), "Owner");
  assert.equal(roleLabel({ slug: "old" }), "Owner", "a project listed without a role is the user's own");
  assert.equal(roleLabel({ role: "member", owner: { id: "u2", name: "Dan" } }), "Member, owned by Dan");
  assert.equal(roleLabel({ role: "member", owner: { id: "u2", name: "  " } }), "Member");
  assert.ok(isMemberProject({ role: "member" }) && !isMemberProject({ role: "owner" }) && !isMemberProject(null));
  const list = [{ slug: "a", role: "owner" }, { slug: "b", role: "member" }, { slug: "c" }];
  assert.deepEqual(ownedProjects(list).map((p) => p.slug), ["a", "c"]);
  assert.deepEqual(ownedProjects(undefined), []);

  assert.equal(personLabel({ name: "Minh", email: "minh@example.test" }), "Minh");
  assert.deepEqual(["Former member", "someone", "constructor", " Lan "].map(nameSaid), ["Former member", "Someone", "constructor", "Lan"]);
  assert.equal(personLabel({ name: "", email: "lan@example.test" }), "lan@example.test");
  assert.equal(projectNames([{ slug: "app-mobile", name: "App mobile" }, { slug: "web", name: "" }]), "App mobile, web");
  assert.equal(projectNames([]), "No projects");
  assert.equal(inviteTitle({ owner: { name: "Dan", email: "dan@example.test" }, projects: [{ slug: "a" }, { slug: "b" }] }), "Dan invited you to 2 projects");
  assert.equal(inviteTitle({ owner: { name: "", email: "dan@example.test" }, projects: [{ slug: "a" }] }), "dan@example.test invited you to 1 project");
  assert.equal(inviteTitle({ owner: { name: "Dan" }, projects: [] }), "Dan invited you to their team");
});

test("projects that share a name are told apart by their ID", () => {
  const list = [{ slug: "web", name: "Website" }, { slug: "web-2", name: " website" }, { slug: "app", name: "App" }];
  assert.deepEqual(list.map((p) => team.twinId(p, list)), ["web", "web-2", ""]);
  assert.equal(team.twinId(list[0], [list[0]]), "", "a project is no twin of itself");
});

test("keys, tokens and log-ins say since when they are there and whether anything uses them", async () => {
  const { ageLine } = await import("../public/js/views/owned.js");
  const text = (markup) => String(markup).replace(/<[^>]+>/g, "");
  const now = new Date().toISOString();
  const day = fmtDay(now);
  assert.equal(text(ageLine({ created_at: now })), `Since ${day}, never used`);
  assert.equal(text(ageLine({ created_at: now, last_used_at: now })), `Since ${day}, used just now`);
  assert.equal(text(ageLine({ created_at: now }, "claude.ai")), `claude.ai, since ${day}, never used`);
  // a day a month away is written the same way as the day it was made
  const old = new Date(Date.now() - 60 * 86400e3).toISOString();
  assert.equal(text(ageLine({ created_at: old, last_used_at: old })), `Since ${fmtDay(old)}, used ${fmtDay(old)}`);
});

test("a webhook says what it hears about in the words of its form", async () => {
  const { heard } = await import("../public/js/views/settings.js");
  assert.equal(heard(["translation.updated"]), "Text changes");
  assert.equal(heard(["translate.completed", "key.created", "translation.updated"]), "Text changes, key added, AI done");
  assert.equal(heard(["translation.updated", "key.created", "key.updated", "key.deleted", "key.restored", "bulk.completed", "import.completed", "translate.completed", "comment.created", "comment.resolved", "delivery.published"]), "Every change");
  assert.equal(heard(["comment.created", "comment.resolved"]), "Comment written, comments resolved");
  assert.equal(heard(["bulk.completed", "key.restored"]), "Key restored, many at once");
});

// ---------- the glossary ----------

const WORDS = [
  { id: "g1", term: "Night Pass", note: "A ticket type", keep: true, translations: {} },
  { id: "g2", term: "seat", note: "", keep: false, translations: { de: "Sitzplatz", vi: "ghế" } },
  { id: "g3", term: "stop", note: "Where a bus <stops>", keep: false, translations: { vi: "trạm" } },
];
const LANGUAGES = [{ tag: "de", name: "Deutsch" }, { tag: "vi", name: "Tiếng Việt" }];
const plain = (markup) => String(markup).replace(/<svg.*?<\/svg>/gs, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("a glossary form sends only what it changed, and never keep together with translations", async () => {
  const { wordPatch } = await import("../public/js/views/glossary.js");
  const [pass, , stop] = WORDS;
  const form = (entry, changes = {}) => ({ term: entry.term, note: entry.note, keep: entry.keep, ...changes, translations: { de: "", vi: "", ...entry.translations, ...changes.translations } });
  const none = { term: "", note: "", keep: false, translations: {} };

  // a new word: what is empty is left out
  assert.deepEqual(wordPatch(null, form(none, { term: "fare", translations: { vi: "giá vé" } })), { term: "fare", translations: { vi: "giá vé" }, new: true });
  assert.deepEqual(wordPatch(null, form(none, { term: "fare", note: "Money" })), { term: "fare", note: "Money", new: true });
  // what was typed before the switch was turned on does not go along
  assert.deepEqual(wordPatch(null, form(none, { term: "Metro", keep: true, translations: { vi: "tàu" } })), { term: "Metro", keep: true, new: true });

  // one that is there: by its id
  assert.equal(wordPatch(stop, form(stop)), null);
  assert.equal(wordPatch(pass, form(pass)), null);
  assert.deepEqual(wordPatch(stop, form(stop, { term: "Stop" })), { id: "g3", term: "Stop" });
  assert.deepEqual(wordPatch(stop, form(stop, { note: "", translations: { de: "Haltestelle", vi: "" } })), { id: "g3", note: "", translations: { de: "Haltestelle", vi: null } });
  assert.deepEqual(wordPatch(stop, form(stop, { keep: true })), { id: "g3", keep: true });
  // translations turn keep off by themselves; without any it is said
  assert.deepEqual(wordPatch(pass, form(pass, { keep: false, translations: { vi: "vé đêm" } })), { id: "g1", translations: { vi: "vé đêm" } });
  assert.deepEqual(wordPatch(pass, form(pass, { keep: false })), { id: "g1", keep: false });
});

test("the search of the glossary finds a word by itself, its note or a translation, without accents", async () => {
  const { findWords } = await import("../public/js/views/glossary.js");
  const found = (q) => findWords(WORDS, q).map((e) => e.term);
  assert.deepEqual(found(" "), ["Night Pass", "seat", "stop"]);
  assert.deepEqual(found("NIGHT"), ["Night Pass"]);
  assert.deepEqual(found("ticket"), ["Night Pass"]);
  assert.deepEqual(found("tram"), ["stop"]);
  assert.deepEqual(found("sitz"), ["seat"]);
  assert.deepEqual(found("train"), []);
});

test("a word of the glossary shows what it is in each language, in that language's look, or that it stays", async () => {
  const { wordRow } = await import("../public/js/views/glossary.js");
  const [pass, seat, stop] = WORDS.map((e) => String(wordRow(e, LANGUAGES)));
  assert.equal(plain(pass), "Night Pass A ticket type Never translated");
  assert.equal(plain(seat), "seat DE German: Sitzplatz VI Vietnamese: ghế");
  assert.match(seat, /class="chip chip--lang l-lime"><span class="shape s-clover"/);
  assert.match(seat, /class="chip chip--lang l-coral"><span class="shape s-cookie9"/);
  assert.match(seat, /<span lang="vi" dir="auto">ghế<\/span>/);
  // a language without a translation has no chip, and nothing of the API's text is markup
  assert.ok(!stop.includes("German") && stop.includes("Where a bus &lt;stops&gt;"), stop);
  assert.ok(stop.includes('aria-label="Edit stop"') && stop.includes('aria-label="More for stop"'), stop);
});

test("the form of a word has a field for each language, which are away while it is never translated", async () => {
  const { wordForm } = await import("../public/js/views/glossary.js");
  const blank = String(wordForm(null, LANGUAGES));
  assert.deepEqual([...blank.matchAll(/ name="([^"]+)"/g)].map((m) => m[1]), ["term", "note", "in:de", "in:vi"]);
  assert.match(blank, /aria-checked="false" aria-label="Never translated"/);
  assert.ok(!/word__langs" hidden/.test(blank) && !blank.includes("data-drop"), blank);
  const kept = String(wordForm(WORDS[0], LANGUAGES));
  assert.match(kept, /aria-checked="true" aria-label="Never translated"/);
  assert.match(kept, /word__langs" hidden/);
  assert.match(kept, /data-drop aria-label="Delete Night Pass"><span data-word>Delete</);
  assert.match(String(wordForm(WORDS[2], LANGUAGES)), /name="in:vi" value="trạm"/);
});

test("the button for a new word says when the glossary is full", async () => {
  const { newWordButton } = await import("../public/js/views/glossary.js");
  const button = (count, open = false) => String(newWordButton({ count, limit: 500, open }));
  assert.equal(plain(button(499)), "New word");
  assert.equal(plain(button(500)), "Full at 500 words");
  assert.match(button(500), / disabled>/);
  assert.equal(plain(button(499, true)), "Close");
});

test("an open string marks the words of the glossary that its source holds and offers their translation", async () => {
  const { wordChips } = await import("../public/js/views/string-editor.js");
  const text = "Your Night Pass works on every stop, {name}: stop & go";
  const words = wordsIn(text, WORDS, "vi");
  assert.deepEqual(words.map((w) => [text.slice(w.start, w.end), w.text]), [["Night Pass", "Night Pass"], ["stop", "trạm"], ["stop", "trạm"]]);
  assert.equal(
    withHoles(text, markWords(words)).map(String).join(""),
    'Your <mark class="term">Night Pass</mark> works on every <mark class="term">stop</mark>, <span class="hole">{name}</span>: <mark class="term">stop</mark> &amp; go',
  );
  // a word that is there twice is offered once
  const chips = String(wordChips(words, "vi"));
  // with its note, which is there for people who cannot point at it
  assert.equal(plain(chips), "Night Pass Never translated A ticket type stop trạm Where a bus &lt;stops&gt;");
  assert.deepEqual([...chips.matchAll(/data-put="([^"]*)"/g)].map((m) => m[1]), ["Night Pass", "trạm"]);
  assert.ok(chips.includes('data-tip="Where a bus &lt;stops&gt;"'), chips);

  // German has no word for a stop here, so nothing is said of it; without any word nothing shows
  assert.deepEqual(wordsIn(text, WORDS, "de").map((w) => w.text), ["Night Pass"]);
  assert.deepEqual(wordsIn("Buy a ticket", WORDS, "vi"), []);
  assert.deepEqual(wordsIn(null, WORDS, "vi"), []);
  assert.equal(String(wordChips([], "vi")), "");
});

test("marked words keep what else is drawn in a text, and lose nothing of it", () => {
  const text = "every stop now";
  const loud = (part) => part.toUpperCase();
  assert.equal(withHoles(text, markWords([{ start: 6, end: 10 }], loud)).map(String).join(""), 'EVERY <mark class="term">STOP</mark> NOW');
  // a word that reaches into a placeholder is marked on both sides of its edge
  assert.equal(withHoles("a b{c}d", markWords([{ start: 2, end: 7 }])).map(String).join(""), 'a <mark class="term">b</mark><span class="hole"><mark class="term">{c}</mark></span><mark class="term">d</mark>');
  assert.equal(withHoles(text, markWords([])).map(String).join(""), text);
});

test("the glossary tile counts its words", async () => {
  const { wordCount } = await import("../public/js/views/settings.js");
  assert.deepEqual([0, 1, 500].map((n) => plain(wordCount(n))), ["0 words", "1 word", "500 words"]);
});

test("an invite link carries its secret, which the invite page reads and keeps through signing in", async () => {
  const { inviteLink, inviteToken, invitePage } = team;
  const { parseHash, safeNext } = await import("../public/js/router.js");
  const url = "https://locodeck.test/#/invites/inv1?t=Zk3tQ8vYw1Hn6RbXc2LmP9sJd4GfA7eUo5KiT0yNqWz";
  assert.equal(inviteLink({ id: "inv1", url }), url);
  assert.equal(inviteLink({ id: "inv2" }), "", "no link without the API's url: the ID alone accepts nothing");
  assert.equal(inviteLink({}), "");

  // the hash router keeps the secret in the query of the invite page
  const { path, query } = parseHash(new URL(url).hash);
  assert.equal(path, "/invites/inv1");
  assert.equal(inviteToken(query), "Zk3tQ8vYw1Hn6RbXc2LmP9sJd4GfA7eUo5KiT0yNqWz");
  assert.equal(inviteToken(new URLSearchParams("")), "", "opened from the banner or the list");
  assert.equal(inviteToken(undefined), "");

  // signing in and coming back leads to the same page, secret included
  const back = invitePage("inv1", "a-b_c");
  assert.equal(back, "#/invites/inv1?t=a-b_c");
  assert.equal(safeNext(decodeURIComponent(encodeURIComponent(back))), back);
  assert.equal(invitePage("a b"), "#/invites/a%20b");
});

test("a key or webhook a member created names them, and a paused one says why it does nothing", () => {
  const { creatorLabel, pausedReason } = team;
  const byAna = { created_by: { id: "u2", name: "Ana" }, paused: true };
  assert.equal(creatorLabel(byAna), "Created by Ana");
  assert.equal(creatorLabel({ created_by: null }), "");
  assert.equal(creatorLabel({}), "");
  assert.equal(pausedReason(byAna, "key"), "Requests with it are refused while Ana has no access to this project.");
  assert.equal(pausedReason(byAna, "webhook"), "Nothing is delivered to it while Ana has no access to this project.");
  assert.equal(pausedReason({ created_by: null }, "key"), "Requests with it are refused while the person who created it has no access to this project.");
});

test("a key or webhook whose creator has no access is on hold, a word the switch of webhooks does not use", async () => {
  const { createdCell } = await import("../public/js/views/owned.js");
  const byAna = { created_by: { id: "u2", name: "Ana" }, paused: true };
  for (const [what, reason] of [
    ["key", "Requests with it are refused while Ana has no access to this project."],
    ["webhook", "Nothing is delivered to it while Ana has no access to this project."],
  ]) {
    const cell = String(createdCell("ci", byAna, what));
    assert.match(cell, /<span class="chip chip--warn">On hold<\/span>/, what);
    assert.ok(cell.includes(`<span class="t-label">${reason}</span>`), what);
    assert.ok(!/paused/i.test(cell), what);
  }
  const working = String(createdCell("ci", { created_by: { id: "u2", name: "Ana" }, paused: false }, "webhook", "Added today"));
  assert.equal(working, '<span class="grow"><b>ci</b><span class="t-label">Added today, created by Ana</span></span>');
  assert.equal(String(createdCell("ci", { created_by: null, paused: false }, "key")), '<span class="grow"><b>ci</b></span>');
});

test("saving a webhook's events sends its URL only when the field was changed", async () => {
  const { webhookPatch } = await import("../public/js/views/settings.js");
  const events = ["key.created", "key.deleted"];
  const hook = { id: "w1", url: "https://hooks.example.test/a" };
  assert.deepEqual(webhookPatch(hook, "https://hooks.example.test/a", events), { events });
  // the URL field drops spaces around a URL stored with them, and that is no change either
  assert.deepEqual(webhookPatch({ ...hook, url: " https://hooks.example.test/a " }, "https://hooks.example.test/a", events), { events });
  assert.deepEqual(webhookPatch(hook, "https://hooks.example.test/b", events), { url: "https://hooks.example.test/b", events });
});

test("an invite opened from its link can be accepted; opened without it, only declined, with how to join", async () => {
  const { inviteRow } = await import("../public/js/views/invites.js");
  const invite = { id: "inv1", owner: { name: "Dan", email: "dan@example.test" }, projects: [{ slug: "app", name: "App" }], created_at: "2026-12-20T00:00:00Z" };
  const linked = String(inviteRow(invite, { wanted: "inv1", token: "secret" }));
  assert.match(linked, /data-action="accept" data-id="inv1"/);
  assert.match(linked, /data-action="decline" data-id="inv1"/);
  assert.ok(!linked.includes("data-needs-link"));

  for (const [options, what] of [
    [{}, "from the banner or the list"],
    [{ wanted: "inv1" }, "a link without its secret"],
    [{ wanted: "inv2", token: "secret" }, "the link of another invite"],
  ]) {
    const row = String(inviteRow(invite, options));
    assert.ok(!row.includes('data-action="accept"'), what);
    assert.match(row, /data-action="decline" data-id="inv1"/, what);
    assert.match(row, /data-needs-link>To join, open the link Dan sent you\./, what);
    assert.match(row, /Dan invited you to 1 project/, what);
    assert.match(row, /App/, what);
  }
  // names from the API are escaped
  assert.match(String(inviteRow({ ...invite, owner: { name: "<b>Eve</b>" } })), /&lt;b&gt;Eve&lt;\/b&gt; sent you/);
});

test("the plan page's seats tile fits each plan", () => {
  const seatless = { plan: { id: "free" }, seats: { allowed: 0, used: 0, purchased: 0, for_sale: false } };
  const free = String(seatsPanel(seatless, seatPlans));
  assert.match(free, /\$9 a month each, with Plus/);
  assert.match(free, /data-look="plus">See Plus</);
  assert.ok(!free.includes("data-seats-form"));
  // after a downgrade the people already on the team wait for a seat
  const waiting = String(seatsPanel({ ...seatless, seats: { ...seatless.seats, used: 2 } }, seatPlans));
  assert.match(waiting, /No seat for 2 people until you switch\. Nothing is lost\./);

  const account = { plan: { id: "plus" }, subscription: { status: "active" }, seats: { allowed: 3, used: 2, purchased: 3, for_sale: true } };
  const plus = String(seatsPanel(account, seatPlans, { inputId: "seat-x" }));
  assert.match(plus, /aria-label="2 of 3 seats taken"/);
  assert.match(plus, /<input id="seat-x" name="seats" value="3"[^>]* aria-label="Seats"/);
  assert.match(plus, /data-update-seats hidden>/, "nothing to send while the count is unchanged");
  assert.match(plus, /aria-label="One seat fewer"/);
  assert.match(plus, /aria-label="One seat more"/);
  assert.match(plus, /data-seats-error hidden>/);

  const more = String(seatsPanel(account, seatPlans, { inputId: "seat-x", value: "5" }));
  assert.match(more, /data-update-seats ><span data-word>Add 2, \$18 a month</);

  const refused = String(seatsPanel(account, seatPlans, { error: apiError("Polar refused the change", "conflict", 409) }));
  assert.match(refused, /data-seats-error >/);
  assert.match(refused, /Polar refused the change/);

  const ending = String(seatsPanel({ ...account, subscription: { status: "active", cancel_at_period_end: true }, seats: { ...account.seats, for_sale: false } }, seatPlans));
  assert.match(ending, /Keep Plus to change them/);
  assert.match(ending, /aria-label="2 of 3 seats taken"/);
  assert.ok(!ending.includes("data-seats-form"));

  assert.equal(String(seatsPanel({ plan: { id: "plus" } }, seatPlans)), "", "an account without seats shows no tile");
});

test("the seat stepper's value leads to what the button does, a reason it cannot be sent, or no change", () => {
  const account = { plan: { id: "pro" }, seats: { allowed: 3, used: 2, purchased: 3, for_sale: true } };
  assert.deepEqual(seatFormState(account, seatPlans, "3"), { seats: 3, error: "", unchanged: true, label: "" });
  assert.deepEqual(seatFormState(account, seatPlans, "2"), { seats: 2, error: "", unchanged: false, label: "Remove 1" });
  assert.deepEqual(seatFormState(account, seatPlans, "4"), { seats: 4, error: "", unchanged: false, label: "Add 1, $9 a month" });
  assert.match(seatFormState(account, seatPlans, "1").error, /2 seats are taken/);
  const typo = seatFormState(account, seatPlans, "x");
  assert.equal(typo.seats, null);
  assert.match(typo.error, /Enter a number/);
  assert.equal(seatFormState(account, [], "4").label, "Add 1", "no prices, no sum");
});

test("seats show and add at the price of the way the account pays", () => {
  const { ownSeatPrice, priceLabel } = plans;
  const on = (id, interval, seats = {}) => ({ plan: { id, interval }, subscription: { status: "active", plan: id, interval }, seats: { allowed: 1, used: 0, purchased: 1, for_sale: true, ...seats } });
  assert.equal(seatFormState(on("plus", "year"), bothWays, "3").label, "Add 2, $151.20 a year");
  assert.equal(seatFormState(on("pro", "year"), bothWays, "2").label, "Add 1, $75.60 a year");
  assert.equal(seatFormState(on("plus", "month"), bothWays, "3").label, "Add 2, $18 a month");
  assert.equal(seatFormState(on("plus", "year"), bothWays, "0").label, "Remove 1");
  assert.equal(seatFormState(on("plus", "year"), seatPlans, "3").label, "Add 2", "no yearly price, no sum rather than the monthly one");
  // a team without seats yet reads what one costs
  const none = { allowed: 0, purchased: 0 };
  assert.match(String(seatsPanel(on("plus", "year", none), bothWays)), /\$75\.60 a year each/);
  assert.match(String(seatsPanel(on("plus", "month", none), bothWays)), /\$9 a month each/);
  assert.match(String(seatsPanel(on("plus", "year"), bothWays, { value: "3" })), /data-update-seats ><span data-word>Add 2, \$151\.20 a year</);
  // the Team page names the same one
  assert.equal(priceLabel(ownSeatPrice(on("plus", "year"), bothWays)), "$75.60 a year");
  assert.equal(priceLabel(ownSeatPrice(on("plus", "month"), bothWays)), "$9 a month");
  assert.equal(priceLabel(ownSeatPrice(on("free", null), bothWays)), "", "Free has no seats to add");
  assert.equal(priceLabel(ownSeatPrice(null, undefined)), "", "neither the account nor the prices are there");
});

test("a seat change sends the count it was confirmed from, and a refusal with Polar's count brings the card to it", () => {
  const account = { plan: { id: "plus" }, subscription: { status: "active" }, seats: { allowed: 5, used: 1, purchased: 5, for_sale: true } };
  // the count and the plan the price was shown for go along; a plan without an interval pays by the month
  const on = { plan: "plus", interval: "month" };
  assert.deepEqual(seatChange(account, 4), { more: false, diff: 1, body: { seats: 4, expected: 5, ...on } });
  assert.deepEqual(seatChange(account, 7), { more: true, diff: 2, body: { seats: 7, expected: 5, ...on } });
  assert.deepEqual(seatChange({ ...account, plan: { id: "pro", interval: "year" } }, 7).body, { seats: 7, expected: 5, plan: "pro", interval: "year" });
  assert.deepEqual(seatChange({ plan: { id: "plus" } }, 2), { more: true, diff: 2, body: { seats: 2, expected: 0 } }, "nothing is being paid");

  const message = "The subscription has 2 seats in Polar for the people you invite, not the count this change was confirmed from. Check the count and confirm again.";
  const moved = apiError(message, "conflict", 409, { purchased: 2 });
  const next = seatsAfterConflict(account, moved);
  assert.deepEqual(next.seats, { allowed: 2, used: 1, purchased: 2, for_sale: true });
  assert.equal(account.seats.purchased, 5, "the account it started from stays as it was");
  // the stepper, the chairs and the price show Polar's count, with the server's message
  const card = String(seatsPanel(next, seatPlans, { inputId: "seat-x", error: moved }));
  assert.match(card, /<input id="seat-x" name="seats" value="2"/);
  assert.match(card, /aria-label="1 of 2 seats taken"/);
  assert.match(card, /data-update-seats hidden>/, "the owner picks a count again before confirming");
  assert.match(card, /data-seats-error >/);
  assert.ok(card.includes(message), card);
  assert.deepEqual(billing.planPrice(seatPlans[1], next.seats.purchased), { amount: "$27", line: "a month with 2 seats" });

  // other refusals keep today's handling
  for (const [err, why] of [
    [apiError("1 person holds a seat (team members and pending invites).", "conflict", 409, { used: 1 }), "seats in use"],
    [apiError("The subscription already has 2 seats for the people you invite.", "conflict", 409), "no details"],
    [apiError("Polar did not answer", "billing_unavailable", 502, { purchased: 2 }), "another status"],
    [apiError("Odd", "conflict", 409, { purchased: "2" }), "not a number"],
    [apiError("Odd", "conflict", 409, { purchased: -1 }), "below 0"],
    [null, "no error"],
  ]) {
    assert.equal(seatsAfterConflict(account, err), null, why);
  }
});

// ---------- the page of API calls ----------

const document = {
  openapi: "3.1.0",
  info: { description: "All of it.\n\n## Errors\n\nOne envelope.\n\n## Rate limits\n\nWait `retry_after`.\n" },
  tags: [{ name: "Files" }, { name: "Empty" }, { name: "Keys" }],
  paths: {
    "/v1/{slug}/keys": {
      parameters: [{ $ref: "#/components/parameters/Slug" }],
      post: {
        operationId: "createKey",
        summary: "Create a key",
        tags: ["Keys"],
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/NewKey" } } } },
        responses: { 201: { description: "Made.", content: { "application/json": { schema: { $ref: "#/components/schemas/Key" } } } } },
      },
    },
    "/v1/{slug}/export": {
      parameters: [{ $ref: "#/components/parameters/Slug" }],
      get: {
        operationId: "exportFile",
        summary: "Export",
        tags: ["Files"],
        "x-credentials": ["user_pat", "project_api_key"],
        "x-required-scope": ["read"],
        parameters: [
          { name: "language", in: "query", required: true, schema: { type: "string" }, example: "vi" },
          { name: "format", in: "query", schema: { type: "string", enum: ["json", "csv"], default: "json" } },
          { name: "q", in: "query", schema: { type: "string", maxLength: 40 } },
        ],
        responses: {
          200: {
            description: "The file.",
            content: { "application/json": { example: { "home.title": "Tìm" } }, "text/csv": { schema: { type: "string" }, example: "key,text\n" } },
          },
          404: { $ref: "#/components/responses/NotFound" },
        },
      },
    },
    "/v1/health": { get: { operationId: "getHealth", summary: "Health", security: [], responses: { 200: { description: "Up." } } } },
  },
  webhooks: { changed: { post: { operationId: "onChange", summary: "Something changed", tags: ["Files"], requestBody: { content: { "application/json": { example: { event: "x" } } } }, responses: { 200: { description: "Any." } } } } },
  components: {
    parameters: { Slug: { name: "slug", in: "path", required: true, description: "Project slug.", schema: { type: "string" }, example: "demo-app" } },
    responses: { NotFound: { description: "No such project.", content: { "application/json": { example: { error: { code: "not_found" } } } } } },
    schemas: {
      NewKey: { type: "object", required: ["key"], properties: { key: { type: "string", example: "home.title" }, tags: { type: "array", items: { type: "string", enum: ["a"] } } } },
      Key: { type: "object", properties: { id: { type: "string", format: "uuid" }, parent: { oneOf: [{ $ref: "#/components/schemas/Key" }, { type: "null" }] }, texts: { type: "object", additionalProperties: { type: "string" } } } },
    },
  },
};

test("the calls of a document come with what they take and answer, in the order of its groups", () => {
  const { callsOf, groupsOf, sectionsOf } = openapi;
  const calls = callsOf(document);
  assert.deepEqual(calls.map((c) => c.id), ["createKey", "exportFile", "getHealth", "onChange"]);
  assert.deepEqual(groupsOf(document, calls).map(([name, list]) => [name, list.map((c) => c.id)]), [["Files", ["exportFile", "onChange"]], ["Keys", ["createKey"]], ["Other", ["getHealth"]]]);
  const [create, file, health, event] = calls;
  assert.deepEqual(file.params.map((p) => [p.name, p.in, p.value, p.shown, p.choices]), [
    ["slug", "path", "demo-app", true, []],
    ["language", "query", "vi", true, []],
    ["format", "query", "json", true, ["json", "csv"]],
    ["q", "query", "", false, []],
  ]);
  assert.deepEqual([file.tokens, file.scopes], [["user_pat", "project_api_key"], ["read"]]);
  assert.deepEqual([health.tokens, create.tokens], [[], ["user_pat"]], "a call without security needs no token");
  assert.deepEqual(file.answers.map((a) => [a.code, a.text]), [["200", "The file."], ["404", "No such project."]]);
  assert.deepEqual(JSON.parse(create.body.example), { key: "home.title", tags: ["a"] });
  assert.deepEqual([event.event, event.path], [true, "changed"]);
  assert.deepEqual(sectionsOf(document.info.description).map((s) => s.title), ["Overview", "Errors", "Rate limits"]);
});

test("the address of a call holds what was typed, encoded, and leaves out what is empty", () => {
  const { callsOf, urlOf, curlOf } = openapi;
  const [create, file, health] = callsOf(document);
  const shown = new Set(["language", "format", "q"]);
  assert.equal(urlOf(file, shown, { slug: "my-app", language: "vi", format: "csv", q: "" }), "/v1/my-app/export?language=vi&format=csv");
  assert.equal(urlOf(file, shown, { slug: "a/b c", language: "it's", format: "", q: "x&y" }), "/v1/a%2Fb%20c/export?language=it%27s&q=x%26y");
  assert.equal(urlOf(file, new Set(["format"]), { slug: "", language: "vi", format: "json" }), "/v1/{slug}/export?format=json", "a hole stays to be filled");
  assert.equal(urlOf(health, new Set(), {}), "/v1/health");

  const at = { origin: "https://locodeck.test" };
  assert.equal(curlOf(health, { ...at, url: "/v1/health" }), 'curl "https://locodeck.test/v1/health"');
  assert.equal(curlOf(file, { ...at, url: "/v1/a/export?language=vi&format=csv" }), 'curl "https://locodeck.test/v1/a/export?language=vi&format=csv" \\\n  -H "Authorization: Bearer $LOCODECK_TOKEN"');
  // a body with a quote in it stays one word for the shell
  assert.equal(
    curlOf(create, { ...at, url: "/v1/a/keys", body: `{"key":"it's $HOME"}` }).split("\n").at(-1),
    `  -d '{"key":"it'\\''s $HOME"}'`,
  );
});

test("an example answer follows the format that was picked", () => {
  const { answerExample, callsOf, makeDeref } = openapi;
  const deref = makeDeref(document);
  const file = callsOf(document, deref)[1];
  const [good, missing] = file.answers;
  assert.deepEqual(JSON.parse(answerExample(file, good, { format: "json" }, deref)), { "home.title": "Tìm" });
  assert.equal(answerExample(file, good, { format: "csv" }, deref), "key,text\n");
  assert.match(answerExample(file, missing, { format: "csv" }, deref), /not_found/, "an error has one form");
});

test("the fields of a schema are listed once, with their limits in words, even when it holds itself", () => {
  const { fieldsOf, limitsOf, makeDeref, typeLabel } = openapi;
  const deref = makeDeref(document);
  const rows = fieldsOf({ $ref: "#/components/schemas/Key" }, deref);
  assert.ok(rows.length < 40, "a schema that holds itself ends");
  assert.deepEqual(rows.filter((r) => r.depth === 0).map((r) => [r.name, typeLabel(r.schema, deref)]), [["id", "string (uuid)"], ["parent", "object or null"], ["texts", "object"]]);
  assert.ok(rows.some((r) => r.name === "{key}"), "an object with any keys says so");
  assert.deepEqual(fieldsOf({ $ref: "#/components/schemas/NewKey" }, deref).map((r) => [r.name, r.required]), [["key", true], ["tags", false]]);
  assert.deepEqual(limitsOf({ type: "integer", minimum: 1, maximum: 200, default: 50 }, deref), ["Default `50`", "1 to 200"]);
  assert.deepEqual(limitsOf({ type: "string", enum: ["json", "csv"] }, deref), ["One of `json`, `csv`"]);
  assert.deepEqual(limitsOf({ type: "string", enum: ["1"] }, deref), ["Only `1`"]);
});

test("Terms and Privacy name who runs the instance, how to reach them and whose law applies", async () => {
  const { privacy, terms } = await import("../public/js/views/legal.js");
  const site = { operator: "Ana Example", contact: "ana@example.com", country: "Portugal" };
  for (const page of [terms, privacy]) {
    assert.ok(String(page(site)).includes('Ana Example<br><a class="link" href="mailto:ana@example.com">ana@example.com</a><br>Law of Portugal'), page.name);
    // a setting that is missing leaves its place marked
    assert.ok(String(page({ ...site, country: null })).includes('Law of <mark class="todo">country</mark>'), page.name);
  }
});

test("Privacy says what is kept of comments, for how long, and how to stop the emails about them", async () => {
  const { privacy } = await import("../public/js/views/legal.js");
  const { NOTIFICATION_DAYS } = await import("../worker/notifications.ts");
  const site = { operator: "Ana Example", contact: "ana@example.com", country: "Portugal" };
  const withEmail = String(privacy(site, { email_code: true, providers: [] }));
  assert.ok(withEmail.includes(`<span>${NOTIFICATION_DAYS}</span>`), "how long notifications are kept");
  assert.match(withEmail, /A comment stays with its string until somebody deletes it/);
  assert.match(withEmail, /by email too\. Every such email has a link that stops them/);
  // an instance that sends no email does not speak of any
  assert.doesNotMatch(String(privacy(site, { email_code: false, providers: [] })), /by email too/);
});

test("Privacy names the makers whose models read what AI translates, and no others", async () => {
  const { privacy } = await import("../public/js/views/legal.js");
  const site = { operator: "Ana Example", contact: "ana@example.com", country: "Portugal" };
  const [without, one, all] = [[], ["openai"], ["google", "anthropic", "openai"]].map((ai_makers) => String(privacy(site, { email_code: false, providers: [], ai_makers })));
  const viewers = (html) => [...html.matchAll(/data-viewer="(\w+)"/g)].map(([, id]) => id).join(" ");
  assert.equal(viewers(without), "loco team cf polar rest");
  assert.equal(viewers(one), "loco team cf openai polar rest");
  assert.equal(viewers(all), "loco team cf anthropic openai google polar rest");
  assert.doesNotMatch(without, /Anthropic|OpenAI|Google/);
  assert.match(without, /The model runs at Cloudflare, which trains no AI on them/);
  assert.match(one, /A model of OpenAI reads all of this but the pictures, of which it gets a short description/);
  assert.match(all, /A model of Anthropic, OpenAI or Google reads all of this/);
  // Google turns its cache off for a whole account at most, not for a request
  assert.match(all, /A cache may hold it for up to 24 hours/);
  assert.doesNotMatch(without, /cache/);
});

test("Privacy tells of the emails for people who are new only where there are any, and its tiles fill every row", async () => {
  const { privacy } = await import("../public/js/views/legal.js");
  const site = { operator: "Ana Example", contact: "ana@example.com", country: "Portugal" };
  for (const guide_emails of [true, false]) {
    for (const providers of [[], [{ id: "google", name: "Google" }]]) {
      const page = String(privacy(site, { email_code: true, providers, guide_emails }));
      const says = (text) => page.includes(text);
      assert.equal(says("A few emails at the start."), guide_emails);
      assert.equal(says("Each has a link that turns them off."), guide_emails);
      assert.equal(says("News and offers go only to those who asked for them."), guide_emails);
      // what the data is used for is true on both kinds of instance
      assert.equal(says("To run the service, send the emails named below and see which pages are read, and for nothing else."), guide_emails);
      assert.equal(says("To run the service and see which pages are read, and for nothing else."), !guide_emails);
      // a row has twelve columns, and a tile that does not fit into it any more leaves a hole
      const widths = [...page.slice(page.indexOf('<div class="legal')).matchAll(/<section class="tile([^"]*)"/g)].map(([, names]) => Number(/ is-(\d)/.exec(names)?.[1] ?? 4));
      const left = widths.reduce((row, width) => (row + width === 12 ? 0 : row + width), 0);
      assert.equal(left, 0, widths.join(" "));
    }
  }
});

test("every view loads in Node and has an entry point", async () => {
  const names = readdirSync(new URL("../public/js/views/", import.meta.url)).filter((f) => f.endsWith(".js"));
  assert.ok(names.length > 15, names.join());
  // parts that views share have none of their own
  const parts = [
    "agent-setup.js", "bell.js", "bring.js", "bulk.js", "check-settings.js", "choose.js", "comments.js", "email-code.js", "file-in.js", "findings.js", "first-line.js", "formats.js", "legal.js", "matches.js", "owned.js", "right-control.js", "shared.js",
    "string-editor.js", "string-pictures.js", "surface.js", "tags.js", "undo.js",
  ];
  for (const name of names) {
    const mod = await import(`../public/js/views/${name}`);
    if (!parts.includes(name)) assert.ok(Object.keys(mod).some((k) => /^render/.test(k)), name);
  }
});
