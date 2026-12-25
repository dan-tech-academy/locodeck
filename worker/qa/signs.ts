// Signs that say something in every language, and links.
import type { Edit, Found } from "./findings.ts";
import { tongueOf } from "./languages.ts";
import type { Pair } from "./views.ts";

// Percent and currencies, legal marks, bullets, arithmetic, arrows, and pictures with their color of skin.
const SIGN = /[%٪﹪％\p{Sc}©®™°§•*＊+＋=＝|｜±×÷≤≥≠≈∞@＠←-⇿➔-➾]|\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*/gu;
const ANY_SIGN = /[%٪﹪％\p{Sc}©®™°§•*＊+＋=＝|｜±×÷≤≥≠≈∞@＠←-⇿➔-➾\p{Regional_Indicator}\p{Extended_Pictographic}]/u;

// What a language may write in the place of a currency sign
const CURRENCY: Record<string, RegExp> = {
  $: /\$|USD|dol+ar|долл?ар|доллар|دولار|דולר|ドル|美元|美金|달러|đô/iu,
  "€": /€|EUR|евро|євро|يورو|אירו|ユーロ|欧元|歐元|유로/iu,
  "£": /£|GBP|pound|фунт|ポンド|英镑|英鎊|파운드/iu,
  "¥": /[¥￥円元]|JPY|CNY|엔|위안/iu,
};

// ⬅️ and ⬅ are one sign, and so are ％ and %.
function signId(sign: string): string {
  if (sign === "٪" || sign === "﹪") return "%";
  if (sign >= "！" && sign <= "～") return String.fromCharCode(sign.charCodeAt(0) - 0xfee0);
  if (sign === "￥") return "¥";
  if (sign === "＄") return "$";
  return sign.replace(/\uFE0F/g, "");
}

const MIRROR: Record<string, string> = { "←": "→", "→": "←", "⇐": "⇒", "⇒": "⇐", "⬅": "➡", "➡": "⬅", "👈": "👉", "👉": "👈" };
const RIGHT_TO_LEFT = new Set(["ar", "he", "iw", "fa", "ur", "ps", "ckb", "ug", "sd", "yi", "dv", "ks", "azb"]);

// What a text starts or ends with, whatever its words are
const AT_EDGE = /[©®™•*←-⇿➔-➾\p{Extended_Pictographic}\p{Regional_Indicator}]/u;

type Sign = { id: string; written: string; start: number; end: number };

function signsOf(plain: string): Sign[] {
  if (!ANY_SIGN.test(plain)) return [];
  return [...plain.matchAll(SIGN)].map((m) => ({ id: signId(m[0]), written: m[0], start: m.index, end: m.index + m[0].length }));
}

export function checkSigns({ view, base }: Pair, baseLanguage: string, language: string): Found[] {
  if (!base) return [];
  const own = signsOf(view.plain);
  const theirs = signsOf(base.plain);
  if (!own.length && !theirs.length) return [];
  const have = new Set(own.map(({ id }) => id));
  const need = new Set(theirs.map(({ id }) => id));
  const mirrored = RIGHT_TO_LEFT.has(tongueOf(language)) !== RIGHT_TO_LEFT.has(tongueOf(baseLanguage));
  const isIn = (id: string, set: Set<string>) => set.has(id) || (mirrored && set.has(MIRROR[id]));
  const missing = [...need].filter((id) => !isIn(id, have) && !CURRENCY[id]?.test(view.plain));
  const extra = [...have].filter((id) => !isIn(id, need) && !CURRENCY[id]?.test(base.plain));
  // "20 USD" for "$20", and the currency of the country for that of the base text, are up to the translator
  const converted = extra.some((id) => /\p{Sc}/u.test(id)) && missing.some((id) => /\p{Sc}/u.test(id));
  const found: Found[] = [];
  const only = missing.length === 1 && !extra.length && AT_EDGE.test(missing[0]);
  for (const id of missing) {
    if (converted && /\p{Sc}/u.test(id)) continue;
    const signs = theirs.filter((sign) => sign.id === id);
    found.push({ code: "symbol_mismatch", detail: `${signs[0].written} is missing`, edits: only && signs.length === 1 && !(mirrored && MIRROR[id]) ? edgeEdit(view.plain, base.plain, signs[0]) : undefined });
  }
  for (const id of extra) {
    if (converted && /\p{Sc}/u.test(id)) continue;
    const { written, start, end } = own.find((sign) => sign.id === id)!;
    // "% s" is a placeholder that got a space, which is said there
    if (id === "%" && base.tokens.some(({ kind }) => kind === "printf") && /%\s?(?:\d\s?\$\s?)?[sd@]|[sd]%/.test(view.plain.slice(Math.max(0, start - 1), end + 5))) continue;
    found.push({ code: "symbol_mismatch", detail: `${written} is not in the base text`, at: [start, end] });
  }
  return found;
}

