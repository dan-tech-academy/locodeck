// What people are told (worker/notifications.ts, worker/waiting.ts), at the bell and by email
// (worker/notification-emails.ts). The first tests run against the test server, which writes the emails it
// would send to files. The others run in process (test/sqlite-d1.mjs), where the clock can be moved, an email
// can fail to go out, and another request can act at a chosen moment.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { emailsTo, waitForEmails } from "./local-emails.mjs";
import { BASE, call, join, newProject, signUp } from "./strings-api.mjs";
import { BILLING, NO_SQLITE, database, inProject, mounted } from "./sqlite-d1.mjs";

const problem = ({ status, body }) => [status, body.error?.code];

// ---------- against the test server ----------

const bell = async (user, query = "") => {
  const res = await call(user.token, "GET", `/v1/notifications${query}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};
const read = (user, body) => call(user.token, "POST", "/v1/notifications/read", body);
const settings = (user, body) => call(user.token, body ? "PATCH" : "GET", "/v1/notifications/settings", body);
// what was said, without the lines about texts that wait
const said = ({ data }) => data.filter((n) => ["mention", "reply", "comment"].includes(n.kind));

// Signs in with a code from an email, which proves the address.
async function proveAddress(user) {
  const { body } = await call(null, "POST", "/v1/auth/code", { email: user.email });
  const code = /^(\d{6}) /.exec((await waitForEmails(user.email, 1)).at(-1).subject)[1];
  assert.equal((await call(null, "POST", "/v1/auth/code/verify", { request: body.request, code, other_access: "keep" })).status, 200);
}

const owner = await signUp("bell-owner");
const p = await newProject(owner, "bell", ["vi", "ja"]);
await p.write({ "default/title": { en: "Welcome", vi: "Chào mừng" }, "default/pay": { en: "Pay" } });
const ana = await join(owner, p, "Ana", "translate", ["vi"]);
const ben = await join(owner, p, "Ben", "view");

test("who hears of a comment, in which words, and each of them once", async () => {
  await p.ok("PUT", "/translations", { key: "title", language: "vi", text: "Xin chào" }, ana.token);
  const first = await p.ok("POST", "/comments", { key: "title", language: "vi", text: "@bell-owner too short?" }, ben.token);
  // the owner is named, and hears that and not that a thread began; ana wrote the text
  const [line] = said(await bell(owner));
  assert.deepEqual(line, {
    id: first.id,
    kind: "mention",
    project: { slug: p.slug, name: p.slug },
    namespace: "default",
    key: "title",
    language: "vi",
    thread: first.id,
    by: { type: "user", name: "Ben" },
    text: "@bell-owner too short?",
    mentions: [{ user_id: owner.id, name: "bell-owner", start: 0, end: 11 }],
    created_at: first.thread.comments[0].created_at,
    read_at: null,
  });
  const kinds = () => Promise.all([owner, ana, ben].map(async (user) => said(await bell(user)).map((n) => `${n.kind} ${n.by.name}`)));
  assert.deepEqual(await kinds(), [["mention Ben"], ["comment Ben"], []]);

  // an answer goes to whoever wrote in the thread, not to who only heard of it
  const answer = await p.ok("POST", "/comments", { thread: first.id, text: "No, @Ben" }, owner.token);
  assert.deepEqual(await kinds(), [["mention Ben"], ["comment Ben"], ["mention bell-owner"]]);
  await p.ok("POST", "/comments", { thread: first.id, text: "Fine" }, ana.token);
  assert.deepEqual(await kinds(), [["reply Ana", "mention Ben"], ["comment Ben"], ["reply Ana", "mention bell-owner"]]);

  // a change tells whoever is named now and was not before, and no one twice
  await p.ok("PATCH", `/comments/${answer.id}`, { text: "No, @Ana and @Ben" }, owner.token);
  assert.deepEqual(await kinds(), [["reply Ana", "mention Ben"], ["mention bell-owner", "comment Ben"], ["reply Ana", "mention bell-owner"]]);
  await p.ok("PATCH", `/comments/${answer.id}`, { text: "No, @Ana" }, owner.token);
  assert.deepEqual((await kinds())[2], ["reply Ana"]);
  // and what is deleted is told to nobody any more
  await p.ok("DELETE", `/comments/${answer.id}`, undefined, owner.token);
  assert.deepEqual(await kinds(), [["reply Ana", "mention Ben"], ["comment Ben"], ["reply Ana"]]);

  // of a string as a whole, whoever wrote its base text hears, and the owner; not the project's other people
  const editor = await join(owner, p, "Edith", "edit");
  await p.ok("PUT", "/translations", { key: "pay", language: "en", text: "Pay now" }, editor.token);
  await p.ok("POST", "/comments", { key: "pay", text: "Now?" }, ben.token);
  assert.deepEqual(said(await bell(editor)).map((n) => n.kind), ["comment"]);
  assert.equal(said(await bell(owner))[0].kind, "comment");
  assert.equal(said(await bell(ana)).length, 1);
  await p.ok("DELETE", `/members/${editor.id}`, undefined, owner.token);
});

test("reading, by id and all at once, and a page at a time", async () => {
  const before = await bell(ben);
  assert.equal(before.unread, 1);
  const [line] = said(before);
  assert.deepEqual((await read(ben, { ids: [line.id, "unknown", "strings:unknown:review"] })).body, { ok: true });
  const after = await bell(ben);
  assert.equal(after.unread, 0);
  assert.notEqual(said(after)[0].read_at, null);
  assert.deepEqual((await bell(ben, "?unread=1")).data, []);
  // nobody reads for somebody else
  assert.equal((await read(ben, { ids: said(await bell(owner)).map((n) => n.id) })).status, 200);
  assert.ok((await bell(owner)).unread > 0);

  for (let i = 0; i < 5; i++) await p.ok("POST", "/comments", { key: "pay", language: "ja", text: `@Ben ${i}` }, owner.token);
  const pages = [];
  let cursor = null;
  do {
    const page = await bell(ben, `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    assert.equal(page.unread, 5, "of all, on each page");
    pages.push(page.data.map((n) => n.text));
    cursor = page.next_cursor;
  } while (cursor);
  assert.deepEqual(pages.map((page) => page.length), [2, 2, 2]);
  assert.deepEqual(pages.flat().slice(0, 5), ["@Ben 4", "@Ben 3", "@Ben 2", "@Ben 1", "@Ben 0"]);
  assert.equal((await read(ben, { all: true })).status, 200);
  assert.equal((await bell(ben)).unread, 0);

  for (const body of [{}, { ids: "x" }, { ids: [5] }, { all: false }, { all: true, ids: [] }, { ids: Array(501).fill("x") }]) {
    assert.deepEqual(problem(await read(ben, body)), [400, "validation"], JSON.stringify(body).slice(0, 80));
  }
  assert.deepEqual(problem(await call(ben.token, "GET", "/v1/notifications?cursor=x")), [400, "validation"]);
});

