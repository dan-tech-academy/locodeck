// The first line of a project without strings: whatever is typed is stored as a string, and its
// translation into every language of the project appears below it. Nobody needs a file, an agent or
// a key to see what the app does with their own words.
import { api, projectPath, enc } from "../api.js";
import { t } from "../i18n.js";
import { invalidateProject } from "../session.js";
import { html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape } from "../ui/look.js";
import { errorBox, setBusy, showErrorBox } from "../ui/widgets.js";
import { isPlanLimit } from "../plans.js";
import { allSent, writing } from "../writes.js";
import { addString, composing, langName, mtErrorMessage, patiently, stringsHref, withHoles } from "./shared.js";

// languages translated side by side
const AT_ONCE = 4;
// A project that translates every new text by itself is looked at this often and for this long, which
// is longer than its work can take (GIVE_UP_MS in worker/auto-translate.ts).
const LOOK_EVERY = 1500;
const UNASKED_MS = 28_000;
// more languages than this stand closer together
const FEW = 6;
// languages to pick from where the project has none
const OFFERED = 3;

// What is typed on the page, kept while the page is drawn anew around it: the text in the field,
// the key and the string of each line, and the line on show. One typed before it is still translated,
// only not shown any more. `on` once a line was sent: from then on the page stays, though the project
// has strings.
export const firstLines = () => ({ on: false, text: "", keys: new Map(), lines: new Map(), current: null, storing: false, targets: [] });

const storedText = async (slug, line, tag, signal) => {
  const { data } = await api(projectPath(slug, `/translations/matrix?languages=${enc(tag)}&namespace=${enc(line.namespace)}&q=${enc(line.key)}&limit=200`), { signal });
  return data.find((r) => r.key === line.key)?.translations?.[tag]?.text || "";
};

// What a line says in a language, "" when the model has no answer. The model writes a named string
// again although it has a translation, and that costs its credits again. So a translation that may be
// there by now is looked for first (`look`), until the time `until` where one is on its way. And what is
// stored counts, not what the answer says, which tells nothing new when the model writes the same words
// again.
export async function translateLine(slug, line, tag, { look = false, until = 0, every = LOOK_EVERY, signal, onCredits = () => {} } = {}) {
  const going = () => !signal?.aborted;
  for (let more = look; more && going(); ) {
    more = Date.now() < until;
    if (more) await new Promise((resolve) => setTimeout(resolve, every));
    const text = await storedText(slug, line, tag, signal);
    if (text) return text;
  }
  // the memory may have filled it meanwhile, which costs nothing and stays
  const res = await patiently(() => api(projectPath(slug, "/translate"), { method: "POST", body: { language: tag, namespace: line.namespace, keys: [line.key], only_missing: true }, signal }), { going });
  if (!res) return "";
  if (res.credits) onCredits(res.credits);
  return storedText(slug, line, tag, signal);
}

const cellMarkup = (slug, l, { mode, text = "", line = null }) => {
  const look = `first__in ${langClass(l.tag)}`;
  // its name stands beside the shape only before there is anything else to say
  const shape = langShape(l.tag, { own: false, label: mode === "idle" ? "" : langName(l) });
  switch (mode) {
    case "wait":
      return html`<div class="${look}" aria-busy="true">${shape}<span class="wiggle" aria-hidden="true"></span></div>`;
    case "in":
      return html`<a class="${look} is-in" href="${stringsHref(slug, { langs: l.tag, q: line.key, open: line.namespace })}">${shape}<span lang="${l.tag}" dir="auto">${withHoles(text)}</span></a>`;
    case "again":
      return html`<button type="button" class="${look}" data-again="${l.tag}">${shape}<span>${t("do.tryAgain")}</span></button>`;
    default:
      return html`<div class="${look}" data-same="${slug} ${l.tag}">${shape}<span>${langName(l)}</span></div>`;
  }
};

// `targets` are the languages of the project, and `offers` the ones to pick from while it has none.
export function firstLine(base, targets, offers) {
  return html`<section class="first" aria-label="${t("firstLine.label")}">
    <form class="first__say in" novalidate>
      <div class="first__text"><textarea name="text" rows="1" lang="${base.tag}" dir="auto" aria-label="${t("firstLine.text", { language: langName(base) })}" placeholder="${t("firstLine.type")}" maxlength="2000"></textarea></div>
      <button type="submit" class="btn btn--primary btn--icon" aria-label="${t("do.translate")}" data-tip="${t("do.translate")}">${icon("arrow-right")}</button>
    </form>
    ${errorBox({ box: true })}
    <div class="first__out${targets.length > FEW ? " first__out--many" : ""}${targets.length ? "" : " first__out--pick"}" data-out>${
      targets.length
        ? targets.map((l) => html`<div data-cell="${l.tag}" aria-live="polite" tabindex="-1"></div>`)
        : html`${offers.slice(0, OFFERED).map((o) => html`<button type="button" class="first__in ${langClass(o.tag)}" data-action="pick" data-tag="${o.tag}">${langShape(o.tag, { own: false })}<span>${o.name}</span></button>`)}<button type="button" class="first__in first__in--more" data-action="add"><span class="shape s-cookie12" aria-hidden="true">${icon("plus")}</span><span>${t("firstLine.more")}</span></button>`
    }</div>
    <div class="first__next" data-next></div>
  </section>`;
}

