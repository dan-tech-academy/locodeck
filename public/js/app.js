// Dashboard entry: routes, layouts (beside the rail, or a page of its own) and the view lifecycle.
// Each navigation renders into a fresh root element with its own AbortSignal, so listeners and
// requests of the previous view can never touch the new one.
import { readPagesAhead, whenLikely } from "./ahead.js";
import { defineRoute, startRouter, parseHash, matchRoute, navigate, currentHash, holdAddress, safeNext } from "./router.js";
import { ApiError, getToken, setToken, onRefused, onUnauthorized } from "./api.js";
import { loadSentences } from "./errors.js";
import { browserLanguage, isUntold, keepLanguage, language, readTexts, readerLanguage, speaks, startLanguage, t, takeLanguage } from "./i18n.js";
import { installPageLanguages, languageFoot, openLanguages } from "./language-list.js";
import { BASE, isLanguage } from "./languages.js";
import { createShell } from "./shell.js";
import { hrefIn } from "./site.js";
import { installQuestions } from "./site-motion.js";
import { clearSession, dropProject, ensureListed, getAuthConfig, getMe, getProject, holdsWork, logout, onTakenBack, servedData, tellLanguage } from "./session.js";
import { ask, drawFrom, isGone, isKept, isNews, isSince, isWrong } from "./store.js";
import { installGlobalUi, errorState, emptyState, isSeatSuspended, setBusy } from "./ui/widgets.js";
import { closeMenu } from "./ui/menu.js";
import { arrive, fold, isSeen, partWith, play, unfold } from "./ui/motion.js";
import { toast } from "./ui/toast.js";
import { HELD, el, html, on, setHtml } from "./ui/dom.js";
import { withoutPolarToken } from "./plans.js";
import { refusedDetail } from "./rights.js";
import { isAnyLeft, isAnyOpen } from "./texts.js";
import { PRESSED, hasPassed, isOutdated, isStoring, isThere, renew } from "./version.js";
import { allSent, writing } from "./writes.js";

const clean = withoutPolarToken(location.href);
if (clean) history.replaceState(history.state, "", clean);
takeLanguage();

const app = document.getElementById("app");
// the public page the Worker sent with this document, if it sent one, and its title
const page = servedData()?.page || "";
const pageTitle = document.title;

// The code of a page that nobody opened yet comes from the version that is live then, so that is asked with it.
// Routes that lead to the same page share one.
const views = new Map();
const view = (name) => {
  let late = null;
  const load = () => {
    late ??= isOutdated();
    return import(`./views/${name}.js`);
  };
  if (!views.has(name)) views.set(name, Object.assign(load, { isLate: () => late }));
  return views.get(name);
};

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

// ---------- another version ----------

let isLoadingAnew = false;
// Loads the app anew, unless that loses something: a change that is still to be sent, a text that only this tab
// has, or a message on the screen, which can have the way back of an action.
const startOver = () => {
  if (writing() || holdsWork() || hasMessage()) return false;
  // said before it does: the browser can ask about what is not stored at once
  isLoadingAnew = true;
  return (isLoadingAnew = renew());
};
const hasMessage = () => Boolean(document.querySelector(".toast:not(.is-leaving)"));

// Try again. The browser keeps a module that does not fit the others, so drawing its page once more fails like
// the first time.
async function again(btn) {
  const mine = seq;
  if (current.isBroken && !holdsWork()) {
    setBusy(btn, true);
    // what is being stored goes on, and a message has its time
    while (mine === seq && (writing() || isStoring() || hasMessage())) await new Promise((go) => setTimeout(go, 100));
    const canLoad = await isThere(PRESSED);
    if (mine !== seq) return;
    if (canLoad && !writing() && !holdsWork()) {
      isLoadingAnew = true;
      return void location.reload();
    }
  }
  await render();
}

// ---------- what a page is drawn from ----------

// A link that is probably followed has its page made ready. That is asked for sparingly, since the API gives each
// account a number of requests for every ten seconds.
const AHEAD = 20;
const AHEAD_FOR = 10_000;
let lately = [];
// the page that was made ready last, and since when
let ready = { hash: "", at: 0 };

