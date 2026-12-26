// Dropdown menus. They render position: fixed inside the nearest
// open <dialog> (so they stay in the top layer and never get clipped) or the body.
import { t } from "../i18n.js";
import { html, el, fold, nextId } from "./dom.js";
import { icon } from "./icons.js";
import { leave } from "./motion.js";
import { sure } from "./widgets.js";

let active = null;

/** Closes the menu that is open, unless `except` holds what opened it. */
export function closeMenu({ except = null } = {}) {
  if (!except?.contains(active?.trigger ?? null)) active?.close({ restoreFocus: false });
}

// An item is { label, description, icon or lead (markup), meta, href, external, onSelect, current },
// with `danger` for a destructive one, which asks "Sure?" before it runs unless it opens a dialog of
// its own (`danger: "asks"`). `ask` is a question of its own, on any item that should not run at the
// first press. Other types: separator, header, checkbox.
function itemMarkup(item, i) {
  if (item.type === "separator") return html`<div class="menu__sep" role="separator"></div>`;
  if (item.type === "header") {
    return html`<div class="menu__header">${item.label ? html`<span>${item.label}</span>` : ""}${item.description ? html`<span class="menu__desc">${item.description}</span>` : ""}</div>`;
  }
  const checkbox = item.type === "checkbox";
  const role = checkbox ? "menuitemcheckbox" : "menuitem";
  const state = checkbox ? html`aria-checked="${item.checked ? "true" : "false"}"` : item.current ? html`aria-current="true"` : "";
  const lead = item.lead || (item.icon ? icon(item.icon) : "");
  const text = html`<span class="menu__text"><span data-word>${item.label}</span>${item.description ? html`<span class="menu__desc">${item.description}</span>` : ""}</span>`;
  const trail = checkbox ? html`<span class="menu__check">${icon("check")}</span>` : item.meta ? html`<span class="menu__meta">${item.meta}</span>` : "";
  const cls = `menu__item${item.danger ? " menu__item--danger" : ""}`;
  if (item.href) {
    return html`<a class="${cls}" role="${role}" href="${item.href}" data-index="${i}" tabindex="-1" ${state} ${item.external ? html`target="_blank" rel="noopener"` : ""}>${lead}${text}${trail}</a>`;
  }
  return html`<button type="button" class="${cls}" role="${role}" data-index="${i}" tabindex="-1" ${state}>${lead}${text}${trail}</button>`;
}

