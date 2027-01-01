// The bell in the rail and what somebody hears about: the number, the list and where its lines lead, what
// is read, how rarely the server is asked, and the settings. The pages are driven in Chromium through
// Playwright (test/browser-dashboard.mjs) and are skipped without it.
import "./speak.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { call } from "./strings-api.mjs";
import { SKIP, newWorld, open, tooSmall, until } from "./browser-dashboard.mjs";

globalThis.document ??= {};
const { lineHref } = await import("../public/js/views/bell.js");
const { emailHint } = await import("../public/js/views/notifications.js");

test("a line leads to its thread, to the texts that wait, or to the invite", () => {
  const project = { slug: "trail-guide", name: "Trail Guide" };
  const thread = { kind: "reply", project, namespace: "default", key: "home.buy now?", language: "vi", thread: "t1" };
  assert.equal(lineHref(thread), "#/p/trail-guide/translations?q=home.buy%20now%3F&open=default&langs=vi&thread=t1");
  assert.equal(lineHref({ ...thread, language: null }), "#/p/trail-guide/translations?q=home.buy%20now%3F&open=default&thread=t1");
  const waits = { kind: "strings", project, waiting: "translate", languages: [{ language: "vi", count: 3 }, { language: "ja", count: 1 }] };
  assert.equal(lineHref(waits), "#/p/trail-guide/translations?missing=1&langs=vi%2Cja");
  assert.equal(lineHref({ ...waits, waiting: "review" }), "#/p/trail-guide/translations?state=translated&langs=vi%2Cja");
  assert.equal(lineHref({ kind: "invite", invite: "a/b" }), "#/invites/a%2Fb");
});

test("the settings say why no email comes, and what helps on this server", () => {
  assert.equal(emailHint("on", { email: "a@b.example", email_code: true }), "");
  assert.equal(emailHint("unconfirmed", { email: "a@b.example", email_code: true }), "To get them, log in once with a code sent to a@b.example.");
  assert.equal(emailHint("unconfirmed", { email: "a@b.example", email_code: false }), "To get them, set a new password by email.");
  assert.match(emailHint("unavailable"), /^No emails are sent from here/);
  // where other emails have switches beside it, some may come already
  const others = { email: "a@b.example", guide_emails: true };
  assert.equal(emailHint("on", { ...others, email_code: true }), "");
  assert.equal(emailHint("unconfirmed", { ...others, email_code: true }), "To get all of them, log in once with a code sent to a@b.example.");
  assert.equal(emailHint("unconfirmed", { ...others, email_code: false }), "To get all of them, set a new password by email. Then look at these switches again.");
  assert.match(emailHint("unavailable", others), /^No emails about comments are sent from here/);
});

// ---------- in a browser ----------

const TEXTS = { "home.buy": { en: "Buy ticket", vi: "Mua vé" }, "home.seat": { en: "Seat", vi: "Ghế" }, "trip.late": { en: "Late" } };
const say = (world, who, body) => world.project.ok("POST", "/comments", body, who.token);
const inbox = (user) => call(user.token, "GET", "/v1/notifications").then((r) => r.body);
const bell = (s) => s.page.locator(".rail__bell");
const number = (s, is) => until(() => bell(s).getAttribute("aria-label"), (says) => says === (is ? `Notifications, ${is} unread` : "Notifications"));
const line = (s, says) => s.page.locator(".news").filter({ hasText: says });
const asksOf = (s) => s.asked.filter((a) => a.startsWith("GET /notifications?")).length;

// Linh translates Vietnamese: one text waits for her, she is named once and answered once.
async function told() {
  const world = await newWorld(TEXTS);
  const linh = await world.join("Linh", "translate", ["vi"]);
  const { id: asked } = await say(world, linh, { namespace: "default", key: "home.buy", language: "vi", text: "Button or title?" });
  await say(world, world.owner, { thread: asked, text: "A button" });
  const { data: people } = await world.project.ok("GET", "/members");
  const { name } = people.find((p) => p.user_id === linh.id);
  await say(world, world.owner, { namespace: "default", key: "home.seat", language: null, text: `@${name} one more`, mentions: [linh.id] });
  return { world, linh, name };
}

