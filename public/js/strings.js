// The strings of a project as the server knows them. The API calls a string by its key, and a page shows another key
// before the server has said yes to it, or no. So whoever sends something about a string asks for its name here, and
// does that when it is sent, not when it was pressed: under a key that was refused stands another string.
import { ApiError, api, enc, getToken, projectPath } from "./api.js";
import { t } from "./i18n.js";
import { send } from "./writes.js";

let moments = 0;
/** Which came first of two things: two of them can happen in the same millisecond. */
export const moment = () => (moments += 1);

// key_id → { namespace, key, at }, of the strings that were given a name here
const names = new Map();
/** What the server calls a string now, { namespace, key }. */
export function nameOf(row) {
  const { namespace, key } = names.get(row.key_id) ?? row;
  return { namespace, key };
}
export const setName = (id, { namespace, key }) => names.set(id, { namespace, key, at: moment() });
/** What the server said of strings when it was asked at `askedAt`. One with `isAhead` has a change over it that it did not say yes to. */
export function heardOf(rows, askedAt) {
  for (const row of rows) if (!row.isAhead && names.get(row.key_id)?.at < askedAt) setName(row.key_id, row);
}

/** Writes to one string go one after the other (writes.js), so each finds what the one before it left. */
export const queueOf = (slug, row) => ["string", slug, row.key_id];
/** Runs `work(name)` in its turn, with the name that the string has by then, for nobody but who was signed in at the press. */
export function sendAbout(slug, row, work) {
  const token = getToken();
  return send(queueOf(slug, row), () => {
    if (getToken() !== token) throw new ApiError(t("app.sessionEnded"), { status: 401, code: "somebody_else" });
    return work(nameOf(row));
  });
}

/**
 * The first string with these letters in its key that `fits`, with its texts in `languages` as the server has them now,
 * or null. More of them than a page holds can have the same letters.
 */
export async function findString(slug, { languages, namespace, key, checks = false }, fits, { signal } = {}) {
  const path = projectPath(slug, `/translations/matrix?languages=${enc(languages.join(","))}${checks ? "&checks=1" : ""}&namespace=${enc(namespace)}&q=${enc(key)}&limit=200`);
  for (let from = ""; from !== null; ) {
    const askedAt = moment();
    const page = await api(`${path}${from ? `&cursor=${enc(from)}` : ""}`, { signal });
    heardOf(page.data, askedAt);
    const now = page.data.find(fits);
    if (now) return now;
    from = page.next_cursor;
  }
  return null;
}
