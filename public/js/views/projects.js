// Projects: cards with per-language coverage, create dialog, empty state.
import { api, projectPath } from "../api.js";
import { listProjects } from "../session.js";
import { html, fmtNumber, fmtPercent, fmtDate, plural } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { pageHeader, emptyState, coverageBar, coverageParts } from "../ui/widgets.js";
import { createProjectDialog } from "./shared.js";

const MAX_LANGS = 4;

function cardSkeleton() {
  return html`<div class="pcard pcard--skeleton" aria-hidden="true">
    <span class="skel skel--title" style="width: 45%"></span>
    <span class="skel" style="width: 30%"></span>
    <div class="stack" style="gap: var(--space-3); margin-top: var(--space-2)">
      <span class="skel" style="width: 90%"></span><span class="skel" style="width: 80%"></span><span class="skel" style="width: 85%"></span>
    </div>
  </div>`;
}

function overall(stats) {
  const targets = stats.languages.filter((l) => !l.is_base);
  const total = stats.total_keys * targets.length;
  const done = targets.reduce((a, l) => a + (l.translated || 0), 0);
  return total ? (done / total) * 100 : null;
}

function langRows(stats) {
  const targets = stats.languages.filter((l) => !l.is_base);
  if (!targets.length) return html`<p class="pcard__hint">Only the base language so far. Add a language to start translating.</p>`;
  const shown = targets.slice(0, MAX_LANGS);
  return html`<ul class="pcard__langs">
    ${shown.map((l) => {
      const c = coverageParts(l);
      return html`<li class="pcard__lang">
        <span class="pcard__tag mono">${l.tag}</span>
        ${coverageBar(l, { size: "sm" })}
        <span class="pcard__pct num">${c.total ? fmtPercent(c.pctTranslated) : "0%"}</span>
      </li>`;
    })}
    ${targets.length > MAX_LANGS ? html`<li class="pcard__more">${plural(targets.length - MAX_LANGS, "more language")}</li>` : ""}
  </ul>`;
}

function card(p, stats) {
  const href = `#/p/${encodeURIComponent(p.slug)}`;
  if (!stats) {
    return html`<a class="pcard" href="${href}">
      <span class="pcard__head"><span class="pcard__name">${p.name}</span></span>
      <span class="pcard__slug mono">${p.slug}</span>
      <p class="pcard__hint">Coverage could not load. Open the project to retry.</p>
    </a>`;
  }
  const base = stats.languages.find((l) => l.is_base);
  const pct = overall(stats);
  return html`<a class="pcard" href="${href}">
    <span class="pcard__head">
      <span class="pcard__name">${p.name}</span>
      ${pct === null ? "" : html`<span class="pcard__overall num" data-tip="Translated across target languages">${fmtPercent(pct)}</span>`}
    </span>
    <span class="pcard__slug mono">${p.slug}</span>
    <span class="pcard__meta">${plural(stats.total_keys, "key")} · ${plural(stats.languages.length, "language")} · base <span class="mono">${base?.tag || "none"}</span></span>
    ${langRows(stats)}
    <span class="pcard__foot">Created ${fmtDate(p.created_at)}</span>
  </a>`;
}

export async function render(ctx) {
  ctx.setTitle("Projects");
  ctx.setCrumbs([{ label: "Projects" }]);
  ctx.root.innerHTML = String(html`<div class="page">
    ${pageHeader({
      title: "Projects",
      description: "Each project holds the keys and translations of one app or site.",
      actions: html`<button type="button" class="btn btn--primary" data-action="new-project">${icon("plus")}<span>New project</span></button>`,
    })}
    <div class="pgrid" data-list aria-busy="true">${[0, 1, 2].map(cardSkeleton)}</div>
  </div>`);
  ctx.root.addEventListener(
    "click",
    (e) => {
      if (e.target.closest('[data-action="new-project"]')) createProjectDialog();
    },
    { signal: ctx.signal },
  );

  const list = ctx.root.querySelector("[data-list]");
  const projects = await listProjects({ force: true });
  if (ctx.signal.aborted) return;
  list.removeAttribute("aria-busy");
  if (!projects.length) {
    list.outerHTML = String(
      html`<div class="panel">${emptyState({
        icon: "folder",
        title: "Create your first project",
        text: "A project holds the keys and translations of one app. You can also create and sync projects from the CLI, or let an AI agent do it over MCP.",
        actions: html`<button type="button" class="btn btn--primary" data-action="new-project">${icon("plus")}<span>New project</span></button>
          <a class="btn" href="#/developers/cli">${icon("terminal")}<span>Set up the CLI</span></a>
          <a class="btn" href="#/developers/mcp">${icon("bot")}<span>Connect an agent</span></a>`,
      })}</div>`,
    );
    return;
  }
  const stats = await Promise.all(
    projects.map((p) => api(projectPath(p.slug, "/stats"), { signal: ctx.signal }).catch((e) => (e?.name === "AbortError" ? Promise.reject(e) : null))),
  );
  if (ctx.signal.aborted) return;
  list.innerHTML = String(html`${projects.map((p, i) => card(p, stats[i]))}`);
  list.setAttribute("aria-label", `${fmtNumber(projects.length)} projects`);
}
