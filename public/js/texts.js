// The texts that somebody types, on their way to the server. A cell shows a text from the press that stores it, and
// it is sent behind that. What the server does not take stays here, with what went wrong, until it is stored after
// all or somebody lets go of it: also when other cells were opened meanwhile, its page was left, or the tab was
// loaded anew (session.js).
import { ApiError, api, getToken, projectPath } from "./api.js";
import { hasText, t } from "./i18n.js";
import { dropText, getMe, keepText, keptTexts } from "./session.js";
import { findString, nameOf, queueOf } from "./strings.js";
import { send } from "./writes.js";

// `user`, `slug`, `key_id` and `tag` name a cell, so nobody else who signs in here comes upon its text. →
// { …, name, stored, wanted, err, isAgain, isGivenUp, isInTrash }: `name()` answers with what the API calls the string
// by then, { namespace, key }, `stored` is the text as the server has it, { text, state, mt, updated_at }, and
// `wanted` what it should have, { text, approved, isAsked }. `approved` is null when that is not decided along with the
// text, and `isAsked` says that somebody pressed something to store it. `isAgain` says that it was refused before,
// `isGivenUp` that it cannot be stored, and `isInTrash` that its string is there and the text waits with it.
const cells = new Map();
const pages = new Set();
const placeOf = ({ user, slug, key_id, tag }) => [user, slug, key_id, tag];
const idOf = (cell) => JSON.stringify(placeOf(cell));

// What a tab kept before it was loaded anew is refused still. An older version kept no more than the text and what it
// was typed over: then there is no name before a page has the string.
let isRead = false;
function known() {
  if (isRead) return cells;
  isRead = true;
  for (const [place, { text, over, approved = null, stored = { text: over }, string, err, isInTrash = false }] of keptTexts()) {
    const [user, slug, key_id, tag] = place;
    // what is kept of something else than a string has a path there
    if (key_id.startsWith("/")) continue;
    const name = string ? () => nameOf({ key_id, ...string }) : null;
    cells.set(JSON.stringify(place), { user, slug, key_id, tag, running: null, name, stored, wanted: { text, approved }, left: () => {}, err: err ?? { message: t("oops.any") }, isInTrash });
  }
  return cells;
}
/** What is worth keeping of an error, which an Error itself would lose. */
export const asKept = ({ message, status, code, details }) => ({ message, status, code, details });
function keep(cell, err) {
  const { stored, wanted, isInTrash } = cell;
  keepText(placeOf(cell), { text: wanted.text, over: stored.text ?? "", approved: wanted.approved, stored, string: cell.name?.(), err: asKept(err), isInTrash });
}
function drop(cell) {
  if (cells.get(idOf(cell)) !== cell) return;
  cells.delete(idOf(cell));
  dropText(placeOf(cell));
}

/** The cell while its text is on its way or could not be stored, or null. */
export const textAt = (place) => (known().size ? (cells.get(idOf(place)) ?? null) : null);
export const textsOf = (user, slug) => [...known().values()].filter((cell) => cell.user === user && cell.slug === slug);
/** Whether a text would be lost with the tab. */
export const isAnyLeft = () => [...known().values()].some((cell) => cell.err && !cell.isGivenUp && !cell.isInTrash);
/** Whether one that is not stored belongs to the page that is open. */
export const isAnyOpen = () => [...known().values()].some((cell) => !cell.isInTrash && pageOf(cell));

/** The page that is open on the texts of the project, for whoever typed this one. */
export const pageOf = ({ user, slug }) => [...pages].find((page) => page.user() === user && page.slug === slug);

/**
 * A page that shows the texts of a project says what it does with each: `sending(cell)` when one is on its way,
 * `stored(cell)` when the server has a new text, `over(cell)` when nothing is wanted any more, and `failed(cell)`,
 * whose `err` says why.
 */
export function showTexts(page, { signal }) {
  pages.add(page);
  signal.addEventListener("abort", () => pages.delete(page), { once: true });
}

// Once somebody else stored another text over the one that this was typed over, nothing goes there any more without a
// look at what stands there, whatever was pressed since. The same for what is typed while such a look is on its way.
const looksFirst = ({ err, running, wanted }) => err?.code === "outdone" || Boolean(running && !wanted.isAsked);

/**
 * Sends what a cell is to hold. Texts of one cell go one after the other, and of several in a row only the last one
 * counts. `left(cell)` hears of a failure when no page shows the cell any more. `isAsked` is false for what nobody
 * pressed anything for: that goes over no other text than the `stored` one. Resolves to whether it is stored.
 */
