// What AI reads beyond a text (worker/context): the pictures of a string, what stands near it, what it was before
// it changed, the memory, and the note of the language. In process (test/sqlite-d1.mjs), which shows what the
// model is asked, what is stored, and what two requests do at the same time.
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { BILLING, NO_SQLITE, database, model, mounted } from "./sqlite-d1.mjs";

const options = { skip: NO_SQLITE };
const load = (path) => (NO_SQLITE ? {} : import(path));
const { catalogRoutes } = await load("../worker/routes/catalog.ts");
const { projectRoutes } = await load("../worker/routes/projects.ts");
const { screenshotRoutes } = await load("../worker/routes/screenshots.ts");
const { transferRoutes } = await load("../worker/routes/transfer.ts");
const { lookAt, picturesOf } = await load("../worker/context/pictures.ts");

const OWNER = { type: "user", userId: "user-1", tokenId: "token-1" };
const MEMBER = { type: "user", userId: "user-2", tokenId: "token-2" };
const APP = { ...MEMBER, scopes: ["read", "write", "translate"], oauthClientId: "app-1", oauthClientName: "Agent" };
const KEY = { type: "api_key", projectId: "project-1", apiKeyId: "key-1", ownerId: "user-1", scopes: ["read", "write", "translate"], createdBy: null, creator: null, access: { permission: "manage", languages: null } };

// ---------- the stand-ins ----------

// A picture is stored as its own ID, so that the model can tell which one it was shown.
const BUCKET = { get: async (path) => (path.endsWith("-lost") ? null : { arrayBuffer: async () => new TextEncoder().encode(path.split("/").pop()).buffer }) };

// Workers AI for texts (test/sqlite-d1.mjs) and for pictures: `notes` has what it says about each, by its ID, ""
// for one without the text, an Error or a function. `looked` lists the pictures that it was shown.
function eyes(notes = {}, answers = {}, usage) {
  const texts = model(answers);
  const looked = [];
  return Object.assign(texts, {
    looked,
    run: ((translate) => async (name, input) => {
      const { content } = input.messages.at(-1);
      if (!Array.isArray(content)) return translate(name, input);
      const id = Buffer.from(content[0].image_url.url.split("base64,")[1], "base64").toString();
      looked.push(id);
      const said = notes[id] ?? `Note on ${id}.`;
      const note = typeof said === "function" ? await said() : said;
      if (note instanceof Error) throw note;
      return { usage, choices: [{ message: { content: JSON.stringify({ written: note && JSON.parse(content[1].text).text, beside: "", note }) } }] };
    })(texts.run.bind(texts)),
  });
}

async function send(db, method, path, body, { actor = OWNER, ai = null, vars = {}, bucket = BUCKET } = {}) {
  const routes = new Hono();
  for (const each of [projectRoutes, catalogRoutes, screenshotRoutes, transferRoutes]) routes.route("/", each);
  const background = [];
  const res = await mounted("/v1/projects", routes, actor).request(
    `/v1/projects/core${path}`,
    { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) },
    { ...vars, DB: db, AI: ai, SCREENSHOTS: bucket },
    { waitUntil: (promise) => background.push(promise), passThroughOnException() {} },
  );
  const answer = { status: res.status, body: await res.json() };
  while (background.length) await Promise.all(background.splice(0));
  return answer;
}
const ok = async (...args) => {
  const { status, body } = await send(...args);
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};
const problem = async (...args) => {
  const { status, body } = await send(...args);
  return [status, body.error?.code];
};

// ---------- a project ----------

const run = (db, sql, ...params) => db.sqlite.prepare(sql).run(...params);
const DAY = (n, second = 0) => `2026-01-${String(n).padStart(2, "0")}T00:00:${String(second).padStart(2, "0")}.000Z`;

