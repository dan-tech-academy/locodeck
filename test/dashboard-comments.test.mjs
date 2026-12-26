// Comments in the dashboard: the threads in an open cell, naming people, what a right allows, what is typed
// and not sent, and the ways to a thread. The pure parts run anywhere; the pages are driven in Chromium
// through Playwright (test/browser-dashboard.mjs) and are skipped without it.
import "./speak.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { call, signUp } from "./strings-api.mjs";
import { SKIP, newWorld, open, tooSmall, until } from "./browser-dashboard.mjs";

globalThis.document ??= {};
const { commentText, moveNames, nameBefore, peopleFor, saysNobody } = await import("../public/js/views/comments.js");
const { begunComments, clearSession, dropText, getMe, holdsWork, keepText, keptText, setMyLanguage } = await import("../public/js/session.js");

// ---------- the pure parts ----------

test("a comment shows its text as it is, with its links to press and its people marked", () => {
  const says = (text, mentions, me) => String(commentText({ text, mentions }, me));
  assert.equal(says("<b>no</b> & yes"), "&lt;b&gt;no&lt;/b&gt; &amp; yes");
  const link = (url, shown = url) => `<a class="link" href="${url}" target="_blank" rel="noopener noreferrer nofollow">${shown}</a>`;
  assert.equal(says("See https://a.example/x?y=1&z=2."), `See ${link("https://a.example/x?y=1&amp;z=2")}.`);
  assert.equal(says("(https://a.example/x) or https://a.example/y_(z)!"), `(${link("https://a.example/x")}) or ${link("https://a.example/y_(z)")}!`);
  assert.equal(says("javascript:alert(1) ftp://a.example"), "javascript:alert(1) ftp://a.example");
  assert.equal(says('https://a.example/"onclick="x'), `${link("https://a.example/")}&quot;onclick=&quot;x`);
  const text = "@Ana and @Bo <3";
  const mentions = [{ user_id: "1", name: "Ana", start: 0, end: 4 }, { user_id: null, name: "Bo", start: 9, end: 12 }];
  assert.equal(says(text, mentions, "1"), '<b class="named named--you">@Ana</b> and <b class="named">@Bo</b> &lt;3');
  // our words for who is gone are translated, and the name of a member who is called the same is not
  const named = (id) => says("@someone", [{ user_id: id, name: "someone", start: 0, end: 8 }]);
  assert.deepEqual([named(null), named("1")], ['<b class="named">@Someone</b>', '<b class="named">@someone</b>']);
});

test("the people named in a text move with it, and a name that is changed is none any more", () => {
  const names = [{ id: "a", start: 3, end: 7 }, { id: "b", start: 12, end: 15 }];
  const at = (after, before = "Hi @Ana and @Bo") => moveNames(names, before, after).map((n) => [n.id, n.start, n.end]);
  assert.deepEqual(at("Hi @Ana and @Bo?"), [["a", 3, 7], ["b", 12, 15]]);
  assert.deepEqual(at("Hello @Ana and @Bo"), [["a", 6, 10], ["b", 15, 18]]);
  assert.deepEqual(at("Hi @Anna and @Bo"), [["b", 13, 16]]);
  assert.deepEqual(at("Hi @Ana, @Bo"), [["a", 3, 7], ["b", 9, 12]]);
  assert.deepEqual(at(""), []);
});

test("an @ asks for a person where a name can stand", () => {
  assert.deepEqual(nameBefore("ask @an"), { at: 4, typed: "an" });
  assert.deepEqual(nameBefore("@"), { at: 0, typed: "" });
  assert.deepEqual(nameBefore("(@Ana Lo"), { at: 1, typed: "Ana Lo" });
  for (const text of ["me@example", "ask an", "@Ana\nand", "%@"]) assert.equal(nameBefore(text), null, text);
  const people = ["Marta", "Ana Lopez", "Tâm", "Loan"].map((name) => ({ name, email: `${name[0]}@x.example` }));
  const offered = (typed) => peopleFor(people, typed).map((p) => p.name);
  assert.deepEqual(offered(""), ["Ana Lopez", "Loan", "Marta", "Tâm"]);
  assert.deepEqual(offered("lo"), ["Loan", "Ana Lopez"]);
  assert.deepEqual(offered("tam"), ["Tâm"]);
  assert.deepEqual(offered("ana hello"), []);
  assert.equal(saysNobody([]), "");
  assert.equal(saysNobody(["@Bob"]), "Nobody here is called Bob");
  assert.equal(saysNobody(["@Bob", "@Eve"]), "Nobody here is called Bob or Eve");
});

