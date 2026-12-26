// The public pages in every language but English (worker/pages/): each stands at the address of its language,
// says what it is a translation of and leads to pages in the same language, and its texts
// (public/locales/{pages,docs,…}/) say what the English page of today says. The routes run in this process,
// so no server is needed; test/public-pages.test.mjs has them in a browser.
import { allTexts } from "./speak.mjs";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { siteTexts } from "../scripts/site-texts.mjs";
import { BASE, LANGUAGES, addressIn, placeOf } from "../public/js/languages.js";
import { speak, t } from "../public/js/i18n.js";
import { hrefIn } from "../public/js/site.js";
import { PATHS, library } from "../worker/pages/library.ts";
import { fits, markOf, textsOfPage } from "../worker/pages/words.ts";

const ROOT = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, ROOT), "utf8");
// wrangler bundles these files as text (the rules in wrangler.jsonc)
registerHooks({
  load: (url, context, next) => (/\.(html|md)$/.test(url) ? { format: "module", shortCircuit: true, source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))}` } : next(url, context)),
});
const { pageRoutes, missingPage } = await import("../worker/pages/routes.ts");
const { siteLibrary } = await import("../worker/pages/content.ts");

const ORIGIN = "https://locodeck.example.com";
const HTML = "text/html,application/xhtml+xml,*/*;q=0.8";
const others = Object.keys(LANGUAGES).filter((tag) => tag !== BASE);
const ALL = ["/", "/pricing", "/terms", "/privacy", ...PATHS.map(({ path }) => path)];
const isPage = (path) => ALL.includes(path);

// The files of public/, as the binding of the static files gives them.
const files = {
  async fetch(request) {
    const file = new URL(`public${new URL(request.url).pathname}`, ROOT);
    return existsSync(file) ? new Response(readFileSync(file)) : new Response("", { status: 404 });
  },
};
const PUBLIC = { SITE_OPERATOR: "Ana Example", SITE_CONTACT: "help@locodeck.example.com", SITE_URL: ORIGIN, ASSETS: files };
async function get(path, { accept = HTML, bindings = PUBLIC } = {}) {
  const res = await pageRoutes.request(`${ORIGIN}${path}`, { headers: { accept } }, bindings, { waitUntil() {}, passThroughOnException() {} });
  return { status: res.status, headers: res.headers, text: await res.text() };
}
const unescape = (text) => text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const all = (text, pattern) => [...text.matchAll(pattern)].map((m) => unescape(m[1]));

test("an address says its language, and leads to the same page in another", () => {
  assert.deepEqual(placeOf("/docs/cli"), { language: "en", path: "/docs/cli" });
  assert.deepEqual(placeOf("/vi/docs/cli"), { language: "vi", path: "/docs/cli" });
  assert.deepEqual([placeOf("/vi"), placeOf("/vi/")], [{ language: "vi", path: "/" }, { language: "vi", path: "/" }]);
  // English has one address, and what only begins like a language is none
  for (const path of ["/", "/en/docs", "/video", "/constructor", "/xx"]) assert.deepEqual(placeOf(path), { language: "en", path });
  assert.deepEqual([addressIn("en", "/"), addressIn("vi", "/"), addressIn("vi", "/docs/cli")], ["/", "/vi", "/vi/docs/cli"]);
  const links = { "/": "/vi", "/docs/cli#pull": "/vi/docs/cli#pull", "/pricing": "/vi/pricing", "/#/signup": "/?language=vi#/signup" };
  for (const [from, to] of Object.entries(links)) assert.equal(hrefIn("vi", from), to);
  for (const same of ["/v1/openapi.json", "/install.sh", "/vi/docs", "/?language=vi#/login", "https://github.com/x"]) assert.equal(hrefIn("vi", same), same);
  assert.equal(hrefIn("en", "/#/signup"), "/#/signup");
});

for (const tag of others) {
  const { language: own, region } = new Intl.Locale(tag).maximize();

  test(`every page stands at its address in ${LANGUAGES[tag]}`, async () => {
    for (const path of ALL) {
      const address = addressIn(tag, path);
      const { status, headers, text } = await get(address);
      assert.equal(status, 200, address);
      assert.equal(headers.get("content-language"), tag, address);
      assert.match(text, new RegExp(`<html lang="${tag}"`), address);
      assert.deepEqual(all(text, /<link rel="canonical" href="([^"]*)"/g), [ORIGIN + address], address);
      assert.deepEqual(all(text, /<meta property="og:image" content="([^"]*)"/g), [`${ORIGIN}/og${addressIn(tag, path === "/" ? "/home" : path)}.png`]);
      assert.deepEqual(all(text, /<meta property="og:locale" content="([^"]*)"/g), [`${own}_${region}`]);
      assert.ok(!text.includes('"inLanguage":"en"'), address);

      // both say where the page stands in every language
      const same = [...Object.keys(LANGUAGES).map((each) => [each, ORIGIN + addressIn(each, path)]), ["x-default", ORIGIN + path]];
      for (const document of [text, (await get(path)).text]) {
        assert.deepEqual([...document.matchAll(/<link rel="alternate" hreflang="([^"]*)" href="([^"]*)"/g)].map((m) => [m[1], m[2]]), same, address);
        for (const [each, url] of same.slice(0, -1)) assert.ok(document.includes(` href="${url.slice(ORIGIN.length)}" hreflang="${each}"`), `${address} has a link to itself in ${each}`);
      }

      // and every other link to a page leads to one in the same language, and into the app with the language said
      const anchors = [...text.slice(text.indexOf("<body")).matchAll(/<a [^>]*>/g)].map(([anchor]) => anchor).filter((anchor) => !anchor.includes("hreflang="));
      const links = anchors.flatMap((anchor) => all(anchor, / href="(\/[^"]*)"/g));
      assert.ok(links.length > 3, address);
      for (const href of links) {
        const to = placeOf(href.replace(/[?#].*$/, "").replace(/\.md$/, ""));
        if (isPage(to.path) && !href.startsWith("/?")) assert.equal(to.language, tag, `${address} leads to ${href}`);
        assert.doesNotMatch(href, /^\/#\//, `${address} leads to ${href}`);
      }
    }
  });

  test(`programs read the pages in ${LANGUAGES[tag]} too`, async () => {
    for (const path of ALL.filter((each) => !["/terms", "/privacy"].includes(each))) {
      const address = addressIn(tag, path);
      const file = path === "/" ? `/${tag}/index.md` : `${address}.md`;
      const [asked, sent] = [await get(address, { accept: "text/markdown" }), await get(file)];
      assert.deepEqual([asked.status, sent.status], [200, 200], file);
      assert.equal(sent.headers.get("content-type"), "text/markdown; charset=utf-8", file);
      assert.equal(sent.headers.get("link"), `<${ORIGIN}${address}>; rel="canonical"`);
      assert.equal(asked.text, sent.text, file);
      for (const url of all(sent.text, /\]\((https:\/\/locodeck\.example\.com\/[^)]*)\)/g)) {
        const to = placeOf(new URL(url).pathname.replace(/\.md$/, ""));
        if (isPage(to.path) && !url.includes("?")) assert.equal(to.language, tag, `${file} leads to ${url}`);
      }
    }
    const written = PATHS.filter(({ hub }) => !hub);
    const list = await get(`/${tag}/llms.txt`);
    assert.equal(list.status, 200);
    for (const { path } of written) assert.ok(list.text.includes(`](${ORIGIN}/${tag}${path}.md): `), path);
    assert.ok((await get("/llms.txt")).text.includes(`- ${LANGUAGES[tag]}: ${ORIGIN}/${tag}/llms.txt`));
    const whole = await get(`/${tag}/llms-full.txt`);
    for (const { path } of written) assert.ok(whole.text.includes(`${ORIGIN}/${tag}${path}`), path);
  });

  test(`an address without a page answers in ${LANGUAGES[tag]}, and one with a slash behind it leads to the page`, async () => {
    const context = (path) => ({
      env: PUBLIC,
      req: { url: `${ORIGIN}${path}`, path, method: "GET", header: (name) => (name === "accept" ? HTML : undefined) },
      redirect: (to, status) => new Response(null, { status, headers: { location: to } }),
    });
    const gone = await missingPage(context(`/${tag}/docs/nothing`));
    assert.equal(gone.status, 404);
    assert.ok((await gone.text()).includes(speak(tag, allTexts(tag), () => t("read.nothing"))));
    for (const path of [`/${tag}/`, `/${tag}/docs/cli/`]) {
      const res = await missingPage(context(path));
      assert.deepEqual([res.status, res.headers.get("location")], [301, path.slice(0, -1)]);
    }
  });
}

test("an instance that does not say who runs it has none of them", async () => {
  const bindings = { ASSETS: files };
  for (const [path, to] of [["/vi", "/"], ["/vi/pricing", "/#/pricing"], ["/vi/terms", "/#/terms"]]) {
    const { status, headers } = await get(path, { bindings });
    assert.deepEqual([status, headers.get("location")], [302, to], path);
  }
  for (const path of ["/vi/docs", "/vi/docs/cli", "/vi/index.md", "/vi/llms.txt"]) assert.equal((await get(path, { bindings })).status, 404, path);
});

test("the sitemap has every page in every language, each with the others", async () => {
  const { text } = await get("/sitemap.xml");
  const entries = text.split("<url>").slice(1);
  assert.deepEqual(entries.map((entry) => /<loc>([^<]*)<\/loc>/.exec(entry)[1]).sort(), ALL.flatMap((path) => Object.keys(LANGUAGES).map((tag) => ORIGIN + addressIn(tag, path))).sort());
  for (const entry of entries) assert.equal([...entry.matchAll(/<xhtml:link rel="alternate" hreflang="[^"]+" href="[^"]+"\/>/g)].length, Object.keys(LANGUAGES).length + 1);
});

test("a language whose texts could not be read shows the page in English, and has them once they can", () => {
  const owner = { origin: "https://elsewhere.example.com", site: { operator: "Ana Example", contact: null, country: null, status_url: null } };
  const { lead } = siteLibrary(owner).at("/docs/cli");
  assert.equal(siteLibrary(owner, "vi", { pages: {}, docs: {} }).at("/docs/cli").lead, lead);
  const docs = { [`cli.intro.${markOf(lead)}`]: "Câu đầu về `locodeck`." };
  const page = siteLibrary(owner, "vi", { pages: {}, docs }).at("/docs/cli");
  assert.equal(page.lead, "Câu đầu về `locodeck`.");
  // links lead to the same places of the page in every language
  assert.deepEqual(page.sections.map(({ id }) => id), siteLibrary(owner).at("/docs/cli").sections.map(({ id }) => id));
});

test("a link to a place of a page finds it in every form of the page", async () => {
  const markdown = { accept: "text/markdown" };
  const [english, vietnamese] = [await get("/docs/self-hosting", markdown), await get("/vi/docs/self-hosting", markdown)];
  assert.match(english.text, /\]\(#turn-on-email\)/);
  assert.match(english.text, /\/docs\/[a-z-]+\.md#/);
  // Markdown makes the name of a place from its heading, which is another one here
  assert.match(vietnamese.text, /\]\(https:\/\/locodeck\.example\.com\/vi\/docs\/self-hosting#turn-on-email\)/);
  assert.doesNotMatch(vietnamese.text, /\.md#|\]\(#/);
  assert.match((await get("/vi/docs/self-hosting")).text, /id="turn-on-email"/);
  // the link to the home page of the instance too
  assert.match((await get("/vi/docs/quick-start")).text, /<a class="link" href="\/vi">locodeck/);
});

// ---------- the texts of the pages ----------

const written = siteTexts();
const textsIn = (namespace, tag) => JSON.parse(read(`public/locales/${namespace}/${tag}.json`));

test("the English files have the texts of the pages as they are", () => {
  for (const [namespace, texts] of Object.entries(written)) assert.deepEqual(textsIn(namespace, BASE), texts, "a page changed: run node scripts/site-texts.mjs, and translate what is new");
});

test("a text keeps its key while its words stay, and gets another with other words", () => {
  const page = (body) => textsOfPage("docs/x.md", `---\ntitle: The title\nupdated: 2026-01-01\n---\n\n${body}`);
  const { pages, own } = page("Lead with `code`.\n\n## Pull it\n\n- One thing\n- `only code`\n\n| Format | Files |\n|---|---|\n| A plan | 5 |\n\n```bash\nlocodeck pull\n```\n");
  const starts = (texts) => Object.entries(texts).map(([key, text]) => [key.replace(/\.\w+$/, ""), text]);
  assert.deepEqual(starts(pages), [["docs.x.title", "The title"]]);
  assert.deepEqual(starts(own), [["x.intro", "Lead with `code`."], ["x.pull-it", "Pull it"], ["x.pull-it", "One thing"], ["x.pull-it", "Format"], ["x.pull-it", "Files"], ["x.pull-it", "A plan"]]);
  const other = page("Another lead.\n\n## Pull it\n\n- One thing\n").own;
  assert.equal(Object.keys(own).filter((key) => key in other).length, 2);
});

test("a translation that would break a page, or lead somewhere else, is not taken", () => {
  const english = "Run `locodeck pull`, then read [the CLI](/docs/cli).";
  assert.equal(fits(english, "Chạy `locodeck pull`, rồi đọc [CLI](/docs/cli)."), true);
  for (const own of ["**Chạy** `locodeck pull` [CLI](/docs/cli)", "Chạy <b>`locodeck pull`</b> [CLI](/docs/cli)", "Chạy `locodeck pull [CLI](/docs/cli)", "1. Chạy `locodeck pull` [CLI](/docs/cli)", "Chạy `locodeck pull` [CLI](/docs/cli)\n\nHai", "Chạy `locodeck pull` [CLI](/docs/cli)\u2028", "Chạy `locodeck push` [CLI](/docs/cli)", "Chạy `locodeck pull` [CLI](javascript:location='//evil.example')", "Chạy `locodeck pull`"]) {
    assert.equal(fits(english, own), false, own);
  }
  const settings = "{{#SITE_CONTACT}}Write to {{SITE_CONTACT}}.{{/SITE_CONTACT}}";
  assert.equal(fits(settings, "{{#SITE_CONTACT}}Viết cho {{SITE_CONTACT}}.{{/SITE_CONTACT}}"), true);
  assert.equal(fits(settings, "{{/SITE_CONTACT}}Viết cho {{SITE_CONTACT}}.{{#SITE_CONTACT}}"), false);
  const owner = { origin: "https://flawed.example.com", site: { operator: "Ana Example", contact: null, country: null, status_url: null } };
  const { lead } = siteLibrary(owner).at("/docs/cli");
  mock.method(console, "error", () => {});
  assert.equal(siteLibrary(owner, "vi", { pages: {}, docs: { [`cli.intro.${markOf(lead)}`]: "Một `dấu lẻ." } }).at("/docs/cli").lead, lead);
  assert.match(console.error.mock.calls[0].arguments[0], /does not fit/);
  mock.restoreAll();
});

