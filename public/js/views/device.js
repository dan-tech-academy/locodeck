// Approve a sign-in that `locodeck login --project <slug>` started in a terminal or an AI agent.
// Shown without the app shell, like the OAuth consent screen: the user signs in inline when
// needed, enters or confirms the code, sees which project is asked for and what the key may do,
// then approves or denies. The key itself goes to the terminal that asked, never to this page.
import { api, getToken, enc } from "../api.js";
import { navigate } from "../router.js";
import { getMe, logout } from "../session.js";
import { html, nextId, timeAgo } from "../ui/dom.js";
import { icon, logoMark } from "../ui/icons.js";
import { setBusy, skeletonLines, showErrorBox } from "../ui/widgets.js";
import { authForm } from "./auth.js";

// the same alphabet and length as the server: no vowels and no digits that look like letters
const CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
const CODE_LENGTH = 8;

const SCOPES = {
  read: { label: "View this project's keys, languages and translations", icon: "eye" },
  write: { label: "Add languages, create and edit keys and translations, import files and review", icon: "pencil" },
  translate: { label: "Run machine translation", icon: "languages" },
};

// "bcdf-ghjk", "BCDF GHJK" and "BCDFGHJK" are the same code; anything else is not a code
export function normalizeCode(raw) {
  const code = String(raw || "").toUpperCase().replace(/[\s-]/g, "");
  if (code.length !== CODE_LENGTH || [...code].some((ch) => !CODE_ALPHABET.includes(ch))) return null;
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function layout(inner) {
  return html`<div class="focus-layout">
    <div class="focus-layout__brand"><span class="brand">${logoMark()}<span>locodeck</span></span></div>
    <section class="focus-card focus-card--wide consent" aria-labelledby="consent-title" aria-live="polite">${inner}</section>
    <p class="focus-foot">Instance <span class="mono">${location.host}</span>. You can revoke a key any time in its project's settings, under API keys.</p>
  </div>`;
}

function outcome(title, message, { tone = "warning", hint = "", actions = "" } = {}) {
  const glyph = { warning: "alert-triangle", success: "check-circle", neutral: "x" }[tone];
  return html`<div class="consent__problem">
    <span class="consent__problem-icon consent__problem-icon--${tone}">${icon(glyph, { size: 20 })}</span>
    <h1 class="focus-card__title" id="consent-title" tabindex="-1">${title}</h1>
    <p class="focus-card__desc">${message}</p>
    ${hint ? html`<p class="consent__hint">${hint}</p>` : ""}
    ${actions ? html`<div class="consent__actions">${actions}</div>` : ""}
  </div>`;
}

export async function render(ctx) {
  ctx.setTitle("Approve access");
  // Each state moves focus to its title (or to the field to fill in), not to a button.
  const paint = (inner, focus = "#consent-title") => {
    ctx.root.innerHTML = String(layout(inner));
    if (focus) ctx.root.querySelector(focus)?.focus({ preventScroll: true });
  };

  // Never decide inside a frame: another site could overlay or trick the buttons.
  if (window.top !== window.self) {
    paint(
      outcome("Open this page in its own window", "For your safety, access can only be approved in a full browser window.", {
        actions: html`<a class="btn btn--primary" href="${location.href}" target="_blank" rel="noopener">${icon("external-link")}<span>Open in a new window</span></a>`,
      }),
    );
    return;
  }

  const raw = ctx.query.get("code");
  const code = raw ? normalizeCode(raw) : null;
  const projectsLink = html`<a class="btn" href="#/projects">Go to projects</a>`;
  const anotherCode = html`<a class="btn" href="#/device">${icon("arrow-left")}<span>Enter another code</span></a>`;

  const switchAccount = async () => {
    await logout();
    showSignIn("login");
  };

  const showSignIn = (mode = "login") => {
    paint(
      html`<div class="consent__intro">
          <h1 class="focus-card__title" id="consent-title" tabindex="-1">${mode === "signup" ? "Create an account to continue" : "Log in to continue"}</h1>
          <p class="focus-card__desc">A terminal or AI agent asks for access to one of your projects. ${mode === "signup" ? "Create an account" : "Log in"}, then check the code before you approve anything.</p>
        </div>
        <div data-auth></div>`,
      null,
    );
    authForm(ctx.root.querySelector("[data-auth]"), {
      mode,
      signal: ctx.signal,
      onModeChange: (m) => showSignIn(m),
      onSuccess: () => start(),
    });
    ctx.root.querySelector(`input[name="${mode === "signup" ? "name" : "email"}"]`)?.focus();
  };

  const showEntry = ({ value = "", error = "" } = {}) => {
    const id = nextId("code");
    paint(
      html`<div class="consent__intro">
          <h1 class="focus-card__title" id="consent-title">Enter the code</h1>
          <p class="focus-card__desc">Type the code that <code class="inline">locodeck login</code> showed in your terminal or AI agent.</p>
        </div>
        <form class="device-entry" novalidate>
          <div class="field">
            <label class="field__label" for="${id}">Code</label>
            <input class="input input--lg device-entry__input" id="${id}" name="code" value="${value}" placeholder="XXXX-XXXX" maxlength="12" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-describedby="${id}-err" ${error ? html`aria-invalid="true"` : ""} />
            <p class="field__error" id="${id}-err" ${error ? "" : "hidden"}>${error}</p>
          </div>
          <button type="submit" class="btn btn--primary btn--lg btn--block">Continue</button>
        </form>`,
      `#${id}`,
    );
    const form = ctx.root.querySelector("form");
    const input = form.querySelector("input");
    const errorEl = form.querySelector(".field__error");
    form.addEventListener(
      "submit",
      (e) => {
        e.preventDefault();
        const next = normalizeCode(input.value);
        if (!next) {
          errorEl.textContent = "Enter the 8 letters of the code, such as BCDF-GHJK.";
          errorEl.hidden = false;
          input.setAttribute("aria-invalid", "true");
          input.focus();
          return;
        }
        navigate(`#/device?code=${next}`);
      },
      { signal: ctx.signal },
    );
    input.addEventListener(
      "input",
      () => {
        if (errorEl.hidden) return;
        errorEl.hidden = true;
        input.removeAttribute("aria-invalid");
      },
      { signal: ctx.signal },
    );
  };

  const showGone = () =>
    paint(
      outcome("This code is no longer valid", "It expired, was already used, or was typed wrong. Start again in your terminal or agent to get a new code.", {
        actions: anotherCode,
      }),
    );

  const showDecided = (req) =>
    paint(
      req.status === "approved"
        ? outcome("This request is already approved", "Go back to your terminal or agent to finish signing in.", {
            tone: "success",
            hint: "To stop it, revoke its key in the project's settings, under API keys.",
            actions: projectsLink,
          })
        : outcome("This request was denied", "Nothing was shared. To try again, start a new sign-in in your terminal or agent.", {
            tone: "neutral",
            actions: anotherCode,
          }),
    );

  const showNoAccess = (req, me) => {
    paint(
      outcome(
        "This account cannot approve this request",
        html`The request is for the project <span class="mono">${req.requested_project}</span>, and ${me?.email ? html`<span class="mono">${me.email}</span>` : "this account"} cannot work in a project with that slug.`,
        {
          hint: "The project's owner can approve access to it, and so can a member of the owner's team who works in it, unless their access is paused. Log in with such an account, or check the project slug in the command your agent ran.",
          actions: html`<button type="button" class="btn btn--primary" data-action="switch">${icon("user")}<span>Use another account</span></button>${projectsLink}`,
        },
      ),
    );
    ctx.root.querySelector('[data-action="switch"]').addEventListener("click", switchAccount, { signal: ctx.signal });
  };

  const showRequest = (req, me) => {
    const descId = nextId("ddesc");
    const hintId = nextId("dhint");
    const project = req.project;
    const scopes = req.scopes?.length ? req.scopes : ["read"];
    paint(html`<div class="consent__parties" aria-hidden="true">
        <span class="consent__app">${icon("terminal", { size: 20 })}</span>
        <span class="consent__link">${icon("arrow-left")}${icon("arrow-right")}</span>
        ${logoMark("consent__mark")}
      </div>
      <h1 class="focus-card__title consent__title" id="consent-title" tabindex="-1"><span class="consent__name">${req.client_name}</span> wants access to <span class="consent__name">${project.name}</span></h1>
      <p class="consent__who" id="${descId}"><span class="badge badge--warning">Unverified</span><span>The name was supplied by the program that asked.</span></p>
      <div class="device-code">
        <span class="consent__label">Code</span>
        <span class="device-code__value">${req.user_code}</span>
        <span class="device-code__hint" id="${hintId}">Check that your terminal or agent shows this same code.</span>
      </div>
      <div class="consent__block">
        <h2 class="consent__label">It gets an API key for this project that can</h2>
        <ul class="consent__scopes">${scopes.map((s) => {
          const sc = SCOPES[s] || { label: s, icon: "check" };
          return html`<li>${icon(sc.icon)}<span>${sc.label}</span><code class="inline">${s}</code></li>`;
        })}</ul>
        <p class="consent__note">It cannot ${scopes.includes("translate") ? "" : "run machine translation, "}reach your other projects or change your account. The key works until you revoke it.</p>
      </div>
      <div class="consent__block consent__facts">
        <div><span class="consent__label">Project</span><span>${project.name} <span class="mono subtle">${project.slug}</span></span></div>
        <div><span class="consent__label">Signed in as</span><span class="consent__account"><span class="truncate">${me?.email || "your account"}</span><button type="button" class="link-button" data-action="switch">Use another account</button></span></div>
        <div><span class="consent__label">Request expires</span>${timeAgo(req.expires_at)}</div>
      </div>
      <div class="callout callout--warning">${icon("alert-triangle")}<div class="callout__body">
        <span class="callout__title">Did you start this?</span>
        <span>Approve only if you just ran <code class="inline">locodeck login</code> in your own terminal or AI agent. Never approve a code that someone sent you.</span>
      </div></div>
      <div class="callout callout--danger" role="alert" data-error hidden>${icon("alert-circle")}<div class="callout__body"></div></div>
      <div class="consent__actions">
        <button type="button" class="btn btn--lg" data-action="deny">Deny</button>
        <button type="button" class="btn btn--primary btn--lg" data-action="approve" aria-describedby="${descId} ${hintId}">Approve</button>
      </div>`);
    // The title has focus, not the Approve button, so a stray Enter cannot approve the request.
    const errorBox = ctx.root.querySelector("[data-error]");
    const approve = ctx.root.querySelector('[data-action="approve"]');
    const deny = ctx.root.querySelector('[data-action="deny"]');

    const decide = async (action) => {
      const btn = action === "approve" ? approve : deny;
      errorBox.hidden = true;
      setBusy(btn, true, action === "approve" ? "Approving" : "Denying");
      (action === "approve" ? deny : approve).disabled = true;
      try {
        const res = await api(`/v1/auth/device/${enc(code)}/${action}`, { method: "POST" });
        if (ctx.signal.aborted) return;
        paint(
          res.status === "approved"
            ? outcome("Access approved", html`<span class="consent__name">${res.client_name}</span> can now finish signing in. Go back to your terminal or agent: it continues by itself and saves the key on its own machine.`, {
                tone: "success",
                hint: html`The key is named “${res.client_name}”. You can revoke it any time in the settings of ${res.project.name}, under API keys.`,
                actions: html`<a class="btn" href="#/p/${enc(res.project.slug)}">Open ${res.project.name}</a>`,
              })
            : outcome("Request denied", "Nothing was shared. The terminal or agent that asked is told the request was denied.", {
                tone: "neutral",
                actions: projectsLink,
              }),
        );
      } catch (err) {
        if (ctx.signal.aborted) return;
        if (err?.status === 401) return showSignIn("login");
        // decided meanwhile (in another tab, or the request expired): show what it is now
        if (err?.status === 409) return loadRequest();
        if (err?.status === 404) return showGone();
        setBusy(btn, false);
        approve.disabled = false;
        deny.disabled = false;
        // a plan with no room for another key in this project shows its Upgrade action here
        showErrorBox(errorBox, err || "Something went wrong. Try again.");
      }
    };
    approve.addEventListener("click", () => decide("approve"), { signal: ctx.signal });
    deny.addEventListener("click", () => decide("deny"), { signal: ctx.signal });
    ctx.root.querySelector('[data-action="switch"]').addEventListener("click", switchAccount, { signal: ctx.signal });
  };

  async function loadRequest() {
    paint(html`<h1 class="sr-only" id="consent-title">Loading the request</h1>${skeletonLines(5)}`, null);
    try {
      const [req, me] = await Promise.all([api(`/v1/auth/device/${enc(code)}`, { signal: ctx.signal }), getMe().catch(() => null)]);
      if (ctx.signal.aborted) return;
      const user = me?.user || me;
      if (req.status !== "pending") showDecided(req);
      else if (!req.project) showNoAccess(req, user);
      else showRequest(req, user);
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      if (err?.status === 401) return showSignIn("login");
      if (err?.status === 400) return showEntry({ value: raw, error: err.message });
      if (err?.status === 404) return showGone();
      paint(
        outcome(err?.status === 429 ? "Too many codes checked" : "The request could not load", err?.message || "Unknown error", {
          actions: html`<button type="button" class="btn" data-action="retry">${icon("refresh-cw")}<span>Try again</span></button>`,
        }),
      );
      ctx.root.querySelector('[data-action="retry"]').addEventListener("click", () => loadRequest(), { signal: ctx.signal });
    }
  }

  function start() {
    if (!getToken()) return showSignIn("login");
    if (!raw) return showEntry();
    if (!code) return showEntry({ value: raw, error: "That is not a sign-in code: a code is 8 letters, such as BCDF-GHJK." });
    return loadRequest();
  }

  start();
}
