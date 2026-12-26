// A file on its way in: what its name and the server say of it, which stands there and can be changed before
// anything is written, and then the import, language by language and part by part.
import { api, projectPath } from "../api.js";
import { said } from "../errors.js";
import { listOf, t } from "../i18n.js";
import { invalidateProject } from "../session.js";
import { html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { enter, play } from "../ui/motion.js";
import { chip } from "../ui/widgets.js";
import { FORMATS, formatButton, formatMenu, formatOf } from "./formats.js";
import { langName, patiently } from "./shared.js";

const SHOWN_LEFT_OUT = 100;
const MAX_BYTES = 10 * 1024 * 1024;

export const fileInput = html`<input type="file" class="sr-only" tabindex="-1" aria-hidden="true" accept="${[...new Set(FORMATS.map((f) => `.${f.ext}`)), ".yml", ".pot"].join()},application/json,text/csv" data-chooser />`;

/** The formats in a few words, for the place where a file is dropped. */
export const KINDS = ["JSON", "YAML", "Excel", "CSV", "PO", "XLIFF", "Android", "iOS", "Flutter", "Java", ".NET"];

// ---------- its language, by its name ----------

// A dot or path segment that is a locale and nothing else: a language with a script and region
// written as such (en_US, zh-Hant-TW, es-419), or all in lower case after a two-letter language
// (pt-br, zh-hant-tw). app_en is a name with a language in it, not a locale, and so is app_FR: a
// locale starts with a language (see isLanguage).
const LOCALE_SEGMENT = [/^[a-zA-Z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/, /^[a-z]{2}(-[a-z]{4})?(-([a-z]{2}|\d{3}))?$/];
// a part written as a region or script, not as a language
const SUBTAG = /^([A-Z]{2}|\d{3}|[A-Z][a-z]{3})$/;
let languageNames = null;
try {
  languageNames = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
} catch {
  // no language names: three-letter languages are then only the project's own
}
// Whether a part of a name can be a language before a region or script: any two letters (en_US,
// de_CH), or three letters that name a language the browser knows (fil_PH) or one of the project's
// own. Short words that are no language (app, web, ios) are not, so in app_FR the FR is French.
function isLanguage(part, projectLanguages) {
  if (!/^[a-z]{2,3}$/i.test(part)) return false;
  if (part.length === 2 || projectLanguages.has(part.toLowerCase())) return true;
  try {
    return !!languageNames?.of(part);
  } catch {
    return false;
  }
}

// Languages whose codes are English words as well: product-id.json is not Indonesian, nor got-it.json Italian.
const WORDS = new Set(["am", "an", "as", "be", "he", "hi", "id", "in", "io", "is", "it", "lo", "my", "no", "om", "or", "os", "pa", "so", "to"]);
// These name their language at the end, after an underscore: app_id.arb, messages_id.properties
const ENDS_IN_LANGUAGE = /_[a-z]{2}\.(?:arb|pot?|properties)$/i;

// The project language a file name names, or null. Exact first: a dot or path segment that is a
// project tag, from the end, so en_US.fr.po is French. Then, from the end again, a locale segment
// falls back toward its language and never to its region or script: de_CH.json is German, not
// Chamorro, and en-CA.json is not Catalan. In other segments (messages_fr, app_en_GB) a run of "_"
// or "-" separated parts starts at a language, left to right, and is tried longest first, so
// app_en_GB.json picks en-GB over en; a region or script after a language starts no run. A part that is an
// English word too says nothing beside other words.
const segmentsOf = (name) =>
  name
    .replace(/\.[^.]+$/, "")
    .split(/[./\\]/)
    .filter(Boolean)
    .reverse()
    .map((segment) => segment.split(/[_-]/).filter(Boolean));

export function detectLanguage(name, tags) {
  const byLower = new Map(tags.map((t) => [t.toLowerCase(), t]));
  const tagOf = (parts) => byLower.get(parts.join("-").toLowerCase());
  const projectLanguages = new Set(tags.map((t) => t.split("-")[0].toLowerCase()));
  const segments = segmentsOf(name);
  for (const parts of segments) {
    const tag = tagOf(parts);
    if (tag) return tag;
  }
  for (const parts of segments) {
    const locale = isLanguage(parts[0], projectLanguages) && LOCALE_SEGMENT.some((re) => re.test(parts.join("-")));
    const subtag = parts.map(() => false);
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) subtag[i] = locale || (SUBTAG.test(parts[i]) && (subtag[i - 1] || isLanguage(parts[i - 1], projectLanguages)));
      if (subtag[i]) continue;
      const word = !locale && parts.length > 1 && WORDS.has(parts[i].toLowerCase()) && !(i < parts.length - 1 && SUBTAG.test(parts[i + 1]));
      if (word && !(i === parts.length - 1 && ENDS_IN_LANGUAGE.test(name))) continue;
      for (let end = parts.length; end > i; end--) {
        const tag = tagOf(parts.slice(i, end));
        if (tag) return tag;
      }
    }
  }
  return null;
}