test("a comment that was not sent is kept for the person who typed it", (t) => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  t.after(() => delete globalThis.localStorage);
  const ana = begunComments("ana");
  ana.keep("x", { text: "one" });
  ana.keep("y", { text: "two" });
  ana.drop("y");
  assert.equal(begunComments("ana").get("x").text, "one");
  assert.equal(ana.get("y"), null);
  assert.equal(begunComments("bo").get("x"), null, "whoever signs in next does not see it");
  begunComments("bo").keep("z", { text: "three" });
  assert.equal(begunComments("ana").get("x"), null);
  // a browser that is full keeps it as long as the page is open
  globalThis.localStorage.setItem = () => {
    throw new Error("full");
  };
  ana.keep("x", { text: "again" });
  assert.equal(ana.get("x").text, "again");
});

test("what somebody typed leaves the browser with the next person who signs in, and stays for its writer", async (t) => {
  const store = new Map();
  const real = globalThis.fetch;
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  globalThis.sessionStorage = { removeItem() {} };
  t.after(() => {
    globalThis.fetch = real;
    delete globalThis.localStorage;
    delete globalThis.sessionStorage;
  });
  const signIn = (id) => {
    clearSession();
    globalThis.fetch = async () => Response.json({ user: { id } });
    return getMe();
  };
  begunComments("ana").keep("x", { text: "Secret" });
  await signIn("ana");
  assert.equal(begunComments("ana").get("x").text, "Secret", "a session that ended loses nothing");
  // the answer to an earlier session comes last
  let answer;
  clearSession();
  globalThis.fetch = () => new Promise((ok) => (answer = ok));
  const late = getMe();
  await signIn("ana");
  answer(Response.json({ user: { id: "bo" } }));
  await late;
  assert.equal(begunComments("ana").get("x").text, "Secret");
  await signIn("bo");
  assert.doesNotMatch(JSON.stringify([...store]), /Secret/);
  // also where the browser had no room to store it
  globalThis.localStorage.setItem = () => {
    throw new Error("full");
  };
  begunComments("bo").keep("y", { text: "Secret" });
  await signIn("ana");
  assert.equal(begunComments("bo").get("y"), null);
});

test("a text that could not be stored stays in the tab for its writer, and nobody else can read it there", async (t) => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const real = globalThis.fetch;
  Object.assign(globalThis, { localStorage: storage, sessionStorage: storage });
  t.after(() => {
    globalThis.fetch = real;
    delete globalThis.localStorage;
    delete globalThis.sessionStorage;
  });
  const signIn = (id) => {
    clearSession();
    globalThis.fetch = async () => Response.json({ user: { id } });
    return getMe();
  };
  const place = ["ana", "shop", "k1", "vi"];
  await signIn("ana");
  keepText(place, { text: "Secret", over: "" });
  assert.match(JSON.stringify([...store]), /Secret/);
  await signIn("ana");
  assert.deepEqual([keptText(place).text, holdsWork()], ["Secret", false]);
  // the next person neither finds it in the browser nor has a tab that has to stay for it
  await signIn("bo");
  keepText(["bo", "shop", "k1", "vi"], { text: "Other", over: "" });
  assert.doesNotMatch(JSON.stringify([...store]), /Secret/);
  assert.match(JSON.stringify([...store]), /Other/);
  assert.equal(holdsWork(), false);
  await signIn("ana");
  assert.equal(keptText(place).text, "Secret");
  assert.match(JSON.stringify([...store]), /Secret/);
  assert.doesNotMatch(JSON.stringify([...store]), /Other/);
  dropText(place);
  // somebody new, whose language is stored before anything asks who they are
  clearSession();
  globalThis.fetch = async () => Response.json({ user: { id: "cy" } });
  await setMyLanguage("vi");
  keepText(["cy", "shop", "k1", "vi"], { text: "New", over: "" });
  assert.match(JSON.stringify([...store]), /New/);
  assert.equal(holdsWork(), false);
  // before the server said who is here, it is kept in the page alone, which then has to stay
  keepText([null, "shop", "k1", "vi"], { text: "Secret", over: "" });
  assert.doesNotMatch(JSON.stringify([...store]), /Secret/);
  assert.equal(holdsWork(), true);
  dropText([null, "shop", "k1", "vi"]);
  assert.equal(holdsWork(), false);
});

