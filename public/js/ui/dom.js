// Small DOM and formatting helpers shared by every view.
// `html` is a tagged template that escapes interpolated values unless they are
// wrapped in `raw()` or produced by another `html` call, so views can build markup
// from API data without injection risk.

class Raw {
  constructor(s) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}

export function raw(s) {
  return new Raw(String(s ?? ""));
}

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function renderValue(v) {
  if (v === null || v === undefined || v === false) return "";
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(renderValue).join("");
  return esc(v);
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += renderValue(values[i]) + strings[i + 1];
  return new Raw(out);
}

export function setHtml(el, markup) {
  el.innerHTML = String(markup);
  return el;
}

export function fragment(markup) {
  const t = document.createElement("template");
  t.innerHTML = String(markup);
  return t.content;
}

export function el(markup) {
  return fragment(markup).firstElementChild;
}

export const $ = (root, sel) => root.querySelector(sel);
export const $$ = (root, sel) => [...root.querySelectorAll(sel)];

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

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = isMac ? "⌘" : "Ctrl";

// ---------- formatting ----------

const nf = new Intl.NumberFormat("en-US");
export function fmtNumber(n) {
  return nf.format(Number(n) || 0);
}

export function fmtPercent(n) {
  return `${Math.round(Number(n) || 0)}%`;
}

export function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(v < 10240 ? 1 : 0)} KB`;
  return `${(v / 1024 / 1024).toFixed(1)} MB`;
}

// D1 timestamps come back as "YYYY-MM-DD HH:MM:SS" (UTC) or ISO strings.
export function parseDate(s) {
  if (!s) return null;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s) ? s.replace(" ", "T") + "Z" : s;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

const dtf = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });
const df = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });
export function fmtDateTime(s) {
  const d = parseDate(s);
  return d ? dtf.format(d) : "";
}

export function fmtDate(s) {
  const d = parseDate(s);
  return d ? df.format(d) : "";
}

// "21 January", with the year only for a day more than eleven months away.
const dayf = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" });
const dayYearf = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
export function fmtDay(s) {
  const d = parseDate(s);
  if (!d) return "";
  return (Math.abs(d.getTime() - Date.now()) < 330 * 86400e3 ? dayf : dayYearf).format(d);
}

const rtf = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });
export function fmtRelative(s) {
  const d = parseDate(s);
  if (!d) return "";
  const sec = Math.round((d.getTime() - Date.now()) / 1000);
  const abs = Math.abs(sec);
  if (abs < 45) return "just now";
  if (abs < 3600) return rtf.format(Math.round(sec / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(sec / 3600), "hour");
  if (abs < 86400 * 30) return rtf.format(Math.round(sec / 86400), "day");
  return df.format(d);
}

// <time> element with a relative label and the exact timestamp as a tooltip.
export function timeAgo(s, fallback = "Never") {
  const d = parseDate(s);
  if (!d) return html`<span class="muted">${fallback}</span>`;
  return html`<time datetime="${d.toISOString()}" data-tip="${dtf.format(d)}">${fmtRelative(s)}</time>`;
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

export function plural(n, one, many = `${one}s`) {
  return `${fmtNumber(n)} ${Number(n) === 1 ? one : many}`;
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