// Strings of core by key: `{ en, vi, about, ns, pictures }`, where a translation is approved. Nothing fills by itself.
function core(strings = {}, { languages = [] } = {}) {
  const db = database();
  db.sqlite.exec("UPDATE projects SET auto_mt = 0, about = 'A shop for tickets'");
  for (const tag of languages) run(db, "INSERT INTO languages (id, project_id, tag, name) VALUES (?, 'project-1', ?, ?)", `lang-${tag}`, tag, tag);
  add(db, "project-1", "lang-", strings);
  return db;
}
function add(db, project, language, strings) {
  for (const [key, { about = "", ns = "default", pictures = [], ...texts }] of Object.entries(strings)) {
    const id = `${project}-${key}`;
    run(db, "INSERT INTO keys (id, project_id, namespace, key, description) VALUES (?, ?, ?, ?, ?)", id, project, ns, key, about);
    for (const [tag, text] of Object.entries(texts)) {
      run(db, "INSERT INTO translations (id, key_id, language_id, text, state, updated_at) VALUES (?, ?, ?, ?, ?, ?)", `${id}-${tag}`, id, `${language}${tag}`, text, tag === "en" ? "translated" : "reviewed", DAY(1));
    }
    for (const [i, shot] of pictures.entries()) picture(db, id, shot, i + 1, project);
  }
}
const picture = (db, keyId, id, day = 1, project = "project-1") =>
  run(db, "INSERT INTO screenshots (id, project_id, key_id, filename, content_type, size, created_at) VALUES (?, ?, ?, 'screen.png', 'image/png', 1000, ?)", id, project, keyId, DAY(day));
// another project of an owner, in English and Vietnamese
function project(db, slug, strings, { owner = "user-1", shares = 1 } = {}) {
  run(db, "INSERT INTO projects (id, slug, name, owner_id, shares_memory) VALUES (?, ?, ?, ?, ?)", slug, slug, `The ${slug}`, owner, shares);
  for (const tag of ["en", "vi"]) run(db, "INSERT INTO languages (id, project_id, tag, name, is_base) VALUES (?, ?, ?, ?, ?)", `${slug}-${tag}`, slug, tag, tag, tag === "en" ? 1 : 0);
  add(db, slug, `${slug}-`, strings);
}
const team = (db) =>
  db.sqlite.exec(`
    INSERT INTO users (id, email, name, password_hash) VALUES ('user-2', 'member@example.com', 'Member', 'x'), ('user-3', 'other@example.com', 'Other', 'x');
    INSERT INTO team_members (owner_id, user_id, seat_order, joined_at) VALUES ('user-1', 'user-2', 1, '2026-01-01T00:00:00.000Z');
    INSERT INTO project_members (project_id, user_id, permission) VALUES ('project-1', 'user-2', 'edit');
  `);

const translate = (db, ai, body = {}, how = {}) => ok(db, "POST", "/translate", { language: "vi", ...body }, { ai, ...how });
const shots = (db) => Object.fromEntries(db.sqlite.prepare("SELECT id, seen, seen_tries FROM screenshots ORDER BY id").all().map(({ id, seen, seen_tries }) => [id, [seen, seen_tries]]));
const history = async (db, key, language = "vi") => (await ok(db, "GET", `/translations/history?key=${key}&language=${language}`)).data;
const contextOf = async (db, key, language) => (await history(db, key, language))[0].context;
// what the model was told about a string when it looked at the draft
const entryOf = (ai, key) => ai.looks.flatMap(({ entries }) => entries).find((it) => it.key === key);
const used = (db) => db.sqlite.prepare("SELECT used FROM usage_daily WHERE metric = 'mt_chars'").get()?.used ?? 0;
const NOTHING = { model: "@cf/google/gemma-4-26b-a4b-it", pictures: 0, near: [], earlier: false, memory: 0, note: false, about: true, description: false, terms: 0 };

// ---------- the note of a language ----------

