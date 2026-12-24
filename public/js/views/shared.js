// What several project views share: names of languages, the languages to pick from, checks in words,
// filling with machine translation, and loading the project a page is about.
import { api, projectPath, enc } from "../api.js";
import { getProject, ensureListed, invalidateProject } from "../session.js";
import { fmtNumber, fold, html, plural, setHtml, slugify } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langShape } from "../ui/look.js";
import { coverageParts, emptyState } from "../ui/widgets.js";
import { isPlanLimit, planLimitTitle } from "../plans.js";
import { termsIn } from "../terms.js";
import { outcome } from "./undo.js";

// ---------- names ----------

const inEnglish = names("en");

function names(locale) {
  try {
    return new Intl.DisplayNames([locale], { type: "language" });
  } catch {
    return null;
  }
}

// "Vietnamese" for vi; the tag itself when it stands for no known language.
export function languageName(tag) {
  try {
    return inEnglish?.of(tag) || tag;
  } catch {
    return tag;
  }
}

// "Tiếng Việt" for vi: the name as its own readers write it. Without data for the language the
// browser would answer in another one, so that falls back to English.
export function nativeName(tag) {
  try {
    if (!Intl.DisplayNames.supportedLocalesOf([tag]).length) return languageName(tag);
    const name = names(tag)?.of(tag);
    return name && !sameAsTag(name, tag) ? name.replace(/^\p{Ll}/u, (c) => c.toLocaleUpperCase(tag)) : languageName(tag);
  } catch {
    return languageName(tag);
  }
}

export const sameAsTag = (name, tag) => String(name ?? "").trim().toLowerCase() === String(tag ?? "").toLowerCase();

// The name to show for a language. A project's base language is stored with its tag as the name, so
// a name equal to the tag counts as no name and the language's own name stands in. An unknown tag has
// none, and then the tag is the name.
export function langName(l) {
  const stored = String(l?.name ?? "").trim();
  return stored && !sameAsTag(stored, l?.tag) ? stored : nativeName(l?.tag);
}

// ---------- languages to pick from ----------

// The ones people add first come first.
const COMMON_TAGS = [
  "vi", "ja", "es", "de", "fr", "ko", "pt-BR", "id", "th", "it", "zh-Hans", "en", "zh-Hant", "pt", "ru", "ar", "hi", "tr",
  "pl", "nl", "uk", "sv", "da", "nb", "fi", "cs", "el", "he", "hu", "ro", "bg", "bn", "ca", "es-419", "et", "fa", "fil",
  "fr-CA", "en-GB", "hr", "lt", "lv", "ms", "sk", "sl", "sr", "sw", "ta", "ur",
];

export const TAG_RE = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;

const offer = (tag) => ({ tag, name: nativeName(tag), english: languageName(tag) });

// The languages the browser is set to, which are the likeliest ones someone here writes in.
export function ownLanguages() {
  const own = typeof navigator === "undefined" ? [] : navigator.languages || [];
  return [...new Set(own.map((t) => String(t).split("-")[0].toLowerCase()))].filter((t) => TAG_RE.test(t) && COMMON_TAGS.some((c) => c.split("-")[0] === t));
}

// Languages that match what was typed, in English, in the language itself or by tag. A project can
// hold any tag, so one that is on no list is offered too (`typed`): at once when it names a known
// language, else only when nothing listed matches.
export function languageOffers(q = "", { exclude = [], limit = 0, first = [] } = {}) {
  const taken = new Set(exclude.map((t) => t.toLowerCase()));
  const text = fold(q.trim());
  const found = [...new Set([...first, ...COMMON_TAGS])]
    .filter((t) => !taken.has(t.toLowerCase()))
    .map(offer)
    .filter((o) => !text || fold(`${o.name} ${o.english} ${o.tag}`).includes(text));
  const typed = TAG_RE.test(text) ? canonicalTag(q.trim()) : "";
  if (typed && !taken.has(typed.toLowerCase()) && !found.some((o) => o.tag === typed) && (!found.length || languageName(typed) !== typed)) {
    found.push({ ...offer(typed), typed: true });
  }
  // the exact tag wins over names that happen to hold its letters
  found.sort((a, b) => (b.tag.toLowerCase() === text) - (a.tag.toLowerCase() === text));
  return limit ? found.slice(0, limit) : found;
}

