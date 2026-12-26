// What the API answered, kept in this tab, so a page that was open before is there at once. A page says what
// it reads first (`needs` in its view), app.js draws it from here and asks again behind it, and what turns
// out to be different comes in in place. Nothing is written to the disk, and it all goes with the session.
import { apiText, getToken, onWritten } from "./api.js";

// path → { text, said, over, at, wrong, asking, error }. `text` is what shows: what the server `said`, and `over`
// it the changes that it may not know of yet. `wrong` since something was written that it may not know of.
const kept = new Map();
// a page of projects reads one for each of them
const MOST = 600;
// an answer that was an error is told once, to the page that needs it
const TELLS = 2000;
// whose answers these are: another tab can sign in as somebody else
let owner = "";
let age = 0;
// What the page on show was drawn from: path → { said, over }, what was there then and what was changed in place since.
let drawn = new Map();

const entry = (path) => {
  const e = kept.get(path) ?? { text: undefined, said: undefined, over: [], at: 0, wrong: false, asking: null, error: null };
  // the ones that were used last stay
  kept.delete(path);
  kept.set(path, e);
  for (const [old, { asking }] of kept) {
    if (kept.size <= MOST) break;
    if (old !== path && !asking && !drawn.has(old)) kept.delete(old);
  }
  return e;
};

const laid = ({ said, over }) => over.reduce((text, { put }) => put(text), said);
const lay = (e) => (e.text = laid(e));

/** Whether an error says that something is gone or not allowed any more, and not only that this is no good moment. */
export const isGone = (err) => err?.status >= 400 && err.status < 500 && err.status !== 429;

const look = (path) => {
  if (getToken() !== owner) {
    forget();
    owner = getToken();
  }
  return kept.get(path);
};
export const isKept = (path) => look(path)?.text !== undefined;
/** What is kept at `path`, as it was sent. */
export const saidAt = (path) => look(path)?.text;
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
  // these are in the answer
  const known = e.over.filter(({ stored }) => stored);
  mine.answer = (async () => {
    try {
      const said = await apiText(path);
      if (born !== age) return true;
      const before = e.text;
      // what was written while this was on its way may not be in it
      if (e.asking === mine || !mine.late) {
        Object.assign(e, { said, over: e.over.filter((it) => !known.includes(it) && !it.isStandIn), at: Date.now(), wrong: mine.late, error: null });
        lay(e);
      }
      return before !== e.text;
    } catch (err) {
      // what is gone or not allowed any more is not shown again
      if (born === age && isGone(err)) Object.assign(e, { text: undefined, said: undefined, over: [] });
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
 * the server says something else. What the server said `since` a time, that of the visit (`ctx.since`), is not
 * asked for again. Resolves when the server has answered; an error is thrown only while there is nothing on show.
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

/** A page is drawn from what `paths` say now. They stay kept as long as it is on show. */
export function drawFrom(paths) {
  drawn = new Map(paths.map((path) => [path, { said: look(path)?.text, over: [] }]));
}
/**
 * Whether what the page on show was drawn from is another by now: the server says something else, or it refused a
 * change that was there already. What was changed in place since then is no news.
 */
export const isNews = () => [...drawn].some(([path, as]) => laid(as) !== look(path)?.text);

/**
 * Keeps `data` as what is at `path`, for what no GET answers: a thing that takes a POST to read, or that a page
 * worked out from many answers. Such a path has a # in it, and is only read while it is kept.
 */
export function keep(path, data) {
  look(path);
  const e = entry(path);
  Object.assign(e, { said: JSON.stringify(data), over: [], at: Date.now(), wrong: false, error: null });
  lay(e);
}

/**
 * What a page had on show when it was left stands in for an answer, so it opens again as it was. `change` puts it
 * there. The next answer takes its place, also one that was asked for before this: it can know more.
 */
export function standIn(path, change) {
  if (isKept(path)) put(path, change, { stored: true, isStandIn: true });
}

// Lays one more change over what the server said. Answers with the way to take it out again.
function put(path, change, how, isLeft = false) {
  const e = kept.get(path);
  const mine = {
    ...how,
    put(text) {
      const data = JSON.parse(text);
      return JSON.stringify(change(data) ?? data);
    },
  };
  const all = [e, isLeft ? null : drawn.get(path)].filter((it) => it?.said !== undefined);
  for (const it of all) {
    // what is stored needs no place of its own, or each change would take longer than the one before
    if (!it.asking && it.over.every(({ stored }) => stored)) Object.assign(it, { said: laid(it), over: [] });
    it.over.push(mine);
  }
  lay(e);
  return {
    mine,
    takeOut() {
      for (const it of all) it.over = it.over.filter((x) => x !== mine);
      lay(e);
    },
  };
}

/**
 * Changes what is kept, for a change that is on show before the server has said it. With `sent`, the promise of its
 * request, it stays over every answer from before the server had it, and is taken out when that fails. `change`
 * can run again over another answer, so it says how something is now, and not by how much it differs. A page that
 * was left (`isLeft`) shows nothing any more, so what it still says is news for the page that is on show, and the
 * next answer of the server knows better.
 */
export function patch(path, change, sent = null, { isLeft = false } = {}) {
  if (!isKept(path)) return;
  const { mine, takeOut } = put(path, change, { stored: !sent, isStandIn: isLeft }, isLeft);
  sent?.then(() => (mine.stored = true), takeOut);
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

// These are sent as writes and change nothing that is kept. The account itself (/v1/me) only learns its language.
const READS = /\/(export|qa\/read)$|^\/v1\/me$/;
onWritten((path) => {
  if (READS.test(path)) return;
  // what somebody has read or wants to hear of is about nothing else
  if (path.startsWith("/v1/notifications")) return outdate("/v1/notifications");
  const project = /^\/v1\/projects\/[^/?]+/.exec(path)?.[0];
  // without a project it can be about anything
  if (!project) return outdate();
  // the project, and what counts or lists what is in it
  outdate(project);
  outdate("/v1/projects", { only: true });
  for (const start of ["/v1/memory", "/v1/team", "/v1/billing", "/v1/notifications"]) outdate(start);
});
