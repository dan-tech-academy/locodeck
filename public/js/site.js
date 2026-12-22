// The header and footer of the public pages, and what they all link to.
import { getToken } from "./api.js";
import { html } from "./ui/dom.js";
import { icon, logoMark } from "./ui/icons.js";

export const REPO_URL = "https://github.com/dan-tech-academy/locodeck";

// The logo with the name beside it; a link home unless the page must not be left by accident.
export function brand({ href = "#/" } = {}) {
  return href ? html`<a class="logo" href="${href}">${logoMark()}<span>locodeck</span></a>` : html`<span class="logo">${logoMark()}<span>locodeck</span></span>`;
}

// `page` is the route it stands on, whose own link is left out. On a phone only the one button that
// people come back for stays; the rest is in the footer.
export function siteTop({ page = "", tone = "primary", cls = "top--page" } = {}) {
  const wide = (href, label) => (href === page ? "" : html`<a class="btn btn--text is-wide" href="${href}">${label}</a>`);
  return html`<header class="top${cls ? ` ${cls}` : ""}">
    ${brand()}
    <nav class="top__nav" aria-label="Site">
      ${wide("#/pricing", "Pricing")}
      ${wide(REPO_URL, "GitHub")}
      ${getToken()
        ? html`<a class="btn btn--${tone}" href="#/projects">Projects</a>`
        : html`<a class="btn btn--text" href="#/login">Log in</a><a class="btn btn--${tone} is-wide" href="#/signup">Start free</a>`}
    </nav>
  </header>`;
}

export function siteFoot() {
  const link = (href, label) => html`<a class="btn btn--text btn--sm" href="${href}">${label}</a>`;
  return html`<footer class="foot"><span>locodeck</span>${link("#/pricing", "Pricing")}${link("#/terms", "Terms")}${link("#/privacy", "Privacy")}${link(REPO_URL, "GitHub")}</footer>`;
}

export const githubButton = (label = "GitHub", cls = "btn--ink btn--lg") => html`<a class="btn ${cls}" href="${REPO_URL}">${icon("github")}<span>${label}</span></a>`;
