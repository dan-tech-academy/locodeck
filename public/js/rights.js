// What somebody may do in a project: one of five rights, each with everything of the one before it, and
// for the ones that write texts the languages it holds for. The server decides (worker/permissions.ts);
// the same rules here keep off the page what it would refuse. An access is { permission, languages },
// as the API sends it: `access` of an open project, and a project of a list, a person or an invite itself.
import { html } from "./ui/dom.js";
import { langClass } from "./ui/look.js";
import { langName, languageName } from "./views/shared.js";

// from the least to the most; `adds` is what comes with it on top of the ones before
export const RIGHTS = [
  { id: "view", name: "Can view", icon: "eye", adds: "Read and export" },
  { id: "translate", name: "Can translate", icon: "pencil", adds: "Write texts, fill with AI" },
  { id: "review", name: "Can review", icon: "check-double", adds: "Approve and send back" },
  { id: "edit", name: "Can edit", icon: "strings", adds: "Source texts, strings, glossary" },
  { id: "manage", name: "Can manage", icon: "settings", adds: "Languages, settings, webhooks" },
];
const rank = (permission) => RIGHTS.findIndex((r) => r.id === permission);
const nameOf = (permission) => (RIGHTS[rank(permission)] || RIGHTS[0]).name;
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

// What somebody new starts with. An app team invites a translator most of all, and this is the least
// that lets one work, in any language, without a way to break the strings the app is built on.
export const FIRST_RIGHT = { permission: "translate", languages: null };

/** What somebody starts with in one more project: the least they have in the others. `projects` are those of a person or an invite. */
export function startingRight(projects = []) {
  const [least] = [...projects].sort((a, b) => rank(a.permission) - rank(b.permission));
  return least ? { permission: least.permission, languages: least.languages } : FIRST_RIGHT;
}

// ---------- the rules ----------

// the rights that a list of languages can go with
export const takesLanguages = (permission) => permission !== "view" && permission !== "manage";

/** Whether this right, or a higher one, is there. */
export const may = (access, needed) => rank(access?.permission) >= rank(needed);

/** Whether texts of this language may be written, or with "review" approved. `language` is { tag, is_base }. */
export function mayWrite(access, language, needed = "translate") {
  // the texts of the base language are the source of all the others
  if (!may(access, language.is_base ? "edit" : needed)) return false;
  return !access.languages || access.languages.some((tag) => same(tag, language.tag));
}

/** The languages of a list, such as those of a project or of its figures, whose texts may be written. */
export const writable = (access, languages, needed = "translate") => languages.filter((l) => mayWrite(access, l, needed));

/** The languages that a right can be held to in a project: only whoever edits writes in the base one. */
export const languagesFor = (permission, languages) => (takesLanguages(permission) ? languages.filter((l) => permission === "edit" || !l.is_base) : []);

// ---------- in words ----------

// more languages than this are counted
const NAMED = 3;
const and = new Intl.ListFormat("en", { type: "conjunction" });

/** "Can translate Vietnamese and Japanese", "Can edit in 5 languages", or "Can view". */
export function rightSays({ permission, languages }) {
  const name = nameOf(permission);
  if (!languages) return name;
  if (!languages.length) return `${name} in no language`;
  if (languages.length > NAMED) return `${name} in ${languages.length} languages`;
  // one can edit a string, and only in a language
  return `${name}${permission === "edit" ? " in" : ""} ${and.format(languages.map(languageName))}`;
}

const MARKS = 4;
/** The same for the eye: the right, and the languages it is held to as marks in their colors. */
export function rightMarkup({ permission, languages }) {
  if (languages && !languages.length) return html`<span class="may">${nameOf(permission)} in no language</span>`;
  const tags = languages || [];
  const shown = tags.length > MARKS ? tags.slice(0, MARKS - 1) : tags;
  return html`<span class="may"><span>${nameOf(permission)}</span>${shown.map((tag) => html`<i class="may__in ${langClass(tag)}" data-tip="${langName({ tag })}">${tag}</i>`)}${tags.length > shown.length ? html`<i class="may__in l-off">+${tags.length - shown.length}</i>` : ""}</span>`;
}

// ---------- a refusal ----------

/** What to tell somebody whose right was not enough, from the project as it is now: "You can translate Vietnamese here. Ask Ana for more." */
export function refusedDetail(project) {
  const { permission, languages } = project.access;
  const now = `${rightSays({ permission, languages }).replace(/^Can/, permission === "view" ? "You can only" : "You can")} here.`;
  return permission === "manage" ? now : `${now} Ask ${String(project.owner?.name ?? "").trim() || "the owner"} for more.`;
}
