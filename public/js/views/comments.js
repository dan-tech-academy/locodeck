// Comments on a string, in its open cell: the threads that stand on it in one language or on the string as a
// whole. Somebody asks, names people with an @, answers, and resolves what is settled. The rules are the
// server's (worker/routes/comments.ts); who may resolve or delete is worked out here too, so that no button
// stands there that it would refuse.
import { api, enc, projectPath } from "../api.js";
import { listOf, rich, t } from "../i18n.js";
import { may, mayWrite } from "../rights.js";
import { navigate } from "../router.js";
import { baseLanguage, begunComments, getMe } from "../session.js";
import { nameOf, sendAbout } from "../strings.js";
import { namesIn } from "../team.js";
import { debounce, el, fold, html, modKey, nextId, setHtml, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langShape, personShape } from "../ui/look.js";
import { enter, flip as slide, partWith } from "../ui/motion.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, bones, errorBox, setBusy, showErrorBox, sure } from "../ui/widgets.js";
import { send } from "../writes.js";
import { readComments, renewBell } from "./bell.js";
import { composing, langName, notStored, stringsHref } from "./shared.js";
import { byWhom } from "./undo.js";

// as the server has it (worker/comments.ts)
const MOST_LETTERS = 5000;
// people offered at a time
const OFFERED = 8;
// how many times the list is asked for more to find the one thread that a link names, or that an answer was begun in
const LOOKED_FOR = 20;
// how long a comment is on the screen until it counts as read, and how much of its edges lies under the bars
const READ_AFTER = 600;
const EDGE = 80;

// ---------- the text of a comment ----------

