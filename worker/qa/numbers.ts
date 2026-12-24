// The numbers of the base text that a translation lacks. A language may write them with other separators,
// other digits, or in units of ten thousand.
import type { Found } from "./findings.ts";
import { tongueOf } from "./languages.ts";
import { isAlone, type Pair } from "./views.ts";

// 1,000.50 and 1.000,50, and 1 000 with any space or with an apostrophe. A space only counts between groups
// of three digits.
const NUMBER = /\p{Nd}+(?:[.,٫٬](?=\p{Nd})\p{Nd}+|[ \u00A0\u202F\u2009'’](?=\p{Nd}{3}(?!\p{Nd}))\p{Nd}{3})*/gu;
const DIGIT = /\p{Nd}/gu;

// The digits of a script stand in a row, 0 first.
function valueOf(digit: string): string {
  if (digit <= "9") return digit;
  const code = digit.codePointAt(0)!;
  let value = 0;
  while (value < 9 && /\p{Nd}/u.test(String.fromCodePoint(code - value - 1))) value++;
  return String(value);
}

const plainDigits = (written: string) => written.replace(DIGIT, valueOf);

// 1,000 and 1.000 are both "1000", 1,5 and 1.5 are "1.5", and 01 is "1".
function canonical(written: string): string {
  const digits = plainDigits(written);
  const marks = digits.replace(/\d+/g, "");
  const last = marks.at(-1);
  let whole = digits;
  let rest = "";
  if (last && /[.,٫]/.test(last)) {
    const at = digits.lastIndexOf(last);
    const after = digits.slice(at + 1);
    // the last mark is a decimal one unless it stands for thousands, or is there twice as in 1.2.3
    if (marks.indexOf(last) === marks.length - 1 && (after.length !== 3 || /^0?$/.test(digits.slice(0, at)))) {
      whole = digits.slice(0, at);
      rest = after.replace(/0{1,20}$/, "");
    }
  }
  whole = whole.replace(/\D/g, "").replace(/^0{1,20}(?=\d)/, "");
  return rest ? `${whole}.${rest}` : whole;
}

type Written = { written: string; value: string; start: number; end: number };

const numbersIn = (plain: string): Written[] =>
  /\p{Nd}/u.test(plain) ? [...plain.matchAll(NUMBER)].map((m) => ({ written: m[0], value: canonical(m[0]), start: m.index, end: m.index + m[0].length })) : [];

// The digit of E2E and P2P is part of a word that other languages spell out.
const isInWord = ({ start, end }: Written, plain: string) => /\p{L}/u.test(plain[start - 1] ?? "") && /\p{L}/u.test(plain[end] ?? "");

// "1 result" is "ein Ergebnis" as well, with a word that goes by the gender. Larger numbers stay in digits.
const ONE: Record<string, RegExp> = Object.fromEntries(
  Object.entries({
    ar: "واحد|واحدة",
    ca: "un|una",
    cs: "jeden|jedna|jedno|jednu|jedné|jednoho",
    da: "en|et|én|ét",
    de: "ein|eine|einen|einem|einer|eines|eins",
    el: "ένα|ένας|μία|μια|έναν|ενός",
    es: "un|una|uno",
    fi: "yksi|yhden|yhtä",
    fr: "un|une",
    he: "אחד|אחת",
    hu: "egy|egyetlen",
    it: "un|uno|una",
    nb: "en|ei|et|én|ett",
    nl: "een|één",
    no: "en|ei|et|én|ett",
    pl: "jeden|jedna|jedno|jedną|jednego|jednej",
    pt: "um|uma",
    ro: "un|o|una|unu",
    ru: "один|одна|одно|одну|одного|одной",
    sk: "jeden|jedna|jedno|jednu|jedného|jednej",
    sv: "en|ett",
    tr: "bir",
    uk: "один|одна|одне|одну|одного|однієї",
    vi: "một",
    id: "satu|sebuah",
    fa: "یک",
    hi: "एक",
    ko: "한|하나",
  }).map(([tongue, words]) => [tongue, new RegExp(`(?<![\\p{L}\\p{M}])(?:${words})(?![\\p{L}\\p{M}])`, "iu")]),
);

// 十二 and 二十 are rare in the texts of apps, 三天 is not.
const HAN = "零一二三四五六七八九十";
const TEN_THOUSANDS: Record<string, number> = { 万: 1e4, 萬: 1e4, 만: 1e4, 億: 1e8, 亿: 1e8, 억: 1e8, 千: 1e3, 천: 1e3, 百: 100, 백: 100 };
const LARGE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, billion: 1e9 };

// Whether the translation has a number in another way than its digits.
function isSaidOtherwise({ value, end }: Written, base: string, plain: string, language: string): boolean {
  const after = base.slice(end, end + 12);
  // the ordinals of English are words elsewhere: "the 1st seat"
  if (/^(?:st|nd|rd|th)(?!\p{L})/iu.test(after)) return true;
  const n = Number(value);
  // 5 PM is 17:00
  if (/^\s?p\.?m/i.test(after) && numbersIn(plain).some((it) => it.value === String(n + 12))) return true;
  const tongue = tongueOf(language);
  if (value === "1" && ONE[tongue]?.test(plain)) return true;
  if (tongue === "zh" || tongue === "ja" || tongue === "yue" || tongue === "ko") {
    if ((n === 100 && plain.includes("百")) || (n === 1000 && plain.includes("千"))) return true;
    if (n <= 10 && (plain.includes(HAN[n]) || (n === 2 && plain.includes("两")) || (n === 2 && plain.includes("兩")))) return true;
    const times = LARGE[/^\s?([a-z]+)/i.exec(after)?.[1].toLowerCase() ?? ""] ?? 1;
    const wanted = n * times;
    if (numbersIn(plain).some((it) => Number(it.value) * (TEN_THOUSANDS[plain[it.end]] ?? 1) === wanted)) return true;
  }
  return false;
}

export function checkNumbers({ view, base }: Pair, language: string): Found[] {
  if (!base) return [];
  const wanted = numbersIn(base.plain);
  if (!wanted.length) return [];
  const have = numbersIn(view.plain);
  const values = new Set(have.map(({ value }) => value));
  // 24.12.2026 for 12/24/2026
  for (const { written } of have) if (/\D/.test(plainDigits(written))) for (const [digits] of plainDigits(written).matchAll(/\d+/g)) values.add(canonical(digits));
  const found: Found[] = [];
  const seen = new Set<string>();
  for (const number of wanted) {
    const { value, written } = number;
    if (values.has(value) || seen.has(value) || isInWord(number, base.plain)) continue;
    seen.add(value);
    const parts = [...plainDigits(written).matchAll(/\d+/g)];
    if (parts.length > 1 && parts.every(([digits]) => values.has(canonical(digits)))) continue;
    // "one seat" where the base text has "1 seat"
    if (isAlone(view) && view.numbers.some((n) => String(n) === value)) continue;
    if (isSaidOtherwise(number, base.plain, view.plain, language)) continue;
    found.push({ code: "missing_number", detail: `${written} is missing` });
  }
  return found;
}
