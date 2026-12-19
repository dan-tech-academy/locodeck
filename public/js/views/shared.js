// Dialogs and helpers shared by several views.
import { api, projectPath } from "../api.js";
import { navigate } from "../router.js";
import { getProject, invalidateProject, invalidateProjects, baseLanguage } from "../session.js";
import { html, raw, nextId, slugify, plural, fmtNumber } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { openDialog } from "../ui/dialog.js";
import { selectMarkup, mountSelect } from "../ui/menu.js";
import { toast } from "../ui/toast.js";
import { isPlanLimit, planLimitTitle } from "../plans.js";

// ---------- languages ----------

const COMMON_TAGS = [
  "en", "en-GB", "ar", "bg", "bn", "ca", "cs", "da", "de", "el", "es", "es-419", "et", "fa", "fi", "fil", "fr", "fr-CA",
  "he", "hi", "hr", "hu", "id", "it", "ja", "ko", "lt", "lv", "ms", "nb", "nl", "pl", "pt", "pt-BR", "ro", "ru", "sk",
  "sl", "sr", "sv", "sw", "ta", "th", "tr", "uk", "ur", "vi", "zh-Hans", "zh-Hant",
];

let displayNames = null;
try {
  displayNames = new Intl.DisplayNames(["en"], { type: "language" });
} catch {
  displayNames = null;
}

export function languageName(tag) {
  try {
    return displayNames?.of(tag) || tag;
  } catch {
    return tag;
  }
}

export const sameAsTag = (name, tag) => String(name ?? "").trim().toLowerCase() === String(tag ?? "").toLowerCase();

// The name to show for a language. A project's base language is stored with its tag as the
// name, so a name equal to the tag counts as no name and the standard name stands in. Unknown
// tags have no standard name, and then the tag itself is the name.
export function langName(l) {
  const stored = String(l?.name ?? "").trim();
  return stored && !sameAsTag(stored, l?.tag) ? stored : languageName(l?.tag);
}

// "English (en)" as text, or just "en" when the name would repeat the tag.
export function langNameAndTag(l) {
  const name = langName(l);
  return sameAsTag(name, l?.tag) ? l?.tag : `${name} (${l?.tag})`;
}

// "English en" as markup with the tag in monospace, or the tag alone when the name repeats it.
export function langTagged(l, tagClass = "mono muted") {
  const name = langName(l);
  return sameAsTag(name, l?.tag) ? html`<span class="${tagClass}">${l?.tag}</span>` : html`${name} <span class="${tagClass}">${l?.tag}</span>`;
}

export const TAG_RE = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;
const OTHER = "__other__";

// Searchable language select with an "Other tag" escape hatch. Returns a controller.
export function languagePicker(container, { exclude = [], value = "", label = "Language", help = "" } = {}) {
  const id = nextId("lang");
  const tags = COMMON_TAGS.filter((t) => !exclude.includes(t));
  container.innerHTML = String(html`<div class="field">
      <span class="field__label" id="${id}-label">${label}</span>
      ${selectMarkup({ id, block: true, placeholder: "Choose a language" })}
      ${help ? html`<p class="field__help">${help}</p>` : ""}
    </div>
    <div class="field-row" data-custom hidden>
      <div class="field">
        <label class="field__label" for="${id}-tag">Language tag</label>
        <input class="input input--mono" id="${id}-tag" name="tag" placeholder="e.g. pt-BR" autocomplete="off" spellcheck="false" autocapitalize="off" />
      </div>
      <div class="field">
        <label class="field__label" for="${id}-name">Display name</label>
        <input class="input" id="${id}-name" name="lname" placeholder="Portuguese" autocomplete="off" />
      </div>
    </div>`);
  const btn = container.querySelector(`#${id}`);
  btn.setAttribute("aria-labelledby", `${id}-label ${id}`);
  const custom = container.querySelector("[data-custom]");
  const tagInput = custom.querySelector("[name=tag]");
  const nameInput = custom.querySelector("[name=lname]");
  const options = [
    ...tags.map((t) => ({ value: t, label: `${languageName(t)}`, description: t, keywords: t, selectedLabel: `${languageName(t)} (${t})` })),
    { value: OTHER, label: "Other language tag", description: "Any BCP 47 tag" },
  ];
  const sel = mountSelect(btn, {
    options,
    value: value && tags.includes(value) ? value : value ? OTHER : null,
    search: true,
    label,
    onChange: (v) => {
      custom.hidden = v !== OTHER;
      if (v === OTHER) tagInput.focus();
    },
  });
  if (value && !tags.includes(value)) {
    custom.hidden = false;
    tagInput.value = value;
  }
  tagInput.addEventListener("input", () => {
    const t = tagInput.value.trim();
    if (!nameInput.dataset.touched) nameInput.value = TAG_RE.test(t) ? languageName(t) : "";
  });
  nameInput.addEventListener("input", () => {
    nameInput.dataset.touched = "1";
  });
  return {
    focus: () => btn.focus(),
    read() {
      const v = sel.value;
      if (!v) {
        const e = new Error("Choose a language.");
        throw e;
      }
      if (v !== OTHER) return { tag: v, name: languageName(v) };
      const tag = tagInput.value.trim();
      if (!TAG_RE.test(tag)) {
        const e = new Error("Enter a valid language tag, such as vi, pt-BR or zh-Hant.");
        e.details = { field: "tag" };
        throw e;
      }
      return { tag, name: nameInput.value.trim() || languageName(tag) };
    },
  };
}

