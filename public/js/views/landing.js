// The front page: a small app in six languages. Its strings open for editing where they stand, and
// the language's water rises with every one that gets a translation, as in the dashboard. The Worker
// sends the page as it looks at first (landingPage), and the browser makes it move.
import { formatter, language, rich, t } from "../i18n.js";
import { formatMoney, priceList, teamPrice } from "../plans.js";
import { getAuthConfig } from "../session.js";
import { REPO_URL, card, faqSection, siteFoot, siteTop } from "../site.js";
import { below, revealBelow } from "../site-motion.js";
import { html, on, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langLook, langShape, wave } from "../ui/look.js";
import { enter, partWith, retell, settle } from "../ui/motion.js";

// The sample app: its strings are the same whatever language the page is in.
const KEYS = {
  greeting: ["home.greeting", "Good morning"],
  next: ["home.next", "Next bus"],
  eta: ["home.eta", "in {min} min"],
  remind: ["home.remind", "Remind me"],
  stops: ["home.stops", "All stops"],
  seats: ["home.seats", "Seats free"],
  map: ["nav.map", "Map"],
  tickets: ["nav.tickets", "Tickets"],
};
const ALL = Object.keys(KEYS);

// `gaps` are the strings a language starts without.
const LANGS = [
  { tag: "en", name: "English", gaps: [], text: Object.fromEntries(ALL.map((k) => [k, KEYS[k][1]])) },
  {
    tag: "vi",
    name: "Tiếng Việt",
    gaps: ["remind", "seats"],
    text: { greeting: "Chào buổi sáng", next: "Chuyến tới", eta: "{min} phút nữa", remind: "Nhắc tôi", stops: "Các trạm", seats: "Còn chỗ", map: "Bản đồ", tickets: "Vé" },
  },
  {
    tag: "ja",
    name: "日本語",
    gaps: ["remind", "stops", "seats", "tickets"],
    text: { greeting: "おはようございます", next: "次のバス", eta: "あと{min}分", remind: "通知する", stops: "停留所一覧", seats: "空席あり", map: "地図", tickets: "きっぷ" },
  },
  {
    tag: "es",
    name: "Español",
    gaps: [],
    text: { greeting: "Buenos días", next: "Próximo bus", eta: "en {min} min", remind: "Avísame", stops: "Paradas", seats: "Asientos libres", map: "Mapa", tickets: "Billetes" },
  },
  {
    tag: "de",
    name: "Deutsch",
    gaps: ["remind"],
    text: { greeting: "Guten Morgen", next: "Nächster Bus", eta: "in {min} Min.", remind: "Erinnere mich", stops: "Alle Haltestellen", seats: "Plätze frei", map: "Karte", tickets: "Tickets" },
  },
  {
    tag: "fr",
    name: "Français",
    gaps: ["eta", "remind", "stops", "seats", "tickets"],
    text: { greeting: "Bonjour", next: "Prochain bus", eta: "dans {min} min", remind: "Me prévenir", stops: "Tous les arrêts", seats: "Places libres", map: "Plan", tickets: "Billets" },
  },
];

const FORMATS = [
  // files any app can use
  ["JSON", '{\n  "home": {\n    "eta": "{min} phút nữa",\n    "next": "Chuyến tới"\n  },\n  "nav": {\n    "map": "Bản đồ"\n  }\n}'],
  ["Flat JSON", '{\n  "home.eta": "{min} phút nữa",\n  "home.next": "Chuyến tới",\n  "nav.map": "Bản đồ"\n}'],
  ["CSV", "key,text\nhome.eta,{min} phút nữa\nhome.next,Chuyến tới\nnav.map,Bản đồ"],
  ["PO", 'msgid "home.eta"\nmsgstr "{min} phút nữa"\n\nmsgid "home.next"\nmsgstr "Chuyến tới"\n\nmsgid "nav.map"\nmsgstr "Bản đồ"'],
  [
    "XLIFF",
    '<trans-unit id="home.eta">\n  <source>in {min} min</source>\n  <target>{min} phút nữa</target>\n</trans-unit>\n<trans-unit id="home.next">\n  <source>Next bus</source>\n  <target>Chuyến tới</target>\n</trans-unit>',
  ],
  // the files of phone apps
  ["Android", '<resources>\n    <string name="eta">{min} phút nữa</string>\n    <string name="map">Bản đồ</string>\n    <string name="next">Chuyến tới</string>\n</resources>'],
  ["iOS", '"eta" = "{min} phút nữa";\n"map" = "Bản đồ";\n"next" = "Chuyến tới";'],
  ["Flutter", '{\n  "@@locale": "vi",\n  "eta": "{min} phút nữa",\n  "map": "Bản đồ",\n  "next": "Chuyến tới"\n}'],
];

