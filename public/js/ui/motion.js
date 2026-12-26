// Motion in one place; its lengths and curves are tokens (css/tokens.css). It only ever follows what has
// happened: the document is at once as it will be, and what moves is drawn over it, so nothing waits for it,
// and a press or a key always reaches what is there now. That is why the browser's view transitions are not
// used here: while one runs, no press reaches the page. Whoever asks for reduced motion gets none.
const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
export const isStill = () => !reduced || reduced.matches || document.hidden;

const known = new Map();
// The tokens can be calculated ones, so an element says what they come to.
function timing(time, ease) {
  const name = `${time} ${ease}`;
  if (!known.has(name)) {
    const probe = document.createElement("i");
    probe.style.cssText = `position:fixed;visibility:hidden;transition:opacity var(--t-${time}) var(--${ease})`;
    document.body.append(probe);
    const { transitionDuration, transitionTimingFunction } = getComputedStyle(probe);
    known.set(name, { duration: parseFloat(transitionDuration) * 1000 || 0, easing: transitionTimingFunction });
    probe.remove();
  }
  return known.get(name);
}

const quietly = () => {};
// What plays on an element, by name. The browser can be asked for that too, but looks through everything that moves
// in the page each time, which a long list cannot wait for.
const plays = new WeakMap();
const stop = (el, id) => plays.get(el)?.[id]?.cancel();
/**
 * Plays `frames` on `el` for the time of a token (out, in, move or page). With an `id` it takes the place of the
 * one before of that name. Resolves when it is over, or something took its place.
 */
export function play(el, frames, { time = "in", ease = "spring", delay = 0, id = "", stay = false, part } = {}) {
  if (!el || isStill()) return Promise.resolve();
  if (id) stop(el, id);
  const animation = el.animate(frames, { ...timing(time, ease), delay, fill: stay ? "both" : delay ? "backwards" : "none", id, pseudoElement: part });
  if (id) plays.set(el, { ...plays.get(el), [id]: animation });
  return animation.finished.then(quietly, quietly);
}

// ---------- coming ----------

const HERE = { opacity: 1, transform: "none" };
const FROM = {
  rise: { opacity: 0, transform: "translateY(26px) scale(0.95)" },
  drop: { opacity: 0, transform: "translateY(-26px) scale(0.95)" },
  pop: { opacity: 0, transform: "scale(0.7)" },
};
/** Something new comes in: rise, drop or pop. */
export const enter = (el, how = "rise", { delay = 0 } = {}) => play(el, [FROM[how], HERE], { ease: how === "pop" ? "spring-fast" : "spring", delay });
/** What a page or a step of one consists of comes in from a little below, whole from the first frame. */
export const arrive = (el) => play(el, [{ transform: "translateY(16px)" }, { transform: "none" }], { time: "page", id: "arrive" });
/** Several, one shortly after the other. */
export const enterAll = (els, how = "rise") => [...els].forEach((el, n) => enter(el, how, { delay: Math.min(n, 8) * 30 }));
/** It was pressed, and is done. */
export const pop = (el) => play(el, [{ scale: 1 }, { scale: 1.22 }, { scale: 1 }], { ease: "fade", id: "pop" });
/** It did not work. */
export const shake = (el) => play(el, [{ translate: "0" }, { translate: "-9px" }, { translate: "7px" }, { translate: "-4px" }, { translate: "0" }], { ease: "fade", id: "shake" });

// `el` where it stands, and cut to the size of `at` in the place of that.
function between(el, at) {
  const here = el.getBoundingClientRect();
  const round = getComputedStyle(el).borderRadius;
  const cut = (right, bottom) => `inset(0px ${Math.max(0, right)}px ${Math.max(0, bottom)}px 0px round ${round})`;
  return [
    { transform: `translate(${at.left - here.left}px, ${at.top - here.top}px)`, clipPath: cut(here.width - at.width, here.height - at.height) },
    { transform: "none", clipPath: cut(0, 0) },
  ];
}
/**
 * `el` opens out of the place `from` (a rectangle) where the same thing was smaller a moment ago, such as the mark
 * of a language in a project's card and its tube on the project's page.
 */
export const unfold = (el, from) => (el && !isStill() ? play(el, between(el, from), { time: "page", id: "unfold" }) : Promise.resolve());
/** The way back: `el` closes to the place `to`, on a page that is leaving. */
export const fold = (el, to) => (el && !isStill() ? play(el, between(el, to).reverse(), { time: "out", ease: "fade", id: "unfold", stay: true }) : Promise.resolve());

