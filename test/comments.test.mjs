// Comments on strings (worker/comments.ts, worker/mentions.ts, worker/routes/comments.ts): threads and
// answers, whom a comment names, what each right may do, the counts in the lists of strings, and that a
// comment goes where its string goes. The first tests run against the test server, the others, which look at
// what is stored and at two requests at once, in process (test/sqlite-d1.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { call, join, joinAs, names, newProject, signUp } from "./strings-api.mjs";
import { NO_SQLITE, database, inProject } from "./sqlite-d1.mjs";

const owner = await signUp("comments-owner");
const problem = ({ status, body }) => [status, body.error?.code];

// The project of most tests: strings "title" and "shop/pay", and people with different rights.
const p = await newProject(owner, "comments", ["vi", "ja"]);
await p.write({ "default/title": { en: "Welcome", vi: "Chào mừng" }, "shop/pay": { en: "Pay" } });
const ana = await join(owner, p, "Ana", "translate", ["vi"]);
const ben = await join(owner, p, "Ben Đỗ", "view");
const mai = await join(owner, p, "Mai", "manage");
const stranger = await signUp("comments-stranger");

const comment = async (body, as = owner) => (await p.ok("POST", "/comments", body, as.token)).thread;
const texts = (thread) => thread.comments.map((c) => c.text);

test("a thread: begun, answered, changed, closed, opened again by an answer, and deleted", async () => {
  const begun = await p.ok("POST", "/comments", { key: "title", language: "VI", text: "  Too long for\r\nthe button?  " }, ben.token);
  const { id, thread } = begun;
  assert.deepEqual(begun.not_found, []);
  assert.deepEqual(thread, {
    id,
    namespace: "default",
    key: "title",
    language: "vi",
    resolved_at: null,
    resolved_by: null,
    comments: [
      { id, by: { type: "user", name: "Ben Đỗ" }, yours: true, text: "Too long for\nthe button?", mentions: [], created_at: thread.comments[0].created_at, edited_at: null },
    ],
  });
  assert.ok(Math.abs(Date.now() - Date.parse(thread.comments[0].created_at)) < 60_000);

  // an answer to an answer goes into the same thread
  const first = await p.ok("POST", "/comments", { thread: id, text: "It fits" }, ana.token);
  const second = await p.ok("POST", "/comments", { thread: first.id, text: "Thanks" }, ben.token);
  assert.deepEqual(texts(second.thread), ["Too long for\nthe button?", "It fits", "Thanks"]);
  assert.deepEqual(second.thread.comments.map((c) => [c.by.name, c.yours]), [["Ben Đỗ", true], ["Ana", false], ["Ben Đỗ", true]]);

  const changed = await p.ok("PATCH", `/comments/${first.id}`, { text: "It fits now" }, ana.token);
  assert.equal(changed.id, first.id);
  assert.equal(changed.thread.comments[1].text, "It fits now");
  assert.notEqual(changed.thread.comments[1].edited_at, null);
  // the same text again is no change
  assert.deepEqual((await p.ok("PATCH", `/comments/${first.id}`, { text: "It fits now " }, ana.token)).thread, changed.thread);

  const closed = (await p.ok("PATCH", `/comments/${id}`, { resolved: true }, ana.token)).thread;
  assert.deepEqual(closed.resolved_by, { type: "user", name: "Ana" });
  assert.notEqual(closed.resolved_at, null);
  // closing it twice leaves who did it first
  assert.deepEqual((await p.ok("PATCH", `/comments/${id}`, { resolved: true }, mai.token)).thread.resolved_by, { type: "user", name: "Ana" });
  const states = async () => ({
    all: (await p.ok("GET", "/comments?key=title")).data.length,
    open: (await p.ok("GET", "/comments?key=title&state=open")).data.length,
    resolved: (await p.ok("GET", "/comments?key=title&state=resolved")).data.length,
  });
  assert.deepEqual(await states(), { all: 1, open: 0, resolved: 1 });
  const again = await p.ok("POST", "/comments", { thread: id, text: "One more thing" }, ben.token);
  assert.deepEqual([again.thread.resolved_at, again.thread.resolved_by], [null, null]);
  assert.deepEqual(await states(), { all: 1, open: 1, resolved: 0 });

  // the first comment goes while there are answers: its place stays, without its text
  const gone = await p.ok("DELETE", `/comments/${id}`, undefined, ben.token);
  assert.deepEqual(texts(gone.thread), ["", "It fits now", "Thanks", "One more thing"]);
  assert.equal(gone.thread.comments[0].by.name, "Ben Đỗ");
  for (const res of [
    await p.api("DELETE", `/comments/${id}`, undefined, ben.token),
    await p.api("PATCH", `/comments/${id}`, { text: "Back" }, ben.token),
  ]) {
    assert.deepEqual(problem(res), [404, "not_found"]);
  }
  // and the thread with the last answer
  for (const answer of gone.thread.comments.slice(1)) {
    const left = await p.ok("DELETE", `/comments/${answer.id}`, undefined, mai.token);
    assert.equal(left.ok, true);
    if (answer === gone.thread.comments.at(-1)) assert.equal(left.thread, null);
  }
  assert.deepEqual(await states(), { all: 0, open: 0, resolved: 0 });
});

