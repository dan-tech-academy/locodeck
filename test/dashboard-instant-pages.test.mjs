// The pages around the strings (projects, a project, its settings, the team, notifications, the ways in and
// invites): each is there at once, what is changed in it shows before the server knows, and what could not be
// stored comes back. The API is slowed down, since over a fast one nobody would see the difference.
import { test } from "node:test";
import assert from "node:assert/strict";
import { call, joinAs } from "./strings-api.mjs";
import { SKIP, newWorld, open, until } from "./browser-dashboard.mjs";

const TRIP = { "a.buy": { en: "Buy a ticket", vi: "Mua vé", ja: "切符を買う" }, "b.pay": { en: "Pay", vi: "Trả tiền" }, "c.late": { en: "Late" } };
const LAG = 300;
const slowly = (page) => page.route(/\/v1\//, (route) => setTimeout(() => route.continue().catch(() => {}), LAG));
const does = async (user, method, path, body) => {
  const { status, body: said } = await call(user.token, method, path, body);
  assert.ok(status < 300, `${method} ${path}: ${status} ${JSON.stringify(said)}`);
  return said;
};
const holds = async (read, is) => {
  const last = await until(read, is);
  assert.ok(is(last), `still ${JSON.stringify(last)}`);
};
const now = (page, sel) => page.locator(`#app .view:not([inert]) ${sel}`);

// Goes to another address and writes down each frame: whether the new page is there, and whether anything on it is
// only a shape of what comes.
const goTo = (page, href) =>
  page.evaluate(
    (href) =>
      new Promise((done) => {
        const old = document.querySelector("#app .view");
        const start = performance.now();
        const frames = [];
        location.hash = href;
        const look = () => {
          const view = document.querySelector("#app .view:not([inert])");
          const at = Math.round(performance.now() - start);
          const isNew = Boolean(view) && view !== old;
          frames.push({ at, isNew, isEmpty: !view || !view.textContent.trim() || !view.checkVisibility({ opacityProperty: true }) || Boolean(view.querySelector(".bone, .bones")) });
          const first = frames.find((f) => f.isNew)?.at;
          if ((first !== undefined && at > first + 500) || at > 6000) return done({ first, empty: frames.filter((f) => f.isEmpty).map((f) => f.at) });
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
    href,
  );

test("each page keeps the one before until it is whole, and opens again at once", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.join("Linh", "translate", ["vi"]);
  await does(world.owner, "POST", `/v1/projects/${world.slug}/api-keys`, { name: "build", scopes: "read" });
  const s = await open(world.owner, world.slug, "#/billing", { motion: true, before: slowly });
  const { page } = s;
  await page.locator("h1").first().waitFor();
  await page.waitForFunction(() => !document.querySelector(".view .bone, .view .bones"));
  const pages = ["#/projects", `#/p/${world.slug}`, `#/p/${world.slug}/settings`, "#/team", "#/notifications", "#/sign-in", "#/invites", "#/projects/new"];
  for (const href of pages) {
    const { first, empty } = await goTo(page, href);
    assert.ok(first !== undefined, `${href} came`);
    assert.deepEqual(empty, [], `${href}: nobody sees a page without anything on it`);
  }
  await page.waitForTimeout(1500);
  for (const href of pages) {
    const { first, empty } = await goTo(page, href);
    assert.ok(first < 100, `${href} was open before: ${first} ms`);
    assert.deepEqual(empty, [], href);
    // so that the pages stay below what the API gives an account in ten seconds
    await page.waitForTimeout(1200);
  }
  await s.close();
});

test("a page that opens asks for each thing once, also while the account learns the language of the browser", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("POST", "/deliveries", {});
  // what the page reads last is not there yet when it is drawn, so there is something new for it
  const s = await open(world.owner, world.slug, "/delivery", { motion: true });
  await now(s.page, ".delivery").first().waitFor();
  await until(() => s.asked, (asked) => asked.includes("PATCH /me"));
  await s.page.waitForTimeout(1000);
  const read = s.asked.filter((what) => what.startsWith("GET "));
  assert.deepEqual(read.filter((what, i) => read.indexOf(what) !== i), [], "asked for twice");
  await s.close();
});

test("what changed elsewhere comes in where it stands, and what somebody types stays", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  const { owner, slug } = world;
  const s = await open(owner, slug, "#/projects", { motion: true, before: slowly });
  const { page } = s;
  const settings = `#/p/${slug}/settings`;
  await now(page, ".proj__link").waitFor();
  await goTo(page, settings);
  await goTo(page, `#/p/${slug}`);
  await holds(() => s.page.locator("[data-checks] .tile--good").count(), Boolean);
  await goTo(page, "#/projects");
  // the same card is there after it, with other figures
  const mark = (sel) => now(page, sel).first().evaluate((node) => (node.dataset.marked = "yes"));

  await does(owner, "PUT", `/v1/projects/${slug}/translations`, { namespace: "default", key: "c.late", language: "vi", text: "muộn" });
  await does(owner, "POST", `/v1/projects/${slug}/languages`, { tag: "de", name: "Deutsch" });
  await goTo(page, `#/p/${slug}`);
  await mark('.tube[data-tag="vi"]');
  await holds(() => now(page, '.tube[data-tag="vi"] [data-pct]').innerText(), (text) => text === "100");
  assert.equal(await now(page, '.tube[data-tag="vi"]').getAttribute("data-marked"), "yes", "the tube fills, and is not drawn again");
  assert.equal(await now(page, '.tube[data-tag="de"]').count(), 1);
  await holds(() => page.locator("[data-checks] .tile--warn, [data-checks] a").first().innerText(), (text) => /to fix/.test(text));

  await goTo(page, "#/projects");
  await mark(".proj");
  await does(owner, "POST", "/v1/projects", { name: "Second", slug: `second-${slug}`, base_language: "en" });
  await goTo(page, "#/team");
  await goTo(page, "#/projects");
  await holds(() => now(page, ".proj").count(), (n) => n === 2);

  // in the settings somebody types while the project gets another text from elsewhere
  await does(owner, "PATCH", `/v1/projects/${slug}`, { auto_mt: true });
  await page.evaluate((href) => (location.hash = href), settings);
  const about = now(page, "[data-about] textarea");
  await about.click();
  await page.keyboard.type("Tickets for ferries");
  await holds(() => now(page, "[data-auto] .switch").getAttribute("aria-checked"), (on) => on === "true");
  assert.equal(await now(page, "[data-auto] .switch").getAttribute("aria-checked"), "true");
  assert.equal(await about.inputValue(), "Tickets for ferries");
  assert.equal(await about.evaluate((x) => x === document.activeElement), true);
  await s.close();
});

// Presses `press` and answers with the milliseconds until the first frame in which `there` is on the page, or `gone`
// is not any more. What leaves is a picture outside of the page (`.ghosts`), which nobody can press.
const takes = (page, press, { there = "", gone = "" }) =>
  page.evaluate(
    ({ press, there, gone }) =>
      new Promise((done) => {
        const find = (sel) => [...document.querySelectorAll(sel)].find((x) => !x.closest(".ghosts, [inert]"));
        const start = performance.now();
        find(press).click();
        const look = () => {
          const at = Math.round(performance.now() - start);
          if ((there ? find(there) : !find(gone)) || at > 4000) return done(at);
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
    { press, there, gone },
  );
const nameOf = async (world, user) => (await world.project.ok("GET", "/members")).data.find((p) => p.user_id === user.id).name;
const atOnce = (ms) => assert.ok(ms < 100, `shown after ${ms} ms`);

// The API, slowed down, whose writes can be made to fail: with 500, or without any answer.
const moody = () => {
  const mood = { fails: "" };
  mood.before = (page) =>
    page.route(/\/v1\//, async (route) => {
      await new Promise((ok) => setTimeout(ok, LAG));
      if (route.request().method() === "GET" || !mood.fails) return route.continue().catch(() => {});
      if (mood.fails === "gone") return route.abort().catch(() => {});
      return route.fulfill({ status: 500, json: { error: { code: "internal", message: "Something broke." } } }).catch(() => {});
    });
  return mood;
};
const FAILS = ["500", "gone"];

test("languages come, go and change their names at once, and are as they were when that fails", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  const mood = moody();
  const s = await open(world.owner, world.slug, "", { motion: true, mayFail: true, before: mood.before });
  const { page } = s;
  const tags = () => now(page, ".tube[data-tag]").evaluateAll((all) => all.map((x) => x.dataset.tag));
  const stored = async () => (await world.project.ok("GET", "")).languages.map((l) => `${l.tag}${l.is_base ? "*" : ""}`);
  await now(page, '.tube[data-tag="vi"]').waitFor();

  await page.locator('[data-action="add"]').click();
  await page.locator("[data-pick-search]").fill("german");
  atOnce(await takes(page, '.pick[data-tag="de"]', { there: '.tube[data-tag="de"]' }));
  assert.deepEqual(await tags(), ["de", "ja", "vi"]);
  assert.equal(await page.evaluate(() => document.activeElement.closest(".tube")?.dataset.tag), "de", "the keyboard is at the new one");
  assert.deepEqual(await until(stored, (all) => all.includes("de")), ["en*", "de", "ja", "vi"]);

  // a language that was just added is filled once the server knows it
  const menu = async (tag, item) => {
    await now(page, `.tube[data-tag="${tag}"] [data-action="lang"]`).click();
    await page.getByRole("menuitem", { name: item }).click();
  };
  const sure = async (gone) => {
    await page.waitForTimeout(400);
    return takes(page, ".menu .is-armed", gone);
  };
  await menu("de", "Remove");
  atOnce(await sure({ gone: '.tube[data-tag="de"]' }));
  assert.deepEqual(await until(stored, (all) => !all.includes("de")), ["en*", "ja", "vi"]);

  await menu("ja", "Rename");
  const field = now(page, ".tube__name");
  await field.fill("Nihongo");
  await field.press("Enter");
  assert.equal(await now(page, '.tube[data-tag="ja"] [data-name]').innerText(), "Nihongo", "without waiting for the server");
  await holds(async () => (await world.project.ok("GET", "")).languages.find((l) => l.tag === "ja").name, (name) => name === "Nihongo");

  for (const fails of FAILS) {
    mood.fails = fails;
    await now(page, '[data-action="add"]').click();
    await page.locator("[data-pick-search]").fill("french");
    atOnce(await takes(page, '.pick[data-tag="fr"]', { there: '.tube[data-tag="fr"]' }));
    await now(page, ".tube--pick .oops:not([hidden])").waitFor();
    assert.deepEqual(await tags(), ["ja", "vi"], `${fails}: it is not there after all`);
    await now(page, '[data-action="add-close"]').click();

    await menu("vi", "Remove");
    atOnce(await sure({ gone: '.tube[data-tag="vi"]' }));
    await now(page, '.tube[data-tag="vi"]').waitFor();
    assert.equal(await now(page, '.tube[data-tag="vi"] [data-pct]').innerText(), "67", "with all it had");
    await s.message("Didn’t change");

    await menu("ja", "Rename");
    await field.fill("Japanese words");
    await field.press("Enter");
    await s.message("Didn’t rename");
    assert.equal(await field.inputValue(), "Japanese words", `${fails}: what was typed is in the field again`);
    await field.press("Escape");
    assert.equal(await now(page, '.tube[data-tag="ja"] [data-name]').innerText(), "Nihongo");
    await page.locator("[data-toast-close]").evaluateAll((all) => all.forEach((x) => x.click()));
  }
  assert.deepEqual(await stored(), ["en*", "ja", "vi"]);

  // another base takes the place of the one before
  mood.fails = "";
  await menu("vi", "Make base");
  atOnce(await sure({ there: '.tube[data-tag="en"]' }));
  assert.deepEqual(await tags(), ["en", "ja"]);
  assert.deepEqual(await until(stored, (all) => all[0] === "vi*"), ["vi*", "en", "ja"]);
  await s.close();
});

test("the settings show a choice at once, and a text that was not stored stays in its field", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  const { owner, slug } = world;
  await does(owner, "POST", `/v1/projects/${slug}/api-keys`, { name: "build", scopes: "read" });
  await does(owner, "POST", `/v1/projects/${slug}/webhooks`, { url: "https://example.com/hook", events: ["key.created"] });
  const linh = await world.join("Linh", "translate", ["vi"]);
  const who = await nameOf(world, linh);
  const mood = moody();
  const s = await open(owner, slug, "/settings", { motion: true, mayFail: true, before: mood.before });
  const { page } = s;
  await now(page, '[data-owned="keys"] li').waitFor();
  await now(page, `[data-person="${linh.id}"]`).waitFor();
  const project = () => world.project.ok("GET", "");

  atOnce(await takes(page, "[data-auto] .switch", { there: '[data-auto] .switch[aria-checked="true"]' }));
  await holds(project, (it) => it.auto_mt);
  // pressed three times in a row, the last press counts
  for (let i = 0; i < 3; i++) await now(page, "[data-auto] .switch").click();
  assert.equal(await now(page, "[data-auto] .switch").getAttribute("aria-checked"), "false");
  assert.equal((await until(project, (it) => !it.auto_mt)).auto_mt, false);

  // a new name is in the rail too, before the server knows it
  const name = now(page, "[data-name] input");
  await name.fill("Ferries");
  atOnce(await takes(page, "[data-name] button", { there: '.rail [aria-label*="Ferries"]' }));
  assert.equal(await now(page, "[data-name] button").isVisible(), false);
  await holds(project, (it) => it.name === "Ferries");
  await goTo(page, "#/projects");
  assert.equal(await now(page, ".proj__link").innerText(), "Ferries");
  await goTo(page, `#/p/${slug}/settings`);

  for (const fails of FAILS) {
    mood.fails = fails;
    await now(page, "[data-auto] .switch").click();
    assert.equal(await now(page, "[data-auto] .switch").getAttribute("aria-checked"), "true");
    await s.message("Didn’t change");
    assert.equal(await now(page, "[data-auto] .switch").getAttribute("aria-checked"), "false", fails);

    await name.fill("Nothing");
    await now(page, "[data-name] button").click();
    await s.message("Didn’t rename");
    assert.equal(await name.inputValue(), "Nothing");
    assert.equal(await now(page, "[data-name] button").isVisible(), true, "to save it again");
    assert.equal(await page.locator('.rail [aria-label*="Nothing"]').count(), 0);
    await name.press("Escape");
    assert.equal(await name.inputValue(), "Ferries");

    const gone = '[data-owned="keys"] li';
    await now(page, "[data-drop]").click();
    await page.waitForTimeout(400);
    atOnce(await takes(page, "[data-drop]", { gone }));
    await s.message("Still there: build");
    assert.equal(await now(page, gone).count(), 1, "the key is still there");

    await now(page, `[data-person="${linh.id}"]`).click();
    await page.getByRole("dialog").getByText("Can view").click();
    atOnce(await takes(page, "dialog [data-dlg-submit]", { there: `[data-person="${linh.id}"][aria-label="${who}: Can view"]` }));
    await s.message("Didn’t change");
    await holds(() => now(page, `[data-person="${linh.id}"]`).getAttribute("aria-label"), (says) => says === `${who}: Can translate Vietnamese`);
    assert.equal(await now(page, `[data-person="${linh.id}"]`).getAttribute("aria-label"), `${who}: Can translate Vietnamese`);
    await page.locator("[data-toast-close]").evaluateAll((all) => all.forEach((x) => x.click()));
  }

  // what was typed when the page was left, and could not be stored, is in its field on the next visit
  await now(page, "[data-about] textarea").fill("Tickets for ferries");
  await goTo(page, "#/projects");
  await s.message("Didn’t save");
  await goTo(page, `#/p/${slug}/settings`);
  assert.equal(await now(page, "[data-about] textarea").inputValue(), "Tickets for ferries");
  mood.fails = "";
  await now(page, "[data-about] button").click();
  await holds(project, (it) => it.about === "Tickets for ferries");

  await now(page, "[data-drop]").click();
  await page.waitForTimeout(400);
  await now(page, "[data-drop]").click();
  await now(page, '[data-owned="keys"] .list__none').waitFor();
  await holds(async () => (await world.project.ok("GET", "/api-keys")).data.length, (n) => n === 0);
  await s.close();
});

test("what the settings could not store is in its field again after the tab was loaded anew, until it is stored or taken back", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  const { owner, slug } = world;
  const mood = moody();
  const s = await open(owner, slug, "/settings", { mayFail: true, before: mood.before });
  const { page } = s;
  const field = { name: now(page, "[data-name] input"), about: now(page, "[data-about] textarea") };
  const save = (what) => now(page, `[data-${what}] button`);
  const anew = async () => {
    await page.reload();
    await field.about.waitFor();
  };
  const was = await field.name.inputValue();
  mood.fails = "500";

  // refused after the page was left
  await field.name.fill("Ferries");
  await save("name").click();
  await goTo(page, "#/projects");
  await s.message("Didn’t rename");
  await goTo(page, `#/p/${slug}/settings`);
  assert.equal(await field.name.inputValue(), "Ferries");
  await anew();
  assert.equal(await field.name.inputValue(), "Ferries");
  // refused in front of whoever typed it, who then goes on typing
  await field.about.fill("Tickets");
  await save("about").click();
  await s.message("Didn’t save");
  await field.about.fill("Tickets for ferries");
  await anew();
  assert.deepEqual([await field.name.inputValue(), await field.about.inputValue()], ["Ferries", "Tickets for ferries"]);

  mood.fails = "";
  await save("about").click();
  await holds(() => world.project.ok("GET", ""), (it) => it.about === "Tickets for ferries");
  await field.name.press("Escape");
  await holds(() => page.evaluate(() => sessionStorage.getItem("locodeck_unsaved")), (kept) => kept === null);
  await anew();
  assert.deepEqual([await field.name.inputValue(), await field.about.inputValue()], [was, "Tickets for ferries"]);
  assert.equal(await save("name").isVisible(), false);
  await s.close();
});

