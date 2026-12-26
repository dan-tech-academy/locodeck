// The pages in site/ as they are written (site/README.md): each one is read the way the Worker reads it,
// and held to what search engines, menus and share images need of it. No server is needed.
import { textsOf } from "./speak.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { KIND_IDS, PATHS, anchorsOf, library, plain } from "../worker/pages/library.ts";
import { minutesOf, parseBlocks, parsePage, pieces, questionsOf, textOf, withLinks } from "../worker/pages/markdown.ts";
import { homeFaq } from "../public/js/views/landing.js";
import { pricingFaq } from "../public/js/views/pricing.js";
import { WELCOME_CREDITS as WELCOME_SHOWN, priceLabel, priceList } from "../public/js/plans.js";
import { PLANS, WELCOME_CREDITS } from "../worker/plans.ts";
import { RECORD, allCards } from "../scripts/share-images.mjs";
import { LANGUAGES, addressIn } from "../public/js/languages.js";

const ROOT = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, ROOT), "utf8");
const site = library((file) => read(`site/${file}`));
const APP_PAGES = ["/", "/pricing", "/terms", "/privacy"];

test("every file in site/ is a page, and the Worker bundles each one", () => {
  const files = KIND_IDS.flatMap((kind) => readdirSync(new URL(`site/${kind}/`, ROOT)).map((name) => `${kind}/${name}`)).sort();
  assert.deepEqual(PATHS.map(({ file }) => file).sort(), files, "KINDS in worker/pages/library.ts lists every file");
  const bundle = read("worker/pages/content.ts");
  const bundled = [...bundle.matchAll(/^ {2}"([^"]+\.md)": (\w+),$/gm)];
  assert.deepEqual(bundled.map(([, file]) => file).sort(), files, "FILES in worker/pages/content.ts has every file");
  for (const [, file, name] of bundled) assert.ok(bundle.includes(`\nimport ${name} from "../../site/${file}";\n`), file);
});

test("titles, descriptions and labels are the length they are shown at, and no two pages share one", () => {
  for (const page of site.pages) {
    const between = (name, from, to) => assert.ok(page[name].length >= from && page[name].length <= to, `${page.path}: ${name} has ${page[name].length} characters, not ${from} to ${to}`);
    between("title", 25, 60);
    between("description", 110, 160);
    between("label", 2, 28);
    between("summary", 5, 60);
    const day = /^20\d\d-\d\d-\d\d$/;
    assert.match(page.updated, day, page.path);
    if (page.kind === "blog" && !page.hub) assert.match(page.published, day, page.path);
    if (page.kind === "compare" && !page.hub) assert.match(page.meta.checked, day, page.path);
  }
  for (const name of ["title", "description", "heading"]) {
    assert.equal(new Set(site.pages.map((page) => page[name])).size, site.pages.length, `each page has its own ${name}`);
  }
});

test("links between the pages lead to a page, and to a heading that is there", () => {
  const elsewhere = ["/#/", "/v1/", "/sdk/", "/demo", "/install", "/cli/"];
  for (const page of site.pages) {
    const links = [...page.body.matchAll(/\]\((\/[^)\s]*)\)/g)].map(([, href]) => href);
    for (const href of [...links, ...page.next]) {
      if (elsewhere.some((start) => href.startsWith(start))) continue;
      const [path, place] = href.split("#");
      const to = site.at(path);
      assert.ok(to || APP_PAGES.includes(path), `${page.path} links to ${href}`);
      if (place) assert.ok(to && anchorsOf(to).includes(place), `${page.path} links to ${href}, which has no such heading`);
    }
    if (!page.hub) assert.ok(page.next.length >= 2 && page.next.length <= 3 && !page.next.includes(page.path), `${page.path}: next`);
  }
});

test("the pages keep to the way they are written", () => {
  for (const page of site.pages) {
    const all = `${Object.values(page.meta).join("\n")}\n${page.body}`;
    assert.doesNotMatch(all, /[\u2013\u2014]/, `${page.path} has a dash`);
    assert.doesNotMatch(all, /\b(seamless|effortless|supercharge|unlock the)/i, page.path);
    if (["formats", "features", "compare"].includes(page.kind) && !page.hub) assert.ok(page.questions.length >= 3, `${page.path} answers three questions or more`);
    if (page.kind === "compare" && !page.hub) {
      const titles = page.sections.map((s) => s.title);
      assert.deepEqual(titles.slice(0, 3), ["Why locodeck", "Side by side", `When ${page.meta.rival} fits better`], page.path);
      for (const name of ["cost", "ours", "theirs"]) assert.ok(page.meta[name], `${page.path}: ${name}`);
      const table = page.sections[1].blocks.find((b) => b.type === "table");
      assert.ok(table.rows.some(([, ours, theirs]) => ours.includes(page.meta.ours) && theirs.includes(page.meta.theirs)), `${page.path}: the prices beside the heading stand in the table`);
      assert.ok(titles.includes("Sources"), `${page.path} names its sources`);
    }
  }
});

