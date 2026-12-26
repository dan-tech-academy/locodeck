// How the pages in front of the app feel: one follows the other without an empty frame between them, the next one is
// read before it is pressed, and what moves never stands in the way of a press. Frames are looked at as they are
// painted. It needs Chromium through Playwright, which is no dependency of this repository: without it every test
// here is skipped.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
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

// ---------- log in, sign up, the code, a lost password ----------

const RUN = randomBytes(4).toString("hex");
const PASSWORD = "password123";
async function signUp(name) {
  const res = await fetch(`${BASE}/v1/auth/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `motion-${name}-${RUN}@example.com`, password: PASSWORD, name }) });
  assert.equal(res.status, 201);
  return res.json();
}

// This server sends no email: here it says that it does, and answers as if.
async function asIfItSentEmail(context) {
  await context.route(`${BASE}/`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('"password_reset":false,"email_code":false', '"password_reset":true,"email_code":true') });
  });
  await context.route("**/v1/auth/code", (route) => route.fulfill({ json: { request: "asked", expires_in: 600 } }));
  await context.route("**/v1/auth/code/verify", (route) => route.fulfill({ status: 400, json: { error: { code: "wrong_code", message: "That is not the code." } } }));
  await context.route("**/v1/auth/password/forgot", (route) => route.fulfill({ json: {} }));
}
async function gate(t, hash, options) {
  const s = await open(t, "/robots.txt", { viewport: { width: 1200, height: 1100 }, script: countShakes, ...options });
  await asIfItSentEmail(s.context);
  await s.page.goto(`${BASE}/${hash}`, { waitUntil: "networkidle" });
  return s;
}
const countShakes = () => {
  window.shaken = [];
  const { animate } = Element.prototype;
  Element.prototype.animate = function (frames, options) {
    if (options?.id === "shake") window.shaken.push(this.className);
    return animate.call(this, frames, options);
  };
};

// Writes down in each frame where the frame of the page stands and what is in it, until `stop` is called.
const watchGate = (page) =>
  page.evaluate(() => {
    const trail = [];
    let on = true;
    const at = (x) => (x ? [x.getBoundingClientRect()].map(({ left, top }) => `${Math.round(left)} ${Math.round(top)}`)[0] : "");
    const look = () => {
      const view = document.querySelector("#app > .view:not([inert])");
      const tile = view?.querySelector("[data-frame] > .tile");
      trail.push({ tile: at(tile), logo: at(tile?.querySelector(".logo")), foot: at(document.querySelector(".foot--bare")), says: tile?.querySelector("h1")?.textContent ?? "" });
      if (on) requestAnimationFrame(look);
    };
    look();
    window.stopWatching = () => {
      on = false;
      return trail;
    };
  });

test("the way through log in and sign up changes within one frame, and the email goes along", { skip: SKIP }, async (t) => {
  const { page, errors } = await gate(t, "#/login");
  await page.fill('[name="email"]', "ana@example.com");
  await watchGate(page);
  const to = async (press, title) => {
    await page.click(`#app > .view:not([inert]) ${press}`);
    await page.locator("#app > .view:not([inert]) h1", { hasText: title }).waitFor();
  };
  await to('a[href="#/signup"]', "Say hello.");
  assert.equal(await page.inputValue('.view:not([inert]) [name="email"]'), "ana@example.com");
  await to('a[href="#/login"]', "Welcome back.");
  await to("[data-forgot]", "Lost your password?");
  assert.equal(await page.inputValue('.view:not([inert]) [name="email"]'), "ana@example.com");
  await to('[type="submit"]', "Check your email.");
  await to('.gate__foot a[href="#/login"]', "Welcome back.");
  await to("[data-by]", "Welcome back.");
  assert.equal(await page.inputValue('.view:not([inert]) [name="email"]'), "ana@example.com");
  await to('[type="submit"]', "Check your email.");
  await page.waitForTimeout(600);
  const trail = await page.evaluate(() => window.stopWatching());
  for (const part of ["tile", "logo", "foot"]) assert.deepEqual([...new Set(trail.map((f) => f[part]))], [trail[0][part]], `the ${part} stands still`);
  assert.deepEqual(trail.filter((f) => !f.says), [], "and nobody sees it without words");
  // what was left is not kept behind the page
  assert.equal(await page.locator("#app > .view").count(), 1);
  assert.equal(await page.locator(".ghosts").evaluateAll((all) => all.reduce((n, x) => n + x.children.length, 0)), 0);
  assert.deepEqual(errors, []);
});

