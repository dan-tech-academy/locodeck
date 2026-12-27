// The control that gives somebody a right in a project, wherever that happens: in an invite, on the Team
// page and among the people of a project. The five rights stand on top of each other, and water rises to
// the chosen one: what is under water comes with it. Below are the languages it holds for, all of them
// until one is pressed.
import { api, projectPath, enc } from "../api.js";
import { t } from "../i18n.js";
import { getProject } from "../session.js";
import { isKept, patch, read } from "../store.js";
import { send } from "../writes.js";
import { el, html, nextId, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel } from "../ui/look.js";
import { openDialog } from "../ui/dialog.js";
import { fieldError, sure } from "../ui/widgets.js";
import { RIGHTS, languagesFor, rightMarkup, rightSays, takesLanguages } from "../rights.js";
import { langName } from "./shared.js";

const steps = [...RIGHTS].reverse();

// An access with the languages that a project still has for it.
const held = ({ permission, languages }, all) => ({
  permission,
  languages: languages && languagesFor(permission, all).filter((l) => languages.some((tag) => tag.toLowerCase() === l.tag.toLowerCase())).map((l) => l.tag),
});

// The project as it is kept, which is as good as asked for: who can choose a right here has seen its languages.
const projectOf = (slug) => (isKept(projectPath(slug)) ? read(projectPath(slug)) : getProject(slug));

// An access as the API takes it for a project. A right that is held to languages needs one.
export async function settled(slug, access) {
  if (!access.languages) return access;
  const now = held(access, (await projectOf(slug)).languages);
  if (!now.languages.length) throw fieldError("languages", t("rightPick.needsLanguage"));
  return now;
}

// Gives somebody on the team this right in a project, or takes them out of it without one.
async function storeRight(userId, slug, access) {
  if (access) return api(projectPath(slug, `/members/${enc(userId)}`), { method: "PUT", body: access });
  // Taking them out names the projects that stay, as they are now: one they left meanwhile must not come back.
  const { members } = await api("/v1/team");
  const projects = members.find((m) => m.user_id === userId)?.projects || [];
  return api(`/v1/team/members/${enc(userId)}`, { method: "PATCH", body: { projects: projects.map((p) => p.slug).filter((s) => s !== slug) } });
}

// A list of projects or of people in which `isIt` has this access now, or is not any more without one. `fresh` is
// what else is known of it, for a list that it was not in.
export function withRight(list, isIt, access, fresh) {
  const at = list.findIndex(isIt);
  if (!access) return at < 0 ? list : list.toSpliced(at, 1);
  return at < 0 ? [...list, { ...fresh, ...access }] : list.with(at, { ...list[at], ...access });
}

/**
 * The same for `person`, a member of the team, in `project`, and at once wherever it stands. What changes for one
 * of them goes one after the other: taking somebody out names all that stays.
 */
export function giveRight(person, { slug, name }, access) {
  const { user_id } = person;
  const sent = send(["rights", user_id], () => storeRight(user_id, slug, access));
  patch("/v1/team", ({ members }) => {
    const m = members.find((x) => x.user_id === user_id);
    if (m) m.projects = withRight(m.projects, (p) => p.slug === slug, access, { slug, name });
  }, sent);
  patch(projectPath(slug, "/members"), (res) => {
    res.data = withRight(res.data, (m) => m.user_id === user_id, access, { user_id, name: person.name, email: person.email, role: "member", suspended: Boolean(person.suspended) });
  }, sent);
  return sent;
}

