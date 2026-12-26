// The address of an instance that moved (worker/site.ts): a page asked for at a host it had before goes
// to the address it has now, while everything programs use answers where it was asked for. The test
// server has moved from OLD to NOW (test/run.mjs). Nothing answers there, so the redirects are read and
// not followed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { request } from "node:http";
import { movedTo, siteOf } from "../worker/site.ts";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const NOW = "https://locodeck.example.com";
const OLD = "old.locodeck.example.com";
const PUBLIC = new URL("../public/", import.meta.url);

// the pages, with the status and the location each answers where it stays
const ANSWERS = {
  "/": [200, undefined],
  "/index.html": [307, "/"],
  "/demo": [200, undefined],
  "/demo.html": [307, "/demo"],
  "/device": [302, "/#/device"],
  "/edit": [302, "/#/edit"],
  "/pricing": [302, "/#/pricing"],
  "/terms": [302, "/#/terms"],
  "/privacy": [302, "/#/privacy"],
  "/vi": [302, "/"],
  "/vi/pricing": [302, "/#/pricing"],
  "/vi/privacy": [302, "/#/privacy"],
  // this instance does not say who runs it, so it has none of these
  ...Object.fromEntries(["/index.md", "/pricing.md", "/docs", "/docs.md", "/docs/cli", "/docs/cli.md", "/formats/json", "/features/cli", "/compare/tolgee", "/blog", "/sitemap.xml", "/llms.txt", "/llms-full.txt", "/vi/index.md", "/vi/docs", "/vi/docs/cli", "/vi/docs/cli.md", "/vi/llms.txt"].map((path) => [path, [404, undefined]])),
};

// A request over node:http, which can name another host than the server's own.
function ask(path, { host, method = "GET", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(`${BASE}${path}`, { method, headers: { ...headers, ...(host ? { host } : {}) } });
    req.once("error", reject);
    req.once("response", async (res) => {
      let text = "";
      for await (const chunk of res) text += chunk;
      resolve({ status: res.statusCode, location: res.headers.location, headers: res.headers, text });
    });
    req.end();
  });
}

test("a page asked for at an old host moves to the new address with its query", async () => {
  for (const page of Object.keys(ANSWERS)) {
    for (const query of ["", "?code=ABCD-EFGH&next=%2Fa%20b"]) {
      for (const method of ["GET", "HEAD"]) {
        const res = await ask(`${page}${query}`, { host: OLD, method });
        assert.deepEqual([res.status, res.location], [301, `${NOW}${page}${query}`], `${method} ${page}${query}`);
        assert.equal(res.headers["cache-control"], "public, max-age=3600");
      }
    }
  }
});

test("every page of public/ moves, so none added later is forgotten", async () => {
  const files = readdirSync(PUBLIC).filter((name) => name.endsWith(".html"));
  assert.ok(files.includes("index.html"), "the pages are where this test looks");
  for (const file of files) {
    // demo.html answers at /demo.html and /demo, index.html at /index.html and /
    for (const path of [`/${file}`, `/${file.replace(/(^index)?\.html$/, "")}`]) {
      const res = await ask(path, { host: OLD });
      assert.equal(res.status, 301, `${path} has to be in PAGES (worker/site.ts) and in assets.run_worker_first (wrangler.jsonc)`);
    }
  }
});

test("a page answers other methods at an old host as at any other", async () => {
  for (const page of Object.keys(ANSWERS)) {
    for (const method of ["POST", "OPTIONS"]) {
      const [there, here] = [await ask(page, { host: OLD, method }), await ask(page, { method })];
      assert.deepEqual([there.status, there.location], [here.status, undefined], `${method} ${page}`);
    }
  }
});

