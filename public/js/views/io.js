// Files: a file goes in on one side and comes out on the other. Its name says the format and often
// the language, and what comes out is on the page before it is saved. Whoever writes in no language
// only takes files out.
import { api, apiText, projectPath, enc } from "../api.js";
import { baseLanguage, invalidateProject } from "../session.js";
import { debounce, downloadText, esc, fmtNumber, html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel, wave } from "../ui/look.js";
import { copyButton, errorBox, highlight, pageBar, setBusy, showErrorBox } from "../ui/widgets.js";
import { may, writable } from "../rights.js";
import { langName, openProject, patiently } from "./shared.js";
import { filterChips, openTagFilter, projectTags, sameTag, writeTags } from "./tags.js";

// `app` marks the files of phone apps; one String Catalog holds every language
export const FORMATS = [
  { id: "json", name: "JSON", ext: "json" },
  { id: "flat-json", name: "Flat JSON", ext: "json" },
  { id: "csv", name: "CSV", ext: "csv" },
  { id: "po", name: "PO", ext: "po" },
  { id: "xliff", name: "XLIFF", ext: "xlf" },
  { id: "android-xml", name: "Android", ext: "xml", app: true },
  { id: "ios-strings", name: "iOS", ext: "strings", app: true },
  { id: "xcstrings", name: "String Catalog", ext: "xcstrings", app: true },
  { id: "arb", name: "Flutter", ext: "arb", app: true },
];
const formatOf = (id) => FORMATS.find((f) => f.id === id);
const FORMAT_NAME = { json: "JSON", csv: "CSV", po: "PO", xliff: "XLF", "android-xml": "XML", "ios-strings": "iOS", xcstrings: "iOS", arb: "ARB" };
// which texts come out, under the names that the strings page has for them
export const OUT_STATES = [
  { id: "", name: "All", icon: "strings" },
  { id: "translated", name: "Review", icon: "eye" },
  { id: "reviewed", name: "Done", icon: "check-double" },
];
/** Whether a file of this format holds every language. */
export const everyLanguage = (format) => format === "xcstrings";
// Named as the apps look for them: Flutter reads the language from the name, and Xcode the table. `part`
// numbers the files of an export that is too large for one.
export function exportName({ format, tag, namespace = "", part = 0 }) {
  const { ext } = formatOf(format);
  const end = `${part ? `.${part}` : ""}.${ext}`;
  if (everyLanguage(format)) return `${namespace || "Localizable"}${end}`;
  if (ext === "arb") return `${namespace || "app"}_${tag.replace(/-/g, "_")}${end}`;
  return `${namespace ? `${namespace}.` : ""}${tag}${end}`;
}
// lines of an export that are shown; the file always holds all of them
const SHOWN_LINES = 400;
const SHOWN_LEFT_OUT = 100;

function detectFormat(name) {
  const n = name.toLowerCase();
  if (n.endsWith(".csv")) return "csv";
  if (n.endsWith(".po") || n.endsWith(".pot")) return "po";
  if (n.endsWith(".xlf") || n.endsWith(".xliff")) return "xliff";
  return FORMATS.find((f) => f.app && n.endsWith(`.${f.ext}`))?.id || "json";
}

// Text files are UTF-8, but Xcode long wrote .strings files in UTF-16, which starts with a mark.
// `strict` refuses other encodings, whose letters would come out wrong.
export async function textOf(file, strict = false) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mark = `${bytes[0]} ${bytes[1]}`;
  try {
    return new TextDecoder({ "255 254": "utf-16le", "254 255": "utf-16be" }[mark] || "utf-8", { fatal: strict }).decode(bytes);
  } catch {
    throw new Error(`${file.name} is not in UTF-8. Save it as UTF-8, then try again.`);
  }
}