test("a text of the settings that was refused goes over no newer one when the page is left", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  const { owner, slug } = world;
  const about = async () => (await world.project.ok("GET", "")).about;
  // the next changes that are refused, one after the other
  const refused = [];
  const s = await open(owner, slug, "/settings", {
    mayFail: true,
    before: (page) =>
      page.route(/\/v1\/projects\/[^/]+$/, async (route) => {
        if (route.request().method() !== "PATCH") return route.fallback();
        const isRefused = refused.shift();
        await new Promise((ok) => setTimeout(ok, LAG));
        return isRefused ? route.fulfill({ status: 500, json: { error: { code: "internal", message: "Something broke." } } }) : route.continue().catch(() => {});
      }),
  });
  const { page } = s;
  const field = now(page, "[data-about] textarea");
  const leave = async () => {
    await goTo(page, "#/projects");
    await page.waitForTimeout(3 * LAG);
  };
  const back = async () => {
    await goTo(page, `#/p/${slug}/settings`);
    return field.inputValue();
  };

  // the second is typed while the first is on its way, and stored as the page is left
  refused.push(true);
  await field.fill("First");
  await now(page, "[data-about] button").click();
  await field.fill("First and second");
  await leave();
  assert.equal(await about(), "First and second");
  assert.equal(await back(), "First and second");
  await leave();
  assert.equal(await about(), "First and second");

  // the same with both of them saved by a press: nothing waits any more once the second is there
  await back();
  const kept = () => page.evaluate(() => sessionStorage.getItem("locodeck_unsaved"));
  refused.push(true);
  for (const text of ["Third", "Third and fourth"]) {
    await field.fill(text);
    await now(page, "[data-about] button").click();
  }
  await holds(about, (text) => text === "Third and fourth");
  await holds(kept, (all) => all === null);
  // and the one that was refused then is a text like any other
  await field.fill("Third");
  await leave();
  assert.equal(await about(), "Third");
  await back();

  // somebody else stores one while it waits, and nobody sees that here
  refused.push(true);
  await field.fill("Mine");
  await now(page, "[data-about] button").click();
  await s.message("Didn’t save");
  await does(owner, "PATCH", `/v1/projects/${slug}`, { about: "Of Bo" });
  await page.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(), "Mine");
  await leave();
  assert.equal(await about(), "Of Bo");
  assert.equal(await back(), "Mine", "it still waits for a press");
  await now(page, "[data-about] button").click();
  await holds(about, (text) => text === "Mine");

  // one that was taken back with Escape is gone, and the same words typed again are a new text
  refused.push(true);
  await field.fill("Fourth");
  await now(page, "[data-about] button").click();
  await holds(kept, (all) => all !== null);
  await field.press("Escape");
  assert.deepEqual([await field.inputValue(), await kept()], ["Mine", null]);
  await field.fill("Fourth");
  await leave();
  assert.equal(await about(), "Fourth");
  await s.close();
});

