// Every screen of the dashboard in every language but English, in Chromium: what stands on it has to come from
// the texts of that language. Each text of the language files is marked by two characters nobody sees, so what
// has no mark is either what somebody wrote, a name, or English that was left in the code. Needs Playwright
// (test/browser-dashboard.mjs).
import { NAMESPACES, textsOf } from "./speak.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE as FIRST, LANGUAGES } from "../public/js/languages.js";
import { messageParts } from "../public/js/i18n.js";
import { SKIP, newWorld, open, tooSmall } from "./browser-dashboard.mjs";
import { call } from "./strings-api.mjs";

const [BEGIN, END] = ["\u2063", "\u2064"];

// A text with its words marked and its places left as they are.
function marked(message) {
  const quoted = (text) => text.replace(/'/g, "''").replace(/[{}#|]+/g, "'$&'");
  const write = (parts) =>
    parts
      .map((part) => {
        if (typeof part === "string") return part.replace(/(<\/?\w+>)|([^<]+|<)/g, (_, tag, words) => tag ?? (/\p{L}/u.test(words) ? BEGIN + quoted(words) + END : quoted(words)));
        const { name, type, offset, options, style } = part;
        if (part.pound) return "#";
        if (!options) return `{${[name, type, style].filter(Boolean).join(", ")}}`;
        return `{${name}, ${type},${offset ? ` offset:${offset}` : ""} ${Object.entries(options).map(([key, own]) => `${key} {${write(own)}}`).join(" ")}}`;
      })
      .join("");
  return write(messageParts(message));
}
console.log(JSON.stringify(messageParts("Hi {n, plural, =0 {none} one {# <b>string</b>} other {# strings}} of {all, number} '{x}' it''s")));
console.log(marked("Hi {n, plural, =0 {none} one {# <b>string</b>} other {# strings}} of {all, number} '{x}' it''s").replaceAll(BEGIN, "[").replaceAll(END, "]"));
