// What moves on the public pages, those that the app draws and those that are only read: their sections come in as
// somebody scrolls to them, and their questions open and close. The page is sent whole and is whole without this.
import { blind, enter, isStill } from "./ui/motion.js";

const SECTIONS = ".site > section, .pair > .tile, .tiles > .tile, .reasons > .tile";

/**
 * What lies below the window comes in when it is scrolled to, once. What can be seen now is left alone, and so is all of
 * it on paper and for whoever asks for less motion (.is-below in css/site.css).
 */
export function revealBelow(root, signal) {
  if (isStill()) return;
  // the page itself may still be on its last steps up
  const waiting = new Set([...root.querySelectorAll(SECTIONS)].filter((x) => x.getBoundingClientRect().top >= innerHeight + 16));
  if (!waiting.size) return;
  const show = (section) => {
    seen.unobserve(section);
    waiting.delete(section);
    section.classList.remove("is-below");
  };
  const seen = new IntersectionObserver(
    (all) => {
      for (const { isIntersecting, target, boundingClientRect: at } of all) {
        if (!isIntersecting || !waiting.has(target)) continue;
        show(target);
        if (at.bottom > 0) enter(target);
      }
    },
    // what was passed too fast to be seen counts as well
    { rootMargin: "1000000px 0px -48px 0px" },
  );
  for (const section of waiting) {
    section.classList.add("is-below");
    seen.observe(section);
  }
  // a jump, to a heading or to the end, finds there what it was for
  let y = scrollY;
  const onScroll = () => {
    if (Math.abs(scrollY - y) > innerHeight / 2) for (const section of waiting) if (section.getBoundingClientRect().top < innerHeight) show(section);
    y = scrollY;
  };
  addEventListener("scroll", onScroll, { passive: true, signal });
  signal?.addEventListener("abort", () => seen.disconnect(), { once: true });
}

/** All that comes after `el` on the page, which moves when `el` gets taller or shorter. */
export function below(el) {
  const all = [];
  for (let x = el; x && x !== document.body; x = x.parentElement) for (let next = x.nextElementSibling; next; next = next.nextElementSibling) all.push(next);
  return all;
}

// The browser opens a question by itself. With motion it is done here, by the pointer and by the keyboard alike.
export function installQuestions() {
  document.addEventListener("click", (e) => {
    const question = e.target.closest?.(".faq summary")?.parentElement;
    if (!question || isStill()) return;
    e.preventDefault();
    blind(question, { tile: question.closest(".tile"), after: () => below(question) });
  });
}
