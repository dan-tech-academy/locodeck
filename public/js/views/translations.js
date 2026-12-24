// Strings: every text of a project beside its translations. A cell is empty, pale once it has a text,
// and in full color once someone approved it. It opens where it stands to be written.
import { api, enc, projectPath } from "../api.js";
import { setQuery } from "../router.js";
import { baseLanguage, getMe, invalidateProject, setShownLanguages, shownLanguages } from "../session.js";
import { debounce, el, fmtNumber, html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, chip, copyText, coverageParts, emptyState, errorBox, errorState, fieldError, pageBar, setBusy, showFormError } from "../ui/widgets.js";
import { isPlanLimit } from "../plans.js";
import { addString, composing, fillAllMarkup, fillAllState, findSlips, keyFor, langName, languageFiller, languageName, markWords, mtErrorMessage, openProject, sameAsTag, slipText, swapControl, withHoles, wordsIn } from "./shared.js";
import { bring, wireBring } from "./bring.js";
import { stringEditor } from "./string-editor.js";
import { firstPicture, picturesDialog } from "./string-pictures.js";

const PAGE = 100;
// the API lists up to ten languages side by side
const MOST_SHOWN = 10;
// languages to switch on and off beside the title; a project with more keeps the others in a menu
const DECK = 8;
// how wide a cell opens when its column is narrower, and the most of the row it takes for that
const OPEN_WIDTH = 460;
const OPEN_SHARE = 0.62;

const FILTERS = [
  { id: "all", name: "All", icon: "strings", query: "" },
  { id: "missing", name: "Missing", icon: "plus", query: "&missing=1", none: "Nothing missing" },
  { id: "review", name: "Review", icon: "eye", query: "&state=translated", none: "Nothing to review" },
  { id: "done", name: "Done", icon: "check-double", query: "&state=reviewed", none: "Nothing approved yet" },
];
// whether a cell is one the filter asks for
const unreviewed = (state) => state === "translated" || state === "machine";
const FITS = { all: () => true, missing: (state) => state === "missing", review: unreviewed, done: (state) => state === "reviewed" };
const STATE_FILTER = { untranslated: "missing", translated: "review", reviewed: "done" };
const filterOf = (query) => (query.get("missing") === "1" ? "missing" : STATE_FILTER[query.get("state")] || "all");

// where the keyboard goes in a string that has no better place for it: its text
const FIRST = '[data-nav]:not([data-nav="namespace"])';

const MARKS = { missing: "plus", translated: "check", machine: "sparkle", reviewed: "check-double" };
const SAY = { missing: "missing", translated: "translated", machine: "translated by AI", reviewed: "approved" };

// A text with what was searched for marked in it.
function marked(text, q) {
  const hay = text.toLowerCase();
  const needle = q.toLowerCase();
  // a letter that gets longer in lower case would move everything after it
  if (!needle || hay.length !== text.length) return text;
  const out = [];
  let from = 0;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, from)) {
    out.push(text.slice(from, i), html`<mark>${text.slice(i, i + needle.length)}</mark>`);
    from = i + needle.length;
  }
  out.push(text.slice(from));
  return out;
}

