// Terms and Privacy: one clause, one tile. Who runs the instance, their contact and the law that
// applies come from the instance's settings (SITE_*); what is not set shows as a marked gap. The Worker
// sends both pages whole (legalPage); in the browser only "Who sees what?" moves.
import { dateLocale, formatter, language, rich, t } from "../i18n.js";
import { BASE } from "../languages.js";
import { getAuthConfig } from "../session.js";
import { githubButton, siteFoot, siteTop } from "../site.js";
import { html, on, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { enter, retell } from "../ui/motion.js";
import { wave } from "../ui/look.js";

/** The day each was last changed, as the sitemap writes it. The last change is for instances that write to new people. */
export const legalUpdated = (path, { guide_emails: guides = true } = {}) => (path === "/terms" ? "2026-12-22" : guides ? "2027-01-01" : "2026-12-26");
const dayOf = (path, ways) => formatter(Intl.DateTimeFormat, dateLocale(), { dateStyle: "long", timeZone: "UTC" }).format(new Date(legalUpdated(path, ways)));

const fact = (value, gap) => (value ? html`${value}` : html`<mark class="todo">${gap}</mark>`);
const contactOf = (site) => (/^[^@\s]+@[^@\s]+$/.test(site.contact || "") ? html`<a class="link" href="mailto:${site.contact}">${site.contact}</a>` : fact(site.contact, t("legal.gap.contact")));
const runBy = (site) => html`${fact(site.operator, t("legal.gap.name"))}<br>${contactOf(site)}<br>${rich("legal.law", { country: fact(site.country, t("legal.gap.country")) })}`;
// what a translation says of itself, with the page it was made from
const binding = (path) => rich("legal.binding", { a: (words) => html`<a class="link" href="${path}" hreflang="${BASE}">${words}</a>` });
const isTranslation = () => language() !== BASE;
const mark = (shape, glyph) => html`<span class="shape s-${shape}" aria-hidden="true">${icon(glyph)}</span>`;

// "Google or GitHub" and "Anthropic, OpenAI or Google": in the English of the dates, which has no comma before "or"
const anyOf = (names) => formatter(Intl.ListFormat, dateLocale(), { type: "disjunction" }).format(names);

// span is the tile's width of 12; a palette makes it a promise, none a plain rule
function clause({ span = 4, palette = "", shape = "", title, big = Boolean(palette) && span > 4, body, cls = "" }) {
  return html`<section class="tile${palette ? ` tile--lang l-${palette}` : ""}${span === 4 ? "" : ` is-${span}`}${cls}">${shape}<h2 class="${big ? "t-display" : "t-head"}">${title}</h2>${body}</section>`;
}

export function terms(site) {
  return html`<section class="legal__head"><h1 class="t-hero">${t("terms.title")}</h1><p class="t-sub muted">${isTranslation() ? html`${binding("/terms")}<br>` : ""}${dayOf("/terms")}</p></section>
    <div class="legal">
      ${clause({ span: 7, palette: "coral", shape: mark("cookie9", "strings"), title: t("terms.words.title"), body: html`<p>${t("terms.words.text")}</p>` })}
      ${clause({ span: 5, palette: "mint", shape: mark("gem", "refresh-cw"), title: t("terms.cancel.title"), body: html`<p>${t("terms.cancel.text")}</p>` })}
      ${clause({ title: t("terms.payment.title"), body: html`<p>${t("terms.payment.text")}</p>` })}
      ${clause({ title: t("terms.ai.title"), body: html`<p>${t("terms.ai.text")}</p>` })}
      ${clause({ title: t("terms.account.title"), body: html`<p>${t("terms.account.text")}</p>` })}
      ${clause({ title: t("terms.fair.title"), body: html`<p>${t("terms.fair.text")}</p>` })}
      ${clause({ title: t("terms.warranty.title"), body: html`<p>${t("terms.warranty.text")}</p>` })}
      ${clause({ title: t("legal.runner.title"), body: html`<p>${runBy(site)}</p>` })}
      <section class="tile tile--ink is-row"><div><h2 class="t-display">${t("terms.own.title")}</h2><p>${t("terms.own.text")}</p></div>${githubButton("GitHub", "btn--block btn--lg")}</section>
    </div>`;
}

const viewers = ({ guide_emails: guides }) => [
  ["loco", "locodeck", "peri", t(guides ? "privacy.note.locoGuides" : "privacy.note.loco")],
  ["team", t("privacy.team"), "lime", t("privacy.note.team")],
  ["cf", "Cloudflare", "amber", t("privacy.note.cloudflare")],
  ["polar", "Polar", "violet", t("privacy.note.polar")],
  ["rest", t("privacy.rest"), "mint", t("privacy.note.rest")],
];
// Whose models may have the last word on AI translations, where the instance asks any. They all get the same.
const MAKERS = [
  ["anthropic", "Anthropic", "sky"],
  ["openai", "OpenAI", "coral"],
  ["google", "Google", "pink"],
];
const makersOf = ({ ai_makers = [] }) => MAKERS.filter(([id]) => ai_makers.includes(id));
const viewersOf = (ways) => {
  const all = viewers(ways);
  const at = all.findIndex(([id]) => id === "cf") + 1;
  const makers = makersOf(ways).map(([id, name, palette]) => [id, name, palette, t("privacy.note.maker"), "ai"]);
  return [...all.slice(0, at), ...makers, ...all.slice(at)];
};
const dataOf = ({ providers }) => [
  [t("word.name"), "users", "loco team cf"],
  [t("word.email"), "mail", "loco team cf polar"],
  ...(providers.length ? [[t("privacy.data.provider", { providers: anyOf(providers.map((p) => p.name)) }), "user", "loco cf"]] : []),
  [t("privacy.data.strings"), "strings", "loco team cf ai"],
  [t("privacy.data.history"), "history", "loco team cf ai"],
  [t("privacy.data.comments"), "pencil", "loco team cf"],
  [t("privacy.data.notifications"), "mail", "loco cf"],
  [t("privacy.data.screenshots"), "image", "loco team cf"],
  [t("privacy.data.plan"), "sparkle", "loco cf polar"],
  [t("privacy.data.ip"), "globe", "loco cf polar"],
  [t("privacy.data.views"), "file-text", "loco cf"],
  [t("privacy.data.card"), "credit-card", "polar"],
  [t("word.password"), "lock", ""],
  [t("privacy.data.keys"), "key", ""],
];

// What one viewer sees of it: a yes or no for each piece of data, and how much of all that is.
function sightOf(viewer, data, ways) {
  const [id, , palette, note, as = id] = viewersOf(ways).find(([v]) => v === viewer);
  const sees = data.map(([, , who]) => who.split(" ").includes(as));
  return { id, palette, note, sees, level: Math.round((sees.filter(Boolean).length / data.length) * 100) };
}
const eye = (seen) => icon(seen ? "eye" : "eye-off");
const says = (seen) => (seen ? t("privacy.seen") : t("privacy.unseen"));

// `ways` are what an instance may have that needs a word here: codes by email, Google and GitHub to sign in
// with, emails to people who are new, and whose models AI translation asks
export function privacy(site, ways = { email_code: false, providers: [] }) {
  const makers = anyOf(makersOf(ways).map(([, name]) => name));
  const doors = ways.providers.length > 0;
  const guides = ways.guide_emails === true;
  // the last row has three of them, or two when an even number is left
  const last = doors === guides ? 6 : 4;
  const data = dataOf(ways);
  const kept = (palette, shape, unit, what) => html`<div class="l-${palette}"><dt>${shape}${unit}</dt><dd>${what}</dd></div>`;
  const first = sightOf("loco", data, ways);
  return html`<section class="hero who l-${first.palette}" data-who>
      ${wave(first.level, "xl")}
      <h1 class="t-hero">${t("privacy.title")}</h1>${isTranslation() ? html`<p class="t-sub">${binding("/privacy")}</p>` : ""}
      <div class="group group--lang group--wrap" role="group" aria-label="${t("privacy.who")}">${viewersOf(ways).map(([id, name]) => html`<button type="button" class="btn btn--lg" data-viewer="${id}" aria-pressed="${String(id === first.id)}">${name}</button>`)}</div>
      <ul class="data" aria-label="${t("privacy.data")}">${data.map(([name, glyph], i) => html`<li class="datum${first.sees[i] ? " is-seen" : ""}">${icon(glyph)}${name}<span data-eye>${eye(first.sees[i])}</span><span class="sr-only" data-says>${says(first.sees[i])}</span></li>`)}</ul>
      <p class="t-title" aria-live="polite" data-note>${first.note}</p>
    </section>
    <div class="legal${guides ? " legal--odd" : ""}">
      ${clause({
        span: 7,
        title: t("privacy.gone.title"),
        big: true,
        cls: " keep",
        body: html`<dl>${ways.email_code ? kept("amber", html`<span class="shape s-gem"><span>1</span></span>`, t("privacy.gone.days", { n: 1 }), t("privacy.gone.codes")) : ""}${kept("mint", html`<span class="shape s-cookie7"><span>7</span></span>`, t("privacy.gone.days", { n: 7 }), t("privacy.gone.logs"))}${kept("sky", html`<span class="shape s-cookie12"><span>30</span></span>`, t("privacy.gone.days", { n: 30 }), t("privacy.gone.month"))}${kept("violet", html`<span class="shape s-gem"><span>90</span></span>`, t("privacy.gone.days", { n: 90 }), t("privacy.gone.comments"))}${kept("coral", html`<span class="shape s-sunny">${icon("trash")}</span>`, t("privacy.gone.yours"), t("privacy.gone.projects"))}</dl>`,
      })}
      ${clause({ span: 5, palette: "lime", shape: mark("clover", "download"), title: t("privacy.take.title"), body: html`<p>${rich("privacy.take.text", { contact: contactOf(site) })}</p>` })}
      ${doors ? clause({ span: 7, palette: "sky", shape: mark("cookie9", "user"), title: t("privacy.doors.title", { providers: anyOf(ways.providers.map((p) => p.name)) }), big: false, body: html`<p>${t("privacy.doors.text")}</p>` }) : ""}
      ${clause({ span: 5, big: false, palette: "peri", shape: mark("square", "lock"), title: t("privacy.secrets.title"), body: html`<p>${t("privacy.secrets.text")}</p>` })}
      ${clause({ span: doors ? 5 : 7, big: false, palette: "amber", shape: mark("cookie6", "globe"), title: t("privacy.cookies.title"), body: html`<p>${t("privacy.cookies.text")}</p>` })}
      ${clause({ span: doors ? 7 : 6, big: false, palette: "mint", shape: mark("sunny", "sparkle"), title: t("privacy.ai.title"), body: html`<p>${t("privacy.ai.text")} ${makers ? t("privacy.ai.makers", { makers }) : t("privacy.ai.cloudflare")}</p>` })}
      ${clause({ span: doors ? last : 6, big: false, palette: "coral", shape: mark("gem", "search"), title: t("privacy.views.title"), body: html`<p>${t("privacy.views.text")}</p>` })}
      ${clause({ span: last, big: false, palette: "violet", shape: mark("clover", "mail"), title: t("privacy.comments.title"), body: html`<p>${t("privacy.comments.text")} ${ways.email_code ? t("privacy.comments.toldByEmail") : t("privacy.comments.told")}</p>` })}
      ${guides ? clause({ span: last, big: false, palette: "pink", shape: mark("flower", "send"), title: t("privacy.guides.title"), body: html`<p>${t("privacy.guides.text")}</p>` }) : ""}
      ${clause({ span: last, title: t("legal.runner.title"), body: html`<p>${runBy(site)}<br>${dayOf("/privacy", { guide_emails: guides })}</p>` })}
    </div>`;
}

export const legalPage = (path, site, ways) => html`<div class="site">${siteTop()}${path === "/terms" ? terms(site) : privacy(site, ways)}${siteFoot(site, path)}</div>`;

export async function render(ctx) {
  const path = ctx.route.pattern;
  ctx.setTitle(path === "/terms" ? t("site.terms") : t("site.privacy"));
  const config = await getAuthConfig();
  const { root, signal } = ctx;
  if (signal.aborted || !config.site) return;
  if (!ctx.served) root.innerHTML = String(legalPage(path, config.site, config));
  if (path === "/terms") return;

  const data = dataOf(config);
  on(root, "click", "[data-viewer]", (e, pressed) => {
    const { palette, note, sees, level } = sightOf(pressed.dataset.viewer, data, config);
    const hero = root.querySelector("[data-who]");
    hero.className = `hero who l-${palette}`;
    hero.querySelector(".wave").style.setProperty("--level", level);
    retell(root.querySelector("[data-note]"), note);
    for (const b of root.querySelectorAll("[data-viewer]")) b.setAttribute("aria-pressed", String(b === pressed));
    root.querySelectorAll(".datum").forEach((li, i) => {
      if (li.classList.contains("is-seen") === sees[i]) return;
      li.classList.toggle("is-seen", sees[i]);
      enter(setHtml(li.querySelector("[data-eye]"), eye(sees[i])).firstElementChild, "pop");
      li.querySelector("[data-says]").textContent = says(sees[i]);
    });
  }, { signal });
}