test("the list: by string, namespace, language and state, a page at a time", async () => {
  const q = await newProject(owner, "comments-list", ["vi", "ja"]);
  await q.write({ "default/title": { en: "Welcome" }, "shop/title": { en: "Shop" } });
  const add = async (body) => (await q.ok("POST", "/comments", body)).id;
  const made = [
    await add({ key: "title", text: "whole" }),
    await add({ key: "title", language: "vi", text: "vi" }),
    await add({ key: "title", namespace: "shop", language: "ja", text: "shop ja" }),
    await add({ key: "title", language: "ja", text: "ja" }),
  ];
  await q.ok("POST", "/comments", { thread: made[0], text: "an answer" });
  await q.ok("PATCH", `/comments/${made[3]}`, { resolved: true });
  const list = async (query) => (await q.ok("GET", `/comments${query}`)).data.map((t) => t.comments[0].text);
  assert.deepEqual(await list(""), ["ja", "shop ja", "vi", "whole"]);
  assert.deepEqual(await list("?key=title"), ["ja", "vi", "whole"]);
  assert.deepEqual(await list("?key=title&namespace=shop"), ["shop ja"]);
  assert.deepEqual(await list("?namespace=shop"), ["shop ja"]);
  assert.deepEqual(await list("?language=JA"), ["ja", "shop ja"]);
  // an empty language asks for what was said of the string as a whole
  assert.deepEqual(await list("?language="), ["whole"]);
  assert.deepEqual(await list("?state=open"), ["shop ja", "vi", "whole"]);
  assert.deepEqual(await list("?state=resolved&key=title"), ["ja"]);

  const pages = [];
  let cursor = null;
  do {
    const page = await q.ok("GET", `/comments?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    pages.push(page.data.map((t) => t.comments.length));
    cursor = page.next_cursor;
  } while (cursor);
  assert.deepEqual(pages, [[1, 1, 1], [2]]);

  for (const [query, status, code] of [
    ["?key=none", 404, "not_found"],
    ["?language=fr", 404, "not_found"],
    ["?state=closed", 400, "validation"],
    ["?cursor=x", 400, "validation"],
  ]) {
    assert.deepEqual(problem(await q.api("GET", `/comments${query}`)), [status, code], query);
  }
});

test("a thread is found by any comment in it, wherever its string is by now", async () => {
  const q = await newProject(owner, "comments-moved");
  await q.write({ "default/home": { en: "Home" } });
  const { id } = await q.ok("POST", "/comments", { key: "home", language: "vi", text: "first" });
  const answer = await q.ok("POST", "/comments", { thread: id, text: "second" });
  await q.ok("POST", "/comments", { key: "home", text: "another" });
  const find = async (query) => (await q.ok("GET", `/comments?thread=${query}`)).data.map((t) => [t.id, t.namespace, t.key, t.comments.length]);
  assert.deepEqual([await find(id), await find(answer.id)], [[[id, "default", "home", 2]], [[id, "default", "home", 2]]]);
  await q.ok("PATCH", "/keys/home", { key: "start" });
  assert.deepEqual(await find(id), [[id, "default", "start", 2]]);
  await q.ok("PATCH", "/keys/start", { namespace: "web" });
  assert.deepEqual(await find(id), [[id, "web", "start", 2]]);
  // with the other filters it is one more, and what is not there is no error
  assert.deepEqual([await find(`${id}&state=resolved`), await find(`${id}&language=`), await find("none")], [[], [], []]);
  assert.deepEqual((await p.ok("GET", `/comments?thread=${id}`)).data, [], "a thread of another project");
  await q.ok("DELETE", "/keys/start?namespace=web");
  assert.deepEqual(await find(id), [], "its string is in the trash");
});

test("a request that says too little, too much or something unknown is refused and writes nothing", async () => {
  const { id } = await comment({ key: "title", text: "First" });
  const answer = await p.ok("POST", "/comments", { thread: id, text: "Second" });
  for (const [body, status, field] of [
    [{ key: "title" }, 400],
    [{ text: "x" }, 400],
    [{ key: "title", text: " \n\t " }, 400, "text"],
    [{ key: "title", text: "\u0000\u0007" }, 400, "text"],
    [{ key: "title", text: "x".repeat(5001) }, 400, "text"],
    [{ key: "title", text: 5 }, 400],
    [{ key: "title", text: "x", mentions: "Ana" }, 400, "mentions"],
    [{ key: "title", text: "x", mentions: [5] }, 400, "mentions"],
    [{ key: "title", thread: id, text: "x" }, 400, "thread"],
    [{ language: "vi", thread: id, text: "x" }, 400, "thread"],
    [{ key: "none", text: "x" }, 404],
    [{ key: "title", namespace: "shop", text: "x" }, 404],
    [{ key: "title", language: "fr", text: "x" }, 404],
    [{ thread: "none", text: "x" }, 404],
  ]) {
    const res = await p.api("POST", "/comments", body);
    assert.equal(res.status, status, JSON.stringify([body, res.body]).slice(0, 300));
    if (field) assert.equal(res.body.error.details.field, field);
  }
  for (const body of [{}, { text: "x", resolved: true }, { resolved: "yes" }, { text: "" }]) {
    assert.equal((await p.api("PATCH", `/comments/${id}`, body)).status, 400, JSON.stringify(body));
  }
  const closing = await p.api("PATCH", `/comments/${answer.id}`, { resolved: true });
  assert.deepEqual([...problem(closing), closing.body.error.details.thread], [400, "validation", id]);
  // 5,000 characters are fine, and they are the ones that JavaScript counts
  assert.equal((await comment({ key: "title", language: "ja", text: `${"x".repeat(4998)}😀` })).comments[0].text.length, 5000);
  assert.deepEqual(texts((await p.ok("GET", "/comments?key=title&language=")).data[0]), ["First", "Second"]);

  // a comment of one project is none of another's
  const other = await newProject(owner, "comments-other");
  for (const [method, body] of [["PATCH", { text: "x" }], ["PATCH", { resolved: true }], ["DELETE", undefined]]) {
    assert.deepEqual(problem(await other.api(method, `/comments/${id}`, body)), [404, "not_found"]);
  }
  assert.equal((await other.api("POST", "/comments", { thread: id, text: "x" })).status, 404);
  await p.ok("DELETE", `/comments/${answer.id}`);
  await p.ok("DELETE", `/comments/${id}`);
});

test("rights: everybody writes and changes their own; closing takes the language, deleting others' the project", async () => {
  const threads = {
    vi: await comment({ key: "title", language: "vi", text: "about vi" }),
    ja: await comment({ key: "title", language: "ja", text: "about ja" }),
    en: await comment({ key: "title", language: "en", text: "about en" }),
    whole: await comment({ key: "title", text: "about all" }),
  };
  const may = async (user, resolved) =>
    Object.fromEntries(await Promise.all(Object.entries(threads).map(async ([about, { id }]) => [about, (await p.api("PATCH", `/comments/${id}`, { resolved }, user.token)).status])));
  // ana translates vi, ben looks, mai manages
  for (const resolved of [true, false]) {
    assert.deepEqual(await may(ben, resolved), { vi: 403, ja: 403, en: 403, whole: 403 });
    assert.deepEqual(await may(ana, resolved), { vi: 200, ja: 403, en: 403, whole: 403 });
    assert.deepEqual(await may(mai, resolved), { vi: 200, ja: 200, en: 200, whole: 200 });
  }
  const editor = await join(owner, p, "Edith", "edit", ["ja"]);
  // the base language is one of its own, which they are not held to; a string as a whole is in none
  assert.deepEqual(await may(editor, true), { vi: 403, ja: 200, en: 403, whole: 200 });
  // whoever began a thread closes it, whatever they may do
  const { id } = await comment({ key: "title", language: "ja", text: "mine" }, ben);
  assert.notEqual((await p.ok("PATCH", `/comments/${id}`, { resolved: true }, ben.token)).thread.resolved_at, null);

  // nobody changes what somebody else wrote, and only who manages the project deletes it
  for (const user of [ana, editor, mai, owner]) {
    assert.deepEqual(problem(await p.api("PATCH", `/comments/${id}`, { text: "yours" }, user.token)), [403, "forbidden"]);
  }
  for (const user of [ana, editor]) {
    const refused = await p.api("DELETE", `/comments/${id}`, undefined, user.token);
    assert.deepEqual([...problem(refused), refused.body.error.details], [403, "forbidden", { permission: "manage" }]);
  }
  assert.deepEqual(await p.ok("DELETE", `/comments/${id}`, undefined, mai.token), { ok: true, thread: null });

  // the project does not exist for whoever is not in it, nor for who has no credential
  for (const [method, path, body] of [
    ["GET", "/comments", undefined],
    ["POST", "/comments", { key: "title", text: "x" }],
    ["PATCH", `/comments/${threads.vi.id}`, { text: "x" }],
    ["PATCH", `/comments/${threads.vi.id}`, { resolved: true }],
    ["DELETE", `/comments/${threads.vi.id}`, undefined],
  ]) {
    assert.deepEqual(problem(await p.api(method, path, body, stranger.token)), [404, "not_found"], `${method} ${path}`);
    assert.deepEqual(problem(await p.api(method, path, body, null)), [401, "unauthorized"], `${method} ${path}`);
  }
  for (const thread of Object.values(threads)) await p.ok("DELETE", `/comments/${thread.id}`);
});

test("mentions: who is named, under the name they have now, and what is not found", async () => {
  const said = async (text, as = owner, more = {}) => {
    const { thread, not_found } = await p.ok("POST", "/comments", { key: "title", text, ...more }, as.token);
    const [first] = thread.comments;
    await p.ok("DELETE", `/comments/${thread.id}`);
    return { ...first, not_found, at: first.mentions.map((m) => first.text.slice(m.start, m.end)) };
  };
  const found = await said("@ana, ask @Ben Đỗ and @mai. Not @Nobody or a@b, nor @Anabel");
  assert.equal(found.text, "@Ana, ask @Ben Đỗ and @Mai. Not @Nobody or a@b, nor @Anabel");
  assert.deepEqual(found.at, ["@Ana", "@Ben Đỗ", "@Mai"]);
  assert.deepEqual(found.mentions.map((m) => [m.name, m.user_id]), [["Ana", ana.id], ["Ben Đỗ", ben.id], ["Mai", mai.id]]);
  assert.deepEqual(found.not_found, ["@Nobody", "@Anabel"]);
  // letters with their accents apart are the same name
  assert.deepEqual((await said("@Ben Đỗ".normalize("NFD"))).at, ["@Ben Đỗ"]);

  // the owner sees everybody's address, and names people by it; it is not kept and not shown
  const byAddress = await said(`Ask @${ana.email.toUpperCase()}.`);
  assert.deepEqual([byAddress.text, byAddress.at], ["Ask @Ana.", ["@Ana"]]);
  // a member sees none but their own: a colleague's address, a stranger's and one that nobody has are all the same
  for (const email of [ana.email, owner.email, stranger.email, "nobody@example.com"]) {
    const { text, mentions, not_found } = await said(`Ask @${email}`, mai);
    assert.deepEqual({ text, mentions, not_found }, { text: `Ask @${email}`, mentions: [], not_found: [`@${email}`] });
  }
  assert.deepEqual((await said(`@${mai.email}`, mai)).at, ["@Mai"]);
  // and nobody names somebody outside the project, not even its owner
  assert.deepEqual((await said(`@comments-stranger @${stranger.email}`)).mentions, []);

  // of two people with one name, the request says which; without it nobody is named
  const twins = [await join(owner, p, "Sam", "view"), await join(owner, p, "Sam", "view")];
  assert.deepEqual((await said("@Sam")).not_found, ["@Sam"]);
  const both = await said("@Sam and @Sam, @sam", owner, { mentions: [twins[1].id, twins[0].id] });
  assert.deepEqual(both.mentions.map((m) => m.user_id), [twins[1].id, twins[0].id, twins[0].id]);
  // an id alone names nobody: neither a stranger, nor somebody whose name is not in the text
  assert.deepEqual((await said("@Sam", owner, { mentions: [stranger.id, ana.id] })).mentions, []);

  // a change of the text keeps the one who was meant
  const { id } = await p.ok("POST", "/comments", { key: "title", text: "@Sam, look", mentions: [twins[1].id] });
  const kept = await p.ok("PATCH", `/comments/${id}`, { text: "@Sam, look please" });
  assert.deepEqual(kept.thread.comments[0].mentions.map((m) => m.user_id), [twins[1].id]);
  await p.ok("DELETE", `/comments/${id}`);

  const crowd = Array.from({ length: 21 }, () => "@Ana").join(" ");
  assert.deepEqual(problem(await p.api("POST", "/comments", { key: "title", text: crowd })), [400, "validation"]);
  assert.equal((await said(crowd.slice(0, -5))).mentions.length, 20);
});

test("a key learns no names, and one that may be public no comments", async () => {
  const [writer, reader] = [await p.key("read,write"), await p.key("read")];
  const { id } = await p.ok("POST", "/comments", { key: "title", language: "vi", text: `@Ana, see @${ben.email}` });
  await p.ok("PATCH", `/comments/${id}`, { resolved: true }, ana.token);
  const people = [owner, ana, ben, mai].flatMap((u) => [u.email, u.id]).concat("Ana", "Ben", "Mai");
  const [seen] = (await p.ok("GET", "/comments?key=title&language=vi", undefined, writer)).data;
  assert.deepEqual(seen.comments[0], {
    ...seen.comments[0],
    by: { type: "user", name: null },
    yours: false,
    text: "@someone, see @someone",
    mentions: [{ name: null, start: 0, end: 8 }, { name: null, start: 14, end: 22 }],
  });
  assert.deepEqual(seen.resolved_by, { type: "user", name: null });

  // it writes, and names nobody: not found is the answer for a name that is there and one that is not
  const written = await p.ok("POST", "/comments", { thread: id, text: "@Ana @Nobody, done", mentions: [ana.id] }, writer);
  assert.deepEqual(written.not_found, ["@Ana", "@Nobody"]);
  const mine = written.thread.comments[1];
  assert.deepEqual([mine.by, mine.yours, mine.text, mine.mentions], [{ type: "api_key", name: null }, true, "@Ana @Nobody, done", []]);
  for (const answer of [seen, { ...written, not_found: null, thread: written.thread.comments[0] }]) {
    for (const secret of people) assert.ok(!JSON.stringify(answer).includes(secret), secret);
  }
  // it changes its own and closes what the person who made it may close
  await p.ok("PATCH", `/comments/${written.id}`, { text: "Done" }, writer);
  assert.deepEqual(problem(await p.api("PATCH", `/comments/${id}`, { text: "x" }, writer)), [403, "forbidden"]);
  assert.equal((await p.ok("PATCH", `/comments/${id}`, { resolved: true }, writer)).thread.resolved_by.type, "api_key");

  for (const [method, path, body] of [
    ["GET", "/comments", undefined],
    ["POST", "/comments", { key: "title", text: "x" }],
    ["PATCH", `/comments/${id}`, { resolved: false }],
    ["DELETE", `/comments/${id}`, undefined],
    ...["/keys?", "/translations?language=vi&", "/translations/matrix?languages=vi&", "/qa?language=vi&", "/export?language=vi&format=flat-json&"].map((path) => ["GET", `${path}comments=open`, undefined]),
  ]) {
    assert.equal((await p.api(method, path, body, reader)).status, 403, `${method} ${path}`);
  }
  for (const path of ["/keys", "/translations?language=vi", "/translations/matrix?languages=vi"]) {
    assert.ok(!(await p.ok("GET", path, undefined, reader)).data.some((row) => "comments" in row), path);
    assert.ok((await p.ok("GET", path, undefined, writer)).data.every((row) => "comments" in row), path);
  }
  await p.ok("DELETE", `/comments/${id}`);
  await p.ok("DELETE", `/comments/${written.id}`);
});

test("whoever is out of the project has no name in it any more, and what they wrote stays", async () => {
  const q = await newProject(owner, "comments-left");
  await q.write({ "default/title": { en: "Welcome" } });
  const [lea, tom] = [await join(owner, q, "Lea", "manage"), await join(owner, q, "Tom", "view")];
  await q.ok("POST", "/comments", { key: "title", text: "@Tom, is this right?" }, lea.token);
  const { id } = await q.ok("POST", "/comments", { key: "title", text: "I think so" }, tom.token);
  await q.ok("PATCH", `/comments/${id}`, { resolved: true }, tom.token);
  const seen = async (as) => {
    const [second, first] = (await q.ok("GET", "/comments", undefined, as.token)).data;
    return [first.comments[0].by.name, first.comments[0].text, first.comments[0].mentions[0].name, second.comments[0].by.name, second.resolved_by.name];
  };
  assert.deepEqual(await seen(owner), ["Lea", "@Tom, is this right?", "Tom", "Tom", "Tom"]);
  await q.ok("DELETE", `/members/${tom.id}`, undefined, owner.token);
  const left = ["Lea", "@Former member, is this right?", "Former member", "Former member", "Former member"];
  assert.deepEqual(await seen(lea), left);
  assert.deepEqual((await q.ok("GET", "/comments", undefined, lea.token)).data[1].comments[0].mentions[0].user_id, null);
  // back in the project they are themselves again
  await joinAs(owner, q, tom, "view");
  assert.deepEqual((await seen(owner))[1], "@Tom, is this right?");
  // an account that is deleted leaves the comments, as those of nobody
  assert.equal((await call(tom.token, "DELETE", "/v1/me", { password: "password123" })).status, 200);
  assert.deepEqual(await seen(lea), left);
  const raw = JSON.stringify((await q.ok("GET", "/comments", undefined, lea.token)).data);
  assert.ok(!raw.includes("Tom") && !raw.includes(tom.email) && !raw.includes(tom.id));
});

test("the lists of strings count the open threads, and find the strings that have some", async () => {
  const q = await newProject(owner, "comments-count", ["vi", "ja"]);
  await q.write(Object.fromEntries(["a", "b", "c", "d"].map((key) => [`default/${key}`, { en: `Text ${key}`, vi: `Chữ ${key}` }])));
  const add = async (key, language, text = "x") => (await q.ok("POST", "/comments", { key, language, text })).id;
  const [whole] = [await add("a"), await add("a", "vi"), await add("a", "vi"), await add("b", "vi"), await add("c", "ja")];
  await q.ok("POST", "/comments", { thread: whole, text: "answers do not count" });
  const closed = await add("d", "vi");
  await q.ok("PATCH", `/comments/${closed}`, { resolved: true });

  const list = async (path) => Object.fromEntries((await q.ok("GET", path)).data.map((k) => [k.key, k.comments]));
  assert.deepEqual(await list("/keys"), { a: 3, b: 1, c: 1, d: 0 });
  // of one language, with what was said of the string as a whole
  assert.deepEqual(await list("/translations?language=vi"), { a: 3, b: 1, c: 0, d: 0 });
  assert.deepEqual(await list("/translations?language=ja"), { a: 1, b: 0, c: 1, d: 0 });
  assert.deepEqual(await list("/translations/matrix?languages=vi,ja"), {
    a: { "": 1, vi: 2, ja: 0 },
    b: { "": 0, vi: 1, ja: 0 },
    c: { "": 0, vi: 0, ja: 1 },
    d: { "": 0, vi: 0, ja: 0 },
  });

  const filtered = async (path) => names((await q.ok("GET", path)).data);
  assert.deepEqual(await filtered("/keys?comments=open"), ["a", "b", "c"]);
  assert.deepEqual(await filtered("/translations?language=vi&comments=open"), ["a", "b"]);
  assert.deepEqual(await filtered("/translations?language=ja&comments=open"), ["a", "c"]);
  assert.deepEqual(await filtered("/translations?language=ja&comments=open&missing=1&q=c"), ["c"]);
  assert.deepEqual(await filtered("/translations/matrix?languages=ja&comments=open"), ["a", "c"]);
  assert.deepEqual(await filtered("/translations/matrix?languages=vi,ja&comments=open&limit=2"), ["a", "b"]);
  // the checks and a file have one language, and take the strings that somebody asked about in it or as a whole
  assert.deepEqual(await filtered("/qa?language=ja"), ["a", "b", "c", "d"], "each lacks its text");
  assert.deepEqual(await filtered("/qa?language=ja&comments=open"), ["a", "c"]);
  assert.deepEqual(await filtered("/qa?language=en&comments=open"), []);
  assert.deepEqual([(await q.ok("POST", "/qa/read", { language: "vi", dry_run: true })).texts, (await q.ok("POST", "/qa/read", { language: "vi", comments: "open", dry_run: true })).texts], [4, 2]);
  assert.deepEqual(Object.keys(await q.ok("GET", "/export?language=vi&format=flat-json&comments=open")), ["a", "b"]);
  const file = await q.ok("POST", "/export", { language: "vi", format: "flat-json", comments: "open", namespace: "default" });
  assert.deepEqual(Object.keys(JSON.parse(file.data)), ["a", "b"]);
  // a catalog holds every language, and what was asked about any of them counts
  const catalog = async (query) => Object.keys((await q.ok("GET", `/export?format=xcstrings&comments=open${query}`)).strings);
  assert.deepEqual([await catalog(""), await catalog("&language=vi")], [["a", "b", "c"], ["a", "b"]]);
  assert.deepEqual(problem(await q.api("GET", "/export?language=fr&format=flat-json&comments=open")), [404, "not_found"]);
  for (const path of ["/qa?language=vi&comments=all", "/keys?comments=all", "/translations?language=vi&comments=1", "/translations/matrix?languages=vi&comments=closed", "/export?language=vi&format=flat-json&comments=x"]) {
    assert.deepEqual(problem(await q.api("GET", path)), [400, "validation"], path);
  }

  // an action on what a list shows means the same strings
  const bulk = (body) => q.api("POST", "/bulk", { action: "clear", languages: ["ja"], dry_run: true, ...body });
  const matched = async (body) => (await bulk(body)).body.matched;
  assert.equal(await matched({ filter: { comments: "open" } }), 2);
  assert.equal(await matched({ filter: { comments: "open", languages: ["vi", "ja"] } }), 3);
  assert.equal(await matched({ filter: { comments: "open" }, action: "tag", tags: ["x"], languages: undefined }), 3);
  assert.equal(await matched({ filter: { comments: "open", languages: ["vi"] }, action: "tag", tags: ["x"], languages: undefined }), 2);
  // languages say where comments are looked for, and alone they would mean every string
  const alone = await bulk({ filter: { languages: ["vi"] } });
  assert.deepEqual([...problem(alone), alone.body.error.details.field], [400, "validation", "filter.languages"]);
  assert.equal((await bulk({ filter: { comments: "" } })).status, 400);
  assert.equal((await bulk({ filter: { comments: "closed" } })).status, 400);

  // the last thread that is closed takes the string out of the list
  const [b] = (await q.ok("GET", "/comments?key=b")).data;
  await q.ok("PATCH", `/comments/${b.id}`, { resolved: true });
  assert.deepEqual(await filtered("/keys?comments=open"), ["a", "c"]);
});

test("a thread about the base text counts with those about the string as a whole where that language is not asked for", async () => {
  const q = await newProject(owner, "comments-base", ["vi", "ja"]);
  await q.write(Object.fromEntries(["home", "pay", "quiet"].map((key) => [`default/${key}`, { en: `Text ${key}` }])));
  for (const [key, language] of [["home"], ["home", "en"], ["pay", "en"], ["pay", "vi"]]) await q.ok("POST", "/comments", { key, language, text: "x" });
  const lan = await join(owner, q, "Lan", "translate", ["vi"]);
  const list = async (path) => Object.fromEntries((await q.ok("GET", path, undefined, lan.token)).data.map((k) => [k.key, k.comments]));
  assert.deepEqual(await list("/translations/matrix?languages=vi"), { home: { "": 2, vi: 0 }, pay: { "": 1, vi: 1 }, quiet: { "": 0, vi: 0 } });
  assert.deepEqual(await list("/translations/matrix?languages=vi,en"), { home: { "": 1, vi: 0, en: 1 }, pay: { "": 0, vi: 1, en: 1 }, quiet: { "": 0, vi: 0, en: 0 } });
  assert.deepEqual(await list("/translations?language=ja"), { home: 2, pay: 1, quiet: 0 });
  assert.deepEqual(await list("/translations?language=en"), { home: 2, pay: 1, quiet: 0 });
  assert.deepEqual(await list("/keys"), { home: 2, pay: 2, quiet: 0 });
  // what the lists count, the filter finds, wherever it is taken
  for (const path of ["/translations/matrix?languages=ja", "/translations?language=ja", "/qa?language=ja", "/keys?limit=9"]) {
    assert.deepEqual(names((await q.ok("GET", `${path}&comments=open`, undefined, lan.token)).data), ["home", "pay"], path);
  }
  const { matched } = await q.ok("POST", "/bulk", { action: "clear", languages: ["ja"], dry_run: true, filter: { comments: "open" } });
  assert.equal(matched, 2);
  // the threads themselves are still about the language they were begun in
  assert.deepEqual((await q.ok("GET", "/comments?language=")).data.map((t) => t.key), ["home"]);
});

test("the trash takes the comments out of sight, and restoring and undoing bring them back", async () => {
  const q = await newProject(owner, "comments-trash");
  await q.write({ "default/a": { en: "A" }, "default/b": { en: "B" } });
  const { id } = await q.ok("POST", "/comments", { key: "a", language: "vi", text: "first" });
  await q.ok("POST", "/comments", { thread: id, text: "second" });
  await q.ok("PATCH", `/comments/${id}`, { resolved: true });
  await q.ok("POST", "/comments", { key: "b", text: "stays" });
  const before = await q.ok("GET", "/comments");
  assert.equal(before.data.length, 2);

  const { operation } = await q.ok("DELETE", "/keys/a");
  const hidden = async () => {
    assert.deepEqual((await q.ok("GET", "/comments")).data.map((t) => t.key), ["b"]);
    assert.equal((await q.api("GET", "/comments?key=a")).status, 404);
    for (const [method, path, body] of [["PATCH", `/comments/${id}`, { resolved: false }], ["DELETE", `/comments/${id}`, undefined], ["POST", "/comments", { thread: id, text: "x" }]]) {
      assert.deepEqual(problem(await q.api(method, path, body)), [404, "not_found"], method);
    }
  };
  await hidden();
  // a new string under the name begins without comments
  await q.write({ "default/a": { en: "Another" } });
  assert.deepEqual((await q.ok("GET", "/comments?key=a")).data, []);
  await q.ok("DELETE", "/keys/a");
  await q.ok("POST", `/operations/${operation}/undo`, {});
  assert.deepEqual(await q.ok("GET", "/comments"), before);

  const again = await q.ok("POST", "/bulk", { action: "delete", keys: [{ key: "a" }] });
  await hidden();
  const [trashed] = (await q.ok("GET", "/trash?search=a")).data;
  assert.ok(again.operation);
  await q.ok("POST", "/trash/restore", { ids: [trashed.id] });
  assert.deepEqual(await q.ok("GET", "/comments"), before);
});

// ---------- in process: what is stored, and two requests at once ----------

const routes = async () => ({
  comments: (await import("../worker/routes/comments.ts")).commentRoutes,
  catalog: (await import("../worker/routes/catalog.ts")).catalogRoutes,
});
// without plans, where nobody's seat is suspended
const run = (routes, db, method, path, body, actor) => inProject(routes, db, null, method, path, body, { actor, vars: {} });
const count = (db, table) => db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const user = (id) => ({ type: "user", userId: id, tokenId: `token-${id}` });

// Strings a and b of project-1, whose owner is user-1, and user-2 as a member who may manage it.
function stocked() {
  const db = database();
  db.sqlite.exec(`
    INSERT INTO users (id, email, name, password_hash) VALUES ('user-2', 'two@example.com', 'Two', 'x');
    INSERT INTO team_members (owner_id, user_id, seat_order) VALUES ('user-1', 'user-2', 1);
    INSERT INTO project_members (project_id, user_id, permission) VALUES ('project-1', 'user-2', 'manage');
    INSERT INTO keys (id, project_id, namespace, key) VALUES ('key-a', 'project-1', 'default', 'a'), ('key-b', 'project-1', 'default', 'b');`);
  return db;
}

test("comments are gone for good with their string, language and project", { skip: NO_SQLITE }, async () => {
  const { comments, catalog } = await routes();
  const { deleteProjects, purgeTrash } = await import("../worker/deletion.ts");
  const db = stocked();
  const post = async (body) => {
    const res = await run(comments, db, "POST", "/comments", body);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.id;
  };
  const about = () => db.sqlite.prepare("SELECT text FROM comments ORDER BY text").all().map((r) => r.text);
  const told = () => db.sqlite.prepare("SELECT c.text FROM notifications n LEFT JOIN comments c ON c.id = n.comment_id ORDER BY c.text").all().map((r) => r.text);
  for (const [key, language] of [["a", "vi"], ["a", undefined], ["b", "vi"], ["b", "en"]]) await post({ key, language, text: `@Two ${key} ${language ?? "all"}` });
  const thread = db.sqlite.prepare("SELECT id FROM comments WHERE key_id = 'key-a' AND language_id = 'lang-vi'").get().id;
  await post({ thread, text: "@Two a vi answer" });
  const all = ["@ a all", "@ a vi", "@ a vi answer", "@ b en", "@ b vi"];
  assert.deepEqual([about(), told()], [all, all], "stored without the name");

  // in the trash they stay, and go when the string is deleted for good
  assert.equal((await run(catalog, db, "DELETE", "/keys/a")).status, 200);
  assert.deepEqual(about(), all);
  db.sqlite.exec("UPDATE trashed_keys SET deleted_at = '2020-01-01T00:00:00.000Z'");
  assert.equal(await purgeTrash(db), 1, "the number of strings, not of comments");
  assert.deepEqual([about(), told()], [["@ b en", "@ b vi"], ["@ b en", "@ b vi"]]);

  assert.equal((await run(catalog, db, "DELETE", "/languages/vi")).status, 200);
  assert.deepEqual([about(), told()], [["@ b en"], ["@ b en"]]);

  db.sqlite.exec(`INSERT INTO notification_mutes VALUES ('user-2', 'project-1');
    INSERT INTO waiting_texts VALUES ('project-1', '{}', '2030-01-01T00:00:00.000Z')`);
  // without the help of foreign keys, which D1 may have off
  db.sqlite.exec("PRAGMA foreign_keys = OFF");
  await db.batch(deleteProjects(db, { projectId: "project-1" }));
  for (const table of ["comments", "notifications", "notification_mutes", "waiting_texts"]) assert.equal(count(db, table), 0, table);
});

test("a language that is deleted takes the comments of strings in the trash too", { skip: NO_SQLITE }, async () => {
  const { comments, catalog } = await routes();
  const db = stocked();
  for (const language of ["vi", "en"]) assert.equal((await run(comments, db, "POST", "/comments", { key: "a", language, text: language })).status, 201);
  await run(catalog, db, "DELETE", "/keys/a");
  assert.equal((await run(catalog, db, "DELETE", "/languages/vi")).status, 200);
  assert.deepEqual(db.sqlite.prepare("SELECT text FROM comments").all().map((r) => r.text), ["en"]);
});

test("two requests at once: what goes away while a comment is written, and a thread that fills up", { skip: NO_SQLITE }, async () => {
  const { comments } = await routes();
  const db = stocked();
  const send = (method, path, body, actor) => run(comments, db, method, path, body, actor);
  const begin = async (body = { key: "a", language: "vi", text: "first" }) => (await send("POST", "/comments", body)).body.id;

  for (const [gone, body] of [
    ["DELETE FROM keys WHERE id = 'key-b'", { key: "b", text: "x" }],
    ["DELETE FROM languages WHERE id = 'lang-vi'", { key: "a", language: "vi", text: "x" }],
  ]) {
    const other = stocked();
    other.meanwhile((sqlite) => sqlite.exec(gone));
    const res = await run(comments, other, "POST", "/comments", body);
    assert.deepEqual(problem(res), [404, "not_found"], gone);
    assert.deepEqual([count(other, "comments"), count(other, "notifications")], [0, 0]);
  }

  // a thread whose only comment is deleted while somebody answers is gone, with the answer refused
  const lost = await begin();
  db.meanwhile((sqlite) => sqlite.exec(`DELETE FROM notifications; DELETE FROM comments WHERE id = '${lost}'`));
  assert.deepEqual(problem(await send("POST", "/comments", { thread: lost, text: "x" }, user("user-2"))), [404, "not_found"]);
  assert.equal(count(db, "comments"), 0);

  // a comment that is deleted while it is changed stays deleted, also with answers below it
  const first = await begin();
  await send("POST", "/comments", { thread: first, text: "answer" }, user("user-2"));
  db.meanwhile((sqlite) => sqlite.exec(`UPDATE comments SET text = '', mentions = '[]' WHERE id = '${first}'`));
  assert.deepEqual(problem(await send("PATCH", `/comments/${first}`, { text: "@Two back" })), [404, "not_found"]);
  assert.equal(db.sqlite.prepare("SELECT text FROM comments WHERE id = ?").get(first).text, "");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'mention'").get().n, 0);

  // the first comment and the last answer deleted at once leave nothing behind
  const pair = await begin({ key: "b", text: "first" });
  const answer = (await send("POST", "/comments", { thread: pair, text: "answer" }, user("user-2"))).body.id;
  db.meanwhile((sqlite) => sqlite.exec(`UPDATE comments SET text = '', mentions = '[]' WHERE id = '${pair}'`));
  assert.equal((await send("DELETE", `/comments/${answer}`, undefined, user("user-2"))).body.thread, null);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM comments WHERE key_id = 'key-b'").get().n, 0);

  // the hundredth answer is the last, also when it was the hundredth for two
  const full = await begin();
  const insert = db.sqlite.prepare("INSERT INTO comments (id, project_id, key_id, language_id, thread_id, text, actor_type, created_at) VALUES (?, 'project-1', 'key-a', 'lang-vi', ?, 'x', 'api_key', '2026-01-01T00:00:00.000Z')");
  for (let i = 0; i < 99; i++) insert.run(`more-${i}`, full);
  db.meanwhile(() => insert.run("more-99", full));
  const refused = await send("POST", "/comments", { thread: full, text: "too much" });
  assert.deepEqual(problem(refused), [409, "conflict"]);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM comments WHERE thread_id = ?").get(full).n, 100);
});

test("people appear under the name they have now, on one line", { skip: NO_SQLITE }, async () => {
  const { comments } = await routes();
  const db = stocked();
  const { id } = (await run(comments, db, "POST", "/comments", { key: "a", text: "@Two and @Core, look" })).body;
  db.sqlite.exec("UPDATE users SET name = 'Zoë\n\u202e<b>' WHERE id = 'user-2'");
  const [{ text, mentions }] = (await run(comments, db, "GET", "/comments", undefined, user("user-2"))).body.data[0].comments;
  assert.ok(!/[\n\u202e]/.test(text), JSON.stringify(text));
  assert.match(text, /^@Zoë ?<b> and @Core, look$/);
  assert.deepEqual(mentions.map((m) => text.slice(m.start, m.end)), mentions.map((m) => `@${m.name}`));
  // what the text says is stored without the names, with where they go
  const stored = db.sqlite.prepare("SELECT text, mentions FROM comments WHERE id = ?").get(id);
  assert.deepEqual([stored.text, JSON.parse(stored.mentions)], ["@ and @, look", [["user-2", 1], ["user-1", 7]]]);
});

test("the person who was picked is named, also where somebody else's name goes on with the next word", { skip: NO_SQLITE }, async () => {
  const { comments } = await routes();
  const db = stocked();
  db.sqlite.exec(`
    UPDATE users SET name = 'Ann' WHERE id = 'user-2';
    INSERT INTO users (id, email, name, password_hash) VALUES ('user-3', 'three@example.com', 'Ann Lee', 'x');
    INSERT INTO team_members (owner_id, user_id, seat_order) VALUES ('user-1', 'user-3', 2);
    INSERT INTO project_members (project_id, user_id, permission) VALUES ('project-1', 'user-3', 'view');`);
  const [ann, annLee] = ["user-2", "user-3"];
  const named = async (text, mentions) => {
    const res = await run(comments, db, "POST", "/comments", { key: "a", text, mentions });
    const [said] = res.body.thread.comments;
    assert.equal(said.text, text);
    return said.mentions.map((m) => [m.user_id, said.text.slice(m.start, m.end)]);
  };
  assert.deepEqual(await named("@Ann Lee said so", [ann]), [[ann, "@Ann"]]);
  assert.deepEqual(await named("@Ann Lee said so"), [[annLee, "@Ann Lee"]]);
  assert.deepEqual(await named("@Ann Lee said so", [annLee]), [[annLee, "@Ann Lee"]]);
  // whoever was picked is where their name stands alone, and the longer one is somebody typed by hand
  assert.deepEqual(await named("@Ann Lee and @Ann", [ann]), [[annLee, "@Ann Lee"], [ann, "@Ann"]]);
  assert.deepEqual(await named("@Ann, ask @Ann Lee", [ann, annLee]), [[ann, "@Ann"], [annLee, "@Ann Lee"]]);
  assert.deepEqual(await named("a@Ann Lee or @Ann Lee", [ann]), [[ann, "@Ann"]]);
  // a change without mentions says it all by the text
  const { id } = (await run(comments, db, "POST", "/comments", { key: "a", text: "@Ann, look" })).body;
  const changed = await run(comments, db, "PATCH", `/comments/${id}`, { text: "@Ann Lee, look" });
  assert.deepEqual(changed.body.thread.comments[0].mentions.map((m) => m.user_id), [annLee]);
});

test("a comment that is changed still names whoever left the project", { skip: NO_SQLITE }, async () => {
  const { comments } = await routes();
  const db = stocked();
  db.sqlite.exec(`
    INSERT INTO users (id, email, name, password_hash) VALUES ('user-3', 'three@example.com', 'Tom', 'x');
    INSERT INTO team_members (owner_id, user_id, seat_order) VALUES ('user-1', 'user-3', 2);
    INSERT INTO project_members (project_id, user_id, permission) VALUES ('project-1', 'user-3', 'view');`);
  const { id } = (await run(comments, db, "POST", "/comments", { key: "a", text: "@Two and @Tom, what is it" })).body;
  db.sqlite.exec("DELETE FROM project_members");
  // what is stored, with the names in it as they would be if everybody was back
  const change = async (text, body = {}) => {
    const res = await run(comments, db, "PATCH", `/comments/${id}`, { text, ...body });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.thread.comments[0].text, text);
    const row = db.sqlite.prepare("SELECT text, mentions FROM comments WHERE id = ?").get(id);
    const at = JSON.parse(row.mentions);
    const names = { "user-1": "Core", "user-2": "Two", "user-3": "Tom" };
    return [at.reduceRight((all, [who, i]) => all.slice(0, i) + names[who] + all.slice(i), row.text), res.body.not_found];
  };
  assert.deepEqual(await change("@Former member and @Former member, what is it?"), ["@Two and @Tom, what is it?", []]);
  // the dashboard names those that it knows, and these are not among them
  assert.deepEqual(await change("Hello @Former member and @Former member, what is it?", { mentions: [] }), ["Hello @Two and @Tom, what is it?", []]);
  // on both sides of them, and between them
  assert.deepEqual(await change("Hi @Former member or @Former member, what is this?"), ["Hi @Two or @Tom, what is this?", []]);
  // a new name beside them, and one that goes takes nobody else along
  assert.deepEqual(await change("Hi @Core, @Former member or @Former member, what is this?"), ["Hi @Core, @Two or @Tom, what is this?", []]);
  assert.deepEqual(await change("Hi @Core, or @Former member, what is this?"), ["Hi @Core, or @Tom, what is this?", []]);
  // the words alone are nobody's
  assert.deepEqual(await change("Hi @Core, or @Former member, what is this? @Former member"), ["Hi @Core, or @Tom, what is this? @Former member", ["@Former"]]);
  assert.deepEqual(await change("Hi @Core, or @Former members, what is this?"), ["Hi @Core, or @Former members, what is this?", ["@Former"]]);
});

test("a page of long threads ends before it grows too big, and misses none", { skip: NO_SQLITE }, async () => {
  const { comments } = await routes();
  const db = stocked();
  const insert = db.sqlite.prepare("INSERT INTO comments (id, project_id, key_id, thread_id, text, actor_type, created_at) VALUES (?, 'project-1', 'key-a', ?, 'x', 'api_key', ?)");
  for (let t = 0; t < 12; t++) {
    // some of them written in the same moment
    insert.run(`t${t}`, null, `2026-01-01T00:00:${String(t >> 1).padStart(2, "0")}.000Z`);
    for (let i = 0; i < 100; i++) insert.run(`t${t}-${i}`, `t${t}`, "2026-01-02T00:00:00.000Z");
  }
  const seen = [];
  let cursor = null;
  do {
    const { body } = await run(comments, db, "GET", `/comments?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    assert.ok(body.data.reduce((n, t) => n + t.comments.length, 0) <= 500);
    seen.push(...body.data.map((t) => t.id));
    cursor = body.next_cursor;
  } while (cursor);
  assert.deepEqual(seen.sort(), Array.from({ length: 12 }, (_, t) => `t${t}`).sort());
});

test("webhooks tell of a new comment, without names, and of a thread that is closed", { skip: NO_SQLITE }, async (t) => {
  const { comments } = await routes();
  const db = stocked();
  db.sqlite.exec(`INSERT INTO webhooks (id, project_id, url, secret, events) VALUES ('hook', 'project-1', 'https://hooks.example.com/x', 'whsec', 'comment.created,comment.resolved')`);
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response("ok");
  });
  const send = (method, path, body) => run(comments, db, method, path, body);
  const { id } = (await send("POST", "/comments", { key: "a", language: "vi", text: "@Two, look" })).body;
  const answer = (await send("POST", "/comments", { thread: id, text: "Never mind" })).body.id;
  await send("PATCH", `/comments/${answer}`, { text: "Never mind it" });
  for (const resolved of [true, true, false]) await send("PATCH", `/comments/${id}`, { resolved });
  const place = { namespace: "default", key: "a", language: "vi" };
  assert.deepEqual(sent.map(({ event, data }) => [event, data]), [
    ["comment.created", { id, thread: id, ...place, text: "@someone, look" }],
    ["comment.created", { id: answer, thread: id, ...place, text: "Never mind" }],
    ["comment.resolved", { thread: id, ...place }],
  ]);
});