export function storeText(place, { name, stored, wanted, isAsked = true, left = () => {} }) {
  const id = idOf(place);
  const cell = known().get(id) ?? { ...place, running: null };
  const refused = cell.err;
  // what is on its way knows better what the server has
  if (!cell.running) cell.stored = stored;
  Object.assign(cell, { name, wanted: { ...wanted, isAsked: isAsked && !looksFirst(cell) }, left, err: null, isAgain: false, isGivenUp: false, isInTrash: false });
  cells.set(id, cell);
  // the one that was refused before is not wanted any more
  if (refused) keep(cell, refused);
  return go(cell);
}
/** Sends it once more. */
export const sendAgain = (cell, { isAsked = true } = {}) => {
  Object.assign(cell, { wanted: { ...cell.wanted, isAsked: isAsked && !looksFirst(cell) }, err: null, isAgain: true, isGivenUp: false });
  return go(cell);
};
/**
 * The same without a press, once the network is back or as its page is left: only for whoever typed it, and over no
 * other text than the one that it was typed over. What is not sent stays as it is.
 */
export async function sendUnasked(cell) {
  const { err } = cell;
  if (!err || !cell.user || !getToken() || !(await isTheirs(cell).catch(() => false))) return false;
  // meanwhile it was sent, or let go of
  if (cell.err !== err || cells.get(idOf(cell)) !== cell) return false;
  return sendAgain(cell, { isAsked: false });
}
/** Its string goes to the trash, or is back from there. */
export function setInTrash(cell, isInTrash) {
  if (Boolean(cell.isInTrash) === isInTrash) return;
  cell.isInTrash = isInTrash;
  keep(cell, cell.err);
}
/** What was typed is not wanted any more. One that is on its way cannot be called back. */
export const letGo = (cell) => {
  if (cell && !cell.running) drop(cell);
};
export const forgetTexts = () => cells.clear();

function go(cell) {
  pageOf(cell)?.sending(cell);
  cell.running ??= run(cell).finally(() => (cell.running = null));
  return cell.running;
}

const isTaken = ({ stored, wanted }) => wanted.text === (stored.text ?? "") && (wanted.approved === null || !wanted.text || wanted.approved === (stored.state === "reviewed"));
// Whether whoever typed it is who is signed in now, here or by another tab.
const isTheirs = async ({ user }) => !user || (await getMe()).id === user;
// a page that is not of the app has fewer texts
const say = (key) => t(hasText(key) ? key : "oops.any");

// The text that stands there now. It throws when that is neither the one that this was typed over nor this one itself:
// `now` of the error is what somebody else stored.
async function lookFirst({ slug, key_id, tag, name, stored, wanted }) {
  const row = await findString(slug, { languages: [tag], ...name() }, (r) => r.key_id === key_id);
  if (!row) throw new ApiError(say("strings.gone"), { status: 404, code: "not_found" });
  const now = row.translations[tag] ?? { text: "", state: "untranslated", mt: 0 };
  if (now.text === (stored.text ?? "") || now.text === wanted.text) return now;
  throw Object.assign(new ApiError(say("strings.textChanged"), { status: 409, code: "outdone" }), { now });
}

// Sends what is wanted of a cell now, first the text and then whether it is approved.
async function sendNow(cell) {
  const { slug, tag, wanted } = cell;
  if (!(await isTheirs(cell))) throw new ApiError(say("app.sessionEnded"), { status: 401, code: "somebody_else" });
  if (!wanted.isAsked) cell.stored = await lookFirst(cell);
  if (cell.wanted !== wanted || isTaken(cell)) return;
  const { namespace, key } = cell.name();
  if (wanted.text !== (cell.stored.text ?? "")) {
    await api(projectPath(slug, "/translations"), { method: "PUT", body: { namespace, key, language: tag, text: wanted.text } });
    cell.stored = { text: wanted.text, state: wanted.text ? "translated" : "untranslated", mt: 0, updated_at: new Date().toISOString() };
    pageOf(cell)?.stored(cell);
  }
  // a text that was typed since is what gets approved, or not
  if (cell.wanted !== wanted || isTaken(cell)) return;
  const { state } = await api(projectPath(slug, "/translations/review"), { method: "POST", body: { namespace, key, language: tag, action: wanted.approved ? "approve" : "reject" } });
  cell.stored = { ...cell.stored, state, updated_at: new Date().toISOString() };
}

// All that is wanted of a cell goes in one turn of its string, so what is pressed after it, Delete above all, comes after
// the last of it.
const run = (cell) =>
  send(queueOf(cell.slug, cell), async () => {
    while (!isTaken(cell)) {
      const { wanted } = cell;
      try {
        await sendNow(cell);
      } catch (err) {
        if (cell.wanted !== wanted) continue;
        cell.err = err;
        keep(cell, err);
        const page = pageOf(cell);
        if (page) page.failed(cell);
        // who is here now has nothing to do with it
        else if (err.code !== "somebody_else") cell.left(cell);
        return false;
      }
      // the server can answer with another state than the one that was asked for
      if (cell.wanted === wanted) break;
    }
    drop(cell);
    pageOf(cell)?.over(cell);
    return true;
  });

// What did not go out because the network was away goes out when it is there again: two at a time, since each of them
// is looked up first.
globalThis.addEventListener?.("online", async () => {
  const waiting = [...known().values()].filter((cell) => cell.err?.code === "network" && cell.name && !cell.isInTrash);
  while (waiting.length) await Promise.all(waiting.splice(0, 2).map((cell) => sendUnasked(cell)));
});
