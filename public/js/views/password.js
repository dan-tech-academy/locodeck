// A lost password: #/forgot emails a link, #/reset?token=... is where the link leads and sets the
// new one, which signs in here and logs the account out everywhere else.
import { api, setToken } from "../api.js";
import { navigate } from "../router.js";
import { clearSession, getAuthConfig } from "../session.js";
import { html, nextId } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { errorBox, setBusy, showErrorBox } from "../ui/widgets.js";
import { toast } from "../ui/toast.js";
import { emailField, emailProblem, fieldError, gatePage, legalLinks, markField, newPasswordProblem, passwordField, typed, wirePassword } from "./auth.js";

const mark = (name, shape) => html`<span class="shape s-${shape}">${icon(name)}</span>`;

export async function render(ctx) {
  const reset = ctx.route.pattern === "/reset";
  const token = ctx.query.get("token") || "";
  ctx.setTitle(reset ? "New password" : "Reset password");
  const [config, legal] = await Promise.all([getAuthConfig(), legalLinks()]);
  if (ctx.signal.aborted) return;

  const page = (body, { palette, glyph, shape }) => {
    ctx.root.innerHTML = String(
      gatePage({
        foot: html`<a class="btn btn--text btn--sm" href="#/login">Log in</a>${legal}`,
        stage: mark(glyph, shape),
        stageClass: `ask__stage is-mark l-${palette}`,
      }),
    );
    const slot = ctx.root.querySelector("[data-auth]");
    slot.innerHTML = String(body);
    return slot;
  };
  // a screen that only says something: its title takes the focus, so it is read out
  const say = (title, text, action, look) => {
    const id = nextId("say");
    page(html`<div class="auth"><h1 class="t-display" id="${id}" tabindex="-1">${title}</h1><p class="t-sub">${text}</p>${action}</div>`, look);
    ctx.root.querySelector(`#${id}`).focus({ preventScroll: true });
  };
  const askAgain = html`<a class="btn btn--primary btn--xl btn--wide" href="#/forgot">Get a new link</a>`;
  const expired = () => say("This link is used up.", "It works once, for one hour.", askAgain, { palette: "off", glyph: "clock", shape: "cookie12" });

  if (reset) {
    if (!token) return expired();
    const slot = page(
      html`<form class="auth" novalidate><h1 class="t-display">New password.</h1>${passwordField({ label: "New password", fresh: true })}${fieldError("password")}${errorBox({ attrs: "data-form-error" })}<button type="submit" class="btn btn--primary btn--xl btn--wide">Save</button></form>`,
      { palette: "mint", glyph: "lock", shape: "cookie6" },
    );
    const form = slot.querySelector("form");
    const submit = form.querySelector('[type="submit"]');
    const password = wirePassword(form, ctx.signal);
    password.addEventListener("input", () => markField(form, password, ""), { signal: ctx.signal });
    password.focus({ preventScroll: true });
    form.addEventListener(
      "submit",
      async (e) => {
        e.preventDefault();
        if (!markField(form, password, newPasswordProblem(password.value))) return password.focus();
        showErrorBox(form.querySelector("[data-form-error]"), null);
        setBusy(submit, true, "Saving");
        try {
          const res = await api("/v1/auth/password/reset", { method: "POST", body: { token, password: password.value } });
          clearSession();
          setToken(res.token);
          toast("Password saved", { detail: "You are logged out everywhere else." });
          navigate("#/projects", { replace: true });
        } catch (err) {
          if (ctx.signal.aborted) return;
          if (err.status === 410 || err.details?.field === "token") return expired();
          setBusy(submit, false);
          if (err.details?.field === "password") {
            markField(form, password, err.message);
            password.focus();
          } else showErrorBox(form.querySelector("[data-form-error]"), err);
        }
      },
      { signal: ctx.signal },
    );
    return;
  }

  if (!config.password_reset) {
    say("No email here.", "This copy of locodeck cannot send a link. Ask the person who runs it.", html`<a class="btn btn--primary btn--xl btn--wide" href="#/login">Log in</a>`, {
      palette: "off",
      glyph: "mail",
      shape: "cookie12",
    });
    return;
  }

  const slot = page(
    html`<form class="auth" novalidate><h1 class="t-display">Lost your password?</h1>${emailField(typed.email)}${fieldError("email")}${errorBox({ attrs: "data-form-error" })}<button type="submit" class="btn btn--primary btn--xl btn--wide">Email me a link</button></form>`,
    { palette: "sky", glyph: "mail", shape: "square" },
  );
  const form = slot.querySelector("form");
  const submit = form.querySelector('[type="submit"]');
  const email = form.querySelector('[name="email"]');
  email.focus({ preventScroll: true });
  email.addEventListener(
    "input",
    () => {
      typed.email = email.value.trim();
      markField(form, email, "");
    },
    { signal: ctx.signal },
  );
  form.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
      if (!markField(form, email, emailProblem(email.value))) return email.focus();
      showErrorBox(form.querySelector("[data-form-error]"), null);
      setBusy(submit, true, "Sending");
      const address = email.value.trim();
      try {
        await api("/v1/auth/password/forgot", { method: "POST", body: { email: address } });
        if (ctx.signal.aborted) return;
        // the same answer for every address, so nobody learns who has an account
        say("Check your email.", html`If <strong>${address}</strong> has an account, a link is on its way. It works once, for one hour.`, "", {
          palette: "mint",
          glyph: "mail",
          shape: "sunny",
        });
      } catch (err) {
        if (ctx.signal.aborted) return;
        setBusy(submit, false);
        if (err.details?.field === "email") {
          markField(form, email, err.message);
          email.focus();
        } else showErrorBox(form.querySelector("[data-form-error]"), err);
      }
    },
    { signal: ctx.signal },
  );
}
