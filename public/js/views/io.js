// Files: a file goes in on one side and comes out on the other. Its name says the format and often
// the language, and what comes out is on the page before it is saved.
import { api, apiText, projectPath, enc } from "../api.js";
import { baseLanguage, invalidateProject } from "../session.js";
import { debounce, downloadText, esc, fmtNumber, html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel, wave } from "../ui/look.js";
import { copyButton, errorBox, highlight, pageBar, setBusy, showErrorBox } from "../ui/widgets.js";
import { langName, openProject } from "./shared.js";

const FORMATS = [
  { id: "json", name: "JSON", ext: "json" },
  { id: "flat-json", name: "Flat JSON", ext: "json" },
  { id: "csv", name: "CSV", ext: "csv" },
  { id: "po", name: "PO", ext: "po" },
  { id: "xliff", name: "XLIFF", ext: "xlf" },
];
const FORMAT_NAME = { json: "JSON", csv: "CSV", po: "PO", xliff: "XLF" };
// lines of an export that are shown; the file always holds all of them
const SHOWN_LINES = 400;

function detectFormat(name) {
  const n = name.toLowerCase();
  if (n.endsWith(".csv")) return "csv";
  if (n.endsWith(".po") || n.endsWith(".pot")) return "po";
  if (n.endsWith(".xlf") || n.endsWith(".xliff")) return "xliff";
  return "json";
}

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
export function detectLanguage(name, tags) {
  const byLower = new Map(tags.map((t) => [t.toLowerCase(), t]));
  const tagOf = (parts) => byLower.get(parts.join("-").toLowerCase());
  const projectLanguages = new Set(tags.map((t) => t.split("-")[0].toLowerCase()));
  const segments = name
    .replace(/\.[^.]+$/, "")
    .split(/[./\\]/)
    .filter(Boolean)
    .reverse()
    .map((segment) => segment.split(/[_-]/).filter(Boolean));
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

// A file dropped on another page, for this one to open with.
let handed = null;
export function handOver(file) {
  handed = file;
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
  const nameOf = (tag) => langName(languages.find((l) => l.tag === tag) || { tag });

  setHtml(
    ctx.root,
    html`${pageBar({ title: "Files" })}
      <div class="io">
        <form class="tile tile--lang l-peri drop" data-in novalidate></form>
        <section class="tile out" aria-label="Take out">
          <div class="out__top"><h2 class="t-display">Take out</h2><div data-out-langs></div></div>
          <pre class="codebox" tabindex="0" aria-label="What the file holds" data-body></pre>
          <div class="out__set"><div class="group" role="group" aria-label="Format">${FORMATS.map(
            (f, i) => html`<button type="button" class="btn" data-format="${f.id}" aria-pressed="${String(i === 0)}">${f.name}</button>`,
          )}</div><label class="mini-field">Namespace<input name="namespace" placeholder="all" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" data-out-ns /></label></div>
          ${errorBox({ box: true, attrs: "data-out-oops" })}
          <div class="row"><button type="button" class="btn btn--primary btn--lg" data-save disabled>${icon("download")}<span data-file></span></button><span data-command></span></div>
        </section>
      </div>`,
  );
  const $ = (sel) => ctx.root.querySelector(sel);

  // ---------- drop in ----------

  const into = $("[data-in]");
  let file = null;
  let to = base?.tag;
  let namespace = "default";
  // a file on its way goes once, as what it was sent as: nothing about it can change until it is in
  let sending = false;
  const hold = (on) => {
    sending = on;
    for (const x of into.querySelectorAll("button, input")) if (x.type !== "submit") x.disabled = on;
  };

  const chooser = html`<input type="file" class="sr-only" tabindex="-1" aria-hidden="true" accept=".json,.csv,.po,.pot,.xlf,.xliff,application/json,text/csv" data-chooser />`;
  const pad = (inside, shape) =>
    html`<button type="button" class="drop__pad" data-choose aria-label="Choose a file"><span class="shape s-${shape}">${inside}</span></button>`;

  const paintIdle = () =>
    setHtml(
      into,
      html`${wave(26, "xl")}<h2 class="t-display">Drop in</h2>${pad(icon("upload"), "arch")}
        <div class="row"><button type="button" class="btn btn--lang btn--lg" data-choose>Choose file</button><span class="t-label">JSON, CSV, PO, XLIFF<br />2,000 strings a file</span></div>${chooser}`,
    );
  const paintReady = () =>
    setHtml(
      into,
      html`${wave(26, "xl")}<h2 class="t-head drop__name">${file.name}</h2>${pad(html`<b>${FORMAT_NAME[detectFormat(file.name)]}</b>`, "cookie4")}
        <div class="stack"><p class="t-sub">Which language is it?</p><div data-in-langs>${deck(languages, to, "Language of the file")}</div>
          <label class="mini-field">Namespace<input name="namespace" value="${namespace}" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
          ${errorBox({ box: true })}
          <div class="row"><button type="submit" class="btn btn--lang btn--lg"><span data-as>Import as ${nameOf(to)}</span></button><button type="button" class="btn btn--text btn--lg" data-reset>Another file</button></div></div>${chooser}`,
    );
  const paintDone = (res) => {
    const figure = (n, name) => html`<div><dt>${name}</dt><dd class="num">${fmtNumber(n)}</dd></div>`;
    setHtml(
      into,
      html`${wave(100, "xl")}<h2 class="t-display" tabindex="-1">${fmtNumber(res.total_entries)} ${res.total_entries === 1 ? "string" : "strings"} in</h2>${pad(icon("check"), "cookie12")}
        <div class="stack"><dl class="tally">${figure(res.inserted, "new")}${figure(res.updated, "changed")}${figure(res.unchanged, "same")}${res.created_keys && res.created_keys !== res.inserted ? figure(res.created_keys, res.created_keys === 1 ? "key added" : "keys added") : ""}</dl>
          <div class="row"><a class="btn btn--lang btn--lg" href="#/p/${enc(slug)}/translations">See strings</a><button type="button" class="btn btn--text btn--lg" data-reset>Another file</button></div></div>${chooser}`,
    );
    into.querySelector("h2").focus({ preventScroll: true });
  };

  const take = (f) => {
    if (!f || sending) return;
    file = f;
    to = detectLanguage(f.name, languages.map((l) => l.tag)) || to;
    paintReady();
    into.querySelector('button[type="submit"]').focus({ preventScroll: true });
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
      into.querySelector("[data-as]").textContent = `Import as ${nameOf(to)}`;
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
    const { name } = file;
    const sent = { language: to, namespace, format: detectFormat(name) };
    showErrorBox(oops, null);
    setBusy(btn, true, "Importing");
    hold(true);
    water.setProperty("--level", 72);
    try {
      let data = await file.text();
      if (sent.format === "json") {
        try {
          data = JSON.parse(data);
        } catch {
          throw new Error(`${name} is not valid JSON. Files can be JSON, CSV, PO or XLIFF.`);
        }
      }
      const res = await api(projectPath(slug, "/import"), { method: "POST", body: { ...sent, data } });
      invalidateProject(slug);
      if (ctx.signal.aborted) return;
      sending = false;
      paintDone(res);
      // what went in is what comes out: the other side turns to the same language
      kept.clear();
      out.tag = sent.language;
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

  const out = { tag: languages.find((l) => !l.is_base)?.tag || base?.tag, format: "json", namespace: "" };
  const kept = new Map();
  const saveBtn = $("[data-save]");
  const body = $("[data-body]");
  const outOops = $("[data-out-oops]");
  setHtml($("[data-out-langs]"), deck(languages, out.tag, "Language to take out"));

  const fileName = () => `${out.namespace ? `${out.namespace}.` : ""}${out.tag}.${FORMATS.find((f) => f.id === out.format).ext}`;
  const command = () =>
    `locodeck pull --project ${slug} --lang ${out.tag}${out.format === "json" ? "" : ` --format ${out.format}`}${out.namespace ? ` --namespace ${out.namespace}` : ""}`;

  const load = async (query) => kept.set(query, await apiText(projectPath(slug, `/export?${query}`), { signal: ctx.signal }));
  const draw = () => {
    const lines = kept.get(body.dataset.query).split("\n");
    const shown = lines.slice(0, SHOWN_LINES).join("\n");
    body.innerHTML = highlight(shown, out.format.endsWith("json") ? "json" : "") + (lines.length > SHOWN_LINES ? `\n<i>${esc(`${fmtNumber(lines.length - SHOWN_LINES)} more lines`)}</i>` : "");
  };
  const paintSave = () => {
    if (saveBtn.dataset.busy) return;
    $("[data-file]").textContent = fileName();
    saveBtn.disabled = !kept.has(body.dataset.query);
  };

  // The newest question wins: an answer that comes late for an older one is kept, not shown.
  async function show() {
    out.namespace = $("[data-out-ns]").value.trim();
    const query = new URLSearchParams({ language: out.tag, format: out.format, ...(out.namespace ? { namespace: out.namespace } : {}) }).toString();
    body.dataset.query = query;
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

  // The file holds the strings as they are now, which can be newer than what the page shows.
  const save = async () => {
    const { query } = body.dataset;
    const name = fileName();
    showErrorBox(outOops, null);
    setBusy(saveBtn, true, name);
    try {
      await load(query);
      downloadText(kept.get(query), name);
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
    else {
      if (btn === saveBtn) save();
      return;
    }
    press(btn.parentElement, btn);
    show();
  });
  $("[data-out-ns]").addEventListener(
    "input",
    debounce(() => {
      if (!ctx.signal.aborted) show();
    }, 300),
  );

  paintIdle();
  if (handed) {
    take(handed);
    handed = null;
  }
  await show();
}
