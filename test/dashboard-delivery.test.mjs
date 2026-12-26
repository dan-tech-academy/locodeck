// The page of the addresses that apps load their strings from: making one, what it says of itself while texts
// change, its versions, and the sites that may be edited in place. The words and the code to copy run in Node,
// the rest in Chromium (test/browser-dashboard.mjs) against the server.
import "./speak.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SKIP, contrast, newWorld, open, tooSmall, until } from "./browser-dashboard.mjs";

globalThis.location ??= { origin: "https://locodeck.test", hash: "" };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document ??= {};
const { siteOf, snippetsOf, stateOf } = await import("../public/js/views/delivery.js");

// ---------- the pure parts ----------

const LIVE = { live_version: 3, version: 3, held: false, pending: false, automatic: true, error: null };

test("an address says in a few words whether it shows what the project has", () => {
  const says = (change) => {
    const { id, says, act } = stateOf({ ...LIVE, ...change });
    return [id, says, act];
  };
  assert.deepEqual(says({}), ["live", "Live", undefined]);
  assert.deepEqual(says({ pending: true }), ["going", "Publishing", undefined]);
  assert.deepEqual(says({ pending: true, waits_until: new Date(Date.now() + 12 * 60_000).toISOString() }), ["waiting", "Publishes in 12 minutes", "Publish now"]);
  assert.deepEqual(says({ pending: true, automatic: false }), ["waiting", "Changes wait", "Publish"]);
  assert.deepEqual(says({ error: "It is too large" }), ["failed", "Didn’t publish", "Publish"]);
  assert.deepEqual(says({ held: true, live_version: 2, pending: true }), ["held", "Held at version 2", "Follow the project"]);
  // nothing goes out while an older version is held, so an error from before is over
  assert.equal(says({ held: true, live_version: 2, error: "It is too large" })[0], "held");
});

test("the code to copy fits the format, the languages and the namespaces of the address", () => {
  const project = { languages: [{ tag: "vi" }, { tag: "en", is_base: true }, { tag: "ja" }] };
  const url = "https://cdn.example/p/Ab3";
  const of = (change) => snippetsOf({ url, format: "json", extension: "json", languages: null, namespaces: null, ...change }, project);

  const [react, plain] = of({});
  assert.deepEqual([react.id, plain.id], ["react", "fetch"]);
  for (const line of ['import { Locodeck, useT } from "@locodeck/react";', "useT()", `from="${url}"`, 'language="vi"', 'fallback="en"']) assert.ok(react.code.includes(line), line);
  assert.ok(plain.code.includes(`"${url}/vi.json"`) && plain.code.includes("answer.json()"));

  // who hosts it has the texts edited there, and locodeck.app is where the package goes by itself
  const here = globalThis.location;
  try {
    for (const [origin, line] of [["https://locodeck.example", '\n  editing="https://locodeck.example"\n>'], ["https://locodeck.app", '\n  fallback="en"\n>']]) {
      globalThis.location = { origin, hash: "" };
      assert.ok(of({})[0].code.includes(line), origin);
      assert.equal(of({})[0].code.includes("editing"), origin !== "https://locodeck.app");
    }
  } finally {
    globalThis.location = here;
  }

  // a folder for the namespace, and no language to fall back to that is not there
  const [own, file] = of({ format: "flat-json", languages: ["ja"], namespaces: ["check out"] });
  assert.ok(own.code.includes('useT("check out")') && own.code.includes('language="ja"') && !own.code.includes("fallback"));
  assert.ok(file.code.includes(`"${url}/check%20out/ja.json"`));

  const [i18next, other] = of({ format: "i18next" });
  assert.deepEqual([i18next.id, other.id], ["i18next", "fetch"]);
  assert.ok(i18next.code.includes(`loadPath: "${url}/{{lng}}.json"`) && i18next.code.includes('fallbackLng: "en"'));
  // nothing but bytes to fetch for what no package reads
  const yaml = of({ format: "yaml", extension: "yaml", languages: ["en"] });
  assert.equal(yaml.length, 1);
  assert.ok(yaml[0].code.includes(`"${url}/en.yaml"`) && yaml[0].code.includes("answer.text()"));
});

test("the address of a site is taken as somebody types it", () => {
  assert.equal(siteOf(" shop.example/cart?x=1 "), "https://shop.example");
  assert.equal(siteOf("HTTPS://Shop.example"), "https://shop.example");
  assert.equal(siteOf("localhost:3000"), "http://localhost:3000");
  assert.equal(siteOf("http://127.0.0.1:5173/"), "http://127.0.0.1:5173");
  assert.equal(siteOf("localhost.example.com"), "https://localhost.example.com");
  for (const [typed, says] of [["", /Type the address/], ["a b", /no address/], ["http://shop.example", /Start it with https/], ["ftp://shop.example", /Start it with https/]]) {
    assert.throws(() => siteOf(typed), (err) => says.test(err.message) && err.details.field === "origin", typed);
  }
});

