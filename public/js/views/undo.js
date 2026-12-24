// Taking an action back: the message with Undo that follows it, and the actions of the last day, which can
// be taken back once the message is gone. The server keeps what a text or a string was before
// (worker/operations.ts) and leaves alone what somebody changed since.
import { api, enc, projectPath } from "../api.js";
import { may, mayWrite } from "../rights.js";
import { fmtNumber, html, modKey, plural, setHtml, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, wave } from "../ui/look.js";
import { toast, toastError } from "../ui/toast.js";
import { bones, errorBox, setBusy, share } from "../ui/widgets.js";
import { langName, patiently } from "./shared.js";
import { openSurface } from "./surface.js";

// ---------- in words ----------

// What an action did, to texts or to strings, and the right it takes, also to take it back.
const DID = {
  approve: { icon: "check-double", unit: "text", say: "approved", needs: "review" },
  unapprove: { icon: "undo", unit: "text", say: "sent back", needs: "review" },
  translate: { icon: "sparkle", unit: "text", say: "filled", needs: "translate" },
  copy: { icon: "copy", unit: "text", say: "copied", needs: "translate" },
  clear: { icon: "eraser", unit: "text", say: "cleared", needs: "translate" },
  tag: { icon: "tag", unit: "string", say: "tagged", needs: "edit" },
  untag: { icon: "tag", unit: "string", say: "untagged", needs: "edit" },
  move: { icon: "folder-input", unit: "string", say: "moved", needs: "edit" },
  delete: { icon: "trash", unit: "string", say: "deleted", needs: "edit" },
};
// an action that a newer server has
const OTHER = { icon: "history", unit: "text", say: "changed", needs: "manage" };
const didOf = (action) => DID[action] || OTHER;

/** "812 texts approved" */
export const saysDone = (action, n) => `${plural(n, didOf(action).unit)} ${didOf(action).say}`;

/** Who did something, as the API names it. An app names itself, so its name never stands alone. */
export function byWhom(by, yours = false) {
  const name = String(by?.name ?? "").trim();
  if (by?.type === "user") return yours ? "You" : name || "Someone";
  const what = { oauth_app: "connected app", api_key: "API key", machine: "AI" }[by?.type] || "";
  return name && what ? `${name} (${what})` : name || (what && what[0].toUpperCase() + what.slice(1)) || "Someone";
}

/** Strings that came back under another name, as theirs was taken meanwhile. */
export function saysRenamed(renamed = []) {
  if (!renamed.length) return "";
  const [{ renamed_from: was, key }] = renamed;
  return renamed.length === 1 ? `${was} is ${key} now, as its name was taken` : `${fmtNumber(renamed.length)} have a new name, as theirs was taken`;
}

const saysBack = (action, { undone, kept, renamed }) => ({
  title: undone ? `${plural(undone, didOf(action).unit)} back` : "Nothing went back",
  detail: [kept ? (kept === 1 ? "1 was changed since, so it stays" : `${fmtNumber(kept)} were changed since, so they stay`) : "", saysRenamed(renamed)].filter(Boolean).join(". "),
});

/** how long the trash keeps a string (worker/deletion.ts) */
export const KEPT_DAYS = 30;
/** The days that a deleted string has left, as water that sinks. */
export const daysLeft = (days, tip = "") =>
  html`<span class="gone__days ${days <= 3 ? "l-coral" : "l-peri"}" role="img" aria-label="${plural(days, "day")} left" ${tip ? html`data-tip="${tip}"` : ""}>${wave(share(days, KEPT_DAYS), "s")}<b class="num" aria-hidden="true">${days}</b><span aria-hidden="true">${days === 1 ? "day" : "days"}</span></span>`;

// ---------- taking it back ----------

// Goes on until all of it is back, also when the page is left meanwhile: half of it would help nobody.
async function takeBack(slug, id, step) {
  const sum = { undone: 0, kept: 0, renamed: [] };
  for (let cursor = null; ; ) {
    const res = await patiently(() => api(projectPath(slug, `/operations/${enc(id)}/undo`), { method: "POST", body: cursor ? { cursor } : {} }), { going: () => true });
    sum.undone += res.undone;
    sum.kept += res.kept;
    sum.renamed.push(...(res.renamed || []));
    cursor = res.next_cursor;
    if (!cursor) return sum;
    step(sum.undone + sum.kept);
  }
}

/**
 * Takes an action back and says what went back and what stayed. `show({ total }, job)` can show it happen,
 * and `onBack(sum)` brings the page up to date. False when the server refused.
 */
