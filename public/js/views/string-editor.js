// An open cell of the strings page: one text in one language, with what it takes to get it right. What the
// checks found stands under it, the placeholders it must keep, the words of the glossary and the texts of the
// memory are one press away, the machine can write a first version, its history is behind one button, and
// approving it takes one more.
import { api, enc, projectPath } from "../api.js";
import { t } from "../i18n.js";
import { nameOf } from "../strings.js";
import { nameSaid } from "../team.js";
import { el, html, modKey, setHtml, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass } from "../ui/look.js";
import { enter, enterAll, pop } from "../ui/motion.js";
import { toastError } from "../ui/toast.js";
import { announce, bones, chip, errorBox, setBusy, share, showErrorBox } from "../ui/widgets.js";
import { findingList, lengthShown } from "./findings.js";
import { matchList } from "./matches.js";
import { notStored, placeholdersOf } from "./shared.js";

// Letters get smaller as a text gets longer.
const sizeOf = (text) => (text.length > 240 ? "s" : text.length > 70 ? "m" : "");
const growsAlone = () => CSS.supports("field-sizing", "content");
const waitsForReview = (data) => Boolean(data.text) && data.state !== "reviewed";
// a text field writes every line break as \n
const asTyped = (text) => (text || "").replace(/\r\n?/g, "\n");

// ---------- history ----------

// What people call the model that had the last word on a text. An instance chooses its models (worker/frontier.ts),
// so the name comes from the id: "openai/gpt-6.2-sol" is GPT-6.2 Sol.
function modelName(id = "") {
  if (id === "@cf/google/gemma-4-26b-a4b-it") return "Gemma 4";
  const [, name] = /^(?:anthropic|openai|google)\/([\w.-]+)$/.exec(id ?? "") ?? [];
  return name && name.split("-").map((word) => word[0]?.toUpperCase() + word.slice(1)).join(" ").replace(/^Gpt /, "GPT-");
}

// Who made a change. An app names itself when it registers, so its name is unverified and never
// stands alone.
function whoMade(h, me) {
  if (h.actor_type === "user") return h.user ? (h.user.id === me?.id ? t("word.you") : nameSaid(h.user.name)) : t("word.someone");
  if (h.actor_type === "oauth_app") {
    const name = String(h.actor_name ?? "").trim();
    return name ? t("undo.byNamed", { type: h.actor_type, name }) : t("undo.by", { type: h.actor_type });
  }
  if (h.actor_type === "machine") {
    const name = modelName(h.context?.model);
    if (name) return t("editor.byModel", { name });
  }
  return ["machine", "memory", "api_key"].includes(h.actor_type) ? t("undo.by", { type: h.actor_type }) : t("word.unknown");
}

// What AI read for a text besides the text itself, in the order of what helps most. An older text, or one of
// an older server, says nothing of it.
export function whatWasRead(context) {
  if (!context) return [];
  const { pictures = 0, near = [], earlier, memory = 0, note, about, description, terms = 0 } = context;
  return [
    pictures && { icon: "image", say: t("editor.read.pictures", { n: pictures }) },
    description && { icon: "file-text", say: t("editor.read.description") },
    near.length && { icon: "strings", say: t("editor.read.near", { n: near.length }), tip: near.join(", ") },
    earlier && { icon: "history", say: t("editor.read.earlier") },
    memory && { icon: "library", say: t("editor.read.memory", { n: memory }) },
    terms && { icon: "book-open", say: t("editor.read.terms", { n: terms }) },
    note && { icon: "globe", say: t("editor.read.note") },
    about && { icon: "info", say: t("editor.read.about") },
  ].filter(Boolean);
}

