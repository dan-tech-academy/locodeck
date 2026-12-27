// The dashboard shows a change before the server has it, and goes on to the next page meanwhile. This is what may
// not go wrong with that: a page that shows what was refused, a text or a secret that is gone with its page, and a
// page that is there and cannot be seen. The API is slowed down, since over a fast one all of it is over too soon.
import { test } from "node:test";
import assert from "node:assert/strict";
import { call } from "./strings-api.mjs";
import { SKIP, newWorld, open, until } from "./browser-dashboard.mjs";

const TRIP = { "a.buy": { en: "Buy a ticket for {name}", vi: "Mua vé", ja: "切符を買う" }, "b.pay": { en: "Pay", vi: "Trả tiền" } };
const LAG = 200;
const BROKEN = { status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "Something went wrong" } }) };

// A page over a slow API. `s.refuse(method, path, after)` has the server refuse this from now on, `s.refuse()` nothing.
async function slow(user, slug, path, options = {}) {
  let refused = null;
  const s = await open(user, slug, path, {
    mayFail: true,
    ...options,
    before: (page) =>
      page.route(/\/v1\//, (route) => {
        const isIt = refused && route.request().method() === refused.method && route.request().url().includes(refused.path);
        setTimeout(() => (isIt ? route.fulfill(BROKEN) : route.continue()).catch(() => {}), isIt ? refused.after : LAG);
      }),
  });
  const { page } = s;
  return Object.assign(s, {
    refuse: (method, path, after = LAG) => (refused = method ? { method, path, after } : null),
    go: (hash) => page.evaluate((hash) => (location.hash = hash), hash),
    at: (sel) => page.locator(`#app .view:not([inert]) ${sel}`),
    // the page is whole, and what is asked for behind it has come
    whole: async (sel) => {
      await page.locator(`#app .view:not([inert]) ${sel}`).first().waitFor();
      await page.waitForTimeout(5 * LAG);
    },
  });
}
const holds = async (read, is) => {
  const last = await until(read, is);
  assert.ok(is(last), `still ${JSON.stringify(last)}`);
};
const menu = (page, says) => page.getByRole("menu").getByRole("menuitem", { name: says });

test("what the server refuses after its page was left is taken back on the page that shows it by then", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("POST", "/api-keys", { name: "build", scopes: "read" });
  const s = await slow(world.owner, world.slug, "#/projects");
  const { page, at, go, whole } = s;
  const home = `#/p/${world.slug}`;
  await whole(".proj__link");
  await go(`${home}/glossary`);
  await whole("[data-new]");
  await go(`${home}/settings`);
  await whole("[data-name] input");

  // the projects were open before, so they are there at once, with the new name
  s.refuse("PATCH", `/v1/projects/${world.slug}`, 3 * LAG);
  const { name } = await world.project.ok("GET", "");
  await at("[data-name] input").fill("Another name");
  await at("[data-name] button").click();
  await go("#/projects");
  await at(".proj__link").first().waitFor();
  assert.equal(await at(".proj__link").first().innerText(), "Another name");
  await s.message("Something went wrong");
  await holds(() => at(".proj__link").first().innerText(), (says) => says === name);

  // left and opened again: a switch, and a key that would look as if it was revoked
  await go(`${home}/settings`);
  await whole("[data-auto] .switch");
  s.refuse("PATCH", `/v1/projects/${world.slug}`, 4 * LAG);
  const was = await at("[data-auto] .switch").getAttribute("aria-checked");
  await at("[data-auto] .switch").click();
  await go(`${home}/glossary`);
  await at("[data-new]").first().waitFor();
  await go(`${home}/settings`);
  await at("[data-auto] .switch").waitFor();
  assert.notEqual(await at("[data-auto] .switch").getAttribute("aria-checked"), was);
  await holds(() => at("[data-auto] .switch").getAttribute("aria-checked"), (is) => is === was);
  await page.waitForTimeout(5 * LAG);

  s.refuse("DELETE", "/api-keys", 4 * LAG);
  const drop = at('[data-owned="keys"] [data-drop]');
  await drop.click();
  await page.waitForTimeout(450);
  await drop.click();
  await go(`${home}/glossary`);
  await at("[data-new]").first().waitFor();
  await go(`${home}/settings`);
  await at('[data-owned="keys"] .list__none').waitFor();
  await holds(() => at('[data-owned="keys"] li').count(), (n) => n === 1);
  await s.close();
});

