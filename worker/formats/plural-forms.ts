// The Plural-Forms of a PO file. gettext numbers the forms of a plural and has a formula in the file that
// finds the number of the form; ICU names them after the categories of CLDR. Both are compared by what
// they do with the numbers up to 200, which is where every rule of an integer has shown itself.
import { formsOf } from "../qa.ts";
import { QUANTITIES, Unfit, pluralMessage, pluralOf } from "../mobile/shared.ts";

export type PluralRule = { count: number; formula: string; indexOf: (n: number) => number };

const LAST = 200;
const NUMBERS = Array.from({ length: LAST + 1 }, (_, n) => n);

// ---------- the formula ----------

// The operators of C that a formula can have, those that bind least first
const LEVELS: Record<string, (a: number, b: number) => number>[] = [
  { "||": (a, b) => Number(a !== 0 || b !== 0) },
  { "&&": (a, b) => Number(a !== 0 && b !== 0) },
  { "==": (a, b) => Number(a === b), "!=": (a, b) => Number(a !== b) },
  { "<=": (a, b) => Number(a <= b), ">=": (a, b) => Number(a >= b), "<": (a, b) => Number(a < b), ">": (a, b) => Number(a > b) },
  { "+": (a, b) => a + b, "-": (a, b) => a - b },
  { "*": (a, b) => a * b, "/": (a, b) => Math.trunc(a / b), "%": (a, b) => a % b },
];
// longer than the formula of any language, and short enough for what follows to call itself
const MAX_FORMULA = 600;

type Formula = (n: number) => number;

function parseFormula(text: string): Formula {
  const tokens = text.match(/\d+|n|[|&=!<>]=|\|\||&&|[-+*/%<>!?:()]|\S/g) ?? [];
  let at = 0;
  const wrong = () => new Unfit("has Plural-Forms that cannot be read");
  const take = (token: string) => {
    if (tokens[at] !== token) throw wrong();
    at++;
  };
  const single = (): Formula => {
    const token = tokens[at++] ?? "";
    if (token === "n") return (n) => n;
    if (/^\d+$/.test(token)) return () => Number(token);
    if (token === "!") {
      const inner = single();
      return (n) => Number(inner(n) === 0);
    }
    if (token !== "(") throw wrong();
    const inner = choice();
    take(")");
    return inner;
  };
  const level = (depth: number): Formula => {
    if (depth === LEVELS.length) return single();
    let left = level(depth + 1);
    while (Object.hasOwn(LEVELS[depth], tokens[at] ?? "")) {
      const work = LEVELS[depth][tokens[at++]];
      const [a, b] = [left, level(depth + 1)];
      left = (n) => work(a(n), b(n));
    }
    return left;
  };
  const choice = (): Formula => {
    const test = level(0);
    if (tokens[at] !== "?") return test;
    at++;
    const yes = choice();
    take(":");
    const no = choice();
    return (n) => (test(n) !== 0 ? yes(n) : no(n));
  };
  const formula = choice();
  if (at < tokens.length) throw wrong();
  return formula;
}

// The rule in a header: nplurals=2; plural=(n != 1);
export function readRule(header: string): PluralRule {
  const [, count, formula] = /nplurals\s*=\s*(\d{1,2})\s*;\s*plural\s*=\s*([^;]+)/.exec(header.slice(0, 2 * MAX_FORMULA)) ?? [];
  if (!formula || formula.length > MAX_FORMULA) throw new Unfit("has Plural-Forms that cannot be read");
  const read = parseFormula(formula);
  const found = NUMBERS.map(read);
  if (found.some((index) => !Number.isInteger(index) || index < 0 || index >= Number(count))) throw new Unfit("has Plural-Forms that name a form it does not have");
  return { count: Number(count), formula: formula.trim(), indexOf: read };
}

// ---------- the rule of a language ----------

const SLAVIC = "n%10==1 && n%100!=11 ? 0 : n%10>=2 && n%10<=4 && (n%100<10 || n%100>=20) ? 1 : 2";

