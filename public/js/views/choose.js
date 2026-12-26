// Choosing from a list: one by one, a range with Shift, all that are shown, and everything that a filter
// finds, also what is not on the page yet. The strings page, the trash and the memory choose with it.
import { rich, t } from "../i18n.js";
import { el, html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { wave } from "../ui/look.js";
import { partWith } from "../ui/motion.js";
import { announce, share } from "../ui/widgets.js";

// `idOf` tells the items apart, and `shown` gives those of the page in their order. `beside` says of an item
// that it stands on the page without being one of the list: it is chosen by its own box alone.
export function chooser({ idOf, shown, beside = () => false }) {
  let picked = new Map();
  // everything the filter finds, as a number; null while items are chosen one by one
  let all = null;
  // the one that was pressed last, where a range begins
  let anchor = null;
  // goes up with every choice that somebody makes
  let turn = 0;
  const has = (item) => (all !== null ? !beside(item) : picked.has(idOf(item)));
  const set = (item, on) => (on ? picked.set(idOf(item), item) : picked.delete(idOf(item)));
  // Of everything one is let go: what stays chosen is what the page can show.
  const onlyShown = () => {
    if (all === null) return;
    all = null;
    picked = new Map(shown().map((item) => [idOf(item), item]));
  };
  return {
    has,
    get size() {
      return all ?? picked.size;
    },
    get everything() {
      return all !== null;
    },
    get items() {
      return [...picked.values()];
    },
    /** Another number once something else was chosen: what takes a while ends the choice that it began with, and none after it. */
    get turn() {
      return turn;
    },
    /** One press. With `range` all from the one pressed before become what that one is. */
    press(item, range = false) {
      const list = shown();
      const ids = list.map(idOf);
      const to = ids.indexOf(idOf(item));
      const from = range && to >= 0 ? ids.indexOf(anchor) : -1;
      const on = from < 0 ? !has(item) : has(list[from]);
      turn += 1;
      onlyShown();
      if (from < 0) {
        set(item, on);
        anchor = idOf(item);
      } else for (const between of list.slice(Math.min(from, to), Math.max(from, to) + 1)) set(between, on);
    },
    /** "none", "some" or "all" of what is shown. */
    get state() {
      const list = shown();
      const n = all === null ? list.filter(has).length : list.length;
      return !n ? "none" : n < list.length ? "some" : "all";
    },
    /** The box on top: takes all that are shown, or lets go of everything when it has them. */
    flipShown() {
      if (this.state === "all") return this.clear();
      turn += 1;
      for (const item of shown()) set(item, true);
    },
    takeEverything(total) {
      turn += 1;
      all = total;
      picked.clear();
    },
    /** How many everything is by now. Of nothing there is nothing to choose, and what comes later is not chosen by itself. */
    recount(total) {
      if (all === null) return;
      if (total) all = total;
      else this.clear();
    },
    clear() {
      turn += 1;
      all = null;
      anchor = null;
      picked.clear();
    },
    /** After the list was read again: what is not in it any more is not chosen either. */
    keep() {
      const ids = new Set(shown().map(idOf));
      for (const id of picked.keys()) if (!ids.has(id)) picked.delete(id);
    },
  };
}

// The box of one item. `attrs` is what the page finds it by.
export const pickBox = ({ on, label, attrs = "" }) =>
  html`<button type="button" class="tick" role="checkbox" aria-checked="${String(on)}" aria-label="${label}" ${attrs}><span class="tick__box" aria-hidden="true">${icon("check")}</span></button>`;

// The box on top: water stands in it as high as the share of the list that is chosen.
export const topBox = html`<button type="button" class="tick tick--all" role="checkbox" aria-checked="false" data-action="pick-shown"><span class="tick__box" aria-hidden="true">${wave(0, "s")}${icon("check")}</span></button>`;

export function paintTopBox(btn, choice, count) {
  const { state, everything } = choice;
  btn.disabled = !count;
  btn.setAttribute("aria-checked", { none: "false", some: "mixed", all: "true" }[state]);
  btn.setAttribute("aria-label", state === "all" ? t("choose.none") : t("choose.shown", { n: count }));
  btn.querySelector(".wave").style.setProperty("--level", state === "all" || everything ? 100 : share(choice.size, count));
}

// ---------- the bar ----------

// The bar that floats at the bottom while something is chosen: how many, what can be done with them, and a
// way out. `acts` is the markup of the buttons. What an action still has to know is asked in a panel that
// opens above it, and while one runs the water rises in it. It stands in the page right after the list, so
// Tab leads from one to the other.
export function chosenBar({ acts, label, signal, onEverything = () => {}, onOver }) {
  const bar = el(html`<section class="dock l-peri" aria-label="${label}" data-mine hidden>
    <div class="dock__ask" data-ask hidden></div>
    <div class="dock__row">
      <p class="dock__n" data-chosen></p>
      <button type="button" class="btn btn--lang btn--sm" data-everything hidden></button>
      <div class="dock__acts" data-acts>${acts}</div>
      <button type="button" class="btn btn--text btn--icon dock__over" data-over aria-label="${t("choose.none")}" data-tip="${t("choose.letGo")}">${icon("x")}</button>
    </div>
    <div class="dock__run" data-run hidden>
      ${wave(0)}
      <span class="spinner" aria-hidden="true"></span>
      <p class="dock__say" role="progressbar" aria-valuemin="0"><b data-say></b> <span class="num" data-of></span></p>
      <span class="chip" data-note hidden></span>
      <button type="button" class="btn btn--lang" data-stop>${t("do.stop")}</button>
    </div>
  </section>`);
  const $ = (sel) => bar.querySelector(sel);
  const ask = $("[data-ask]");
  // Messages and the end of the list keep clear of it. The document says that it is there: a style that looks for it
  // from the list up would be worked out anew for all strings with each one that is drawn.
  const root = document.documentElement;
  const show = (on) => {
    if (!on && !bar.hidden) partWith(bar, "sink");
    bar.hidden = !on;
    root.toggleAttribute("data-dock", on);
  };
  const height = new ResizeObserver(() => (bar.offsetHeight ? root.style.setProperty("--dock", `${bar.offsetHeight}px`) : root.style.removeProperty("--dock")));
  height.observe(bar);
  signal.addEventListener("abort", () => (height.disconnect(), root.style.removeProperty("--dock"), root.removeAttribute("data-dock")), { once: true });
  let running = null;
  let shown = 0;
  let says = "";

  const self = {
    el: bar,
    /** `total` is everything the filter finds, when that is more than what is shown; 0 when there is nothing to offer. */
    paint({ size, everything, total = 0 }) {
      if (!size && !running) free(bar);
      show(size > 0 || Boolean(running));
      const marks = { n: size, b: (words) => html`<b class="num" data-n>${words}</b>`, s: (words) => html`<span>${words}</span>` };
      const count = String(everything ? rich("choose.countAll", marks) : rich("choose.count", marks));
      if (count !== says) setHtml($("[data-chosen]"), (says = count));
      if (size !== shown && size && !bar.hidden) replay($("[data-n]"), "is-new");
      shown = size;
      const more = $("[data-everything]");
      more.hidden = !total || everything;
      if (total) {
        more.textContent = t("choose.all", { n: total });
        // the filter above the list has a button with the same words
        more.setAttribute("aria-label", t("choose.takeAll", { n: total }));
      }
      if (!size) self.close();
    },
    /** Opens what an action asks, a form, or closes it again without one. */
    open(form, btn) {
      self.close();
      ask.replaceChildren(form);
      ask.hidden = false;
      btn?.setAttribute("aria-expanded", "true");
    },
    close({ focus = false } = {}) {
      const btn = bar.querySelector('[data-acts] [aria-expanded="true"]');
      btn?.setAttribute("aria-expanded", "false");
      if (ask.hidden) return;
      ask.hidden = true;
      ask.replaceChildren();
      if (focus) (btn?.getClientRects().length ? btn : $("[data-acts] button:last-child")).focus({ preventScroll: true });
    },
    get asking() {
      return !ask.hidden;
    },
    /** What runs now, as the bar says it, or "". */
    get running() {
      return running?.say || "";
    },
    /**
     * Shows an action that takes a while. `job` gets { going, step, wait }: `going()` is false once it was
     * stopped, `step(done, note, of)` moves it along, with another total when that is known only now, and
     * `wait` hears of the pauses that the server asks for. With `keep` the panel that is open belongs to
     * something else, and stays with what was typed in it.
     */
    async run({ say, total, stop = true, back = false, keep = false }, job) {
      const [row, run, water] = [$(".dock__row"), $("[data-run]"), $("[data-run] .wave").style];
      const held = bar.contains(document.activeElement);
      const meter = $(".dock__say");
      running = { say, stopped: false };
      const mine = running;
      const step = (done, note = "", of = total) => {
        const n = Math.min(done, of);
        const level = share(n, of);
        // what is taken back sinks
        water.setProperty("--level", back ? 100 - level : level);
        $("[data-of]").textContent = of ? t("choose.of", { n, all: of }) : "";
        meter.setAttribute("aria-valuemax", String(of));
        meter.setAttribute("aria-valuenow", String(n));
        $("[data-note]").hidden = !note;
        $("[data-note]").textContent = note;
      };
      if (!keep) self.close();
      row.hidden = true;
      run.hidden = false;
      show(true);
      meter.setAttribute("aria-label", say);
      $("[data-say]").textContent = say;
      const end = $("[data-stop]");
      end.hidden = !stop;
      end.disabled = false;
      end.textContent = t("do.stop");
      step(0);
      if (held && stop) end.focus({ preventScroll: true });
      announce(say);
      try {
        return await job({ going: () => !mine.stopped && !signal.aborted, step, wait: (on) => run.classList.toggle("is-waiting", on) });
      } finally {
        running = null;
        free(run);
        run.hidden = true;
        row.hidden = false;
      }
    },
  };

  bar.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    if ("over" in btn.dataset) onOver();
    else if ("everything" in btn.dataset) {
      onEverything();
      // it has done what it can and is gone
      if (btn.hidden) $("[data-acts] button")?.focus({ preventScroll: true });
    }
    else if ("stop" in btn.dataset && running) {
      // the request that is on its way is still answered
      running.stopped = true;
      btn.disabled = true;
      btn.textContent = t("fill.stopping");
    }
  });
  bar.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || running) return;
    e.preventDefault();
    e.stopPropagation();
    if (self.asking) self.close({ focus: true });
    else onOver();
  });
  return self;
}

// Lets go of the keyboard before something hides. The browser does that too, but only with the next frame, and
// a page that is done sooner would not see that the keyboard needs a place.
function free(node) {
  if (node.contains(document.activeElement)) document.activeElement.blur();
}

// Plays a class's animation once more.
function replay(node, cls) {
  node.classList.remove(cls);
  void node.offsetWidth;
  node.classList.add(cls);
}