test("the bell has the number of what is unread, and a line opens its thread and is read", { skip: SKIP, timeout: 60_000 }, async () => {
  const { world, linh } = await told();
  const s = await open(linh, world.slug, "/translations?langs=vi");
  assert.equal(await number(s, 3), "Notifications, 3 unread");
  assert.equal(await bell(s).innerText(), "3");
  await bell(s).click();
  await line(s, "named you").waitFor();
  assert.deepEqual(await s.page.locator(".news").evaluateAll((all) => all.map((n) => n.classList.contains("is-new"))), [true, true, true]);
  assert.match(await line(s, "to translate").innerText(), /1 text to translate/);
  assert.match(await line(s, "answered").innerText(), /A button[\s\S]*home\.buy/);

  // with the keyboard, on the page that is open already
  await s.page.keyboard.press("ArrowDown");
  await s.page.keyboard.press("ArrowDown");
  assert.match(await s.focused(), /named you/);
  await s.page.keyboard.press("Enter");
  await s.page.locator(".thread:focus").waitFor();
  assert.match(await s.page.locator(".thread:focus").innerText(), /one more/);
  assert.equal(await s.page.locator(".cell--open").getAttribute("aria-label"), "English, home.seat");
  assert.equal(await s.page.locator(".surface").count(), 0);
  assert.equal(await number(s, 2), "Notifications, 2 unread");
  assert.equal((await until(() => inbox(linh), (r) => r.unread === 2)).unread, 2);

  // the line about texts leads to those
  await bell(s).click();
  await line(s, "to translate").locator("a").click();
  await until(() => s.page.locator(".srow[data-id]").count(), (n) => n === 1);
  assert.match(s.page.url(), /missing=1/);
  assert.equal(await number(s, 1), "Notifications, 1 unread");
  await s.close();
});

test("somebody who left the project is named in the language of whoever reads", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const [linh, max] = [await world.join("Linh", "translate", ["vi"]), await world.join("Max", "translate", ["vi"])];
  const { data: people } = await world.project.ok("GET", "/members");
  const names = [max, linh].map(({ id }) => `@${people.find((p) => p.user_id === id).name}`);
  const text = `${names[0]} & ${names[1]}: https://example.com/a <b>`;
  await say(world, world.owner, { namespace: "default", key: "home.seat", language: "vi", text, mentions: [max.id, linh.id] });
  await world.project.ok("DELETE", `/members/${max.id}`);
  const s = await open(linh, world.slug, "/translations?langs=vi", { language: "vi-VN" });
  await bell(s).click();
  const said = s.page.locator(".news__text");
  await said.waitFor();
  assert.equal(await said.innerText(), text.replace(names[0], "@Thành viên cũ"));
  assert.equal(await said.locator("a").count(), 0);
  await s.close();
});