test("a list that was changed and left at once shows again what the server refused to change", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("PATCH", "/glossary", { set: [{ term: "Ferry", keep: true, new: true }] });
  await world.project.ok("POST", "/deliveries", { name: "Web" });
  await world.project.ok("POST", "/sites", { origin: "https://example.com" });
  const s = await slow(world.owner, world.slug, "/settings");
  const { page, at, go, whole } = s;
  const home = `#/p/${world.slug}`;
  await whole("[data-name] input");
  // away and back while the server still thinks about it
  const awayAndBack = async (path, sel) => {
    await go(`${home}/settings`);
    await at("[data-name] input").waitFor();
    await go(`${home}${path}`);
    await at(sel).first().waitFor();
  };

  await go(`${home}/glossary`);
  await whole(".word");
  s.refuse("PATCH", "/glossary", 5 * LAG);
  await at(".word [data-more]").click();
  await menu(page, "Delete").click();
  await page.waitForTimeout(450);
  await page.getByRole("menu").getByRole("menuitem").last().click();
  await holds(() => at(".word").count(), (n) => n === 0);
  await awayAndBack("/glossary", ".bar");
  assert.equal(await at(".word").count(), 0, "it is on its way still");
  await s.message("Something went wrong");
  await holds(() => at(".word").count(), (n) => n === 1);

  await go(`${home}/delivery`);
  await whole(".delivery");
  s.refuse("PATCH", "/deliveries", 5 * LAG);
  await at('.delivery [data-do="change"]').click();
  await at('.delivery form input[name="name"]').fill("Renamed");
  await page.keyboard.press("Enter");
  await awayAndBack("/delivery", ".delivery");
  assert.equal(await at(".delivery h2").first().innerText(), "Renamed");
  await holds(() => at(".delivery h2").first().innerText(), (name) => name === "Web");
  await page.waitForTimeout(5 * LAG);

  s.refuse("DELETE", "/sites", 5 * LAG);
  await at("[data-site-off]").click();
  await page.waitForTimeout(450);
  if (await at("[data-site-off]").count()) await at("[data-site-off]").click();
  await holds(() => at("[data-site]").count(), (n) => n === 0);
  await awayAndBack("/delivery", ".delivery");
  await holds(() => at("[data-site]").count(), (n) => n === 1);
  await s.close();
});

test("what was just added stays when a page that was left hears of its own change only now", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("POST", "/deliveries", { name: "Web" });
  const s = await slow(world.owner, world.slug, "/delivery");
  const { page, at, go, whole } = s;
  const home = `#/p/${world.slug}`;
  await whole(".delivery");
  await page.route(/\/deliveries\/[^/]+$/, (route) => setTimeout(() => route.fallback().catch(() => {}), route.request().method() === "PATCH" ? 40 * LAG : 0));
  await at('.delivery [data-do="change"]').click();
  await at('.delivery form input[name="name"]').fill("Renamed");
  await page.keyboard.press("Enter");
  await go(`${home}/settings`);
  await at("[data-name] input").waitFor();
  await go(`${home}/delivery`);
  await at(".delivery").first().waitFor();
  await at("[data-new]").first().click();
  await at('form input[name="name"]').last().fill("Phone");
  await page.keyboard.press("Enter");
  const names = () => at(".delivery h2").allInnerTexts();
  await holds(names, (all) => all.includes("Phone"));
  const seen = [];
  for (let i = 0; i < 60; i++) {
    seen.push((await names()).includes("Phone"));
    await page.waitForTimeout(200);
  }
  assert.ok(seen.every(Boolean), `there or not: ${seen.map(Number).join("")}`);
  assert.deepEqual((await names()).toSorted(), ["Phone", "Renamed"]);
  await s.close();
});

