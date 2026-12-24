// The first line of a project without strings: whatever is typed is stored as a string, and its
// translation into every language of the project appears below it. Nobody needs a file, an agent or
// a key to see what the app does with their own words.
import { api, projectPath, enc } from "../api.js";
import { invalidateProject } from "../session.js";
import { html, plural, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape } from "../ui/look.js";
import { errorBox, setBusy, showErrorBox } from "../ui/widgets.js";
import { isPlanLimit } from "../plans.js";
import { addString, langName, mtErrorMessage, patiently, stringsHref, withHoles } from "./shared.js";

// languages translated side by side
const AT_ONCE = 4;
// how often, and how many times, a project that translates every new text by itself is asked for it
const LOOK_EVERY = 1500;
const LOOKS = 6;
// more languages than this stand closer together
const FEW = 6;
// languages to pick from where the project has none
const OFFERED = 3;

const cellMarkup = (slug, l, { mode, text = "", row = null }) => {
  const shape = langShape(l.tag, { own: false });
  const look = `first__in ${langClass(l.tag)}`;
  switch (mode) {
    case "wait":
      return html`<div class="${look}" aria-busy="true">${shape}<span class="wiggle" aria-hidden="true"></span></div>`;
    case "in":
      return html`<a class="${look} is-in" href="${stringsHref(slug, { langs: l.tag, q: row.key, open: row.namespace })}">${shape}<span lang="${l.tag}" dir="auto">${withHoles(text)}</span></a>`;
    case "again":
      return html`<button type="button" class="${look}" data-again="${l.tag}">${shape}<span>Try again</span></button>`;
    default:
      return html`<div class="${look}">${shape}<span>${langName(l)}</span></div>`;
  }
};

// `targets` are the languages of the project, and `offers` the ones to pick from while it has none.
export function firstLine(base, targets, offers) {
  return html`<section class="first" aria-label="Translate a line">
    <form class="first__say in" novalidate>
      <div class="first__text"><textarea name="text" rows="1" lang="${base.tag}" dir="auto" aria-label="A line from your app in ${langName(base)}" placeholder="Type a line from your app" maxlength="2000"></textarea></div>
      <button type="submit" class="btn btn--primary btn--icon" aria-label="Translate" data-tip="Translate">${icon("arrow-right")}</button>
    </form>
    ${errorBox({ box: true })}
    <div class="first__out${targets.length > FEW ? " first__out--many" : ""}${targets.length ? "" : " first__out--pick"}" data-out>${
      targets.length
        ? targets.map((l) => html`<div data-cell="${l.tag}" aria-live="polite"></div>`)
        : html`${offers.slice(0, OFFERED).map((o) => html`<button type="button" class="first__in ${langClass(o.tag)}" data-action="pick" data-tag="${o.tag}">${langShape(o.tag, { own: false })}<span>${o.name}</span></button>`)}<button type="button" class="first__in first__in--more" data-action="add"><span class="shape s-cookie12" aria-hidden="true">${icon("plus")}</span><span>More</span></button>`
    }</div>
    <div class="first__next" data-next></div>
  </section>`;
}