test("one line or all of them are marked as read, and a mark that fails comes off again", { skip: SKIP, timeout: 60_000 }, async () => {
  const { world, linh } = await told();
  let broken = false;
  const s = await open(linh, world.slug, "/translations?langs=vi", {
    before: (page) => page.route("**/v1/notifications/read", (route) => (broken ? route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Not now." } } }) : route.fallback())),
  });
  await number(s, 3);
  await bell(s).click();
  const answered = line(s, "answered");
  broken = true;
  await answered.locator("[data-read]").click();
  await s.message("Didn’t mark as read");
  await answered.locator("[data-read]").waitFor();
  assert.equal(await number(s, 3), "Notifications, 3 unread");
  broken = false;
  await answered.locator("[data-read]").click();
  await answered.locator("[data-read]").waitFor({ state: "detached" });
  assert.match(await s.focused(), /answered/, "the keyboard stays with the line");
  assert.equal(await number(s, 2), "Notifications, 2 unread");
  await s.page.getByRole("button", { name: "Mark all as read" }).click();
  assert.equal(await number(s, 0), "Notifications");
  assert.equal(await s.page.locator(".news.is-new").count(), 0);
  assert.equal(await s.page.getByRole("button", { name: "Mark all as read" }).isVisible(), false);
  assert.equal((await until(() => inbox(linh), (r) => r.unread === 0)).unread, 0);
  await s.page.keyboard.press("Escape");
  assert.equal(await s.focused(), "Notifications", "the bell has the keyboard back");
  await s.close();
});

test("all as read is what the list shows: what came meanwhile stays unread and comes into the list", { skip: SKIP, timeout: 60_000 }, async () => {
  const { world, linh, name } = await told();
  const s = await open(linh, world.slug, "/translations?langs=vi");
  await number(s, 3);
  await bell(s).click();
  await line(s, "named you").waitFor();
  await say(world, world.owner, { namespace: "default", key: "home.buy", language: "vi", text: `@${name} urgent`, mentions: [linh.id] });
  await s.page.getByRole("button", { name: "Mark all as read" }).click();
  await line(s, "urgent").waitFor();
  assert.equal(await number(s, 1), "Notifications, 1 unread");
  assert.deepEqual(await s.page.locator(".news").evaluateAll((all) => all.map((n) => n.classList.contains("is-new"))), [false, true, false, false]);
  assert.deepEqual((await inbox(linh)).data.filter((n) => !n.read_at).map((n) => n.text), [`@${name} urgent`]);
  await s.page.getByRole("button", { name: "Mark all as read" }).click();
  assert.equal(await number(s, 0), "Notifications");
  assert.equal((await until(() => inbox(linh), (r) => r.unread === 0)).unread, 0);
  await s.close();
});

test("a list with nothing but texts that wait is marked as read too", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const linh = await world.join("Linh", "translate", ["vi"]);
  const s = await open(linh, world.slug, "/translations?langs=vi");
  await number(s, 1);
  await bell(s).click();
  await line(s, "to translate").waitFor();
  await s.page.getByRole("button", { name: "Mark all as read" }).click();
  assert.equal(await number(s, 0), "Notifications");
  assert.equal((await until(() => inbox(linh), (r) => r.unread === 0)).unread, 0);
  await s.close();
});

test("a comment that somebody has on the screen, or answers, is read, and the bell follows", { skip: SKIP, timeout: 90_000 }, async () => {
  const { world, linh, name } = await told();
  // a thread that is too long for the screen, and one that is resolved and folded away
  const { id: long } = await say(world, world.owner, { namespace: "default", key: "trip.late", language: "vi", text: `@${name} start`, mentions: [linh.id] });
  for (let i = 0; i < 12; i++) await say(world, world.owner, { thread: long, text: `@${name} ${"and so on. ".repeat(30)}${i}`, mentions: [linh.id] });
  const { id: settled } = await say(world, world.owner, { namespace: "default", key: "home.seat", language: "vi", text: `@${name} settled`, mentions: [linh.id] });
  await world.project.ok("PATCH", `/comments/${settled}`, { resolved: true });
  const left = async () => (await inbox(linh)).data.filter((n) => !n.read_at && n.kind !== "strings").map((n) => n.text);
  assert.equal((await left()).length, 16);

  // the cell of a string with an answer, which is on the screen at once
  const s = await open(linh, world.slug, "/translations?langs=vi");
  await number(s, 17);
  const box = s.page.locator(".cell--open");
  const look = (key) => s.row(key).locator('[data-nav="vi"]').click();
  await look("home.buy");
  assert.equal(await number(s, 16), "Notifications, 16 unread");
  assert.ok(!(await left()).includes("A button"));
  const marked = () => s.asked.filter((a) => a === "POST /notifications/read").length;
  assert.equal(marked(), 1);

  // what is resolved is read once it is unfolded
  await box.locator('[data-do="close"]').click();
  await look("home.seat");
  await box.getByText("1 resolved").waitFor();
  assert.equal(await number(s, 15), "Notifications, 15 unread", "what is about the whole string is on the screen");
  await s.page.waitForTimeout(1000);
  assert.ok((await left()).includes(`@${name} settled`));
  await box.getByText("1 resolved").click();
  await box.locator("[data-settled] .thread").evaluate((thread) => thread.scrollIntoView({ block: "center" }));
  assert.equal(await number(s, 14), "Notifications, 14 unread");

  // of a long thread that part which was on the screen, and the rest with an answer
  await box.locator('[data-do="close"]').click();
  await look("trip.late");
  await box.locator(".said").nth(12).waitFor();
  const some = await until(left, (texts) => texts.length < 13);
  assert.ok(some.length > 0 && some.length < 13, `${some.length} are left`);
  assert.ok(some.some((text) => text.endsWith("11")), "the end is not on the screen yet");
  // without a look at the rest: the server knows by the answer
  await box.locator(".thread .say textarea").evaluate((area) => {
    area.focus({ preventScroll: true });
    area.value = "Fine";
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await s.page.keyboard.press("Control+Enter");
  assert.equal(await number(s, 1), "Notifications, 1 unread");
  assert.deepEqual(await left(), []);
  await s.close();

  // the same thread by its link
  const { id: one } = await say(world, world.owner, { thread: long, text: `@${name} last`, mentions: [linh.id] });
  assert.ok(one);
  const t = await open(linh, world.slug, `/translations?q=trip.late&open=default&langs=vi&thread=${long}`, { width: 390, height: 700, touch: true });
  await t.page.locator(".thread:focus").waitFor();
  assert.equal(await number(t, 1), "Notifications, 1 unread");
  assert.deepEqual(await until(left, (texts) => !texts.length), []);
  await t.close();
});

test("older lines come on asking, and a list that did not load is asked for again", { skip: SKIP, timeout: 60_000 }, async () => {
  const { world, linh, name } = await told();
  await say(world, world.owner, { namespace: "default", key: "trip.late", language: null, text: `@${name} and this`, mentions: [linh.id] });
  let broken = true;
  const s = await open(linh, world.slug, "/translations?langs=vi", {
    before: (page) =>
      page.route("**/v1/notifications?limit=30*", (route) =>
        broken ? route.fulfill({ status: 500, json: { error: { code: "internal", message: "Something broke." } } }) : route.continue({ url: route.request().url().replace("limit=30", "limit=1") }),
      ),
  });
  await bell(s).click();
  await s.page.locator(".surface").getByText("Something broke.").waitFor();
  broken = false;
  await s.page.getByRole("button", { name: "Try again" }).click();
  await line(s, "and this").waitFor();
  assert.equal(await s.page.locator(".news").count(), 2, "what waits, and the newest");
  await s.page.getByRole("button", { name: "Older" }).click();
  await line(s, "one more").waitFor();
  assert.match(await until(() => s.focused(), (says) => /one more/.test(says)), /one more/);
  await s.page.getByRole("button", { name: "Older" }).click();
  await line(s, "answered").waitFor();
  assert.match(await until(() => s.focused(), (says) => /answered/.test(says)), /answered/);
  assert.equal(await s.page.getByRole("button", { name: "Older" }).count(), 0);
  await s.close();
});

test("the server is asked for the number rarely, and not while nobody sees the page", { skip: SKIP, timeout: 60_000 }, async () => {
  const { world, linh, name } = await told();
  const s = await open(linh, world.slug, "/translations?langs=vi", { before: (page) => page.clock.install() });
  const see = (state) =>
    s.page.evaluate((now) => {
      Object.defineProperty(document, "visibilityState", { value: now, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  await number(s, 3);
  assert.equal(asksOf(s), 1);
  // other pages have the same rail
  await s.page.locator('.rail a[href="#/team"]').click();
  await s.page.locator('.rail a[href$="/translations"]').click();
  await s.page.locator(".srow[data-id]").first().waitFor();
  await s.page.clock.fastForward("04:00");
  assert.equal(asksOf(s), 1);
  await say(world, world.owner, { namespace: "default", key: "home.buy", language: "vi", text: `@${name} look`, mentions: [linh.id] });
  await s.page.clock.fastForward("01:10");
  assert.equal(await number(s, 4), "Notifications, 4 unread");
  assert.equal(asksOf(s), 2);
  await see("hidden");
  await s.page.clock.fastForward("30:00");
  assert.equal(asksOf(s), 2);
  await see("visible");
  assert.equal(await until(async () => asksOf(s), (n) => n === 3), 3);
  await s.close();
});

test("an invite is told of at the bell and opens from there", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const other = await newWorld(TEXTS, { name: "shop" });
  const invite = await call(other.owner.token, "POST", "/v1/team/invites", { email: world.owner.email, projects: [{ slug: other.slug, permission: "edit" }] });
  assert.equal(invite.status, 201);
  const s = await open(world.owner, world.slug, "");
  await until(() => bell(s).locator("b").isVisible(), Boolean);
  await bell(s).click();
  await line(s, "invited you").locator("a").click();
  await s.page.getByRole("heading", { level: 1 }).waitFor();
  assert.ok(s.page.url().endsWith(`#/invites/${invite.body.id}`));
  assert.equal((await until(() => inbox(world.owner), (r) => r.data.find((l) => l.kind === "invite").read_at)).data.find((l) => l.kind === "invite").read_at !== null, true);
  await s.close();
});

test("somebody chooses which emails come and which projects tell of anything", { skip: SKIP, timeout: 60_000 }, async () => {
  const { world, linh } = await told();
  const settings = () => call(linh.token, "GET", "/v1/notifications/settings").then((r) => r.body);
  let status = "on";
  let guides = true;
  let broken = false;
  const s = await open(linh, world.slug, "/translations?langs=vi", {
    before: async (page) => {
      await page.route("**/v1/notifications/settings", async (route) => {
        if (broken) return route.fulfill({ status: 500, json: { error: { code: "internal", message: "Something broke." } } });
        const response = await route.fetch();
        return route.fulfill({ response, json: { ...(await response.json()), email_status: status } });
      });
      await page.route("**/v1/auth/config", async (route) => {
        const response = await route.fetch();
        return route.fulfill({ response, json: { ...(await response.json()), guide_emails: guides } });
      });
    },
  });
  await number(s, 3);
  await bell(s).click();
  await s.page.getByRole("link", { name: "Notification settings" }).click();
  const named = s.page.getByRole("switch", { name: "When I’m named" });
  const answered = s.page.getByRole("switch", { name: "When I’m answered" });
  await named.waitFor();
  assert.equal(await s.page.locator(".told__hint").count(), 0);
  assert.equal(await s.page.locator(".surface").count(), 0);
  await answered.click();
  assert.deepEqual((await until(settings, (r) => !r.email.reply)).email, { mention: true, reply: false, guide: true, news: false });
  const emails = s.page.locator("[data-emails]").getByRole("switch");
  const shown = () => emails.evaluateAll((all) => all.map((one) => `${one.getAttribute("aria-label")}: ${one.getAttribute("aria-checked")}`));
  assert.deepEqual(await shown(), ["When I’m named: true", "When I’m answered: false", "Getting-started emails: true", "News and offers: false"]);

  // the emails that help somebody start come until they are turned off, and news once somebody wants them
  await s.page.getByRole("switch", { name: "Getting-started emails" }).click();
  await s.page.getByRole("switch", { name: "News and offers" }).click();
  assert.deepEqual((await until(settings, (r) => !r.email.guide && r.email.news)).email, { mention: true, reply: false, guide: false, news: true });
  assert.deepEqual((await shown()).slice(2), ["Getting-started emails: false", "News and offers: true"]);

  // a project that is off is silent at the bell too, right away
  const project = s.page.locator("[data-projects]").getByRole("switch");
  await project.click();
  assert.equal(await number(s, 0), "Notifications");
  assert.deepEqual((await settings()).projects, { [world.slug]: "none" });
  // two presses in a row end as the last one says
  await project.click();
  await project.click();
  await project.click();
  assert.equal(await number(s, 3), "Notifications, 3 unread");
  assert.deepEqual((await until(settings, (r) => r.projects[world.slug] === "all")).projects, { [world.slug]: "all" });

  broken = true;
  await named.click();
  await s.message("Didn’t change");
  assert.equal(await named.getAttribute("aria-checked"), "true");
  broken = false;

  status = "unconfirmed";
  await s.page.reload();
  await s.page.locator(".told__hint").getByText("To get all of them").waitFor();
  assert.equal(await named.count(), 1);
  assert.equal(await emails.count(), 4);
  // without emails about comments the others keep their switches
  status = "unavailable";
  await s.page.reload();
  await s.page.locator(".told__hint").getByText("No emails about comments are sent from here").waitFor();
  assert.deepEqual(await shown(), ["Getting-started emails: false", "News and offers: true"]);

  // an instance that writes to nobody who is new has the two about comments, or none
  guides = false;
  await s.page.reload();
  await s.page.locator(".told__hint").getByText("No emails are sent from here").waitFor();
  assert.equal(await named.count(), 0);
  assert.equal(await emails.count(), 0);
  status = "unconfirmed";
  await s.page.reload();
  await s.page.locator(".told__hint").getByText("To get them").waitFor();
  assert.deepEqual(await shown(), ["When I’m named: true", "When I’m answered: false"]);
  await s.close();
});

test("the bell stands in the rail of every screen, with room for a finger", { skip: SKIP, timeout: 60_000 }, async () => {
  const { world, linh } = await told();
  for (const width of [320, 390, 768, 1440]) {
    const s = await open(linh, world.slug, "/translations?langs=vi", { width, height: 780, touch: width < 800 });
    await number(s, 3);
    const seen = await s.page.locator(".rail").evaluate((rail) =>
      [rail, ...rail.querySelectorAll(":scope a, :scope button")].map((x) => x.getBoundingClientRect()).filter((r) => r.width).map((r) => [r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, Math.min(r.width, r.height) >= 43.5]),
    );
    assert.ok(seen.flat().every(Boolean), `${width} px: ${JSON.stringify(seen)}`);
    await bell(s).click();
    await line(s, "answered").waitFor();
    if (width < 800) assert.deepEqual(await tooSmall(s.page), [], `${width} px`);
    // the list and the bell do not cover each other
    const [list, button] = await Promise.all([s.page.locator(".surface").boundingBox(), bell(s).boundingBox()]);
    assert.ok(list.y + list.height <= button.y || list.x >= button.x + button.width, `${width} px`);
    await s.page.locator('.surface a[href="#/notifications"]').click();
    await s.page.locator("[data-projects]").waitFor();
    if (width < 800) assert.deepEqual(await tooSmall(s.page), [], `${width} px`);
    await s.close();
  }
});