// ---------- in a browser ----------

const TEXTS = { "home.buy": { en: "Buy ticket", vi: "Mua vé", ja: "購入" }, "checkout/pay": { en: "Pay", vi: "Trả tiền", ja: "支払う" } };
const state = (s, name) => (name ? s.page.locator(".delivery").filter({ has: s.page.getByRole("heading", { name, exact: true }) }) : s.page.locator(".delivery").first());
const says = (s, text, name) => state(s, name).locator('[role="status"][data-part="state"]').getByText(text, { exact: true }).waitFor({ timeout: 20_000 });
const doing = (s, what, name) => state(s, name).locator(`[data-do="${what}"]`);
const listed = async (world) => (await world.project.ok("GET", "/deliveries")).data;
// what the page sent that changes something, without where it went
const sent = (s) => s.asked.filter((line) => /^(?!GET).*\/(deliveries|sites)\b/.test(line)).map((line) => line.replace(/\/projects\/[^/]+/, "").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, "ID"));
const file = async (url, name) => {
  const res = await fetch(`${url}/${name}`);
  return res.ok ? res.json() : res.status;
};

test("a project without an address shows what one does, says who can read it, and makes it with one press", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const s = await open(world.owner, world.slug, "/io");
  // there and back from the files, and there from the page of the project
  await s.page.getByRole("link", { name: "Delivery" }).click();
  await s.page.getByRole("heading", { name: "Change a text. Your app has it." }).waitFor();
  assert.equal(await s.page.locator('.rail [aria-current="page"]').getAttribute("aria-label"), "Files");
  await s.page.getByRole("link", { name: "Back to Files" }).click();
  await s.page.getByRole("heading", { name: "Take out" }).waitFor();
  await s.page.evaluate((slug) => (location.hash = `#/p/${slug}`), world.slug);
  await s.page.locator(".ship").getByRole("link", { name: "Delivery" }).click();

  // what it does is there to be tried
  const [text, app] = [s.page.getByLabel("A text to try it with"), s.page.getByLabel("In the app")];
  assert.equal(await app.innerText(), await text.inputValue());
  await text.fill("Ride now");
  assert.equal(await app.innerText(), "Buy ticket", "it is on its way");
  assert.ok(await s.page.locator(".play.is-going").count());
  await until(() => app.innerText(), (now) => now === "Ride now");
  assert.equal(await app.innerText(), "Ride now");
  await text.fill("");
  assert.equal(await until(() => app.innerText(), (now) => now === "buy_button"), "buy_button", "an app without a text shows its key");
  assert.deepEqual(sent(s), []);

  // whoever makes the address knows before that everybody can read it
  const button = s.page.getByRole("button", { name: "Make the address" });
  assert.ok(await s.page.getByText("Everybody who has the address can read these texts.").isVisible());
  assert.equal(await s.page.locator(".sites").isVisible(), false, "sites come with the first address");
  assert.equal(await s.page.getByRole("button", { name: "New" }).isVisible(), false);
  await button.focus();
  await s.page.keyboard.press("Enter");
  await says(s, "Live");
  assert.deepEqual(sent(s), ["POST /deliveries"]);
  assert.equal(await s.focused(), "Copy", "the address is what somebody came for");

  const [made] = await listed(world);
  assert.deepEqual([made.name, made.format, made.languages, made.state, made.automatic], ["Website", "json", null, "translated,reviewed", true]);
  assert.equal(await state(s).locator(".address__url").innerText(), made.url);
  assert.equal(await state(s).locator("[data-copy]").first().getAttribute("data-copy"), made.url);
  assert.match(await s.text(".delivery__name"), /^Website Published just now$/);
  assert.match(await state(s).locator(".tally").innerText(), /^texts\s+6\s+in 6 files\s+\d+ B$/);
  assert.deepEqual(await state(s).locator(".delivery__out .chip").allInnerTexts(), ["All languages", "JSON", "Every text", "By itself"]);
  assert.deepEqual(await state(s).locator('.delivery__out [role="img"]').evaluateAll((all) => all.map((x) => x.getAttribute("aria-label"))), ["EN, English", "JA, 日本語", "VI, Tiếng Việt"]);
  assert.deepEqual(await file(made.url, "vi.json"), { home: { buy: "Mua vé" } });

  // the code to copy has the address in it
  const code = state(s).locator(".delivery__use code");
  assert.ok((await code.innerText()).includes(`from="${made.url}"`));
  assert.ok((await code.innerText()).includes(`editing="${await s.page.evaluate(() => location.origin)}"`));
  await state(s).getByRole("button", { name: "fetch" }).click();
  assert.ok((await code.innerText()).includes(`"${made.url}/ja.json"`));
  assert.equal(await s.focused(), "fetch", "the keyboard stays where it was");
  await s.close();
});