test("the prices in the questions are those of the plans", () => {
  const listed = Object.fromEntries(priceList({ plans: Object.values(PLANS) }).plans.map((plan) => [plan.id, plan]));
  const month = (id) => listed[id].price.amount / 100;
  const words = (id) => PLANS[id].words.toLocaleString("en-US");
  const home = homeFaq().find(({ question }) => question === "What does it cost?").answer;
  assert.equal(home, `Free for one person up to ${words("free")} words, with every feature. Plus is $${month("plus")} a month for ${words("plus")} words, and Pro is $${month("pro")} a month without a word limit.`);
  const answers = pricingFaq().map(({ answer }) => answer);
  assert.equal(WELCOME_SHOWN, WELCOME_CREDITS, "the pricing page tells what the Worker gives");
  const start = WELCOME_CREDITS.toLocaleString("en-US");
  assert.ok(answers[0].includes(`${words("free")} words and ${PLANS.free.monthly_credits} AI credits a month for one person, ${start} more credits to start with`), answers[0]);
  assert.ok(answers[3].includes(`$${listed.plus.seat_price.amount / 100} a month`), answers[3]);
  const both = (id) => `$${month(id)} a month or ${priceLabel(listed[id].yearly.price)}`;
  assert.equal(answers[4], `Yes, by ${100 - Math.round((listed.pro.yearly.price.amount / listed.pro.price.amount / 12) * 100)}%. Plus is ${both("plus")}, and Pro is ${both("pro")}.`);
});

test("every page has the share image that shows its heading, in every language", () => {
  const record = JSON.parse(readFileSync(RECORD, "utf8"));
  assert.deepEqual(record, JSON.parse(JSON.stringify(allCards())), "a heading or a look changed: run node scripts/share-images.mjs");
  const now = Object.assign({}, ...Object.values(record));
  const paths = [...site.pages.map((page) => page.path), "/home", "/pricing", "/terms", "/privacy"];
  assert.deepEqual(Object.keys(now).sort(), Object.keys(LANGUAGES).flatMap((tag) => paths.map((path) => addressIn(tag, path))).sort());
  const sizeOf = (file) => {
    const png = readFileSync(new URL(file, ROOT));
    return [png.toString("latin1", 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)];
  };
  for (const path of Object.keys(now)) assert.deepEqual(sizeOf(`public/og${path}.png`), ["PNG", 1200, 630], path);
  assert.deepEqual(sizeOf("public/icon-512.png"), ["PNG", 512, 512]);
});

test("everything that tells a version tells the one of the release", () => {
  const { version } = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  const react = JSON.parse(read("packages/react/package-lock.json"));
  const said = (file, pattern) => pattern.exec(read(file))?.[1];
  assert.deepEqual(
    {
      "package-lock.json": [lock.version, lock.packages[""].version],
      "cli/package.json": JSON.parse(read("cli/package.json")).version,
      "server.json": JSON.parse(read("server.json")).version,
      CLI: said("cli/bin/locodeck.mjs", /^const VERSION = "([^"]+)";$/m),
      "Worker and dashboard": said("public/js/version.js", /^export const VERSION = "([^"]+)";$/m),
      SDK: said("public/sdk/locodeck.js", /^ {4}version: "([^"]+)",$/m),
      // the workflow npm publishes the package when its version changes, and at no other time
      React: [JSON.parse(read("packages/react/package.json")).version, react.version, react.packages[""].version, said("packages/react/README.md", /^\| `@locodeck\/react` (\S+) \|/m)],
    },
    {
      "package-lock.json": [version, version],
      "cli/package.json": version,
      "server.json": version,
      CLI: version,
      "Worker and dashboard": version,
      SDK: version,
      React: [version, version, version, version],
    },
  );
});

