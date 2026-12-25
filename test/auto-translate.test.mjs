// Automatic translation of one base text into many languages (worker/auto-translate.ts): it has the time that a
// Worker gets after its answer, so what matters is how many languages have their text when that is over. In
// process (test/sqlite-d1.mjs), with a clock that the tests move on.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { NO_SQLITE, database } from "./sqlite-d1.mjs";

const options = { skip: NO_SQLITE };
const load = (path) => (NO_SQLITE ? {} : import(path));
const { autoTranslate, findGaps } = await load("../worker/auto-translate.ts");
const { getBaseLanguage, getProjectForActor } = await load("../worker/core.ts");
const { memoryScope } = await load("../worker/memory/scope.ts");
const CLAUDE = "anthropic/claude-sonnet-5.6";

const OWNER = { type: "user", userId: "user-1", tokenId: "token-1" };
const TAGS = "ar bg cs da de el es et fa fi fr he hi hr hu id it ja ko lt lv ms nl nb pl pt ro ru sk sl sv th tr uk vi zh".split(" ");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A project where three strings stand near the one that was saved, so that every draft gets a second look.
function project(languages, { picture = false } = {}) {
  const db = database();
  const run = (sql, ...params) => db.sqlite.prepare(sql).run(...params);
  run("DELETE FROM languages WHERE id = 'lang-vi'");
  for (const tag of TAGS.slice(0, languages)) run("INSERT INTO languages (id, project_id, tag, name, is_base) VALUES (?, 'project-1', ?, ?, 0)", `lang-${tag}`, tag, tag);
  for (const [i, text] of ["Save the changes", "Discard the changes", "Open the file", "Close the file"].entries()) {
    run("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, 'project-1', 'default', ?)", `key-${i}`, `editor.k${i}`);
    run("INSERT INTO translations (id, key_id, language_id, text) VALUES (?, ?, 'lang-en', ?)", `base-${i}`, `key-${i}`, text);
  }
  if (picture) run("INSERT INTO screenshots (id, project_id, key_id, filename, content_type, size) VALUES ('p1', 'project-1', 'key-0', 'a.png', 'image/png', 1000)");
  return db;
}

// Fills the first string with a model that needs `ms` for each call. `atOnce` is the most calls at a time. With
// `claude` there is a gateway, and Claude needs so many for a look.
async function fill(db, ms, claude) {
  const did = { drafts: 0, looks: 0, pictures: 0, atOnce: 0, seconds: 0, asked: 0, kept: 0 };
  let open = 0;
  let drafting = 0;
  const run = async (model, { messages }) => {
    const isClaude = model === CLAUDE;
    const asked = messages.at(-1).content;
    did.atOnce = Math.max(did.atOnce, ++open);
    if (isClaude) {
      did.asked++;
      did.beside = Math.max(did.beside ?? 0, drafting);
    } else drafting++;
    await sleep(isClaude ? claude : ms);
    open--;
    if (!isClaude) drafting--;
    if (Array.isArray(asked)) {
      did.pictures++;
      return { choices: [{ message: { content: JSON.stringify({ written: "Save the changes", beside: "", could: "", note: "A button." }) } }] };
    }
    const said = JSON.parse(asked);
    const texts = Array.isArray(said) ? said : said.texts;
    did[texts.some(({ draft }) => draft) ? "looks" : "drafts"]++;
    const answer = JSON.stringify({ translations: texts.map(({ n, draft }) => ({ n, means: "x", text: draft ? "yy Lorem ipsum" : "xx Dolor sit" })) });
    if (isClaude) return { content: [{ type: "text", text: answer }], stop_reason: "end_turn", usage: { input_tokens: 1500, output_tokens: 300 } };
    return { choices: [{ message: { content: answer } }] };
  };
  const env = { DB: db, AI: { run }, ...(claude ? { AI_GATEWAY: "main" } : {}), SCREENSHOTS: { get: async () => ({ arrayBuffer: async () => new ArrayBuffer(1000) }) } };
  const project = await getProjectForActor(env, OWNER, "core");
  const base = await getBaseLanguage(db, project.id);
  const gaps = await findGaps(db, project, ["key-0"], base);
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  try {
    const start = Date.now();
    let isDone = false;
    const work = autoTranslate({ waitUntil: () => did.kept++, passThroughOnException() {} }, env, project, gaps, base, await memoryScope(db, OWNER, project, base)).then(() => (isDone = true));
    while (!isDone) {
      // what is ready runs before the clock moves on
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
      if (!isDone) mock.timers.tick(100);
    }
    await work;
    did.seconds = Math.round((Date.now() - start) / 1000);
  } finally {
    mock.timers.reset();
  }
  const texts = db.sqlite.prepare("SELECT text FROM translations WHERE key_id = 'key-0' AND language_id <> 'lang-en'").all().map(({ text }) => text.slice(0, 2));
  return { ...did, filled: texts.length, lookedAt: texts.filter((text) => text === "yy").length };
}

test("every language gets its draft before the first draft gets a second look", options, async () => {
  // six at a time, each 3 s: six rounds of drafts take 18 s, and there is time for one round of looks
  const { filled, lookedAt, atOnce, seconds } = await fill(project(36), 3000);
  assert.deepEqual([filled, lookedAt, atOnce], [36, 6, 6]);
  assert.ok(seconds <= 23, `${seconds} s`);
});

test("a slow model fills as many languages as it has time for, and what it wrote is stored", options, async () => {
  assert.equal((await fill(project(36), 5000)).filled, 24);
  const { filled, seconds } = await fill(project(36), 8000);
  assert.equal(filled, 18);
  assert.ok(seconds <= 27, `${seconds} s`);
});

test("with time left every draft gets a second look, and a new picture is read before that", options, async () => {
  const { filled, lookedAt, pictures } = await fill(project(12, { picture: true }), 1500);
  assert.deepEqual([filled, lookedAt, pictures], [12, 12, 1]);
});

test("a picture takes no language its translation", options, async () => {
  const { filled, pictures } = await fill(project(36, { picture: true }), 5000);
  assert.deepEqual([filled, pictures], [24, 0]);
});

test("Claude begins once every language has its draft, and a slow one takes no language its translation", options, async () => {
  const quick = await fill(project(9), 3000, 5000);
  assert.deepEqual([quick.filled, quick.lookedAt, quick.beside, quick.atOnce], [9, 9, 0, 6]);
  // it never answers: 18 languages have their drafts after 9 s, and are stored when the time for looks is over
  const hung = await fill(project(18), 3000, 60_000);
  assert.deepEqual([hung.filled, hung.lookedAt], [18, 0]);
  assert.ok(hung.seconds <= 24, `${hung.seconds} s`);
  // what each call costs is known when it ends, so the Worker is told to wait for it, beside the webhooks of each language
  assert.deepEqual([quick, hung].map(({ asked, kept, filled }) => asked > 0 && kept - filled === asked), [true, true]);
  // as many as without it
  assert.equal((await fill(project(36), 5000, 60_000)).filled, 24);
});