// ---------- in a browser ----------

const TEXTS = { "home.buy": { en: "Buy ticket", vi: "Mua vé" }, "home.seat": { en: "Seat", vi: "Ghế" }, "trip.late": { en: "Late" } };
const threads = (world, key, query = "") => world.project.ok("GET", `/comments?key=${key}${query}`).then((r) => r.data);
const say = (world, who, body) => world.project.ok("POST", "/comments", body.thread ? body : { language: null, ...body }, who.token);
const linkOf = (key, thread, language) => `/translations?q=${key}&open=default${language ? `&langs=${language}` : ""}&thread=${thread}`;
const cellOf = (s, key, tag) => s.row(key).locator(`[data-nav="${tag}"]`);

test("a question is asked, answered, changed, resolved and opened again, and the list says how many are open", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TEXTS);
  const linh = await world.join("Linh", "translate", ["vi"]);
  const s = await open(linh, world.slug, "/translations?langs=vi");
  const box = await s.write("home.buy", "vi");
  assert.equal(await box.locator(".threads").isVisible(), false, "nobody has asked anything here");
  await box.locator(".threads__flip").click();
  const field = box.locator(".threads > .say textarea");
  await field.waitFor();
  assert.equal(await field.getAttribute("placeholder"), "Comment on Tiếng Việt");
  await until(() => field.evaluate((f) => f === document.activeElement), Boolean);

  // somebody is named from the list with the keyboard, and somebody who is not there by hand
  await s.page.keyboard.type("Ask @tr");
  await box.locator('[role="option"]').first().waitFor();
  assert.equal(await field.getAttribute("aria-activedescendant"), await box.locator('[role="option"][aria-selected="true"]').getAttribute("id"));
  assert.equal(await box.locator('[role="option"]').count(), 1);
  await s.page.keyboard.press("Enter");
  await s.page.keyboard.type("or @Bob:\nbutton or title?");
  const [ana] = (await call(linh.token, "GET", `/v1/projects/${world.slug}/members`)).body.data;
  assert.equal(await field.inputValue(), `Ask @${ana.name} or @Bob:\nbutton or title?`);
  await s.page.keyboard.press("Control+Enter");
  await box.locator(".thread").waitFor();
  assert.equal(await field.inputValue(), "");
  assert.match(await box.locator(".said").innerText(), /You\s+just now/);
  assert.equal(await box.locator(".said .named").innerText(), `@${ana.name}`);
  assert.equal(await box.locator(".said__miss").innerText(), "Nobody here is called Bob");
  assert.match(await box.locator(".threads__flip").getAttribute("aria-label"), /1 open/);
  assert.equal(await box.locator("label.paper textarea").inputValue(), "Mua vé", "the text of the string is as it was");
  let [thread] = await threads(world, "home.buy");
  assert.deepEqual([thread.language, thread.comments[0].mentions.map((m) => m.user_id)], ["vi", [ana.user_id]]);

  // the list has the number, and says it
  await s.page.keyboard.press("Escape");
  assert.equal(await s.focused().then((says) => /^Comments/.test(says)), true, "the first Escape leaves the comments");
  await s.page.keyboard.press("Escape");
  await box.waitFor({ state: "detached" });
  assert.match(await cellOf(s, "home.buy", "vi").innerText(), /^Vietnamese, translated, 1 open thread:\s*Mua vé\s*1/);

  // the owner answers; the cell shows it when it is opened, without a press on the button
  const answer = await say(world, world.owner, { thread: thread.id, text: "A button. See https://example.com/a" });
  await cellOf(s, "home.buy", "vi").click();
  await box.locator(".said").nth(1).waitFor();
  assert.equal(await box.locator(".said a").getAttribute("href"), "https://example.com/a");
  assert.equal(await box.locator(".said").nth(1).locator("[data-talk]").count(), 0, "somebody else wrote that");

  // one's own is changed
  await box.locator('[data-talk="edit"]').click();
  const change = box.locator(".said .say textarea");
  assert.equal(await box.locator(".said [data-send]").isDisabled(), true);
  await change.fill("Button or title?");
  await s.page.keyboard.press("Control+Enter");
  await box.getByText("edited").waitFor();
  assert.equal(await s.focused(), "Edit");
  assert.equal((await threads(world, "home.buy"))[0].comments[0].text, "Button or title?");

  // resolved, it stands below the open ones; an answer opens it again
  await box.locator('[data-talk="resolve"]').click();
  await box.getByText("1 resolved").waitFor();
  assert.equal(await box.locator(".thread:visible").count(), 0);
  assert.equal(await box.locator(".threads__flip").getAttribute("aria-label"), "Comments");
  await box.getByText("1 resolved").click();
  assert.match(await box.locator(".thread__on").innerText(), /Resolved by You, just now|Resolved by Linh/);
  assert.equal(await box.locator('.thread [data-talk="resolve"]').innerText(), "Open again");
  await box.locator(".thread .say textarea").fill("One more thing");
  await box.locator(".thread [data-send]").click();
  await box.locator("[data-open] .thread").waitFor();
  [thread] = await threads(world, "home.buy");
  assert.deepEqual([thread.resolved_at, thread.comments.length], [null, 3]);

  // a first comment with answers goes without them, and is not to be taken for one that is empty
  const trash = box.locator('.said:first-child [data-talk="delete"]');
  await trash.click();
  assert.equal(await trash.innerText(), "Sure?");
  await s.page.waitForTimeout(400);
  await trash.click();
  await box.locator(".said:first-child").getByText("Deleted").waitFor();
  assert.deepEqual(await box.locator(".said:first-child [data-talk]").count(), 0);
  // the last answer takes the thread along
  await world.project.ok("DELETE", `/comments/${answer.id}`);
  const last = box.locator('.said:last-child [data-talk="delete"]');
  await last.click();
  await s.page.waitForTimeout(400);
  await last.click();
  await box.locator(".thread").waitFor({ state: "detached" });
  assert.deepEqual(await threads(world, "home.buy"), []);
  await box.locator('[data-do="close"]').click();
  assert.equal(await cellOf(s, "home.buy", "vi").locator(".talks").count(), 0);
  await s.close();
});