test("a note that was refused has its field also in a language without one, and goes with its project", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP, { languages: ["vi", "ja", "de", "fr", "es", "it", "pt", "ko"] });
  const { owner, slug } = world;
  const mood = moody();
  const s = await open(owner, slug, "/settings", { mayFail: true, before: mood.before });
  const { page } = s;
  const notes = now(page, "form[data-note]");
  await now(page, "[data-more-notes]").click();
  assert.equal(await notes.count(), 0);
  await page.getByRole("menuitem").first().click();
  const tag = await notes.getAttribute("data-note");
  mood.fails = "500";
  await notes.locator("textarea").fill("Say du");
  await notes.locator("button").click();
  await until(() => page.locator(".toast").count(), (n) => n > 0);
  await page.reload();
  await notes.waitFor();
  assert.deepEqual([await notes.getAttribute("data-note"), await notes.locator("textarea").inputValue()], [tag, "Say du"]);

  mood.fails = "";
  await now(page, "[data-end] [data-open]").click();
  await now(page, '[data-end] [name="typed"]').fill(slug);
  await now(page, '[data-end] button[type="submit"]').click();
  await until(() => page.evaluate(() => location.hash), (hash) => hash === "#/projects");
  await holds(() => page.evaluate(() => sessionStorage.getItem("locodeck_unsaved")), (all) => all === null);
  await s.close();
});