// The paths that a view reads before it can draw itself, as its `needs` says: a list of them, or a promise of
// one where some of them are only known once others are read.
const needsOf = async (mod, match, query) => (await mod?.needs?.({ params: match.params, query })) ?? [];

// What had to be waited for is drawn right after a frame was painted: drawing a page for the first time is long enough
// without what is over of the frame that its data came in. A page that nobody sees has no frames.
const nextFrame = () =>
  new Promise((go) => {
    requestAnimationFrame(() => setTimeout(go));
    setTimeout(go, 40);
  });

// Resolves to these paths once they are here. Whatever goes wrong goes wrong again in the page, which has words for
// it, and this has no answer then.
async function gather(mod, match, query) {
  try {
    const { slug } = match.params;
    // a project that is not listed is not asked for
    if (slug && mod?.needs) await ensureListed(slug);
    const from = await needsOf(mod, match, query);
    const paths = from.filter((path) => !isKept(path));
    // what was changed a moment ago is asked for once the server has it
    if (paths.length && writing()) await allSent();
    await Promise.allSettled(paths.map(ask));
    if (paths.length) await nextFrame();
    return from;
  } catch {
    return null;
  }
}

// One turn of the browser: by then a page whose data is here has drawn itself, and nothing was painted yet.
const turn = () => new Promise((go) => setTimeout(go));

// ---------- from one page to the next ----------

// The page that is left stays where it stands, over the next one, which is there and works from the first moment, and
// goes as soon as that one has something to show. That is the page beside the rail, or the rail with it.
let onTop = null;

function pin(root, at) {
  onTop = root;
  if (root.inert) return;
  root.inert = true;
  root.setAttribute("aria-hidden", "true");
  if (root !== shell?.root) for (const x of [root, ...root.querySelectorAll("[id]")]) x.removeAttribute("id");
  const place = { position: "fixed", zIndex: 1, left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, margin: "0", pointerEvents: "none" };
  if (root.parentElement !== app) return void Object.assign(root.style, place);
  // what is measured by the room that the foot leaves keeps its height without it
  root.style.setProperty("--foot", getComputedStyle(root).getPropertyValue("--foot"));
  // it scrolls by itself now, since the rail sticks to what scrolls
  Object.assign(root.style, place, { zIndex: "calc(var(--z-rail) + 1)", top: "0", height: "100dvh", overflow: "hidden" });
  root.scrollTop = -at.top;
}

// The strings of a list that nobody sees, above or below the window, and how tall each is. Only they are that many, and
// each has a line for itself: without what is in one of them nothing else moves.
const outOfSight = (root) =>
  [...root.querySelectorAll(".srow")]
    .map((line) => [line, line.getBoundingClientRect()])
    .filter(([, { top, bottom, height }]) => height && (top >= innerHeight || bottom <= 0))
    .map(([line, { height }]) => [line, height]);
// The browser goes through everything on a page that is laid over another one. Of these it only has to know how much
// room they take.
const skip = (all) => all.forEach(([x, height]) => Object.assign(x.style, { contentVisibility: "hidden", boxSizing: "border-box", height: `${height}px` }));

// The rail comes back with the next page that has one.
function unpin(root) {
  if (onTop === root) onTop = null;
  root.inert = false;
  root.removeAttribute("aria-hidden");
  // a style that nobody has read yet is no attribute in Chromium, and taking that away leaves an empty one
  root.setAttribute("style", "");
  root.removeAttribute("style");
  for (const a of root.getAnimations()) a.cancel();
}

function letGo() {
  const root = onTop;
  onTop = null;
  // the page of another document that was held for this one (css/site.css)
  delete document.documentElement.dataset.app;
  if (!root) return;
  play(root, [{ opacity: 1 }, { opacity: 0 }], { time: "out", ease: "fade", stay: true }).then(() => {
    // somebody was quicker and it is on the page again
    if (!root.inert) return;
    // an element that is not on the page any more says nothing of its motion, which would hold it out of sight
    if (root === shell?.root) unpin(root);
    root.remove();
  });
}

