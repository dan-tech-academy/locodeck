// The bell in the rail: how many notifications nobody has read yet, and the list of them. A line about a
// comment leads to its thread, one about texts that wait to those texts, and one about an invite to the invite.
//
// The server counts the texts that wait, which costs it something in a large project. So the number is asked
// for every few minutes and only while the page can be seen, and the list when somebody opens it.
import { api, enc, getToken } from "../api.js";
import { rich, t } from "../i18n.js";
import { navigate } from "../router.js";
import { el, fmtNumber, html, setHtml, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, personShape } from "../ui/look.js";
import { toastError } from "../ui/toast.js";
import { announce, bones, errorBox, setBusy } from "../ui/widgets.js";
import { namesIn, projectNames } from "../team.js";
import { langName, stringsHref } from "./shared.js";
import { openSurface } from "./surface.js";
import { byWhom } from "./undo.js";

const EVERY = 5 * 60_000;
const LINES = 30;
// how many languages a list of strings shows side by side
const MOST_LANGUAGES = 10;

// ---------- a line ----------

/** Where a line leads. The way to a thread is the one that emails have too (worker/notification-emails.ts). */
export function lineHref(line) {
  if (line.kind === "invite") return `#/invites/${enc(line.invite)}`;
  if (line.kind === "strings") {
    const langs = line.languages.slice(0, MOST_LANGUAGES).map((l) => l.language).join(",");
    return stringsHref(line.project.slug, line.waiting === "review" ? { state: "translated", langs } : { missing: true, langs });
  }
  return stringsHref(line.project.slug, { q: line.key, open: line.namespace, langs: line.language, thread: line.thread });
}

const DID = { mention: "bell.named", reply: "bell.answered", comment: "bell.commented" };
const did = (what, by) => html`<span>${rich(what, { who: byWhom(by), b: (words) => html`<b>${words}</b>` })}</span>`;
const mark = (tag, says = tag) => html`<i class="may__in ${langClass(tag)}" data-tip="${langName({ tag })}">${says}</i>`;

const inside = (line) => {
  if (line.kind === "invite") {
    return html`${personShape({ name: line.by.name })}<span class="news__say">${did("bell.invited", line.by)}${line.projects.length ? html`<span class="news__text">${projectNames(line.projects)}</span>` : ""}<span class="t-label">${timeAgo(line.created_at)}</span></span>`;
  }
  if (line.kind === "strings") {
    const review = line.waiting === "review";
    return html`<span class="shape s-cookie9 ${review ? "l-mint" : "l-amber"}" aria-hidden="true">${icon(review ? "check-double" : "strings")}</span><span class="news__say"><b>${t(review ? "bell.toApprove" : "bell.toTranslate", { n: line.count })}</b><span class="news__in">${line.languages.map((l) => mark(l.language, `${l.language} ${fmtNumber(l.count)}`))}</span><span class="t-label">${line.project.name}</span></span>`;
  }
  return html`${line.by.type === "user" ? personShape({ name: line.by.name || "?" }) : html`<span class="shape s-cookie6" aria-hidden="true">${icon(line.by.type === "api_key" ? "key" : "plug")}</span>`}
    <span class="news__say">${did(DID[line.kind] || DID.comment, line.by)}${line.text ? html`<span class="news__text" dir="auto">${namesIn(line, (name) => `@${name}`)}</span>` : ""}<span class="t-label"><span class="news__key">${line.key}</span>${line.language ? mark(line.language) : ""}<span>${line.project.name}, ${timeAgo(line.created_at)}</span></span></span>`;
};

const lineMarkup = (line) => html`<li class="news${line.read_at ? "" : " is-new"}" data-id="${line.id}">
  <a class="news__go" href="${lineHref(line)}">${line.read_at ? "" : html`<span class="sr-only">${t("bell.new")} </span>`}${inside(line)}</a>
  ${line.read_at ? "" : html`<button type="button" class="btn btn--text btn--icon btn--sm" data-read aria-label="${t("bell.markRead")}" data-tip="${t("bell.markRead")}">${icon("check")}</button>`}
</li>`;