test("a comment is about one language or about the whole string, and each cell shows what is about it", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const s = await open(world.owner, world.slug, "/translations?langs=vi,ja");
  const box = await s.write("home.buy", "vi");
  await box.locator(".threads__flip").click();
  await box.locator(".threads > .say textarea").fill("How many tickets?");
  await box.locator("[data-whole]").click();
  assert.equal(await box.locator(".threads > .say textarea").getAttribute("placeholder"), "Comment on the string");
  await box.locator(".threads > .say [data-send]").click();
  await box.locator(".thread__on").getByText("Whole string").waitFor();
  assert.equal((await threads(world, "home.buy", "&language=")).length, 1);
  await box.locator('[data-do="close"]').click();
  // the mark stands at the source, which is the string itself, and opens it there
  assert.equal(await cellOf(s, "home.buy", "vi").locator(".talks").count(), 0);
  const mark = s.row("home.buy").locator('[data-nav="talk"]');
  assert.equal(await mark.getAttribute("aria-label"), "home.buy: 1 open thread");
  await mark.click();
  await box.locator(".thread").waitFor();
  assert.equal(await box.locator(".thread__on").isVisible(), false);
  assert.equal(await box.locator("[data-whole]").count(), 0);
  await s.close();
});

test("a right says who may resolve and delete, and whoever only reads can still ask", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TEXTS);
  const vera = await world.join("Vera", "view");
  const linh = await world.join("Linh", "translate", ["vi"]);
  await say(world, world.owner, { key: "home.buy", language: "vi", text: "In Vietnamese" });
  await say(world, world.owner, { key: "home.buy", text: "On all of it" });
  await say(world, vera, { key: "home.buy", language: "ja", text: "In Japanese" });
  const buttons = async (user, tag) => {
    const s = await open(user, world.slug, "/translations?langs=vi,ja");
    await cellOf(s, "home.buy", tag).click();
    await s.page.locator(".thread").nth(1).waitFor();
    const all = await s.page.locator(".thread").evaluateAll((list) => list.map((t) => [t.querySelector(".said__text").textContent, [...t.querySelectorAll("[data-talk]")].filter((b) => !b.hidden).map((b) => b.dataset.talk).join()]));
    await s.close();
    return Object.fromEntries(all);
  };
  assert.deepEqual(await buttons(vera, "vi"), { "In Vietnamese": "", "On all of it": "" });
  assert.deepEqual(await buttons(vera, "ja"), { "In Japanese": "edit,delete,resolve", "On all of it": "" });
  assert.deepEqual(await buttons(linh, "vi"), { "In Vietnamese": "resolve", "On all of it": "" });
  assert.deepEqual(await buttons(world.owner, "ja"), { "In Japanese": "delete,resolve", "On all of it": "edit,delete,resolve" });

  // a text that is missing, and somebody else's to write, opens for a comment
  const s = await open(vera, world.slug, "/translations?langs=vi,ja");
  await cellOf(s, "trip.late", "vi").click();
  const box = s.page.locator(".cell--read");
  await box.locator(".threads__flip").click();
  await box.locator(".threads > .say textarea").fill("Is this one coming?");
  await s.page.keyboard.press("Control+Enter");
  await box.locator(".thread").waitFor();
  await box.locator('[data-do="close"]').click();
  assert.match(await cellOf(s, "trip.late", "vi").innerText(), /missing, 1 open thread/);
  await s.close();
});