// A sign that starts or ends the base text does the same in the translation, with the same spaces.
function edgeEdit(plain: string, base: string, { start, end }: Sign): Edit[] | undefined {
  if (!plain.trim() || plain !== plain.trim()) return undefined;
  if (!start) {
    let to = end;
    while (/\s/.test(base[to] ?? "")) to++;
    return to < base.length ? [{ start: 0, end: 0, text: base.slice(0, to) }] : undefined;
  }
  if (end === base.length) {
    let from = start;
    while (from > 0 && /\s/.test(base[from - 1])) from--;
    return from > 0 ? [{ start: plain.length, end: plain.length, text: base.slice(from) }] : undefined;
  }
  return undefined;
}

// ---------- links ----------

type Link = { written: string; start: number; end: number };

const plainLink = (link: string) => link.replace(/^https?:\/\/(?:www\.)?|^www\./i, "").replace(/\/$/, "").toLowerCase();

// The parts of a link that name a language: /en/, /de-DE/, en.wikipedia.org, ?hl=en
function isSameLink(own: string, theirs: string, languages: string[]): boolean {
  const [a, b] = [plainLink(own), plainLink(theirs)];
  if (a === b) return own.startsWith("http://") === theirs.startsWith("http://");
  const parts = (link: string) => link.split(/[/.?&=#_]/);
  // the page may have a name of its own in the language
  return parts(a).some((part) => languages.includes(part));
}

const namesOf = (language: string) => {
  const tag = language.toLowerCase().replaceAll("_", "-");
  return [tag, tongueOf(language), tag.replaceAll("-", "")];
};

export function checkLinks({ view, base }: Pair, language: string): Found[] {
  if (!base) return [];
  const linksIn = ({ tokens, text }: { tokens: Link[]; text: string }): Link[] => {
    const links = (tokens as (Link & { kind: string })[]).filter(({ kind }) => kind === "link" || kind === "email");
    // those in the attributes of a tag
    if (text.includes("<")) {
      for (const { kind, written, start } of tokens as (Link & { kind: string })[]) {
        if (kind !== "tag" || !written.includes("://")) continue;
        for (const m of written.matchAll(/https?:\/\/[^\s<>"']+/g)) links.push({ kind: "link", written: m[0], start: start + m.index, end: start + m.index + m[0].length });
      }
    }
    return links;
  };
  const own = linksIn(view);
  const theirs = linksIn(base);
  if (!own.length && !theirs.length) return [];
  const languages = namesOf(language);
  const have = new Set(own.map(({ written }) => written));
  const need = new Set(theirs.map(({ written }) => written));
  let missing = [...need].filter((link) => !have.has(link));
  let extra = own.filter(({ written }) => !need.has(written));
  // the same page in the language of the translation
  for (const link of missing.slice(0, 20)) {
    const twin = extra.find(({ written }) => isSameLink(written, link, languages));
    if (!twin) continue;
    missing = missing.filter((it) => it !== link);
    extra = extra.filter(({ written }) => written !== twin.written);
  }
  const others = new Set(extra.map(({ written }) => written));
  // Another address can be the right one for this language, such as /aide or example.co.jp, and only people know.
  // What is certain is the base text's way to write the same address.
  const edits = missing.length === 1 && others.size === 1 && plainLink(missing[0]) === plainLink(extra[0].written) ? extra.map(({ start, end }) => ({ start, end, text: missing[0] })) : undefined;
  const found: Found[] = missing.map((link) => ({ code: "link_mismatch", detail: `${link} is missing`, edits }));
  for (const { written, start, end } of extra) found.push({ code: "link_mismatch", detail: `${written} is not in the base text`, at: [start, end], edits });
  return found;
}