// `who` names the person for a screen reader. The languages are those of the project, asked for here, and
// `onChange` gets the access after every choice.
export function rightControl({ slug, who, access: { permission, languages: before }, signal, onChange = () => {} }) {
  // the languages that were picked; null for all. They stay while a right without languages is looked at.
  let picked = before && [...before];
  let languages = null;
  const name = nextId("right");
  const box = el(html`<div class="right">
    <div class="right__steps l-peri" role="radiogroup" aria-label="${t("rightPick.steps", { who })}">
      <span class="wave" aria-hidden="true"></span>
      ${steps.map((r) => html`<label class="right__step"><input class="sr-only" type="radio" name="${name}" value="${r.id}" ${r.id === permission ? html`checked` : ""} />${icon(r.icon)}<b>${r.name}</b><span>${r.adds}</span></label>`)}
    </div>
    <div class="right__langs" role="group" aria-label="${t("rightPick.languages")}" data-langs></div>
  </div>`);
  const slot = box.querySelector("[data-langs]");

  // what is picked, less what the project has not once that is known
  const chosen = () => (picked && languages ? held({ permission, languages: picked }, languages).languages : picked) || [];
  const access = () => ({ permission, languages: takesLanguages(permission) && picked ? chosen() : null });

  const paintLevel = () => {
    const at = RIGHTS.findIndex((r) => r.id === permission);
    box.querySelector(".wave").style.setProperty("--level", (100 * (at + 1)) / RIGHTS.length);
  };
  const paintPicked = () => {
    const tags = chosen();
    for (const btn of slot.querySelectorAll("button")) btn.setAttribute("aria-pressed", String(btn.dataset.lang ? Boolean(picked) && tags.includes(btn.dataset.lang) : !picked));
  };
  // Where the languages do not count their place stays, so that nothing moves under the finger.
  const paintLangs = () => {
    const list = languagesFor(takesLanguages(permission) ? permission : "edit", languages || []);
    slot.classList.toggle("is-away", !takesLanguages(permission));
    setHtml(
      slot,
      languages && list.some((l) => !l.is_base)
        ? html`<button type="button" class="chip chip--tap" data-every>${t("word.allLanguages")}</button>${list.map(
            (l) => html`<button type="button" class="lang ${langClass(l.tag)}" data-lang="${l.tag}" aria-label="${tagLabel(l.tag, langName(l))}" data-tip="${langName(l)}">${langShape(l.tag, { own: false })}</button>`,
          )}`
        : "",
    );
    paintPicked();
  };

  box.addEventListener("change", (e) => {
    if (e.target.name !== name) return;
    permission = e.target.value;
    paintLevel();
    paintLangs();
    onChange(access());
  });
  slot.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const tag = btn.dataset.lang;
    // the first one pressed is the only one, and more join it
    if (!tag) picked = null;
    else if (!picked) picked = [tag];
    else picked = chosen().includes(tag) ? chosen().filter((t) => t !== tag) : [...chosen(), tag];
    paintPicked();
    onChange(access());
  });

  const take = (project) => {
    if (signal?.aborted || JSON.stringify(languages) === JSON.stringify(project.languages)) return;
    languages = project.languages;
    paintLangs();
    onChange(access());
  };

  paintLevel();
  // without them the right can still be chosen; storing it asks for them again, and says what is wrong
  projectOf(slug)
    .then(take)
    .then(() => getProject(slug))
    .then(take)
    .catch(() => {});

  return {
    el: box,
    focus: () => box.querySelector("input:checked").focus({ preventScroll: true }),
    access,
  };
}

// The control in a dialog, for one person and one project. `onSave` gets the access that was chosen, once the
// dialog is closed; with `onOut` there is a way to take the person out of the project, which asks once.
export function openRight({ who, project, access, saveLabel = t("do.save"), onSave, onOut = null }) {
  const d = openDialog({
    title: who,
    description: project.name,
    size: "sm",
    submitLabel: saveLabel,
    hideCancel: true,
    footNote: onOut ? html`<button type="button" class="btn btn--text btn--lg" data-out><span data-word>${t("rightPick.out")}</span></button>` : "",
    onSubmit: async () => {
      const access = await settled(project.slug, control.access());
      d.close(true);
      onSave(access);
    },
  });
  const control = rightControl({ slug: project.slug, who, access, signal: d.signal });
  d.body.append(control.el);
  control.focus();
  d.el.querySelector("[data-out]")?.addEventListener("click", (e) => {
    if (d.busy || !sure(e.currentTarget, t("rightPick.outOf", { who, project: project.name }))) return;
    d.close();
    onOut();
  });
  return d;
}

// What somebody has in one project: its name, and below it what they may do there. Pressed, it opens the
// control. `twin` is the ID of a project that shares its name with another one.
export const rightRow = ({ slug, name, ...access }, { twin = "", attrs = "" } = {}) =>
  html`<button type="button" class="job" data-job="${slug}" aria-label="${name}${twin ? ` ${twin}` : ""}: ${rightSays(access)}" ${attrs}><b class="truncate">${name}${twin ? html` <span class="mono">${twin}</span>` : ""}</b>${rightMarkup(access)}</button>`;
