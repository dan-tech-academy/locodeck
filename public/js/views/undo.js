// Taking an action back: the message with Undo that follows it, and the actions of the last day, which can
// be taken back once the message is gone. The server keeps what a text or a string was before
// (worker/operations.ts) and leaves alone what somebody changed since.
import { api, enc, isRefused, projectPath } from "../api.js";
import { t } from "../i18n.js";
import { may, mayWrite } from "../rights.js";
import { takenBack } from "../session.js";
import { setName } from "../strings.js";
import { nameSaid } from "../team.js";
import { html, modKey, setHtml, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, wave } from "../ui/look.js";
import { toast, toastError } from "../ui/toast.js";
import { bones, errorBox, setBusy, share } from "../ui/widgets.js";
import { langName, mtErrorMessage, patiently } from "./shared.js";
import { openSurface } from "./surface.js";

// ---------- in words ----------

// What an action was done to, texts or strings, and the right it takes, also to take it back.
const DID = {
  approve: { icon: "check-double", unit: "text", needs: "review" },
  unapprove: { icon: "undo", unit: "text", needs: "review" },
  translate: { icon: "sparkle", unit: "text", needs: "translate" },
  fix: { icon: "wrench", unit: "text", needs: "translate" },
  copy: { icon: "copy", unit: "text", needs: "translate" },
  clear: { icon: "eraser", unit: "text", needs: "translate" },
  tag: { icon: "tag", unit: "string", needs: "edit" },
  untag: { icon: "tag", unit: "string", needs: "edit" },
  move: { icon: "folder-input", unit: "string", needs: "edit" },
  delete: { icon: "trash", unit: "string", needs: "edit" },
};
// an action that a newer server has
const OTHER = { icon: "history", unit: "text", needs: "manage" };
const didOf = (action) => DID[action] || OTHER;

/** "812 texts approved" */
export const saysDone = (action, n) => t(`undo.did.${DID[action] ? action : "other"}`, { n });

/** Who did something, as the API names it. An app names itself, so its name never stands alone. */
export function byWhom(by, yours = false) {
  const name = nameSaid(by?.name);
  if (by?.type === "user") return yours ? t("word.you") : name || t("word.someone");
  return name ? t("undo.byNamed", { type: by.type, name }) : t("undo.by", { type: by?.type });
}

/** Strings that came back under another name, as theirs was taken meanwhile. */
export function saysRenamed(renamed = []) {
  if (!renamed.length) return "";
  const [{ renamed_from: was, key }] = renamed;
  return renamed.length === 1 ? t("undo.renamed", { was, key }) : t("undo.renamedMany", { n: renamed.length });
}

const saysBack = (action, { undone, kept, renamed }) => ({
  title: undone ? t(didOf(action).unit === "string" ? "undo.stringsBack" : "undo.textsBack", { n: undone }) : t("undo.nothingBack"),
  detail: [kept ? t("undo.kept", { n: kept }) : "", saysRenamed(renamed)].filter(Boolean).join(". "),
});

/** how long the trash keeps a string (worker/deletion.ts) */
export const KEPT_DAYS = 30;
/** The days that a deleted string has left, as water that sinks. */
export const daysLeft = (days, tip = "") =>
  html`<span class="gone__days ${days <= 3 ? "l-coral" : "l-peri"}" role="img" aria-label="${t("undo.daysLeft", { n: days })}" ${tip ? html`data-tip="${tip}"` : ""}>${wave(share(days, KEPT_DAYS), "s")}<b class="num" aria-hidden="true">${days}</b><span aria-hidden="true">${t("undo.days", { n: days })}</span></span>`;

// ---------- taking it back ----------

// Goes on until all of it is back, also when the page is left meanwhile: half of it would help nobody.
async function takeBack(slug, id, step) {
  const sum = { undone: 0, kept: 0, renamed: [] };
  for (let cursor = null; ; ) {
    const res = await patiently(() => api(projectPath(slug, `/operations/${enc(id)}/undo`), { method: "POST", body: cursor ? { cursor } : {} }), { going: () => true });
    sum.undone += res.undone;
    sum.kept += res.kept;
    sum.renamed.push(...(res.renamed || []));
    for (const string of res.renamed || []) setName(string.id, string);
    cursor = res.next_cursor;
    if (!cursor) return sum;
    step(sum.undone + sum.kept);
  }
}

/** The same for one string that was deleted by an action that nobody here knows the id of. */
export async function fromTrash(slug, id) {
  const { restored, missing } = await api(projectPath(slug, "/trash/restore"), { method: "POST", body: { ids: [id] } });
  for (const string of restored) setName(id, string);
  return { undone: restored.length, kept: missing.length, renamed: restored.filter((string) => string.renamed_from) };
}

// the actions that are being taken back now: the message and the list of the last day can both ask for one
const going = new Set();

/**
 * Takes an action back and says what went back and what stayed. `operation` can be the promise of one that is on
 * its way. `show({ total }, job)` can show it happen, and answers with null when there was nothing to take back.
 * The page that is there by then is brought up to date, and `onBack()` runs after that.
 */
