// An open cell of the strings page: one text in one language, with what it takes to get it right. The
// placeholders it must keep and the words of the glossary are one press away, the machine can write a
// first version, its history is behind one button, and approving it takes one more.
import { api, enc, projectPath } from "../api.js";
import { el, html, modKey, setHtml, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass } from "../ui/look.js";
import { toastError } from "../ui/toast.js";
import { announce, bones, chip, errorBox, setBusy, showErrorBox } from "../ui/widgets.js";
import { placeholdersOf, slipText } from "./shared.js";

// Letters get smaller as a text gets longer.
const sizeOf = (text) => (text.length > 240 ? "s" : text.length > 70 ? "m" : "");
const growsAlone = () => CSS.supports("field-sizing", "content");
const waitsForReview = (data) => Boolean(data.text) && data.state !== "reviewed";

// ---------- history ----------

// Who made a change. An app names itself when it registers, so its name is unverified and never
// stands alone.
function whoMade(h, me) {
  if (h.actor_type === "user") return h.user ? (h.user.id === me?.id ? "You" : h.user.name) : "Someone";
  if (h.actor_type === "oauth_app") {
    const name = String(h.actor_name ?? "").trim();
    return name ? `${name} (connected app)` : "Connected app";
  }
  return { machine: "AI", api_key: "API key" }[h.actor_type] || "Unknown";
}

// An entry whose text did not change is a review. What the newest one decided is what holds now; of
// an older one only that there was one is known. The text before a change stands in the entry below
// it, so it is in this one only when none of the `older` ones shows it.
const isReview = (h) => h.old_text !== null && h.old_text === h.new_text;
function historyItem(h, { older, newest, reviewed, tag, me }) {
  const review = isReview(h);
  const before = !review && h.old_text && !older.some((o) => !isReview(o) && o.new_text === h.old_text) ? html`<del lang="${tag}" dir="auto">${h.old_text}</del>${icon("arrow-right")}` : "";
  const what = review
    ? { icon: "check-double", say: !newest ? "Review changed" : reviewed ? "Approved" : "Approval taken back" }
    : h.new_text === ""
      ? { icon: "minus", say: "Emptied" }
      : { icon: h.actor_type === "machine" ? "sparkle" : "pencil" };
  return html`<li>${icon(what.icon)}${before}${what.say ? html`<span>${what.say}</span>` : html`<span lang="${tag}" dir="auto">${h.new_text}</span>`}<span class="t-label">${whoMade(h, me)}, ${timeAgo(h.created_at)}</span></li>`;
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
    const { data } = await api(projectPath(slug, `/translations/history?key=${enc(row.key)}&namespace=${enc(row.namespace)}&language=${enc(tag)}`), { signal });
    const context = { reviewed, tag, me };
    setHtml(slot, data.length ? html`<ol class="hist">${data.map((h, i) => historyItem(h, { ...context, older: data.slice(i + 1), newest: i === 0 }))}</ol>` : html`<p class="hist__none">No changes yet</p>`);
  } catch (err) {
    if (err?.name !== "AbortError") setHtml(slot, errorBox({ box: true, err }));
  }
}

const historyButton = html`<button type="button" class="btn btn--text btn--icon btn--sm" data-do="history" aria-pressed="false" aria-label="History" data-tip="History">${icon("history")}</button>`;

// ---------- the glossary ----------

// The words of the glossary in the source text (wordsIn), each once: what it is there, and what it is
// here or that it stays as it is. A press puts it in the text.
export function wordChips(words, tag) {
  const once = [...new Map(words.map((w) => [w.entry, w])).values()];
  return html`${once.map(
    ({ entry, text }) =>
      html`<button type="button" class="btn btn--block btn--sm word-chip" data-put="${text}" ${entry.note ? html`data-tip="${entry.note}"` : ""}>${
        entry.keep ? html`<b>${text}</b> <span>Never translated</span>` : html`<span>${entry.term}</span> ${icon("arrow-right")} <b lang="${tag}" dir="auto">${text}</b>`
      }${entry.note ? html`<span class="word-chip__note">${entry.note}</span>` : ""}</button>`,
  )}`;
}

// ---------- a text that somebody else writes ----------