test("news from elsewhere waits for a secret that shows once, and for a form in which something was only chosen", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("POST", "/webhooks", { url: "https://example.com/one", events: ["translation.updated"] });
  await world.project.ok("POST", "/deliveries", { name: "Web" });
  const s = await slow(world.owner, world.slug, "/settings");
  const { page, at, go, whole } = s;
  const home = `#/p/${world.slug}`;
  await whole('[data-owned="keys"] .list__none');
  await go(`${home}/delivery`);
  await whole(".delivery");
  // with another language the settings are drawn again as a whole
  await world.project.ok("POST", "/languages", { tag: "ko" });
  await go(`${home}/settings`);
  await at('[data-owned="keys"] [data-new]').click();
  await at('[data-owned="keys"] [data-make] input[name="name"]').fill("Build server");
  await page.keyboard.press("Enter");
  const secret = at('[data-owned="keys"] [data-fresh] .fresh');
  await secret.waitFor();
  const says = await secret.innerText();
  await page.waitForTimeout(6 * LAG);
  assert.equal(await secret.innerText(), says, "it is there for as long as the page is");

  await go(`${home}/delivery`);
  await whole(".delivery");
  await world.project.ok("POST", "/languages", { tag: "fr" });
  await go(`${home}/settings`);
  await at('[data-owned="hooks"] [data-more]').click();
  await menu(page, "Edit").click();
  const form = at('[data-owned="hooks"] li form');
  await form.locator("label.chip").nth(1).click();
  await at('[data-owned="hooks"] h2').click();
  await page.waitForTimeout(6 * LAG);
  assert.ok(await form.locator("input[type=checkbox]").nth(1).isChecked());

  // an address of its own, with nothing typed yet
  await world.project.ok("POST", "/languages", { tag: "de" });
  await go(`${home}/delivery`);
  await at(".bar [data-new]").click();
  const another = at("[data-another] form");
  await another.locator("button").first().click();
  await page.waitForTimeout(6 * LAG);
  assert.equal(await another.count(), 1);
  await s.close();
});

test("what was typed is there again when it is refused while the next page is on its way", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("POST", "/webhooks", { url: "https://example.com/one", events: ["translation.updated"] });
  const s = await slow(world.owner, world.slug, "/settings");
  const { page, at, go, whole } = s;
  const home = `#/p/${world.slug}`;
  await whole("[data-name] input");

  // the glossary was not open yet, and waits for what is on its way
  s.refuse("PATCH", `/v1/projects/${world.slug}`);
  await at("[data-name] input").fill("My long new name");
  await at("[data-name] button").click();
  await go(`${home}/glossary`);
  await whole("[data-new]");
  await s.message("Something went wrong");
  await go(`${home}/settings`);
  await at("[data-name] input").waitFor();
  assert.equal(await at("[data-name] input").inputValue(), "My long new name");
  assert.ok(await at("[data-name] button").isVisible(), "and can be saved");
  // news from elsewhere, with which the page would be drawn again, waits for it
  await go(`${home}/glossary`);
  await whole("[data-new]");
  await world.project.ok("POST", "/languages", { tag: "fr" });
  await go(`${home}/settings`);
  await at("[data-name] input").waitFor();
  await page.waitForTimeout(8 * LAG);
  assert.equal(await at("[data-name] input").inputValue(), "My long new name");
  await at("[data-name] input").press("Escape");
  await page.waitForTimeout(5 * LAG);

  // the address of a webhook, and the name of a language: the message sends them again
  s.refuse("PATCH", "/webhooks/");
  await at('[data-owned="hooks"] [data-more]').click();
  await menu(page, "Edit").click();
  const url = at('[data-owned="hooks"] form input[name="url"]');
  await url.fill("https://example.com/a/new/address");
  await url.press("Enter");
  await go(`${home}/io`);
  await s.message("Try again");
  s.refuse();
  await page.locator(".toast:not(.is-leaving) [data-toast-action]").last().click();
  await holds(async () => (await world.project.ok("GET", "/webhooks")).data[0].url, (now) => now === "https://example.com/a/new/address");

  await go(home);
  await whole('.tube[data-tag="vi"]');
  s.refuse("PATCH", "/languages/vi");
  await at('.tube[data-tag="vi"] [data-action="lang"]').click();
  await menu(page, "Rename").click();
  await at('.tube[data-tag="vi"] input[name="name"]').fill("Tiếng Việt miền Nam");
  await page.keyboard.press("Enter");
  await go(`${home}/checks`);
  await s.message("Try again");
  // on the page of the project again, the name that is stored now comes in by itself
  await go(home);
  await at('.tube[data-tag="vi"]').waitFor();
  s.refuse();
  await page.locator(".toast:not(.is-leaving) [data-toast-action]").last().click();
  await holds(() => at('.tube[data-tag="vi"] [data-name]').innerText(), (name) => name.includes("miền Nam"));
  await s.close();
});