test("what is typed stays when the cell changes, when sending fails and when the page is left", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TEXTS);
  const { id: thread } = await say(world, world.owner, { key: "home.buy", language: "vi", text: "First" });
  let broken = false;
  const s = await open(world.owner, world.slug, "/translations?langs=vi", {
    before: (page) =>
      page.route("**/comments", (route) => (broken && route.request().method() === "POST" ? route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "The server is resting." } } }) : route.fallback())),
  });
  const box = s.page.locator(".cell--open");
  await cellOf(s, "home.buy", "vi").click();
  const answer = box.locator(".thread .say textarea");
  const fresh = box.locator(".threads > .say textarea");
  await answer.fill("half an ans");
  await fresh.fill("half a quest");
  // to another string and back
  await cellOf(s, "home.seat", "vi").click();
  await s.page.locator('.cell--open[aria-label="Vietnamese, home.seat"]').waitFor();
  assert.equal(await fresh.count(), 0);
  assert.match(await cellOf(s, "home.buy", "vi").innerText(), /1 open thread, a comment that is not sent/);
  await cellOf(s, "home.buy", "vi").click();
  await answer.waitFor();
  assert.deepEqual([await answer.inputValue(), await fresh.inputValue()], ["half an ans", "half a quest"]);

  // the server refuses: the text stays, with what went wrong under it
  broken = true;
  await fresh.press("Control+Enter");
  await box.locator(".threads > .say").getByText("The server is resting.").waitFor();
  assert.equal(await fresh.inputValue(), "half a quest");
  assert.equal(await box.count(), 1);
  broken = false;

  // another page and back, and the page loaded anew
  await s.page.locator('.rail a[href$="/io"]').click();
  await s.page.locator(".io").waitFor();
  await s.page.goBack();
  await cellOf(s, "home.buy", "vi").click();
  await fresh.waitFor();
  assert.equal(await fresh.inputValue(), "half a quest");
  await s.page.reload();
  await cellOf(s, "home.buy", "vi").click();
  await fresh.waitFor();
  await answer.waitFor();
  assert.deepEqual([await answer.inputValue(), await fresh.inputValue()], ["half an ans", "half a quest"]);
  await fresh.press("Control+Enter");
  await box.locator(".thread").nth(1).waitFor();
  await answer.nth(1).press("Control+Enter");
  await until(() => threads(world, "home.buy").then((all) => all.find((t) => t.id === thread).comments.length), (n) => n === 2);
  assert.equal(await s.page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem("locodeck_comments")).items).length), 0);

  // a page that is left while the comment is on its way says that it did not get there
  broken = true;
  await fresh.fill("never sent");
  await fresh.press("Control+Enter");
  await s.page.locator('.rail a[href$="/io"]').click();
  if (await s.page.locator(".toast").count()) await s.message("Comment not sent");
  await s.page.locator(".rail__me").click();
  await s.page.getByRole("menuitem", { name: "Log out" }).click();
  await s.page.locator('input[type="password"]').waitFor();
  assert.equal(await s.page.evaluate(() => localStorage.getItem("locodeck_comments")), null, "logging out takes it along");
  await s.close();
});