// ---------- projects ----------

export function createProjectDialog() {
  const nameId = nextId("pname");
  const slugId = nextId("pslug");
  const d = openDialog({
    title: "New project",
    description: "A project holds the keys and translations of one app or site.",
    submitLabel: "Create project",
    submitBusyLabel: "Creating",
    body: html`<div class="field">
        <label class="field__label" for="${nameId}">Name</label>
        <input class="input" id="${nameId}" name="name" required maxlength="200" placeholder="Bus Finder" autocomplete="off" />
      </div>
      <div class="field">
        <label class="field__label" for="${slugId}">Slug</label>
        <input class="input input--mono" id="${slugId}" name="slug" maxlength="64" placeholder="bus-finder" autocomplete="off" spellcheck="false" autocapitalize="off" aria-describedby="${slugId}-help" />
        <p class="field__help" id="${slugId}-help">Used in URLs, the CLI and the API. Lowercase letters, digits and hyphens.</p>
      </div>
      <div class="field" data-base></div>`,
    onSubmit: async (fd) => {
      const name = String(fd.get("name") || "").trim();
      if (!name) {
        const e = new Error("Give the project a name.");
        e.details = { field: "name" };
        throw e;
      }
      const slug = String(fd.get("slug") || "").trim() || slugify(name);
      const { tag } = picker.read();
      const res = await api("/v1/projects", { method: "POST", body: { name, slug, base_language: tag } });
      invalidateProjects();
      toast("Project created", { detail: `${res.name} is ready. Add a language or import strings next.` });
      navigate(`#/p/${encodeURIComponent(res.slug)}`);
      return res;
    },
  });
  const nameInput = d.el.querySelector(`#${nameId}`);
  const slugInput = d.el.querySelector(`#${slugId}`);
  nameInput.addEventListener("input", () => {
    if (!slugInput.dataset.touched) slugInput.value = slugify(nameInput.value);
  });
  slugInput.addEventListener("input", () => {
    slugInput.dataset.touched = slugInput.value ? "1" : "";
  });
  const picker = languagePicker(d.el.querySelector("[data-base]"), {
    value: "en",
    label: "Base language",
    help: "The source language. Translators and machine translation start from it.",
  });
  return d;
}

// ---------- add language ----------

export async function addLanguageDialog(slug) {
  const project = await getProject(slug);
  const existing = project.languages.map((l) => l.tag);
  const d = openDialog({
    title: "Add language",
    description: `Add a target language to ${project.name}.`,
    submitLabel: "Add language",
    submitBusyLabel: "Adding",
    body: html`<div data-picker></div>`,
    onSubmit: async () => {
      const { tag, name } = picker.read();
      if (existing.includes(tag)) throw new Error(`${tag} is already in this project.`);
      const res = await api(projectPath(slug, "/languages"), { method: "POST", body: { tag, name } });
      invalidateProject(slug);
      toast(`${name} added`, { detail: "Its column is ready in the editor." });
      return res;
    },
  });
  const picker = languagePicker(d.el.querySelector("[data-picker]"), { exclude: existing });
  picker.focus();
  return d.result;
}

// ---------- machine translation ----------

export function mtErrorMessage(err) {
  if (isPlanLimit(err)) return { title: planLimitTitle(err), detail: err.message };
  if (err?.code === "quota_exceeded") {
    const resumes = Date.parse(err.details?.resets_at);
    const local = Number.isFinite(resumes)
      ? ` That is ${new Date(resumes).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} your time.`
      : "";
    // details.scope marks the daily write budget, which pauses every change, not only this one
    const title = err.details?.scope ? "Daily change budget used up" : "Daily machine translation limit reached";
    return { title, detail: `${err.message}${local}` };
  }
  if (err?.code === "rate_limited") return { title: "Too many requests", detail: err.message };
  if (err?.code === "mt_unavailable" || err?.status === 503 || err?.status === 502) {
    return {
      title: "Machine translation is unavailable",
      detail: "Workers AI is not configured on this instance, or it did not respond. Your strings are unchanged.",
    };
  }
  if (err?.status === 403) return { title: "Not allowed", detail: err.message };
  return { title: "Machine translation failed", detail: err?.message || "Unknown error" };
}

