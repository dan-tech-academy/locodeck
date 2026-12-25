// The placeholders of i18next ({{name}}) and of Rails (%{name}), and those of ICU ({name}) that they
// stand for in the project. What has no counterpart stays in the text as the file writes it.
import { formsOf } from "../qa.ts";
import { Unfit, hasCases, pluralMessage, pluralOf } from "../mobile/shared.ts";
import type { Plural } from "../mobile/shared.ts";

// A piece of a text: plain characters, or what stands in the braces of an ICU placeholder.
type Part = { text: string } | { hole: string };

// `counted` says that the text is a form of a plural, which always gets a count.
export type Notation = {
  platform: string;
  parse(text: string, counted: boolean): Part[];
  write(message: string, counted: boolean): string;
};

function collect(): { parts: Part[]; plain: (text: string) => void; hole: (hole: string) => void } {
  const parts: Part[] = [];
  return {
    parts,
    plain(text) {
      const last = parts[parts.length - 1];
      if (last && "text" in last) last.text += text;
      else if (text) parts.push({ text });
    },
    hole: (hole) => parts.push({ hole }),
  };
}

const noPlace = (hole: string, platform: string) => new Unfit(`has {${hole}}, which ${platform} has no place for`);

// ---------- i18next ----------

// what i18next looks up: a name, or a path into the values
const PATH = "[\\p{L}\\p{N}_$][\\p{L}\\p{N}_$.\\-]*";
const I18NEXT_HOLE = new RegExp(`^(-?)\\s*(${PATH})(?:\\s*,([^]*))?$`, "u");
const ICU_PATH = new RegExp(`^(${PATH})(?:\\s*,([^]*))?$`, "u");
// The formats of ICU that i18next does not have: {day, date, short}. A number has one there, without a style.
const ICU_FORMAT = /^(?:(?:date|time|spellout|ordinal|duration|choice)\s*(?:,|$)|number\s*,)/;

export const I18NEXT: Notation = {
  platform: "i18next",
  parse(text) {
    const { parts, plain, hole } = collect();
    let at = 0;
    for (const m of text.matchAll(/\{\{([^{}]*)\}\}/g)) {
      const [, raw, name, format] = I18NEXT_HOLE.exec(m[1].trim()) ?? [];
      const wanted = [raw ? "unescaped" : "", format?.trim() ?? ""].filter(Boolean).join(", ");
      // one that would not come back as it is stays as the file has it
      if (!name || format?.trim() === "" || /^unescaped\b/.test(format?.trim() ?? "") || (!raw && ICU_FORMAT.test(wanted))) continue;
      plain(text.slice(at, m.index));
      hole(wanted ? `${name}, ${wanted}` : name);
      at = m.index + m[0].length;
    }
    plain(text.slice(at));
    return parts;
  },
  write(message) {
    return message.replace(/\{\{[^{}]*\}\}|\{([^{}]*)\}/g, (all, inner?: string) => {
      const [, name, format] = (inner !== undefined && ICU_PATH.exec(inner.trim())) || [];
      if (!name) return all;
      const wanted = format?.trim() ?? "";
      if (format !== undefined && (!wanted || ICU_FORMAT.test(wanted))) throw noPlace(inner!, "i18next");
      const [, unescaped, rest] = /^(unescaped)(?:\s*,\s*([^]*))?$/.exec(wanted) ?? [];
      if (unescaped) return `{{- ${name}${rest ? `, ${rest}` : ""}}}`;
      return `{{${name}${wanted ? `, ${wanted}` : ""}}}`;
    });
  },
};

// ---------- Rails ----------

