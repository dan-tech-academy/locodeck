// Dashboard entry: routes, layouts (beside the rail, or a page of its own) and the view lifecycle.
// Each navigation renders into a fresh root element with its own AbortSignal, so listeners and
// requests of the previous view can never touch the new one.
import { defineRoute, startRouter, parseHash, matchRoute, navigate, currentHash, safeNext } from "./router.js";
import { ApiError, getToken, setToken, onRefused, onUnauthorized } from "./api.js";
import { loadSentences } from "./errors.js";
import { browserLanguage, isUntold, keepLanguage, language, readTexts, readerLanguage, speaks, startLanguage, t, takeLanguage } from "./i18n.js";
import { installPageLanguages, languageFoot, openLanguages } from "./language-list.js";
import { BASE, isLanguage } from "./languages.js";
import { createShell } from "./shell.js";
import { hrefIn } from "./site.js";
import { clearSession, getAuthConfig, getMe, getProject, holdsWork, invalidateProject, invalidateProjects, logout, onTakenBack, servedData, tellLanguage } from "./session.js";
import { installGlobalUi, errorState, emptyState, isSeatSuspended, setBusy } from "./ui/widgets.js";
import { closeMenu } from "./ui/menu.js";
import { toast } from "./ui/toast.js";
import { el, html, on, setHtml } from "./ui/dom.js";
import { withoutPolarToken } from "./plans.js";
import { refusedDetail } from "./rights.js";
import { PRESSED, isOutdated, isStored, isThere, renew } from "./version.js";

const clean = withoutPolarToken(location.href);
if (clean) history.replaceState(history.state, "", clean);
takeLanguage();

const app = document.getElementById("app");
// the public page the Worker sent with this document, if it sent one, and its title
const page = servedData()?.page || "";
const pageTitle = document.title;

const view = (name) => () => import(`./views/${name}.js`);

// Public pages. `site` ones are there only where the instance names who runs it, `billing` also
// where it sells plans; anywhere else they lead to log in. Where they are there, each is a document of
// its own that the Worker sends drawn (worker/pages/), and its route only makes it move.
const bare = { layout: "bare", public: true };
defineRoute("/", view("landing"), { ...bare, site: true });
defineRoute("/pricing", view("pricing"), { ...bare, site: true, billing: true });
defineRoute("/terms", view("legal"), { ...bare, site: true });
defineRoute("/privacy", view("legal"), { ...bare, site: true });
defineRoute("/login", view("auth"), { ...bare, authMode: "login" });
defineRoute("/signup", view("auth"), { ...bare, authMode: "signup" });
defineRoute("/forgot", view("password"), bare);
defineRoute("/reset", view("password"), bare);
defineRoute("/continue", view("continue"), bare);
defineRoute("/authorize/:id", view("authorize"), bare);
defineRoute("/device", view("device"), bare);
defineRoute("/edit", view("edit"), bare);

defineRoute("/projects", view("projects"), { section: "projects" });
defineRoute("/projects/new", view("new-project"), { layout: "bare" });
defineRoute("/p/:slug", view("overview"), { section: "project" });
// the languages are on the project's page
defineRoute("/p/:slug/languages", view("overview"), { section: "project" });
defineRoute("/p/:slug/translations", view("translations"), { section: "strings" });
defineRoute("/p/:slug/checks", view("checks"), { section: "strings" });
defineRoute("/p/:slug/glossary", view("glossary"), { section: "strings" });
defineRoute("/p/:slug/trash", view("trash"), { section: "strings" });
defineRoute("/p/:slug/io", view("io"), { section: "files" });
defineRoute("/p/:slug/delivery", view("delivery"), { section: "files" });
defineRoute("/p/:slug/settings", view("settings"), { section: "settings" });

defineRoute("/team", view("team"), { section: "team" });
// An invite link is sent by hand; signed out, it leads to log in or sign up and back here.
defineRoute("/invites", view("invites"), { layout: "bare" });
defineRoute("/invites/:id", view("invites"), { layout: "bare" });
defineRoute("/developers", view("developers"), { section: "connect" });
defineRoute("/developers/:tab", view("developers"), { section: "connect" });
defineRoute("/api", view("api-reference"), { section: "connect" });
defineRoute("/api/:operationId", view("api-reference"), { section: "connect" });
defineRoute("/memory", view("memory"), { section: "memory" });
defineRoute("/billing", view("billing"), { section: "plan" });
defineRoute("/notifications", view("notifications"), { section: "notifications" });
defineRoute("/sign-in", view("sign-in"), { section: "sign-in" });
defineRoute("/connect/:provider", view("connect"), { layout: "bare" });
defineRoute("/delete-account", view("delete-account"), { layout: "bare" });

