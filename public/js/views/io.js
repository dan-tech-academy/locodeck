// Import / Export: drag-and-drop import with format detection and result counters;
// export in five formats with a download.
import { api, apiText, projectPath, enc } from "../api.js";
import { getProject, baseLanguage, invalidateProject } from "../session.js";
import { html, raw, nextId, fmtBytes, fmtNumber, downloadText } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { pageHeader, setBusy, inlineCopy, skeletonLines, showErrorBox } from "../ui/widgets.js";
import { selectMarkup, mountSelect } from "../ui/menu.js";
import { toast } from "../ui/toast.js";
import { crumbsFor, notFoundProject, langName, langNameAndTag } from "./shared.js";

const FORMATS = [
  { id: "json", label: "JSON", desc: "Nested objects, keys split on dots", ext: "json" },
  { id: "flat-json", label: "Flat JSON", desc: "One level: \"home.title\": \"...\"", ext: "json" },
  { id: "csv", label: "CSV", desc: "key,text columns, RFC 4180", ext: "csv" },
  { id: "po", label: "Gettext PO", desc: "msgid and msgstr pairs", ext: "po" },
  { id: "xliff", label: "XLIFF 1.2", desc: "With base-language source text", ext: "xlf" },
];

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

const FORMAT_LABEL = { json: "JSON", csv: "CSV", po: "Gettext PO", xliff: "XLIFF" };

