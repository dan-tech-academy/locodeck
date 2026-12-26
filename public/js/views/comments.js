// Comments on a string, in its open cell: the threads that stand on it in one language or on the string as a
// whole. Somebody asks, names people with an @, answers, and resolves what is settled. The rules are the
// server's (worker/routes/comments.ts); who may resolve or delete is worked out here too, so that no button
// stands there that it would refuse.
import { api, enc, projectPath } from "../api.js";
import { listOf, rich, t } from "../i18n.js";
import { may, mayWrite } from "../rights.js";
import { baseLanguage, begunComments, getMe } from "../session.js";
import { nameSaid } from "../team.js";
import { debounce, el, fold, html, modKey, nextId, setHtml, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langShape, personShape } from "../ui/look.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, bones, errorBox, setBusy, showErrorBox, sure } from "../ui/widgets.js";
import { readComments, renewBell } from "./bell.js";
import { composing, langName } from "./shared.js";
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
export function commentText({ text, mentions = [] }, me = "") {
  const out = [];
  let from = 0;
  for (const { user_id: id, start, end } of mentions) {
    out.push(linked(text.slice(from, start)), html`<b class="named${id && id === me ? " named--you" : ""}">@${nameSaid(text.slice(start + 1, end))}</b>`);
    from = end;
  }
  return html`${[...out, linked(text.slice(from))]}`;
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

// A field for a comment. What is typed is kept (`kept` is { get, keep, drop } for this place) until `onSend`
// has sent it. It gets { text, mentions, whole }. `was` is the comment that is changed. `whole` offers to
// speak of the whole string instead of one language, and `onCancel` drops a change.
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
  let busy = false;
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

  const send = async () => {
    if (busy || sendBtn.disabled) return;
    busy = true;
    fail(null);
    // a button that waits cannot keep the focus, and the text cannot change under the request
    if (box.contains(document.activeElement)) area.focus({ preventScroll: true });
    area.readOnly = true;
    setBusy(sendBtn, true);
    try {
      const text = area.value;
      const meant = names.filter((n) => text.slice(n.start, n.end) === `@${n.name}`).sort((a, b) => a.start - b.start);
      await onSend({ text, mentions: meant.map((n) => n.id), whole: isWhole });
      kept.drop();
      [area.value, before, names] = ["", "", []];
    } catch (err) {
      if (box.isConnected) fail(err);
      else toastError(err, t("thread.notSent"));
    } finally {
      busy = false;
      area.readOnly = false;
      setBusy(sendBtn, false);
      sync();
      paintOffers();
    }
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
      send();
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
    if (!btn || busy) return;
    if (btn.dataset.person) pick(offered[btn.dataset.person]);
    else if (btn === sendBtn) send();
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
    // Takes in what was typed elsewhere, behind what stands here. False while a comment is on its way.
    add(comment) {
      if (busy) return false;
      const lead = area.value.trim() ? `${area.value}\n\n` : "";
      const [from, to] = [area.selectionStart, area.selectionEnd];
      names = [...(lead ? names : []), ...comment.names.map((n) => ({ ...n, start: n.start + lead.length, end: n.end + lead.length }))];
      before = lead + comment.text;
      area.value = before;
      area.setSelectionRange(from, to);
      keep();
      sync();
      return true;
    },
    // Drops a change that is not wanted any more; false when there is none to drop.
    cancel() {
      if (!onCancel || busy) return Boolean(onCancel);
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

// A button that waits cannot keep the keyboard, and without it the cell would take itself for left. So what the
// button stands in holds it meanwhile.
const hold = (node) => node.contains(document.activeElement) && node.focus({ preventScroll: true });

/** The comments of a project's strings. `onCount(row)` hears when a string has more or fewer open threads. */
export function projectTalk({ slug, project, signal, onCount }) {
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
      const node = el(html`<li class="thread" tabindex="-1" data-thread="${first.id}">
        <p class="thread__on" hidden></p>
        <ol data-said></ol>
        <div class="thread__end"><div data-answer></div><button type="button" class="btn btn--sm" data-talk="resolve"></button></div>
        ${errorBox({ box: true })}
      </li>`);
      const list = node.querySelector("[data-said]");
      const oops = node.querySelector(".oops");
      const said = new Map();
      const answer = commentField({
        label: t("thread.answer"),
        says: () => t("thread.answer"),
        sends: t("do.send"),
        kept: keptAt(data.id, place),
        people,
        onSend: async ({ text, mentions }) => {
          took(await api(projectPath(slug, "/comments"), { method: "POST", body: { thread: data.id, text, mentions } }).catch(comesBack), t("thread.answered"));
          // whoever answers has read the thread, which the server knows by itself
          renewBell();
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
        const kept = keptAt(`${comment.id}/edit`, place);
        const over = () => {
          item.field = null;
          item.drawn = "";
          paintComment(item);
          line.querySelector('[data-talk="edit"]')?.focus({ preventScroll: true });
        };
        item.field = commentField({
          label: t("thread.edit"),
          says: () => "",
          sends: t("do.save"),
          kept,
          people,
          was: { text: comment.text, names: comment.mentions.filter((m) => m.user_id).map((m) => ({ id: m.user_id, name: m.name, start: m.start, end: m.end })) },
          onSend: async ({ text, mentions }) => {
            const res = await api(projectPath(slug, `/comments/${enc(comment.id)}`), { method: "PATCH", body: { text, mentions } }).catch(comesBack);
            // before the answer is drawn, which leaves alone what is being changed
            kept.drop();
            over();
            took(res, t("thread.changed"));
            line.querySelector('[data-talk="edit"]')?.focus({ preventScroll: true });
          },
          onCancel: over,
        });
        line.replaceChildren(item.field.el);
      };
      const paintComment = (item) => {
        const now = JSON.stringify([item.comment, nobody.get(item.comment.id)]);
        if (item.field || item.drawn === now) return;
        item.drawn = now;
        setHtml(item.line, commentView(item.comment));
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
        const lines = data.comments.map((comment) => {
          let item = said.get(comment.id);
          if (!item) {
            item = { comment, line: el(html`<li class="said" data-comment="${comment.id}"></li>`), field: null, drawn: "" };
            said.set(comment.id, item);
          }
          item.comment = comment;
          paintComment(item);
          watch(item.line, comment);
          if (!item.field && comment.yours && comment.text && begun.get(`${comment.id}/edit`)) edit(item);
          return item.line;
        });
        arrange(list, lines);
        node.classList.toggle("is-settled", Boolean(data.resolved_at));
        const btn = node.querySelector('[data-talk="resolve"]');
        btn.hidden = !mayResolve(data);
        setHtml(btn, data.resolved_at ? html`${icon("undo")}<span>${t("thread.openAgain")}</span>` : html`${icon("check")}<span>${t("thread.resolve")}</span>`);
      };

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
          // the keyboard stays with the thread while its button is away
          node.focus({ preventScroll: true });
          item.line.classList.add("is-going");
          try {
            const res = await api(projectPath(slug, `/comments/${enc(item.comment.id)}`), { method: "DELETE" });
            begun.drop(`${item.comment.id}/edit`);
            took(res, t("thread.deleted"), data);
          } catch (err) {
            item.line.classList.remove("is-going");
            if (err?.status === 404) again();
            else showErrorBox(oops, err);
          }
        } else if (btn.dataset.talk === "resolve") {
          const resolved = !data.resolved_at;
          hold(node);
          setBusy(btn, true);
          try {
            const res = await api(projectPath(slug, `/comments/${enc(data.id)}`), { method: "PATCH", body: { resolved } });
            setBusy(btn, false);
            const here = panel.contains(document.activeElement) || document.activeElement === document.body;
            took(res, t(resolved ? "thread.resolved" : "thread.opened"));
            if (here) (resolved && $("[data-settled]").hidden ? $('[data-talk="settled"]') : node.querySelector('[data-talk="resolve"]')).focus({ preventScroll: true });
          } catch (err) {
            setBusy(btn, false);
            if (err?.status === 404) again();
            else showErrorBox(oops, err);
          }
        }
      });
      update(first);
      return {
        el: node,
        update,
        // Drops the change of a comment that has the keyboard; false when there is none.
        cancel: () => [...said.values()].some((item) => item.field?.el.contains(document.activeElement) && item.field.cancel()),
        get data() {
          return data;
        },
      };
    };

    // ---------- all of them ----------

    const isOpen = (thread) => Boolean(thread) && !thread.resolved_at;
    // Takes in what the server answered: { id, thread, not_found }, with a thread of null when it is gone.
    const took = (res, says, was = res.thread) => {
      const before = threads.get(was.id);
      const wasOpen = isOpen(before?.data);
      if (res.not_found) nobody.set(res.id, res.not_found);
      if (!res.thread) {
        const held = before.el.contains(document.activeElement);
        threads.delete(was.id);
        const left = begun.get(was.id);
        if (left) toField([[was.id, left]]);
        paint();
        if (held) field.focus();
      } else {
        if (before) before.update(res.thread);
        else threads.set(res.thread.id, threadView(res.thread));
        paint();
      }
      move(countedAs(was.language), isOpen(res.thread) - wasOpen);
      paintFlip();
      announce([says, saysNobody(res.not_found)].filter(Boolean).join(". "));
    };

    const paint = () => {
      // the cell's own threads first, and of each the newest
      const own = (t) => (t.data.language ?? "") === about[0];
      const all = [...threads.values()].sort((a, b) => own(b) - own(a) || (a.data.comments[0].created_at < b.data.comments[0].created_at ? 1 : -1));
      const settled = all.filter((t) => !isOpen(t.data));
      const had = panel.contains(document.activeElement) ? document.activeElement : null;
      arrange($("[data-open]"), all.filter((t) => isOpen(t.data)).map((t) => t.el));
      arrange($("[data-settled]"), settled.map((t) => t.el));
      const more = $('[data-talk="settled"]');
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
      const query = `key=${enc(row.key)}&namespace=${enc(row.namespace)}&language=${enc(language)}${from ? `&cursor=${enc(from)}` : ""}`;
      const { data, next_cursor: to } = await api(projectPath(slug, `/comments?${query}`), { signal });
      for (const thread of data) {
        const shown = threads.get(thread.id);
        if (shown) shown.update(thread);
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
          field = commentField({
            label: t("thread.comment"),
            says: (whole) => (tag === base || whole ? t("thread.onString") : t("thread.onLanguage", { language: langName(find(tag)) })),
            sends: t("do.send"),
            kept: keptAt(place, place),
            people,
            whole: tag !== base,
            onSend: async ({ text, mentions, whole }) =>
              took(await api(projectPath(slug, "/comments"), { method: "POST", body: { namespace: row.namespace, key: row.key, language: whole || tag === base ? null : tag, text, mentions } }), t("thread.sent")),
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
      for (const [id, comment] of left) if (field.add(comment)) begun.drop(id);
      places = null;
    };
    // Somebody else changed what is shown: it is asked for from the start.
    const again = () => {
      threads.clear();
      for (const language of about) next.set(language, "");
      loading = load();
      return loading;
    };

    // A comment went before what was typed about it was sent: that goes to the field, and the keyboard with it.
    const comesBack = async (err) => {
      if (err?.status !== 404 || !panel.isConnected) throw err;
      const held = panel.contains(document.activeElement);
      hold(panel);
      await again();
      if (held && panel.contains(document.activeElement)) {
        field.focus();
        const { top, bottom } = field.el.getBoundingClientRect();
        if (top < EDGE || bottom > innerHeight - EDGE) field.el.scrollIntoView({ block: "center" });
      }
      throw err;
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