// It is made when it is first needed, in the language of then.
let shell = null;
const openShell = () =>
  (shell ??= createShell({
    onLogout: async () => {
      await logout();
      toast(t("app.loggedOut"), { type: "info" });
      navigate("#/login", { replace: true });
    },
    onLanguage: pickLanguage,
  }));

let current = null;
let seq = 0;
let firstRender = true;

// A page the Worker sent keeps the title it came with.
const setTitle = (path) => (...parts) => {
  document.title = path === page ? pageTitle : [...parts.filter(Boolean), "locodeck"].join(" · ");
};

// Where a visit to this address goes instead, or "" to stay.
async function redirectOf(path, query, route) {
  const signedIn = Boolean(getToken());
  if (path === "/" && signedIn) return "#/projects";
  if (route?.site) {
    const { site, billing } = await getAuthConfig();
    if (!site && !(route.billing && billing)) return signedIn ? "#/projects" : "#/login";
  }
  if (signedIn) return route?.authMode ? safeNext(query.get("next")) || "#/projects" : "";
  if (!route) return "#/login";
  return route.public ? "" : `#/login?next=${encodeURIComponent(currentHash())}`;
}

// ---------- the language ----------

// A page that the Worker sent has the language of its address. Everything else has the one of whoever reads.
const pageLanguage = document.documentElement.lang;
let spoken = "";

// While the texts are on their way somebody can go on or choose another language: then nothing changes here.
async function speak(path, route, isNewest) {
  const wanted = path === page ? pageLanguage : readerLanguage();
  // What the server says is met behind the log-in and in front of it, not on a page to read. It shows in
  // English where these texts do not come.
  const sentences = route?.site || wanted === BASE ? null : readTexts(wanted, ["errors"]).catch(() => {});
  const [texts] = await Promise.all([readTexts(wanted, ["common", route?.site ? "site" : "app"]), sentences]);
  if (!isNewest()) return;
  startLanguage(wanted, texts);
  if (!route?.site) await loadSentences();
  if (!isNewest() || wanted === spoken) return;
  spoken = wanted;
  shell?.unmount();
  shell = null;
}

