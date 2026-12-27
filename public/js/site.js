// What the public pages share: their header and footer, the cards that lead to other pages and the
// questions with their answers. The Worker draws these pages too (worker/pages/), so nothing here needs
// a browser: whether someone is signed in only decides what the styles show (data-signed-in).
import { language, t } from "./i18n.js";
import { BASE, LANGUAGES, addressIn } from "./languages.js";
import { html, raw } from "./ui/dom.js";
import { icon, logoMark } from "./ui/icons.js";

export const REPO_URL = "https://github.com/dan-tech-academy/locodeck";

// The logo with the name beside it; a link home unless the page must not be left by accident.
export function brand({ href = "#/" } = {}) {
  return href ? html`<a class="logo" href="${href}">${logoMark()}<span>locodeck</span></a>` : html`<span class="logo">${logoMark()}<span>locodeck</span></span>`;
}

// `page` is the address it stands on, whose own link is left out, and `site` whether the instance has
// the public pages. On a phone only the one button that people come back for stays; the rest is in the
// footer.
export function siteTop({ page = "", tone = "primary", cls = "top--page", site = true } = {}) {
  const wide = (href, label) => (href === page ? "" : html`<a class="btn btn--text is-wide" href="${href}">${label}</a>`);
  return html`<header class="top${cls ? ` ${cls}` : ""}">
    ${brand({ href: site ? "/" : "/#/" })}
    <nav class="top__nav" aria-label="${t("site.label")}">
      ${site ? wide("/docs", t("site.docs")) : ""}
      ${wide("/pricing", t("site.pricing"))}
      ${wide(REPO_URL, "GitHub")}
      <a class="btn btn--${tone} when-in" href="/#/projects">${t("word.projects")}</a>
      <a class="btn btn--text when-out" href="/#/login">${t("do.logIn")}</a><a class="btn btn--${tone} is-wide when-out" href="/#/signup">${t("site.start")}</a>
    </nav>
  </header>`;
}

/** The first part of the address of every public page but the front page. */
export const FOOT = ["docs", "formats", "features", "compare", "blog", "pricing", "terms", "privacy"];

/** Whether there is a public page at this address, or its Markdown. */
export const isPublic = (path) => path === "/" || FOOT.includes(/^\/(\w+)/.exec(path)?.[1]);

/**
 * Where a link of locodeck leads to in a language: to the public page in that language, and to the app with
 * the language said, which app.js takes for somebody who has not chosen one.
 */
export function hrefIn(tag, href) {
  if (tag === BASE) return href;
  if (href.startsWith("/#/")) return `/?language=${tag}${href.slice(1)}`;
  return isPublic(href) ? addressIn(tag, href) : href;
}

// The other languages of the page at `page`, as links in a dropdown that needs no script. With one it is a
// list like every other (language-list.js).
const languages = (page) => html`<details class="tongues"><summary class="btn btn--text btn--sm" aria-label="${t("language.pickNow", { language: LANGUAGES[language()] })}">${icon("globe")}<span>${LANGUAGES[language()]}</span>${icon("chevron-down")}</summary>
    <ul>${Object.entries(LANGUAGES).map(([tag, name]) => html`<li><a class="btn btn--text btn--sm" href="${addressIn(tag, page)}" hreflang="${tag}" lang="${tag}"${tag === language() ? raw(' aria-current="true"') : ""}>${name}</a></li>`)}</ul></details>`;

// `page` is the address the foot stands on, without its language, and `site` who runs the instance, with the
// address of its status page if it has one.
export function siteFoot(site, page = "/") {
  const links = [...FOOT.map((page) => [`/${page}`, t(`site.${page}`)]), ...(site?.status_url ? [[site.status_url, t("site.status")]] : []), [REPO_URL, "GitHub"]];
  return html`<footer class="foot"><span>locodeck</span>${links.map(([href, label]) => html`<a class="btn btn--text btn--sm" href="${href}">${label}</a>`)}${languages(page)}</footer>`;
}

export const githubButton = (label = "GitHub", cls = "btn--ink btn--lg") => html`<a class="btn ${cls}" href="${REPO_URL}">${icon("github")}<span>${label}</span></a>`;

// What stands in a page's shape: an icon, or a few letters.
export const signOf = ({ icon: glyph, mark }) => (glyph ? icon(glyph) : html`<span>${mark}</span>`);

// A card that leads to a page. `look` is { palette, shape, icon or mark }.
export const card = ({ href, label, text = "", look }) =>
  html`<a class="card l-${look.palette}" href="${href}"><span class="shape s-${look.shape}" aria-hidden="true">${signOf(look)}</span><span><b class="t-title">${label}</b>${text ? html`<span>${text}</span>` : ""}</span></a>`;

// Questions as people ask them, the first one open. `items` are { question, answer }, the answer a
// text or markup that brings its own paragraphs.
export function faqSection(title, items, { big = false } = {}) {
  return html`<section class="tile faqs" id="questions"><h2 class="${big ? "t-display" : "t-head"}">${title}</h2>
    <div class="faq">${items.map(({ question, answer }, i) => html`<details${i ? "" : raw(" open")}><summary><h3>${question}</h3>${icon("plus")}</summary><div class="faq__a">${typeof answer === "string" ? html`<p>${answer}</p>` : answer}</div></details>`)}</div>
  </section>`;
}
