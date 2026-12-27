// A small surface that opens beside a button and holds more than a menu does: rows with buttons of their
// own, a field. On a phone it lies at the bottom, in reach of a thumb. Escape, a press outside and leaving
// the page close it.
import { el, html } from "../ui/dom.js";
import { closeMenu } from "../ui/menu.js";
import { leave } from "../ui/motion.js";

let open = null;

// `body` is markup, or an element. Answers with { el, signal, close }; the signal ends with the surface.
export function openSurface(trigger, { label, body, cls = "", signal, onClose = () => {} }) {
  closeMenu();
  open?.close({ restoreFocus: false });
  const box = el(html`<div class="menu surface${cls ? ` ${cls}` : ""}" role="dialog" aria-label="${label}" tabindex="-1"></div>`);
  if (body instanceof Element) box.append(body);
  else box.innerHTML = String(body);
  document.body.append(box);
  trigger.setAttribute("aria-expanded", "true");
  const away = new AbortController();
  const place = () => {
    const r = trigger.getBoundingClientRect();
    const [width, height] = [box.offsetWidth, box.offsetHeight];
    const above = r.bottom + 8 + height > innerHeight - 8 && r.top - 8 - height > 8;
    const left = Math.max(8, Math.min(r.left + r.width / 2 - width / 2, innerWidth - width - 8));
    box.style.top = `${Math.round(above ? r.top - 8 - height : Math.max(8, Math.min(r.bottom + 8, innerHeight - height - 8)))}px`;
    box.style.left = `${Math.round(left)}px`;
    box.style.transformOrigin = `${Math.round(r.left + r.width / 2 - left)}px ${above ? "100%" : "0"}`;
  };
  const self = {
    el: box,
    signal: away.signal,
    place,
    close({ restoreFocus = true } = {}) {
      if (away.signal.aborted) return;
      // a button that was pressed under it keeps the focus
      const inside = box.contains(document.activeElement) || document.activeElement === document.body;
      away.abort();
      leave(box, "shrink", { origin: box.style.transformOrigin, over: true });
      if (trigger.isConnected) {
        trigger.setAttribute("aria-expanded", "false");
        if (restoreFocus && inside) trigger.focus({ preventScroll: true });
      }
      if (open === self) open = null;
      onClose();
    },
  };
  open = self;
  place();
  const options = { signal: away.signal };
  box.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        self.close();
      } else if (e.key === "Tab") {
        // it stands at the end of the document, where Tab would lead out of the page
        const stops = [...box.querySelectorAll("a[href], button:not([disabled]), input:not([disabled])")].filter((x) => x.tabIndex >= 0 && x.getClientRects().length);
        const at = stops.indexOf(document.activeElement);
        const to = e.shiftKey ? (at <= 0 ? stops.at(-1) : null) : at === stops.length - 1 ? stops[0] : null;
        if (!to) return;
        e.preventDefault();
        to.focus();
      }
    },
    options,
  );
  document.addEventListener("pointerdown", (e) => !box.contains(e.target) && !trigger.contains(e.target) && self.close({ restoreFocus: false }), { capture: true, ...options });
  window.addEventListener("resize", place, options);
  window.addEventListener("scroll", (e) => !box.contains(e.target) && place(), { capture: true, passive: true, ...options });
  new ResizeObserver((_, watcher) => (away.signal.aborted ? watcher.disconnect() : place())).observe(box);
  if (signal?.aborted) self.close({ restoreFocus: false });
  signal?.addEventListener("abort", () => self.close({ restoreFocus: false }), { once: true, ...options });
  return self;
}
