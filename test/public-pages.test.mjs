// The public pages as the server sends them (worker/pages/): what a search engine, an AI assistant and a
// chat app that shows a link read of them, without running any JavaScript, and then the same pages in a
// browser. The server of the billing suites names who runs it, so it has them. The browser tests need
// Chromium through Playwright, which is no dependency of this repository: without it they are skipped.
import "./speak.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { library } from "../worker/pages/library.ts";
import { homeFaq } from "../public/js/views/landing.js";
import { pricingFaq } from "../public/js/views/pricing.js";
import { LANGUAGES, addressIn } from "../public/js/languages.js";
import { formatMoney, priceLabel, priceList } from "../public/js/plans.js";
import { PLANS } from "../worker/plans.ts";
import { startPolar, stopPolar } from "./polar-stand-in.mjs";

const BASE = process.env.LOCODECK_TEST_BASE;
const SKIP = !BASE && "needs the test server (run through npm test)";
const ROOT = new URL("../", import.meta.url);
const site = library((file) => readFileSync(new URL(`site/${file}`, ROOT), "utf8").replaceAll("https://locodeck.app", BASE ?? ""));
const APP_PAGES = ["/", "/pricing", "/terms", "/privacy"];
const PATHS = [...APP_PAGES, ...site.pages.map((page) => page.path)];
const HTML = { accept: "text/html,application/xhtml+xml,*/*;q=0.8" };

async function get(path, headers = HTML) {
  const res = await fetch(`${BASE}${path}`, { headers, redirect: "manual" });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

const unescape = (text) => text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
// What a reader without JavaScript has of a page.
function readingOf(html) {
  const all = (pattern) => [...html.matchAll(pattern)].map((m) => unescape(m[1]));
  const meta = (name) => all(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)" ?/?>`, "g"));
  const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
  return {
    title: all(/<title>([^<]*)<\/title>/g),
    canonical: all(/<link rel="canonical" href="([^"]*)" ?\/?>/g),
    alternate: all(/<link rel="alternate" type="text\/markdown" href="([^"]*)" ?\/?>/g),
    h1: [...html.matchAll(/<h1[^>]*>(.*?)<\/h1>/gs)].map((m) => unescape(m[1].replace(/<[^>]+>/g, "")).trim()),
    data: all(/<script type="application\/ld\+json">(.*?)<\/script>/gs).flatMap((json) => {
      const found = JSON.parse(json.replace(/\\u003c/g, "<"));
      return found["@graph"] ?? [found];
    }),
    words: unescape(main.replace(/<(script|style|svg)[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, " ")).split(/\s+/).filter(Boolean).length,
    links: all(/<a [^>]*?href="([^"]*)"/g),
    meta,
  };
}

// The pages show the prices that Polar tells the server, which keeps them for ten minutes, and for a minute
// that it did not get them: a suite before this one can have asked while nobody answered.
async function pricesThere() {
  for (const end = Date.now() + 70_000; Date.now() < end; await new Promise((go) => setTimeout(go, 1000))) {
    const { plans } = await (await fetch(`${BASE}/v1/billing/plans`)).json();
    if (plans.every((plan) => plan.id === "free" || (plan.price && plan.yearly?.price))) return;
  }
  throw new Error("the server has no prices, although the stand-in for Polar answers");
}
if (!SKIP) {
  await startPolar();
  after(stopPolar);
  await pricesThere();
}

const pages = SKIP ? new Map() : new Map(await Promise.all(PATHS.map(async (path) => [path, await get(path)])));

