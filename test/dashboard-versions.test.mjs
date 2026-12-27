// A tab that is open while a new version is deployed (public/js/version.js): it notices by the answers of the
// API, and loads itself anew at the next change of page, unless that would lose something. The deploy is played
// by answering for the server: with another version, and with a page that does not work with the modules from
// before. The pages are driven in Chromium through Playwright (test/browser-dashboard.mjs) and are skipped
// without it.
import "./speak.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SKIP, newWorld, open, until } from "./browser-dashboard.mjs";
import { PRESSED, VERSION, holding, isOutdated, isStoring, isThere, renew, request } from "../public/js/version.js";

globalThis.document ??= {};
const { patiently } = await import("../public/js/views/shared.js");

const BASE = process.env.LOCODECK_TEST_BASE;
const TEXTS = { "home.buy": { en: "Buy ticket", vi: "Mua vé" }, "home.seat": { en: "Seat" } };
const YOUNG = "02:01";

test("every answer of the API names the version, also a refusal", { skip: !BASE && "needs the test server (run through npm test)" }, async () => {
  for (const [path, status] of [["/v1/health", 200], ["/v1/openapi.json", 200], ["/v1/me", 401], ["/v1/nothing", 404]]) {
    const res = await fetch(`${BASE}${path}`);
    await res.arrayBuffer();
    assert.deepEqual([res.status, res.headers.get("locodeck-version")], [status, VERSION], path);
  }
});

test("a tab is loaded anew neither when it is young nor while something is stored", async (t) => {
  let now = Date.now() + 100_000;
  let age = 200_000;
  let loads = 0;
  let answer = async () => new Response("{}", { headers: { "locodeck-version": "99.0.0" } });
  t.mock.method(Date, "now", () => now);
  t.mock.method(performance, "now", () => age);
  t.mock.method(globalThis, "fetch", (...sent) => answer(...sent));
  const before = globalThis.location;
  globalThis.location = { reload: () => loads++ };
  t.after(() => (globalThis.location = before));
  const loadsNow = () => {
    const had = loads;
    assert.equal(renew(), loads > had);
    return loads > had;
  };

  assert.equal(await isOutdated(), true, "asked, since nothing was heard for long");
  assert.equal(loadsNow(), true);
  age = 60_000;
  assert.equal(loadsNow(), false, "a young tab");
  age = 200_000;

  // a write that is on its way, and the moment after it
  let arrive;
  answer = () => new Promise((go) => (arrive = () => go(new Response("{}"))));
  const written = request("/v1/x", { method: "PUT" });
  now += 5000;
  assert.deepEqual([isStoring(), loadsNow()], [true, false]);
  arrive();
  await written;
  assert.equal(loadsNow(), false);
  now += 1001;
  assert.deepEqual([isStoring(), loadsNow()], [false, true]);
  // reading holds nothing
  const read = request("/v1/x");
  assert.equal(loadsNow(), true);
  arrive();
  await read;

  // two writes that belong together, with a wait between them that the server asked for
  let asked = 0;
  let isGoing = true;
  t.after(() => (isGoing = false));
  const both = patiently(async () => {
    if (asked++) return "done";
    throw Object.assign(new Error("wait"), { code: "rate_limited", details: { retry_after: 10 } });
  }, { going: () => isGoing });
  await new Promise((go) => setImmediate(go));
  now += 9000;
  assert.equal(loadsNow(), false);
  now += 2000;
  assert.equal(await both, "done");
  now += 1001;
  assert.equal(loadsNow(), true);
  await assert.rejects(holding(() => Promise.reject(new Error("failed"))));
  now += 1001;
  assert.equal(loadsNow(), true, "also when it failed");

  // what was heard long ago is asked again, and without a connection the tab stays
  now += 60_000;
  answer = () => Promise.reject(new TypeError("no connection"));
  assert.deepEqual([await isThere(), await isOutdated()], [false, false]);
  answer = async () => new Response("{}", { headers: { "locodeck-version": VERSION } });
  assert.deepEqual([await isOutdated(), await isThere()], [false, true]);
  // a press waits longer for the answer than a change of page
  answer = () => new Promise((go) => setTimeout(go, 1500, new Response("{}")));
  assert.deepEqual(await Promise.all([isThere(), isThere(PRESSED)]), [false, true]);
});