test("a language has a note, which AI reads", options, async () => {
  const db = core({ pay: { en: "Pay for it now" } });
  assert.deepEqual(await ok(db, "PATCH", "/languages/vi", { note: "  Call people bạn.\nNever quý khách. " }), { ok: true });
  const vietnamese = async () => (await ok(db, "GET", "/languages")).data.find(({ tag }) => tag === "vi");
  const vi = await vietnamese();
  assert.equal(vi.note, "Call people bạn.\nNever quý khách.");
  assert.deepEqual(Object.fromEntries((await ok(db, "GET", "")).languages.map(({ tag, note }) => [tag, note])), { en: "", vi: vi.note });
  assert.equal((await ok(db, "POST", "/languages", { tag: "fr", name: "French" })).note, "");

  const ai = eyes();
  await translate(db, ai);
  assert.match(ai.calls[0].instructions, /Call people bạn\. Never quý khách\./);
  assert.equal((await contextOf(db, "pay")).note, true);

  assert.deepEqual(await problem(db, "PATCH", "/languages/vi", { note: "x".repeat(501) }), [400, "validation"]);
  assert.deepEqual(await problem(db, "PATCH", "/languages/vi", { note: 5 }), [400, "validation"]);
  await ok(db, "PATCH", "/languages/vi", { name: "Tiếng Việt" });
  assert.equal((await vietnamese()).note, vi.note, "another change leaves it");
  await ok(db, "PATCH", "/languages/vi", { note: "" });
  assert.equal((await vietnamese()).note, "");
});

// ---------- pictures ----------

test("a picture is read with the first translation of its string, and every language after it has the note", options, async () => {
  const db = core({ pay: { en: "Pay for it now", about: "On the card", pictures: ["shot"] }, plain: { en: "Without a picture" } }, { languages: ["fr"] });
  assert.equal((await ok(db, "GET", "/keys/pay/screenshots")).data[0].seen, null);
  const ai = eyes({ shot: "A button that pays." });
  await translate(db, ai);
  assert.deepEqual(ai.looked, ["shot"]);
  assert.equal(entryOf(ai, "pay").picture, "A button that pays.");
  assert.equal("picture" in entryOf(ai, "plain"), false);
  assert.equal((await ok(db, "GET", "/keys/pay/screenshots")).data[0].seen, "A button that pays.");
  assert.deepEqual([(await contextOf(db, "pay")).pictures, (await contextOf(db, "plain")).pictures], [1, 0]);

  const french = eyes();
  await translate(db, french, { language: "fr" });
  assert.deepEqual(french.looked, []);
  assert.equal(entryOf(french, "pay").picture, "A button that pays.");
});

test("translation by itself reads a picture once for all its languages", options, async () => {
  const db = core({}, { languages: ["de", "es", "fr"] });
  db.sqlite.exec("UPDATE projects SET auto_mt = 1");
  run(db, "INSERT INTO keys (id, project_id, namespace, key) VALUES ('k', 'project-1', 'default', 'pay')");
  picture(db, "k", "shot");
  const ai = eyes({ shot: "A button that pays." });
  await ok(db, "PUT", "/translations", { key: "pay", language: "en", text: "Pay for it now" }, { ai });
  assert.deepEqual(ai.looked, ["shot"]);
  assert.deepEqual(ai.looks.map(({ language, entries }) => [language, entries[0].picture]).sort(), ["de", "es", "fr", "vi"].map((tag) => [tag, "A button that pays."]));
  for (const tag of ["de", "es", "fr", "vi"]) assert.deepEqual(await contextOf(db, "pay", tag), { ...NOTHING, pictures: 1 });
  assert.equal((await history(db, "pay", "en"))[0].context, null, "what a person wrote has none");

  // many strings at once go the same way
  picture(db, "k", "second", 2);
  await ok(db, "PUT", "/translations/batch", { items: [{ key: "other", language: "en", text: "Something else" }, ...["de", "es", "fr", "vi"].map((language) => ({ key: "pay", language, text: "" })), { key: "pay", language: "en", text: "Pay for it later" }] }, { ai });
  assert.deepEqual(ai.looked, ["shot", "second"]);
  assert.equal((await contextOf(db, "pay", "de")).pictures, 2);
  assert.equal((await contextOf(db, "pay", "de")).earlier, true);
  assert.deepEqual(await contextOf(db, "other", "de"), { ...NOTHING, near: ["pay"] });
});

test("two requests at the same time read a picture once, and both get the note", options, async () => {
  const db = core({ pay: { en: "Pay for it now", pictures: ["shot"] } }, { languages: ["fr"] });
  const ai = eyes({ shot: () => delay(300, "A button that pays.") });
  await Promise.all([translate(db, ai), translate(db, ai, { language: "fr" })]);
  assert.deepEqual(ai.looked, ["shot"]);
  assert.deepEqual(ai.looks.map(({ entries }) => entries[0].picture), ["A button that pays.", "A button that pays."]);
  assert.equal(used(db), 150 + 2 * "Pay for it now".length, "and it counts once");
});

