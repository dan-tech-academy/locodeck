// What several project views share: names of languages, the languages to pick from, checks in words,
// filling with machine translation, and loading the project a page is about.
import { api, projectPath, enc } from "../api.js";
import { getProject, ensureListed, invalidateProject } from "../session.js";
import { fmtNumber, fold, html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langShape } from "../ui/look.js";
import { toast } from "../ui/toast.js";
import { coverageParts, emptyState } from "../ui/widgets.js";
import { isPlanLimit, planLimitTitle } from "../plans.js";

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

// A text with its {placeholders} drawn as the holes they are. `draw` can turn the parts of it into
// markup of their own, such as what a search found.
export function withHoles(text, draw = (part) => part) {
  return String(text ?? "")
    .split(/(\{\s*[\w.-]+\s*\})/g)
    .map((part, i) => (i % 2 ? html`<span class="hole">${draw(part)}</span>` : html`${draw(part)}`));
}

export function placeholdersOf(text) {
  const found = new Set();
  for (const m of String(text || "").matchAll(/\{\s*([\w.]+)\s*\}/g)) found.add(`{${m[1]}}`);
  return [...found];
}

// What a check found, in two or three words (GET /qa).
export function slipText(issue) {
  const d = String(issue?.detail || "");
  switch (issue?.code) {
    case "missing_placeholder":
      return `${d} missing`;
    case "extra_placeholder":
      return `${d} extra`;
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

export function mtErrorMessage(err) {
  if (isPlanLimit(err)) return { title: planLimitTitle(err), detail: err.message };
  if (err?.code === "quota_exceeded") {
    const resumes = Date.parse(err.details?.resets_at);
    const local = Number.isFinite(resumes)
      ? ` That is ${new Date(resumes).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} your time.`
      : "";
    // details.scope marks the daily write budget, which pauses every change, not only this one
    return { title: err.details?.scope ? "Enough changes for today" : "Enough AI for today", detail: `${err.message}${local}` };
  }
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

// Fills what is missing in one language, some strings at a time so the page can show it happen.
// `onStep` hears of each answer; `keepGoing` is asked before each request. Resolves to
// { translated, failed }; the error that stops it (no credits, no model) is thrown with `translated`.
export async function fillLanguage(slug, tag, { missing = 100, signal, onStep = () => {}, keepGoing = () => true } = {}) {
  // a small job moves in small steps; a large one does not call webhooks more often than it must
  const limit = Math.min(100, Math.max(10, Math.ceil(missing / 5)));
  const done = new Set();
  let translated = 0;
  let failed = 0;
  try {
    while (keepGoing()) {
      const namespace = await namespaceToFill(slug, tag, done, signal);
      if (namespace === null) break;
      done.add(namespace);
      for (let waits = 0; keepGoing(); ) {
        let res;
        try {
          res = await api(projectPath(slug, "/translate"), { method: "POST", body: { language: tag, namespace, limit }, signal });
          waits = 0;
        } catch (err) {
          // a short rate limit (seconds) is waited out; the daily cap and other errors stop the run
          const wait = err?.code === "rate_limited" ? Number(err.details?.retry_after) : NaN;
          if (!(wait > 0 && wait <= 60) || ++waits > 5) throw err;
          await new Promise((resolve) => setTimeout(resolve, wait * 1000));
          continue;
        }
        translated += res.translated;
        failed += res.failed_keys?.length || 0;
        onStep(res);
        if (!res.remaining_missing || !res.translated) break;
      }
    }
  } catch (err) {
    if (err && typeof err === "object") err.translated = translated;
    throw err;
  }
  return { translated, failed };
}

// Fills the gaps of several languages, one after the other. `queue` holds the languages still to do,
// the first of them at work. `missing(tag)` counts what a language misses; `onStep` hears of every
// answer, `onChange` of every move in the queue, `onStuck` of a language that still misses strings
// after its turn (no text in the base language, or none the model can do), and `onEnd` of the end.
export function languageFiller({ slug, signal, missing, onStep, onChange, onStuck, onEnd }) {
  const queue = [];
  let stopped = false;
  const run = async (tags) => {
    const running = queue.length > 0;
    queue.push(...tags.filter((t) => !queue.includes(t)));
    onChange();
    if (running) return;
    stopped = false;
    let failed = 0;
    while (queue.length && !stopped && !signal.aborted) {
      const tag = queue[0];
      try {
        const done = await fillLanguage(slug, tag, { missing: missing(tag), signal, keepGoing: () => !stopped, onStep: (res) => onStep(tag, res) });
        failed += done.failed;
        if (!stopped && missing(tag)) onStuck(tag);
      } catch (err) {
        if (signal.aborted || err?.name === "AbortError") return;
        const m = mtErrorMessage(err);
        toast(m.title, { type: "error", detail: m.detail, error: err });
        stopped = true;
      }
      queue.shift();
    }
    queue.length = 0;
    if (signal.aborted) return;
    if (failed) toast(`${fmtNumber(failed)} ${failed === 1 ? "string stays" : "strings stay"} missing`, { type: "info", detail: "The AI had no answer for them." });
    invalidateProject(slug);
    await onEnd();
  };
  return {
    queue,
    run,
    stop() {
      stopped = true;
    },
  };
}

// The loud button that fills every gap of `langs` (the figures of GET /stats): what it does now, and
// how it looks. A language marked `stuck` has gaps the machine cannot fill.
export function fillAllState(langs, running) {
  if (running) return { mode: "run", text: "Stop" };
  const missing = langs.reduce((n, l) => n + (l.stuck ? 0 : coverageParts(l).missing), 0);
  if (missing) return { mode: "fill", text: `Fill ${fmtNumber(missing)} missing` };
  return langs.some((l) => coverageParts(l).missing) ? { mode: "none", text: "" } : { mode: "done", text: "Nothing missing" };
}

export function fillAllMarkup(next) {
  const text = html`<span data-text>${next.text}</span>`;
  if (next.mode === "fill") return html`<button type="button" class="btn btn--primary btn--lg" data-action="fill-all">${icon("sparkle")}${text}</button>`;
  if (next.mode === "run") return html`<button type="button" class="btn btn--lg" data-action="stop"><span class="spinner" aria-hidden="true"></span>${text}</button>`;
  return next.mode === "done" ? html`<p class="chip chip--big chip--good">${icon("check")}${text}</p>` : text;
}

// A control that says how far something is. While `mode` stays the same only its text changes; another
// mode replaces it, and takes the focus along when the old one had it.
export function swapControl(slot, next, markup) {
  if (slot.dataset.next === next.mode) {
    const text = slot.querySelector("[data-text]");
    if (text.textContent !== next.text) text.textContent = next.text;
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

// The address of the strings page with some of its filters set.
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
