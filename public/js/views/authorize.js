// OAuth consent for MCP clients and other apps. Shown without the app shell. The user signs
// in inline when needed, sees who is asking and for what, then allows or refuses; the server
// answers with the redirect back to the app. Remote logos are never loaded here.
import { api, getToken, enc } from "../api.js";
import { t } from "../i18n.js";
import { getMe, logout } from "../session.js";
import { answerStage, ask, askMe, askPage } from "../ui/ask.js";
import { html, hostOf, nextId } from "../ui/dom.js";
import { icon, logoMark } from "../ui/icons.js";
import { bones, chip, errorBox, refuse, setBusy, showErrorBox } from "../ui/widgets.js";
import { authForm, modeSwitch } from "./auth.js";
import { SCOPES } from "./owned.js";

export const scopeChips = (scopes) =>
  (scopes?.length ? scopes : ["read"]).map((id) => {
    const scope = SCOPES.find((s) => s.id === id);
    return chip(scope?.label || id, "lang", { icon: scope?.icon || "check" });
  });

// Never decide inside a frame: another site could overlay or trick the buttons.
export function framedPage() {
  if (window.top === window.self) return "";
  return askPage({
    palette: "amber",
    title: t("authorize.ownWindow.title"),
    body: html`<p>${t("authorize.ownWindow.text")}</p>`,
    actions: html`<a class="btn btn--lang btn--xl" href="${location.href}" target="_blank" rel="noopener">${icon("external-link")}<span>${t("do.open")}</span></a>`,
    stage: html`<span class="shape s-square">${icon("external-link")}</span>`,
    home: false,
  });
}

const meet = (glyph) => html`<span class="shape s-cookie12 is-guest">${icon(glyph)}</span><span class="shape s-square is-home">${logoMark()}</span>`;

export async function render(ctx) {
  const id = ctx.params.id;
  ctx.setTitle(t("authorize.title"));
  const framed = framedPage();
  if (framed) {
    ctx.root.innerHTML = String(framed);
    return;
  }

  const paint = (parts) => {
    ask(ctx.root, { palette: "violet", home: false, stage: meet("bot"), stageClass: "is-meet", ...parts });
    // the question takes the focus, not the button, so a stray Enter cannot allow anything
    ctx.root.querySelector("#ask-title").focus({ preventScroll: true });
  };
  const problem = (title, message, actions, answer = "no") => {
    paint({ title, body: html`<p>${message}</p>`, actions });
    answerStage(ctx.root, answer);
  };
  const home = html`<a class="btn btn--lang btn--xl" href="#/projects">${t("word.projects")}</a>`;
  // one of the reasons says itself what to do; `said` is how the API put it, before it was in the language of the page
  const gone = (err) => problem(t("authorize.tooLate"), /start again/i.test(err.said ?? err.message) ? err.message : t("authorize.connectAgain", { reason: err.message.replace(/\.$/, "") }), home);

  const showSignIn = (mode = "login") => {
    paint({
      title: t(mode === "signup" ? "authorize.firstAccount" : "authorize.firstLogIn"),
      body: html`<div data-auth></div>`,
      foot: html`<div class="row">${modeSwitch(mode)}</div>`,
    });
    authForm(ctx.root.querySelector("[data-auth]"), { mode, signal: ctx.signal, onSuccess: () => loadRequest() });
  };

  const showRequest = (req, me) => {
    const client = req.client || {};
    const verified = client.kind === "cimd";
    const domain = verified ? hostOf(client.client_id) : client.uri ? hostOf(client.uri) : "";
    const name = client.name || domain || t("authorize.anApp");
    const whoId = nextId("who");
    paint({
      title: t("authorize.ask", { name }),
      body: html`<div class="chips">${scopeChips(req.scopes)}</div>
        <div class="chips" id="${whoId}">
          ${verified ? chip(domain, "good", { icon: "shield-check" }) : chip(domain ? t("authorize.unverifiedSays", { domain }) : t("authorize.unverified"), "warn", { icon: "alert-triangle" })}
          ${chip(t("authorize.allProjects"))}
          ${chip(t("authorize.backTo", { host: req.redirect_host || hostOf(req.redirect_uri) }))}
        </div>
        ${errorBox()}`,
      actions: html`<button type="button" class="btn btn--lang btn--xl" data-action="approve" aria-describedby="${whoId}">${t("authorize.allow")}</button><button type="button" class="btn btn--text btn--xl" data-action="deny">${t("authorize.dontAllow")}</button>`,
      foot: askMe(me),
    });
    const errorEl = ctx.root.querySelector(".oops");
    const allow = ctx.root.querySelector('[data-action="approve"]');
    const deny = ctx.root.querySelector('[data-action="deny"]');

    const decide = async (action) => {
      const yes = action === "approve";
      const btn = yes ? allow : deny;
      showErrorBox(errorEl, null);
      setBusy(btn, true, t(yes ? "authorize.allowing" : "doing.closing"));
      (yes ? deny : allow).disabled = true;
      try {
        const res = await api(`/v1/oauth/requests/${enc(id)}/${action}`, { method: "POST" });
        const target = res?.redirect_to;
        if (!target) throw new Error(t("authorize.nowhere"));
        problem(t(yes ? "authorize.in" : "authorize.out"), yes ? t("authorize.takingBack", { name }) : t("authorize.nothingShared"), html`<a class="btn btn--lang btn--xl" href="${target}"><span>${t("authorize.backTo", { host: req.redirect_host || hostOf(target) })}</span>${icon("arrow-right")}</a>`, yes ? "yes" : "no");
        window.location.assign(target);
      } catch (err) {
        if (err?.status === 404) return gone(err);
        setBusy(btn, false);
        allow.disabled = false;
        deny.disabled = false;
        refuse(errorEl, err);
      }
    };
    allow.addEventListener("click", () => decide("approve"), { signal: ctx.signal });
    deny.addEventListener("click", () => decide("deny"), { signal: ctx.signal });
  };

  async function loadRequest() {
    if (!getToken()) return showSignIn("login");
    // a button that is busy says so already
    if (!ctx.root.querySelector("[data-busy]")) paint({ title: html`<span class="sr-only">${t("doing.loading")}</span>`, body: bones(3) });
    try {
      const [req, me] = await Promise.all([api(`/v1/oauth/requests/${enc(id)}`, { signal: ctx.signal }), getMe().catch(() => null)]);
      if (!ctx.signal.aborted) showRequest(req, me);
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      if (err?.status === 401) return showSignIn("login");
      if (err?.status === 404) return gone(err);
      problem(t("oops.load"), err?.message || t("oops.unknown"), html`<button type="button" class="btn btn--lang btn--xl" data-action="retry">${icon("refresh-cw")}<span>${t("do.tryAgain")}</span></button>`);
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