test("what the feature does plays once by itself where motion is wanted, and stops for whoever types", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(null);
  const s = await open(world.owner, world.slug, "/delivery", { before: (page) => page.emulateMedia({ reducedMotion: "no-preference" }) });
  const [text, app] = [s.page.getByLabel("A text to try it with"), s.page.getByLabel("In the app")];
  await app.waitFor();
  assert.equal(await app.innerText(), "Buy");
  assert.equal(await until(() => app.innerText(), (now) => now === "Buy ticket"), "Buy ticket");
  assert.equal(await text.inputValue(), "Buy ticket");

  await s.page.reload();
  await text.fill("Go");
  await s.page.waitForTimeout(1500);
  assert.deepEqual([await text.inputValue(), await app.innerText()], ["Go", "Go"]);
  await s.close();
});

test("an address can be made with a choice, and changed later in the same form", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  await world.project.ok("PATCH", "/keys/home.buy", { tags: ["web"] });
  const s = await open(world.owner, world.slug, "/delivery");
  const form = s.page.locator("form.goes");
  await s.page.getByRole("button", { name: "Choose what goes out" }).click();
  assert.equal(await s.page.evaluate(() => document.activeElement.name), "name");
  assert.ok(await form.getByText("Everybody who has the address can read these texts.").isVisible());
  // out of it again with nothing made
  await s.page.keyboard.press("Escape");
  assert.equal(await s.focused(), "Choose what goes out");
  await s.page.keyboard.press("Enter");

  await form.getByLabel("Name", { exact: true }).fill("Android app");
  await form.getByRole("button", { name: "Format: JSON" }).click();
  const formats = await s.page.getByRole("menuitem").allInnerTexts();
  assert.ok(formats.some((f) => f.startsWith("Android")) && !formats.some((f) => /Excel|CSV|String Catalog/.test(f)), "only those with one language in a file");
  assert.deepEqual(await s.texts(".menu__header"), ["Web", "Phone apps", "Other"]);
  await s.page.getByRole("menuitem", { name: /^Android/ }).click();
  assert.equal(await s.focused(), "Format: Android");
  // all of them, then all but one
  const all = form.getByRole("button", { name: "All languages" });
  assert.equal(await all.getAttribute("aria-pressed"), "true");
  await form.locator('[data-tag="ja"]').click();
  assert.equal(await all.getAttribute("aria-pressed"), "false");
  assert.equal(await s.page.evaluate(() => document.activeElement.dataset.tag), "ja");
  await form.locator('[data-tag="en"]').click();
  await form.locator('[data-tag="vi"]').click();
  assert.equal(await form.locator('[data-tag="vi"]').getAttribute("aria-pressed"), "true", "one language stays");
  await form.getByLabel("Namespaces").fill("default, checkout");
  await form.getByRole("button", { name: "Tags" }).click();
  await s.page.locator('.tagrow[data-name="web"] [data-with]').click();
  await s.page.keyboard.press("Escape");
  await form.getByRole("button", { name: "Only web, let go" }).waitFor();
  await form.getByText("Approved only").click();
  await form.getByRole("switch", { name: "Publishes by itself" }).focus();
  await s.page.keyboard.press("Space");
  await form.getByRole("button", { name: "Make the address" }).click();
  await says(s, "Live");
  const [made] = await listed(world);
  assert.deepEqual(
    [made.name, made.format, made.languages, made.namespaces, made.tag, made.state, made.automatic],
    ["Android app", "android-xml", ["vi"], ["default", "checkout"], "web", "reviewed", false],
  );
  assert.deepEqual((await state(s).locator(".delivery__out .chip").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()), ["Android", "Approved only", "By hand", "Namespace default", "Namespace checkout", "Tag web"]);

  // only what is another now goes to the server, and a name makes no new version
  const bodies = [];
  s.page.on("request", (r) => r.method() === "PATCH" && bodies.push(r.postDataJSON()));
  await doing(s, "change").click();
  assert.deepEqual([await form.getByLabel("Name", { exact: true }).inputValue(), await form.getByLabel("Namespaces").inputValue()], ["Android app", "default, checkout"]);
  assert.equal(await form.getByRole("switch", { name: "Approved only" }).getAttribute("aria-checked"), "true");
  await form.getByRole("button", { name: "Save" }).click();
  await form.waitFor({ state: "detached" });
  assert.deepEqual(bodies, []);
  assert.equal(await s.focused(), "Change");
  await s.page.keyboard.press("Enter");
  await form.getByLabel("Name", { exact: true }).fill("  ");
  await s.page.keyboard.press("Enter");
  await form.getByText("Give it a name.").waitFor();
  await form.getByLabel("Name", { exact: true }).fill("Phone");
  await s.page.keyboard.press("Enter");
  await s.page.getByRole("heading", { name: "Phone" }).waitFor();
  assert.deepEqual(bodies, [{ name: "Phone" }]);
  assert.equal((await listed(world))[0].version, 1);

  // what the server refuses stays with the form
  await s.page.route(/\/deliveries\/[^/]+$/, (route) => route.fulfill({ status: 400, json: { error: { code: "too_large", message: "This delivery is larger than 25 MB." } } }), { times: 1 });
  await doing(s, "change").click();
  await form.locator("[data-all]").click();
  await form.getByRole("button", { name: "Only web, let go" }).click();
  await form.getByRole("button", { name: "Save" }).click();
  await form.getByText("This delivery is larger than 25 MB.").waitFor();
  await form.getByRole("button", { name: "Save" }).click();
  await form.waitFor({ state: "detached" });
  assert.deepEqual(bodies.at(-1), { languages: null, tag: "" });
  assert.deepEqual([(await listed(world))[0].languages, (await listed(world))[0].tag], [null, null]);
  await says(s, "Changes wait");
  await s.close();
});

