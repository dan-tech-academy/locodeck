// Dashboard entry: routes, layouts (app shell or focused) and the view lifecycle.
// Each navigation renders into a fresh root element with its own AbortSignal, so
// listeners and requests of the previous view can never touch the new one.
import { defineRoute, startRouter, parseHash, matchRoute, navigate, currentHash, safeNext } from "./router.js";
import { getToken, setToken, onUnauthorized } from "./api.js";
import { createShell } from "./shell.js";
import { clearSession, logout } from "./session.js";
import { installGlobalUi, errorState, emptyState, isSeatSuspended } from "./ui/widgets.js";
import { closeMenu } from "./ui/menu.js";
import { toast } from "./ui/toast.js";
import { html } from "./ui/dom.js";

const app = document.getElementById("app");

const view = (name) => () => import(`./views/${name}.js`);

defineRoute("/login", view("auth"), { layout: "focus", public: true, authMode: "login" });
defineRoute("/signup", view("auth"), { layout: "focus", public: true, authMode: "signup" });
defineRoute("/authorize/:id", view("authorize"), { layout: "focus", public: true });
defineRoute("/device", view("device"), { layout: "focus", public: true });
defineRoute("/pricing", view("pricing"), { layout: "focus", public: true });
defineRoute("/projects", view("projects"), { section: "projects" });
defineRoute("/team", view("team"), { section: "team" });
// An invite link is sent by hand; signed out, it leads to log in or sign up and back here.
defineRoute("/invites", view("invites"), { section: "invites" });
defineRoute("/invites/:id", view("invites"), { section: "invites" });
defineRoute("/p/:slug", view("overview"), { section: "overview" });
defineRoute("/p/:slug/translations", view("translations"), { section: "translations" });
defineRoute("/p/:slug/languages", view("languages"), { section: "languages" });
defineRoute("/p/:slug/io", view("io"), { section: "io" });
defineRoute("/p/:slug/settings", view("settings"), { section: "settings" });
defineRoute("/developers", view("developers"), { section: "developers" });
defineRoute("/developers/:tab", view("developers"), { section: "developers" });
defineRoute("/api", view("api-reference"), { section: "api" });
defineRoute("/api/:operationId", view("api-reference"), { section: "api" });
defineRoute("/billing", view("billing"), { section: "billing" });
defineRoute("/admin", view("admin"), { section: "admin" });

async function doLogout() {
  await logout();
  toast("Logged out", { type: "info" });
  navigate("#/login", { replace: true });
}

const shell = createShell({
  onLogout: doLogout,
  onNewProject: async () => {
    const { createProjectDialog } = await import("./views/shared.js");
    createProjectDialog();
  },
});

let current = null;
let seq = 0;
let firstRender = true;

function setTitle(...parts) {
  document.title = [...parts.filter(Boolean), "locodeck"].join(" · ");
}

async function render() {
  const mySeq = ++seq;
  closeMenu();
  for (const d of document.querySelectorAll("dialog[open]")) d.close();

  const { path, query } = parseHash();
  if (path === "/") {
    navigate(getToken() ? "#/projects" : "#/login", { replace: true });
    return;
  }
  const match = matchRoute(path);
  const route = match?.route;
  if (route && !route.public && !getToken()) {
    navigate(`#/login?next=${encodeURIComponent(currentHash())}`, { replace: true });
    return;
  }
  if (route?.authMode && getToken()) {
    navigate(safeNext(query.get("next")) || "#/projects", { replace: true });
    return;
  }
  if (!route && !getToken()) {
    navigate("#/login", { replace: true });
    return;
  }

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
  const root = document.createElement("div");
  root.className = "view";
  container.replaceChildren(root);
  if (!firstRender) window.scrollTo(0, 0);

  const ctx = {
    root,
    params: match?.params || {},
    query,
    route,
    signal: controller.signal,
    setTitle,
    setCrumbs: (c) => shell.setCrumbs(c),
    navigate,
    rerender: render,
  };
  current = { controller, ctx };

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
      setTitle("Page not found");
      shell.setCrumbs([{ label: "Page not found" }]);
      root.innerHTML = String(
        html`<div class="page">${emptyState({
          icon: "alert-circle",
          title: "Page not found",
          text: "The link may be old, or the page moved.",
          actions: html`<a class="btn btn--primary" href="#/projects">Go to projects</a>`,
        })}</div>`,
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
    if (isSeatSuspended(e) && match?.params.slug) {
      setTitle("Access paused", match.params.slug);
      shell.setCrumbs([{ label: "Projects", href: "#/projects" }, { label: match.params.slug }]);
    } else console.warn(e);
    root.innerHTML = String(html`<div class="page">${errorState(e)}</div>`);
  } finally {
    firstRender = false;
  }
}

let expiredNotice = false;
onUnauthorized(() => {
  setToken("");
  clearSession();
  const h = currentHash();
  // these pages sign in inline, or are public, and stay where they are
  if (["#/authorize/", "#/device", "#/login", "#/signup", "#/pricing"].some((p) => h.startsWith(p))) return;
  if (!expiredNotice) {
    expiredNotice = true;
    toast("Your session ended", { type: "info", detail: "Log in again to continue." });
    setTimeout(() => {
      expiredNotice = false;
    }, 4000);
  }
  navigate(`#/login?next=${encodeURIComponent(h)}`, { replace: true });
});

installGlobalUi();
startRouter(render);
