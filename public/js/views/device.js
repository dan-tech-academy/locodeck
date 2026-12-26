// Approve a sign-in that `locodeck login --project <slug>` started in a terminal or an AI agent.
// Shown without the app shell, like the OAuth consent screen: the user signs in inline when
// needed, enters or compares the code, sees which project is asked for and what the key may do,
// then approves or refuses. Someone who may not make keys there can only refuse. The key itself goes to the terminal that asked, never to this page.
import { api, getToken, isRefused, enc } from "../api.js";
import { rich, t } from "../i18n.js";
import { navigate } from "../router.js";
import { getMe, listProjects, logout } from "../session.js";
import { answerStage, ask, askMe } from "../ui/ask.js";
import { html, fmtRelative } from "../ui/dom.js";
import { may, youMay } from "../rights.js";
import { icon } from "../ui/icons.js";
import { shake } from "../ui/motion.js";
import { bones, chip, errorBox, refuse, setBusy, showErrorBox } from "../ui/widgets.js";
import { authForm, modeSwitch } from "./auth.js";
import { framedPage, scopeChips } from "./authorize.js";

// the same alphabet and length as the server: no vowels and no digits that look like letters
const CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
const CODE_LENGTH = 8;
const LETTERS = ["s-cookie9 l-coral", "s-flower l-pink", "s-sunny l-amber", "s-clover l-lime", "s-pentagon l-sky", "s-cookie6 l-mint", "s-gem l-violet", "s-square l-peri"];

