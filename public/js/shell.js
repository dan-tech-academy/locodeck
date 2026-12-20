// App shell: sidebar (brand, project switcher, project and workspace navigation),
// topbar (drawer button, breadcrumb, account menu) and the main content region.
// The shell persists across navigations; only the main region is re-rendered.
import { html, el, initials } from "./ui/dom.js";
import { icon, logoMark } from "./ui/icons.js";
import { openMenu } from "./ui/menu.js";
import { getMe, getProject, listProjects, lastProject, setLastProject, onSessionChange, getAuthConfig, getBilling } from "./session.js";

const PROJECT_NAV = [
  { id: "overview", label: "Overview", icon: "layout-dashboard", path: "" },
  { id: "translations", label: "Translations", icon: "table", path: "/translations" },
  { id: "languages", label: "Languages", icon: "globe", path: "/languages" },
  { id: "io", label: "Import / Export", icon: "arrow-up-down", path: "/io" },
  { id: "settings", label: "Settings", icon: "settings", path: "/settings" },
];

// Billing shows only where the instance sells plans, and Admin only to its admins; both start
// hidden and appear once the instance settings and the account's billing state are known.
const GLOBAL_NAV = [
  { id: "projects", label: "Projects", icon: "folder", href: "#/projects" },
  { id: "team", label: "Team", icon: "users", href: "#/team" },
  { id: "developers", label: "Developers", icon: "terminal", href: "#/developers" },
  { id: "api", label: "API reference", icon: "book-open", href: "#/api" },
  { id: "billing", label: "Billing", icon: "credit-card", href: "#/billing", hidden: true },
  { id: "admin", label: "Admin", icon: "shield-check", href: "#/admin", hidden: true },
];

