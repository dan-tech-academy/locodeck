// The numbers of the base text that a translation lacks. A language may write them with other separators,
// other digits, or in units of ten thousand.
import type { Found } from "./findings.ts";
import { tongueOf } from "./languages.ts";
import { printsCount } from "./placeholders.ts";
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

// What a number is counted in, right after it: "2 billion" is "2000 millones", and "100,000" is "1 lakh".
const UNITS: [RegExp, number][] = [
  [/^\s?[百백]/u, 100],
  [/^\s?(?:[千천]|(?:k|thousand|mil|mila|mille|tausend|duizend|tusen|tusind|tys|tisíc|ezer|bin|nghìn|ngàn|ribu|тыс\p{L}*|тис\p{L}*)(?!\p{L}))/iu, 1e3],
  [/^\s?[万萬만]/u, 1e4],
  [/^\s?(?:lakh|lac|लाख|লাখ|لاکھ)/iu, 1e5],
  [/^\s?(?:m|mn|mio|million|millions|millionen|millioner|millón|millones|milhão|milhões|milione|milioni|milion\p{L}{0,3}|miljoen|miljoner|milyon|triệu|juta|млн|миллион\p{L}*|мільйон\p{L}*)(?!\p{L})/iu, 1e6],
  [/^\s?(?:crore|करोड़|কোটি|کروڑ)/iu, 1e7],
  [/^\s?[億亿억]/u, 1e8],
  [/^\s?(?:bn|billion|mrd|milliards?|milliarden|milliarder|miliard\p{L}{0,3}|miljard|miljarder|milyar|miliar|tỷ|tỉ|млрд|миллиард\p{L}*|мільярд\p{L}*)(?!\p{L})/iu, 1e9],
];
const amountOf = ({ value, end }: Written, plain: string): number => {
  const after = plain.slice(end, end + 14);
  return Number(value) * (UNITS.find(([unit]) => unit.test(after))?.[1] ?? 1);
};

// Whether the translation has a number in another way than its digits. `values` are the numbers it has, and
// `amounts` what those come to with their units.
function isSaidOtherwise(number: Written, base: string, plain: string, language: string, values: Set<string>, amounts: () => Set<number>): boolean {
  const { value, start, end } = number;
  const after = base.slice(end, end + 12);
  // the ordinals of English are words elsewhere: "the 1st seat"
  if (/^(?:st|nd|rd|th)(?!\p{L})/iu.test(after)) return true;
  const n = Number(value);
  // 5 PM is 17:00, and 12:30 AM is 0:30
  const half = /^(?::\p{Nd}{2})?\s?([ap])\.?\s?m(?!\p{L})/iu.exec(after)?.[1].toLowerCase();
  if (half && values.has(String((n % 12) + (half === "p" ? 12 : 0)))) return true;
  // "around the clock"
  if ((value === "24" && after.startsWith("/7")) || (value === "7" && base.slice(0, start).endsWith("24/"))) return true;
  const amount = amountOf(number, base);
  if (amount >= 1000 && amounts().has(amount)) return true;
  const tongue = tongueOf(language);
  if (value === "1" && ONE[tongue]?.test(plain)) return true;
  if (tongue === "zh" || tongue === "ja" || tongue === "yue" || tongue === "ko") {
    if ((n === 100 && plain.includes("百")) || (n === 1000 && plain.includes("千"))) return true;
    if (n <= 10 && (plain.includes(HAN[n]) || (n === 2 && plain.includes("两")) || (n === 2 && plain.includes("兩")))) return true;
  }
  return false;
}

export function checkNumbers({ view, base, values: shown }: Pair, language: string): Found[] {
  if (!base) return [];
  const wanted = numbersIn(base.plain);
  if (!wanted.length) return [];
  const have = numbersIn(view.plain);
  const values = new Set(have.map(({ value }) => value));
  // 24.12.2026 for 12/24/2026
  for (const { written } of have) if (/\D/.test(plainDigits(written))) for (const [digits] of plainDigits(written).matchAll(/\d+/g)) values.add(canonical(digits));
  let kept: Set<number> | undefined;
  const amounts = () => (kept ??= new Set(have.map((it) => amountOf(it, view.plain))));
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
    // "{n} файл" for "1 file": the form is for 21 too, so it prints the number that the base text writes out
    if (view.kind === "form" && String(shown.get(view.of)) === value && printsCount(view)) continue;
    if (isSaidOtherwise(number, base.plain, view.plain, language, values, amounts)) continue;
    found.push({ code: "missing_number", detail: `${written} is missing` });
  }
  return found;
}
