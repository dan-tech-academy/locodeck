// What the checks find in a text: the checks by name, what they found in the words of the server, and what
// can be done about it, to put it right or to see it no more (worker/routes/qa.ts).
import { api, projectPath } from "../api.js";
import { takenBack } from "../session.js";
import { html, plural } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { messageBack } from "./undo.js";

// Every check, in the order of what it looks at. `reads` are those that take AI, which reads a text when
// somebody asks for it. One that a newer server has is named by its code.
export const CHECKS = [
  { code: "missing_placeholder", name: "Missing placeholder" },
  { code: "extra_placeholder", name: "Extra placeholder" },
  { code: "malformed_text", name: "Text no app can read" },
  { code: "brace_mismatch", name: "Braces" },
  { code: "missing_plural_form", name: "Missing plural form" },
  { code: "unknown_plural_form", name: "Unknown plural form" },
  { code: "missing_tag", name: "Missing HTML tag" },
  { code: "extra_tag", name: "Extra HTML tag" },
  { code: "broken_tag", name: "Broken HTML tag" },
  { code: "too_long", name: "Too long" },
  { code: "empty_target", name: "No text" },
  { code: "trailing_space_mismatch", name: "Space at the end" },
  { code: "space_mismatch", name: "Spaces" },
  { code: "untrimmed", name: "Space around the text" },
  { code: "line_mismatch", name: "Line breaks" },
  { code: "case_mismatch", name: "Capital letter" },
  { code: "missing_number", name: "Missing number" },
  { code: "punctuation_mismatch", name: "Punctuation" },
  { code: "bracket_mismatch", name: "Brackets" },
  { code: "unbalanced_brackets", name: "Open bracket" },
  { code: "symbol_mismatch", name: "Symbols" },
  { code: "link_mismatch", name: "Links" },
  { code: "repeated_word", name: "Word twice" },
  { code: "length_outlier", name: "Unusual length" },
  { code: "glossary_term", name: "Glossary" },
  { code: "spelling", name: "Spelling", reads: true },
  { code: "grammar", name: "Grammar", reads: true },
];
const NAMES = new Map(CHECKS.map((it) => [it.code, it.name]));

/** "Space at the end" for trailing_space_mismatch. */
export const checkName = (code) => NAMES.get(code) || String(code).replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** The codes of AI's reading, where a project and its language want to hear of them. */
export const readingOn = (project, language) =>
  CHECKS.filter((it) => it.reads).some(({ code }) => (language.checks?.[code] ?? project.checks?.[code] ?? "warning") !== "off");

const RANK = { error: 0, warning: 1 };
/** What somebody has to look at: nothing that was ignored, and errors first. With `code` only that one. */
export const openFindings = (issues, code = "") =>
  (issues || []).filter((it) => !it.ignored && (!code || it.code === code)).sort((a, b) => (RANK[a.severity] ?? 1) - (RANK[b.severity] ?? 1));

const LOOK = { error: "alert-triangle", warning: "info" };
export const severityIcon = (severity) => icon(LOOK[severity] || "info");

// Under a text in the list: the first thing that was found, and how many more there are.
export function findingLine(found) {
  if (!found.length) return "";
  const [first, ...rest] = found;
  return html`<span class="flawed flawed--${first.severity}">${severityIcon(first.severity)}<span class="sr-only">${first.severity === "error" ? "Error" : "Warning"}: </span><span class="flawed__say" dir="auto">${first.detail}</span>${rest.length ? html`<b class="num" aria-label="and ${plural(rest.length, "more", "more")}">+${rest.length}</b>` : ""}</span>`;
}

// Under a text that is open: each finding with Fix, where there is one right answer, and Ignore. A finding
// that has a place in the text shows it there when it is pressed.
export function findingList(found, { writes }) {
  return html`${found.map((it, i) => {
    const say = html`${severityIcon(it.severity)}<span class="sr-only">${it.severity === "error" ? "Error" : "Warning"}: </span><span dir="auto">${it.detail}</span>`;
    return html`<li class="flaw flaw--${it.severity}" data-flaw="${i}">
      ${writes && it.at ? html`<button type="button" class="flaw__say" data-do="show">${say}</button>` : html`<p class="flaw__say">${say}</p>`}
      ${writes ? html`<span class="flaw__do">${it.fix === undefined ? "" : html`<button type="button" class="btn btn--block btn--sm" data-do="fix" aria-label="Fix: ${it.detail}">${icon("wrench")}<span>Fix</span></button>`}<button type="button" class="btn btn--text btn--sm" data-do="ignore" aria-label="Ignore: ${it.detail}">Ignore</button></span>` : ""}
    </li>`;
  })}`;
}

/** Takes one finding out of sight, or brings it back. */
export const setIgnored = (slug, { namespace, key }, language, { code, detail }, ignored) =>
  api(projectPath(slug, "/qa/ignored"), { method: "PUT", body: { namespace, key, language, code, detail, ignored } });

/** Ignores one finding and says so, with a way back that brings the page there is by then up to date. */
export async function ignoreFinding(slug, row, language, finding) {
  await setIgnored(slug, row, language, finding, true);
  messageBack("Ignored", {
    detail: finding.detail,
    failed: "Still ignored",
    back: async () => {
      await setIgnored(slug, row, language, finding, false);
      await takenBack(slug);
    },
  });
}

// ---------- how long a text is ----------

const CASES = /\{\s*\w+\s*,\s*(?:plural|selectordinal|select)\s*,(?:\s*offset:\s*\d+)?/y;

/**
 * How many characters of a text an app shows at once, as the check counts them (worker/qa/syntax.ts): of a
 * plural or a select the longest case, a placeholder as it is written, and an emoji as one.
 */
export function lengthShown(text) {
  let at = 0;
  const cases = () => {
    let most = 0;
    while (at < text.length && text[at] !== "}") {
      if (text[at++] !== "{") continue;
      most = Math.max(most, run());
      at += 1;
    }
    at += 1;
    return most;
  };
  const run = () => {
    let n = 0;
    while (at < text.length && text[at] !== "}") {
      CASES.lastIndex = at;
      if (CASES.test(text)) {
        at = CASES.lastIndex;
        n += cases();
      } else if (text[at] === "{") {
        at += 1;
        n += 1 + run();
        if (text[at] === "}") n += 1;
        at += 1;
      } else {
        at += text.codePointAt(at) > 0xffff ? 2 : 1;
        n += 1;
      }
    }
    return n;
  };
  let n = run();
  // a } that nothing opened
  while (at < text.length) {
    at += 1;
    n += 1 + run();
  }
  return n;
}