export function createShell({ onLogout, onNewProject }) {
  const root = el(html`<div class="shell" data-drawer="closed">
    <button type="button" class="skip-link" data-action="skip">Skip to content</button>
    <aside class="sidebar" id="sidebar" aria-label="Main navigation">
      <div class="sidebar__brand">
        <a class="brand" href="#/projects">${logoMark()}<span>locodeck</span></a>
        <button type="button" class="btn btn--ghost btn--icon btn--sm sidebar__close" data-action="close-drawer" aria-label="Close navigation">${icon("x")}</button>
      </div>
      <div class="sidebar__switcher">
        <button type="button" class="switcher" data-action="switch-project" aria-haspopup="menu" aria-expanded="false">
          <span class="switcher__text"><span class="switcher__name">Select a project</span><span class="switcher__slug"></span></span>
          ${icon("chevrons-up-down")}
        </button>
      </div>
      <nav class="nav" aria-label="Project" data-nav="project" hidden></nav>
      <nav class="nav" aria-label="Workspace" data-nav="global">
        <div class="nav__label">Workspace</div>
        ${GLOBAL_NAV.map((n) => html`<a class="nav__link" href="${n.href}" data-section="${n.id}" ${n.hidden ? "hidden" : ""}>${icon(n.icon)}<span>${n.label}</span></a>`)}
      </nav>
    </aside>
    <div class="drawer-backdrop" data-action="close-drawer" hidden></div>
    <div class="main">
      <header class="topbar">
        <button type="button" class="btn btn--ghost btn--icon topbar__menu" data-action="open-drawer" aria-label="Open navigation" aria-controls="sidebar" aria-expanded="false">${icon("menu")}</button>
        <nav class="crumbs" aria-label="Breadcrumb"><ol></ol></nav>
        <div class="topbar__right">
          <button type="button" class="user-btn" data-action="user-menu" aria-haspopup="menu" aria-expanded="false" aria-label="Account menu" data-tip="Account">
            <span class="avatar" aria-hidden="true">··</span>
          </button>
        </div>
      </header>
      <main class="content" id="main" tabindex="-1"></main>
    </div>
  </div>`);

  const sidebar = root.querySelector(".sidebar");
  const backdrop = root.querySelector(".drawer-backdrop");
  const mainCol = root.querySelector(".main");
  const content = root.querySelector(".content");
  const projectNav = root.querySelector('[data-nav="project"]');
  const switcher = root.querySelector(".switcher");
  const menuBtn = root.querySelector(".topbar__menu");
  const userBtn = root.querySelector(".user-btn");
  const crumbsOl = root.querySelector(".crumbs ol");
  let state = { section: "", slug: "" };
  let me = null;

  function openDrawer() {
    root.dataset.drawer = "open";
    backdrop.hidden = false;
    mainCol.inert = true;
    menuBtn.setAttribute("aria-expanded", "true");
    sidebar.querySelector(".nav__link, .switcher")?.focus();
  }

  function closeDrawer({ restoreFocus = true } = {}) {
    if (root.dataset.drawer !== "open") return;
    root.dataset.drawer = "closed";
    backdrop.hidden = true;
    mainCol.inert = false;
    menuBtn.setAttribute("aria-expanded", "false");
    if (restoreFocus) menuBtn.focus();
  }

  async function switchProjectMenu() {
    let projects = [];
    try {
      projects = await listProjects();
    } catch {
      projects = [];
    }
    const current = state.slug || lastProject();
    openMenu(switcher, {
      label: "Switch project",
      search: projects.length > 7,
      searchPlaceholder: "Find a project",
      items: [
        { type: "label", label: projects.length ? "Projects" : "No projects yet" },
        ...projects.map((p) => ({
          label: p.name,
          description: p.slug,
          keywords: p.slug,
          href: `#/p/${encodeURIComponent(p.slug)}`,
          meta: p.slug === current ? "Current" : "",
        })),
        { type: "separator" },
        { label: "All projects", icon: "folder", href: "#/projects" },
        { label: "New project", icon: "plus", onSelect: () => onNewProject?.() },
      ],
    });
  }

  async function userMenu() {
    try {
      me = me || (await getMe());
    } catch {
      me = null;
    }
    openMenu(userBtn, {
      align: "end",
      label: "Account",
      items: [
        { type: "header", label: me?.name || "Signed in", description: me?.email || "" },
        { type: "separator" },
        { label: "Developers", icon: "terminal", href: "#/developers" },
        { label: "API reference", icon: "book-open", href: "#/api" },
        { type: "separator" },
        { label: "Log out", icon: "log-out", onSelect: () => onLogout?.() },
      ],
    });
  }

  root.addEventListener("click", (e) => {
    const t = e.target.closest("[data-action]");
    if (!t) {
      if (e.target.closest(".sidebar a[href]")) closeDrawer({ restoreFocus: false });
      return;
    }
    const a = t.dataset.action;
    if (a === "open-drawer") openDrawer();
    else if (a === "close-drawer") closeDrawer();
    else if (a === "switch-project") switchProjectMenu();
    else if (a === "user-menu") userMenu();
    else if (a === "skip") content.focus();
  });
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && root.dataset.drawer === "open") closeDrawer();
  });
  window.addEventListener("resize", () => {
    if (window.innerWidth > 900) closeDrawer({ restoreFocus: false });
  });

  function renderProjectNav(slug, active) {
    if (!slug) {
      projectNav.hidden = true;
      projectNav.innerHTML = "";
      return;
    }
    projectNav.hidden = false;
    projectNav.innerHTML = String(html`<div class="nav__label">Project</div>${PROJECT_NAV.map(
      (n) =>
        html`<a class="nav__link" href="#/p/${encodeURIComponent(slug)}${n.path}" data-section="${n.id}" ${n.id === active ? html`aria-current="page"` : ""}>${icon(n.icon)}<span>${n.label}</span></a>`,
    )}`);
  }

  async function renderSwitcher(slug) {
    const nameEl = switcher.querySelector(".switcher__name");
    const slugEl = switcher.querySelector(".switcher__slug");
    if (!slug) {
      nameEl.textContent = "Select a project";
      slugEl.textContent = "";
      switcher.classList.add("switcher--empty");
      return;
    }
    switcher.classList.remove("switcher--empty");
    slugEl.textContent = slug;
    try {
      const p = await getProject(slug);
      if (state.slug === slug || (!state.slug && lastProject() === slug)) nameEl.textContent = p.name;
    } catch (e) {
      if (e?.status === 404 && lastProject() === slug) {
        setLastProject("");
        if (!state.slug) {
          renderProjectNav("", "");
          renderSwitcher("");
        }
      }
      nameEl.textContent = slug;
    }
  }

  async function renderUser() {
    try {
      me = await getMe();
      const av = userBtn.querySelector(".avatar");
      av.textContent = initials(me.name || me.email);
      userBtn.setAttribute("aria-label", `Account menu for ${me.email}`);
    } catch {
      // the unauthorized handler redirects to login
    }
  }

  // GET /v1/billing is asked only when billing is on: an instance without it has no plans to
  // show, and its admins reach the admin page by its address.
  async function renderAccountNav() {
    const billingLink = root.querySelector('[data-nav="global"] [data-section="billing"]');
    const adminLink = root.querySelector('[data-nav="global"] [data-section="admin"]');
    const { billing } = await getAuthConfig();
    billingLink.hidden = !billing;
    let admin = false;
    if (billing) {
      try {
        admin = (await getBilling())?.admin === true;
      } catch {
        admin = false;
      }
    }
    adminLink.hidden = !admin;
  }

  function update({ section = "", slug = "" } = {}) {
    state = { section, slug };
    if (slug) setLastProject(slug);
    const navSlug = slug || lastProject();
    renderProjectNav(navSlug, slug ? section : "");
    renderSwitcher(navSlug);
    for (const a of root.querySelectorAll('[data-nav="global"] .nav__link')) {
      if (a.dataset.section === section) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    }
    closeDrawer({ restoreFocus: false });
  }

  function setCrumbs(crumbs) {
    crumbsOl.innerHTML = String(
      html`${crumbs.map((c, i) =>
        i === crumbs.length - 1
          ? html`<li><span aria-current="page" class="truncate">${c.label}</span></li>`
          : html`<li class="crumbs__parent"><a href="${c.href}" class="truncate">${c.label}</a></li>`,
      )}`,
    );
  }

  onSessionChange(() => {
    if (root.isConnected) renderSwitcher(state.slug || lastProject());
  });

  return {
    root,
    content,
    mount(container) {
      if (root.parentElement !== container) {
        container.replaceChildren(root);
        me = null;
        renderUser();
        renderAccountNav();
      }
    },
    unmount() {
      if (root.isConnected) root.remove();
    },
    update,
    setCrumbs,
    closeDrawer,
    get mounted() {
      return root.isConnected;
    },
  };
}