// What the languages of CLDR do with whole numbers. The forms stand in the order of their categories.
const FORMULAS: [categories: string, formula: string][] = [
  ["other", "0"],
  ["one other", "n != 1"],
  ["one other", "n > 1"],
  ["one few many", SLAVIC],
  ["one few other", SLAVIC],
  ["one few many", "n==1 ? 0 : n%10>=2 && n%10<=4 && (n%100<10 || n%100>=20) ? 1 : 2"],
  ["one few other", "n==1 ? 0 : n>=2 && n<=4 ? 1 : 2"],
  ["one few other", "n==1 ? 0 : n==0 || (n%100>0 && n%100<20) ? 1 : 2"],
  ["one few other", "n%10==1 && (n%100<11 || n%100>19) ? 0 : n%10>=2 && (n%100<11 || n%100>19) ? 1 : 2"],
  ["one few other", "n<2 ? 0 : n<=10 ? 1 : 2"],
  ["one two other", "n==1 ? 0 : n==2 ? 1 : 2"],
  ["zero one other", "n==0 ? 0 : n==1 ? 1 : 2"],
  ["zero one other", "n%10==0 || (n%100>=11 && n%100<=19) ? 0 : n%10==1 && n%100!=11 ? 1 : 2"],
  ["one other", "n%10!=1 || n%100==11"],
  ["one other", "n!=1 && n!=2 && n!=3 && (n%10==4 || n%10==6 || n%10==9)"],
  ["one other", "n>1 && (n<11 || n>99)"],
  ["one two few other", "n%100==1 ? 0 : n%100==2 ? 1 : n%100==3 || n%100==4 ? 2 : 3"],
  ["one two few other", "n==1 || n==11 ? 0 : n==2 || n==12 ? 1 : n>2 && n<20 ? 2 : 3"],
  ["one two few other", "n%10==1 ? 0 : n%10==2 ? 1 : n%20==0 ? 2 : 3"],
  ["one two few other", "n%10==1 && (n%100<11 || n%100>19) ? 0 : n==2 ? 1 : n%10>=2 && (n%100<11 || n%100>19) ? 2 : 3"],
  [
    "one two few other",
    "n%10==1 && n%100!=11 && n%100!=71 && n%100!=91 ? 0 : n%10==2 && n%100!=12 && n%100!=72 && n%100!=92 ? 1 : " +
      "(n%10==3 || n%10==4 || n%10==9) && (n%100<10 || n%100>19) && (n%100<70 || n%100>79) && (n%100<90 || n%100>99) ? 2 : 3",
  ],
  ["one two few many other", "n==1 ? 0 : n==2 ? 1 : n>=3 && n<=6 ? 2 : n>=7 && n<=10 ? 3 : 4"],
  ["one two few many other", "n==1 ? 0 : n==2 ? 1 : n==0 || (n%100>=3 && n%100<=10) ? 2 : n%100>=11 && n%100<=19 ? 3 : 4"],
  ["zero one two few many other", "n==0 ? 0 : n==1 ? 1 : n==2 ? 2 : n%100>=3 && n%100<=10 ? 3 : n%100>=11 ? 4 : 5"],
  ["zero one two few many other", "n==0 ? 0 : n==1 ? 1 : n==2 ? 2 : n==3 ? 3 : n==6 ? 4 : 5"],
  ["zero one two few many other", "n==0 ? 0 : n==1 ? 1 : n%100%20==2 ? 2 : n%100%20==3 ? 3 : n%100%20==1 ? 4 : 5"],
];

// The category of every number in a language, by which the forms of ICU are chosen
const categories = new Map<string, string[]>();
function categoriesOf(language: string): string[] {
  let all = categories.get(language);
  if (all) return all;
  all = new Array<string>(LAST + 1).fill("other");
  for (const [category, numbers] of formsOf(language).cardinal) for (const n of numbers) all[n] = category;
  categories.set(language, all);
  return all;
}

export function ruleOf(language: string): PluralRule {
  const wanted = categoriesOf(language);
  for (const [categories, formula] of FORMULAS) {
    const names = categories.split(" ");
    const read = parseFormula(formula);
    if (NUMBERS.every((n) => names[read(n)] === wanted[n])) return { count: names.length, formula, indexOf: read };
  }
  // a language that CLDR has a rule for and this does not: as English, and what does not fit is left out
  return { count: 2, formula: "n != 1", indexOf: (n) => Number(n !== 1) };
}

export const headerOf = ({ count, formula }: PluralRule): string => `nplurals=${count}; plural=${count === 1 ? formula : `(${formula})`};`;

// ---------- from the forms to a message ----------

// The most frequent of some indexes
function mostOf(indexes: number[]): number {
  const counts = new Map<number, number>();
  for (const index of indexes) counts.set(index, (counts.get(index) ?? 0) + 1);
  return [...counts].sort(([, a], [, b]) => b - a)[0][0];
}

