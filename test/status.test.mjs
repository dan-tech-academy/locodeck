// The status page (status/): what it tries, what it writes down and what it shows. Its modules run in
// Node, against SQLite, the engine under D1, through a small stand-in for the binding, and against a
// stand-in for the app on a port of this process. No server is needed. Tests that need a database are
// skipped where Node has no node:sqlite.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { SERVICES, run, whyDown } from "../status/src/checks.ts";
import { factsOf, jsonOf, percent } from "../status/src/facts.ts";
import { daysText, incidentText, lengthOf, listOf, percentText, statusPage } from "../status/src/page.ts";
import { respond } from "../status/src/routes.ts";
import { KEPT_DAYS, daysUntil, prune, read, save } from "../status/src/store.ts";

const sqlite = await import("node:sqlite").catch(() => null);
const NO_SQLITE = !sqlite && "this Node has no node:sqlite";
const ROOT = new URL("../status/", import.meta.url);

const at = (text) => Date.parse(`${text}Z`) / 1000;
const NOON = at("2026-12-24T12:00:05");
const DAY = 86_400;

// ---------- stand-ins ----------

// The D1 binding over an in-memory SQLite database: a batch is one transaction, as in D1. `written`
// counts the rows that statements changed.
function database() {
  const db = new sqlite.DatabaseSync(":memory:");
  const folder = new URL("migrations/", ROOT);
  for (const file of readdirSync(folder).sort()) db.exec(readFileSync(new URL(file, folder), "utf8"));
  const d1 = { sqlite: db, written: 0 };
  const execute = ({ sql, params }) => {
    const prepared = db.prepare(sql);
    if (prepared.columns().length) return { results: prepared.all(...params).map((row) => ({ ...row })) };
    d1.written += Number(prepared.run(...params).changes);
    return { results: [] };
  };
  const statement = (sql, params = []) => ({ sql, params, bind: (...values) => statement(sql, values), all: async () => execute({ sql, params }) });
  d1.prepare = (sql) => statement(sql);
  d1.batch = async (statements) => {
    db.exec("BEGIN");
    try {
      const results = statements.map(execute);
      db.exec("COMMIT");
      return results;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  d1.rows = (sql) => execute({ sql, params: [] }).results;
  return d1;
}
const BROKEN_DATABASE = {
  prepare: () => ({ bind: () => ({}) }),
  batch: async () => {
    throw new Error("D1_ERROR: gone");
  },
};

// The app: each address answers as it should, unless `answers` has something else for it: { always } or
// { next: [...] }, where each answer is [status, body] or "silence".
const HEALTHY = {
  "GET /": () => [200, '<!doctype html><div id="app"></div>'],
  "GET /v1/health": () => [200, '{"ok":true,"version":"0.6.0"}'],
  "GET /v1/health/db": () => [200, '{"ok":true}'],
  "POST /mcp": (req) => (req.headers.authorization ? [200, "{}"] : [401, "{}"]),
};
const app = { asked: [], answers: {}, url: "" };
const server = createServer((req, res) => {
  const name = `${req.method} ${req.url}`;
  app.asked.push({ name, headers: req.headers });
  const { always, next } = app.answers[name] ?? {};
  const answer = always ?? next?.shift() ?? HEALTHY[name]?.(req) ?? [404, "{}"];
  if (answer === "silence") return;
  res.writeHead(answer[0]).end(answer[1] ?? "");
});
before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  app.url = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  app.asked = [];
  app.answers = {};
});

// Workers AI. `says` is the text the model answers, or an error it throws.
const model = (says = "Bonjour") => {
  const calls = [];
  return {
    calls,
    run: async (name, input) => {
      calls.push({ name, input });
      if (says instanceof Error) throw says;
      return { choices: [{ message: { content: says } }] };
    },
  };
};
const envOf = (more = {}) => ({ DB: database(), AI: model(), TARGET: app.url, CONTACT: "hello@example.com", ...more });
const FAST = { patience: 2_000, pause: 1 };
const go = (env, seconds) => run(env, seconds * 1000, FAST);
const service = (id) => SERVICES.find((each) => each.id === id);
const factsAt = async (env, now) => factsOf(await read(env.DB, now), now);
const figures = (db) => db.rows("SELECT service, checks, failed FROM days ORDER BY day, service").map((row) => `${row.service} ${row.failed}/${row.checks}`);
const incidents = (db) => db.rows("SELECT service, started_at, ended_at FROM incidents ORDER BY started_at, service");