function canonicalTag(tag) {
  try {
    return Intl.getCanonicalLocales(tag)[0];
  } catch {
    return "";
  }
}

// A menu of every language, for openMenu(). With `picked` its items are switched on and off.
export function languageMenu({ exclude = [], first = [], picked = null, onPick }) {
  const item = (o) => ({
    label: o.name,
    description: sameAsTag(o.english, o.name) ? "" : o.english,
    keywords: o.tag,
    lead: langShape(o.tag),
    ...(picked ? { type: "checkbox", checked: picked.includes(o.tag) } : {}),
    onSelect: (on) => onPick(o, on),
  });
  return {
    items: languageOffers("", { exclude, first }).map(item),
    search: true,
    searchPlaceholder: "Name or tag",
    other: (text) => {
      const typed = languageOffers(text, { exclude, first }).find((o) => o.typed);
      return typed ? item(typed) : null;
    },
  };
}

// ---------- texts ----------

// {name}, what opens a plural or a select, any other brace, and the placeholders of Android and iOS
// texts, such as %s, %1$d and %@ (the same ones as the checks, worker/qa.ts).
const MARKS =
  /\{\s*[\w.-]+\s*(\}|,\s*(?:plural|select|selectordinal)\s*,)|[{}]|%%|%(?!\([^\s()]+\))(\d+\$)?[-+#0,(]*(?:\d+|\*)?(?:\.\d+)?(?:hh|h|ll|l|q|z|t|j|L)?[@sSdDiuUxXoOfFeEgGcCaApb]/g;

// The text in parts, every second one a hole that the app fills in. The cases of a plural or select
// are words to translate: in {n, plural, one {file} other {files}}, {file} is no hole.
function partsOf(text) {
  const s = String(text ?? "");
  const parts = [];
  const open = []; // for every brace open here, whether it belongs to a plural or select
  let at = 0;
  for (const m of s.matchAll(MARKS)) {
    const [mark, end] = m;
    if (mark === "}") open.pop();
    else if (mark === "{" || (end && end !== "}")) open.push(mark !== "{");
    else if (end ? !open.at(-1) : mark !== "%%" && (m[2] || !/\d/.test(s[m.index - 1] ?? ""))) {
      parts.push(s.slice(at, m.index), mark);
      at = m.index + mark.length;
    }
  }
  return [...parts, s.slice(at)];
}

// A text with its placeholders drawn as the holes they are. `draw` can turn the parts of it into
// markup of their own, such as what a search found; it also gets where in the text the part begins.
export function withHoles(text, draw = (part) => part) {
  let at = 0;
  return partsOf(text).map((part, i) => {
    const drawn = draw(part, at);
    at += part.length;
    return i % 2 ? html`<span class="hole">${drawn}</span>` : html`${drawn}`;
  });
}

export function placeholdersOf(text) {
  const holes = partsOf(text).filter((_, i) => i % 2);
  return [...new Set(holes.map((hole) => hole.replace(/^\{\s*|\s*\}$/g, (brace) => brace.trim())))];
}

// ---------- the glossary in a text ----------

// The words of the glossary that a text holds and that have something to say in this language, as
// { entry, start, end, text }: `text` is what the word is in the translation.
export function wordsIn(text, glossary, tag) {
  return termsIn(text ?? "", glossary)
    .map((hit) => ({ ...hit, text: hit.entry.keep ? hit.entry.term : hit.entry.translations[tag] }))
    .filter((hit) => hit.text);
}

// For withHoles(): marks these words, and lets `draw` do the rest.
export function markWords(words, draw = (part) => part) {
  return (part, at) => {
    const out = [];
    let from = 0;
    for (const word of words) {
      const start = Math.max(word.start - at, from);
      const end = Math.min(word.end - at, part.length);
      if (start >= end) continue;
      out.push(draw(part.slice(from, start)), html`<mark class="term">${draw(part.slice(start, end))}</mark>`);
      from = end;
    }
    return [...out, draw(part.slice(from))];
  };
}

// A key that belongs to the input method: the Enter that settles a word in Japanese or Chinese is no
// Enter of the form. Safari sends that one after the word is settled, and only its old code tells.
export const composing = (e) => e.isComposing || e.keyCode === 229;

// ---------- a string without a key ----------

// Names that Java, Kotlin, Dart or JavaScript keep for themselves: an app with a string called
// `continue` does not build.
const RESERVED = new Set(
  ("abstract as assert async await boolean break byte case catch char class const continue covariant default delete do double dynamic else enum export extends " +
    "extension external factory false final finally float for function get goto hide if implements import in instanceof int interface is late let library long " +
    "mixin native new null object on operator package part private protected public required rethrow return set short show static super switch sync synchronized " +
    "this throw throws transient true try typedef typeof val var void volatile when while with yield").split(" "),
);
const KEY_WORDS = 5;

// "good_morning" for "Good morning": the first words of a text, in letters that every format and
// every app can name a string with.
export function keyFor(text) {
  const words = slugify(String(text ?? "").replace(/\{\s*[\w.-]+\s*,\s*(plural|select|selectordinal)\s*,/g, " "));
  const key = words.split("-", KEY_WORDS).join("_");
  if (!key || /^\d/.test(key)) return key ? `text_${key}` : "text";
  return RESERVED.has(key) ? `${key}_text` : key;
}

// Adds a string and answers with it. One without a `key` gets it from its text, with a number when
// another string has that one.
export async function addString(slug, { key = "", text = "", ...rest }) {
  const own = key || keyFor(text);
  for (let n = 1; ; n++) {
    // where many are the same, as all those without a Latin letter are, any free number will do
    const name = n === 1 ? own : `${own}_${n < 5 ? n : Math.floor(1000 + Math.random() * 9000)}`;
    try {
      return await api(projectPath(slug, "/keys"), { method: "POST", body: { ...rest, key: name } });
    } catch (err) {
      if (key || err?.status !== 409 || n > 12) throw err;
    }
  }
}

// ---------- checks ----------

// What a check found, in two or three words (GET /qa).
export function slipText(issue) {
  const d = String(issue?.detail || "");
  switch (issue?.code) {
    case "missing_placeholder":
      return `${d} missing`;
    case "extra_placeholder":
      return `${d} extra`;
    case "malformed_text":
      return "Broken syntax";
    case "missing_plural_form":
      return `${d} form missing`;
    case "unknown_plural_form":
      return `Unknown form ${d}`;
    case "brace_mismatch":
      return "Braces don’t match";
    case "trailing_space_mismatch":
      return /missing/i.test(d) ? "Space missing at the end" : "Space at the end";
    case "length_outlier": {
      const m = d.match(/(\d+) chars vs source (\d+)/);
      return m ? (Number(m[1]) > Number(m[2]) ? "Much longer" : "Much shorter") : "Odd length";
    }
    default:
      return d || String(issue?.code || "");
  }
}

// Everything the checks find in what a language has so far. A string without a translation is work to
// do, not a slip, so those are left out.
export async function findSlips(slug, tag, signal) {
  const found = [];
  for (let cursor = ""; cursor !== null; ) {
    const page = await api(projectPath(slug, `/qa?language=${enc(tag)}&missing=0&limit=200${cursor ? `&cursor=${enc(cursor)}` : ""}`), { signal });
    found.push(...page.data);
    cursor = page.next_cursor;
  }
  return found;
}

// ---------- filling with machine translation ----------

// A daily limit that is used up. Two of them can stop the machine, with the same code: the characters
// it may translate, and the database rows that any change writes (worker/limits.ts).
function enoughForToday(err) {
  const { metric, scope, limit, resets_at } = err.details || {};
  const resumes = Date.parse(resets_at);
  const time = Number.isFinite(resumes) ? new Date(resumes).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  if (metric === "writes") {
    return { title: "Enough changes for today", detail: `${err.message}${time ? ` That is ${time} your time.` : ""}` };
  }
  const who = scope === "account" ? "This project’s account" : "This server";
  return { title: "Enough AI for today", detail: `${who} has used its ${fmtNumber(limit)} characters.${time ? ` More at ${time}.` : ""}` };
}

export function mtErrorMessage(err) {
  if (isPlanLimit(err)) return { title: planLimitTitle(err), detail: err.message };
  if (err?.code === "quota_exceeded") return enoughForToday(err);
  if (err?.code === "rate_limited") return { title: "Too fast", detail: err.message };
  if (err?.code === "mt_unavailable" || err?.status === 503 || err?.status === 502) {
    return { title: "AI is not answering", detail: "Your strings are unchanged." };
  }
  if (err?.status === 403) return { title: "Not allowed", detail: err.message };
  return { title: "Didn’t fill", detail: err?.message || "Unknown error" };
}

// The model works through one namespace at a time, so this finds the first one, not among `done`,
// with a string to fill: one that is missing here and has a text in the base language.
async function namespaceToFill(slug, tag, done, signal) {
  for (let cursor = ""; ; ) {
    const page = await api(projectPath(slug, `/translations/matrix?languages=${enc(tag)}&missing=1&limit=200${cursor ? `&cursor=${enc(cursor)}` : ""}`), { signal });
    const row = page.data.find((r) => r.base_text && !done.has(r.namespace));
    if (row) return row.namespace;
    if (!page.next_cursor) return null;
    cursor = page.next_cursor;
  }
}

// Waits in short steps, so that stopping does not have to wait it out.
async function pause(ms, keepGoing) {
  for (const until = Date.now() + ms; keepGoing() && Date.now() < until; ) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, until - Date.now())));
  }
}

