// What the dashboard keeps of the API's answers (public/js/store.js), and how it sends what was changed behind
// what is on show already (public/js/writes.js). A stand-in for fetch answers.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const stored = new Map([["locodeck_token", "ana"]]);
globalThis.localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, String(v)), removeItem: (k) => stored.delete(k) };
globalThis.document ??= { documentElement: { toggleAttribute() {}, lang: "en" } };

const asked = [];
let answers = {};
globalThis.fetch = async (path, { method = "GET" } = {}) => {
  asked.push(`${method} ${path}`);
  const answer = await answers[path]?.(method);
  if (typeof answer === "number") return new Response(JSON.stringify({ error: { code: "no", message: "No." } }), { status: answer });
  return new Response(JSON.stringify(answer ?? {}));
};
const later = () => {
  let done;
  return { promise: new Promise((go) => (done = go)), done: (v) => done(v) };
};
const tick = () => new Promise((go) => setTimeout(go));

const { startLanguage } = await import("../public/js/i18n.js");
startLanguage("en", {});
const { api } = await import("../public/js/api.js");
const { ask, drawFrom, follow, forget, isKept, isNews, isSince, isWrong, outdate, patch, read } = await import("../public/js/store.js");
const { allSent, live, send, writing } = await import("../public/js/writes.js");

beforeEach(() => {
  forget();
  asked.length = 0;
  answers = {};
  stored.set("locodeck_token", "ana");
});

test("what was read once is there without asking again, and everybody gets a copy of their own", async () => {
  answers["/v1/projects"] = () => ({ data: [{ slug: "trip" }] });
  const first = await read("/v1/projects");
  first.data[0].slug = "changed";
  assert.deepEqual(await read("/v1/projects"), { data: [{ slug: "trip" }] });
  assert.deepEqual(asked, ["GET /v1/projects"]);
  await read("/v1/projects", { fresh: true });
  assert.equal(asked.length, 2);
});

test("who asks for the same at the same time gets the same answer", async () => {
  const { promise, done } = later();
  answers["/v1/team"] = () => promise;
  const both = Promise.all([read("/v1/team"), read("/v1/team"), ask("/v1/team")]);
  await tick();
  done({ members: 2 });
  const [a, b, changed] = await both;
  assert.deepEqual([a, b, changed], [{ members: 2 }, { members: 2 }, true]);
  assert.equal(asked.length, 1);
  assert.equal(await ask("/v1/team"), false, "the same again is no news");
});

test("a write makes what it can have changed out of date, and nothing else", async () => {
  const paths = ["/v1/projects", "/v1/projects/trip", "/v1/projects/trip/stats", "/v1/projects/trip?x=1", "/v1/projects/trip-2", "/v1/billing", "/v1/me"];
  for (const path of paths) await read(path);
  await api("/v1/projects/trip/translations", { method: "PUT", body: {} });
  assert.deepEqual(paths.filter(isWrong), ["/v1/projects", "/v1/projects/trip", "/v1/projects/trip/stats", "/v1/projects/trip?x=1", "/v1/billing"]);
  assert.ok(paths.every(isKept), "it still shows until the server has answered");
  // sent as a write, and changes nothing
  await read("/v1/projects/trip-2", { fresh: true });
  await api("/v1/projects/trip-2/export", { method: "POST", body: {} });
  assert.equal(isWrong("/v1/projects/trip-2"), false);
  // a write that is refused has changed nothing
  answers["/v1/projects/trip-2/keys"] = () => 422;
  await assert.rejects(api("/v1/projects/trip-2/keys", { method: "POST", body: {} }));
  assert.equal(isWrong("/v1/projects/trip-2"), false);
});

test("an answer that was on its way while something was written does not count as the last word", async () => {
  const { promise, done } = later();
  const since = Date.now();
  answers["/v1/projects/trip/stats"] = () => promise;
  const before = ask("/v1/projects/trip/stats");
  await tick();
  outdate("/v1/projects/trip");
  answers["/v1/projects/trip/stats"] = () => ({ n: 2 });
  const after = ask("/v1/projects/trip/stats");
  await after;
  done({ n: 1 });
  await before;
  assert.equal(asked.length, 2);
  assert.deepEqual(await read("/v1/projects/trip/stats"), { n: 2 });
  assert.equal(isSince("/v1/projects/trip/stats", since), true);
});

