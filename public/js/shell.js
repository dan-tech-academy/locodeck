// App shell: the navigation rail and the page beside it. On phones the rail is a toolbar that
// floats at the bottom, and its `late` items move into the account menu. The shell persists across
// navigations; only the page is re-rendered.
import { language, t } from "./i18n.js";
import { openLanguages } from "./language-list.js";
import { LANGUAGES } from "./languages.js";
import { html, el, initials, renewHtml, setHtml } from "./ui/dom.js";
import { icon, logoMark } from "./ui/icons.js";
import { personShape } from "./ui/look.js";
import { openMenu } from "./ui/menu.js";
import { projectPath } from "./api.js";
import { getMe, getProject, lastProject, setLastProject, onSessionChange, getAuthConfig } from "./session.js";
import { isKept, read } from "./store.js";
import { isDark, setTheme } from "./theme.js";
import { createBell } from "./views/bell.js";

const projectHref = (slug, path = "") => `#/p/${encodeURIComponent(slug)}${path}`;

const projectItems = (slug, name) => [
  { id: "project", label: name, icon: "deck", href: projectHref(slug) },
  { id: "strings", label: t("word.strings"), icon: "strings", href: projectHref(slug, "/translations") },
  { id: "files", label: t("shell.files"), icon: "files", href: projectHref(slug, "/io") },
  { id: "settings", label: t("shell.settings"), icon: "settings", href: projectHref(slug, "/settings"), late: true },
];
const allProjects = () => ({ id: "projects", label: t("word.projects"), icon: "folder", href: "#/projects" });
const accountItems = (billing) => [
  { id: "team", label: t("shell.team"), icon: "users", href: "#/team" },
  { id: "connect", label: t("shell.connect"), icon: "plug", href: "#/developers", late: true },
  // an instance that sells nothing has no plans to show
  ...(billing ? [{ id: "plan", label: t("shell.plan"), icon: "credit-card", href: "#/billing", late: true }] : []),
];

function link(item, section) {
  return html`<a class="rail__link${item.late ? " rail__link--late" : ""}" data-id="${item.id}" href="${item.href}" aria-label="${item.label}" ${item.id === section ? html`aria-current="page"` : ""}><span class="rail__pip">${icon(item.icon)}</span><b>${item.label}</b></a>`;
}

export function createShell({ onLogout, onLanguage }) {
  const root = el(html`<div class="app">
    <button type="button" class="skip-link">${t("shell.skip")}</button>
    <nav class="rail" aria-label="${t("shell.main")}">
      <a class="rail__logo" href="#/projects" aria-label="${t("shell.allProjects")}">${logoMark()}</a>
      <div class="rail__items" data-items="project"></div>
      <span class="rail__gap"></span>
      <div class="rail__items" data-items="account"></div>
      <button type="button" class="rail__me" aria-label="${t("shell.account")}" aria-haspopup="menu" aria-expanded="false"></button>
    </nav>
    <main class="page" id="main" tabindex="-1"></main>
  </div>`);

  const content = root.querySelector(".page");
  const projectNav = root.querySelector('[data-items="project"]');
  const accountNav = root.querySelector('[data-items="account"]');
  const meBtn = root.querySelector(".rail__me");
  const bell = createBell();
  meBtn.before(bell.el);
  const phone = window.matchMedia("(max-width: 920px)");
  let state = { section: "", slug: "" };
  // the project whose pages the rail offers: the open one, else the last one opened
  let shown = "";
  let me = null;
  let billing = false;
  // whether there is more than a password to log in with
  let waysIn = false;

  const names = new Map();
  const items = () => (shown ? projectItems(shown, names.get(shown) || shown) : [allProjects()]);

  // The links stay when another one is chosen, with whatever moves on them.
  function paintItems() {
    renewHtml(projectNav, html`${items().map((i) => link(i, state.section))}`);
    renewHtml(accountNav, html`${accountItems(billing).map((i) => link(i, state.section))}`);
  }

  function paint() {
    shown = state.section === "projects" ? "" : state.slug || lastProject();
    paintItems();
    if (shown) nameProject(shown);
  }

  async function nameProject(slug) {
    const put = ({ name }) => {
      if (names.get(slug) === name) return;
      names.set(slug, name);
      if (shown === slug) paintItems();
    };
    try {
      // what is kept is there before the next frame, and a project that was read long ago is asked for behind it
      if (isKept(projectPath(slug))) put(await read(projectPath(slug)));
      put(await getProject(slug));
    } catch (e) {
      // a project that is gone leaves the rail; the page itself says so when it is the open one
      if (e?.status === 404 && lastProject() === slug) {
        setLastProject("");
        if (!state.slug) paint();
      }
    }
  }

  async function paintMe() {
    try {
      me = await getMe();
      setHtml(meBtn, personShape(me));
      meBtn.setAttribute("aria-label", t("shell.accountOf", { initials: initials(me.name || me.email), name: me.name || me.email }));
    } catch {
      // the unauthorized handler leads to the log-in page
    }
  }

  async function paintConfig() {
    const config = await getAuthConfig();
    waysIn = config.email_code || config.providers.length > 0;
    if (config.billing === billing) return;
    billing = config.billing;
    paint();
  }

  function accountMenu() {
    const dark = isDark();
    const late = phone.matches ? [...items(), ...accountItems(billing)].filter((i) => i.late) : [];
    openMenu(meBtn, {
      align: "end",
      label: t("shell.account"),
      items: [
        { type: "header", label: me?.name || t("shell.signedIn"), description: me?.email || "" },
        ...late.map((i) => ({ label: i.label, icon: i.icon, href: i.href, current: i.id === state.section })),
        ...(phone.matches && shown ? [{ label: t("shell.allProjects"), icon: "folder", href: "#/projects" }] : []),
        { label: t("shell.memory"), icon: "library", href: "#/memory", current: state.section === "memory" },
        { label: t(dark ? "shell.light" : "shell.dark"), icon: dark ? "sun" : "moon", onSelect: () => setTheme(dark ? "light" : "dark") },
        { label: t("language.pick"), icon: "globe", meta: LANGUAGES[language()], onSelect: () => openLanguages(meBtn, { align: "end", onPick: onLanguage }) },
        ...(waysIn ? [{ label: t("shell.signIn"), icon: "key", href: "#/sign-in", current: state.section === "sign-in" }] : []),
        { label: t("shell.deleteAccount"), icon: "trash", href: "#/delete-account" },
        { label: t("do.logOut"), icon: "log-out", onSelect: () => onLogout() },
      ],
    });
  }

  meBtn.addEventListener("click", accountMenu);
  root.querySelector(".skip-link").addEventListener("click", () => content.focus());
  onSessionChange(() => {
    if (root.isConnected) paint();
  });

  return {
    root,
    content,
    mount(container) {
      if (root.parentElement === container) return;
      container.replaceChildren(root);
      me = null;
      setHtml(meBtn, personShape(null));
      paintMe();
      paintConfig();
      bell.start();
    },
    unmount() {
      if (!root.isConnected) return;
      bell.stop();
      root.remove();
    },
    update({ section = "", slug = "" } = {}) {
      state = { section, slug };
      if (slug) setLastProject(slug);
      paint();
    },
    // The page that was chosen is on its way: `inRail` when the rail has it, which marks it already.
    going(on, inRail = false) {
      root.querySelector(".rail__link[aria-current]")?.classList.toggle("is-going", on && inRail);
      if (on) content.setAttribute("aria-busy", "true");
      else content.removeAttribute("aria-busy");
    },
    get mounted() {
      return root.isConnected;
    },
  };
}