// Asks the server for something, and waits when it says to: a short rate limit (seconds) is waited
// out, while the daily cap and other errors are thrown. Null when it was stopped meanwhile.
export async function patiently(ask, { going, onWait = () => {} }) {
  for (let waits = 0; going(); ) {
    try {
      return await ask();
    } catch (err) {
      const wait = err?.code === "rate_limited" ? Number(err.details?.retry_after) : NaN;
      if (!(wait > 0 && wait <= 60) || ++waits > 5) throw err;
      onWait(true);
      await pause(wait * 1000, going);
      onWait(false);
    }
  }
  return null;
}

// what POST /translate takes in skip_keys
const MAX_SKIPPED = 1000;

// Fills what is missing in one language, some strings at a time so the page can show it happen; with
// `only` in that namespace alone. `onStep` hears of each answer and `onWait` of a pause the server
// asked for, when it begins and when it is over; `keepGoing` is asked before each request. Resolves
// to how many strings the model had no usable answer for; the error that stops it (no credits, no
// model) is thrown. All of it is one action, which can be taken back as one: `action.operation` names it.
export async function fillLanguage(slug, tag, { missing = 100, only = "", signal, action = {}, onStep = () => {}, onWait = () => {}, keepGoing = () => true } = {}) {
  // a small job moves in small steps; a large one does not call webhooks more often than it must
  const limit = Math.min(100, Math.max(10, Math.ceil(missing / 5)));
  const going = () => keepGoing() && !signal?.aborted;
  const done = new Set();
  let failed = 0;
  while (going()) {
    const namespace = only || (await namespaceToFill(slug, tag, done, signal));
    if (namespace === null || done.has(namespace)) break;
    done.add(namespace);
    // the strings that failed: they stay missing, and would take the places of the ones after them
    const skip = [];
    let stopped = false;
    let left = Infinity;
    while (skip.length <= MAX_SKIPPED) {
      let res;
      try {
        const body = { language: tag, namespace, limit, skip_keys: skip, ...(action.operation ? { operation: action.operation } : {}) };
        res = await patiently(() => api(projectPath(slug, "/translate"), { method: "POST", body, signal }), { going, onWait });
      } catch (err) {
        // one string can be too much for the model; when it fails at the next one too, it is down
        const key = err?.code === "mt_unavailable" && err.details?.key;
        if (!key || stopped) throw err;
        stopped = true;
        skip.push(key);
        continue;
      }
      if (!res) break;
      stopped = false;
      action.operation = res.operation || action.operation;
      skip.push(...res.failed_keys);
      onStep(res);
      // an answer with nothing done says that nothing can be, unless another call did the same strings
      if (!res.remaining_missing || !(res.translated || res.failed_keys.length || res.remaining_missing < left)) break;
      left = res.remaining_missing;
    }
    failed += skip.length;
  }
  return failed;
}