// n is the moment a line appears, so a run reads in the order it happens
const at = (n, content) => html`<span class="in" style="--n:${n}">${content}</span>`;
const row = (n, source, target, glyph, cls = "") =>
  html`<div class="line in${cls}" style="--n:${n}"><span lang="en">${source}</span><span${target ? html` lang="ja"` : html` class="muted"`}>${target || t("home.ways.missing")}${glyph}</span></div>`;

export const WAYS = {
  get Dashboard() {
    return html`${row(0, "Good morning", "おはようございます", icon("check-double"))}
    ${row(1, "Next bus", "次のバス", icon("check"))}
    ${row(2, "Remind me", "通知する", html`<span class="btn btn--lang btn--sm" aria-hidden="true">${t("do.save")}</span>`, " is-open")}
    ${row(3, "All stops", "停留所一覧", icon("sparkle"))}
    ${row(4, "Seats free", "", icon("plus"))}`;
  },
  get Terminal() {
    return html`<pre class="codebox">${at(0, html`<b>$ locodeck push</b>`)}${at(1, html`<i>en: 8 entries, 8 new keys, 8 inserted</i>`)}${at(3, html`<b>$ locodeck translate --lang ja</b>`)}${at(4, html`<i>ja: 8 translated, 0 still missing</i>`)}${at(6, html`<b>$ locodeck pull</b>`)}${at(7, html`<i>wrote locales/ja.json</i>`)}</pre>`;
  },
  get "AI agent"() {
    return html`<p class="bubble bubble--me in" style="--n:0">${t("home.ways.ask")}</p>
    <div class="chips in" style="--n:3">${["add_language", "machine_translate", "run_qa"].map((tool) => html`<span class="chip">${icon("check")}${tool}</span>`)}</div>
    <p class="bubble bubble--it in" style="--n:6">${t("home.ways.answer")}</p>`;
  },
};

const HELLO = [
  ["ja", "こんにちは", "width:320px;height:320px;font-size:2.75rem;right:-14px;top:-58px"],
  ["es", "¡Hola!", "width:236px;height:236px;font-size:2.5rem;right:264px;top:40px"],
  ["vi", "Xin chào", "width:284px;height:284px;font-size:2.75rem;right:24px;bottom:-52px"],
  ["de", "Hallo", "width:214px;height:214px;font-size:2.375rem;right:304px;bottom:14px"],
  ["fr", "Bonjour", "width:196px;height:196px;font-size:2.125rem;right:506px;bottom:116px"],
];

// Pages people come for with one kind of file or one way to work in mind.
const doors = () => [
  ["/formats/android-strings-xml", "Android", "strings.xml", "lime", "cookie9", "code"],
  ["/formats/xcstrings", "iOS", ".xcstrings, .strings", "sky", "pentagon", "code"],
  ["/formats/flutter-arb", "Flutter", ".arb", "peri", "gem", "code"],
  ["/features/mcp-server", t("home.doors.agents"), t("home.doors.agents.text"), "violet", "clover", "bot"],
  ["/features/cli", t("home.doors.terminal"), t("home.doors.terminal.text"), "mint", "cookie6", "terminal"],
  ["/features/github-actions", "GitHub Actions", t("home.doors.actions.text"), "amber", "sunny", "github"],
  ["/features/in-context-editing", t("home.doors.inApp"), t("home.doors.inApp.text"), "pink", "flower", "cursor"],
  ["/features/review", t("home.doors.review"), t("home.doors.review.text"), "coral", "cookie4", "check-double"],
];