test("changes that wait go out with a press, and an older version comes back and is let go of", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TEXTS);
  const made = await world.project.ok("POST", "/deliveries", { automatic: false });
  await world.write({ "home.buy": { vi: "Mua ngay" } });
  const s = await open(world.owner, world.slug, "/delivery");
  await says(s, "Changes wait");
  assert.deepEqual(await file(made.url, "vi.json"), { home: { buy: "Mua vé" } });
  await doing(s, "publish").focus();
  await s.page.keyboard.press("Enter");
  await says(s, "Live");
  assert.equal(await s.page.locator('[data-do="publish"]').count(), 0);
  assert.notEqual(await s.page.evaluate(() => document.activeElement.tagName), "BODY", "the keyboard has a place when the button is gone");

  // the versions side by side, the newest last
  const versions = state(s).getByRole("group", { name: "Versions, the newest last" }).getByRole("button");
  await until(() => versions.count(), (n) => n === 2);
  assert.deepEqual(await versions.evaluateAll((all) => all.map((x) => x.getAttribute("aria-label"))), ["Version 1", "Version 2, live"]);
  const [first, second] = await versions.locator(".num").evaluateAll((all) => all.map((x) => x.getBoundingClientRect().height));
  assert.ok(first > second, "six files changed in the first, and one in the other");
  // Tab leads to the one that is live, and the arrows to the others
  assert.deepEqual(await versions.evaluateAll((all) => all.map((x) => x.tabIndex)), [-1, 0]);
  await versions.last().focus();
  await s.page.keyboard.press("ArrowLeft");
  assert.equal(await s.focused(), "Version 1");
  await s.page.keyboard.press("Enter");
  const one = s.page.locator(".past__say");
  assert.match((await one.innerText()).replace(/\s+/g, " "), new RegExp(`^Version 1 just now, by trip-\\d+ 6 files changed checkout/en\\.json, checkout/ja\\.json, checkout/vi\\.json and 3 more Bring back$`));
  assert.equal(await s.focused(), "Version 1");

  await one.getByRole("button", { name: "Bring back" }).click();
  await says(s, "Held at version 1");
  assert.equal((await listed(world))[0].live_version, 1);
  assert.equal(await one.getByRole("button").count(), 0, "it is there already");
  assert.equal(await s.focused(), "Version 1, live");
  await until(async () => (await file(made.url, "vi.json")).home.buy, (now) => now === "Mua vé", 150);
  // it stays, whatever changes
  await world.write({ "home.buy": { vi: "Mua luôn" } });
  await s.page.reload();
  await s.page.getByText("Newer changes wait").waitFor();
  await doing(s, "publish").click();
  await says(s, "Live");
  const [now] = await listed(world);
  assert.deepEqual([now.version, now.live_version, now.held, now.pending], [3, 3, false, false]);
  await until(() => versions.count(), (n) => n === 3);
  assert.deepEqual(sent(s), ["POST /deliveries/ID/publish", "POST /deliveries/ID/versions/1/live", "POST /deliveries/ID/publish"]);
  await s.close();
});