for (const tag of others) {
  test(`the pages have every text in ${LANGUAGES[tag]}, with the same code and links in it`, () => {
    for (const [namespace, english] of Object.entries(written)) {
      const own = textsIn(namespace, tag);
      assert.deepEqual(Object.keys(own), Object.keys(own).sort(), `${namespace}/${tag}.json is not sorted by key`);
      assert.deepEqual(Object.keys(own).filter((key) => !(key in english)), [], `${namespace}/${tag}.json has texts that no page has`);
      assert.deepEqual(Object.keys(english).filter((key) => !own[key]), [], `${namespace}/${tag}.json lacks texts`);
      for (const [key, text] of Object.entries(own)) {
        assert.ok(fits(english[key], text), `${key} is no line of text with the code and links of the English: ${text}`);
        assert.doesNotMatch(text, /[–—]/, key);
      }
    }
  });

  test(`the titles, descriptions and labels in ${LANGUAGES[tag]} are the length they are shown at`, () => {
    const words = { pages: textsIn("pages", tag), of: (namespace) => textsIn(namespace, tag) };
    const site = library((file) => read(`site/${file}`), { words });
    const wrong = [];
    // these scripts say in half the characters what others say
    const dense = /^(zh|ja|ko)\b/.test(tag) ? 2 : 1;
    for (const page of site.pages) {
      for (const [name, from, to] of [["title", 20, 60], ["description", 100, 160], ["label", 2, 30], ["summary", 5, 70]]) {
        const { length } = page[name];
        if (length < from / dense || length > to / dense) wrong.push(`${page.path}: ${name} has ${length} characters, not ${from / dense} to ${to / dense}`);
      }
      // the parts that the layout of a page asks for are there in any language
      if (page.kind === "compare" && !page.hub) assert.ok(page.sections.some(({ id }) => id === "sources"), page.path);
    }
    assert.deepEqual(wrong, []);
    for (const name of ["title", "description", "heading"]) assert.equal(new Set(site.pages.map((page) => page[name])).size, site.pages.length, `each page has its own ${name}`);
  });
}