// a segment that is a locale of any language or ends in one (ka, zh_TW, app_zh_Hant), and the lower
// case that people write for the languages they split by region (to-do.json is not Tongan)
const ENDS_IN_LOCALE = /(?:^|-)([a-z]{2}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?)$/;
const LOWER_LOCALE = /^(?:en|es|fr|pt|zh)-[a-z]{2}$/;
// The language that a file name names whatever the project has, as a tag, or null: any language that
// stands there as a locale, or one of `common` where detectLanguage finds it. A code that is an English
// word counts only alone, as in id.json, or where files are named that way: sign-in.json is English.
export function languageInName(name, common) {
  for (const parts of segmentsOf(name)) {
    const segment = parts.join("-");
    const tag = LOWER_LOCALE.test(segment) ? segment : ENDS_IN_LOCALE.exec(segment)?.[1];
    const word = WORDS.has(tag) && segment !== tag && !ENDS_IN_LANGUAGE.test(name);
    if (tag && !word && languageNames?.of(tag.slice(0, 2))) return Intl.getCanonicalLocales(tag)[0];
  }
  return detectLanguage(name, common);
}

// ---------- what is in it ----------

async function bytesOf(file) {
  if (file.size > MAX_BYTES) throw new Error(t("fileIn.tooLarge", { name: file.name }));
  try {
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    // the browser keeps the place of a file, and not what was in it
    throw new Error(t("fileIn.unreadable", { name: file.name }));
  }
}

