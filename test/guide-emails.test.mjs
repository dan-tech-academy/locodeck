// Emails that help somebody start (worker/guide-emails.ts) and the summary for whoever runs the instance
// (worker/summary.ts). Most of it in process (test/sqlite-d1.mjs), where the clock can be moved and an email can
// fail to go out; the last test has the jobs of the server send them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { d1 } from "./local-d1.mjs";
import { emailsTo, waitForEmails } from "./local-emails.mjs";
import { BILLING, NO_SQLITE, database, mounted } from "./sqlite-d1.mjs";
import { BASE, signUp } from "./strings-api.mjs";

const { sendGuideEmails } = NO_SQLITE ? {} : await import("../worker/guide-emails.ts");
const { sendSummary } = NO_SQLITE ? {} : await import("../worker/summary.ts");
const { notificationRoutes } = NO_SQLITE ? {} : await import("../worker/routes/notifications.ts");
const { forgetNotificationsOf } = NO_SQLITE ? {} : await import("../worker/notifications.ts");
const { deleteProjects, deleteTrashed, emptyTrash } = NO_SQLITE ? {} : await import("../worker/deletion.ts");
const { bulkRoutes } = NO_SQLITE ? {} : await import("../worker/routes/bulk.ts");
const { catalogRoutes } = NO_SQLITE ? {} : await import("../worker/routes/catalog.ts");