test("what another request sees arrives also when the own pictures fail", options, async () => {
  const db = core({ pay: { en: "Pay for it now", pictures: ["shot"] }, more: { en: "Something else", ns: "other", pictures: ["bad"] } }, { languages: ["fr"] });
  const ai = eyes({ shot: () => delay(300, "A button that pays."), bad: new Error("the model is out") });
  const first = translate(db, ai);
  await delay(100);
  const strings = [["pay", "Pay for it now"], ["more", "Something else"]].map(([key, text]) => ({ id: `project-1-${key}`, key, description: "", text }));
  const { results } = await picturesOf(strings.map(({ id }) => id), "lang-en").on(db).all();
  const env = { DB: db, AI: ai, SCREENSHOTS: BUCKET };
  const shown = await lookAt(env, { ownerId: "user-1", about: "", baseId: "lang-en" }, strings, results, { seconds: 6, chars: 10_000 });
  assert.deepEqual([...shown.values()], [["A button that pays."], []]);
  await first;
  assert.deepEqual(ai.looked, ["shot", "bad"]);
});

test("a store that does not answer holds nothing up for long", options, async () => {
  const db = core({ pay: { en: "Pay for it now", pictures: ["shot"] } });
  const strings = [{ id: "project-1-pay", key: "pay", description: "", text: "Pay for it now" }];
  const { results } = await picturesOf(["project-1-pay"], "lang-en").on(db).all();
  const env = { DB: db, AI: eyes(), SCREENSHOTS: { get: () => delay(9000, null, { ref: false }) } };
  const start = Date.now();
  const shown = await lookAt(env, { ownerId: "user-1", about: "", baseId: "lang-en" }, strings, results, { seconds: 3.1, chars: 10_000 });
  assert.ok(Date.now() - start < 4500);
  assert.deepEqual([...shown.values()], [[]]);
});

test("a picture that cannot be read stops no translation, and is left alone after three tries", options, async () => {
  const db = core({ pay: { en: "Pay for it now", pictures: ["shot"] } });
  const ai = eyes({ shot: new Error("the model is out") });
  const again = () => translate(db, ai, { keys: ["pay"] });
  assert.equal((await again()).translated, 1);
  assert.deepEqual(shots(db), { shot: [null, 1] });
  assert.equal(used(db), 14, "a reading that failed costs nothing");
  assert.equal((await contextOf(db, "pay")).pictures, 0);
  const start = Date.now();
  for (let i = 0; i < 4; i++) await again();
  assert.ok(Date.now() - start < 1000, "nobody waits for a reading that failed");
  assert.equal(ai.looked.length, 3);
  assert.deepEqual(shots(db), { shot: [null, 3] });

  // another text may be easier to find
  await delay(2);
  await ok(db, "PUT", "/translations", { key: "pay", language: "en", text: "Pay later" });
  const better = eyes({ shot: "A button." });
  await translate(db, better, { keys: ["pay"] });
  assert.deepEqual(shots(db), { shot: ["A button.", 1] });
});

test("a text that is not on its picture is looked for again only when it changes", options, async () => {
  const db = core({ pay: { en: "Pay for it now", pictures: ["shot"] }, gone: { en: "Its file is lost", pictures: ["shot-lost"] } });
  const ai = eyes({ shot: "" });
  await translate(db, ai);
  assert.deepEqual(shots(db), { shot: ["", 1], "shot-lost": ["", 1] });
  assert.equal("picture" in entryOf(ai, "pay"), false);
  await translate(db, ai, { keys: ["pay", "gone"] });
  assert.deepEqual(ai.looked, ["shot"]);

  await delay(2);
  const found = eyes({ shot: "A button." });
  await ok(db, "PUT", "/translations", { key: "pay", language: "en", text: "Pay" });
  await translate(db, found, { keys: ["pay"] });
  assert.deepEqual([found.looked, shots(db).shot], [["shot"], ["A button.", 1]]);
  // what was seen says where the text stands, and that is so for the next text too
  await delay(2);
  await ok(db, "PUT", "/translations", { key: "pay", language: "en", text: "Pay here" });
  await translate(db, found, { keys: ["pay"] });
  assert.deepEqual([found.looked, entryOf(found, "pay").picture], [["shot"], "A button."]);
});