/** Text files are UTF-8, but Xcode long wrote .strings files in UTF-16, which starts with a mark. */
export async function textOf(file) {
  const bytes = await bytesOf(file);
  const mark = `${bytes[0]} ${bytes[1]}`;
  try {
    return new TextDecoder({ "255 254": "utf-16le", "254 255": "utf-16be" }[mark] || "utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(t("fileIn.notUtf8", { name: file.name }));
  }
}

function base64(bytes) {
  let binary = "";
  // a call takes only so many arguments
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

const extensionOf = (name) => /\.([^./\\]+)$/.exec(name)?.[1].toLowerCase() || "";
// What the name alone says, until the server has looked: whether it is bytes, and how many languages it can hold.
const byName = (name) => FORMATS.find((f) => f.ext === extensionOf(name)) || formatOf("");

/** A file as the import takes it: the bytes in base64, JSON as what it holds, and anything else as its text. */
async function dataOf(file, format) {
  const { bytes, ext } = format ? formatOf(format) : byName(file.name);
  if (bytes) return base64(await bytesOf(file));
  const text = await textOf(file);
  if (ext !== "json") return text;
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(t("fileIn.notJson", { name: file.name }));
  }
}

/**
 * Asks the server what a file is, and writes nothing. `language` is the one a file with a single language
 * goes into; the answer is about that one. Without a `format` the server tells it from the name and the
 * content. Resolves to { format, languages, total, counts }: `languages` are those that a table or a String
 * Catalog names, as { tag, language }, and null for any other file.
 */
export async function lookInto(slug, file, { format = "", language, namespace = "default", createKeys = true, signal } = {}) {
  const { many } = format ? formatOf(format) : byName(file.name);
  const data = await dataOf(file, format);
  const ask = (withLanguage) => {
    const body = { dry_run: true, ...(format ? { format } : { file_name: file.name }), ...(withLanguage ? { language } : {}), namespace, offset: 0, ...(createKeys ? {} : { create_keys: false }), data };
    return patiently(() => api(projectPath(slug, "/import"), { method: "POST", body, signal }), { going: () => !signal?.aborted });
  };
  let res = await ask(!many);
  if (!res) return null;
  const languages = res.file_languages?.length ? res.file_languages : null;
  // a table with one column of texts names no language, so it is looked at like any other file
  if (many && !languages) res = (await ask(true)) || res;
  const all = !languages && !(res.next_offset ?? null) && res.inserted !== undefined;
  return {
    format: res.format || format,
    languages,
    total: res.total_entries,
    counts: all ? { inserted: res.inserted, updated: res.updated, skipped: res.skipped || 0 } : null,
  };
}

/**
 * Puts a file into the languages `tags`, one after another and in parts, as a request takes 2,000 strings.
 * Resolves to what the project got from it, or to null when `going` said to stop. Strings that the project
 * does not have are added with `createKeys` and counted in `skipped` without it. `onStep` hears how much of
 * it is in, from 0 to 1, where `total` says how many strings the file has.
 */
export async function importFile(slug, file, { format, tags, namespace = "default", createKeys = true, total = 0, going, onStep = () => {} }) {
  const data = await dataOf(file, format);
  const sum = { languages: tags.length, total_entries: 0, inserted: 0, updated: 0, unchanged: 0, created_keys: 0, left_out: [] };
  // more than one part can name what stayed out of the whole file
  const named = new Set();
  for (const [i, language] of tags.entries()) {
    const own = { in: 0, skipped: 0 };
    for (let offset = 0; offset !== null; ) {
      const body = { namespace, format, language, offset, ...(createKeys ? {} : { create_keys: false }), data };
      const res = await patiently(() => api(projectPath(slug, "/import"), { method: "POST", body }), { going });
      invalidateProject(slug);
      if (!res || !going()) return null;
      for (const n of ["inserted", "updated", "unchanged", "created_keys"]) sum[n] += res[n];
      own.in += res.inserted + res.updated + res.unchanged;
      own.skipped += res.skipped || 0;
      for (const x of res.left_out || []) {
        const id = JSON.stringify([language, x.key, x.reason]);
        if (!named.has(id)) sum.left_out.push(x);
        named.add(id);
      }
      const next = res.next_offset ?? null;
      // the place where it goes on is always a later one
      offset = next > offset ? next : null;
      onStep((i + (offset === null ? 1 : Math.min(1, offset / (total || Infinity)))) / tags.length);
    }
    sum.total_entries = Math.max(sum.total_entries, own.in);
    if (own.skipped) sum.skipped = Math.max(sum.skipped || 0, own.skipped);
  }
  return sum;
}

// ---------- in words ----------

// What a file has that the other side has no place for, and why.
export const leftOutNote = (list) =>
  list.length
    ? html`<details class="left"><summary class="chip chip--warn">${icon("alert-triangle")}${t("fileIn.leftOut.n", { n: list.length })}</summary><ul tabindex="0" aria-label="${t("fileIn.leftOut")}">${list
        .slice(0, SHOWN_LEFT_OUT)
        .map((x) => html`<li><b>${x.key}</b><span>${said(x.reason)}</span></li>`)}${list.length > SHOWN_LEFT_OUT ? html`<li>${t("fileIn.more", { n: list.length - SHOWN_LEFT_OUT })}</li>` : ""}</ul></details>`
    : "";

// Says which languages of a file stay out: the project does not have them, or they are among those that
// this person may not write (`shut`).
export const staysOut = (tags, shut) =>
  t(tags.some((tag) => shut.some((l) => l.tag.toLowerCase() === tag.toLowerCase())) ? "fileIn.staysOut" : "fileIn.notInProject", { languages: listOf(tags.map((tag) => langName({ tag })), "unit") });

// ---------- on the page ----------

/** A file goes into its `place` from where it was dropped, or just comes in when it was chosen. */
export function land(place, drop) {
  if (!drop) return enter(place, "pop");
  const at = place.getBoundingClientRect();
  const [x, y] = [drop.clientX - at.left - at.width / 2, drop.clientY - at.top - at.height / 2];
  return play(place, [{ transform: `translate(${x}px, ${y}px) scale(0.3)` }, { transform: "none" }], { time: "page" });
}

/** Draws `box` anew with its water where that stood, from where it goes on to its new height. */
export function pour(box, markup) {
  const from = box.querySelector(".wave")?.style.getPropertyValue("--level");
  setHtml(box, markup);
  const water = box.querySelector(".wave")?.style;
  if (!from || !water) return;
  const to = water.getPropertyValue("--level");
  water.setProperty("--level", from);
  // a layout in between, so that it moves
  void box.offsetWidth;
  water.setProperty("--level", to);
}

// ---------- before anything is written ----------

/**
 * What is known of a file that was given, and what somebody makes of it: its format, and the languages it goes
 * into. `mine` are the project's languages that they may write and `shut` the others; `offer(name)` can add one
 * that the project does not have yet, for a file named after it. `paint()` draws the page again. The page has
 * [data-look], which show() fills, and hands over the presses in it.
 */
export function fileLook({ slug, mine, shut = [], offer = () => null, namespace = () => "default", createKeys = true, signal, paint }) {
  let at = null;
  let turn = 0;
  // the one it was offered for is one of the project's once a file went into it
  const fresh = () => (at.fresh && !mine().some((l) => l.tag === at.fresh.tag) ? at.fresh : null);
  const offered = () => (fresh() ? [fresh(), ...mine()] : mine());
  const nameOf = (tag) => langName(offered().find((l) => l.tag === tag) || { tag });

  const ask = async () => {
    const [now, asked] = [at, ++turn];
    const late = () => now !== at || asked !== turn || signal.aborted;
    Object.assign(now, { busy: true, error: null });
    paint();
    const inProject = mine().some((l) => l.tag === now.to);
    try {
      const says = await lookInto(slug, now.file, { format: now.picked, language: inProject ? now.to : mine()[0].tag, namespace: namespace(), createKeys, signal });
      if (!says || late()) return;
      const known = (says.languages || []).filter((l) => l.language && mine().some((m) => m.tag === l.language)).map((l) => l.language);
      const others = (says.languages || []).filter((l) => !known.includes(l.language)).map((l) => l.language || l.tag);
      // what was switched off stays off when the same file is looked at again
      const same = now.format === says.format && now.languages;
      Object.assign(now, {
        format: says.format,
        total: says.total,
        counts: inProject || says.languages ? says.counts : null,
        languages: says.languages ? { known, others } : null,
        into: new Set(same ? known.filter((tag) => now.into.has(tag)) : known),
        unknown: false,
      });
    } catch (err) {
      if (late() || err?.name === "AbortError") return;
      now.unknown = !now.picked && err.status === 400 && err.details?.field === "format";
      now.error = now.unknown ? null : err;
      Object.assign(now, { total: null, counts: null });
    }
    now.busy = false;
    paint();
  };

  const tags = () => (at.languages ? mine().map((l) => l.tag).filter((tag) => at.into.has(tag)) : at.to ? [at.to] : []);
  const deck = (list, isOn, label) =>
    html`<div class="deck deck--s" role="group" aria-label="${label}" data-in-langs>${list.map(
      (l) => html`<button type="button" class="lang ${langClass(l.tag)}" data-tag="${l.tag}" aria-pressed="${String(isOn(l.tag))}" aria-label="${tagLabel(l.tag, langName(l))}" data-tip="${langName(l)}">${langShape(l.tag, { own: false })}</button>`,
    )}</div>`;
  const whichLanguages = () => {
    // what the server refuses in one language, it may take in another
    if (!at.format && at.error?.status !== 400) return "";
    if (!at.languages) return html`<p class="t-sub">${t("fileIn.whichLanguage")}</p>${deck(offered(), (tag) => tag === at.to, t("fileIn.language"))}`;
    const { known, others } = at.languages;
    return html`<p class="t-sub">${t(known.length ? "fileIn.languagesIn" : shut().length ? "fileIn.noneYours" : "fileIn.noneHere")}</p>${known.length ? deck(mine().filter((l) => known.includes(l.tag)), (tag) => at.into.has(tag), t("fileIn.languages")) : ""}${others.length ? html`<p class="t-label">${staysOut(others, shut())}</p>` : ""}`;
  };
  // The figures of before stay, pale, until the new ones are there: a button that is about to be pressed keeps
  // its place that way.
  const says = () => {
    if (at.busy && !at.format) return html`<span class="wiggle" aria-hidden="true"></span><span class="sr-only">${t("fileIn.reading")}</span>`;
    if (at.unknown) return html`<span class="t-sub">${t("fileIn.whichFormat")}</span>`;
    if (at.error || at.total === null) return "";
    const { inserted = 0, updated = 0, skipped = 0 } = at.counts || {};
    return html`${chip(t("fileIn.strings", { n: at.total }))}${inserted ? chip(t("fileIn.new", { n: inserted }), "good") : ""}${updated ? chip(t("fileIn.changed", { n: updated })) : ""}${skipped ? chip(t("fileIn.notThere", { n: skipped }), "warn") : ""}`;
  };

  // what the parts of [data-look] show now
  const drawn = new WeakMap();
  const draw = (part, markup) => {
    const now = String(markup);
    if (drawn.get(part) === now) return;
    const had = part.contains(document.activeElement) ? document.activeElement.dataset : null;
    setHtml(part, markup);
    drawn.set(part, now);
    if (had) part.querySelector(had.tag ? `[data-tag="${CSS.escape(had.tag)}"]` : "button")?.focus({ preventScroll: true });
  };

  return {
    get file() {
      return at?.file || null;
    },
    get format() {
      return at.format || at.picked;
    },
    get total() {
      return at.total || 0;
    },
    get error() {
      return at.error;
    },
    get others() {
      return at.languages?.others || [];
    },
    /** A language that the project gets for this file, when it goes into that one. */
    get fresh() {
      return !at.languages && at.to === fresh()?.tag ? fresh() : null;
    },
    /** Whether the same question can have another answer: the server was not reached, or had too much to do. */
    get stuck() {
      return at.error?.status === 0 || at.error?.status >= 429;
    },
    get ready() {
      return Boolean(at && at.format && !at.error && tags().length);
    },
    tags,
    /** "Import as Deutsch", "Import 3 languages" */
    label() {
      if (this.stuck) return t("do.tryAgain");
      const into = at.format ? tags() : [];
      return into.length > 1 ? t("fileIn.importMany", { n: into.length }) : into.length ? t("fileIn.importAs", { language: nameOf(into[0]) }) : t("do.import");
    },
    /** What stands large on the shape of the file. */
    short: () => (at.format || at.picked ? formatOf(at.format || at.picked) : byName(at.file.name)).short,
    async take(file) {
      const languages = mine();
      const named = detectLanguage(file.name, languages.map((l) => l.tag));
      // the name says a language that this person may not write: which of theirs it is for is theirs to say
      const other = !named && detectLanguage(file.name, shut().map((l) => l.tag));
      const added = named || other ? null : offer(file.name);
      const to = named || added?.tag || (languages.length === 1 && !other ? languages[0].tag : "");
      at = { file, to, fresh: added, picked: "", format: "", languages: null, into: new Set(), total: null, counts: null, unknown: false, error: null, busy: false };
      await ask();
    },
    drop() {
      at = null;
      turn++;
    },
    /** What is still asked has no say any more: the file is on its way as it stands. */
    settle() {
      at.busy = false;
      turn++;
    },
    again: ask,
    /** Fills [data-look]. What did not change stays as it is, with the keyboard or an open menu. */
    show(box) {
      if (!box.firstElementChild) setHtml(box, html`<div class="look"><div class="look__what"><span data-part></span><span class="look__says" role="status" data-part></span></div><div class="look__langs" data-part></div></div>`);
      const parts = box.querySelectorAll("[data-part]");
      draw(parts[0], formatButton(at.format || at.picked, at.busy && !at.format && !at.picked));
      draw(parts[1], says());
      parts[1].setAttribute("aria-busy", String(at.busy));
      draw(parts[2], whichLanguages());
    },
    /** Whether a press in [data-look] was for it. */
    press(btn) {
      if (btn.dataset.tag) {
        const { tag } = btn.dataset;
        if (at.languages) {
          if (!at.into.delete(tag)) at.into.add(tag);
          paint();
        } else if (at.to !== tag) {
          at.to = tag;
          ask();
        }
        return true;
      }
      if (!("formatOf" in btn.dataset)) return false;
      openMenu(btn, formatMenu(at.format || at.picked, (format) => {
        if (format === at.format) return;
        Object.assign(at, { picked: format, format: "", languages: null, total: null, counts: null });
        ask();
      }));
      return true;
    },
  };
}
