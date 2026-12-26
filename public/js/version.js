// The version of the app in this tab, and the one that the server has by now. An open tab keeps what it has
// loaded, and gets the rest, such as a page that nobody opened in it yet, from the version that is live then.
// After a deploy the two do not fit: a new page asks the older modules for what they do not have, or for a text
// that came later. Every answer of the API names the server's version (worker/index.ts), so the tab can tell,
// and app.js loads it anew when somebody goes to another page.

/** The version of locodeck. The Worker has it from here as well (worker/util.ts). */
export const VERSION = "0.15.2";

// for how long an answer tells which version is live
const RECENT = 30_000;
// how long a page waits to hear of it: without a connection it goes on with what is here
const PATIENCE = 1000;
// and how long a press does that brings the live version or nothing
export const PRESSED = 10_000;
// what follows from the answer to a write can be the next write, or a message about it
const AFTER_WRITE = 1000;
// For a minute or two after a deploy the older version still comes now and then. A tab that got it is not loaded
// over and over.
const YOUNG = 2 * 60_000;

let live = VERSION;
let heardAt = Date.now();
let writes = 0;
let wroteAt = -Infinity;

const isStoring = () => writes > 0 || Date.now() - wroteAt < AFTER_WRITE;

/** Waits for what is being stored, and says whether that is done within this time. */
export async function isStored(patience) {
  for (const until = Date.now() + patience; isStoring() && Date.now() < until; ) await new Promise((go) => setTimeout(go, 100));
  return !isStoring();
}

/** Runs `work` as a part of what is being stored: the wait between two writes that belong together. */
export async function holding(work) {
  writes++;
  try {
    return await work();
  } finally {
    [writes, wroteAt] = [writes - 1, Date.now()];
  }
}

/** `fetch` for the API, which notes what version answers and which writes are on their way. */
export async function request(path, init = {}) {
  const send = () => fetch(path, init);
  const res = await ((init.method || "GET") === "GET" ? send() : holding(send));
  const version = res.headers.get("locodeck-version");
  if (version) [live, heardAt] = [version, Date.now()];
  return res;
}

/** Whether the server answers within this time, which says its version too. */
export const isThere = (patience = PATIENCE) =>
  Promise.race([request("/v1/health").then(() => true, () => false), new Promise((go) => setTimeout(go, patience, false))]);

/** Whether another version than this tab's is live. The server is asked when it has not said so lately. */
export const isOutdated = async () => (Date.now() - heardAt <= RECENT || (await isThere())) && live !== VERSION;

/** Loads the tab anew, and says whether it does: not a young one, nor while something is being stored. */
export function renew() {
  if (performance.now() < YOUNG || isStoring()) return false;
  location.reload();
  return true;
}
