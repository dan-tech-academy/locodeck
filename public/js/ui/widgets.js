// Small reusable widgets rendered as markup: copy buttons, code, empty and error states, chips,
// switches, tabs, and buttons that ask "Sure?". Global behaviour (copy, tooltips) is installed once
// through installGlobalUi().
import { html, raw, esc, nextId } from "./dom.js";
import { icon } from "./icons.js";
import { BILLING_HREF, isPlanLimit, planLimitTitle, planLimitActionLabel } from "../plans.js";

// ---------- busy buttons ----------

export function setBusy(btn, busy, label = "") {
  if (!btn) return;
  if (busy) {
    if (btn.dataset.busy === "1") return;
    btn.dataset.busy = "1";
    btn.dataset.idleHtml = btn.innerHTML;
    btn.style.minWidth = `${btn.offsetWidth}px`;
    btn.innerHTML = `<span class="spinner" aria-hidden="true"></span>${label ? `<span>${esc(label)}</span>` : ""}`;
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
  } else {
    if (btn.dataset.busy !== "1") return;
    btn.innerHTML = btn.dataset.idleHtml || "";
    delete btn.dataset.busy;
    delete btn.dataset.idleHtml;
    btn.style.minWidth = "";
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
  }
}

// ---------- "Sure?" ----------

// A destructive button asks once: the first press turns it into "Sure?", or into `ask` when the
// question can name what is lost, and the second one acts. In a click handler:
// `if (!sure(btn, "Delete ci")) return;`. Leaving the button, pressing anywhere else or Escape takes
// the question back. A double click or a key held down is no answer.
const ARM_MS = 350;
const asked = new WeakMap();

export function sure(btn, what = "", ask = "Sure?") {
  const before = asked.get(btn);
  if (before) {
    if (Date.now() - before.at < ARM_MS) return false;
    before.takeBack();
    return true;
  }
  const text = btn.querySelector("[data-word]") || btn.querySelector("span:not(.shape)");
  const word = text?.textContent;
  const label = btn.getAttribute("aria-label");
  const away = new AbortController();
  const takeBack = () => {
    away.abort();
    asked.delete(btn);
    btn.classList.remove("is-armed");
    if (text) text.textContent = word;
    if (label) btn.setAttribute("aria-label", label);
    else btn.removeAttribute("aria-label");
  };
  asked.set(btn, { at: Date.now(), takeBack });
  btn.classList.add("is-armed");
  if (text) text.textContent = ask;
  if (what || label) btn.setAttribute("aria-label", `${ask} ${what || label}`);
  announce("Press again to confirm");
  btn.addEventListener("blur", takeBack, { signal: away.signal });
  btn.addEventListener(
    "keydown",
    (e) => {
      if (e.repeat) e.preventDefault();
      if (e.key !== "Escape") return;
      e.stopPropagation();
      takeBack();
    },
    { signal: away.signal },
  );
  // Safari does not focus a button that is tapped, so blur alone would not hear of it
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!btn.contains(e.target)) takeBack();
    },
    { capture: true, signal: away.signal },
  );
  return false;
}

// ---------- copy ----------