test("a history that is long shows its end, and the rest with a press", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const { id } = await world.project.ok("POST", "/deliveries", { automatic: false });
  for (let i = 0; i < 11; i++) {
    await world.write({ "home.buy": { vi: `Mua ${i}` } });
    await world.project.ok("POST", `/deliveries/${id}/publish`);
  }
  const s = await open(world.owner, world.slug, "/delivery");
  const versions = s.page.locator(".past__one");
  await versions.first().waitFor();
  assert.deepEqual([await versions.count(), await versions.first().innerText()], [10, "3"]);
  await s.page.getByRole("button", { name: "2 older" }).click();
  assert.deepEqual([await versions.count(), await versions.first().innerText()], [12, "1"]);
  assert.notEqual(await s.page.evaluate(() => document.activeElement.tagName), "BODY");
  await versions.first().focus();
  await s.page.keyboard.press("End");
  assert.equal(await s.focused(), "Version 12, live");
  // one that is live and older than those is never out of sight
  await world.project.ok("POST", `/deliveries/${id}/versions/1/live`);
  await s.page.reload();
  await s.page.getByRole("button", { name: "Version 1, live" }).waitFor();
  await s.close();
});

test("a changed text goes out by itself, and the page says so without being loaded again", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TEXTS);
  await world.project.ok("POST", "/deliveries", { name: "Shop" });
  await world.write({ "home.buy": { vi: "Mua ngay" } });
  const s = await open(world.owner, world.slug, "/delivery");
  await says(s, "Publishing");
  // a form that is open stays as it is meanwhile
  await doing(s, "change").click();
  await s.page.locator("form.goes").getByLabel("Name", { exact: true }).fill("Shop 2");
  await says(s, "Live");
  assert.equal(await s.page.locator("form.goes").getByLabel("Name", { exact: true }).inputValue(), "Shop 2");
  assert.equal(await s.page.evaluate(() => document.activeElement.name), "name");
  await s.page.keyboard.press("Escape");
  await s.page.getByRole("button", { name: "Version 2, live" }).click();
  assert.match(await s.text(".past__say"), /just now, by itself 1 file changed vi\.json$/);
  await s.close();
});

test("the page asks ever more rarely, not at all while nobody sees it, and stops when it is left", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  await world.project.ok("POST", "/deliveries", {});
  let looks = 0;
  const s = await open(world.owner, world.slug, "/delivery", {
    before: async (page) => {
      await page.clock.install();
      await page.route(/\/deliveries$/, async (route) => {
        looks++;
        const response = await route.fetch();
        const { data } = await response.json();
        await route.fulfill({ response, json: { data: data.map((d) => ({ ...d, pending: true })) } });
      });
    },
  });
  await says(s, "Publishing");
  // lets time go by in steps, so that an answer can come in between
  const pass = async (seconds) => {
    const before = looks;
    for (let i = 0; i < seconds * 2; i++) {
      await s.page.clock.runFor(500);
      await s.page.waitForTimeout(15);
    }
    return looks - before;
  };
  assert.equal(looks, 1);
  const soon = await pass(10);
  assert.ok(soon >= 2 && soon <= 4, `${soon} in the first ten seconds`);
  const later = await pass(60);
  assert.ok(later >= 1 && later <= 4, `${later} in the minute after that`);

  const seen = (is) =>
    s.page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event("visibilitychange"));
    }, !is);
  await seen(false);
  assert.equal(await pass(120), 0, "nobody sees it");
  await seen(true);
  assert.ok((await pass(3)) >= 1, "it asks soon after somebody is back");
  await s.page.getByRole("link", { name: "Back to Files" }).click();
  await s.page.getByRole("heading", { name: "Take out" }).waitFor();
  assert.equal(await pass(120), 0, "it was left");
  await s.close();
});

test("a change that is refused can be taken back in the form", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  await world.project.ok("POST", "/deliveries", {});
  const s = await open(world.owner, world.slug, "/delivery");
  await says(s, "Live");
  await doing(s, "change").click();
  const form = s.page.locator("form.goes");
  const approved = form.getByRole("switch", { name: "Approved only" });
  await approved.click();
  await form.getByRole("button", { name: "Save" }).click();
  await form.getByText("It would have no strings any more, so the last version stays.").waitFor();
  // the change stands, and the page behind the form says so
  await says(s, "Didn’t publish");
  assert.equal((await listed(world))[0].state, "reviewed");
  await approved.click();
  await form.getByRole("button", { name: "Save" }).click();
  await form.waitFor({ state: "detached" });
  await says(s, "Live");
  const [now] = await listed(world);
  assert.deepEqual([now.state, now.version, now.error], ["translated,reviewed", 1, null]);
  await s.close();
});