test("an app that somebody connected comments under its own name, within its scopes", { skip: NO_SQLITE }, async () => {
  const { comments } = await routes();
  const db = stocked();
  const app = (scopes) => ({ ...user("user-2"), scopes, oauthClientId: "app-1", oauthClientName: "Helper" });
  const send = (method, path, body, actor) => run(comments, db, method, path, body, actor);
  const { id } = (await send("POST", "/comments", { key: "a", text: "@Core, see this" }, app(["read", "write"]))).body;
  const [thread] = (await send("GET", "/comments", undefined, user("user-1"))).body.data;
  assert.deepEqual(thread.comments[0].by, { type: "oauth_app", name: "Helper" });
  // the person whose app it is does not hear of it, and whoever is named does
  await send("POST", "/comments", { thread: id, text: "@Two, done" }, app(["read", "write"]));
  assert.deepEqual(db.sqlite.prepare("SELECT user_id, kind FROM notifications").all().map((n) => [n.user_id, n.kind]), [["user-1", "mention"]]);
  for (const [scopes, method, path, body] of [
    [["read"], "POST", "/comments", { key: "a", text: "x" }],
    [["read"], "PATCH", `/comments/${id}`, { resolved: true }],
    [["read"], "DELETE", `/comments/${id}`, undefined],
    [["write"], "GET", "/comments", undefined],
    // the answer has the whole thread in it, which takes reading
    [["write"], "POST", "/comments", { thread: id, text: "x" }],
  ]) {
    assert.deepEqual(problem(await send(method, path, body, app(scopes))), [403, "forbidden"], `${method} with ${scopes}`);
  }
  assert.equal((await send("GET", "/comments", undefined, app(["read"]))).status, 200);
});