// Fills the gaps of several languages, one after the other, in one namespace or in all of them.
// `queue` holds the languages still to do, the first of them at work; `mode` is "run" while it goes
// on, "stopping" while the last request is still being answered, and "" when there is nothing to do;
// `waiting` is true during a pause the server asked for. `missing(tag)` counts what a language misses
// and is null for one that is not in the project any more; `onStep` hears of every answer, `onChange`
// of every move, `onStuck` of a language that still misses strings after its turn (no text in the
// base language, or none the model can do) and of the namespace it was filled in, and `onEnd` of the
// end, once a message has said what was filled, with a way back, which `show` can show (undo.js). That
// message comes on any page: when this one is left, the request on its way is still answered.
export function languageFiller({ slug, signal, missing, onStep, onChange, onStuck, onEnd, show }) {
  const queue = [];
  const within = new Map();
  let working = false;
  let stopping = false;
  let waiting = false;
  const run = async (tags, namespace = "") => {
    for (const tag of tags) {
      if (queue.includes(tag)) continue;
      queue.push(tag);
      within.set(tag, namespace);
    }
    onChange();
    if (working || !queue.length) return;
    working = true;
    let failed = 0;
    const action = {};
    const sum = { changed: 0, stopped: false, error: null };
    while (queue.length) {
      const tag = queue[0];
      const only = within.get(tag);
      try {
        failed += await fillLanguage(slug, tag, {
          missing: missing(tag) ?? 0,
          only,
          action,
          keepGoing: () => !stopping && !signal.aborted,
          onStep: (res) => {
            sum.changed += res.translated;
            if (!signal.aborted && missing(tag) !== null) onStep(tag, res);
          },
          onWait: (on) => {
            waiting = on;
            if (!signal.aborted) onChange();
          },
        });
        if (!stopping && !signal.aborted && missing(tag)) onStuck(tag, only);
      } catch (err) {
        // a language that was removed meanwhile has nothing left to fill
        if (missing(tag) !== null) {
          sum.error = err;
          // what stopped this one would stop the others too
          queue.length = 1;
        }
      }
      sum.stopped ||= stopping || signal.aborted;
      if (signal.aborted) break;
      queue.shift();
      stopping = false;
      onChange();
    }
    working = false;
    if (sum.changed) invalidateProject(slug);
    // of a page that was left only what it did is still news
    if (signal.aborted && !sum.error?.told) sum.error = null;
    if (sum.changed || !signal.aborted) {
      outcome({ ...sum, operation: action.operation }, { slug, action: "translate", detail: failed ? `${plural(failed, "text stays", "texts stay")} missing, as the AI had no answer` : "", show });
    }
    if (!signal.aborted) await onEnd();
  };
  return {
    queue,
    run,
    get mode() {
      if (!queue.length) return "";
      return stopping ? "stopping" : "run";
    },
    get waiting() {
      return waiting;
    },
    // The request on its way is still answered; no other one is made. A language asked for after this
    // is filled as usual.
    stop() {
      if (!queue.length) return;
      stopping = true;
      queue.length = 1;
      onChange();
    },
  };
}