// ---------- what is tried ----------

test("a run asks the app four things, says who asks and sends no credentials", { skip: NO_SQLITE }, async () => {
  const env = envOf();
  await go(env, NOON);
  assert.deepEqual(app.asked.map(({ name }) => name).sort(), ["GET /", "GET /v1/health", "GET /v1/health/db", "POST /mcp"]);
  for (const { headers } of app.asked) {
    assert.equal(headers["user-agent"], "locodeck-status");
    assert.equal(headers.authorization, undefined);
  }
  assert.deepEqual(env.AI.calls.map(({ name }) => name), ["@cf/google/gemma-4-26b-a4b-it"]);
  assert.deepEqual(figures(env.DB), ["ai 0/1", "api 0/1", "database 0/1", "website 0/1"]);
  assert.deepEqual(incidents(env.DB), []);
});

test("each service fails for its own reasons", async () => {
  const why = (id, answers, more = {}, timing = {}) => {
    app.answers = answers;
    return whyDown(service(id), { TARGET: app.url, AI: model(), ...more }, { ...FAST, ...timing });
  };
  const always = (...answer) => ({ always: answer });
  for (const { id } of SERVICES) assert.equal(await why(id, {}), null, id);
  assert.equal(await why("website", { "GET /": always(500) }), "GET / answered 500");
  assert.equal(await why("website", { "GET /": always(302) }), "GET / answered 302");
  assert.equal(await why("website", { "GET /": always(200, "<h1>Welcome to nginx</h1>") }), "GET / answered another page");
  assert.equal(await why("website", { "GET /": { always: "silence" } }, {}, { patience: 60 }), "no answer in 0.06 seconds");
  assert.equal(await why("api", { "GET /v1/health": always(200, '{"ok":false}') }), "GET /v1/health did not say ok");
  assert.equal(await why("api", { "POST /mcp": always(200, "{}") }), "POST /mcp answered 200", "an MCP server that lets everyone in is not healthy");
  assert.equal(await why("api", { "POST /mcp": always(500) }), "POST /mcp answered 500");
  assert.equal(await why("database", { "GET /v1/health/db": always(503, '{"ok":false}') }), "GET /v1/health/db answered 503");
  assert.equal(await why("ai", {}, { AI: model(new Error("out of capacity")) }), "out of capacity");
  assert.equal(await why("ai", {}, { AI: model("") }), "the model answered nothing");
  assert.equal(await why("ai", {}, { AI: { run: () => new Promise(() => {}) } }, { patience: 60 }), "no answer in 0.06 seconds");
  assert.match(await why("website", {}, { TARGET: "http://127.0.0.1:1" }), /failed|refused|bad port/i);
});

test("a check that fails once and works at the second try is no outage", { skip: NO_SQLITE }, async () => {
  const env = envOf();
  app.answers = { "GET /": { next: [[502]] } };
  await go(env, NOON);
  assert.equal(app.asked.filter(({ name }) => name === "GET /").length, 2);
  assert.deepEqual(figures(env.DB), ["ai 0/1", "api 0/1", "database 0/1", "website 0/1"]);
  assert.deepEqual(incidents(env.DB), []);
});

test("the model is asked every 10 minutes, and its last answer holds in between", { skip: NO_SQLITE }, async (t) => {
  t.mock.method(console, "warn", () => {});
  const env = envOf({ AI: model(new Error("down")) });
  for (let minute = 0; minute < 10; minute++) await go(env, NOON + minute * 60);
  assert.equal(env.AI.calls.length, 2, "one check, tried twice");
  assert.equal((await factsAt(env, NOON + 9 * 60)).services.at(-1).up, false);
  env.AI = model();
  // a few seconds early by the clock, but 10 minutes on
  await go(env, NOON + 10 * 60 - 4);
  assert.equal(env.AI.calls.length, 1);
  assert.deepEqual(figures(env.DB), ["ai 1/2", "api 0/11", "database 0/11", "website 0/11"]);
  assert.deepEqual(incidents(env.DB), [{ service: "ai", started_at: NOON, ended_at: NOON + 596 }]);
});