export function copyButton(text, { label = "Copy", size = "", variant = "text", withLabel = false } = {}) {
  return html`<button type="button" class="btn btn--${variant}${size ? ` btn--${size}` : ""}${withLabel ? "" : " btn--icon"} copy-btn" data-copy="${text}" aria-label="${label}" ${withLabel ? "" : html`data-tip="${label}"`}>${icon("copy")}${withLabel ? html`<span>${label}</span>` : ""}</button>`;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    (document.querySelector("dialog[open]") || document.body).appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

let liveRegion = null;
export function announce(message) {
  if (!liveRegion || !liveRegion.isConnected) {
    liveRegion = document.createElement("div");
    liveRegion.className = "sr-only";
    liveRegion.setAttribute("aria-live", "polite");
    liveRegion.setAttribute("role", "status");
    document.body.appendChild(liveRegion);
  }
  liveRegion.textContent = "";
  setTimeout(() => {
    liveRegion.textContent = message;
  }, 30);
}

// ---------- code blocks ----------

const JSON_RE = /(&quot;(?:\\(?:&quot;|.)|(?!&quot;)[^\\])*&quot;)(\s*:)?|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g;

export function highlight(code, lang) {
  const s = esc(code);
  if (lang === "json") {
    return s.replace(JSON_RE, (m, str, colon, lit, num) => {
      if (str) return colon ? `<span class="tok-key">${str}</span>${colon}` : `<span class="tok-str">${str}</span>`;
      if (lit || num) return `<span class="tok-num">${m}</span>`;
      return m;
    });
  }
  if (lang === "shell" || lang === "powershell") {
    return s
      .split("\n")
      .map((line) => (/^\s*#/.test(line) ? `<span class="tok-com">${line}</span>` : line.replace(/(&#39;[^&]*?&#39;|&quot;[^&]*?&quot;)/g, '<span class="tok-str">$1</span>')))
      .join("\n");
  }
  if (lang === "html") {
    return s
      .replace(/(\s)(\/\/[^\n]*)/g, '$1<span class="tok-com">$2</span>')
      .replace(/(&quot;[^\n]*?&quot;)/g, '<span class="tok-str">$1</span>')
      .replace(/(&lt;\/?)([a-z]+)/g, '$1<span class="tok-key">$2</span>');
  }
  return s;
}

// Code with its copy button inside. A single line stands in a pill; `tall` keeps the lines of a
// longer one.
export function codeBlock(code, { lang = "shell", label = "Copy", tall = code.includes("\n") } = {}) {
  return html`<div class="cmd${tall ? " cmd--tall" : ""}"><pre class="codebox" tabindex="0"><code>${raw(highlight(code, lang))}</code></pre>${copyButton(code, { label })}</div>`;
}

// ---------- nothing here, not loaded, still loading ----------

// A whole page or a panel with nothing to show: one big shape, a few words, the way on.
export function emptyState({ icon: ic = "", shape = "cookie9", palette = "", title, text = "", actions = "", compact = false }) {
  return html`<div class="state${compact ? " state--small" : ""}${palette ? ` l-${palette}` : ""}">
    ${ic ? html`<span class="shape s-${shape}" aria-hidden="true">${icon(ic)}</span>` : ""}
    <p class="state__title${compact ? "" : " t-display"}">${title}</p>
    ${text ? html`<p class="state__text">${text}</p>` : ""}
    ${actions ? html`<div class="state__do">${actions}</div>` : ""}
  </div>`;
}

// A member of a project whose owner has fewer seats than people on the team is paused: the API
// answers 403 seat_suspended. Every project view lets its load error reach errorState(), so the
// paused state shows the server's explanation wherever the member opens the project.
export function isSeatSuspended(err) {
  return Boolean(err) && typeof err === "object" && err.code === "seat_suspended";
}

const retryButton = (loud) =>
  html`<button type="button" class="btn btn--lg${loud ? " btn--primary" : ""}" data-action="retry">${icon("refresh-cw")}<span>Try again</span></button>`;

export function errorState(err, { retry = true } = {}) {
  if (isSeatSuspended(err)) {
    return emptyState({
      icon: "lock",
      shape: "cookie12",
      palette: "off",
      title: "Access paused",
      text: err.message || "The project's owner has fewer seats than people on the team.",
      actions: html`<a class="btn btn--primary btn--lg" href="#/projects">Go to projects</a>${retry ? retryButton(false) : ""}`,
    });
  }
  const limited = isPlanLimit(err);
  return emptyState({
    icon: limited ? "credit-card" : "alert-triangle",
    shape: "sunny",
    palette: limited ? "amber" : "",
    title: limited ? planLimitTitle(err) : "Didn’t load",
    text: err?.message || "Unknown error",
    actions: html`${limited ? upgradeAction({ size: "lg", label: planLimitActionLabel(err) }) : ""}${retry ? retryButton(!limited) : ""}`,
  });
}

// ---------- plan limits ----------

// The way out of every plan_limit refusal: the Plan page, where the account upgrades, buys
// credits or adds seats. Every place that shows an API error offers it through errorState(),
// errorDetail(), the dialog error and toastError(), so no view has to know about plans.
export function upgradeAction({ size = "sm", label = "Upgrade" } = {}) {
  return html`<a class="btn btn--primary${size ? ` btn--${size}` : ""}" href="${BILLING_HREF}">${label}</a>`;
}

// What an error box or a short inline line says. A plan_limit error also gets the way to the plan
// page.
export function errorDetail(err, { inline = false, fallback = "Something went wrong. Try again." } = {}) {
  const message = typeof err === "string" ? err : err?.message || fallback;
  if (!isPlanLimit(err)) return html`${message}`;
  const label = planLimitActionLabel(err);
  if (inline) return html`${message} <a class="link" href="${BILLING_HREF}">${label}</a>`;
  return html`<span>${message}</span>${upgradeAction({ label })}`;
}

// The line that says what went wrong, right under what it is about: empty and hidden without `err`,
// until showErrorBox() fills it.
export function errorBox({ box = false, attrs = "", err = null } = {}) {
  return html`<div class="oops${box ? " oops--box" : ""}" role="alert" ${raw(attrs)} ${err ? "" : raw("hidden")}>${icon("alert-triangle")}<div class="oops__text">${err ? errorDetail(err) : ""}</div></div>`;
}

export function showErrorBox(box, err) {
  if (!box) return;
  if (!err) {
    box.hidden = true;
    return;
  }
  box.querySelector(".oops__text").innerHTML = String(errorDetail(err));
  box.hidden = false;
}

// A form's answer: what went wrong, with the input the API named marked and focused; no error
// clears both.
export function showFormError(form, box, err) {
  for (const f of form.querySelectorAll('[aria-invalid="true"]')) f.removeAttribute("aria-invalid");
  showErrorBox(box, err);
  const name = err?.details?.field;
  const field = name ? form.querySelector(`[name="${CSS.escape(name)}"]:not([type="hidden"])`) : null;
  if (!field) return;
  field.setAttribute("aria-invalid", "true");
  field.focus();
}

// What a form finds wrong before it asks the API, in the shape of the API's own validation errors.
export const fieldError = (field, message) => Object.assign(new Error(message), { details: { field } });

// Lines that swim while something loads.
export function bones(n = 3) {
  return html`<div class="bones" role="status" aria-label="Loading">${Array.from({ length: n }, () => raw("<i></i>"))}</div>`;
}

// ---------- shares and chips ----------

// How much of something is done, 0 to 100: full only when nothing is left, empty only when nothing
// is done, whatever the rounding says.
export function share(done, total) {
  if (!(total > 0) || !(done > 0)) return 0;
  if (done >= total) return 100;
  return Math.min(99, Math.max(1, Math.round((done / total) * 100)));
}

// The counts of one language, from GET /stats or GET /v1/projects/:slug.
export function coverageParts(stat) {
  const total = Number(stat?.total_keys) || 0;
  const translated = Math.min(Number(stat?.translated) || 0, total);
  const reviewed = Math.min(Number(stat?.reviewed) || 0, translated);
  const machine = Number(stat?.machine) || 0;
  return { total, translated, reviewed, machine, missing: total - translated, level: share(translated, total) };
}

export function chip(text, tone = "", { icon: ic = "" } = {}) {
  return html`<span class="chip${tone ? ` chip--${tone}` : ""}">${ic ? icon(ic) : ""}${text}</span>`;
}

// ---------- layout ----------

// The page's title and, at its end, what can be done here. `title` is text or markup.
export function pageBar({ title, before = "", actions = "" }) {
  return html`<header class="bar"><h1 class="t-display">${title}</h1>${before}<span class="grow"></span>${actions}</header>`;
}

export function switchButton({ checked = false, label, id = nextId("sw"), size = "", cls = "", attrs = "" }) {
  return html`<button type="button" role="switch" class="switch${size ? ` switch--${size}` : ""}${cls ? ` ${cls}` : ""}" id="${id}" aria-checked="${checked ? "true" : "false"}" aria-label="${label}" ${raw(attrs)}></button>`;
}

// In-page tabs, drawn as connected buttons: [role=tablist] > [role=tab][aria-controls], and panels
// that take panelAttrs(id).
export function tabsMarkup(items, active, { label = "Sections", idPrefix = nextId("tabs"), cls = "" } = {}) {
  return {
    list: html`<div class="group${cls ? ` ${cls}` : ""}" role="tablist" aria-label="${label}">${items.map(
      (t) =>
        html`<button type="button" role="tab" class="btn" id="${idPrefix}-${t.id}-tab" aria-controls="${idPrefix}-${t.id}" aria-selected="${t.id === active ? "true" : "false"}" tabindex="${t.id === active ? "0" : "-1"}" data-tab="${t.id}">${t.icon ? icon(t.icon) : ""}<span>${t.label}</span></button>`,
    )}</div>`,
    panelAttrs: (id) =>
      raw(`id="${idPrefix}-${id}" role="tabpanel" aria-labelledby="${idPrefix}-${id}-tab" tabindex="0"${id === active ? "" : " hidden"}`),
  };
}

export function wireTabs(root, { signal, onChange } = {}) {
  const select = (tab, focus) => {
    const list = tab.closest('[role="tablist"]');
    for (const t of list.querySelectorAll('[role="tab"]')) {
      const on = t === tab;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute("aria-controls"));
      if (panel) panel.hidden = !on;
    }
    if (focus) tab.focus();
    onChange?.(tab.dataset.tab);
  };
  root.addEventListener(
    "click",
    (e) => {
      const tab = e.target.closest?.('[role="tab"]');
      if (tab && root.contains(tab)) select(tab, false);
    },
    { signal },
  );
  root.addEventListener(
    "keydown",
    (e) => {
      const tab = e.target.closest?.('[role="tab"]');
      if (!tab || !root.contains(tab)) return;
      const tabs = [...tab.closest('[role="tablist"]').querySelectorAll('[role="tab"]')];
      const i = tabs.indexOf(tab);
      let next = null;
      if (e.key === "ArrowRight") next = tabs[(i + 1) % tabs.length];
      else if (e.key === "ArrowLeft") next = tabs[(i - 1 + tabs.length) % tabs.length];
      else if (e.key === "Home") next = tabs[0];
      else if (e.key === "End") next = tabs[tabs.length - 1];
      if (next) {
        e.preventDefault();
        select(next, true);
      }
    },
    { signal },
  );
}

// ---------- global behaviour: copy buttons and tooltips ----------

let tipEl = null;
let tipTimer = null;
let tipFor = null;

function showTip(target) {
  const text = target.getAttribute("data-tip");
  if (!text) return;
  if (!tipEl || !tipEl.isConnected) {
    tipEl = document.createElement("div");
    tipEl.className = "tip";
    tipEl.setAttribute("role", "tooltip");
  }
  const host = target.closest("dialog[open]") || document.body;
  if (tipEl.parentElement !== host) host.appendChild(tipEl);
  tipEl.textContent = text;
  tipFor = target;
  const r = target.getBoundingClientRect();
  const t = tipEl.getBoundingClientRect();
  let top = r.top - t.height - 6;
  if (top < 4) top = r.bottom + 6;
  let left = r.left + r.width / 2 - t.width / 2;
  left = Math.max(4, Math.min(left, window.innerWidth - t.width - 4));
  tipEl.style.top = `${Math.round(top)}px`;
  tipEl.style.left = `${Math.round(left)}px`;
  tipEl.classList.add("is-visible");
}

function hideTip() {
  clearTimeout(tipTimer);
  tipFor = null;
  tipEl?.classList.remove("is-visible");
}

export function installGlobalUi() {
  document.addEventListener("click", async (e) => {
    const b = e.target.closest?.("[data-copy]");
    if (!b) return;
    e.preventDefault();
    const ok = await copyText(b.getAttribute("data-copy") || "");
    const label = b.getAttribute("aria-label") || "Copy";
    const idle = b.innerHTML;
    if (ok) {
      b.dataset.copied = "true";
      b.setAttribute("data-tip", "Copied");
      b.querySelector(".icon")?.replaceWith(document.createRange().createContextualFragment(String(icon("check"))));
      announce("Copied to clipboard");
      if (tipFor === b) showTip(b);
    } else {
      announce("Copy failed. Select the text and copy it manually.");
    }
    setTimeout(() => {
      if (!b.isConnected) return;
      b.innerHTML = idle;
      delete b.dataset.copied;
      b.setAttribute("data-tip", label);
    }, 1600);
  });

  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const t = e.target.closest?.("[data-tip]");
    if (!t || t === tipFor) return;
    hideTip();
    tipTimer = setTimeout(() => showTip(t), 350);
  });
  document.addEventListener("pointerout", (e) => {
    const t = e.target.closest?.("[data-tip]");
    if (t && !t.contains(e.relatedTarget)) hideTip();
  });
  document.addEventListener("focusin", (e) => {
    const t = e.target.closest?.("[data-tip]");
    if (t && t.matches(":focus-visible")) {
      hideTip();
      tipTimer = setTimeout(() => showTip(t), 350);
    } else hideTip();
  });
  document.addEventListener("focusout", hideTip);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideTip();
  });
  window.addEventListener("scroll", hideTip, true);
}