// ---------- the bell ----------

let renew = () => {};
/** What the bell tells has changed, by a setting for example. */
export const renewBell = () => renew();

/** Somebody saw these comments elsewhere than at the bell, which has nothing new to tell of them then. */
export async function readComments(ids) {
  await api("/v1/notifications/read", { method: "POST", body: { ids } });
  renew();
}

export function createBell() {
  const btn = el(html`<button type="button" class="rail__bell" aria-haspopup="dialog" aria-expanded="false" data-tip="${t("toast.label")}"><span class="rail__pip">${icon("bell")}</span><b class="num" hidden></b></button>`);
  let unread = 0;
  // whether that is what the server said, and not only where it begins
  let known = false;
  let lines = [];
  let cursor = null;
  // when the number was asked for, and by whom
  let askedAt = 0;
  let askedBy = "";
  let timer = null;
  let running = false;
  // counts what was marked as read, so that an answer from before that does not bring a number back
  let marks = 0;
  let surface = null;

  const paintNumber = () => {
    const count = btn.querySelector("b");
    count.hidden = !unread;
    count.textContent = unread > 99 ? "99+" : String(unread);
    btn.setAttribute("aria-label", unread ? t("bell.unread", { n: unread }) : t("toast.label"));
  };
  const learn = (n) => {
    const more = known ? n - unread : 0;
    [unread, known] = [n, true];
    paintNumber();
    return more;
  };

  const schedule = () => {
    clearTimeout(timer);
    if (!running || document.visibilityState !== "visible") return;
    timer = setTimeout(ask, Math.max(0, askedAt + EVERY - Date.now()));
  };
  async function ask() {
    const then = marks;
    askedAt = Date.now();
    askedBy = getToken();
    schedule();
    try {
      const res = await api("/v1/notifications?unread=1&limit=1");
      if (!running || then !== marks || askedBy !== getToken()) return;
      const more = learn(res.unread);
      if (more > 0) announce(t("bell.fresh", { n: more }));
    } catch {
      // without the number the bell still opens, and the next time asks again
    }
  }
  document.addEventListener("visibilitychange", schedule);

  // ---------- the list ----------

  const find = (sel) => surface.el.querySelector(sel);
  const paint = () => {
    const had = document.activeElement?.closest?.(".news")?.dataset.id;
    const at = surface.el.querySelector(".menu__scroll")?.scrollTop || 0;
    setHtml(
      find("[data-list]"),
      lines.length
        ? html`<div class="menu__scroll"><ul>${lines.map(lineMarkup)}</ul>${cursor ? html`<button type="button" class="btn btn--text btn--sm news__more" data-older><span>${t("bell.older")}</span></button>` : ""}</div>`
        : html`<p class="menu__empty">${t("bell.nothing")}</p>`,
    );
    if (at) find(".menu__scroll").scrollTop = at;
    if (had) find(`.news[data-id="${CSS.escape(had)}"] .news__go`)?.focus({ preventScroll: true });
    find("[data-all]").hidden = !unread;
  };
  const load = async (more = false) => {
    const mine = surface;
    const then = marks;
    const res = await api(`/v1/notifications?limit=${LINES}${more ? `&cursor=${enc(cursor)}` : ""}`, { signal: mine.signal });
    const have = new Set(lines.map((line) => line.id));
    lines = more ? [...lines, ...res.data.filter((line) => !have.has(line.id))] : res.data;
    cursor = res.next_cursor;
    askedAt = Date.now();
    askedBy = getToken();
    schedule();
    if (then === marks) learn(res.unread);
    paint();
  };
  const first = async () => {
    setHtml(find("[data-list]"), bones(3));
    try {
      await load();
    } catch (err) {
      if (surface && !surface.signal.aborted) {
        setHtml(find("[data-list]"), html`${errorBox({ box: true, err })}<button type="button" class="btn btn--text news__more" data-again>${icon("refresh-cw")}<span>${t("do.tryAgain")}</span></button>`);
      }
    }
  };
  // Marks these lines, or everything up to the newest line of the list when none are given: what came after that
  // nobody has seen. It is said at once and put right when it did not work.
  const read = async (some = null) => {
    const fresh = (some || lines).filter((line) => !line.read_at);
    if (some && !fresh.length) return;
    // texts that wait have no time
    const until = some ? "" : lines.map((line) => line.created_at || "").reduce((a, b) => (a > b ? a : b), "");
    marks += 1;
    const now = new Date().toISOString();
    for (const line of fresh) line.read_at = now;
    unread = some ? Math.max(0, unread - fresh.length) : 0;
    paintNumber();
    if (surface) paint();
    try {
      await api("/v1/notifications/read", { method: "POST", body: until ? { all: true, until } : { ids: fresh.map((line) => line.id) } });
      marks += 1;
      if (some) return;
      await ask();
      if (unread && surface) await load().catch(() => {});
    } catch (err) {
      for (const line of fresh) line.read_at = null;
      toastError(err, t("bell.notMarked"));
      if (surface) paint();
      ask();
    }
  };

  const openList = () => {
    surface = openSurface(btn, {
      label: t("toast.label"),
      cls: "bell",
      body: html`<div class="bell__top"><h2 class="t-title">${t("toast.label")}</h2><span class="grow"></span><button type="button" class="btn btn--text btn--icon btn--sm" data-all aria-label="${t("bell.markAllRead")}" data-tip="${t("bell.markAllRead")}" hidden>${icon("check-double")}</button><a class="btn btn--text btn--icon btn--sm" href="#/notifications" aria-label="${t("bell.settings")}" data-tip="${t("shell.settings")}">${icon("settings")}</a></div><div data-list></div>`,
      onClose: () => (surface = null),
    });
    surface.el.focus({ preventScroll: true });
    surface.el.addEventListener("click", (e) => {
      const link = e.target.closest("a[href]");
      const line = lines.find((it) => it.id === e.target.closest(".news")?.dataset.id);
      if (link) {
        if (line) read([line]);
        // a new tab or a download is the browser's
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        surface.close({ restoreFocus: false });
        // an address that is open already is drawn again, with its thread
        navigate(link.getAttribute("href"));
        return;
      }
      const pressed = e.target.closest("button");
      if (!pressed) return;
      if ("read" in pressed.dataset) {
        pressed.closest(".news").querySelector(".news__go").focus({ preventScroll: true });
        read([line]);
        announce(t("bell.read"));
      } else if ("all" in pressed.dataset) {
        surface.el.focus({ preventScroll: true });
        read();
        announce(t("bell.allRead"));
      } else if ("again" in pressed.dataset) {
        surface.el.focus({ preventScroll: true });
        first();
      } else if ("older" in pressed.dataset) {
        const last = lines.at(-1).id;
        setBusy(pressed, true);
        load(true).then(
          () => surface?.el.querySelector(`.news[data-id="${CSS.escape(last)}"] + .news .news__go`)?.focus({ preventScroll: true }),
          (err) => {
            if (!surface) return;
            setBusy(pressed, false);
            toastError(err, t("oops.load"));
          },
        );
      }
    });
    surface.el.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const all = [...surface.el.querySelectorAll(".news__go")];
      const at = all.indexOf(document.activeElement.closest(".news")?.querySelector(".news__go")) + (e.key === "ArrowDown" ? 1 : -1);
      e.preventDefault();
      all[Math.max(0, Math.min(at, all.length - 1))]?.focus();
    });
    first();
  };
  btn.addEventListener("click", () => (surface ? surface.close() : openList()));
  paintNumber();
  renew = () => {
    // an answer that is still on its way is from before
    marks += 1;
    if (running) ask();
  };

  return {
    el: btn,
    // The shell is on the page. Whoever comes back to it from a page without the rail does not ask anew.
    start() {
      running = true;
      if (askedBy !== getToken()) {
        askedAt = 0;
        lines = [];
        learn(0);
        known = false;
      }
      schedule();
    },
    stop() {
      running = false;
      clearTimeout(timer);
      surface?.close({ restoreFocus: false });
    },
  };
}