test("what does not go out says why, and what the format cannot hold is one press away", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...TEXTS, "2 fast": { en: "Go", vi: "Đi" } });
  await world.project.ok("POST", "/deliveries", { name: "Android", format: "android-xml" });
  await world.project.ok("PATCH", "/keys/home.buy", { tags: ["web"] });
  await world.project.ok("POST", "/deliveries", { name: "Web", tag: "web" });
  await world.project.ok("PATCH", "/keys/home.buy", { tags: [] });
  await until(async () => (await listed(world)).find((d) => d.name === "Web").error, Boolean, 200);
  const s = await open(world.owner, world.slug, "/delivery");
  await says(s, "Didn’t publish", "Web");
  await state(s, "Web").getByText("It would have no strings any more, so the last version stays.").waitFor();
  await doing(s, "publish", "Web").click();
  await says(s, "Live", "Web");
  assert.match(await state(s, "Web").locator(".tally").innerText(), /^texts\s+0\s/);

  const left = state(s, "Android").locator("details.left");
  await left.locator("summary").focus();
  await s.page.keyboard.press("Enter");
  assert.equal(await left.locator("summary").innerText(), "2 texts left out");
  const why = await left.locator("li").allInnerTexts();
  assert.equal(why.length, 2);
  assert.match(why[0].replace(/\s+/g, " "), /^2 fast en: /);
  await s.close();
});

test("an error of the server is told where it happened, and the next press works", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const down = { status: 503, json: { error: { code: "storage_unavailable", message: "The storage is not there." } } };
  const failing = (s, path, method) => {
    let on = true;
    return s.page.route(path, (route) => (on && route.request().method() === method ? ((on = false), route.fulfill(down)) : route.fallback()));
  };
  const s = await open(world.owner, world.slug, "/delivery");
  await failing(s, /\/deliveries$/, "POST");
  const button = s.page.getByRole("button", { name: "Make the address" });
  await button.click();
  await s.page.locator(".begin").getByText("The storage is not there.").waitFor();
  assert.equal(await s.focused(), "Make the address");
  await button.click();
  await says(s, "Live");

  // the versions alone are missing: the rest of the page is there
  await failing(s, /\/versions$/, "GET");
  await s.page.reload();
  await says(s, "Live");
  await s.page.locator(".delivery__past").getByText("The storage is not there.").waitFor();
  await s.page.getByRole("button", { name: "Try again" }).click();
  await s.page.getByRole("button", { name: "Version 1, live" }).waitFor();

  // one that somebody else deleted meanwhile
  const [{ id }] = await listed(world);
  await world.project.ok("DELETE", `/deliveries/${id}`);
  await doing(s, "more").click();
  await s.page.getByRole("menuitem", { name: /^Replace the address/ }).click();
  await s.page.waitForTimeout(400);
  await s.page.getByRole("menuitem", { name: /^Stop the old one/ }).click();
  await s.message("There is no such delivery");
  await s.page.getByRole("heading", { name: "Change a text. Your app has it." }).waitFor();
  assert.equal(await s.focused(), "Make the address", "the keyboard has a place on what is left");

  // the page itself
  await failing(s, /\/deliveries$/, "GET");
  await s.page.reload();
  await s.page.getByText("The storage is not there.").waitFor();
  await s.page.getByRole("button", { name: "Try again" }).click();
  await button.waitFor();
  await s.close();
});

