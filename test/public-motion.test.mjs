// How the pages in front of the app feel: one follows the other without an empty frame between them, the next one is
// read before it is pressed, and what moves never stands in the way of a press. Frames are looked at as they are
// painted. It needs Chromium through Playwright, which is no dependency of this repository: without it every test
// here is skipped.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const BASE = process.env.LOCODECK_TEST_BASE;

async function launch() {
  let playwright;
  try {
    playwright = createRequire(import.meta.url)("playwright");
  } catch {
    return null;
  }
  return playwright.chromium.launch();
}
const browser = await launch();
const SKIP = !browser ? "needs Playwright and its Chromium (npm install --no-save playwright && npx playwright install chromium)" : !BASE && "needs the test server (run through npm test)";
after(() => browser?.close());

// A browser of its own at `path`. `errors` is what went wrong in its scripts, `asked` what it asked the server for.
async function open(t, path, { motion = true, script, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: motion ? "no-preference" : "reduce", serviceWorkers: "block", ...options });
  t.after(() => context.close());
  if (script) await context.addInitScript(script);
  const page = await context.newPage();
  const errors = [];
  const asked = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => asked.push(r.url().replace(BASE, "")));
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return { context, page, errors, asked };
}
const linkTo = (page, href) => page.locator(`a[href="${href}"]`).filter({ visible: true }).first();

// Every frame that is painted while `act` runs, with the share of its pixels that are not the one colour most of it
// has, in percent. A page has words and cards, an empty one has none.
async function framesOf(page, act, { eyes, latency = 0 }) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency, downloadThroughput: -1, uploadThroughput: -1 });
  const pictures = [];
  cdp.on("Page.screencastFrame", ({ data, sessionId }) => {
    pictures.push(data);
    cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 });
  await act();
  await cdp.send("Page.stopScreencast");
  await cdp.detach();
  return eyes.evaluate(
    (all) =>
      Promise.all(
        all.map(async (data) => {
          const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
          const pen = new OffscreenCanvas(120, 80).getContext("2d");
          pen.drawImage(picture, 0, 0, 120, 80);
          const { data: dots } = pen.getImageData(0, 0, 120, 80);
          const seen = new Map();
          for (let i = 0; i < dots.length; i += 4) {
            const colour = [dots[i], dots[i + 1], dots[i + 2]].map((x) => x >> 3).join();
            seen.set(colour, (seen.get(colour) ?? 0) + 1);
          }
          return Math.round((1 - Math.max(...seen.values()) / 9600) * 100);
        }),
      ),
    pictures,
  );
}

// ---------- from one page to the next ----------

for (const colorScheme of ["light", "dark"]) {
  test(`no page is followed by an empty frame, ${colorScheme}`, { skip: SKIP }, async (t) => {
    const { context, page, errors } = await open(t, "/docs", { colorScheme });
    const eyes = await context.newPage();
    await page.bringToFront();
    for (const [from, to, there] of [
      ["/docs", "/formats", "h1"],
      ["/features", "/pricing", "[data-plan], .plan, h1"],
      ["/", "/docs", "h1"],
      ["/pricing", "/#/signup", ".auth input"],
      ["/docs", "/#/login", ".auth input"],
    ]) {
      if (page.url() !== `${BASE}${from}`) await page.goto(`${BASE}${from}`, { waitUntil: "networkidle" });
      const frames = await framesOf(
        page,
        async () => {
          await linkTo(page, to).click();
          await page.waitForURL(`**${to}`);
          await page.locator(there).first().waitFor();
          await page.waitForTimeout(500);
        },
        { eyes, latency: 80 },
      );
      assert.ok(frames.length > 8, `${from} to ${to}: ${frames.length} frames`);
      assert.ok(Math.min(...frames) > 15, `${from} to ${to}: ${frames.join(" ")}`);
    }
    assert.deepEqual(errors, []);
  });
}

// The transition runs ten times slower, so that a press is sure to come while it does.
const slowed = () =>
  addEventListener("pagereveal", ({ viewTransition }) => {
    window.reveal = Boolean(viewTransition);
    window.pressedDuring = [];
    document.addEventListener("click", (e) => window.pressedDuring.push([e.target.closest("a, button, summary")?.localName, document.documentElement.matches(":active-view-transition")]), { capture: true });
    viewTransition?.ready.then(() => document.getAnimations().forEach((a) => (a.playbackRate = 0.1)));
  });

test("the page that comes can be pressed while the one before it still fades, and its head stands still", { skip: SKIP }, async (t) => {
  const { page, errors } = await open(t, "/formats", { script: slowed });
  const headAt = () => page.locator(".top .logo").boundingBox();
  const before = await headAt();
  await linkTo(page, "/docs").click();
  await page.waitForURL("**/docs");
  await page.waitForFunction(() => window.reveal && document.getAnimations().some((a) => a.effect.pseudoElement === "::view-transition-old(gone)"));
  assert.deepEqual(await headAt(), before);
  const { x, y, width, height } = await linkTo(page, "/pricing").boundingBox();
  await page.evaluate(() => document.addEventListener("click", (e) => e.preventDefault()));
  await page.mouse.click(x + width / 2, y + height / 2);
  assert.deepEqual(await page.evaluate(() => window.pressedDuring), [["a", true]]);
  // the way back does the same
  await page.goBack();
  await page.waitForURL("**/formats");
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).viewTransitionName), "none");
  assert.deepEqual(errors, []);
});

