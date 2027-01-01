// The code from an email (worker/login-code.ts): six shapes that fill as it is typed, and the steps
// that follow the form which asked for it.
import { api } from "../api.js";
import { rich, t } from "../i18n.js";
import { providerName } from "../providers.js";
import { fmtDay, html, nextId, setHtml } from "../ui/dom.js";
import { replace, shake } from "../ui/motion.js";
import { chip, errorBox, refuse, setBusy, showErrorBox } from "../ui/widgets.js";

const LENGTH = 6;
const SHAPES = ["s-cookie9 l-coral", "s-sunny l-amber", "s-clover l-lime", "s-pentagon l-sky", "s-gem l-violet", "s-flower l-pink"];

// ---------- a code still waited for ----------
// Reading the email takes people to another app, and a phone may have dropped this page when they come
// back. The request stays with the tab, so the page opens where it was.

const KEY = "locodeck_code";

export function keepCode(asked) {
  sessionStorage.setItem(KEY, JSON.stringify(asked));
}
export const forgetCode = () => sessionStorage.removeItem(KEY);
/** Keeps something more with the code that is waited for, if there is one. */
export function keepWithCode(mode, more) {
  const asked = keptCode(mode);
  if (asked) keepCode({ ...asked, ...more });
}
export function keptCode(mode) {
  try {
    const asked = JSON.parse(sessionStorage.getItem(KEY));
    return asked?.mode === mode && asked.until > Date.now() ? asked : null;
  } catch {
    return null;
  }
}

// Asks for a code; the answer belongs with it when it is typed in. Asked again too soon, it is the one
// before that still counts, and `note` says why.
export async function askForCode(body, mode) {
  let answer;
  try {
    answer = await api("/v1/auth/code", { method: "POST", body });
  } catch (err) {
    const before = keptCode(mode);
    if (err.status === 429 && before?.email === body.email) return { ...before, note: err.message };
    throw err;
  }
  const { request, expires_in: seconds } = answer;
  const asked = { request, mode, email: body.email, until: Date.now() + seconds * 1000 };
  keepCode(asked);
  return asked;
}

// ---------- the field ----------

export function codeField() {
  const id = nextId("code");
  return html`<div class="code6"><label class="sr-only" for="${id}">${t("emailCode.label")}</label><input id="${id}" name="code" inputmode="numeric" autocomplete="one-time-code" autocapitalize="off" spellcheck="false" />${SHAPES.map(
    (s) => html`<span class="shape ${s}" aria-hidden="true"><span></span></span>`,
  )}</div><div data-code-error>${errorBox()}</div>`;
}

// Fills the shapes; the sixth digit sends the form, unless `auto` is off. Returns the input and how to
// say what is wrong.
export function wireCode(form, signal, { auto = true } = {}) {
  const input = form.querySelector('[name="code"]');
  const shapes = [...form.querySelectorAll(".code6 .shape")];
  const oops = form.querySelector("[data-code-error] .oops");
  const paint = () => {
    shapes.forEach((shape, i) => {
      shape.firstElementChild.textContent = input.value[i] || "";
      shape.classList.toggle("is-on", i < input.value.length);
      shape.classList.toggle("is-next", i === input.value.length);
    });
  };
  const say = (message) => {
    if (message) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    showErrorBox(oops, message || null);
    if (message) shake(form.querySelector(".code6"));
  };
  let full = false;
  input.addEventListener(
    "input",
    () => {
      input.value = input.value.normalize("NFKC").replace(/\D/g, "").slice(0, LENGTH);
      paint();
      if (input.value) say("");
      const now = input.value.length === LENGTH;
      if (auto && now && !full) form.requestSubmit();
      full = now;
    },
    { signal },
  );
  paint();
  return {
    input,
    say,
    // the digits, or null after saying that some are missing
    read() {
      if (input.value.length === LENGTH) return input.value;
      say(t("emailCode.allDigits"));
      input.focus();
      return null;
    },
    // takes the digits away and waits for others
    again(message) {
      input.value = "";
      full = false;
      paint();
      say(message);
      input.focus();
    },
  };
}