// An entry whose text did not change is a review. What the newest one decided is what holds now; of
// an older one only that there was one is known. The text before a change stands in the entry below
// it, so it is in this one only when none of the `older` ones shows it.
const isReview = (h) => h.old_text !== null && h.old_text === h.new_text;
function historyItem(h, { older, newest, reviewed, tag, me }) {
  const review = isReview(h);
  const before = !review && h.old_text && !older.some((o) => !isReview(o) && o.new_text === h.old_text) ? html`<del lang="${tag}" dir="auto">${h.old_text}</del>${icon("arrow-right")}` : "";
  const what = review
    ? { icon: "check-double", say: t(!newest ? "editor.reviewChanged" : reviewed ? "editor.approved" : "editor.unapproved") }
    : h.new_text === ""
      ? { icon: "minus", say: t("editor.emptied") }
      : { icon: { machine: "sparkle", memory: "library" }[h.actor_type] || "pencil" };
  const read = review ? [] : whatWasRead(h.context);
  return html`<li>${icon(what.icon)}${before}${what.say ? html`<span>${what.say}</span>` : html`<span lang="${tag}" dir="auto">${h.new_text}</span>`}<span class="t-label">${whoMade(h, me)}, ${timeAgo(h.created_at)}</span>${read.length ? html`<span class="hist__read"><b>${t("editor.read")}</b>${read.map((it) => html`<span ${it.tip ? html`data-tip="${it.tip}"` : ""}>${icon(it.icon)}${it.say}</span>`)}</span>` : ""}</li>`;
}

// Shows a text's history in `slot`, or puts it away again; `btn` says which. `reviewed` is whether the text
// is approved now.
async function flipHistory(btn, slot, { slug, row, tag, me, signal, reviewed }) {
  const on = btn.getAttribute("aria-pressed") !== "true";
  btn.setAttribute("aria-pressed", String(on));
  slot.hidden = !on;
  if (!on) return;
  setHtml(slot, bones(2));
  try {
    const { namespace, key } = nameOf(row);
    const { data } = await api(projectPath(slug, `/translations/history?key=${enc(key)}&namespace=${enc(namespace)}&language=${enc(tag)}`), { signal });
    const context = { reviewed, tag, me };
    setHtml(slot, data.length ? html`<ol class="hist">${data.map((h, i) => historyItem(h, { ...context, older: data.slice(i + 1), newest: i === 0 }))}</ol>` : html`<p class="hist__none">${t("editor.noChanges")}</p>`);
  } catch (err) {
    if (err?.name !== "AbortError") setHtml(slot, errorBox({ box: true, err }));
  }
}

const historyButton = () => html`<button type="button" class="btn btn--text btn--icon btn--sm" data-do="history" aria-pressed="false" aria-label="${t("editor.history")}" data-tip="${t("editor.history")}">${icon("history")}</button>`;

// ---------- the glossary ----------

// The words of the glossary in the source text (wordsIn), each once: what it is there, and what it is
// here or that it stays as it is. A press puts it in the text.
export function wordChips(words, tag) {
  const once = [...new Map(words.map((w) => [w.entry, w])).values()];
  return html`${once.map(
    ({ entry, text }) =>
      html`<button type="button" class="btn btn--block btn--sm word-chip" data-put="${text}" ${entry.note ? html`data-tip="${entry.note}"` : ""}>${
        entry.keep ? html`<b>${text}</b> <span>${t("editor.neverTranslated")}</span>` : html`<span>${entry.term}</span> ${icon("arrow-right")} <b lang="${tag}" dir="auto">${text}</b>`
      }${entry.note ? html`<span class="word-chip__note">${entry.note}</span>` : ""}</button>`,
  )}`;
}

// ---------- a text that somebody else writes ----------

