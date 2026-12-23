// The front page: a small app in six languages. Its strings open for editing where they stand, and
// the language's water rises with every one that gets a translation, as in the dashboard.
import { REPO_URL, siteFoot, siteTop } from "../site.js";
import { html, on } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langLook, langShape, wave } from "../ui/look.js";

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
  { tag: "en", en: "English", name: "English", gaps: [], text: Object.fromEntries(ALL.map((k) => [k, KEYS[k][1]])) },
  {
    tag: "vi",
    en: "Vietnamese",
    name: "Tiếng Việt",
    gaps: ["remind", "seats"],
    text: { greeting: "Chào buổi sáng", next: "Chuyến tới", eta: "{min} phút nữa", remind: "Nhắc tôi", stops: "Các trạm", seats: "Còn chỗ", map: "Bản đồ", tickets: "Vé" },
  },
  {
    tag: "ja",
    en: "Japanese",
    name: "日本語",
    gaps: ["remind", "stops", "seats", "tickets"],
    text: { greeting: "おはようございます", next: "次のバス", eta: "あと{min}分", remind: "通知する", stops: "停留所一覧", seats: "空席あり", map: "地図", tickets: "きっぷ" },
  },
  {
    tag: "es",
    en: "Spanish",
    name: "Español",
    gaps: [],
    text: { greeting: "Buenos días", next: "Próximo bus", eta: "en {min} min", remind: "Avísame", stops: "Paradas", seats: "Asientos libres", map: "Mapa", tickets: "Billetes" },
  },
  {
    tag: "de",
    en: "German",
    name: "Deutsch",
    gaps: ["remind"],
    text: { greeting: "Guten Morgen", next: "Nächster Bus", eta: "in {min} Min.", remind: "Erinnere mich", stops: "Alle Haltestellen", seats: "Plätze frei", map: "Karte", tickets: "Tickets" },
  },
  {
    tag: "fr",
    en: "French",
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
  html`<div class="line in${cls}" style="--n:${n}"><span>${source}</span><span${target ? html` lang="ja"` : html` class="muted"`}>${target || "Missing"}${glyph}</span></div>`;

const WAYS = {
  Dashboard: html`${row(0, "Good morning", "おはようございます", icon("check-double"))}
    ${row(1, "Next bus", "次のバス", icon("check"))}
    ${row(2, "Remind me", "通知する", html`<span class="btn btn--lang btn--sm" aria-hidden="true">Save</span>`, " is-open")}
    ${row(3, "All stops", "停留所一覧", icon("sparkle"))}
    ${row(4, "Seats free", "", icon("plus"))}`,
  Terminal: html`<pre class="codebox">${at(0, html`<b>$ locodeck push</b>`)}${at(1, html`<i>en: 8 entries, 8 new keys, 8 inserted</i>`)}${at(3, html`<b>$ locodeck translate --lang ja</b>`)}${at(4, html`<i>ja: 8 translated, 0 still missing</i>`)}${at(6, html`<b>$ locodeck pull</b>`)}${at(7, html`<i>wrote locales/ja.json</i>`)}</pre>`,
  "AI agent": html`<p class="bubble bubble--me in" style="--n:0">Add Japanese and fill it in.</p>
    <div class="chips in" style="--n:3">${["add_language", "machine_translate", "run_qa"].map((t) => html`<span class="chip">${icon("check")}${t}</span>`)}</div>
    <p class="bubble bubble--it in" style="--n:6">Done. Japanese has 8 of 8 strings.</p>`,
};

const HELLO = [
  ["ja", "こんにちは", "width:320px;height:320px;font-size:2.75rem;right:-14px;top:-58px"],
  ["es", "¡Hola!", "width:236px;height:236px;font-size:2.5rem;right:264px;top:40px"],
  ["vi", "Xin chào", "width:284px;height:284px;font-size:2.75rem;right:24px;bottom:-52px"],
  ["de", "Hallo", "width:214px;height:214px;font-size:2.375rem;right:304px;bottom:14px"],
  ["fr", "Bonjour", "width:196px;height:196px;font-size:2.125rem;right:506px;bottom:116px"],
];

const group = (label, attr, items, chosen, size = "") =>
  html`<div class="group" role="group" aria-label="${label}">${items.map((name) => html`<button type="button" class="btn${size}" data-${attr}="${name}" aria-pressed="${name === chosen ? "true" : "false"}">${name}</button>`)}</div>`;

export function render(ctx) {
  ctx.setTitle();
  const { root, signal } = ctx;
  const texts = Object.fromEntries(LANGS.map((l) => [l.tag, Object.fromEntries(ALL.filter((k) => !l.gaps.includes(k)).map((k) => [k, l.text[k]]))]));
  const share = (tag) => Math.round((Object.keys(texts[tag]).length / ALL.length) * 100);
  let lang = LANGS[1];
  let editing = "";
  let filling = 0;

  const str = (key, cls = "") => html`<button type="button" class="str${cls}" data-str="${key}"></button>`;
  root.innerHTML = String(html`<div class="site">
    <section class="hero" data-hero>
      ${wave(0, "xl")}
      ${siteTop({ page: "#/", tone: "lang", cls: "" })}
      <div class="hero__grid">
        <div class="hero__say">
          <h1 class="t-hero">Your app in<br><button type="button" class="hero__lang" data-next></button></h1>
          <div class="deck" role="group" aria-label="Language">${LANGS.map((l) => html`<button type="button" class="lang l-${langLook(l.tag).palette}" data-lang="${l.tag}">${langShape(l.tag, { level: 0, own: false })} <span class="num" data-share></span></button>`)}</div>
          <a class="btn btn--lang btn--xl" href="#/signup"><span>Start free</span>${icon("arrow-right")}</a>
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
              <div class="sheet__top"><div><p class="sheet__key" data-key></p><p class="t-title" lang="en" data-source></p></div><button type="button" class="btn btn--text btn--icon" data-close aria-label="Close">${icon("x")}</button></div>
              <label class="field"><span class="field__label" data-into></span><input autocomplete="off" spellcheck="false" /></label>
              <button type="submit" class="btn btn--lang btn--lg btn--wide">Save</button>
            </form>
          </div>
          <button type="button" class="btn btn--ink btn--lg fill" data-fill></button>
        </div>
      </div>
    </section>

    <section class="tile ways">
      <div class="ways__say"><h2 class="t-display">Click, type or ask.</h2>${group("Way to work", "way", Object.keys(WAYS), "Dashboard", " btn--lg")}</div>
      <div class="stage l-pink" data-stage aria-live="polite">${WAYS.Dashboard}</div>
    </section>

    <div class="pair">
      <section class="tile formats">
        <h2 class="t-display">JSON in. <span class="nowrap"><span data-format-name></span> out.</span></h2>
        <pre class="codebox" tabindex="0" data-format-body></pre>
        <div class="formats__pick">${group("File format", "format", FORMATS.slice(0, 5).map(([name]) => name), "XLIFF")}${group("File format of an app", "format", FORMATS.slice(5).map(([name]) => name))}</div>
      </section>
      <section class="tile catch" data-catch></section>
    </div>

    <section class="tile close">
      <div class="hello" aria-hidden="true">${HELLO.map(([tag, word, style]) => html`<span class="shape s-${langLook(tag).shape} l-${langLook(tag).palette}" lang="${tag}" style="${style}"><span>${word}</span></span>`)}</div>
      <h2 class="t-hero">20,000 words free.</h2>
      <div class="row"><a class="btn btn--block btn--xl" href="#/signup"><span>Start free</span>${icon("arrow-right")}</a><a class="btn btn--text btn--lg" href="${REPO_URL}">${icon("github")}<span>Host it yourself</span></a></div>
    </section>
    ${siteFoot()}
    </div>`);

  const $ = (s) => root.querySelector(s);
  const hero = $("[data-hero]");
  const sheet = $(".sheet");
  const input = sheet.querySelector("input");
  const fill = $("[data-fill]");

  // Only what changed is touched, so colors, shapes and water move from one state to the next.
  function paint(fresh = "") {
    const mine = texts[lang.tag];
    hero.className = `hero l-${langLook(lang.tag).palette}`;
    hero.querySelector(".wave").style.setProperty("--level", share(lang.tag));
    const next = $("[data-next]");
    next.textContent = lang.name;
    next.lang = lang.tag;
    next.setAttribute("aria-label", `${lang.name}, next language`);
    for (const b of root.querySelectorAll("[data-lang]")) {
      const l = LANGS.find((x) => x.tag === b.dataset.lang);
      const percent = share(l.tag);
      b.setAttribute("aria-pressed", String(l === lang));
      b.setAttribute("aria-label", `${l.tag.toUpperCase()} ${percent}%, ${l.en}`);
      b.querySelector(".wave").style.setProperty("--level", percent);
      b.querySelector("[data-share]").textContent = `${percent}%`;
    }
    for (const b of root.querySelectorAll("[data-str]")) {
      const key = b.dataset.str;
      const text = (mine[key] ?? KEYS[key][1]).replace("{min}", "4");
      const missing = mine[key] === undefined;
      b.textContent = text;
      b.lang = missing ? "en" : lang.tag;
      b.setAttribute("aria-label", missing ? `${text}. Missing in ${lang.en}, add it` : `${text}. Edit`);
      b.classList.toggle("is-missing", missing);
      b.classList.toggle("is-new", key === fresh);
    }
    const left = ALL.length - Object.keys(mine).length;
    fill.classList.toggle("is-done", !left);
    fill.innerHTML = String(html`${icon(left ? "sparkle" : "check")}<span>${left ? `Fill ${left} missing` : `All ${ALL.length} done`}</span>`);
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
  on(root, "click", "[data-way]", (e, b) => {
    press("way", b);
    const stage = $("[data-stage]");
    stage.classList.toggle("stage--ink", b.dataset.way === "Terminal");
    stage.innerHTML = String(WAYS[b.dataset.way]);
  }, { signal });

  const showFormat = (name) => {
    $("[data-format-name]").textContent = name;
    $("[data-format-body]").textContent = FORMATS.find(([n]) => n === name)[1];
  };
  on(root, "click", "[data-format]", (e, b) => {
    press("format", b);
    showFormat(b.dataset.format);
  }, { signal });

  const min = html`<span class="hole">{min}</span>`;
  const showCatch = (fixed) => {
    const tile = $("[data-catch]");
    tile.classList.toggle("is-ok", fixed);
    tile.innerHTML = String(html`<h2 class="t-display">${fixed ? "Found it." : "Lost a {min}?"}</h2>
      <div class="catch__demo"><p>in ${min} min</p><p><span lang="ja">あと${fixed ? min : ""}分</span>${fixed ? html`<span class="chip chip--good">${icon("check")}Good</span>` : html`<span class="chip chip--warn">${icon("alert-triangle")}{min} missing</span>`}</p></div>
      <button type="button" class="btn btn--ink btn--lg" data-fix="${fixed ? "" : "yes"}">${fixed ? "Break it again" : "Put it back"}</button>`);
  };
  on(root, "click", "[data-fix]", (e, b) => {
    showCatch(b.dataset.fix === "yes");
    $("[data-fix]").focus({ preventScroll: true });
  }, { signal });

  paint();
  showFormat("XLIFF");
  showCatch(false);
}
