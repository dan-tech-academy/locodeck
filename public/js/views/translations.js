// Strings: every text of a project beside its translations. A cell is empty, pale once it has a text,
// and in full color once someone approved it. It opens where it stands to be written.
import { ApiError, api, enc, projectPath } from "../api.js";
import { rich, t } from "../i18n.js";
import { navigate, setQuery } from "../router.js";
import { baseLanguage, dropText, getMe, invalidateProject, keepText, keptText, projectNeeds, setShownLanguages, shownLanguages } from "../session.js";
import { follow, isKept, isWrong, patch, read, saidAt, standIn } from "../store.js";
import { findString, heardOf, moment, nameOf, queueOf, sendAbout, setName } from "../strings.js";
import { asKept, isOther, isOutdoneBy, isPutBack, letGo, pageOf, sendAgain, sendUnasked, setInTrash, showTexts, storeText, textAt, textsOf } from "../texts.js";
import { allSent, quiet, writing } from "../writes.js";
import { debounce, el, fmtNumber, html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { enter, flip, foldInto, partWith, pop, settle as slide, shake, unfold } from "../ui/motion.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, bones, copyText, coverageParts, emptyState, errorBox, errorState, fieldError, pageBar, showErrorBox, showFormError } from "../ui/widgets.js";
import { isPlanLimit, parseWholeNumber } from "../plans.js";
import { may, mayWrite, writable } from "../rights.js";
import { addString, composing, fillAllMarkup, fillAllState, isSameProject, keyFor, langName, languageFiller, languageName, markWords, mtErrorMessage, notStored, openProject, patiently, sameAsTag, stringsHref, swapControl, withHoles, wordsIn } from "./shared.js";
import { bring, wireBring } from "./bring.js";
import { bulkBar } from "./bulk.js";
import { chooser, paintTopBox, pickBox, topBox } from "./choose.js";
import { projectTalk, talkMark, talkSays } from "./comments.js";
import { checkName, findingLine, ignoreFinding, openFindings } from "./findings.js";
import { findMatches } from "./matches.js";
import { stringEditor } from "./string-editor.js";
import { firstPicture, picturesDialog } from "./string-pictures.js";
import { filterChips, openTagFilter, projectTags, readTags, sameTag, sameTags, tagChips, tagField, writeTags } from "./tags.js";
import { doneMessage, fromTrash, openLastActions } from "./undo.js";

const PAGE = 100;
// the API lists up to ten languages side by side
const MOST_SHOWN = 10;
// languages to switch on and off beside the title; a project with more keeps the others in a menu
const DECK = 8;
// how many strings are looked through at once for those with something to fix
const LOOKED_THROUGH = 200;
// whoever goes from string to string does not wait for the memory, so it is not asked at once
const MEMORY_MS = 250;
// what a text can hold
const MOST_CHARS = 100_000;
// how far down the page has to go on, so that scrolling can make up for what comes in above an open text
const ROOM_TO_SCROLL = 120;
// how high a string with short texts is, beside its languages and above them
const [ROW, HEAD, LINE] = [78, 68, 66];
// How many parts of strings are drawn before the browser gets a turn: a source or a cell is one. With their
// layout that is well under a frame.
const SLICE = 40;
// what the tools cover at the top of the window
const UNDER_TOOLS = 90;
// how wide a cell opens when its column is narrower, and the most of the row it takes for that
const OPEN_WIDTH = 460;
const OPEN_SHARE = 0.62;

// `name` is the text of its button, and `none` what the page says when it finds nothing
const FILTERS = [
  { id: "all", name: "word.all", icon: "strings", query: "" },
  { id: "missing", name: "strings.filter.missing", icon: "plus", query: "&missing=1", none: "fill.done" },
  { id: "review", name: "strings.filter.review", icon: "eye", query: "&state=translated", none: "strings.noReview" },
  { id: "done", name: "strings.filter.done", icon: "check-double", query: "&state=reviewed", none: "strings.noneDone" },
  { id: "fix", name: "strings.filter.fix", icon: "wrench", query: "", none: "checks.nothing" },
  { id: "talk", name: "thread.title", icon: "message", query: "&comments=open", none: "strings.noTalk" },
];
// whether a cell is one the filter asks for
const unreviewed = (state) => state === "translated" || state === "machine";
const FITS = { all: () => true, talk: () => true, missing: (state) => state === "missing", review: unreviewed, done: (state) => state === "reviewed" };
const STATE_FILTER = { untranslated: "missing", translated: "review", reviewed: "done" };
const STATES = { review: "translated", done: "reviewed" };
const filterOf = (query) => (query.get("missing") === "1" ? "missing" : query.get("fix") ? "fix" : query.get("comments") ? "talk" : STATE_FILTER[query.get("state")] || "all");

// where the keyboard goes in a string that has no better place for it: its text
const FIRST = '[data-nav="text"]';

const MARKS = { missing: "plus", translated: "check", machine: "sparkle", reviewed: "check-double" };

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

// The shapes of a list that is on its way.
const COMING = html`<div class="strings" style="--tracks: minmax(0, 1fr) minmax(0, 1fr)" aria-hidden="true" data-coming>${Array.from({ length: 7 }, () => html`<div class="srow"><div class="src bone"></div><div class="slot"><div class="cell bone"></div></div></div>`)}</div>`;

const statsOf = (ns) => `/stats${ns ? `?namespace=${enc(ns)}` : ""}`;

// How wide a page beside the rail is, also while the one before is still there.
const pageWidth = () => {
  const page = document.querySelector(".page");
  if (!page) return innerWidth;
  const { paddingLeft, paddingRight } = getComputedStyle(page);
  return page.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
};
// how many languages stand beside the source; more of them go below it
const roomIn = (width) => Math.floor((width - 260) / 250);

const inOrder = (stats, tags, most) => stats.languages.filter((l) => !l.is_base && tags.includes(l.tag)).map((l) => l.tag).slice(0, most);

// What the list is held to when the page opens. The address names the languages to show; without that they are
// the ones shown here before, or the first ones. The base language alone shows the source without translations.
const beginning = ({ slug, query, project, stats }) => {
  const { tag: base } = baseLanguage(project);
  // for whoever writes the source too it is one of them, with what the checks find in it
  const writesBase = mayWrite(project.access, baseLanguage(project));
  const mostShown = writesBase ? MOST_SHOWN - 1 : MOST_SHOWN;
  const named = (query.get("langs") || "").split(",");
  let shown = inOrder(stats, named, mostShown);
  if (!shown.length && !named.includes(base)) {
    shown = inOrder(stats, shownLanguages(slug) || [], mostShown);
    if (!shown.length) shown = stats.languages.filter((l) => !l.is_base).map((l) => l.tag).slice(0, Math.max(1, Math.min(3, roomIn(pageWidth()))));
  }
  const filter = filterOf(query);
  return {
    base,
    writesBase,
    mostShown,
    named,
    shown,
    // the one namespace that is shown; empty for all of them
    ns: query.get("namespace") || "",
    q: (query.get("q") || "").trim(),
    filter,
    // the one check whose findings are shown, when the filter is for what there is to fix
    only: filter === "fix" && query.get("fix") !== "1" ? query.get("fix") : "",
    // whether what there is to fix in the source text counts there; a link to the texts of a language leaves it out
    sourceCounts: filter !== "fix" || query.get("source") !== "0",
    tagged: readTags(query.get("tag")),
  };
};

// How the list is read with all that it is held to. Whoever reads page after page stays with it, also when
// another one is chosen meanwhile.
const listOf = (slug, { base, writesBase, shown, ns, q, filter, only, sourceCounts, tagged }) => {
  const looked = shown.length ? shown : [base];
  // the languages whose texts come with their findings: the shown ones, and the source for whoever may change it
  const checked = writesBase ? [...shown, base] : looked;
  // whether the filter is for the state of translations, which the source has none of
  const byState = filter === "missing" || Boolean(STATES[filter]);
  // the languages that the filter looks at: those the list is asked for
  const filtered = byState ? looked : checked;
  // whether the filter looks at texts, and so at the languages that are shown
  const looksAtTexts = filter !== "all" || Boolean(q);
  // whether what there is to fix in the source text is listed as well
  const fixesSource = writesBase && (sourceCounts || !shown.length);
  // the languages with something to fix; none for somebody who may not change the source text that is there alone
  const fixes = [...shown, ...(fixesSource ? [base] : [])];
  const held = `${FILTERS.find((f) => f.id === filter).query}${ns ? `&namespace=${enc(ns)}` : ""}${q ? `&search=${enc(q)}` : ""}${tagged.length ? `&tag=${enc(writeTags(tagged))}` : ""}`;
  // `languages` says which texts to bring along where the filter leaves that open, ten of them at the most
  const path = (limit, from, languages = null) =>
    projectPath(slug, `/translations/matrix?languages=${enc((languages && !looksAtTexts ? languages.slice(0, MOST_SHOWN) : filtered).join(","))}&limit=${limit}${held}${from ? `&cursor=${enc(from)}` : ""}`);
  // A page of it with what the checks found, "" for nothing to ask for. For what there is to fix the strings are
  // looked through twice, for errors and then for warnings, a limited number at a time: a page can hold few
  // strings or none while there are more to come. Where it goes on says in which round that is.
  const page = (limit, from) => {
    if (filter !== "fix") return `${path(limit, from)}&checks=1`;
    if (!fixes.length) return "";
    const round = roundOf(from);
    return `${path(LOOKED_THROUGH, from.slice(round.length + 1))}&checks=1&findings=${round}${only ? `&codes=${enc(only)}` : ""}`;
  };
  // where it goes on after that page, "" at the end
  const after = (from, { next_cursor }) => (filter !== "fix" ? next_cursor || "" : next_cursor ? `${roundOf(from)}:${next_cursor}` : roundOf(from) === "error" ? "warning:" : "");
  return { checked, filtered, looksAtTexts, fixesSource, fixes, path, page, after, first: page(PAGE, ""), sourceApart: writesBase && byState && shown.length > 0 };
};
const roundOf = (from) => (from.startsWith("warning:") ? "warning" : "error");
// What the checks find in the source texts of a list that goes by the state of translations: named in that filter,
// the source would be one of the languages it looks at.
const sourceFindings = (slug, base, rows) => projectPath(slug, `/qa?language=${enc(base)}&missing=0&limit=200&ids=${rows.map((r) => r.key_id).join(",")}`);

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = async ({ params: { slug }, query }) => {
  const paths = projectNeeds(slug, statsOf(query.get("namespace")));
  const [project, stats] = await Promise.all(paths.slice(1).map((path) => read(path)));
  const at = beginning({ slug, query, project, stats });
  const { first, page, after, sourceApart } = listOf(slug, at);
  if (!first) return paths;
  if (at.filter === "fix") {
    // as much of it as was found before
    for (let from = "", path = first; path; path = from && isKept(page(PAGE, from)) ? page(PAGE, from) : "") {
      paths.push(path);
      from = after(from, await read(path));
    }
    return paths;
  }
  if (!sourceApart) return [...paths, first];
  const { data } = await read(first);
  return [...paths, first, ...(data.length ? [sourceFindings(slug, at.base, data)] : [])];
};

// A text could not be stored and its page is left: it waits in its string, and the message leads there. Whoever
// may not write it any more, or finds no string there, takes it along instead. Where several are left, the last
// one says it for all of them, as they wait on the same page. One that somebody outdid has no mark there, so each of
// those is said.
const told = new Map();
const unsay = (cell) => {
  told.get(cell)?.();
  told.delete(cell);
};
const tellOf = (cell, title, options) => {
  for (const other of [...told.keys()]) if (other === cell || other.err?.code !== "outdone") unsay(other);
  told.set(cell, toast(title, { type: "error", error: cell.err, ...options }));
};
const placeHref = ({ slug, tag, name }) => {
  const { namespace, key } = name?.() ?? {};
  return stringsHref(slug, { langs: tag, q: key, open: namespace });
};
const leadsTo = (cell) => ({ label: t("do.open"), onClick: () => (pageOf(cell) ? pageOf(cell).lead(cell) : navigate(placeHref(cell))) });
const isLost = (err) => err?.status === 403 || err?.status === 404;
function leftBehind(cell) {
  const { wanted, err } = cell;
  cell.isGivenUp = isLost(err);
  const action = cell.isGivenUp
    ? { label: t("editor.copyText"), onClick: async () => ((await copyText(wanted.text)) ? toast(t("copy.done")) : toast(t("editor.copyFailed"), { type: "error" })) }
    : leadsTo(cell);
  tellOf(cell, notDone(cell), { detail: err?.message, duration: 15_000, action: isPlanLimit(err) ? null : action });
}
const notDone = ({ wanted, stored }) => t(wanted.approved !== null && wanted.text === stored.text ? "bulk.failed.approve" : "oops.save");

export async function render(ctx) {
  const { slug } = ctx.params;
  let me = null;
  const isMe = getMe().then(
    (user) => (me = user),
    () => {},
  );
  ctx.setTitle(t("word.strings"));
  // what is kept is there before anybody sees this
  if (!isKept(projectPath(slug))) setHtml(ctx.root, html`${pageBar({ title: t("word.strings") })}<div class="texts">${COMING}</div>`);
  const loaded = await openProject(ctx, statsOf(ctx.query.get("namespace")));
  if (!loaded) return;
  const [project] = loaded;
  let stats = loaded[1];
  const base = baseLanguage(project);
  const { access } = project;
  const edits = may(access, "edit");
  const { writesBase, mostShown, named, ...at } = beginning({ slug, query: ctx.query, project, stats });
  let { shown, ns, q, filter, only, sourceCounts, tagged } = at;
  const statsPath = () => statsOf(ns);
  ctx.setTitle(t("word.strings"), project.name);

  // ---------- languages ----------

  const targets = () => stats.languages.filter((l) => !l.is_base);
  const find = (tag) => stats.languages.find((l) => l.tag === tag);
  let inAddress = Boolean(ctx.query.get("langs"));
  // The languages that the strings are drawn with. One that was just switched on is not among them until its
  // texts are there.
  let columns = shown;
  // the list as it is held now
  const list = () => listOf(slug, { base: base.tag, writesBase, shown, ns, q, filter, only, sourceCounts, tagged });
  const opening = list().first;
  // what the API said there when the page was drawn from it last
  let opened = "";
  // Whether there is a newer answer by now, which app.js has the page take in as soon as nothing is on its way, and
  // somebody else's text is in it where the page has `held`.
  const isBehind = (row, tag, held) => {
    const said = saidAt(opening);
    if (!opened || !said || said === opened) return false;
    const r = JSON.parse(said).data.find(({ key_id }) => key_id === row.key_id);
    if (!r) return !isWrong(opening);
    const now = dataOf(r, tag);
    // what was stored here since is not in it
    return isOther(held, now) && !((now.updated_at ?? "") < held.updated_at);
  };

  // ---------- strings ----------

  let rows = [];
  let cursor = "";
  // what went wrong when the rest of the list was asked for; it goes on once somebody wants it to
  let broke = null;
  const byId = new Map();
  const lines = new Map();
  // the cell that is open: { row, tag, was, editor }
  let open = null;
  // the strings whose form is open: row → its form
  const forms = new Map();
  // when this page last stored a text, so an answer that was already under way does not undo it
  const stored = new WeakMap();
  const markStored = (row, what) => stored.set(row, { ...stored.get(row), [what]: moment() });
  // the project's words, all of them: an open text is searched for them
  let glossary = [];
  const wordsFor = (row, tag) => (tag === base.tag ? [] : wordsIn(row.base_text, glossary, tag));
  // strings whose other languages the machine is filling at the moment
  const waits = new Set();
  // and the gaps of a language that it fills as a whole
  const isFilling = (row, tag) => filler.queue.includes(tag) && counted(row) && Boolean(row.base_text) && stateOf(row, tag) === "missing";
  // string id → the address of its first picture
  const pictures = new Map();
  // the tags of the project, asked for once somebody wants to pick one
  const tags = projectTags(slug, ctx.signal);
  const talk = projectTalk({
    slug,
    project,
    signal: ctx.signal,
    isLeft: () => ctx.isLeft,
    moved: (change) => moved(change),
    onCount: (row) => {
      markStored(row, "talk");
      if (ctx.signal.aborted || !lines.has(row.key_id)) return;
      paintRow(row);
      holdTab();
    },
  });
  // strings that show all their tags
  const unfolded = new Set();
  // Strings that stand on the page though the list does not find them, since somebody is at them. Their box
  // is hidden behind the form, so nothing may choose them along with the others.
  let beside = new Set();
  const listed = () => rows.filter((row) => !beside.has(row));
  // A list with more to come may find one of them further down, and everything that it finds is chosen with it.
  const choice = chooser({ idOf: (row) => row.key_id, shown: listed, beside: (row) => !cursor && beside.has(row) });

  const textOf = (row, tag) => (tag === base.tag ? row.base_text : row.translations[tag]?.text) || "";
  const stateOf = (row, tag) => {
    if (tag === base.tag) return row.base_text ? "translated" : "missing";
    const tr = row.translations[tag];
    if (tr === undefined) return "loading";
    if (!tr?.text) return "missing";
    return tr.state === "reviewed" ? "reviewed" : tr.mt ? "machine" : "translated";
  };
  // what the checks found and nobody ignored: that of the one check that is shown, then errors
  const slipsFor = (row, tag) => {
    // those of the source text are for whoever may change it
    const found = textOf(row, tag) && (tag !== base.tag || writesBase) ? openFindings(row.issues?.[tag]) : [];
    return only ? [...found.filter((it) => it.code === only), ...found.filter((it) => it.code !== only)] : found;
  };
  // the state of a base text is in no list, so it is not known
  const dataOf = (row, tag) =>
    tag === base.tag ? { text: textOf(row, tag), state: "translated", mt: 0, unknown: Boolean(row.base_text) } : row.translations[tag] || { text: "", state: "untranslated", mt: 0 };
  const keyPath = ({ namespace, key }) => projectPath(slug, `/keys/${enc(key)}?namespace=${enc(namespace)}`);
  // the text of a cell while it is on its way
  const sentText = (row, tag) => {
    const cell = textAt({ user: me?.id, slug, key_id: row.key_id, tag });
    return cell?.err ? null : cell;
  };
  // One that could not be stored. Once somebody stored another text there, it is only offered to whoever opens it.
  const lostText = (row, tag) => {
    const cell = textAt({ user: me?.id, slug, key_id: row.key_id, tag });
    return cell?.err && !cell.isInTrash ? cell : null;
  };
  // What was changed in the form of a string and is on its way, { body, sent }, over what the server has.
  const edited = new Map();
  const seen = (row) => (edited.has(row) ? Object.assign({ ...row }, ...edited.get(row).map(({ body }) => body)) : row);
  const isOutdone = (cell, row) => isOutdoneBy(cell, dataOf(row, cell.tag));
  const unsaved = (row, tag) => {
    const cell = lostText(row, tag);
    return cell && !isOutdone(cell, row) ? cell : null;
  };
  // whether the figures on the page are about this string too
  const counted = (row) => !ns || row.namespace === ns;
  const noStrings = () => !stats.total_keys && !ns;
  const writes = (tag, needed) => mayWrite(access, find(tag), needed);
  // what the machine may fill for this person, of the languages that are shown
  const fillable = () => writable(access, shown.map(find));

  // ---------- the page ----------

  setHtml(
    ctx.root,
    html`${pageBar({
      title: t("word.strings"),
      before: html`<div class="bar__ways">
        <a class="btn btn--text btn--icon" href="#/p/${enc(slug)}/checks" aria-label="${t("checks.title")}" data-tip="${t("checks.title")}">${icon("shield-check")}</a>
        <a class="btn btn--text btn--icon" href="#/p/${enc(slug)}/glossary" aria-label="${t("word.glossary")}" data-tip="${t("word.glossary")}">${icon("book-open")}</a>
        <button type="button" class="btn btn--text btn--icon" data-action="lately" aria-haspopup="dialog" aria-expanded="false" aria-label="${t("undo.last")}" data-tip="${t("undo.last")}">${icon("history")}</button>
        <a class="btn btn--text btn--icon" href="#/p/${enc(slug)}/trash" aria-label="${t("trash.title")}" data-tip="${t("trash.title")}">${icon("trash")}</a>
      </div>`,
      actions: html`<div class="deck deck--s" data-deck role="group" aria-label="${t("strings.languages")}"></div><span data-all></span>`,
    })}
    <div class="texts">
    <div class="tools">
      ${topBox}
      <label class="search">${icon("search")}<input type="search" name="q" value="${q}" placeholder="${t("menu.search")}" aria-label="${t("strings.search")}" maxlength="500" autocomplete="off" autocapitalize="off" spellcheck="false" /><span class="spinner" data-loading hidden></span><span class="search__hits num" data-hits aria-hidden="true" hidden></span><kbd class="search__key" aria-hidden="true">/</kbd></label>
      <button type="button" class="btn btn--block btn--icon tools__tag" data-action="tags" aria-haspopup="dialog" aria-expanded="false" aria-label="${t("word.tags")}" data-tip="${t("word.tags")}">${icon("tag")}<span>${t("word.tags")}</span></button>
      <div class="group" role="group" aria-label="${t("strings.show")}">${FILTERS.map((f) => html`<button type="button" class="btn" data-action="filter" data-filter="${f.id}" aria-pressed="${String(f.id === filter)}" ${f.id === "talk" ? html`data-tip="${t(f.name)}"` : ""}>${icon(f.icon)}<span>${t(f.name)}</span><span class="count num"></span></button>`)}</div>
      ${edits ? html`<button type="button" class="btn btn--block" data-action="new" aria-expanded="false">${icon("plus")}<span>${t("strings.new")}</span></button>` : ""}
      <div class="tools__held" data-held-to hidden></div>
    </div>
    <div data-new></div>
    <div class="strings" role="grid" aria-label="${t("word.strings")}" aria-multiselectable="true"></div>
    ${isKept(opening) ? "" : COMING}
    <div data-dock></div>
    <div data-none></div>
    <div data-more hidden><button type="button" class="btn btn--lg btn--wide" data-action="more-rows">${t("do.more")}</button></div>
    </div>`,
  );
  const $ = (sel) => ctx.root.querySelector(sel);
  const grid = $(".strings");
  const search = $(".search input");
  // Measured before there are strings and whenever it changes: asking for it after they were drawn would lay all
  // of them out at once.
  let width = ctx.root.clientWidth;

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
          String(html`${targets().length > DECK ? html`<button type="button" class="lang lang--more" data-action="langs" aria-haspopup="menu" aria-expanded="false" aria-label="${t("strings.languages")}" data-tip="${t("strings.languages")}"><span class="shape s-cookie12" aria-hidden="true">${icon("chevrons-up-down")}</span></button>` : ""}${may(access, "manage") ? html`<a class="lang lang--more" href="#/p/${enc(slug)}?add=1" aria-label="${t("strings.addLanguage")}" data-tip="${t("strings.addLanguage")}"><span class="shape s-cookie12" aria-hidden="true">${icon("plus")}</span></a>` : ""}`),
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
  // the namespace, the tags and the check that the list is held to
  const paintHeld = () => {
    const slot = $("[data-held-to]");
    const now = JSON.stringify([ns, tagged, only]);
    if (slot.dataset.now === now) return;
    slot.dataset.now = now;
    const draw = () => setHtml(slot, html`${only ? html`<button type="button" class="held" data-action="check-off" aria-label="${t("strings.checkOff", { check: checkName(only) })}">${icon("wrench")}<span class="truncate">${checkName(only)}</span>${icon("x")}</button>` : ""}${ns ? html`<button type="button" class="held" data-action="namespace-off" aria-label="${t("strings.namespaceOff", { namespace: ns })}">${icon("folder")}<span class="truncate">${ns}</span>${icon("x")}</button>` : ""}${filterChips(tagged)}`);
    slot.hidden = false;
    flip(() => slot.children, draw, { fresh: "pop", gone: "shrink", key: (chip) => `${chip.dataset.action} ${chip.dataset.name}` });
    slot.hidden = !slot.children.length;
  };
  // The figures of what is on the page: the water in the languages, the filters and the loud button. The
  // server has them for a namespace, and not for a search or tags: then the filters say no number.
  const paintCounts = () => {
    paintDeck();
    paintHeld();
    const langs = (shown.length ? shown : [base.tag]).map(find).map(coverageParts);
    const sum = (of) => langs.reduce((n, c) => n + of(c), 0);
    const counts = { all: stats.total_keys, missing: sum((c) => c.missing), review: sum((c) => c.translated - c.reviewed), done: sum((c) => c.reviewed) };
    for (const btn of ctx.root.querySelectorAll("[data-filter]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.filter === filter));
      const count = btn.querySelector(".count");
      // what there is to fix is known only once every string was looked at
      const known = counts[btn.dataset.filter];
      count.textContent = known === undefined ? "" : fmtNumber(known);
      count.hidden = known === undefined || Boolean(q || tagged.length);
    }
    const slot = $("[data-all]");
    const mine = fillable();
    if (!stats.total_keys || (targets().length ? !mine.length : !may(access, "manage"))) {
      setHtml(slot, "");
      delete slot.dataset.next;
    } else if (!targets().length) {
      if (slot.dataset.next !== "add") setHtml(slot, html`<a class="btn btn--primary btn--lg" href="#/p/${enc(slug)}?add=1">${icon("plus")}<span>${t("strings.addFirstLanguage")}</span></a>`);
      slot.dataset.next = "add";
    } else {
      const next = fillAllState(mine, filler.mode);
      // that nothing is missing is said of all that is shown, also of what others fill
      swapControl(slot, next.mode === "done" && langs.some((l) => l.missing) ? { mode: "none", text: "" } : next, fillAllMarkup);
    }
  };

  // ---------- rows ----------

  const found = (text) => marked(text, q);
  const long = (text) => (text.length > 90 ? " is-long" : "");

  // A project that uses namespaces says at every string which one it is in, and shows that one alone
  // when it is pressed. Without them, or in the one that is shown, there is nothing to say.
  let several = false;
  const nsLabel = (row) => (several && row.namespace !== ns ? row.namespace : "");
  // What was typed and could not be stored, with the way to store it.
  const unsavedLine = ({ err }) => html`<div class="unsaved">${errorBox({ err })}<button type="button" class="btn btn--sm" data-nav="again" data-action="save-again" tabindex="-1">${icon("refresh-cw")}<span>${t("do.tryAgain")}</span></button></div>`;
  const sourceMarkup = (row, picture, tag, words, said, lost) => html`${pickBox({ on: choice.has(row), label: row.key, attrs: html`data-nav="pick" data-action="pick" tabindex="-1"` })}<div class="src__say">
      <span class="src__key">${nsLabel(row) ? html`<button type="button" class="src__ns" data-nav="namespace" data-action="namespace" tabindex="-1" aria-label="${t("strings.onlyNamespace", { namespace: row.namespace })}">${row.namespace}</button>` : ""}<span>${found(row.key)}</span></span>
      <button type="button" class="src__text${long(textOf(row, base.tag))}" data-nav="text" data-action="open" tabindex="-1">${row.base_text ? html`<span class="${tag ? langClass(tag) : ""}" lang="${base.tag}" dir="auto">${withHoles(row.base_text, markWords(words, found))}</span>` : html`<span class="muted">${t("editor.noText")}</span>`}</button>
      ${findingLine(slipsFor(row, base.tag))}
      ${lost ? unsavedLine(lost) : ""}
      ${row.description ? html`<span class="src__note">${row.description}</span>` : ""}
      ${tagChips(row.tags, { filter: tagged, all: unfolded.has(row.key_id) })}
    </div>
    ${said.open || said.begun ? html`<button type="button" class="src__talk" data-nav="talk" data-action="talk" tabindex="-1" aria-label="${row.key}: ${talkSays(said)}">${talkMark(said)}</button>` : ""}
    <button type="button" class="btn btn--text btn--icon" data-nav="more" data-action="more" tabindex="-1" aria-haspopup="menu" aria-expanded="false" aria-label="${t("strings.moreFor", { key: row.key })}">${icon("more-horizontal")}</button>
    ${picture ? html`<button type="button" class="thumb" data-nav="picture" data-action="pictures" tabindex="-1" aria-label="${t("pictures.of", { key: row.key })}"><img src="${picture}" alt="" /></button>` : ""}`;

  const cellMarkup = (row, tag, { state, slips, waiting, said }, lost) => {
    if (state === "loading") return html`<div class="cell bone"></div>`;
    if (lost) {
      const { text } = lost.wanted;
      return html`<button type="button" class="cell ${langClass(tag)} is-unsaved${long(text)}" data-nav="${tag}" data-action="open" tabindex="-1">
      <span class="sr-only">${languageName(tag)}, ${notDone(lost)}${text ? ": " : ""}</span>
      <span class="cell__say"><span class="cell__text" lang="${tag}" dir="auto">${text ? withHoles(text, found) : t("editor.emptied")}</span></span>
      <span class="cell__end">${talkMark(said)}<span aria-hidden="true">${tag.toUpperCase()}</span>${icon("alert-triangle")}</span>
    </button>${unsavedLine(lost)}`;
    }
    const text = textOf(row, tag);
    const look = state === "missing" ? " is-missing" : state === "reviewed" ? " is-done" : "";
    // what somebody else has to write opens for its comments
    const shut = state === "missing" && !writes(tag);
    return html`<button type="button" class="cell ${langClass(tag)}${look}${long(text)}" data-nav="${tag}" data-action="open" tabindex="-1">
      <span class="sr-only">${[languageName(tag), t(`strings.state.${state}`), talkSays(said)].filter(Boolean).join(", ")}${text ? ": " : ""}</span>
      ${text ? html`<span class="cell__say"><span class="cell__text" lang="${tag}" dir="auto">${withHoles(text, found)}</span>${findingLine(slips)}</span>` : waiting ? html`<span class="wiggle" aria-hidden="true"></span>` : html`<span aria-hidden="true">${t("strings.missing")}</span>`}
      <span class="cell__end">${talkMark(said)}<span aria-hidden="true">${tag.toUpperCase()}</span>${shut ? "" : icon(waiting && !text ? "sparkle" : MARKS[state])}</span>
    </button>`;
  };

  // Every part of a row is drawn again only when what it shows is new, so nothing blinks and the
  // keyboard stays where it is while strings come in.
  const drawn = new WeakMap();
  // how many parts were drawn so far
  let parts = 0;
  const draw = (box, shows, markup) => {
    const now = JSON.stringify(shows);
    if (drawn.get(box) === now) return;
    const focused = box.contains(document.activeElement) ? document.activeElement.dataset.nav : "";
    setHtml(box, markup());
    drawn.set(box, now);
    parts += 1;
    if (focused) (box.querySelector(`[data-nav="${CSS.escape(focused)}"]`) || box.querySelector(FIRST) || box.querySelector("[data-nav]"))?.focus({ preventScroll: true });
  };
  // What a cell showed before: a text that changed comes in, an approval pops, and a text that is not stored after
  // all shakes. That is played in one go before the next frame, for what is in sight.
  const shownAs = new WeakMap();
  const news = new Map();
  const tell = (node, how) => {
    if (!node) return;
    if (!news.size) requestAnimationFrame(playNews);
    news.set(node, how);
  };
  const playNews = () => {
    const seen = [...news].filter(([node]) => isInSight(node));
    news.clear();
    for (const [node, how] of seen) how(node);
  };
  const notice = (box, now) => {
    const before = shownAs.get(box);
    shownAs.set(box, now);
    if (!before || before.state === "loading" || now.state === "loading") return;
    if (now.isLost && !before.isLost) tell(box.querySelector(".cell") ?? box, shake);
    else if (now.text && now.text !== before.text) {
      if (before.text) tell(box.querySelector(".cell__text, .src__text"), enter);
      else tell(box.querySelector(".cell, .src__text"), popIn);
    }
    if (now.state === "reviewed" && before.state !== "reviewed") tell(box.querySelector(".cell__end > .icon:last-child"), pop);
    for (const tag of now.tags ?? []) if (!before.tags.includes(tag)) tell(box.querySelector(`.tag[data-name="${CSS.escape(tag)}"]`), popIn);
  };
  const popIn = (node) => enter(node, "pop");
  // Whether a string is chosen is said on what is there, so the box can change its shape.
  const paintPick = (row, line = lines.get(row.key_id)) => {
    const on = String(choice.has(row));
    if (line.getAttribute("aria-selected") !== on) line.setAttribute("aria-selected", on);
    const box = line.querySelector('[data-nav="pick"]');
    if (box && box.getAttribute("aria-checked") !== on) box.setAttribute("aria-checked", on);
  };
  const paintChoice = () => {
    for (const row of rows) paintPick(row);
    paintTopBox($('[data-action="pick-shown"]'), choice, listed().length);
    bulk.paint();
  };
  // The line of a string. A new one keeps its place and has nothing in it until it is drawn.
  const placeOf = (row) => {
    let line = lines.get(row.key_id);
    if (!line) {
      line = el(html`<div class="srow is-coming" role="row" data-id="${row.key_id}"><div class="src" role="rowheader" data-tag="${base.tag}"></div></div>`);
      lines.set(row.key_id, line);
    }
    return line;
  };
  // strings that are not drawn as they are now
  const undrawn = new Set();
  // the same for whoever needs what is in it at once
  const lineOf = (row) => {
    if (undrawn.has(row)) paintRow(row);
    return row && lines.get(row.key_id);
  };
  const paintRow = (row) => {
    undrawn.delete(row);
    const line = placeOf(row);
    line.classList.remove("is-coming");
    const source = line.firstElementChild;
    const editing = open?.row === row ? open.tag : "";
    const picture = editing ? pictures.get(row.key_id) || "" : "";
    const words = editing ? wordsFor(row, editing) : [];
    if (editing !== base.tag) {
      const said = talk.at(row, base.tag);
      const lost = unsaved(row, base.tag);
      // the text that was typed stands there, also while it is not stored
      const now = lost ? { ...seen(row), base_text: lost.wanted.text } : seen(row);
      const markup = () => sourceMarkup(now, picture, editing, words, said, lost);
      draw(source, [nsLabel(now), now.key, now.base_text, now.description, picture, q, editing, words, now.tags, tagged, unfolded.has(row.key_id), slipsFor(row, base.tag), said, lost?.err.message], markup);
      notice(source, { text: now.base_text, tags: now.tags, isLost: Boolean(lost) });
    }
    paintPick(row, line);
    const old = new Map([...line.querySelectorAll(":scope > .slot")].map((slot) => [slot.dataset.tag, slot]));
    let last = source;
    for (const tag of columns) {
      const slot = old.get(tag) || el(html`<div class="slot" role="gridcell" data-tag="${tag}"></div>`);
      old.delete(tag);
      if (last.nextElementSibling !== slot) last.after(slot);
      last = slot;
      if (editing === tag) continue;
      const state = stateOf(row, tag);
      const shows = { state, slips: slipsFor(row, tag), waiting: waits.has(row.key_id) || isFilling(row, tag), said: talk.at(row, tag) };
      const lost = unsaved(row, tag);
      draw(slot, [shows, textOf(row, tag), q, lost && [lost.wanted.text, lost.err.message]], () => cellMarkup(row, tag, shows, lost));
      notice(slot, { state, text: textOf(row, tag), isLost: Boolean(lost) });
    }
    for (const slot of old.values()) slot.remove();
    return line;
  };
  // What is in sight is drawn at once. The rest follows a part at a time, so that a press or a key in between
  // does not wait for a hundred strings.
  const paintRows = () => {
    several ||= rows.some((r) => r.namespace !== "default");
    const from = isAbove() ? [...grid.children].findIndex((line) => line.getBoundingClientRect().bottom > 0) : 0;
    const to = from + Math.ceil(innerHeight / rowHeight()) + 1;
    // the place that the others keep
    grid.style.setProperty("--row", `${rowHeight()}px`);
    // what goes is taken out first: then what stays need not move, and keeps the keyboard
    const keep = new Set(rows.map((r) => r.key_id));
    for (const line of [...grid.children]) {
      if (keep.has(line.dataset.id)) continue;
      line.remove();
      lines.delete(line.dataset.id);
      forms.delete(byId.get(line.dataset.id));
    }
    undrawn.clear();
    let last = null;
    rows.forEach((row, n) => {
      const line = placeOf(row);
      if (!last && grid.firstElementChild !== line) grid.prepend(line);
      else if (last && last.nextElementSibling !== line) last.after(line);
      last = line;
      if (n >= from && n < to) paintRow(row);
      else undrawn.add(row);
    });
    grid.hidden = !rows.length;
    layout();
    holdTab();
    drawRest();
  };
  const isAbove = () => Boolean(grid.firstElementChild) && grid.getBoundingClientRect().top < 0;
  // After a frame, so that what was drawn is laid out by itself. One that nobody sees has none.
  const nextTurn = () => new Promise((go) => (document.hidden ? setTimeout(go) : requestAnimationFrame(() => setTimeout(go))));
  let isDrawing = false;
  const drawRest = async () => {
    if (isDrawing || !undrawn.size) return;
    isDrawing = true;
    while (undrawn.size) {
      await nextTurn();
      if (ctx.signal.aborted) return;
      inPlace(() => {
        const enough = parts + SLICE;
        for (const row of undrawn) {
          if (parts >= enough) break;
          paintRow(row);
        }
      });
    }
    isDrawing = false;
  };
  // Strings that are drawn above what somebody looks at do not move it: the page scrolls along. The open text
  // comes first, then the string at the top of the window.
  const inPlace = (change) => {
    const isIn = (at) => at.bottom > UNDER_TOOLS && at.top < innerHeight;
    let held = null;
    if (open && isIn(open.editor.el.getBoundingClientRect())) held = open.editor.el;
    else if (isAbove()) held = [...grid.children].find((line) => line.getBoundingClientRect().bottom > UNDER_TOOLS) ?? null;
    const top = held?.getBoundingClientRect().top;
    const answer = change();
    if (held?.isConnected) {
      const moved = held.getBoundingClientRect().top - top;
      if (moved) window.scrollBy(0, moved);
    }
    return answer;
  };

  // The languages stand beside the source as long as each has the width a sentence needs. In the row
  // with an open cell that cell takes the width it needs from the others.
  const tracks = (at = -1) => {
    const sizes = [1, ...columns.map(() => 1)];
    const all = sizes.reduce((a, b) => a + b, 0);
    const wide = Math.min(OPEN_WIDTH, width * OPEN_SHARE);
    return sizes.map((n, i) => (i === at && (width * n) / all < wide ? `${Math.round(wide)}px` : `minmax(0, ${n}fr)`)).join(" ");
  };
  // with more languages than there is room for they stand below the source
  const isStacked = () => columns.length > roomIn(width);
  const rowHeight = () => (isStacked() ? HEAD + LINE * Math.ceil(columns.length / Math.max(1, Math.floor((width + 4) / 234))) : ROW);
  const layout = () => {
    grid.classList.toggle("strings--many", isStacked());
    grid.style.setProperty("--tracks", tracks());
    if (open) lines.get(open.row.key_id)?.style.setProperty("--tracks", tracks([base.tag, ...columns].indexOf(open.tag)));
  };

  // Nothing to show: no strings at all, none that match, or none left to do.
  const paintNone = () => {
    const slot = $("[data-none]");
    const empty = !rows.length && noStrings();
    $(".tools").hidden = empty;
    if (rows.length) setHtml(slot, "");
    else if (empty) {
      setHtml(slot, edits ? bring() : emptyState({ icon: "strings", shape: "cookie12", palette: "peri", title: t("strings.empty") }));
      if (!edits) return;
      wireBring(slot, slug, {
        languages: writable(access, stats.languages),
        others: stats.languages.filter((l) => !mayWrite(access, l)),
        mayAdd: may(access, "manage"),
        signal: ctx.signal,
        onKeys: () => ctx.rerender(),
      });
      if (!$("[data-new] form")) openNew({ focus: false });
    } else if (cursor) {
      // nothing so far, and there is more to look through
      if (broke) setHtml(slot, errorState(broke, { retry: false }));
      else if (!slot.querySelector(".bones")) setHtml(slot, bones(4));
    } else {
      const done = !q && !tagged.length && !only && FILTERS.find((f) => f.id === filter)?.none;
      setHtml(
        slot,
        emptyState({
          icon: done ? (filter === "done" ? "eye" : "check") : "search",
          shape: "cookie12",
          palette: done ? "mint" : "violet",
          title: t(done || "menu.none"),
          actions: html`<button type="button" class="btn btn--lang btn--lg" data-action="all">${t("do.showAll")}</button>`,
        }),
      );
    }
  };
  const paintMore = () => {
    const slot = $("[data-more]");
    slot.hidden = !cursor;
    // what there is to fix comes in while the strings are looked through
    const says = broke ? "broke" : filter === "fix" ? "looks" : "more";
    if (slot.dataset.says !== says) {
      setHtml(slot.firstElementChild, { broke: html`${icon("refresh-cw")}<span>${t("do.tryAgain")}</span>`, looks: html`<span class="spinner" aria-hidden="true"></span><span>${t("checks.looking")}</span>`, more: t("do.more") }[says]);
    }
    slot.dataset.says = says;
    // asking anew makes the observer answer again when the end is still in view
    ending.unobserve(slot);
    if (cursor && !broke) ending.observe(slot);
  };
  // How many strings the search found, next to what was typed. A screen reader is told by announce().
  const paintHits = () => {
    const slot = $("[data-hits]");
    slot.hidden = !q;
    slot.textContent = `${fmtNumber(listed().length)}${cursor ? "+" : ""}`;
  };
  const paint = () => {
    paintRows();
    paintNone();
    paintMore();
    paintHits();
    paintCounts();
    paintChoice();
  };

  // ---------- loading ----------

  // the same filter as the actions on many strings take it
  const listFilter = () => ({
    ...(ns ? { namespace: ns } : {}),
    ...(q ? { search: q } : {}),
    ...(tagged.length ? { tag: writeTags(tagged) } : {}),
    ...(filter === "missing" ? { missing: true } : {}),
    ...(STATES[filter] ? { state: STATES[filter] } : {}),
    ...(filter === "talk" ? { comments: "open" } : {}),
    ...(list().looksAtTexts ? { languages: list().filtered } : {}),
  });
  // the lists that this page has read
  const readLists = new Set();
  // What reads a page of the list, `from` where the one before ended, with `get` for the answers.
  const pageReader = (get) => {
    const { page: pathOf, after, sourceApart, fixes } = list();
    const ask = (size, from) => {
      const path = pathOf(size, from);
      readLists.add(path);
      return get(path);
    };
    if (filter !== "fix") return async (size, from) => (sourceApart ? withSource(await ask(size, from), get) : ask(size, from));
    const code = only;
    const has = (r, severity) => fixes.some((tag) => openFindings(r.issues?.[tag], code).some((it) => it.severity === severity));
    return async (size, from) => {
      if (!fixes.length) return { data: [], next_cursor: null };
      const round = roundOf(from);
      const page = await ask(size, from);
      return {
        // one with both was there in the first round
        data: page.data.filter((r) => has(r, round) && (round === "error" || !has(r, "error"))),
        next_cursor: after(from, page),
      };
    };
  };
  // Without an answer about the source texts the strings are there all the same.
  const withSource = async (page, get) => {
    if (!page.data.length) return page;
    const found = await get(sourceFindings(slug, base.tag, page.data)).catch((err) => {
      if (err?.name === "AbortError") throw err;
      return null;
    });
    if (!found) return page;
    const issues = new Map(found.data.map((r) => [`${r.namespace} ${r.key}`, r.issues]));
    for (const r of page.data) r.issues = { ...r.issues, [base.tag]: issues.get(`${r.namespace} ${r.key}`) || [] };
    return page;
  };
  // The strings that were deleted here, each with when the server did that: a list that was asked for before
  // still has them.
  const gone = new Map();
  // Of these, the ones that the server still has, { row, deleted }: a text that is typed in one is on its way
  // before that.
  const going = new Map();
  const rowNamed = (id) => byId.get(id) ?? going.get(id)?.row;
  // those that somebody took back and that the server does not have yet, each with its delete
  const returning = new Map();
  // What was changed here goes into what is kept as well, so the page opens again as it was left. With `sent` it is
  // still on its way, and is taken out again when the server refuses it.
  const keepLists = (change, sent) => {
    sent?.catch(() => {});
    for (const path of readLists) patch(path, (list) => ({ ...list, data: change(list.data) }), sent);
  };
  const keepRow = (id, change, sent) => keepLists((data) => data.map((r) => (r.key_id === id ? change(r) : r)), sent);
  // a string in such a list has the texts of the languages that were asked for
  const withText = (r, tag, tr) => {
    if (tag === base.tag) return { ...r, base_text: tr.text };
    return tag in r.translations ? { ...r, translations: { ...r.translations, [tag]: { text: tr.text, state: tr.state, mt: tr.mt, updated_at: tr.updated_at } } } : r;
  };
  ctx.signal.addEventListener(
    "abort",
    () => {
      const isNew = [...byId.values()].filter((row) => stored.has(row));
      if (isNew.length || gone.size) {
        const known = new Map(isNew.map((row) => [row.key_id, row]));
        const waiting = textsOf(me?.id, slug).filter((cell) => !cell.err);
        const asItIs = (r) => {
          const row = known.get(r.key_id);
          if (!row) return r;
          const { key, namespace, description, max_length, tags, base_text, comments } = row;
          const of = (from) => Object.fromEntries(Object.keys(r.translations).map((tag) => [tag, from?.[tag] ?? null]));
          // what is only on its way there is said by the list
          const own = row.isAhead ? {} : { key, namespace, description, max_length, tags };
          const now = { ...r, ...own, base_text, comments, translations: of(row.translations), issues: { ...r.issues, ...row.issues } };
          return waiting.reduce((it, cell) => (cell.key_id === r.key_id ? withText(it, cell.tag, cell.stored) : it), now);
        };
        for (const path of readLists) standIn(path, (list) => ({ ...list, data: list.data.map(asItIs) }));
        const isDeleted = (r) => gone.has(r.key_id) && !going.has(r.key_id);
        if (gone.size) keepLists((data) => data.filter((r) => !isDeleted(r)));
        standIn(projectPath(slug, statsPath()), () => ({ ...stats, languages: stats.languages.map(({ stuck, ...l }) => l) }));
      }
      for (const [id, { deleted }] of going) if (gone.has(id)) keepLists((data) => data.filter((r) => r.key_id !== id), deleted);
      for (const [row, changes] of edited) for (const { body, sent } of changes) keepRow(row.key_id, (r) => ({ ...r, ...body, isAhead: true }), sent);
      // the cell that is open sends its text with this as well
      queueMicrotask(() => {
        for (const cell of textsOf(me?.id, slug)) if (!cell.err && cell.running) keepSent(cell, cell.running);
      });
    },
    { once: true },
  );
  const keepSent = (cell, running) => {
    const sent = running.then((isStored) => {
      if (!isStored) throw cell.err;
    });
    keepRow(cell.key_id, (r) => withText(r, cell.tag, asWanted(cell)), sent);
  };
  let listing = null;
  // resolves when the list that was asked for last is on the page
  let loading = Promise.resolve();
  ctx.signal.addEventListener("abort", () => listing?.abort(), { once: true });

  // "new" starts over, "more" adds the next page, and "again" asks for what is on the page as it is
  // now. Whatever was still being asked for is given up. `kept` takes what is there already and nothing was
  // written since, or with "any" whatever is there, for app.js asks for that again.
  const load = (how = "new", { kept = "" } = {}) => (loading = readList(how, kept));
  const readList = async (how, kept) => {
    listing?.abort();
    const request = new AbortController();
    listing = request;
    const askedAt = moment();
    // what there is to fix is shown as it is found
    const least = filter === "fix" ? 0 : PAGE;
    const want = how === "again" ? Math.max(rows.length, least) : least;
    const isThere = (path) => isKept(path) && (kept === "any" || (kept && !isWrong(path) && !writing()));
    let said = "";
    // whether some of it is from before the last change
    let isOld = false;
    const pageOf = pageReader(async (path) => {
      const fresh = kept !== "any" && !isThere(path);
      const page = await read(path, { signal: request.signal, fresh });
      // what is kept can be older than the name that a string has now
      if (fresh || !isWrong(path)) heardOf(page.data, fresh ? askedAt : Infinity);
      else isOld = true;
      if (path === opening) said = JSON.stringify(page);
      return page;
    });
    const { page: pathOf } = list();
    const got = [];
    let next = how === "more" ? cursor : "";
    let pages = 0;
    const goesOn = () => {
      if (filter !== "fix" || how !== "new") return got.length < want;
      // A page that opens shows what is there of what there is to fix. On one that is open the strings before stay
      // until the first is found, but not for long.
      return isBegun ? !got.length && pages < 3 : isThere(pathOf(PAGE, next));
    };
    $("[data-loading]").hidden = false;
    grid.setAttribute("aria-busy", "true");
    if (broke) {
      broke = null;
      paintNone();
      paintMore();
    }
    try {
      // What a list finds goes by what is stored. A page that opens shows what is kept, with what is on its way.
      if (how === "new" && kept !== "any" && writing()) await allSent();
      do {
        if (request.signal.aborted) return;
        const size = Math.min(200, Math.max(PAGE, want - got.length));
        // an action on many strings can use up what one may ask in ten seconds
        const page = await patiently(() => pageOf(size, next), { going: () => !request.signal.aborted });
        if (!page) return;
        got.push(...page.data);
        next = page.next_cursor || "";
        pages += 1;
      } while (next && goesOn());
    } catch (err) {
      if (request.signal.aborted) return;
      loadingOver();
      if (how === "new" && pages) {
        // what was found before that is there, and the rest is asked for again where that is said
        [cursor, broke] = [next, err];
        take(got, how, askedAt, isOld);
        return;
      }
      const gaps = rows.some((r) => shown.some((t) => stateOf(r, t) === "loading"));
      if (how === "more" || (how === "again" && !gaps)) {
        if (how === "more") toastError(err, t("oops.load"));
        // nothing would ask again by itself
        if (cursor) broke = err;
        paintNone();
        paintMore();
        return;
      }
      rows = inUse(how);
      cursor = "";
      columns = shown;
      paintRows();
      paintMore();
      $("[data-hits]").hidden = true;
      setHtml($("[data-none]"), errorState(err));
      return;
    }
    if (request.signal.aborted) return;
    loadingOver();
    cursor = next;
    if (said) opened = said;
    take(got, how, askedAt, isOld);
    // A text waits for a string that this shows, and only the server knows whether that is back from the trash. When it
    // is, the answer can be the same as this one, and nobody else would ask.
    if (isOld && textsOf(me?.id, slug).some((cell) => cell.isInTrash && byId.has(cell.key_id))) load("again");
  };
  const loadingOver = () => {
    listing = null;
    $("[data-coming]")?.remove();
    $("[data-loading]").hidden = true;
    grid.removeAttribute("aria-busy");
  };
  const merge = (r, askedAt, isOld = false) => {
    // it is not in the trash any more
    if (!isOld) for (const cell of textsOf(me?.id, slug)) if (cell.isInTrash && cell.key_id === r.key_id) setInTrash(cell, false);
    r.comments = talk.counts(r.comments);
    const row = byId.get(r.key_id);
    if (!row) {
      byId.set(r.key_id, r);
      // the page can have been left and opened again while a text is on its way
      for (const tag of [base.tag, ...Object.keys(r.translations)]) if (sentText(r, tag)) put(r, tag, asWanted(sentText(r, tag)));
      if (!isOld) arrived(r);
      return r;
    }
    const at = stored.get(row) || {};
    const older = (what) => at[what] > askedAt || Boolean(sentText(row, what));
    for (const [tag, tr] of Object.entries(r.translations)) {
      if (older(tag)) continue;
      row.translations[tag] = tr;
      row.issues = { ...row.issues, [tag]: r.issues?.[tag] || [] };
    }
    if (!older(base.tag)) {
      row.base_text = r.base_text;
      if (r.issues?.[base.tag]) row.issues = { ...row.issues, [base.tag]: r.issues[base.tag] };
    }
    if (!older("talk")) row.comments = { ...row.comments, ...r.comments };
    if (!older("key")) Object.assign(row, { key: r.key, namespace: r.namespace, description: r.description, max_length: r.max_length, tags: r.tags, isAhead: r.isAhead });
    if (!isOld) arrived(row);
    return row;
  };
  // A text that the server has after all, only its answer was lost, does not wait any longer. And an old one that was
  // put back has nothing to do any more once another stands there. As long as that is not so it waits for a look, since
  // the page shows it in any case.
  const arrived = (row) => {
    for (const tag of [base.tag, ...Object.keys(row.translations)]) {
      const cell = lostText(row, tag);
      if (!cell || cell.wanted.approved !== null) continue;
      const now = textOf(row, tag);
      if (isPutBack(cell) ? [cell.sent, cell.wanted.text].includes(now) : now !== cell.wanted.text) continue;
      letGo(cell);
      // a third text is nothing that was stored here: the open cell has to show it first (renewOpen)
      if (now === cell.wanted.text && open?.row === row && open.tag === tag) open.editor.sent(storedAs(dataOf(row, tag)));
    }
  };
  // The open cell shows what the server has now. Not where an old text waits to be put back, which stands in it.
  const renewOpen = () => {
    if (open && !isPutBack(lostText(open.row, open.tag) ?? {})) open.editor.renew(dataOf(open.row, open.tag));
  };
  // The strings that somebody is at: they stay whatever the filter says of them now, or what is typed
  // would be gone without a word. For another list a form in which nothing was typed is let go.
  const inUse = (how) => rows.filter((row) => open?.row === row || row.made || returning.has(row) || forms.get(row)?.typed() || [base.tag, ...shown].some((tag) => unsaved(row, tag)) || (how !== "new" && forms.has(row)));
  const take = (got, how, askedAt, isOld) => {
    const now = got.filter((r) => !(gone.get(r.key_id) > askedAt)).map((r) => merge(r, askedAt, isOld));
    if (how === "more") {
      const have = new Set(rows);
      rows = [...rows, ...now.filter((r) => !have.has(r))];
      for (const row of now) beside.delete(row);
    } else {
      // where they were; in another list on top, where they are seen
      const stay = inUse(how).filter((row) => !now.includes(row));
      if (how === "new") now.unshift(...stay);
      else for (const row of stay) now.splice(Math.min(rows.indexOf(row), now.length), 0, row);
      rows = now;
      beside = new Set(stay);
      choice.keep();
    }
    if (isBegun) inMotion(() => (how === "new" ? paint() : inPlace(paint)), { gone: how === "new" ? "fade" : "aside" });
    else paint();
    isBegun = true;
    // an undo can have brought back what the open text was before
    renewOpen();
    open?.editor.check(slipsFor(open.row, open.tag));
    const found = listed().length;
    if (how === "new" && (found || !cursor)) announce(t(cursor ? "strings.countMore" : "strings.count", { n: found }));
  };
  // The first list comes in with its page. After that strings go to their new places, come in and leave, and with
  // other languages their cells do.
  let isBegun = false;
  // strings make room for what opens or closes in one of them
  const moved = (change) => slide(() => grid.children, change);
  const inMotion = (change, { gone = "aside" } = {}) => {
    if (columns.join() === shown.join()) return flip(() => grid.children, change, { gone });
    const cells = () => grid.querySelectorAll(".srow:not(.is-coming) > :is(.src, .slot)");
    return flip(
      cells,
      () => {
        columns = shown;
        change();
      },
      { fresh: "pop", gone: "fade", key: (cell) => `${cell.parentElement?.dataset.id} ${cell.dataset.tag}` },
    );
  };
  const readString = (tags, name, fits) => findString(slug, { languages: tags.length ? tags : [base.tag], ...name, checks: true }, fits, { signal: ctx.signal });
  const loadRow = async (row, tags = shown) => {
    // what is on its way for it is in the answer then
    await quiet(queueOf(slug, row));
    const askedAt = moment();
    const now = await readString(tags, nameOf(row), (r) => r.key_id === row.key_id);
    if (now) merge(now, askedAt);
    return now;
  };
  // The string of that name. One that is not in the list is looked for by itself and stands first.
  const stringNamed = async (key, namespace) => {
    const it = (r) => r.key === key && r.namespace === namespace;
    if (rows.some(it)) return rows.find(it);
    const askedAt = moment();
    const now = await readString(list().checked, { namespace, key }, it);
    return now && stand(merge(now, askedAt));
  };
  // Puts a string that the list does not find on top of it.
  const stand = (row) => {
    if (rows.includes(row)) return row;
    rows.unshift(row);
    beside.add(row);
    paint();
    return row;
  };
  // The string that a thread is about: the link to one is older than the name that its string has now.
  const stringOf = async (thread) => {
    const [found] = (await api(projectPath(slug, `/comments?thread=${enc(thread)}`), { signal: ctx.signal })).data;
    if (!found) return null;
    if (found.key.trim() !== q) {
      search.value = q = found.key.trim();
      await load("new");
    }
    return stringNamed(found.key, found.namespace);
  };
  const ending = new IntersectionObserver((seen) => seen.some((x) => x.isIntersecting) && cursor && !broke && !listing && load("more"), { rootMargin: "800px" });
  ctx.signal.addEventListener("abort", () => ending.disconnect(), { once: true });

  const refreshStats = async () => {
    try {
      // they count what is stored
      if (writing()) await allSent();
      const [of, before] = [ns, moves];
      const now = await patiently(() => read(projectPath(slug, statsPath()), { signal: ctx.signal, fresh: true }), { going: () => !ctx.signal.aborted });
      // figures of a namespace that is not the one shown any more
      if (ctx.signal.aborted || of !== ns) return;
      // something was changed since, which they do not know of
      if (before !== moves || writing()) refreshStatsSoon();
      else takeStats(now);
    } catch {
      // the figures stay as they are
    }
  };
  // how often the figures were moved along here
  let moves = 0;
  const takeStats = (now) => {
    const stuck = new Set(stats.languages.filter((l) => l.stuck).map((l) => l.tag));
    stats = now;
    for (const l of stats.languages) l.stuck = stuck.has(l.tag) && coverageParts(l).missing > 0;
    // one of the languages on the page can be gone from the project by now
    if (!shown.every(find)) {
      // what was typed in it is said, and can be copied
      if (open && !find(open.tag)) open.editor.leave();
      if (open && !find(open.tag)) dropOpen();
      [shown, columns] = [shown.filter(find), columns.filter(find)];
      paintRows();
    }
    paintCounts();
  };
  const refreshStatsSoon = debounce(refreshStats, 800);

  // What the checks find in a text that was just stored, and what fills by itself, is drawn without moving the
  // text that somebody types in meanwhile, further down: the page scrolls along, and where it cannot, this
  // waits until that text is closed.
  const toDraw = new Set();
  // strings that keep their height until then, since the page cannot scroll any further up
  const propped = new Set();
  // `now` is for what cannot wait: the page gets longer until then.
  const drawFound = (row, { now = false } = {}) => {
    const line = lines.get(row.key_id);
    if (!line) return;
    const typing = open && open.row !== row ? open.editor.el : null;
    const top = typing?.getBoundingClientRect().top;
    if (typing && line.getBoundingClientRect().top < top && document.documentElement.scrollHeight - innerHeight - scrollY < ROOM_TO_SCROLL) {
      if (!now) {
        toDraw.add(row);
        return;
      }
      ctx.root.style.paddingBottom = `${innerHeight / 2}px`;
    }
    paintRow(row);
    if (typing) window.scrollBy(0, typing.getBoundingClientRect().top - top);
    const missing = typing ? top - typing.getBoundingClientRect().top : 0;
    if (missing > 1) {
      line.style.minHeight = `${line.offsetHeight + missing}px`;
      propped.add(line);
    }
    holdTab();
  };
  const drawWaiting = () => {
    for (const line of propped) line.style.removeProperty("min-height");
    propped.clear();
    for (const row of toDraw) if (lines.has(row.key_id)) paintRow(row);
    toDraw.clear();
    ctx.root.style.removeProperty("padding-bottom");
  };
  // strings that were stored, each with the languages to ask the checks about
  const toCheck = new Map();
  const checkStored = debounce(async () => {
    const list = [...toCheck];
    toCheck.clear();
    await Promise.all(
      list.map(async ([row, tags]) => {
        try {
          const all = [...tags];
          for (let i = 0; i < all.length; i += MOST_SHOWN) await patiently(() => loadRow(row, all.slice(i, i + MOST_SHOWN)), { going: () => !ctx.signal.aborted });
        } catch {
          // without the checks the strings are still there to read
          return;
        }
        if (ctx.signal.aborted) return;
        drawFound(row);
        if (open?.row === row) open.editor.check(slipsFor(row, open.tag));
      }),
    );
  }, 300);
  const checkSoon = (row, tags) => {
    if (ctx.signal.aborted) return;
    toCheck.set(row, new Set([...(toCheck.get(row) || []), ...tags]));
    checkStored();
  };

  const later = (ms, fn) => {
    const timer = setTimeout(fn, ms);
    ctx.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  };

  // Without its glossary a string can still be written, so nothing waits for it and nothing is said.
  const loadGlossary = async () => {
    try {
      const learn = ({ data }) => {
        glossary = data;
        if (!open) return;
        open.editor.learn(wordsFor(open.row, open.tag));
        paintRow(open.row);
      };
      await follow(projectPath(slug, "/glossary"), learn, { signal: ctx.signal, since: ctx.since });
    } catch {
      // a text can be written without the words
    }
  };

  // ---------- changes ----------

  // one text more or less in the figures of a language
  const tally = (l, is, n) => {
    for (const [field, isIn] of [["translated", is !== "missing" && is !== "loading"], ["reviewed", is === "reviewed"], ["machine", is === "machine"]]) if (isIn) l[field] = Math.max(0, (l[field] || 0) + n);
  };
  // Moves the figures along at once; the server's own follow a moment later.
  const moveFigures = (row, tag, was) => {
    const l = find(tag);
    const is = stateOf(row, tag);
    // one that is on its way out is not among them
    if (ctx.signal.aborted || !l || is === was || !counted(row) || !byId.has(row.key_id)) return;
    tally(l, was, -1);
    tally(l, is, 1);
    moves += 1;
    paintCounts();
  };
  const changed = (row, tag, was) => {
    if (ctx.signal.aborted) return;
    moveFigures(row, tag, was);
    refreshStatsSoon();
  };

  // A text as a cell shows it, stored or not.
  const put = (row, tag, { text, state, mt, updated_at }) => {
    const was = stateOf(row, tag);
    if (tag === base.tag) row.base_text = text;
    else row.translations[tag] = { text, state, mt, updated_at };
    return was;
  };
  const asWanted = ({ stored, wanted }) => {
    if (wanted.text === (stored.text ?? "") && wanted.approved === null) return stored;
    const state = !wanted.text ? "untranslated" : wanted.approved ? "reviewed" : "translated";
    return { text: wanted.text, state, mt: wanted.text === stored.text ? stored.mt : 0, updated_at: new Date().toISOString() };
  };
  const isInSight = (node) => {
    const at = node?.getBoundingClientRect();
    return Boolean(at) && at.bottom > UNDER_TOOLS && at.top < innerHeight;
  };
  // Shows a text at once and sends it. Resolves to whether it is stored.
  const store = (row, tag, { text, approved = null, held = dataOf(row, tag) }) => {
    if (tag === base.tag && text) for (const l of stats.languages) l.stuck = false;
    // A page that is left stores what is typed in it, and nobody pressed anything for that. And while somebody typed, the
    // page can have heard of another text than the one that the cell showed before, or can be about to.
    const looks = ctx.signal.aborted || isOther(held, dataOf(row, tag)) || isBehind(row, tag, held);
    // The form of a string can show one's own text that the server did not take: the next one goes over what stood there
    // before that.
    const own = lostText(row, tag);
    const isOwn = own?.wanted.text === held.text && held.text !== textOf(row, tag);
    return storeText({ user: me?.id, slug, key_id: row.key_id, tag }, { name: () => nameOf(row), stored: isOwn ? own.stored : storedAs(held), wanted: { text, approved }, looks, left: leftBehind });
  };
  const storedAs = ({ text, state, mt, updated_at }) => ({ text: text || "", state, mt, updated_at });
  // One that is sent once more can be from a visit before, so the page says what the string is now.
  const asOfNow = (cell) => {
    unsay(cell);
    const row = rowNamed(cell.key_id);
    if (row) cell.name = () => nameOf(row);
    return Object.assign(cell, { left: leftBehind });
  };
  // what was refused since the page is open
  const refusedHere = new WeakSet();
  // The same for whoever goes on with it once it is stored, and says itself what went wrong.
  const storeFirst = async (row, tag, text, held) => {
    if (await store(row, tag, { text, held })) return dataOf(row, tag);
    const { err } = lostText(row, tag);
    // once its cell is not there, a message has said it
    throw Object.assign(new ApiError(err.message, err), { told: true });
  };
  showTexts(
    {
      slug,
      user: () => me?.id,
      isOffered: (cell) => open?.row.key_id === cell.key_id && open.tag === cell.tag && isOutdone(cell, open.row),
      sending(cell) {
        const { key_id, tag, stored, wanted } = cell;
        unsay(cell);
        const row = rowNamed(key_id);
        if (!row) return;
        const was = put(row, tag, asWanted(cell));
        if (wanted.text !== stored.text) {
          // what was found in the text before is not said of this one
          cell.found ??= row.issues?.[tag];
          row.issues = { ...row.issues, [tag]: [] };
        }
        markStored(row, tag);
        moveFigures(row, tag, was);
        if (open?.row === row && open.tag === tag) open.editor.sent(asWanted(cell));
        // that it is not stored is not said any longer
        drawFound(row, { now: Boolean(lines.has(key_id) && boxOf(row, tag)?.querySelector(".unsaved")) });
      },
      stored(cell) {
        const { key_id, tag, stored } = cell;
        cell.found = undefined;
        refreshStatsSoon();
        const row = rowNamed(key_id);
        if (!row) return;
        markStored(row, tag);
        checkSoon(row, tag === base.tag ? [tag, ...shown] : [tag]);
        if (tag === base.tag && stored.text && (project.auto_mt || project.memory_fill) && targets().length) awaitFill(row);
      },
      over({ key_id, tag, stored }) {
        refreshStatsSoon();
        const row = rowNamed(key_id);
        if (!row) return;
        moveFigures(row, tag, put(row, tag, stored));
        markStored(row, tag);
        drawFound(row);
        if (open?.row === row && open.tag === tag && tag !== base.tag) open.editor.renew(stored);
      },
      failed(cell) {
        const { key_id, tag, err } = cell;
        // somebody else can have stored another one since
        const stored = err.now ?? cell.stored;
        refusedHere.add(cell);
        const row = rowNamed(key_id);
        if (!row) return leftBehind(cell);
        const was = put(row, tag, stored);
        if (cell.found) row.issues = { ...row.issues, [tag]: cell.found };
        cell.found = undefined;
        markStored(row, tag);
        moveFigures(row, tag, was);
        const says = () => open?.row === row && open.tag === tag && shake(open.editor.el);
        const isOpen = open?.row === row && open.tag === tag;
        // closing the cell gives up what is in the field: another text than this one leaves this one there
        if (isOpen && open.editor.refused(cell)) open.typed = cell;
        // where nothing is typed it shows what somebody else stored
        if (isOpen && err.now) open.editor.renew(stored);
        // it is sent once more when the next page is there, and what comes of that is said then
        if (ctx.isLeft) return;
        if (isOpen) return says();
        const box = lines.has(row.key_id) ? boxOf(row, tag) : null;
        if (!box && isLost(err)) return leftBehind(cell);
        const isMarked = Boolean(unsaved(row, tag));
        const isStillThere = isMarked && !open && box?.contains(document.activeElement);
        moved(() => drawFound(row, { now: true }));
        // whoever is still there goes on where it was: in the text, or at the button that sends it once more
        if (isStillThere && cell.isAgain) box.querySelector('[data-nav="again"]').focus({ preventScroll: true });
        else if (isStillThere) return openCell(row, tag).then(says);
        if (isMarked && isInSight(box)) return;
        tellOf(cell, notDone(cell), { detail: `${row.key}: ${err.message}`, action: leadsTo(cell) });
      },
      // Opens its cell. Its language comes back beside the others, and its string on top of what the list finds.
      async lead(cell) {
        const { key_id, tag } = cell;
        const isShown = () => tag === base.tag || shown.includes(tag);
        if (!isShown() && shown.length < mostShown) {
          await flipLanguage(tag);
          await loading;
        }
        const { namespace, key } = cell.name?.() ?? {};
        const row = byId.get(key_id) ?? (key ? await stringNamed(key, namespace).catch(() => null) : null);
        if (ctx.isLeft || !isShown() || row?.key_id !== key_id) return navigate(placeHref(cell));
        stand(row);
        if (stateOf(row, tag) === "loading") await loadRow(row, [tag]).catch(() => {});
        openCell(row, tag, { top: innerHeight / 3 });
      },
    },
    { signal: ctx.signal },
  );
  // What could not be stored is tried once more when the page is left, and says it when that does not work either.
  ctx.signal.addEventListener(
    "abort",
    () => {
      for (const cell of textsOf(me?.id, slug)) {
        if (!cell.err || cell.isInTrash) continue;
        const row = rowNamed(cell.key_id);
        // somebody stored another text there by now, or nobody saw it on this page
        if (row ? isOutdone(cell, row) : !refusedHere.has(cell)) continue;
        if (isLost(cell.err)) leftBehind(cell);
        else keepSent(cell, sendUnasked(asOfNow(cell)));
      }
    },
    { once: true },
  );

  // A project can have every new text filled by itself, from the memory and by the machine, a moment after it
  // is stored. The machine has something for each gap, so they show that they are about to fill. What the
  // memory has nobody knows before.
  const awaitFill = (row) => {
    if (ctx.signal.aborted) return;
    if (project.auto_mt) waits.add(row.key_id);
    const look = async (last) => {
      const before = Object.fromEntries(shown.map((t) => [t, stateOf(row, t)]));
      try {
        await loadRow(row);
      } catch {
        // the next look asks again
      }
      if (ctx.signal.aborted) return;
      if (last || !shown.some((t) => stateOf(row, t) === "missing")) waits.delete(row.key_id);
      drawFound(row);
      // what came in is there to go on with, unless somebody writes already
      if (open?.row === row) renewOpen();
      if (shown.some((t) => stateOf(row, t) !== before[t])) refreshStatsSoon();
    };
    later(2500, () => look(false));
    later(7000, () => waits.has(row.key_id) && look(true));
  };

  const translateOne = async (row, tag) => {
    const was = stateOf(row, tag);
    let res;
    try {
      // it takes too long to have the next write wait for it, but goes after the ones before
      await quiet(queueOf(slug, row));
      const { namespace, key } = nameOf(row);
      // the memory may have filled it meanwhile, which costs nothing and stays
      res = await api(projectPath(slug, "/translate"), { method: "POST", body: { language: tag, namespace, keys: [key], only_missing: true } });
    } catch (err) {
      if (isPlanLimit(err)) throw err;
      const m = mtErrorMessage(err);
      throw new Error(`${m.title}. ${m.detail}`);
    }
    // what was asked for before this knows nothing of it
    markStored(row, tag);
    await loadRow(row, [tag]);
    if (!res.translated && !textOf(row, tag)) throw new Error(t("strings.noAnswer"));
    changed(row, tag, was);
    return row.translations[tag];
  };

  // Puts right what one check finds in a text, where there is one right answer.
  const fixOne = async (row, tag, { code, fix }, asFound) => {
    const was = stateOf(row, tag);
    const res = await sendAbout(slug, row, (name) => api(projectPath(slug, "/bulk"), { method: "POST", body: { action: "fix", codes: [code], languages: [tag], keys: [name] } }));
    // what was asked for before this knows nothing of it
    markStored(row, tag);
    // said before the text is read again: that can fail, and the way back is there all the same
    if (res.changed) doneMessage(t("strings.fixed"), { detail: checkName(code), slug, action: "fix", operation: res.operation, changed: res.changed });
    else toast(t("strings.nothingToFix"), { type: "info" });
    try {
      await loadRow(row, [tag]);
    } catch (err) {
      if (ctx.signal.aborted) return dataOf(row, tag);
      if (!res.changed) throw err;
      // the finding knows the text without it, unless something else was typed and stored first
      if (!asFound) throw new Error(t("strings.fixedNotLoaded"));
      if (tag === base.tag) row.base_text = fix;
      else row.translations[tag] = { text: fix, state: "translated", mt: 0, updated_at: new Date().toISOString() };
      row.issues = { ...row.issues, [tag]: [] };
      checkSoon(row, [tag]);
    }
    changed(row, tag, was);
    // the translations are checked against the base text
    if (tag === base.tag) checkSoon(row, shown);
    if (open?.row === row && open.tag === tag) open.editor.check(slipsFor(row, tag));
    return dataOf(row, tag);
  };
  const ignoreOne = async (row, tag, finding) => {
    const { text } = dataOf(row, tag);
    const found = row.issues?.[tag] || [];
    const showIssues = (now) => {
      row.issues = { ...row.issues, [tag]: now };
      markStored(row, tag);
      if (!ctx.signal.aborted) drawFound(row);
    };
    showIssues(found.filter((it) => it.code !== finding.code || it.detail !== finding.detail));
    let isGone = false;
    try {
      await ignoreFinding(slug, row, tag, finding);
    } catch (err) {
      // the server names the check when it does not find that in the text any more
      if (err?.status !== 404 || !err.details?.code) {
        if (textOf(row, tag) === text) showIssues(found);
        throw err;
      }
      isGone = true;
    }
    // without this the finding is out of sight all the same
    await loadRow(row, [tag]).catch(() => {});
    if (ctx.signal.aborted) return;
    if (isGone) toast(t("strings.nothingToIgnore"), { type: "info", detail: textOf(row, tag) === text ? "" : t("strings.textChanged") });
    drawFound(row);
    if (open?.row !== row || open.tag !== tag) return;
    renewOpen();
    open.editor.check(slipsFor(row, tag));
  };

  let filling = "";
  const filler = languageFiller({
    slug,
    signal: ctx.signal,
    missing: (tag) => (find(tag) ? coverageParts(find(tag)).missing : null),
    onChange: () => {
      paintCounts();
      // each gap says that something is on its way to it
      if (filling === filler.queue.join()) return;
      filling = filler.queue.join();
      for (const row of rows) if (shown.some((tag) => stateOf(row, tag) === "missing")) undrawn.add(row);
      drawRest();
    },
    onStep: (tag, res) => {
      if (!counted(res)) return;
      const l = find(tag);
      l.translated = (l.translated || 0) + res.translated;
      // what the memory had is nothing that AI wrote
      l.machine = (l.machine || 0) + res.translated - (res.from_memory || 0);
      paintCounts();
      if (res.translated) load("again");
    },
    onStuck: (tag, only) => {
      if (!only || only === ns) find(tag).stuck = true;
    },
    onEnd: async () => {
      await Promise.all([refreshStats(), load("again")]);
      recountChoice();
    },
    show: (how, job) => bulk.show(how, job),
  });

  // ---------- the open cell ----------

  const boxOf = (row, tag) => {
    const line = lineOf(row);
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
  // The same for what goes by what is stored: false when something that was typed is not.
  const settleAll = async () => {
    if (!(await settle())) return false;
    const mine = textsOf(me?.id, slug).filter((cell) => !cell.err);
    // a new key as well: the action names the strings
    await quiet(["string", slug]);
    return mine.every((cell) => !cell.err);
  };
  const dropOpen = () => {
    open.editor.drop();
    open = null;
  };

  // What comes after a string is done: the next gap in the same language after filling one, the next
  // one that waits after approving one, and in the list of what there is to fix the next of those.
  const nextAfter = ({ row, tag, was, flawed }, how) => {
    const filled = was === "missing" && how !== "leave" && how !== "cancel";
    const approved = how === "approve" && was !== "reviewed" && tag !== base.tag;
    const mended = filter === "fix" && flawed && how === "save";
    if (!filled && !approved && !mended) return null;
    const fits = mended ? (r) => slipsFor(r, tag).length > 0 : filled ? (r) => stateOf(r, tag) === "missing" && (tag === base.tag || r.base_text) : (r) => unreviewed(stateOf(r, tag));
    return rows.slice(rows.indexOf(row) + 1).find((r) => fits(r) && !unsaved(r, tag)) || null;
  };

  const closed = (how) => {
    const { row, tag, editor, typed, offered } = open;
    const done = open;
    const { top } = editor.el.getBoundingClientRect();
    // it was seen, and left without being stored
    const given = how === "cancel" ? (typed ?? offered) : typed && unsaved(row, tag);
    // Nobody answered for that text, so the server can have it all the same. What stands in the field is what somebody
    // decided for, so that is stored, and after Escape the page asks which of the two is there.
    if (given?.sent !== undefined && how !== "cancel") store(row, tag, { text: editor.text });
    else {
      letGo(given);
      if (given?.sent !== undefined) loadRow(row, [tag]).then(() => ctx.signal.aborted || drawFound(row), () => {});
    }
    open = null;
    if (ctx.signal.aborted) return;
    const box = boxOf(row, tag);
    const line = lines.get(row.key_id);
    // the language can be gone from the project
    const next = !leaving && find(tag) && writes(tag) && nextAfter(done, how);
    const shut = () => {
      line.classList.remove("is-open");
      line.style.removeProperty("--tracks");
      box.classList.remove("is-open");
      drawn.delete(box);
      paintRow(row);
      drawWaiting();
    };
    const form = forms.get(row);
    // the next one opens where this one stood, and the list moves on by itself
    moved(() => (next || form ? shut() : foldInto(editor.el, shut, () => box.querySelector(".cell") ?? box)));
    holdTab();
    if (leaving) return;
    if (next) openCell(next, tag, { top, part: how === "approve" ? "approve" : "text" });
    else if (how === "leave") return;
    else if (form) form.elements.key.focus({ preventScroll: true });
    else focusOn(row, tag === base.tag ? "text" : tag);
  };

  // `top` is where on the screen it should stand: where it was pressed, or where the one before it
  // stood, so whoever goes from one to the next need not look for it. Of several cells pressed while
  // the one before is still being stored, the last one opens.
  let presses = 0;
  const openCell = async (row, tag, { top = boxOf(row, tag)?.getBoundingClientRect().top, part = "text", thread = "" } = {}) => {
    if (open?.row === row && open.tag === tag) return;
    const mine = ++presses;
    // a text that cannot be stored is kept for whoever typed it
    me ??= await getMe().catch(() => null);
    if (!(await settle()) || ctx.signal.aborted || mine !== presses) return;
    const box = boxOf(row, tag);
    const line = lines.get(row.key_id);
    if (!box || stateOf(row, tag) === "loading") return;
    const isBase = tag === base.tag;
    // whoever may only read there by now does not see it, and closing the cell decides nothing about it
    const lost = writes(tag) ? lostText(row, tag) : null;
    const typed = lost && !isOutdone(lost, row) ? lost : null;
    // it stands beside the text that outdid it
    const offered = typed ? null : lost;
    const editor = stringEditor({
      slug,
      row,
      tag,
      base: base.tag,
      name: langName(find(tag)),
      said: languageName(tag),
      isBase,
      most: seen(row).max_length || 0,
      data: dataOf(row, tag),
      slips: slipsFor(row, tag),
      words: wordsFor(row, tag),
      me,
      mayWrite: writes(tag),
      mayReview: writes(tag, "review"),
      signal: ctx.signal,
      typed: typed && { text: typed.wanted.text, err: typed.err },
      kept: offered?.wanted.text ?? null,
      store: (wanted) => store(row, tag, wanted),
      save: (text, held) => storeFirst(row, tag, text, held),
      fill: isBase ? null : () => translateOne(row, tag),
      fix: (finding, asFound) => fixOne(row, tag, finding, asFound),
      ignore: (finding) => ignoreOne(row, tag, finding),
      recall:
        isBase || !row.base_text
          ? null
          : async (signal) => {
              await new Promise((resolve) => setTimeout(resolve, MEMORY_MS));
              return signal.aborted ? [] : findMatches(slug, row, tag, signal);
            },
      look: async () => {
        const now = await loadRow(row, [base.tag]);
        if (open?.row === row && open.tag === tag) open.editor.check(slipsFor(row, tag));
        return now?.translations[base.tag] || { state: "translated", mt: 0 };
      },
      talk: talk.cell(row, tag, { thread }),
      moved,
      onDone: closed,
    });
    open = { row, tag, was: stateOf(row, tag), flawed: slipsFor(row, tag).length > 0, editor, typed, offered };
    const from = (box.querySelector(".cell") ?? box).getBoundingClientRect();
    moved(() => {
      drawn.delete(box);
      box.replaceChildren(editor.el);
      box.classList.add("is-open");
      line.classList.add("is-open");
      paintRow(row);
      layout();
      editor.start(part);
      if (top !== undefined) window.scrollBy(0, box.getBoundingClientRect().top - top);
      box.scrollIntoView({ block: "nearest" });
    });
    unfold(editor.el, from);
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
    if (open?.row === row) moved(() => paintRow(row));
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
      edits,
      onChange: () => {
        forgetPicture(row);
        if (open?.row === row) showPicture(row);
      },
    });

  // ---------- a new string, and another key for one ----------

  const formMarkup = (row) => html`<form class="newrow in" ${row.key_id || !noStrings() ? html`data-mine` : ""} novalidate aria-label="${row.key_id ? t("strings.edit", { key: row.key }) : t("strings.new")}">
    <label class="field field--block"><span class="field__label">${t("strings.key")}</span><input class="mono" name="key" value="${row.key}" placeholder="home.buy" maxlength="500" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
    ${writesBase ? html`<label class="field field--block"><span class="field__label">${langName(base)}</span><textarea name="text" rows="1" lang="${base.tag}" dir="auto" placeholder="${t("strings.textExample")}" maxlength="100000"></textarea></label>` : ""}
    <button type="submit" class="btn btn--primary btn--lg">${t(row.key_id ? "do.save" : "do.add")}</button>
    <div class="newrow__more">
      <label class="mini-field">${t("word.namespace")}<input name="namespace" value="${row.namespace || "default"}" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
      <div data-tags></div>
      <label class="mini-field">${rich("strings.atMost", {
        input: html`<input name="max_length" value="${row.max_length ?? ""}" placeholder="${t("strings.anyLength")}" maxlength="9" inputmode="numeric" autocomplete="off" aria-label="${t("strings.maxLength")}" />`,
        unit: (words) => html`<span>${words}</span>`,
      })}</label>
      <label class="mini-field mini-field--text">${t("strings.note")}<textarea name="description" rows="1" placeholder="${t("strings.noteHint")}" maxlength="1000"></textarea></label>
      ${row.key_id ? html`<span class="grow"></span><button type="button" class="btn btn--text" data-cancel>${t("do.cancel")}</button>` : ""}
    </div>
    ${errorBox({ box: true })}
  </form>`;

  // What the API refuses about a key, one that is taken above all, is said at its field.
  const atKey = (request) =>
    request.catch((err) => {
      if (err.status === 400 || err.status === 409) err.details = { ...err.details, field: "key" };
      throw err;
    });

  // a new string gets the tags that the list is held to, or it would not be in it
  const filterTags = () => tagged.filter((f) => !f.not && !f.tag.endsWith("*")).map((f) => f.tag);
  // `row` is what it begins with; one without a `key_id` is new. `onSave` gets what is in the form and what was in
  // it at first, and shows that at once. When it is not stored after all the same form comes back, with
  // `refused(err)`. `onClose` runs when it is closed without that.
  const stringForm = ({ row, onSave, onClose }) => {
    const isNew = !row.key_id;
    const form = el(formMarkup(row));
    const { key, namespace, description, max_length } = form.elements;
    // whoever may not write the source language adds strings without a text
    const text = form.elements.text || { value: "" };
    // the one that is there while there are no strings is somebody's once something is in it
    const field = tagField({ tags: row.tags, known: tags.get, quiet: true, onChange: () => (form.dataset.mine = "") });
    form.querySelector("[data-tags]").replaceWith(field.el);
    const oops = form.querySelector(":scope > .oops");
    text.defaultValue = row.base_text || "";
    description.defaultValue = row.description || "";
    const read = () => ({ key: key.value.trim(), text: text.value, namespace: namespace.value.trim() || "default", description: description.value.trim(), max_length: max_length.value.trim() ? parseWholeNumber(max_length.value) : null, tags: field.tags });
    // A field changes some of what it is given, line breaks above all. So an edit is what differs from
    // what the fields held at first, not from what is stored.
    const was = read();
    form.values = read;
    form.typed = (names = ["key", "text", "namespace", "description", "max_length", "tags"]) => {
      const now = read();
      return names.some((name) => (name === "tags" ? !sameTags(now.tags, was.tags) : !Object.is(now[name], was[name])));
    };
    // Puts back what was typed on a visit before, as if it was typed now.
    form.fill = (values) => {
      field.set(values.tags);
      for (const [input, value] of [[key, values.key], [text, values.text], [namespace, values.namespace], [description, values.description], [max_length, values.max_length ?? ""]]) {
        if (input.value === String(value)) continue;
        input.value = value;
        input.dispatchEvent?.(new Event("input", { bubbles: true }));
      }
    };
    // The keyboard goes to the field that is wrong, unless somebody is somewhere else by now.
    form.refused = (err, isHere) => {
      if (isHere) {
        showFormError(form, oops, err);
        if (!form.contains(document.activeElement)) key.focus({ preventScroll: true });
      } else {
        showErrorBox(oops, err);
        form.elements[err.details?.field]?.setAttribute("aria-invalid", "true");
      }
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      showFormError(form, oops, null);
      if (!field.read()) return;
      const values = read();
      // a new string gets its key from its text; one that has a key does not lose it
      if (!values.key && (!isNew || !values.text.trim())) {
        const named = !isNew || !writesBase;
        showFormError(form, oops, fieldError(named ? "key" : "text", t(named ? "strings.needsKey" : "strings.needsText")));
        return;
      }
      if (values.max_length !== null && !(values.max_length >= 1 && values.max_length <= MOST_CHARS)) {
        showFormError(form, oops, fieldError("max_length", t("strings.wrongLength", { n: MOST_CHARS })));
        return;
      }
      // one that comes back comes from there
      form.classList.remove("in");
      dropForm(form);
      onSave(values, was);
    });
    const close = () => {
      dropForm(form);
      onClose();
    };
    form.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      } else if (e.key === "Enter" && !e.shiftKey && !composing(e) && (e.target === text || e.target === description)) {
        // Enter ends a text here as in any other field; a line break takes Shift
        e.preventDefault();
        form.requestSubmit();
      }
    });
    if (isNew && writesBase) {
      text.addEventListener("input", () => {
        key.placeholder = text.value.trim() ? keyFor(text.value) : "home.buy";
      });
    }
    form.querySelector("[data-cancel]")?.addEventListener("click", close);
    return form;
  };
  // What was typed in a form that is refused is kept until it is stored or the form is closed, as { values, over, err }:
  // the page opens with the form again. `row` is the string, null for a new one, and `over` the source text over which
  // another one is typed in it, null when none is. Several of those can wait.
  const formPlace = (row) => [me?.id, slug, projectPath(slug, "/keys"), row?.key_id ?? "new"];
  const formsLeft = (row) => keptText(formPlace(row)) ?? [];
  const keepForm = (row, values, err) => {
    const left = { values, over: null, err: asKept(err) };
    keepText(formPlace(row), [...formsLeft(row), left]);
    return { row, left };
  };
  const refuse = (form, { row, left }, isHere) => {
    form.kept = { row, left };
    form.refused(left.err, isHere);
  };
  const dropForm = (form) => {
    if (!form.kept) return;
    const { row, left } = form.kept;
    form.kept = null;
    const others = formsLeft(row).filter((other) => other !== left);
    if (others.length) keepText(formPlace(row), others);
    else dropText(formPlace(row));
  };
  // one that is still open comes back as it is now
  ctx.signal.addEventListener(
    "abort",
    () => {
      for (const { kept, values, over } of [...forms.values(), ...$("[data-new]").children]) {
        if (!kept) continue;
        Object.assign(kept.left, { values: values(), over: over?.() ?? null });
        keepText(formPlace(kept.row), formsLeft(kept.row));
      }
    },
    { once: true },
  );
  // Its page is left when it is refused: the message leads back to it. Whoever may not store it any more takes its text
  // along instead.
  const formLost = (err, row, values) => {
    const isLost = err.status === 403 || err.status === 404;
    const text = row ? values.description : values.text;
    const copy = { label: t("editor.copyText"), onClick: async () => ((await copyText(text)) ? toast(t("copy.done")) : toast(t("editor.copyFailed"), { type: "error" })) };
    const back = { label: t("do.open"), onClick: () => navigate(stringsHref(slug, row ? { q: nameOf(row).key, open: nameOf(row).namespace } : { new: "1" })) };
    if (!isLost) keepForm(row, values, err);
    toast(t("oops.save"), {
      type: "error",
      detail: `${values.key || keyFor(values.text)}: ${err.message}`,
      error: err,
      duration: 15_000,
      action: isPlanLimit(err) ? null : !isLost ? back : text ? copy : null,
    });
  };

  const openNew = ({ focus = true, left = [] } = {}) => {
    const slot = $("[data-new]");
    const flip = $('[data-action="new"]');
    if (!flip) return;
    const close = () => {
      if (noStrings()) return;
      moved(() => {
        for (const form of slot.children) {
          dropForm(form);
          partWith(form, "fade");
        }
        slot.replaceChildren();
      });
      flip.setAttribute("aria-expanded", "false");
      flip.focus();
    };
    if (slot.firstElementChild && !left.length) return close();
    // The next one begins with the namespace and the tags of the one before.
    const formFor = (like) => {
      const form = stringForm({
        row: like,
        onClose: () => {
          if (slot.children.length === 1) return close();
          form.remove();
          slot.lastElementChild.elements.key.focus();
        },
        onSave: (values) => {
          const next = formFor({ namespace: values.namespace, tags: values.tags });
          next.classList.remove("in");
          form.replaceWith(next);
          // whoever leaves the key to the text goes on with the next text
          next.elements[values.key || !writesBase ? "key" : "text"].focus({ preventScroll: true });
          add(values).catch((err) => {
            if (ctx.isLeft) return formLost(err, null, values);
            const isHere = !open && (document.activeElement === document.body || slot.contains(document.activeElement));
            const last = slot.lastElementChild;
            moved(() =>
              inPlace(() => {
                // it takes the place of one that nothing was typed in
                if (last && !last.typed()) last.remove();
                slot.prepend(form);
              }),
            );
            flip.setAttribute("aria-expanded", "true");
            refuse(form, keepForm(null, values, err), isHere && slot.children.length === 1);
            shake(form);
          });
        },
      });
      return form;
    };
    const some = left.length ? left.map(({ values }) => formFor({ namespace: values.namespace, tags: values.tags })) : [formFor({ namespace: ns, tags: filterTags() })];
    moved(() => slot.replaceChildren(...some));
    left.forEach((one, n) => {
      some[n].fill(one.values);
      refuse(some[n], { row: null, left: one }, false);
    });
    flip.setAttribute("aria-expanded", "true");
    if (focus) some[0].elements.key.focus({ preventScroll: true });
    return some[0];
  };
  // A new string stands in the list at once. Until the server has made it, it has no id, and whatever is pressed
  // on it waits for that (`made`).
  const add = async ({ key, text, namespace, description, max_length, tags: given }) => {
    const row = { key_id: `new ${moment()}`, namespace, key: key || keyFor(text), description: description || null, max_length, tags: given, base_text: text || null, translations: Object.fromEntries(shown.map((t) => [t, null])) };
    row.made = sendAbout(slug, row, () => atKey(addString(slug, { key, text, namespace, ...(description ? { description } : {}), ...(max_length ? { max_length } : {}), ...(given.length ? { tags: given } : {}) })));
    several ||= namespace !== "default";
    // nothing takes it along with the others yet
    beside.add(row);
    putIn(row, 0);
    let made = null;
    try {
      made = await row.made;
    } finally {
      row.made = null;
      beside.delete(row);
      // a list that came in meanwhile can have it already
      if (!ctx.signal.aborted && (!made || byId.has(made.id))) takeOut(row);
    }
    if (given.length) tags.forget();
    const it = byId.get(made.id) ?? row;
    if (it === row) {
      giveId(row, made.id);
      Object.assign(row, { namespace: made.namespace, key: made.key, description: made.description || null, max_length: made.max_length ?? null, tags: made.tags || [] });
    }
    const isStored = !text || store(it, base.tag, { text, held: { text: "", state: "untranslated", mt: 0 } });
    if (ctx.signal.aborted) return;
    drawFound(it);
    if (await isStored) announce(t("strings.added", { key: it.key }));
  };
  // The id that a string gets from the server, in the place of the one that it had here until then.
  const giveId = (row, id) => {
    const line = lines.get(row.key_id);
    byId.delete(row.key_id);
    lines.delete(row.key_id);
    if (place?.id === row.key_id) place.id = id;
    row.key_id = id;
    byId.set(id, row);
    if (!line) return;
    line.dataset.id = id;
    lines.set(id, line);
  };
  // Puts a string into the list at once, and takes one out.
  const putIn = (row, at) => {
    byId.set(row.key_id, row);
    rows.splice(Math.min(at, rows.length), 0, row);
    recount(row, 1);
    inMotion(() => inPlace(paint));
  };
  const takeOut = (row) => {
    if (open?.row === row) dropOpen();
    rows = rows.filter((r) => r !== row);
    byId.delete(row.key_id);
    forgetPicture(row);
    choice.keep();
    recount(row, -1);
    inMotion(() => inPlace(paint));
  };
  // a string was added or deleted
  const recount = (row, n) => {
    if (counted(row)) stats.total_keys = Math.max(0, stats.total_keys + n);
    for (const l of stats.languages) {
      l.total_keys = stats.total_keys;
      if (counted(row)) tally(l, stateOf(row, l.tag), n);
    }
    moves += 1;
    bulk.forget();
    invalidateProject(slug);
    refreshStatsSoon();
    recountChoice();
  };

  const openForm = (row, form) => {
    // a row of a grid holds nothing but cells
    const cell = el(html`<div class="srow__form" role="gridcell"></div>`);
    cell.append(form);
    const line = lineOf(row);
    moved(() => {
      line.classList.add("is-editing");
      line.append(cell);
    });
    forms.set(row, form);
  };
  const closeForm = (row) => {
    const cell = forms.get(row).parentElement;
    forms.delete(row);
    moved(() => {
      partWith(cell, "fade");
      cell.remove();
      lines.get(row.key_id).classList.remove("is-editing");
    });
    focusOn(row, "more");
  };
  const editString = async (row, left = null) => {
    if (!(await settle())) return;
    const line = lineOf(row);
    if (!line || forms.has(row)) return;
    // the source text that the form shows, whatever the page hears of while it is open
    let held = dataOf(row, base.tag);
    const form = stringForm({
      row: seen(row),
      onClose: () => closeForm(row),
      onSave: (now, was) => {
        const body = Object.fromEntries(["key", "namespace", "description", "max_length"].filter((name) => now[name] !== was[name]).map((name) => [name, now[name]]));
        if (!sameTags(now.tags, was.tags)) body.tags = now.tags;
        closeForm(row);
        if (Object.keys(body).length) {
          change(row, body).catch((err) => {
            if (ctx.isLeft || !rows.includes(row) || forms.has(row)) return formLost(err, row, now);
            const isHere = !open && (document.activeElement === document.body || lines.get(row.key_id).contains(document.activeElement));
            inPlace(() => openForm(row, form));
            refuse(form, keepForm(row, now, err), isHere);
            shake(form);
            if (!isInSight(form)) toastError(err, t("oops.save"));
          });
        }
        // a text goes its own way, and shows in its cell what became of it
        if (now.text === was.text) return;
        was.text = now.text;
        form.elements.text.defaultValue = now.text;
        store(row, base.tag, { text: now.text, held });
        held = { ...held, text: now.text };
      },
    });
    form.over = () => (form.typed(["text"]) ? held.text : null);
    openForm(row, form);
    if (left) {
      const { values, over } = left;
      // a text that was sent with it is not typed any more: the form shows what the string has now
      form.fill(over === null ? { ...values, text: form.values().text } : values);
      if (over !== null) held = { ...held, text: over };
      refuse(form, { row, left }, false);
      return;
    }
    form.elements.key.focus({ preventScroll: true });
    line.scrollIntoView({ block: "nearest" });
  };
  // Changes what a string has beside its texts, at once and then on the server.
  const change = async (row, body) => {
    const before = several;
    several ||= Boolean(body.namespace) && body.namespace !== "default";
    // the name that it has until the server says yes, also for a page that shows the new one
    setName(row.key_id, nameOf(row));
    const sent = sendAbout(slug, row, async (name) => {
      const answer = await atKey(api(keyPath(name), { method: "PATCH", body }));
      setName(row.key_id, { ...name, ...body });
      return answer;
    });
    const mine = { body, sent };
    edited.set(row, [...(edited.get(row) ?? []), mine]);
    drawFound(row);
    let made;
    try {
      made = await sent;
      // the tags as the project spells them
      Object.assign(row, body, nameOf(row), { isAhead: false }, body.tags ? { tags: made.tags || body.tags } : {});
      markStored(row, "key");
    } catch (err) {
      several = before;
      throw err;
    } finally {
      const left = edited.get(row).filter((other) => other !== mine);
      if (left.length) edited.set(row, left);
      else edited.delete(row);
      if (!ctx.signal.aborted) drawFound(row);
    }
    if (body.tags) tags.forget();
    if (ctx.signal.aborted) return;
    if (ns && body.namespace) refreshStatsSoon();
    checkSoon(row, list().checked);
  };

  const deleteString = async (row) => {
    if (!(await settle())) return;
    const at = rows.indexOf(row);
    if (at < 0) return;
    const [before] = rows.slice(at - 1, at);
    const { key_id } = row;
    takeOut(row);
    returning.delete(row);
    gone.set(key_id, Infinity);
    const next = rows[Math.min(at, rows.length - 1)];
    if (next) focusOn(next, "more");
    // What was typed in it goes along, and comes back with it: a text that is on its way is stored before, and one that
    // was refused waits here.
    const texts = textsOf(me?.id, slug).filter((cell) => cell.key_id === key_id);
    const sending = texts.filter((cell) => !cell.err);
    const setAside = (is) => texts.forEach((cell) => cell.err && setInTrash(cell, is));
    setAside(true);
    // where it was, also when others came or went meanwhile
    const putBack = () => {
      gone.delete(key_id);
      going.delete(key_id);
      setAside(false);
      if (!ctx.signal.aborted && !byId.has(key_id)) putIn(row, rows.includes(before) ? rows.indexOf(before) + 1 : at);
    };
    let isTakenBack = false;
    const mine = { row };
    const deleted = sendAbout(slug, row, async (name) => {
      const refused = sending.find((cell) => cell.err);
      if (refused) throw refused.err;
      const operation = await deleteNow(row, name);
      // it can have been taken back and deleted once more
      if (going.get(key_id) === mine) {
        going.delete(key_id);
        gone.set(key_id, moment());
      }
      return operation;
    });
    going.set(key_id, Object.assign(mine, { deleted }));
    const dismiss = doneMessage(t("strings.inTrash"), {
      detail: row.key,
      slug,
      action: "delete",
      operation: deleted,
      changed: 1,
      // It is there again with the press. The server does that in the turn of its string: after a delete that is still
      // on its way, and before what is typed in it from now on.
      show: async (_, job) => {
        isTakenBack = true;
        returning.set(row, mine);
        putBack();
        if (!ctx.signal.aborted) focusOn(row, "more");
        try {
          return await sendAbout(slug, row, async () => {
            if (!(await deleted.then(() => true, () => false))) return null;
            return (await deleted) ? job({ step() {} }) : fromTrash(slug, key_id);
          });
        } catch (err) {
          // it is still in the trash, unless the next answer says something else
          setAside(true);
          throw err;
        } finally {
          if (returning.get(row) === mine) returning.delete(row);
        }
      },
      onBack: () => {
        if (ctx.signal.aborted) return;
        const again = byId.get(row.key_id);
        if (again && document.activeElement === document.body) focusOn(again, "more");
      },
    });
    deleted.catch((err) => {
      dismiss();
      // whoever took it back has what was wanted
      if (isTakenBack) return;
      putBack();
      // a text that did not get through says so in its cell
      if (!sending.some((cell) => cell.err === err)) notStored(err, t("bulk.failed.delete"), ctx.signal);
    });
  };
  // Answers with what takes it back, or null when that did not arrive: then the server is asked whether it still has it.
  const deleteNow = async (row, name) => {
    try {
      return (await api(keyPath(name), { method: "DELETE" })).operation;
    } catch (err) {
      if (err.code !== "network" || (await findString(slug, { languages: [base.tag], ...name }, (r) => r.key_id === row.key_id))) throw err;
      return null;
    }
  };

  // ---------- many strings at once ----------

  const bulk = bulkBar({
    slug,
    project,
    signal: ctx.signal,
    choice,
    tags,
    list: { languages: () => stats.languages, shown: () => shown, source: () => list().fixesSource, rows: () => rows, filter: listFilter, paths: () => list().path, more: () => filter !== "fix" && Boolean(cursor), check: () => only },
    settle: settleAll,
    onChoice: () => {
      paintChoice();
      // the bar is gone, and the keyboard with it
      if (!choice.size && (document.activeElement === document.body || bulk.el.contains(document.activeElement))) tabbed?.focus({ preventScroll: true });
    },
    onStep: () => load("again"),
    onDone: (action, sum) => afterMany(action, sum),
  });
  $("[data-dock]").replaceWith(bulk.el);
  // Everything that is chosen may be another number after a change. Without an answer the last one stays,
  // and the next question asks the server again.
  const recountChoice = async () => {
    if (!choice.everything) return;
    await bulk.again().catch(() => {});
    if (!ctx.signal.aborted) paintChoice();
  };
  // The page as it is after an action on many strings, or after one was taken back. Of the choice only
  // what is gone goes with it: what is left of a delete that broke off stays chosen, and so does what
  // somebody chose while it ran.
  const afterMany = async (action, sum = null) => {
    if (ctx.signal.aborted) return;
    if (action === "delete" && sum.whole && sum.turn === choice.turn) {
      if (open && choice.has(open.row) && !open.editor.draft) dropOpen();
      for (const [row, form] of forms) if (choice.has(row) && !form.typed()) forms.delete(row);
      choice.clear();
    }
    bulk.forget();
    tags.forget();
    invalidateProject(slug);
    await Promise.all([refreshStats(), load("again")]);
    if (ctx.signal.aborted) return;
    await recountChoice();
    if (ctx.signal.aborted) return;
    paintChoice();
    if (document.activeElement === document.body) (bulk.el.hidden ? tabbed : bulk.el.querySelector("[data-act]"))?.focus({ preventScroll: true });
  };
  const choose = (row, range) => {
    choice.press(row, range);
    paintChoice();
    if (range) announce(t("strings.chosen", { n: choice.size }));
  };
  const tagsOf = (btn) =>
    openTagFilter(btn, {
      slug,
      tags,
      filter: () => tagged,
      onFilter: (next) => show({ tagged: next }),
      edits,
      onRenamed: (from, to) => {
        if (tagged.some((f) => sameTag(f.tag, from))) show({ tagged: readTags(writeTags(tagged.map((f) => (sameTag(f.tag, from) ? { ...f, tag: to } : f)))) });
        else load("again");
      },
      onTakeOff: (tag, strings) => {
        if (bulk.busy()) return false;
        const off = async () => {
          if (tagged.some((f) => sameTag(f.tag, tag))) await show({ tagged: tagged.filter((f) => !sameTag(f.tag, tag)) });
          bulk.takeOff(tag, strings);
        };
        off();
        return true;
      },
      signal: ctx.signal,
    });

  const rowMenu = (btn, row) =>
    openMenu(btn, {
      align: "end",
      label: t("strings.moreFor", { key: row.key }),
      items: [
        {
          label: t("strings.copyKey"),
          icon: "copy",
          onSelect: async () => {
            if (await copyText(row.key)) toast(t("copy.done"), { detail: row.key });
            else toast(t("editor.copyFailed"), { type: "error" });
          },
        },
        ...(edits ? [{ label: t("do.edit"), icon: "pencil", onSelect: () => editString(row) }] : []),
        { label: t("pictures.title"), icon: "image", onSelect: () => showPictures(row) },
        // it goes to the trash, with a way back in the message: nothing to ask about
        ...(edits ? [{ label: t("do.delete"), icon: "trash", danger: "asks", onSelect: () => deleteString(row) }] : []),
      ],
    });

  // ---------- what is shown ----------

  const keepAddress = () =>
    setQuery({
      q,
      namespace: ns,
      missing: filter === "missing" ? "1" : "",
      state: STATES[filter],
      fix: filter === "fix" ? only || "1" : "",
      comments: filter === "talk" ? "open" : "",
      source: sourceCounts ? "" : "0",
      tag: writeTags(tagged),
      langs: inAddress ? shown.join(",") || base.tag : "",
      open: "",
      thread: "",
      new: "",
    });
  const show = async (next) => {
    if (!(await settle())) return;
    if (next.q !== undefined) q = next.q;
    if (next.filter !== undefined) [filter, only, sourceCounts] = [next.filter, "", true];
    if (next.tagged !== undefined) tagged = next.tagged;
    // another list: what was chosen in the one before is not all in sight any more
    choice.clear();
    bulk.forget();
    paintChoice();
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
    // What this list was a moment ago is there at once, unless something was written since, and what others did
    // meanwhile comes in behind it.
    const { first } = list();
    const wasThere = filter !== "fix" && isKept(first) && !isWrong(first) && !writing();
    const mine = load("new", { kept: wasThere ? "right" : "" });
    await mine;
    if (wasThere && loading === mine && !ctx.signal.aborted) await load("again");
  };
  const searchSoon = debounce(() => show({ q: search.value.trim() }), 200);

  const flipLanguage = async (tag) => {
    const on = shown.includes(tag);
    if (!on && shown.length >= mostShown) {
      toast(t("strings.mostLanguages", { n: mostShown }), { type: "info" });
      return;
    }
    if (!(await settle())) return;
    shown = inOrder(stats, on ? shown.filter((t) => t !== tag) : [...shown, tag], mostShown);
    inAddress = true;
    if (shown.length) setShownLanguages(slug, shown);
    keepAddress();
    if (list().looksAtTexts) choice.clear();
    bulk.forget();
    paintCounts();
    // one whose texts are not here yet comes in with them
    if (shown.every((l) => rows.every((row) => stateOf(row, l) !== "loading"))) inMotion(() => inPlace(paintRows));
    paintChoice();
    // which strings there are to fix is another question in another language
    load(filter === "fix" ? "new" : "again");
  };
  const languagesMenu = (btn) =>
    openMenu(btn, {
      align: "end",
      label: t("strings.languages"),
      search: true,
      searchPlaceholder: t("languages.find"),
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
            if (on && shown.length >= mostShown) {
              toast(t("strings.mostLanguages", { n: mostShown }), { type: "info" });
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
    if (!node && place) node = lineOf(byId.get(place.id))?.querySelector(`[data-nav="${CSS.escape(place.nav)}"]`);
    node ??= grid.querySelector(FIRST);
    if (tabbed && tabbed !== node) tabbed.tabIndex = -1;
    tabbed = node;
    if (node) node.tabIndex = 0;
  };
  const focusOn = (row, nav) => {
    const line = lineOf(row);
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
    if (e.key === " " && e.shiftKey && node?.dataset.nav === "pick") {
      e.preventDefault();
      choose(rowOf(node), true);
      return;
    }
    if (!node || e.altKey || e.metaKey || e.shiftKey) return;
    const all = [...grid.children].filter((line) => !line.classList.contains("is-editing"));
    const line = all.indexOf(node.closest(".srow"));
    const here = [...all[line].querySelectorAll("[data-nav]")];
    const i = here.indexOf(node);
    const inLine = (n) => {
      const other = lineOf(rowOf(all[Math.max(0, Math.min(all.length - 1, n))]));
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

  // a press with Shift takes a range, and marks no text on its way
  grid.addEventListener("mousedown", (e) => e.shiftKey && e.target.closest('[data-nav="pick"]') && e.preventDefault());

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
      if (row?.made) {
        const { nav } = btn.dataset;
        row.made.then(
          () => lines.get(row.key_id)?.querySelector(`[data-nav="${CSS.escape(nav)}"]`)?.click(),
          () => {},
        );
        return;
      }
      switch (btn.dataset.action) {
        case "open":
          openCell(row, btn.closest("[data-tag]").dataset.tag);
          break;
        case "talk":
          openCell(row, base.tag, { part: "talk" });
          break;
        case "save-again": {
          const { tag } = btn.closest("[data-tag]").dataset;
          const cell = unsaved(row, tag);
          if (cell) sendAgain(asOfNow(cell));
          focusOn(row, tag === base.tag ? "text" : tag);
          break;
        }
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
          show({ q: "", filter: "all", ns: "", tagged: [] });
          break;
        case "pick":
          choose(row, e.shiftKey);
          break;
        case "pick-shown":
          choice.flipShown();
          paintChoice();
          announce(choice.size ? t("strings.chosen", { n: choice.size }) : t("strings.chosenNone"));
          break;
        case "tags":
          tagsOf(btn);
          break;
        case "tag": {
          const { name } = btn.dataset;
          const others = tagged.filter((f) => f.not && !sameTag(f.tag, name));
          show({ tagged: btn.getAttribute("aria-pressed") === "true" ? others : [...others, { tag: name, not: false }] });
          break;
        }
        case "tag-off":
          show({ tagged: tagged.filter((f) => !sameTag(f.tag, btn.dataset.name)) });
          search.focus({ preventScroll: true });
          break;
        case "tags-all":
          unfolded.add(row.key_id);
          paintRow(row);
          lines.get(row.key_id).querySelector(".tag:nth-child(4)")?.focus({ preventScroll: true });
          break;
        case "lately":
          openLastActions(btn, { slug, project, signal: ctx.signal });
          break;
        case "namespace":
          show({ ns: row.namespace });
          break;
        case "check-off":
          show({ filter: "fix" });
          search.focus({ preventScroll: true });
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
          filler.run(fillable().filter((l) => !l.stuck && coverageParts(l).missing).map((l) => l.tag), ns);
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
  const resized = new ResizeObserver(([{ contentRect }]) => {
    if (contentRect.width === width) return;
    width = contentRect.width;
    layout();
  });
  resized.observe(ctx.root);
  ctx.signal.addEventListener("abort", () => resized.disconnect(), { once: true });

  ctx.refresh = () => afterMany("undo");
  // app.js has asked again for what the page was drawn from.
  ctx.renew = async () => {
    const [again, figures] = await Promise.all(["", statsPath()].map((path) => read(projectPath(slug, path), { signal: ctx.signal })));
    // rights and languages are all over the page
    if (!isSameProject(project, again)) return false;
    Object.assign(project, { auto_mt: again.auto_mt, memory_fill: again.memory_fill });
    takeStats(figures);
    await loading;
    // another list was read after that
    if (ctx.signal.aborted || !opening || list().first !== opening) return true;
    const isAsItWas = filter !== "fix" && !list().sourceApart && !isWrong(opening) && JSON.stringify(await read(opening, { signal: ctx.signal })) === opened;
    if (!isAsItWas) await load("again", { kept: "right" });
    return true;
  };

  // ---------- the first look ----------

  paintCounts();
  loadGlossary();
  if (ctx.query.get("new") && !noStrings()) openNew();
  // a link that opens a string has its key as the search, spaces around it included, and its namespace here
  const namespace = ctx.query.get("open");
  // whose texts there may be that are not stored
  await isMe;
  // one from the bell or an email names a thread as well: in its language, or on the string as a whole
  const thread = ctx.query.get("thread") || "";
  await load("new", { kept: "any" });
  if (ctx.signal.aborted) return;
  const refused = formsLeft(null);
  if (refused.length) openNew({ focus: false, left: refused });
  for (const row of rows) for (const left of formsLeft(row).slice(-1)) await editString(row, left);
  if (ctx.query.get("new")) $("[data-new] form")?.elements.key.focus({ preventScroll: true });
  if (namespace) {
    let row = await stringNamed(ctx.query.get("q") || "", namespace).catch(() => null);
    if (!row && thread) row = await stringOf(thread).catch(() => null);
    if (ctx.signal.aborted) return;
    if (forms.has(row)) {
      forms.get(row).elements.key.focus({ preventScroll: true });
      lineOf(row).scrollIntoView({ block: "center" });
    } else if (row && thread) openCell(row, shown.find((t) => named.includes(t)) || base.tag, { part: "talk", thread });
    else if (!row && thread) toast(t("strings.gone"), { type: "info" });
    else if (row) openCell(row, list().checked.find((t) => (filter === "fix" ? slipsFor(row, t).length : t !== base.tag && FITS[filter](stateOf(row, t)))) || shown[0] || base.tag);
  }
  keepAddress();
}
