// Connecting Google or GitHub takes a sign-in from the last minutes (worker/identities.ts). This page
// asks for one and takes the person to the provider right after it.
import { api } from "../api.js";
import { t } from "../i18n.js";
import { leaveFor, providerName } from "../providers.js";
import { navigate } from "../router.js";
import { html } from "../ui/dom.js";
import { authForm, legalLinks, markPage, typed } from "./auth.js";

export const SIGN_IN = "#/sign-in";

export async function render(ctx) {
  const { provider } = ctx.params;
  ctx.setTitle(t("ways.connectTo", { name: providerName(provider) }));
  const [ways, foot] = await Promise.all([api("/v1/auth/methods", { signal: ctx.signal }), legalLinks()]);
  if (ctx.signal.aborted) return;
  // signed in a moment ago, on the way here perhaps
  if (ways.can_connect) return navigate(SIGN_IN, { replace: true });
  const words = html`<h1 class="t-display">${t("connectDoor.isItYou")}</h1><p class="t-sub">${t("connectDoor.once", { name: providerName(provider) })}</p>`;
  logInFirst(ctx, { provider, words, email: ways.email, open: ways.providers.map((p) => p.provider), foot, below: html`<a class="btn btn--text btn--sm" href="${SIGN_IN}">${t("connectDoor.notNow")}</a>` });
}

// Draws the page: `words`, and the form for the account of `email`. `open` are the providers that open it:
// another one would make a new account. `next` is where it ends, and `news` whether the person ticked that on the way here.
export function logInFirst(ctx, { provider, words, email, open, next = "", news = false, foot = "", below = "" }) {
  const slot = markPage(ctx, html`<div class="auth">${words}</div><div data-join></div>${below}`, { palette: "violet", glyph: "link", shape: "clover", foot });
  typed.email = email;
  authForm(slot.querySelector("[data-join]"), {
    only: open,
    next: SIGN_IN,
    news: news && email,
    signal: ctx.signal,
    onSuccess() {
      // the sign-in page is where to try again, also for who comes back with the browser's own button
      const again = () => navigate(SIGN_IN, { replace: true });
      window.addEventListener("pageshow", (e) => e.persisted && again(), { signal: ctx.signal });
      leaveFor(provider, { purpose: "connect", next, email }).catch(again);
    },
  });
}