test("every public page answers with its whole text, and says what it is", { skip: SKIP }, () => {
  assert.equal(PATHS.length, 57);
  const seen = { title: new Set(), description: new Set() };
  for (const [path, { status, headers, text }] of pages) {
    const page = readingOf(text);
    const address = `${BASE}${path}`;
    assert.equal(status, 200, path);
    assert.equal(headers.get("content-type"), "text/html; charset=utf-8", path);
    assert.equal(headers.get("x-robots-tag"), null, path);
    assert.match(text, /^<!doctype html>\s*<html lang="en"/i, path);
    assert.equal(page.title.length, 1, path);
    assert.equal(page.h1.length, 1, `${path} has one h1: ${page.h1.join(" | ")}`);
    assert.deepEqual(page.canonical, [address], path);
    const [description] = page.meta("description");
    assert.ok(description.length >= 110 && description.length <= 160, `${path}: description of ${description.length} characters`);
    seen.title.add(page.title[0]);
    seen.description.add(description);
    assert.ok(page.words >= (site.at(path)?.hub ? 80 : 180), `${path} has ${page.words} words without JavaScript`);

    // what a chat app or a social network shows of the link
    assert.deepEqual(page.meta("og:url"), [address], path);
    assert.equal(page.meta("og:title").length, 1, path);
    assert.deepEqual(page.meta("og:description"), [description], path);
    assert.deepEqual(page.meta("og:site_name"), ["locodeck"], path);
    assert.deepEqual(page.meta("og:image"), [`${BASE}/og${path === "/" ? "/home" : path}.png`], path);
    assert.deepEqual([page.meta("og:image:width"), page.meta("og:image:height")], [["1200"], ["630"]], path);
    assert.equal(page.meta("og:image:alt").length, 1, path);
    assert.deepEqual(page.meta("twitter:card"), ["summary_large_image"], path);
  }
  assert.equal(seen.title.size, pages.size, "each page has its own title");
  assert.equal(seen.description.size, pages.size, "each page has its own description");
});

test("the share images are there", { skip: SKIP }, async () => {
  await Promise.all(
    PATHS.map(async (path) => {
      const res = await fetch(`${BASE}/og${path === "/" ? "/home" : path}.png`);
      assert.deepEqual([res.status, res.headers.get("content-type")], [200, "image/png"], path);
      await res.arrayBuffer();
    }),
  );
});

test("the structured data says what the page shows", { skip: SKIP }, () => {
  const of = (path) => readingOf(pages.get(path).text).data;
  const kind = (path, type) => of(path).filter((item) => item["@type"] === type);
  const questions = (path) => kind(path, "FAQPage").flatMap((faq) => faq.mainEntity.map((q) => [q.name, q.acceptedAnswer.text]));
  assert.deepEqual(kind("/", "Organization").map((o) => [o.name, o.url]), [["locodeck", `${BASE}/`]]);
  assert.equal(kind("/", "WebSite").length, 1);
  assert.equal(kind("/", "SoftwareApplication").length, 1);
  assert.deepEqual(questions("/"), homeFaq().map(({ question, answer }) => [question, answer]));
  assert.deepEqual(questions("/pricing"), pricingFaq().map(({ question, answer }) => [question, answer]));
  for (const page of site.pages) {
    const crumbs = kind(page.path, "BreadcrumbList")[0].itemListElement;
    assert.deepEqual(crumbs.map((c) => c.position), crumbs.map((_, i) => i + 1), page.path);
    assert.equal(crumbs.length, page.hub ? 2 : 3, page.path);
    assert.equal(questions(page.path).length, page.questions.length, page.path);
    const { text } = pages.get(page.path);
    for (const [question] of questions(page.path)) assert.ok(unescape(text).includes(question), `${page.path} shows ${question}`);
    if (page.kind === "blog" && !page.hub) {
      const [post] = kind(page.path, "BlogPosting");
      assert.deepEqual([post.datePublished, post.dateModified, post.author.name], [page.published, page.updated, "Ana Example"], page.path);
    }
  }
});

test("the prices a search engine is told are those a visitor reads", { skip: SKIP }, () => {
  const { text } = pages.get("/pricing");
  const page = readingOf(text);
  const [, plus, pro] = priceList({ plans: Object.values(PLANS) }).plans;
  assert.ok(page.title[0].includes(priceLabel(plus.price)), page.title[0]);
  const [description] = page.meta("description");
  assert.ok(description.includes(`${priceLabel(plus.price)}, Pro any number for ${formatMoney(pro.price.amount, "usd")}`), description);
  const { offers } = page.data.find((item) => item["@type"] === "SoftwareApplication");
  assert.equal(offers.length, 5, "Free, and Plus and Pro by the month and by the year");
  const shown = text.slice(text.indexOf("<main"), text.indexOf("</main>"));
  for (const { price, priceCurrency } of offers) assert.ok(shown.includes(formatMoney(Number(price) * 100, priceCurrency)), `${price} is on the page`);
});

