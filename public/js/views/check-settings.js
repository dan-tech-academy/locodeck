// What each check is worth to a project, an error, a warning or nothing, and over that to one language. A
// press is stored at once.
import { api, enc, projectPath } from "../api.js";
import { t } from "../i18n.js";
import { patch } from "../store.js";
import { send } from "../writes.js";
import { html, nextId, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { announce } from "../ui/widgets.js";
import { CHECKS, checkName, severityIcon } from "./findings.js";
import { langName, languageName, notStored, sameAsTag } from "./shared.js";

const level = (id, name, icon) => ({
  id,
  icon,
  get name() {
    return t(name);
  },
});
const LEVELS = [level("error", "word.error", severityIcon("error")), level("warning", "word.warning", severityIcon("warning")), level("off", "checkRules.off", icon("eye-off"))];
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
  html`<section class="tile set__checks" data-checks tabindex="-1" aria-label="${t("checks.title")}">
    <div class="set__head"><h2 class="t-head">${t("checks.title")}</h2><button type="button" class="btn btn--lg" data-scope aria-haspopup="menu" aria-expanded="false"></button></div>
    <ul class="rules">${codesOf(project).map(ruleMarkup)}</ul>
    <button type="button" class="btn btn--lg btn--wide rules__all" data-all>${t("checkRules.all", { n: codesOf(project).length })}</button>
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
    setHtml(button, html`${scope ? langShape(scope.tag, { own: false }) : icon("languages")}<span>${scope ? langName(scope) : t("word.allLanguages")}</span>${icon("chevron-down")}`);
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
          ? html`<button type="button" class="btn btn--text btn--icon" data-back aria-label="${t("checkRules.resetIt", { check: checkName(code) })}" data-tip="${t("checkRules.reset")}">${icon("undo")}</button>`
          : html`${marks.map((l) => html`<i class="may__in ${langClass(l.tag)}" data-tip="${t("checkRules.levelIn", { language: langName(l), level: l.checks[code] })}">${l.tag}</i>`)}${others.length > marks.length ? html`<i class="may__in l-off">+${others.length - marks.length}</i>` : ""}`,
      );
    }
  };

  // One request after the other, so that of two quick presses the last one counts. When it fails, the level
  // that the server is known to have comes back, not one that was pressed before and failed as well.
  let waiting = 0;
  const known = new Map();
  const set = async (code, level) => {
    const [tag, target] = [scope?.tag ?? "", held()];
    const put = (checks, is) => (is === undefined ? delete checks[code] : (checks[code] = is));
    const now = level === null ? undefined : level;
    const id = `${tag} ${code}`;
    if (!known.has(id)) known.set(id, { level: target[code], presses: 0 });
    const last = known.get(id);
    const press = (last.presses += 1);
    put(target, now);
    paint();
    waiting += 1;
    const path = tag ? `/languages/${enc(tag)}` : "";
    const sent = send(["checks", slug], () => api(projectPath(slug, path), { method: "PATCH", body: { checks: { [code]: level } } }));
    patch(projectPath(slug), (kept) => {
      const of = tag ? kept.languages.find((l) => l.tag === tag) : kept;
      if (of) put((of.checks ||= {}), now);
    }, sent);
    try {
      await sent;
      last.level = now;
    } catch (err) {
      // what was pressed after this stays
      if (press === last.presses) put(target, last.level);
      notStored(err, t("checkRules.failed", { check: checkName(code) }), signal);
      if (!signal.aborted) paint();
    }
    waiting -= 1;
  };

  const show = (language) => {
    scope = language;
    paint();
    announce(scope ? languageName(scope.tag) : t("word.allLanguages"));
  };
  const ownOf = (l) => Object.keys(l.checks || {}).length;
  button.addEventListener("click", () =>
    openMenu(button, {
      align: "end",
      label: t("word.languages"),
      search: project.languages.length > 8,
      searchPlaceholder: t("languages.find"),
      items: [
        { label: t("word.allLanguages"), icon: "languages", current: !scope, onSelect: () => show(null) },
        ...project.languages.map((l) => {
          const english = languageName(l.tag);
          const own = ownOf(l) ? t("checkRules.own", { n: ownOf(l) }) : "";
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
  return {
    /** What the server says of them now, unless something is on its way. */
    renew(now) {
      if (waiting) return;
      project = now;
      scope = scope && (project.languages.find((l) => l.tag === scope.tag) ?? null);
      known.clear();
      paint();
    },
  };
}