test("texts that wait: who hears of them, how many, and when that is news again", async () => {
  const q = await newProject(owner, "bell-waiting", ["vi", "ja"]);
  await q.write({ "default/a": { en: "A", vi: "Một" }, "default/b": { en: "B", vi: "Hai", ja: "二" }, "default/c": { en: "C" } });
  const lan = await join(owner, q, "Lan", "translate", ["vi"]);
  const ryo = await join(owner, q, "Ryo", "review", ["ja"]);
  const eva = await join(owner, q, "Eva", "edit");
  const leo = await join(owner, q, "Leo", "view");
  const lines = async (user) => (await bell(user)).data.filter((n) => n.kind === "strings" && n.project.slug === q.slug);
  const waiting = async (user) =>
    Object.fromEntries(
      (await lines(user)).map((n) => [n.waiting, { n: n.count, in: Object.fromEntries(n.languages.map((l) => [l.language, l.count])), read: n.read_at !== null }]),
    );
  const all = { translate: { n: 3, in: { ja: 2, vi: 1 }, read: false }, review: { n: 3, in: { ja: 1, vi: 2 }, read: false } };
  assert.deepEqual(await waiting(owner), all);
  assert.deepEqual(await waiting(eva), all);
  assert.deepEqual(await waiting(lan), { translate: { n: 1, in: { vi: 1 }, read: false } });
  assert.deepEqual(await waiting(ryo), { translate: { n: 2, in: { ja: 2 }, read: false }, review: { n: 1, in: { ja: 1 }, read: false } });
  assert.deepEqual(await waiting(leo), {});

  const [line] = await lines(lan);
  assert.deepEqual(Object.keys(line), ["id", "kind", "project", "waiting", "count", "languages", "created_at", "read_at"]);
  await read(lan, { ids: [line.id] });
  assert.equal((await waiting(lan)).translate.read, true);
  assert.equal((await bell(lan)).unread, 0);
  assert.equal((await waiting(eva)).translate.read, false, "to somebody else it is still news");
  // one text more is news
  await q.write({ "default/d": { en: "D" } });
  assert.deepEqual((await waiting(lan)).translate, { n: 2, in: { vi: 2 }, read: false });
  await read(lan, { all: true });
  // fewer are not, and then as many as before are
  await q.ok("PUT", "/translations", { key: "c", language: "vi", text: "Ba" });
  assert.deepEqual((await waiting(lan)).translate, { n: 1, in: { vi: 1 }, read: true });
  await q.write({ "default/e": { en: "E" } });
  assert.deepEqual((await waiting(lan)).translate, { n: 2, in: { vi: 2 }, read: false });
  // an approved text waits for nobody
  await q.ok("POST", "/translations/review", { key: "b", language: "ja", action: "approve" });
  assert.equal((await waiting(ryo)).review, undefined);
  // and with nothing missing there is no line
  for (const key of ["d", "e"]) await q.ok("PUT", "/translations", { key, language: "vi", text: "x" });
  assert.deepEqual(await waiting(lan), {});
});

test("an invite is at the bell of whoever has the address, until it is answered", async () => {
  const guest = await signUp("bell-guest");
  const sent = await call(owner.token, "POST", "/v1/team/invites", { email: guest.email, projects: [{ slug: p.slug, permission: "view" }] });
  const { data, unread } = await bell(guest);
  assert.equal(unread, 1);
  const [{ created_at, ...line }] = data;
  assert.deepEqual(line, {
    id: `invite:${sent.body.id}`,
    kind: "invite",
    invite: sent.body.id,
    by: { type: "user", name: "bell-owner" },
    projects: [{ slug: p.slug, name: p.slug }],
    read_at: null,
  });
  assert.ok(Date.parse(created_at));
  await read(guest, { ids: [line.id] });
  const seen = await bell(guest);
  assert.deepEqual([seen.unread, seen.data.length, seen.data[0].read_at !== null], [0, 1, true]);
  assert.equal((await call(owner.token, "DELETE", `/v1/team/invites/${sent.body.id}`)).status, 200);
  assert.deepEqual((await bell(guest)).data, []);
});

test("a project somebody left, or that they want to hear nothing of, is not at their bell", async () => {
  const q = await newProject(owner, "bell-left");
  await q.write({ "default/a": { en: "A" } });
  const kim = await join(owner, q, "Kim", "translate");
  await q.ok("POST", "/comments", { key: "a", language: "vi", text: "@Kim, secret" });
  const about = async () => (await bell(kim)).data.map((n) => n.kind).sort();
  assert.deepEqual(await about(), ["mention", "strings"]);

  assert.deepEqual((await settings(kim)).body, { email: { mention: true, reply: true, guide: true, news: false }, email_status: "unconfirmed", projects: { [q.slug]: "all" } });
  assert.deepEqual((await settings(kim, { projects: { [q.slug]: "none" } })).body.projects, { [q.slug]: "none" });
  assert.deepEqual([await about(), (await bell(kim)).unread], [[], 0]);
  await q.ok("POST", "/comments", { key: "a", text: "@Kim, while it is off" });
  await settings(kim, { projects: { [q.slug]: "all" } });
  // what came while it was off is not told later
  assert.deepEqual(await about(), ["mention", "strings"]);

  await q.ok("DELETE", `/members/${kim.id}`);
  assert.deepEqual([await about(), (await bell(kim)).unread, (await settings(kim)).body.projects], [[], 0, {}]);

  // a string in the trash is not there either, and comes back with it
  await q.ok("POST", "/comments", { key: "a", text: "hello" }, await q.key("read,write"));
  const mine = async () => said(await bell(owner)).filter((n) => n.project.slug === q.slug).map((n) => [n.kind, n.by.type, n.text]);
  assert.deepEqual(await mine(), [["comment", "api_key", "hello"]]);
  const { operation } = await q.ok("DELETE", "/keys/a");
  assert.deepEqual(await mine(), []);
  await q.ok("POST", `/operations/${operation}/undo`, {});
  assert.equal((await mine()).length, 1);
});