test("a right on the team, a switch of the notifications and a mark at the bell show at once", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  const linh = await world.join("Linh", "translate", ["vi"]);
  const mood = moody();
  const s = await open(world.owner, world.slug, "#/team", { motion: true, mayFail: true, before: mood.before });
  const { page } = s;
  const right = `li[data-id="${linh.id}"] [data-job]`;
  await now(page, right).waitFor();
  const says = () => now(page, right).getAttribute("aria-label");
  const review = async () => {
    await now(page, right).click();
    await page.getByRole("dialog").getByText("Can review").click();
    return takes(page, "dialog [data-dlg-submit]", { there: `${right}[aria-label$="Can review Vietnamese"]` });
  };
  mood.fails = "500";
  atOnce(await review());
  await s.message("Didn’t change");
  await holds(says, (text) => /Can translate/.test(text));
  assert.match(await says(), /Can translate Vietnamese/);
  mood.fails = "";
  // an invite that is being written stays while the team around it changes
  await now(page, "[data-open]").first().click();
  await page.locator('[data-invite] [name="email"]').fill("somebody@example.com");
  atOnce(await review());
  await holds(async () => (await call(world.owner.token, "GET", "/v1/team")).body.members[0].projects[0].permission, (it) => it === "review");
  await page.waitForTimeout(3 * LAG);
  assert.equal(await page.locator('[data-invite] [name="email"]').inputValue(), "somebody@example.com");
  await page.locator("[data-invite] [data-shut]").click();
  await s.close();

  await world.project.ok("POST", "/comments", { namespace: "default", key: "a.buy", language: "vi", text: `@${await nameOf(world, linh)} look`, mentions: [linh.id] });
  const hers = await open(linh, world.slug, "#/notifications", { motion: true, mayFail: true, before: mood.before });
  const named = '[data-email="mention"]';
  await now(hers.page, named).waitFor();
  // texts to translate, texts to approve, and that she was named
  await hers.page.locator(".rail__bell b").filter({ hasText: "3" }).waitFor();
  atOnce(await takes(hers.page, named, { there: `${named}[aria-checked="false"]` }));
  await holds(async () => (await call(linh.token, "GET", "/v1/notifications/settings")).body.email.mention, (on) => !on);
  mood.fails = "gone";
  await now(hers.page, named).click();
  await hers.message("Didn’t change");
  assert.equal(await now(hers.page, named).getAttribute("aria-checked"), "false");

  // the list came with the number, so it is there with the press
  atOnce(await takes(hers.page, ".rail__bell", { there: ".surface .news" }));
  assert.equal(await hers.page.locator(".surface .bones").count(), 0);
  atOnce(await takes(hers.page, ".surface [data-all]", { there: ".rail__bell b[hidden]" }));
  assert.equal(await hers.page.locator(".surface .is-new").count(), 0);
  await hers.message("Didn’t mark as read");
  // texts to translate, texts to approve, and that she was named
  await hers.page.locator(".rail__bell b").filter({ hasText: "3" }).waitFor();
  assert.equal(await hers.page.locator(".surface .is-new").count(), 3, "nothing was marked");
  mood.fails = "";
  atOnce(await takes(hers.page, ".surface [data-all]", { there: ".rail__bell b[hidden]" }));
  await holds(async () => (await call(linh.token, "GET", "/v1/notifications")).body.unread, (n) => n === 0);
  await hers.close();
});