test("what programs use answers at an old host as at any other", async () => {
  const uses = [
    ["GET", "/v1/health", 200],
    ["GET", "/v1/me", 401],
    ["GET", "/v1/openapi.json", 200],
    ["POST", "/mcp", 401],
    ["GET", "/.well-known/oauth-protected-resource/mcp", 200],
    ["GET", "/.well-known/oauth-authorization-server", 200],
    ["GET", "/oauth/authorize", 400],
    ["GET", "/install.sh", 200],
    ["GET", "/install.ps1", 200],
    ["GET", "/cli/locodeck.mjs", 200],
    ["GET", "/sdk/locodeck.js", 200],
    ["GET", "/css/tokens.css", 200],
  ];
  for (const [method, path, status] of uses) {
    const [there, here] = [await ask(path, { host: OLD, method }), await ask(path, { method })];
    assert.deepEqual([there.status, here.status, there.location], [status, status, undefined], `${method} ${path}`);
    // the two answers differ in the address they name and in nothing else
    assert.ok(there.text === here.text.replaceAll(BASE, `http://${OLD}`), `${method} ${path} names the host it was asked at`);
  }
});

test("a page stays at every host that is not an old one, the new address included", async () => {
  // the preview address of a version ends in the address the version is for
  for (const host of [undefined, "another.example.com", `1a2b3c4d-${OLD}`, `www.${OLD}`, new URL(NOW).host]) {
    for (const [page, stays] of Object.entries(ANSWERS)) {
      const res = await ask(page, { host });
      assert.deepEqual([res.status, res.location], stays, `${page} at ${host ?? "the server's own host"}`);
    }
  }
});

test("the pages the Worker answers keep the headers of public/_headers and their ETag", async () => {
  for (const [page, file] of [["/", "index.html"], ["/demo", "demo.html"]]) {
    const res = await ask(page);
    assert.equal(res.text, readFileSync(new URL(file, PUBLIC), "utf8"));
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["referrer-policy"], "strict-origin-when-cross-origin");
    assert.equal(res.headers["x-frame-options"], "DENY");
    assert.equal(res.headers["content-security-policy"], "frame-ancestors 'none'");
    const again = await ask(page, { headers: { "if-none-match": res.headers.etag } });
    assert.deepEqual([again.status, again.text], [304, ""]);
  }
});

test("the settings decide whether a page moves, and where to", () => {
  const to = (SITE_URL, SITE_OLD_HOSTS, asked = `https://${OLD}/demo?a=1`) => movedTo({ SITE_URL, SITE_OLD_HOSTS }, new URL(asked));
  assert.equal(to(NOW, OLD), `${NOW}/demo?a=1`);
  // of the address only its origin counts
  assert.equal(to(`${NOW}/some/page?b=2#there`, OLD), `${NOW}/demo?a=1`);
  assert.equal(to("http://localhost:8787", OLD), "http://localhost:8787/demo?a=1");
  // without a usable address, and without old hosts, nothing moves
  for (const unusable of [undefined, "", "locodeck.example.com", "localhost:8787", "ftp://locodeck.example.com", "https://"]) {
    assert.equal(to(unusable, OLD), null, `SITE_URL: ${unusable}`);
  }
  for (const none of [undefined, "", " , "]) assert.equal(to(NOW, none), null, `SITE_OLD_HOSTS: ${none}`);
  // spaces around a host and its case do not matter, and hosts are compared whole
  const hosts = "first.example.com ,  Old.LocoDeck.example.com,";
  assert.equal(to(NOW, hosts), `${NOW}/demo?a=1`);
  assert.equal(to(NOW, hosts, "https://First.Example.com:8443/"), `${NOW}/`);
  assert.equal(to(NOW, hosts, `https://1a2b3c4d-${OLD}/`), null);
  assert.equal(to(NOW, hosts, "https://example.com/"), null);
  // with the new address in the list too, pages move to it and not from it
  const both = `${OLD}, locodeck.example.com`;
  assert.equal(to(NOW, both), `${NOW}/demo?a=1`);
  assert.equal(to(NOW, both, `${NOW}/demo?a=1`), null);
});

test("the status page of an instance is named only at an https address", () => {
  const status = (SITE_STATUS_URL) => siteOf({ SITE_OPERATOR: "Ana Example", SITE_STATUS_URL }).status_url;
  assert.equal(status("https://status.locodeck.example.com"), "https://status.locodeck.example.com/");
  for (const none of [undefined, "", "status.locodeck.example.com", "http://status.locodeck.example.com", "javascript:alert(1)"]) {
    assert.equal(status(none), null, `SITE_STATUS_URL: ${none}`);
  }
});
