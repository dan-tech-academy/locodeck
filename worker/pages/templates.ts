// How a page of site/ looks. Each kind has a layout and a color: a format or a feature opens with its
// sample or its picture, a comparison with both prices and the reasons, a docs page stands beside the menu, and
// a guide reads as one column.
import "../i18n.ts";
import { dateLocale, formatter, language, t } from "../../public/js/i18n.js";
import { html, raw, esc } from "../../public/js/ui/dom.js";
import { addressIn } from "../../public/js/languages.js";
import { icon } from "../../public/js/ui/icons.js";
import { langShape } from "../../public/js/ui/look.js";
import { highlight } from "../../public/js/ui/widgets.js";
import { card, faqSection, siteFoot, siteTop } from "../../public/js/site.js";
import { WAYS, catchDemo } from "../../public/js/views/landing.js";
import { KINDS, nameOf, plain, type Library, type Page } from "./library.ts";
import { pieces, textOf, type Block, type Section } from "./markdown.ts";
import { PLANS } from "../plans.ts";
import { addressOf, breadcrumbs, faqPage, ogImage, organization, readingDocument, website, type Head, type Markup, type Owner } from "./document.ts";

export const dayOf = (date: string): string => formatter(Intl.DateTimeFormat, dateLocale(), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

// ---------- blocks ----------

const inline = (text: string): Markup =>
  html`${pieces(text).map((p) => (p.type === "text" ? p.text : p.type === "code" ? html`<code class="inline">${p.text}</code>` : html`<a class="link" href="${p.href}">${p.label.map((l) => (l.type === "code" ? html`<code class="inline">${l.text}</code>` : l.type === "text" ? l.text : ""))}</a>`))}`;

const token = (kind: string, text: string) => `<span class="tok-${kind}">${text}</span>`;
const QUOTED = /&quot;(?:\\.|(?!&quot;).)*&quot;|&#39;(?:\\.|(?!&#39;).)*&#39;/g;
// What a language colors, on text that is escaped already: its comments and strings, and its names.
const COLORS: Record<string, (code: string) => string> = {
  xml: (s) => s.replace(/&lt;!--[\s\S]*?--&gt;|(&lt;\/?)([\w:.-]+)|=(&quot;.*?&quot;)/g, (all, open, name, value) => (name ? `${open}${token("key", name)}` : value ? `=${token("str", value)}` : token("com", all))),
  yaml: (s) => s.replace(/(^|\s)(#.*)$|^(\s*(?:- )?)([\w.-]+)(?=:(?:\s|$))/gm, (_, before, comment, indent, name) => (comment ? `${before}${token("com", comment)}` : `${indent}${token("key", name)}`)),
  bash: (s) => s.replace(/^(\s*#.*)$/gm, (line) => token("com", line)).replace(QUOTED, (text) => token("str", text)),
  source: (s) => s.replace(/(^|\s)(\/\/.*|#.*)$|(&quot;(?:\\.|(?!&quot;).)*&quot;)/gm, (_, before, comment, text) => (comment ? `${before}${token("com", comment)}` : token("str", text))),
};
const ALIASES: Record<string, string> = { html: "xml", sh: "bash", shell: "bash", powershell: "bash", yml: "yaml", js: "source", jsx: "source", tsx: "source", javascript: "source", ts: "source", dart: "source", kotlin: "source", swift: "source", strings: "source", po: "source" };
const colored = (code: string, lang: string): Markup => {
  if (lang === "json") return raw(highlight(code, "json"));
  const color = COLORS[ALIASES[lang] ?? lang];
  return raw(color ? color(esc(code)) : esc(code));
};

// A sample to look at, and code to take along with its copy button.
const SHELL = /^(bash|sh|shell|powershell)$/;
const sample = ({ code, lang }: { code: string; lang: string }) =>
  code.includes("\n") && !SHELL.test(lang)
    ? html`<pre class="codebox is-file" tabindex="0"><code>${colored(code, lang)}</code></pre>`
    : html`<pre class="codebox"><code>${colored(code, lang)}</code></pre>`;
const codeOf = (block: { code: string; lang: string }) =>
  block.lang === "text"
    ? sample(block)
    : html`<div class="cmd${block.code.includes("\n") ? " cmd--tall" : ""}">${sample(block)}<button type="button" class="btn btn--text btn--icon copy-btn" data-copy-code aria-label="${t("do.copy")}" data-tip="${t("do.copy")}">${icon("copy")}</button></div>`;

function block(b: Block, { ticks = false } = {}): Markup {
  switch (b.type) {
    case "heading":
      return html`<h3 class="t-title" id="${b.id}">${inline(b.inline)}</h3>`;
    case "text":
      return html`<p>${inline(b.inline)}</p>`;
    case "note":
      return html`<p class="heed">${icon("alert-triangle")}<span>${inline(b.inline)}</span></p>`;
    case "code":
      return codeOf(b);
    case "list": {
      const items = b.items.map((item) => (ticks && !b.ordered ? html`<li>${icon("check")}<span>${inline(item)}</span></li>` : html`<li><span>${inline(item)}</span></li>`));
      if (!b.ordered) return html`<ul class="${ticks ? "ticks" : "dots"}">${items}</ul>`;
      return html`<ol class="steps"${b.start > 1 ? raw(` start="${b.start}" style="--from:${b.start - 1}"`) : ""}>${items}</ol>`;
    }
    case "table":
      return html`${raw(`<div class="vs${b.head[1] === "locodeck" ? " vs--ours" : ""}${b.head.length > 4 ? ` vs--many" tabindex="0` : ""}">`)}<table style="--cols:${b.head.length - 1}"><thead><tr>${b.head.map((cell) => (cell ? html`<th scope="col">${inline(cell)}</th>` : html`<td></td>`))}</tr></thead>
        <tbody>${b.rows.map((row) => html`<tr>${row.map((cell, i) => (i ? html`<td>${inline(cell)}</td>` : html`<th scope="row">${inline(cell)}</th>`))}</tr>`)}</tbody></table></div>`;
  }
}
const blocks = (list: Block[], options = {}): Markup => html`${list.map((b) => block(b, options))}`;

// ---------- parts ----------

const cardOf = (page: Page) => card({ href: page.path, label: page.label, text: page.summary, look: page.look });

const nextSection = (page: Page, library: Library) =>
  page.next.length
    ? html`<section class="tile onward"><h2 class="t-head">${t("read.next")}</h2><div class="cards cards--3">${page.next.map((path) => {
        if (path === "/pricing") return card({ href: path, label: t("site.pricing"), text: t("read.pricing"), look: { palette: "mint", shape: "cookie12", icon: "credit-card" } });
        const to = library.at(path);
        if (!to) throw new Error(`${page.path}: no page at ${path}`);
        return cardOf(to);
      })}</div></section>`
    : "";

const questionSection = (page: Page) => (page.questions.length ? faqSection(t("read.questions"), page.questions.map((q) => ({ question: inline(q.question), answer: blocks(q.answer) }))) : "");

// Where the page stands. The hub is a step back, the page itself no link.
const crumbs = (page: Page) => html`<nav class="crumbs" aria-label="${t("read.where")}"><a href="/${page.kind}">${nameOf(page.kind)}</a><span aria-hidden="true">/</span><span aria-current="page">${page.label}</span></nav>`;

// The name of a file that is wider than a phone, as Localizable.strings, may go on after its dot.
const headingOf = (page: Page) => html`${page.heading.split(/(?<=\S{8}\.)(?=\w{4})/).map((part, i) => (i ? html`<wbr>${part}` : part))}`;

const ctas = (page: Page) => html`<div class="row"><a class="btn btn--lang btn--lg" href="/#/signup">${t("site.start")}</a><a class="btn btn--veil btn--lg" href="${page.next.find((to) => to.startsWith("/docs/")) ?? "/docs"}">${t("read.docs")}</a></div>`;

// A section is wide when a table, long code or much text stands in it; the others stand in pairs.
const isWide = ({ blocks: list }: Section) =>
  list.some((b) => b.type === "table" || (b.type === "code" && (b.code.split("\n").length > 14 || b.code.split("\n").some((line) => line.length > 64)))) || list.map(textOf).join(" ").length > 900;

function sectionTiles(sections: Section[]): Markup {
  const wide = sections.map(isWide);
  // one left without a neighbor takes the row
  for (let i = 0; i < wide.length; i++) {
    if (wide[i]) continue;
    if (i + 1 < wide.length && !wide[i + 1]) i++;
    else wide[i] = true;
  }
  return html`${sections.length ? html`<div class="tiles">${sections.map((s, i) => html`<section class="tile part${wide[i] ? " is-row" : ""}"><h2 class="t-head" id="${s.id}">${inline(s.title)}</h2>${blocks(s.blocks, { ticks: true })}</section>`)}</div>` : ""}`;
}

// ---------- the picture beside a feature's heading ----------

const row = (tag: string, name: string, percent: number) => html`<li class="l-${langPalette[tag]}">${langShape(tag, { size: 64, level: percent, own: false })}<b class="t-title">${name}</b><span class="num t-title">${percent}%</span></li>`;
const langPalette: Record<string, string> = { ja: "pink", vi: "coral", fr: "sky", de: "lime" };

const ART: Record<string, () => Markup> = {
  terminal: () => html`<div class="stage stage--ink">${WAYS.Terminal}</div>`,
  agent: () => html`<div class="stage l-pink">${WAYS["AI agent"]}</div>`,
  rows: () => html`<div class="stage l-pink">${WAYS.Dashboard}</div>`,
  fill: () => html`<div class="stage"><ul class="fills">${row("ja", "日本語", 100)}${row("vi", "Tiếng Việt", 75)}${row("de", "Deutsch", 88)}${row("fr", "Français", 38)}</ul></div>`,
  catch: () => html`<div class="stage catch">${catchDemo(false)}</div>`,
  edit: () => html`<div class="stage l-coral"><div class="edits"><p class="edits__text"><span>Nhắc tôi</span>${icon("cursor", { size: 34 })}</p><div class="edits__sheet"><span class="mono">home.remind</span><b class="t-title">Remind me</b><p class="edits__field"><small>Tiếng Việt</small>Nhắc tôi nhé</p><span class="btn btn--lang btn--lg">${t("do.save")}</span></div></div></div>`,
};

// ---------- layouts ----------

function hubPage(page: Page, library: Library): Markup {
  const compare = page.kind === "compare";
  const cards = html`<section class="cards${compare ? " cards--3" : ""}" aria-label="${page.label}">${library.of(page.kind).map(cardOf)}</section>`;
  return html`<section class="page__head"><h1 class="t-hero">${page.heading}</h1><p class="lead">${inline(page.lead)}</p>${compare ? html`<a class="btn btn--primary btn--lg" href="/#/signup">${t("site.start")}</a>` : ""}</section>
    ${compare ? "" : cards}
    ${page.intro.length ? html`<section class="tile part">${blocks(page.intro, { ticks: true })}</section>` : ""}
    ${sectionTiles(page.sections)}
    ${compare ? html`${cards}${closing()}` : ""}
    ${questionSection(page)}`;
}

// A format shows its file and a feature its picture, right beside the answer.
function showPage(page: Page, library: Library): Markup {
  let { intro, sections } = page;
  const firstIn = (list: Block[]) => list.find((b) => b.type === "code");
  const shown = page.kind === "formats" || page.meta.art === "code" ? (firstIn(intro) ?? firstIn(sections.flatMap((s) => s.blocks))) : undefined;
  if (shown) {
    // the sample stands at the top only
    intro = intro.filter((b) => b !== shown);
    sections = sections.map((s) => ({ ...s, blocks: s.blocks.filter((b) => b !== shown) })).filter((s) => s.blocks.length);
  }
  const art = shown?.type === "code" ? sample(shown) : ART[page.meta.art]?.();
  if (!art) throw new Error(`${page.path}: no picture called ${page.meta.art}`);
  return html`<section class="hero split l-${KINDS[page.kind].palette}">
      <div class="split__say">${crumbs(page)}<h1 class="t-display">${headingOf(page)}</h1><p class="lead">${inline(page.lead)}</p>${ctas(page)}</div>
      ${art}
    </section>
    ${intro.length ? html`<section class="tile part">${blocks(intro, { ticks: true })}</section>` : ""}
    ${sectionTiles(sections)}
    ${questionSection(page)}
    ${nextSection(page, library)}`;
}

// The two prices as bars, as long as each is high. The short one still has room for its words.
function priceBars({ meta, figures }: Page): Markup {
  const most = Math.max(figures.ours, figures.theirs);
  const bar = (name: string, price: string, figure: number, cls = "") => html`<div class="bar${cls}" style="--part:${Math.round((figure / most) * 100)}"><dt>${name}</dt><dd class="num">${price}</dd></div>`;
  return html`<div class="stage bars"><p class="t-sub">${meta.cost}</p><dl>${bar("locodeck", meta.ours, figures.ours, " is-ours")}${bar(meta.rival, meta.theirs, figures.theirs)}</dl></div>`;
}

const REASON_COLORS = ["mint", "sky", "amber", "pink", "lime", "peri"];
// Each reason has a heading of its own and stands on a tile.
function reasonTiles({ id, title, blocks: list }: Section): Markup {
  const reasons: Block[][] = [];
  for (const b of list) b.type === "heading" ? reasons.push([b]) : reasons.at(-1)!.push(b);
  return html`<section class="reasons" aria-labelledby="${id}"><h2 class="t-display" id="${id}">${inline(title)}</h2>${reasons.map((reason, i) => html`<div class="tile tile--lang l-${REASON_COLORS[i % REASON_COLORS.length]} part">${blocks(reason)}</div>`)}</section>`;
}

const closing = () =>
  html`<section class="tile close"><h2 class="t-hero">${t("read.wordsFree", { n: PLANS.free.words })}</h2><div class="row"><a class="btn btn--block btn--xl" href="/#/signup"><span>${t("site.start")}</span>${icon("arrow-right")}</a><a class="btn btn--text btn--lg" href="/docs/self-hosting">${t("read.selfHost")}</a></div></section>`;

function comparePage(page: Page, library: Library): Markup {
  const [reasons, ...others] = page.sections;
  const sources = others.find((s) => s.id === "sources");
  return html`<section class="hero split l-${KINDS.compare.palette}">
      <div class="split__say">${crumbs(page)}<h1 class="t-display">${headingOf(page)}</h1><p class="lead">${inline(page.lead)}</p>
        <div class="row"><a class="btn btn--lang btn--lg" href="/#/signup">${t("site.start")}</a><span class="t-sub">${t("read.checked", { day: dayOf(page.meta.checked) })}</span></div></div>
      ${priceBars(page)}
    </section>
    ${reasonTiles(reasons)}
    ${sectionTiles(others.filter((s) => s !== sources))}
    ${questionSection(page)}
    ${closing()}
    ${sources ? html`<section class="tile part sources"><h2 class="t-title" id="${sources.id}">${inline(sources.title)}</h2>${blocks(sources.blocks)}</section>` : ""}
    ${nextSection(page, library)}`;
}

const article = (page: Page) => html`<p class="lead">${inline(page.lead)}</p>${blocks(page.intro)}${page.sections.map((s) => html`<h2 class="t-head" id="${s.id}">${inline(s.title)}</h2>${blocks(s.blocks)}`)}`;

const copyPage = (page: Page) => {
  const file = `${addressIn(language(), page.path)}.md`;
  return html`<div class="row row--tight"><button type="button" class="btn btn--sm" data-copy-page="${file}">${icon("copy")}<span>${t("read.copy")}</span></button><a class="btn btn--text btn--sm mono" href="${file}">${file}</a></div>`;
};

function docsPage(page: Page, library: Library): Markup {
  const places = page.sections.length > 3 ? html`<ul>${page.sections.map((s) => html`<li><a href="#${s.id}">${plain(s.title)}</a></li>`)}</ul>` : "";
  const menu = html`<nav class="docs__nav" aria-label="${nameOf("docs")}"><ul>${library.of("docs").map((to) => html`<li>${to === page ? html`<a class="btn btn--text btn--sm" href="${to.path}" aria-current="page">${to.label}</a>${places}` : html`<a class="btn btn--text btn--sm" href="${to.path}">${to.label}</a>`}</li>`)}</ul></nav>`;
  // the text comes first for who reads it by ear or by keyboard, and stands beside the menu
  return html`<div class="docs">
      <div class="docs__page">
        <article class="tile prose">${crumbs(page)}<h1 class="t-display">${headingOf(page)}</h1>${copyPage(page)}${article(page)}</article>
        ${questionSection(page)}
        ${nextSection(page, library)}
      </div>
      ${menu}
    </div>`;
}

const guidePage = (page: Page, library: Library, { site }: Owner): Markup => html`<article class="tile prose prose--guide">${crumbs(page)}<h1 class="t-display">${headingOf(page)}</h1>
      <p class="t-sub muted">${site.operator}, <time datetime="${page.published}">${dayOf(page.published)}</time>, <span class="nowrap">${t("read.minutes", { n: page.minutes })}</span></p>${article(page)}</article>
    ${questionSection(page)}
    ${nextSection(page, library)}`;

const layoutOf = (page: Page) => (page.hub ? hubPage : page.kind === "docs" ? docsPage : page.kind === "blog" ? guidePage : page.kind === "compare" ? comparePage : showPage);

// ---------- the whole document ----------

const framed = (main: Markup, { site }: Owner, page = "") => html`<div class="site">${siteTop({ page })}<main class="site">${main}</main>${siteFoot(site, page || "/")}</div>`;

function dataOf(page: Page, library: Library, owner: Owner): object[] {
  const { origin } = owner;
  const url = addressOf(page.path, owner);
  const about = {
    "@id": url,
    url,
    name: page.title,
    description: page.description,
    inLanguage: language(),
    dateModified: page.updated,
    image: `${origin}${ogImage(page.path)}`,
    isPartOf: { "@id": `${origin}/#website` },
    publisher: { "@id": `${origin}/#organization` },
  };
  const written = { headline: page.title, mainEntityOfPage: url };
  const self = page.hub
    ? { "@type": "CollectionPage", ...about, mainEntity: { "@type": "ItemList", itemListElement: library.of(page.kind).map((to, i) => ({ "@type": "ListItem", position: i + 1, name: to.label, url: addressOf(to.path, owner) })) } }
    : page.kind === "docs"
      ? { "@type": "TechArticle", ...about, ...written, author: { "@id": `${origin}/#organization` } }
      : page.kind === "blog"
        ? { "@type": "BlogPosting", ...about, ...written, datePublished: page.published, author: { "@type": "Person", name: owner.site.operator } }
        : { "@type": "WebPage", ...about };
  const hub = library.hub(page.kind);
  const trail: [string, string][] = [[nameOf(page.kind), hub.path]];
  if (!page.hub) trail.push([page.label, page.path]);
  const faq = page.questions.map((q) => ({ question: plain(q.question), answer: q.answer.map(textOf).join(" ") }));
  return [organization(owner), website(owner), self, breadcrumbs(owner, trail), ...(faq.length ? [faqPage(owner, page.path, faq)] : [])];
}

export function pageDocument(page: Page, library: Library, owner: Owner): string {
  const head: Head = {
    path: page.path,
    title: page.title,
    description: page.description,
    type: page.hub || (page.kind !== "docs" && page.kind !== "blog") ? "website" : "article",
    published: page.published,
    updated: page.updated,
    markdown: `${page.path}.md`,
    data: dataOf(page, library, owner),
  };
  return readingDocument(head, owner, framed(layoutOf(page)(page, library, owner), owner, page.path));
}

export const notFoundDocument = (owner: Owner): string =>
  readingDocument(
    null,
    owner,
    framed(html`<section class="tile lost l-violet"><span class="shape s-cookie9" aria-hidden="true">${icon("search")}</span><h1 class="t-display">${t("read.nothing")}</h1><div class="row"><a class="btn btn--primary btn--lg" href="/docs">${nameOf("docs")}</a><a class="btn btn--lg" href="/">${t("read.home")}</a></div></section>`, owner),
    t("read.notFound"),
  );
