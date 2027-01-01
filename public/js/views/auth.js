// Sign up and log in: with a password, a code by email, Google or GitHub, as far as the instance has
// them. authForm() is also what the pages another program opened (consent, device code) show to
// someone who is signed out.
import { api } from "../api.js";
import { t } from "../i18n.js";
import { doorButton, doors, leaveBy } from "../providers.js";
import { currentHash, navigate, safeNext } from "../router.js";
import { getAuthConfig, newsFor, startSession } from "../session.js";
import { brand } from "../site.js";
import { isDark } from "../theme.js";
import { langLine } from "../ui/ask.js";
import { html, nextId, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { enter, replace, shake } from "../ui/motion.js";
import { errorBox, refuse, setBusy, showErrorBox } from "../ui/widgets.js";
import { askForCode, codeStep, forgetCode, keepCode, keptCode } from "./email-code.js";

export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const MIN_PASSWORD = 8;

// The address last typed into one of the account forms, so the next one starts with it: "Forgot
// password?" and a change from sign up to log in keep it. So do the choice of a code over a password, and the
// box for news.
export const typed = { email: "", byCode: false, news: false };

// ---------- Turnstile on the sign-up form ----------
// Instances that set TURNSTILE_SITE_KEY and TURNSTILE_SECRET ask for a Cloudflare Turnstile check
// at sign-up; GET /v1/auth/config gives the site key, or null. The widget is rendered explicitly so
// it can be reset after every attempt: a token is good for one sign-up only.

const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=locodeckTurnstileLoaded";
let scriptRequest = null;
function turnstileApi() {
  scriptRequest ??= new Promise((resolve, reject) => {
    if (window.turnstile) return resolve(window.turnstile);
    window.locodeckTurnstileLoaded = () => resolve(window.turnstile);
    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.onerror = () => {
      scriptRequest = null;
      script.remove();
      reject(new Error(t("auth.check.failed")));
    };
    document.head.append(script);
  });
  return scriptRequest;
}

function browserCheck(slot, signal) {
  let turnstile = null;
  let widgetId = null;
  let loadError = "";
  const ready = (async () => {
    const { turnstile_site_key: siteKey } = await getAuthConfig();
    if (!siteKey || signal?.aborted) return;
    slot.hidden = false;
    try {
      turnstile = await turnstileApi();
    } catch (e) {
      loadError = e.message;
      return;
    }
    if (signal?.aborted || !slot.isConnected) return;
    widgetId = turnstile.render(slot, { sitekey: siteKey, action: "signup", theme: isDark() ? "dark" : "light", size: "flexible" });
    signal?.addEventListener("abort", () => turnstile.remove(widgetId), { once: true });
  })();
  return {
    ready,
    // what to send: { token } when solved, { error } when it is needed and missing, {} without a check
    async response() {
      await ready;
      if (loadError) return { error: loadError };
      if (widgetId === null) return {};
      const token = turnstile.getResponse(widgetId);
      return token ? { token } : { error: t("auth.check.first") };
    },
    reset() {
      if (widgetId === null || !slot.isConnected) return;
      try {
        turnstile.reset(widgetId);
      } catch {
        /* the widget is gone with its form */
      }
    },
  };
}

// ---------- fields the account forms share ----------

export function emailField(value = "") {
  return html`<label class="field"><span class="field__label">${t("word.email")}</span><input name="email" type="email" value="${value}" autocomplete="email" inputmode="email" spellcheck="false" autocapitalize="off" required /></label>`;
}

// A password with an eye to read it back. `fresh` is a new one, which shows how many letters are
// still to go; an input event anywhere in the form keeps both up to date (wirePassword).
export function passwordField({ label = t("word.password"), fresh = false } = {}) {
  const id = nextId("pw");
  return html`<div class="field field--row"><label for="${id}">${label}</label><input id="${id}" name="password" type="password" autocomplete="${fresh ? "new-password" : "current-password"}" ${fresh ? html`aria-describedby="${id}-left"` : ""} required /><button type="button" class="btn btn--text btn--icon" data-reveal aria-label="${t("auth.showPassword")}" aria-pressed="false">${icon("eye")}</button></div>
    ${fresh ? html`<div class="pips">${PIPS.map((p) => html`<span class="shape ${p}" aria-hidden="true"></span>`)}<b class="num" id="${id}-left" data-left>${t("auth.lettersLeft", { n: MIN_PASSWORD })}</b></div>` : ""}`;
}
const PIPS = ["s-cookie9 l-coral", "s-flower l-pink", "s-sunny l-amber", "s-clover l-lime", "s-pentagon l-sky", "s-cookie6 l-mint", "s-gem l-violet", "s-square l-peri"];

export function wirePassword(form, signal) {
  const input = form.querySelector('[name="password"]');
  const eye = form.querySelector("[data-reveal]");
  const pips = form.querySelectorAll(".pips .shape");
  const left = form.querySelector("[data-left]");
  eye.addEventListener(
    "click",
    () => {
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      eye.setAttribute("aria-pressed", String(show));
      eye.setAttribute("aria-label", t(show ? "auth.hidePassword" : "auth.showPassword"));
      eye.innerHTML = String(icon(show ? "eye-off" : "eye"));
    },
    { signal },
  );
  const count = () => {
    const n = Math.min(input.value.length, MIN_PASSWORD);
    pips.forEach((p, i) => p.classList.toggle("is-on", i < n));
    if (left) left.textContent = n < MIN_PASSWORD ? t("auth.lettersLeft", { n: MIN_PASSWORD - n }) : t("auth.longEnough");
  };
  input.addEventListener("input", count, { signal });
  count();
  return input;
}

// Marks an input and says why under it; no message clears both.
export function markField(form, input, message) {
  const box = form.querySelector(`[data-error="${input.name}"]`);
  if (message) input.setAttribute("aria-invalid", "true");
  else input.removeAttribute("aria-invalid");
  showErrorBox(box, message || null);
  if (message) shake(input.closest(".field"));
  return !message;
}
export const fieldError = (name) => errorBox({ attrs: `data-error="${name}"` });
export const emailProblem = (value) => (EMAIL_RE.test(value.trim()) ? "" : t("auth.badEmail"));
export const newPasswordProblem = (value) => (value.length >= MIN_PASSWORD ? "" : t("auth.tooShort"));

// Whether the account gets news. Nobody may be written to without having asked for it, so it is empty at first.
const newsBox = (on) =>
  html`<label class="tick-line" data-news hidden><span class="tick"><input class="sr-only" type="checkbox" ${on ? "checked" : ""} /><span class="tick__box">${icon("check")}</span></span><span>${t("auth.news")}</span></label>`;

// ---------- the form ----------

// Draws the form into `container` and puts the cursor into it. `title` stands above it, unless the page
// around it has one. `next` is where Google and GitHub lead afterwards, and `only` the ones of
// them to offer, if not all. `news` is the address that gets news, when a sign-up with a tick led to this log-in.
// `onSuccess` gets the new session, which is stored by then.
export function authForm(container, { mode = "login", title = "", next = currentHash(), only = null, news = false, onSuccess, onName = null, signal }) {
  const isNew = mode === "signup";
  const heading = (text) => (title ? html`<h1 class="t-display">${text}</h1>` : html`<h2 class="t-head">${text}</h2>`);
  // The log-in has no box. A tick of the sign-up form is not meant for it, nor for whoever signs up next.
  if (!isNew) typed.news = false;
  const ticked = () => (isNew ? typed.news : news);
  const done = (session) => {
    startSession(session.token, { news: newsFor(ticked(), session.user.email) });
    forgetCode();
    // the next person on this computer starts with an empty form
    Object.assign(typed, { email: "", byCode: false, news: false });
    onSuccess?.(session);
  };
  let drawn = null;
  // everything of one drawing goes with it, the browser check above all
  const fresh = () => {
    drawn?.abort();
    drawn = new AbortController();
    signal.addEventListener("abort", () => drawn.abort(), { once: true, signal: drawn.signal });
    return drawn.signal;
  };
  const waitForCode = (asked) =>
    codeStep(container, { asked, heading, signal: fresh(), onSession: done, onBack: (message) => drawForm({ message }) });

  function drawForm({ message = "", name: nameNow = "" } = {}) {
    const now = fresh();
    const byCode = typed.byCode;
    const markup = html`<form class="auth" novalidate>
      ${title ? heading(title) : ""}
      <div class="doors" data-doors hidden></div>
      ${isNew ? html`<label class="field"><span class="field__label">${t("word.name")}</span><input name="name" value="${nameNow}" autocomplete="name" maxlength="100" /></label>` : ""}
      ${emailField(typed.email)}${fieldError("email")}
      ${byCode ? "" : html`${passwordField({ fresh: isNew })}${fieldError("password")}`}
      <div class="auth__other"><button type="button" class="btn btn--text btn--sm" data-by hidden>${t(byCode ? "auth.byPassword" : "auth.byCode")}</button>${isNew || byCode ? "" : html`<a class="btn btn--text btn--sm" href="#/forgot" data-forgot hidden>${t("auth.forgot")}</a>`}</div>
      ${isNew ? html`${newsBox(typed.news)}<div class="auth__check" data-turnstile hidden></div>` : ""}
      ${errorBox({ attrs: "data-form-error" })}
      <button type="submit" class="btn btn--primary btn--xl btn--wide">${byCode ? t("auth.sendCode") : t(isNew ? "auth.create" : "do.logIn")}</button>
    </form>`;
    replace(container, () => setHtml(container, markup));

    const form = container.querySelector("form");
    const formError = form.querySelector("[data-form-error]");
    const submit = form.querySelector('[type="submit"]');
    const name = form.querySelector('[name="name"]');
    const email = form.querySelector('[name="email"]');
    const box = form.querySelector("[data-news]");
    const password = byCode ? null : wirePassword(form, now);
    const check = isNew ? browserCheck(form.querySelector("[data-turnstile]"), now) : null;
    const passwordProblem = () => (isNew ? newPasswordProblem(password.value) : password.value ? "" : t("auth.needPassword"));
    if (message) showErrorBox(formError, message);

    getAuthConfig().then((config) => {
      if (now.aborted) return;
      const forgot = form.querySelector("[data-forgot]");
      if (forgot) forgot.hidden = !config.password_reset;
      form.querySelector("[data-by]").hidden = !config.email_code;
      if (box) box.hidden = !config.guide_emails;
    });
    const ways = form.querySelector("[data-doors]");
    doors().then((all) => {
      const open = all.filter((p) => !only || only.includes(p.id));
      if (now.aborted || !open.length) return;
      ways.innerHTML = open.map((p) => String(doorButton(p.id))).join("");
      ways.hidden = false;
    });
    ways.addEventListener(
      "click",
      (e) => {
        const door = e.target.closest("[data-door]");
        if (door) leaveBy(door, { next, news: ticked() }, now).catch((err) => refuse(formError, err));
      },
      { signal: now },
    );
    form.querySelector("[data-by]").addEventListener(
      "click",
      () => {
        typed.byCode = !byCode;
        drawForm({ name: name?.value });
      },
      { signal: now },
    );
    // A code from before may still be the one that is typed in. A tick is for the address beside it only, and one
    // taken back counts for no address.
    const keepNews = (address = typed.email) => {
      const asked = keptCode(mode);
      if (!asked) return;
      const wanted = newsFor(ticked(), asked.email);
      if (!wanted || newsFor(address, asked.email)) keepCode({ ...asked, news: wanted });
    };
    box?.addEventListener(
      "change",
      (e) => {
        typed.news = e.target.checked;
        keepNews();
      },
      { signal: now },
    );
    name?.addEventListener("input", () => onName?.(name.value.trim()), { signal: now });
    email.addEventListener(
      "input",
      () => {
        typed.email = email.value.trim();
        markField(form, email, "");
      },
      { signal: now },
    );
    password?.addEventListener("input", () => markField(form, password, ""), { signal: now });

    form.addEventListener(
      "submit",
      async (e) => {
        e.preventDefault();
        if (submit.dataset.busy) return;
        showErrorBox(formError, null);
        const okEmail = markField(form, email, emailProblem(email.value));
        const okPassword = byCode || markField(form, password, passwordProblem());
        if (!okEmail || !okPassword) {
          (okEmail ? password : email).focus();
          return;
        }
        setBusy(submit, true, byCode ? t("doing.sending") : t(isNew ? "auth.creating" : "auth.loggingIn"));
        let sent = false;
        let isIn = false;
        try {
          const body = { email: email.value.trim() };
          if (isNew) body.name = name.value.trim();
          const proof = check ? await check.response() : {};
          if (proof.error) return refuse(formError, proof.error);
          if (proof.token) body.turnstile_token = proof.token;
          sent = true;
          if (byCode) {
            const asked = await askForCode(isNew ? { ...body, signup: true } : body, mode);
            keepNews(body.email);
            if (!now.aborted) waitForCode(asked);
            return;
          }
          body.password = password.value;
          const session = await api(`/v1/auth/${isNew ? "signup" : "login"}`, { method: "POST", body });
          isIn = true;
          done(session);
        } catch (err) {
          if (now.aborted) return;
          if (err.status === 409) {
            markField(form, email, t("auth.taken"));
            email.focus();
          } else if (password && (err.status === 401 || err.details?.field === "password")) {
            markField(form, password, err.status === 401 ? t("auth.wrong") : err.message);
            password.focus();
            password.select();
          } else if (err.details?.field === "email") {
            markField(form, email, err.message);
            email.focus();
          } else refuse(formError, err);
        } finally {
          // a token is spent once sent, so every attempt that leaves the form open gets a new check
          if (sent && !now.aborted) check?.reset();
          // whoever is in has this page before them until the next one is there
          if (!isIn && form.isConnected) setBusy(submit, false);
        }
      },
      { signal: now },
    );
    (name || email).focus({ preventScroll: true });
  }

  // not the code of someone else, when this form is for one person
  const asked = keptCode(mode);
  if (asked && (!typed.email || typed.email === asked.email)) {
    // a page that was loaded anew has both only there
    typed.email = asked.email;
    if (isNew) typed.news ||= asked.news === true;
    else if (asked.news) news = asked.email;
    waitForCode(asked);
  } else drawForm();
}

// New here, or back again: links to the two pages, or buttons with data-mode where the form stands
// inside another page.
export function modeSwitch(mode, hrefs = null) {
  const item = (id, label) =>
    hrefs
      ? html`<a class="btn" href="${hrefs[id]}" ${id === mode ? html`aria-current="page"` : ""}>${label}</a>`
      : html`<button type="button" class="btn" data-mode="${id}" aria-pressed="${id === mode ? "true" : "false"}">${label}</button>`;
  return html`<div class="group" role="group" aria-label="${t("shell.account")}">${item("signup", t("auth.newHere"))}${item("login", t("do.logIn"))}</div>`;
}

// ---------- the page ----------

// The name a person types says hello back in six languages: the one thing the app does.
const HELLO = [
  ["en", "Hello, ", "!"],
  ["vi", "Chào ", "!"],
  ["ja", "こんにちは、", "さん"],
  ["es", "¡Hola, ", "!"],
  ["de", "Hallo ", "!"],
  ["fr", "Bonjour ", " !"],
];

// The two halves every account page has: the form, and what it does.
export function gatePage({ foot = "", stage, stageClass = "gate__stage" }) {
  return html`<div class="gate" data-frame="gate">
    <section class="tile gate__form">${brand()}<div data-auth data-part></div><div class="gate__foot">${foot}</div></section>
    <section class="${stageClass}" aria-hidden="true" data-part="${stageClass}">${stage}</section>
  </div>`;
}

// An account page whose picture is one big shape, with `body` where the form stands. Returns that place. Where such a
// page stands already it is the same one, whose shape turns into the next.
export function markPage(ctx, body, { palette, glyph, shape, foot = "" }) {
  const mark = ctx.root.querySelector(".gate .is-mark > .shape");
  const sign = String(icon(glyph));
  if (!mark) setHtml(ctx.root, gatePage({ foot, stage: html`<span class="shape s-${shape}">${icon(glyph)}</span>`, stageClass: `ask__stage is-mark l-${palette}` }));
  else {
    mark.className = `shape s-${shape}`;
    mark.parentElement.className = `ask__stage is-mark l-${palette}`;
    if (mark.innerHTML !== sign) enter(setHtml(mark, sign).firstElementChild, "pop");
    setHtml(ctx.root.querySelector(".gate__foot"), foot);
  }
  const slot = ctx.root.querySelector("[data-auth]");
  replace(slot, () => setHtml(slot, body));
  return slot;
}

// One that only says something: its title takes the focus, so it is read out.
export function sayPage(ctx, { title, text, action = "", ...look }) {
  const slot = markPage(ctx, html`<div class="auth"><h1 class="t-display" tabindex="-1">${title}</h1><p class="t-sub">${text}</p>${action}</div>`, look);
  slot.querySelector("h1").focus({ preventScroll: true });
  return slot;
}

// The public pages every account page links to: the terms, or the prices of an instance that sells
// plans without saying who runs it, which nothing else leads to.
export async function legalLinks() {
  const { site, billing } = await getAuthConfig();
  const link = (href, label) => html`<a class="btn btn--text btn--sm" href="${href}">${label}</a>`;
  if (site) return html`${link("/terms", t("site.terms"))}${link("/privacy", t("site.privacy"))}`;
  return billing ? link("/pricing", t("site.pricing")) : "";
}

export async function render(ctx) {
  const mode = ctx.route.authMode;
  const isNew = mode === "signup";
  const next = safeNext(ctx.query.get("next"));
  const query = next ? `?next=${encodeURIComponent(next)}` : "";
  ctx.setTitle(t(isNew ? "auth.create" : "do.logIn"));
  const legal = await legalLinks();
  if (ctx.signal.aborted) return;
  setHtml(
    ctx.root,
    gatePage({
      foot: html`${modeSwitch(mode, { signup: `#/signup${query}`, login: `#/login${query}` })}${legal}`,
      stage: HELLO.map(([tag, before, after]) => langLine(tag, html`${before}<span class="hole" data-name>{name}</span>${after}`)),
    }),
  );
  const names = ctx.root.querySelectorAll("[data-name]");
  authForm(ctx.root.querySelector("[data-auth]"), {
    mode,
    signal: ctx.signal,
    title: t(isNew ? "auth.hello" : "auth.welcome"),
    next,
    onSuccess: ({ created = isNew }) => navigate(next || (created ? "#/projects/new" : "#/projects"), { replace: true }),
    onName: (name) => {
      for (const n of names) {
        n.textContent = name || "{name}";
        n.className = name ? "is-real" : "hole";
      }
    },
  });
}
