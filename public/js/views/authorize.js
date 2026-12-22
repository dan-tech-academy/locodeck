// OAuth consent for MCP clients and other apps. Shown without the app shell. The user signs
// in inline when needed, sees who is asking and for what, then allows or refuses; the server
// answers with the redirect back to the app. Remote logos are never loaded here.
import { api, getToken, enc } from "../api.js";
import { getMe, logout } from "../session.js";
import { answerStage, askMe, askPage } from "../ui/ask.js";
import { html, hostOf, nextId } from "../ui/dom.js";
import { icon, logoMark } from "../ui/icons.js";
import { bones, chip, errorBox, setBusy, showErrorBox } from "../ui/widgets.js";
import { authForm, modeSwitch } from "./auth.js";

const SCOPES = {
  read: { label: "Read", icon: "eye" },
  write: { label: "Write", icon: "pencil" },
  translate: { label: "Translate", icon: "sparkle" },
};
export const scopeChips = (scopes) =>
  (scopes?.length ? scopes : ["read"]).map((s) => chip(SCOPES[s]?.label || s, "lang", { icon: SCOPES[s]?.icon || "check" }));

// Never decide inside a frame: another site could overlay or trick the buttons.
export function framedPage() {
  if (window.top === window.self) return "";
  return askPage({
    palette: "amber",
    title: "Open this in its own window.",
    body: html`<p>Access is only given in a full browser window.</p>`,
    actions: html`<a class="btn btn--lang btn--xl" href="${location.href}" target="_blank" rel="noopener">${icon("external-link")}<span>Open</span></a>`,
    stage: html`<span class="shape s-square">${icon("external-link")}</span>`,
    home: false,
  });
}

const meet = (glyph) => html`<span class="shape s-cookie12 is-guest">${icon(glyph)}</span><span class="shape s-square is-home">${logoMark()}</span>`;

export async function render(ctx) {
  const id = ctx.params.id;
  ctx.setTitle("Let an app in");
  const framed = framedPage();
  if (framed) {
    ctx.root.innerHTML = String(framed);
    return;
  }

  const paint = (parts) => {
    ctx.root.innerHTML = String(askPage({ palette: "violet", home: false, stage: meet("bot"), stageClass: "is-meet", ...parts }));
    // the question takes the focus, not the button, so a stray Enter cannot allow anything
    ctx.root.querySelector("#ask-title").focus({ preventScroll: true });
  };
  const problem = (title, message, actions, answer = "no") => {
    paint({ title, body: html`<p>${message}</p>`, actions });
    answerStage(ctx.root, answer);
  };
  const home = html`<a class="btn btn--lang btn--xl" href="#/projects">Projects</a>`;
  const gone = (err) => problem("Too late.", /start again/i.test(err.message) ? err.message : `${err.message} Go back to the app and connect again.`, home);

  const showSignIn = (mode = "login") => {
    paint({
      title: mode === "signup" ? "First, an account." : "First, log in.",
      body: html`<div data-auth></div>`,
      foot: html`<div class="row">${modeSwitch(mode)}</div>`,
    });
    authForm(ctx.root.querySelector("[data-auth]"), { mode, signal: ctx.signal, onSuccess: () => loadRequest() });
    ctx.root.querySelector(`input[name="${mode === "signup" ? "name" : "email"}"]`).focus({ preventScroll: true });
  };

  const showRequest = (req, me) => {
    const client = req.client || {};
    const verified = client.kind === "cimd";
    const domain = verified ? hostOf(client.client_id) : client.uri ? hostOf(client.uri) : "";
    const name = client.name || domain || "An app";
    const whoId = nextId("who");
    paint({
      title: html`Let ${name} in?`,
      body: html`<div class="chips">${scopeChips(req.scopes)}</div>
        <div class="chips" id="${whoId}">
          ${verified ? chip(domain, "good", { icon: "shield-check" }) : chip(domain ? `Unverified, says it is ${domain}` : "Unverified app", "warn", { icon: "alert-triangle" })}
          ${chip("All your projects")}
          ${chip(`Back to ${req.redirect_host || hostOf(req.redirect_uri)}`)}
        </div>
        ${errorBox()}`,
      actions: html`<button type="button" class="btn btn--lang btn--xl" data-action="approve" aria-describedby="${whoId}">Allow</button><button type="button" class="btn btn--text btn--xl" data-action="deny">Don’t allow</button>`,
      foot: askMe(me),
    });
    const errorEl = ctx.root.querySelector(".oops");
    const allow = ctx.root.querySelector('[data-action="approve"]');
    const deny = ctx.root.querySelector('[data-action="deny"]');

    const decide = async (action) => {
      const yes = action === "approve";
      const btn = yes ? allow : deny;
      showErrorBox(errorEl, null);
      setBusy(btn, true, yes ? "Allowing" : "Closing");
      (yes ? deny : allow).disabled = true;
      try {
        const res = await api(`/v1/oauth/requests/${enc(id)}/${action}`, { method: "POST" });
        const target = res?.redirect_to;
        if (!target) throw new Error("The server did not say where to go next.");
        problem(yes ? "It’s in." : "Kept out.", yes ? `Taking you back to ${name}.` : "Nothing was shared.", html`<a class="btn btn--lang btn--xl" href="${target}"><span>Back to ${req.redirect_host || hostOf(target)}</span>${icon("arrow-right")}</a>`, yes ? "yes" : "no");
        window.location.assign(target);
      } catch (err) {
        if (err?.status === 404) return gone(err);
        setBusy(btn, false);
        allow.disabled = false;
        deny.disabled = false;
        showErrorBox(errorEl, err);
      }
    };
    allow.addEventListener("click", () => decide("approve"), { signal: ctx.signal });
    deny.addEventListener("click", () => decide("deny"), { signal: ctx.signal });
  };

  async function loadRequest() {
    if (!getToken()) return showSignIn("login");
    paint({ title: html`<span class="sr-only">Loading</span>`, body: bones(3) });
    try {
      const [req, me] = await Promise.all([api(`/v1/oauth/requests/${enc(id)}`, { signal: ctx.signal }), getMe().catch(() => null)]);
      if (!ctx.signal.aborted) showRequest(req, me);
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      if (err?.status === 401) return showSignIn("login");
      if (err?.status === 404) return gone(err);
      problem("Didn’t load", err?.message || "Unknown error", html`<button type="button" class="btn btn--lang btn--xl" data-action="retry">${icon("refresh-cw")}<span>Try again</span></button>`);
    }
  }

  ctx.root.addEventListener(
    "click",
    async (e) => {
      const mode = e.target.closest?.("[data-mode]");
      if (mode) return showSignIn(mode.dataset.mode);
      if (e.target.closest?.('[data-action="switch"]')) {
        await logout();
        showSignIn("login");
      }
    },
    { signal: ctx.signal },
  );
  await loadRequest();
}