// From now on another version is live, whose Team page needs what the module it shares with others got with it.
async function deploy({ page }) {
  await page.route("**/v1/**", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "locodeck-version": "99.0.0" } });
  });
  const changed = (file, change) =>
    page.route(`**/js/${file}`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: change(await response.text()) });
    });
  await changed("version.js", (code) => code.replace(`"${VERSION}"`, '"99.0.0"'));
  await changed("team.js", (code) => `${code}\nexport const cameLater = true;\n`);
  await changed("views/team.js", (code) => `import { cameLater } from "../team.js";\n${code}\nif (!cameLater) throw new Error("mixed");\n`);
}

// Whether the tab is still the one that was marked.
const mark = ({ page }) => page.evaluate(() => (window.isMarked = true));
const isMarked = ({ page }) => page.evaluate(() => window.isMarked === true);
const go = ({ page }, hash) => page.evaluate((to) => (location.hash = to), hash);
const team = ({ page }) => page.locator(".view h1", { hasText: "Team" });
const strings = (s) => s.row("home.buy").first();

// The app reads the code of its pages ahead when the browser has nothing to do. Here the deploy comes before that.
async function unread(page) {
  await page.clock.install();
  await page.addInitScript(() => (window.requestIdleCallback = () => 0));
}

async function opened(options = {}) {
  const world = await newWorld(TEXTS);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { before: (page) => page.clock.install(), ...options });
  // the first visit tells the account its language, and a write that is on its way keeps a tab from loading itself anew
  await s.page.waitForLoadState("networkidle");
  await mark(s);
  return { world, s };
}

test("a tab from before a deploy is loaded anew when somebody goes to another page", { skip: SKIP, timeout: 60_000 }, async () => {
  const { s } = await opened();
  // as long as nothing is new, going on loads nothing anew
  await s.page.clock.fastForward(YOUNG);
  await go(s, "#/projects");
  await s.page.locator('.view a[href^="#/p/"]').first().waitFor();
  assert.equal(await isMarked(s), true);

  await deploy(s);
  await s.page.clock.fastForward("00:31");
  await go(s, "#/team");
  await team(s).waitFor();
  assert.equal(await isMarked(s), false);

  // the way back is still there, and now everything is of one version
  await mark(s);
  await s.page.clock.fastForward(YOUNG);
  await s.page.goBack();
  await s.page.locator('.view a[href^="#/p/"]').first().waitFor();
  assert.equal(await isMarked(s), true);
  await s.close();
});

test("a page that was open before opens at once by the address of another part of it, too", { skip: SKIP, timeout: 60_000 }, async () => {
  const { s } = await opened();
  await go(s, "#/developers");
  await s.page.locator('.view:not([inert]) [data-go="cli"]').click();
  await go(s, "#/projects");
  await s.page.locator('.view:not([inert]) a[href^="#/p/"]').first().waitFor();
  await s.page.waitForLoadState("networkidle");
  // nobody has said for a while which version is live, and the server does not answer
  await s.page.clock.fastForward("00:31");
  const asked = [];
  await s.page.route("**/v1/**", (route) => void asked.push(route.request().url()));
  await go(s, "#/developers/cli");
  await s.page.locator('.view:not([inert]) [data-go="cli"][aria-pressed="true"]').waitFor({ timeout: 700 });
  assert.deepEqual(asked.filter((url) => url.endsWith("/v1/health")), []);
  await s.close();
});

test("a page that was open before does not wait to hear which version is live, and the change of page after it does", { skip: SKIP, timeout: 60_000 }, async () => {
  const { world, s } = await opened();
  await go(s, "#/projects");
  await s.page.locator('.view a[href^="#/p/"]').first().waitFor();
  await go(s, `#/p/${world.slug}/glossary`);
  await s.page.locator(".view [data-new]").first().waitFor();
  await deploy(s);
  // the server takes its time from now on
  let isSlow = true;
  await s.page.route("**/v1/**", async (route) => {
    while (isSlow) await new Promise((go) => setTimeout(go, 50));
    await route.fallback();
  });
  await s.page.clock.fastForward(YOUNG);
  await go(s, "#/projects");
  await s.page.locator('.view:not([inert]) a[href^="#/p/"]').first().waitFor({ timeout: 1000 });
  assert.equal(await isMarked(s), true);
  isSlow = false;
  await s.page.waitForTimeout(500);
  await s.page.clock.fastForward("00:05");
  await go(s, `#/p/${world.slug}/glossary`);
  assert.equal(await until(() => isMarked(s).catch(() => true), (is) => !is), false);
  await s.page.locator(".view [data-new]").first().waitFor();
  await s.close();
});