test("an address is replaced or deleted only with a second press, which says what stops", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TEXTS);
  const made = await world.project.ok("POST", "/deliveries", { name: "Shop" });
  const s = await open(world.owner, world.slug, "/delivery");
  await doing(s, "more").click();
  assert.deepEqual(await s.texts(".menu__item"), ["Replace the address The old one stops. Every app needs the new one.", "Delete Apps get no texts from it any more."]);
  await s.page.getByRole("menuitem", { name: /^Replace/ }).click();
  const asked = s.page.getByRole("menuitem", { name: /^Stop the old one\?/ });
  await asked.waitFor();
  await s.page.keyboard.press("Escape");
  assert.deepEqual(sent(s), [], "a question is no answer");
  await doing(s, "more").focus();
  await s.page.keyboard.press("Enter");
  await s.page.keyboard.press("Enter");
  await asked.waitFor();
  await s.page.waitForTimeout(400);
  await s.page.keyboard.press("Enter");
  await s.message("This is the new address");
  const [now] = await listed(world);
  assert.notEqual(now.url, made.url);
  assert.equal(await state(s).locator(".address__url").innerText(), now.url);
  assert.ok((await state(s).locator(".delivery__use code").innerText()).includes(now.url));
  assert.equal(await s.focused(), "More for Shop");
  assert.deepEqual(await file(now.url, "vi.json"), { home: { buy: "Mua vé" } });
  assert.equal(await until(() => file(made.url, "vi.json"), (got) => got === 404, 250), 404);

  // another one beside it: that one cannot do the same, so it is chosen in the form
  await s.page.getByRole("button", { name: "New" }).click();
  const form = s.page.locator("form.goes");
  const name = form.getByLabel("Name", { exact: true });
  assert.equal(await name.inputValue(), "Website");
  await s.page.keyboard.press("Enter");
  await says(s, "Live", "Website");
  assert.deepEqual(await s.texts(".delivery h2"), ["Shop", "Website"]);
  // the next one has to be told apart from it
  await s.page.getByRole("button", { name: "New" }).click();
  assert.equal(await name.inputValue(), "");
  await s.page.keyboard.press("Enter");
  await form.getByText("Give it a name.").waitFor();
  await name.fill("App");
  await s.page.keyboard.press("Enter");
  await says(s, "Live", "App");
  assert.deepEqual(await s.texts(".delivery h2"), ["Shop", "Website", "App"]);

  for (const [name, focus] of [["App", "New"], ["Website", "New"], ["Shop", "Make the address"]]) {
    await doing(s, "more", name).click();
    await s.page.getByRole("menuitem", { name: /^Delete/ }).click();
    await s.page.waitForTimeout(400);
    await s.page.getByRole("menuitem", { name: /^Delete it\?/ }).click();
    await s.message(`${name} is deleted`);
    assert.equal(await until(() => s.focused(), (at) => at === focus), focus);
  }
  assert.deepEqual(await listed(world), []);
  await s.close();
});

test("sites are added, taken off and brought back", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  await world.project.ok("POST", "/deliveries", {});
  const s = await open(world.owner, world.slug, "/delivery");
  const tile = s.page.getByRole("region", { name: "Sites" });
  const sites = async () => (await world.project.ok("GET", "/sites")).data.map((it) => it.origin);
  await tile.getByText("No site yet.").waitFor();
  assert.match(await tile.locator(".t-sub").innerText(), /hold Alt and press a text to change it/);
  const add = tile.getByRole("button", { name: "Add" });
  const field = tile.getByLabel("Address of the site");
  await tile.locator("[data-site-new]").click();
  await field.fill("http://shop.example");
  await s.page.keyboard.press("Enter");
  await tile.getByText("Start it with https://. Only localhost goes without.").waitFor();
  assert.equal(await field.getAttribute("aria-invalid"), "true");
  assert.deepEqual(await sites(), []);
  await field.fill("shop.example/cart");
  await s.page.keyboard.press("Enter");
  await tile.getByText("https://shop.example", { exact: true }).waitFor();
  assert.equal(await s.focused(), "Add");
  await s.page.keyboard.press("Enter");
  await field.fill("localhost:3000");
  await add.last().click();
  await tile.getByText("http://localhost:3000", { exact: true }).waitFor();
  assert.deepEqual(await until(sites, (now) => now.length === 2), ["http://localhost:3000", "https://shop.example"]);

  await tile.getByRole("button", { name: "Remove localhost:3000" }).click();
  await s.message("localhost:3000 is off the list");
  assert.deepEqual(await sites(), ["https://shop.example"]);
  assert.equal(await s.focused(), "Remove shop.example", "the next one, for whoever goes on");
  await s.page.locator(".toast [data-toast-action]").last().click();
  await tile.getByText("http://localhost:3000", { exact: true }).waitFor();
  assert.deepEqual(await until(sites, (now) => now.length === 2), ["http://localhost:3000", "https://shop.example"]);
  await s.close();
});