// The things that the next page may show as well, and where they stand: a language in the card of a project, and
// its tube on the page of that.
const placesIn = (root) => new Map([...(root?.querySelectorAll("[data-same]") ?? [])].map((x) => [x.dataset.same, { x, at: x.getBoundingClientRect() }]));

// Two pages in the same frame, such as log in and sign up: it stands still, and only what fills it with something
// else comes in.
function movesIn(root, old) {
  const frame = root.querySelector("[data-frame]");
  if (!frame || frame.dataset.frame !== old?.querySelector("[data-frame]")?.dataset.frame) return [root];
  return [...frame.querySelectorAll("[data-part]")].filter((x) => !x.dataset.part || !old.querySelector(`[data-part="${x.dataset.part}"]`));
}

let entrance = Promise.resolve();
function comeIn(root, places, before) {
  entrance = Promise.all(movesIn(root, before).map(arrive));
  for (const x of root.querySelectorAll("[data-same]")) {
    const old = places.get(x.dataset.same);
    if (!old || !isSeen(old.at)) continue;
    const to = x.getBoundingClientRect();
    // what was larger closes to it on the page that leaves
    if (old.x.isConnected && old.at.width > to.width && old.at.height > to.height) {
      if (isSeen(to)) fold(old.x, to);
      continue;
    }
    // it was here before, so it does not come in as well
    x.classList.remove("in");
    unfold(x, old.at);
  }
}

// Something was pressed and its page is on its way: what was pressed shows it.
let pressed = null;
addEventListener("click", (e) => (pressed = e.target.closest?.('a[href*="#/"]') ?? null), { capture: true });
// `inRail` where the rail shows already which page comes: one that has the whole window is not in it.
function showGoing(inRail) {
  const link = pressed?.isConnected && pressed.hash === location.hash ? pressed : null;
  const timer = setTimeout(() => {
    shell?.going(true, inRail);
    link?.classList.add("is-going");
  }, 120);
  return () => {
    clearTimeout(timer);
    shell?.going(false);
    link?.classList.remove("is-going");
  };
}

// the page that goes as soon as the next one can be drawn
let leaving = null;

// The context a view draws itself with. It ends when the page is left or drawn anew.
function openContext(root, { path, match, query, since, served = false }) {
  const controller = new AbortController();
  const ctx = {
    root,
    params: match?.params || {},
    query,
    route: match?.route,
    signal: controller.signal,
    // Also true while the page still stands and the next one is on its way: a text that comes back to it now
    // would be gone with it a moment later.
    get isLeft() {
      return controller.signal.aborted || leaving === controller;
    },
    // what the server said at this time or later was read for this visit (follow() and isSince() in store.js)
    since,
    served,
    setTitle: setTitle(path),
    navigate,
    // a page that was left has nothing to draw again
    rerender: () => (controller.signal.aborted ? undefined : render()),
    // a page that shows a project's strings, or figures of them, puts here how it reads them anew in place
    refresh: null,
    // A page that can take in what its `needs` read now without being drawn anew puts here how. Without it, or
    // when it answers false, the page is drawn again in one go, where it stands.
    renew: null,
  };
  // retry buttons rendered by errorState()
  root.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest?.('[data-action="retry"]');
      if (btn) again(btn);
    },
    { signal: controller.signal },
  );
  return { controller, ctx };
}

// The code of the pages that the rail leads to is read when the browser has nothing else to do, so the first
// press on each waits for its data only.
const whenIdle = globalThis.requestIdleCallback ?? ((fn) => setTimeout(fn, 1000));
let isStocked = false;
function stock() {
  if (navigator.connection?.saveData) return;
  for (const name of ["projects", "overview", "translations", "io", "settings", "team", "developers"]) view(name)().catch(() => {});
}

// What is open over a page goes with it, but for a menu of what `stays`.
function closeAll(stays = null) {
  closeMenu({ except: stays });
  for (const d of document.querySelectorAll("dialog[open]")) d.close();
}