test("with less motion a page is simply the next one", { skip: SKIP }, async (t) => {
  const { page, errors } = await open(t, "/docs", { motion: false, script: slowed });
  await linkTo(page, "/formats").click();
  await page.waitForURL("**/formats");
  await page.waitForFunction(() => window.reveal !== undefined);
  assert.equal(await page.evaluate(() => window.reveal), false);
  await linkTo(page, "/#/login").click();
  await page.locator(".auth input").first().waitFor();
  assert.equal(await page.evaluate(() => window.reveal), false);
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  assert.deepEqual(errors, []);
});

// ---------- before the press ----------

const cameAhead = (page) => page.evaluate(() => performance.getEntriesByType("navigation")[0].deliveryType === "navigational-prefetch");

test("a page is read while the pointer rests on its link, and none is opened ahead", { skip: SKIP }, async (t) => {
  for (const path of ["/", "/pricing", "/docs/cli", "/vi/docs"]) {
    const html = await (await fetch(`${BASE}${path}`, { headers: { accept: "text/html" } })).text();
    const rules = [...html.matchAll(/<script type="speculationrules">([^<]*)<\/script>/g)].map((m) => JSON.parse(m[1]));
    assert.equal(rules.length, 1, path);
    // a page that is opened ahead runs its scripts, and is counted as seen
    assert.deepEqual(Object.keys(rules[0]), ["prefetch"], path);
  }
  const { page } = await open(t, "/docs");
  for (const to of ["/formats", "/#/login"]) {
    await linkTo(page, to).hover();
    await page.waitForTimeout(500);
    await linkTo(page, to).click();
    await page.waitForURL(`**${to}`);
    assert.ok(await cameAhead(page), to);
  }
  const vietnamese = await open(t, "/vi/docs");
  await linkTo(vietnamese.page, "/vi/formats").hover();
  await vietnamese.page.waitForTimeout(500);
  await linkTo(vietnamese.page, "/vi/formats").click();
  await vietnamese.page.waitForURL("**/vi/formats");
  assert.ok(await cameAhead(vietnamese.page));
});

test("whoever saves data gets nothing ahead of a press", { skip: SKIP }, async (t) => {
  const { page, asked } = await open(t, "/docs", { script: () => Object.defineProperty(navigator, "connection", { value: { saveData: true } }) });
  asked.length = 0;
  await linkTo(page, "/#/login").hover();
  await page.waitForTimeout(400);
  assert.deepEqual(asked, []);
  await linkTo(page, "/formats").hover();
  await page.waitForTimeout(500);
  await linkTo(page, "/formats").click();
  await page.waitForURL("**/formats");
  assert.equal(await cameAhead(page), false);
});

test("a browser without rules for it is told which page comes next", { skip: SKIP }, async (t) => {
  const { page } = await open(t, "/docs", { script: () => (HTMLScriptElement.supports = () => false) });
  const told = () => page.evaluate(() => [...document.querySelectorAll('link[rel="prefetch"]')].map((x) => x.getAttribute("href")));
  assert.deepEqual(await told(), []);
  // a pointer that passes by asks for nothing
  await linkTo(page, "/pricing").dispatchEvent("pointerover", { pointerType: "mouse", bubbles: true });
  await page.locator("h1").dispatchEvent("pointerover", { pointerType: "mouse", bubbles: true });
  await page.waitForTimeout(200);
  assert.deepEqual(await told(), []);
  for (const to of ["/formats", "/pricing", "/formats"]) {
    await linkTo(page, to).hover();
    await page.waitForTimeout(150);
  }
  assert.deepEqual(await told(), ["/formats", "/pricing"]);
});

test("a link into the app makes its code ready, and asks nothing about anybody", { skip: SKIP }, async (t) => {
  const { page, asked, errors } = await open(t, "/docs");
  asked.length = 0;
  await linkTo(page, "/#/login").hover();
  await page.waitForFunction(() => performance.getEntriesByType("resource").some((e) => e.name.endsWith("/js/views/auth.js")));
  await page.waitForTimeout(300);
  for (const file of ["/js/app.js", "/js/views/auth.js", "/locales/app/en.json"]) assert.ok(asked.some((url) => url.split("?")[0] === file), `${file}: ${asked.join(", ")}`);
  assert.deepEqual(asked.filter((url) => url.startsWith("/v1/")), []);
  assert.equal(page.url(), `${BASE}/docs`);
  assert.equal(await page.locator("#app").count(), 0, "the app itself has not started");
  assert.deepEqual(errors, []);
});
