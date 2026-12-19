// OAuth consent for MCP clients and other apps. Shown without the app shell. The user signs
// in inline when needed, reviews who is asking and for what, then allows or denies; the
// server answers with the redirect back to the app. Remote logos are never loaded here.
import { api, getToken, enc } from "../api.js";
import { getMe, logout } from "../session.js";
import { html, initials, hostOf, nextId } from "../ui/dom.js";
import { icon, logoMark } from "../ui/icons.js";
import { setBusy, skeletonLines } from "../ui/widgets.js";
import { authForm } from "./auth.js";

const SCOPES = {
  read: { label: "View your projects, keys and translations", icon: "eye" },
  write: { label: "Create and edit keys and translations, import files and review", icon: "pencil" },
  translate: { label: "Run machine translation", icon: "languages" },
};

function layout(inner) {
  return html`<div class="focus-layout">
    <div class="focus-layout__brand"><span class="brand">${logoMark()}<span>locodeck</span></span></div>
    <section class="focus-card focus-card--wide consent" aria-labelledby="consent-title" aria-live="polite">${inner}</section>
    <p class="focus-foot">Instance <span class="mono">${location.host}</span>. You can disconnect apps any time in Developers, Connected apps.</p>
  </div>`;
}

function problem(title, message, { hint = "", action = "" } = {}) {
  return html`<div class="consent__problem">
    <span class="consent__problem-icon">${icon("alert-triangle", { size: 20 })}</span>
    <h1 class="focus-card__title" id="consent-title">${title}</h1>
    <p class="focus-card__desc">${message}</p>
    ${hint ? html`<p class="consent__hint">${hint}</p>` : ""}
    ${action ? html`<div class="consent__actions">${action}</div>` : ""}
  </div>`;
}

