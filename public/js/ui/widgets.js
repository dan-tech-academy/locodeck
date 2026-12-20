// Small reusable widgets rendered as markup: copy buttons, code blocks, empty states,
// coverage bars, page headers, switches, tabs. Global behaviour (copy, tooltips) is
// installed once through installGlobalUi().
import { html, raw, esc, nextId, fmtPercent } from "./dom.js";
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
    btn.innerHTML = `<span class="spinner spinner--sm" aria-hidden="true"></span>${label ? `<span>${esc(label)}</span>` : ""}`;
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

// ---------- copy ----------

export function copyButton(text, { label = "Copy", size = "sm", variant = "ghost", withLabel = false } = {}) {
  return html`<button type="button" class="btn btn--${variant} btn--${size}${withLabel ? "" : " btn--icon"} copy-btn" data-copy="${text}" aria-label="${label}" data-tip="${label}">${icon("copy")}${withLabel ? html`<span>${label}</span>` : ""}</button>`;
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
      .replace(/(\/\/[^\n]*)/g, '<span class="tok-com">$1</span>')
      .replace(/(&quot;[^\n]*?&quot;)/g, '<span class="tok-str">$1</span>')
      .replace(/(&lt;\/?)([a-z]+)/g, '$1<span class="tok-key">$2</span>');
  }
  return s;
}

export function codeBlock(code, { lang = "shell", label = "", copy = true } = {}) {
  const body = raw(highlight(code, lang));
  if (label) {
    return html`<div class="code"><div class="code__head"><span class="code__label">${label}</span>${copy ? copyButton(code, { size: "xs", label: `Copy ${label}` }) : ""}</div><pre tabindex="0"><code>${body}</code></pre></div>`;
  }
  return html`<div class="code code--bare"><pre tabindex="0"><code>${body}</code></pre>${copy ? copyButton(code) : ""}</div>`;
}

export function inlineCopy(text, { label = "Copy" } = {}) {
  return html`<div class="code code--inline-copy"><code>${text}</code>${copyButton(text, { label })}</div>`;
}

// ---------- empty states, skeletons ----------

export function emptyState({ icon: ic = "", title, text = "", actions = "", compact = false }) {
  return html`<div class="empty${compact ? " empty--compact" : ""}">
    ${ic ? icon(ic) : ""}
    <p class="empty__title">${title}</p>
    ${text ? html`<p class="empty__text">${text}</p>` : ""}
    ${actions ? html`<div class="empty__actions">${actions}</div>` : ""}
  </div>`;
}

// A member of a project whose owner has fewer seats than people on the team is paused: the API
// answers 403 seat_suspended. Every project view lets its load error reach errorState(), so the
// paused state shows the server's explanation wherever the member opens the project.
export function isSeatSuspended(err) {
  return Boolean(err) && typeof err === "object" && err.code === "seat_suspended";
}

export function errorState(err, { retry = true } = {}) {
  if (isSeatSuspended(err)) {
    return emptyState({
      icon: "pause-circle",
      title: "Access paused",
      text: err.message || "The project's owner has fewer seats than people on the team.",
      actions: html`<a class="btn btn--primary" href="#/projects">Go to projects</a>${retry ? html`<button type="button" class="btn" data-action="retry">${icon("refresh-cw")}<span>Try again</span></button>` : ""}`,
    });
  }
  const limited = isPlanLimit(err);
  return emptyState({
    icon: "alert-triangle",
    title: limited ? planLimitTitle(err) : "This page could not load",
    text: err?.message || "Unknown error",
    actions: html`${limited ? upgradeAction({ size: "", label: planLimitActionLabel(err) }) : ""}${retry ? html`<button type="button" class="btn" data-action="retry">${icon("refresh-cw")}<span>Try again</span></button>` : ""}`,
  });
}

// ---------- plan limits ----------

// The way out of every plan_limit refusal: the billing page, where the account upgrades, buys
// credits or adds seats. Every place that shows an API error offers it through errorState(),
// errorDetail(), the dialog error and toastError(), so no view has to know about plans.
export function upgradeAction({ size = "sm", label = "Upgrade" } = {}) {
  return html`<a class="btn btn--primary${size ? ` btn--${size}` : ""}" href="${BILLING_HREF}">${label}</a>`;
}