// The same cell for whoever may not write in it: the text in full, and its history. It answers to the same
// calls as the editor.
function stringReader({ slug, row, tag, name, said, isBase, data, me, signal, onDone }) {
  let over = false;
  const box = el(html`<div class="cell cell--open cell--read ${langClass(tag)}" role="group" tabindex="-1" aria-label="${said}, ${row.key}">
    <div class="cell__head">
      <b class="truncate">${name}</b>${isBase ? html`<span class="t-label truncate">${row.key}</span>` : ""}<span class="t-label truncate">${data.updated_at ? timeAgo(data.updated_at) : ""}</span>
      <span class="grow"></span>
      ${historyButton}
      <button type="button" class="btn btn--text btn--icon btn--sm" data-do="close" aria-label="Close" data-tip="Close (Esc)">${icon("x")}</button>
    </div>
    <p class="paper paper--read" data-size="${sizeOf(data.text || "")}" lang="${tag}" dir="auto">${data.text || html`<span class="muted">No text yet</span>`}</p>
    <div data-history hidden></div>
  </div>`);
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
    start: () => box.focus({ preventScroll: true }),
    async leave() {
      finish("leave");
      return true;
    },
    drop() {
      over = true;
    },
    draft: false,
    learn() {},
    check() {},
  };
}

// ---------- the editor ----------