// Kept in this browser and with the account, and the page is drawn again in it. What stands in the form of a page
// in front of the app is typed there again.
async function pickLanguage(tag) {
  const isHere = tag === language() && tag === readerLanguage();
  keepLanguage(tag);
  if (!isHere) {
    // not the code of an email, which is sent as soon as it is whole
    const typed = [...app.querySelectorAll('.auth [name]:not([autocomplete="one-time-code"])')].map(({ name, autocomplete, value }) => ({ name, autocomplete, value }));
    await render();
    for (const { name, autocomplete, value } of typed) {
      // a password to log in with is another field than a new one
      const field = app.querySelector(`.auth [name="${name}"][autocomplete="${autocomplete}"]`);
      if (!value || !field || field.value) continue;
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  // another one can have been chosen by now
  if (getToken() && readerLanguage() === tag) await tellLanguage(tag);
}

// Once for each account that opens the app here: a language that was chosen before signing in goes to the
// account, and otherwise the page takes the one the account has.
let settledFor = "";
async function settleLanguage() {
  const token = getToken();
  if (settledFor === token) return;
  settledFor = token;
  // the account can be told while it is asked here
  const untold = isUntold();
  const me = await getMe();
  if (untold || isUntold()) return tellLanguage(readerLanguage());
  // what stands here can be what somebody else has left, whose account it was in
  if (!me.language) return browserLanguage() === readerLanguage() ? tellLanguage(readerLanguage()) : undefined;
  if (!isLanguage(me.language) || me.language === readerLanguage()) return;
  keepLanguage(me.language, { told: true });
  // what somebody has begun by now is worth more: the next page has the language then
  if (me.language !== spoken && !holdsText() && !document.querySelector("dialog[open]")) await render();
}

// Loads the app anew, unless that loses something: a text that only this tab has, or a message on the screen,
// which can have the way back of an action.
const startOver = () => !holdsWork() && !messages().length && renew();
const messages = () => [...document.querySelectorAll(".toast:not(.is-leaving)")];

// Try again. The browser keeps a module that does not fit the others, so drawing its page once more fails like
// the first time.
async function again(btn) {
  const mine = seq;
  const before = messages();
  if (current.isBroken && !holdsWork()) {
    setBusy(btn, true);
    const canLoad = (await isThere(PRESSED)) && (await isStored(PRESSED));
    if (mine !== seq) return;
    // what was being stored failed: that is read first, and the next press loads the tab anew
    if (messages().some((x) => !before.includes(x))) return void setBusy(btn, false);
    if (canLoad) return void location.reload();
  }
  await render();
}

async function render() {
  const mySeq = ++seq;
  closeMenu();
  for (const d of document.querySelectorAll("dialog[open]")) d.close();

  const { path, query } = parseHash();
  const match = matchRoute(path);
  const route = match?.route;
  const elsewhere = await redirectOf(path, query, route);
  if (mySeq !== seq) return;
  // the old address of a page that has one of its own now: #/pricing, on any document but its own
  if (route?.site && !elsewhere && path !== "/" && path !== page && (await getAuthConfig()).site) {
    location.replace(path);
    return;
  }
  if (elsewhere) {
    navigate(elsewhere, { replace: true });
    return;
  }
  // on its way with the texts; what goes wrong with it is said below
  route?.view().catch(() => {});
  const outdated = isOutdated();
  try {
    await speak(path, route, () => mySeq === seq);
  } catch (e) {
    console.warn(e);
    // Without its texts a page has no words of its own. One that the Worker sent has them.
    if (mySeq === seq && !(firstRender && path === page)) setHtml(app, html`<p class="noscript">locodeck did not load. <a class="link" href="${location.href}" onclick="location.reload()">Load it again</a></p>`);
    return;
  }
  const isPassed = await outdated;
  if (mySeq !== seq) return;

  // a page that is left with a text still tries to save it
  const saves = Boolean(current) && holdsText();
  current?.controller.abort();
  // the next page would come from another version than what is here
  if (isPassed && !saves && startOver()) return;
  const controller = new AbortController();
  const layout = route?.layout || "shell";
  let container;
  if (layout === "shell") {
    openShell().mount(app);
    shell.update({ section: route?.section || "", slug: match?.params.slug || "" });
    container = shell.content;
  } else {
    shell?.unmount();
    container = app;
  }
  // the shell brings its own <main>, and a page the Worker sent is there already
  const drawn = firstRender && path === page ? app.querySelector("main") : null;
  const root = drawn || document.createElement(layout === "shell" ? "div" : "main");
  if (!drawn) {
    root.className = layout === "shell" ? "view" : "view view--bare";
    // a page of the app that people see before they are in it has a foot, like the public ones; not the
    // window that edits a text on somebody's site
    const foot = layout === "bare" && route.public && !route.site && path !== "/edit";
    container.replaceChildren(root, ...(foot ? [el(languageFoot())] : []));
  }
  if (!firstRender) window.scrollTo(0, 0);

  const ctx = {
    root,
    params: match?.params || {},
    query,
    route,
    signal: controller.signal,
    served: Boolean(drawn),
    setTitle: setTitle(path),
    navigate,
    // a page that was left has nothing to draw again
    rerender: () => (controller.signal.aborted ? undefined : render()),
    // a page that shows a project's strings, or figures of them, puts here how it reads them anew in place
    refresh: null,
  };
  current = { controller, ctx, saves };

  // retry buttons rendered by errorState()
  root.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest?.('[data-action="retry"]');
      if (btn) again(btn);
    },
    { signal: controller.signal },
  );

  try {
    if (!route) {
      ctx.setTitle(t("app.noPage"));
      setHtml(
        root,
        emptyState({ page: true, icon: "search", palette: "violet", title: t("gone.title"), actions: html`<a class="btn btn--lang btn--lg" href="#/projects">${t("word.projects")}</a>` }),
      );
      return;
    }
    const mod = await route.view();
    if (mySeq !== seq) return;
    await mod.render(ctx);
    if (layout === "shell") settleLanguage().catch((err) => console.warn(err));
    if (!firstRender && layout === "shell" && !root.contains(document.activeElement) && !document.querySelector("dialog[open]")) {
      shell.content.focus({ preventScroll: true });
    }
  } catch (e) {
    if (controller.signal.aborted || e?.name === "AbortError" || mySeq !== seq) return;
    if (e?.status === 401) return;
    // a page that the Worker sent can be read without what makes it move
    if (ctx.served) return void console.warn(e);
    if (!(e instanceof ApiError)) {
      current.isBroken = true;
      const isPassed = (await isThere()) && (await isOutdated());
      if (mySeq !== seq || (isPassed && startOver())) return;
    }
    // a paused member is expected, not a failure: the page names the project it explains
    if (isSeatSuspended(e) && match?.params.slug) ctx.setTitle(t("paused.title"), match.params.slug);
    else console.warn(e);
    setHtml(root, errorState(e, { page: true }));
  } finally {
    firstRender = false;
  }
}