test("without the AI binding there are no figures for AI translation, and no outage", { skip: NO_SQLITE }, async () => {
  const env = envOf({ AI: undefined });
  await go(env, NOON);
  assert.deepEqual(figures(env.DB), ["api 0/1", "database 0/1", "website 0/1"]);
  const facts = await factsAt(env, NOON + 20);
  assert.equal(facts.state, "good");
  // an outage from the time when it was checked would else stay open for good
  env.DB.sqlite.exec(`INSERT INTO incidents VALUES ('ai', ${NOON - 600}, NULL)`);
  const { status, services, incidents: shown } = await (await get(env, "/status.json")).json();
  assert.deepEqual([status, services.map(({ id }) => id), shown], ["good", ["website", "api", "database"], []]);
});

test("an app that says it is asked too often is there", { skip: NO_SQLITE }, async () => {
  const env = envOf();
  app.answers = { "GET /": { always: [429, "Slow down"] }, "GET /v1/health/db": { always: [429, "{}"] } };
  await go(env, NOON);
  assert.deepEqual([figures(env.DB), incidents(env.DB)], [["ai 0/1", "api 0/1", "database 0/1", "website 0/1"], []]);
});

// ---------- what is written down ----------

test("an outage begins at the first failed check and ends at the first good one", { skip: NO_SQLITE }, async (t) => {
  const warned = t.mock.method(console, "warn", () => {});
  const env = envOf();
  await go(env, NOON);
  app.answers = { "GET /v1/health/db": { always: [503, "{}"] } };
  await go(env, NOON + 60);
  await go(env, NOON + 120);
  assert.deepEqual(incidents(env.DB), [{ service: "database", started_at: NOON + 60, ended_at: null }]);
  assert.equal((await factsAt(env, NOON + 130)).state, "down");
  app.answers = {};
  await go(env, NOON + 180);
  await go(env, NOON + 240);
  assert.deepEqual(incidents(env.DB), [{ service: "database", started_at: NOON + 60, ended_at: NOON + 180 }]);
  assert.equal((await factsAt(env, NOON + 250)).state, "good");
  assert.deepEqual(figures(env.DB), ["ai 0/1", "api 0/5", "database 2/5", "website 0/5"]);
  assert.deepEqual(warned.mock.calls.map(({ arguments: [line] }) => JSON.parse(line).why), Array(2).fill("GET /v1/health/db answered 503"));
  app.answers = { "GET /v1/health/db": { always: [503, "{}"] } };
  await go(env, NOON + 300);
  assert.equal(incidents(env.DB).length, 2, "the next outage is another one");
});

test("an ordinary minute writes three rows", { skip: NO_SQLITE }, async () => {
  const env = envOf();
  await go(env, NOON);
  env.DB.written = 0;
  await go(env, NOON + 60);
  assert.equal(env.DB.written, 3);
});

test("a run that Cloudflare starts twice counts once", { skip: NO_SQLITE }, async (t) => {
  t.mock.method(console, "warn", () => {});
  const env = envOf();
  app.answers = { "GET /": { always: [500] } };
  // side by side, and one after the other
  await Promise.all([go(env, NOON), go(env, NOON + 1)]);
  await go(env, NOON + 2);
  assert.deepEqual(figures(env.DB), ["ai 0/1", "api 0/1", "database 0/1", "website 1/1"]);
  assert.equal(incidents(env.DB).length, 1);
});

test("a run that ends after a later one changes nothing that the later one found", { skip: NO_SQLITE }, async () => {
  const db = database();
  const website = (failed) => [{ service: "website", failed }];
  await save(db, website(false), NOON);
  await save(db, website(false), NOON + 120);
  await save(db, website(true), NOON + 60);
  assert.deepEqual([figures(db), incidents(db)], [["website 0/2"], []], "it opens no outage");
  await save(db, website(true), NOON + 240);
  await save(db, website(false), NOON + 180);
  assert.deepEqual(incidents(db), [{ service: "website", started_at: NOON + 240, ended_at: null }], "it ends none");
  // over midnight it still counts for its own day
  const midnight = at("2026-12-25T00:00:00");
  await save(db, website(true), midnight + 3);
  await save(db, website(false), midnight - 2);
  assert.deepEqual(figures(db), ["website 1/4", "website 1/1"]);
  assert.equal(incidents(db)[0].ended_at, null);
});