test("the two newest pictures that say something count, and a new one is read", options, async () => {
  const db = core({ pay: { en: "Pay for it now", pictures: ["a", "b", "c"] } });
  // another answer each time, since a text that stays as it was has no new entry in its history
  let answers = 0;
  const ai = eyes({ c: "" }, { "Pay for it now": () => `Trả ${"tiền ".repeat(++answers)}` });
  const again = () => translate(db, ai, { keys: ["pay"] });
  await again();
  assert.deepEqual(ai.looked.sort(), ["b", "c"]);
  assert.equal(entryOf(ai, "pay").picture, "Note on b.");
  await again();
  assert.deepEqual(ai.looked, ["b", "c", "a"], "where one says nothing, the one before it has its turn");
  picture(db, "project-1-pay", "d", 4);
  ai.looks.length = 0;
  await again();
  assert.deepEqual([ai.looked.at(-1), entryOf(ai, "pay").picture], ["d", "Note on d. Note on b."]);
  assert.equal((await contextOf(db, "pay")).pictures, 2);
});

test("a call reads a few pictures, six at a time and one for each string first", options, async () => {
  const strings = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`k${i}`, { en: `Text number ${i}`, pictures: [`${i}-old`, `${i}-new`] }]));
  const db = core(strings);
  let now = 0;
  let most = 0;
  const slow = async () => {
    most = Math.max(most, ++now);
    await delay(20);
    now--;
    return "Seen.";
  };
  const ai = eyes(Object.fromEntries(Object.keys(shots(db)).map((id) => [id, slow])));
  await translate(db, ai);
  assert.equal(ai.looked.length, 24);
  assert.deepEqual(ai.looked.slice(0, 15).sort(), Array.from({ length: 15 }, (_, i) => `${i}-new`).sort());
  assert.equal(most, 6);
  await translate(db, ai, { keys: Object.keys(strings) });
  assert.equal(new Set(ai.looked).size, 30, "the others have their turn with the next call");
});

test("a reading that takes too long is given up, and the pictures after it stay as they were", options, async () => {
  const names = Array.from({ length: 7 }, (_, i) => `s${i}`);
  const db = core(Object.fromEntries(names.map((id) => [id, { en: `Text of ${id}`, pictures: [id] }])));
  const ai = eyes(Object.fromEntries(names.slice(0, 6).map((id) => [id, () => delay(9000, "Too late.", { ref: false })])));
  const strings = names.map((id) => ({ id: `project-1-${id}`, key: id, description: "", text: `Text of ${id}` }));
  const { results } = await picturesOf(strings.map(({ id }) => id), "lang-en").on(db).all();
  const start = Date.now();
  const env = { DB: db, AI: ai, SCREENSHOTS: BUCKET };
  const shown = await lookAt(env, { ownerId: "user-1", about: "", baseId: "lang-en" }, strings, results, { seconds: 3.2, chars: 10_000 });
  assert.ok(Date.now() - start < 4500);
  assert.deepEqual([...shown.values()].flat(), []);
  const tries = Object.values(shots(db)).map(([seen, n]) => [seen, n]);
  assert.deepEqual(tries.sort((a, b) => a[1] - b[1]), [[null, 0], ...Array(6).fill([null, 1])]);
  assert.equal(used(db), 6 * 150, "the model was at work on six");
});

test("pictures count toward the characters of the day and cost no credits", options, async () => {
  const text = "Pay for it now";
  const strings = { pay: { en: text, pictures: ["shot"] }, more: { en: text, ns: "other", pictures: ["next"] } };
  const db = core(strings);
  const answer = await translate(db, eyes(), {}, { vars: BILLING });
  assert.equal(used(db), text.length + 150);
  // what the model really read counts where it says so
  const after = await translate(db, eyes({}, {}, { prompt_tokens: 4000, completion_tokens: 0 }), { namespace: "other" }, { vars: BILLING });
  assert.equal(answer.credits.plan - after.credits.plan, 4, "the words of the text and nothing else");
  assert.equal(used(db), 2 * text.length + 150 + 500);

  // they get only what the translation leaves
  const tight = core(strings);
  const ai = eyes();
  assert.equal((await translate(tight, ai, {}, { vars: { MT_DAILY_CHAR_LIMIT: String(text.length + 149) } })).translated, 1);
  assert.deepEqual([ai.looked, shots(tight).shot], [[], [null, 0]]);
  // and where there is no store for pictures, there are none
  assert.equal((await translate(tight, ai, { namespace: "other" }, { bucket: null })).translated, 1);
  assert.deepEqual([ai.looked, shots(tight).next], [[], [null, 0]]);
});

