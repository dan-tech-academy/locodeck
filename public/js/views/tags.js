// Tags: chips under a string's key, the surface that filters by them, where one can also rename a tag and
// take it off every string, and the field that gives tags to a string or to many.
import { api, enc, projectPath } from "../api.js";
import { t } from "../i18n.js";
import { el, fmtNumber, fold, html, nextId, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { flip } from "../ui/motion.js";
import { announce, bones, errorBox, fieldError, setBusy, showErrorBox, sure } from "../ui/widgets.js";
import { composing } from "./shared.js";
import { openSurface } from "./surface.js";

// as the server has them (worker/key-tags.ts)
const MOST_LETTERS = 60;
const TAGS_PER_STRING = 20;
const MOST_FILTERED = 50;

// ---------- names ----------

// The server tells tags apart without regard to the case of ASCII letters.
const plain = (tag) => tag.replace(/[A-Z]/g, (c) => c.toLowerCase());
export const sameTag = (a, b) => plain(a) === plain(b);

/** What is wrong with a tag, in a few words, or "". */
export function tagProblem(tag) {
  if (tag.length > MOST_LETTERS) return t("tags.tooLong", { n: MOST_LETTERS });
  if (tag.startsWith("-")) return t("tags.noHyphen");
  return /[,*\p{Cc}]/u.test(tag) ? t("tags.noComma") : "";
}

// ---------- the filter ----------

// A filter in the address and in requests, "ios,-old,release-*", as a list of { tag, not }. A tag that is
// asked for with and without counts as it was named last.
export function readTags(text) {
  const found = new Map();
  for (const item of String(text || "").split(",").map((s) => s.trim())) {
    const not = item.startsWith("-");
    const tag = (not ? item.slice(1) : item).trim();
    if (!tag || tag.startsWith("-") || tag.slice(0, -1).includes("*") || tag.length > MOST_LETTERS + 1) continue;
    found.delete(plain(tag));
    found.set(plain(tag), { tag, not });
  }
  return [...found.values()].slice(0, MOST_FILTERED);
}
export const writeTags = (filter) => filter.map(({ tag, not }) => `${not ? "-" : ""}${tag}`).join(",");
const without = (filter, tag) => filter.filter((f) => !sameTag(f.tag, tag));

/** The chips that say what the list is held to, each of which lets go of it. */
export const filterChips = (filter) =>
  filter.map(({ tag, not }) => html`<button type="button" class="held${not ? " held--not" : ""}" data-action="tag-off" data-name="${tag}" aria-label="${t(not ? "tags.withoutOff" : "tags.onlyOff", { tag })}">${icon(not ? "minus" : "tag")}<span class="truncate">${tag}</span>${icon("x")}</button>`);

// ---------- chips of a string ----------

// chips a row shows before the rest is one press away
const SHOWN = 3;

export function tagChips(tags, { filter = [], all = false } = {}) {
  if (!tags?.length) return "";
  const list = all || tags.length <= SHOWN + 1 ? tags : tags.slice(0, SHOWN);
  const on = (tag) => filter.some((f) => !f.not && sameTag(f.tag, tag));
  return html`<span class="tags">${list.map(
    (tag) => html`<button type="button" class="tag" data-nav="tag:${tag}" data-action="tag" data-name="${tag}" tabindex="-1" aria-pressed="${String(on(tag))}" aria-label="${t("tags.only", { tag })}"><span class="truncate">${tag}</span></button>`,
  )}${tags.length > list.length ? html`<button type="button" class="tag tag--more" data-nav="tags" data-action="tags-all" tabindex="-1" aria-label="${t("tags.more", { n: tags.length - list.length })}">+${tags.length - list.length}</button>` : ""}</span>`;
}

// ---------- the tags of a project ----------

/** A project's tags with how many strings have each. They are asked for when somebody needs them, and again after a change. */
export function projectTags(slug, signal) {
  let asked = null;
  return {
    get: () =>
      (asked ??= api(projectPath(slug, "/tags"), { signal })
        .then((r) => r.data)
        .catch((err) => {
          asked = null;
          throw err;
        })),
    forget() {
      asked = null;
    },
  };
}

// ---------- choosing tags to filter by ----------

const row = ({ tag, keys }, filter, edits) => {
  const has = filter.find((f) => sameTag(f.tag, tag));
  const open = tag.endsWith("*");
  return html`<li class="tagrow${has ? (has.not ? " is-not" : " is-on") : ""}" data-name="${tag}">
    <button type="button" class="tagrow__with" data-with aria-pressed="${String(Boolean(has) && !has.not)}">${icon(has ? (has.not ? "minus" : "check") : "tag")}<span class="tagrow__name">${tag}</span><span class="num">${keys === null ? "" : fmtNumber(keys)}</span></button>
    <button type="button" class="btn btn--text btn--icon btn--sm" data-without aria-pressed="${String(Boolean(has?.not))}" aria-label="${t("tags.without", { tag })}" data-tip="${t("tags.withoutIt")}">${icon("eye-off")}</button>
    ${edits && !open && keys !== null ? html`<button type="button" class="btn btn--text btn--icon btn--sm" data-edit aria-label="${t("tags.edit", { tag })}" data-tip="${t("do.rename")}">${icon("pencil")}</button>` : ""}
  </li>`;
};

// `filter()` is what holds now and `onFilter` gets another one; it answers once the page has taken it. With
// `edits` a tag can be renamed (`onRenamed(from, to)`) and taken off every string (`onTakeOff(tag,
// strings)`), which closes this unless it answers false.
export function openTagFilter(trigger, { slug, tags, filter, onFilter, edits = false, onRenamed, onTakeOff, signal }) {
  const surface = openSurface(trigger, {
    label: t("word.tags"),
    cls: "tagset",
    signal,
    body: html`<div class="menu__search"><input type="search" placeholder="${t("tags.find")}" aria-label="${t("tags.find")}" maxlength="60" autocomplete="off" autocapitalize="off" spellcheck="false" /></div><ul class="menu__scroll" data-tags></ul><p class="menu__empty" role="status" hidden></p>`,
  });
  const box = surface.el;
  const search = box.querySelector("input");
  const list = box.querySelector("[data-tags]");
  const none = box.querySelector(".menu__empty");
  let known = null;
  // What was pressed last, until the page has taken it: that can wait for a text to be stored, and what is
  // pressed next goes on from here.
  let wanted = null;
  const held = () => wanted || filter();

  const paint = () => {
    const typed = search.value.trim();
    const q = fold(typed);
    const now = held();
    const found = known.filter((t) => fold(t.tag).includes(q));
    // what is chosen stays at hand, also a start such as release-* and a tag that no string has any more
    const others = now.filter((f) => !known.some((t) => sameTag(t.tag, f.tag)) && fold(f.tag).includes(q)).map((f) => ({ tag: f.tag, keys: null }));
    // a start that several tags have filters by all of them, also by those that are still to come
    const start = typed.replace(/\*$/, "");
    const alike = start ? known.filter((t) => plain(t.tag).startsWith(plain(start))) : [];
    const open = alike.length > 1 && !tagProblem(start) && !others.some((t) => sameTag(t.tag, `${start}*`)) ? [{ tag: `${start}*`, keys: null }] : [];
    const rows = [...open, ...others, ...found];
    setHtml(list, html`${rows.map((t) => row(t, now, edits))}`);
    none.hidden = rows.length > 0;
    none.textContent = known.length ? t("menu.none") : t("tags.empty");
    search.parentElement.hidden = !known.length && !others.length;
  };
  const press = async (name, not) => {
    const now = held();
    const has = now.find((f) => sameTag(f.tag, name));
    const next = without(now, name);
    if (!has || has.not !== not) next.push({ tag: name, not });
    wanted = next;
    const taken = onFilter(next);
    paint();
    announce(t(has && has.not === not ? "tags.letGo" : not ? "tags.without" : "tags.only", { tag: name }));
    const again = list.querySelector(`[data-name="${CSS.escape(name)}"]`);
    again?.querySelector(not ? "[data-without]" : "[data-with]").focus({ preventScroll: true });
    await taken;
    if (wanted !== next || surface.signal.aborted) return;
    wanted = null;
    // the text could not be stored, so the list is still the one before
    if (writeTags(filter()) !== writeTags(next)) paint();
  };

  // the row turns into a field with its name
  const edit = (item) => {
    const { name } = item.dataset;
    const { keys } = known.find((t) => t.tag === name);
    const form = el(html`<form class="tagrow__form" novalidate>
      <label class="mini-field"><span class="sr-only">${t("tags.newName", { tag: name })}</span><input name="tag" value="${name}" maxlength="${MOST_LETTERS}" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
      <button type="submit" class="btn btn--primary btn--sm" disabled><span>${t("do.rename")}</span></button>
      <button type="button" class="btn btn--bad btn--sm" data-off>${t("tags.takeOffAll", { n: keys })}</button>
      ${errorBox({ box: true })}
    </form>`);
    const input = form.elements.tag;
    const submit = form.querySelector('[type="submit"]');
    const joins = () => known.find((t) => t.tag !== name && !sameTag(t.tag, name) && sameTag(t.tag, input.value.trim()));
    const back = () => {
      paint();
      list.querySelector(`[data-name="${CSS.escape(name)}"] [data-edit]`)?.focus({ preventScroll: true });
    };
    item.replaceChildren(form);
    item.className = "tagrow is-editing";
    input.focus();
    input.select();
    input.addEventListener("input", () => {
      submit.disabled = !input.value.trim() || input.value.trim() === name;
      submit.firstElementChild.textContent = joins() ? t("tags.join") : t("do.rename");
    });
    form.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      back();
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const to = input.value.trim();
      const oops = form.querySelector(".oops");
      if (submit.disabled) return;
      const wrong = tagProblem(to);
      showErrorBox(oops, wrong ? fieldError("tag", wrong) : null);
      if (wrong) return;
      // two tags that became one do not come apart again
      const other = joins();
      if (other && !sure(submit, t("tags.joinWith", { tag: name, other: other.tag }))) return;
      setBusy(submit, true);
      try {
        const now = await api(projectPath(slug, `/tags/${enc(name)}`), { method: "PATCH", body: { tag: to } });
        input.defaultValue = input.value;
        tags.forget();
        onRenamed(name, now.tag);
        known = await tags.get();
        if (surface.signal.aborted) return;
        paint();
        list.querySelector(`[data-name="${CSS.escape(now.tag)}"] [data-with]`)?.focus();
        announce(t("tags.renamed", { was: name, tag: now.tag }));
      } catch (err) {
        setBusy(submit, false);
        showErrorBox(oops, err);
      }
    });
    form.querySelector("[data-off]").addEventListener("click", () => onTakeOff(name, keys) !== false && surface.close());
  };

  list.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    const item = btn?.closest("[data-name]");
    if (!item || btn.closest("form")) return;
    if ("edit" in btn.dataset) edit(item);
    else press(item.dataset.name, "without" in btn.dataset);
  });
  box.addEventListener("keydown", (e) => {
    const down = e.key === "ArrowDown";
    if ((!down && e.key !== "ArrowUp") || e.target.closest("form")) return;
    e.preventDefault();
    // the arrows stay in the column they are in
    const column = e.target.matches("[data-without]") ? "[data-without]" : e.target.matches("[data-edit]") ? "[data-edit]" : "[data-with]";
    const all = [...list.querySelectorAll(".tagrow:not(.is-editing)")];
    const at = all.indexOf(e.target.closest(".tagrow")) + (down ? 1 : -1);
    if (at < 0) search.focus();
    else (all[at]?.querySelector(column) || all[at]?.querySelector("[data-with]"))?.focus();
  });
  search.addEventListener("input", () => known && paint());
  search.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || composing(e)) return;
    e.preventDefault();
    if (search.value.trim()) list.querySelector("[data-with]")?.click();
  });

  setHtml(list, bones(3));
  search.focus({ preventScroll: true });
  tags.get().then(
    (all) => {
      if (surface.signal.aborted) return;
      known = all;
      paint();
      if (search.parentElement.hidden) box.focus();
    },
    (err) => {
      if (surface.signal.aborted) return;
      setHtml(list, errorBox({ box: true, err }));
    },
  );
  return surface;
}

