// Dashboard entry: routes, layouts (beside the rail, or a page of its own) and the view lifecycle.
// Each navigation renders into a fresh root element with its own AbortSignal, so listeners and
// requests of the previous view can never touch the new one.
import { defineRoute, startRouter, parseHash, matchRoute, navigate, currentHash, safeNext } from "./router.js";
import { getToken, setToken, onRefused, onUnauthorized } from "./api.js";
import { createShell } from "./shell.js";
import { clearSession, getAuthConfig, getProject, invalidateProject, invalidateProjects, logout, onTakenBack, servedData } from "./session.js";
import { installGlobalUi, errorState, emptyState, isSeatSuspended } from "./ui/widgets.js";
import { closeMenu } from "./ui/menu.js";
import { toast } from "./ui/toast.js";
import { html, setHtml } from "./ui/dom.js";
import { withoutPolarToken } from "./plans.js";
import { refusedDetail } from "./rights.js";

const clean = withoutPolarToken(location.href);
if (clean) history.replaceState(history.state, "", clean);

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

const shell = createShell({
  onLogout: async () => {
    await logout();
    toast("Logged out", { type: "info" });
    navigate("#/login", { replace: true });
  },
});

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

  // a page that is left with a text still tries to save it
  const saves = Boolean(current) && holdsText();
  current?.controller.abort();
  const controller = new AbortController();
  const layout = route?.layout || "shell";
  let container;
  if (layout === "shell") {
    shell.mount(app);
    shell.update({ section: route?.section || "", slug: match?.params.slug || "" });
    container = shell.content;
  } else {
    shell.unmount();
    container = app;
  }
  // the shell brings its own <main>, and a page the Worker sent is there already
  const drawn = firstRender && path === page ? app.querySelector("main") : null;
  const root = drawn || document.createElement(layout === "shell" ? "div" : "main");
  if (!drawn) {
    root.className = layout === "shell" ? "view" : "view view--bare";
    container.replaceChildren(root);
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
      if (e.target.closest?.('[data-action="retry"]')) render();
    },
    { signal: controller.signal },
  );

  try {
    if (!route) {
      ctx.setTitle("Page not found");
      setHtml(
        root,
        emptyState({ page: true, icon: "search", palette: "violet", title: "Nothing here", actions: html`<a class="btn btn--lang btn--lg" href="#/projects">Projects</a>` }),
      );
      return;
    }
    const mod = await route.view();
    if (mySeq !== seq) return;
    await mod.render(ctx);
    if (!firstRender && layout === "shell" && !root.contains(document.activeElement) && !document.querySelector("dialog[open]")) {
      shell.content.focus({ preventScroll: true });
    }
  } catch (e) {
    if (controller.signal.aborted || e?.name === "AbortError" || mySeq !== seq) return;
    if (e?.status === 401) return;
    // a paused member is expected, not a failure: the page names the project it explains
    if (isSeatSuspended(e) && match?.params.slug) ctx.setTitle("Access paused", match.params.slug);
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
    toast("Your session ended", { type: "info", detail: "Log in again to continue." });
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
    .then((detail) => toast("You can’t do that now", { type: "error", detail }));
  return true;
});

// In place, so what is typed or runs there goes on. A page of no project may show something of every one.
onTakenBack((slug) => (current && (current.ctx.params.slug ?? slug) === slug ? current.ctx.refresh?.() : undefined));

installGlobalUi();
startRouter(render, { page: page || "/" });
