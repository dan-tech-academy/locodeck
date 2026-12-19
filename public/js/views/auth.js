// Log in and sign up: focused layout without the app shell. authForm() is reused by
// the OAuth consent screen to sign in inline.
import { api, setToken } from "../api.js";
import { navigate, safeNext } from "../router.js";
import { clearSession, getAuthConfig } from "../session.js";
import { html, nextId } from "../ui/dom.js";
import { icon, logoMark } from "../ui/icons.js";
import { setBusy } from "../ui/widgets.js";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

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
    widgetId = turnstile.render(slot, { sitekey: siteKey, action: "signup", theme: "auto", size: "flexible" });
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

export function authForm(container, { mode = "login", onSuccess, onModeChange, signal, switchHref = null }) {
  const id = nextId("auth");
  const isSignup = mode === "signup";
  container.innerHTML = String(html`<form class="auth-form" novalidate>
    <div class="callout callout--danger" role="alert" data-error hidden>${icon("alert-circle")}<div class="callout__body"></div></div>
    ${isSignup
      ? html`<div class="field">
          <label class="field__label" for="${id}-name">Name <span class="field__optional">Optional</span></label>
          <input class="input input--lg" id="${id}-name" name="name" autocomplete="name" maxlength="100" />
        </div>`
      : ""}
    <div class="field">
      <label class="field__label" for="${id}-email">Email</label>
      <input class="input input--lg" id="${id}-email" name="email" type="email" autocomplete="email" required inputmode="email" spellcheck="false" autocapitalize="off" aria-describedby="${id}-email-err" />
      <p class="field__error" id="${id}-email-err" hidden></p>
    </div>
    <div class="field">
      <label class="field__label" for="${id}-password">Password</label>
      <div class="input-group input-group--trail">
        <input class="input input--lg" id="${id}-password" name="password" type="password" autocomplete="${isSignup ? "new-password" : "current-password"}" required minlength="${isSignup ? 8 : 1}" aria-describedby="${id}-password-help ${id}-password-err" />
        <span class="input-group__trail"><button type="button" class="btn btn--ghost btn--icon btn--sm" data-reveal aria-label="Show password" aria-pressed="false" data-tip="Show password">${icon("eye")}</button></span>
      </div>
      ${isSignup ? html`<p class="field__help" id="${id}-password-help">At least 8 characters.</p>` : html`<span id="${id}-password-help" hidden></span>`}
      <p class="field__error" id="${id}-password-err" hidden></p>
    </div>
    ${isSignup ? html`<div class="auth-form__check" data-turnstile hidden></div>` : ""}
    <button type="submit" class="btn btn--primary btn--lg btn--block auth-form__submit">${isSignup ? "Create account" : "Log in"}</button>
    <p class="auth-form__switch">
      ${isSignup ? "Already have an account?" : "New to locodeck?"}
      ${switchHref
        ? html`<a href="${switchHref}">${isSignup ? "Log in" : "Create an account"}</a>`
        : html`<button type="button" class="link-button" data-switch>${isSignup ? "Log in" : "Create an account"}</button>`}
    </p>
  </form>`);

  const form = container.querySelector("form");
  const errorBox = form.querySelector("[data-error]");
  const submit = form.querySelector(".auth-form__submit");
  const email = form.querySelector(`#${id}-email`);
  const password = form.querySelector(`#${id}-password`);
  const check = isSignup ? browserCheck(form.querySelector("[data-turnstile]"), signal) : null;
  const fieldError = (input, msg) => {
    const p = form.querySelector(`#${input.id}-err`);
    if (msg) {
      input.setAttribute("aria-invalid", "true");
      p.textContent = msg;
      p.hidden = false;
    } else {
      input.removeAttribute("aria-invalid");
      p.hidden = true;
    }
    return !msg;
  };
  const showError = (message) => {
    errorBox.querySelector(".callout__body").textContent = message;
    errorBox.hidden = false;
  };
  const checkEmail = () => fieldError(email, EMAIL_RE.test(email.value.trim()) ? "" : "Enter an email address like you@example.com.");
  const checkPassword = () =>
    fieldError(password, !password.value ? "Enter your password." : isSignup && password.value.length < 8 ? "Use at least 8 characters." : "");

  email.addEventListener("blur", () => email.value && checkEmail(), { signal });
  password.addEventListener("blur", () => password.value && checkPassword(), { signal });
  form.querySelector("[data-reveal]").addEventListener(
    "click",
    (e) => {
      const b = e.currentTarget;
      const show = password.type === "password";
      password.type = show ? "text" : "password";
      b.setAttribute("aria-pressed", String(show));
      b.setAttribute("aria-label", show ? "Hide password" : "Show password");
      b.setAttribute("data-tip", show ? "Hide password" : "Show password");
      b.innerHTML = String(icon(show ? "eye-off" : "eye"));
    },
    { signal },
  );
  form.querySelector("[data-switch]")?.addEventListener("click", () => onModeChange?.(isSignup ? "login" : "signup"), { signal });

  form.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
      errorBox.hidden = true;
      const okEmail = checkEmail();
      const okPassword = checkPassword();
      if (!okEmail || !okPassword) {
        (okEmail ? password : email).focus();
        return;
      }
      setBusy(submit, true, isSignup ? "Creating account" : "Logging in");
      let sent = false;
      try {
        const body = { email: email.value.trim(), password: password.value };
        if (isSignup) body.name = form.querySelector(`#${id}-name`).value.trim();
        const proof = check ? await check.response() : {};
        if (proof.error) {
          showError(proof.error);
          return;
        }
        if (proof.token) body.turnstile_token = proof.token;
        sent = true;
        const res = await api(`/v1/auth/${isSignup ? "signup" : "login"}`, { method: "POST", body });
        clearSession();
        setToken(res.token);
        onSuccess?.(res);
      } catch (err) {
        if (signal?.aborted) return;
        showError(err.status === 409 ? "That email already has an account. Log in instead." : err.message);
        if (err.details?.field === "turnstile_token" || String(err.code).startsWith("captcha_")) return;
        password.focus();
        password.select();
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

export async function render(ctx) {
  const mode = ctx.route.authMode;
  const next = safeNext(ctx.query.get("next"));
  const nextQs = next ? `?next=${encodeURIComponent(next)}` : "";
  ctx.setTitle(mode === "signup" ? "Create account" : "Log in");
  ctx.root.innerHTML = String(html`<div class="focus-layout">
    <div class="focus-layout__brand"><a class="brand" href="#/login">${logoMark()}<span>locodeck</span></a></div>
    <section class="focus-card" aria-labelledby="auth-title">
      <h1 class="focus-card__title" id="auth-title">${mode === "signup" ? "Create your account" : "Log in"}</h1>
      <p class="focus-card__desc">${mode === "signup" ? "Manage your app's strings in every language." : "Welcome back. Pick up where your team left off."}
        <span class="auth-host">Instance <span class="mono">${location.host}</span></span></p>
      <div class="auth-slot"></div>
    </section>
    <p class="focus-foot">Self-hosted translation management. The REST API, CLI and MCP server live on this same instance.</p>
    <p class="focus-foot" data-pricing hidden><a href="#/pricing">Pricing</a></p>
  </div>`);
  // Plans exist only where the instance sells them, so the link waits for the instance settings.
  getAuthConfig().then(({ billing }) => {
    if (billing && !ctx.signal.aborted) ctx.root.querySelector("[data-pricing]").hidden = false;
  });
  authForm(ctx.root.querySelector(".auth-slot"), {
    mode,
    signal: ctx.signal,
    switchHref: `#/${mode === "signup" ? "login" : "signup"}${nextQs}`,
    onSuccess: () => navigate(next || "#/projects", { replace: true }),
  });
  ctx.root.querySelector(`input[name="${mode === "signup" ? "name" : "email"}"]`)?.focus();
}
