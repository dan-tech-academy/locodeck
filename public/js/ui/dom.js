// Small DOM and formatting helpers shared by every view.
import { dateLocale, formatter, numberLocale, t } from "../i18n.js";
import { html } from "./markup.js";

export { esc, html, raw } from "./markup.js";

// what setNew() drew last in an element
const drawn = new WeakMap();
export function setHtml(el, markup) {
  drawn.delete(el);
  el.innerHTML = String(markup);
  return el;
}

/** Draws `markup` unless it is what stands in `el` already, so what is read, open or focused there stays. True when it was drawn. */
export function setNew(el, markup) {
  const text = String(markup);
  if (drawn.get(el) === text) return false;
  setHtml(el, text);
  drawn.set(el, text);
  return true;
}

export function fragment(markup) {
  const t = document.createElement("template");
  t.innerHTML = String(markup);
  return t.content;
}

export function el(markup) {
  return fragment(markup).firstElementChild;
}

// ---------- drawing again what is there ----------

/** What somebody is in the middle of stays as it is: an open form, a question, a button that waits. */
export const HELD = "[data-held], .is-armed, [data-busy]";

/**
 * Brings what is in `box` to `markup` without drawing it anew: what is the same stays, with its focus, its water
 * and its motion, and only what differs is changed. Elements with a data-id are known by it. What is new does not
 * come in by itself (`.in`), since whoever calls this knows how (flip in motion.js).
 */
export function renewHtml(box, markup) {
  renewIn(box, fragment(markup));
  return box;
}

const idOf = (node) => node.dataset?.id;
// two that are drawn as different elements are not the same thing
const same = (x, y) => x?.nodeName === y.nodeName && idOf(x) === idOf(y);

function renewIn(old, now) {
  const known = new Map();
  for (const x of now.children) {
    const it = idOf(x) && [...old.children].find((y) => same(y, x));
    if (it) known.set(idOf(x), it);
  }
  for (const x of [...old.children]) if (idOf(x) && known.get(idOf(x)) !== x) x.remove();
  let at = old.firstChild;
  for (const x of [...now.childNodes]) {
    let it = known.get(idOf(x));
    if (!idOf(x)) for (it = at; it && !same(it, x); ) it = it.nextSibling;
    if (!it) {
      if (x.nodeType === 1) for (const y of [x, ...x.querySelectorAll(".in")]) y.classList.remove("in");
      old.insertBefore(x, at);
      continue;
    }
    // what stood between them is gone
    while (!idOf(it) && at !== it && !idOf(at)) at = dropped(at);
    if (at === it) at = at.nextSibling;
    else old.insertBefore(it, at);
    renewNode(it, x);
  }
  while (at) at = dropped(at);
}

const dropped = (node) => {
  const next = node.nextSibling;
  node.remove();
  return next;
};

function renewNode(old, now) {
  if (old.nodeType !== 1) {
    if (old.data !== now.data) old.data = now.data;
    return;
  }
  if (old.matches(HELD)) return;
  now.classList.toggle("in", old.classList.contains("in"));
  for (const { name, value } of now.attributes) if (old.getAttribute(name) !== value) old.setAttribute(name, value);
  for (const { name } of [...old.attributes]) if (!now.hasAttribute(name)) old.removeAttribute(name);
  renewIn(old, now);
}

export const $ = (root, sel) => root.querySelector(sel);

// Delegated event: handler(event, matchedElement). Bound with the view's abort signal.
export function on(root, type, selector, handler, opts = {}) {
  root.addEventListener(
    type,
    (e) => {
      const target = e.target instanceof Element ? e.target.closest(selector) : null;
      if (target && root.contains(target)) handler(e, target);
    },
    opts,
  );
}

export function debounce(fn, ms) {
  let t;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

let uid = 0;
export function nextId(prefix = "id") {
  uid += 1;
  return `${prefix}-${uid}`;
}

export const modKey = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl";

// ---------- formatting ----------

export function fmtNumber(n) {
  return formatter(Intl.NumberFormat, numberLocale()).format(Number(n) || 0);
}

const inUnit = (n, unit, digits) =>
  `${formatter(Intl.NumberFormat, numberLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false }).format(n)} ${unit}`;

export function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return inUnit(v / 1024, "KB", v < 10240 ? 1 : 0);
  return inUnit(v / 1024 / 1024, "MB", 1);
}

// D1 timestamps come back as "YYYY-MM-DD HH:MM:SS" (UTC) or ISO strings.
export function parseDate(s) {
  if (!s) return null;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s) ? s.replace(" ", "T") + "Z" : s;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

const dateFormat = (options) => formatter(Intl.DateTimeFormat, dateLocale(), options);

// "21 January 2026 at 16:05"
const fmtMoment = (d) => dateFormat({ dateStyle: "long", timeStyle: "short" }).format(d);

// "21 January", with the year only for a day more than eleven months away.
export function fmtDay(s) {
  const d = parseDate(s);
  if (!d) return "";
  const near = Math.abs(d.getTime() - Date.now()) < 330 * 86400e3;
  return dateFormat({ day: "numeric", month: "long", ...(near ? {} : { year: "numeric" }) }).format(d);
}

// "2 hours ago", "yesterday", and the day itself once it is a month away.
export function fmtRelative(s) {
  const d = parseDate(s);
  if (!d) return "";
  const rtf = formatter(Intl.RelativeTimeFormat, numberLocale(), { numeric: "auto" });
  // it stands inside sentences, and some languages have "Yesterday" with a capital
  const ago = (n, unit) => rtf.format(n, unit).replace(/^./u, (first) => first.toLocaleLowerCase(numberLocale()));
  const sec = Math.round((d.getTime() - Date.now()) / 1000);
  const abs = Math.abs(sec);
  if (abs < 45) return t("time.now");
  if (abs < 3600) return ago(Math.round(sec / 60), "minute");
  if (abs < 86400) return ago(Math.round(sec / 3600), "hour");
  if (abs < 86400 * 30) return ago(Math.round(sec / 86400), "day");
  return fmtDay(s);
}

// <time> element with a relative label and the exact timestamp as a tooltip.
export function timeAgo(s, fallback = t("time.never")) {
  const d = parseDate(s);
  if (!d) return html`<span class="muted">${fallback}</span>`;
  return html`<time datetime="${d.toISOString()}" data-tip="${fmtMoment(d)}">${fmtRelative(s)}</time>`;
}

export function initials(nameOrEmail) {
  const s = String(nameOrEmail || "").trim();
  if (!s) return "?";
  const base = s.includes("@") ? s.split("@")[0] : s;
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : base.slice(0, 2);
  return letters.toUpperCase();
}

export function hostOf(url) {
  try {
    const u = new URL(url);
    return u.host || u.protocol.replace(/:$/, "");
  } catch {
    return String(url || "");
  }
}

// How texts are compared in a search: without case or accents, so "tieng" finds Tiếng Việt.
export function fold(s) {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/đ/g, "d");
}

export function slugify(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

export function downloadText(text, filename, type = "application/octet-stream") {
  const blob = new Blob([text], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