// The same cell for whoever may not write in it: the text in full, and its history. It answers to the same
// calls as the editor.
function stringReader({ slug, row, tag, name, said, isBase, data, slips, me, signal, talk, onDone }) {
  let over = false;
  const box = el(html`<div class="cell cell--open cell--read ${langClass(tag)}" data-mine role="group" tabindex="-1" aria-label="${said}, ${row.key}">
    <div class="cell__head">
      <b class="truncate">${name}</b>${isBase ? html`<span class="t-label truncate">${row.key}</span>` : ""}<span class="t-label truncate">${data.updated_at ? timeAgo(data.updated_at) : ""}</span>
      <span class="grow"></span>
      ${historyButton()}
      <button type="button" class="btn btn--text btn--icon btn--sm" data-do="close" aria-label="${t("do.close")}" data-tip="${t("editor.closeTip")}">${icon("x")}</button>
    </div>
    <p class="paper paper--read" data-size="${sizeOf(data.text || "")}" lang="${tag}" dir="auto">${data.text || html`<span class="muted">${t("editor.noText")}</span>`}</p>
    <ul class="flaws" data-flaws></ul>
    <div data-history hidden></div>
  </div>`);
  const check = (found) => setHtml(box.querySelector("[data-flaws]"), findingList(found, { writes: false }));
  check(slips);
  talk.join(box);
  const finish = (how) => {
    if (!over) onDone(how);
    over = true;
  };
  box.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-do]");
    if (btn?.dataset.do === "close") finish("cancel");
    else if (btn) flipHistory(btn, box.querySelector("[data-history]"), { slug, row, tag, me, signal, reviewed: data.state === "reviewed" });
  });
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    finish("cancel");
  });
  return {
    el: box,
    start: (part) => (part === "talk" ? talk.focus() : box.focus({ preventScroll: true })),
    async leave() {
      finish("leave");
      return true;
    },
    drop() {
      over = true;
    },
    draft: false,
    learn() {},
    check,
    renew() {},
    sent() {},
    refused() {},
  };
}

// ---------- the editor ----------