export async function undo({ slug, operation, action, changed = 0, show = (_, job) => job({ step() {} }), onBack = () => {} }) {
  if (going.has(operation)) return;
  going.add(operation);
  try {
    const sum = await show({ total: changed }, async ({ step }) => takeBack(slug, await operation, step));
    if (sum) {
      const { title, detail } = saysBack(action, sum);
      toast(title, { type: sum.undone ? "success" : "info", detail, duration: detail ? 9000 : undefined });
    }
  } catch (err) {
    toastError(err, t("undo.failed"));
  } finally {
    going.delete(operation);
  }
  // also when it failed: some of it can be back already
  Promise.resolve(takenBack(slug)).then(onBack);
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

// A message with Undo, which the keyboard can press as well.
function withUndo(title, detail, onClick) {
  const dismiss = toast(title, { detail, duration: STAYS, action: { label: t("do.undo"), onClick } });
  const buttons = document.querySelectorAll(".toasts [data-toast-action]");
  listen();
  latest = buttons[buttons.length - 1];
  latest.dataset.tip = `${modKey} Z`;
  latest.setAttribute("aria-keyshortcuts", "Control+Z Meta+Z");
  return dismiss;
}

/** The message after an action, with Undo when there is an `operation` to take back. The rest is what undo() takes. */
export function doneMessage(title, { detail = "", operation = null, ...how }) {
  return operation ? withUndo(title, detail, () => undo({ operation, ...how })) : toast(title, { detail });
}

/** The same for what is no action of the server: `back()` takes it back, and `failed` says that it did not. */
export const messageBack = (title, { detail = "", failed, back }) => withUndo(title, detail, () => back().catch((err) => toastError(err, failed)));

/**
 * Says what an action did, with a way back, and what ended it early. `sum` is { changed, operation, stopped,
 * error }, `failed` the title of an error before anything was done, and the rest is what undo() takes.
 */
export function outcome({ changed, operation, stopped = false, error = null }, { action, detail = "", failed = "", ...how }) {
  // where the error is told already, this is all that says that the rest is left
  const says = [stopped || (changed && error?.told) ? t("undo.stopped") : "", detail].filter(Boolean).join(". ");
  // whoever may not do it any more may not take it back either
  if (changed) doneMessage(saysDone(action, changed), { detail: says, action, operation: isRefused(error) ? null : operation, changed, ...how });
  else if (!error) toast(t("undo.nothing"), { type: "info", detail: says });
  if (!error) return;
  if (action === "translate") {
    const m = mtErrorMessage(error);
    toast(m.title, { type: "error", detail: changed ? m.detail.replace(t("ai.unchanged"), t("undo.restUnchanged")) : m.detail, error });
  } else toastError(error, changed ? t("undo.stopped") : failed);
}

// ---------- the actions of the last day ----------

const languageMarks = (tags) => html`${(tags || []).map((tag) => html`<i class="may__in ${langClass(tag)}" data-tip="${langName({ tag })}">${tag}</i>`)}`;

const operationRow = (op, mine) => html`<li class="did${op.undone_at ? " is-back" : ""}" data-id="${op.id}">
  <span class="shape s-cookie9" aria-hidden="true">${icon(didOf(op.action).icon)}</span>
  <div class="did__say"><b>${saysDone(op.action, op.changed)}</b>${op.languages?.length ? html`<span class="did__in">${languageMarks(op.languages)}</span>` : ""}<span class="t-label">${byWhom(op.by, op.yours)}, ${timeAgo(op.created_at)}</span></div>
  ${op.undone_at ? html`<span class="t-label">${t("undo.undone")}</span>` : mine ? html`<button type="button" class="btn btn--sm" data-undo>${icon("undo")}<span>${t("do.undo")}</span></button>` : ""}
</li>`;

/** Opens the actions of the last day beside a button. */
export function openLastActions(trigger, { slug, project, signal }) {
  const { access, languages } = project;
  // whoever did it may take it back, and whoever manages; both only what they still have the right to do
  const mayUndo = (op) => {
    const { needs } = didOf(op.action);
    if (!op.yours && !may(access, "manage")) return false;
    return op.languages ? op.languages.every((tag) => languages.filter((l) => l.tag === tag).every((l) => mayWrite(access, l, needs))) && may(access, needs) : may(access, needs);
  };
  const surface = openSurface(trigger, { label: t("undo.last"), cls: "lately", signal, body: html`<div data-list>${bones(3)}</div>` });
  const list = surface.el.querySelector("[data-list]");
  surface.el.focus({ preventScroll: true });
  let ops = [];
  const load = async () => {
    try {
      // a list ends after 50, and one's own must not be lost behind those of others
      const lists = await Promise.all(["", "?mine=1"].map((of) => api(projectPath(slug, `/operations${of}`), { signal: surface.signal })));
      ops = [...new Map(lists.flatMap(({ data }) => data).map((op) => [op.id, op])).values()].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
    } catch (err) {
      if (!surface.signal.aborted) setHtml(list, errorBox({ box: true, err }));
      return;
    }
    setHtml(list, ops.length ? html`<ul class="menu__scroll">${ops.map((op) => operationRow(op, mayUndo(op)))}</ul>` : html`<p class="menu__empty">${t("undo.empty")}</p>`);
  };
  list.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-undo]");
    if (!btn) return;
    const op = ops.find((o) => o.id === btn.closest("[data-id]").dataset.id);
    setBusy(btn, true);
    await undo({ slug, operation: op.id, action: op.action, changed: op.changed });
    if (surface.signal.aborted) return;
    await load();
    if (!surface.signal.aborted && !surface.el.contains(document.activeElement)) surface.el.focus({ preventScroll: true });
  });
  load();
  return surface;
}