/**
 * The same for what `change` takes away: a picture of `el` closes into what `to()` answers with, the same thing where
 * it is smaller now.
 */
export function foldInto(el, change, to) {
  const picture = isStill() ? null : ghost(el);
  const answer = change();
  if (picture) {
    const [small, whole] = between(picture.copy, to().getBoundingClientRect());
    // the smaller one is there already, and shows once this has nearly arrived
    play(picture.copy, [{ ...whole, opacity: 1 }, { opacity: 1, offset: 0.7 }, { ...small, opacity: 0 }], { time: "in", stay: true }).then(picture.gone);
  }
  return answer;
}

// ---------- going ----------

export const isSeen = (at) => at.width > 0 && at.height > 0 && at.bottom > 0 && at.top < innerHeight;
const layers = new Map();
function layerIn(host, over) {
  const name = over ? "ghosts ghosts--over" : "ghosts";
  const kept = layers.get(name);
  if (kept?.parentElement === host) return kept;
  const layer = document.createElement("div");
  layer.className = name;
  layer.inert = true;
  layer.setAttribute("aria-hidden", "true");
  layers.set(name, layer);
  host.append(layer);
  return layer;
}

// What an element stands in, from the inside out.
const around = (el) => {
  const all = [];
  for (let x = el.parentElement; x && x !== document.body && x !== document.documentElement; x = x.parentElement) all.push(x);
  return all;
};

// A picture of `el` where it stood, over the page. The elements around it come along as names only, for the
// styles that hang on them. Nobody can press it, reach it or have it read out.
function ghost(el, { at = el.getBoundingClientRect(), up = around(el), display = getComputedStyle(el).display, over = false } = {}) {
  if (!isSeen(at)) return null;
  const copy = el.cloneNode(true);
  const inner = [...el.querySelectorAll("*")];
  [...copy.querySelectorAll("*")].forEach((x, i) => {
    x.removeAttribute("id");
    x.removeAttribute("name");
    if ("value" in inner[i] && x.localName !== "li" && x.localName !== "button" && inner[i].type !== "file") x.value = inner[i].value;
    if ("checked" in inner[i]) x.checked = inner[i].checked;
  });
  copy.removeAttribute("id");
  if (el.localName === "dialog") copy.removeAttribute("open");
  Object.assign(copy.style, {
    position: "fixed",
    inset: "auto",
    left: `${at.left}px`,
    top: `${at.top}px`,
    width: `${at.width}px`,
    height: `${at.height}px`,
    maxWidth: "none",
    maxHeight: "none",
    margin: "0",
    display,
    animation: "none",
  });
  let whole = copy;
  for (const x of up) {
    const name = x.cloneNode(false);
    name.removeAttribute("id");
    name.style.setProperty("display", "contents", "important");
    name.append(whole);
    whole = name;
  }
  layerIn(up.find((x) => x.matches("dialog[open]")) ?? document.body, over).append(whole);
  // what was scrolled stays where it was
  [...copy.querySelectorAll("*")].forEach((x, i) => {
    if (inner[i].scrollTop) x.scrollTop = inner[i].scrollTop;
  });
  if (el.scrollTop) copy.scrollTop = el.scrollTop;
  return { copy, gone: () => whole.remove() };
}

const TO = {
  sink: { opacity: 0, transform: "translateY(18px) scale(0.96)" },
  shrink: { opacity: 0, transform: "scale(0.8)" },
  aside: { opacity: 0, transform: "translateX(48px) scale(0.92)" },
  fade: { opacity: 0, transform: "none" },
};
const go = (picture, how, origin = "") => {
  if (!picture) return Promise.resolve();
  if (origin) picture.copy.style.transformOrigin = origin;
  return play(picture.copy, [HERE, TO[how]], { time: "out", ease: "fade", stay: true }).then(picture.gone);
};
/**
 * Shows how `el` goes: sink, shrink, aside or fade. Whoever calls this takes it away right after, as if nothing
 * was shown. `over` everything, for what is not a part of the page, and towards `origin`. `scrim` takes away
 * the shade that lay behind it as well.
 */
