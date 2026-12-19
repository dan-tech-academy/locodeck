// Dropdown menus and listbox selects. Menus render position: fixed inside the nearest
// open <dialog> (so they stay in the top layer and never get clipped) or the body.
import { html, el, esc, nextId } from "./dom.js";
import { icon } from "./icons.js";

let active = null;

export function closeMenu() {
  active?.close({ restoreFocus: false });
}

function itemMarkup(item, i, role) {
  if (item.type === "separator") return html`<div class="menu__sep" role="separator"></div>`;
  if (item.type === "label") return html`<div class="menu__label">${item.label}</div>`;
  if (item.type === "header") {
    return html`<div class="menu__header">${item.label ? html`<span>${item.label}</span>` : ""}${item.description ? html`<span class="menu__desc">${item.description}</span>` : ""}</div>`;
  }
  const isOption = role === "listbox";
  const itemRole = isOption ? "option" : item.type === "checkbox" ? "menuitemcheckbox" : "menuitem";
  const stateAttr = isOption
    ? html`aria-selected="${item.checked ? "true" : "false"}"`
    : item.type === "checkbox"
      ? html`aria-checked="${item.checked ? "true" : "false"}"`
      : "";
  const text = html`<span class="menu__text"><span class="${item.mono ? "mono" : ""}">${item.label}</span>${item.description ? html`<span class="menu__desc">${item.description}</span>` : ""}</span>`;
  const trail = isOption || item.type === "checkbox" ? html`<span class="menu__check">${icon("check")}</span>` : item.meta ? html`<span class="menu__meta">${item.meta}</span>` : "";
  const cls = `menu__item${item.danger ? " menu__item--danger" : ""}`;
  const disabled = item.disabled ? html`aria-disabled="true"` : "";
  if (item.href && !item.disabled) {
    return html`<a class="${cls}" role="${itemRole}" href="${item.href}" data-index="${i}" tabindex="-1" ${item.external ? html`target="_blank" rel="noopener"` : ""}>${item.icon ? icon(item.icon) : ""}${text}${trail}</a>`;
  }
  return html`<button type="button" class="${cls}" role="${itemRole}" data-index="${i}" tabindex="-1" ${stateAttr} ${disabled}>${item.icon ? icon(item.icon) : ""}${text}${trail}</button>`;
}