// The languages of a String Catalog: those the project has, by its tags, and the others. Null for a
// file that cannot be read; the server says what is wrong with it.
export function catalogLanguages(text, tags) {
  try {
    const { sourceLanguage, strings } = JSON.parse(text);
    const held = new Set([sourceLanguage, ...Object.values(strings).flatMap((entry) => Object.keys(entry.localizations || {}))]);
    const plain = (tag) => String(tag).replace(/_/g, "-").toLowerCase();
    const known = new Map(tags.map((tag) => [plain(tag), tag]));
    const found = [...held].map((tag) => known.get(plain(tag)));
    return { tags: tags.filter((tag) => found.includes(tag)), others: [...held].filter((_, i) => !found[i]) };
  } catch {
    return null;
  }
}

// What a file has that the other side has no place for, and why.
export const leftOutNote = (list) =>
  list.length
    ? html`<details class="left"><summary class="chip chip--warn">${icon("alert-triangle")}${fmtNumber(list.length)} left out</summary><ul tabindex="0" aria-label="Left out">${list
        .slice(0, SHOWN_LEFT_OUT)
        .map((x) => html`<li><b>${x.key}</b><span>${x.reason}</span></li>`)}${list.length > SHOWN_LEFT_OUT ? html`<li>${fmtNumber(list.length - SHOWN_LEFT_OUT)} more</li>` : ""}</ul></details>`
    : "";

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

// The project language a file name names, or null. Exact first: a dot or path segment that is a
// project tag, from the end, so en_US.fr.po is French. Then, from the end again, a locale segment
// falls back toward its language and never to its region or script: de_CH.json is German, not
// Chamorro, and en-CA.json is not Catalan. In other segments (messages_fr, app_en_GB) a run of "_"
// or "-" separated parts starts at a language, left to right, and is tried longest first, so
// app_en_GB.json picks en-GB over en; a region or script after a language starts no run.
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
// stands there as a locale, or one of `common` where detectLanguage finds it. The old code for
// Indonesian counts only alone: sign-in.json is English.
export function languageInName(name, common) {
  for (const parts of segmentsOf(name)) {
    const segment = parts.join("-");
    const tag = LOWER_LOCALE.test(segment) ? segment : ENDS_IN_LOCALE.exec(segment)?.[1];
    if (tag && (tag !== "in" || segment === "in") && languageNames?.of(tag.slice(0, 2))) return Intl.getCanonicalLocales(tag)[0];
  }
  return detectLanguage(name, common);
}

// Says which languages of a file stay out: the project does not have them, or they are among those that
// this person may not write (`shut`).
export const staysOut = (tags, shut) =>
  `${tags.some((tag) => shut.some((l) => l.tag.toLowerCase() === tag.toLowerCase())) ? "Left out" : "Not in this project"}: ${tags.map((tag) => langName({ tag })).join(", ")}`;

export const fileInput = html`<input type="file" class="sr-only" tabindex="-1" aria-hidden="true" accept=".json,.csv,.po,.pot,.xlf,.xliff,.xml,.strings,.xcstrings,.arb,application/json,text/csv" data-chooser />`;

// What a file says of itself, for a project with the languages `tags`: the languages of a String
// Catalog (null for any other file) and the language its name names (null for none).
export async function lookInto(file, tags) {
  const catalog = detectFormat(file.name) === "xcstrings" ? catalogLanguages(await textOf(file).catch(() => ""), tags) : null;
  return { catalog, tag: detectLanguage(file.name, tags) };
}

// Puts a file into the languages `tags`: one, or those of a String Catalog. Resolves to what the
// project got from it, or to null when `going` said to stop. Strings that the project does not have are
// added with `createKeys` and counted in `skipped` without it.
export async function importFile(slug, file, { tags, namespace = "default", createKeys = true, going }) {
  const { name } = file;
  const format = detectFormat(name);
  let data = await textOf(file, Boolean(formatOf(format).app));
  if (format === "json") {
    try {
      data = JSON.parse(data);
    } catch {
      throw new Error(`${name} is not valid JSON. Files can be JSON, CSV, PO, XLIFF, or the string files of Android, iOS and Flutter.`);
    }
  }
  const sum = { languages: tags.length, total_entries: 0, inserted: 0, updated: 0, unchanged: 0, created_keys: 0, left_out: [] };
  for (const language of tags) {
    const res = await patiently(() => api(projectPath(slug, "/import"), { method: "POST", body: { namespace, format, language, data, ...(createKeys ? {} : { create_keys: false }) } }), { going });
    invalidateProject(slug);
    if (!res || !going()) return null;
    for (const n of ["inserted", "updated", "unchanged", "created_keys"]) sum[n] += res[n];
    const { skipped = 0 } = res;
    sum.total_entries = Math.max(sum.total_entries, res.total_entries - skipped);
    if (skipped) sum.skipped = Math.max(sum.skipped || 0, skipped);
    sum.left_out.push(...(res.left_out || []));
  }
  return sum;
}