export function partWith(el, how = "shrink", { origin = "", over = false, scrim = false } = {}) {
  if (!el?.isConnected || isStill()) return Promise.resolve();
  const picture = ghost(el, { over });
  if (scrim && picture) {
    const shade = document.createElement("div");
    shade.className = "ghosts__scrim";
    layers.get("ghosts ghosts--over").prepend(shade);
    play(shade, [{ opacity: 1 }, { opacity: 0 }], { time: "out", ease: "fade", stay: true }).then(() => shade.remove());
  }
  return go(picture, how, origin);
}
/** Something else fills `el` after `change`: what was there goes over it, and it arrives. */
export function replace(el, change) {
  if (!el.hasChildNodes()) return change();
  partWith(el, "fade");
  const answer = change();
  arrive(el);
  return answer;
}
/** Another text in the same place, such as a price: the old one goes over it. False when it is the same. */
export function retell(el, text) {
  if (!el || el.textContent === text) return false;
  partWith(el, "fade");
  el.textContent = text;
  return true;
}
/** Takes `el` out of the document at once and shows it going. */
export function leave(el, how, options) {
  const over = partWith(el, how, options);
  el?.remove();
  return over;
}

// ---------- moving ----------

const nearby = (at) => at.bottom > -300 && at.top < innerHeight + 300;
/**
 * Runs `change`, which adds, takes away or sorts what `all()` lists, and lets each go from where it was to where
 * it is. What is new comes in as `fresh` says and what is gone leaves as `gone` says; "" for neither. An element
 * that was drawn anew is the same one when `key` says so. What is gone leaves while the element that it stood in
 * is there: when the list was drawn anew as a whole, `inside` is what that stands in.
 */
export function flip(all, change, { fresh = "rise", gone = "aside", key = (el) => el.dataset.id || el, inside = null } = {}) {
  if (isStill()) return change();
  const was = new Map();
  const before = [...all()];
  for (const el of before) {
    const at = el.getBoundingClientRect();
    const isNear = nearby(at);
    // what comes from far away is as good as new, unless nothing is
    if (isNear || !fresh) was.set(key(el), { el, at, isNear, up: around(el), display: gone && isNear ? getComputedStyle(el).display : "" });
  }
  // what still moves is measured on its way, and then stands where it is going
  for (const el of before) stop(el, "flip");
  const answer = change();
  const now = [...all()];
  const steps = now.map((el) => ({ el, at: el.getBoundingClientRect(), old: was.get(key(el)) }));
  let n = 0;
  for (const { el, at, old } of steps) {
    was.delete(key(el));
    if (!nearby(at) && !old?.isNear) continue;
    if (!old) {
      if (fresh) enter(el, fresh, { delay: Math.min(n++, 8) * 25 });
      continue;
    }
    const [x, y] = [old.at.left - at.left, old.at.top - at.top];
    if (Math.abs(x) + Math.abs(y) >= 1) play(el, [{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], { time: "move", id: "flip" });
  }
  if (gone) for (const { el, at, up, display } of was.values()) if (!el.isConnected && (inside ?? up[0])?.isConnected) go(ghost(el, { at, up, display }), gone);
  return answer;
}
/** What moves because of `change`, without anything coming or going by itself. */
export const settle = (all, change) => flip(all, change, { fresh: "", gone: "" });

/**
 * Opens or closes `el`, a <details>, like a blind. What `after()` lists moves along with its edge, and the `tile`
 * it stands on grows or shrinks with it.
 */
export function blind(el, { tile, after }) {
  const picture = el.open ? ghost(el) : null;
  const [was, wide] = [el, tile].map((x) => x.getBoundingClientRect().height);
  settle(after, () => (el.open = !el.open));
  const more = el.getBoundingClientRect().height - was;
  const cut = (x, by) => `inset(0px 0px ${by}px 0px round ${getComputedStyle(x).borderRadius})`;
  const how = { time: "move", id: "blind" };
  if (more > 0) play(el, [{ clipPath: cut(el, more) }, { clipPath: cut(el, 0) }], how);
  else if (picture) play(picture.copy, [{ opacity: 1, clipPath: cut(el, 0) }, { opacity: 0, clipPath: cut(el, -more) }], { ...how, stay: true }).then(picture.gone);
  const wider = tile.getBoundingClientRect().height - wide;
  // a tile that is smaller already shows as far down as what stands on it still is
  const longer = wider < 0 ? { boxShadow: `0 ${-wider}px 0 0 ${getComputedStyle(tile).backgroundColor}`, overflow: "visible" } : {};
  play(tile, [{ clipPath: cut(tile, wider), ...longer }, { clipPath: cut(tile, 0), ...longer }], how);
}