const LINK = /https?:\/\/[^\s<>"]+/g;

// Addresses in a text can be pressed. What ends the sentence behind one is no part of it.
function linked(text) {
  const out = [];
  let from = 0;
  for (const m of text.matchAll(LINK)) {
    const url = m[0].replace(/[.,;:!?'’”]+$/, "").replace(/\)+$/, (end) => (m[0].includes("(") ? end : ""));
    out.push(text.slice(from, m.index), html`<a class="link" href="${url}" target="_blank" rel="noopener noreferrer nofollow">${url}</a>`);
    from = m.index + url.length;
  }
  return [...out, text.slice(from)];
}

/** A comment's text with the people it names marked and its links to press. `me` is the ID of whoever reads. */
export function commentText(comment, me = "") {
  return html`${namesIn(comment, (name, id) => html`<b class="named${id && id === me ? " named--you" : ""}">@${name}</b>`, linked)}`;
}

/** What to tell the writer of names that are nobody's in the project; "" when there are none. */
export const saysNobody = (names = []) => (names.length ? t("thread.nobody", { names: listOf(names.map((name) => name.replace(/^@/, "")), "disjunction") }) : "");

/**
 * Where the people named in a text stand once it was edited: before the edit they stay, after it they move
 * along, and a name that was changed is none any more.
 */
export function moveNames(names, before, after) {
  const least = Math.min(before.length, after.length);
  let from = 0;
  while (from < least && before[from] === after[from]) from++;
  let rest = 0;
  while (rest < least - from && before[before.length - 1 - rest] === after[after.length - 1 - rest]) rest++;
  const to = before.length - rest;
  const by = after.length - before.length;
  return names.flatMap((name) => (name.end <= from ? [name] : name.start >= to ? [{ ...name, start: name.start + by, end: name.end + by }] : []));
}

// The name that is typed right before the caret: an @ that no word or address runs into, and what follows.
const NAMING = /(?:^|[^\p{L}\p{M}\p{N}_%+])@([^\n@]{0,60})$/u;
export function nameBefore(text) {
  const typed = NAMING.exec(text)?.[1];
  return typed === undefined ? null : { at: text.length - typed.length - 1, typed };
}

/** The people to offer for what was typed after the @: whose name begins with it, then who has a word that does. */
export function peopleFor(people, typed) {
  const q = fold(typed);
  const fits = people
    .map((person) => {
      const name = fold(person.name);
      return { person, rank: name.startsWith(q) ? 0 : name.split(/\s+/).some((word) => word.startsWith(q)) || (q && fold(person.email).startsWith(q)) ? 1 : 2 };
    })
    .filter(({ rank }) => rank < 2);
  return fits
    .sort((a, b) => a.rank - b.rank || a.person.name.localeCompare(b.person.name))
    .slice(0, OFFERED)
    .map(({ person }) => person);
}

// ---------- how many ----------

const countOf = (row, tag) => row.comments?.[tag] || 0;
const threadsSay = (n) => t("thread.open", { n });

/** The mark of a string or a cell with open threads, or with a comment that somebody began here. "" without. */
export const talkMark = ({ open, begun }) =>
  open || begun ? html`<span class="talks" aria-hidden="true">${icon(begun ? "pencil" : "message")}${open ? html`<b class="num">${open}</b>` : ""}</span>` : "";
export const talkSays = ({ open, begun }) => [open ? threadsSay(open) : "", begun ? t("thread.begun") : ""].filter(Boolean).join(", ");

// ---------- the field ----------

const growsAlone = () => CSS.supports("field-sizing", "content");

// A comment behind what was typed in its field since.
function behind(now, comment) {
  const lead = now?.text.trim() ? `${now.text}\n\n` : "";
  const names = comment.names.map((name) => ({ ...name, start: name.start + lead.length, end: name.end + lead.length }));
  return { text: lead + comment.text, names: [...(lead ? now.names : []), ...names], whole: lead ? now.whole : comment.whole };
}

// A field for a comment. What is typed is kept (`kept` is { get, keep, drop } for this place). `onSend` gets
// { text, names, whole } and shows it in its thread, and the field is free for the next one. `was` is the comment
// that is changed. `whole` offers to speak of the whole string instead of one language, and `onCancel` drops a change.
function commentField({ label, says, sends, kept, people, was = { text: "", names: [] }, whole = false, onSend, onCancel = null }) {
  const id = nextId("say");
  const begun = kept.get() || { ...was, whole: false };
  const box = el(html`<div class="say">
    <label class="say__in"><span class="sr-only">${label}</span><textarea rows="1" dir="auto" maxlength="${MOST_LETTERS}" aria-autocomplete="list" aria-controls="${id}"></textarea></label>
    <div class="chips say__people" id="${id}" role="listbox" aria-label="${t("thread.people")}" hidden></div>
    <div class="say__do">
      <button type="button" class="btn btn--text btn--icon btn--sm" data-at aria-label="${t("thread.name")}" data-tip="${t("thread.name")}">${icon("at")}</button>
      ${whole ? html`<button type="button" class="chip chip--tap" data-whole aria-pressed="false">${t("thread.whole")}</button>` : ""}
      <span class="grow"></span>
      ${onCancel ? html`<button type="button" class="btn btn--text btn--sm" data-cancel>${t("do.cancel")}</button>` : ""}
      <button type="button" class="btn btn--sm" data-send data-tip="${modKey} Enter">${icon(onCancel ? "check" : "send")}<span>${sends}</span></button>
    </div>
    ${errorBox({ box: true })}
  </div>`);
  const $ = (sel) => box.querySelector(sel);
  const area = $("textarea");
  const offers = $('[role="listbox"]');
  const sendBtn = $("[data-send]");
  const wholeBtn = $("[data-whole]");
  let { text: before, names, whole: isWhole } = begun;
  area.value = before;
  // everybody else in the project, once they are known
  let known = null;
  let offered = [];
  let at = 0;
  // the @ whose offers were sent away
  let shut = -1;

  const keep = () => {
    if (area.value.trim() && area.value !== was.text) kept.keep({ text: area.value, names, whole: isWhole });
    else kept.drop();
  };
  const sync = () => {
    box.classList.toggle("has-text", Boolean(area.value) || Boolean(onCancel));
    sendBtn.disabled = !area.value.trim() || area.value === was.text;
    sendBtn.classList.toggle("btn--lang", !sendBtn.disabled);
    area.placeholder = says(isWhole);
    wholeBtn?.setAttribute("aria-pressed", String(isWhole));
    if (growsAlone()) return;
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight}px`;
  };
  const fail = (err) => {
    showErrorBox($(".oops"), err);
    if (err) area.setAttribute("aria-invalid", "true");
    else area.removeAttribute("aria-invalid");
  };

  const naming = () => {
    if (area.selectionStart !== area.selectionEnd || document.activeElement !== area) return null;
    const now = nameBefore(area.value.slice(0, area.selectionStart));
    return now && now.at !== shut && !names.some((name) => name.start === now.at) ? now : null;
  };
  const paintOffers = () => {
    const now = known?.length ? naming() : null;
    const had = offered.length;
    offered = now ? peopleFor(known, now.typed) : [];
    at = Math.min(at, Math.max(0, offered.length - 1));
    setHtml(
      offers,
      html`${offered.map((p, i) => html`<button type="button" class="chip chip--tap" role="option" id="${id}-${i}" tabindex="-1" data-person="${i}" aria-selected="${String(i === at)}">${personShape({ name: p.name }, { size: 32 })}<span class="truncate">${p.name}</span></button>`)}`,
    );
    offers.hidden = !offered.length;
    if (offered.length) area.setAttribute("aria-activedescendant", `${id}-${at}`);
    else area.removeAttribute("aria-activedescendant");
    if (offered.length && !had) announce(t("thread.offered", { n: offered.length }));
  };
  // Puts something in the place of a part of the text, so that the field's own undo knows it.
  const put = (from, to, text) => {
    area.focus({ preventScroll: true });
    area.setSelectionRange(from, to);
    // the old command is the only one that the field can undo
    if (document.execCommand("insertText", false, text)) return;
    area.setRangeText(text, from, to, "end");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const pick = (person) => {
    const { at: from } = naming();
    const end = area.selectionStart;
    const name = `@${person.name}`;
    put(from, end, /^\s/.test(area.value.slice(end)) ? name : `${name} `);
    names = [...names, { id: person.user_id, name: person.name, start: from, end: from + name.length }];
    at = 0;
    keep();
    paintOffers();
  };

  const learnPeople = () => {
    if (known) return;
    people().then(
      (all) => {
        known = all;
        $("[data-at]").hidden = !all.length;
        paintOffers();
      },
      // without the list a name can still be typed
      () => {},
    );
  };

  const sendIt = () => {
    if (sendBtn.disabled) return;
    fail(null);
    const text = area.value;
    const comment = { text, names: names.filter((n) => text.slice(n.start, n.end) === `@${n.name}`).sort((a, b) => a.start - b.start), whole: isWhole };
    // a button that has nothing to send cannot keep the focus
    if (box.contains(document.activeElement)) area.focus({ preventScroll: true });
    clear();
    onSend(comment);
  };
  const clear = () => {
    kept.drop();
    [area.value, before, names] = ["", "", []];
    sync();
    paintOffers();
  };

  area.addEventListener("input", () => {
    names = moveNames(names, before, area.value);
    before = area.value;
    at = 0;
    if (nameBefore(area.value.slice(0, area.selectionStart))?.at !== shut) shut = -1;
    fail(null);
    keep();
    sync();
    paintOffers();
  });
  area.addEventListener("keydown", (e) => {
    if (composing(e)) return;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      sendIt();
      return;
    }
    if (!offered.length || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      at = (at + (e.key === "ArrowDown" ? 1 : offered.length - 1)) % offered.length;
      paintOffers();
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      pick(offered[at]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      shut = naming().at;
      paintOffers();
    }
  });
  area.addEventListener("keyup", (e) => /^(Arrow(Left|Right)|Home|End)$/.test(e.key) && paintOffers());
  area.addEventListener("click", paintOffers);
  area.addEventListener("focus", () => {
    learnPeople();
    paintOffers();
  });
  area.addEventListener("blur", paintOffers);
  // a press on a button leaves the keyboard in the field
  box.addEventListener("mousedown", (e) => e.target.closest("button") && e.preventDefault());
  box.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    if (btn.dataset.person) pick(offered[btn.dataset.person]);
    else if (btn === sendBtn) sendIt();
    else if (btn === wholeBtn) {
      isWhole = !isWhole;
      keep();
      sync();
    } else if ("cancel" in btn.dataset) self.cancel();
    else if ("at" in btn.dataset) {
      const caret = area.selectionEnd;
      shut = -1;
      // an @ in the middle of a word names nobody
      put(area.selectionStart, caret, /(^|\s)$/.test(area.value.slice(0, area.selectionStart)) ? "@" : " @");
    }
  });

  const self = {
    el: box,
    focus() {
      area.focus({ preventScroll: true });
      area.setSelectionRange(area.value.length, area.value.length);
    },
    // Takes in what was typed elsewhere, or could not be sent, behind what stands here.
    add(comment) {
      const [from, to] = area.value ? [area.selectionStart, area.selectionEnd] : [comment.text.length, comment.text.length];
      ({ text: before, names, whole: isWhole } = behind({ text: area.value, names, whole: isWhole }, comment));
      area.value = before;
      area.setSelectionRange(from, to);
      keep();
      sync();
    },
    fail,
    clear,
    // Drops a change that is not wanted any more; false when there is none to drop.
    cancel() {
      if (!onCancel) return false;
      kept.drop();
      onCancel();
      return true;
    },
  };
  sync();
  return self;
}

// ---------- the threads of a string ----------

// Puts `nodes` into `list` in their order and takes out what else is there. What stands right already is not
// moved, so a field that somebody types in keeps the keyboard.
function arrange(list, nodes) {
  for (const node of [...list.children]) if (!nodes.includes(node)) node.remove();
  let last = null;
  for (const node of nodes) {
    const here = last ? last.nextElementSibling : list.firstElementChild;
    if (here !== node) list.insertBefore(node, here);
    last = node;
  }
}

// A button that waits or goes cannot keep the keyboard, and without it the cell would take itself for left. So what
// the button stands in, `by`, holds it meanwhile.
const hold = (node, by = node) => node.contains(document.activeElement) && by.focus({ preventScroll: true });

/** The comments of a project's strings. `onCount(row)` hears when a string has more or fewer open threads, and
 * `moved(change)` runs what makes a cell longer or shorter. `isLeft()` says whether the page goes. */
export function projectTalk({ slug, project, signal, isLeft, onCount, moved }) {
  const { access, languages } = project;
  const base = baseLanguage(project).tag;
  const find = (tag) => languages.find((l) => l.tag === tag);
  let me = null;
  let begun = null;
  // the cells with a comment that was begun and not sent
  let places = null;
  const ready = getMe().then((user) => {
    me = user;
    begun = begunComments(user.id);
  });
  // whoever opens threads hears of it, and nobody else has to
  ready.catch(() => {});

  // What somebody else wrote is read once it was on the screen for a moment, and the bell and the emails need not
  // tell of it any more. A comment that was changed since is another one, as it can name somebody new.
  const versionOf = (comment) => `${comment.id} ${comment.edited_at || ""}`;
  const wasRead = new Set();
  const unread = new Map();
  const inSight = new Set();
  const markRead = (comments) => {
    const fresh = comments.filter((comment) => !comment.yours && !wasRead.has(versionOf(comment)));
    if (!fresh.length) return;
    for (const comment of fresh) wasRead.add(versionOf(comment));
    // one that fails is marked the next time that its cell is opened
    readComments(fresh.map((comment) => comment.id)).catch(() => fresh.forEach((comment) => wasRead.delete(versionOf(comment))));
  };
  const readInSight = debounce(() => {
    const lines = [...inSight].filter((line) => unread.has(line));
    markRead(lines.map((line) => unread.get(line)));
    for (const line of lines) {
      unread.delete(line);
      sight.unobserve(line);
    }
    inSight.clear();
  }, READ_AFTER);
  const sight = new IntersectionObserver(
    (seen) => {
      for (const { target, isIntersecting } of seen) inSight[isIntersecting ? "add" : "delete"](target);
      readInSight();
    },
    { rootMargin: `-${EDGE}px 0px` },
  );
  const watch = (line, comment) => {
    if (comment.yours || wasRead.has(versionOf(comment))) return;
    unread.set(line, comment);
    sight.observe(line);
  };
  signal.addEventListener(
    "abort",
    () => {
      readInSight.cancel();
      sight.disconnect();
    },
    { once: true },
  );

  let asked = null;
  const people = () =>
    (asked ??= api(projectPath(slug, "/members"), { signal })
      .then(({ data }) => data.filter((p) => p.user_id !== me.id && p.name).map((p) => ({ ...p, name: p.name.normalize("NFC"), email: p.email || "" })))
      .catch((err) => {
        asked = null;
        throw err;
      }));

  // The languages whose threads a cell shows, its own first; "" is the string as a whole. What is about the source
  // text concerns every language, and counts as about the string.
  const aboutOf = (tag) => (tag === base ? ["", base] : [tag, "", base]);
  const countedAs = (language) => (!language || language === base ? "" : language);
  /** How many threads are open in each language, from what the server says of a string. */
  const counts = (comments) => {
    if (!comments) return comments;
    const { [base]: onSource = 0, "": onAll = 0, ...others } = comments;
    return { ...others, "": onAll + onSource };
  };
  const placeOf = (row, tag) => `${row.key_id}/${tag === base ? "" : tag}`;
  // the fields that stand on the page, by the name that what is typed in them is kept under
  const fields = new Map();
  const fieldAt = (id, options) => {
    const field = commentField(options);
    fields.set(id, field);
    return field;
  };
  // What could not be sent goes back to the field that it was typed in. When nobody sees that any more, it is there
  // again with its cell.
  const bringBack = (id, row, place, comment, err) => {
    const field = fields.get(id);
    if (field?.el.isConnected) {
      field.add(comment);
      field.fail(err);
      // the field keeps it, but nobody reads that there any more
      if (!isLeft()) return;
    } else {
      begun.keep(id, { ...behind(begun.get(id), comment), place });
      places = null;
      onCount(row);
    }
    if (!isLeft()) return toastError(err, t("thread.notSent"));
    const langs = place.slice(row.key_id.length + 1);
    const back = stringsHref(slug, { ...(langs ? { langs } : {}), q: nameOf(row).key, open: nameOf(row).namespace });
    toast(t("thread.notSent"), { type: "error", detail: err.message, error: err, duration: 15_000, action: { label: t("do.open"), onClick: () => navigate(back) } });
  };
  // What somebody writes, as the server will answer with it.
  let made = 0;
  const written = ({ text, names }) => {
    const lead = text.length - text.trimStart().length;
    return { text: text.trim(), mentions: names.map((n) => ({ user_id: n.id, name: n.name, start: n.start - lead, end: n.end - lead })) };
  };
  const mine = (comment) => ({ id: `new ${++made}`, by: { type: "user", name: me.name }, yours: true, ...written(comment), created_at: new Date().toISOString(), edited_at: null, isComing: true });
  const bodyOf = ({ text, names }) => ({ text, mentions: names.map((n) => n.id) });
  // The thread without one of its comments: the first leaves its place as long as there are answers.
  const without = (thread, id) => {
    const [first, ...answers] = thread.comments;
    if (first.id === id) return answers.length ? { ...thread, comments: [{ ...first, text: "", mentions: [] }, ...answers] } : null;
    const left = answers.filter((comment) => comment.id !== id);
    return left.length || first.text ? { ...thread, comments: [first, ...left] } : null;
  };
  const keptAt = (id, place) => ({
    get: () => begun.get(id),
    keep(comment) {
      begun.keep(id, { ...comment, place });
      places = null;
    },
    drop() {
      begun.drop(id);
      places = null;
    },
  });

  /** What there is to show of a cell in the list. The source stands for the string as a whole. */
  const at = (row, tag) => {
    places ??= new Set(Object.values(begun?.all() || {}).map((comment) => comment.place));
    if (!begun) places = null;
    return { open: countOf(row, countedAs(tag)), begun: Boolean(places?.has(placeOf(row, tag))) };
  };

  /** The threads of an open cell. `thread` is the one that a link named. */
  const cell = (row, tag, { thread: wanted = "" } = {}) => {
    const about = aboutOf(tag);
    const place = placeOf(row, tag);
    const flip = el(html`<button type="button" class="btn btn--text btn--sm threads__flip" data-tip="${t("thread.title")}" aria-pressed="false">${icon("message")}<b class="num"></b></button>`);
    const panel = el(html`<section class="threads" aria-label="${t("thread.title")}" tabindex="-1" hidden>
      <div data-new></div>
      <ol class="threads__list" data-open></ol>
      <button type="button" class="btn btn--text btn--sm threads__more" data-talk="settled" aria-expanded="false" hidden>${icon("check")}<span></span>${icon("chevron-down")}</button>
      <ol class="threads__list" data-settled hidden></ol>
      <button type="button" class="btn btn--text btn--sm threads__more" data-talk="older" hidden><span>${t("thread.older")}</span></button>
      <div data-state></div>
    </section>`);
    const $ = (sel) => panel.querySelector(sel);
    const threads = new Map();
    // where each list goes on: "" at the start, null at its end
    const next = new Map(about.map((language) => [language, ""]));
    const isMore = () => [...next.values()].some((cursor) => cursor !== null);
    // names in a comment sent just now that are nobody's
    const nobody = new Map();
    let field = null;
    let loading = null;

    const counted = [...new Set(about.map(countedAs))];
    const openHere = () => counted.reduce((n, as) => n + countOf(row, as), 0);
    const move = (as, by) => {
      if (!by) return;
      row.comments = { ...row.comments, [as]: Math.max(0, countOf(row, as) + by) };
      onCount(row);
    };
    const paintFlip = () => {
      const n = openHere();
      flip.setAttribute("aria-label", n ? t("thread.titleOpen", { n }) : t("thread.title"));
      flip.querySelector("b").textContent = n || "";
    };

    // ---------- one thread ----------

    const mayResolve = ({ language, comments }) => comments[0].yours || (language ? mayWrite(access, find(language) || { tag: language }) : may(access, "edit"));

    const threadView = (first) => {
      let data = first;
      // what the server has of it, and what is on its way: each of these changes it as the server will
      let known = first;
      const under = [];
      const now = () => under.reduce((thread, change) => thread && change(thread), known);
      let isDrawn = false;
      const node = el(html`<li class="thread" tabindex="-1" data-thread="${first.id}">
        <p class="thread__on" hidden></p>
        <ol data-said></ol>
        <div class="thread__end"><div data-answer></div><button type="button" class="btn btn--sm" data-talk="resolve"></button></div>
        ${errorBox({ box: true })}
      </li>`);
      const list = node.querySelector("[data-said]");
      const oops = node.querySelector(".oops");
      const said = new Map();
      // Shows what `change` makes of the thread, and sends it with `request`. Resolves to the server's answer. A
      // comment that is new here, `coming`, has an id of its own until then.
      const act = async (change, request, says, coming = null) => {
        under.push(change);
        put(self, now());
        let res = null;
        try {
          res = await send(["thread", first.id], request);
        } finally {
          under.splice(under.indexOf(change), 1);
          if (res) {
            known = res.thread;
            if (res.not_found) nobody.set(res.id, res.not_found);
            const item = said.get(coming?.id);
            if (item) {
              said.delete(coming.id);
              said.set(res.id, item);
              item.line.dataset.comment = res.id;
            }
          }
          put(self, now());
        }
        announce([says, saysNobody(res.not_found)].filter(Boolean).join(". "));
        return res;
      };
      const path = (id) => projectPath(slug, `/comments/${enc(id)}`);
      const answer = fieldAt(first.id, {
        label: t("thread.answer"),
        says: () => t("thread.answer"),
        sends: t("do.send"),
        kept: keptAt(first.id, place),
        people,
        onSend: async (comment) => {
          const own = mine(comment);
          try {
            // an answer opens a thread that was resolved
            await act(
              (thread) => ({ ...thread, resolved_at: null, resolved_by: null, comments: [...thread.comments, own] }),
              () => api(projectPath(slug, "/comments"), { method: "POST", body: { thread: first.id, ...bodyOf(comment) } }),
              t("thread.answered"),
              own,
            );
            // whoever answers has read the thread, which the server knows by itself
            renewBell();
          } catch (err) {
            comesBack(first.id, comment, err);
          }
        },
      });
      node.querySelector("[data-answer]").replaceWith(answer.el);

      const commentView = (comment) => {
        const { by, yours, text } = comment;
        const gone = !text;
        const miss = saysNobody(nobody.get(comment.id));
        return html`${by.type === "user" ? personShape({ name: by.name || "?" }, { size: 40 }) : html`<span class="shape s-cookie6" style="--size:40px" aria-hidden="true">${icon(by.type === "api_key" ? "key" : "plug")}</span>`}
          <p class="said__who"><b>${byWhom(by, yours)}</b> <span class="t-label">${comment.edited_at && !gone ? rich("thread.edited", { time: timeAgo(comment.created_at) }) : timeAgo(comment.created_at)}</span></p>
          ${gone ? html`<p class="said__text muted">${t("thread.gone")}</p>` : html`<div class="said__text" dir="auto" data-text>${commentText(comment, me.id)}</div>`}
          ${miss ? html`<p class="said__miss">${icon("alert-triangle")}<span>${miss}</span></p>` : ""}
          ${gone || !(yours || may(access, "manage")) ? "" : html`<div class="said__do">${yours ? html`<button type="button" class="btn btn--text btn--icon btn--sm" data-talk="edit" aria-label="${t("do.edit")}" data-tip="${t("do.edit")}">${icon("pencil")}</button>` : ""}<button type="button" class="btn btn--text btn--icon btn--sm" data-talk="delete" aria-label="${t("do.delete")}" data-tip="${t("do.delete")}">${icon("trash")}<span data-word></span></button></div>`}`;
      };
      const edit = (item) => {
        const { comment, line } = item;
        const name = `${comment.id}/edit`;
        const over = () => {
          item.field = null;
          item.drawn = "";
          paintComment(item);
          line.querySelector('[data-talk="edit"]')?.focus({ preventScroll: true });
        };
        item.field = fieldAt(name, {
          label: t("thread.edit"),
          says: () => "",
          sends: t("do.save"),
          kept: keptAt(name, place),
          people,
          was: { text: comment.text, names: comment.mentions.filter((m) => m.user_id).map((m) => ({ id: m.user_id, name: m.name, start: m.start, end: m.end })) },
          onSend: async (change) => {
            const edited = { ...written(change), edited_at: new Date().toISOString() };
            over();
            try {
              await act(
                (thread) => ({ ...thread, comments: thread.comments.map((c) => (c.id === comment.id ? { ...c, ...edited } : c)) }),
                () => api(path(comment.id), { method: "PATCH", body: bodyOf(change) }),
                t("thread.changed"),
              );
            } catch (err) {
              // the field is there again with what was typed, unless the comment is not
              if (err?.status === 404 || !line.isConnected || item.field) return comesBack(name, change, err);
              const isHere = line.contains(document.activeElement);
              begun.keep(name, { ...change, place });
              edit(item);
              item.field.fail(err);
              if (isHere) item.field.focus();
            }
          },
          onCancel: over,
        });
        line.replaceChildren(item.field.el);
      };
      const paintComment = (item) => {
        const { line, comment } = item;
        const drawn = JSON.stringify([comment, nobody.get(comment.id)]);
        if (item.field || item.drawn === drawn) return;
        item.drawn = drawn;
        // the keyboard stays at the button that it is on
        const at = line.contains(document.activeElement) ? document.activeElement.dataset.talk : "";
        if (at) node.focus({ preventScroll: true });
        setHtml(line, commentView(comment));
        line.inert = Boolean(comment.isComing);
        if (at) line.querySelector(`[data-talk="${at}"]`)?.focus({ preventScroll: true });
      };

      const update = (thread) => {
        data = thread;
        // what a thread is about is said where it is something else than the cell
        const other = (data.language ?? "") !== about[0];
        const on = node.querySelector(".thread__on");
        on.hidden = !other && !data.resolved_at;
        setHtml(
          on,
          html`${!other ? "" : data.language ? html`<span>${langShape(data.language, { size: 28 })}${langName(find(data.language) || { tag: data.language })}</span>` : html`<span>${icon("strings")}${t("thread.whole")}</span>`}${data.resolved_at ? html`<span>${icon("check")}<span>${rich("thread.resolvedBy", { who: byWhom(data.resolved_by), time: timeAgo(data.resolved_at) })}</span></span>` : ""}`,
        );
        const who = byWhom(data.comments[0].by, data.comments[0].yours);
        node.setAttribute("aria-label", data.resolved_at ? t("thread.settledOf", { who }) : who);
        const fresh = [];
        const lines = data.comments.map((comment) => {
          let item = said.get(comment.id);
          if (!item) {
            item = { comment, line: el(html`<li class="said" data-comment="${comment.id}"></li>`), field: null, drawn: "" };
            said.set(comment.id, item);
          }
          const isNew = isDrawn && !item.line.isConnected;
          item.comment = comment;
          paintComment(item);
          watch(item.line, comment);
          if (!item.field && comment.yours && comment.text && begun.get(`${comment.id}/edit`)) edit(item);
          if (isNew) fresh.push(item.line);
          return item.line;
        });
        if (isDrawn) for (const line of list.children) if (!lines.includes(line)) partWith(line, "shrink");
        arrange(list, lines);
        for (const line of fresh) enter(line);
        isDrawn = true;
        node.inert = Boolean(data.isComing);
        node.classList.toggle("is-settled", Boolean(data.resolved_at));
        const btn = node.querySelector('[data-talk="resolve"]');
        btn.hidden = !mayResolve(data);
        setHtml(btn, data.resolved_at ? html`${icon("undo")}<span>${t("thread.openAgain")}</span>` : html`${icon("check")}<span>${t("thread.resolve")}</span>`);
      };

      // in the thread, or in a message once its cell is closed
      const failed = (err, title) => (node.isConnected ? showErrorBox(oops, err) : notStored(err, title, signal));
      node.addEventListener("click", async (e) => {
        const btn = e.target.closest("[data-talk]");
        if (!btn) return;
        const item = said.get(btn.closest("[data-comment]")?.dataset.comment);
        showErrorBox(oops, null);
        if (btn.dataset.talk === "edit") {
          edit(item);
          item.field.focus();
        } else if (btn.dataset.talk === "delete") {
          if (!sure(btn, t("thread.delete"))) return;
          // the keyboard stays with the thread once its button is gone
          node.focus({ preventScroll: true });
          const { id } = item.comment;
          try {
            await act((thread) => without(thread, id), () => api(path(id), { method: "DELETE" }), t("thread.deleted"));
            begun.drop(`${id}/edit`);
          } catch (err) {
            if (err?.status === 404) again();
            else failed(err, t("oops.delete"));
          }
        } else if (btn.dataset.talk === "resolve") {
          const resolved = !data.resolved_at;
          // the thread goes to another list, and lets go of the keyboard
          hold(panel);
          const done = act(
            (thread) => ({ ...thread, resolved_at: resolved ? new Date().toISOString() : null, resolved_by: resolved ? { type: "user", name: me.name } : null }),
            () => api(path(first.id), { method: "PATCH", body: { resolved } }),
            t(resolved ? "thread.resolved" : "thread.opened"),
          );
          (resolved && $("[data-settled]").hidden ? $('[data-talk="settled"]') : btn).focus({ preventScroll: true });
          done.catch((err) => {
            if (err?.status === 404) return again();
            failed(err, t("oops.change"));
            if (document.activeElement === panel) btn.focus({ preventScroll: true });
          });
        }
      });
      const self = {
        id: first.id,
        el: node,
        answer,
        update,
        // Takes in what the server has of it now, under what is on its way.
        learn(thread) {
          known = thread;
          if (now()) update(now());
        },
        // Drops the change of a comment that has the keyboard; false when there is none.
        cancel: () => [...said.values()].some((item) => item.field?.el.contains(document.activeElement) && item.field.cancel()),
        get data() {
          return data;
        },
      };
      update(first);
      return self;
    };

    // ---------- all of them ----------

    const isOpen = (thread) => Boolean(thread) && !thread.resolved_at;
    // Shows a thread as `thread` says, which is null when it is gone, and counts it.
    const put = (view, thread) => {
      const there = threads.get(view.id);
      // everything was read again meanwhile
      if (there && there !== view) return;
      const wasOpen = isOpen(there?.data);
      const held = view.el.contains(document.activeElement);
      const show = () => {
        if (thread) {
          threads.set(view.id, view);
          view.update(thread);
        } else threads.delete(view.id);
        paint();
      };
      moved(() => slide(() => panel.querySelectorAll(".thread"), show, { gone: "shrink", key: (node) => node.dataset.as || node.dataset.thread }));
      // an answer that was begun there waits in the field for a new comment
      const left = thread ? null : begun.get(view.id);
      if (left) {
        toField([[view.id, left]]);
        view.answer.clear();
      }
      if (!thread && held) field.focus();
      move(countedAs(view.data.language), isOpen(thread) - wasOpen);
      paintFlip();
    };
    // A new thread stands there at once, and has the id of the server a moment later.
    const begin = async (comment) => {
      const language = comment.whole || tag === base ? null : tag;
      const own = mine(comment);
      const view = threadView({ id: own.id, language, resolved_at: null, resolved_by: null, comments: [own], isComing: true });
      put(view, view.data);
      let res;
      try {
        res = await sendAbout(slug, row, (name) => api(projectPath(slug, "/comments"), { method: "POST", body: { ...name, language, ...bodyOf(comment) } }));
      } catch (err) {
        put(view, null);
        bringBack(place, row, place, comment, err);
        return;
      }
      if (res.not_found) nobody.set(res.id, res.not_found);
      const real = threadView(res.thread);
      real.el.dataset.as = own.id;
      if (threads.delete(own.id) && !threads.has(real.id)) {
        threads.set(real.id, real);
        paint();
      } else put(real, res.thread);
      announce([t("thread.sent"), saysNobody(res.not_found)].filter(Boolean).join(". "));
    };

    const paint = () => {
      // the cell's own threads first, and of each the newest
      const own = (t) => (t.data.language ?? "") === about[0];
      const isComing = (t) => Boolean(t.data.isComing);
      const all = [...threads.values()].sort((a, b) => own(b) - own(a) || isComing(b) - isComing(a) || (a.data.comments[0].created_at < b.data.comments[0].created_at ? 1 : -1));
      const settled = all.filter((t) => !isOpen(t.data));
      const had = panel.contains(document.activeElement) ? document.activeElement : null;
      arrange($("[data-open]"), all.filter((t) => isOpen(t.data)).map((t) => t.el));
      arrange($("[data-settled]"), settled.map((t) => t.el));
      const more = $('[data-talk="settled"]');
      if (!settled.length) hold(more, panel);
      more.hidden = !settled.length;
      more.querySelector("span").textContent = t("thread.settled", { n: settled.length });
      if (!settled.length) unfold(false);
      // a thread that moves to the other list lets go of the keyboard
      if (had && had !== document.activeElement && had.getClientRects().length) had.focus({ preventScroll: true });
      $('[data-talk="older"]').hidden = !threads.size || !isMore();
    };
    const unfold = (on) => {
      $('[data-talk="settled"]').setAttribute("aria-expanded", String(on));
      $("[data-settled]").hidden = !on;
    };

    const read = async (language) => {
      const from = next.get(language);
      const { namespace, key } = nameOf(row);
      const query = `key=${enc(key)}&namespace=${enc(namespace)}&language=${enc(language)}${from ? `&cursor=${enc(from)}` : ""}`;
      const { data, next_cursor: to } = await api(projectPath(slug, `/comments?${query}`), { signal });
      for (const thread of data) {
        const shown = threads.get(thread.id);
        if (shown) shown.learn(thread);
        else threads.set(thread.id, threadView(thread));
      }
      next.set(language, to);
      const as = countedAs(language);
      if (about.some((other) => countedAs(other) === as && next.get(other) !== null)) return;
      // the threads that count here are known to the last, and with them how many are open now
      const open = [...threads.values()].filter((t) => countedAs(t.data.language) === as && isOpen(t.data)).length;
      move(as, open - countOf(row, as));
    };
    const readMore = () => Promise.all(about.filter((language) => next.get(language) !== null).map(read));
    const load = async () => {
      const state = $("[data-state]");
      setHtml(state, openHere() ? bones(2) : "");
      try {
        await ready;
        if (!field) {
          field = fieldAt(place, {
            label: t("thread.comment"),
            says: (whole) => (tag === base || whole ? t("thread.onString") : t("thread.onLanguage", { language: langName(find(tag)) })),
            sends: t("do.send"),
            kept: keptAt(place, place),
            people,
            whole: tag !== base,
            onSend: begin,
          });
          $("[data-new]").replaceWith(field.el);
        }
        await readMore();
        for (let i = 0; ((wanted && !threads.has(wanted)) || strays().length) && isMore() && i < LOOKED_FOR; i++) await readMore();
      } catch (err) {
        if (signal.aborted) return;
        setHtml(state, html`${errorBox({ box: true, err })}<button type="button" class="btn btn--text btn--sm threads__more" data-talk="again">${icon("refresh-cw")}<span>${t("do.tryAgain")}</span></button>`);
        return;
      }
      setHtml(state, "");
      if (!isMore()) toField(strays());
      paint();
      paintFlip();
    };
    // What was typed here into a thread or a comment that is not there any more.
    const strays = () => {
      const isThere = (id) => (id.endsWith("/edit") ? [...threads.values()].some((t) => t.data.comments.some((c) => `${c.id}/edit` === id && c.yours && c.text)) : threads.has(id));
      return Object.entries(begun.all()).filter(([id, comment]) => comment.place === place && id !== place && !isThere(id));
    };
    // It waits in the field for a new comment then, to be sent or cleared there.
    const toField = (left) => {
      for (const [id, comment] of left) {
        field.add(comment);
        begun.drop(id);
      }
      places = null;
    };
    // Somebody else changed what is shown: it is asked for from the start.
    const again = () => {
      threads.clear();
      for (const language of about) next.set(language, "");
      loading = load();
      return loading;
    };

    // What was typed about a comment could not be sent. When the comment went before that, it goes to the field for
    // a new one, and the keyboard with it.
    const comesBack = async (id, comment, err) => {
      if (err?.status !== 404 || !panel.isConnected) return bringBack(id, row, place, comment, err);
      const held = panel.contains(document.activeElement);
      hold(panel);
      begun.keep(id, { ...behind(begun.get(id), comment), place });
      await again();
      toastError(err, t("thread.notSent"));
      if (!held || !panel.contains(document.activeElement)) return;
      field.focus();
      const { top, bottom } = field.el.getBoundingClientRect();
      if (top < EDGE || bottom > innerHeight - EDGE) field.el.scrollIntoView({ block: "center" });
    };

    const show = (on) => {
      panel.hidden = !on;
      flip.setAttribute("aria-pressed", String(on));
      if (on) loading ??= load();
      return loading;
    };
    flip.addEventListener("click", () => {
      const on = panel.hidden;
      show(on);
      // what is there is read first, and only an empty list is one to write in
      if (on) loading.then(() => !threads.size && field?.focus());
    });
    panel.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-talk]");
      if (!btn) return;
      if (btn.dataset.talk === "settled") unfold(btn.getAttribute("aria-expanded") !== "true");
      else if (btn.dataset.talk === "again") {
        hold(panel);
        again();
      } else if (btn.dataset.talk === "older") {
        hold(panel);
        setBusy(btn, true);
        await readMore().then(
          () => isMore() || toField(strays()),
          (err) => signal.aborted || toastError(err, t("oops.load")),
        );
        setBusy(btn, false);
        paint();
        paintFlip();
      }
    });
    panel.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        // out of the comments first; the cell closes with the next one
        e.preventDefault();
        e.stopPropagation();
        if (![...threads.values()].some((t) => t.cancel())) flip.focus({ preventScroll: true });
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) e.stopPropagation();
    });
    paintFlip();

    return {
      /** Puts the comments into a cell that opens: their button beside the history, and what they say above it. */
      join(box) {
        box.querySelector('[data-do="history"]').before(flip);
        box.querySelector("[data-history]").before(panel);
        const { begun: isBegun } = at(row, tag);
        if (wanted || isBegun || openHere()) show(true);
      },
      /** Leads the keyboard to the thread of the link, or to the field. */
      async focus() {
        flip.focus({ preventScroll: true });
        await show(true);
        if (!panel.isConnected || document.activeElement !== flip) return;
        const thread = threads.get(wanted);
        if (thread) {
          if (!isOpen(thread.data)) unfold(true);
          thread.el.focus({ preventScroll: true });
          thread.el.scrollIntoView({ block: "center" });
          // also what does not fit on the screen
          markRead(thread.data.comments);
        } else if (field) {
          if (wanted) toast(t("thread.isGone"), { type: "info" });
          else if (!threads.size) field.focus();
          panel.scrollIntoView({ block: "nearest" });
        }
      },
    };
  };

  return { at, cell, counts };
}
