// Toasts: bottom right (above the toolbar on phones), at most three, pause on hover or focus.
import { t } from "../i18n.js";
import { html, el } from "./dom.js";
import { icon } from "./icons.js";
import { isStill, leave, settle } from "./motion.js";
import { navigate } from "../router.js";
import { BILLING_HREF, isPlanLimit, planLimitActionLabel } from "../plans.js";

let container = null;
const MAX = 3;

function host() {
  if (!container || !container.isConnected) {
    container = document.createElement("div");
    container.className = "toasts";
    container.setAttribute("role", "region");
    container.setAttribute("aria-label", t("toast.label"));
    container.setAttribute("aria-live", "polite");
    document.body.appendChild(container);
  }
  return container;
}

const ICONS = { success: "check", error: "alert-triangle", info: "info" };

// `error` is the API error a toast reports, if any: a plan_limit error gets the way to Billing, and one that
// was told already (api.js) is not told again.
export function toast(title, { type = "success", detail = "", action = null, duration, error = null } = {}) {
  if (error?.told) return () => {};
  if (!action && isPlanLimit(error)) action = { label: planLimitActionLabel(error), onClick: () => navigate(BILLING_HREF) };
  const c = host();
  const ms = duration ?? (type === "error" ? 7000 : 4500);
  const node = el(html`<div class="toast toast--${type}" ${type === "error" ? html`role="alert"` : ""}>
    ${icon(ICONS[type] || "info")}
    <div class="toast__body">
      <div class="toast__title">${title}</div>
      ${detail ? html`<div class="toast__detail">${detail}</div>` : ""}
    </div>
    <div class="toast__actions">
      ${action ? html`<button type="button" class="btn btn--text btn--sm" data-toast-action>${action.label}</button>` : ""}
      <button type="button" class="btn btn--text btn--icon btn--sm" data-toast-close aria-label="${t("toast.dismiss")}">${icon("x")}</button>
    </div>
  </div>`);

  let timer = null;
  let remaining = ms;
  let started = 0;
  const leaving = () => node.classList.contains("is-leaving");
  const dismiss = () => {
    clearTimeout(timer);
    if (!node.isConnected || leaving()) return;
    node.classList.add("is-leaving");
    // the keyboard is free at once: a page that is done sooner than this is gone sees that it has no place
    if (node.contains(document.activeElement)) document.activeElement.blur();
    // the others take its place
    setTimeout(() => settle(() => c.children, () => node.remove()), isStill() ? 0 : 160);
  };
  const run = () => {
    if (leaving()) return;
    started = Date.now();
    timer = setTimeout(dismiss, remaining);
  };
  const pause = () => {
    clearTimeout(timer);
    remaining -= Date.now() - started;
  };
  node.addEventListener("mouseenter", pause);
  node.addEventListener("mouseleave", run);
  node.addEventListener("focusin", pause);
  node.addEventListener("focusout", run);
  node.querySelector("[data-toast-close]").addEventListener("click", dismiss);
  node.querySelector("[data-toast-action]")?.addEventListener("click", () => {
    // the second press of a double click finds it on its way out
    if (leaving()) return;
    action.onClick?.();
    dismiss();
  });

  settle(
    () => c.children,
    () => {
      while (c.children.length >= MAX) leave(c.firstElementChild, "fade", { over: true });
      c.appendChild(node);
    },
  );
  run();
  return dismiss;
}

export function toastError(err, title = t("oops.any")) {
  const message = err?.message || String(err || "");
  return toast(title, { type: "error", detail: message, error: err });
}
