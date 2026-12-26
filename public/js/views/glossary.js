// The glossary: words that are never translated, and words that always read the same. AI follows it,
// and an open string shows which of its words it holds. A word is added above the list and changed
// where it stands, by whoever may edit; for everybody else it is a list to read.
import { api, projectPath } from "../api.js";
import { t } from "../i18n.js";
import { may, mayWrite, writable } from "../rights.js";
import { termKey } from "../terms.js";
import { projectNeeds, takenBack } from "../session.js";
import { patch, read } from "../store.js";
import { layered, send } from "../writes.js";
import { debounce, el, fmtNumber, fold, html, nextId, setHtml, setNew } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape } from "../ui/look.js";
import { enter, flip as moving } from "../ui/motion.js";
import { openMenu } from "../ui/menu.js";
import { toastError } from "../ui/toast.js";
import { announce, bones, chip, emptyState, fieldError, pageBar, setBusy, sure, switchButton } from "../ui/widgets.js";
import { makerForm, sayBack, sayLost, wireMaker } from "./owned.js";
import { isSameProject, langName, languageName, openProject } from "./shared.js";

// from this many words on, there is a search
const MANY = 12;

// ---------- what is stored ----------

// What a form changes about a word, as an entry of `set` in PATCH /glossary, or null for nothing. Only
// what is new is sent, so what someone else changed meanwhile stays. `keep` never goes along with
// translations: the API refuses both together, and translations alone turn it off. A word without an entry
// is `new`: the API adds it, and refuses it when someone else was faster.
export function wordPatch(entry, now) {
  const was = entry || { term: "", note: "", keep: false, translations: {} };
  const patch = {};
  if (now.term !== was.term) patch.term = now.term;
  if (now.note !== was.note) patch.note = now.note;
  const texts = now.keep ? [] : Object.entries(now.translations).filter(([tag, text]) => text !== (was.translations[tag] || ""));
  if (texts.length) patch.translations = Object.fromEntries(texts.map(([tag, text]) => [tag, text || null]));
  else if (now.keep !== was.keep) patch.keep = now.keep;
  if (!Object.keys(patch).length) return null;
  return entry ? { id: entry.id, ...patch } : { ...patch, new: true };
}

const sameTerm = (a, b) => termKey(a) === termKey(b);
/** The words in the order of the API. */
const sorted = (entries) => [...entries].sort((a, b) => a.term.localeCompare(b.term, "en") || (a.id < b.id ? -1 : 1));

/** A word as the API has it after a change with `patch` (worker/routes/glossary.ts), to show it before that. */
export function patched(entry, { term = entry.term, note = entry.note, keep, translations = {} }) {
  const texts = Object.fromEntries(Object.entries({ ...entry.translations, ...translations }).filter(([, text]) => text));
  const keeps = keep ?? (entry.keep && !Object.values(translations).some(Boolean));
  return { ...entry, term, note, keep: keeps, translations: keeps ? {} : texts };
}

// The words that match what was typed: by the word itself, its note or any of its translations.
export function findWords(entries, q) {
  const text = fold(q.trim());
  return text ? entries.filter((e) => fold([e.term, e.note, ...Object.values(e.translations)].join("\n")).includes(text)) : entries;
}

// ---------- markup ----------

const wordChip = (l, text) =>
  html`<span class="chip chip--lang ${langClass(l.tag)}">${langShape(l.tag, { own: false })}<span class="sr-only">${languageName(l.tag)}: </span><span lang="${l.tag}" dir="auto">${text}</span></span>`;

// `languages` are those of the project without its base language, in their order. A word that cannot be
// changed is no button.
export function wordRow(entry, languages, { edits = true } = {}) {
  const said = entry.keep ? chip(t("glossary.keep")) : languages.filter((l) => entry.translations[l.tag]).map((l) => wordChip(l, entry.translations[l.tag]));
  const term = edits ? html`<button type="button" class="word__term" data-edit aria-label="${t("glossary.edit", { term: entry.term })}">${entry.term}</button>` : html`<b class="word__term">${entry.term}</b>`;
  return html`<div class="word__say">${term}${entry.note ? html`<span class="t-label">${entry.note}</span>` : ""}</div>
    <div class="word__in">${said}</div>
    ${edits ? html`<button type="button" class="btn btn--text btn--icon" data-more aria-haspopup="menu" aria-expanded="false" aria-label="${t("do.moreFor", { name: entry.term })}">${icon("more-horizontal")}</button>` : ""}`;
}

