// Modal dialogs on native <dialog>: focus trap, Escape, top layer and backdrop come from
// the platform; this adds busy/error states, focus restore and a promise result.
import { html, el, nextId } from "./dom.js";
import { icon } from "./icons.js";
import { setBusy, errorDetail } from "./widgets.js";

export function openDialog({
  title,
  description = "",
  body = "",
  size = "md",
  submitLabel = "",
  submitBusyLabel = "",
  submitVariant = "primary",
  cancelLabel = "Cancel",
  hideCancel = false,
  footNote = "",
  onSubmit = null,
  onOpen = null,
  initialFocus = "",
} = {}) {
  const id = nextId("dlg");
  const hasFoot = Boolean(submitLabel) || !hideCancel;
  const dlg = el(html`<dialog class="dlg dlg--${size}" aria-labelledby="${id}-title" ${description ? html`aria-describedby="${id}-desc"` : ""}>
    <form class="dlg__form" novalidate>
      <header class="dlg__head">
        <div class="dlg__titles">
          <h2 class="dlg__title" id="${id}-title">${title}</h2>
          ${description ? html`<p class="dlg__desc" id="${id}-desc">${description}</p>` : ""}
        </div>
        <button type="button" class="btn btn--ghost btn--icon btn--sm dlg__close" data-dlg-close aria-label="Close dialog">${icon("x")}</button>
      </header>
      <div class="dlg__body">${body}</div>
      <div class="callout callout--danger dlg__error" role="alert" hidden>${icon("alert-circle")}<div class="callout__body"></div></div>
      ${hasFoot
        ? html`<footer class="dlg__foot">
            ${footNote ? html`<span class="dlg__foot-note">${footNote}</span>` : ""}
            ${hideCancel ? "" : html`<button type="button" class="btn" data-dlg-close>${cancelLabel}</button>`}
            ${submitLabel ? html`<button type="submit" class="btn btn--${submitVariant}" data-dlg-submit>${submitLabel}</button>` : ""}
          </footer>`
        : ""}
    </form>
  </dialog>`);

  const form = dlg.querySelector("form");
  const bodyEl = dlg.querySelector(".dlg__body");
  const errorBox = dlg.querySelector(".dlg__error");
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
      if (!error) {
        errorBox.hidden = true;
        return;
      }
      errorBox.querySelector(".callout__body").innerHTML = String(errorDetail(error));
      errorBox.hidden = false;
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

  dlg.addEventListener("cancel", (e) => {
    if (busy) e.preventDefault();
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
    ctl.setError("");
    for (const f of form.querySelectorAll('[aria-invalid="true"]')) f.removeAttribute("aria-invalid");
    ctl.setBusy(true);
    try {
      const value = await onSubmit(new FormData(form), ctl);
      if (value !== false) ctl.close(value === undefined ? true : value);
    } catch (err) {
      ctl.setError(err?.message ? err : String(err));
      const field = err?.details?.field ? form.querySelector(`[name="${err.details.field}"]`) : null;
      if (field) {
        field.setAttribute("aria-invalid", "true");
        field.focus();
      }
    } finally {
      if (dlg.isConnected) ctl.setBusy(false);
    }
  });

  document.body.appendChild(dlg);
  dlg.showModal();
  const focusTarget =
    (initialFocus && dlg.querySelector(initialFocus)) ||
    bodyEl.querySelector("input:not([type=hidden]):not([disabled]), textarea, select, .select") ||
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
  confirmLabel = "Confirm",
  busyLabel = "",
  cancelLabel = "Cancel",
  danger = false,
  typeToConfirm = "",
  onConfirm = null,
}) {
  const inputId = nextId("confirm");
  const body = html`${message ? html`<p class="muted">${message}</p>` : ""}
    ${typeToConfirm
      ? html`<div class="field" style="margin-top: var(--space-4)">
          <label class="field__label" for="${inputId}">Type <code class="inline">${typeToConfirm}</code> to confirm</label>
          <input class="input input--mono" id="${inputId}" name="confirm" autocomplete="off" spellcheck="false" autocapitalize="off" />
        </div>`
      : ""}`;
  const d = openDialog({
    title,
    body,
    size: "sm",
    submitLabel: confirmLabel,
    submitBusyLabel: busyLabel,
    submitVariant: danger ? "danger" : "primary",
    cancelLabel,
    initialFocus: typeToConfirm ? `#${inputId}` : "[data-dlg-submit]",
    onSubmit: async (fd) => {
      if (typeToConfirm && String(fd.get("confirm") || "").trim() !== typeToConfirm) {
        const e = new Error(`Type ${typeToConfirm} exactly to confirm.`);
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
