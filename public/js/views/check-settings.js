// What each check is worth to a project, an error, a warning or nothing, and over that to one language. A
// press is stored at once.
import { api, enc, projectPath } from "../api.js";
import { invalidateProject } from "../session.js";
import { html, nextId, plural, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { toastError } from "../ui/toast.js";
import { announce } from "../ui/widgets.js";
import { CHECKS, checkName, severityIcon } from "./findings.js";
import { langName, languageName, sameAsTag } from "./shared.js";

const LEVELS = [
  { id: "error", name: "Error", icon: severityIcon("error") },
  { id: "warning", name: "Warning", icon: severityIcon("warning") },
  { id: "off", name: "Off", icon: icon("eye-off") },
];
// languages that differ from the others, as many as a row has room for
const MARKS = 3;
// checks that a phone shows before it is asked for all of them (public/css/strings.css hides the rest)
const FIRST = 6;

// The checks of the server in the order of this page, and those that only a newer server has after them.
const codesOf = (project) => {
  const there = Object.keys(project.checks || {});
  return [...CHECKS.map((it) => it.code).filter((code) => there.includes(code)), ...there.filter((code) => !CHECKS.some((it) => it.code === code))];
};

/** Whether the server says what the checks of this project are worth. */
export const hasChecks = (project) => codesOf(project).length > 0;

export const checksTile = (project) =>
  html`<section class="tile set__checks" data-checks tabindex="-1" aria-label="Checks">
    <div class="set__head"><h2 class="t-head">Checks</h2><button type="button" class="btn btn--lg" data-scope aria-haspopup="menu" aria-expanded="false"></button></div>
    <ul class="rules">${codesOf(project).map(ruleMarkup)}</ul>
    <button type="button" class="btn btn--lg btn--wide rules__all" data-all>All ${codesOf(project).length} checks</button>
  </section>`;

const ruleMarkup = (code) => {
  const name = nextId("rule");
  return html`<li class="rule" data-code="${code}"><b>${checkName(code)}</b><span class="rule__own" data-own></span>
    <div class="rule__at" role="radiogroup" aria-label="${checkName(code)}">${LEVELS.map((l) => html`<label class="rule__is rule__is--${l.id}" data-tip="${l.name}"><input class="sr-only" type="radio" name="${name}" value="${l.id}" />${l.icon}<span>${l.name}</span></label>`)}</div></li>`;
};

export function wireChecks(tile, { project, signal }) {
  const { slug } = project;
  // the language that the levels are shown for, or null for all of them
  let scope = null;
  const button = tile.querySelector("[data-scope]");
  const rules = [...tile.querySelectorAll(".rule")];
  // what somebody set for the scope, and what counts there
  const held = () => (scope ? (scope.checks ||= {}) : project.checks);
  const levelOf = (code) => scope?.checks?.[code] ?? project.checks[code];

  const paint = () => {
    setHtml(button, html`${scope ? langShape(scope.tag, { own: false }) : icon("languages")}<span>${scope ? langName(scope) : "All languages"}</span>${icon("chevron-down")}`);
    button.className = `btn btn--lg${scope ? ` ${langClass(scope.tag)}` : ""}`;
    for (const rule of rules) {
      const { code } = rule.dataset;
      for (const input of rule.querySelectorAll("input")) input.checked = input.value === levelOf(code);
      const own = scope ? scope.checks?.[code] !== undefined : false;
      const others = scope ? [] : project.languages.filter((l) => l.checks?.[code] !== undefined && l.checks[code] !== project.checks[code]);
      const slot = rule.querySelector("[data-own]");
      const shown = `${own}:${others.map((l) => l.tag).join()}`;
      if (slot.dataset.shown === shown) continue;
      slot.dataset.shown = shown;
      const marks = others.length > MARKS ? others.slice(0, MARKS - 1) : others;
      setHtml(
        slot,
        own
          ? html`<button type="button" class="btn btn--text btn--icon" data-back aria-label="${checkName(code)} as in all languages" data-tip="As in all languages">${icon("undo")}</button>`
          : html`${marks.map((l) => html`<i class="may__in ${langClass(l.tag)}" data-tip="${langName(l)}: ${LEVELS.find((it) => it.id === l.checks[code])?.name.toLowerCase()}">${l.tag}</i>`)}${others.length > marks.length ? html`<i class="may__in l-off">+${others.length - marks.length}</i>` : ""}`,
      );
    }
  };

  // One request after the other, so that of two quick presses the last one counts. When it fails, the level
  // that the server is known to have comes back, not one that was pressed before and failed as well.
  let sending = Promise.resolve();
  const known = new Map();
  const set = (code, level) => {
    const [mine, target] = [scope, held()];
    const put = (is) => (is === undefined ? delete target[code] : (target[code] = is));
    const now = level === null ? undefined : level;
    const id = `${mine?.tag || ""} ${code}`;
    if (!known.has(id)) known.set(id, { level: target[code], presses: 0 });
    const last = known.get(id);
    const press = (last.presses += 1);
    put(now);
    paint();
    const path = mine ? `/languages/${enc(mine.tag)}` : "";
    sending = sending.then(async () => {
      try {
        await api(projectPath(slug, path), { method: "PATCH", body: { checks: { [code]: level } } });
        last.level = now;
        invalidateProject(slug);
      } catch (err) {
        // what was pressed after this stays
        if (press === last.presses) put(last.level);
        if (signal.aborted && !err.told) return;
        toastError(err, `${checkName(code)} didn’t change`);
        if (!signal.aborted) paint();
      }
    });
    return sending;
  };

  const show = (language) => {
    scope = language;
    paint();
    announce(scope ? languageName(scope.tag) : "All languages");
  };
  const ownOf = (l) => Object.keys(l.checks || {}).length;
  button.addEventListener("click", () =>
    openMenu(button, {
      align: "end",
      label: "Languages",
      search: project.languages.length > 8,
      searchPlaceholder: "Name or tag",
      items: [
        { label: "All languages", icon: "languages", current: !scope, onSelect: () => show(null) },
        ...project.languages.map((l) => {
          const english = languageName(l.tag);
          const own = ownOf(l) ? `${plural(ownOf(l), "check")} of its own` : "";
          return { label: langName(l), description: own || (sameAsTag(english, langName(l)) ? "" : english), keywords: `${l.tag} ${english}`, lead: langShape(l.tag), current: scope === l, onSelect: () => show(l) };
        }),
      ],
    }),
  );
  tile.addEventListener("change", (e) => {
    if (e.target.type === "radio" && e.target.checked) set(e.target.closest(".rule").dataset.code, e.target.value);
  });
  tile.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (btn && "back" in btn.dataset) {
      const rule = btn.closest(".rule");
      set(rule.dataset.code, null);
      rule.querySelector("input:checked")?.focus({ preventScroll: true });
    } else if (btn && "all" in btn.dataset) {
      tile.classList.add("is-all");
      rules[FIRST]?.querySelector("input:checked")?.focus({ preventScroll: true });
    }
  });
  paint();
}