// The loud button that fills every gap of `langs` (the figures of GET /stats): what it does now, and
// how it looks. A language marked `stuck` has gaps the machine cannot fill. `mode` is the filler's.
export function fillAllState(langs, mode = "") {
  if (mode) return { mode, text: mode === "stopping" ? "Stopping" : "Stop" };
  const missing = langs.reduce((n, l) => n + (l.stuck ? 0 : coverageParts(l).missing), 0);
  if (missing) return { mode: "fill", text: `Fill ${fmtNumber(missing)} missing` };
  return langs.some((l) => coverageParts(l).missing) ? { mode: "none", text: "" } : { mode: "done", text: "Nothing missing" };
}

export function fillAllMarkup(next) {
  const text = html`<span data-text>${next.text}</span>`;
  if (next.mode === "fill") return html`<button type="button" class="btn btn--primary btn--lg" data-action="fill-all">${icon("sparkle")}${text}</button>`;
  if (next.mode === "run") return html`<button type="button" class="btn btn--lg" data-action="stop"><span class="spinner" aria-hidden="true"></span>${text}</button>`;
  if (next.mode === "stopping") return html`<button type="button" class="btn btn--lg" aria-disabled="true" aria-busy="true"><span class="spinner" aria-hidden="true"></span>${text}</button>`;
  return next.mode === "done" ? html`<p class="chip chip--big chip--good">${icon("check")}${text}</p>` : text;
}