test("what was chosen just after a page opened again stays when its news come", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await slow(world.owner, world.slug, "/checks");
  const { page, at, go, whole } = s;
  const home = `#/p/${world.slug}`;
  await whole('[data-deck] [data-tag="vi"]');
  await go(`${home}/glossary`);
  await whole("[data-new]");
  await world.project.ok("POST", "/languages", { tag: "fr" });
  await world.write({ "a.buy": { fr: "Acheter" } });
  await go(`${home}/checks`);
  await at('[data-deck] [data-tag="vi"]').click();
  const pressed = () => at('[data-deck] [data-tag][aria-pressed="true"]').evaluateAll((all) => all.map((x) => x.dataset.tag));
  assert.deepEqual(await pressed(), ["vi"]);
  await at('[data-deck] [data-tag="fr"]').waitFor();
  await page.waitForTimeout(3 * LAG);
  assert.deepEqual(await pressed(), ["vi"]);
  assert.match(await page.evaluate(() => location.hash), /langs=vi/);

  // which file it is to be stands in no address
  await go(`${home}/io`);
  await whole("[data-file]");
  await go(`${home}/glossary`);
  await at("[data-new]").first().waitFor();
  await world.project.ok("POST", "/languages", { tag: "de" });
  await go(`${home}/io`);
  await at('.out [data-tag="ja"]').click();
  await at(".out [data-state]").nth(1).click();
  const file = () => at('.out [aria-pressed="true"]').evaluateAll((all) => all.map((x) => x.dataset.tag ?? x.dataset.state).filter((x) => x !== undefined));
  const chosen = await file();
  assert.ok(chosen.includes("ja"));
  await page.waitForTimeout(8 * LAG);
  assert.deepEqual(await file(), chosen);
  await s.close();
});

test("the way to connect that was chosen stays when the project at hand is gone", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  await call(world.owner.token, "POST", "/v1/projects", { name: "Second", slug: `second-${world.slug}`, base_language: "en" });
  const s = await slow(world.owner, world.slug, "");
  const { page, at, go, whole } = s;
  await whole(".tube");
  await go("#/developers");
  await whole("[data-projects]");
  await go("#/team");
  await whole(".seat");
  await world.project.ok("DELETE", "");
  await go("#/developers");
  await at('[data-go="cli"]').click();
  const way = () => at('[data-go][aria-pressed="true"]').getAttribute("data-go");
  await holds(() => at("[data-projects]").innerText().catch(() => "Second"), (name) => name.includes("Second"));
  await page.waitForTimeout(3 * LAG);
  assert.deepEqual([await way(), await page.evaluate(() => location.hash.split("?")[0])], ["cli", "#/developers/cli"]);
  await s.close();
});

test("a menu or a dialog that was opened while the next page was on its way goes with its page", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.join("Linh", "translate", ["vi"]);
  const s = await slow(world.owner, world.slug, "");
  const { page, at, go, whole } = s;
  await whole('.tube[data-tag="vi"]');
  await go("#/team");
  await at('.tube[data-tag="vi"] [data-action="lang"]').click();
  await page.getByRole("menu").waitFor();
  await whole("[data-job]");
  assert.equal(await page.getByRole("menu").count(), 0);
  await go("#/memory");
  await at("[data-job]").first().click();
  await page.locator("dialog[open]").waitFor();
  await page.waitForFunction(() => !document.querySelector(".view:not([inert]) [data-job]"));
  assert.equal(await page.locator("dialog[open]").count(), 0);
  // the rail stays, and so does what was opened there
  await whole(".view, h1");
  await go("#/developers");
  await page.locator(".rail__me").click();
  await page.getByRole("menu").waitFor();
  await whole("[data-go]");
  assert.equal(await page.getByRole("menu").count(), 1);
  await s.close();
});

test("the app can be seen again after a page that has the window for itself", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await slow(world.owner, world.slug, "#/projects", { motion: true });
  const { page, at, go, whole } = s;
  await whole(".proj__link");
  for (const [bare, sel] of [["#/projects/new", "form"], ["#/invites", "h1"]]) {
    await go(bare);
    await whole(sel);
    await go("#/projects");
    await whole(".proj__link");
    assert.ok(await at(".proj__link").first().evaluate((x) => x.checkVisibility({ opacityProperty: true })), `after ${bare}`);
    assert.equal(await page.locator(".app").evaluate((x) => getComputedStyle(x).opacity), "1");
  }
  // two of them in a row, the second one while the app still fades
  await go("#/projects/new");
  await whole("form");
  await go("#/invites");
  await whole("h1");
  await go("#/team");
  await whole(".seat");
  await page.evaluate(() => {
    history.back();
    setTimeout(() => history.back(), 110);
  });
  await whole("form");
  await go("#/projects");
  await whole(".proj__link");
  assert.equal(await page.locator(".app").evaluate((x) => getComputedStyle(x).opacity), "1");
  await s.close();
});