// What every entry of a file asks for again, worked out once for a rule and a language.
type Match = {
  // which form each case of a message takes, or why none can
  cases: [name: string, index: number][] | Unfit;
  // the forms that the rule leads a number to
  reached: Set<number>;
  // each form with a category that shares numbers with it, and those numbers
  shared: { index: number; category: string; numbers: number[] }[];
};
const matches = new WeakMap<PluralRule, Map<string, Match>>();

function matchOf(rule: PluralRule, language: string): Match {
  if (!matches.has(rule)) matches.set(rule, new Map());
  const known = matches.get(rule)!.get(language);
  if (known) return known;
  const indexes = NUMBERS.map(rule.indexOf);
  const shared = new Map<string, Match["shared"][number]>();
  categoriesOf(language).forEach((category, n) => {
    const id = `${indexes[n]} ${category}`;
    if (!shared.has(id)) shared.set(id, { index: indexes[n], category, numbers: [] });
    shared.get(id)!.numbers.push(n);
  });
  const match = { cases: matchCases(rule, indexes, language), reached: new Set(indexes), shared: [...shared.values()] };
  matches.get(rule)!.set(language, match);
  return match;
}

// Where the rule of the file is not that of the language, a number gets a case of its own, such as =0.
function matchCases(rule: PluralRule, indexes: number[], language: string): Match["cases"] {
  const categories = categoriesOf(language);
  const indexesOf = (category: string) => indexes.filter((_, n) => categories[n] === category);
  const present = QUANTITIES.filter((category) => categories.includes(category));
  // Every message has to have "other". Where only fractions have it, as in Russian, it is the last form.
  const last = present[present.length - 1];
  const most = mostOf(indexesOf(last));
  const chosen = new Map<string, number>();
  for (const category of present) {
    const index = mostOf(indexesOf(category));
    if (category !== last && index !== most) chosen.set(category, index);
  }
  if (last !== "other" && chosen.size === present.length - 1) chosen.set(last, most);
  chosen.set("other", most);
  const odd = NUMBERS.filter((n) => indexes[n] !== (chosen.get(categories[n]) ?? most));
  // one that comes back in every hundred cannot be named number by number
  if (odd.length > 5 || odd.some((n) => n >= 100)) return new Unfit(`has forms by another rule than ${language} has: ${headerOf(rule)}`);
  return [...odd.map((n): [string, number] => [`=${n}`, indexes[n]]), ...chosen];
}

// The forms of an entry as an ICU message that shows for every number what the file shows. `unused` are
// the forms that no number gets.
export function messageOf(forms: string[], rule: PluralRule, language: string): { message: string; unused: number[] } {
  if (forms.length < rule.count) throw new Unfit(`has ${forms.length} of the ${rule.count} plural forms that the file asks for`);
  const { cases, reached } = matchOf(rule, language);
  if (cases instanceof Unfit) throw cases;
  const unused = forms.map((_, index) => index).filter((index) => !reached.has(index) && forms[index]);
  return { message: pluralMessage(new Map(cases.map(([name, index]) => [name, forms[index]]))), unused };
}

// The other way round: the text for each form of the file, or null when the message has no plural.
export function formsFor(message: string, rule: PluralRule, language: string, count: string): string[] | null {
  const plural = pluralOf(message, count, "gettext", { exact: true });
  if (!plural) return null;
  const { forms } = plural;
  const exact = [...forms.keys()].filter((name) => name.startsWith("=")).map((name) => Number(name.slice(1)));
  const found: (string | undefined)[] = new Array(rule.count).fill(undefined);
  const put = (index: number, text: string) => {
    found[index] ??= text;
    if (found[index] === text) return;
    const alone = exact.find((n) => rule.indexOf(n) === index);
    const what = alone === undefined ? "forms" : `a case for =${alone}`;
    throw new Unfit(`has ${what} that the Plural-Forms of the file have no place for: ${headerOf(rule)}`);
  };
  for (const { index, category, numbers } of matchOf(rule, language).shared) {
    // unless every number of them has a case of its own
    if (numbers.length > exact.length || numbers.some((n) => !exact.includes(n))) put(index, forms.get(category) ?? forms.get("other")!);
  }
  for (const n of exact) put(rule.indexOf(n), forms.get(`=${n}`)!);
  return found.map((text) => text ?? forms.get("other")!);
}