// What no plan leaves out.
const everywhere = () => [
  t("home.every.ai"), t("home.every.checks"), t("home.every.memory"), t("word.glossary"), t("home.every.inApp"), t("home.every.screenshots"),
  t("home.every.delivery"), t("home.every.mcp"), t("home.every.api"), t("home.every.webhooks"), t("home.every.undo"),
];

// What the questions tell of the plans: the words they hold (worker/plans.ts) and the list prices.
const WORDS = { free: 20_000, plus: 100_000 };
const [PLUS, PRO] = priceList({ plans: [{ id: "plus" }, { id: "pro" }] }).plans;
const money = ({ amount, currency }) => formatMoney(amount, currency);

export const homeFaq = () => [
  { question: t("home.faq.open.q"), answer: t("home.faq.open.a") },
  { question: t("home.faq.agents.q"), answer: t("home.faq.agents.a") },
  { question: t("home.faq.ai.q"), answer: t("home.faq.ai.a") },
  { question: t("home.faq.cost.q"), answer: t("home.faq.cost.a", { freeWords: WORDS.free, plus: money(PLUS.price), plusWords: WORDS.plus, pro: money(PRO.price) }) },
  { question: t("home.faq.files.q"), answer: t("home.faq.files.a") },
  { question: t("home.faq.tolgee.q"), answer: t("home.faq.tolgee.a", { words: WORDS.plus, ours: money(teamPrice(PLUS, { people: 5 }).price), theirs: formatMoney(11900, "usd") }) },
];

// `items` are [id, label], or [id] where that is the label too.
const group = (label, attr, items, chosen, size = "") =>
  html`<div class="group" role="group" aria-label="${label}">${items.map(([id, name = id]) => html`<button type="button" class="btn${size}" data-${attr}="${id}" aria-pressed="${id === chosen ? "true" : "false"}">${name}</button>`)}</div>`;

// What every language has at first.
const firstTexts = () => Object.fromEntries(LANGS.map((l) => [l.tag, Object.fromEntries(ALL.filter((k) => !l.gaps.includes(k)).map((k) => [k, l.text[k]]))]));
const shareOf = (texts) => Math.round((Object.keys(texts).length / ALL.length) * 100);
const FIRST_LANG = LANGS[1];
const FIRST_FORMAT = "XLIFF";

const nameOf = (tag) => formatter(Intl.DisplayNames, language(), { type: "language" }).of(tag);

// How a string of the sample app shows: its text, and in English while it has none in this language.
function shown(lang, texts, key) {
  const text = (texts[key] ?? KEYS[key][1]).replace("{min}", "4");
  const missing = texts[key] === undefined;
  return { text, missing, lang: missing ? "en" : lang.tag, label: missing ? t("home.string.missing", { text, language: nameOf(lang.tag) }) : t("home.string.edit", { text }) };
}
const langLabel = (l, percent) => `${l.tag.toUpperCase()} ${percent}%, ${nameOf(l.tag)}`;
const nextLabel = (l) => t("home.nextLanguage", { language: l.name });
const fillLabel = (left) => html`${icon(left ? "sparkle" : "check")}<span>${left ? t("home.fill", { n: left }) : t("home.filled", { n: ALL.length })}</span>`;
const formatBody = (name) => FORMATS.find(([n]) => n === name)[1];