// Markup for an error shown in place: a callout body (the default) or a short inline line such as
// a field error. A plan_limit error also gets its title (callouts) and the way to the billing page.
export function errorDetail(err, { inline = false, fallback = "Something went wrong. Try again." } = {}) {
  const message = typeof err === "string" ? err : err?.message || fallback;
  if (!isPlanLimit(err)) return html`${message}`;
  const label = planLimitActionLabel(err);
  if (inline) return html`${message} <a href="${BILLING_HREF}">${label}</a>`;
  return html`<span class="callout__title">${planLimitTitle(err)}</span><span>${message}</span><span class="callout__actions">${upgradeAction({ label })}</span>`;
}

// Fills a ".callout" error box (hidden until there is an error) from an error or a message.
export function showErrorBox(box, err) {
  if (!box) return;
  if (!err) {
    box.hidden = true;
    return;
  }
  box.querySelector(".callout__body").innerHTML = String(errorDetail(err));
  box.hidden = false;
}

export function skeletonLines(n = 3) {
  return html`<div class="stack" aria-hidden="true">${Array.from({ length: n }, (_, i) => html`<span class="skel" style="width:${[92, 76, 84, 60, 70][i % 5]}%"></span>`)}</div>`;
}

// ---------- coverage, badges ----------

export function coverageParts(stat) {
  const total = Number(stat?.total_keys) || 0;
  const translated = Math.min(Number(stat?.translated) || 0, total);
  const reviewed = Math.min(Number(stat?.reviewed) || 0, translated);
  const machine = Number(stat?.machine) || 0;
  const pct = (n) => (total ? (n / total) * 100 : 0);
  return { total, translated, reviewed, machine, missing: Math.max(total - translated, 0), pctTranslated: pct(translated), pctReviewed: pct(reviewed) };
}

export function coverageBar(stat, { size = "" } = {}) {
  const c = coverageParts(stat);
  const label = c.total
    ? `${fmtPercent(c.pctTranslated)} translated, ${fmtPercent(c.pctReviewed)} reviewed`
    : "No keys yet";
  return html`<span class="cov${size === "sm" ? " cov--sm" : ""}" role="img" aria-label="${label}"><span class="cov__seg cov__seg--reviewed" style="width:${c.pctReviewed.toFixed(2)}%"></span><span class="cov__seg cov__seg--translated" style="width:${(c.pctTranslated - c.pctReviewed).toFixed(2)}%"></span></span>`;
}

export function badge(text, variant = "", { mono = false } = {}) {
  return html`<span class="badge${variant ? ` badge--${variant}` : ""}${mono ? " badge--mono" : ""}">${text}</span>`;
}

// ---------- layout ----------

export function pageHeader({ title, description = "", actions = "" }) {
  return html`<header class="page-head">
    <div class="page-head__text">
      <h1 class="page-title">${title}</h1>
      ${description ? html`<p class="page-desc">${description}</p>` : ""}
    </div>
    ${actions ? html`<div class="page-actions">${actions}</div>` : ""}
  </header>`;
}

export function switchButton({ checked = false, label, id = nextId("sw"), describedBy = "" }) {
  return html`<button type="button" role="switch" class="switch" id="${id}" aria-checked="${checked ? "true" : "false"}" aria-label="${label}" ${describedBy ? html`aria-describedby="${describedBy}"` : ""}><span class="switch__thumb"></span></button>`;
}

// In-page tabs: [role=tablist] > [role=tab][aria-controls], panels [role=tabpanel].
export function tabsMarkup(items, active, { label = "Sections", idPrefix = nextId("tabs") } = {}) {
  return {
    list: html`<div class="tabs" role="tablist" aria-label="${label}">${items.map(
      (t) =>
        html`<button type="button" role="tab" class="tab" id="${idPrefix}-${t.id}-tab" aria-controls="${idPrefix}-${t.id}" aria-selected="${t.id === active ? "true" : "false"}" tabindex="${t.id === active ? "0" : "-1"}" data-tab="${t.id}">${t.icon ? icon(t.icon) : ""}<span>${t.label}</span></button>`,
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