// ---------- giving tags ----------

// tags offered at a time
const OFFERED = 12;

// A field that holds tags as chips and offers those of the project, which `known` answers with, while one
// types; what was typed can be a new one. `quiet` offers nothing until the field is in use. `onChange` hears
// of every change, also in what is being typed.
export function tagField({ tags = [], known, label = t("word.tags"), quiet = false, onChange = () => {} }) {
  let held = [...tags];
  let all = [];
  let at = -1;
  const id = nextId("tags");
  const box = el(html`<div class="tagfield${quiet ? " tagfield--mini" : ""}">
    <div class="${quiet ? "mini-field" : "field field--block"}"><label class="${quiet ? "" : "field__label"}" for="${id}">${label}</label><div class="tagfield__in"><span class="tagfield__held" data-held></span><input id="${id}" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="${id}-list" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" /></div></div>
    <div class="tagfield__offers" id="${id}-list" role="listbox" aria-label="${t("tags.ofProject")}" hidden></div>
    ${errorBox()}
  </div>`);
  const input = box.querySelector("input");
  const offers = box.querySelector('[role="listbox"]');
  const oops = box.querySelector(".oops");
  const has = (tag) => held.some((t) => sameTag(t, tag));

  const paintHeld = () => {
    const slot = box.querySelector("[data-held]");
    const draw = () => setHtml(slot, html`${held.map((tag) => html`<button type="button" class="chip" data-drop="${tag}" aria-label="${t("tags.takeOff", { tag })}"><span class="truncate">${tag}</span>${icon("x")}</button>`)}`);
    if (box.isConnected) flip(() => slot.children, draw, { fresh: "pop", gone: "shrink", key: (chip) => chip.dataset.drop });
    else draw();
    input.placeholder = held.length ? "" : "ios, release-2.1";
  };
  const paintOffers = () => {
    const typed = input.value.trim();
    const q = fold(typed);
    const found = all
      .filter((t) => !has(t.tag) && fold(t.tag).includes(q))
      // the most used ones first, and before them those that start with what was typed
      .sort((a, b) => fold(b.tag).startsWith(q) - fold(a.tag).startsWith(q) || b.keys - a.keys)
      .slice(0, OFFERED);
    const fresh = typed && !has(typed) && !tagProblem(typed) && !all.some((t) => sameTag(t.tag, typed));
    at = Math.min(at, found.length + (fresh ? 0 : -1));
    const option = (tag, i, isNew) =>
      html`<button type="button" class="chip chip--tap" role="option" id="${id}-${i}" tabindex="-1" aria-selected="${String(i === at)}" data-add="${tag}">${isNew ? icon("plus") : ""}<span class="truncate">${tag}</span></button>`;
    setHtml(offers, html`${found.map((t, i) => option(t.tag, i, false))}${fresh ? option(typed, found.length, true) : ""}`);
    offers.hidden = !offers.children.length || (quiet && !box.contains(document.activeElement));
    input.setAttribute("aria-expanded", String(!offers.hidden));
    if (at >= 0) input.setAttribute("aria-activedescendant", `${id}-${at}`);
    else input.removeAttribute("aria-activedescendant");
  };
  const change = (next) => {
    held = next;
    at = -1;
    paintHeld();
    paintOffers();
    onChange();
  };
  // Takes in what was typed, several with commas between too. False when one of them is no tag.
  const add = (text) => {
    showErrorBox(oops, null);
    input.removeAttribute("aria-invalid");
    const fresh = text.split(",").map((t) => t.trim()).filter(Boolean);
    const wrong = fresh.map(tagProblem).find(Boolean) || (held.length + fresh.filter((t) => !has(t)).length > TAGS_PER_STRING ? t("tags.tooMany", { n: TAGS_PER_STRING }) : "");
    if (wrong) {
      input.setAttribute("aria-invalid", "true");
      showErrorBox(oops, wrong);
      return false;
    }
    input.value = "";
    const next = [...held];
    // in the spelling that the project knows
    for (const tag of fresh) if (!next.some((t) => sameTag(t, tag))) next.push(all.find((t) => sameTag(t.tag, tag))?.tag || tag);
    if (next.length !== held.length) change(next);
    else paintOffers();
    return true;
  };

  input.addEventListener("input", () => {
    at = -1;
    showErrorBox(oops, null);
    input.removeAttribute("aria-invalid");
    if (input.value.includes(",")) add(input.value);
    else {
      paintOffers();
      onChange();
    }
  });
  input.addEventListener("keydown", (e) => {
    if (composing(e)) return;
    const n = offers.hidden ? 0 : offers.children.length;
    if (e.key === "Enter" && (at >= 0 || input.value.trim())) {
      // Enter with nothing typed is the form's
      e.preventDefault();
      e.stopPropagation();
      add(at >= 0 ? offers.children[at].dataset.add : input.value);
    } else if (e.key === "Backspace" && !input.value && held.length) {
      const tag = held.at(-1);
      change(held.slice(0, -1));
      announce(t("tags.takenOff", { tag }));
    } else if (n && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      at = e.key === "ArrowDown" ? (at + 1) % n : (at <= 0 ? n : at) - 1;
      paintOffers();
      offers.children[at].scrollIntoView({ block: "nearest" });
    }
  });
  // a press on an offer leaves the keyboard in the field
  offers.addEventListener("mousedown", (e) => e.preventDefault());
  box.addEventListener("click", (e) => {
    const drop = e.target.closest("[data-drop]");
    const offer = e.target.closest("[data-add]");
    if (drop) {
      change(held.filter((t) => t !== drop.dataset.drop));
      announce(t("tags.takenOff", { tag: drop.dataset.drop }));
      input.focus({ preventScroll: true });
    } else if (offer) add(offer.dataset.add);
  });
  box.addEventListener("focusin", paintOffers);
  box.addEventListener("focusout", (e) => quiet && !box.contains(e.relatedTarget) && setTimeout(paintOffers, 80));

  paintHeld();
  const learn = () =>
    known().then(
      (list) => {
        all = list;
        if (box.isConnected) paintOffers();
      },
      // without them a tag can still be typed
      () => {},
    );
  if (quiet) input.addEventListener("focus", learn, { once: true });
  else learn();

  return {
    el: box,
    input,
    focus: () => input.focus({ preventScroll: true }),
    /** The tags as they would be with what is still being typed, as long as that is one. */
    get tags() {
      const typed = input.value.trim();
      return !typed || has(typed) || tagProblem(typed) ? held : [...held, typed];
    },
    /** The tags, once what is still being typed is among them; null when that is no tag. */
    read: () => (!input.value.trim() || add(input.value) ? held : null),
    set: (next) => change([...next]),
  };
}

export const sameTags = (a, b) => a.length === b.length && a.every((tag) => b.includes(tag));