const min = html`<span class="hole">{min}</span>`;
export const catchDemo = (fixed) => html`<div class="catch__demo"><p lang="en">in ${min} min</p><p><span lang="ja">あと${fixed ? min : ""}分</span>${fixed ? html`<span class="chip chip--good">${icon("check")}${t("home.catch.good")}</span>` : html`<span class="chip chip--warn">${icon("alert-triangle")}${t("home.catch.missing", { name: "{min}" })}</span>`}</p></div>`;
const catchTile = (fixed) => html`<h2 class="t-display">${fixed ? t("home.catch.found") : t("home.catch.lost", { name: "{min}" })}</h2>${catchDemo(fixed)}<button type="button" class="btn btn--ink btn--lg" data-fix="${fixed ? "" : "yes"}">${fixed ? t("home.catch.again") : t("home.catch.fix")}</button>`;

// The page as it looks before anyone touches it. `site` is who runs the instance.
export function landingPage(site) {
  const texts = firstTexts();
  const lang = FIRST_LANG;
  const mine = texts[lang.tag];
  const str = (key, cls = "") => {
    const s = shown(lang, mine, key);
    return html`<button type="button" class="str${cls}${s.missing ? " is-missing" : ""}" data-str="${key}" lang="${s.lang}" aria-label="${s.label}">${s.text}</button>`;
  };
  return html`<div class="site">
    <section class="hero l-${langLook(lang.tag).palette}" data-hero>
      ${wave(shareOf(mine), "xl")}
      ${siteTop({ page: "/", tone: "lang", cls: "" })}
      <div class="hero__grid">
        <div class="hero__say">
          <h1 class="t-hero">${rich("home.title", { language: html`<br><button type="button" class="hero__lang" data-next lang="${lang.tag}" aria-label="${nextLabel(lang)}">${lang.name}</button>` })}</h1>
          <div class="deck" role="group" aria-label="${t("word.language")}">${LANGS.map((l) => {
            const percent = shareOf(texts[l.tag]);
            return html`<button type="button" class="lang l-${langLook(l.tag).palette}" data-lang="${l.tag}" aria-pressed="${String(l === lang)}" aria-label="${langLabel(l, percent)}">${langShape(l.tag, { level: percent, own: false })} <span class="num" data-share>${percent}%</span></button>`;
          })}</div>
          <a class="btn btn--lang btn--xl" href="/#/signup"><span>${t("site.start")}</span>${icon("arrow-right")}</a>
        </div>
        <div class="hero__app">
          <div class="phone">
            <div class="phone__top">${str("greeting")}<span class="shape s-cookie9" style="--size:48px" aria-hidden="true"></span></div>
            <div class="phone__bus">
              <div class="phone__line">${str("next")}<span class="shape shape--strong s-pentagon" style="--size:64px;font-size:1.5rem" aria-hidden="true"><span>52</span></span></div>
              ${str("eta", " phone__eta")}
            </div>
            <div class="phone__acts">${str("remind")}${str("stops")}</div>
            <div class="phone__seat">${str("seats")}<span aria-hidden="true">${icon("seat")}${icon("seat")}${icon("seat")}</span></div>
            <div class="phone__nav"><div><span class="phone__pip">${icon("globe")}</span>${str("map")}</div><div><span class="phone__pip">${icon("file-text")}</span>${str("tickets")}</div></div>
            <form class="sheet" novalidate>
              <div class="sheet__top"><div><p class="sheet__key" data-key></p><p class="t-title" lang="en" data-source></p></div><button type="button" class="btn btn--text btn--icon" data-close aria-label="${t("do.close")}">${icon("x")}</button></div>
              <label class="field"><span class="field__label" data-into></span><input autocomplete="off" spellcheck="false" /></label>
              <button type="submit" class="btn btn--lang btn--lg btn--wide">${t("do.save")}</button>
            </form>
          </div>
          <button type="button" class="btn btn--ink btn--lg fill" data-fill>${fillLabel(ALL.length - Object.keys(mine).length)}</button>
        </div>
      </div>
    </section>

    <section class="tile ways">
      <div class="ways__say"><h2 class="t-display">${t("home.ways.title")}</h2>${group(t("home.ways.label"), "way", [["Dashboard", t("home.ways.dashboard")], ["Terminal", t("home.ways.terminal")], ["AI agent", t("home.ways.agent")]], "Dashboard", " btn--lg")}</div>
      <div class="stage l-pink" data-stage aria-live="polite">${WAYS.Dashboard}</div>
    </section>

    <div class="pair">
      <section class="tile formats">
        <h2 class="t-display">${rich("home.formats.title", { format: html`<span data-format-name>${FIRST_FORMAT}</span>`, out: (words) => html`<span class="nowrap">${words}</span>` })}</h2>
        <pre class="codebox" tabindex="0" data-format-body>${formatBody(FIRST_FORMAT)}</pre>
        <div class="formats__pick">${group(t("home.formats.file"), "format", FORMATS.slice(0, 5).map(([name]) => [name]), FIRST_FORMAT)}${group(t("home.formats.app"), "format", FORMATS.slice(5).map(([name]) => [name]))}</div>
      </section>
      <section class="tile catch" data-catch>${catchTile(false)}</section>
    </div>

    <section class="tile onward"><h2 class="t-display">${t("home.doors.title")}</h2>
      <div class="cards">${doors().map(([href, label, text, palette, shape, glyph]) => card({ href, label, text, look: { palette, shape, icon: glyph } }))}</div>
    </section>

    <section class="tile every"><h2 class="t-display">${t("home.every.title")}</h2>
      <div class="chips">${everywhere().map((name) => html`<span class="chip">${icon("check")}${name}</span>`)}</div>
      <a class="btn btn--primary btn--lg" href="/compare"><span>${t("home.every.compare")}</span>${icon("arrow-right")}</a>
    </section>

    ${faqSection(t("home.faq.title"), homeFaq(), { big: true })}

    <section class="tile close">
      <div class="hello" aria-hidden="true">${HELLO.map(([tag, word, style]) => html`<span class="shape s-${langLook(tag).shape} l-${langLook(tag).palette}" lang="${tag}" style="${style}"><span>${word}</span></span>`)}</div>
      <h2 class="t-hero">${t("home.close.title", { n: WORDS.free })}</h2>
      <div class="row"><a class="btn btn--block btn--xl" href="/#/signup"><span>${t("site.start")}</span>${icon("arrow-right")}</a><a class="btn btn--text btn--lg" href="${REPO_URL}">${icon("github")}<span>${t("home.close.host")}</span></a></div>
    </section>
    ${siteFoot(site)}
    </div>`;
}

