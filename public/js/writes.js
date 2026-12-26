// What is changed shows at once and is sent behind it. Writes to the same thing go one after the other, so
// the last one that was made is the last one that is stored.
const lines = new Map();
const open = new Set();

/** How many writes are on their way. */
export const writing = () => open.size;

/** Runs `work` after what was sent for the same `key`, whatever became of that. */
export function send(key, work) {
  const name = JSON.stringify(key);
  const before = lines.get(name);
  const now = before ? before.catch(() => {}).then(work) : Promise.resolve().then(work);
  lines.set(name, now);
  open.add(now);
  const over = () => {
    open.delete(now);
    if (lines.get(name) === now) lines.delete(name);
  };
  now.then(over, over);
  return now;
}

/** Resolves once what was sent until now for `key`, or for a key that begins with it, is over, whatever became of it. */
export function quiet(key) {
  const start = JSON.stringify(key).slice(0, -1);
  return Promise.allSettled([...lines].filter(([name]) => name.startsWith(start)).map(([, last]) => last));
}

/** Resolves when nothing is on its way any more, or after `ms`. */
export async function allSent(ms = 3000) {
  const end = Date.now() + ms;
  while (open.size && Date.now() < end) {
    await Promise.race([Promise.allSettled([...open]), new Promise((go) => setTimeout(go, end - Date.now()))]);
  }
}

/**
 * A value that somebody switches, chooses or names. `set(next)` shows it at once and stores it. Pressed again
 * before the first is stored, only the last choice is sent. When that fails, what is stored shows again.
 * `show(value)` draws it, `save(value)` sends it and may answer with what is stored now, `failed(err)` says it.
 */
let lives = 0;
export function live({ value, show, save, saved = () => {}, failed }) {
  const line = `live ${++lives}`;
  let stored = value;
  let wanted = value;
  let running = null;
  const run = async () => {
    while (!Object.is(wanted, stored)) {
      const next = wanted;
      try {
        const answer = await send(line, () => save(next));
        stored = next;
        saved(next, answer);
      } catch (err) {
        // something else was chosen meanwhile: that is what counts
        if (!Object.is(wanted, next)) continue;
        wanted = stored;
        show(stored);
        failed(err);
        return false;
      }
    }
    return true;
  };
  return {
    get value() {
      return wanted;
    },
    get stored() {
      return stored;
    },
    /** Resolves to whether it is stored. */
    set(next) {
      if (Object.is(next, wanted)) return running ?? Promise.resolve(true);
      wanted = next;
      show(next);
      running ??= run().finally(() => (running = null));
      return running;
    },
    /** what the server says now, unless something is on its way */
    renew(next) {
      if (running) return;
      stored = wanted = next;
      show(next);
    },
  };
}

/**
 * A list that shows changes before the server has them. `now` is what is `stored` with all that is on its way
 * over it, and `draw()` runs whenever that is another list. `change(of, save)` shows `of(list)` at once and runs
 * `save()`, which can answer with what is stored then: a list, or what makes it of the one before. When that
 * fails only this change is gone again, and the error is thrown.
 */
export function layered(stored, draw) {
  const under = [];
  const store = (next) => (stored = typeof next === "function" ? next(stored) : next);
  return {
    get now() {
      return under.reduce((list, of) => of(list), stored);
    },
    async change(of, save) {
      under.push(of);
      draw();
      try {
        store((await save()) ?? of);
      } finally {
        under.splice(under.indexOf(of), 1);
        draw();
      }
    },
    /** what the server says now */
    take(next) {
      store(next);
      draw();
    },
  };
}