// Fills missing translations language by language, looping the API until done.
export async function machineTranslateDialog(slug, { preselect = [] } = {}) {
  const [project, stats] = await Promise.all([getProject(slug, { force: true }), api(projectPath(slug, "/stats"))]);
  const base = baseLanguage(project);
  const targets = stats.languages.filter((l) => !l.is_base);
  if (!targets.length) {
    toast("Add a target language first", { type: "info", detail: "Machine translation fills languages other than the base language." });
    return null;
  }
  const missingOf = (l) => Math.max((l.total_keys || 0) - (l.translated || 0), 0);
  const nsId = nextId("ns");
  const checked = (l) => (preselect.length ? preselect.includes(l.tag) : missingOf(l) > 0);
  const d = openDialog({
    title: "Machine translate",
    description: `Fill missing translations from ${langNameAndTag(base)} with Workers AI. Results are marked as machine translated until someone reviews them.`,
    submitLabel: "Translate missing",
    submitBusyLabel: "Translating",
    body: html`<fieldset class="fieldset">
        <legend class="field__label">Languages</legend>
        <div class="check-list">
          ${targets.map(
            (l) => html`<label class="check-row">
              <input type="checkbox" class="checkbox" name="lang" value="${l.tag}" ${checked(l) ? raw("checked") : ""} />
              <span class="check-row__text">
                <span class="check-row__title">${langTagged(l)}</span>
                <span class="check-row__desc">${missingOf(l) ? `${plural(missingOf(l), "missing string")}` : "Nothing missing"}</span>
              </span>
            </label>`,
          )}
        </div>
      </fieldset>
      <div class="field">
        <label class="field__label" for="${nsId}">Namespace</label>
        <input class="input input--mono" id="${nsId}" name="namespace" value="default" autocomplete="off" spellcheck="false" autocapitalize="off" aria-describedby="${nsId}-help" />
        <p class="field__help" id="${nsId}-help">Machine translation runs one namespace at a time.</p>
      </div>
      <p class="mt-progress muted" role="status" aria-live="polite"></p>`,
    onSubmit: async (fd, ctl) => {
      const langs = fd.getAll("lang").map(String);
      if (!langs.length) throw new Error("Choose at least one language.");
      const namespace = String(fd.get("namespace") || "").trim() || "default";
      const progress = ctl.el.querySelector(".mt-progress");
      const done = {};
      let failed = 0;
      try {
        for (const tag of langs) {
          done[tag] = 0;
          for (let waits = 0; ; ) {
            progress.textContent = `Translating ${tag}: ${fmtNumber(done[tag])} done so far`;
            let res;
            try {
              res = await api(projectPath(slug, "/translate"), { method: "POST", body: { language: tag, namespace, limit: 100 } });
              waits = 0;
            } catch (err) {
              // a short rate limit (seconds) is waited out; the daily cap and other errors stop the run
              const wait = err?.code === "rate_limited" ? Number(err.details?.retry_after) : NaN;
              if (!(wait > 0 && wait <= 60) || ++waits > 5) throw err;
              progress.textContent = `Translating ${tag}: ${fmtNumber(done[tag])} done so far, waiting ${wait} s for the rate limit`;
              await new Promise((resolve) => setTimeout(resolve, wait * 1000));
              continue;
            }
            done[tag] += res.translated;
            failed += res.failed_keys?.length || 0;
            if (res.remaining_missing === 0 || res.translated === 0) break;
          }
        }
      } catch (err) {
        const total = Object.values(done).reduce((a, b) => a + b, 0);
        const m = mtErrorMessage(err);
        ctl.close({ error: err, done });
        toast(m.title, { type: "error", detail: total ? `${plural(total, "string")} translated before it stopped. ${m.detail}` : m.detail, error: err });
        return { error: err, done };
      }
      const total = Object.values(done).reduce((a, b) => a + b, 0);
      const per = Object.entries(done)
        .map(([t, n]) => `${t} ${fmtNumber(n)}`)
        .join(", ");
      toast(total ? `Translated ${plural(total, "string")}` : "Nothing to translate", {
        type: total ? "success" : "info",
        detail: total ? `${per}${failed ? `. ${plural(failed, "key")} failed and stay missing.` : ""}` : "Every selected language is complete in this namespace.",
      });
      invalidateProject(slug);
      return { done };
    },
  });
  return d.result;
}

// ---------- misc ----------

export function crumbsFor(project, page) {
  const list = [{ label: "Projects", href: "#/projects" }];
  if (project) list.push({ label: project.name, href: `#/p/${encodeURIComponent(project.slug)}` });
  if (page) list.push({ label: page });
  return list;
}

export function notFoundProject(slug) {
  return html`<div class="page">
    <div class="empty">
      ${icon("folder")}
      <p class="empty__title">Project not found</p>
      <p class="empty__text">There is no project <code class="inline">${slug}</code> in your account. It may have been deleted or renamed.</p>
      <div class="empty__actions"><a class="btn btn--primary" href="#/projects">All projects</a></div>
    </div>
  </div>`;
}