// `languages` are the ones whose texts may be written, and `shut` those of the project that may not. A word
// that has a text in one of these cannot become one that is never translated, which would clear it.
export function wordForm(entry, languages, { shut = [] } = {}) {
  const id = nextId("word");
  const keep = Boolean(entry?.keep);
  const keeps = !shut.some((l) => entry?.translations[l.tag]);
  return makerForm({
    fields: html`<div class="word__what">
        <label class="field field--block"><span class="field__label">${t("glossary.word")}</span><input name="term" value="${entry?.term}" placeholder="${t("glossary.wordExample")}" maxlength="100" autocomplete="off" autocapitalize="off" /></label>
        <label class="field field--block"><span class="field__label">${t("glossary.note")}</span><input name="note" value="${entry?.note}" placeholder="${t("glossary.noteExample")}" maxlength="200" autocomplete="off" /></label>
      </div>
      ${keeps ? html`<div class="word__keep">${switchButton({ id, checked: keep, label: t("glossary.keep"), attrs: "data-keep" })}<label for="${id}">${t("glossary.keep")}</label></div>` : ""}
      <div class="word__langs" ${keep ? html`hidden` : ""}>${languages.map(
        (l) => html`<label class="field ${langClass(l.tag)}">${langShape(l.tag, { own: false })}<span class="field__label">${langName(l)}</span><input name="in:${l.tag}" value="${entry?.translations[l.tag]}" lang="${l.tag}" dir="auto" maxlength="100" autocomplete="off" autocapitalize="off" /></label>`,
      )}</div>`,
    end: entry ? html`<button type="button" class="btn btn--text btn--lg" data-drop aria-label="${t("glossary.delete", { term: entry.term })}"><span data-word>${t("do.delete")}</span></button>` : "",
    submit: t(entry ? "do.save" : "do.add"),
    cancel: entry ? t("do.cancel") : "",
  });
}

// The button beside the title. A glossary that is full says so there.
export function newWordButton({ count, limit, open }) {
  if (open) return html`<button type="button" class="btn btn--lg" data-new aria-expanded="true">${icon("x")}<span>${t("do.close")}</span></button>`;
  if (count >= limit) return html`<button type="button" class="btn btn--lg" data-new disabled><span>${t("glossary.full", { n: limit })}</span></button>`;
  return html`<button type="button" class="btn btn--primary btn--lg" data-new aria-expanded="false">${icon("plus")}<span>${t("glossary.new")}</span></button>`;
}

// ---------- the page ----------

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = ({ params }) => projectNeeds(params.slug, "/glossary");