export async function render(ctx) {
  ctx.setTitle();
  const { root, signal } = ctx;
  if (!ctx.served) {
    const { site } = await getAuthConfig();
    if (signal.aborted) return;
    root.innerHTML = String(landingPage(site));
  }
  const texts = firstTexts();
  const share = (tag) => shareOf(texts[tag]);
  let lang = FIRST_LANG;
  let editing = "";
  let filling = 0;

  const $ = (s) => root.querySelector(s);
  const hero = $("[data-hero]");
  const sheet = $(".sheet");
  const input = sheet.querySelector("input");
  const fill = $("[data-fill]");
  sheet.inert = true;
  revealBelow(root, signal);

  // Only what changed is touched, so colors, shapes and water move from one state to the next.
  function paint(fresh = "") {
    const mine = texts[lang.tag];
    hero.className = `hero l-${langLook(lang.tag).palette}`;
    hero.querySelector(".wave").style.setProperty("--level", share(lang.tag));
    const next = $("[data-next]");
    retell(next, lang.name);
    next.lang = lang.tag;
    next.setAttribute("aria-label", nextLabel(lang));
    for (const b of root.querySelectorAll("[data-lang]")) {
      const l = LANGS.find((x) => x.tag === b.dataset.lang);
      const percent = share(l.tag);
      b.setAttribute("aria-pressed", String(l === lang));
      b.setAttribute("aria-label", langLabel(l, percent));
      b.querySelector(".wave").style.setProperty("--level", percent);
      b.querySelector("[data-share]").textContent = `${percent}%`;
    }
    for (const b of root.querySelectorAll("[data-str]")) {
      const key = b.dataset.str;
      const s = shown(lang, mine, key);
      // the one that was just written pops by itself (.is-new)
      if (key === fresh) b.textContent = s.text;
      else retell(b, s.text);
      b.lang = s.lang;
      b.setAttribute("aria-label", s.label);
      b.classList.toggle("is-missing", s.missing);
      b.classList.toggle("is-new", key === fresh);
    }
    const left = ALL.length - Object.keys(mine).length;
    fill.classList.toggle("is-done", !left);
    fill.innerHTML = String(fillLabel(left));
  }

  function pick(l) {
    clearInterval(filling);
    filling = 0;
    lang = l;
    close();
    paint();
  }
  function close() {
    if (!editing) return;
    const from = root.querySelector(`[data-str="${editing}"]`);
    const held = sheet.contains(document.activeElement);
    editing = "";
    sheet.classList.remove("is-open");
    sheet.inert = true;
    if (held) from.focus({ preventScroll: true });
  }
  function put(key, text) {
    texts[lang.tag][key] = text;
    paint(key);
  }

  on(root, "click", "[data-lang]", (e, b) => pick(LANGS.find((l) => l.tag === b.dataset.lang)), { signal });
  on(root, "click", "[data-next]", () => pick(LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length]), { signal });
  on(root, "click", "[data-close]", close, { signal });
  on(root, "click", "[data-str]", (e, b) => {
    editing = b.dataset.str;
    $("[data-key]").textContent = KEYS[editing][0];
    $("[data-source]").textContent = KEYS[editing][1];
    $("[data-into]").textContent = lang.name;
    input.value = texts[lang.tag][editing] ?? "";
    input.lang = lang.tag;
    sheet.inert = false;
    sheet.classList.add("is-open");
    input.focus({ preventScroll: true });
  }, { signal });
  sheet.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (text && editing) put(editing, text);
    close();
  }, { signal });
  sheet.addEventListener("keydown", (e) => e.key === "Escape" && close(), { signal });

  // one gap after the other, as the AI fills them
  on(root, "click", "[data-fill]", () => {
    const todo = ALL.filter((k) => texts[lang.tag][k] === undefined);
    if (filling || !todo.length) return;
    const step = () => {
      put(todo[0], lang.text[todo.shift()]);
      if (todo.length) return;
      clearInterval(filling);
      filling = 0;
    };
    step();
    if (todo.length) filling = setInterval(step, 260);
  }, { signal });
  signal.addEventListener("abort", () => clearInterval(filling), { once: true });

  const press = (attr, chosen) => {
    for (const b of root.querySelectorAll(`[data-${attr}]`)) b.setAttribute("aria-pressed", String(b === chosen));
  };
  const isPressed = (b) => b.getAttribute("aria-pressed") === "true";
  on(root, "click", "[data-way]", (e, b) => {
    if (isPressed(b)) return;
    press("way", b);
    const stage = $("[data-stage]");
    partWith(stage, "fade");
    settle(() => below(stage), () => setHtml(stage, WAYS[b.dataset.way]));
    stage.classList.toggle("stage--ink", b.dataset.way === "Terminal");
  }, { signal });

  on(root, "click", "[data-format]", (e, b) => {
    if (isPressed(b)) return;
    press("format", b);
    retell($("[data-format-name]"), b.dataset.format);
    const body = $("[data-format-body]");
    settle(() => below(body), () => retell(body, formatBody(b.dataset.format)));
  }, { signal });

  on(root, "click", "[data-fix]", (e, b) => {
    const fixed = b.dataset.fix === "yes";
    const tile = $("[data-catch]");
    partWith(tile, "fade");
    tile.classList.toggle("is-ok", fixed);
    enter(setHtml(tile, catchTile(fixed)).querySelector(".chip"), "pop");
    $("[data-fix]").focus({ preventScroll: true });
  }, { signal });
}