test("days and outages are kept for 90 days, and what is older goes with the first run of a day", { skip: NO_SQLITE }, async () => {
  const env = envOf();
  const add = (age) => env.DB.sqlite.exec(`INSERT INTO days VALUES ('${daysUntil(NOON - age * DAY).at(-1)}', 'website', 1440, 0, ${NOON - age * DAY})`);
  for (const age of [1, 89, 90, 200]) add(age);
  const first = at("2026-09-26T00:00:00");
  env.DB.sqlite.exec(`INSERT INTO incidents VALUES ('website', ${first - 900}, ${first - 1}), ('api', ${first - 900}, ${first + 60}), ('ai', ${first - 5000}, NULL)`);
  await go(env, NOON);
  const kept = () => env.DB.rows("SELECT DISTINCT day FROM days ORDER BY day").map(({ day }) => day);
  assert.deepEqual(kept(), ["2026-09-26", "2026-12-23", "2026-12-24"]);
  assert.deepEqual(incidents(env.DB).map(({ service: id }) => id), ["ai", "api"], "one that ended before the 90 days is gone");
  add(90);
  await go(env, NOON + 60);
  assert.equal(kept().length, 4, "later runs of the day leave it");
  await prune(env.DB, NOON);
  assert.equal(kept().length, 3);
});

// ---------- what is shown ----------

const day = (name, checks, failed = 0, id = "website") => ({ day: name, service: id, checks, failed, checked_at: at(`${name}T23:59:00`) });

test("a share of 100% means that nothing failed", () => {
  assert.equal(percent(0, 0), null);
  assert.equal(percent(129_600, 0), 100);
  assert.equal(percent(129_600, 1), 99.99);
  assert.equal(percent(1_000_000, 1), 99.99);
  assert.equal(percent(10_000, 1), 99.99);
  assert.equal(percent(3, 1), 66.66);
  assert.equal(percent(5, 5), 0);
  for (let failed = 1; failed < 2000; failed += 7) assert.ok(percent(129_600, failed) < 100);
  assert.deepEqual([100, 99.9, 66.66, 0, null].map(percentText), ["100%", "99.90%", "66.66%", "0%", "No data"]);
});

test("days without checks are empty and count for nothing", () => {
  const now = at("2026-12-24T12:00:00");
  const facts = factsOf({ days: [day("2026-12-20", 100, 50), { ...day("2026-12-24", 100), checked_at: now - 20 }], incidents: [] }, now);
  const [website, api] = facts.services;
  assert.equal(website.days.length, KEPT_DAYS);
  assert.deepEqual([website.days[0].day, website.days.at(-1).day], ["2026-09-26", "2026-12-24"]);
  assert.equal(website.uptime, 75);
  assert.equal(website.days.filter(({ checks }) => checks).length, 2);
  assert.equal(daysText(website), "2 days with checks. Checks failed on 20 December (50.00% good)");
  assert.deepEqual([api.uptime, daysText(api)], [null, "No checks yet"]);

  const page = statusPage(facts, { TARGET: "https://locodeck.app" }, now);
  const row = (name) => page.slice(page.indexOf(`<h3>${name}</h3>`)).split("</li>")[0];
  const bars = (name, kind) => row(name).split(kind).length - 1;
  assert.deepEqual([bars("Website", "<i"), bars("Website", '<i class="good"'), bars("Website", '<i class="bad"')], [90, 1, 1]);
  assert.deepEqual([bars("Database", "<i"), bars("Database", "<i class")], [90, 0]);
  assert.match(row("Database"), /No data<\/span>/);
});

test("the headline says how things are now", () => {
  const now = NOON;
  const rows = SERVICES.map(({ id }) => ({ ...day("2026-12-24", 700, 0, id), checked_at: now - 20 }));
  const down = (...ids) => ids.map((id) => ({ service: id, started_at: now - 600, ended_at: null }));
  const tile = (facts, time = now) => {
    const [, palette, inside] = /<section class="tile now l-(\w+)">(.*?)<\/section>/s.exec(statusPage(facts, { TARGET: "https://locodeck.app" }, time));
    return [palette, ...[...inside.matchAll(/<(h1|p) [^>]*>(.*?)<\/\1>/gs)].map(([, , text]) => text.replace(/<[^>]+>/g, ""))];
  };
  const shown = (open, time) => tile(factsOf({ days: rows, incidents: open }, time ?? now), time);
  assert.deepEqual(shown([]), ["mint", "All good", "Checked 20 seconds ago"]);
  assert.deepEqual(shown(down("ai")), ["coral", "AI translation is down", "Checked 20 seconds ago"]);
  assert.deepEqual(shown(down("api")).slice(0, 2), ["coral", "API and MCP are down"]);
  assert.equal(shown(down("ai", "website"))[1], "Website and AI translation are down");
  assert.equal(shown(down("database", "api"))[1], "API and MCP, and Database are down");
  assert.equal(shown(down("database", "api", "website"))[1], "Website, API and MCP, and Database are down");
  assert.equal(shown(down("website", "api", "database", "ai"))[1], "Everything is down");
  // five minutes after the last check it is too old to say anything
  assert.equal(shown([], now + 280)[1], "All good");
  assert.deepEqual(shown([], now + 281), ["amber", "Checks are late", "The last one was 5 minutes ago."]);
  assert.equal(shown(down("ai"), now + 7200)[1], "Checks are late");
  assert.deepEqual(tile(factsOf({ days: [], incidents: [] }, now)).slice(0, 2), ["peri", "No checks yet"]);
  assert.deepEqual(tile(null).slice(0, 2), ["off", "No figures right now"]);
});

