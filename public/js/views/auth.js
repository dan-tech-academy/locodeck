// Sign up and log in. authForm() is also what the pages another program opened (consent, device
// code) show to someone who is signed out.
import { api, setToken } from "../api.js";
import { navigate, safeNext } from "../router.js";
import { clearSession, getAuthConfig } from "../session.js";
import { brand } from "../site.js";
import { isDark } from "../theme.js";
import { langLine } from "../ui/ask.js";
import { html, nextId } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { errorBox, setBusy, showErrorBox } from "../ui/widgets.js";

export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const MIN_PASSWORD = 8;

// The address last typed into one of the account forms, so the next one starts with it: "Forgot
// password?" and a change from sign up to log in keep it.
export const typed = { email: "" };

// ---------- Turnstile on the sign-up form ----------
// Instances that set TURNSTILE_SITE_KEY and TURNSTILE_SECRET ask for a Cloudflare Turnstile check
// at sign-up; GET /v1/auth/config gives the site key, or null. The widget is rendered explicitly so
// it can be reset after every attempt: a token is good for one sign-up only.

const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=locodeckTurnstileLoaded";
let scriptRequest = null;
function turnstileApi() {
  scriptRequest ??= new Promise((resolve, reject) => {
    if (window.turnstile) return resolve(window.turnstile);
    window.locodeckTurnstileLoaded = () => resolve(window.turnstile);
    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.onerror = () => {
      scriptRequest = null;
      script.remove();
      reject(new Error("The browser check did not load. Check your connection or content blocker, then reload the page."));
    };
    document.head.append(script);
  });
  return scriptRequest;
}

function browserCheck(slot, signal) {
  let turnstile = null;
  let widgetId = null;
  let loadError = "";
  const ready = (async () => {
    const { turnstile_site_key: siteKey } = await getAuthConfig();
    if (!siteKey || signal?.aborted) return;
    slot.hidden = false;
    try {
      turnstile = await turnstileApi();
    } catch (e) {
      loadError = e.message;
      return;
    }
    if (signal?.aborted || !slot.isConnected) return;
    widgetId = turnstile.render(slot, { sitekey: siteKey, action: "signup", theme: isDark() ? "dark" : "light", size: "flexible" });
    signal?.addEventListener("abort", () => turnstile.remove(widgetId), { once: true });
  })();
  return {
    ready,
    // what to send: { token } when solved, { error } when it is needed and missing, {} without a check
    async response() {
      await ready;
      if (loadError) return { error: loadError };
      if (widgetId === null) return {};
      const token = turnstile.getResponse(widgetId);
      return token ? { token } : { error: "Complete the browser check above the button first." };
    },
    reset() {
      if (widgetId === null || !slot.isConnected) return;
      try {
        turnstile.reset(widgetId);
      } catch {
        /* the widget is gone with its form */
      }
    },
  };
}

// ---------- fields the account forms share ----------

export function emailField(value = "") {
  return html`<label class="field"><span class="field__label">Email</span><input name="email" type="email" value="${value}" autocomplete="email" inputmode="email" spellcheck="false" autocapitalize="off" required /></label>`;
}

// A password with an eye to read it back. `fresh` is a new one, which shows how many letters are
// still to go; an input event anywhere in the form keeps both up to date (wirePassword).
export function passwordField({ label = "Password", fresh = false } = {}) {
  const id = nextId("pw");
  return html`<div class="field field--row"><label for="${id}">${label}</label><input id="${id}" name="password" type="password" autocomplete="${fresh ? "new-password" : "current-password"}" ${fresh ? html`aria-describedby="${id}-left"` : ""} required /><button type="button" class="btn btn--text btn--icon" data-reveal aria-label="Show password" aria-pressed="false">${icon("eye")}</button></div>
    ${fresh ? html`<div class="pips">${PIPS.map((p) => html`<span class="shape ${p}" aria-hidden="true"></span>`)}<b class="num" id="${id}-left" data-left>${MIN_PASSWORD} to go</b></div>` : ""}`;
}
const PIPS = ["s-cookie9 l-coral", "s-flower l-pink", "s-sunny l-amber", "s-clover l-lime", "s-pentagon l-sky", "s-cookie6 l-mint", "s-gem l-violet", "s-square l-peri"];