async function render() {
  const mySeq = ++seq;
  // what was read for this visit does not have to be read again behind it
  const since = ready.hash === location.hash && Date.now() - ready.at < AHEAD_FOR ? ready.at : Date.now();
  ready = { hash: "", at: 0 };
  closeAll();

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
  const layout = route?.layout || "shell";
  const slug = match?.params.slug || "";
  // on its way with the texts; what goes wrong with it is said below
  const coming = route?.view();
  coming?.catch(() => {});
  // Until the next page can be drawn the one before stays, and the rail says already where it goes.
  let from = null;
  if (!firstRender && current) {
    if (layout === "shell" && shell?.mounted) shell.update({ section: route?.section || "", slug });
    const here = showGoing(layout === "shell");
    leaving = current.controller;
    holdAddress(true);
    const mod = await coming?.catch(() => null);
    if (mySeq === seq) from = await gather(mod, match, query);
    here();
    if (mySeq !== seq) return;
    holdAddress(false);
  }
  try {
    await speak(path, route, () => mySeq === seq);
  } catch (e) {
    console.warn(e);
    // Without its texts a page has no words of its own. One that the Worker sent has them.
    if (mySeq !== seq) return;
    if (!(firstRender && path === page)) setHtml(app, html`<p class="noscript">locodeck did not load. <a class="link" href="${location.href}" onclick="location.reload()">Load it again</a></p>`);
    letGo();
    return;
  }
  // What is here is shown without waiting to hear which version is live: the answers to what is asked behind it say so.
  const isPassed = (await route?.view.isLate()) || hasPassed();
  if (mySeq !== seq) return;
  holdAddress(false);

  // the rail was on its way out, and is needed again
  if (layout === "shell" && shell?.root.inert) unpin(shell.root);
  // Where the page that is left stands, before anything changes: with the rail, when the next one has none. One that
  // was left before it and is still on show goes instead, since the one between them had nothing to show yet.
  const old = current?.ctx.root.isConnected ? current.ctx.root : null;
  const leaves = layout !== "shell" && shell?.mounted ? shell.root : (onTop ?? old);
  const at = leaves?.getBoundingClientRect();
  const places = placesIn(old);
  const unseen = old && leaves.contains(old) ? outOfSight(old) : [];
  // the page could be used until now, and the rail goes on
  closeAll(layout === "shell" ? shell?.root.querySelector(".rail") : null);
  // a page that is left with a text still tries to save it
  const saves = Boolean(current) && holdsText();
  current?.controller.abort();
  // the next page would come from another version than what is here
  if (isPassed && !saves && startOver()) return;
  let container;
  if (layout === "shell") {
    openShell().mount(app, leaves);
    shell.update({ section: route?.section || "", slug });
    container = shell.content;
  } else {
    shell?.unmount({ show: true });
    container = app;
  }
  // the shell brings its own <main>, and a page the Worker sent is there already
  const drawn = firstRender && path === page ? app.querySelector("main") : null;
  const root = drawn || document.createElement(layout === "shell" ? "div" : "main");
  if (!drawn) {
    root.className = layout === "shell" ? "view" : "view view--bare";
    // a page of the app that people see before they are in it has a foot, like the public ones; not the
    // window that edits a text on somebody's site
    const foot = layout === "bare" && route.public && !route.site && path !== "/edit" ? el(languageFoot()) : null;
    // The page that is left stays in its place in the document, since what moves there begins its motion again
    // when it is put elsewhere. The new one stands before it, for whoever looks for something on the page.
    if (!foot) partWith(app.querySelector(":scope > .foot--bare"), "fade");
    for (const x of [...container.childNodes]) {
      if (x === leaves) continue;
      // the rail can still be fading, and is needed again
      if (x === shell?.root) unpin(x);
      x.remove();
    }
    container.prepend(root, ...(foot ? [foot] : []));
    if (leaves?.isConnected) {
      pin(leaves, at);
      skip(unseen);
    }
  }
  if (!firstRender) window.scrollTo(0, 0);

  const shown = { saves, path, match, query, since, from, mod: null, ...openContext(root, { path, match, query, since, served: Boolean(drawn) }) };
  current = shown;
  const { ctx } = shown;

  try {
    if (!route) {
      ctx.setTitle(t("app.noPage"));
      setHtml(
        root,
        emptyState({ page: true, icon: "search", palette: "violet", title: t("gone.title"), actions: html`<a class="btn btn--lang btn--lg" href="#/projects">${t("word.projects")}</a>` }),
      );
      return;
    }
    const mod = await coming;
    if (mySeq !== seq) return;
    shown.mod = mod;
    drawFrom(from ?? []);
    const drawing = mod.render(ctx);
    if (!drawn) {
      await Promise.race([drawing, turn()]);
      // one that still has nothing to show leaves the page before over it
      if (!root.hasChildNodes()) await drawing;
      if (mySeq === seq) {
        comeIn(root, places, leaves);
        letGo();
      }
    }
    await drawing;
    if (mySeq !== seq) return;
    if (layout === "shell") {
      settleLanguage().catch((err) => console.warn(err));
      if (!isStocked) whenIdle(stock);
      isStocked = true;
    }
    keepUp(shown).catch((err) => console.warn(err));
    if (!firstRender && layout === "shell" && !root.contains(document.activeElement) && !document.querySelector("dialog[open]")) {
      shell.content.focus({ preventScroll: true });
    }
  } catch (e) {
    if (mySeq !== seq) return;
    if (!(e instanceof ApiError) && !ctx.signal.aborted && e?.name !== "AbortError" && !ctx.served) {
      shown.isBroken = true;
      const isPassed = (await isThere()) && (await isOutdated());
      if (mySeq !== seq || (isPassed && startOver())) return;
    }
    failed(e, shown);
  } finally {
    firstRender = false;
    if (mySeq === seq) letGo();
  }
}

