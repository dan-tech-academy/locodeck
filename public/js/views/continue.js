// Back from Google or GitHub. The address holds what they answered, and it is taken out before anything
// else happens. What this browser left for (public/js/providers.js) says what the answer is for: to log
// in, to connect the provider to the account that is signed in, or to confirm that it is deleted.
import { api, enc, getToken } from "../api.js";
import { comeBack, confirmWith, leaveBy, providerName } from "../providers.js";
import { navigate, safeNext } from "../router.js";
import { startSession } from "../session.js";
import { html } from "../ui/dom.js";
import { toast } from "../ui/toast.js";
import { bones, errorBox, showErrorBox } from "../ui/widgets.js";
import { legalLinks, markPage, sayPage } from "./auth.js";
import { SIGN_IN, logInFirst } from "./connect.js";

export async function render(ctx) {
  const answer = ctx.query;
  history.replaceState(history.state, "", "#/continue");
  const away = comeBack(answer);
  ctx.setTitle("Log in");

  const foot = await legalLinks();
  if (ctx.signal.aborted) return;
  const again = html`<a class="btn btn--primary btn--xl btn--wide" href="${getToken() ? "#/projects" : "#/login"}">${getToken() ? "Go to projects" : "Log in"}</a>`;
  const say = (title, text, action = again) => sayPage(ctx, { title, text, action, palette: "off", glyph: "key", shape: "cookie12", foot });
  // an answer this browser did not ask for, or one that was used
  if (!away) return say("Start again.", "This page works once, in the browser that left it.");

  const { provider, purpose } = away;
  const name = providerName(provider);
  const next = safeNext(away.next);
  const back = purpose === "connect" ? SIGN_IN : purpose === "delete" ? "#/delete-account" : next || "#/login";
  // whoever says no there is back where they were
  if (answer.get("error") === "access_denied") return navigate(back, { replace: true });

  const proof = { code: answer.get("code") || "", code_verifier: away.verifier };
  const failed = (message) => {
    const slot = say("That didn’t work.", message, html`${errorBox()}<button type="button" class="btn btn--primary btn--xl btn--wide" data-door="${provider}">Try again</button><a class="btn btn--text btn--sm" href="${back}">Back</a>`);
    slot.querySelector("[data-door]").addEventListener(
      "click",
      (e) => leaveBy(e.currentTarget, { purpose, next }, ctx.signal).catch((err) => showErrorBox(slot.querySelector(".oops"), err)),
      { signal: ctx.signal },
    );
  };
  if (!proof.code) return failed(`${name} sent you back without an answer.`);

  if (purpose === "delete") {
    confirmWith({ provider, ...proof });
    return navigate(back, { replace: true });
  }

  markPage(ctx, html`<div class="auth"><h1 class="t-display">One moment.</h1>${bones(1)}</div>`, { palette: "sky", glyph: "key", shape: "cookie9", foot });
  try {
    if (purpose === "connect") {
      if (!getToken()) return navigate(`#/login?next=${enc(SIGN_IN)}`, { replace: true });
      await api(`/v1/auth/methods/${provider}`, { method: "POST", body: proof });
      if (ctx.signal.aborted) return;
      toast(`${name} connected`);
      return navigate(next || SIGN_IN, { replace: true });
    }
    const { token, created } = await api(`/v1/auth/providers/${provider}`, { method: "POST", body: proof });
    startSession(token);
    if (!ctx.signal.aborted) navigate(next || (created ? "#/projects/new" : "#/projects"), { replace: true });
  } catch (err) {
    if (ctx.signal.aborted) return;
    if (err.code === "account_exists") {
      // an address alone joins nothing: whoever can open the account already does so once
      const { email, open } = err.details;
      const words = html`<h1 class="t-display">You’re here already.</h1><p class="t-sub"><strong>${email}</strong> has an account. Log in once, and ${name} opens it from then on.</p>`;
      logInFirst(ctx, { provider, words, email, open, next, foot });
    } else if (err.code === "sign_in_again") navigate(`#/connect/${provider}`, { replace: true });
    else if (err.code === "email_unverified") say(`No email from ${name}.`, err.message);
    else failed(err.message);
  }
}