// ---------- near strings ----------

test("AI gets the strings that stand near, with their translation into its language", options, async () => {
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`list.item${i}`, { en: `Item ${i}`, vi: `Mục ${i}` }]));
  const db = core(
    { ...many, "chess.rook": { en: "Rook" }, "chess.castle": { en: "Castle", vi: "Nhập thành" }, "chess.rook2": { en: "Rook moves", vi: "Xe đi", fr: "La tour va" }, "chess.empty": { en: "" }, "chess.castle2": { en: "Castle now", ns: "other", vi: "khác" } },
    { languages: ["fr"] },
  );
  const ai = eyes();
  await translate(db, ai, { keys: ["chess.rook"] });
  assert.equal(entryOf(ai, "chess.rook").beside, "Castle | Rook moves = Xe đi");
  assert.deepEqual(await contextOf(db, "chess.rook"), { ...NOTHING, near: ["chess.castle", "chess.rook2"] });
  const french = eyes();
  await translate(db, french, { language: "fr", keys: ["chess.rook"] });
  assert.equal(entryOf(french, "chess.rook").beside, "Castle | Rook moves = La tour va");
  await translate(db, ai, { keys: ["list.item30"] });
  assert.deepEqual((await contextOf(db, "list.item30")).near, [28, 29, 31].map((n) => `list.item${n}`));
});

// ---------- before the source changed ----------

test("AI gets what a text was before it changed, and how that was translated", options, async () => {
  const db = core({ pay: {} });
  const put = async (language, text) => {
    await delay(2);
    await ok(db, "PUT", "/translations", { key: "pay", language, text });
  };
  await put("en", "Pay for the ticket");
  await put("vi", "Trả tiền vé");
  let answers = 0;
  const ai = eyes({}, { "Pay for all tickets": () => `Trả ${"tiền ".repeat(++answers)}` });
  const again = async () => {
    ai.looks.length = 0;
    await translate(db, ai, { keys: ["pay"] });
    return entryOf(ai, "pay")?.before;
  };
  await put("en", "Pay for the tickets");
  await put("en", "Pay for all tickets");
  assert.deepEqual(await again(), { text: "Pay for the ticket", translation: "Trả tiền vé" });
  assert.equal((await contextOf(db, "pay")).earlier, true);
  assert.equal(await again(), undefined, "the translation is of the text as it is now");
  assert.equal((await contextOf(db, "pay")).earlier, false);

  // one that was taken away is still in the history
  await put("vi", "Trả tiền mọi vé");
  await put("en", "Pay for each ticket");
  await put("vi", "");
  assert.deepEqual(await again(), { text: "Pay for all tickets", translation: "Trả tiền mọi vé" });
  // and a text that changed back is the same
  await put("vi", "Trả tiền từng vé");
  await put("en", "Something else");
  await put("en", "Pay for each ticket");
  assert.equal(await again(), undefined);
});

// ---------- the memory ----------