const SINCE = Date.parse("2027-01-04T00:00:00Z");
const MORNING = Date.parse("2027-01-05T01:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const ASSETS = { fetch: async ({ url }) => new Response(readFileSync(new URL(`../public${new URL(url).pathname}`, import.meta.url))) };

// An instance that began to send them at SINCE. user-1 of the database and its project are older. `sent` has the
// emails that went out, and `state.failing` the code that the next ones fail with.
function instance(vars = {}) {
  const db = database();
  const run = (statement, ...params) => Number(db.sqlite.prepare(statement).run(...params).changes);
  const all = (statement, ...params) => db.sqlite.prepare(statement).all(...params).map((row) => ({ ...row }));
  run("UPDATE users SET created_at = ?, email_confirmed_at = ?", iso(SINCE - 30 * DAY), iso(SINCE - 30 * DAY));
  const sent = [];
  const state = { failing: null };
  const env = {
    DB: db,
    ASSETS,
    EMAIL: {
      async send(message) {
        if (state.failing) throw Object.assign(new Error("no"), typeof state.failing === "string" ? { code: state.failing } : state.failing);
        sent.push(message);
        return { messageId: "1" };
      },
    },
    EMAIL_FROM: "no-reply@locodeck.example.com",
    GUIDE_EMAIL_FROM: "hello@mail.locodeck.example.com",
    GUIDE_EMAILS_SINCE: iso(SINCE),
    GUIDE_EMAIL_NAME: "Kim",
    SITE_URL: "https://locodeck.example.com",
    SITE_OPERATOR: "Ana Example",
    SITE_CONTACT: "hello@locodeck.example.com",
    ...vars,
  };
  // somebody Google or GitHub vouched for, unless `password` or `confirmed` say something else
  const join = (id, at = SINCE, { email = `${id}@gmail.com`, password = "", confirmed = null, language = null } = {}) => {
    run("INSERT INTO users (id, email, name, password_hash, email_confirmed_at, language, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, email, id, password, confirmed, language, iso(at));
    return id;
  };
  const project = (owner, at = SINCE, { slug = `${owner}-app`, name = slug } = {}) => {
    run("INSERT INTO projects (id, slug, name, owner_id, created_at) VALUES (?, ?, ?, ?, ?)", slug, slug, name, owner, iso(at));
    run("INSERT INTO languages (id, project_id, tag, name, is_base) VALUES (?, ?, 'en', 'English', 1), (?, ?, 'vi', 'Vietnamese', 0)", `${slug}-en`, slug, `${slug}-vi`, slug);
    return slug;
  };
  const strings = (slug, n, at = SINCE, words = null) => {
    for (let i = 0; i < n; i++) {
      run("INSERT INTO keys (id, project_id, key, created_at) VALUES (?, ?, ?, ?)", `${slug}-${i}`, slug, `k${i}`, iso(at));
      run("INSERT INTO translations (id, key_id, language_id, text, words) VALUES (?, ?, ?, 'Hello you', ?)", `${slug}-${i}-en`, `${slug}-${i}`, `${slug}-en`, words);
    }
  };
  const translate = (slug) => run("INSERT INTO translations (id, key_id, language_id, text) VALUES (?, ?, ?, 'Chào bạn')", `${slug}-0-vi`, `${slug}-0`, `${slug}-vi`);
  return {
    env,
    db,
    sent,
    state,
    run,
    all,
    join,
    project,
    strings,
    translate,
    at: (ms, more = {}) => sendGuideEmails({ ...env, ...more }, SINCE + ms),
    // who got what since the last look
    got: () => sent.splice(0).map(({ to, subject }) => [to.split("@")[0], subject]).sort(),
    page: async (method, query) => {
      const res = await mounted("/v1/notifications", notificationRoutes, null).request(`https://locodeck.example.com/v1/notifications/unsubscribe${query}`, { method }, env);
      return { status: res.status, text: await res.text() };
    },
  };
}
const START = (project) => `${project} is waiting for its first line`;
const NEW = "Start with one line of your app";
const STUCK = "What made you stop?";

test("one email a day at most, each once, and a question at the end", { skip: NO_SQLITE }, async () => {
  const { join, project, at, got } = instance();
  project(join("ana"));
  join("ben");
  assert.equal(await at(DAY - 1), 0, "not on the first day");
  assert.equal(await at(DAY), 2);
  assert.deepEqual(got(), [["ana", START("ana-app")], ["ben", NEW]]);
  for (let hour = 25; hour < 7 * 24; hour++) assert.equal(await at(hour * HOUR), 0, `hour ${hour}`);
  assert.equal(await at(7 * DAY), 2);
  assert.deepEqual(got(), [["ana", STUCK], ["ben", STUCK]]);
  for (let day = 8; day < 30; day++) assert.equal(await at(day * DAY), 0, `day ${day}`);
});

test("strings without a translation, and the last email is the last", { skip: NO_SQLITE }, async () => {
  const { join, project, strings, translate, at, got } = instance();
  strings(project(join("ana")), 3);
  const [ben, cam, dan, eve] = ["ben", "cam", "dan", "eve"].map((id) => project(join(id)));
  strings(dan, 1);
  translate(dan);
  assert.equal(await at(DAY), 4);
  assert.deepEqual(got(), [["ana", "3 strings are in. Now pick a language"], ["ben", START("ben-app")], ["cam", START("cam-app")], ["eve", START("eve-app")]]);
  // strings on the third day, which eve has translated too
  strings(ben, 1, SINCE + 2 * DAY);
  strings(eve, 1, SINCE + 2 * DAY);
  translate(eve);
  assert.equal(await at(3 * DAY - 1), 0, "a day after the first string");
  assert.equal(await at(3 * DAY), 1);
  assert.deepEqual(got(), [["ben", "1 string is in. Now pick a language"]]);
  assert.equal(await at(7 * DAY), 1);
  assert.deepEqual(got(), [["cam", STUCK]]);
  strings(cam, 1, SINCE + 8 * DAY);
  for (let day = 8; day < 15; day++) assert.equal(await at(day * DAY), 0, `day ${day}`);
});

test("who gets none", { skip: NO_SQLITE }, async () => {
  const { run, join, project, strings, at, got } = instance();
  join("before", SINCE - 1);
  join("unproven", SINCE, { password: "x" });
  join("off");
  run("INSERT INTO notification_settings (user_id, guide_off_at) VALUES ('off', ?)", iso(SINCE));
  join("member");
  run("INSERT INTO team_members (owner_id, user_id, seat_order) VALUES ('user-1', 'member', 1)");
  // a project made an hour ago, and strings that are in the trash
  project(join("busy"), SINCE + DAY - HOUR);
  const slug = project(join("tidy"));
  run("INSERT INTO trashed_keys (id, project_id, namespace, key, created_at, deleted_at, actor_type) VALUES ('t', ?, 'default', 'a', ?, ?, 'user')", slug, iso(SINCE), iso(SINCE));
  assert.equal(await at(DAY), 0);
  for (const unset of [{ GUIDE_EMAIL_FROM: undefined }, { GUIDE_EMAILS_SINCE: undefined }, { GUIDE_EMAILS_SINCE: "1" }, { GUIDE_EMAILS_SINCE: "4 Jan" }, { GUIDE_EMAILS_SINCE: "1/4/2027" }, { GUIDE_EMAILS_SINCE: "2027-13-04" }, { SITE_URL: undefined }, { EMAIL: undefined }, { GUIDE_EMAIL_DAILY_LIMIT: "0" }]) {
    assert.equal(await at(2 * DAY, unset), 0, JSON.stringify(unset));
  }
  // the day where the clock is ahead of UTC, and the ways to write a time
  for (const [since, n] of [["2027-01-04T07:00:00+07:00", 1], [" 2027-01-04 ", 1], ["2027-01-04t00:00z", 1], ["2027-01-04T00:00:00.001Z", 0], ["2027-01-04T00:00:00-01:00", 0]]) {
    const one = instance({ GUIDE_EMAILS_SINCE: since });
    one.join("ana");
    assert.equal(await one.at(DAY), n, since);
  }
  // the address is proven later, with a code or a link that sets the password
  run("UPDATE users SET email_confirmed_at = ? WHERE id = 'unproven'", iso(SINCE));
  assert.equal(await at(2 * DAY), 2);
  assert.deepEqual(got(), [["busy", START("busy-app")], ["unproven", NEW]]);
  // the last one needs somebody who signs it
  assert.equal(await at(7 * DAY, { GUIDE_EMAIL_NAME: " " }), 0);
  assert.equal(await at(7 * DAY), 2);
  // not after two weeks
  strings(project(join("late")), 1);
  assert.equal(await at(14 * DAY), 0);
});

test("what the emails say, and where they lead", { skip: NO_SQLITE }, async () => {
  const { sent, run, join, project, strings, at } = instance();
  project(join("ana"), SINCE, { slug: "old-app" });
  project("ana", SINCE + HOUR, { slug: "shop", name: `<b>Shop</b>\n${"x".repeat(80)}` });
  strings(project(join("ben", SINCE, { language: "vi" })), 2, SINCE, 2);
  join("cam", SINCE, { language: "vi" });
  run("INSERT INTO notification_settings (user_id, unsubscribe) VALUES ('ben', 'a-secret-it-had')");
  assert.equal(await at(2 * DAY), 3);
  const to = (id) => sent.find((email) => email.to === `${id}@gmail.com`);
  for (const email of sent) {
    assert.deepEqual(email.from, { email: "hello@mail.locodeck.example.com", name: "locodeck" });
    assert.equal(email.replyTo, "hello@locodeck.example.com");
    const [off] = /https:\/\/locodeck\.example\.com\/v1\/notifications\/unsubscribe\?emails=guide&t=[\w-]+/.exec(email.text);
    assert.deepEqual(email.headers, { "List-Unsubscribe": `<${off}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    assert.ok(email.html.includes(`href="${off.replace("&", "&#38;")}"`), email.html);
    assert.doesNotMatch(`${email.subject}${email.text}${email.html}`, /\$|gmail/, "no price and no address");
  }
  // the newest project, whose name is one line, not long and no markup
  const ana = to("ana");
  assert.match(ana.subject, /^<b>Shop<\/b> ?x+… is waiting for its first line$/);
  assert.ok(ana.text.includes("\nhttps://locodeck.example.com/#/p/shop\n"), ana.text);
  assert.ok(!ana.html.includes("<b>") && ana.html.includes("&#60;b&#62;Shop"), ana.html);
  assert.match(ana.text, /You get this because you just joined locodeck\. Turn off getting-started emails:\nhttps/);
  const ben = to("ben");
  assert.ok(ben.html.startsWith('<!doctype html>\n<html lang="vi"'), ben.html);
  assert.equal(ben.subject, "2 chuỗi đã vào, giờ chọn ngôn ngữ");
  assert.ok(ben.text.includes("Cứ dịch thử một phần trước, chẳng hạn một màn hình."), "no credits where none are sold");
  assert.ok(ben.text.includes("unsubscribe?emails=guide&t=a-secret-it-had\n"), ben.text);
  assert.ok(to("cam").text.includes("Tạo project:\nhttps://locodeck.example.com/#/projects/new\n"), to("cam").text);

  sent.length = 0;
  assert.equal(await at(7 * DAY), 2);
  assert.equal(to("cam").html, undefined, "like one that somebody wrote by hand");
  assert.match(to("cam").text, /^Chào bạn, mình là Kim, người làm locodeck\.\n\nBạn kẹt ở đâu, [^\n]+\n\nĐây là email cuối về việc này\.\n\nTắt email hướng dẫn:\nhttps:\S+\n$/);
});

test("answers go to the contact, unless that is no address", { skip: NO_SQLITE }, async () => {
  for (const [vars, to] of [
    [{ SITE_OPERATOR: undefined }, "hello@locodeck.example.com"],
    [{ SITE_CONTACT: "https://locodeck.example.com/contact" }, undefined],
    [{ SITE_CONTACT: undefined }, undefined],
  ]) {
    const { sent, join, at } = instance(vars);
    join("ana");
    assert.equal(await at(DAY), 1);
    assert.equal(sent[0].replyTo, to);
  }
});

test("what a language costs, where credits are sold", { skip: NO_SQLITE }, async () => {
  const { sent, join, project, strings, at } = instance(BILLING);
  strings(project(join("ana"), SINCE, { slug: "small" }), 1, SINCE, 7);
  strings(project("ana", SINCE, { slug: "large" }), 3, SINCE, 500);
  // its words are not counted yet
  strings(project(join("ben")), 1);
  assert.equal(await at(DAY), 2);
  const [ana, ben] = ["ana", "ben"].map((id) => sent.find(({ to }) => to === `${id}@gmail.com`).text);
  assert.ok(ana.includes("Your app has 1,500 words, and you have 1,100 credits. One credit translates one word into one language. Try a part of it first."), ana);
  assert.ok(ana.includes("/#/p/large\n"), ana);
  assert.ok(ben.includes("Try a part of your app first, such as one screen."), ben);
});

test("one that fails goes out with the next run, or never when it is about the person", { skip: NO_SQLITE }, async (t) => {
  const said = t.mock.method(console, "error", () => {});
  const { state, join, all, at, got } = instance();
  join("ana");
  state.failing = "E_RATE_LIMIT_EXCEEDED";
  assert.equal(await at(DAY), 0);
  assert.deepEqual(all("SELECT user_id, kind, error FROM guide_emails"), [{ user_id: "ana", kind: "start", error: "E_RATE_LIMIT_EXCEEDED" }]);
  assert.equal(all("SELECT used FROM usage_daily WHERE metric = 'guide_emails'")[0].used, 0, "it takes nothing of the day");
  assert.equal(said.mock.callCount(), 1);
  assert.doesNotMatch(said.mock.calls[0].arguments[0], /gmail/);
  state.failing = null;
  assert.equal(await at(DAY + HOUR), 1);
  assert.equal(await at(DAY + 2 * HOUR), 0);
  assert.equal(got().length, 1);

  // a last email, and one that may have gone out, such as when the connection broke
  for (const [i, code] of ["E_RECIPIENT_SUPPRESSED", "E_DELIVERY_FAILED", "E_INTERNAL_SERVER_ERROR", undefined].entries()) {
    const one = instance();
    one.join("ben");
    one.state.failing = { code };
    assert.equal(await one.at(DAY), 0);
    one.state.failing = null;
    for (let hour = 25; hour < 9 * 24; hour += 1 + i) assert.equal(await one.at(hour * HOUR), 0, `${code}, hour ${hour}`);
  }
  // somebody who waits does not keep others from theirs, and not for more than a day
  const long = instance();
  long.join("cam");
  long.state.failing = "E_SENDER_DOMAIN_NOT_AVAILABLE";
  for (let hour = 24; hour < 60; hour++) await long.at(hour * HOUR);
  assert.deepEqual(long.all("SELECT again, tries FROM guide_emails"), [{ again: 0, tries: 24 }]);
  long.state.failing = null;
  assert.equal(await long.at(7 * DAY), 0);
  // ten and more who wait are not tried over and over in one run
  const many = instance();
  for (let i = 0; i < 12; i++) many.join(`p${i}`);
  many.state.failing = "E_RATE_LIMIT_EXCEEDED";
  await many.at(DAY);
  assert.deepEqual(many.all("SELECT MAX(tries) AS most, COUNT(*) AS n FROM guide_emails"), [{ most: 1, n: 12 }]);
  // what fails before Cloudflare has it did not go out
  const early = instance(BILLING);
  early.strings(early.project(early.join("dan")), 1, SINCE, 7);
  const prepare = early.db.prepare;
  early.db.prepare = (statement) => {
    if (/account_plans/.test(statement)) throw new Error("the database is busy");
    return prepare(statement);
  };
  assert.equal(await early.at(DAY), 0);
  early.db.prepare = prepare;
  assert.equal(await early.at(DAY + HOUR), 1);
});

test("a translation ends them, also when it is gone", { skip: NO_SQLITE }, async () => {
  const gone = {
    "the project": ({ db }) => db.batch(deleteProjects(db, { projectId: "ana-app" })),
    "the language": async ({ env }) => {
      const ana = { type: "user", userId: "ana", tokenId: "t" };
      const res = await mounted("/v1/projects", catalogRoutes, ana).request("/v1/projects/ana-app/languages/vi", { method: "DELETE" }, env);
      assert.equal(res.status, 200, await res.text());
    },
    "the text, emptied with many others": async ({ env }) => {
      const ana = { type: "user", userId: "ana", tokenId: "t" };
      const body = JSON.stringify({ action: "clear", filter: {}, languages: ["vi"] });
      const res = await mounted("/v1/projects", bulkRoutes, ana).request("/v1/projects/ana-app/bulk", { method: "POST", body, headers: { "content-type": "application/json" } }, env, { waitUntil() {}, passThroughOnException() {} });
      assert.equal(res.status, 200, await res.text());
    },
    "the text, seen by a run of the job": async ({ at, run }) => {
      assert.equal(await at(HOUR), 0);
      run("DELETE FROM translations WHERE language_id = 'ana-app-vi'");
    },
    "the string, in the trash": (made) => trash(made),
    "the string, deleted in the trash": async (made) => {
      trash(made);
      assert.equal(await deleteTrashed(made.db, "ana-app", ["ana-app-0"]), 1);
    },
    "the string, in a trash that was emptied": async (made) => {
      trash(made);
      assert.equal(await emptyTrash(made.db, "ana-app"), 1);
    },
  };
  function trash({ run }) {
    const at = new Date().toISOString();
    run("INSERT INTO trashed_keys (id, project_id, namespace, key, created_at, deleted_at, actor_type) VALUES ('ana-app-0', 'ana-app', 'default', 'k0', ?, ?, 'user')", at, at);
    run("INSERT INTO trashed_translations (key_id, language_id, id, text, state, mt, updated_at) SELECT key_id, language_id, id, text, state, mt, updated_at FROM translations WHERE key_id = 'ana-app-0'");
    run("DELETE FROM translations WHERE key_id = 'ana-app-0'");
    run("DELETE FROM keys WHERE id = 'ana-app-0'");
  }
  for (const [what, go] of Object.entries(gone)) {
    for (const done of [true, false]) {
      const made = instance();
      made.strings(made.project(made.join("ana")), 2);
      if (done) made.translate("ana-app");
      await go(made);
      let sent = 0;
      for (let hour = 24; hour < 10 * 24; hour += 6) sent += await made.at(hour * HOUR);
      assert.equal(sent > 0, !done, `${what} ${done}`);
    }
  }
  // strings that went with their project after the email about them: no way back to the first
  const made = instance();
  made.strings(made.project(made.join("ana")), 2);
  assert.equal(await made.at(DAY), 1);
  await made.db.batch(deleteProjects(made.db, { projectId: "ana-app" }));
  for (let hour = 48; hour < 10 * 24; hour += 6) assert.equal(await made.at(hour * HOUR), 0);
});

test("a day lies between two emails, and one turned off a moment ago does not go out", { skip: NO_SQLITE }, async () => {
  const { run, join, at } = instance();
  join("ana", SINCE, { password: "x" });
  // proven so late that the last one is due too
  assert.equal(await at(7 * DAY), 0);
  run("UPDATE users SET email_confirmed_at = ?", iso(SINCE));
  const hours = [];
  for (let hour = 7 * 24; hour < 10 * 24; hour++) if (await at(hour * HOUR)) hours.push(hour);
  assert.deepEqual(hours, [7 * 24, 8 * 24]);

  const late = instance();
  late.join("ben");
  let batches = 0;
  const batch = late.db.batch.bind(late.db);
  late.db.batch = (statements) => {
    // after the count of the day, before the row of the email
    if (++batches === 2) late.run("INSERT INTO notification_settings (user_id, guide_off_at) VALUES ('ben', ?)", iso(SINCE));
    return batch(statements);
  };
  assert.equal(await late.at(DAY), 0);
  assert.deepEqual(late.all("SELECT * FROM guide_emails"), []);
});

test("the limit of a day, and more people than go out at once", { skip: NO_SQLITE }, async (t) => {
  const warned = t.mock.method(console, "warn", () => {});
  const { join, all, at, got } = instance({ GUIDE_EMAIL_DAILY_LIMIT: "15" });
  for (let i = 0; i < 25; i++) join(`p${i}`, SINCE + i);
  assert.equal(await at(DAY + HOUR), 15);
  assert.match(warned.mock.calls[0].arguments[0], /GUIDE_EMAIL_DAILY_LIMIT/);
  assert.equal(await at(DAY + 2 * HOUR), 0);
  assert.equal(await at(2 * DAY), 10, "the others the day after");
  assert.equal(new Set(got().map(([who]) => who)).size, 25);
  assert.equal(all("SELECT COUNT(*) AS n FROM guide_emails")[0].n, 25);
});

test("two runs at once send nobody the same email twice", { skip: NO_SQLITE }, async () => {
  const { join, all, at, got } = instance();
  for (let i = 0; i < 8; i++) join(`p${i}`);
  const sums = await Promise.all([at(DAY), at(DAY)]);
  assert.equal(sums[0] + sums[1], 8);
  assert.equal(new Set(got().map(([who]) => who)).size, 8);
  assert.equal(all("SELECT used FROM usage_daily WHERE metric = 'guide_emails'")[0].used, 8);
});

test("the link turns off these emails and no others", { skip: NO_SQLITE }, async () => {
  const { sent, join, all, at, page } = instance();
  join("ana");
  assert.equal(await at(DAY), 1);
  const query = new URL(/https:\S+unsubscribe\S+/.exec(sent[0].text)[0]).search;
  const asked = await page("GET", query);
  assert.equal(asked.status, 200);
  assert.ok(asked.text.includes("<h1>Turn off getting-started emails</h1>") && asked.text.includes('<form method="post"><button>Turn them off</button>'), asked.text);
  const now = () => all("SELECT email_mention, email_reply, guide_off_at IS NOT NULL AS off FROM notification_settings")[0];
  assert.deepEqual(now(), { email_mention: 1, email_reply: 1, off: 0 }, "opening it changes nothing");
  const done = await page("POST", query);
  assert.ok(done.text.includes("These emails are off") && done.text.includes("You get none of them any more."), done.text);
  assert.deepEqual(now(), { email_mention: 1, email_reply: 1, off: 1 });
  assert.equal(await at(7 * DAY), 0);
  assert.equal((await page("POST", "?emails=guide&t=nobody")).status, 404);
  // the link of the emails about comments does what it did
  assert.equal((await page("POST", query.replace("emails=guide&", ""))).status, 200);
  assert.deepEqual(now(), { email_mention: 0, email_reply: 0, off: 1 });
});

test("the summary: how far people get, and who is worth an email", { skip: NO_SQLITE }, async () => {
  const { env, sent, run, all, join, project, strings, translate } = instance({
    ...BILLING,
    SUMMARY_TO: "hello@locodeck.example.com",
    SUMMARY_LANGUAGE: "vi",
    SUMMARY_WITHOUT: "user-1, somebody-else",
  });
  const summary = async (ms, vars = {}) => ((await sendSummary({ ...env, ...vars }, ms)) ? sent.pop() : null);
  const lines = ({ text }) => text.split("\n").filter((line) => /^[^:]+: \S/.test(line) && !line.startsWith("Email"));

  join("old", SINCE - 5 * DAY, { email: "old@firm.example" });
  const evening = SINCE + 2 * HOUR;
  strings(project(join("ana", evening, { email: "ana@firm.example" })), 2);
  const ben = project(join("ben", evening));
  strings(ben, 300);
  translate(ben);
  join("cam", evening, { email: "cam@firm.example", password: "x" });
  join("dan", evening, { email: "dan@uni.edu.vn" });
  join("eve", evening, { email: "eve@firm.example" });
  join("gus", evening, { email: "gus@firm.example" });
  run("INSERT INTO team_members (owner_id, user_id, seat_order) VALUES ('ana', 'gus', 1)");
  run("INSERT INTO notification_settings (user_id, guide_off_at) VALUES ('eve', ?)", iso(MORNING - HOUR));
  run("INSERT INTO guide_emails (user_id, kind, sent_at) VALUES ('ana', 'start', ?)", iso(MORNING - HOUR));
  run("INSERT INTO guide_emails (user_id, kind, sent_at, error) VALUES ('dan', 'start', ?, 'E_X')", iso(MORNING - HOUR));
  run("INSERT INTO tokens (id, user_id, name, token_hash, last_used_at) VALUES ('1', 'ana', 'x', '1', ?), ('2', 'ben', 'x', '2', ?)", iso(evening + 13 * HOUR), iso(evening + HOUR));

  for (const wrong of [MORNING - 60_000, MORNING + 60_000, MORNING + HOUR]) assert.equal(await summary(wrong), null);
  assert.equal(await summary(MORNING, { SUMMARY_TO: undefined }), null);
  const first = await summary(MORNING);
  assert.equal(first.to, "hello@locodeck.example.com");
  assert.equal(first.from.email, "no-reply@locodeck.example.com");
  assert.equal(first.subject, "locodeck 5/1: 6 người mới, 2 người đáng nhắn");
  assert.deepEqual(lines(first), [
    "Đăng ký: 7",
    "Có project: 2",
    "Có chuỗi: 2",
    "Có bản dịch: 1",
    "Quay lại ngày khác: 1",
    "Trả tiền: 0",
    "ben@gmail.com: 300 chuỗi",
    "ana@firm.example: 2 chuỗi",
  ]);
  assert.ok(first.text.endsWith("\n\nEmail từ bản tóm tắt trước: 1 đã gửi, 1 lỗi, 1 người tắt.\n"), first.text);
  assert.ok(!`${first.text}${first.html}`.includes("Hello you"), "no string of anybody");
  assert.equal(await summary(MORNING + HOUR / 6), null, "once a day");

  // the day after: what is new, and nobody is named twice
  project("dan", MORNING);
  join("fay", MORNING + HOUR, { email: "fay@other.example" });
  run("DELETE FROM users WHERE id IN ('cam', 'eve', 'gus')");
  const second = await summary(MORNING + DAY);
  assert.equal(second.subject, "locodeck 6/1: 1 người mới, 1 người đáng nhắn");
  assert.deepEqual(lines(second), ["Đăng ký: 5, bớt 2", "Có project: 3, thêm 1", "Có chuỗi: 2", "Có bản dịch: 1", "Quay lại ngày khác: 1", "Trả tiền: 0", "fay@other.example: 0 chuỗi"]);

  // in English, where no plans are sold and no emails help people start
  const quiet = await summary(MORNING + 2 * DAY, { SUMMARY_LANGUAGE: undefined, GUIDE_EMAIL_FROM: undefined, POLAR_ACCESS_TOKEN: undefined });
  assert.equal(quiet.subject, "locodeck 07/01: 0 new people, 0 to write to");
  assert.doesNotMatch(quiet.text, /Pay|Emails since|Worth/);
  assert.equal(all("SELECT COUNT(*) AS n FROM summaries")[0].n, 3);
});

test("a summary that fails is tried again in the same hour, and leaves nothing behind", { skip: NO_SQLITE }, async () => {
  const { env, sent, state, run, all, join } = instance({ SUMMARY_TO: "hello@locodeck.example.com" });
  join("ana", SINCE, { email: "ana@firm.example" });
  state.failing = "E_RATE_LIMIT_EXCEEDED";
  await assert.rejects(sendSummary(env, MORNING));
  assert.deepEqual(all("SELECT * FROM summaries"), []);
  assert.deepEqual(all("SELECT * FROM summary_people"), []);
  state.failing = null;
  assert.equal(await sendSummary(env, MORNING + HOUR / 6), true);
  assert.match(sent[0].text, /ana@firm\.example: 0 strings/);
  // one that Cloudflare ended on the way: the same hour makes it again, and the next day is compared with the last that came
  join("ben", MORNING + HOUR);
  run("INSERT INTO summaries (day, sent_at) VALUES ('2027-01-06', ?)", iso(MORNING + DAY));
  assert.equal(await sendSummary(env, MORNING + DAY), false, "still being made");
  join("cam", MORNING + DAY + HOUR);
  assert.equal(await sendSummary(env, MORNING + 2 * DAY), true);
  assert.match(sent[1].text, /^2 new people\n\nSigned up: 4, 2 more\n/);
  run("UPDATE summaries SET totals = '{}' WHERE day = '2027-01-07'");
  assert.equal(await sendSummary(env, MORNING + 2 * DAY + HOUR / 6), true);
  // one that may have gone out does not go out again, and the next day names its people once more
  for (const [day, failing] of [[3, { code: undefined }], [4, "E_DELIVERY_FAILED"], [5, "E_INTERNAL_SERVER_ERROR"]]) {
    join(`dee-${day}`, MORNING + (day - 1) * DAY + HOUR, { email: `dee-${day}@firm.example` });
    state.failing = failing;
    await assert.rejects(sendSummary(env, MORNING + day * DAY));
    state.failing = null;
    assert.equal(await sendSummary(env, MORNING + day * DAY + HOUR / 6), false, String(day));
  }
  // one that Cloudflare refused goes out, whatever for, since it is no email to a stranger
  sent.length = 0;
  state.failing = "E_RECIPIENT_SUPPRESSED";
  await assert.rejects(sendSummary(env, MORNING + 6 * DAY));
  state.failing = null;
  assert.equal(await sendSummary(env, MORNING + 6 * DAY + HOUR / 6), true);
  for (const day of [3, 4, 5]) assert.match(sent[0].text, new RegExp(`dee-${day}@firm\\.example: 0 strings`));
});

test("of two runs that make the same summary, the slow one leaves the other alone", { skip: NO_SQLITE }, async () => {
  const { env, sent, run, all, join } = instance({ SUMMARY_TO: "hello@locodeck.example.com" });
  const batch = env.DB.batch;
  // the next time the database answers a batch, it took so long that `between` came first
  const slow = (between) => {
    env.DB.batch = async (statements) => {
      env.DB.batch = batch;
      const results = await batch.call(env.DB, statements);
      await between();
      return results;
    };
  };
  // somebody who turned the emails off meanwhile stands in neither
  join("ana", SINCE, { email: "ana@firm.example" });
  join("ben", SINCE, { email: "ben@firm.example" });
  slow(async () => {
    run("INSERT INTO notification_settings (user_id, guide_off_at) VALUES ('ben', ?)", iso(MORNING));
    assert.equal(await sendSummary(env, MORNING + HOUR / 6), true);
  });
  assert.equal(await sendSummary(env, MORNING), false);
  assert.equal(sent.length, 1);
  assert.deepEqual(all("SELECT user_id FROM summary_people"), [{ user_id: "ana" }]);

  // and when the slow one fails, what the other made stays
  join("cam", MORNING + HOUR, { email: "cam@firm.example" });
  slow(async () => {
    assert.equal(await sendSummary(env, MORNING + DAY + HOUR / 6), true);
    throw new Error("the connection is gone");
  });
  await assert.rejects(sendSummary(env, MORNING + DAY), /the connection is gone/);
  assert.equal(all("SELECT day FROM summaries WHERE totals <> '{}'").length, 2);
  assert.equal(await sendSummary(env, MORNING + DAY + HOUR / 3), false);

  // one that fails before it goes out is made again, also when its numbers were stored by then
  slow(async () => slow(() => Promise.reject(new Error("the connection is gone"))));
  await assert.rejects(sendSummary(env, MORNING + 2 * DAY), /the connection is gone/);
  assert.equal(await sendSummary(env, MORNING + 2 * DAY + HOUR / 6), true);
  assert.equal(sent.length, 3);
});

test("an account that goes takes all of it along", { skip: NO_SQLITE }, async () => {
  const { db, run, all, join } = instance();
  join("ana");
  run("INSERT INTO notification_settings (user_id, news_at) VALUES ('ana', ?)", iso(SINCE));
  run("INSERT INTO guide_emails (user_id, kind, sent_at) VALUES ('ana', 'start', ?)", iso(SINCE));
  run("INSERT INTO summary_people (user_id, named_at) VALUES ('ana', ?)", iso(SINCE));
  await db.batch(forgetNotificationsOf(db, "ana"));
  for (const table of ["notification_settings", "guide_emails", "summary_people"]) assert.deepEqual(all(`SELECT * FROM ${table}`), [], table);
});

test("the jobs of the server send them", { skip: !process.env.LOCODECK_TEST_BASE && "needs the server of test/run.mjs" }, async () => {
  const job = async (cron, time = Date.now()) => assert.equal((await fetch(`${BASE}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent(cron)}&time=${time}`)).status, 200);
  const user = await signUp("newcomer");
  d1(`UPDATE users SET email_confirmed_at = created_at, created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-25 hours') WHERE id = '${user.id}'`);
  await job("23 * * * *");
  const [email] = await waitForEmails(user.email, 1);
  assert.equal(email.subject, NEW);
  assert.match(email.from, /hello@mail\.locodeck\.example\.com/);
  const off = new URL(/https:\S+unsubscribe\S+/.exec(email.text)[0]);
  const done = await fetch(`${BASE}${off.pathname}${off.search}`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
  assert.equal(done.status, 200);
  assert.equal(d1(`SELECT guide_off_at IS NOT NULL AS off FROM notification_settings WHERE user_id = '${user.id}'`)[0].off, 1);

  const to = "operator@locodeck.example.com";
  await job("* * * * *", MORNING + 60_000);
  assert.deepEqual(emailsTo(to), []);
  await job("* * * * *", MORNING);
  assert.match((await waitForEmails(to, 1))[0].subject, /^locodeck 05\/01: \d+ new pe/);
});
