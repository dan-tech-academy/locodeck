// What in a text is no word of it: placeholders, tags, links and what else an app or a browser reads.
import { PRINTF } from "./printf.ts";

// Signs that no text has, one for each thing that stands in for code, so that places stay the same.
export const HOLE = "\uE0F0";
export const TAG = "\uE0F1";
export const LINK = "\uE0F2";

export type Token = {
  kind: "hole" | "printf" | "count" | "tag" | "link" | "email" | "escape" | "entity";
  // what it is called, in whichever way it is written: {name} for { name, number }
  id: string;
  written: string;
  start: number;
  end: number;
  // a placeholder within a link
  inside?: boolean;
};

export type Code = {
  text: string;
  // the text with the signs above in the place of code
  plain: string;
  tokens: Token[];
};

// Nearly all texts of an app have none of this, and one look is enough for them.
const ANY = /[{}<%\\@&]|:\/\/|www\.|\$t\(/;

// A quoted value may hold any sign but <, which keeps "a <b" and a row of 50,000 of them quick to read.
const ATTRIBUTES = /(?:\s(?:[^<>"']|"[^"<]*"|'[^'<]*')*)?/.source;
const TAGS = `</?(?:[A-Za-z][\\w.:-]*|\\d+)${ATTRIBUTES}/?>|<!--[^<>]*-->`;
// Letters of other scripts end a link: "请访问https://example.com。"
// It has a host: "the https:// prefix" is none.
const LINKS = /(?:https?:\/\/|www\.)(?=[a-zA-Z\d{%[])(?:[^\s<>"'`(){}\u0080-\uFFFF]|\{[^{}\s]*\})+/.source;
const HOLES = /%?\{\{\{?[^{}]*\}\}\}?|%?\{[^{}]*\}|%\([^()\s]{1,100}\)[a-zA-Z]|%[A-Za-z_][\w.]{2,60}%(?![\w$(])|\$t\([^()]*\)/.source;
const REST = `\\\\[nrt]|&(?:[a-zA-Z]{2,8}|#\\d{1,6}|#x[\\da-fA-F]{1,6});|${PRINTF.source}`;
const CODE = new RegExp(`${TAGS}|${LINKS}|${HOLES}|${REST}`, "g");
// The part before the @ has 64 characters at most, which bounds what a long text without spaces takes.
const EMAIL = /(?<![\w.+-])[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/.source;
const CODE_AND_EMAIL = new RegExp(`${TAGS}|${LINKS}|${EMAIL}|${HOLES}|${REST}`, "g");
const HOLES_IN_LINK = new RegExp(`${HOLES}|%(?:\\d{1,3}\\$)?[sd@](?![\\dA-Fa-f])`, "g");

// The name of a placeholder: { name, number } is {name}, and the {{{name}}} that prints a text as it is
// is {{name}}.
function holeId(written: string): string {
  const start = written.indexOf("{");
  if (start < 0 || start > 1) return written;
  const braces = written[start + 1] === "{" ? 2 : 1;
  const inside = written.slice(start).replace(/^\{+|\}+$/g, "");
  const comma = inside.indexOf(",");
  return written.slice(0, start) + "{".repeat(braces) + (comma < 0 ? inside : inside.slice(0, comma)).trim() + "}".repeat(braces);
}

// A link without the marks of the sentence it ends.
function linkEnd(written: string): number {
  let end = written.length;
  while (end > 0 && ".,;:!?]*_~|\\".includes(written[end - 1])) end--;
  return end;
}

const FILLING: Record<Exclude<Token["kind"], "escape">, string> = { hole: HOLE, printf: HOLE, count: HOLE, tag: TAG, link: LINK, email: LINK, entity: TAG };

// A tag that stands for something the app puts there, such as <userName/>, is a placeholder to its text. <br/>
// is not.
const isElement = (written: string) => written.endsWith("/>") && !/^<(?:br|hr|img|input|wbr)\b/i.test(written);

// `counts` are the places of the # that print a number, in the text of a plural. `named` says that the
// base text has placeholders such as %{name}. Elsewhere "%{rate}" is how Turkish writes "{rate}%".
export function readCode(text: string, counts: { at: number; name: string }[], named: boolean): Code {
  if (!counts.length && !ANY.test(text)) return { text, plain: text, tokens: [] };
  const tokens: Token[] = [];
  const add = (kind: Token["kind"], id: string, start: number, end: number) => tokens.push({ kind, id, written: text.slice(start, end), start, end });
  let count = 0;
  const countsBefore = (end: number) => {
    for (; count < counts.length && counts[count].at < end; count++) {
      const { at, name } = counts[count];
      if (at >= (tokens.at(-1)?.end ?? 0)) add("count", `{${name}}`, at, at + 1);
    }
  };
  const code = text.includes("@") ? CODE_AND_EMAIL : CODE;
  code.lastIndex = 0;
  for (let m = code.exec(text); m; m = code.exec(text)) {
    let written = m[0];
    let start = m.index;
    let end = start + written.length;
    if (written.startsWith("%{") && !named) {
      written = written.slice(1);
      start++;
    }
    countsBefore(start);
    const [first, second] = written;
    if (first === "<") add("tag", written, start, end);
    else if (first === "{" || (first === "$" && second === "t")) add("hole", holeId(written), start, end);
    else if (first === "\\") add("escape", written, start, end);
    else if (first === "&") add("entity", written.toLowerCase(), start, end);
    else if (first === "%") {
      if (second === "{") add("hole", holeId(written), start, end);
      else if (second === "(" || (written.length > 2 && written.endsWith("%"))) add("hole", written, start, end);
      // "%%" and "50%off" are signs to read
      else if (written !== "%%" && (written.includes("$") || !/\d/.test(text[start - 1] ?? ""))) add("printf", written, start, end);
    } else if (/^(?:https?:|www\.)/.test(written)) {
      end = start + linkEnd(written);
      code.lastIndex = end;
      add("link", text.slice(start, end), start, end);
      if (/[{%$]/.test(written)) {
        for (const hole of text.slice(start, end).matchAll(HOLES_IN_LINK)) {
          const at = start + hole.index;
          const kind = /^%(?!\(|.*%$)/.test(hole[0]) ? "printf" : "hole";
          tokens.push({ kind, id: holeId(hole[0]), written: hole[0], start: at, end: at + hole[0].length, inside: true });
        }
      }
    } else add("email", written, start, end);
  }
  countsBefore(text.length + 1);

  let plain = "";
  let at = 0;
  for (const token of tokens) {
    if (token.inside) continue;
    const { kind, start, end, written } = token;
    const length = end - start;
    plain += text.slice(at, start);
    if (kind === "escape") plain += written === "\\n" ? "\n " : "  ";
    else if (token.id === "&nbsp;") plain += "\u00A0" + TAG.repeat(length - 1);
    else if (kind === "tag" && isElement(written)) plain += HOLE.repeat(length);
    else plain += FILLING[kind].repeat(length);
    at = end;
  }
  return { text, plain: plain + text.slice(at), tokens };
}