// `other` makes one more item out of what was typed in the search, or null: other(text) returns
// { label, description, lead, onSelect }.
export function openMenu(trigger, { items, align = "start", search = false, searchPlaceholder = t("menu.search"), label = "", onClose = null, other = null } = {}) {
  closeMenu();
  const id = nextId("menu");
  const host = trigger.closest("dialog[open]") || document.body;
  const menu = el(html`<div class="menu" id="${id}" role="menu" ${label ? html`aria-label="${label}"` : ""} tabindex="-1">
    ${search ? html`<div class="menu__search"><input type="search" placeholder="${searchPlaceholder}" aria-label="${searchPlaceholder}" autocomplete="off" spellcheck="false" /></div>` : ""}
    <div class="menu__scroll">${items.map((it, i) => itemMarkup(it, i))}</div>
    <div class="menu__empty" role="status" hidden>${t("menu.none")}</div>
  </div>`);
  host.appendChild(menu);
  trigger.setAttribute("aria-expanded", "true");
  trigger.setAttribute("aria-controls", id);

  const searchInput = menu.querySelector(".menu__search input");
  const emptyEl = menu.querySelector(".menu__empty");
  const focusable = () => [...menu.querySelectorAll(".menu__item:not([hidden])")];

  function position() {
    const r = trigger.getBoundingClientRect();
    // offset sizes: the entrance scales the menu, and the rectangle with it
    const m = { width: menu.offsetWidth, height: menu.offsetHeight };
    const gap = 8;
    const above = r.bottom + gap + m.height > window.innerHeight - 8 && r.top - m.height - gap > 8;
    let top = above ? r.top - m.height - gap : r.bottom + gap;
    top = Math.max(8, Math.min(top, window.innerHeight - m.height - 8));
    let left = align === "end" ? r.right - m.width : r.left;
    left = Math.max(8, Math.min(left, window.innerWidth - m.width - 8));
    menu.style.top = `${Math.round(top)}px`;
    menu.style.left = `${Math.round(left)}px`;
    // it grows out of what opened it
    menu.style.transformOrigin = `${Math.round(r.left + r.width / 2 - left)}px ${above ? "100%" : "0"}`;
  }
  position();

  const ac = new AbortController();
  const state = {
    menu,
    trigger,
    close({ restoreFocus = true } = {}) {
      if (!menu.isConnected) return;
      ac.abort();
      leave(menu, "shrink", { origin: menu.style.transformOrigin, over: true });
      trigger.setAttribute("aria-expanded", "false");
      trigger.removeAttribute("aria-controls");
      if (active === state) active = null;
      if (restoreFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
      onClose?.();
    },
  };
  active = state;

  const activate = (btn) => {
    const item = items[Number(btn.dataset.index)];
    if (!item) return;
    if (item.type === "checkbox") {
      const next = !item.checked;
      const allowed = item.onSelect?.(next);
      if (allowed === false) return;
      item.checked = next;
      btn.setAttribute("aria-checked", next ? "true" : "false");
      return;
    }
    if ((item.ask || item.danger === true) && !sure(btn, "", item.ask || undefined)) return;
    state.close();
    item.onSelect?.();
  };

  menu.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest(".menu__item");
      if (!btn) return;
      if (btn.tagName === "A") {
        state.close({ restoreFocus: false });
        return;
      }
      e.preventDefault();
      activate(btn);
    },
    { signal: ac.signal },
  );

  let typed = "";
  let typedTimer;
  menu.addEventListener(
    "keydown",
    (e) => {
      const list = focusable();
      const idx = list.indexOf(document.activeElement);
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        state.close();
      } else if (e.key === "Tab") {
        state.close({ restoreFocus: false });
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        list[(idx + 1) % list.length]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (idx <= 0 && searchInput) searchInput.focus();
        else list[(idx - 1 + list.length) % list.length]?.focus();
      } else if (e.key === "Home" && e.target !== searchInput) {
        e.preventDefault();
        list[0]?.focus();
      } else if (e.key === "End" && e.target !== searchInput) {
        e.preventDefault();
        list[list.length - 1]?.focus();
      } else if (e.key === "Enter" && e.target === searchInput) {
        e.preventDefault();
        if (!list[0] || e.repeat) return;
        if (list[0].tagName === "A") list[0].click();
        else activate(list[0]);
      } else if ((e.key === " " || e.key === "Enter") && e.target.classList?.contains("menu__item")) {
        const isLink = e.target.tagName === "A";
        // a key held down is one press, and a link is the browser's to open
        if (e.repeat || !isLink) e.preventDefault();
        if (!e.repeat && !isLink) activate(e.target);
      } else if (e.key.length === 1 && e.target !== searchInput && /\S/.test(e.key)) {
        clearTimeout(typedTimer);
        typed += e.key.toLowerCase();
        typedTimer = setTimeout(() => {
          typed = "";
        }, 600);
        const hit = list.find((b) => b.textContent.trim().toLowerCase().startsWith(typed));
        hit?.focus();
      }
    },
    { signal: ac.signal },
  );

  if (searchInput) {
    const known = items.length;
    searchInput.addEventListener(
      "input",
      () => {
        const text = searchInput.value.trim();
        const q = fold(text);
        let shown = 0;
        items.length = known;
        menu.querySelector(`[data-index="${known}"]`)?.remove();
        const made = q && other ? other(text) : null;
        if (made) {
          items.push(made);
          menu.querySelector(".menu__scroll").appendChild(el(itemMarkup(made, known)));
        }
        for (const b of menu.querySelectorAll(".menu__item")) {
          const item = items[Number(b.dataset.index)];
          const hay = fold(`${item.label} ${item.description || ""} ${item.keywords || ""}`);
          const hit = !q || item === made || hay.includes(q);
          b.hidden = !hit;
          if (hit) shown++;
        }
        emptyEl.hidden = shown > 0;
      },
      { signal: ac.signal },
    );
  }

  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!menu.contains(e.target) && !trigger.contains(e.target)) state.close({ restoreFocus: false });
    },
    { capture: true, signal: ac.signal },
  );
  // Follow the trigger when the page or one of its scroll areas moves (a keyboard move in the
  // grid can still be scrolling when the menu opens); close only once the trigger is out of view.
  const follow = (e) => {
    if (e.type === "scroll" && menu.contains(e.target)) return;
    const r = trigger.getBoundingClientRect();
    const box = e.target instanceof Element ? e.target.getBoundingClientRect() : { top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth };
    const inView = trigger.isConnected && r.bottom > box.top && r.top < box.bottom && r.right > box.left && r.left < box.right;
    if (inView) position();
    else state.close({ restoreFocus: menu.contains(document.activeElement) });
  };
  window.addEventListener("resize", follow, { signal: ac.signal });
  window.addEventListener("scroll", follow, { capture: true, passive: true, signal: ac.signal });

  const first = searchInput || menu.querySelector('.menu__item[aria-current]') || focusable()[0] || menu;
  // what is chosen now shows, also in a list that is longer than the menu
  const list = menu.querySelector(".menu__scroll");
  if (first.matches("[aria-current]")) list.scrollTop = first.offsetTop - list.offsetTop - (list.clientHeight - first.offsetHeight) / 2;
  first.focus({ preventScroll: true });
  return state;
}