// A control that says how far something is. While `mode` stays the same only its text changes; another
// mode replaces it, and takes the focus along when the old one had it.
export function swapControl(slot, next, markup) {
  if (slot.dataset.next === next.mode) {
    const text = slot.querySelector("[data-text]");
    if (text && text.textContent !== next.text) text.textContent = next.text;
    return;
  }
  const focused = slot.contains(document.activeElement);
  slot.dataset.next = next.mode;
  setHtml(slot, markup(next));
  if (focused) slot.querySelector("a, button")?.focus({ preventScroll: true });
}

// ---------- the project of a page ----------

export function notFoundProject() {
  return emptyState({
    page: true,
    icon: "search",
    palette: "violet",
    title: "Nothing here",
    text: "It is gone, or not shared with you.",
    actions: html`<a class="btn btn--lang btn--lg" href="#/projects">Projects</a>`,
  });
}

// The project in the page's address and whatever else it needs (paths below the project), asked for
// side by side. Null once the page is left, or after showing that there is no such project.
export async function openProject(ctx, ...paths) {
  const { slug } = ctx.params;
  try {
    const [project, rest] = await Promise.all([
      getProject(slug, { force: true }),
      ensureListed(slug).then(() => Promise.all(paths.map((p) => api(projectPath(slug, p), { signal: ctx.signal })))),
    ]);
    return ctx.signal.aborted ? null : [project, ...rest];
  } catch (e) {
    if (e?.status !== 404) throw e;
    if (!ctx.signal.aborted) {
      ctx.setTitle("Nothing here");
      setHtml(ctx.root, notFoundProject());
    }
    return null;
  }
}

// The address of the strings page with some of its filters set. `open` opens the string whose key is
// `q`, in the namespace it names.
export function stringsHref(slug, params = {}) {
  const qs = Object.entries(params)
    .filter(([, v]) => v !== "" && v !== null && v !== undefined && v !== false)
    .map(([k, v]) => `${k}=${enc(v === true ? "1" : v)}`)
    .join("&");
  return `#/p/${enc(slug)}/translations${qs ? `?${qs}` : ""}`;
}

// ---------- examples ----------

// What the lines on Connect and the calls of the API page are filled with: the project chosen, the
// language that is furthest along and a string it has. Without a project they name an example.
export async function exampleFacts(project, signal) {
  if (!project) return { slug: "my-app", lang: "vi", key: "home.title", text: "Welcome", namespace: "default", call: "/v1/projects" };
  const base = project.languages.find((l) => l.is_base)?.tag || "en";
  const [stats, first] = await Promise.all([
    api(projectPath(project.slug, "/stats"), { signal }).catch(() => null),
    api(projectPath(project.slug, `/translations/matrix?limit=1&languages=${enc(base)}`), { signal }).then((r) => r.data[0], () => null),
  ]);
  const others = (stats?.languages || project.languages).filter((l) => l.tag !== base).sort((a, b) => (b.translated || 0) - (a.translated || 0));
  const lang = others[0]?.tag || base;
  return {
    slug: project.slug,
    lang,
    key: first?.key || "home.title",
    text: first?.base_text || "Welcome",
    namespace: first?.namespace || "default",
    // a language without a text yet would answer {}
    call: `/v1/projects/${enc(project.slug)}/export?language=${enc(others[0]?.translated ? lang : base)}&format=flat-json`,
  };
}