test("whoever does not manage the project sees everything and can change nothing", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const reader = await world.join("reader", "view");
  const editor = await world.join("editor", "edit");
  const none = await open(reader, world.slug, "/delivery");
  await none.page.getByText("Whoever manages this project can make its address.").waitFor();
  assert.equal(await none.page.locator(".deliveries button").count(), 0);
  await none.close();

  const { id } = await world.project.ok("POST", "/deliveries", { automatic: false });
  await world.write({ "home.buy": { vi: "Mua ngay" } });
  await world.project.ok("POST", `/deliveries/${id}/publish`);
  await world.write({ "home.buy": { vi: "Mua luôn" } });
  await world.project.ok("POST", "/sites", { origin: "https://shop.example" });
  for (const user of [reader, editor]) {
    const s = await open(user, world.slug, "/delivery");
    await says(s, "Changes wait");
    await s.page.getByText("https://shop.example").waitFor();
    await s.page.getByRole("button", { name: "Version 1", exact: true }).click();
    await s.page.locator(".past__say").getByText("6 files changed").waitFor();
    const buttons = await s.page.locator(".bar button, .deliveries button").evaluateAll((all) => all.filter((x) => x.getClientRects().length).map((x) => x.getAttribute("aria-label") || x.textContent.trim()));
    assert.deepEqual(buttons, ["Copy", "Version 1", "Version 2, live", "React", "fetch", "Copy the code"]);
    await s.close();
  }
});

test("a webhook can hear that an address was published", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const s = await open(world.owner, world.slug, "/settings");
  const tile = s.page.locator('[data-owned="hooks"]');
  await tile.locator("[data-new]").click();
  await tile.locator('[name="url"]').fill("https://hooks.example/app");
  await tile.getByText("Text changes", { exact: true }).click();
  await tile.getByText("Delivery published").click();
  await tile.getByRole("button", { name: "Add" }).click();
  await tile.getByText(/^Delivery published, since/).waitFor();
  assert.deepEqual((await world.project.ok("GET", "/webhooks")).data[0].events, ["delivery.published"]);
  await s.close();
});

test("the page has room on every screen and can be read in the light and in the dark", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TEXTS, { languages: ["vi", "ja", "de", "pt-BR"] });
  const empty = await newWorld(null);
  const { id } = await world.project.ok("POST", "/deliveries", { name: "The app for Android phones and tablets in the shops", namespaces: ["default", "checkout"], tag: "-old" });
  for (let i = 0; i < 11; i++) {
    await world.write({ "home.buy": { vi: `Mua ${i}` } });
    await world.project.ok("POST", `/deliveries/${id}/publish`);
  }
  await world.project.ok("POST", `/deliveries/${id}/versions/4/live`);
  await world.write({ "home.buy": { vi: "Mua" } });
  await world.project.ok("POST", "/sites", { origin: "https://a-shop-with-a-rather-long-name.example.com" });
  for (const width of [320, 390, 768, 1280, 1440]) {
    const touch = width < 1000;
    for (const [who, slug] of [[empty.owner, empty.slug], [world.owner, world.slug]]) {
      const s = await open(who, slug, "/delivery", { width, touch });
      await s.page.locator(".begin, .past__one").first().waitFor();
      const check = async (what) => assert.deepEqual(await tooSmall(s.page), [], `${what} at ${width} px`);
      await check("the page");
      if (slug === empty.slug) await s.page.getByRole("button", { name: "Choose what goes out" }).click();
      else {
        await s.page.locator('[data-do="version:5"]').click();
        await s.page.locator('[data-do="change"]').click();
        await s.page.locator("[data-site-new]").click();
      }
      await check("a form");
      // no text is cut off or lies on another one
      const cut = await s.page.evaluate(() =>
        [...document.querySelectorAll(".deliveries :is(h2, h3, p, b, span, dd, dt, .chip, .btn)")]
          .filter((x) => x.getClientRects().length && !x.closest(".sr-only, .play__way, .shape") && getComputedStyle(x).clipPath === "none" && x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).display !== "inline" && getComputedStyle(x).overflow !== "visible")
          .map((x) => x.textContent.trim().slice(0, 40)),
      );
      assert.deepEqual(cut, [], `cut off at ${width} px`);
      await s.close();
    }
  }
  for (const scheme of ["light", "dark"]) {
    const s = await open(world.owner, world.slug, "/delivery", { before: (page) => page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" }) });
    await s.page.locator('[data-do="version:5"]').click();
    for (const sel of [".delivery__name > *", ".chip", ".past__one .num", ".past__say .grow > *", ".address__url, .address__url b", ".tally :is(dt, dd)", ".delivery__use :is(h3, code, .btn)", ".sites :is(p, b, .btn, .t-label)", '[data-do="publish"], [data-do="back"]']) {
      const least = await contrast(s.page, sel);
      assert.ok(least >= 4.5, `${sel} has ${least.toFixed(2)} in the ${scheme}`);
    }
    await s.close();
  }
});
