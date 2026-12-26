// What the API answered, kept in this tab, so a page that was open before is there at once. A page says what
// it reads first (`needs` in its view), app.js draws it from here and asks again behind it, and what turns
// out to be different comes in in place. Nothing is written to the disk, and it all goes with the session.
import { apiText, getToken, onWritten } from "./api.js";

// path → { text, at, wrong, asking, error }. `wrong` since something was written that it may not know of.
const kept = new Map();
const MOST = 80;
// an answer that was an error is told once, to the page that needs it
const TELLS = 2000;
// whose answers these are: another tab can sign in as somebody else
let owner = "";
let age = 0;

const entry = (path) => {
  const e = kept.get(path) ?? { text: undefined, at: 0, wrong: false, asking: null, error: null };
  // the ones that were used last stay
  kept.delete(path);
  kept.set(path, e);
  for (const [old, { asking }] of kept) {
    if (kept.size <= MOST) break;
    if (!asking) kept.delete(old);
  }
  return e;
};

const look = (path) => {
  if (getToken() !== owner) {
    forget();
    owner = getToken();
  }
  return kept.get(path);
};
export const isKept = (path) => look(path)?.text !== undefined;
export const isWrong = (path) => look(path)?.wrong === true;
/** Whether the server said it at `time` or later, and nothing was written since. */
export const isSince = (path, time) => isKept(path) && !isWrong(path) && kept.get(path).at >= time;

/** Asks the server. Whoever wants the same meanwhile gets the same answer. Resolves to whether it is another one than before. */
export function ask(path) {
  look(path);
  const e = entry(path);
  if (e.asking && !e.asking.late) return e.asking.answer;
  const mine = { late: false, answer: null };
  const born = age;
  mine.answer = (async () => {
    try {
      const text = await apiText(path);
      if (born !== age) return true;
      const changed = e.text !== text;
      // what was written while this was on its way may not be in it
      if (e.asking === mine || !mine.late) Object.assign(e, { text, at: Date.now(), wrong: mine.late, error: null });
      return changed;
    } catch (err) {
      // what is gone or not allowed any more is not shown again
      if (born === age && err?.status >= 400 && err.status < 500 && err.status !== 429) e.text = undefined;
      e.error = { err, at: Date.now() };
      throw err;
    } finally {
      if (e.asking === mine) e.asking = null;
    }
  })();
  e.asking = mine;
  return mine.answer;
}

/**
 * What the API says at `path`: as it is kept here, or else from the server. Each call gets a copy of its own to
 * change. `fresh` asks the server in any case.
 */
export async function read(path, { signal, fresh = false } = {}) {
  signal?.throwIfAborted();
  const e = look(path);
  if (fresh || e?.text === undefined) {
    if (!fresh && !e?.asking && e?.error && Date.now() - e.error.at < TELLS) {
      const { err } = e.error;
      e.error = null;
      throw err;
    }
    await ask(path);
    signal?.throwIfAborted();
  }
  return JSON.parse(entry(path).text ?? "null");
}

/**
 * For a part of a page that is read after the page: `draw(data)` runs at once with what is kept, and again when
 * the server says something else. Resolves when the server has answered; an error is thrown only while there
 * is nothing on show. What it said at `since` or later (`ctx.since`: for this visit) is not asked for again.
 */
export async function follow(path, draw, { signal, since = Infinity } = {}) {
  const shown = isKept(path);
  if (shown) draw(await read(path, { signal }), { again: false });
  if (isSince(path, since)) return;
  let changed;
  try {
    changed = await ask(path);
  } catch (err) {
    if (!shown && !signal?.aborted) throw err;
    return;
  }
  if (!signal?.aborted && (changed || !shown)) draw(await read(path, { signal }), { again: shown });
}

/**
 * Keeps `data` as what is at `path`, for what no GET answers: a thing that takes a POST to read, or that a page
 * worked out from many answers. Such a path has a # in it, and is only read while it is kept.
 */
export function keep(path, data) {
  look(path);
  Object.assign(entry(path), { text: JSON.stringify(data), at: Date.now(), wrong: false, error: null });
}

/** Changes what is kept, for a change that is on show before the server has it. */
export function patch(path, change) {
  const e = look(path);
  if (e?.text === undefined) return;
  const data = JSON.parse(e.text);
  e.text = JSON.stringify(change(data) ?? data);
}

// a path itself, and what is below it or asks it for a part
const isUnder = (path, start) => !start || path === start || ["/", "?", "#"].some((end) => path.startsWith(start + end));

/** What is under `start`, or only `start` itself, may be out of date, also what is on its way. */
export function outdate(start = "", { only = false } = {}) {
  for (const [path, e] of kept) {
    if (only ? path !== start : !isUnder(path, start)) continue;
    e.wrong = true;
    if (e.asking) e.asking.late = true;
  }
}

export function forget(start = "", { only = false } = {}) {
  if (!start) age += 1;
  for (const [path, e] of kept) {
    if (only ? path !== start : !isUnder(path, start)) continue;
    // what is on its way was asked before this
    if (e.asking) e.asking.late = true;
    kept.delete(path);
  }
}

// These are sent as writes and change nothing.
const READS = /\/(export|qa\/read)$/;
onWritten((path) => {
  if (READS.test(path)) return;
  const project = /^\/v1\/projects\/[^/?]+/.exec(path)?.[0];
  // without a project it can be about anything
  if (!project) return outdate();
  // the project, and what counts or lists what is in it
  outdate(project);
  outdate("/v1/projects", { only: true });
  for (const start of ["/v1/memory", "/v1/team", "/v1/billing", "/v1/notifications"]) outdate(start);
});
