// What a link leads to is made ready before somebody presses it: while the pointer rests on it, a finger touches
// it or the keyboard stops there. Whoever saves data gets nothing ahead of a press.
import { placeOf } from "./languages.js";
import { isPublic } from "./site.js";

const REST = 70;

/** Calls `ready(link)` for a link of this kind that is probably followed. */
export function whenLikely(selector, ready) {
  let resting = null;
  let under = null;
  const ahead = (link, after) => {
    if (link === under) return;
    clearTimeout(resting);
    under = link;
    if (link && !navigator.connection?.saveData) resting = setTimeout(() => ready(link), after);
  };
  const linkAt = (e) => e.target.closest?.(selector) ?? null;
  document.addEventListener("pointerover", (e) => e.pointerType !== "touch" && ahead(linkAt(e), REST));
  document.addEventListener("pointerdown", (e) => {
    under = null;
    ahead(linkAt(e), 0);
  });
  document.addEventListener("focusin", (e) => e.target.matches?.(":focus-visible") && ahead(linkAt(e), 2 * REST));
}

/** A public page that is linked to. Most browsers read it ahead by themselves, as the page tells them (worker/pages/document.ts). */
export function readPagesAhead() {
  if (HTMLScriptElement.supports?.("speculationrules")) return;
  const asked = new Set([location.pathname]);
  whenLikely('a[href^="/"]', ({ pathname, search }) => {
    const page = pathname + search;
    if (asked.has(page) || !isPublic(placeOf(pathname).path)) return;
    asked.add(page);
    document.head.append(Object.assign(document.createElement("link"), { rel: "prefetch", href: page }));
  });
}
