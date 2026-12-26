// What the translation memory has for a string that is open: texts of the owner's projects and files whose
// source is like this one, best first, each with how alike it is and where it comes from.
import { api, enc, projectPath } from "../api.js";
import { t } from "../i18n.js";
import { html, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { wave } from "../ui/look.js";
import { patiently } from "./shared.js";

/** Asks once for a string and a language. A search reads every source text there is, so nobody types into it. */
export async function findMatches(slug, { namespace, key }, language, signal) {
  const path = projectPath(slug, `/memory?language=${enc(language)}&key=${enc(key)}&namespace=${enc(namespace)}`);
  return (await patiently(() => api(path, { signal }), { going: () => !signal.aborted }))?.data || [];
}

// Words, and single signs of scripts that write without spaces.
const PIECES = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]|[\p{L}\p{M}\p{N}]+|\s+|[^\s]/gu;
const MOST_PIECES = 400;

/**
 * The parts of `text` in their order, every second one a piece that `other` lacks at that place, or "" where it
 * is `other` that has more.
 */
export function differences(text, other) {
  const [a, b] = [text, other].map((it) => it.match(PIECES) || []);
  if (a.length > MOST_PIECES || b.length > MOST_PIECES) return [text];
  // how much both have in common from here to their ends
  const same = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) same[i][j] = a[i] === b[j] ? same[i + 1][j + 1] + 1 : Math.max(same[i + 1][j], same[i][j + 1]);
  }
  const parts = [""];
  const add = (piece, differs) => {
    // a space between two pieces that differ belongs to them
    if ((parts.length % 2 === 0) !== differs) parts.push("");
    parts[parts.length - 1] += piece;
  };
  for (let i = 0, j = 0; i < a.length; ) {
    if (j < b.length && a[i] === b[j]) {
      add(a[i++], false);
      j += 1;
    } else if (j < b.length && same[i][j + 1] >= same[i + 1][j]) {
      add("", true);
      j += 1;
    } else add(a[i++], true);
    if (i === a.length && j < b.length) add("", true);
  }
  return parts;
}

// The string or the file a text comes from, and whether somebody approved it there.
function whereFrom({ from, state, updated_at }, slug) {
  const place = from.type === "file" ? html`${icon("file-text")}${from.name}` : html`${state === "reviewed" ? icon("check-double") : ""}${from.project === slug ? "" : `${from.name}, `}${from.key}`;
  return html`<span class="match__from"><span>${place}</span> <span>${timeAgo(updated_at)}</span></span>`;
}

// `slug`, the row and the languages are those of the open string. A press takes the text. One with `typed` is
// what this person typed there before.
export function matchList(matches, { slug, row, tag, base }) {
  return html`${matches.map((it, i) => {
    if (it.typed) {
      return html`<button type="button" class="match" data-match="${i}" aria-pressed="false">
        <span class="match__score" aria-hidden="true">${icon("pencil")}</span>
        <span class="match__say"><b class="match__text" lang="${tag}" dir="auto">${it.text}</b><span class="match__from">${t("matches.yours")}</span></span>
        <span class="match__take" aria-hidden="true">${icon("check")}</span>
      </button>`;
    }
    // rounding must not call two texts the same
    const score = it.score >= 1 ? 100 : Math.min(99, Math.round(it.score * 100));
    return html`<button type="button" class="match" data-match="${i}" aria-pressed="false">
      <span class="match__score" role="img" aria-label="${t("matches.alike", { n: score })}">${wave(score, "s")}<b class="num" aria-hidden="true">${score}%</b></span>
      <span class="match__say">
        <b class="match__text" lang="${tag}" dir="auto">${it.text}</b>
        ${score === 100 ? "" : html`<span class="match__source" lang="${base}" dir="auto">${differences(it.source, row.base_text).map((part, n) => (n % 2 ? html`<mark>${part}</mark>` : part))}</span>`}
        ${whereFrom(it, slug)}
      </span>
      <span class="match__take" aria-hidden="true">${icon("check")}</span>
    </button>`;
  })}`;
}