export async function undo({ slug, operation, action, changed = 0, show = (_, job) => job({ step() {} }), onBack = () => {} }) {
  let sum;
  try {
    sum = await show({ total: changed }, ({ step }) => takeBack(slug, operation, step));
  } catch (err) {
    toastError(err, "Didn’t undo");
    // some of it can be back already
    onBack(null);
    return false;
  }
  const { title, detail } = saysBack(action, sum);
  toast(title, { type: sum.undone ? "success" : "info", detail, duration: detail ? 9000 : undefined });
  onBack(sum);
  return true;
}

// long enough to read it, think, and get there with the keyboard
const STAYS = 15_000;
let latest = null;

// Ctrl Z presses the Undo of the newest message, unless one is typing: there it is the field's own.
function listen() {
  if (latest) return;
  document.addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() !== "z" || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.repeat) return;
    if (e.target.closest?.("input, textarea, [contenteditable]") || document.querySelector("dialog[open]")) return;
    if (!latest.isConnected || latest.closest(".is-leaving")) return;
    e.preventDefault();
    latest.click();
  });
}

/** The message after an action, with Undo when there is an `operation` to take back. The rest is what undo() takes. */
export function doneMessage(title, { detail = "", operation = null, ...how }) {
  if (!operation) return toast(title, { detail });
  const dismiss = toast(title, { detail, duration: STAYS, action: { label: "Undo", onClick: () => undo({ operation, ...how }) } });
  const buttons = document.querySelectorAll(".toasts [data-toast-action]");
  listen();
  latest = buttons[buttons.length - 1];
  latest.dataset.tip = `${modKey} Z`;
  latest.setAttribute("aria-keyshortcuts", "Control+Z Meta+Z");
  return dismiss;
}

// ---------- the actions of the last day ----------

const languageMarks = (tags) => html`${(tags || []).map((tag) => html`<i class="may__in ${langClass(tag)}" data-tip="${langName({ tag })}">${tag}</i>`)}`;

const operationRow = (op, mine) => html`<li class="did${op.undone_at ? " is-back" : ""}" data-id="${op.id}">
  <span class="shape s-cookie9" aria-hidden="true">${icon(didOf(op.action).icon)}</span>
  <div class="did__say"><b>${saysDone(op.action, op.changed)}</b>${op.languages?.length ? html`<span class="did__in">${languageMarks(op.languages)}</span>` : ""}<span class="t-label">${byWhom(op.by, op.yours)}, ${timeAgo(op.created_at)}</span></div>
  ${op.undone_at ? html`<span class="t-label">Undone</span>` : mine ? html`<button type="button" class="btn btn--sm" data-undo>${icon("undo")}<span>Undo</span></button>` : ""}
</li>`;

/** Opens the actions of the last day beside a button. `onBack` runs after one was taken back. */
export function openLastActions(trigger, { slug, project, signal, onBack }) {
  const { access, languages } = project;
  // whoever did it may take it back, and whoever manages; both only what they still have the right to do
  const mayUndo = (op) => {
    const { needs } = didOf(op.action);
    if (!op.yours && !may(access, "manage")) return false;
    return op.languages ? op.languages.every((tag) => languages.filter((l) => l.tag === tag).every((l) => mayWrite(access, l, needs))) && may(access, needs) : may(access, needs);
  };
  const surface = openSurface(trigger, { label: "Last actions", cls: "lately", signal, body: html`<div data-list>${bones(3)}</div>` });
  const list = surface.el.querySelector("[data-list]");
  surface.el.focus({ preventScroll: true });
  let ops = [];
  const load = async () => {
    try {
      ops = (await api(projectPath(slug, "/operations"), { signal: surface.signal })).data;
    } catch (err) {
      if (!surface.signal.aborted) setHtml(list, errorBox({ box: true, err }));
      return;
    }
    setHtml(list, ops.length ? html`<ul class="menu__scroll">${ops.map((op) => operationRow(op, mayUndo(op)))}</ul>` : html`<p class="menu__empty">Nothing in the last day</p>`);
  };
  list.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-undo]");
    if (!btn) return;
    const op = ops.find((o) => o.id === btn.closest("[data-id]").dataset.id);
    setBusy(btn, true);
    await undo({ slug, operation: op.id, action: op.action, changed: op.changed, onBack });
    if (surface.signal.aborted) return;
    await load();
    if (!surface.signal.aborted && !surface.el.contains(document.activeElement)) surface.el.focus({ preventScroll: true });
  });
  load();
  return surface;
}