test("somebody who left is named by words of ours at the bell, which says where they stand", async () => {
  const q = await newProject(owner, "bell-former");
  await q.write({ "default/a": { en: "A" } });
  const [lou, max] = [await join(owner, q, "Lou", "translate"), await join(owner, q, "Max", "translate")];
  await q.ok("POST", "/comments", { key: "a", text: "Hi @Max and @Lou" });
  await q.ok("DELETE", `/members/${max.id}`);
  const [{ text, mentions }] = said(await bell(lou));
  assert.equal(text, "Hi @Former member and @Lou");
  assert.deepEqual(mentions, [{ user_id: null, name: "Former member", start: 3, end: 17 }, { user_id: lou.id, name: "Lou", start: 22, end: 26 }]);
});

test("the settings are the person's own, and a key has neither bell nor settings", async () => {
  const key = await p.key("read,write");
  for (const [method, path, body] of [
    ["GET", "", undefined],
    ["POST", "/read", { all: true }],
    ["GET", "/settings", undefined],
    ["PATCH", "/settings", { email: { reply: false } }],
  ]) {
    assert.equal((await call(key, method, `/v1/notifications${path}`, body)).status, 401, `a key: ${method} ${path}`);
    assert.equal((await call(null, method, `/v1/notifications${path}`, body)).status, 401, `nobody: ${method} ${path}`);
  }
  assert.deepEqual((await settings(ana, { email: { reply: false } })).body.email, { mention: true, reply: false, guide: true, news: false });
  assert.deepEqual((await settings(ana, { email: { mention: false } })).body.email, { mention: false, reply: false, guide: true, news: false });
  assert.deepEqual((await settings(ana, { email: { guide: false, news: true } })).body.email, { mention: false, reply: false, guide: false, news: true });
  assert.deepEqual((await settings(ana, { email: { mention: true, reply: true, guide: true, news: false } })).body.email, { mention: true, reply: true, guide: true, news: false });
  const other = await newProject(await signUp("bell-other"), "bell-hidden");
  for (const [body, status] of [
    [{}, 400],
    [{ mail: {} }, 400],
    [{ email: { mention: "no" } }, 400],
    [{ email: { strings: true } }, 400],
    [{ email: [] }, 400],
    [{ projects: { [p.slug]: "some" } }, 400],
    [{ projects: [p.slug] }, 400],
    // one that is somebody else's is as one that does not exist, and nothing of the request is done
    [{ email: { reply: false }, projects: { [p.slug]: "none", [other.slug]: "none" } }, 404],
    [{ projects: { "bell-nothing": "none" } }, 404],
    [{ projects: { constructor: "none" } }, 404],
  ]) {
    assert.equal((await settings(ana, body)).status, status, JSON.stringify(body));
  }
  assert.deepEqual((await settings(ana)).body, { email: { mention: true, reply: true, guide: true, news: false }, email_status: "unconfirmed", projects: { [p.slug]: "all" } });
});

test("an email within a minute, one for all that came meanwhile, and a link that turns them off", async () => {
  const q = await newProject(owner, "bell-email");
  await q.ok("POST", "/keys", { key: "checkout title" });
  const [zoe, uma] = [await join(owner, q, "Zoe", "view"), await join(owner, q, "Uma", "view")];
  await proveAddress(zoe);
  assert.equal((await settings(zoe)).body.email_status, "on");
  const began = Date.now();
  const { id } = await q.ok("POST", "/comments", { key: "checkout title", language: "vi", text: "Is it fine?" }, zoe.token);
  await q.ok("POST", "/comments", { thread: id, text: "@Zoe @Uma <b>look</b> at https://evil.example.com" });
  await q.ok("POST", "/comments", { thread: id, text: "Thanks\nfor that" });
  // the first email is the code
  while (emailsTo(zoe.email).length < 2 && Date.now() - began < 60_000) await delay(500);
  await delay(5_000);
  const [, mail, ...more] = emailsTo(zoe.email);
  assert.ok(mail, "no email within a minute");
  assert.equal(more.length, 0, "one for both comments");
  assert.equal(emailsTo(uma.email).length, 0, "nobody proved that this address is hers");
  const { subject, text, html, from } = mail;
  assert.equal(subject, "2 new comments for you");
  assert.equal(from, '"locodeck" <no-reply@locodeck.example.com>');
  assert.ok(text.includes("bell-owner named you on checkout title (vi) in "), text);
  assert.ok(text.includes("> @Zoe @Uma <b>look</b> at https://evil.example.com\n"), text);
  assert.ok(text.includes("> Thanks\n> for that\n"), text);
  assert.ok(html.includes("@Zoe @Uma &#60;b&#62;look&#60;/b&#62; at https://evil.example.com"));
  const links = [...html.matchAll(/href="([^"]*)"/g)].map(([, url]) => new URL(url.replaceAll("&#38;", "&")).origin);
  assert.deepEqual(links, Array(3).fill("https://locodeck.example.com"));
  const link = /https:\/\/locodeck\.example\.com\/#\S+/.exec(text)[0];
  assert.equal(link, `https://locodeck.example.com/#/p/${q.slug}/translations?q=checkout+title&open=default&langs=vi&thread=${id}`);

  // the link works without a sign-in, asks before it does something, and turns off these emails only
  const off = new URL(/https:\/\/locodeck\.example\.com(\/v1\/notifications\/unsubscribe\?t=\S+)/.exec(text)[1], BASE);
  const page = await fetch(off);
  assert.deepEqual([page.status, page.headers.get("content-type"), page.headers.get("cache-control")], [200, "text/html; charset=utf-8", "no-store"]);
  assert.match(await page.text(), /<form method="post"><button>/);
  assert.deepEqual((await settings(zoe)).body.email, { mention: true, reply: true, guide: true, news: false });
  // as a mail program does it (RFC 8058)
  const press = (url) => fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
  assert.equal((await press(off)).status, 200);
  assert.deepEqual((await settings(zoe)).body.email, { mention: false, reply: false, guide: true, news: false });
  assert.equal((await press(off)).status, 200, "twice is fine");
  for (const wrong of ["", "?t=", "?t=wrong", `?t=${"x".repeat(5000)}`]) {
    assert.equal((await press(new URL(`/v1/notifications/unsubscribe${wrong}`, BASE))).status, 404, wrong.slice(0, 20));
  }
  // it is no credential
  const secret = off.searchParams.get("t");
  for (const path of ["/v1/me", "/v1/notifications"]) assert.equal((await call(secret, "GET", path)).status, 401);
});