export async function render(ctx) {
  const { slug } = ctx.params;
  ctx.setTitle("Import / Export");
  ctx.root.innerHTML = String(html`<div class="page"><div class="page-head"><span class="skel skel--title"></span></div>${skeletonLines(5)}</div>`);
  let project;
  try {
    project = await getProject(slug, { force: true });
  } catch (e) {
    if (e?.status === 404) {
      ctx.setCrumbs(crumbsFor(null, "Not found"));
      ctx.root.innerHTML = String(notFoundProject(slug));
      return;
    }
    throw e;
  }
  if (ctx.signal.aborted) return;
  ctx.setTitle("Import / Export", project.name);
  ctx.setCrumbs(crumbsFor(project, "Import / Export"));
  const base = baseLanguage(project);
  const langOptions = project.languages.map((l) => ({
    value: l.tag,
    label: langName(l),
    description: l.tag + (l.is_base ? " · base" : ""),
    selectedLabel: langNameAndTag(l),
    keywords: l.tag,
  }));
  const ids = { file: nextId("file"), imLang: nextId("imlang"), ns: nextId("ns"), exLang: nextId("exlang"), exNs: nextId("exns") };

  ctx.root.innerHTML = String(html`<div class="page">
    ${pageHeader({
      title: "Import / Export",
      description: "Move strings in and out as files. Imports are idempotent: re-importing the same file changes nothing.",
    })}
    <div class="io-grid">
      <section class="panel" aria-labelledby="import-title">
        <div class="panel__head"><h2 class="panel__title" id="import-title">Import</h2><span class="panel__meta">Up to 2,000 entries per file</span></div>
        <form class="panel__body stack" data-import novalidate>
          <label class="dropzone" data-dropzone>
            ${icon("upload")}
            <span class="dropzone__title">Drop a file here or browse</span>
            <span class="dropzone__hint">.json, .csv, .po or .xlf. The format is detected from the file name.</span>
            <input type="file" id="${ids.file}" accept=".json,.csv,.po,.pot,.xlf,.xliff,application/json,text/csv" aria-label="Choose a file to import" />
          </label>
          <div class="file-chip" data-chip hidden>
            ${icon("file-text")}
            <span class="file-chip__text"><span class="truncate" data-chip-name></span><span class="cell-stack__sub" data-chip-meta></span></span>
            <button type="button" class="btn btn--ghost btn--sm" data-action="change-file">Change</button>
            <button type="button" class="btn btn--ghost btn--icon btn--sm" data-action="clear-file" aria-label="Remove file" data-tip="Remove file">${icon("x")}</button>
          </div>
          <div class="field-row">
            <div class="field">
              <span class="field__label" id="${ids.imLang}-label">Language</span>
              ${selectMarkup({ id: ids.imLang, block: true })}
            </div>
            <div class="field">
              <label class="field__label" for="${ids.ns}">Namespace</label>
              <input class="input input--mono" id="${ids.ns}" name="namespace" value="default" autocomplete="off" spellcheck="false" autocapitalize="off" />
            </div>
          </div>
          <div class="callout callout--danger" role="alert" data-import-error hidden>${icon("alert-circle")}<div class="callout__body"></div></div>
          <div class="form-actions"><button type="submit" class="btn btn--primary" data-import-submit disabled>${icon("upload")}<span>Import file</span></button></div>
          <div data-result aria-live="polite"></div>
        </form>
      </section>

      <section class="panel" aria-labelledby="export-title">
        <div class="panel__head"><h2 class="panel__title" id="export-title">Export</h2></div>
        <form class="panel__body stack" data-export novalidate>
          <div class="field">
            <span class="field__label" id="${ids.exLang}-label">Language</span>
            ${selectMarkup({ id: ids.exLang, block: true })}
          </div>
          <fieldset class="fieldset">
            <legend class="field__label">Format</legend>
            <div class="radio-cards">
              ${FORMATS.map(
                (f, i) => html`<label class="radio-card">
                  <input type="radio" class="radio" name="format" value="${f.id}" ${i === 0 ? raw("checked") : ""} />
                  <span class="radio-card__text"><span class="radio-card__title">${f.label}</span><span class="radio-card__desc">${f.desc}</span></span>
                </label>`,
              )}
            </div>
          </fieldset>
          <div class="field">
            <label class="field__label" for="${ids.exNs}">Namespace <span class="field__optional">Optional</span></label>
            <input class="input input--mono" id="${ids.exNs}" name="namespace" placeholder="All namespaces" autocomplete="off" spellcheck="false" autocapitalize="off" />
          </div>
          <div class="form-actions"><button type="submit" class="btn" data-export-submit>${icon("download")}<span>Download</span></button></div>
          <div class="field">
            <span class="field__label">Same from the CLI</span>
            <div data-cli></div>
          </div>
        </form>
      </section>
    </div>
  </div>`);

  // ---------- import ----------
  const importForm = ctx.root.querySelector("[data-import]");
  const fileInput = ctx.root.querySelector(`#${ids.file}`);
  const dropzone = ctx.root.querySelector("[data-dropzone]");
  const chip = ctx.root.querySelector("[data-chip]");
  const importBtn = ctx.root.querySelector("[data-import-submit]");
  const importError = ctx.root.querySelector("[data-import-error]");
  const result = ctx.root.querySelector("[data-result]");
  const imLang = mountSelect(ctx.root.querySelector(`#${ids.imLang}`), { options: langOptions, value: base?.tag, label: "Import language" });
  ctx.root.querySelector(`#${ids.imLang}`).setAttribute("aria-labelledby", `${ids.imLang}-label ${ids.imLang}`);
  let file = null;

  // a message, or the API error itself so a plan_limit refusal shows its Upgrade action
  const showError = (err) => showErrorBox(importError, err);
  const setFile = (f) => {
    file = f;
    showError("");
    result.innerHTML = "";
    if (!f) {
      chip.hidden = true;
      dropzone.hidden = false;
      importBtn.disabled = true;
      fileInput.value = "";
      return;
    }
    const fmt = detectFormat(f.name);
    const lang = detectLanguage(f.name, project.languages.map((l) => l.tag));
    if (lang) imLang.value = lang;
    chip.querySelector("[data-chip-name]").textContent = f.name;
    chip.querySelector("[data-chip-meta]").textContent = `${FORMAT_LABEL[fmt]} · ${fmtBytes(f.size)}${lang ? ` · language ${lang} detected from the name` : ""}`;
    chip.hidden = false;
    dropzone.hidden = true;
    importBtn.disabled = false;
  };

  fileInput.addEventListener("change", () => setFile(fileInput.files[0] || null), { signal: ctx.signal });
  for (const type of ["dragenter", "dragover"]) {
    dropzone.addEventListener(
      type,
      (e) => {
        e.preventDefault();
        dropzone.classList.add("is-over");
      },
      { signal: ctx.signal },
    );
  }
  for (const type of ["dragleave", "drop"]) {
    dropzone.addEventListener(type, () => dropzone.classList.remove("is-over"), { signal: ctx.signal });
  }
  dropzone.addEventListener(
    "drop",
    (e) => {
      e.preventDefault();
      const f = e.dataTransfer?.files?.[0];
      if (f) setFile(f);
    },
    { signal: ctx.signal },
  );

  ctx.root.addEventListener(
    "click",
    (e) => {
      const t = e.target.closest("[data-action]");
      if (t?.dataset.action === "change-file") fileInput.click();
      else if (t?.dataset.action === "clear-file") {
        setFile(null);
        fileInput.focus();
      }
    },
    { signal: ctx.signal },
  );

  importForm.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
      if (!file) return;
      showError("");
      const language = imLang.value;
      const namespace = importForm.querySelector(`#${ids.ns}`).value.trim() || "default";
      const format = detectFormat(file.name);
      let data = await file.text();
      if (format === "json") {
        try {
          data = JSON.parse(data);
        } catch {
          showError(`${file.name} is not valid JSON. Use .csv, .po or .xlf for other formats.`);
          return;
        }
      }
      setBusy(importBtn, true, "Importing");
      try {
        const res = await api(projectPath(slug, "/import"), { method: "POST", body: { language, namespace, format, data } });
        invalidateProject(slug);
        result.innerHTML = String(html`<div class="import-result">
          <div class="import-result__head">${icon("check-circle")}<span>Imported <span class="mono">${file.name}</span> into ${language}</span></div>
          <dl class="counters">
            <div><dt>Entries</dt><dd class="num">${fmtNumber(res.total_entries)}</dd></div>
            <div><dt>New keys</dt><dd class="num">${fmtNumber(res.created_keys)}</dd></div>
            <div><dt>Inserted</dt><dd class="num">${fmtNumber(res.inserted)}</dd></div>
            <div><dt>Updated</dt><dd class="num">${fmtNumber(res.updated)}</dd></div>
            <div><dt>Unchanged</dt><dd class="num">${fmtNumber(res.unchanged)}</dd></div>
          </dl>
          <a class="btn btn--sm" href="#/p/${enc(slug)}/translations">${icon("table")}<span>Open editor</span></a>
        </div>`);
        toast("Import complete", { detail: `${fmtNumber(res.inserted)} inserted, ${fmtNumber(res.updated)} updated, ${fmtNumber(res.unchanged)} unchanged.` });
      } catch (err) {
        if (!ctx.signal.aborted) showError(err);
      } finally {
        if (importBtn.isConnected) setBusy(importBtn, false);
      }
    },
    { signal: ctx.signal },
  );

  // ---------- export ----------
  const exportForm = ctx.root.querySelector("[data-export]");
  const exportBtn = ctx.root.querySelector("[data-export-submit]");
  const cliSlot = ctx.root.querySelector("[data-cli]");
  const exLang = mountSelect(ctx.root.querySelector(`#${ids.exLang}`), {
    options: langOptions,
    value: project.languages.find((l) => !l.is_base)?.tag || base?.tag,
    label: "Export language",
    onChange: () => renderCli(),
  });
  ctx.root.querySelector(`#${ids.exLang}`).setAttribute("aria-labelledby", `${ids.exLang}-label ${ids.exLang}`);
  const exportState = () => ({
    language: exLang.value,
    format: exportForm.querySelector('input[name="format"]:checked')?.value || "json",
    namespace: exportForm.querySelector(`#${ids.exNs}`).value.trim(),
  });
  const renderCli = () => {
    const s = exportState();
    const cmd = `locodeck pull --project ${slug} --lang ${s.language}${s.format !== "json" ? ` --format ${s.format}` : ""}${s.namespace ? ` --namespace ${s.namespace}` : ""}`;
    cliSlot.innerHTML = String(inlineCopy(cmd, { label: "Copy CLI command" }));
  };
  exportForm.addEventListener("change", renderCli, { signal: ctx.signal });
  exportForm.addEventListener("input", renderCli, { signal: ctx.signal });
  renderCli();

  exportForm.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
      const s = exportState();
      const fmt = FORMATS.find((f) => f.id === s.format);
      setBusy(exportBtn, true, "Preparing");
      try {
        const qs = new URLSearchParams({ language: s.language, format: s.format, download: "1" });
        if (s.namespace) qs.set("namespace", s.namespace);
        const text = await apiText(projectPath(slug, `/export?${qs}`), { signal: ctx.signal });
        const filename = `${slug}-${s.language}${s.namespace ? `-${s.namespace}` : ""}.${fmt.ext}`;
        downloadText(text, filename);
        toast("Download started", { detail: filename });
      } catch (err) {
        if (!ctx.signal.aborted && err?.name !== "AbortError") toast("Export failed", { type: "error", detail: err.message });
      } finally {
        if (exportBtn.isConnected) setBusy(exportBtn, false);
      }
    },
    { signal: ctx.signal },
  );
}