// `data` is what the server holds: { text, state, mt }. A base text's state is not in the list, so it
// comes with `unknown` and is asked for with `look()`. `words` are those of the glossary in the source
// text. Without `mayWrite` the cell is only to read, and without `mayReview` nothing is approved. The
// callbacks answer with the new data: `save` (text), `review` (approve or not) and `fill` (the machine's
// text). `onDone(how)` is called once, when the cell can close: "cancel", "leave", "save" or "approve".
export function stringEditor(options) {
  if (!options.mayWrite) return stringReader(options);
  const { slug, row, tag, name, said, isBase, mayReview, me, signal, save, review, fill, look, onDone } = options;
  let { data: held, slips, words } = options;
  let busy = null;
  let over = false;
  const holes = isBase ? [] : placeholdersOf(row.base_text);
  const canFill = Boolean(fill) && Boolean(row.base_text);
  const box = el(html`<form class="cell cell--open ${langClass(tag)}" novalidate tabindex="-1" aria-label="${said}, ${row.key}">
    <div class="cell__head">
      <b class="truncate">${name}</b>${isBase ? html`<span class="t-label truncate">${row.key}</span>` : ""}<span class="t-label truncate" data-when></span>
      <span class="grow"></span>
      ${historyButton}
      <button type="button" class="btn btn--text btn--icon btn--sm" data-do="close" aria-label="Close" data-tip="Close (Esc)">${icon("x")}</button>
    </div>
    <label class="paper"><span class="sr-only">${said} for ${row.key}</span><textarea rows="1" lang="${tag}" dir="auto" maxlength="100000" spellcheck="true"></textarea></label>
    ${errorBox({ box: true })}
    <div class="chips" data-words role="group" aria-label="Insert from the glossary" hidden></div>
    <div class="chips" data-slips hidden></div>
    <div data-history hidden></div>
    <div class="cell__acts">
      <div class="chips" data-holes></div>
      ${canFill ? html`<button type="button" class="btn btn--block" data-do="fill">${icon("sparkle")}<span>Fill</span></button>` : ""}
      <span class="grow"></span>
      <span class="chip chip--good" data-approved hidden>${icon("check-double")}Approved</span>
      <button type="button" class="btn btn--block" data-do="approve" data-tip="${modKey} Shift Enter">${icon("check-double")}<span>Approve</span></button>
      <button type="submit" class="btn btn--block" data-tip="${modKey} Enter">Save</button>
    </div>
  </form>`);
  const $ = (sel) => box.querySelector(sel);
  const area = $("textarea");
  const oops = $(".oops");
  const approveBtn = $('[data-do="approve"]');
  const saveBtn = $('[type="submit"]');
  const closeBtn = $('[data-do="close"]');
  const fillBtn = $('[data-do="fill"]');
  // what is stored is what the field begins with, so the page can tell what was typed and not saved
  area.defaultValue = held.text || "";
  // the text to translate stands where the translation will
  if (!isBase && row.base_text) area.placeholder = row.base_text;

  // a text field writes every line break as \n, so those of a file are no edit
  const changed = () => area.value !== (held.text || "").replace(/\r\n?/g, "\n");

  const showWords = () => {
    $("[data-words]").hidden = !words.length;
    setHtml($("[data-words]"), wordChips(words, tag));
  };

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
          : html`<button type="button" class="btn btn--warn btn--sm" data-put="${h}" aria-label="Insert ${h}">${icon("plus")}<span>${h}</span></button>`,
      )}`,
    );
    const slot = $("[data-slips]");
    // a missing placeholder is said by its button, and a check is about the text it was run on
    const others = changed() ? [] : slips.filter((s) => s.code !== "missing_placeholder");
    slot.hidden = !others.length;
    setHtml(slot, html`${others.map((s) => chip(slipText(s), "warn", { icon: "alert-triangle" }))}`);
    if (fillBtn) fillBtn.hidden = Boolean(text);
    setHtml($("[data-when]"), held.updated_at ? timeAgo(held.updated_at) : "");
    approveBtn.hidden = Boolean(held.unknown) || !mayReview;
    $("[data-approved]").hidden = mayReview || !approved;
    approveBtn.disabled = !text;
    approveBtn.setAttribute("aria-pressed", String(approved));
    approveBtn.querySelector("span").textContent = approved ? "Approved" : "Approve";
    approveBtn.classList.toggle("btn--lang", !changed() && waitsForReview(held));
    saveBtn.disabled = !changed();
    saveBtn.classList.toggle("btn--lang", changed());
    // closing this way drops what was typed
    const close = changed() ? "Cancel" : "Close";
    closeBtn.setAttribute("aria-label", close);
    closeBtn.dataset.tip = `${close} (Esc)`;
  };

  const fail = (err) => {
    showErrorBox(oops, err);
    if (err) area.setAttribute("aria-invalid", "true");
    else area.removeAttribute("aria-invalid");
  };
  const isHere = () => box.contains(document.activeElement);
  // One request at a time; the text cannot change under it. A button that waits cannot keep the
  // focus, so the text takes it.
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
      // the page may be gone by now, and the text with it
      if (box.isConnected) fail(err);
      else toastError(err, "Didn’t save");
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

  // Stores what changed, approves it when asked to, and closes. False when that did not work: the
  // cell stays open then, with what went wrong.
  const commit = (how) => {
    if (over) return Promise.resolve(true);
    if (busy) return busy;
    const approve = how === "approve" && held.state !== "reviewed";
    if (!changed() && !approve) {
      finish(how);
      return Promise.resolve(true);
    }
    busy = work(how === "approve" ? approveBtn : saveBtn, async () => {
      if (changed()) {
        held = await save(area.value);
        area.defaultValue = area.value;
      }
      return how === "approve" && held.text ? review(true) : held;
    }).then((ok) => {
      busy = null;
      if (ok) finish(how);
      return ok;
    });
    return busy;
  };
  const cancel = () => {
    if (busy) return;
    if (changed()) announce("Edit dropped");
    finish("cancel");
  };

  box.addEventListener("submit", (e) => {
    e.preventDefault();
    commit("save");
  });
  box.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn || busy) return;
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
      case "fill":
        busy = work(btn, fill).then((ok) => {
          busy = null;
          if (!ok) return false;
          area.value = held.text || "";
          area.defaultValue = area.value;
          sync();
          if (!isHere()) finish("leave");
          else if (mayReview) approveBtn.focus({ preventScroll: true });
          return true;
        });
        break;
      case "approve":
        // pressed once more, an approval is taken back
        if (btn.getAttribute("aria-pressed") === "true") {
          busy = work(btn, () => review(false)).then((ok) => {
            busy = null;
            return ok;
          });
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
  box.addEventListener("focusout", (e) => {
    if (over || box.contains(e.relatedTarget)) return;
    const leave = () => {
      if (!over && document.hasFocus() && !isHere()) commit("leave");
    };
    if (pressed) leaving = leave;
    else setTimeout(leave, 40);
  });
  // the page is left with the cell open: what was typed is kept
  signal.addEventListener("abort", () => (changed() ? commit("leave") : finish("leave")), { once: true, signal: away.signal });

  return {
    el: box,
    // Puts the keyboard in it, on the text or on its Approve button, once it is on the page.
    start(part = "text") {
      showWords();
      sync();
      if (part === "approve" && !approveBtn.disabled && !approveBtn.hidden) approveBtn.focus({ preventScroll: true });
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
    // The glossary came after the cell was opened.
    learn(found) {
      words = found;
      showWords();
    },
    // Newer findings of the checks, for the text as it is stored.
    check(found) {
      slips = found;
      if (!busy) sync();
    },
  };
}