test("of two people with one name the one who was picked is named", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const twins = [await world.join("Sam", "translate"), await world.join("Sam", "translate")];
  const members = await world.project.ok("GET", "/members");
  assert.equal(members.data.filter((m) => m.name === members.data[1].name).length, 2, "both are called the same");
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  const box = await s.write("home.buy", "vi");
  await box.locator(".threads__flip").click();
  const field = box.locator(".threads > .say textarea");
  await field.waitFor();
  await field.pressSequentially("@Sam");
  await box.locator('[role="option"]').nth(1).waitFor();
  await s.page.keyboard.press("ArrowDown");
  const picked = Number(await box.locator('[role="option"][aria-selected="true"]').getAttribute("data-person"));
  await s.page.keyboard.press("Enter");
  // more text before the name moves it along
  await field.press("Home");
  await field.pressSequentially("Hey ");
  await field.press("Control+Enter");
  await box.locator(".thread").waitFor();
  const [{ comments }] = await threads(world, "home.buy");
  const sams = members.data.filter((m) => twins.some((t) => t.id === m.user_id));
  assert.deepEqual(comments[0].mentions.map((m) => m.user_id), [sams[picked].user_id]);
  await s.close();
});

test("the filter finds the strings with open threads", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld({ ...TEXTS, "trip.soon": { en: "Soon" } });
  await say(world, world.owner, { key: "home.buy", language: "vi", text: "One" });
  await say(world, world.owner, { key: "trip.late", text: "Two" });
  await say(world, world.owner, { key: "trip.soon", language: "en", text: "On the source text" });
  await say(world, world.owner, { key: "home.seat", language: "ja", text: "In a language that is not shown" });
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  await s.page.locator('[data-filter="talk"]').click();
  await until(() => s.page.locator(".srow[data-id]").count(), (n) => n === 3);
  assert.match(s.page.url(), /comments=open/);
  await s.page.reload();
  await until(() => s.page.locator(".srow[data-id]").count(), (n) => n === 3);
  assert.equal(await s.page.locator('[data-filter="talk"]').getAttribute("aria-pressed"), "true");
  await s.page.locator('[data-filter="missing"]').click();
  await until(() => s.page.locator(".srow[data-id]").count(), (n) => n === 2);
  assert.doesNotMatch(s.page.url(), /comments=/);
  await s.close();
});

test("choosing all strings with open threads takes those that the list has, also one that is asked about in the source language", { skip: SKIP, timeout: 90_000 }, async () => {
  const keys = Array.from({ length: 102 }, (_, i) => `k.${String(i).padStart(3, "0")}`);
  const world = await newWorld(Object.fromEntries([...keys, "z.quiet"].map((key) => [key, { en: "Text", vi: "Chữ" }])));
  // two people, as one may not ask for that much in ten seconds
  const askers = [world.owner, await world.join("Mai", "edit")];
  await Promise.all(askers.map(async (who, n) => {
    for (const [i, key] of keys.entries()) if (i % 2 === n) await say(world, who, { key, language: i === 101 ? "en" : "vi", text: "Is this right?" });
  }));
  const s = await open(await world.join("Lan", "manage"), world.slug, "/translations?langs=vi&comments=open");
  await s.page.locator('[data-action="pick-shown"]').click();
  await s.page.getByRole("button", { name: "Choose all 102" }).click();
  await s.page.locator('[data-act="tag"]').click();
  await s.page.getByRole("combobox", { name: "Tags" }).fill("asked");
  await s.page.locator(".asks [type=submit]", { hasText: "Tag 102" }).click();
  await s.message("102 strings tagged");
  assert.deepEqual((await world.project.ok("GET", "/tags")).data, [{ tag: "asked", keys: 102 }]);
  await s.close();
});

test("a link leads to its thread, whether it is open, resolved, in a language that is not shown or gone", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TEXTS);
  const { id: vi } = await say(world, world.owner, { key: "home.buy", language: "vi", text: "In Vietnamese" });
  const { id: whole } = await say(world, world.owner, { key: "home.buy", text: "On all of it" });
  const { id: done } = await say(world, world.owner, { key: "home.buy", language: "ja", text: "Settled" });
  await world.project.ok("PATCH", `/comments/${done}`, { resolved: true });
  const look = async (path) => {
    const s = await open(world.owner, world.slug, path);
    await s.page.locator(".thread:focus").waitFor();
    const seen = [await s.page.locator(".cell--open").getAttribute("aria-label"), await s.page.locator(".thread:focus .said__text").innerText(), await s.page.locator(".thread:focus").evaluate((t) => t.getBoundingClientRect().bottom <= innerHeight)];
    assert.doesNotMatch(s.page.url(), /thread=|open=/, "going back to this page does not open it again");
    await s.close();
    return seen;
  };
  assert.deepEqual(await look(linkOf("home.buy", vi, "vi")), ["Vietnamese, home.buy", "In Vietnamese", true]);
  assert.deepEqual(await look(linkOf("home.buy", whole)), ["English, home.buy", "On all of it", true]);
  assert.deepEqual(await look(linkOf("home.buy", done, "ja")), ["Japanese, home.buy", "Settled", true]);
  await world.project.ok("DELETE", `/comments/${vi}`);
  const s = await open(world.owner, world.slug, linkOf("home.buy", vi, "vi"));
  await s.message("This comment is gone");
  assert.equal(await s.page.locator(".cell--open").count(), 1);
  await s.close();
  await world.project.ok("DELETE", "/keys/home.buy");
  const t = await open(world.owner, world.slug, linkOf("home.buy", whole));
  await t.message("This string is gone");
  await t.close();
});