function failed(e, { controller, ctx, match }) {
  if (controller.signal.aborted || e?.name === "AbortError") return;
  if (e?.status === 401) return;
  // a page that the Worker sent can be read without what makes it move
  if (ctx.served) return void console.warn(e);
  // a paused member is expected, not a failure: the page names the project it explains
  if (isSeatSuspended(e) && match?.params.slug) ctx.setTitle(t("paused.title"), match.params.slug);
  else console.warn(e);
  setHtml(ctx.root, errorState(e, { page: true }));
}

// ---------- a page that is out of date ----------

// A page that was drawn from what is kept asks again behind it, and takes in what turns out to be different.
async function keepUp(shown) {
  const { ctx, mod, match, query, since } = shown;
  const from = shown.from ?? (await needsOf(mod, match, query));
  if (ctx.isLeft) return;
  if (!shown.from) drawFrom(from);
  shown.from = from;
  const old = from.filter((path) => !isSince(path, since));
  if (old.length) {
    // what was changed a moment ago belongs into the answer
    if (writing()) await allSent();
    // an answer that it is gone, or not allowed any more, is news as well
    await Promise.all(old.map((path) => ask(path).catch(() => {})));
  }
  await entrance;
  // Nothing is taken from under a hand: not while somebody types or chooses, or something is on its way. That can
  // still be refused, and the page may show it already.
  const calm = async (isCalm) => {
    while (!ctx.isLeft && !isCalm()) await new Promise((go) => setTimeout(go, 250));
    return !ctx.isLeft;
  };
  const isFree = () => !writing() && !document.querySelector("dialog[open], .menu");
  if (!(await calm(isFree)) || !isNews()) return;
  // it can be the word of a page that was left, which knows nothing of what was done here since
  await Promise.all(from.filter(isWrong).map((path) => ask(path).catch(() => {})));
  if (!(await calm(isFree)) || !isNews()) return;
  try {
    if (ctx.renew && (await ctx.renew()) !== false) {
      if (!ctx.isLeft) drawFrom(from);
      return;
    }
  } catch (e) {
    // it is gone, or not for this account any more
    if (isGone(e)) return failed(e, shown);
    throw e;
  }
  if (await calm(() => isFree() && !holdsText() && !ctx.root.querySelector(IN_HAND))) await redraw(shown);
}