// focusOnClose: where focus returns when the menu closes; the trigger unless given (a grid cell
// passes itself so arrow keys keep working after the menu closes).
export function openMenu(trigger, { items, role = "menu", align = "start", minWidth = 0, search = false, searchPlaceholder = "Search", label = "", onClose = null, focusOnClose = null } = {}) {
  closeMenu();
  const id = nextId("menu");
  const host = trigger.closest("dialog[open]") || document.body;
  const menu = el(html`<div class="menu" id="${id}" role="${role}" ${label ? html`aria-label="${label}"` : ""} tabindex="-1">
    ${search ? html`<div class="menu__search"><input class="input" type="search" placeholder="${searchPlaceholder}" aria-label="${searchPlaceholder}" autocomplete="off" spellcheck="false" /></div>` : ""}
    <div class="menu__scroll">${items.map((it, i) => itemMarkup(it, i, role))}</div>
    <div class="menu__empty" hidden>No matches</div>
  </div>`);
  if (minWidth) menu.style.minWidth = `${Math.round(minWidth)}px`;
  host.appendChild(menu);
  trigger.setAttribute("aria-expanded", "true");
  trigger.setAttribute("aria-controls", id);

  const searchInput = menu.querySelector(".menu__search input");
  const emptyEl = menu.querySelector(".menu__empty");
  const focusable = () => [...menu.querySelectorAll(".menu__item:not([hidden])")];

  function position() {
    const r = trigger.getBoundingClientRect();
    const m = menu.getBoundingClientRect();
    const gap = 4;
    let top = r.bottom + gap;
    if (top + m.height > window.innerHeight - 8 && r.top - m.height - gap > 8) top = r.top - m.height - gap;
    top = Math.max(8, Math.min(top, window.innerHeight - m.height - 8));
    let left = align === "end" ? r.right - m.width : r.left;
    left = Math.max(8, Math.min(left, window.innerWidth - m.width - 8));
    menu.style.top = `${Math.round(top)}px`;
    menu.style.left = `${Math.round(left)}px`;
  }
  position();

  const ac = new AbortController();
  const state = {
    menu,
    trigger,
    close({ restoreFocus = true } = {}) {
      if (!menu.isConnected) return;
      ac.abort();
      menu.remove();
      trigger.setAttribute("aria-expanded", "false");
      trigger.removeAttribute("aria-controls");
      if (active === state) active = null;
      const back = focusOnClose?.isConnected ? focusOnClose : trigger;
      if (restoreFocus && back.isConnected) back.focus({ preventScroll: true });
      onClose?.();
    },
  };
  active = state;

  const activate = (btn) => {
    const item = items[Number(btn.dataset.index)];
    if (!item || item.disabled) return;
    if (item.type === "checkbox") {
      const next = !item.checked;
      const allowed = item.onSelect?.(next);
      if (allowed === false) return;
      item.checked = next;
      btn.setAttribute(role === "listbox" ? "aria-selected" : "aria-checked", next ? "true" : "false");
      return;
    }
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
        if (list[0]) activate(list[0]);
      } else if ((e.key === " " || e.key === "Enter") && e.target.classList?.contains("menu__item") && e.target.tagName !== "A") {
        e.preventDefault();
        activate(e.target);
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
    searchInput.addEventListener(
      "input",
      () => {
        const q = searchInput.value.trim().toLowerCase();
        let shown = 0;
        for (const b of menu.querySelectorAll(".menu__item")) {
          const item = items[Number(b.dataset.index)];
          const hay = `${item.label} ${item.description || ""} ${item.keywords || ""}`.toLowerCase();
          const hit = !q || hay.includes(q);
          b.hidden = !hit;
          if (hit) shown++;
        }
        emptyEl.hidden = shown > 0;
        emptyEl.textContent = `No matches for "${searchInput.value.trim()}"`;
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

  const first = searchInput || menu.querySelector('.menu__item[aria-selected="true"]') || focusable()[0] || menu;
  first.focus({ preventScroll: true });
  return state;
}

// A styled select: <button class="select"> + listbox. Returns a small controller.
export function selectMarkup({ id = nextId("sel"), name = "", label = "", placeholder = "Select", block = false, prefix = "" } = {}) {
  return html`<button type="button" class="select${block ? " select--block" : ""}" id="${id}" aria-haspopup="listbox" aria-expanded="false" ${label ? html`aria-label="${label}"` : ""} data-select="${name}">${prefix ? html`<span class="select__prefix">${prefix}</span>` : ""}<span class="select__value select__value--placeholder">${placeholder}</span>${icon("chevron-down")}</button>${name ? html`<input type="hidden" name="${name}" />` : ""}`;
}

export function mountSelect(button, { options, value = null, onChange = null, search = null, placeholder = "Select", label = "" }) {
  let current = value;
  let opts = options;
  const valueEl = button.querySelector(".select__value");
  const hidden = button.nextElementSibling?.matches('input[type="hidden"]') ? button.nextElementSibling : null;
  const render = () => {
    const opt = opts.find((o) => o.value === current);
    valueEl.textContent = opt ? opt.selectedLabel || opt.label : placeholder;
    valueEl.classList.toggle("select__value--placeholder", !opt);
    if (hidden) hidden.value = current ?? "";
  };
  const open = () => {
    if (button.disabled) return;
    openMenu(button, {
      role: "listbox",
      label: label || button.getAttribute("aria-label") || "",
      minWidth: button.offsetWidth,
      search: search ?? opts.length > 8,
      items: opts.map((o) => ({
        label: o.label,
        description: o.description,
        mono: o.mono,
        keywords: o.keywords,
        checked: o.value === current,
        onSelect: () => {
          const changed = current !== o.value;
          current = o.value;
          render();
          if (changed) onChange?.(current);
        },
      })),
    });
  };
  button.addEventListener("click", open);
  button.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      open();
    }
  });
  render();
  return {
    get value() {
      return current;
    },
    set value(v) {
      current = v;
      render();
    },
    setOptions(next, v = current) {
      opts = next;
      current = v;
      render();
    },
  };
}

export function escapeLabel(s) {
  return esc(s);
}