test("an outage is told with its start, end and length in UTC", () => {
  const text = (name, from, to, checked = NOON) => Object.values(incidentText({ service: "", name, startedAt: at(from), endedAt: to && at(to) }, checked));
  assert.deepEqual(text("AI translation", "2026-10-28T09:12:40", "2026-10-28T09:46:05"), ["AI translation was down for 34 minutes", "28 October, 09:12 to 09:46 UTC"]);
  assert.deepEqual(text("API and MCP", "2026-10-28T23:59:02", "2026-10-29T00:00:02"), ["API and MCP were down for 1 minute", "28 October, 23:59 to 29 October, 00:00 UTC"]);
  assert.deepEqual(text("Website", "2026-12-24T09:55:01", null), ["Website has been down for 2 hours 5 minutes", "Since 24 December, 09:55 UTC"]);
  assert.deepEqual([1, 59, 60, 61, 1440, 1500, 4380].map(lengthOf), ["1 minute", "59 minutes", "1 hour", "1 hour 1 minute", "1 day", "1 day 1 hour", "3 days 1 hour"]);
  assert.equal(listOf([]), "");
});

test("a long list of outages is cut, and the page says where the rest is", () => {
  const list = Array.from({ length: 25 }, (_, i) => ({ service: "website", started_at: NOON - i * 7200, ended_at: NOON - i * 7200 + 60 }));
  const facts = factsOf({ days: [{ ...day("2026-12-24", 1), checked_at: NOON }], incidents: [...list, { service: "gone", started_at: NOON, ended_at: null }] }, NOON);
  const page = statusPage(facts, { TARGET: "https://locodeck.app" }, NOON);
  assert.equal(page.split("Website was down for").length - 1, 10);
  assert.match(page, /Older ones are in <a class="link" href="\/status\.json">/);
  assert.equal(facts.state, "good", "a service that is no longer checked is not shown");
});