export function wirePassword(form, signal) {
  const input = form.querySelector('[name="password"]');
  const eye = form.querySelector("[data-reveal]");
  const pips = form.querySelectorAll(".pips .shape");
  const left = form.querySelector("[data-left]");
  eye.addEventListener(
    "click",
    () => {
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      eye.setAttribute("aria-pressed", String(show));
      eye.setAttribute("aria-label", show ? "Hide password" : "Show password");
      eye.innerHTML = String(icon(show ? "eye-off" : "eye"));
    },
    { signal },
  );
  const count = () => {
    const n = Math.min(input.value.length, MIN_PASSWORD);
    pips.forEach((p, i) => p.classList.toggle("is-on", i < n));
    if (left) left.textContent = n < MIN_PASSWORD ? `${MIN_PASSWORD - n} to go` : "Good";
  };
  input.addEventListener("input", count, { signal });
  count();
  return input;
}

// Marks an input and says why under it; no message clears both.
export function markField(form, input, message) {
  const box = form.querySelector(`[data-error="${input.name}"]`);
  if (message) input.setAttribute("aria-invalid", "true");
  else input.removeAttribute("aria-invalid");
  showErrorBox(box, message || null);
  return !message;
}
export const fieldError = (name) => errorBox({ attrs: `data-error="${name}"` });
export const emailProblem = (value) => (EMAIL_RE.test(value.trim()) ? "" : "Check your email");
export const newPasswordProblem = (value) => (value.length >= MIN_PASSWORD ? "" : "Too short");

// ---------- the form ----------

export function authForm(container, { mode = "login", title, onSuccess, onName = null, signal }) {
  const isNew = mode === "signup";
  container.innerHTML = String(html`<form class="auth" novalidate>
    ${title}
    ${isNew ? html`<label class="field"><span class="field__label">Name</span><input name="name" autocomplete="name" maxlength="100" /></label>` : ""}
    ${emailField(typed.email)}${fieldError("email")}
    ${passwordField({ fresh: isNew })}${fieldError("password")}
    ${isNew ? html`<div class="auth__check" data-turnstile hidden></div>` : html`<a class="btn btn--text btn--sm" href="#/forgot" data-forgot hidden>Forgot password?</a>`}
    ${errorBox({ attrs: "data-form-error" })}
    <button type="submit" class="btn btn--primary btn--xl btn--wide">${isNew ? "Create account" : "Log in"}</button>
  </form>`);

  const form = container.querySelector("form");
  const formError = form.querySelector("[data-form-error]");
  const submit = form.querySelector('[type="submit"]');
  const name = form.querySelector('[name="name"]');
  const email = form.querySelector('[name="email"]');
  const password = wirePassword(form, signal);
  const check = isNew ? browserCheck(form.querySelector("[data-turnstile]"), signal) : null;
  const passwordProblem = () => (isNew ? newPasswordProblem(password.value) : password.value ? "" : "Enter your password");

  if (!isNew) {
    getAuthConfig().then((config) => {
      if (config.password_reset && form.isConnected) form.querySelector("[data-forgot]").hidden = false;
    });
  }
  name?.addEventListener("input", () => onName?.(name.value.trim()), { signal });
  email.addEventListener("input", () => {
    typed.email = email.value.trim();
    markField(form, email, "");
  }, { signal });
  password.addEventListener("input", () => markField(form, password, ""), { signal });

  form.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
      showErrorBox(formError, null);
      const okEmail = markField(form, email, emailProblem(email.value));
      const okPassword = markField(form, password, passwordProblem());
      if (!okEmail || !okPassword) {
        (okEmail ? password : email).focus();
        return;
      }
      setBusy(submit, true, isNew ? "Creating account" : "Logging in");
      let sent = false;
      try {
        const body = { email: email.value.trim(), password: password.value };
        if (isNew) body.name = name.value.trim();
        const proof = check ? await check.response() : {};
        if (proof.error) return showErrorBox(formError, proof.error);
        if (proof.token) body.turnstile_token = proof.token;
        sent = true;
        const res = await api(`/v1/auth/${isNew ? "signup" : "login"}`, { method: "POST", body });
        clearSession();
        setToken(res.token);
        // the next person on this computer starts with an empty form
        typed.email = "";
        onSuccess?.(res);
      } catch (err) {
        if (signal?.aborted) return;
        if (err.status === 409) {
          markField(form, email, "This email has an account. Log in instead.");
          email.focus();
        } else if (err.status === 401 || err.details?.field === "password") {
          markField(form, password, err.status === 401 ? "Wrong email or password" : err.message);
          password.focus();
          password.select();
        } else if (err.details?.field === "email") {
          markField(form, email, err.message);
          email.focus();
        } else showErrorBox(formError, err);
      } finally {
        // a token is spent once sent, so every attempt that leaves the form open gets a new check
        if (sent) check?.reset();
        if (form.isConnected) setBusy(submit, false);
      }
    },
    { signal },
  );
  return form;
}