export async function render(ctx) {
  const id = ctx.params.id;
  ctx.setTitle("Authorize app");

  // Never decide inside a frame: another site could overlay or trick the buttons.
  if (window.top !== window.self) {
    ctx.root.innerHTML = String(
      layout(
        problem("Open this page in its own window", "For your safety, access can only be approved in a full browser window.", {
          action: html`<a class="btn btn--primary" href="${location.href}" target="_blank" rel="noopener">${icon("external-link")}<span>Open in a new window</span></a>`,
        }),
      ),
    );
    return;
  }

  const showSignIn = (mode = "login") => {
    ctx.root.innerHTML = String(
      layout(html`<div class="consent__intro">
          <h1 class="focus-card__title" id="consent-title">${mode === "signup" ? "Create an account to continue" : "Log in to continue"}</h1>
          <p class="focus-card__desc">An app wants to connect to your locodeck account. ${mode === "signup" ? "Create an account" : "Log in"}, then review what it asks for before anything is shared.</p>
        </div>
        <div data-auth></div>`),
    );
    authForm(ctx.root.querySelector("[data-auth]"), {
      mode,
      signal: ctx.signal,
      onModeChange: (m) => showSignIn(m),
      onSuccess: () => loadRequest(),
    });
    ctx.root.querySelector(`input[name="${mode === "signup" ? "name" : "email"}"]`)?.focus();
  };

  const showRequest = (req, me) => {
    const client = req.client || {};
    const verified = client.kind === "cimd";
    const domain = verified ? hostOf(client.client_id) : client.uri ? hostOf(client.uri) : "";
    const name = client.name || domain || "An app";
    const scopes = req.scopes?.length ? req.scopes : ["read"];
    const descId = nextId("cdesc");
    ctx.root.innerHTML = String(
      layout(html`<div class="consent__parties" aria-hidden="true">
          <span class="consent__app">${initials(name)}</span>
          <span class="consent__link">${icon("arrow-left")}${icon("arrow-right")}</span>
          ${logoMark("consent__mark")}
        </div>
        <h1 class="focus-card__title consent__title" id="consent-title" tabindex="-1"><span class="consent__name">${name}</span> wants to access your locodeck account</h1>
        <p class="consent__who" id="${descId}">
          ${verified
            ? html`<span class="badge badge--success">${icon("shield-check", { size: 12 })}Verified domain</span> <span class="mono">${domain}</span>`
            : html`<span class="badge badge--warning">Unverified app</span> <span>The name was supplied by the app itself.${domain ? html` It says it is from <span class="mono">${domain}</span>.` : ""}</span>`}
        </p>
        <div class="consent__block">
          <h2 class="consent__label">It will be able to</h2>
          <ul class="consent__scopes">${scopes.map((s) => {
            const sc = SCOPES[s] || { label: s, icon: "check" };
            return html`<li>${icon(sc.icon)}<span>${sc.label}</span><code class="inline">${s}</code></li>`;
          })}</ul>
          <p class="consent__note">Access applies to every project in your account and lasts until you disconnect the app.</p>
        </div>
        <div class="consent__block consent__facts">
          <div><span class="consent__label">Returns to</span><span class="mono">${req.redirect_host || hostOf(req.redirect_uri)}</span></div>
          <div><span class="consent__label">Signed in as</span><span class="consent__account"><span class="truncate">${me?.email || "your account"}</span><button type="button" class="link-button" data-action="switch">Use another account</button></span></div>
        </div>
        <div class="callout callout--danger" role="alert" data-error hidden>${icon("alert-circle")}<div class="callout__body"></div></div>
        <div class="consent__actions">
          <button type="button" class="btn btn--lg" data-action="deny">Deny</button>
          <button type="button" class="btn btn--primary btn--lg" data-action="allow" aria-describedby="${descId}">Allow access</button>
        </div>`),
    );
    const errorBox = ctx.root.querySelector("[data-error]");
    const allow = ctx.root.querySelector('[data-action="allow"]');
    const deny = ctx.root.querySelector('[data-action="deny"]');
    // Focus the request, not the Allow button, so a stray Enter cannot approve it.
    ctx.root.querySelector("#consent-title").focus({ preventScroll: true });

    const decide = async (action) => {
      const btn = action === "approve" ? allow : deny;
      errorBox.hidden = true;
      setBusy(btn, true, action === "approve" ? "Allowing" : "Denying");
      (action === "approve" ? deny : allow).disabled = true;
      try {
        const res = await api(`/v1/oauth/requests/${enc(id)}/${action}`, { method: "POST" });
        const target = res?.redirect_to;
        if (!target) throw new Error("The server did not say where to go next.");
        const host = req.redirect_host || hostOf(target);
        ctx.root.innerHTML = String(
          layout(html`<div class="consent__done">
            <span class="spinner" aria-hidden="true"></span>
            <h1 class="focus-card__title" id="consent-title">${action === "approve" ? `Redirecting to ${host}` : `Returning to ${host}`}</h1>
            <p class="focus-card__desc">${action === "approve" ? `${name} now has access. ` : "Nothing was shared. "}If nothing happens, use the link below, then close this window.</p>
            <a class="btn" href="${target}">${icon("arrow-right")}<span>Continue to ${host}</span></a>
          </div>`),
        );
        window.location.assign(target);
      } catch (err) {
        if (err?.status === 404) {
          ctx.root.innerHTML = String(
            layout(
              problem("This request is no longer valid", err.message, {
                hint: /start again/i.test(err.message) ? "" : "Go back to the app and connect again.",
                action: html`<a class="btn" href="#/projects">Go to locodeck</a>`,
              }),
            ),
          );
          return;
        }
        setBusy(btn, false);
        allow.disabled = false;
        deny.disabled = false;
        errorBox.querySelector(".callout__body").textContent = err?.message || "Something went wrong. Try again.";
        errorBox.hidden = false;
      }
    };
    allow.addEventListener("click", () => decide("approve"), { signal: ctx.signal });
    deny.addEventListener("click", () => decide("deny"), { signal: ctx.signal });
    ctx.root.querySelector('[data-action="switch"]').addEventListener(
      "click",
      async () => {
        await logout();
        showSignIn("login");
      },
      { signal: ctx.signal },
    );
  };

  async function loadRequest() {
    if (!getToken()) {
      showSignIn("login");
      return;
    }
    ctx.root.innerHTML = String(layout(html`<h1 class="sr-only" id="consent-title">Loading the request</h1>${skeletonLines(5)}`));
    try {
      const [req, me] = await Promise.all([api(`/v1/oauth/requests/${enc(id)}`, { signal: ctx.signal }), getMe().catch(() => null)]);
      if (ctx.signal.aborted) return;
      showRequest(req, me?.user || me);
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      if (err?.status === 401) {
        showSignIn("login");
        return;
      }
      if (err?.status === 404) {
        ctx.root.innerHTML = String(
          layout(
            problem("This request is no longer valid", err.message, {
              hint: /start again/i.test(err.message) ? "" : "Go back to the app and connect again.",
              action: html`<a class="btn" href="#/projects">Go to locodeck</a>`,
            }),
          ),
        );
        return;
      }
      ctx.root.innerHTML = String(
        layout(
          problem("The request could not load", err?.message || "Unknown error", {
            action: html`<button type="button" class="btn" data-action="retry">${icon("refresh-cw")}<span>Try again</span></button>`,
          }),
        ),
      );
    }
  }

  await loadRequest();
}
