// A lost password: #/forgot emails a link, #/reset?token=... is where the link leads and sets the
// new one, which signs in here and logs the account out everywhere else.
import { api, setToken } from "../api.js";
import { rich, t } from "../i18n.js";
import { navigate } from "../router.js";
import { clearSession, getAuthConfig } from "../session.js";
import { html } from "../ui/dom.js";
import { errorBox, setBusy, showErrorBox } from "../ui/widgets.js";
import { toast } from "../ui/toast.js";
import { emailField, emailProblem, fieldError, legalLinks, markField, markPage, newPasswordProblem, passwordField, sayPage, typed, wirePassword } from "./auth.js";

export async function render(ctx) {
  const reset = ctx.route.pattern === "/reset";
  const token = ctx.query.get("token") || "";
  ctx.setTitle(t(reset ? "password.new" : "password.reset"));
  const [config, legal] = await Promise.all([getAuthConfig(), legalLinks()]);
  if (ctx.signal.aborted) return;

  const foot = html`<a class="btn btn--text btn--sm" href="#/login">${t("do.logIn")}</a>${legal}`;
  const page = (body, look) => markPage(ctx, body, { ...look, foot });
  const say = (title, text, action, look) => sayPage(ctx, { title, text, action, ...look, foot });
  const askAgain = html`<a class="btn btn--primary btn--xl btn--wide" href="#/forgot">${t("password.newLink")}</a>`;
  const expired = () => say(t("password.expired.title"), t("password.expired.text"), askAgain, { palette: "off", glyph: "clock", shape: "cookie12" });

  if (reset) {
    if (!token) return expired();
    const slot = page(
      html`<form class="auth" novalidate><h1 class="t-display">${t("password.newTitle")}</h1>${passwordField({ label: t("password.new"), fresh: true })}${fieldError("password")}${errorBox({ attrs: "data-form-error" })}<button type="submit" class="btn btn--primary btn--xl btn--wide">${t("do.save")}</button></form>`,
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
        setBusy(submit, true, t("doing.saving"));
        try {
          const res = await api("/v1/auth/password/reset", { method: "POST", body: { token, password: password.value } });
          clearSession();
          setToken(res.token);
          toast(t("password.saved"), { detail: t("password.savedText") });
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
    say(t("password.noEmail.title"), t("password.noEmail.text"), html`<a class="btn btn--primary btn--xl btn--wide" href="#/login">${t("do.logIn")}</a>`, {
      palette: "off",
      glyph: "mail",
      shape: "cookie12",
    });
    return;
  }

  const slot = page(
    html`<form class="auth" novalidate><h1 class="t-display">${t("password.lost")}</h1>${emailField(typed.email)}${fieldError("email")}${errorBox({ attrs: "data-form-error" })}<button type="submit" class="btn btn--primary btn--xl btn--wide">${t("password.send")}</button></form>`,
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
      setBusy(submit, true, t("doing.sending"));
      const address = email.value.trim();
      try {
        await api("/v1/auth/password/forgot", { method: "POST", body: { email: address } });
        if (ctx.signal.aborted) return;
        // the same answer for every address, so nobody learns who has an account
        say(t("emailCode.checkInbox"), rich("password.sent", { email: address, b: (words) => html`<strong>${words}</strong>` }), "", {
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
