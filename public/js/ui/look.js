// How things look the same everywhere: a language is one color and one shape, a person is a shape
// with their initials. Known languages have a look of their own; any other tag gets one from its
// letters, so it keeps the same look on every screen and every visit.
import { html, raw, initials } from "./dom.js";

const PALETTES = ["coral", "amber", "lime", "mint", "sky", "peri", "violet", "pink"];
const SHAPES = ["cookie9", "flower", "sunny", "clover", "pentagon", "cookie6", "gem", "cookie12", "cookie7", "burst", "cookie4", "arch"];

const KNOWN = {
  en: ["peri", "square"],
  vi: ["coral", "cookie9"],
  ja: ["pink", "flower"],
  es: ["amber", "sunny"],
  de: ["lime", "clover"],
  fr: ["sky", "pentagon"],
  ko: ["mint", "cookie6"],
  pt: ["violet", "gem"],
  id: ["peri", "cookie12"],
  th: ["amber", "cookie7"],
  it: ["lime", "burst"],
  zh: ["coral", "cookie4"],
  ru: ["sky", "cookie7"],
  ar: ["mint", "sunny"],
  hi: ["pink", "cookie12"],
  tr: ["violet", "cookie9"],
  pl: ["sky", "flower"],
  nl: ["amber", "gem"],
};

function hash(text) {
  let h = 2166136261;
  for (const c of String(text)) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
  return h;
}

// { palette, shape } of a language tag. A regional tag (pt-BR) keeps its language's color and
// takes a shape of its own, so it stands beside pt without being taken for it.
export function langLook(tag) {
  const [lang, ...rest] = String(tag || "").toLowerCase().split("-");
  const own = KNOWN[lang] || [PALETTES[hash(lang) % PALETTES.length], SHAPES[hash(`${lang}~`) % SHAPES.length]];
  if (!rest.length) return { palette: own[0], shape: own[1] };
  const others = SHAPES.filter((s) => s !== own[1]);
  return { palette: own[0], shape: others[hash(rest.join("-")) % others.length] };
}

export function personLook(key) {
  const h = hash(key || "?");
  return { palette: PALETTES[h % PALETTES.length], shape: SHAPES[(h >>> 8) % SHAPES.length] };
}

// The class that gives an element and everything in it a language's palette.
export const langClass = (tag) => `l-${langLook(tag).palette}`;

function sized(size) {
  return size ? raw(` style="--size:${Number(size)}px"`) : "";
}

// VI, or PT with BR smaller below it.
export function tagMark(tag) {
  const [lang, ...rest] = String(tag || "").split("-");
  return rest.length ? html`<span class="shape__tag">${lang.toUpperCase()}<small>${rest.join("-")}</small></span>` : html`<span>${lang.toUpperCase()}</span>`;
}

// The spoken name of a button that shows only a language's shape: the tag one reads on it, then the
// language.
export function tagLabel(tag, name) {
  const read = String(tag || "").replace(/-/g, " ").toUpperCase();
  return !name || name.toLowerCase() === String(tag || "").toLowerCase() ? read : `${read}, ${name}`;
}

// A language's shape with its tag. `level` fills it with the wave; without a `label` it is
// decoration next to a name that says the same.
export function langShape(tag, { size = 0, level = null, label = "", cls = "", own = true } = {}) {
  const look = langLook(tag);
  const a11y = label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`;
  return html`<span class="shape s-${look.shape}${own ? ` l-${look.palette}` : ""}${cls ? ` ${cls}` : ""}"${sized(size)} ${a11y}>${level === null ? "" : wave(level, "s")}${tagMark(tag)}</span>`;
}

// A person's shape with their initials. `person` is { id, name, email }.
export function personShape(person, { size = 0, cls = "" } = {}) {
  const look = personLook(person?.id || person?.email || person?.name);
  return html`<span class="shape s-${look.shape} l-${look.palette}${cls ? ` ${cls}` : ""}"${sized(size)} aria-hidden="true"><span>${initials(person?.name || person?.email)}</span></span>`;
}

export const personClass = (person) => `l-${personLook(person?.id || person?.email || person?.name).palette}`;

// Water that stands `level` percent high in the element around it, which clips it.
export function wave(level, size = "") {
  const n = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
  return html`<span class="wave${size ? ` wave--${size}` : ""}" style="--level:${n}" aria-hidden="true"></span>`;
}
