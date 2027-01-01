// The routes of the public pages (worker/pages/routes.ts) with settings the test servers do not have:
// another address, an operator whose name holds markup, a payment provider that does not answer. They
// run in this process, so no server is needed; test/public-pages.test.mjs has the pages as sent.
import "./speak.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { registerHooks } from "node:module";

// wrangler bundles these files as text (the rules in wrangler.jsonc)
registerHooks({
  load: (url, context, next) => (/\.(html|md)$/.test(url) ? { format: "module", shortCircuit: true, source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))}` } : next(url, context)),
});
const { pageRoutes, prefersMarkdown } = await import("../worker/pages/routes.ts");
const { siteLibrary } = await import("../worker/pages/content.ts");
const { pageDocument, notFoundDocument } = await import("../worker/pages/templates.ts");
const { appPageDocument } = await import("../worker/pages/app-pages.ts");
const { llmsFullTxt, llmsTxt, pageMarkdown } = await import("../worker/pages/machine.ts");
const { productPrices } = await import("../worker/polar.ts");
const { decimalAmount } = await import("../public/js/plans.js");

const NOW = "https://locodeck.example.com";
const HTML = "text/html,application/xhtml+xml,*/*;q=0.8";

async function get(path, env, { accept = HTML, host = NOW } = {}) {
  const asked = [];
  const res = await pageRoutes.request(`${host}${path}`, { headers: { accept } }, env, { waitUntil: (work) => asked.push(work), passThroughOnException() {} });
  return { status: res.status, headers: res.headers, text: await res.text(), asked };
}

test("a reader that would rather have Markdown gets it, whatever else it takes", () => {
  const markdown = ["text/markdown", "text/markdown, */*", "text/markdown, text/html, */*", "text/markdown;q=1.0, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1", "text/html;q=0.5, Text/Markdown", "text/markdown, text/html;q=0"];
  const page = ["", "*/*", HTML, "text/html, text/markdown", "text/markdown;q=0.5, text/html", "text/markdown;q=0", "text/markdown;q=no, text/html", "application/json"];
  for (const accept of markdown) assert.equal(prefersMarkdown(accept), true, accept);
  for (const accept of page) assert.equal(prefersMarkdown(accept), false, accept);
});

test("at another host the pages name the address to keep, and ask not to be listed", async () => {
  const env = { SITE_OPERATOR: "Ana Example", SITE_URL: NOW };
  for (const path of ["/", "/pricing", "/docs/cli", "/docs/cli.md", "/sitemap.xml", "/llms.txt"]) {
    const [there, here] = [await get(path, env, { host: "https://1a2b-locodeck.example.net" }), await get(path, env)];
    assert.deepEqual([there.status, here.status], [200, 200], path);
    assert.deepEqual([there.headers.get("x-robots-tag"), here.headers.get("x-robots-tag")], ["noindex", null], path);
    assert.ok(!there.text.includes("example.net"), `${path} names the host it was asked at`);
  }
});

test("the settings show as text, never as markup", async () => {
  const bad = `</script><script>alert(1)</script>"'><img src=x onerror=alert(1)>`;
  const env = { SITE_OPERATOR: bad, SITE_CONTACT: bad, SITE_COUNTRY: bad };
  for (const path of ["/", "/pricing", "/terms", "/privacy", "/docs/cli", "/docs/support", "/docs/support.md", "/blog/icu-plurals-by-language", "/nothing"]) {
    const { status, text } = await get(path, env);
    if (path.endsWith(".md")) assert.ok(text.includes(`\`${bad}\``), "Markdown has it as code");
    else assert.ok(!text.includes("<script>alert") && !text.includes("<img src=x"), path);
    assert.equal(status, path === "/nothing" ? 404 : 200, path);
  }
  assert.ok((await get("/terms", env)).text.includes("&lt;img src=x"), "the terms show who they are with");
});