// ---------- the steps ----------

// Types in the code that was asked for and signs in. `heading(text)` is the step's title as markup.
// `onSession` gets the API's answer, and `onBack` a message to say there, or none.
export function codeStep(container, { asked, heading, onSession, onBack, signal }) {
  const isNew = asked.mode === "signup";
  const markup = html`<form class="auth" novalidate>
    ${heading(t("emailCode.checkInbox"))}
    <p class="t-sub">${rich(isNew ? "emailCode.onWay" : "emailCode.onWayIf", { email: asked.email, b: (words) => html`<strong>${words}</strong>` })}</p>
    ${codeField()}${errorBox({ attrs: "data-form-error" })}
    <button type="submit" class="btn btn--primary btn--xl btn--wide">${t(isNew ? "auth.create" : "do.logIn")}</button>
    <button type="button" class="btn btn--text btn--sm" data-back>${t("emailCode.notThere")}</button>
  </form>`;
  replace(container, () => setHtml(container, markup));
  const form = container.querySelector("form");
  const submit = form.querySelector('[type="submit"]');
  const formError = form.querySelector("[data-form-error]");
  const field = wireCode(form, signal);
  field.input.focus({ preventScroll: true });
  if (asked.note) showErrorBox(formError, asked.note);
  const back = (message) => {
    forgetCode();
    onBack(message);
  };
  // the email may still come, so the request stays until there is a new one
  form.querySelector("[data-back]").addEventListener("click", () => onBack(), { signal });

  const verify = async (code, answer) => {
    const session = await api("/v1/auth/code/verify", { method: "POST", body: { request: asked.request, code, ...(answer ? { other_access: answer } : {}) } });
    forgetCode();
    onSession(session);
  };
  form.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
      const code = field.read();
      if (!code || submit.dataset.busy) return;
      showErrorBox(formError, null);
      setBusy(submit, true, t(isNew ? "auth.creating" : "auth.loggingIn"));
      try {
        await verify(code);
      } catch (err) {
        if (signal.aborted) return;
        setBusy(submit, false);
        if (err.code === "confirm_access") accessQuestion(container, { ways: err.details, heading, verify: (answer) => verify(code, answer), back, signal });
        else if (err.code === "wrong_code") field.again(err.message);
        else if (err.code === "expired") back(err.message);
        else refuse(formError, err);
      }
    },
    { signal },
  );
}

// The first code for an account whose address nobody proved yet: someone else may have made it.
function accessQuestion(container, { ways, heading, verify, back, signal }) {
  const markup = html`<div class="auth">
    ${heading(t("emailCode.whose"))}
    <div class="chips">${chip(t("time.since", { day: fmtDay(ways.created_at) }), "", { icon: "clock" })}${ways.password ? chip(t("emailCode.hasPassword"), "", { icon: "lock" }) : ""}${ways.providers.map((p) => chip(`${providerName(p.provider)}, ${p.label}`, "", { icon: p.provider }))}</div>
    ${errorBox()}
    <button type="button" class="btn btn--primary btn--xl btn--wide" data-answer="keep">${t("emailCode.mine")}</button>
    <button type="button" class="btn btn--bad btn--xl btn--wide" data-answer="end">${t("emailCode.notMine")}</button>
  </div>`;
  replace(container, () => setHtml(container, markup));
  const title = container.querySelector("h1, h2");
  title.tabIndex = -1;
  title.focus({ preventScroll: true });
  const buttons = [...container.querySelectorAll("[data-answer]")];
  for (const button of buttons) {
    button.addEventListener(
      "click",
      async () => {
        const other = buttons.find((b) => b !== button);
        showErrorBox(container.querySelector(".oops"), null);
        setBusy(button, true, t("auth.loggingIn"));
        other.disabled = true;
        try {
          await verify(button.dataset.answer);
        } catch (err) {
          if (signal.aborted) return;
          if (err.code === "expired") return back(err.message);
          setBusy(button, false);
          other.disabled = false;
          refuse(container.querySelector(".oops"), err);
        }
      },
      { signal },
    );
  }
}
