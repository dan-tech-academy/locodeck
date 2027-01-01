// Back from Google or GitHub. The address holds what they answered, and it is taken out before anything
// else happens. What this browser left for (public/js/providers.js) says what the answer is for: to log
// in, to connect the provider to the account that is signed in, or to confirm that it is deleted.
import { api, enc, getToken } from "../api.js";
import { rich, t } from "../i18n.js";
import { comeBack, confirmWith, leaveBy, providerName } from "../providers.js";
import { navigate, safeNext } from "../router.js";
import { newsFor, startSession } from "../session.js";
import { html } from "../ui/dom.js";
import { toast } from "../ui/toast.js";
import { bones, errorBox, refuse } from "../ui/widgets.js";
import { legalLinks, markPage, sayPage } from "./auth.js";
import { SIGN_IN, logInFirst } from "./connect.js";

export async function render(ctx) {
  const answer = ctx.query;
  history.replaceState(history.state, "", "#/continue");
  const away = comeBack(answer);
  ctx.setTitle(t("do.logIn"));

  const foot = await legalLinks();
  if (ctx.signal.aborted) return;
  const again = html`<a class="btn btn--primary btn--xl btn--wide" href="${getToken() ? "#/projects" : "#/login"}">${t(getToken() ? "paused.go" : "do.logIn")}</a>`;
  const say = (title, text, action = again) => sayPage(ctx, { title, text, action, palette: "off", glyph: "key", shape: "cookie12", foot });
  // an answer this browser did not ask for, or one that was used
  if (!away) return say(t("continue.again.title"), t("continue.again.text"));

  const { provider, purpose, news } = away;
  const name = providerName(provider);
  const next = safeNext(away.next);
  const back = purpose === "connect" ? SIGN_IN : purpose === "delete" ? "#/delete-account" : next || "#/login";
  // whoever says no there is back where they were
  if (answer.get("error") === "access_denied") return navigate(back, { replace: true });

  const proof = { code: answer.get("code") || "", code_verifier: away.verifier };
  const failed = (message) => {
    const slot = say(t("continue.failed"), message, html`${errorBox()}<button type="button" class="btn btn--primary btn--xl btn--wide" data-door="${provider}">${t("do.tryAgain")}</button><a class="btn btn--text btn--sm" href="${back}">${t("do.back")}</a>`);
    slot.querySelector("[data-door]").addEventListener(
      "click",
      (e) => leaveBy(e.currentTarget, { purpose, next, news }, ctx.signal).catch((err) => refuse(slot.querySelector(".oops"), err)),
      { signal: ctx.signal },
    );
  };
  if (!proof.code) return failed(t("continue.noAnswer", { name }));

  if (purpose === "delete") {
    confirmWith({ provider, ...proof });
    return navigate(back, { replace: true });
  }

  markPage(ctx, html`<div class="auth"><h1 class="t-display">${t("continue.moment")}</h1>${bones(1)}</div>`, { palette: "sky", glyph: "key", shape: "cookie9", foot });
  try {
    if (purpose === "connect") {
      if (!getToken()) return navigate(`#/login?next=${enc(SIGN_IN)}`, { replace: true });
      await api(`/v1/auth/methods/${provider}`, { method: "POST", body: proof });
      if (ctx.signal.aborted) return;
      toast(t("continue.connected", { name }));
      return navigate(next || SIGN_IN, { replace: true });
    }
    const { user, token, created } = await api(`/v1/auth/providers/${provider}`, { method: "POST", body: proof });
    startSession(token, { news: newsFor(news, user.email) });
    if (!ctx.signal.aborted) navigate(next || (created ? "#/projects/new" : "#/projects"), { replace: true });
  } catch (err) {
    if (ctx.signal.aborted) return;
    if (err.code === "account_exists") {
      // an address alone joins nothing: whoever can open the account already does so once
      const { email, open } = err.details;
      const words = html`<h1 class="t-display">${t("continue.here.title")}</h1><p class="t-sub">${rich("continue.here.text", { email, name, b: (words) => html`<strong>${words}</strong>` })}</p>`;
      logInFirst(ctx, { provider, words, email, open, next, news: newsFor(news, email), foot });
    } else if (err.code === "sign_in_again") navigate(`#/connect/${provider}`, { replace: true });
    else if (err.code === "email_unverified") say(t("continue.noEmail", { name }), err.message);
    else failed(err.message);
  }
}