export async function render(ctx) {
  const { slug } = ctx.params;
  // the one namespace that is shown; empty for all of them
  let ns = ctx.query.get("namespace") || "";
  const statsPath = () => `/stats${ns ? `?namespace=${enc(ns)}` : ""}`;
  ctx.setTitle("Strings");
  setHtml(
    ctx.root,
    html`${pageBar({ title: "Strings" })}<div class="texts"><div class="strings" style="--tracks: minmax(0, 4fr) minmax(0, 5fr)" aria-hidden="true">${Array.from({ length: 7 }, () => html`<div class="srow"><div class="src bone"></div><div class="slot"><div class="cell bone"></div></div></div>`)}</div></div>`,
  );
  const loaded = await openProject(ctx, statsPath());
  if (!loaded) return;
  const [project] = loaded;
  let stats = loaded[1];
  const base = baseLanguage(project);
  ctx.setTitle("Strings", project.name);
  let me = null;
  getMe().then(
    (user) => (me = user),
    () => {},
  );

  // ---------- languages ----------

  const targets = () => stats.languages.filter((l) => !l.is_base);
  const find = (tag) => stats.languages.find((l) => l.tag === tag);
  const inOrder = (tags) => targets().map((l) => l.tag).filter((t) => tags.includes(t)).slice(0, MOST_SHOWN);
  // how many languages stand beside the source; more of them go below it
  const room = () => Math.floor((ctx.root.clientWidth - 260) / 250);

  // The address names the languages to show; without that they are the ones shown here before, or the
  // first ones. The base language alone shows the source without translations.
  const named = (ctx.query.get("langs") || "").split(",");
  let inAddress = Boolean(ctx.query.get("langs"));
  let shown = inOrder(named);
  if (!shown.length && !named.includes(base.tag)) {
    shown = inOrder(shownLanguages(slug) || []);
    if (!shown.length) shown = targets().map((l) => l.tag).slice(0, Math.max(1, Math.min(3, room())));
  }

  let q = (ctx.query.get("q") || "").trim();
  let filter = filterOf(ctx.query);

  // ---------- strings ----------

  let rows = [];
  let cursor = "";
  const byId = new Map();
  const lines = new Map();
  // the cell that is open: { row, tag, was, editor }
  let open = null;
  // when this page last stored a text, so an answer that was already under way does not undo it
  const stored = new WeakMap();
  const markStored = (row, what) => stored.set(row, { ...stored.get(row), [what]: Date.now() });
  // what the checks found: language → "namespace\nkey" → issues
  const slips = new Map();
  const slipsFor = (row, tag) => slips.get(tag)?.get(`${row.namespace}\n${row.key}`) || [];
  // the project's words, all of them: an open text is searched for them
  let glossary = [];
  const wordsFor = (row, tag) => (tag === base.tag ? [] : wordsIn(row.base_text, glossary, tag));
  // strings whose other languages the machine is filling at the moment
  const waits = new Set();
  // string id → the address of its first picture
  const pictures = new Map();

  const textOf = (row, tag) => (tag === base.tag ? row.base_text : row.translations[tag]?.text) || "";
  const stateOf = (row, tag) => {
    if (tag === base.tag) return row.base_text ? "translated" : "missing";
    const tr = row.translations[tag];
    if (tr === undefined) return "loading";
    if (!tr?.text) return "missing";
    return tr.state === "reviewed" ? "reviewed" : tr.mt ? "machine" : "translated";
  };
  const keyPath = (row) => projectPath(slug, `/keys/${enc(row.key)}?namespace=${enc(row.namespace)}`);
  // whether the figures on the page are about this string too
  const counted = (row) => !ns || row.namespace === ns;
  const noStrings = () => !stats.total_keys && !ns;

  // ---------- the page ----------

  setHtml(
    ctx.root,
    html`${pageBar({ title: "Strings", actions: html`<div class="deck deck--s" data-deck role="group" aria-label="Languages shown"></div><span data-all></span>` })}
    <div class="texts">
    <div class="tools">
      <label class="search">${icon("search")}<input type="search" name="q" value="${q}" placeholder="Search" aria-label="Search strings" maxlength="500" autocomplete="off" autocapitalize="off" spellcheck="false" /><span class="spinner" data-loading hidden></span><span class="search__hits num" data-hits aria-hidden="true" hidden></span><kbd class="search__key" aria-hidden="true">/</kbd></label>
      <span class="tools__ns" data-ns></span>
      <div class="group" role="group" aria-label="Show">${FILTERS.map((f) => html`<button type="button" class="btn" data-action="filter" data-filter="${f.id}" aria-pressed="${String(f.id === filter)}">${icon(f.icon)}<span>${f.name}</span><span class="count num"></span></button>`)}</div>
      <a class="btn btn--block" href="#/p/${enc(slug)}/glossary" data-tip="Glossary">${icon("book-open")}<span>Glossary</span></a>
      <button type="button" class="btn btn--block" data-action="new" aria-expanded="false">${icon("plus")}<span>New string</span></button>
    </div>
    <div data-new></div>
    <div class="strings" role="grid" aria-label="Strings"></div>
    <div data-none></div>
    <div data-more hidden><button type="button" class="btn btn--lg btn--wide" data-action="more-rows">More</button></div>
    </div>`,
  );
  const $ = (sel) => ctx.root.querySelector(sel);
  const grid = $(".strings");
  const search = $(".search input");

  // ---------- the bar ----------

  const deckTags = () => (targets().length > DECK ? shown : targets().map((l) => l.tag));
  const paintDeck = () => {
    const slot = $("[data-deck]");
    const tags = deckTags();
    if (slot.dataset.tags !== tags.join()) {
      slot.dataset.tags = tags.join();
      const focused = document.activeElement?.closest?.("[data-deck] .lang")?.dataset.tag;
      for (const old of slot.querySelectorAll("[data-tag]")) old.remove();
      slot.insertAdjacentHTML(
        "afterbegin",
        String(html`${tags.map((tag) => html`<button type="button" class="lang ${langClass(tag)}" data-action="lang" data-tag="${tag}" data-tip="${langName(find(tag))}">${langShape(tag, { level: 0, own: false })}</button>`)}`),
      );
      if (!slot.querySelector(".lang--more")) {
        slot.insertAdjacentHTML(
          "beforeend",
          String(html`${targets().length > DECK ? html`<button type="button" class="lang lang--more" data-action="langs" aria-haspopup="menu" aria-expanded="false" aria-label="Languages shown" data-tip="Languages shown"><span class="shape s-cookie12" aria-hidden="true">${icon("chevrons-up-down")}</span></button>` : ""}<a class="lang lang--more" href="#/p/${enc(slug)}?add=1" aria-label="Add language" data-tip="Add language"><span class="shape s-cookie12" aria-hidden="true">${icon("plus")}</span></a>`),
        );
      }
      if (focused) slot.querySelector(`[data-tag="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
    for (const btn of slot.querySelectorAll("[data-tag]")) {
      const l = find(btn.dataset.tag);
      const { level } = coverageParts(l);
      btn.setAttribute("aria-pressed", String(shown.includes(l.tag)));
      btn.setAttribute("aria-label", `${tagLabel(l.tag, langName(l))}, ${level}%`);
      btn.querySelector(".wave").style.setProperty("--level", level);
    }
  };
  const paintNamespace = () => {
    const slot = $("[data-ns]");
    if (slot.dataset.ns === ns) return;
    slot.dataset.ns = ns;
    setHtml(slot, ns ? html`<button type="button" class="btn" data-action="namespace-off" aria-pressed="true" aria-label="Only ${ns}, show all"><span class="truncate">${ns}</span>${icon("x")}</button>` : "");
  };
  // The figures of what is on the page: the water in the languages, the filters and the loud button.
  const paintCounts = () => {
    paintDeck();
    paintNamespace();
    const langs = (shown.length ? shown : [base.tag]).map(find).map(coverageParts);
    const sum = (of) => langs.reduce((n, c) => n + of(c), 0);
    const counts = { all: stats.total_keys, missing: sum((c) => c.missing), review: sum((c) => c.translated - c.reviewed), done: sum((c) => c.reviewed) };
    for (const btn of ctx.root.querySelectorAll("[data-filter]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.filter === filter));
      btn.querySelector(".count").textContent = fmtNumber(counts[btn.dataset.filter]);
    }
    const slot = $("[data-all]");
    if (!stats.total_keys || (targets().length && !shown.length)) {
      setHtml(slot, "");
      delete slot.dataset.next;
    } else if (!targets().length) {
      if (slot.dataset.next !== "add") setHtml(slot, html`<a class="btn btn--primary btn--lg" href="#/p/${enc(slug)}?add=1">${icon("plus")}<span>Add a language</span></a>`);
      slot.dataset.next = "add";
    } else {
      swapControl(slot, fillAllState(shown.map(find), filler.mode), fillAllMarkup);
    }
  };

  // ---------- rows ----------

  const found = (text) => marked(text, q);
  const long = (text) => (text.length > 90 ? " is-long" : "");

  // A project that uses namespaces says at every string which one it is in, and shows that one alone
  // when it is pressed. Without them, or in the one that is shown, there is nothing to say.
  let several = false;
  const nsLabel = (row) => (several && row.namespace !== ns ? row.namespace : "");
  const sourceMarkup = (row, picture, tag, words) => html`<div class="src__say">
      <span class="src__key">${nsLabel(row) ? html`<button type="button" class="src__ns" data-nav="namespace" data-action="namespace" tabindex="-1" aria-label="Show only ${row.namespace}">${row.namespace}</button>` : ""}<span>${found(row.key)}</span></span>
      <button type="button" class="src__text${long(textOf(row, base.tag))}" data-nav="text" data-action="open" tabindex="-1">${row.base_text ? html`<span class="${tag ? langClass(tag) : ""}" lang="${base.tag}" dir="auto">${withHoles(row.base_text, markWords(words, found))}</span>` : html`<span class="muted">No text yet</span>`}</button>
      ${row.description ? html`<span class="src__note">${row.description}</span>` : ""}
    </div>
    <button type="button" class="btn btn--text btn--icon" data-nav="more" data-action="more" tabindex="-1" aria-haspopup="menu" aria-expanded="false" aria-label="More for ${row.key}">${icon("more-horizontal")}</button>
    ${picture ? html`<button type="button" class="thumb" data-nav="picture" data-action="pictures" tabindex="-1" aria-label="Pictures of ${row.key}"><img src="${picture}" alt="" /></button>` : ""}`;

  const cellMarkup = (row, tag, { state, slip, waiting, arrived }) => {
    if (state === "loading") return html`<div class="cell bone"></div>`;
    const text = textOf(row, tag);
    const look = state === "missing" ? " is-missing" : state === "reviewed" ? " is-done" : "";
    return html`<button type="button" class="cell ${langClass(tag)}${look}${long(text)}${arrived ? " is-new" : ""}" data-nav="${tag}" data-action="open" tabindex="-1">
      <span class="sr-only">${languageName(tag)}, ${SAY[state]}${text ? ": " : ""}</span>
      ${text ? html`<span class="cell__text" lang="${tag}" dir="auto">${withHoles(text, found)}</span>` : waiting ? html`<span class="wiggle" aria-hidden="true"></span>` : html`<span aria-hidden="true">Missing</span>`}
      <span class="cell__end">${slip ? chip(slip, "warn") : ""}<span aria-hidden="true">${tag.toUpperCase()}</span>${icon(waiting && !text ? "sparkle" : MARKS[state])}</span>
    </button>`;
  };

  // Every part of a row is drawn again only when what it shows is new, so nothing blinks and the
  // keyboard stays where it is while strings come in.
  const drawn = new WeakMap();
  const draw = (box, shows, markup) => {
    const now = JSON.stringify(shows);
    if (drawn.get(box) === now) return;
    const focused = box.contains(document.activeElement) ? document.activeElement.dataset.nav : "";
    setHtml(box, markup());
    drawn.set(box, now);
    if (focused) (box.querySelector(`[data-nav="${CSS.escape(focused)}"]`) || box.querySelector(FIRST))?.focus({ preventScroll: true });
  };
  const paintRow = (row) => {
    let line = lines.get(row.key_id);
    if (!line) {
      line = el(html`<div class="srow" role="row" data-id="${row.key_id}"><div class="src" role="rowheader" data-tag="${base.tag}"></div></div>`);
      lines.set(row.key_id, line);
    }
    const source = line.firstElementChild;
    const editing = open?.row === row ? open.tag : "";
    const picture = editing ? pictures.get(row.key_id) || "" : "";
    const words = editing ? wordsFor(row, editing) : [];
    if (editing !== base.tag) draw(source, [nsLabel(row), row.key, row.base_text, row.description, picture, q, editing, words], () => sourceMarkup(row, picture, editing, words));
    const old = new Map([...line.querySelectorAll(":scope > .slot")].map((slot) => [slot.dataset.tag, slot]));
    let last = source;
    for (const tag of shown) {
      const slot = old.get(tag) || el(html`<div class="slot" role="gridcell" data-tag="${tag}"></div>`);
      old.delete(tag);
      if (last.nextElementSibling !== slot) last.after(slot);
      last = slot;
      if (editing === tag) continue;
      const state = stateOf(row, tag);
      const [issue] = slipsFor(row, tag);
      const shows = { state, slip: issue && textOf(row, tag) ? slipText(issue) : "", waiting: waits.has(row.key_id) };
      const arrived = state === "machine" && slot.dataset.state === "missing";
      slot.dataset.state = state;
      draw(slot, [shows, textOf(row, tag), q], () => cellMarkup(row, tag, { ...shows, arrived }));
    }
    for (const slot of old.values()) slot.remove();
    return line;
  };
  const paintRows = () => {
    several ||= rows.some((r) => r.namespace !== "default");
    // what goes is taken out first: then what stays need not move, and keeps the keyboard
    const keep = new Set(rows.map((r) => r.key_id));
    for (const line of [...grid.children]) {
      if (keep.has(line.dataset.id)) continue;
      line.remove();
      lines.delete(line.dataset.id);
    }
    let last = null;
    for (const row of rows) {
      const line = paintRow(row);
      if (!last && grid.firstElementChild !== line) grid.prepend(line);
      else if (last && last.nextElementSibling !== line) last.after(line);
      last = line;
    }
    grid.hidden = !rows.length;
    layout();
    holdTab();
  };

  // The languages stand beside the source as long as each has the width a sentence needs. In the row
  // with an open cell that cell takes the width it needs from the others.
  const tracks = (at = -1) => {
    const sizes = [4, ...shown.map(() => 5)];
    const all = sizes.reduce((a, b) => a + b, 0);
    const width = grid.clientWidth;
    const wide = Math.min(OPEN_WIDTH, width * OPEN_SHARE);
    return sizes.map((n, i) => (i === at && (width * n) / all < wide ? `${Math.round(wide)}px` : `minmax(0, ${n}fr)`)).join(" ");
  };
  const layout = () => {
    grid.classList.toggle("strings--many", shown.length > room());
    grid.style.setProperty("--tracks", tracks());
    if (open) lines.get(open.row.key_id)?.style.setProperty("--tracks", tracks([base.tag, ...shown].indexOf(open.tag)));
  };

  // Nothing to show: no strings at all, none that match, or none left to do.
  const paintNone = () => {
    const slot = $("[data-none]");
    const empty = !rows.length && noStrings();
    $(".tools").hidden = empty;
    if (rows.length) setHtml(slot, "");
    else if (empty) {
      setHtml(slot, bring());
      wireBring(slot, slug, { languages: stats.languages, signal: ctx.signal, onKeys: () => ctx.rerender() });
      if (!$("[data-new] form")) openNew({ focus: false });
    } else {
      const done = !q && FILTERS.find((f) => f.id === filter)?.none;
      setHtml(
        slot,
        emptyState({
          icon: done ? (filter === "done" ? "eye" : "check") : "search",
          shape: "cookie12",
          palette: done ? "mint" : "violet",
          title: done || "No match",
          actions: html`<button type="button" class="btn btn--lang btn--lg" data-action="all">Show all</button>`,
        }),
      );
    }
  };
  const paintMore = () => {
    const slot = $("[data-more]");
    slot.hidden = !cursor;
    // asking anew makes the observer answer again when the end is still in view
    ending.unobserve(slot);
    if (cursor) ending.observe(slot);
  };
  // How many strings the search found, next to what was typed. A screen reader is told by announce().
  const paintHits = () => {
    const slot = $("[data-hits]");
    slot.hidden = !q;
    slot.textContent = `${fmtNumber(rows.length)}${cursor ? "+" : ""}`;
  };
  const paint = () => {
    paintRows();
    paintNone();
    paintMore();
    paintHits();
    paintCounts();
  };

  // ---------- loading ----------

  const listPath = (limit, from) =>
    projectPath(
      slug,
      `/translations/matrix?languages=${enc((shown.length ? shown : [base.tag]).join(","))}&limit=${limit}${FILTERS.find((f) => f.id === filter).query}${ns ? `&namespace=${enc(ns)}` : ""}${q ? `&search=${enc(q)}` : ""}${from ? `&cursor=${enc(from)}` : ""}`,
    );
  let listing = null;
  ctx.signal.addEventListener("abort", () => listing?.abort(), { once: true });

  // "new" starts over, "more" adds the next page, and "again" asks for what is on the page as it is
  // now. Whatever was still being asked for is given up.
  const load = async (how = "new") => {
    listing?.abort();
    const request = new AbortController();
    listing = request;
    const askedAt = Date.now();
    const want = how === "again" ? Math.max(rows.length, PAGE) : PAGE;
    const got = [];
    let next = how === "more" ? cursor : "";
    $("[data-loading]").hidden = false;
    grid.setAttribute("aria-busy", "true");
    try {
      do {
        const page = await api(listPath(Math.min(200, Math.max(PAGE, want - got.length)), next), { signal: request.signal });
        got.push(...page.data);
        next = page.next_cursor || "";
      } while (next && got.length < want);
    } catch (err) {
      if (request.signal.aborted) return;
      loadingOver();
      const gaps = rows.some((r) => shown.some((t) => stateOf(r, t) === "loading"));
      if (how === "more" || (how === "again" && !gaps)) {
        if (how === "more") toastError(err, "Didn’t load");
        return;
      }
      rows = [];
      cursor = "";
      paintRows();
      paintMore();
      $("[data-hits]").hidden = true;
      setHtml($("[data-none]"), errorState(err));
      return;
    }
    if (request.signal.aborted) return;
    loadingOver();
    cursor = next;
    take(got, how, askedAt);
  };
  const loadingOver = () => {
    listing = null;
    $("[data-loading]").hidden = true;
    grid.removeAttribute("aria-busy");
  };
  const merge = (r, askedAt) => {
    const row = byId.get(r.key_id);
    if (!row) {
      byId.set(r.key_id, r);
      return r;
    }
    const at = stored.get(row) || {};
    const older = (what) => at[what] >= askedAt;
    for (const [tag, tr] of Object.entries(r.translations)) if (!older(tag)) row.translations[tag] = tr;
    if (!older(base.tag)) row.base_text = r.base_text;
    if (!older("key")) Object.assign(row, { key: r.key, namespace: r.namespace, description: r.description });
    return row;
  };
  const take = (got, how, askedAt) => {
    const now = got.map((r) => merge(r, askedAt));
    if (how === "more") {
      const have = new Set(rows);
      rows = [...rows, ...now.filter((r) => !have.has(r))];
    } else {
      // the string that is open stays where it is, whatever the filter says of it now
      if (open && !now.includes(open.row)) now.splice(Math.min(Math.max(rows.indexOf(open.row), 0), now.length), 0, open.row);
      rows = now;
    }
    paint();
    if (how === "new") announce(rows.length === 1 ? "1 string" : `${fmtNumber(rows.length)}${cursor ? " and more" : ""} strings`);
  };
  // One string as the server has it now.
  const loadRow = async (row, tags = shown) => {
    const askedAt = Date.now();
    const { data } = await api(projectPath(slug, `/translations/matrix?languages=${enc((tags.length ? tags : [base.tag]).join(","))}&namespace=${enc(row.namespace)}&q=${enc(row.key)}&limit=200`), { signal: ctx.signal });
    const now = data.find((r) => r.key_id === row.key_id);
    if (now) merge(now, askedAt);
    return now || null;
  };
  // The string of that name. More strings than the first page holds can show the same text, so one that
  // is not there is looked for by itself and stands first.
  const stringNamed = async (key, namespace) => {
    const it = (r) => r.key === key && r.namespace === namespace;
    if (rows.some(it)) return rows.find(it);
    for (let from = ""; from !== null; ) {
      const askedAt = Date.now();
      const page = await api(projectPath(slug, `/translations/matrix?languages=${enc((shown.length ? shown : [base.tag]).join(","))}&namespace=${enc(namespace)}&q=${enc(key)}&limit=200${from ? `&cursor=${enc(from)}` : ""}`), { signal: ctx.signal });
      const now = page.data.find(it);
      if (now) {
        const row = merge(now, askedAt);
        rows.unshift(row);
        paint();
        return row;
      }
      from = page.next_cursor;
    }
    return null;
  };
  const ending = new IntersectionObserver((seen) => seen.some((x) => x.isIntersecting) && cursor && !listing && load("more"), { rootMargin: "800px" });
  ctx.signal.addEventListener("abort", () => ending.disconnect(), { once: true });

  const refreshStats = async () => {
    const of = ns;
    try {
      const now = await api(projectPath(slug, statsPath()), { signal: ctx.signal });
      // figures of a namespace that is not the one shown any more
      if (ctx.signal.aborted || of !== ns) return;
      const stuck = new Set(stats.languages.filter((l) => l.stuck).map((l) => l.tag));
      stats = now;
      for (const l of stats.languages) l.stuck = stuck.has(l.tag) && coverageParts(l).missing > 0;
    } catch {
      return;
    }
    // one of the languages on the page can be gone from the project by now
    if (!shown.every(find)) {
      if (open && !find(open.tag)) dropOpen();
      shown = shown.filter(find);
      paintRows();
    }
    paintCounts();
  };
  const refreshStatsSoon = debounce(refreshStats, 800);

  const loadSlips = async (tags) => {
    await Promise.all(
      tags.map(async (tag) => {
        try {
          const list = await findSlips(slug, tag, ctx.signal);
          slips.set(tag, new Map(list.map((item) => [`${item.namespace}\n${item.key}`, item.issues])));
        } catch {
          // without the checks the strings are still there to read
        }
      }),
    );
    if (ctx.signal.aborted) return;
    for (const row of rows) paintRow(row);
    holdTab();
    open?.editor.check(slipsFor(open.row, open.tag));
  };
  const toCheck = new Set();
  const checkSoon = debounce(() => {
    const tags = [...toCheck].filter((t) => shown.includes(t));
    toCheck.clear();
    if (tags.length && !ctx.signal.aborted) loadSlips(tags);
  }, 600);

  const later = (ms, fn) => {
    const timer = setTimeout(fn, ms);
    ctx.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  };

  // Without its glossary a string can still be written, so nothing waits for it and nothing is said.
  const loadGlossary = async () => {
    try {
      glossary = (await api(projectPath(slug, "/glossary"), { signal: ctx.signal })).data;
    } catch {
      return;
    }
    if (ctx.signal.aborted || !open) return;
    open.editor.learn(wordsFor(open.row, open.tag));
    paintRow(open.row);
  };

  // ---------- changes ----------

  // Moves the figures along at once; the server's own follow a moment later.
  const changed = (row, tag, was) => {
    if (ctx.signal.aborted) return;
    const l = find(tag);
    const is = stateOf(row, tag);
    const move = (field, hits) => {
      l[field] = Math.max(0, (l[field] || 0) + hits(is) - hits(was));
    };
    if (counted(row)) {
      move("translated", (s) => s !== "missing");
      move("reviewed", (s) => s === "reviewed");
      move("machine", (s) => s === "machine");
      paintCounts();
    }
    refreshStatsSoon();
    for (const t of tag === base.tag ? shown : [tag]) toCheck.add(t);
    checkSoon();
  };

  const store = async (row, tag, text) => {
    const was = stateOf(row, tag);
    await api(projectPath(slug, "/translations"), { method: "PUT", body: { namespace: row.namespace, key: row.key, language: tag, text } });
    const now = { text, state: text ? "translated" : "untranslated", mt: 0, updated_at: new Date().toISOString() };
    markStored(row, tag);
    if (tag === base.tag) {
      row.base_text = text;
      // a language the machine could not fill may have something to translate now
      for (const l of stats.languages) l.stuck = false;
    } else row.translations[tag] = now;
    changed(row, tag, was);
    if (tag === base.tag && text && project.auto_mt && targets().length) awaitMachine(row);
    return now;
  };

  // A project can have the machine translate every new text by itself. That happens a moment after the
  // text is stored, so the gaps show that they are about to fill.
  const awaitMachine = (row) => {
    if (ctx.signal.aborted) return;
    waits.add(row.key_id);
    const look = async (last) => {
      const before = Object.fromEntries(shown.map((t) => [t, stateOf(row, t)]));
      try {
        await loadRow(row);
      } catch {
        // the next look asks again
      }
      if (ctx.signal.aborted) return;
      if (last || !shown.some((t) => stateOf(row, t) === "missing")) waits.delete(row.key_id);
      if (byId.has(row.key_id)) paintRow(row);
      holdTab();
      if (shown.some((t) => stateOf(row, t) !== before[t])) refreshStatsSoon();
    };
    later(2500, () => look(false));
    later(7000, () => waits.has(row.key_id) && look(true));
  };

  const decide = async (row, tag, approve) => {
    const was = stateOf(row, tag);
    const { state } = await api(projectPath(slug, "/translations/review"), { method: "POST", body: { namespace: row.namespace, key: row.key, language: tag, action: approve ? "approve" : "reject" } });
    const updated_at = new Date().toISOString();
    if (tag === base.tag) return { text: row.base_text, state, mt: 0, updated_at };
    row.translations[tag] = { ...row.translations[tag], state, updated_at };
    markStored(row, tag);
    changed(row, tag, was);
    return row.translations[tag];
  };

  const translateOne = async (row, tag) => {
    const was = stateOf(row, tag);
    let res;
    try {
      res = await api(projectPath(slug, "/translate"), { method: "POST", body: { language: tag, namespace: row.namespace, keys: [row.key] } });
    } catch (err) {
      if (isPlanLimit(err)) throw err;
      const m = mtErrorMessage(err);
      throw new Error(`${m.title}. ${m.detail}`);
    }
    if (!res.translated) throw new Error("The AI has no answer for this one.");
    await loadRow(row, [tag]);
    changed(row, tag, was);
    return row.translations[tag];
  };

  const filler = languageFiller({
    slug,
    signal: ctx.signal,
    missing: (tag) => (find(tag) ? coverageParts(find(tag)).missing : null),
    onChange: () => paintCounts(),
    onStep: (tag, res) => {
      if (!counted(res)) return;
      const l = find(tag);
      l.translated = (l.translated || 0) + res.translated;
      l.machine = (l.machine || 0) + res.translated;
      paintCounts();
      if (res.translated) load("again");
    },
    onStuck: (tag, only) => {
      if (!only || only === ns) find(tag).stuck = true;
    },
    onEnd: async () => {
      await Promise.all([refreshStats(), load("again")]);
      loadSlips(shown);
    },
  });

  // ---------- the open cell ----------

  const boxOf = (row, tag) => {
    const line = lines.get(row.key_id);
    return (tag === base.tag ? line?.firstElementChild : line?.querySelector(`:scope > .slot[data-tag="${CSS.escape(tag)}"]`)) || null;
  };
  // False when the open cell has to stay: what is in it could not be stored. While this waits for it
  // someone pressed something else, so no next string opens by itself.
  let leaving = 0;
  const settle = async () => {
    leaving += 1;
    try {
      while (open) if (!(await open.editor.leave())) return false;
      return true;
    } finally {
      leaving -= 1;
    }
  };
  const dropOpen = () => {
    open.editor.drop();
    open = null;
  };

  // What comes after a string is done: the next gap in the same language after filling one, the next
  // one that waits after approving one.
  const nextAfter = ({ row, tag, was }, how) => {
    const filled = was === "missing" && how !== "leave" && how !== "cancel";
    const approved = how === "approve" && was !== "reviewed" && tag !== base.tag;
    if (!filled && !approved) return null;
    const fits = filled ? (r) => stateOf(r, tag) === "missing" && (tag === base.tag || r.base_text) : (r) => unreviewed(stateOf(r, tag));
    return rows.slice(rows.indexOf(row) + 1).find(fits) || null;
  };

  const closed = (how) => {
    const { row, tag, editor } = open;
    const done = open;
    const { top } = editor.el.getBoundingClientRect();
    open = null;
    if (ctx.signal.aborted) return;
    const box = boxOf(row, tag);
    const line = lines.get(row.key_id);
    line.classList.remove("is-open");
    line.style.removeProperty("--tracks");
    box.classList.remove("is-open");
    drawn.delete(box);
    paintRow(row);
    holdTab();
    if (leaving) return;
    const next = nextAfter(done, how);
    if (next) openCell(next, tag, { top, part: how === "approve" ? "approve" : "text" });
    else if (how !== "leave") focusOn(row, tag === base.tag ? "text" : tag);
  };

  // `top` is where on the screen it should stand: where it was pressed, or where the one before it
  // stood, so whoever goes from one to the next need not look for it. Of several cells pressed while
  // the one before is still being stored, the last one opens.
  let presses = 0;
  const openCell = async (row, tag, { top = boxOf(row, tag)?.getBoundingClientRect().top, part = "text" } = {}) => {
    if (open?.row === row && open.tag === tag) return;
    const mine = ++presses;
    if (!(await settle()) || ctx.signal.aborted || mine !== presses) return;
    const box = boxOf(row, tag);
    const line = lines.get(row.key_id);
    if (!box || stateOf(row, tag) === "loading") return;
    const isBase = tag === base.tag;
    const editor = stringEditor({
      slug,
      row,
      tag,
      name: langName(find(tag)),
      said: languageName(tag),
      isBase,
      data: isBase ? { text: textOf(row, tag), state: "translated", mt: 0, unknown: Boolean(row.base_text) } : row.translations[tag] || { text: "", state: "untranslated", mt: 0 },
      slips: slipsFor(row, tag),
      words: wordsFor(row, tag),
      me,
      signal: ctx.signal,
      save: (text) => store(row, tag, text),
      review: (approve) => decide(row, tag, approve),
      fill: isBase ? null : () => translateOne(row, tag),
      look: async () => (await loadRow(row, [base.tag]))?.translations[base.tag] || { state: "translated", mt: 0 },
      onDone: closed,
    });
    open = { row, tag, was: stateOf(row, tag), editor };
    drawn.delete(box);
    box.replaceChildren(editor.el);
    box.classList.add("is-open");
    line.classList.add("is-open");
    paintRow(row);
    layout();
    editor.start(part);
    if (top !== undefined) window.scrollBy(0, box.getBoundingClientRect().top - top);
    box.scrollIntoView({ block: "nearest" });
    showPicture(row);
  };

  const showPicture = async (row) => {
    if (!pictures.has(row.key_id)) {
      if (matchMedia("(max-width: 920px)").matches) return;
      try {
        const url = await firstPicture(slug, row, ctx.signal);
        if (ctx.signal.aborted) URL.revokeObjectURL(url);
        else pictures.set(row.key_id, url);
      } catch {
        return;
      }
    }
    if (open?.row === row) paintRow(row);
  };
  const forgetPicture = (row) => {
    URL.revokeObjectURL(pictures.get(row.key_id));
    pictures.delete(row.key_id);
  };
  ctx.signal.addEventListener("abort", () => pictures.forEach((url) => URL.revokeObjectURL(url)), { once: true });
  const showPictures = (row) =>
    picturesDialog({
      slug,
      row,
      onChange: () => {
        forgetPicture(row);
        if (open?.row === row) showPicture(row);
      },
    });

  // ---------- a new string, and another key for one ----------

  const formMarkup = (row) => html`<form class="newrow in" novalidate aria-label="${row ? `Edit ${row.key}` : "New string"}">
    <label class="field field--block"><span class="field__label">Key</span><input class="mono" name="key" value="${row?.key}" placeholder="home.buy" maxlength="500" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
    <label class="field field--block"><span class="field__label">${langName(base)}</span><textarea name="text" rows="1" lang="${base.tag}" dir="auto" placeholder="Buy ticket" maxlength="100000"></textarea></label>
    <button type="submit" class="btn btn--primary btn--lg">${row ? "Save" : "Add"}</button>
    <div class="newrow__more">
      <label class="mini-field">Namespace<input name="namespace" value="${row?.namespace || ns || "default"}" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
      <label class="mini-field mini-field--text">Note<textarea name="description" rows="1" placeholder="Where it appears" maxlength="1000"></textarea></label>
      ${row ? html`<span class="grow"></span><button type="button" class="btn btn--text" data-cancel>Cancel</button>` : ""}
    </div>
    ${errorBox({ box: true })}
  </form>`;

  // What the API refuses about a key, one that is taken above all, is said at its field.
  const atKey = (request) =>
    request.catch((err) => {
      if (err.status === 400 || err.status === 409) err.details = { ...err.details, field: "key" };
      throw err;
    });

  // `onSave` gets what is in the form and what was in it at first, and answers once it is stored;
  // `onClose` runs when it is closed without that.
  const stringForm = ({ row = null, onSave, onClose }) => {
    const form = el(formMarkup(row));
    const { key, text, namespace, description } = form.elements;
    const submit = form.querySelector('[type="submit"]');
    const oops = form.querySelector(".oops");
    text.value = row?.base_text || "";
    description.value = row?.description || "";
    const read = () => ({ key: key.value.trim(), text: text.value, namespace: namespace.value.trim() || "default", description: description.value.trim() });
    // A field changes some of what it is given, line breaks above all. So an edit is what differs from
    // what the fields held at first, not from what is stored.
    const was = read();
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      showFormError(form, oops, null);
      const values = read();
      // a new string gets its key from its text; one that has a key does not lose it
      if (!values.key && (row || !values.text.trim())) {
        showFormError(form, oops, fieldError(row ? "key" : "text", row ? "Give it a key, like home.buy." : "Type its text first."));
        return;
      }
      setBusy(submit, true);
      try {
        await onSave(values, was);
      } catch (err) {
        if (form.isConnected) showFormError(form, oops, err);
        else toastError(err, "Didn’t save");
      } finally {
        setBusy(submit, false);
      }
    });
    form.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "Enter" && !e.shiftKey && !composing(e) && (e.target === text || e.target === description)) {
        // Enter ends a text here as in any other field; a line break takes Shift
        e.preventDefault();
        form.requestSubmit();
      }
    });
    if (!row) {
      text.addEventListener("input", () => {
        key.placeholder = text.value.trim() ? keyFor(text.value) : "home.buy";
      });
    }
    form.querySelector("[data-cancel]")?.addEventListener("click", onClose);
    return form;
  };
  const storeSource = async (row, text) => {
    try {
      await store(row, base.tag, text);
    } catch (err) {
      throw Object.assign(new Error(`Its text is not saved. ${err.message}`), { code: err.code, details: { ...err.details, field: "text" } });
    } finally {
      if (!ctx.signal.aborted) paintRow(row);
    }
  };

  const openNew = ({ focus = true } = {}) => {
    const slot = $("[data-new]");
    const flip = $('[data-action="new"]');
    const close = () => {
      if (noStrings()) return;
      slot.replaceChildren();
      flip.setAttribute("aria-expanded", "false");
      flip.focus();
    };
    if (slot.firstElementChild) return close();
    // the string whose key is in while its text was refused: trying again must not add it twice
    let half = null;
    const form = stringForm({
      onClose: close,
      onSave: async ({ key, text, namespace, description }) => {
        let row = half?.asked === key && half.row.namespace === namespace ? half.row : null;
        if (!row) {
          const made = await atKey(addString(slug, { key, text, namespace, ...(description ? { description } : {}) }));
          row = { key_id: made.id, namespace: made.namespace, key: made.key, description: made.description || null, base_text: null, translations: Object.fromEntries(shown.map((t) => [t, null])) };
          half = { asked: key, row };
          insert(row);
        }
        if (text) await storeSource(row, text);
        half = null;
        // what was typed for the next one meanwhile stays
        const sent = Object.entries({ key, text, description }).filter(([name, value]) => form.elements[name].value.trim() === value.trim());
        for (const [name] of sent) form.elements[name].value = "";
        if (!form.elements.text.value) form.elements.key.placeholder = "home.buy";
        // whoever leaves the key to the text goes on with the next text
        if (sent.length === 3) form.elements[key ? "key" : "text"].focus({ preventScroll: true });
        announce(`${row.key} added`);
      },
    });
    slot.replaceChildren(form);
    flip.setAttribute("aria-expanded", "true");
    if (focus) form.elements.key.focus({ preventScroll: true });
    return form;
  };
  const insert = (row) => {
    if (ctx.signal.aborted) return;
    byId.set(row.key_id, row);
    rows.unshift(row);
    recount(row, 1);
    paint();
    lines.get(row.key_id).classList.add("in");
  };
  // a string was added or deleted
  const recount = (row, n) => {
    if (counted(row)) stats.total_keys = Math.max(0, stats.total_keys + n);
    for (const l of stats.languages) l.total_keys = stats.total_keys;
    invalidateProject(slug);
    refreshStatsSoon();
  };

  const editString = async (row) => {
    if (!(await settle())) return;
    const line = lines.get(row.key_id);
    if (!line || line.querySelector(".newrow")) return;
    const close = () => {
      cell.remove();
      line.classList.remove("is-editing");
      focusOn(row, "more");
    };
    const form = stringForm({
      row,
      onClose: close,
      onSave: async (now, was) => {
        const body = Object.fromEntries(["key", "namespace", "description"].filter((name) => now[name] !== was[name]).map((name) => [name, now[name]]));
        if (Object.keys(body).length) {
          await atKey(api(keyPath(row), { method: "PATCH", body }));
          Object.assign(row, body);
          // stored now, so trying again after a text that was refused does not send it twice
          Object.assign(was, body);
          markStored(row, "key");
          several ||= row.namespace !== "default";
          paintRow(row);
          if (ns && body.namespace) refreshStatsSoon();
          for (const t of shown) toCheck.add(t);
          checkSoon();
        }
        if (now.text !== was.text) await storeSource(row, now.text);
        close();
      },
    });
    // a row of a grid holds nothing but cells
    const cell = el(html`<div class="srow__form" role="gridcell"></div>`);
    cell.append(form);
    line.classList.add("is-editing");
    line.append(cell);
    form.elements.key.focus({ preventScroll: true });
    line.scrollIntoView({ block: "nearest" });
  };

  const deleteString = async (row) => {
    const line = lines.get(row.key_id);
    line.classList.add("is-going");
    try {
      await api(keyPath(row), { method: "DELETE" });
    } catch (err) {
      line.classList.remove("is-going");
      if (!ctx.signal.aborted) toastError(err, "Didn’t delete");
      return;
    }
    if (ctx.signal.aborted) return;
    if (open?.row === row) dropOpen();
    const i = rows.indexOf(row);
    rows = rows.filter((r) => r !== row);
    byId.delete(row.key_id);
    forgetPicture(row);
    recount(row, -1);
    paint();
    const next = rows[Math.min(i, rows.length - 1)];
    if (next) focusOn(next, "more");
    toast("Deleted", { detail: row.key });
  };

  const rowMenu = (btn, row) =>
    openMenu(btn, {
      align: "end",
      label: `More for ${row.key}`,
      items: [
        {
          label: "Copy key",
          icon: "copy",
          onSelect: async () => {
            if (await copyText(row.key)) toast("Copied", { detail: row.key });
            else toast("Didn’t copy", { type: "error" });
          },
        },
        { label: "Edit", icon: "pencil", onSelect: () => editString(row) },
        { label: "Pictures", icon: "image", onSelect: () => showPictures(row) },
        { label: "Delete", icon: "trash", danger: true, ask: targets().length ? "Delete in all languages?" : "Sure?", onSelect: () => deleteString(row) },
      ],
    });

  // ---------- what is shown ----------

  const keepAddress = () =>
    setQuery({
      q,
      namespace: ns,
      missing: filter === "missing" ? "1" : "",
      state: { review: "translated", done: "reviewed" }[filter],
      langs: inAddress ? shown.join(",") || base.tag : "",
      open: "",
      new: "",
    });
  const show = async (next) => {
    if (!(await settle())) return;
    if (next.q !== undefined) q = next.q;
    if (next.filter !== undefined) filter = next.filter;
    if (next.ns !== undefined && next.ns !== ns) {
      ns = next.ns;
      // what the machine could not do was said of other strings
      for (const l of stats.languages) l.stuck = false;
      refreshStats();
    }
    keepAddress();
    paintCounts();
    // from further down, back to where the list starts
    const start = $(".bar").getBoundingClientRect().bottom;
    if (start < 0) window.scrollBy(0, start);
    load("new");
  };
  const searchSoon = debounce(() => show({ q: search.value.trim() }), 200);

  const flipLanguage = async (tag) => {
    const on = shown.includes(tag);
    if (!on && shown.length >= MOST_SHOWN) {
      toast(`${MOST_SHOWN} languages at a time`, { type: "info" });
      return;
    }
    if (!(await settle())) return;
    shown = inOrder(on ? shown.filter((t) => t !== tag) : [...shown, tag]);
    inAddress = true;
    if (shown.length) setShownLanguages(slug, shown);
    keepAddress();
    paintCounts();
    paintRows();
    load("again");
    if (!on && !slips.has(tag)) loadSlips([tag]);
  };
  const languagesMenu = (btn) =>
    openMenu(btn, {
      align: "end",
      label: "Languages shown",
      search: true,
      searchPlaceholder: "Name or tag",
      items: targets().map((l) => {
        const english = languageName(l.tag);
        return {
          type: "checkbox",
          label: langName(l),
          description: sameAsTag(english, langName(l)) ? "" : english,
          keywords: l.tag,
          lead: langShape(l.tag, { level: coverageParts(l).level }),
          checked: shown.includes(l.tag),
          onSelect: (on) => {
            if (on && shown.length >= MOST_SHOWN) {
              toast(`${MOST_SHOWN} languages at a time`, { type: "info" });
              return false;
            }
            flipLanguage(l.tag);
            return true;
          },
        };
      }),
    });

  // ---------- the keyboard's way through the strings ----------

  // One control of the grid takes the Tab key; the arrows move from there.
  let tabbed = null;
  let place = null;
  const holdTab = (node = tabbed?.isConnected ? tabbed : null) => {
    if (!node && place) node = lines.get(place.id)?.querySelector(`[data-nav="${CSS.escape(place.nav)}"]`);
    node ??= grid.querySelector(FIRST);
    if (tabbed && tabbed !== node) tabbed.tabIndex = -1;
    tabbed = node;
    if (node) node.tabIndex = 0;
  };
  const focusOn = (row, nav) => {
    const line = lines.get(row.key_id);
    const node = line?.querySelector(`[data-nav="${CSS.escape(nav)}"]`) || line?.querySelector(FIRST);
    node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: "nearest" });
  };
  const rowOf = (node) => byId.get(node.closest(".srow")?.dataset.id);

  grid.addEventListener("focusin", (e) => {
    const node = e.target.closest("[data-nav]");
    if (!node) return;
    place = { id: node.closest(".srow").dataset.id, nav: node.dataset.nav };
    holdTab(node);
  });
  grid.addEventListener("keydown", (e) => {
    const node = e.target.closest("[data-nav]");
    if (!node || e.altKey || e.metaKey || e.shiftKey) return;
    const all = [...grid.children].filter((line) => !line.classList.contains("is-editing"));
    const line = all.indexOf(node.closest(".srow"));
    const here = [...all[line].querySelectorAll("[data-nav]")];
    const i = here.indexOf(node);
    const inLine = (n) => {
      const other = all[Math.max(0, Math.min(all.length - 1, n))];
      return other.querySelector(`[data-nav="${CSS.escape(node.dataset.nav)}"]`) || other.querySelector(FIRST);
    };
    let to = null;
    switch (e.key) {
      case "ArrowRight":
        to = here[i + 1];
        break;
      case "ArrowLeft":
        to = here[i - 1];
        break;
      case "ArrowDown":
        to = inLine(line + 1);
        if (line === all.length - 1 && cursor && !listing) load("more");
        break;
      case "ArrowUp":
        to = line ? inLine(line - 1) : search;
        break;
      case "PageDown":
        to = inLine(line + 10);
        break;
      case "PageUp":
        to = inLine(line - 10);
        break;
      case "Home":
        to = e.ctrlKey ? inLine(0) : here[0];
        break;
      case "End":
        to = e.ctrlKey ? inLine(all.length - 1) : here[here.length - 1];
        break;
      case "F2":
        if (node.dataset.action === "open") node.click();
        break;
      default:
        return;
    }
    e.preventDefault();
    to?.focus({ preventScroll: true });
    to?.scrollIntoView({ block: "nearest" });
  });

  search.addEventListener("input", searchSoon);
  search.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || (e.key === "Enter" && !e.isComposing)) {
      e.preventDefault();
      tabbed?.focus({ preventScroll: true });
      tabbed?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Escape" && search.value) {
      e.preventDefault();
      search.value = "";
      searchSoon();
    }
  });
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target.closest?.("input, textarea, [contenteditable]") || document.querySelector("dialog[open]") || $(".tools").hidden) return;
      e.preventDefault();
      search.focus();
      search.select();
    },
    { signal: ctx.signal },
  );

  ctx.root.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest?.("[data-action]");
      if (!btn || btn.getAttribute("aria-disabled") === "true") return;
      const row = rowOf(btn);
      switch (btn.dataset.action) {
        case "open":
          openCell(row, btn.closest("[data-tag]").dataset.tag);
          break;
        case "more":
          rowMenu(btn, row);
          break;
        case "pictures":
          showPictures(row);
          break;
        case "lang":
          flipLanguage(btn.dataset.tag);
          break;
        case "langs":
          languagesMenu(btn);
          break;
        case "filter":
          show({ filter: btn.dataset.filter });
          break;
        case "all":
          search.value = "";
          show({ q: "", filter: "all", ns: "" });
          break;
        case "namespace":
          show({ ns: row.namespace });
          break;
        case "namespace-off":
          show({ ns: "" });
          search.focus({ preventScroll: true });
          break;
        case "more-rows":
          load("more");
          break;
        case "new":
          openNew();
          break;
        case "fill-all":
          filler.run(shown.filter((t) => !find(t).stuck && coverageParts(find(t)).missing), ns);
          break;
        case "stop":
          filler.stop();
          break;
        default:
      }
    },
    { signal: ctx.signal },
  );
  window.addEventListener(
    "beforeunload",
    (e) => {
      if (open?.editor.draft) e.preventDefault();
    },
    { signal: ctx.signal },
  );
  const resized = new ResizeObserver(layout);
  resized.observe(ctx.root);
  ctx.signal.addEventListener("abort", () => resized.disconnect(), { once: true });

  // ---------- the first look ----------

  paintCounts();
  loadGlossary();
  if (ctx.query.get("new") && !noStrings()) openNew();
  // a link that opens a string has its key as the search, spaces around it included, and its namespace here
  const namespace = ctx.query.get("open");
  await load("new");
  if (ctx.signal.aborted) return;
  if (ctx.query.get("new")) $("[data-new] form")?.elements.key.focus({ preventScroll: true });
  if (namespace) {
    const row = await stringNamed(ctx.query.get("q") || "", namespace).catch(() => null);
    if (ctx.signal.aborted) return;
    if (row) openCell(row, shown.find((t) => FITS[filter](stateOf(row, t))) || shown[0] || base.tag);
  }
  keepAddress();
  if (shown.length) loadSlips(shown);
}