// New here, or back again: links to the two pages, or buttons with data-mode where the form stands
// inside another page.
export function modeSwitch(mode, hrefs = null) {
  const item = (id, label) =>
    hrefs
      ? html`<a class="btn" href="${hrefs[id]}" ${id === mode ? html`aria-current="page"` : ""}>${label}</a>`
      : html`<button type="button" class="btn" data-mode="${id}" aria-pressed="${id === mode ? "true" : "false"}">${label}</button>`;
  return html`<div class="group" role="group" aria-label="Account">${item("signup", "New here")}${item("login", "Log in")}</div>`;
}

// ---------- the page ----------

// The name a person types says hello back in six languages: the one thing the app does.
const HELLO = [
  ["en", "Hello, ", "!"],
  ["vi", "Chào ", "!"],
  ["ja", "こんにちは、", "さん"],
  ["es", "¡Hola, ", "!"],
  ["de", "Hallo ", "!"],
  ["fr", "Bonjour ", " !"],
];

// The two halves every account page has: the form, and what it does.
export function gatePage({ foot = "", stage, stageClass = "gate__stage" }) {
  return html`<div class="gate">
    <section class="tile gate__form">${brand()}<div data-auth></div><div class="gate__foot">${foot}</div></section>
    <section class="${stageClass}" aria-hidden="true">${stage}</section>
  </div>`;
}

// The public pages every account page links to: the terms, or the prices of an instance that sells
// plans without saying who runs it, which nothing else leads to.
export async function legalLinks() {
  const { site, billing } = await getAuthConfig();
  const link = (href, label) => html`<a class="btn btn--text btn--sm" href="${href}">${label}</a>`;
  if (site) return html`${link("#/terms", "Terms")}${link("#/privacy", "Privacy")}`;
  return billing ? link("#/pricing", "Pricing") : "";
}

export async function render(ctx) {
  const mode = ctx.route.authMode;
  const isNew = mode === "signup";
  const next = safeNext(ctx.query.get("next"));
  const query = next ? `?next=${encodeURIComponent(next)}` : "";
  ctx.setTitle(isNew ? "Create account" : "Log in");
  const legal = await legalLinks();
  if (ctx.signal.aborted) return;
  ctx.root.innerHTML = String(
    gatePage({
      foot: html`${modeSwitch(mode, { signup: `#/signup${query}`, login: `#/login${query}` })}${legal}`,
      stage: HELLO.map(([tag, before, after]) => langLine(tag, html`${before}<span class="hole" data-name>{name}</span>${after}`)),
    }),
  );
  const names = ctx.root.querySelectorAll("[data-name]");
  authForm(ctx.root.querySelector("[data-auth]"), {
    mode,
    signal: ctx.signal,
    title: html`<h1 class="t-display">${isNew ? "Say hello." : "Welcome back."}</h1>`,
    onSuccess: () => navigate(next || (isNew ? "#/projects/new" : "#/projects"), { replace: true }),
    onName: (name) => {
      for (const n of names) {
        n.textContent = name || "{name}";
        n.className = name ? "is-real" : "hole";
      }
    },
  });
  ctx.root.querySelector(`input[name="${isNew ? "name" : "email"}"]`).focus({ preventScroll: true });
}