test("a link in an email leads to its thread also after the string was renamed or moved", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const { id: vi } = await say(world, world.owner, { key: "home.buy", language: "vi", text: "In Vietnamese" });
  const { id: whole } = await say(world, world.owner, { key: "home.seat", text: "On all of it" });
  await world.project.ok("PATCH", "/keys/home.buy", { key: "shop.pay" });
  await world.project.ok("PATCH", "/keys/home.seat", { namespace: "shop" });
  // another string has the name now
  await world.write({ "home.seat": { en: "Bench" } });
  const look = async (path) => {
    const s = await open(world.owner, world.slug, path);
    await s.page.locator(".thread:focus").waitFor();
    const seen = [await s.page.locator(".cell--open").getAttribute("aria-label"), await s.page.locator(".thread:focus .said__text").innerText(), await s.page.locator(".search input").inputValue(), await s.page.locator(".srow[data-id]").count()];
    await s.close();
    return seen;
  };
  assert.deepEqual(await look(linkOf("home.buy", vi, "vi")), ["Vietnamese, shop.pay", "In Vietnamese", "shop.pay", 1]);
  await world.project.ok("DELETE", "/keys/home.seat?namespace=default");
  assert.deepEqual(await look(linkOf("home.seat", whole)), ["English, home.seat", "On all of it", "home.seat", 1]);
});

test("what was typed into a thread that is gone waits in the field for a new comment", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TEXTS);
  const linh = await world.join("Linh", "translate", ["vi"]);
  const { id: thread } = await say(world, world.owner, { key: "home.buy", language: "vi", text: "First" });
  const { id: mine } = await say(world, linh, { thread, text: "Mine" });
  const s = await open(linh, world.slug, "/translations?langs=vi");
  const box = s.page.locator(".cell--open");
  const kept = () => s.page.evaluate(() => Object.values(JSON.parse(localStorage.getItem("locodeck_comments"))?.items ?? {}).map((c) => c.text));
  const fresh = box.locator(".threads > .say textarea");
  const leave = async () => {
    await box.locator('[data-do="close"]').click();
    await box.waitFor({ state: "detached" });
  };
  await cellOf(s, "home.buy", "vi").click();
  await box.locator(".said").nth(1).waitFor();
  await box.locator('[data-talk="edit"]').click();
  await box.locator(".said .say textarea").fill("Mine, but better");
  await box.locator(".thread > .thread__end .say textarea").fill("an answer");
  await leave();

  // the comment that was being changed goes, and its thread stays
  await world.project.ok("DELETE", `/comments/${mine}`);
  await cellOf(s, "home.buy", "vi").click();
  await until(() => fresh.inputValue(), Boolean);
  assert.equal(await fresh.inputValue(), "Mine, but better");
  assert.equal(await box.locator(".thread > .thread__end .say textarea").inputValue(), "an answer", "its thread is there");
  await leave();
  // now the thread as well, and what is typed already stands first
  await world.project.ok("DELETE", `/comments/${thread}`);
  await cellOf(s, "home.buy", "vi").click();
  await until(() => fresh.inputValue(), (text) => /an answer/.test(text));
  assert.equal(await fresh.inputValue(), "Mine, but better\n\nan answer");
  assert.deepEqual(await kept(), ["Mine, but better\n\nan answer"]);
  await fresh.press("Control+Enter");
  await box.locator(".thread").waitFor();
  assert.deepEqual(await kept(), []);
  await leave();
  assert.match(await cellOf(s, "home.buy", "vi").innerText(), /1 open thread:/, "nothing is left that was not sent");

  // it goes while somebody writes in it: the text and the keyboard come to the field
  await cellOf(s, "home.buy", "vi").click();
  const answer = box.locator(".thread .say textarea");
  await answer.fill("too late");
  const [{ id: second }] = await threads(world, "home.buy");
  await world.project.ok("DELETE", `/comments/${second}`);
  await answer.press("Control+Enter");
  assert.match(await s.message("Comment not sent"), /not found/);
  assert.deepEqual([await fresh.inputValue(), await box.locator(".thread").count()], ["too late", 0]);
  assert.equal(await fresh.evaluate((f) => f === document.activeElement), true);
  // once it is cleared, nothing is left either
  await fresh.fill("");
  await leave();
  assert.equal(await cellOf(s, "home.buy", "vi").locator(".talks").count(), 0);

  // one's own thread goes with an answer typed in it
  const { id: own } = await say(world, linh, { key: "home.seat", language: "vi", text: "Mine alone" });
  await s.page.reload();
  await cellOf(s, "home.seat", "vi").click();
  await box.locator(".thread .say textarea").fill("and more");
  assert.ok(own);
  const trash = box.locator('[data-talk="delete"]');
  await trash.click();
  await s.page.waitForTimeout(400);
  await trash.click();
  await box.locator(".thread").waitFor({ state: "detached" });
  assert.equal(await fresh.inputValue(), "and more");
  assert.equal(await fresh.evaluate((f) => f === document.activeElement), true);
  await s.close();
});