test("the support page has the address and the status page of the instance, or says that there is none", () => {
  const CONFIG = { signup: { turnstile: null }, email_code: false, providers: [] };
  const owner = (contact, status_url) => ({ origin: NOW, site: { operator: "Ana Example", contact, country: null, status_url } });
  const forms = (who) => {
    const library = siteLibrary(who);
    const page = library.at("/docs/support");
    return { html: pageDocument(page, library, who), md: pageMarkdown(page, library, who), full: llmsFullTxt(library, who), llms: llmsTxt(library, who), all: library.pages.map(({ body }) => body).join("\n") };
  };
  const status = "https://status.locodeck.example.com/";

  const both = forms(owner("help@locodeck.example.com", status));
  assert.ok(both.html.includes('<a class="link" href="mailto:help@locodeck.example.com">help@locodeck.example.com</a>'));
  assert.ok(both.html.includes(`<a class="link" href="${status}">status.locodeck.example.com</a>`));
  for (const text of [both.md, both.full]) {
    assert.ok(text.includes("Write to [help@locodeck.example.com](mailto:help@locodeck.example.com)."));
    assert.ok(text.includes(`[status.locodeck.example.com](${status})`));
    assert.doesNotMatch(text, /This instance names no/);
  }
  assert.ok(both.llms.includes(`: ${status}\n- All pages below`), "llms.txt names the status page");

  // nothing of the instance before stays: the pages are kept from one request to the next
  const none = forms(owner(null, null));
  for (const text of [none.html, none.md, none.full]) {
    assert.match(text, /This instance names no address for support\. Ask whoever runs it\./);
    assert.match(text, /This instance names no status page\./);
    assert.doesNotMatch(text, /mailto:|help@|status\.locodeck\.example/);
  }
  assert.doesNotMatch(none.llms, /[Ss]tatus page/);
  for (const { all, llms } of [both, none]) assert.doesNotMatch(`${all}${llms}`, /\{\{[#^/]?SITE_/);

  // an address with letters that Markdown reads as markup is still one
  const odd = forms(owner("__help_@locodeck.example.com", "https://locodeck.example.com/up_(now)/"));
  assert.ok(odd.html.includes('href="mailto:__help_@locodeck.example.com"'));
  assert.ok(odd.html.includes('href="https://locodeck.example.com/up_%28now%29/"'));

  // the link stands at the end of every page, and only where there is a status page
  const ends = (who) => {
    const library = siteLibrary(who);
    const documents = [...["/", "/pricing", "/terms", "/privacy"].map((path) => appPageDocument(path, who, CONFIG, null)), pageDocument(library.at("/docs/cli"), library, who), notFoundDocument(who)];
    return documents.map((text) => /<footer[\s\S]*<\/footer>/.exec(text)[0]);
  };
  for (const foot of ends(owner(null, status))) assert.equal(foot.split(`href="${status}">Status</a>`).length, 2);
  for (const foot of [...ends(owner(null, null)), ...ends(owner(null, undefined))]) assert.ok(!foot.includes("Status"));
});

test("the privacy policy tells of the emails for people who are new where the instance sends any", async () => {
  const silent = { SITE_OPERATOR: "Ana Example", SITE_URL: NOW };
  const writes = { ...silent, EMAIL: { send() {} }, GUIDE_EMAIL_FROM: "hello@mail.locodeck.example.com", GUIDE_EMAILS_SINCE: "2026-12-01T00:00:00Z" };
  const [without, page] = [await get("/privacy", silent), await get("/privacy", writes)];
  for (const text of ["A few emails at the start.", "To run the service, send the emails named below", "1 January 2027", '"dateModified":"2027-01-01"']) {
    assert.deepEqual([without.text.includes(text), page.text.includes(text)], [false, true], text);
  }
  // nothing changed for the others that day
  for (const text of ["26 December 2026", '"dateModified":"2026-12-26"']) assert.ok(without.text.includes(text), text);
  for (const [env, day] of [[silent, "2026-12-26"], [writes, "2027-01-01"]]) assert.ok((await get("/sitemap.xml", env)).text.includes(`/privacy</loc><lastmod>${day}<`), day);
});

test("an instance that does not say who runs it has none of the pages", async () => {
  for (const path of ["/pricing", "/terms", "/privacy"]) {
    const res = await get(path, {});
    assert.deepEqual([res.status, res.headers.get("location")], [302, `/#${path}`], path);
  }
  for (const path of ["/docs", "/docs/cli", "/docs/cli.md", "/pricing.md", "/index.md", "/robots.txt", "/sitemap.xml", "/llms.txt", "/llms-full.txt"]) {
    assert.equal((await get(path, {})).status, 404, path);
  }
});

test("an amount is written the way its currency is", () => {
  assert.deepEqual([decimalAmount(900, "usd"), decimalAmount(900, "jpy"), decimalAmount(900, "kwd"), decimalAmount(900, "")], ["9.00", "900", "0.900", "9.00"]);
});

// ---------- a payment provider that keeps the page waiting ----------

// A stand-in that answers for a product by the day its name says: "slow" ones wait until let go.
const held = [];
let answers = false;
const polar = createServer((req, res) => {
  const year = req.url.includes("year");
  const prices = [{ amount_type: "seat_based", price_currency: "usd", is_archived: false, seat_tiers: { tiers: [{ min_seats: 1, max_seats: null, price_per_seat: year ? 7560 : 900 }] } }];
  const reply = () => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: req.url, recurring_interval: year ? "year" : "month", prices }));
  if (answers || !req.url.includes("slow")) reply();
  else held.push({ reply, drop: () => req.socket.destroy() });
});
before(() => new Promise((resolve) => polar.listen(0, "127.0.0.1", resolve)));
after(() => polar.close());

const selling = (products) => ({
  SITE_OPERATOR: "Ana Example",
  POLAR_ACCESS_TOKEN: "test-token",
  POLAR_WEBHOOK_SECRET: "whsec_dGVzdA==",
  POLAR_API_URL: `http://127.0.0.1:${polar.address().port}`,
  ...products,
});
// what the page hands to the browser, which asks for a catalog that is not there
const served = (text) => JSON.parse(/<script type="application\/json" id="served">(.*?)<\/script>/s.exec(text)[1]);

test("the prices page does not wait long for Polar, and has the prices once they came", async () => {
  const env = selling({ POLAR_PRODUCT_PLUS: "slow_plus", POLAR_PRODUCT_PRO: "slow_pro" });
  const start = performance.now();
  const [page, markdown] = await Promise.all([get("/pricing", env), get("/pricing.md", env)]);
  assert.ok(performance.now() - start < 2500, "both are sent without the prices");
  assert.deepEqual([page.status, markdown.status], [200, 200]);
  assert.match(page.text, /Price not available/);
  assert.match(markdown.text, /\| By the month \| \$0 \| not known right now \| not known right now \|/);
  assert.match(page.text, /AI credits a month, 1,000 to start</);
  assert.match(markdown.text, /^Every account starts with 1,000 AI credits, which do not expire\. /m);
  assert.equal(served(page.text).catalog, undefined);

  // the questions go on behind the page, and the next one has their answers
  assert.ok(page.asked.length > 0);
  answers = true;
  for (const { reply } of held.splice(0)) reply();
  await Promise.all([...page.asked, ...markdown.asked]);
  const next = await get("/pricing", env);
  assert.doesNotMatch(next.text, /Price not available/);
  assert.equal(served(next.text).catalog.plans[1].price.amount, 900);
  answers = false;
});

test("a yearly price that is missing is asked for too, and not taken for a plan without one", async () => {
  const env = selling({ POLAR_PRODUCT_PLUS: "plus", POLAR_PRODUCT_PRO: "pro", POLAR_PRODUCT_PLUS_YEARLY: "plus_year", POLAR_PRODUCT_PRO_YEARLY: "slow_pro_year" });
  const [page, markdown] = await Promise.all([get("/pricing", env), get("/pricing.md", env)]);
  assert.equal(served(page.text).catalog, undefined);
  const row = (name) => new RegExp(`^\\| ${name} \\| (.*) \\|$`, "m").exec(markdown.text)[1].split(" | ");
  assert.deepEqual(row("By the month"), ["$0", "$9 a month", "$9 a month"]);
  assert.deepEqual(row("Each person invited, by the month"), ["-", "$9 a month", "$9 a month"]);
  assert.deepEqual(row("By the year"), ["-", "$75.60 a year", "not known right now"]);
  assert.deepEqual(row("Each person invited, by the year"), ["-", "$75.60 a year", "not known right now"]);
  for (const { reply } of held.splice(0)) reply();
  await Promise.all([...page.asked, ...markdown.asked]);
  assert.equal(served((await get("/pricing", env)).text).catalog.plans[2].yearly.price.amount, 7560);
});

test("a question that fails late does not take away the price another one got", async () => {
  const env = selling({});
  const late = productPrices(env, "slow_twice").catch((e) => e.code);
  while (!held.length) await new Promise((resolve) => setTimeout(resolve, 5));
  answers = true;
  assert.equal((await productPrices(env, "slow_twice")).seat.amount, 900);
  held.pop().drop();
  assert.equal(await late, "billing_unavailable");
  assert.equal((await productPrices(env, "slow_twice")).seat.amount, 900);
  answers = false;
});