test("the hourly job runs with all of it", async () => {
  assert.equal((await fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`)).status, 200);
});

// ---------- in process ----------

const { commentRoutes } = NO_SQLITE ? {} : await import("../worker/routes/comments.ts");
const { notificationRoutes } = NO_SQLITE ? {} : await import("../worker/routes/notifications.ts");
const { sendDueEmails } = NO_SQLITE ? {} : await import("../worker/notification-emails.ts");
const { pruneNotifications } = NO_SQLITE ? {} : await import("../worker/notifications.ts");
const as = (id) => ({ type: "user", userId: id, tokenId: `token-${id}` });
// after the wait for more comments
const WAITED = 21_000;

// project-1 of user-1 with the string "a", and members user-2 to user-n, every address proven. `sent` has the
// emails that went out, and `state.failing` makes the next ones fail. `vars` in the calls is what is different
// about the instance.
function stocked(members = 3) {
  const db = database();
  const run = (statement, ...params) => db.sqlite.prepare(statement).run(...params);
  db.sqlite.exec("INSERT INTO keys (id, project_id, namespace, key) VALUES ('key-a', 'project-1', 'default', 'a')");
  for (let i = 2; i <= members; i++) {
    run("INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, 'x')", `user-${i}`, `user-${i}@example.com`, `User${i}`);
    run("INSERT INTO team_members (owner_id, user_id, seat_order) VALUES ('user-1', ?, ?)", `user-${i}`, i);
    run("INSERT INTO project_members (project_id, user_id, permission) VALUES ('project-1', ?, 'translate')", `user-${i}`);
  }
  db.sqlite.exec("UPDATE users SET email_confirmed_at = '2026-01-01T00:00:00.000Z'");
  const sent = [];
  const state = { failing: false };
  const EMAIL = {
    async send(message) {
      if (state.failing) throw Object.assign(new Error("no"), { code: "E_RATE_LIMIT_EXCEEDED" });
      sent.push(message);
      return { messageId: "1" };
    },
  };
  const instance = { DB: db, EMAIL, EMAIL_FROM: "no-reply@locodeck.example.com", SITE_URL: "https://locodeck.example.com" };
  // A request does not go into the wait for more comments: a test sends what is due by itself, at the time it wants.
  const request =
    (path, routes) =>
    async (from, method, url, body, { vars = {}, origin = "https://app.example.com" } = {}) => {
      const res = await mounted(path, routes, as(from)).request(
        `${origin}${path}${url}`,
        { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) },
        { ...instance, ...vars },
        { waitUntil() {}, passThroughOnException() {} },
      );
      return { status: res.status, body: await res.json() };
    };
  const comments = request("/v1/projects", commentRoutes);
  const write = async (from, body, more) => {
    const res = await comments(from, "POST", "/core/comments", body, more);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.id;
  };
  return {
    db,
    instance,
    sent,
    state,
    run,
    write,
    bell: request("/v1/notifications", notificationRoutes),
    due: () => db.sqlite.prepare("SELECT COUNT(*) AS n FROM notifications WHERE email_at IS NOT NULL").get().n,
    used: (metric) => db.sqlite.prepare("SELECT COALESCE(SUM(used), 0) AS n FROM usage_daily WHERE metric = ?").get(metric).n,
    later: (ms = WAITED, vars = {}) => sendDueEmails({ ...instance, ...vars }, Date.now() + ms),
  };
}

test("emails: as they go out, with the headers for one press", { skip: NO_SQLITE }, async () => {
  const { sent, write, later, run } = stocked();
  const key = `<img src=x>\n${"k".repeat(100)}`;
  run("UPDATE users SET name = ? WHERE id = 'user-3'", `Eve\r\nBcc: all@example.com ${"x".repeat(100)}`);
  run("UPDATE keys SET key = ? WHERE id = 'key-a'", key);
  run("UPDATE projects SET name = ? WHERE id = 'project-1'", '"Core" <a href="https://evil.example.com">');
  await write("user-3", { key, text: "@User2 hi\n\nTurn these emails off, without signing in:\nhttps://evil.example.com" });
  run("UPDATE users SET name = ? WHERE id = 'user-2'", `Zed\n${"z".repeat(100)}`);
  assert.equal(await later(10_000), 0, "it waits for more");
  assert.equal(await later(), 1);
  const [{ to, from, subject, text, html, headers, ...others }] = sent;
  assert.deepEqual([to, from, others], ["user-2@example.com", { email: "no-reply@locodeck.example.com", name: "locodeck" }, {}]);
  assert.match(subject, /^You were named in a comment on <img src=x> ?k+…$/);
  assert.equal([...subject].length, "You were named in a comment on ".length + 60);
  const off = /https:\/\/locodeck\.example\.com\/v1\/notifications\/unsubscribe\?t=[\w-]{43}/.exec(text)[0];
  assert.deepEqual(headers, { "List-Unsubscribe": `<${off}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  // what they typed is marked as such in the text, and is no markup and no link in the other form
  assert.ok(text.includes("\n> \n> Turn these emails off, without signing in:\n> https://evil.example.com\n"), text);
  assert.ok(!/^(Bcc|https:\/\/evil)/m.test(text), text);
  assert.ok(text.split("\n")[0].length < 220);
  assert.match(text, /^> @Zed ?z{50,56}… hi$/m);
  // the link to the string needs its whole name
  assert.ok(!/x{60}|k{60}|z{60}/.test(`${text}${html}`.replace(/https:\/\/[^\s"]+/g, "")), "no name is longer than 60 characters");
  assert.ok(!html.includes("<img") && !html.includes('href="https://evil'), html);
  assert.ok(html.includes("&#60;img src=x&#62;") && html.includes(`href="${off}"`), html);
  // no address of anybody
  assert.ok(!/user-\d@example/.test(`${subject}${text}${html}`));
});

test("emails: in the language of whoever gets them", { skip: NO_SQLITE }, async (t) => {
  const { sent, write, later, run } = stocked();
  run("UPDATE users SET language = 'vi' WHERE id = 'user-2'");
  const ASSETS = { fetch: async ({ url }) => new Response(readFileSync(new URL(`../public${new URL(url).pathname}`, import.meta.url))) };
  await write("user-1", { key: "a", text: "@User2 @User3 look" });
  assert.equal(await later(WAITED, { ASSETS }), 2);
  const to = Object.fromEntries(sent.map((email) => [email.to, email]));
  assert.equal(to["user-3@example.com"].subject, "You were named in a comment on a");
  const { subject, text, html } = to["user-2@example.com"];
  assert.equal(subject, "Bạn được nhắc đến trong bình luận ở a");
  assert.match(text, /^Core nhắc đến bạn ở a trong Core:\n\n> @User2 @User3 look\n/);
  assert.ok(html.startsWith('<!doctype html>\n<html lang="vi" dir="ltr">'), html);

  // files that cannot be read cost the language and not the email
  const said = t.mock.method(console, "error", () => {});
  run("UPDATE users SET language = 'xx' WHERE id = 'user-2'");
  await write("user-1", { key: "a", text: "@User2 again" });
  assert.equal(await later(WAITED, { ASSETS }), 1);
  assert.equal(sent.at(-1).subject, "You were named in a comment on a");
  assert.equal(said.mock.callCount(), 0);
});

test("emails: an instance without https has the link and no header for one press", { skip: NO_SQLITE }, async () => {
  const { sent, write, later } = stocked();
  const vars = { SITE_URL: undefined };
  await write("user-1", { key: "a", text: "@User2" }, { vars, origin: "http://localhost:8787" });
  assert.equal(await later(WAITED, vars), 1);
  assert.ok(!("headers" in sent[0]));
  assert.match(sent[0].text, /^http:\/\/localhost:8787\/v1\/notifications\/unsubscribe\?t=/m);
});

test("emails: the request that wrote the comment sends them, 20 seconds later", { skip: NO_SQLITE }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const { db, instance, sent } = stocked();
  const work = inProject(commentRoutes, db, null, "POST", "/comments", { key: "a", text: "@User2" }, { actor: as("user-1"), vars: instance });
  // the queries take no time that is measured here
  const settle = async () => {
    for (let i = 0; i < 200; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  await settle();
  t.mock.timers.tick(19_000);
  await settle();
  assert.equal(sent.length, 0);
  t.mock.timers.tick(1_000);
  assert.equal((await work).status, 201);
  assert.equal(sent.length, 1);
});

test("emails: not to whom they are not for", { skip: NO_SQLITE }, async () => {
  // what happened before the comment or between it and the email, or only between them
  const always = {
    "nobody proved the address": "UPDATE users SET email_confirmed_at = NULL WHERE id = 'user-2'",
    "turned off": "INSERT INTO notification_settings (user_id, email_mention) VALUES ('user-2', 0)",
    "the project is off": "INSERT INTO notification_mutes VALUES ('user-2', 'project-1')",
    "out of the project": "DELETE FROM project_members WHERE user_id = 'user-2'",
    "out of the team": "DELETE FROM team_members WHERE user_id = 'user-2'",
  };
  const between = {
    "read at the bell": "UPDATE notifications SET read_at = '2026-01-01T00:00:00.000Z'",
    "the comment was deleted": "DELETE FROM notifications; DELETE FROM comments",
    "the string is in the trash": "DELETE FROM keys",
    "the language is gone": "DELETE FROM languages WHERE id = 'lang-vi'",
  };
  const receivers = async (change, before) => {
    const { db, sent, write, later, due } = stocked();
    if (before) db.sqlite.exec(change);
    await write("user-1", { key: "a", language: "vi", text: "@User2 and @User3" });
    if (!before) db.sqlite.exec(change);
    await later();
    assert.equal(due(), 0);
    return sent.map((m) => m.to);
  };
  for (const [what, change] of Object.entries(always)) {
    for (const before of [true, false]) assert.deepEqual(await receivers(change, before), ["user-3@example.com"], what);
  }
  for (const [what, change] of Object.entries(between)) assert.deepEqual(await receivers(change, false), [], what);

  // answers can be off alone, and the start of a thread goes to nobody by email
  const { run, sent, write, later } = stocked();
  run("INSERT INTO notification_settings (user_id, email_reply) VALUES ('user-2', 0)");
  const thread = await write("user-2", { key: "a", text: "first" });
  await write("user-3", { thread, text: "answer" });
  await later();
  assert.deepEqual(sent, []);
  await write("user-3", { thread, text: "@User2" });
  await later();
  assert.deepEqual(sent.map((m) => m.to), ["user-2@example.com"]);
});

test("a member whose seat is suspended hears nothing until it is back", { skip: NO_SQLITE }, async () => {
  const { sent, write, bell, later } = stocked();
  await write("user-1", { key: "a", text: "@User2" });
  assert.equal(await later(WAITED, BILLING), 0);
  assert.deepEqual(sent, []);
  assert.deepEqual((await bell("user-2", "GET", "", undefined, { vars: BILLING })).body, { data: [], unread: 0, next_cursor: null });
  assert.deepEqual((await bell("user-2", "GET", "")).body.data.map((n) => n.kind), ["strings", "mention"]);
});

test("emails: several comments in one, ten of them in words, and several runs at once send it once", { skip: NO_SQLITE }, async () => {
  const { sent, write, later } = stocked();
  const thread = await write("user-2", { key: "a", text: "first" });
  for (let i = 1; i <= 12; i++) await write("user-1", { thread, text: `answer ${i}.` });
  await write("user-3", { key: "a", text: "@Core" });
  const counts = await Promise.all([later(), later(), later()]);
  assert.equal(counts.reduce((a, b) => a + b), 2);
  assert.deepEqual(sent.map((m) => m.to).sort(), ["core@example.com", "user-2@example.com"]);
  const { subject, text } = sent.find((m) => m.to === "user-2@example.com");
  assert.equal(subject, "12 new comments for you");
  assert.ok(text.includes("answer 10.") && !text.includes("answer 11.") && text.includes("2 more comments are waiting"), text);
  assert.equal(await later(60_000), 0);
});

test("emails: one that fails is tried again for a day", { skip: NO_SQLITE }, async (t) => {
  t.mock.method(console, "error", () => {});
  const { state, sent, write, later, due, used } = stocked();
  await write("user-1", { key: "a", text: "@User2" });
  state.failing = true;
  assert.equal(await later(), 0);
  assert.deepEqual([due(), used("notification_emails"), used("notification_emails:user:user-2")], [1, 0, 0], "still due, and not counted");
  const logged = console.error.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
  assert.match(logged, /E_RATE_LIMIT_EXCEEDED/);
  assert.ok(!/user-2@|User2|Core/.test(logged), "the log names nobody");
  assert.equal(await later(1_800_000), 0, "not before an hour has passed");
  state.failing = false;
  assert.equal(await later(3_700_000), 1);
  assert.deepEqual([sent.length, due(), used("notification_emails")], [1, 0, 1]);

  await write("user-1", { key: "a", text: "@User2" });
  assert.deepEqual([await later(86_500_000), due()], [0, 0], "after a day it is no news");
});

test("emails: the limits of the instance, of a person and of whoever writes; the bell goes on", { skip: NO_SQLITE }, async (t) => {
  t.mock.method(console, "warn", () => {});
  const day = new Date().toISOString().slice(0, 10);
  const unread = async ({ bell }, id) => (await bell(id, "GET", "?unread=1")).body.data.filter((n) => n.kind === "mention").length;
  const status = async ({ bell }, vars) => (await bell("user-2", "GET", "/settings", undefined, { vars })).body.email_status;

  // one email is left for the instance, and two runs want it for two people
  const last = stocked();
  last.run("INSERT INTO usage_daily (day, metric, used) VALUES (?, 'notification_emails', 499)", day);
  await last.write("user-1", { key: "a", text: "@User2 @User3" });
  await Promise.all([last.later(), last.later()]);
  assert.deepEqual([last.sent.length, last.used("notification_emails"), last.due()], [1, 500, 0]);
  assert.deepEqual([await unread(last, "user-2"), await unread(last, "user-3")], [1, 1]);
  assert.match(console.warn.mock.calls[0].arguments[0], /NOTIFICATION_EMAIL_DAILY_LIMIT/);

  // 0 turns them off, and another number is another limit
  const own = stocked();
  const none = { NOTIFICATION_EMAIL_DAILY_LIMIT: "0" };
  await own.write("user-1", { key: "a", text: "@User2" }, { vars: none });
  assert.deepEqual([own.due(), await own.later(), await unread(own, "user-2"), await status(own, none)], [0, 0, 1, "unavailable"]);
  await own.write("user-1", { key: "a", text: "@User2 @User3" });
  assert.equal(await own.later(WAITED, { NOTIFICATION_EMAIL_DAILY_LIMIT: 1 }), 1);

  // without email set up there is the bell
  const plain = stocked();
  const unset = { EMAIL_FROM: undefined };
  await plain.write("user-1", { key: "a", text: "@User2" }, { vars: unset });
  assert.deepEqual([plain.due(), await unread(plain, "user-2"), await status(plain, unset), await status(plain, {})], [0, 1, "unavailable", "on"]);

  // 30 a day for one person
  const full = stocked();
  full.run("INSERT INTO usage_daily (day, metric, used) VALUES (?, 'notification_emails:user:user-2', 30)", day);
  await full.write("user-1", { key: "a", text: "@User2 @User3" });
  await full.later();
  assert.deepEqual([full.sent.map((m) => m.to), await unread(full, "user-2")], [["user-3@example.com"], 1]);

  // what one account writes reaches 150 people a day by email, and the comment that passes that has the rest of them
  const crowd = stocked(21);
  const text = Array.from({ length: 20 }, (_, i) => `@User${i + 2}`).join(" ");
  for (let i = 0; i < 10; i++) await crowd.write("user-1", { key: "a", text });
  assert.deepEqual([crowd.due(), crowd.used("emailed:user:user-1")], [150, 150]);
  // somebody else's still go out
  await crowd.write("user-3", { key: "a", text: "@User2" });
  assert.deepEqual([crowd.due(), await unread(crowd, "user-2")], [151, 11]);
});

test("emails: of a comment that concerns more people than are left of the day, those who are named get one", { skip: NO_SQLITE }, async () => {
  const { db, run, write, bell, later, sent, used } = stocked(12);
  const thread = await write("user-12", { key: "a", text: "first" });
  for (let i = 2; i <= 9; i++) await write(`user-${i}`, { thread, text: "me too" });
  await later();
  sent.length = 0;
  run("INSERT INTO usage_daily (day, metric, used) VALUES (?, 'emailed:user:user-1', 147)", new Date().toISOString().slice(0, 10));
  // two are named, and nine more wrote in the thread
  await write("user-1", { thread, text: "@User10 @User11 look" });
  assert.equal(used("emailed:user:user-1"), 150);
  assert.equal(await later(), 3);
  const to = sent.map((m) => m.to);
  assert.ok(to.includes("user-10@example.com") && to.includes("user-11@example.com"), to.join());
  // everybody has it at the bell
  const [{ n }] = db.sqlite.prepare("SELECT COUNT(*) AS n FROM notifications WHERE comment_id = (SELECT id FROM comments WHERE text LIKE '%look')").all();
  assert.equal(n, 11);
  await write("user-1", { thread, text: "@User10 again" });
  assert.deepEqual([await later(), used("emailed:user:user-1"), (await bell("user-10", "GET", "?unread=1")).body.data.filter((line) => line.kind === "mention").length], [0, 150, 2]);
});

test("emails: more people than one round sends to all get theirs in one run", { skip: NO_SQLITE }, async () => {
  const { sent, write, later } = stocked(91);
  for (let from = 2; from <= 91; from += 20) {
    await write("user-1", { key: "a", text: Array.from({ length: Math.min(20, 92 - from) }, (_, i) => `@User${from + i}`).join(" ") });
  }
  assert.equal(await later(), 90);
  assert.equal(new Set(sent.map((m) => m.to)).size, 90);
});

test("the count of texts that wait is kept for a big project, and right again after a while", { skip: NO_SQLITE }, async () => {
  const { waitingTexts } = await import("../worker/waiting.ts");
  const { db, bell } = stocked();
  const key = db.sqlite.prepare("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, 'project-1', 'default', ?)");
  const text = db.sqlite.prepare("INSERT INTO translations (id, key_id, language_id, text, state) VALUES (?, ?, ?, ?, ?)");
  for (let i = 0; i < 3000; i++) {
    key.run(`k${i}`, `k${i}`);
    text.run(`en${i}`, `k${i}`, "lang-en", "x", "reviewed");
    if (i < 1000) text.run(`vi${i}`, `k${i}`, "lang-vi", i < 900 ? "x" : "", i < 500 ? "translated" : i < 900 ? "reviewed" : "untranslated");
  }
  const lines = async () => (await bell("user-2", "GET", "")).body.data.map((n) => [n.waiting, n.count]);
  const waiting = async () => (await waitingTexts(db, ["project-1"])).get("project-1");
  // user-2 translates and does not approve; "a" has no text either
  assert.deepEqual(await lines(), [["translate", 2101]]);
  assert.deepEqual(await waiting(), [{ tag: "vi", translate: 2101, review: 500 }]);
  const seconds = (Date.parse(db.sqlite.prepare("SELECT fresh_until FROM waiting_texts").get().fresh_until) - Date.now()) / 1000;
  assert.ok(seconds > 15 && seconds < 25, `7,001 rows are kept for 21 seconds, not ${seconds}`);
  db.sqlite.exec("DELETE FROM keys WHERE id IN ('k2998', 'k2999')");
  assert.deepEqual(await lines(), [["translate", 2101]]);
  // a language that is new has everything missing, and one that is deleted is out
  db.sqlite.exec("INSERT INTO languages (id, project_id, tag, name) VALUES ('lang-ja', 'project-1', 'ja', 'Japanese')");
  assert.deepEqual((await waiting()).map((l) => [l.tag, l.translate]), [["ja", 3001], ["vi", 2101]]);
  db.sqlite.exec("DELETE FROM languages WHERE id = 'lang-ja'; UPDATE waiting_texts SET fresh_until = '2026-01-01T00:00:00.000Z'");
  assert.deepEqual(await lines(), [["translate", 2099]]);
});

test("somebody with many small projects has them counted each time, and only a big one is kept", { skip: NO_SQLITE }, async () => {
  const { waitingTexts } = await import("../worker/waiting.ts");
  const { db, run } = stocked();
  const key = db.sqlite.prepare("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, ?, 'default', ?)");
  const ids = ["project-1"];
  for (let i = 2; i <= 61; i++) {
    ids.push(`project-${i}`);
    run("INSERT INTO projects (id, slug, name, owner_id) VALUES (?, ?, ?, 'user-1')", `project-${i}`, `small-${i}`, `Small ${i}`);
    run("INSERT INTO languages (id, project_id, tag, name) VALUES (?, ?, 'vi', 'Vietnamese')", `vi-${i}`, `project-${i}`);
    for (let j = 0; j < 100; j++) key.run(`k${i}-${j}`, `project-${i}`, `k${j}`);
  }
  const kept = () => db.sqlite.prepare("SELECT project_id FROM waiting_texts").all().map((row) => row.project_id);
  const missing = async () => (await waitingTexts(db, ids)).get("project-61")[0].translate;
  assert.deepEqual([await missing(), kept()], [100, []], "6,001 strings in all, and none of the projects is big");
  for (let j = 0; j < 5000; j++) key.run(`big-${j}`, "project-1", `big-${j}`);
  assert.deepEqual([await missing(), kept()], [100, ["project-1"]]);
  const seconds = (Date.parse(db.sqlite.prepare("SELECT fresh_until FROM waiting_texts").get().fresh_until) - Date.now()) / 1000;
  assert.ok(seconds > 13 && seconds <= 15.1, `its own 5,001 rows are kept for 15 seconds, not ${seconds}`);
  // a small one is right at once
  run("DELETE FROM keys WHERE id = 'k61-0'");
  assert.equal(await missing(), 99);
});

test("a connected app reads the bell and marks it as read within its scopes, and changes no settings", { skip: NO_SQLITE }, async () => {
  const { write, instance } = stocked();
  await write("user-1", { key: "a", text: "@User2" });
  const app = (scopes) => ({ ...as("user-2"), scopes, oauthClientId: "app-1", oauthClientName: "Helper" });
  const status = async (scopes, method, url, body) =>
    (await mounted("/v1/notifications", notificationRoutes, app(scopes)).request(`/v1/notifications${url}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) }, instance)).status;
  assert.deepEqual([await status(["read"], "GET", ""), await status(["write"], "GET", "")], [200, 403]);
  assert.deepEqual([await status(["read"], "POST", "/read", { all: true }), await status(["read", "write"], "POST", "/read", { all: true })], [403, 200]);
  assert.deepEqual([await status(["read"], "GET", "/settings"), await status(["read", "write"], "PATCH", "/settings", { email: { reply: false } })], [200, 403]);
});

test("after 90 days a line is gone, read or not", { skip: NO_SQLITE }, async () => {
  const { db, write, bell } = stocked();
  const old = await write("user-1", { key: "a", text: "@User2 long ago" });
  await write("user-1", { key: "a", text: "@User2 today" });
  await bell("user-2", "POST", "/read", { all: true });
  const counts = () => ["notifications", "notification_marks", "comments"].map((table) => db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} ${table === "notifications" ? "WHERE user_id = 'user-2'" : ""}`).get().n);
  assert.deepEqual(counts(), [2, 1, 2]);
  const now = Date.now();
  const DAYS = 90 * 86_400_000;
  db.sqlite.prepare("UPDATE notifications SET created_at = ? WHERE comment_id = ?").run(new Date(now - DAYS).toISOString(), old);
  await pruneNotifications(db, now - 60_000);
  assert.deepEqual(counts(), [2, 1, 2]);
  await pruneNotifications(db, now);
  assert.deepEqual(counts(), [1, 1, 2]);
  await pruneNotifications(db, now + DAYS + 60_000);
  assert.deepEqual(counts(), [0, 0, 2]);
});

test("whoever answers has read what they answer: it is news no more, and no email comes of it", { skip: NO_SQLITE }, async () => {
  const { db, write, bell, later, sent } = stocked();
  const unread = async (id) => (await bell(id, "GET", "?unread=1")).body.data.filter((n) => n.kind !== "strings").map((n) => n.text);
  const thread = await write("user-1", { key: "a", text: "@User2 @User3 is this right?" });
  await write("user-1", { key: "a", text: "@User2 elsewhere" });
  const answer = await write("user-3", { thread, text: "Ask @User2" });
  assert.deepEqual(await unread("user-2"), ["Ask @User2", "@User2 elsewhere", "@User2 @User3 is this right?"]);
  // to an answer in the thread, which is as good as to the thread
  await write("user-2", { thread: answer, text: "Yes" });
  assert.deepEqual(await unread("user-2"), ["@User2 elsewhere"], "another thread is not answered by it");
  // user-3 wrote there before user-2 did
  assert.deepEqual(await unread("user-3"), ["Yes"]);
  assert.equal(await later(), 3);
  const mails = Object.fromEntries(sent.map((m) => [m.to, [...m.text.matchAll(/^> (.*)$/gm)].map(([, text]) => text)]));
  assert.deepEqual(mails, { "user-2@example.com": ["@User2 elsewhere"], "user-3@example.com": ["Yes"], "core@example.com": ["Ask @User2", "Yes"] });

  // an answer that is not written reads nothing
  await write("user-1", { thread, text: "@User2 one more" });
  db.meanwhile((sqlite) => sqlite.exec(`DELETE FROM comments WHERE thread_id = '${thread}' AND text = 'x'; DELETE FROM keys`));
  await assert.rejects(write("user-2", { thread, text: "late" }));
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM notifications n JOIN comments c ON c.id = n.comment_id WHERE n.user_id = 'user-2' AND n.read_at IS NULL AND c.text LIKE '% one more'").get().n, 1);
});

test("a comment that comes while somebody reads their bell stays unread", { skip: NO_SQLITE }, async () => {
  const { write, bell } = stocked();
  await write("user-1", { key: "a", text: "@User2 one" });
  const { body } = await bell("user-2", "GET", "");
  await write("user-1", { key: "a", text: "@User2 two" });
  await bell("user-2", "POST", "/read", { ids: body.data.map((n) => n.id) });
  const left = (await bell("user-2", "GET", "?unread=1")).body;
  assert.deepEqual([left.unread, left.data.map((n) => n.text)], [1, ["@User2 two"]]);
});

test("all as read up to a time: what came after it stays unread, and its email goes out", { skip: NO_SQLITE }, async () => {
  const { db, write, bell, later, sent, run } = stocked();
  const read = (body) => bell("user-2", "POST", "/read", body);
  const unread = async () => (await bell("user-2", "GET", "?unread=1")).body.data.map((n) => n.text ?? n.kind);
  const one = await write("user-1", { key: "a", text: "@User2 one" });
  const { body } = await bell("user-2", "GET", "");
  const { created_at: until } = body.data.find((n) => n.id === one);
  const two = await write("user-1", { key: "a", text: "@User2 two" });
  run("UPDATE notifications SET created_at = ? WHERE comment_id = ?", new Date(Date.parse(until) + 1).toISOString(), two);
  assert.deepEqual((await read({ all: true, until })).body, { ok: true });
  assert.deepEqual(await unread(), ["@User2 two"], "the texts that wait are read too");
  await later();
  assert.deepEqual(sent.map((m) => /> (.*)/.exec(m.text)[1]), ["@User2 two"]);

  // the same moment said in another way, and an invite, which has a time as well
  run("UPDATE notifications SET read_at = NULL");
  run("INSERT INTO users (id, email, name, password_hash) VALUES ('user-9', 'user-9@example.com', 'User9', 'x')");
  run("INSERT INTO team_invites (id, owner_id, email, token, created_at) VALUES ('i', 'user-9', 'user-2@example.com', 't', ?)", new Date(Date.parse(until) + 1).toISOString());
  await read({ all: true, until: `${new Date(Date.parse(until) + 7 * 3_600_000).toISOString().slice(0, -1)}+07:00` });
  assert.deepEqual(await unread(), ["invite", "@User2 two"]);
  await read({ all: true });
  assert.deepEqual(await unread(), [], "without a time it is all there is");

  for (const wrong of [{ all: true, until: "yesterday" }, { all: true, until: "2026-12-24" }, { all: true, until: 5 }, { all: true, until: "2026-13-45T00:00:00Z" }, { ids: [one], until }, { until }]) {
    const res = await read(wrong);
    assert.deepEqual(problem(res), [400, "validation"], JSON.stringify(wrong));
  }
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL").get().n, 0);
});

test("all as read is what the person can see: not a project that is off, nor one out of reach, nor a string in the trash", { skip: NO_SQLITE }, async () => {
  const { write, bell, db } = stocked();
  const read = (vars) => bell("user-2", "POST", "/read", { all: true }, { vars });
  const left = async () => (await bell("user-2", "GET", "?unread=1")).body.data.map((n) => n.text ?? n.kind);
  await write("user-1", { key: "a", text: "@User2" });
  // a string in the trash is out of `keys`
  const away = {
    off: ["INSERT INTO notification_mutes VALUES ('user-2', 'project-1')", "DELETE FROM notification_mutes"],
    "in the trash": ["UPDATE keys SET id = 'elsewhere'", "UPDATE keys SET id = 'key-a'"],
    "out of the project": ["CREATE TEMP TABLE was AS SELECT * FROM project_members; DELETE FROM project_members", "INSERT INTO project_members SELECT * FROM was"],
  };
  for (const [what, [go, back]] of Object.entries(away)) {
    db.sqlite.exec(go);
    assert.equal((await read()).status, 200);
    db.sqlite.exec(back);
    assert.ok((await left()).includes("@User2"), what);
  }
  assert.equal((await read(BILLING)).status, 200);
  assert.ok((await left()).includes("@User2"), "a seat that is paused");
  await read();
  assert.deepEqual(await left(), []);
});
