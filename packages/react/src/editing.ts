// Editing on the page: finds the text that somebody points at, and opens it in a window of locodeck. The
// page tells the window which string was pressed and nothing else, and takes nothing from it but new
// texts of these strings. EDITING.md has both sides.
import { createFinder, namespacesIn, rewrite } from "./find.ts";
import type { Match } from "./find.ts";
import { createMarks } from "./marks.ts";
import type { Store } from "./store.ts";

// Where a text stands: between the tags, or in one of these attributes
const ATTRIBUTES = ["placeholder", "alt", "aria-label", "title", "aria-description", "aria-valuetext", "label"];
const PRESSABLE = "a,button,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option]";
const UNSHOWN = /^(script|style|noscript|template|locodeck-marks)$/i;
const PRESSES = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick", "contextmenu"] as const;
const NEXT = ["ArrowRight", "ArrowDown"];
const BACK = ["ArrowLeft", "ArrowUp"];

// A <Locodeck> on the page, with the locodeck that changes its texts
type Source = { store: Store; at: URL; signal: AbortSignal; finder: ReturnType<typeof createFinder>; awake?: Promise<void> };
type Name = { namespace: string; key: string };
type Place = { source: Source; element: Element; node?: Text; where: string; text: string; matches: Match[] };

export type Editing = { choose(event: Event): void };

const sameString = (a: Name, b: Name) => a.namespace === b.namespace && a.key === b.key;
const idOf = ({ namespace, key }: Name) => JSON.stringify([namespace, key]);

// All of them share the marks, the keys and the window, so that a text has one mark and one Escape ends it.
const sources = new Set<Source>();
let page: ReturnType<typeof editPage> | undefined;

export function edit(store: Store, at: string, signal: AbortSignal): Editing {
  const source: Source = { store, at: new URL(at), signal, finder: createFinder() };
  sources.add(source);
  const { choose, left, end } = (page ??= editPage());
  signal.addEventListener("abort", () => {
    sources.delete(source);
    if (sources.size) return left(source);
    page = undefined;
    end();
  });
  return { choose };
}

