// The texts that somebody types, on their way to the server. A cell shows a text from the press that stores it, and
// it is sent behind that. What the server does not take stays here, with what went wrong, until it is stored after
// all or somebody lets go of it: also when other cells were opened meanwhile, its page was left, or the tab was
// loaded anew (session.js).
import { api, projectPath } from "./api.js";
import { t } from "./i18n.js";
import { dropText, keepText, keptTexts } from "./session.js";
import { send } from "./writes.js";

// `user`, `slug`, `key_id` and `tag` name a cell, so nobody else who signs in here comes upon its text. →
// { …, name, stored, wanted, err, isAgain }: `name()` answers with what the API calls the string by then, { namespace,
// key }, `stored` is the text as the server has it, { text, state, mt, updated_at }, and
// `wanted` what it should have, { text, approved }. `approved` is null when that is not decided along with the text.
// `isAgain` says that it was refused before.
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
  for (const [place, { text, over, approved = null, stored = { text: over }, string, err }] of keptTexts()) {
    const [user, slug, key_id, tag] = place;
    // what is kept of something else than a string has a path there
    if (key_id.startsWith("/")) continue;
    cells.set(JSON.stringify(place), { user, slug, key_id, tag, running: null, name: string ? () => string : null, stored, wanted: { text, approved }, left: () => {}, err: err ?? { message: t("oops.any") } });
  }
  return cells;
}
/** What is worth keeping of an error, which an Error itself would lose. */
export const asKept = ({ message, status, code, details }) => ({ message, status, code, details });
function keep(cell, err) {
  const { stored, wanted } = cell;
  const { namespace, key } = cell.name();
  keepText(placeOf(cell), { text: wanted.text, over: stored.text ?? "", approved: wanted.approved, stored, string: { namespace, key }, err: asKept(err) });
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
export const isAnyLeft = () => [...known().values()].some((cell) => cell.err && !cell.isGivenUp);
/** Whether one that is not stored belongs to the page that is open. */
export const isAnyOpen = () => [...known().values()].some((cell) => pageOf(cell));

const pageOf = ({ user, slug }) => [...pages].find((page) => page.user() === user && page.slug === slug);

/**
 * A page that shows the texts of a project says what it does with each: `sending(cell)` when one is on its way,
 * `stored(cell)` when the server has a new text, `over(cell)` when nothing is wanted any more, and `failed(cell)`,
 * whose `err` says why.
 */
export function showTexts(page, { signal }) {
  pages.add(page);
  signal.addEventListener("abort", () => pages.delete(page), { once: true });
}

/**
 * Sends what a cell is to hold. Texts of one cell go one after the other, and of several in a row only the last one
 * counts. `left(cell)` hears of a failure when no page shows the cell any more. Resolves to whether it is stored.
 */
export function storeText(place, { name, stored, wanted, left = () => {} }) {
  const id = idOf(place);
  const cell = known().get(id) ?? { ...place, running: null };
  const refused = cell.err;
  // what is on its way knows better what the server has
  if (!cell.running) cell.stored = stored;
  Object.assign(cell, { name, wanted, left, err: null, isAgain: false, isGivenUp: false });
  cells.set(id, cell);
  // the one that was refused before is not wanted any more
  if (refused) keep(cell, refused);
  return go(cell);
}
/** Sends it once more. */
export const sendAgain = (cell) => {
  Object.assign(cell, { err: null, isAgain: true });
  return go(cell);
};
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

async function run(cell) {
  const { slug, tag } = cell;
  while (!isTaken(cell)) {
    const { wanted } = cell;
    try {
      await send(["string", slug, cell.key_id], async () => {
        const { namespace, key } = cell.name();
        const isNew = wanted.text !== (cell.stored.text ?? "");
        if (isNew) {
          await api(projectPath(slug, "/translations"), { method: "PUT", body: { namespace, key, language: tag, text: wanted.text } });
          cell.stored = { text: wanted.text, state: wanted.text ? "translated" : "untranslated", mt: 0, updated_at: new Date().toISOString() };
          pageOf(cell)?.stored(cell);
        }
        // a text that was typed since is what gets approved, or not
        if (cell.wanted !== wanted || isTaken(cell)) return;
        const { state } = await api(projectPath(slug, "/translations/review"), { method: "POST", body: { namespace, key, language: tag, action: wanted.approved ? "approve" : "reject" } });
        cell.stored = { ...cell.stored, state, updated_at: new Date().toISOString() };
      });
    } catch (err) {
      if (cell.wanted !== wanted) continue;
      cell.err = err;
      keep(cell, err);
      const page = pageOf(cell);
      if (page) page.failed(cell);
      else cell.left(cell);
      return false;
    }
    // the server can answer with another state than the one that was asked for
    if (cell.wanted === wanted) break;
  }
  drop(cell);
  pageOf(cell)?.over(cell);
  return true;
}

// What did not go out because the network was away goes out when it is there again, one after the other.
globalThis.addEventListener?.("online", async () => {
  for (const cell of [...known().values()]) if (cell.err?.code === "network" && cell.name) await sendAgain(cell);
});
