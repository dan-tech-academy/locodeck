// ICU messages: {name}, number, date, time, plural, selectordinal and select, one inside another.
// Which texts are messages, and what their apostrophes mean, follows worker/icu.ts of locodeck, since
// that is what a text went through before it came here.

export type Value = string | number | bigint | boolean | Date | null | undefined;

type Argument = { name: string; kind?: string; style?: string; offset: number; cases?: Map<string, Message> };
// null stands for the # of a plural
export type Message = (string | Argument | null)[];
// What a message shows, in pieces. A value that stands for itself comes in a list of one, so that
// nobody looks for tags in what a person typed.
export type Piece = string | [unknown];

// ---------- reading ----------

// An apostrophe is an apostrophe wherever the braces work out that way: l'{name} has a placeholder in
// it. Only in a text where they do not are quotes looked for: first those that hold signs and no word,
// then those that ICU knows, for texts that never were in locodeck.
const QUOTES = [/(?!)/y, /'([{}](?:[^'\w\u0080-\uffff]|'')*)'(?!')/y, /'([{}<>#](?:[^']|'')*)(?:'|$)/y];

function read(text: string, quotes: RegExp): Message | null {
  let at = 0;
  const take = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const found = pattern.exec(text);
    if (found) at = pattern.lastIndex;
    return found;
  };

  const argument = (counted: boolean): Argument | null => {
    const head = take(/\{\s*([^\s{},'#]+)\s*(?:,\s*(\w+)\s*)?([,}])/y);
    if (!head) return null;
    const [, name, kind, end] = head;
    const out: Argument = { name, kind, offset: 0 };
    if (!/^(plural|selectordinal|select)$/.test(kind)) {
      if (end === "}") return out;
      const style = kind && take(/([^{}]*)\}/y);
      if (!style) return null;
      out.style = style[1].trim();
      return out;
    }
    if (end === "}") return null;
    out.offset = Number(take(/\s*offset:\s*(\d+)/y)?.[1] ?? 0);
    out.cases = new Map();
    while (!take(/[\s,]*\}/y)) {
      const label = take(/[\s,]*([^\s{},]+)\s*\{/y);
      const body = label && message(counted || kind !== "select");
      if (!body || text[at++] !== "}") return null;
      out.cases.set(label[1], body);
    }
    return out.cases.has("other") ? out : null;
  };

  // up to the brace that ends it, or to the end of the text
  const message = (counted: boolean): Message | null => {
    const out: Message = [];
    let plain = "";
    while (at < text.length && text[at] !== "}") {
      const quote = text[at] === "'" && (take(/'(')/y) || (counted && take(/'(#)'/y)) || take(quotes));
      if (quote) {
        plain += quote[1].replace(/''/g, "'");
      } else if (text[at] === "{" || (counted && text[at] === "#")) {
        if (plain) out.push(plain);
        plain = "";
        const part = text[at] === "{" ? argument(counted) : null;
        if (!part && text[at++] !== "#") return null;
        out.push(part);
      } else plain += text[at++];
    }
    if (plain) out.push(plain);
    return out;
  };

  const all = message(false);
  return at < text.length ? null : all;
}

const messages = new Map<string, Message | null>();

// The message of a text, or null when it is none.
export function parse(text: string): Message | null {
  let found = messages.get(text);
  if (found === undefined) {
    found = null;
    try {
      for (const quotes of QUOTES) found ??= read(text, quotes);
    } catch {
      // thousands of plurals inside each other are no message
    }
    messages.set(text, found);
  }
  return found;
}

// ---------- numbers and dates ----------

// The parts of a number skeleton that people use, by their long name and their short one. Any other
// one is left out: a price with a sign that nobody knows is still a price.
const NUMBER: Record<string, Intl.NumberFormatOptions> = {
  percent: { style: "percent" },
  "compact-short": { notation: "compact" },
  "compact-long": { notation: "compact", compactDisplay: "long" },
  "group-off": { useGrouping: false },
  "precision-integer": { maximumFractionDigits: 0 },
  "sign-always": { signDisplay: "always" },
  "sign-except-zero": { signDisplay: "exceptZero" },
  "sign-never": { signDisplay: "never" },
  "sign-accounting": { currencySign: "accounting" },
  "unit-width-narrow": { currencyDisplay: "narrowSymbol", unitDisplay: "narrow" },
  "unit-width-short": { unitDisplay: "short" },
  "unit-width-full-name": { currencyDisplay: "name", unitDisplay: "long" },
  "unit-width-iso-code": { currencyDisplay: "code" },
};
const SHORT: Record<string, string> = {
  "%": "percent",
  "%x100": "percent",
  K: "compact-short",
  KK: "compact-long",
  ",_": "group-off",
  ".": "precision-integer",
  "+!": "sign-always",
  "+?": "sign-except-zero",
  "+_": "sign-never",
  "()": "sign-accounting",
};

function numberOptions(style: string): Intl.NumberFormatOptions & { scale?: number } {
  if (style === "integer") style = "::.";
  if (style === "percent") style = "::%";
  const options: Intl.NumberFormatOptions & { scale?: number } = {};
  if (!style) return options;
  if (!style.startsWith("::")) throw style;
  for (const token of style.slice(2).trim().split(/\s+/)) {
    const [, word, of] = /^([a-z-]+)\/(.+)$/.exec(token) ?? [];
    const [, zeros, more, open] = /^\.(0*)(#*)([+*]?)$/.exec(token) ?? [];
    const [, digits, maybe, any] = /^(@+)(#*)([+*]?)$/.exec(token) ?? [];
    const known = NUMBER[SHORT[token] ?? token];
    if (known) Object.assign(options, known);
    else if (word === "currency") Object.assign(options, { style: "currency", currency: of });
    else if (word === "unit") Object.assign(options, { style: "unit", unit: of });
    else if (word === "measure-unit") Object.assign(options, { style: "unit", unit: of.replace(/^[a-z]+-/, "") });
    else if (word === "scale") options.scale = Number(of);
    else if (zeros !== undefined) {
      options.minimumFractionDigits = zeros.length;
      options.maximumFractionDigits = open ? 20 : zeros.length + more.length;
    } else if (digits) {
      options.minimumSignificantDigits = digits.length;
      options.maximumSignificantDigits = any ? 21 : digits.length + maybe.length;
    } else if (/^0+$/.test(token)) options.minimumIntegerDigits = token.length;
  }
  // with nothing in it that is known, the number shows as it is
  if (!Object.keys(options).length) throw style;
  return options;
}

// The usual styles, as skeletons
const DATE: Record<string, string> = { "": "yMd", short: "yyMd", medium: "yMMMd", long: "yMMMMd", full: "EEEEyMMMMd" };
const TIME: Record<string, string> = { short: "jm", medium: "jms", long: "jmsz", full: "jmsz" };

const WIDTHS = ["numeric", "2-digit", "short", "long", "narrow"];
const names = (count: number) => WIDTHS[count < 4 ? 2 : count - 1];

// Each letter of a date skeleton with what it asks for, by how often it stands there
const LETTERS: Record<string, (count: number) => object> = {
  G: (count) => ({ era: names(count) }),
  y: (count) => ({ year: WIDTHS[count === 2 ? 1 : 0] }),
  M: (count) => ({ month: WIDTHS[count - 1] }),
  d: (count) => ({ day: WIDTHS[count - 1] }),
  E: (count) => ({ weekday: names(count) }),
  j: (count) => ({ hour: WIDTHS[count - 1] }),
  H: (count) => ({ hour: WIDTHS[count - 1], hourCycle: "h23" }),
  h: (count) => ({ hour: WIDTHS[count - 1], hourCycle: "h12" }),
  a: () => ({ hour12: true }),
  m: (count) => ({ minute: WIDTHS[count - 1] }),
  s: (count) => ({ second: WIDTHS[count - 1] }),
  S: (count) => ({ fractionalSecondDigits: count }),
  z: (count) => ({ timeZoneName: names(count) }),
};

function dateOptions(kind: string, style: string): Intl.DateTimeFormatOptions {
  const named = kind === "date" ? DATE : TIME;
  // a style that is not known shows the medium one, since a date has no plain form
  const skeleton = style.startsWith("::") ? style.slice(2).trim() : (named[style] ?? named.medium);
  const options = {};
  for (const [run, letter] of skeleton.matchAll(/([a-zA-Z])\1*/g)) {
    const known = LETTERS[letter === "L" ? "M" : letter];
    if (!known) return dateOptions(kind, "medium");
    Object.assign(options, known(run.length));
  }
  return options;
}

// Making one of these takes far longer than using it. null is for what Intl does not take, such as a
// currency with four letters.
type Formatter = (value: never) => string;
const formatters = new Map<string, Formatter | null>();
function formatter(kind: string, style: string, language: string, timeZone?: string): Formatter | null {
  const id = [kind, style, language, timeZone].join("\n");
  let made = formatters.get(id);
  if (made === undefined) {
    made = null;
    try {
      if (kind === "number") {
        const { scale, ...options } = numberOptions(style);
        const { format } = new Intl.NumberFormat(language, options);
        made = scale ? (value: number) => format(Number(value) * scale) : format;
      } else if (kind === "date" || kind === "time") {
        made = new Intl.DateTimeFormat(language, { ...dateOptions(kind, style), timeZone }).format;
      } else {
        const rules = new Intl.PluralRules(language, { type: kind === "plural" ? "cardinal" : "ordinal" });
        made = (value: number) => rules.select(value);
      }
    } catch {
      // stays null
    }
    formatters.set(id, made);
  }
  return made;
}

// ---------- showing ----------

const isNumber = (value: unknown) => value != null && value !== "" && Number.isFinite(Number(value));

export type Place = { language: string; timeZone?: string };

// The pieces that a message shows with its values. `count` is what a # prints.
export function show(message: Message, values: Record<string, unknown>, place: Place, count = "#"): Piece[] {
  return message.flatMap((part): Piece[] => {
    if (typeof part === "string") return [part];
    if (!part) return [count];
    const { name, kind = "", style = "", offset, cases } = part;
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    const as = (what: string, how: string, given: unknown): string | undefined =>
      formatter(what, how, place.language, place.timeZone)?.(given as never);

    if (cases) {
      let led = String(value);
      let inner = count;
      if (kind !== "select") {
        // an exact case is about the number itself; the form and # are about what the offset leaves of it
        const number = isNumber(value) ? Number(value) : NaN;
        const rest = number - offset;
        led = `=${number}`;
        if (!cases.has(led)) led = as(kind, "", rest) ?? (rest === 1 ? "one" : "other");
        inner = Number.isNaN(rest) ? `{${name}}` : (as("number", "", rest) ?? String(rest));
      }
      return show(cases.get(led) ?? cases.get("other")!, values, place, inner);
    }
    if (value === undefined) return [`{${name}}`];
    if (kind === "number" && isNumber(value)) {
      const shown = as(kind, style, typeof value === "bigint" ? value : Number(value));
      if (shown) return [shown];
    }
    if (kind === "date" || kind === "time") {
      const date = new Date(value as string | number | Date);
      const shown = value != null && value !== "" && !Number.isNaN(date.getTime()) && as(kind, style, date);
      if (shown) return [shown];
    }
    return [[value]];
  });
}

// What a text that is no message shows: itself, with the placeholders that can be made out.
export const fill = (text: string, values: Record<string, unknown>): Piece[] =>
  text.split(/\{\s*([A-Za-z_]\w*)\s*\}/).map((part, i) => (i % 2 ? (Object.hasOwn(values, part) ? [values[part]] : `{${part}}`) : part));