test("the example on top of the SDK runs as it stands, in a classic script", () => {
  const [, usage] = /<script>\n([\s\S]*?) \*\s+<\/script>/.exec(read("public/sdk/locodeck.js"));
  const code = usage.replace(/^ \* ?/gm, "");
  assert.match(code, /Locodeck\.init\(/);
  const called = [];
  // a classic script, as the page has it: `await` stands in none
  runInNewContext(code, { Locodeck: { init: () => called.push("init"), load: () => called.push("load") } });
  assert.deepEqual(called, ["init", "load"]);
});

test("the Developers page names the button of the sign-in page as that page does", () => {
  const key = /data-action="approve"[^>]*>\$\{t\("([^"]+)"\)\}<\/button>/.exec(read("public/js/views/device.js"))[1];
  assert.ok(read("public/js/views/developers.js").includes(`t("connect.opensPage", { button: t("${key}") })`), key);
  const button = textsOf("app", "en")[key];
  assert.ok(read("site/docs/cli.md").includes(`press ${button}.`));
});

test("the MCP Registry gets the hosted server, and IndexNow a key that is served", () => {
  const server = JSON.parse(read("server.json"));
  assert.equal(server.version, JSON.parse(read("package.json")).version, "a new version is listed anew");
  assert.ok(server.description.length <= 100, "the registry takes 100 characters");
  assert.deepEqual(server.remotes, [{ type: "streamable-http", url: "https://locodeck.app/mcp" }]);
  assert.ok(site.at(new URL(server.websiteUrl).pathname), server.websiteUrl);
  for (const { src } of server.icons) assert.ok(readFileSync(new URL(`public${new URL(src).pathname}`, ROOT)).length, src);
  const keys = readdirSync(new URL("public/", ROOT)).filter((name) => /^[0-9a-f]{32}\.txt$/.test(name));
  assert.equal(keys.length, 1);
  assert.equal(read(`public/${keys[0]}`), keys[0].replace(".txt", ""));
});

test("a page is read when it is asked for, and what is wrong in it is told with its file", () => {
  const broken = library((file) => (file === "docs/cli.md" ? `${read(`site/${file}`)}\n\n<b>markup</b>\n` : read(`site/${file}`)));
  const page = broken.at("/docs/cli");
  assert.equal(page.label, site.at("/docs/cli").label);
  assert.throws(() => page.sections, /site\/docs\/cli\.md: /);
  assert.throws(() => library((file) => (file === "docs/cli.md" ? "no front matter" : read(`site/${file}`))), /site\/docs\/cli\.md: /);
});

// ---------- the Markdown these pages use ----------

const text = (inline) => ({ type: "text", inline });

test("a page is read into its lead, its sections and its questions", () => {
  const page = parsePage(
    ["---", "title: A: b", "next: /x", "---", "", "The lead.", "On two lines.", "", "More.", "", "## One", "", "- a `b`", "- c", "", "3. d", "4. e", "", "## Questions", "", "### Why?", "", "Because.", "", "Really.", "", "### Who?", "", "You.", ""].join("\n"),
  );
  assert.deepEqual(page.meta, { title: "A: b", next: "/x" });
  assert.equal(page.lead, "The lead. On two lines.");
  assert.deepEqual(page.intro, [text("More.")]);
  const { questions, rest } = questionsOf(page.sections);
  assert.deepEqual(rest, [
    { id: "one", title: "One", blocks: [{ type: "list", ordered: false, start: 1, items: ["a `b`", "c"] }, { type: "list", ordered: true, start: 3, items: ["d", "e"] }] },
  ]);
  assert.deepEqual(questions, [{ question: "Why?", answer: [text("Because."), text("Really.")] }, { question: "Who?", answer: [text("You.")] }]);
  assert.equal(minutesOf({ ...page, lead: "word ".repeat(1100).trim() }), 5);
});

test("code, tables, warnings and links are read as they stand", () => {
  const [code, table, note, first, second] = parseBlocks(["```xml", "<a>**x**</a>", "", "  # y", "```", "", "| | A |", "|---|---|", "| b | c |", "", "> Mind this.", "", "### Same", "", "### Same"].join("\n"));
  assert.deepEqual(code, { type: "code", lang: "xml", code: "<a>**x**</a>\n\n  # y" });
  assert.deepEqual(table, { type: "table", head: ["", "A"], rows: [["b", "c"]] });
  assert.equal(note.type, "note");
  assert.equal(textOf(note), "Mind this.");
  assert.deepEqual([first.id, second.id], ["same", "same-2"]);
  const line = "See [the `cli`](/docs/cli) or `x`.";
  assert.deepEqual(pieces(line), [
    { type: "text", text: "See " },
    { type: "link", href: "/docs/cli", label: [{ type: "text", text: "the " }, { type: "code", text: "cli" }] },
    { type: "text", text: " or " },
    { type: "code", text: "x" },
    { type: "text", text: "." },
  ]);
  assert.equal(plain(line), "See the cli or x.");
});

test("what a page must not hold is refused, not shown", () => {
  const refused = ["# Title", "#### Deep", "<b>x</b>", "a **bold** word", "an *italic* word", "![x](/y.png)", "- a\n  - b", "```\nno language\n```", "```js\nnot closed", "    indented"];
  for (const bad of refused) assert.throws(() => parseBlocks(bad), undefined, JSON.stringify(bad));
  assert.throws(() => parsePage("no front matter"));
  assert.throws(() => parsePage("---\ntitle: x\n---\n\n## Starts with a heading\n"));
});

test("links are written out in the Markdown version, but not inside code", () => {
  const to = (href) => `https://x.example${href}.md`;
  const source = ["[a](/b) `[c](/d)` [e](https://f.example)", "", "```md", "[g](/h)", "```"];
  assert.equal(withLinks(source.join("\n"), to), ["[a](https://x.example/b.md) `[c](/d)` [e](https://f.example)", ...source.slice(1)].join("\n"));
});