test("nothing of one account is there for the next one, not even what was still on its way", async () => {
  answers["/v1/projects"] = () => ({ data: ["of Ana"] });
  await read("/v1/projects");
  const { promise, done } = later();
  answers["/v1/team"] = () => promise;
  const slow = ask("/v1/team");
  await tick();
  // another tab signs in as somebody else
  stored.set("locodeck_token", "tom");
  assert.equal(isKept("/v1/projects"), false);
  done({ team: "of Ana" });
  await slow;
  assert.equal(isKept("/v1/team"), false);
});

test("what is gone is not shown again, and its error is told once without asking twice", async () => {
  answers["/v1/projects/trip"] = () => ({ name: "Trip" });
  await read("/v1/projects/trip");
  answers["/v1/projects/trip"] = () => 404;
  await assert.rejects(ask("/v1/projects/trip"));
  assert.equal(isKept("/v1/projects/trip"), false);
  await assert.rejects(read("/v1/projects/trip"), { status: 404 });
  assert.equal(asked.length, 2);
  await assert.rejects(read("/v1/projects/trip"), { status: 404 });
  assert.equal(asked.length, 3, "after that it is asked for again");
  // the server is not well: what was there stays
  answers["/v1/team"] = () => ({ n: 1 });
  await read("/v1/team");
  answers["/v1/team"] = () => 500;
  await assert.rejects(ask("/v1/team"));
  assert.deepEqual(await read("/v1/team"), { n: 1 });
});

test("a part of a page is drawn at once with what is kept, and again only when that has changed", async () => {
  const drawn = [];
  const draw = (data, { again }) => drawn.push([data.n, again]);
  answers["/v1/x"] = () => ({ n: 1 });
  await follow("/v1/x", draw);
  await follow("/v1/x", draw);
  assert.deepEqual(drawn, [[1, false], [1, false]]);
  answers["/v1/x"] = () => ({ n: 2 });
  await follow("/v1/x", draw);
  assert.deepEqual(drawn.slice(2), [[1, false], [2, true]]);
  patch("/v1/x", (data) => {
    data.n = 3;
  });
  assert.deepEqual(await read("/v1/x"), { n: 3 });
  // it stays as it is while the server cannot say anything
  answers["/v1/x"] = () => 500;
  await follow("/v1/x", draw);
  assert.deepEqual(drawn.at(-1), [3, false]);
  answers["/v1/z"] = () => 500;
  await assert.rejects(follow("/v1/z", draw), { status: 500 });
});

test("a change that is on its way stays over what the server says without it, and is taken out when it fails", async () => {
  const path = "/v1/projects/trip";
  const name = async () => (await read(path)).name;
  const named = (now) => (project) => void (project.name = now);
  answers[path] = () => ({ name: "Trip" });
  await read(path);
  let fail;
  patch(path, named("Lost"), new Promise((_, no) => (fail = no)));
  const { promise, done } = later();
  patch(path, named("Ferries"), promise);
  assert.equal(await name(), "Ferries");
  assert.equal(await ask(path), false, "an answer from before it is no news");
  assert.equal(await name(), "Ferries");
  // one that failed leaves the others as they are
  fail(new Error("no network"));
  await tick();
  assert.equal(await name(), "Ferries");
  // the server can have the change without having answered, so an answer that was asked for before says nothing of it
  const slow = later();
  answers[path] = () => slow.promise;
  const before = ask(path);
  done();
  await tick();
  slow.done({ name: "Trip" });
  await before;
  assert.equal(await name(), "Ferries");
  // from here on the server knows it, and has the last word
  answers[path] = () => ({ name: "Buses" });
  await ask(path);
  assert.equal(await name(), "Buses");
  let refuse;
  patch(path, named("Nothing"), new Promise((_, no) => (refuse = no)));
  assert.equal(await name(), "Nothing");
  refuse(new Error("no"));
  await tick();
  assert.equal(await name(), "Buses");
});