test("the page brings all it needs, its one script included, and escapes its settings", () => {
  const page = statusPage(null, { TARGET: "https://app.example.com/deep", CONTACT: 'a"><script>alert(1)</script>@example.com' }, NOON);
  assert.deepEqual(page.match(/<script[^>]*>[^<]*/gi), ['<script type="module" src="/renew.js">']);
  assert.ok(!/\sstyle=|\son\w+=/i.test(page));
  assert.match(page, /a&quot;&gt;&lt;script&gt;/);
  assert.match(page, /<html lang="en">/);
  assert.match(page, /<title>locodeck status<\/title>/);
  assert.match(page, /<meta name="description" content="[^"]{50,160}"/);
  assert.ok(!page.includes("http-equiv"), "a page that reloads itself interrupts a screen reader");
  // only links lead elsewhere; what the browser loads itself is this Worker's own
  for (const [tag, href] of page.matchAll(/<(?!a )\w+[^>]*\s(?:href|src)="([^"]*)"[^>]*>/g)) assert.match(href, /^\/[^/]/, tag);
  assert.deepEqual([...page.matchAll(/<a [^>]*href="(https:\/\/app[^"]*)"/g)].map(([, href]) => href), ["/", "/docs", "/pricing", "/#/login", "/#/signup"].map((path) => `https://app.example.com${path}`));
  assert.ok(!statusPage(null, { TARGET: "https://locodeck.app", CONTACT: "" }, NOON).includes("Need help?"));
  assert.match(statusPage(null, { TARGET: "https://locodeck.app", CONTACT: "hello@example.com" }, NOON), /href="mailto:hello@example\.com">hello@example\.com<\/a>\. You get an answer within 2 working days\./);
});

test("the style asks for no file but the font this Worker has, and has no line in it", () => {
  const style = readFileSync(new URL("src/page.css", ROOT), "utf8");
  assert.ok(!/url\(|@import|border(-\w+)?:(?! ?0)|font-family/.test(style.replace(/border-radius/g, "")));
  const index = readFileSync(new URL("src/index.ts", ROOT), "utf8");
  for (const [, path] of index.matchAll(/from "(\.\.\/\.\.\/public\/[^"]+)"/g)) assert.ok(readFileSync(new URL(path, new URL("src/", ROOT))).length, path);
});

// ---------- what is answered ----------

const FILES = { style: "body{}", icon: "<svg/>", font: new Uint8Array([1, 2, 3]).buffer };
const get = (env, path, init) => respond(new Request(`https://status.locodeck.app${path}`, init), env, FILES, NOON * 1000 + 20_000);

test("status.json has the same facts, for any site to read", { skip: NO_SQLITE }, async (t) => {
  t.mock.method(console, "warn", () => {});
  const env = envOf();
  app.answers = { "GET /": { always: [500] } };
  await go(env, NOON);
  const res = await get(env, "/status.json");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(res.headers.get("cache-control"), "public, max-age=30");
  const body = await res.json();
  assert.equal(body.status, "down");
  assert.equal(body.checked_at, "2026-12-24T12:00:05Z");
  assert.deepEqual(body.services.map(({ id, up, uptime }) => [id, up, uptime]), [["website", false, 0], ["api", true, 100], ["database", true, 100], ["ai", true, 100]]);
  assert.deepEqual(body.services[0].days.at(-1), { day: "2026-12-24", checks: 1, failed: 1 });
  assert.deepEqual(body.incidents, [{ service: "website", started_at: "2026-12-24T12:00:05Z", ended_at: null }]);
  assert.deepEqual(jsonOf(null), { status: "unknown", checked_at: null, services: [], incidents: [] });
});

test("without its database the page still opens and says so", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const env = { DB: BROKEN_DATABASE, TARGET: "https://locodeck.app", CONTACT: "hello@example.com" };
  const page = await get(env, "/");
  assert.equal(page.status, 200);
  const text = await page.text();
  assert.match(text, /No figures right now/);
  assert.match(text, /hello@example\.com/);
  assert.ok(!text.includes("D1_ERROR"));
  const json = await get(env, "/status.json");
  assert.deepEqual([json.status, json.headers.get("cache-control"), (await json.json()).status], [503, "no-store", "unknown"]);
  assert.equal(logged.mock.callCount(), 2);
});

test("it answers its own addresses to GET and HEAD, with the headers of a page nobody may frame", { skip: NO_SQLITE }, async () => {
  const env = envOf();
  const types = { "/": "text/html", "/status.json": "application/json", "/style.css": "text/css", "/renew.js": "text/javascript", "/favicon.svg": "image/svg+xml", "/fonts/google-sans-flex-latin.woff2": "font/woff2" };
  for (const [path, type] of Object.entries(types)) {
    const [res, head] = [await get(env, path), await get(env, path, { method: "HEAD" })];
    assert.equal(res.status, 200, path);
    assert.ok(res.headers.get("content-type").startsWith(type), path);
    assert.ok((await res.arrayBuffer()).byteLength > 0, path);
    assert.deepEqual([head.status, head.headers.get("content-type"), (await head.arrayBuffer()).byteLength], [200, res.headers.get("content-type"), 0], path);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.match(res.headers.get("content-security-policy"), /^default-src 'none';(?!.*(unsafe|https?:)).*frame-ancestors 'none'$/);
  }
  for (const path of ["/nope", "/v1/health", "/status.json/", "/fonts/google-sans-flex-vietnamese.woff2"]) assert.equal((await get(env, path)).status, 404, path);
  const post = await get(env, "/", { method: "POST" });
  assert.deepEqual([post.status, post.headers.get("allow")], [405, "GET, HEAD"]);
  const etag = (await get(env, "/style.css")).headers.get("etag");
  assert.equal((await get(env, "/style.css", { headers: { "if-none-match": `W/${etag}` } })).status, 304);
});