// `typed` is a firstLines() that outlives the drawing of the page, and `onCredits` hears what an answer
// says is left.
export function wireFirstLine(root, { slug, project, base, targets, signal, typed, onCredits }) {
  const form = root.querySelector(".first__say");
  const { text: field } = form.elements;
  const submit = form.querySelector('[type="submit"]');
  const going = () => !signal.aborted;
  // Answers come after the page was drawn anew, or without this field: what they say goes to what
  // stands there then.
  const say = (err) => showErrorBox(root.querySelector(".first > .oops"), err);
  const show = (l, state) => {
    const cell = root.querySelector(`[data-cell="${CSS.escape(l.tag)}"]`);
    if (!cell) return;
    const focused = cell.contains(document.activeElement);
    setHtml(cell, cellMarkup(slug, l, state));
    if (focused) (cell.querySelector("a, button") || cell).focus({ preventScroll: true });
  };
  const showNext = () => {
    const next = root.querySelector(".first [data-next]");
    if (next) setHtml(next, html`<a class="btn btn--primary btn--lg" href="${stringsHref(slug)}"><span>${t("firstLine.see", { n: typed.lines.size })}</span>${icon("arrow-right")}</a>`);
  };

  // The field is as tall as its text, and a long line gets smaller letters.
  const fit = () => {
    field.style.setProperty("--len", Math.min(field.value.length, 80));
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  };

  const store = async (text) => {
    if (typed.lines.has(text)) return typed.lines.get(text);
    const { key, namespace } = typed.keys.get(text) || (await addString(slug, { text }));
    typed.keys.set(text, { key, namespace });
    try {
      await api(projectPath(slug, "/translations"), { method: "PUT", body: { namespace, key, language: base.tag, text } });
    } catch (err) {
      // A string whose text was refused is of no use. Without an answer the text may be stored, and
      // sending it again uses the same key.
      if (err.status >= 400 && err.status < 500) {
        typed.keys.delete(text);
        await api(projectPath(slug, `/keys/${enc(key)}?namespace=${enc(namespace)}`), { method: "DELETE" }).catch(() => {});
      }
      throw err;
    }
    // its translations by language, "" where there was none to be had, the languages asked for now, and
    // those that a project which translates by itself does without being asked, `until` then
    const line = { key, namespace, done: new Map(), asked: new Set(), unasked: new Set(project.auto_mt ? targets.map((l) => l.tag) : []), until: Date.now() + UNASKED_MS };
    typed.lines.set(text, line);
    invalidateProject(slug);
    return line;
  };

  const fill = async (line, l) => {
    const paint = (state) => typed.current === line && going() && show(l, state);
    // whoever tries again may have it already, and a project that fills itself is given the time
    const look = line.done.has(l.tag) || line.unasked.has(l.tag);
    try {
      // a language that was added a moment ago can be on its way to the server
      if (writing()) await allSent();
      const text = await translateLine(slug, line, l.tag, { look, until: line.unasked.has(l.tag) ? line.until : 0, signal, onCredits });
      line.done.set(l.tag, text);
      paint(text ? { mode: "in", text, line } : { mode: "again" });
    } catch (err) {
      if (!going() || err?.name === "AbortError") return;
      line.done.set(l.tag, "");
      paint({ mode: "again" });
      if (typed.current !== line || !typed.targets.some((t) => t.tag === l.tag)) return;
      const m = mtErrorMessage(err);
      say(isPlanLimit(err) ? err : `${m.title}. ${m.detail}`);
    } finally {
      line.asked.delete(l.tag);
    }
  };

  // Shows a line, and asks for what it lacks.
  const run = (line, list = typed.targets) => {
    typed.current = line;
    const left = [];
    for (const l of list) {
      const text = line.done.get(l.tag);
      show(l, text ? { mode: "in", text, line } : { mode: "wait" });
      if (text || line.asked.has(l.tag)) continue;
      line.asked.add(l.tag);
      left.push(l);
    }
    for (let n = Math.min(AT_ONCE, left.length); n > 0; n--) {
      (async () => {
        while (left.length && going()) await fill(line, left.shift());
      })();
    }
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = field.value.trim();
    if (typed.storing) return;
    if (!text) return field.focus();
    if (!targets.length) return say(t("firstLine.needsLanguage"));
    say(null);
    setBusy(submit, true);
    typed.on = true;
    typed.storing = true;
    let line;
    try {
      line = await store(text);
    } catch (err) {
      if (going()) say(err);
      return;
    } finally {
      typed.storing = false;
      setBusy(submit, false);
    }
    if (!going()) return;
    // it is stored, and no text that would be lost any more
    field.defaultValue = text;
    showNext();
    // the next line replaces this one; on a touch screen the keyboard would cover the answers
    if (matchMedia("(pointer: coarse)").matches) field.blur();
    else if (field.value.trim() === text) field.select();
    run(line);
  });
  field.addEventListener("keydown", (e) => {
    // Enter ends the line, as in any other field; a line break takes Shift
    if (e.key !== "Enter" || e.shiftKey || composing(e)) return;
    e.preventDefault();
    form.requestSubmit();
  });
  field.addEventListener("input", () => {
    typed.text = field.value;
    fit();
  });
  root.querySelector("[data-out]").addEventListener("click", (e) => {
    const l = targets.find((x) => x.tag === e.target.closest("[data-again]")?.dataset.again);
    if (!l) return;
    say(null);
    run(typed.current, [l]);
  });

  typed.targets = targets;
  // a language that was taken out took its translations with it
  for (const line of typed.lines.values()) for (const tag of line.done.keys()) if (!targets.some((l) => l.tag === tag)) line.done.delete(tag);
  for (const l of targets) show(l, { mode: "idle" });
  if (typed.lines.size) showNext();
  if (typed.current) run(typed.current);
  field.value = typed.text;
  fit();
  field.focus({ preventScroll: true });
}