const deck = (languages, chosen, label) =>
  html`<div class="deck deck--s" role="group" aria-label="${label}">${languages.map(
    (l) =>
      html`<button type="button" class="lang ${langClass(l.tag)}" data-tag="${l.tag}" aria-pressed="${String(l.tag === chosen)}" aria-label="${tagLabel(l.tag, langName(l))}" data-tip="${langName(l)}">${langShape(l.tag, { own: false })}</button>`,
  )}</div>`;

function press(group, btn) {
  for (const b of group.querySelectorAll("[aria-pressed]")) b.setAttribute("aria-pressed", String(b === btn));
}

export async function render(ctx) {
  const { slug } = ctx.params;
  ctx.setTitle("Files");
  setHtml(ctx.root, html`${pageBar({ title: "Files" })}<div class="io"><div class="tile bone"></div><div class="tile bone"></div></div>`);
  const loaded = await openProject(ctx);
  if (!loaded) return;
  const [project] = loaded;
  ctx.setTitle("Files", project.name);
  const base = baseLanguage(project);
  const languages = [base, ...project.languages.filter((l) => l !== base)].filter(Boolean);
  // where a file can go in
  const mine = writable(project.access, languages);
  const shut = languages.filter((l) => !mine.includes(l));
  const createKeys = may(project.access, "edit");
  const nameOf = (tag) => langName(languages.find((l) => l.tag === tag) || { tag });

  setHtml(
    ctx.root,
    html`${pageBar({ title: "Files" })}
      <div class="io${mine.length ? "" : " io--out"}">
        ${mine.length ? html`<form class="tile tile--lang l-peri drop" data-in novalidate></form>` : ""}
        <section class="tile out" aria-label="Take out">
          <div class="out__top"><h2 class="t-display">Take out</h2><div data-out-langs></div></div>
          <pre class="codebox" tabindex="0" aria-label="What the file holds" data-body></pre>
          <div class="out__set">${["Format", "Format of an app"].map(
            (label, app) =>
              html`<div class="group" role="group" aria-label="${label}">${FORMATS.filter((f) => Boolean(f.app) === Boolean(app)).map(
                (f) => html`<button type="button" class="btn" data-format="${f.id}" aria-pressed="${String(f.id === "json")}">${f.name}</button>`,
              )}</div>`,
          )}</div>
          <div class="out__only"><div class="group" role="group" aria-label="Texts">${OUT_STATES.map((s) => html`<button type="button" class="btn" data-state="${s.id}" aria-pressed="${String(!s.id)}">${icon(s.icon)}<span>${s.name}</span></button>`)}</div>
            <label class="mini-field">Namespace<input name="namespace" placeholder="all" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" data-out-ns /></label>
            <button type="button" class="btn btn--sm" data-out-tags aria-haspopup="dialog" aria-expanded="false">${icon("tag")}<span>Tags</span></button><span class="out__held" data-out-held></span></div>
          ${errorBox({ box: true, attrs: "data-out-oops" })}
          <div class="row"><button type="button" class="btn btn--primary btn--lg" data-save disabled>${icon("download")}<span data-file></span></button><span data-command></span><span class="out__left" data-out-left></span></div>
        </section>
      </div>`,
  );
  const $ = (sel) => ctx.root.querySelector(sel);

  // ---------- drop in ----------

  const into = $("[data-in]") || document.createElement("form");
  let file = null;
  let catalog = null;
  let to = mine[0]?.tag;
  let namespace = "default";
  // a file on its way goes once, as what it was sent as: nothing about it can change until it is in
  let sending = false;
  const hold = (on) => {
    sending = on;
    for (const x of into.querySelectorAll("button, input")) if (x.type !== "submit") x.disabled = on;
  };

  const pad = (inside, shape) =>
    html`<button type="button" class="drop__pad" data-choose aria-label="Choose a file"><span class="shape s-${shape}">${inside}</span></button>`;

  const paintIdle = () =>
    setHtml(
      into,
      html`${wave(26, "xl")}<h2 class="t-display">Drop in</h2>${pad(icon("upload"), "arch")}
        <div class="row"><button type="button" class="btn btn--lang btn--lg" data-choose>Choose file</button><span class="t-label">JSON, CSV, PO, XLIFF, Android, iOS, Flutter<br />2,000 strings a file</span></div>${fileInput}`,
    );
  // a catalog goes in for each of its languages that the project has; any other file is one language
  const whichLanguage = () =>
    catalog
      ? html`<p class="t-sub">${catalog.tags.length ? "Languages in it" : shut.length ? "You can write none of its languages" : "None of its languages is in this project"}</p>${catalog.tags.length ? html`<div class="deck deck--s">${catalog.tags.map((tag) => html`<span class="lang ${langClass(tag)}" role="img" aria-label="${tagLabel(tag, nameOf(tag))}" data-tip="${nameOf(tag)}">${langShape(tag, { own: false })}</span>`)}</div>` : ""}${catalog.others.length ? html`<p class="t-label">${staysOut(catalog.others, shut)}</p>` : ""}`
      : html`<p class="t-sub">Which language is it?</p><div data-in-langs>${deck(mine, to, "Language of the file")}</div>`;
  const importLabel = () => {
    if (catalog && catalog.tags.length !== 1) return `Import ${catalog.tags.length} languages`;
    const tag = catalog ? catalog.tags[0] : to;
    return tag ? `Import as ${nameOf(tag)}` : "Import";
  };
  const paintReady = () =>
    setHtml(
      into,
      html`${wave(26, "xl")}<h2 class="t-head drop__name">${file.name}</h2>${pad(html`<b>${FORMAT_NAME[detectFormat(file.name)]}</b>`, "cookie4")}
        <div class="stack">${whichLanguage()}
          <label class="mini-field">Namespace<input name="namespace" value="${namespace}" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
          ${errorBox({ box: true })}
          <div class="row"><button type="submit" class="btn btn--lang btn--lg"${(catalog ? catalog.tags.length : to) ? "" : html` disabled`}><span data-as>${importLabel()}</span></button><button type="button" class="btn btn--text btn--lg" data-reset>Another file</button></div></div>${fileInput}`,
    );
  const paintDone = (res) => {
    const figure = (n, name) => html`<div><dt>${name}</dt><dd class="num">${fmtNumber(n)}</dd></div>`;
    setHtml(
      into,
      html`${wave(100, "xl")}<h2 class="t-display" tabindex="-1">${fmtNumber(res.total_entries)} ${res.total_entries === 1 ? "string" : "strings"} in</h2>${pad(icon("check"), "cookie12")}
        <div class="stack"><dl class="tally">${figure(res.inserted, "new")}${figure(res.updated, "changed")}${figure(res.unchanged, "same")}${res.skipped ? figure(res.skipped, "not in the project") : ""}${res.created_keys && res.created_keys !== res.inserted ? figure(res.created_keys, res.created_keys === 1 ? "key added" : "keys added") : ""}${res.languages > 1 ? figure(res.languages, "languages") : ""}</dl>${leftOutNote(res.left_out || [])}
          <div class="row"><a class="btn btn--lang btn--lg" href="#/p/${enc(slug)}/translations">See strings</a><button type="button" class="btn btn--text btn--lg" data-reset>Another file</button></div></div>${fileInput}`,
    );
    into.querySelector("h2").focus({ preventScroll: true });
  };

  const take = async (f) => {
    if (!f || sending) return;
    file = f;
    const says = await lookInto(f, mine.map((l) => l.tag));
    if (file !== f || ctx.signal.aborted) return;
    catalog = says.catalog;
    // its name says a language that this person may not write: which of theirs it is for is theirs to say
    const other = !says.tag && detectLanguage(f.name, shut.map((l) => l.tag));
    to = says.tag || (other ? "" : to || mine[0].tag);
    paintReady();
    (into.querySelector('button[type="submit"]:not([disabled])') || into.querySelector("[data-tag]"))?.focus({ preventScroll: true });
  };

  into.addEventListener("change", (e) => {
    if (e.target.matches("[data-chooser]")) take(e.target.files[0]);
    else namespace = e.target.value.trim() || "default";
  });
  into.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn || btn.type === "submit") return;
    if (btn.dataset.tag) {
      to = btn.dataset.tag;
      press(btn.parentElement, btn);
      into.querySelector("[data-as]").textContent = importLabel();
      into.querySelector('button[type="submit"]').disabled = false;
    } else if ("reset" in btn.dataset) {
      file = null;
      paintIdle();
      into.querySelector(".btn[data-choose]").focus({ preventScroll: true });
    } else if ("choose" in btn.dataset) into.querySelector("[data-chooser]").click();
  });
  const over = (on) => (e) => {
    e.preventDefault();
    into.classList.toggle("is-over", on);
  };
  into.addEventListener("dragenter", over(true));
  into.addEventListener("dragover", over(true));
  into.addEventListener("dragleave", over(false));
  into.addEventListener("drop", (e) => {
    over(false)(e);
    take(e.dataTransfer?.files?.[0]);
  });
  into.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!file || sending) return;
    const btn = into.querySelector('button[type="submit"]');
    const oops = into.querySelector(".oops");
    const water = into.querySelector(".wave").style;
    const tags = catalog ? catalog.tags : [to];
    showErrorBox(oops, null);
    setBusy(btn, true, "Importing");
    hold(true);
    water.setProperty("--level", 72);
    try {
      const sum = await importFile(slug, file, { tags, namespace, createKeys, going: () => !ctx.signal.aborted });
      if (!sum) return;
      sending = false;
      paintDone(sum);
      // what went in is what comes out: the other side turns to the same language
      kept.clear();
      out.tag = tags.at(-1);
      press($("[data-out-langs] .deck"), $(`[data-out-langs] [data-tag="${CSS.escape(out.tag)}"]`));
      show();
    } catch (err) {
      if (ctx.signal.aborted) return;
      hold(false);
      setBusy(btn, false);
      water.setProperty("--level", 26);
      showErrorBox(oops, err);
    }
  });

  // ---------- take out ----------

  const out = { tag: [...mine, ...languages].find((l) => !l.is_base)?.tag || base?.tag, format: "json", namespace: "", state: "", tagged: [] };
  const tags = projectTags(slug, ctx.signal);
  const kept = new Map();
  const saveBtn = $("[data-save]");
  const body = $("[data-body]");
  const outOops = $("[data-out-oops]");
  setHtml($("[data-out-langs]"), deck(languages, out.tag, "Language to take out"));

  const fileName = () => exportName(out);
  // a tag can hold what a shell reads as its own
  const quoted = (text) => (/^[\w./:@%+-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`);
  const command = () =>
    [
      `locodeck pull --project ${slug}`,
      everyLanguage(out.format) ? "" : `--lang ${out.tag}`,
      out.format === "json" ? "" : `--format ${out.format}`,
      out.namespace ? `--namespace ${quoted(out.namespace)}` : "",
      // with the equals sign, as a filter can start with a hyphen
      out.tagged.length ? `--tag=${quoted(writeTags(out.tagged))}` : "",
      out.state ? `--state ${out.state}` : "",
    ]
      .filter(Boolean)
      .join(" ");

  const load = async (query) => {
    const asked = Object.fromEntries(new URLSearchParams(query));
    const { signal } = ctx;
    if (formatOf(asked.format).app) kept.set(query, await api(projectPath(slug, "/export"), { method: "POST", body: asked, signal }));
    else kept.set(query, { data: await apiText(projectPath(slug, `/export?${query}`), { signal }), left_out: [] });
  };
  const draw = () => {
    const { data, left_out: leftOut } = kept.get(body.dataset.query);
    const lines = data.split("\n");
    setHtml($("[data-out-left]"), leftOutNote(leftOut));
    const shown = lines.slice(0, SHOWN_LINES).join("\n");
    body.innerHTML = highlight(shown, /json|xcstrings|arb/.test(out.format) ? "json" : "") + (lines.length > SHOWN_LINES ? `\n<i>${esc(`${fmtNumber(lines.length - SHOWN_LINES)} more lines`)}</i>` : "");
  };
  const paintSave = () => {
    if (saveBtn.dataset.busy) return;
    $("[data-file]").textContent = fileName();
    saveBtn.disabled = !kept.has(body.dataset.query);
  };

  // The newest question wins: an answer that comes late for an older one is kept, not shown.
  async function show() {
    out.namespace = $("[data-out-ns]").value.trim();
    const query = new URLSearchParams({
      ...(everyLanguage(out.format) ? {} : { language: out.tag }),
      format: out.format,
      ...(out.namespace ? { namespace: out.namespace } : {}),
      ...(out.tagged.length ? { tag: writeTags(out.tagged) } : {}),
      ...(out.state ? { state: out.state } : {}),
    }).toString();
    body.dataset.query = query;
    $("[data-out-langs]").hidden = everyLanguage(out.format);
    setHtml($("[data-out-held]"), html`${filterChips(out.tagged)}`);
    setHtml($("[data-out-left]"), "");
    setHtml($("[data-command]"), copyButton(command(), { label: "Copy command", withLabel: true, variant: "text", size: "lg" }));
    showErrorBox(outOops, null);
    paintSave();
    if (!kept.has(query)) {
      body.setAttribute("aria-busy", "true");
      try {
        await load(query);
      } catch (err) {
        if (ctx.signal.aborted || err?.name === "AbortError" || body.dataset.query !== query) return;
        body.removeAttribute("aria-busy");
        body.textContent = "";
        showErrorBox(outOops, err);
        return;
      }
    }
    if (body.dataset.query !== query) return;
    draw();
    body.removeAttribute("aria-busy");
    body.scrollTop = 0;
    paintSave();
  }

  ctx.refresh = () => {
    kept.clear();
    return show();
  };

  // The file holds the strings as they are now, which can be newer than what the page shows.
  const save = async () => {
    const { query } = body.dataset;
    const name = fileName();
    showErrorBox(outOops, null);
    setBusy(saveBtn, true, name);
    try {
      await load(query);
      downloadText(kept.get(query).data, name);
      if (body.dataset.query === query) draw();
    } catch (err) {
      if (ctx.signal.aborted) return;
      showErrorBox(outOops, err);
    } finally {
      setBusy(saveBtn, false);
      paintSave();
    }
  };

  $(".out").addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (btn?.dataset.tag) out.tag = btn.dataset.tag;
    else if (btn?.dataset.format) out.format = btn.dataset.format;
    else if (btn?.dataset.state !== undefined) out.state = btn.dataset.state;
    else if (btn?.dataset.action === "tag-off") {
      out.tagged = out.tagged.filter((f) => !sameTag(f.tag, btn.dataset.name));
      $("[data-out-tags]").focus({ preventScroll: true });
      show();
      return;
    } else if (btn && "outTags" in btn.dataset) {
      openTagFilter(btn, {
        slug,
        tags,
        filter: () => out.tagged,
        onFilter: (next) => {
          out.tagged = next;
          show();
        },
        signal: ctx.signal,
      });
      return;
    } else {
      if (btn === saveBtn) save();
      return;
    }
    press(btn.closest(".out__top, .out__set, .out__only"), btn);
    show();
  });
  $("[data-out-ns]").addEventListener(
    "input",
    debounce(() => {
      if (!ctx.signal.aborted) show();
    }, 300),
  );

  if (mine.length) paintIdle();
  await show();
}