// "bcdf-ghjk", "BCDF GHJK" and "BCDFGHJK" are the same code; anything else is not a code
export function normalizeCode(raw) {
  const code = String(raw || "").toUpperCase().replace(/[\s-]/g, "");
  if (code.length !== CODE_LENGTH || [...code].some((ch) => !CODE_ALPHABET.includes(ch))) return null;
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

// The terminal that asked, as the person sees it on their own screen: in English, like the CLI.
const terminal = ({ slug = "my-app", code = "????-????", last = "Waiting for the decision..." } = {}) =>
  html`<div class="codebox"><b>$ locodeck login --project ${slug}</b><span>Check that the page shows the code</span><em data-code>${code}</em><i data-last>${last}</i></div>`;

export async function render(ctx) {
  ctx.setTitle(t("device.title"));
  const framed = framedPage();
  if (framed) {
    ctx.root.innerHTML = String(framed);
    return;
  }

  const raw = ctx.query.get("code");
  const code = raw ? normalizeCode(raw) : null;
  // Each state moves focus to its title (or to the field to fill in), not to a button.
  const paint = (parts, focus = "#ask-title") => {
    ask(ctx.root, { palette: "mint", home: false, stage: terminal({ code: code || undefined }), stageClass: "is-term", ...parts });
    ctx.root.querySelector(focus)?.focus({ preventScroll: true });
  };
  const answer = (title, message, { yes = false, last = yes ? "Approved" : "Denied", actions = "", foot = "", slug } = {}) => {
    paint({ title, body: html`<p>${message}</p>`, actions, foot, stage: terminal({ slug, code: code || undefined, last }) });
    answerStage(ctx.root, yes ? "yes" : "no");
  };
  const projects = html`<a class="btn btn--text btn--xl" href="#/projects">${t("word.projects")}</a>`;
  const anotherCode = html`<a class="btn btn--lang btn--xl" href="#/device">${t("device.anotherCode")}</a>`;

  const showSignIn = (mode = "login") => {
    paint(
      { title: t(mode === "signup" ? "authorize.firstAccount" : "authorize.firstLogIn"), body: html`<div data-auth></div>`, foot: html`<div class="row">${modeSwitch(mode)}</div>` },
      null,
    );
    authForm(ctx.root.querySelector("[data-auth]"), { mode, signal: ctx.signal, onSuccess: () => start() });
  };

  const showEntry = ({ value = "", error = "" } = {}) => {
    paint(
      {
        title: t("device.askCode"),
        body: html`<form class="auth" id="code-form" novalidate>
          <label class="field"><span class="field__label">${t("device.codeLabel")}</span><input class="mono" name="code" value="${value}" maxlength="12" autocomplete="off" autocapitalize="characters" spellcheck="false" /></label>
          ${errorBox()}
        </form>`,
        actions: html`<button type="submit" form="code-form" class="btn btn--lang btn--xl">${t("device.next")}</button>`,
      },
      'input[name="code"]',
    );
    const form = ctx.root.querySelector("form");
    const input = form.querySelector("input");
    const say = (message) => {
      if (message) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
      showErrorBox(form.querySelector(".oops"), message || null);
      if (message) shake(input.closest(".field"));
    };
    // the letters show up in the terminal as they are typed
    const echo = () => {
      const letters = input.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, CODE_LENGTH).padEnd(CODE_LENGTH, "?");
      ctx.root.querySelector("[data-code]").textContent = `${letters.slice(0, 4)}-${letters.slice(4)}`;
    };
    input.addEventListener(
      "input",
      () => {
        say("");
        echo();
      },
      { signal: ctx.signal },
    );
    form.addEventListener(
      "submit",
      (e) => {
        e.preventDefault();
        const next = normalizeCode(input.value);
        if (next) return navigate(`#/device?code=${next}`);
        say(t("device.badCode"));
        input.focus();
      },
      { signal: ctx.signal },
    );
    echo();
    if (error) say(error);
  };

  const showGone = () => answer(t("device.gone.title"), t("device.gone.text"), { last: "Expired", actions: anotherCode });
  const showApproved = (project, title = t("authorize.in")) =>
    answer(title, html`${t("device.goBack")} ${project ? t("device.keyIsIn", { project: project.name }) : ""}`, {
      yes: true,
      slug: project?.slug,
      actions: project ? html`<a class="btn btn--lang btn--xl" href="#/p/${enc(project.slug)}">${t("do.openNamed", { name: project.name })}</a>` : projects,
    });
  const showDenied = () => answer(t("authorize.out"), t("authorize.nothingShared"), { actions: projects });

  const showNoAccess = async (req, me) => {
    // the API tells no one whether a project exists, so it says the same to someone who is paused there
    const mine = await listProjects({ force: true }).catch(() => []);
    if (ctx.signal.aborted) return;
    const paused = mine.some((p) => p.slug === req.requested_project && p.suspended);
    const message = rich(paused ? "device.pausedText" : "device.notMineText", { project: req.requested_project, b: (words) => html`<strong>${words}</strong>` });
    answer(t(paused ? "device.pausedThere" : "device.notMine"), message, {
      last: "Waiting for the decision...",
      slug: req.requested_project,
      actions: html`<button type="button" class="btn btn--lang btn--xl" data-action="switch">${t("me.other")}</button>${projects}`,
      foot: askMe(me, { switchable: false }),
    });
  };

  // Brings the buttons of a request to life.
  const wireAnswer = () => {
    const errorEl = ctx.root.querySelector(".oops");
    const approve = ctx.root.querySelector('[data-action="approve"]');
    const deny = ctx.root.querySelector('[data-action="deny"]');

    const decide = async (action) => {
      const yes = action === "approve";
      const btn = yes ? approve : deny;
      showErrorBox(errorEl, null);
      setBusy(btn, true, t(yes ? "device.lettingIn" : "doing.closing"));
      const others = [approve, deny].filter((x) => x && x !== btn);
      for (const x of others) x.disabled = true;
      try {
        const res = await api(`/v1/auth/device/${enc(code)}/${action}`, { method: "POST" });
        if (ctx.signal.aborted) return;
        if (res.status === "approved") showApproved(res.project);
        else showDenied();
      } catch (err) {
        if (ctx.signal.aborted) return;
        if (err?.status === 401) return showSignIn("login");
        // decided meanwhile (in another tab, or the request expired), or no longer theirs to decide: show
        // what it is now
        if (err?.status === 409 || isRefused(err)) return loadRequest();
        if (err?.status === 404) return showGone();
        setBusy(btn, false);
        for (const x of others) x.disabled = false;
        // a plan with no room for another key in this project shows its Upgrade action here
        refuse(errorEl, err || t("oops.again"));
      }
    };
    approve?.addEventListener("click", () => decide("approve"), { signal: ctx.signal });
    deny.addEventListener("click", () => decide("deny"), { signal: ctx.signal });
  };

  // The key would do more than this person may, and a token of their own does what they may.
  const showNotTheirs = (req, me, access) => {
    const says = { project: req.project.name, b: (words) => html`<strong>${words}</strong>` };
    paint({
      title: t("device.notYours.title"),
      body: html`<p>${access.permission === "view" ? rich("device.notYours.view", says) : rich("device.notYours.some", { may: youMay(access), ...says })}</p>${errorBox()}`,
      actions: html`<a class="btn btn--lang btn--xl" href="#/developers/tokens">${t("device.makeToken")}</a><button type="button" class="btn btn--text btn--xl" data-action="deny">${t("device.turnAway")}</button>`,
      foot: askMe(me),
      stage: terminal({ slug: req.project.slug, code: req.user_code }),
    });
    wireAnswer();
  };

  const showRequest = (req, me) => {
    const project = req.project;
    paint({
      title: t("device.sameCode"),
      body: html`<div class="code8" role="img" aria-label="${t("device.codeIs", { code: [...req.user_code].join(" ") })}">${[...req.user_code.replace("-", "")].map((ch, i) => html`<span class="shape ${LETTERS[i % LETTERS.length]}"><span>${ch}</span></span>`)}</div>
        <div class="chips">${chip(project.name)}${scopeChips(req.scopes)}</div>
        <div class="chips">${chip(t("device.callsItself", { name: req.client_name }), "warn", { icon: "alert-triangle" })}${chip(t("device.ends", { time: fmtRelative(req.expires_at) }), "", { icon: "clock" })}</div>
        <p id="only-you">${t("device.onlyYou")}</p>
        ${errorBox()}`,
      actions: html`<button type="button" class="btn btn--lang btn--xl" data-action="approve" aria-describedby="only-you">${t("device.same")}</button><button type="button" class="btn btn--text btn--xl" data-action="deny">${t("device.different")}</button>`,
      foot: askMe(me),
      stage: terminal({ slug: project.slug, code: req.user_code }),
    });
    wireAnswer();
  };

  async function loadRequest() {
    // a button that is busy says so already
    if (!ctx.root.querySelector("[data-busy]")) paint({ title: html`<span class="sr-only">${t("doing.loading")}</span>`, body: bones(3) }, null);
    try {
      const [req, me] = await Promise.all([api(`/v1/auth/device/${enc(code)}`, { signal: ctx.signal }), getMe().catch(() => null)]);
      if (ctx.signal.aborted) return;
      if (req.status === "approved") showApproved(req.project, t("device.alreadyIn"));
      else if (req.status !== "pending") showDenied();
      else if (!req.project) showNoAccess(req, me);
      else {
        const access = (await listProjects({ force: true })).find((p) => p.slug === req.project.slug);
        if (ctx.signal.aborted) return;
        if (access && !may(access, "edit")) showNotTheirs(req, me, access);
        else showRequest(req, me);
      }
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      if (err?.status === 401) return showSignIn("login");
      if (err?.status === 400) return showEntry({ value: raw, error: err.message });
      if (err?.status === 404) return showGone();
      answer(t(err?.status === 429 ? "device.tooMany" : "oops.load"), err?.message || t("oops.unknown"), {
        last: "Waiting for the decision...",
        actions: html`<button type="button" class="btn btn--lang btn--xl" data-action="again">${icon("refresh-cw")}<span>${t("do.tryAgain")}</span></button>`,
      });
    }
  }

  function start() {
    if (!getToken()) return showSignIn("login");
    if (!raw) return showEntry();
    if (!code) return showEntry({ value: raw, error: t("device.badCode") });
    return loadRequest();
  }

  ctx.root.addEventListener(
    "click",
    async (e) => {
      const mode = e.target.closest?.("[data-mode]");
      if (mode) return showSignIn(mode.dataset.mode);
      const action = e.target.closest?.("[data-action]")?.dataset.action;
      if (action === "again") loadRequest();
      if (action === "switch") {
        await logout();
        showSignIn("login");
      }
    },
    { signal: ctx.signal },
  );
  start();
}