test("a page that is asked for right after a change waits for it, and one that is gone says so", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const { owner, slug } = world;
  const s = await open(owner, slug, "", { motion: true, before: slowly });
  const { page } = s;
  await now(page, '[data-action="add"]').click();
  await page.locator("[data-pick-search]").fill("german");
  const refused = [];
  page.on("response", (res) => res.status() >= 400 && refused.push(`${res.status()} ${res.url()}`));
  await takes(page, '.pick[data-tag="de"]', { there: '.tube[data-tag="de"]' });
  await goTo(page, `#/p/${slug}/translations?langs=de`);
  await now(page, "h1").filter({ hasText: "Strings" }).waitFor();
  assert.deepEqual(refused, [], "nothing was asked about a language that the server did not have yet");
  assert.ok((await world.project.ok("GET", "")).languages.some((l) => l.tag === "de"));

  await goTo(page, `#/p/${slug}/settings`);
  await goTo(page, `#/p/${slug}`);
  await goTo(page, "#/projects");
  await does(owner, "DELETE", `/v1/projects/${slug}`);
  for (const path of ["", "/settings"]) {
    await goTo(page, `#/p/${slug}${path}`);
    await now(page, ".state__title").waitFor();
    assert.equal(await now(page, ".tube, [data-name] input").count(), 0, `${path}: nothing of it is left`);
  }
  await goTo(page, "#/projects");
  await holds(() => now(page, ".proj").count(), (n) => n === 0);
  await s.close();
});

