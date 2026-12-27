// What the checks find in a text: the checks by name, what they found in the words of the server, and what
// can be done about it, to put it right or to see it no more (worker/routes/qa.ts).
import { api, projectPath } from "../api.js";
import { said } from "../errors.js";
import { takenBack } from "../session.js";
import { hasText, t } from "../i18n.js";
import { sendAbout } from "../strings.js";
import { html } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { messageBack } from "./undo.js";

// Every check, in the order of what it looks at. `reads` are those that take AI, which reads a text when
// somebody asks for it. One that a newer server has is named by its code.
export const CHECKS = [
  { code: "missing_placeholder" },
  { code: "extra_placeholder" },
  { code: "malformed_text" },
  { code: "brace_mismatch" },
  { code: "missing_plural_form" },
  { code: "unknown_plural_form" },
  { code: "missing_tag" },
  { code: "extra_tag" },
  { code: "broken_tag" },
  { code: "too_long" },
  { code: "empty_target" },
  { code: "trailing_space_mismatch" },
  { code: "space_mismatch" },
  { code: "untrimmed" },
  { code: "line_mismatch" },
  { code: "case_mismatch" },
  { code: "missing_number" },
  { code: "punctuation_mismatch" },
  { code: "bracket_mismatch" },
  { code: "unbalanced_brackets" },
  { code: "symbol_mismatch" },
  { code: "link_mismatch" },
  { code: "repeated_word" },
  { code: "length_outlier" },
  { code: "glossary_term" },
  { code: "spelling", reads: true },
  { code: "grammar", reads: true },
].map(({ code, reads = false }) => ({
  code,
  reads,
  get name() {
    return checkName(code);
  },
}));

/** "Space at the end" for trailing_space_mismatch. */
export const checkName = (code) => (hasText(`findings.name.${code}`) ? t(`findings.name.${code}`) : String(code).replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));

/** The codes of AI's reading, where a project and its language want to hear of them. */
export const readingOn = (project, language) =>
  CHECKS.filter((it) => it.reads).some(({ code }) => (language.checks?.[code] ?? project.checks?.[code] ?? "warning") !== "off");

const RANK = { error: 0, warning: 1 };
/** What somebody has to look at: nothing that was ignored, and errors first. With `code` only that one. */
export const openFindings = (issues, code = "") =>
  (issues || []).filter((it) => !it.ignored && (!code || it.code === code)).sort((a, b) => (RANK[a.severity] ?? 1) - (RANK[b.severity] ?? 1));

const LOOK = { error: "alert-triangle", warning: "info" };
export const severityIcon = (severity) => icon(LOOK[severity] || "info");
const severitySaid = (severity) => t(severity === "error" ? "findings.error" : "findings.warning");

// Under a text in the list: the first thing that was found, and how many more there are.
export function findingLine(found) {
  if (!found.length) return "";
  const [first, ...rest] = found;
  return html`<span class="flawed flawed--${first.severity}">${severityIcon(first.severity)}<span class="sr-only">${severitySaid(first.severity)} </span><span class="flawed__say" dir="auto">${said(first.detail)}</span>${rest.length ? html`<b class="num" aria-label="${t("findings.andMore", { n: rest.length })}">+${rest.length}</b>` : ""}</span>`;
}

// Under a text that is open: each finding with Fix, where there is one right answer, and Ignore. A finding
// that has a place in the text shows it there when it is pressed.
export function findingList(found, { writes }) {
  return html`${found.map((it, i) => {
    const say = html`${severityIcon(it.severity)}<span class="sr-only">${severitySaid(it.severity)} </span><span dir="auto">${said(it.detail)}</span>`;
    return html`<li class="flaw flaw--${it.severity}" data-flaw="${i}">
      ${writes && it.at ? html`<button type="button" class="flaw__say" data-do="show">${say}</button>` : html`<p class="flaw__say">${say}</p>`}
      ${writes ? html`<span class="flaw__do">${it.fix === undefined ? "" : html`<button type="button" class="btn btn--block btn--sm" data-do="fix" aria-label="${t("findings.fixIt", { detail: said(it.detail) })}">${icon("wrench")}<span>${t("do.fix")}</span></button>`}<button type="button" class="btn btn--text btn--sm" data-do="ignore" aria-label="${t("findings.ignoreIt", { detail: said(it.detail) })}">${t("findings.ignore")}</button></span>` : ""}
    </li>`;
  })}`;
}

/** Takes one finding out of sight, or brings it back. */
export const setIgnored = (slug, { namespace, key }, language, { code, detail }, ignored) =>
  api(projectPath(slug, "/qa/ignored"), { method: "PUT", body: { namespace, key, language, code, detail, ignored } });

/** Ignores one finding and says so, with a way back that brings the page there is by then up to date. */
export async function ignoreFinding(slug, row, language, finding) {
  await sendAbout(slug, row, (name) => setIgnored(slug, name, language, finding, true));
  messageBack(t("findings.ignored"), {
    detail: said(finding.detail),
    failed: t("findings.stillIgnored"),
    back: async () => {
      await sendAbout(slug, row, (name) => setIgnored(slug, name, language, finding, false));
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
