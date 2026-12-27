// Modal dialogs on native <dialog>: focus trap, Escape, top layer and backdrop come from
// the platform; this adds busy/error states, focus restore and a promise result.
import { t } from "../i18n.js";
import { html, el, nextId } from "./dom.js";
import { icon } from "./icons.js";
import { partWith } from "./motion.js";
import { setBusy, errorBox, showErrorBox, showFormError } from "./widgets.js";

export function openDialog({
  title,
  description = "",
  body = "",
  size = "",
  submitLabel = "",
  submitBusyLabel = "",
  submitVariant = "primary",
  cancelLabel = t("do.cancel"),
  hideCancel = false,
  footNote = "",
  onSubmit = null,
  onOpen = null,
  initialFocus = "",
} = {}) {
  const id = nextId("dlg");
  const hasFoot = Boolean(submitLabel) || !hideCancel;
  const dlg = el(html`<dialog class="dlg${size ? ` dlg--${size}` : ""}" aria-labelledby="${id}-title" ${description ? html`aria-describedby="${id}-desc"` : ""}>
    <form class="dlg__form" novalidate>
      <header class="dlg__head">
        <div class="dlg__titles">
          <h2 class="dlg__title" id="${id}-title">${title}</h2>
          ${description ? html`<p class="dlg__desc" id="${id}-desc">${description}</p>` : ""}
        </div>
        <button type="button" class="btn btn--text btn--icon" data-dlg-close aria-label="${t("do.close")}">${icon("x")}</button>
      </header>
      <div class="dlg__body">${body}</div>
      ${errorBox({ attrs: "data-dlg-error" })}
      ${hasFoot
        ? html`<footer class="dlg__foot">
            ${footNote ? html`<span class="dlg__foot-note">${footNote}</span>` : ""}
            ${hideCancel ? "" : html`<button type="button" class="btn btn--text btn--lg" data-dlg-close>${cancelLabel}</button>`}
            ${submitLabel ? html`<button type="submit" class="btn btn--${submitVariant} btn--lg" data-dlg-submit>${submitLabel}</button>` : ""}
          </footer>`
        : ""}
    </form>
  </dialog>`);

  const form = dlg.querySelector("form");
  const bodyEl = dlg.querySelector(".dlg__body");
  const errorEl = dlg.querySelector("[data-dlg-error]");
  const submitBtn = dlg.querySelector("[data-dlg-submit]");
  const opener = document.activeElement;
  const controller = new AbortController();
  let busy = false;
  let resolveResult;
  const result = new Promise((r) => {
    resolveResult = r;
  });

  const ctl = {
    el: dlg,
    form,
    body: bodyEl,
    signal: controller.signal,
    value: undefined,
    result,
    close(value) {
      if (value !== undefined) ctl.value = value;
      if (dlg.open) dlg.close();
    },
    // A message, or the error itself so a plan_limit refusal shows its Upgrade action.
    setError(error) {
      showErrorBox(errorEl, error);
    },
    setBusy(on) {
      busy = on;
      if (submitBtn) setBusy(submitBtn, on, submitBusyLabel || submitLabel);
      for (const b of dlg.querySelectorAll("[data-dlg-close]")) b.disabled = on;
    },
    get busy() {
      return busy;
    },
  };

  // However it closes, it is out of the way at once and shows itself going.
  const shut = dlg.close.bind(dlg);
  dlg.close = () => {
    if (!dlg.open) return;
    partWith(dlg, "shrink", { origin: dlg.style.transformOrigin, over: true, scrim: !document.querySelector("dialog[open] ~ dialog[open]") });
    shut();
  };
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    if (!busy) ctl.close();
  });
  dlg.addEventListener("close", () => {
    controller.abort();
    dlg.remove();
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    resolveResult(ctl.value);
  });
  let downOnBackdrop = false;
  dlg.addEventListener("pointerdown", (e) => {
    downOnBackdrop = e.target === dlg;
  });
  dlg.addEventListener("click", (e) => {
    if (busy) return;
    if (e.target.closest("[data-dlg-close]")) ctl.close();
    else if (e.target === dlg && downOnBackdrop) ctl.close();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!onSubmit) {
      ctl.close();
      return;
    }
    showFormError(form, errorEl, null);
    ctl.setBusy(true);
    try {
      const value = await onSubmit(new FormData(form), ctl);
      if (value !== false) ctl.close(value === undefined ? true : value);
    } catch (err) {
      showFormError(form, errorEl, err?.message ? err : String(err));
    } finally {
      if (dlg.isConnected) ctl.setBusy(false);
    }
  });

  document.body.appendChild(dlg);
  dlg.showModal();
  // it grows out of what opened it
  if (opener instanceof HTMLElement && opener !== document.body) {
    const [from, at] = [opener.getBoundingClientRect(), { left: (innerWidth - dlg.offsetWidth) / 2, top: (innerHeight - dlg.offsetHeight) / 2 }];
    dlg.style.transformOrigin = `${Math.round(from.left + from.width / 2 - at.left)}px ${Math.round(from.top + from.height / 2 - at.top)}px`;
  }
  const focusTarget =
    (initialFocus && dlg.querySelector(initialFocus)) ||
    bodyEl.querySelector("input:not([type=hidden]):not([disabled]), textarea, .select") ||
    submitBtn ||
    dlg.querySelector("[data-dlg-close]");
  focusTarget?.focus();
  onOpen?.(ctl);
  return ctl;
}

// Confirmation for destructive or significant actions. `onConfirm` runs with a busy
// button; a thrown error stays in the dialog. Resolves true when confirmed.
export function confirmDialog({
  title,
  message = "",
  confirmLabel = t("do.confirm"),
  busyLabel = "",
  cancelLabel = t("do.cancel"),
  danger = false,
  typeToConfirm = "",
  onConfirm = null,
}) {
  const inputId = nextId("confirm");
  const body = typeToConfirm
    ? html`<label class="field"><span class="field__label">${t("confirm.type", { word: typeToConfirm })}</span><input class="mono" id="${inputId}" name="confirm" autocomplete="off" spellcheck="false" autocapitalize="off" /></label>`
    : "";
  const d = openDialog({
    title,
    description: message,
    body,
    size: "sm",
    submitLabel: confirmLabel,
    submitBusyLabel: busyLabel,
    submitVariant: danger ? "danger" : "primary",
    cancelLabel,
    initialFocus: typeToConfirm ? `#${inputId}` : "[data-dlg-submit]",
    onSubmit: async (fd) => {
      if (typeToConfirm && String(fd.get("confirm") || "").trim() !== typeToConfirm) {
        const e = new Error(t("confirm.exactly", { word: typeToConfirm }));
        e.details = { field: "confirm" };
        throw e;
      }
      if (onConfirm) await onConfirm();
      return true;
    },
  });
  if (typeToConfirm) {
    const input = d.el.querySelector(`#${inputId}`);
    const btn = d.el.querySelector("[data-dlg-submit]");
    const sync = () => {
      btn.disabled = input.value.trim() !== typeToConfirm;
    };
    input.addEventListener("input", sync);
    sync();
  }
  return d.result.then((v) => v === true);
}