// Writes down what motion.js plays from here on: on what, for which reason, and where it begins.
const watchMotion = (page) =>
  page.evaluate(() => {
    window.played = [];
    const { animate } = Element.prototype;
    Element.prototype.animate = function (frames, options) {
      window.played.push({ on: this.dataset.tag ?? this.closest("[data-id]")?.dataset.id ?? "", same: this.dataset.same ?? "", id: options.id, part: options.pseudoElement ?? "", from: frames[0].transform ?? "", to: frames.at(-1).transform ?? "", leaves: Boolean(this.closest("[inert]")) });
      return animate.call(this, frames, options);
    };
  });
const played = (page) => page.evaluate(() => window.played.splice(0));
const settled = (page) => page.waitForFunction(() => document.getAnimations().every((a) => a.playState === "finished" || a.effect.getComputedTiming().endTime === Infinity));

test("a card opens into its page and closes again, and the mark of the rail goes along", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "", { motion: true, before: slowly });
  const { page } = s;
  await now(page, ".tube").first().waitFor();
  await goTo(page, "#/projects");
  await settled(page);
  await watchMotion(page);
  const same = (tag) => `${world.slug} ${tag}`;

  await goTo(page, `#/p/${world.slug}`);
  const opened = (await played(page)).filter((p) => p.id === "unfold");
  assert.deepEqual(opened.map((p) => p.same).sort(), [same("ja"), same("vi")], "the mark of each language becomes its tube");
  assert.ok(opened.every((p) => !p.leaves && /^translate\(/.test(p.from) && p.to === "none"));
  assert.equal(await now(page, ".tube.in").count(), 0, "it does not come in a second time");

  await goTo(page, "#/projects");
  const closed = (await played(page)).filter((p) => p.id === "unfold");
  assert.deepEqual(closed.map((p) => p.same).sort(), [same("ja"), same("vi")]);
  assert.ok(closed.every((p) => p.leaves && p.from === "none" && /^translate\(/.test(p.to)), "and the tube closes to the mark on the page that leaves");
  await goTo(page, `#/p/${world.slug}`);

  // the mark goes from item to item, sideways where the rail lies at the bottom
  for (const [width, way] of [[1280, /^translate\(0px, -?\d[\d.]*px\)/], [400, /^translate\(-?\d[\d.]*px, 0px\)/]]) {
    await page.setViewportSize({ width, height: 800 });
    await settled(page);
    await played(page);
    await page.locator('.rail a[data-id="files"]').click();
    await page.locator('.rail a[data-id="files"][aria-current]').waitFor();
    const [mark, ...more] = (await played(page)).filter((p) => p.part === "::before");
    assert.equal(more.length, 0);
    assert.equal(mark.on, "files");
    assert.match(mark.from, way);
    assert.notEqual(mark.from.replace(/ scaleX.*/, ""), "translate(0px, 0px)");
    await now(page, "h1").filter({ hasText: "Files" }).waitFor();
    await page.locator('.rail a[data-id="project"]').click();
    await now(page, ".tube").first().waitFor();
    assert.equal(await page.locator(".rail [aria-current]").count(), 1);
  }
  await s.close();
});