test("AI gets what people approved for like texts, and both where two of them differ", options, async () => {
  const db = core({ a: { en: "Save the file" }, b: { en: "Close the window" }, c: { en: "Save" }, d: { en: "Never seen before in here" } });
  project(db, "old", { one: { en: "Save the files", vi: "Lưu các tệp" }, two: { en: "Close the window", vi: "Đóng cửa sổ" }, three: { en: "Close the window", vi: "Đóng lại" }, four: { en: "Save", vi: "Lưu" }, five: { en: "Save this file", vi: "chưa duyệt" } });
  db.sqlite.exec("UPDATE translations SET state = 'translated' WHERE text = 'chưa duyệt'; UPDATE projects SET memory_fill = 0");
  const ai = eyes();
  await translate(db, ai);
  assert.deepEqual(ai.looks[0].beside.memory.map(({ text, translation }) => [text, translation]).sort(), [["Close the window", "Đóng cửa sổ"], ["Close the window", "Đóng lại"], ["Save the files", "Lưu các tệp"]]);
  const near = (key) => ["a", "b", "c", "d"].filter((it) => it !== key);
  for (const [key, memory] of [["a", 1], ["b", 2], ["c", 0], ["d", 0]]) assert.deepEqual(await contextOf(db, key), { ...NOTHING, near: near(key), memory }, key);
  // a string is no example for itself
  await ok(db, "PUT", "/translations", { key: "d", language: "vi", text: "Của tôi", state: "reviewed" });
  await translate(db, ai, { keys: ["d"] });
  assert.equal((await contextOf(db, "d")).memory, 0);
});

test("nothing from a project that the caller cannot open reaches the model", options, async () => {
  const text = "Send the secret plans";
  const setUp = () => {
    const db = core({ a: { en: text }, b: { en: `${text} now` } });
    team(db);
    project(db, "closed", { one: { en: text, vi: "KÍN một" }, two: { en: text, vi: "KÍN hai" }, three: { en: `${text} today`, vi: "KÍN ba" } });
    project(db, "unshared", { one: { en: `${text} there`, vi: "RIÊNG" } }, { shares: 0 });
    project(db, "foreign", { one: { en: `${text} here`, vi: "LẠ" } }, { owner: "user-3" });
    return db;
  };
  const asked = async (actor, before = () => {}, auto = false) => {
    const db = setUp();
    before(db);
    const ai = eyes();
    if (auto) {
      db.sqlite.exec("UPDATE projects SET auto_mt = 1 WHERE id = 'project-1'; DELETE FROM translations WHERE key_id LIKE 'project-1-%'");
      await ok(db, "PUT", "/translations", { key: "a", language: "en", text }, { ai, actor });
      await ok(db, "PUT", "/translations/batch", { items: [{ key: "b", language: "en", text: `${text} now` }] }, { ai, actor });
    } else await translate(db, ai, {}, { actor });
    assert.ok(ai.calls.length);
    const all = JSON.stringify([ai.calls, ai.looks]);
    const stored = JSON.stringify([await history(db, "a"), await history(db, "b")]);
    assert.doesNotMatch(stored, /KÍN|RIÊNG|LẠ|closed|unshared|foreign/);
    return ["KÍN", "RIÊNG", "LẠ"].filter((word) => all.includes(word));
  };
  const letIn = (db) => run(db, "INSERT INTO project_members (project_id, user_id, permission) VALUES ('closed', 'user-2', 'view')");
  for (const auto of [false, true]) {
    assert.deepEqual(await asked(OWNER, undefined, auto), ["KÍN"], "the owner's own");
    assert.deepEqual(await asked(MEMBER, undefined, auto), []);
    assert.deepEqual(await asked(APP, undefined, auto), []);
    assert.deepEqual(await asked(KEY, undefined, auto), []);
    assert.deepEqual(await asked(MEMBER, letIn, auto), ["KÍN"]);
    assert.deepEqual(await asked(APP, letIn, auto), ["KÍN"]);
    assert.deepEqual(await asked(KEY, letIn, auto), []);
  }
});

// ---------- the history ----------

test("the history says what AI read, and has nothing for other texts", options, async () => {
  const db = core({ pay: { en: "Pay with the Wallet", about: "On the card", pictures: ["shot"] }, back: { en: "Back", vi: "Quay lại" } });
  await ok(db, "PATCH", "/languages/vi", { note: "Short." });
  run(db, "INSERT INTO glossary_terms (id, project_id, term, note, keep) VALUES ('t1', 'project-1', 'Wallet', '', 1), ('t2', 'project-1', 'Ticket', '', 1)");
  await translate(db, eyes());
  await ok(db, "PUT", "/translations", { key: "pay", language: "vi", text: "Trả bằng Wallet" });
  const [mine, ai] = await history(db, "pay");
  assert.equal(mine.context, null);
  assert.deepEqual(ai.context, { ...NOTHING, pictures: 1, near: ["back"], note: true, description: true, terms: 1 });
});