// `data` is what the server holds: { text, state, mt }. A base text's state is not in the list, so it
// comes with `unknown` and is asked for with `look()`. `words` are those of the glossary in the source
// text, and `slips` what the checks found in the stored one. Without `mayWrite` the cell is only to read, and
// without `mayReview` nothing is approved. `store` takes { text, approved, held } and sends it behind the cell, which
// is closed by then; `approved` is null when only the text counts. What does not get through comes back: `typed` is
// { text, err } of a text that was typed here and could not be stored, and `kept` one of those in whose place
// another one was stored meanwhile, which is only offered. The other callbacks answer with the new data: `save`
// (text) once it is stored, `fill` (the machine's text) and `fix` (the text without this finding, and whether that
// was found in the text as it is stored). `ignore` takes a finding out of sight, and `recall` answers with what the
// memory has. `talk` holds the comments (comments.js). `onDone(how)` is called once, when the cell can close:
// "cancel", "leave", "save" or "approve". `moved(change)` runs what makes the cell longer or shorter.
export function stringEditor(options) {
  if (!options.mayWrite) return stringReader(options);
  const { slug, row, tag, base, name, said, isBase, most, mayReview, me, signal, typed, kept, store, save, fill, fix, ignore, recall, look, talk, moved, onDone } = options;
  let { data: held, slips, words } = options;
  let busy = null;
  let over = false;
  const holes = isBase ? [] : placeholdersOf(row.base_text);
  const canFill = Boolean(fill) && Boolean(row.base_text);
  const box = el(html`<form class="cell cell--open ${langClass(tag)}" data-mine novalidate tabindex="-1" aria-label="${said}, ${row.key}">
    <div class="cell__head">
      <b class="truncate">${name}</b>${isBase ? html`<span class="t-label truncate">${row.key}</span>` : ""}<span class="t-label truncate" data-when></span>
      <span class="grow"></span>
      ${historyButton()}
      <button type="button" class="btn btn--text btn--icon btn--sm" data-do="close" aria-label="${t("do.close")}" data-tip="${t("editor.closeTip")}">${icon("x")}</button>
    </div>
    <label class="paper"><span class="sr-only">${t("editor.textFor", { language: said, key: row.key })}</span><textarea rows="1" lang="${tag}" dir="auto" maxlength="100000" spellcheck="true" ${most ? html`aria-description="${t("editor.atMost", { n: most })}"` : ""}></textarea>${most ? html`<span class="limit" data-limit aria-hidden="true"><i></i><b class="num"></b></span>` : ""}</label>
    ${errorBox({ box: true })}
    <ul class="flaws" data-flaws aria-label="${t("editor.flaws")}"></ul>
    <div class="chips" data-words role="group" aria-label="${t("editor.words")}" hidden></div>
    <div class="cell__acts">
      <div class="chips" data-holes></div>
      ${canFill ? html`<button type="button" class="btn btn--block" data-do="fill">${icon("sparkle")}<span>${t("do.fill")}</span></button>` : ""}
      <span class="grow"></span>
      <span class="chip chip--good" data-approved hidden>${icon("check-double")}${t("editor.approved")}</span>
      <button type="button" class="btn btn--block" data-do="approve" data-tip="${modKey} Shift Enter">${icon("check-double")}<span>${t("do.approve")}</span></button>
      <button type="submit" class="btn btn--block" data-tip="${modKey} Enter">${t("do.save")}</button>
    </div>
    <div data-history hidden></div>
    <div class="matches" data-matches role="group" aria-label="${t("editor.others")}" hidden></div>
  </form>`);
  const $ = (sel) => box.querySelector(sel);
  const area = $("textarea");
  const oops = $(".oops");
  const approveBtn = $('[data-do="approve"]');
  const saveBtn = $('[type="submit"]');
  const closeBtn = $('[data-do="close"]');
  const fillBtn = $('[data-do="fill"]');
  talk.join(box);
  // what is stored is what the field begins with, so the page can tell what was typed and not saved
  area.defaultValue = held.text || "";
  // what could not be stored is in the field again
  if (typed) area.value = typed.text;
  // the text to translate stands where the translation will
  if (!isBase && row.base_text) area.placeholder = row.base_text;

  // the line breaks of a file are no edit
  const changed = () => area.value !== asTyped(held.text);

  const showWords = () => {
    $("[data-words]").hidden = !words.length;
    setHtml($("[data-words]"), wordChips(words, tag));
  };

  // What the checks found is about the text as it is stored. While somebody types it stays where it is, only
  // paler, so nothing moves around the field.
  let shownSlips = null;
  const showSlips = (found = slips) => {
    if (shownSlips === found) return;
    shownSlips = found;
    const list = $("[data-flaws]");
    // the keyboard goes back to the text when what it stood on is gone
    if (list.contains(document.activeElement)) area.focus({ preventScroll: true });
    setHtml(list, findingList(found, { writes: true }));
  };

  // how much of the characters it may have a text takes
  let tooLong = false;
  const showLimit = () => {
    if (!most) return;
    const n = lengthShown(area.value);
    const slot = $("[data-limit]");
    slot.style.setProperty("--full", `${share(n, most)}%`);
    slot.lastElementChild.textContent = t("editor.ofMost", { n, most });
    slot.classList.toggle("is-over", n > most);
    if (n > most && !tooLong) announce(t("editor.longer", { n: most }));
    tooLong = n > most;
  };

  // What the memory has, after what was typed here before. A press takes a text in the place of what stands
  // there, and one more brings that back; it is an edit like any other, so the field's own undo knows it too.
  let matches = [];
  let before = null;
  const offer = (found) => {
    matches = [...(kept === null ? [] : [{ text: kept, typed: true }]), ...found];
    if (!matches.length) return;
    const list = $("[data-matches]");
    moved(() => {
      setHtml(list, matchList(matches, { slug, row, tag, base }));
      list.hidden = false;
    });
    enterAll(list.children);
    showMatches();
  };
  const showMatches = () => {
    for (const btn of box.querySelectorAll("[data-match]")) btn.setAttribute("aria-pressed", String(area.value === asTyped(matches[btn.dataset.match].text)));
  };
  const replaceText = (text) => {
    area.focus({ preventScroll: true });
    area.select();
    // the old command is the only one that the field can undo
    if (document.execCommand(text ? "insertText" : "delete", false, text) && area.value === text) return;
    area.value = text;
    area.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const takeMatch = (btn) => {
    const text = asTyped(matches[btn.dataset.match].text);
    if (area.value !== text) {
      // going from one to the next, what was there first is what comes back
      if (!matches.some((it) => asTyped(it.text) === area.value)) before = area.value;
      replaceText(text);
    } else if (before !== null) replaceText(before);
  };

  // the placeholders that the text had when it was looked at last
  let had = null;
  // What the buttons say follows the text: the loud one is the next step.
  const sync = () => {
    const text = area.value;
    const approved = !changed() && held.state === "reviewed" && Boolean(text);
    area.dataset.size = sizeOf(text || area.placeholder);
    if (!growsAlone()) {
      area.style.height = "auto";
      area.style.height = `${area.scrollHeight}px`;
    }
    setHtml(
      $("[data-holes]"),
      html`${holes.map((h) =>
        text.includes(h)
          ? chip(h, "good", { icon: "check" })
          : html`<button type="button" class="btn btn--warn btn--sm" data-put="${h}" aria-label="${t("editor.insert", { placeholder: h })}">${icon("plus")}<span>${h}</span></button>`,
      )}`,
    );
    const inIt = holes.filter((h) => text.includes(h));
    if (had) holes.forEach((h, i) => inIt.includes(h) && !had.includes(h) && pop($("[data-holes]").children[i]));
    had = inIt;
    if (!changed()) showSlips();
    $("[data-flaws]").classList.toggle("is-old", changed());
    showLimit();
    showMatches();
    if (fillBtn) fillBtn.hidden = Boolean(text);
    setHtml($("[data-when]"), held.updated_at ? timeAgo(held.updated_at) : "");
    approveBtn.hidden = Boolean(held.unknown) || !mayReview;
    $("[data-approved]").hidden = mayReview || !approved;
    approveBtn.disabled = !text;
    approveBtn.setAttribute("aria-pressed", String(approved));
    approveBtn.querySelector("span").textContent = t(approved ? "editor.approved" : "do.approve");
    approveBtn.classList.toggle("btn--lang", !changed() && waitsForReview(held));
    saveBtn.disabled = !changed();
    saveBtn.classList.toggle("btn--lang", changed());
    // closing this way drops what was typed
    closeBtn.setAttribute("aria-label", t(changed() ? "do.cancel" : "do.close"));
    closeBtn.dataset.tip = t(changed() ? "editor.cancelTip" : "editor.closeTip");
  };

  const fail = (err) => {
    showErrorBox(oops, err);
    if (err) area.setAttribute("aria-invalid", "true");
    else area.removeAttribute("aria-invalid");
  };
  // What went wrong with a text that is not stored. It counts as typed (app.js).
  const say = (err) => {
    area.dispatchEvent(new Event("input", { bubbles: true }));
    fail(err);
  };
  const isHere = () => box.contains(document.activeElement);
  const show = (data) => {
    held = data;
    area.value = held.text || "";
    area.defaultValue = area.value;
  };
  // What the machine writes or puts right has to be waited for, and the text cannot change under it. A button
  // that waits cannot keep the focus, so the text takes it.
  const work = async (btn, fn) => {
    fail(null);
    area.readOnly = true;
    if (isHere()) area.focus({ preventScroll: true });
    box.setAttribute("aria-busy", "true");
    setBusy(btn, true);
    try {
      held = await fn();
      return true;
    } catch (err) {
      // the page may be gone by now
      if (box.isConnected) fail(err);
      else toastError(err, t("oops.save"));
      return false;
    } finally {
      setBusy(btn, false);
      area.readOnly = false;
      box.removeAttribute("aria-busy");
      sync();
    }
  };
  const finish = (how) => {
    if (over) return;
    over = true;
    away.abort();
    onDone(how);
  };

  // Stores what changed, approves it when asked to, and closes. That is sent behind it. False while the machine
  // is at the text and could not do its part.
  const commit = (how) => {
    if (over) return Promise.resolve(true);
    if (busy) return busy;
    const approves = how === "approve";
    if (changed()) store({ text: area.value, approved: approves && area.value ? true : null, held });
    else if (approves && held.state !== "reviewed") store({ text: held.text, approved: true, held });
    finish(how);
    return Promise.resolve(true);
  };
  const cancel = () => {
    if (busy) return;
    if (changed()) announce(t("editor.dropped"));
    finish("cancel");
  };

  box.addEventListener("submit", (e) => {
    e.preventDefault();
    commit("save");
  });
  box.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn || busy) return;
    if (btn.dataset.match) {
      takeMatch(btn);
      return;
    }
    if (btn.dataset.put) {
      area.focus({ preventScroll: true });
      area.setRangeText(btn.dataset.put, area.selectionStart, area.selectionEnd, "end");
      area.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    switch (btn.dataset.do) {
      case "close":
        cancel();
        break;
      case "history":
        flipHistory(btn, $("[data-history]"), { slug, row, tag, me, signal, reviewed: held.state === "reviewed" });
        break;
      case "show": {
        area.focus({ preventScroll: true });
        // the places are those of the stored text
        if (changed()) break;
        const [from, to] = shownSlips[btn.closest("[data-flaw]").dataset.flaw].at.map((at) => asTyped(held.text.slice(0, at)).length);
        area.setSelectionRange(from, to);
        break;
      }
      case "fix": {
        const finding = shownSlips[btn.closest("[data-flaw]").dataset.flaw];
        // what is typed is stored first, and it is that text which is put right
        const asFound = !changed();
        busy = work(btn, async () => {
          if (changed()) {
            held = await save(area.value, held);
            area.defaultValue = area.value;
          }
          return fix(finding, asFound);
        }).then((ok) => {
          busy = null;
          if (!ok) return false;
          show(held);
          sync();
          if (!isHere()) finish("leave");
          return true;
        });
        break;
      }
      case "ignore": {
        const finding = shownSlips[btn.closest("[data-flaw]").dataset.flaw];
        fail(null);
        // a button that waits lets go of the keyboard, and a cell without it closes
        if (isHere()) area.focus({ preventScroll: true });
        const found = slips;
        slips = found.filter((it) => it !== finding);
        const left = slips;
        // it goes at once, also while the others wait for what is typed
        showSlips(shownSlips.filter((it) => it !== finding));
        ignore(finding).catch((err) => {
          if (!box.isConnected) return notStored(err, t("editor.ignoreFailed"), signal);
          if (slips === left) {
            slips = found;
            showSlips();
          }
          fail(err);
        });
        break;
      }
      case "fill":
        box.classList.add("is-filling");
        busy = work(btn, fill).then((ok) => {
          busy = null;
          box.classList.remove("is-filling");
          if (!ok) return false;
          show(held);
          sync();
          enter(area);
          if (!isHere()) finish("leave");
          else if (mayReview) approveBtn.focus({ preventScroll: true });
          return true;
        });
        break;
      case "approve":
        // pressed once more, an approval is taken back
        if (btn.getAttribute("aria-pressed") === "true") {
          store({ text: held.text, approved: false, held });
        } else commit("approve");
        break;
      default:
    }
  });
  area.addEventListener("input", () => {
    fail(null);
    sync();
  });
  box.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      commit(e.shiftKey && area.value && !approveBtn.hidden ? "approve" : "save");
    }
  });
  // a press on a button leaves the caret where it is
  box.addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) e.preventDefault();
  });

  // Leaving the cell saves it. That waits until a press is over: closing at once would move what is
  // being pressed away from under the pointer.
  const away = new AbortController();
  let pressed = false;
  let leaving = null;
  const pressOver = () => {
    pressed = false;
    if (!leaving) return;
    setTimeout(leaving, 40);
    leaving = null;
  };
  document.addEventListener("pointerdown", () => (pressed = true), { capture: true, signal: away.signal });
  document.addEventListener("pointerup", pressOver, { capture: true, signal: away.signal });
  document.addEventListener("pointercancel", pressOver, { capture: true, signal: away.signal });
  // A message is no other place: whoever presses Undo in one is still at this text, and gets back to it.
  let lent = false;
  const takeBack = () => {
    if (lent && document.activeElement === document.body) area.focus({ preventScroll: true });
    lent = false;
  };
  // once the page is left its own save is the last one
  let gone = false;
  box.addEventListener("focusout", (e) => {
    if (over || gone || box.contains(e.relatedTarget)) return;
    if (e.relatedTarget?.closest(".toasts")) {
      lent = true;
      return;
    }
    const leave = () => {
      if (!over && !gone && document.hasFocus() && !isHere()) commit("leave");
    };
    if (pressed) leaving = leave;
    else setTimeout(leave, 40);
  });
  // the page is left with the cell open: what was typed is kept
  signal.addEventListener(
    "abort",
    () => {
      gone = true;
      if (changed()) commit("leave");
      else finish("leave");
    },
    { once: true, signal: away.signal },
  );

  return {
    el: box,
    // Puts the keyboard in it, on the text, its Approve button or the comments, once it is on the page.
    start(part = "text") {
      showWords();
      sync();
      if (typed) say(typed.err);
      offer([]);
      recall?.(away.signal).then(
        (found) => over || offer(found),
        // without the memory a text can still be written
        () => {},
      );
      if (part === "talk") talk.focus();
      else if (part === "approve" && !approveBtn.disabled && !approveBtn.hidden) approveBtn.focus({ preventScroll: true });
      else {
        area.focus({ preventScroll: true });
        area.setSelectionRange(area.value.length, area.value.length);
      }
      if (!held.unknown) return;
      look()
        .then((now) => {
          if (over || busy) return;
          held = { ...held, state: now.state, mt: now.mt, updated_at: now.updated_at, unknown: false };
          sync();
        })
        .catch(() => {});
    },
    // Settles it before another cell opens; false when it has to stay.
    async leave() {
      if (busy && !(await busy)) return false;
      return commit("leave");
    },
    // The string is gone, and what was typed with it.
    drop() {
      over = true;
      away.abort();
    },
    get draft() {
      return !over && changed();
    },
    /** What stands in the field, also once the cell is closed. */
    get text() {
      return changed() ? area.value : held.text || "";
    },
    // The glossary came after the cell was opened.
    learn(found) {
      words = found;
      showWords();
    },
    // Newer findings of the checks, for the text as it is stored.
    check(found) {
      if (JSON.stringify(found) !== JSON.stringify(slips)) slips = found;
      if (!busy) sync();
      if (!over) takeBack();
    },
    // The text as the server has it now, after it was taken back for example. What is typed stays.
    renew(data) {
      if (over || busy || changed() || held.unknown) return;
      if (data.text === held.text) held = { ...held, state: data.state, mt: data.mt };
      else show(data);
      sync();
    },
    // The text as it will be is on its way. What was typed since stays.
    sent(data) {
      if (over) return;
      held = { ...held, ...data };
      area.defaultValue = held.text || "";
      fail(null);
      if (!busy) sync();
    },
    // What was stored here a moment ago did not get through, and it was opened again meanwhile. `stored` is what
    // it was typed over: what is in the field goes over no other text than that. Answers with whether the text that was refused is what stands here.
    refused({ stored, wanted, err }) {
      if (over) return false;
      held = { ...held, ...stored };
      area.defaultValue = held.text || "";
      // whatever waits for it here says so itself
      if (!busy) {
        sync();
        say(err);
      }
      return area.value === wanted.text;
    },
  };
}