// `draft` keeps what is typed while the page is drawn anew, and `onCredits` hears what an answer says
// is left.
export function wireFirstLine(root, { slug, project, base, targets, signal, draft, onCredits }) {
  const form = root.querySelector(".first__say");
  const { text: field } = form.elements;
  const submit = form.querySelector('[type="submit"]');
  const oops = root.querySelector(".first > .oops");
  const cell = (tag) => root.querySelector(`[data-cell="${CSS.escape(tag)}"]`);
  const show = (l, state) => setHtml(cell(l.tag), cellMarkup(slug, l, state));

  // the string of each line typed here, and one whose key is in while its text was refused
  const lines = new Map();
  let half = null;
  // The line on show. One typed before it is still translated, only not shown any more.
  let current = null;

  // The field is as tall as its text, and a long line gets smaller letters.
  const fit = () => {
    field.style.setProperty("--len", Math.min(field.value.length, 80));
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  };

  const store = async (text) => {
    if (lines.has(text)) return lines.get(text);
    const row = half || (await addString(slug, { text }));
    half = row;
    await api(projectPath(slug, "/translations"), { method: "PUT", body: { namespace: row.namespace, key: row.key, language: base.tag, text } });
    half = null;
    // its translations by language, "" where the model had none, and the languages it is being asked for
    const line = { key: row.key, namespace: row.namespace, done: new Map(), asked: new Set() };
    lines.set(text, line);
    invalidateProject(slug);
    return line;
  };

  const stored = async (line, tag) => {
    const { data } = await api(projectPath(slug, `/translations/matrix?languages=${enc(tag)}&namespace=${enc(line.namespace)}&q=${enc(line.key)}&limit=200`), { signal });
    return data.find((r) => r.key === line.key)?.translations?.[tag]?.text || "";
  };
  const going = () => !signal.aborted;

  // Its translation into one language, "" when the model has no answer.
  const translate = async (line, tag) => {
    // such a project has it translated a moment after it is stored, and doing it here too would cost
    // its credits twice
    for (let n = 0; project.auto_mt && !line.done.has(tag) && n < LOOKS && going(); n++) {
      await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY));
      const text = await stored(line, tag);
      if (text) return text;
    }
    const res = await patiently(() => api(projectPath(slug, "/translate"), { method: "POST", body: { language: tag, namespace: line.namespace, keys: [line.key] }, signal }), { going });
    if (res?.credits) onCredits(res.credits);
    return res?.translated ? stored(line, tag) : "";
  };

  const fill = async (line, l) => {
    const paint = (state) => current === line && going() && show(l, state);
    try {
      const text = await translate(line, l.tag);
      line.done.set(l.tag, text);
      paint(text ? { mode: "in", text, row: line } : { mode: "again" });
    } catch (err) {
      if (!going() || err?.name === "AbortError") return;
      line.done.set(l.tag, "");
      paint({ mode: "again" });
      if (current !== line) return;
      const m = mtErrorMessage(err);
      showErrorBox(oops, isPlanLimit(err) ? err : `${m.title}. ${m.detail}`);
    } finally {
      line.asked.delete(l.tag);
    }
  };

  // Shows the line, and asks for what it lacks.
  const run = (line, list = targets) => {
    current = line;
    const left = [];
    for (const l of list) {
      const text = line.done.get(l.tag);
      show(l, text ? { mode: "in", text, row: line } : { mode: "wait" });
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
    if (submit.disabled) return;
    if (!text) return field.focus();
    if (!targets.length) return showErrorBox(oops, "Pick a language first.");
    showErrorBox(oops, null);
    setBusy(submit, true);
    let line;
    try {
      line = await store(text);
    } catch (err) {
      if (going()) showErrorBox(oops, err);
      return;
    } finally {
      setBusy(submit, false);
    }
    if (!going()) return;
    setHtml(root.querySelector("[data-next]"), html`<a class="btn btn--primary btn--lg" href="${stringsHref(slug)}"><span>${`See ${plural(lines.size, "string")}`}</span>${icon("arrow-right")}</a>`);
    // the next line replaces this one; on a touch screen the keyboard would cover the answers
    if (matchMedia("(pointer: coarse)").matches) field.blur();
    else if (field.value.trim() === text) field.select();
    run(line);
  });
  field.addEventListener("keydown", (e) => {
    // Enter ends the line, as in any other field; a line break takes Shift
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    form.requestSubmit();
  });
  field.addEventListener("input", () => {
    draft.text = field.value;
    fit();
  });
  root.querySelector("[data-out]").addEventListener("click", (e) => {
    const l = targets.find((x) => x.tag === e.target.closest("[data-again]")?.dataset.again);
    if (!l) return;
    showErrorBox(oops, null);
    run(current, [l]);
  });

  for (const l of targets) show(l, { mode: "idle" });
  field.value = draft.text;
  fit();
  field.focus({ preventScroll: true });
}