function editPage() {
  const ended = new AbortController();
  const { signal } = ended;
  const marks = createMarks();

  // ---------- what is where ----------

  // The first use renders the page once more, to hear from each part which strings it shows, and gets the
  // strings of the whole project, since a server may have rendered some that no part here knows of.
  const wake = () => Promise.all([...sources].map((source) => (source.awake ??= read(source))));
  async function read({ store, finder, signal }: Source) {
    const learn = () => {
      finder.know(store.known());
      draw();
    };
    store.watch(finder.seen);
    learn();
    signal.addEventListener("abort", store.subscribe(learn));
    const index = await fetch(`${store.from!.replace(/\/+$/, "")}/index.json`, { cache: "no-cache", credentials: "omit", signal: AbortSignal.timeout(3000) })
      .then((answer) => (answer.ok ? answer.json() : null))
      .catch(() => null);
    await store.more(namespacesIn(index));
    learn();
  }

  // The strings behind a text, from the <Locodeck> that is known to show it, or else from the first with
  // the same words
  function find(text: string | null): { source: Source; text: string; matches: Match[] }[] {
    const all = text ? [...sources].map((source) => ({ source, text, matches: source.finder.find(text) })) : [];
    const one = all.find(({ matches }) => matches[0]?.seen) ?? all.find(({ matches }) => matches.length);
    return one ? [one] : [];
  }

  function attributePlaces(element: Element): Place[] {
    const texts: [where: string, text: string | null][] = ATTRIBUTES.map((name) => [name, element.getAttribute(name)]);
    if (element instanceof HTMLInputElement && /^(button|submit|reset)$/.test(element.type)) texts.unshift(["value", element.value]);
    if (element instanceof HTMLSelectElement) texts.unshift(...[...element.selectedOptions, ...element.options].map((option): [string, string] => ["text", option.text]));
    return texts.flatMap(([where, text]) => find(text).map((found) => ({ element, where, ...found })));
  }

  function textPlace(node: Text): Place[] {
    const element = node.parentElement!;
    // what stands in a field belongs to whoever types there
    return element.localName === "textarea" ? [] : find(node.data).map((found) => ({ element, node, where: "text", ...found }));
  }

  function placesIn(root: Element): Place[] {
    const out: Place[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
      node instanceof Element && UNSHOWN.test(node.localName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    );
    for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
      out.push(...(node instanceof Element ? attributePlaces(node) : textPlace(node as Text)));
    }
    return out;
  }

  function boxesOf({ element, node }: Place): DOMRect[] {
    if (!node) return [element.getBoundingClientRect()];
    const range = document.createRange();
    range.selectNodeContents(node);
    return [...range.getClientRects()];
  }

  const showing = (place: Place) =>
    (place.element.checkVisibility?.({ visibilityProperty: true }) ?? true) && boxesOf(place).some(({ width, height }) => width > 1 && height > 1);

  function elementAt(x: number, y: number): Element | null {
    let element = document.elementFromPoint(x, y);
    while (element?.shadowRoot) {
      const inner = element.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === element) break;
      element = inner;
    }
    return element;
  }

  // The text at a point: the one under it, or else the one that belongs to what is there, such as the
  // words of a button beside them, or the label of an icon.
  function placeAt(x: number, y: number): Place | undefined {
    const away = (place: Place) =>
      Math.min(...boxesOf(place).map(({ left, right, top, bottom }) => Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom))));
    const nearest = (places: Place[]) => places.sort((a, b) => away(a) - away(b)).at(0);
    let element = elementAt(x, y);
    // its own words are no text of the page
    if (element?.getRootNode() === marks.layer.getRootNode()) return undefined;
    const under = element && nearest([...element.childNodes].flatMap((node) => (node instanceof Text ? textPlace(node) : [])));
    if (under && away(under) < 6) return under;
    for (; element; element = element.parentElement ?? ((element.getRootNode() as ShadowRoot).host || null)) {
      const words = element.matches(PRESSABLE) && nearest(placesIn(element).filter(({ node }) => node));
      const place = words || attributePlaces(element).at(0);
      if (place) return place;
    }
    return undefined;
  }

  // Every string that a press there can mean: those of its text, then those of what else it says.
  function stringsOf({ source, element, where, matches }: Place) {
    const others = attributePlaces(element).filter((place) => place.source === source);
    const all = [{ where, matches }, ...others].flatMap((place) => place.matches.map((match) => ({ ...match, where: place.where })));
    return all.filter((one, i) => all.findIndex((other) => sameString(one, other)) === i);
  }

  // ---------- the window ----------

  let opened: Window | null = null;
  // the last press, for a window that is ready only later, and where it was
  let request: object | undefined;
  let asking: Source | undefined;
  let unanswered: ReturnType<typeof setTimeout> | undefined;
  const pressed = new Map<string, Place>();

  const tell = () => opened?.postMessage(request, asking!.at.origin);

  function openWindow() {
    clearTimeout(unanswered);
    const { store, at } = asking!;
    const left = Math.max(0, screenX + outerWidth - 520);
    // It has no name, since a frame in the page could take a window with one to an address of its own.
    opened = window.open(`${at.href.replace(/\/+$/, "")}/edit`, "_blank", `popup,width=480,height=680,left=${left},top=${screenY + 80}`);
    if (!opened) return note("Allow windows for this site");
    unanswered = setTimeout(() => {
      if (!opened?.closed) return;
      store.report("No answer from the editing window. A site that sends Cross-Origin-Opener-Policy needs same-origin-allow-popups for editing.");
    }, 4000);
  }

  function press(place: Place) {
    const { source } = place;
    const { store, at } = source;
    // the answers name a string and no project, so those of another one do not count any more
    if (asking && asking.store.from !== store.from) pressed.clear();
    const elsewhere = asking && asking.at.origin !== at.origin;
    asking = source;
    const strings = stringsOf(place);
    for (const one of strings) pressed.set(idOf(one), place);
    const { language, languages } = store.now();
    request = {
      locodeck: "edit",
      version: 1,
      project: new URL(store.from!, location.href).href,
      language,
      languages,
      strings: strings.map(({ namespace, key, language, where, seen }) => ({ namespace, key, language, where, seen })),
    };
    if (!opened || opened.closed || elsewhere) return openWindow();
    opened.focus();
    tell();
    // it may show another page by now, where nobody answers
    clearTimeout(unanswered);
    unanswered = setTimeout(openWindow, 700);
  }

  // Only the window that was opened here is listened to, and only while it shows a page of locodeck.
  addEventListener(
    "message",
    ({ source, origin: from, data }) => {
      if (!opened || source !== opened || from !== asking!.at.origin || !data || typeof data !== "object") return;
      clearTimeout(unanswered);
      if (data.locodeck === "ready") tell();
      if (data.locodeck === "changed") void change(data);
    },
    { signal },
  );

  async function change({ namespace, key, language, text }: Record<string, unknown>) {
    if (typeof namespace !== "string" || typeof key !== "string" || typeof language !== "string" || typeof text !== "string") return;
    const string = { namespace, key };
    const place = pressed.get(idOf(string));
    if (!place || !place.source.store.now().languages.includes(language)) return;
    const { from } = place.source.store;
    const before = placesIn(document.documentElement).filter(({ source }) => source.store.from === from);
    for (const { store } of sources) if (store.from === from) store.edit(namespace, language, key, text);
    // React shows the new text wherever it rendered the old one, but not in what a server rendered.
    await new Promise((done) => setTimeout(done, 50));
    for (const { source, element, node, where, text: old, matches } of before) {
      const now = source.store.now().find(namespace, key);
      const match = matches.find((one) => sameString(one, string));
      const alone = matches.length === 1 || ((node ?? element) === (place.node ?? place.element) && !matches.some(({ seen }) => seen));
      if (!now || !match || !alone || (node ? node.data : element.getAttribute(where)) !== old) continue;
      const words = rewrite(now.text, match, now.language)?.trim();
      if (words === undefined) continue;
      const next = /^\s*/.exec(old)![0] + words + /\s*$/.exec(old)![0];
      if (node) node.data = next;
      else element.setAttribute(where, next);
    }
  }

  // ---------- pointing, touching and keys ----------

  let choosing: "touch" | "keys" | null = null;
  let pointer: { x: number; y: number } | null = null;
  let current: Place | undefined;
  let focused: Element | null = null;
  let noted: ReturnType<typeof setTimeout> | undefined;

  function labelOf(place: Place): string {
    const [first, ...more] = stringsOf(place);
    return more.length ? `${first.key}  +${more.length}` : first.key;
  }

  // Of what lies under something else, nothing is marked.
  const inFront = (place: Place) =>
    boxesOf(place).some(({ left, top, width, height }) => {
      const front = width > 1 && elementAt(left + width / 2, top + height / 2);
      return front && (front.contains(place.element) || place.element.contains(front));
    });

  let drawing = 0;
  function draw() {
    cancelAnimationFrame(drawing);
    drawing = requestAnimationFrame(() => {
      if (signal.aborted) return;
      if (choosing === "touch") return marks.draw(placesIn(document.body).filter(inFront).map((place) => ({ boxes: boxesOf(place) })));
      if (!choosing) current = pointer ? placeAt(pointer.x, pointer.y) : undefined;
      if (!choosing && !pointer && !noted) return marks.clear();
      marks.draw(current ? [{ boxes: boxesOf(current), label: labelOf(current) }] : []);
    });
  }

  function guide() {
    if (choosing === "touch") marks.show("Tap a text", leave);
    else marks.show("Arrows choose, Enter edits, Esc ends");
  }

  function note(text: string) {
    clearTimeout(noted);
    marks.show(text);
    marks.say(text);
    noted = setTimeout(() => {
      noted = undefined;
      if (choosing) guide();
      else draw();
    }, 4000);
  }

  function leave() {
    choosing = null;
    current = undefined;
    pointer = null;
    marks.clear();
    if (focused instanceof HTMLElement || focused instanceof SVGElement) focused.focus({ preventScroll: true });
    focused = null;
  }

  function step(by: number) {
    const places = placesIn(document.body).filter(showing);
    if (!places.length) return note("No text of the project here");
    let index = places.findIndex(({ element, node, where }) => element === current?.element && node === current.node && where === current.where);
    if (index < 0) {
      // where the keyboard is, or else the first text on the screen
      const start = focused && focused !== document.body ? focused : null;
      const after = Node.DOCUMENT_POSITION_FOLLOWING;
      index = places.findIndex(({ element }) =>
        start ? start.contains(element) || start.compareDocumentPosition(element) & after : element.getBoundingClientRect().bottom > 0,
      );
      by = 0;
    }
    current = places[(Math.max(index, 0) + by + places.length) % places.length];
    const [{ top, bottom }] = boxesOf(current);
    if (top < 0 || bottom > innerHeight) current.element.scrollIntoView({ block: "center", behavior: "instant" });
    marks.say(`${current.text}, ${labelOf(current)}`);
    draw();
  }

  // Each <Locodeck> hears of the same keys and fingers.
  let heard: Event | undefined;
  async function choose(event: Event) {
    if (event === heard) return void wake();
    heard = event;
    if (choosing) return leave();
    const touch = event.type === "touchstart";
    choosing = touch ? "touch" : "keys";
    focused = document.activeElement;
    guide();
    if (!touch) {
      // a screen reader leaves the arrows to the page here
      marks.layer.setAttribute("role", "application");
      marks.layer.setAttribute("aria-label", "Choose a text to edit");
      marks.layer.focus({ preventScroll: true });
    }
    await wake();
    if (choosing === "keys") step(0);
    else draw();
  }

  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  // One press, from its first event to its last, so that the page sees nothing of it
  let held: { place?: Place; x: number; y: number } | null = null;
  for (const name of PRESSES) {
    addEventListener(
      name,
      (event) => {
        if (!event.isTrusted || event.composedPath().includes(marks.host)) return;
        const { clientX: x, clientY: y } = event;
        if (name === "pointerdown") {
          const place = event.button === 0 && (choosing || (event.altKey && !event.ctrlKey)) ? placeAt(x, y) : undefined;
          held = place || choosing ? { place, x, y } : null;
        }
        if (!held) return;
        swallow(event);
        if (name !== "pointerup" || !held.place) return;
        if (Math.hypot(held.x - x, held.y - y) < 12) press(held.place);
        held = { x, y };
      },
      { signal, capture: true },
    );
  }
  addEventListener("pointercancel", () => (held = null), { signal });

  addEventListener(
    "pointermove",
    ({ altKey, ctrlKey, clientX: x, clientY: y }) => {
      if (choosing) return;
      const was = pointer;
      pointer = altKey && !ctrlKey ? { x, y } : null;
      if (pointer) void wake();
      if (pointer || was) draw();
    },
    { signal, passive: true },
  );
  const rest = () => {
    if (choosing || !pointer) return;
    pointer = null;
    draw();
  };
  addEventListener("keyup", ({ key }) => key === "Alt" && rest(), { signal });
  addEventListener("blur", rest, { signal });
  for (const name of ["scroll", "resize"]) addEventListener(name, () => (choosing || pointer) && draw(), { signal, capture: true, passive: true });

  addEventListener(
    "keydown",
    (event) => {
      const { key, shiftKey } = event;
      const back = BACK.includes(key) || (key === "Tab" && shiftKey);
      if (choosing && key === "Escape") leave();
      else if (choosing !== "keys") return;
      else if (back || key === "Tab" || NEXT.includes(key)) step(back ? -1 : 1);
      else if ((key === "Enter" || key === " ") && current) press(current);
      else return;
      swallow(event);
    },
    { signal, capture: true },
  );

  signal.addEventListener("abort", () => {
    clearTimeout(unanswered);
    clearTimeout(noted);
    if (choosing) leave();
    else marks.clear();
  });

  return {
    choose: (event: Event) => void choose(event),
    // when one <Locodeck> of several is gone
    left(source: Source) {
      if (current?.source === source) current = undefined;
      draw();
    },
    end: () => ended.abort(),
  };
}