// The placeholders of I18n (lib/i18n/interpolate/ruby.rb): %% is a percent sign, but only in a text that
// gets values.
const RAILS_HOLE = /%%|%\{(\w+)\}|%<(\w+)>([-+ 0#]*\d{0,3}(?:\.\d{1,3})?[bBdiouxXeEfgGcps])/g;
const DECIMALS = /^0\.(0{1,20})$/;

function railsHole(name: string, spec: string | undefined): string | null {
  if (!spec || spec === "s") return name;
  if (spec === "d" || spec === "i") return `${name}, number`;
  const decimals = /^(?:\.(\d{1,2}))?f$/.exec(spec);
  const places = Number(decimals?.[1] ?? 6);
  return decimals && places >= 1 && places <= 20 ? `${name}, number, 0.${"0".repeat(places)}` : null;
}

const isInterpolated = (text: string) => [...text.matchAll(RAILS_HOLE)].some(([all]) => all !== "%%");

export const RAILS: Notation = {
  platform: "Rails",
  parse(text, counted) {
    const { parts, plain, hole } = collect();
    const interpolated = counted || isInterpolated(text);
    let at = 0;
    for (const m of text.matchAll(RAILS_HOLE)) {
      const name = m[1] ?? m[2];
      const found = name ? railsHole(name, m[3]) : null;
      if (!found && !(m[0] === "%%" && interpolated)) continue;
      plain(text.slice(at, m.index));
      if (found) hole(found);
      else plain("%");
      at = m.index + m[0].length;
    }
    plain(text.slice(at));
    return parts;
  },
  write(message, counted) {
    let interpolated = counted;
    const { parts, plain, hole } = collect();
    let at = 0;
    for (const m of message.matchAll(/%<\w+>[-+ 0#]*\d{0,3}(?:\.\d{1,3})?[bBdiouxXeEfgGcps]|\{([^{}]*)\}/g)) {
      const inner = m[1]?.trim();
      let written = m[0];
      if (inner !== undefined) {
        // braces around something else are plain characters
        if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*\s*(?:,|$)/u.test(inner)) continue;
        const [, name, number, style] = /^(\w+)\s*(?:,\s*(number)\s*(?:,\s*(\S+)\s*)?)?$/.exec(inner) ?? [];
        const places = style && DECIMALS.exec(style)?.[1].length;
        if (!name || (style && !places)) throw noPlace(m[1], "Rails");
        written = places ? `%<${name}>.${places}f` : number ? `%<${name}>d` : `%{${name}}`;
      }
      plain(message.slice(at, m.index));
      hole(written);
      interpolated = true;
      at = m.index + m[0].length;
    }
    plain(message.slice(at));
    if (!interpolated) return message;
    // a percent sign that would begin a placeholder is written twice, and so are two in a row
    return parts
      .map((part, i) =>
        "hole" in part
          ? part.hole
          : part.text.replace(/%+/g, (run, from: number) => {
              const next = part.text[from + run.length] ?? (parts[i + 1] ? "%" : "");
              return run.length > 1 || (next && "%{<".includes(next)) ? run + run : run;
            }),
      )
      .join("");
  },
};

// ---------- texts ----------

// A text of a file as a message of the project. One that could not be told from another is left out:
// {name} is a plain word to i18next, and would come back as {{name}}.
export function toIcu(notation: Notation, text: string, counted = false): string {
  const parts = notation.parse(text, counted);
  const message = parts.map((part) => ("hole" in part ? `{${part.hole}}` : part.text)).join("");
  if (hasCases(message)) throw new Unfit(`is an ICU message, which ${notation.platform} shows as it is`);
  let again: Part[] | null = null;
  try {
    again = notation.parse(notation.write(message, counted), counted);
  } catch (e) {
    if (!(e instanceof Unfit)) throw e;
  }
  if (JSON.stringify(again) !== JSON.stringify(parts)) {
    throw new Unfit(`has single braces, which are plain text in ${notation.platform} and a placeholder here`);
  }
  return message;
}

// Whether two texts of a file say the same, however their placeholders are written
export const sameText = (notation: Notation | null, a: string, b: string, counted = false): boolean =>
  a === b || (notation !== null && JSON.stringify(notation.parse(a, counted)) === JSON.stringify(notation.parse(b, counted)));

// ---------- plurals by name ----------

// Both have the name "zero" for the number 0 alone, in every language. CLDR has a "zero" in a few
// languages only, and there it can mean other numbers too, so elsewhere it is ICU's =0.
const hasZero = (language: string) => formsOf(language).cardinal.has("zero");
const isOnlyOne = (language: string) => formsOf(language).cardinal.get("one")?.join() === "1";
// In Latvian "zero" is also for 10, 11 and 20
const isOnlyZero = (language: string) => !hasZero(language) || formsOf(language).cardinal.get("zero")!.join() === "0";

export function pluralFrom(notation: Notation, forms: Map<string, string>, language: string, ordinal = false): string {
  const cases = [...forms].map(([name, text]): [string, string] => [name === "zero" && !ordinal && !hasZero(language) ? "=0" : name, toIcu(notation, text, true)]);
  return pluralMessage(new Map(cases), "count", ordinal ? "selectordinal" : "plural");
}

// The forms of a message as the file has them, or null when it has no cases. The app always counts by
// the value "count", whatever the message calls it.
export function pluralTo(notation: Notation, message: string, language: string, ordinals = false): Plural | null {
  const { platform } = notation;
  const plural = pluralOf(message, "{count}", platform, { ordinals, exact: true });
  if (!plural) return null;
  const forms = new Map<string, string>();
  const rename = new RegExp(`\\{\\s*${plural.name}\\s*(?=[,}])`, "g");
  for (const [name, form] of plural.forms) {
    if (plural.name !== "count" && /\{\s*count\s*[,}]/.test(message)) throw new Unfit(`counts by ${plural.name} and has a {count} beside it, which ${platform} counts by`);
    const exact = plural.ordinal ? null : name === "=0" && isOnlyZero(language) ? "zero" : name === "=1" && isOnlyOne(language) ? "one" : null;
    if (name.startsWith("=") && !exact) throw new Unfit(`has a case for ${name}, which ${platform} has no place for`);
    // of =1 and one, or =0 and zero, the exact one is what people see
    if (!exact && plural.forms.has({ zero: "=0", one: "=1" }[name] ?? "")) {
      if (name === "zero" && hasZero(language)) throw new Unfit(`has a case for =0 beside zero, which ${platform} has no place for`);
      continue;
    }
    forms.set(exact ?? name, notation.write(form.replace(rename, "{count"), true));
  }
  return { ...plural, forms };
}