test("an account writes 500 comments a day, and a key counts for the project's owner", { skip: NO_SQLITE }, async () => {
  const { comments } = await routes();
  const db = stocked();
  const day = new Date().toISOString().slice(0, 10);
  db.sqlite.exec(`INSERT INTO usage_daily (day, metric, used) VALUES ('${day}', 'comments:user:user-1', 499), ('${day}', 'comments:user:user-2', 500)`);
  const access = { permission: "manage", languages: null };
  const key = { type: "api_key", projectId: "project-1", apiKeyId: "k", ownerId: "user-1", scopes: ["read", "write"], createdBy: null, creator: "active", access };
  const send = (method, path, body, actor) => run(comments, db, method, path, body, actor);
  const last = await send("POST", "/comments", { key: "a", text: "x" });
  assert.equal(last.status, 201);
  for (const actor of [user("user-1"), user("user-2"), key]) {
    const res = await send("POST", "/comments", { key: "a", text: "x" }, actor);
    assert.deepEqual([...problem(res), res.body.error?.details?.metric], [429, "quota_exceeded", "comments"], actor.type);
  }
  assert.equal((await send("PATCH", `/comments/${last.body.id}`, { text: "y" })).status, 429);
  // closing, deleting and reading go on
  assert.equal((await send("PATCH", `/comments/${last.body.id}`, { resolved: true })).status, 200);
  assert.equal((await send("DELETE", `/comments/${last.body.id}`)).status, 200);
  assert.equal(count(db, "comments"), 0);
});