test("cards come in once, and the one that was pressed shows that its page is on the way", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const { owner, slug } = world;
  const s = await open(owner, slug, "#/projects", { motion: true, before: slowly });
  const { page } = s;
  await now(page, ".proj__link").waitFor();
  const begun = () => page.evaluate(() => (window.begun = [], document.addEventListener("animationstart", (e) => window.begun.push(e.animationName))));
  await settled(page);
  await begun();
  await does(owner, "PATCH", `/v1/projects/${slug}`, { name: "Ferries" });
  // it opens as it was, and the new name comes in without the cards coming again
  await goTo(page, "#/notifications");
  await goTo(page, "#/projects");
  await page.evaluate(() => (window.begun.length = 0));
  await now(page, ".proj__link").filter({ hasText: "Ferries" }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.begun.filter((name) => name === "rise")), []);

  // no page of it is here: the card shows that it was pressed, and the rail names the project
  const other = await newWorld(TRIP);
  await joinAs(other.owner, other, owner, "view");
  await page.reload();
  const link = now(page, `.proj[data-id="${other.slug}"] .proj__link`);
  await link.waitFor();
  const name = await link.innerText();
  await settled(page);
  await page.evaluate((slug) => document.querySelector(`.proj[data-id="${slug}"] .proj__link`).click(), other.slug);
  await now(page, `.proj[data-id="${other.slug}"]:has(.is-going)`).waitFor();
  assert.equal(await now(page, `.proj[data-id="${other.slug}"]`).evaluate((card) => getComputedStyle(card).animationName), "going");
  assert.equal(await page.locator('.rail a[data-id="project"]').getAttribute("aria-label"), name);
  await now(page, ".tube").first().waitFor();
  assert.equal(await page.locator(".is-going").count(), 0);
  await s.close();
});

test("who asks for less motion gets none, and everything is where it belongs", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "#/projects");
  const { page } = s;
  await now(page, ".proj__link").waitFor();
  await watchMotion(page);
  await now(page, ".proj__link").click();
  await now(page, ".tube").first().waitFor();
  await page.locator('.rail a[data-id="settings"]').click();
  await now(page, "[data-name] input").waitFor();
  await page.locator(".rail__logo").click();
  await now(page, ".proj__link").waitFor();
  assert.deepEqual(await played(page), []);
  assert.equal(await page.locator(".ghosts > *").count(), 0);
  await s.close();
});