export async function render(ctx) {
  const { slug } = ctx.params;
  const { signal } = ctx;
  ctx.setTitle(t("word.glossary"));
  setHtml(ctx.root, html`${pageBar({ title: t("word.glossary") })}<section class="tile">${bones(3)}</section>`);

  const loaded = await openProject(ctx, "/glossary");
  if (!loaded) return;
  const [project, { data, limit }] = loaded;
  const languages = project.languages.filter((l) => !l.is_base);
  const edits = may(project.access, "edit");
  const mine = writable(project.access, languages);
  const shut = project.languages.filter((l) => !mayWrite(project.access, l));
  const path = projectPath(slug, "/glossary");
  let entries = data;
  let q = "";
  ctx.setTitle(t("word.glossary"), project.name);

  setHtml(
    ctx.root,
    html`${pageBar({ title: t("word.glossary"), actions: html`<span data-top></span>` })}
    <div class="texts">
      <div class="tools" data-tools hidden><label class="search">${icon("search")}<input type="search" placeholder="${t("menu.search")}" aria-label="${t("glossary.search")}" maxlength="100" autocomplete="off" autocapitalize="off" spellcheck="false" /><span class="search__hits num" data-hits aria-hidden="true" hidden></span></label></div>
      <section class="tile list words" aria-label="${t("glossary.words")}" data-tile><div data-make data-mine hidden></div><ul></ul></section>
      <div data-none></div>
    </div>`,
  );
  const $ = (sel) => ctx.root.querySelector(sel);
  const [top, make, list, search] = [$("[data-top]"), $("[data-make]"), $("ul"), $(".search input")];

  // ---------- the list ----------

  // the row of each word, by its id; one that is open for editing is left alone until it closes
  const rows = new Map();
  const isOpen = (row) => row.classList.contains("is-open");
  const paintRow = (entry) => {
    let row = rows.get(entry.id);
    if (!row) {
      row = el(html`<li class="word" data-id="${entry.id}"></li>`);
      rows.set(entry.id, row);
    }
    if (isOpen(row)) return row;
    const held = row.contains(document.activeElement) && ["data-edit", "data-more"].find((name) => document.activeElement.hasAttribute(name));
    if (setNew(row, wordRow(entry, languages, { edits })) && held) row.querySelector(`[${held}]`)?.focus({ preventScroll: true });
    return row;
  };
  const paintTop = () => {
    const open = !make.hidden;
    const state = !edits ? "none" : open ? "open" : entries.length >= limit ? "full" : entries.length ? "new" : "none";
    if (top.dataset.state === state) return;
    top.dataset.state = state;
    const focused = top.contains(document.activeElement);
    // without a word the way to the first one is in the middle of the page
    setHtml(top, state === "none" ? "" : newWordButton({ count: entries.length, limit, open }));
    if (focused) top.querySelector("button")?.focus({ preventScroll: true });
  };
  const visible = () => [...list.children].filter((row) => !row.hidden);
  // Words come, go and change places where somebody sees it. A search is only another view of them.
  const paint = () => moving(visible, place);
  const place = () => {
    const found = new Set(findWords(entries, q));
    const ids = new Set(entries.map((e) => e.id));
    for (const [id, row] of rows) {
      // someone else deleted it: what is typed in its form stays until that closes
      if (ids.has(id) || isOpen(row)) continue;
      row.remove();
      rows.delete(id);
    }
    let next = list.firstElementChild;
    for (const entry of entries) {
      const row = paintRow(entry);
      row.hidden = !found.has(entry) && !isOpen(row);
      while (next && !ids.has(next.dataset.id)) next = next.nextElementSibling;
      // a row that is where it belongs is not moved, so it keeps the keyboard
      if (next === row) next = next.nextElementSibling;
      else list.insertBefore(row, next);
    }
    const shown = visible().length;
    $("[data-tools]").hidden = entries.length < MANY && !q;
    $("[data-hits]").hidden = !q;
    $("[data-hits]").textContent = fmtNumber(found.size);
    list.hidden = !shown;
    $("[data-tile]").hidden = !shown && make.hidden;
    paintNone(!shown && make.hidden);
    paintTop();
  };
  const paintNone = (none) => {
    const kind = !none ? "" : entries.length ? "match" : "words";
    const slot = $("[data-none]");
    if (slot.dataset.kind === kind) return;
    slot.dataset.kind = kind;
    if (kind === "match") {
      setHtml(slot, emptyState({ icon: "search", shape: "cookie12", palette: "violet", title: t("menu.none"), actions: html`<button type="button" class="btn btn--lang btn--lg" data-all>${t("do.showAll")}</button>` }));
    } else if (kind === "words" && !edits) {
      setHtml(slot, emptyState({ icon: "book-open", shape: "clover", palette: "lime", title: t("glossary.none") }));
    } else if (kind === "words") {
      setHtml(slot, emptyState({ icon: "book-open", shape: "clover", palette: "lime", title: t("glossary.empty.title"), text: t("glossary.empty.text"), actions: html`<button type="button" class="btn btn--lang btn--lg" data-new>${icon("plus")}<span>${t("glossary.new")}</span></button>` }));
    } else slot.replaceChildren();
  };

  // ---------- changes ----------

  // A word is on the list before the server has given it an id. Until then it goes by one of its own.
  const ids = new Map();
  let begun = 0;
  const idOf = (id) => ids.get(id) ?? id;
  const isNew = (id) => idOf(id).startsWith("new:");
  const words = layered(entries, () => {
    entries = words.now;
    patch(path, (kept) => ({ ...kept, data: entries.filter((e) => !isNew(e.id)) }), null, ctx);
    if (!signal.aborted) paint();
  });
  // One request at a time: every answer is the whole glossary, so an older one must not come last.
  const change = (of, work) => words.change(of, () => send(["glossary", slug], work));
  const ask = (body) => api(path, { method: "PATCH", body }).then((res) => res.data);
  // The server has a word now that went by an id of its own: its row stays the same one.
  const settleId = (id, real) => {
    const row = rows.get(id);
    ids.set(id, real);
    rows.delete(id);
    if (!row) return;
    row.dataset.id = real;
    rows.set(real, row);
  };

  const typed = (form) => ({
    term: form.elements.term.value.trim(),
    note: form.elements.note.value.trim(),
    keep: form.querySelector("[data-keep]")?.getAttribute("aria-checked") === "true",
    translations: Object.fromEntries(mine.map((l) => [l.tag, form.elements[`in:${l.tag}`].value.trim()])),
  });
  const isBlank = (form) => [...form.elements].every((f) => f.localName !== "input" || !f.value.trim());
  const fill = (form, now) => {
    for (const [name, text] of Object.entries({ term: now.term, note: now.note, ...Object.fromEntries(mine.map((l) => [`in:${l.tag}`, now.translations[l.tag]])) })) {
      form.elements[name].value = text;
      // so that the page knows it as a text that somebody typed
      form.elements[name].dispatchEvent(new Event("input", { bubbles: true }));
    }
    setKeep(form, now.keep);
  };
  const takenBy = (now, id) => {
    const twin = entries.find((e) => e.id !== id && sameTerm(e.term, now.term));
    return twin && fieldError("term", t("glossary.taken", { term: twin.term }));
  };
  // What a form says goes on the list at once and is sent behind it. When that fails, `back(err)` brings the
  // form back with all that was typed.
  const store = (form, entry, back) => {
    const now = typed(form);
    if (!now.term) throw fieldError("term", t("glossary.needsWord"));
    const taken = takenBy(now, entry && idOf(entry.id));
    if (taken) throw taken;
    if (wordPatch(entry, now)) save(entry, entry?.id ?? `new:${++begun}`, now, back);
    return now;
  };
  const save = async (entry, id, now, back) => {
    const whole = () => wordPatch(null, now);
    const part = () => (entry ? wordPatch({ ...entry, id: idOf(id) }, now) : whole());
    const put = (list) => {
      const old = list.find((e) => e.id === idOf(id));
      if (old) return sorted([...list.filter((e) => e !== old), patched(old, part())]);
      return isNew(id) ? sorted([...list, patched({ id, term: "", note: "", keep: false, translations: {} }, whole())]) : list;
    };
    const adds = isNew(id);
    try {
      await change(put, async () => {
        const first = isNew(id);
        const data = await ask({ set: [first ? whole() : part()] });
        const made = first && data.find((e) => sameTerm(e.term, now.term));
        if (made) settleId(id, made.id);
        return data;
      });
      if (adds && !signal.aborted) announce(t("glossary.added", { term: now.term }));
    } catch (err) {
      await notSaved(err, id, now, back, () => save(entry, id, now, back).then(() => takenBack(slug)));
    }
  };
  const notSaved = async (err, id, now, back, again) => {
    // someone else changed the glossary meanwhile: the list shows what is there now
    if (!ctx.isLeft && (err.status === 409 || err.status === 404)) {
      await reload().catch(() => {});
      if (!isNew(id) && !entries.some((e) => e.id === idOf(id))) err = fieldError("term", t("glossary.gone"));
      else err = takenBy(now, idOf(id)) || err;
    }
    if (!ctx.isLeft) return back(err);
    sayLost(err, t("glossary.notSaved", { term: now.term }), { again, typed: [now.note, ...Object.values(now.translations)].filter(Boolean).join(", ") });
  };
  const reload = async () => {
    const { data } = await read(path, { fresh: true, signal });
    words.take(data);
  };
  const say = (form, err) => sayBack(form, err, t("glossary.notSaved", { term: form.elements.term.value.trim() }));

  const setKeep = (form, on) => {
    form.querySelector("[data-keep]")?.setAttribute("aria-checked", String(on));
    form.querySelector(".word__langs").hidden = on;
  };
  const wireKeep = (form) => {
    const flip = form.querySelector("[data-keep]");
    flip?.addEventListener("click", () => setKeep(form, flip.getAttribute("aria-checked") !== "true"));
  };

  // ---------- a new word ----------

  const shutNew = () => {
    moving(visible, () => {
      make.hidden = true;
      make.replaceChildren();
      place();
    });
    ctx.root.querySelector("[data-new]:not([disabled])")?.focus({ preventScroll: true });
  };
  const openNew = () => {
    moving(visible, () => {
      setHtml(make, wordForm(null, mine));
      make.hidden = false;
      place();
    });
    const form = make.querySelector("form");
    enter(form, "drop");
    let cleared = 0;
    // the second press of a double click finds the form empty again
    form.addEventListener("submit", (e) => {
      if (!isBlank(form) || performance.now() - cleared > 500) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    });
    wireKeep(form);
    wireMaker(form, {
      signal,
      busy: t("doing.adding"),
      send: () => {
        const now = typed(form);
        return store(form, null, (err) => bringBack(now, err));
      },
      onDone: (sent) => {
        if (entries.length < limit) {
          // it stays open for the next word
          setBusy(form.querySelector('[type="submit"]'), false);
          form.reset();
          setKeep(form, false);
          cleared = performance.now();
          form.elements.term.focus({ preventScroll: true });
        } else {
          shutNew();
          focusWord(entries.find((e) => sameTerm(e.term, sent.term))?.id);
        }
      },
    });
    form.elements.term.focus({ preventScroll: true });
  };
  // A new word that was not added is in the form again. While that is in use for the next one, it gets a form
  // of its own on the list.
  const bringBack = (now, err) => {
    if (make.hidden) openNew();
    const form = make.querySelector("form");
    if (!isBlank(form)) return edit({ id: `new:${++begun}`, term: "", note: "", keep: false, translations: {} }, now, err);
    fill(form, now);
    say(form, err);
  };
  make.addEventListener("keydown", (e) => e.key === "Escape" && !e.isComposing && shutNew(), { signal });

  // ---------- a word that is there ----------

  const focusWord = (id) => (rows.get(idOf(id))?.querySelector("[data-edit], input") || ctx.root.querySelector("[data-new]:not([disabled])"))?.focus({ preventScroll: true });
  const remove = async (entry) => {
    const row = rows.get(idOf(entry.id));
    const near = visible();
    const next = near[near.indexOf(row) + 1] || near[near.indexOf(row) - 1];
    row?.classList.remove("is-open");
    const done = change(
      (list) => list.filter((e) => e.id !== idOf(entry.id)),
      // one that never got to the server has nothing to take away there
      async () => (isNew(entry.id) ? undefined : ask({ remove: [idOf(entry.id)] })),
    );
    focusWord(next?.dataset.id);
    try {
      await done;
      if (!signal.aborted) announce(t("glossary.deleted", { term: entry.term }));
    } catch (err) {
      toastError(err, t("glossary.stillThere", { term: entry.term }));
    }
  };
  // The form takes the row's place. `now` is what was typed for a word that could not be added.
  const edit = (entry, now = null, err = null) => {
    const isLost = now !== null;
    if (isLost) rows.set(entry.id, el(html`<li class="word is-open" data-id="${entry.id}"></li>`));
    const row = rows.get(idOf(entry.id));
    moving(visible, () => {
      row.classList.add("is-open");
      setHtml(row, wordForm(entry, mine, { shut }));
    });
    const form = row.querySelector("form");
    const close = () => {
      moving(visible, () => {
        row.classList.remove("is-open");
        place();
      });
      focusWord(entry.id);
    };
    // the same form again, with all that was typed in it
    const back = (err) => {
      const there = rows.get(idOf(entry.id)) ?? row;
      rows.set(idOf(entry.id), there);
      there.classList.add("is-open");
      setHtml(there, "").append(form);
      if (!there.isConnected) list.prepend(there);
      paint();
      say(form, err);
    };
    wireKeep(form);
    form.querySelector("[data-cancel]").addEventListener("click", close);
    form.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !e.isComposing) close();
    });
    const drop = form.querySelector("[data-drop]");
    drop.addEventListener("click", () => sure(drop, t("glossary.delete", { term: entry.term })) && remove(entry));
    wireMaker(form, { signal, busy: t("doing.saving"), send: () => store(form, entry, back), onDone: close });
    if (isLost) {
      drop.remove();
      fill(form, now);
      list.prepend(row);
      paint();
      say(form, err);
      return;
    }
    form.elements.term.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  };
  const moreMenu = (btn, entry) =>
    openMenu(btn, {
      align: "end",
      label: t("do.moreFor", { name: entry.term }),
      items: [
        { label: t("do.edit"), icon: "pencil", onSelect: () => edit(entry) },
        { label: t("do.delete"), icon: "trash", danger: true, ask: t("sure.ask"), onSelect: () => remove(entry) },
      ],
    });

  // ---------- what is pressed ----------

  const show = (text) => {
    q = text;
    place();
    if (q) announce(t("glossary.found", { n: findWords(entries, q).length }));
  };
  const searchSoon = debounce(() => show(search.value.trim()), 120);
  search.addEventListener("input", searchSoon);
  search.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !search.value) return;
    e.preventDefault();
    search.value = "";
    show("");
  });
  ctx.root.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest("[data-new], [data-edit], [data-more], [data-all]");
      if (!btn) return;
      if (btn.matches("[data-new]")) return make.hidden ? openNew() : shutNew();
      if (btn.matches("[data-all]")) {
        search.value = "";
        show("");
        return search.focus({ preventScroll: true });
      }
      const entry = entries.find((x) => x.id === btn.closest("[data-id]").dataset.id);
      if (btn.matches("[data-edit]")) edit(entry);
      else moreMenu(btn, entry);
    },
    { signal },
  );

  ctx.refresh = reload;
  ctx.renew = async () => {
    const now = await openProject(ctx, "/glossary");
    if (!now) return true;
    words.take(now[1].data);
    // a form that is open goes on with the languages it began with
    return isSameProject(project, now[0]);
  };

  place();
}