test("whoever only translates sees what is asked about the source text, in every cell and in the filter", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const linh = await world.join("Linh", "translate", ["vi"]);
  await say(world, world.owner, { key: "home.buy", language: "en", text: "On the source text" });
  await say(world, world.owner, { key: "home.buy", text: "On all of it" });
  await say(world, world.owner, { key: "home.seat", language: "en", text: "Only on the source text" });
  const s = await open(linh, world.slug, "/translations?langs=vi");
  const mark = s.row("home.buy").locator('[data-nav="talk"]');
  assert.equal(await mark.getAttribute("aria-label"), "home.buy: 2 open threads");
  await s.page.locator('[data-filter="talk"]').click();
  await until(() => s.page.locator(".srow[data-id]").count(), (n) => n === 2);
  await cellOf(s, "home.buy", "vi").click();
  const box = s.page.locator(".cell--open");
  await box.locator(".thread").nth(1).waitFor();
  assert.deepEqual((await box.locator(".thread__on").allInnerTexts()).map((text) => text.trim()), ["Whole string", "EN\nEnglish"]);
  assert.equal(await box.locator(".threads__flip").getAttribute("aria-label"), "Comments, 2 open");
  // resolved in one place, it is one less everywhere
  const { data } = await world.project.ok("GET", "/comments?key=home.buy&language=en");
  await world.project.ok("PATCH", `/comments/${data[0].id}`, { resolved: true });
  await box.locator('[data-do="close"]').click();
  await mark.click();
  await box.getByText("1 resolved").waitFor();
  assert.equal(await box.locator(".threads__flip").getAttribute("aria-label"), "Comments, 1 open");
  await box.locator('[data-do="close"]').click();
  assert.equal(await mark.getAttribute("aria-label"), "home.buy: 1 open thread");
  await s.close();
});

test("comments have room on every screen, and a finger finds what to press", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...TEXTS, "home.long": { en: "x", vi: "y" } });
  const long = await signUp("Wolfeschlegelsteinhausenbergerdorff");
  assert.ok(long.id);
  const { id } = await say(world, world.owner, { key: "home.buy", language: "vi", text: `${"Donaudampfschifffahrtsgesellschaft".repeat(3)}\nمرحبا بكم https://example.com/${"a".repeat(80)}` });
  await say(world, world.owner, { thread: id, text: "And an answer" });
  for (const width of [320, 390, 768, 1181, 1440]) {
    const s = await open(world.owner, world.slug, linkOf("home.buy", id, "vi"), { width, height: 800, touch: width < 800 });
    await s.page.locator(".thread:focus").waitFor();
    await s.page.locator('[data-talk="edit"]').first().click();
    await s.page.locator(".threads > .say textarea").fill("@");
    assert.deepEqual(await (width < 800 ? tooSmall(s.page) : s.page.evaluate(() => (document.documentElement.scrollWidth > innerWidth ? ["wide"] : []))), [], `${width} px`);
    // the filters stand in one row, apart from each other
    const tops = await s.page.locator("[data-filter]").evaluateAll((all) => new Set(all.map((b) => Math.round(b.getBoundingClientRect().top))).size);
    assert.equal(tops, 1, `${width} px`);
    await s.close();
  }
});