test("what did not work shakes once, keeps what was typed and can be tried again", { skip: SKIP }, async (t) => {
  const { page, context, errors } = await gate(t, "#/login");
  const shaken = () => page.evaluate(() => window.shaken.splice(0));
  const submit = page.locator('#app [type="submit"]');
  await submit.click();
  assert.equal((await shaken()).length, 2, "both fields are empty");
  await page.fill('[name="email"]', "nobody@example.com");
  await page.fill('[name="password"]', "not the one");
  await submit.click();
  await page.locator('[data-error="password"]:visible').waitFor();
  assert.deepEqual(await shaken(), ["field field--row"]);
  for (const answer of [(route) => route.fulfill({ status: 500, json: { error: { code: "internal", message: "Something broke." } } }), (route) => route.abort()]) {
    await context.route("**/v1/auth/login", answer);
    await submit.click();
    await page.locator("[data-form-error]:visible").waitFor();
    await page.locator('#app [type="submit"]:enabled').waitFor();
    assert.deepEqual(await shaken(), ["oops"]);
    assert.equal(await page.inputValue('[name="password"]'), "not the one");
    await context.unroute("**/v1/auth/login");
  }
  await page.click("[data-by]");
  await submit.click();
  await page.locator('[name="code"]').pressSequentially("123456");
  await page.locator('[name="code"][aria-invalid]').waitFor();
  assert.deepEqual(await shaken(), ["code6"]);
  assert.deepEqual(errors, []);
});

test("from logging in to the projects and back there is no empty frame, over a slow connection", { skip: SKIP }, async (t) => {
  const { user } = await signUp("ana");
  const { page, context, errors } = await gate(t, "#/login", { colorScheme: "dark", viewport: { width: 1200, height: 800 } });
  await context.route(/\/v1\//, (route) => setTimeout(() => route.continue().catch(() => {}), 300));
  const eyes = await context.newPage();
  await page.bringToFront();
  await page.fill('[name="email"]', user.email);
  await page.fill('[name="password"]', PASSWORD);
  const frames = await framesOf(
    page,
    async () => {
      await page.click('[type="submit"]');
      // the button says so for as long as the page is there
      await page.waitForFunction(() => localStorage.getItem("locodeck_token"));
      assert.ok(await page.evaluate(() => Boolean(document.querySelector('[type="submit"][aria-busy]:disabled') || document.querySelector(".rail"))));
      await page.locator(".page .view h1").waitFor();
      await page.waitForTimeout(600);
      await page.click(".rail__me");
      await page.locator(".menu").getByText("Log out").click();
      await page.locator(".auth input").first().waitFor();
      await page.waitForTimeout(600);
    },
    { eyes },
  );
  assert.ok(Math.min(...frames) > 8, frames.join(" "));
  assert.equal(await page.locator(".app").count(), 0);
  // and in again: the rail is alive
  await page.fill('[name="email"]', user.email);
  await page.fill('[name="password"]', PASSWORD);
  await page.click('[type="submit"]');
  await page.click('.rail a[href="#/team"]');
  await page.locator('.app:not([inert]) .rail a[href="#/team"][aria-current]').waitFor();
  assert.equal(await page.locator(".app").getAttribute("style"), null);
  assert.deepEqual(errors, []);
});

test("a page that asks a question keeps its frame and its picture while the question changes", { skip: SKIP }, async (t) => {
  const { token } = await signUp("device");
  const { page, errors } = await gate(t, "#/device");
  const picture = () => page.evaluate(() => document.querySelector(".view:not([inert]) .ask__stage").kept);
  const mark = () => page.evaluate(() => (document.querySelector(".view:not([inert]) .ask__stage").kept = true));
  await mark();
  await page.click('.view:not([inert]) [data-mode="signup"]');
  await page.locator('[name="name"]').waitFor();
  assert.equal(await picture(), true);
  await page.evaluate((value) => localStorage.setItem("locodeck_token", value), token);
  await page.goto(`${BASE}/robots.txt`);
  await page.goto(`${BASE}/#/device`, { waitUntil: "networkidle" });
  await page.fill('[name="code"]', "nonsense");
  await page.click('[type="submit"]');
  assert.deepEqual(await page.evaluate(() => window.shaken), ["field"]);
  await page.fill('[name="code"]', "BCDF-GHJK");
  await page.click('[type="submit"]');
  await page.locator(".view:not([inert]) .bones").waitFor({ state: "attached" }).then(mark);
  await page.locator(".view:not([inert]) .ask__stage.is-no").waitFor();
  assert.equal(await picture(), true);
  assert.deepEqual(errors, []);
});

test("with less motion the forms change at once and nothing moves", { skip: SKIP }, async (t) => {
  const { page, errors } = await gate(t, "#/login", { motion: false });
  await page.click('a[href="#/signup"]');
  await page.locator('[name="name"]').waitFor();
  assert.equal(await page.locator("#app > .view").count(), 1);
  await page.click('[type="submit"]');
  await page.click("[data-by]");
  await page.click("[data-by]");
  assert.deepEqual(await page.evaluate(() => [window.shaken, document.getAnimations().length]), [[], 0]);
  assert.deepEqual(errors, []);
});
