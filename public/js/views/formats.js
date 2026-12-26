// The file formats, in the groups that people know them by, and what comes out of an export in one: its
// name, its bytes, and the choice of a format on a page.
import { t } from "../i18n.js";
import { html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";

const group = (id) => ({
  id,
  get name() {
    return t(`formats.group.${id}`);
  },
});
export const GROUPS = [group("web"), group("app"), group("table"), group("other")];

// `short` stands large on the shape of a file. `many` marks a file that has a place for several languages,
// and `bytes` one that is no text.
export const FORMATS = [
  { id: "json", name: "JSON", short: "JSON", ext: "json", group: "web" },
  { id: "flat-json", name: "Flat JSON", short: "JSON", ext: "json", group: "web" },
  { id: "i18next", name: "i18next", short: "JSON", ext: "json", group: "web" },
  { id: "yaml", name: "YAML", short: "YAML", ext: "yaml", group: "web" },
  { id: "flat-yaml", name: "Flat YAML", short: "YAML", ext: "yaml", group: "web" },
  { id: "rails-yaml", name: "Rails", short: "YAML", ext: "yml", group: "web" },
  { id: "android-xml", name: "Android", short: "XML", ext: "xml", group: "app" },
  { id: "compose-xml", name: "Compose", short: "XML", ext: "xml", group: "app" },
  { id: "ios-strings", name: "iOS", short: "iOS", ext: "strings", group: "app" },
  { id: "ios-stringsdict", name: "iOS plurals", short: "iOS", ext: "stringsdict", group: "app" },
  { id: "xcstrings", name: "String Catalog", short: "iOS", ext: "xcstrings", group: "app", many: true },
  { id: "apple-xliff", name: "Xcode XLIFF", short: "XLIFF", ext: "xliff", group: "app" },
  { id: "arb", name: "Flutter", short: "ARB", ext: "arb", group: "app" },
  { id: "xlsx", name: "Excel", short: "XLSX", ext: "xlsx", group: "table", many: true, bytes: true },
  { id: "csv", name: "CSV", short: "CSV", ext: "csv", group: "table", many: true },
  { id: "po", name: "PO", short: "PO", ext: "po", group: "other" },
  { id: "xliff", name: "XLIFF", short: "XLF", ext: "xlf", group: "other" },
  { id: "properties", name: "Java", short: "Java", ext: "properties", group: "other" },
  { id: "resx", name: ".NET", short: ".NET", ext: "resx", group: "other" },
];
/** A format by its id. One that a newer server has goes by that. */
export const formatOf = (id) => FORMATS.find((f) => f.id === id) || { id, name: id, short: "", ext: id, group: "other" };

// which texts come out, under the names that the strings page has for them
const outState = (id, key, icon) => ({
  id,
  icon,
  get name() {
    return t(key);
  },
});
export const OUT_STATES = [outState("", "word.all", "strings"), outState("translated", "formats.review", "eye"), outState("reviewed", "word.done", "check-double")];

/**
 * The name of a file, as the apps look for it: Flutter and Java read the language from the end of it, .NET
 * from before the extension, and Xcode the table. The base language has none in Java and .NET. `tag` is empty
 * for a file with several languages, and `part` numbers the files of an export that is too large for one.
 */
export function exportName({ format, tag = "", base = "", namespace = "", part = 0 }) {
  const { ext, many } = formatOf(format);
  const end = `${part ? `.${part}` : ""}.${ext}`;
  if (format === "xcstrings") return `${namespace || "Localizable"}${end}`;
  if (many && !tag) return `${namespace || "translations"}${end}`;
  const underscored = tag.replace(/-/g, "_");
  if (format === "arb") return `${namespace || "app"}_${underscored}${end}`;
  if (format === "properties") return `${namespace || "messages"}${tag === base ? "" : `_${underscored}`}${end}`;
  if (format === "resx") return `${namespace || "Strings"}${tag === base ? "" : `.${tag}`}${end}`;
  return `${namespace ? `${namespace}.` : ""}${tag}${end}`;
}

/** What is in the answer of an export: the text of the file, or its bytes. */
export const exportData = ({ data, encoding }) => (encoding === "base64" ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) : data);

// ---------- choosing one ----------

const ofGroup = (group, chosen) =>
  FORMATS.filter((f) => f.group === group).map((f) => html`<button type="button" class="chip chip--tap" data-format="${f.id}" aria-pressed="${String(f.id === chosen)}">${f.name}</button>`);

/** The groups, and under them the formats of the one that is open. */
export const formatPicker = (chosen) => html`<div class="fmt" data-formats>
    <div class="group" role="group" aria-label="${t("formats.kind")}">${GROUPS.map((g) => html`<button type="button" class="btn" data-kind="${g.id}" aria-pressed="${String(g.id === formatOf(chosen).group)}">${g.name}</button>`)}</div>
    <div class="chips" role="group" aria-label="${t("formats.label")}" data-of>${ofGroup(formatOf(chosen).group, chosen)}</div>
  </div>`;

/** A group that is opened has the format that was chosen in it last, or its first, so what comes out always shows.
 * What this gives back tells which format a press on one of the buttons picks. */
export function wireFormatPicker(picker, onPick) {
  const last = new Map(GROUPS.map((g) => [g.id, FORMATS.find((f) => f.group === g.id).id]));
  const formatBehind = (btn) => btn.dataset.format || last.get(btn.dataset.kind);
  picker.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-kind], [data-format]");
    if (!btn || btn.getAttribute("aria-pressed") === "true") return;
    const format = formatBehind(btn);
    const { group } = formatOf(format);
    last.set(group, format);
    if (btn.dataset.kind) {
      for (const b of picker.querySelectorAll("[data-kind]")) b.setAttribute("aria-pressed", String(b === btn));
      setHtml(picker.querySelector("[data-of]"), html`${ofGroup(group, format)}`);
    } else for (const b of picker.querySelectorAll("[data-format]")) b.setAttribute("aria-pressed", String(b === btn));
    onPick(format);
  });
  return formatBehind;
}

/** All of them as a menu, for openMenu(). */
export const formatMenu = (chosen, onPick) => ({
  label: t("formats.label"),
  items: GROUPS.flatMap((g) => [
    { type: "header", label: g.name },
    ...FORMATS.filter((f) => f.group === g.id).map((f) => ({ label: f.name, meta: `.${f.ext}`, current: f.id === chosen, onSelect: () => onPick(f.id) })),
  ]),
});

export const formatButton = (format, disabled = false) =>
  html`<button type="button" class="btn look__format" ${disabled ? html`disabled` : ""} data-format-of aria-haspopup="menu" aria-expanded="false" aria-label="${format ? t("formats.now", { format: formatOf(format).name }) : t("formats.choose")}"><span>${format ? formatOf(format).name : t("do.choose")}</span>${icon("chevron-down")}</button>`;