// What would be gone when a page is drawn again: a form that somebody fills in, also by choosing only, and a secret
// that is on show once ([data-mine]).
const IN_HAND = `:is(${HELD}), [data-mine]:not([hidden]), input:focus, textarea:focus`;

// The way down to an element, to find the same one in a page that was drawn anew.
function wayTo(x, root) {
  const way = [];
  for (; x !== root; x = x.parentElement) way.unshift([...x.parentElement.children].indexOf(x));
  return way;
}

async function redraw(shown) {
  const { mod } = shown;
  // what was chosen since the page opened stands in the address, also in the path of one that has parts
  const { path, query } = parseHash();
  const match = matchRoute(path);
  const isHere = match?.route.view === shown.match.route.view && match.params.slug === shown.match.params.slug;
  const now = { ...shown, ...(isHere ? { path, match, query } : {}) };
  const from = await needsOf(mod, now.match, now.query).catch(() => []);
  if (shown.ctx.isLeft) return;
  const old = shown.ctx.root;
  const focused = old !== document.activeElement && old.contains(document.activeElement) ? document.activeElement : null;
  const way = focused ? wayTo(focused, old) : [];
  const y = window.scrollY;
  const root = old.cloneNode(false);
  shown.controller.abort();
  old.replaceWith(root);
  // the page that was left before this one may still be saving its text
  const next = { ...now, from, ...openContext(root, now) };
  current = next;
  drawFrom(from);
  try {
    const drawing = next.mod.render(next.ctx);
    await Promise.race([drawing, turn()]);
    if (next.controller.signal.aborted) return;
    // it is the same page, so nothing comes in again
    for (const a of root.getAnimations({ subtree: true })) if (a.effect.getComputedTiming().endTime !== Infinity) a.finish();
    window.scrollTo(0, y);
    const same = focused && way.reduce((x, i) => x?.children[i], root);
    if (same?.localName === focused?.localName) same?.focus({ preventScroll: true });
    await drawing;
  } catch (e) {
    failed(e, next);
  }
}

// ---------- ahead of a press ----------

async function makeReady(link) {
  if (!speaks()) return;
  const { path, query } = parseHash(link.hash);
  const match = matchRoute(path);
  if (!match) return;
  const at = Date.now();
  const { hash } = link;
  // a page in front of the app has the texts of the app, and the public page before it may have others
  const [mod] = await Promise.all([match.route.view(), readTexts(readerLanguage(), ["common", "app", "errors"])]);
  if (!getToken() || match.route.public || !mod.needs) return;
  if (match.params.slug) await ensureListed(match.params.slug);
  lately = lately.filter((time) => at - time < AHEAD_FOR);
  // going to and fro over the same links asks for each once
  const old = (await needsOf(mod, match, query)).filter((path) => !isSince(path, at - AHEAD_FOR));
  if (!old.length || lately.length + old.length > AHEAD) return;
  lately.push(...old.map(() => at));
  ready = { hash, at };
  await Promise.all(old.map(ask));
}

// what goes wrong with it is said when the page opens
whenLikely('a[href*="#/"]', (link) => makeReady(link).catch(() => {}));
readPagesAhead();
installQuestions();

// What was changed and is not stored yet would be lost with the tab, and a text that could not be stored as well. That
// one is still there when the app loads itself anew.
addEventListener("beforeunload", (e) => (writing() || (isAnyLeft() && !isLoadingAnew)) && e.preventDefault());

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
  isAnyOpen() ||
  [...document.querySelectorAll('textarea, input:not([type="search"], [type="file"])')].some((field) => typedIn.has(field) && field.value !== field.defaultValue && !field.closest("[inert]"));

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
  dropProject(slug);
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
onTakenBack((slug) => {
  if (!current?.mod || (current.ctx.params.slug ?? slug) !== slug) return;
  return current.ctx.refresh ? current.ctx.refresh() : keepUp(current).catch((err) => console.warn(err));
});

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