test("the text of a page comes before its menu, between a header and a footer", { skip: SKIP }, () => {
  for (const { path, kind, hub } of site.pages) {
    const { text } = pages.get(path);
    const order = ["<header", "<main", "<h1", ...(kind === "docs" && !hub ? ['class="docs__nav"'] : []), "</main>", "<footer"].map((part) => text.indexOf(part));
    assert.ok(order.every((at, i) => at > (order[i - 1] ?? -1)), `${path}: ${order}`);
  }
});

test("every page is led to from another one, and every link in them leads somewhere", { skip: SKIP }, async () => {
  const from = new Map();
  for (const [path, { text }] of pages) {
    for (const href of readingOf(text).links) {
      if (!href.startsWith("/") || href.startsWith("/#")) continue;
      const to = href.split(/[#?]/)[0];
      from.set(to, (from.get(to) ?? new Set()).add(path));
    }
  }
  for (const path of PATHS) assert.ok([...(from.get(path) ?? [])].some((other) => other !== path), `a page links to ${path}`);
  const others = [...from.keys()].filter((to) => !pages.has(to));
  const answers = await Promise.all(others.map(async (to) => [to, (await get(to)).status]));
  assert.deepEqual(answers.filter(([, status]) => status !== 200), []);
});

test("a page is Markdown for who asks for it, and says where the page is", { skip: SKIP }, async () => {
  for (const path of ["/", "/pricing", "/docs", "/docs/cli", "/formats/json", "/compare/tolgee", "/blog/icu-plurals-by-language"]) {
    const file = path === "/" ? "/index.md" : `${path}.md`;
    const written = await get(file, {});
    assert.deepEqual([written.status, written.headers.get("content-type")], [200, "text/markdown; charset=utf-8"], file);
    assert.equal(written.headers.get("link"), `<${BASE}${path}>; rel="canonical"`, file);
    assert.match(written.text, /^# \S/, file);
    assert.deepEqual(readingOf(pages.get(path).text).alternate, [`${BASE}${file}`], path);
    const asked = await get(path, { accept: "text/markdown, */*" });
    assert.equal(asked.text, written.text, path);
    assert.match(asked.headers.get("vary"), /accept/i, path);
    assert.doesNotMatch(written.text, /\]\(\//, `${file}: links are written out`);
  }
});

test("the support page names the address of the instance, and its status page if it has one", { skip: SKIP }, async () => {
  const [html, md, full] = [pages.get("/docs/support").text, (await get("/docs/support.md", {})).text, (await get("/llms-full.txt", {})).text];
  assert.ok(readingOf(html).links.includes("mailto:hello@locodeck.example.com"));
  for (const text of [md, full]) assert.ok(text.includes("Write to [hello@locodeck.example.com](mailto:hello@locodeck.example.com)."));
  // the footer of every page leads to the status page of an instance that has one
  const status = JSON.parse((await get("/v1/auth/config", {})).text).site.status_url ?? null;
  assert.equal(html.includes("This instance names no status page."), !status);
  for (const [path, { text }] of pages) {
    assert.equal(/<footer[\s\S]*Status[\s\S]*<\/footer>/.test(text), Boolean(status), path);
    assert.ok(!text.includes("{{SITE_") && !text.includes("{{/SITE_"), path);
  }
});

test("a page that did not change is not sent again", { skip: SKIP }, async () => {
  for (const path of ["/", "/docs/cli", "/docs/cli.md", "/llms.txt", "/sitemap.xml"]) {
    const { headers } = await get(path);
    const etag = headers.get("etag");
    assert.match(etag, /^(W\/)?"[^"]+"$/, path);
    for (const known of [etag, `"other", W/${etag.replace(/^W\//, "")}`]) {
      const again = await get(path, { ...HTML, "if-none-match": known });
      assert.deepEqual([again.status, again.text], [304, ""], path);
    }
    assert.equal(headers.get("x-content-type-options"), "nosniff", path);
    assert.equal(headers.get("content-security-policy"), "frame-ancestors 'none'", path);
  }
});

test("robots.txt, the sitemap and the lists for AI assistants name every page", { skip: SKIP }, async () => {
  const [robots, sitemap, llms, full] = await Promise.all(["/robots.txt", "/sitemap.xml", "/llms.txt", "/llms-full.txt"].map((path) => get(path, {})));
  assert.equal(robots.text, `User-agent: *\nAllow: /\n\nSitemap: ${BASE}/sitemap.xml\n`);
  assert.equal(sitemap.headers.get("content-type"), "application/xml; charset=utf-8");
  // each in every language
  const addresses = Object.keys(LANGUAGES).flatMap((tag) => PATHS.map((path) => `${BASE}${addressIn(tag, path)}`));
  assert.deepEqual([...sitemap.text.matchAll(/<loc>([^<]*)<\/loc>/g)].map(([, loc]) => loc).sort(), addresses.sort());
  assert.equal([...sitemap.text.matchAll(/<lastmod>20\d\d-\d\d-\d\d<\/lastmod>/g)].length, addresses.length);
  assert.match(llms.text, /^# locodeck\n\n> /);
  for (const page of site.pages.filter((p) => !p.hub)) {
    assert.ok(llms.text.includes(`](${BASE}${page.path}.md)`), `llms.txt has ${page.path}`);
    assert.ok(full.text.includes(`Page: ${BASE}${page.path}\n`), `llms-full.txt has ${page.path}`);
  }
  // an instance puts its own address where the texts have the hosted one's
  assert.ok(full.text.includes(`curl -fsSL ${BASE}/install.sh | sh`), "the samples name this instance");
  // the Markdown each list names is there
  const named = [...llms.text.matchAll(/\]\((http[^)]*)\)/g)].map(([, href]) => href).filter((href) => href.startsWith(BASE));
  await Promise.all(named.map(async (href) => assert.equal((await fetch(href)).status, 200, href)));
});

test("an address without a page says so, and one with a slash behind it leads to the page", { skip: SKIP }, async () => {
  for (const path of ["/nothing-here", "/docs/nothing", "/blog/nothing"]) {
    const page = await get(path);
    assert.equal(page.status, 404, path);
    assert.equal(readingOf(page.text).h1.length, 1, path);
    assert.deepEqual(readingOf(page.text).canonical, [], path);
    assert.deepEqual(readingOf(page.text).meta("robots"), ["noindex"], path);
    // a program gets the status alone
    const plain = await get(path, { accept: "application/json" });
    assert.deepEqual([plain.status, plain.text], [404, ""], path);
  }
  for (const path of ["/docs/", "/docs/cli/", "/pricing/"]) {
    const page = await get(`${path}?a=1`);
    assert.deepEqual([page.status, page.headers.get("location")], [301, `${path.slice(0, -1)}?a=1`], path);
  }
  // what is no page keeps its own answers
  assert.equal((await get("/v1/nothing")).status, 404);
  assert.match((await get("/v1/nothing")).headers.get("content-type"), /application\/json/);
});

test("nobody can put markup into a page through its address", { skip: SKIP }, async () => {
  for (const path of ["/docs/<script>alert(1)</script>", "/%3Cscript%3Ealert(1)%3C/script%3E", "/pricing?x=</script><script>alert(1)</script>"]) {
    assert.ok(!(await get(path)).text.includes("alert(1)"), path);
  }
});

// ---------- in a browser ----------

async function launch() {
  let playwright;
  try {
    playwright = createRequire(import.meta.url)("playwright");
  } catch {
    return null;
  }
  return playwright.chromium.launch();
}
const browser = SKIP ? null : await launch();
after(() => browser?.close());
const NO_BROWSER = SKIP || (!browser && "needs Playwright and its Chromium (npm install --no-save playwright && npx playwright install chromium)");

async function open(path, options = {}, early = null) {
  const context = await browser.newContext({ reducedMotion: "reduce", ...options });
  if (early) await context.addInitScript(early);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const wrong = [];
  page.on("pageerror", (e) => wrong.push(e.message));
  await page.goto(`${BASE}${path}`);
  return { context, page, wrong };
}

// What answers a click on a page the app was sent, and only once the app has taken it over.
const TOUCH = {
  "/": ["[data-next]", 0],
  "/pricing": ["[data-interval=month]", 0],
  "/privacy": ["[data-viewer]", 1],
};

test("the app takes over the pages it was sent without changing them", { skip: NO_BROWSER }, async () => {
  for (const path of APP_PAGES) {
    const { context, page, wrong } = await open(path, {}, () => {
      // marks the heading as it arrives, before any script of the page: one the app draws has no mark
      new MutationObserver((_, watch) => {
        const heading = document.querySelector("#served-page h1");
        if (!heading) return;
        heading.dataset.sent = "";
        watch.disconnect();
      }).observe(document, { childList: true, subtree: true });
    });
    await page.waitForLoadState("networkidle");
    assert.equal(await page.locator("#served-page h1[data-sent]").count(), 1, `${path} was drawn again`);
    const now = await page.evaluate(() => ({ title: document.title, h1: [...document.querySelectorAll("h1")].map((h) => h.textContent.trim()), served: !!document.getElementById("served-page") }));
    const sent = readingOf(pages.get(path).text);
    assert.deepEqual(now, { title: sent.title[0], h1: sent.h1, served: true }, path);
    if (TOUCH[path]) {
      const [what, nth] = TOUCH[path];
      const button = page.locator(what).nth(nth);
      const before = await page.locator("#served-page").innerHTML();
      await button.click();
      await page.waitForFunction((old) => document.getElementById("served-page").innerHTML !== old, before);
      if (path !== "/") assert.equal(await button.getAttribute("aria-pressed"), "true", path);
    }
    assert.deepEqual(wrong, [], path);
    await context.close();
  }
});

test("a page that is come back to keeps its language, also when another one arrives late", { skip: NO_BROWSER }, async () => {
  const { context, page, wrong } = await open("/", { locale: "vi-VN" });
  await page.waitForLoadState("networkidle");
  const held = [];
  await page.route("**/locales/**/vi.json", (route) => new Promise((go) => held.push(go)).then(() => route.continue()));
  const spoken = () => page.evaluate(async () => [document.documentElement.lang, (await import("/js/i18n.js")).language()]);
  await page.evaluate(() => (location.hash = "#/login"));
  while (!held.length) await page.waitForTimeout(20);
  await page.goBack();
  await page.locator("#served-page h1, main h1").first().waitFor();
  await page.waitForTimeout(200);
  for (const go of held.splice(0)) go();
  await page.waitForLoadState("networkidle");
  assert.deepEqual(await spoken(), ["en", "en"]);
  // and going on speaks the one of the reader
  await page.evaluate(() => (location.hash = "#/login"));
  await page.locator('html[lang="vi"] .auth').waitFor();
  assert.deepEqual(await spoken(), ["vi", "vi"]);
  assert.deepEqual(wrong, []);
  await context.close();
});

test("a page can be read, and copied from, where the texts for its script do not come", { skip: NO_BROWSER }, async () => {
  const context = await browser.newContext({ reducedMotion: "reduce", permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  const wrong = [];
  page.on("pageerror", (e) => wrong.push(e.message));
  await page.route("**/locales/**", (route) => route.abort());
  for (const path of APP_PAGES) {
    await page.goto(`${BASE}${path}`);
    await page.waitForLoadState("networkidle");
    assert.deepEqual(await page.locator("h1").allInnerTexts().then((all) => all.length), readingOf(pages.get(path).text).h1.length, path);
    assert.equal(await page.getByText("locodeck did not load").count(), 0, path);
  }
  await page.goto(`${BASE}/docs/cli`);
  await page.waitForLoadState("networkidle");
  await page.locator(".tongues > summary").click();
  assert.equal(await page.locator('.tongues a[hreflang="vi"]').isVisible(), true, "the languages are links");
  await page.getByRole("button", { name: "Copy as Markdown" }).click();
  await page.waitForFunction(async () => (await navigator.clipboard.readText()).startsWith("# "));
  const box = page.locator(".cmd").first();
  const code = (await box.locator("pre").innerText()).trim();
  await box.getByRole("button").click();
  await page.waitForFunction(async (code) => (await navigator.clipboard.readText()).trim() === code, code);
  assert.deepEqual(wrong, []);
  await context.close();
});

test("the addresses the app had before lead to the pages", { skip: NO_BROWSER }, async () => {
  for (const path of ["/pricing", "/terms", "/privacy"]) {
    const { context, page } = await open(`/#${path}`);
    await page.waitForURL(`${BASE}${path}`);
    assert.equal(await page.locator("h1").count(), 1, path);
    await context.close();
  }
  // the app's own screens still open at the home page
  const { context, page } = await open("/#/login");
  await page.getByRole("heading", { level: 1 }).filter({ visible: true }).waitFor();
  assert.equal(await page.locator("#served-page").filter({ visible: true }).count(), 0);
  await context.close();
});

test("the pages read without JavaScript, and none is wider than a phone", { skip: NO_BROWSER }, async () => {
  const { context, page } = await open("/", { javaScriptEnabled: false, viewport: { width: 360, height: 780 } });
  for (const path of ["/", "/pricing", "/terms", "/privacy", "/docs", "/docs/glossary", "/docs/support", "/docs/rest-api", "/formats/json", "/features/mcp-server", "/compare/simplelocalize", "/blog/icu-plurals-by-language"]) {
    await page.goto(`${BASE}${path}`);
    assert.equal(await page.locator("h1").filter({ visible: true }).count(), 1, path);
    // page scripts are off, but the test can still measure
    const [content, view] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    assert.ok(content <= view, `${path} is ${content} wide on a screen of ${view}`);
  }
  await context.close();
});

test("the docs menu stands beside the text on a wide screen and below it on a narrow one", { skip: NO_BROWSER }, async () => {
  const { context, page } = await open("/docs/cli", { viewport: { width: 1280, height: 860 } });
  const places = async () => {
    const [menu, text] = [await page.locator(".docs__nav").boundingBox(), await page.locator(".docs__page").boundingBox()];
    return { beside: menu.x + menu.width <= text.x && menu.y === text.y, below: menu.y >= text.y + text.height };
  };
  assert.deepEqual(await places(), { beside: true, below: false });
  await page.setViewportSize({ width: 820, height: 1100 });
  assert.deepEqual(await places(), { beside: false, below: true });
  await context.close();
});

test("a code sample and a page's Markdown can be copied", { skip: NO_BROWSER }, async () => {
  const { context, page, wrong } = await open("/docs/cli", { permissions: ["clipboard-read", "clipboard-write"] });
  // what the clipboard holds once it is what the test waits for, or after 5 seconds
  const until = async (wanted) => {
    let text = "";
    for (let i = 0; i < 100; i++) {
      text = await page.evaluate(() => navigator.clipboard.readText());
      if (wanted(text)) break;
      await page.waitForTimeout(50);
    }
    return text;
  };
  await page.getByRole("button", { name: "Copy as Markdown" }).click();
  assert.equal(await until((text) => text.startsWith("# ")), (await get("/docs/cli.md", {})).text);
  const box = page.locator(".cmd").first();
  await box.getByRole("button").click();
  const code = (await box.locator("pre").innerText()).trim();
  assert.equal((await until((text) => text.trim() === code)).trim(), code);
  assert.deepEqual(wrong, []);
  await context.close();
});
