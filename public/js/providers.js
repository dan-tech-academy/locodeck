// Leaving for Google or GitHub and coming back (worker/providers.ts). What was kept here before
// leaving, next to what the provider sends back, tells that this browser began the sign-in: `state` has
// to be the same, and the server hands the PKCE verifier on to the provider.
import { getAuthConfig } from "./session.js";
import { t } from "./i18n.js";
import { html } from "./ui/dom.js";
import { icon } from "./ui/icons.js";
import { setBusy } from "./ui/widgets.js";

const KEY = "locodeck_away";

const base64url = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const secret = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

// The providers this page can leave for. PKCE needs a digest, which browsers only have over https and
// on this machine.
export async function doors() {
  return window.isSecureContext ? (await getAuthConfig()).providers : [];
}

export const providerName = (id) => ({ google: "Google", github: "GitHub" })[id] || t("door.other");

// `purpose` is what coming back does: login, connect or delete (views/continue.js); `next` is where it
// leads then. `email` is the account to suggest to Google, and `news` who gets news then (newsFor in session.js).
export async function leaveFor(id, { purpose = "login", next = "", email = "", news = false } = {}) {
  const provider = (await doors()).find((p) => p.id === id);
  if (!provider) throw new Error(t("door.notHere", { name: providerName(id) }));
  const [state, verifier] = [secret(), secret()];
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const url = new URL(provider.authorize_url);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", base64url(new Uint8Array(digest)));
  url.searchParams.set("code_challenge_method", "S256");
  if (email && id === "google") url.searchParams.set("login_hint", email);
  sessionStorage.setItem(KEY, JSON.stringify({ provider: id, state, verifier, purpose, next, news }));
  location.assign(url);
}

// What was kept when this browser left, if the answer in `query` belongs to it. It is good for one
// answer: reading it takes it away.
export function comeBack(query) {
  const kept = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  try {
    const away = JSON.parse(kept);
    return away && away.state === query.get("state") && away.provider === query.get("provider") ? away : null;
  } catch {
    return null;
  }
}

// What came back to confirm a deletion waits here for that page, and a reload forgets it.
let confirmed = null;
export const confirmWith = (proof) => {
  confirmed = proof;
};
export function takeConfirmation() {
  const proof = confirmed;
  confirmed = null;
  return proof;
}

export const doorButton = (id, label = t("door.with", { name: providerName(id) }), cls = "btn--lg btn--wide") =>
  html`<button type="button" class="btn btn--door ${cls}" data-door="${id}">${icon(id)}<span>${label}</span></button>`;

// Takes the browser away from a button of that kind. Someone who comes back with the browser's own
// button finds it as it was.
export async function leaveBy(button, options, signal) {
  window.addEventListener("pageshow", (e) => e.persisted && setBusy(button, false), { signal, once: true });
  setBusy(button, true, providerName(button.dataset.door));
  try {
    await leaveFor(button.dataset.door, options);
  } catch (e) {
    setBusy(button, false);
    throw e;
  }
}