test("writes to the same thing go one after the other, whatever becomes of the one before", async () => {
  const log = [];
  const slow = later();
  const first = send(["trip", 1, "vi"], async () => {
    log.push("a");
    await slow.promise;
    throw new Error("a failed");
  });
  const second = send(["trip", 1, "vi"], async () => log.push("b"));
  const other = send(["trip", 2, "vi"], async () => log.push("c"));
  await other;
  assert.deepEqual(log, ["a", "c"]);
  assert.equal(writing(), 2);
  const all = allSent();
  slow.done();
  await assert.rejects(first, /a failed/);
  await second;
  await all;
  assert.deepEqual(log, ["a", "c", "b"]);
  assert.equal(writing(), 0);
});

test("a switch shows every press at once, stores the last one, and goes back to what is stored when that fails", async () => {
  const shown = [];
  const sent = [];
  const errors = [];
  let gate = later();
  let fails = false;
  const it = live({
    value: false,
    show: (v) => shown.push(v),
    save: async (v) => {
      sent.push(v);
      await gate.promise;
      if (fails) throw new Error("no network");
    },
    failed: (err) => errors.push(err.message),
  });
  const over = it.set(true);
  assert.deepEqual(shown, [true], "before anything was sent");
  await tick();
  it.set(false);
  it.set(true);
  it.set(false);
  assert.deepEqual(shown, [true, false, true, false]);
  gate.done();
  assert.equal(await over, true);
  assert.deepEqual(sent, [true, false], "what was pressed in between is not sent");
  assert.equal(it.stored, false);
  gate = later();
  fails = true;
  const wrong = it.set(true);
  gate.done();
  assert.equal(await wrong, false);
  assert.equal(it.value, false);
  assert.deepEqual([shown.at(-1), errors], [false, ["no network"]]);
});

test("a page that reads very many paths has each of them once, and they stay while it is on show", async () => {
  const paths = Array.from({ length: 700 }, (_, i) => `/v1/projects/p${i}/stats`);
  await Promise.all(paths.map(ask));
  drawFrom(paths);
  for (let i = 0; i < 50; i++) await read(`/v1/projects/other${i}`);
  for (const path of paths) await read(path);
  assert.equal(asked.length, 700 + 50, "each is asked for once");
  // the next page does not hold on to them
  drawFrom([]);
  await read("/v1/projects");
  assert.equal(paths.filter(isKept).length, 599);
});

test("a page hears of what is different from what it was drawn from, also when a change was refused", async () => {
  const path = "/v1/projects/trip";
  let name = "Trip";
  answers[path] = () => ({ name });
  await read(path);
  const first = later();
  patch(path, (p) => void (p.name = "New"), first.promise.then(() => Promise.reject(new Error("no"))));
  // drawn while the change is on its way
  drawFrom([path]);
  assert.equal(isNews(), false);
  first.done();
  await tick();
  assert.equal((await read(path)).name, "Trip");
  assert.equal(isNews(), true, "it shows a name that was never stored");

  drawFrom([path]);
  // what is changed on the page itself is none, whether it is stored or not
  patch(path, (p) => void (p.name = "Mine"), Promise.resolve());
  await tick();
  assert.equal(isNews(), false);
  patch(path, (p) => void (p.name = "Worse"), Promise.reject(new Error("no")));
  await tick();
  assert.equal(isNews(), false);
  name = "Theirs";
  await ask(path);
  assert.equal(isNews(), true);
  // gone is news as well
  drawFrom([path]);
  answers[path] = () => 404;
  await ask(path).catch(() => {});
  assert.equal(isNews(), true);
});

test("a hundred changes in a row take no longer each than the first ones", async () => {
  const path = "/v1/projects/trip/glossary";
  answers[path] = () => ({ data: [] });
  await read(path);
  drawFrom([path]);
  let runs = 0;
  for (let i = 0; i <= 100; i++) {
    runs = 0;
    patch(path, ({ data }) => void (runs++, data.push(i)), i % 2 ? Promise.resolve() : null);
    await tick();
  }
  assert.ok(runs <= 3, `${runs} changes ran for one`);
  assert.equal((await read(path)).data.length, 101);
  assert.equal(isNews(), false);
});