test("a text that is typed is stored first, and the tab is loaded anew later", { skip: SKIP, timeout: 60_000 }, async () => {
  const { world, s } = await opened();
  await deploy(s);
  await s.page.clock.fastForward(YOUNG);
  const cell = await s.write("home.seat", "vi");
  await cell.locator("textarea").fill("Ghế");
  await go(s, "#/projects");
  await s.page.locator('.view a[href^="#/p/"]').first().waitFor();
  assert.equal(await isMarked(s), true);
  assert.equal((await until(() => world.texts("vi"), (texts) => texts["home.seat"]))["home.seat"], "Ghế");
  // nor does it take a message from the screen, which can have the way back of an action
  await s.page.clock.fastForward("00:05");
  await s.page.evaluate(async () => (await import("/js/ui/toast.js")).toast("Deleted", { duration: 60_000 }));
  await go(s, `#/p/${world.slug}/translations`);
  await strings(s).waitFor();
  assert.equal(await isMarked(s), true);
  await s.page.locator("[data-toast-close]").click();
  await s.page.clock.fastForward("00:05");
  await s.page.locator(".toast").waitFor({ state: "detached" });
  await go(s, "#/team");
  await team(s).waitFor();
  assert.equal(await isMarked(s), false);
  await s.close();
});

test("a text that could not be stored is there again after the tab was loaded anew", { skip: SKIP, timeout: 60_000 }, async () => {
  const { world, s } = await opened();
  await deploy(s);
  await s.page.clock.fastForward(YOUNG);
  const cell = await s.write("home.seat", "vi");
  await s.page.route("**/translations", (route) => (route.request().method() === "PUT" ? route.fulfill({ status: 500, json: { error: { code: "internal", message: "Internal error" } } }) : route.fallback()));
  await cell.locator("textarea").fill("Ghế");
  await go(s, "#/projects");
  await s.page.locator("[data-toast-close]").click();
  await s.page.clock.fastForward("00:05");
  await s.page.locator(".toast").waitFor({ state: "detached" });
  assert.equal(await isMarked(s), true);
  await go(s, `#/p/${world.slug}/translations?langs=vi`);
  await strings(s).waitFor();
  assert.equal(await isMarked(s), false);
  assert.equal(await (await s.write("home.seat", "vi")).locator("textarea").inputValue(), "Ghế");
  await s.page.unroute("**/translations");
  await s.page.keyboard.press("Control+Enter");
  assert.equal((await until(() => world.texts("vi"), (texts) => texts["home.seat"]))["home.seat"], "Ghế");
  await s.close();
});

test("a page that does not fit an open tab says so, and Try again brings it", { skip: SKIP, timeout: 60_000 }, async () => {
  const { s } = await opened({ mayFail: true, before: unread });
  await deploy(s);
  // the tab is so young that it does not load itself anew
  await go(s, "#/team");
  const retry = s.page.locator('[data-action="retry"]');
  await retry.waitFor();
  assert.equal(await isMarked(s), true);
  await retry.click();
  await team(s).waitFor();
  assert.equal(await isMarked(s), false);
  await s.close();
});

test("Try again waits for what is being stored, and for the message that it failed", { skip: SKIP, timeout: 60_000 }, async () => {
  const { s } = await opened({ mayFail: true, before: unread });
  await deploy(s);
  const cell = await s.write("home.seat", "vi");
  let fail;
  const isAsked = new Promise((asked) =>
    s.page.route("**/translations", (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      fail = () => route.fulfill({ status: 500, json: { error: { code: "internal", message: "Internal error" } } });
      asked();
    }),
  );
  await cell.locator("textarea").fill("Ghế");
  await go(s, "#/team");
  await isAsked;
  const retry = s.page.locator('[data-action="retry"]');
  await retry.click();
  await s.page.locator('[data-action="retry"][aria-busy="true"]').waitFor();
  await fail();
  await s.page.locator(".toast").waitFor();
  // what follows a write would be over by now
  await s.page.waitForTimeout(1500);
  assert.deepEqual([await isMarked(s), await s.page.locator(".toast").count()], [true, 1]);
  await s.page.locator("[data-toast-close]").click();
  await team(s).waitFor();
  assert.equal(await isMarked(s), false);
  await s.close();
});