let expiredNotice = false;
onUnauthorized(() => {
  setToken("");
  clearSession();
  // public pages stay where they are; some of them sign in inline
  if (matchRoute(parseHash().path)?.route.public) return;
  if (!expiredNotice) {
    expiredNotice = true;
    toast(t("app.sessionEnded"), { type: "info", detail: t("app.logInAgain") });
    setTimeout(() => {
      expiredNotice = false;
    }, 4000);
  }
  navigate(`#/login?next=${encodeURIComponent(currentHash())}`, { replace: true });
});

// ---------- a right that is not enough ----------

// What somebody may do can change while a page is open. The next write that is refused draws the page
// again with what is true now, and says so once. A text that was typed and not saved comes first: the
// page stays as it is, with its own words about the refusal, until that text is saved or dropped.
const typedIn = new WeakSet();
document.addEventListener("input", (e) => typedIn.add(e.target), { capture: true });
const holdsText = () =>
  [...document.querySelectorAll('textarea, input:not([type="search"], [type="file"])')].some((field) => typedIn.has(field) && field.value !== field.defaultValue);

async function drawAgain() {
  const [at, y] = [currentHash(), window.scrollY];
  current.controller.abort();
  await render();
  if (currentHash() === at) window.scrollTo(0, y);
}

const waiting = new WeakSet();
function drawWithoutText() {
  const { signal } = current.controller;
  if (waiting.has(signal)) return;
  waiting.add(signal);
  // after the page has done its own part with the press or the key
  const look = () => setTimeout(() => signal.aborted || holdsText() || drawAgain());
  for (const type of ["click", "keyup", "focusout"]) document.addEventListener(type, look, { signal, capture: true });
}

onRefused((err, slug) => {
  invalidateProjects();
  invalidateProject(slug);
  // the page that was left says itself what became of its text
  if (current.saves || (current.ctx.params.slug ?? slug) !== slug) {
    current.saves = false;
    return false;
  }
  if (holdsText()) {
    drawWithoutText();
    return false;
  }
  drawAgain();
  getProject(slug)
    .then(refusedDetail, () => err.message)
    .then((detail) => toast(t("app.cantNow"), { type: "error", detail }));
  return true;
});

// In place, so what is typed or runs there goes on. A page of no project may show something of every one.
onTakenBack((slug) => (current && (current.ctx.params.slug ?? slug) === slug ? current.ctx.refresh?.() : undefined));

on(app, "click", "[data-languages]", (_, btn) => openLanguages(btn, { onPick: pickLanguage }));
installPageLanguages();

// A public page that the app links to opens in the language of the app. The Worker writes the links of its
// pages that way; here each one gets it before anybody can see where it leads or follow it.
for (const type of ["pointerover", "focusin", "click"]) {
  app.addEventListener(
    type,
    (e) => {
      if (!speaks()) return;
      const a = e.target.closest?.('a[href^="/"]:not([hreflang])');
      const href = a?.getAttribute("href");
      if (a && hrefIn(language(), href) !== href) a.setAttribute("href", hrefIn(language(), href));
    },
    { capture: true },
  );
}

installGlobalUi();
startRouter(render, { page: page || "/" });
