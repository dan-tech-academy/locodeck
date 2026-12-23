// The routes of the public pages (worker/pages/routes.ts) with settings the test servers do not have:
// another address, an operator whose name holds markup, a payment provider that does not answer. They
// run in this process, so no server is needed; test/public-pages.test.mjs has the pages as sent.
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
  for (const path of ["/", "/pricing", "/terms", "/privacy", "/docs/cli", "/blog/icu-plurals-by-language", "/nothing"]) {
    const { text } = await get(path, env);
    assert.ok(!text.includes("<script>alert") && !text.includes("<img src=x"), path);
  }
  assert.ok((await get("/terms", env)).text.includes("&lt;img src=x"), "the terms show who they are with");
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

const held = [];
let answers = false;
const product = { recurring_interval: "month", prices: [{ amount_type: "fixed", price_amount: 900, price_currency: "usd", is_archived: false }] };
const polar = createServer((req, res) => {
  const reply = () => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: req.url, ...product }));
  if (answers) reply();
  else held.push(reply);
});
before(() => new Promise((resolve) => polar.listen(0, "127.0.0.1", resolve)));
after(() => polar.close());

test("the prices page does not wait long for Polar, and has the prices once they came", async () => {
  const env = {
    SITE_OPERATOR: "Ana Example",
    POLAR_ACCESS_TOKEN: "test-token",
    POLAR_WEBHOOK_SECRET: "whsec_dGVzdA==",
    POLAR_API_URL: `http://127.0.0.1:${polar.address().port}`,
    POLAR_PRODUCT_PLUS: "slow_plus",
    POLAR_PRODUCT_PRO: "slow_pro",
  };
  const start = performance.now();
  const [page, markdown] = await Promise.all([get("/pricing", env), get("/pricing.md", env)]);
  assert.ok(performance.now() - start < 4000, "both are sent without the prices");
  assert.deepEqual([page.status, markdown.status], [200, 200]);
  assert.match(page.text, /Price not available/);
  assert.match(markdown.text, /\| By the month \| \$0 \| not known right now \| not known right now \|/);
  // the browser asks for what is not there
  const served = (text) => JSON.parse(/<script type="application\/json" id="served">(.*?)<\/script>/s.exec(text)[1]);
  assert.equal(served(page.text).catalog, undefined);

  // the questions go on behind the page, and the next one has their answers
  assert.ok(page.asked.length > 0);
  answers = true;
  for (const reply of held) reply();
  await Promise.all([...page.asked, ...markdown.asked]);
  const next = await get("/pricing", env);
  assert.doesNotMatch(next.text, /Price not available/);
  assert.equal(served(next.text).catalog.plans[1].price.amount, 900);
});
