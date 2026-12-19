// Project overview: totals, per-language coverage, next steps and "Connect your app".
import { api, projectPath, enc } from "../api.js";
import { getProject, baseLanguage, ensureListed } from "../session.js";
import { html, fmtNumber, fmtPercent, plural } from "../ui/dom.js";
import { icon, stateGlyph } from "../ui/icons.js";
import { pageHeader, coverageBar, coverageParts, codeBlock, inlineCopy, tabsMarkup, wireTabs, skeletonLines } from "../ui/widgets.js";
import { addLanguageDialog, machineTranslateDialog, crumbsFor, notFoundProject, langName, langTagged, sameAsTag } from "./shared.js";
import { cliInstall, cliQuickstart, sdkSnippet, mcpUrl, restCurl } from "../snippets.js";
import { agentSetupPanel, mountAgentSetup } from "./agent-setup.js";
import { navigate } from "../router.js";

function kpi(label, value, sub = "", primary = false) {
  return html`<div class="kpi${primary ? " kpi--primary" : ""}">
    <span class="kpi__label">${label}</span>
    <span class="kpi__value num">${value}</span>
    ${sub ? html`<span class="kpi__sub">${sub}</span>` : ""}
  </div>`;
}

function coverageTable(slug, stats, base) {
  const href = (tag, missing) =>
    `#/p/${enc(slug)}/translations?langs=${enc([base.tag, tag].filter((v, i, a) => a.indexOf(v) === i).join(","))}${missing ? "&missing=1" : ""}`;
  // Reviewed and Machine are optional columns: they drop out when the panel is narrow, and the
  // coverage bar still shows the reviewed share.
  return html`<div class="table-wrap cov-wrap"><table class="table table--stack cov-table">
    <thead><tr>
      <th scope="col">Language</th>
      <th scope="col" class="cov-table__bar">Coverage</th>
      <th scope="col" class="num">Translated</th>
      <th scope="col" class="num col-opt">Reviewed</th>
      <th scope="col" class="num col-opt">Machine</th>
      <th scope="col" class="num">Missing</th>
      <th scope="col" class="cell-actions"><span class="sr-only">Actions</span></th>
    </tr></thead>
    <tbody>
      ${stats.languages.map((l) => {
        const c = coverageParts(l);
        const todo = !l.is_base && c.missing > 0;
        const name = langName(l);
        return html`<tr>
          <td><a class="lang-cell lang-cell--link" href="${href(l.tag, todo)}" data-tip="${todo ? `Translate the missing ${name} strings` : `Open ${name} in the editor`}"><span class="lang-cell__tag mono">${l.tag}</span>${sameAsTag(name, l.tag) ? "" : html`<span class="lang-cell__name">${name}</span>`}${l.is_base ? html`<span class="badge">Base</span>` : ""}</a></td>
          <td class="cov-table__bar"><span class="cov-cell">${coverageBar(l)}<span class="num cov-cell__pct">${c.total ? fmtPercent(c.pctTranslated) : "0%"}</span></span></td>
          <td class="num" data-label="Translated">${fmtNumber(c.translated)}<span class="subtle"> / ${fmtNumber(c.total)}</span></td>
          <td class="num col-opt" data-label="Reviewed">${fmtNumber(c.reviewed)}</td>
          <td class="num col-opt" data-label="Machine">${fmtNumber(c.machine)}</td>
          <td class="num" data-label="Missing">${c.missing ? html`<span class="missing-count">${fmtNumber(c.missing)}</span>` : html`<span class="subtle">0</span>`}</td>
          <td class="cell-actions">
            ${todo
              ? html`<button type="button" class="btn btn--ghost btn--icon btn--sm" data-action="mt" data-lang="${l.tag}" aria-label="Machine translate missing ${name} strings" data-tip="Machine translate missing">${icon("languages")}</button>`
              : ""}
            <a class="btn btn--ghost btn--icon btn--sm" href="${href(l.tag, todo)}" aria-label="${todo ? `Translate ${name}` : `Open ${name} in the editor`}" data-tip="${todo ? "Translate missing" : "Open in editor"}">${icon("arrow-right")}</a>
          </td>
        </tr>`;
      })}
    </tbody>
  </table></div>`;
}

function nextSteps(slug, stats) {
  const hasTargets = stats.languages.some((l) => !l.is_base);
  const hasKeys = stats.total_keys > 0;
  if (hasTargets && hasKeys) return "";
  const step = (done, title, text, action) => html`<li class="step${done ? " step--done" : ""}">
    <span class="step__mark" aria-hidden="true">${done ? icon("check") : ""}</span>
    <span class="step__text"><span class="step__title">${title}</span><span class="step__desc">${text}</span></span>
    ${done ? html`<span class="sr-only">Done</span>` : action}
  </li>`;
  return html`<section class="panel" aria-labelledby="next-steps">
    <div class="panel__head"><h2 class="panel__title" id="next-steps">Next steps</h2></div>
    <ol class="steps">
      ${step(true, "Create the project", "Done. The base language holds your source strings.", "")}
      ${step(hasKeys, "Add your strings", "Import a JSON, CSV, PO or XLIFF file, push from the CLI, or add keys by hand.", html`<a class="btn btn--sm" href="#/p/${enc(slug)}/io">Import a file</a>`)}
      ${step(hasTargets, "Add a target language", "Each language becomes a column in the editor.", html`<button type="button" class="btn btn--sm" data-action="add-language">Add language</button>`)}
    </ol>
  </section>`;
}

function connectPanel(slug, sample) {
  const lang = sample.lang;
  const install = cliInstall();
  const tabs = tabsMarkup(
    [
      { id: "cli", label: "CLI", icon: "terminal" },
      { id: "sdk", label: "In-context SDK", icon: "code" },
      { id: "mcp", label: "AI agents", icon: "bot" },
      { id: "api", label: "REST API", icon: "book-open" },
    ],
    "cli",
    { label: "Ways to connect" },
  );
  return html`<section class="panel connect" aria-labelledby="connect-title">
    <div class="panel__head"><h2 class="panel__title" id="connect-title">Connect your app</h2></div>
    <div class="connect__tabs">${tabs.list}</div>
    <div class="panel__body" ${tabs.panelAttrs("cli")}>
      <div class="stack">
        ${codeBlock(`${install.unix}\n\n${cliQuickstart(slug, lang)}`, { lang: "shell", label: "Terminal" })}
        <p class="muted">Windows and manual installs are on the <a href="#/developers/cli">Developers</a> page. Create a token under <a href="#/developers/tokens">Access tokens</a>.</p>
      </div>
    </div>
    <div class="panel__body" ${tabs.panelAttrs("sdk")}>
      <div class="stack">
        ${codeBlock(sdkSnippet(slug, lang, sample.key, sample.text, sample.namespace), { lang: "html", label: "HTML" })}
        <p class="muted">The SDK swaps in live translations; hold Alt and click text to edit it in place. Use a key with only the read scope on public pages. <a href="#/p/${enc(slug)}/settings">Create an API key</a>.</p>
      </div>
    </div>
    <div class="panel__body" ${tabs.panelAttrs("mcp")}>
      <div class="stack">
        <div class="field"><span class="field__label">MCP server URL</span>${inlineCopy(mcpUrl(), { label: "Copy MCP server URL" })}</div>
        ${codeBlock(`claude mcp add --transport http locodeck ${mcpUrl()}`, { lang: "shell", label: "Claude Code" })}
        <p class="muted">Agents sign in with OAuth and can then read keys, write translations and run machine translation. Setup for Claude, ChatGPT, Cursor, VS Code and Codex is on the <a href="#/developers/mcp">Developers</a> page.</p>
      </div>
    </div>
    <div class="panel__body" ${tabs.panelAttrs("api")}>
      <div class="stack">
        ${codeBlock(restCurl(`/v1/projects/${slug}/stats`), { lang: "shell", label: "curl" })}
        <p class="muted">Every dashboard action is a REST call. Browse them in the <a href="#/api">API reference</a>.</p>
      </div>
    </div>
  </section>`;
}

export async function render(ctx) {
  const { slug } = ctx.params;
  ctx.setTitle("Overview");
  ctx.root.innerHTML = String(html`<div class="page"><div class="page-head"><span class="skel skel--title"></span></div>${skeletonLines(4)}</div>`);
  let project;
  let stats;
  try {
    [project, stats] = await Promise.all([getProject(slug, { force: true }), ensureListed(slug).then(() => api(projectPath(slug, "/stats"), { signal: ctx.signal }))]);
  } catch (e) {
    if (e?.status === 404) {
      ctx.setCrumbs(crumbsFor(null, "Not found"));
      ctx.root.innerHTML = String(notFoundProject(slug));
      return;
    }
    throw e;
  }
  if (ctx.signal.aborted) return;
  const base = baseLanguage(project);
  ctx.setTitle(project.name);
  ctx.setCrumbs(crumbsFor(project, "Overview"));

  const targets = stats.languages.filter((l) => !l.is_base);
  const cells = stats.total_keys * targets.length;
  const translated = targets.reduce((a, l) => a + (l.translated || 0), 0);
  const reviewed = targets.reduce((a, l) => a + (l.reviewed || 0), 0);
  const missing = cells - translated;
  const sampleLang = targets[0]?.tag || base?.tag || "en";

  ctx.root.innerHTML = String(html`<div class="page">
    ${pageHeader({
      title: project.name,
      description: html`<span class="mono">${project.slug}</span> · base ${base ? langTagged(base, "mono") : ""}${project.auto_mt ? " · auto-translate on" : ""}`,
      actions: html`${targets.length ? html`<button type="button" class="btn" data-action="mt">${icon("languages")}<span>Machine translate</span></button>` : ""}
        <a class="btn btn--primary" href="#/p/${enc(slug)}/translations">${icon("table")}<span>Open editor</span></a>`,
    })}
    <div class="kpis">
      ${kpi("Translated", cells ? fmtPercent((translated / cells) * 100) : "None", cells ? `${fmtNumber(translated)} of ${fmtNumber(cells)} strings across ${plural(targets.length, "language")}` : targets.length ? "No keys yet" : "No target languages yet", true)}
      ${kpi("Keys", fmtNumber(stats.total_keys), project.languages.length ? `${plural(project.languages.length, "language")}` : "")}
      ${kpi("Reviewed", cells ? fmtPercent((reviewed / cells) * 100) : "None", cells ? `${fmtNumber(reviewed)} signed off` : "")}
      ${kpi("Missing", fmtNumber(Math.max(missing, 0)), missing > 0 ? "strings to translate" : cells ? "Everything is translated" : "")}
    </div>
    <div class="overview-grid">
      <div class="stack overview-main">
        ${stats.total_keys === 0 ? agentSetupPanel() : ""}
        ${nextSteps(slug, stats)}
        <section class="panel" aria-labelledby="coverage-title">
          <div class="panel__head">
            <h2 class="panel__title" id="coverage-title">Language coverage</h2>
            <span class="spacer"></span>
            <span class="legend" aria-hidden="true">
              <span class="legend__item"><span class="legend__swatch legend__swatch--reviewed"></span>Reviewed</span>
              <span class="legend__item"><span class="legend__swatch legend__swatch--translated"></span>Translated</span>
            </span>
          </div>
          ${coverageTable(slug, stats, base)}
        </section>
      </div>
      <aside class="stack overview-side" aria-label="Quick actions">
        <section class="panel">
          <div class="panel__head"><h2 class="panel__title">Quick actions</h2></div>
          <div class="actions-list">
            <button type="button" class="action-row" data-action="add-language">${icon("globe")}<span class="action-row__text"><span class="action-row__title">Add a language</span><span class="action-row__desc">A new column in the editor</span></span>${icon("chevron-right")}</button>
            <a class="action-row" href="#/p/${enc(slug)}/io">${icon("upload")}<span class="action-row__text"><span class="action-row__title">Import strings</span><span class="action-row__desc">JSON, CSV, PO or XLIFF</span></span>${icon("chevron-right")}</a>
            ${targets.length
              ? html`<button type="button" class="action-row" data-action="mt">${icon("languages")}<span class="action-row__text"><span class="action-row__title">Machine translate missing</span><span class="action-row__desc">${missing > 0 ? `${plural(missing, "string")} missing` : "Nothing missing right now"}</span></span>${icon("chevron-right")}</button>`
              : ""}
            <a class="action-row" href="#/p/${enc(slug)}/settings">${icon("key")}<span class="action-row__text"><span class="action-row__title">Create an API key</span><span class="action-row__desc">For CI, the CLI and the SDK</span></span>${icon("chevron-right")}</a>
          </div>
        </section>
        <section class="panel state-key" aria-labelledby="states-title">
          <div class="panel__head"><h2 class="panel__title" id="states-title">Translation states</h2></div>
          <ul class="state-list">
            <li>${stateGlyph("missing", { labelled: false })}<span><span class="state-list__name">Missing</span> No text yet</span></li>
            <li>${stateGlyph("machine", { labelled: false })}<span><span class="state-list__name">Machine</span> Filled by machine translation</span></li>
            <li>${stateGlyph("translated", { labelled: false })}<span><span class="state-list__name">Translated</span> Written or edited by a person</span></li>
            <li>${stateGlyph("reviewed", { labelled: false })}<span><span class="state-list__name">Reviewed</span> Approved and signed off</span></li>
          </ul>
        </section>
      </aside>
    </div>
    <div data-connect></div>
  </div>`);

  ctx.root.addEventListener(
    "click",
    async (e) => {
      const t = e.target.closest("[data-action]");
      if (!t) return;
      if (t.dataset.action === "add-language") {
        const res = await addLanguageDialog(slug);
        if (res && !ctx.signal.aborted) ctx.rerender();
      } else if (t.dataset.action === "mt") {
        const res = await machineTranslateDialog(slug, { preselect: t.dataset.lang ? [t.dataset.lang] : [] });
        if (res && !ctx.signal.aborted) ctx.rerender();
      }
    },
    { signal: ctx.signal },
  );

  const agentSetup = ctx.root.querySelector("[data-agent-setup]");
  if (agentSetup) {
    mountAgentSetup(agentSetup, {
      slug,
      signal: ctx.signal,
      onOpenEditor: () => navigate(`#/p/${enc(slug)}/translations`),
    });
  }

  // a real key from the project makes the SDK snippet copy-ready
  let sample = { lang: sampleLang, key: "home.title", text: "Welcome", namespace: "default" };
  try {
    const m = await api(projectPath(slug, `/translations/matrix?languages=${enc(base.tag)}&limit=1`), { signal: ctx.signal });
    const row = m.data[0];
    if (row) sample = { lang: sampleLang, key: row.key, text: row.base_text || row.key, namespace: row.namespace };
  } catch (e) {
    if (e?.name === "AbortError") return;
  }
  if (ctx.signal.aborted) return;
  const slot = ctx.root.querySelector("[data-connect]");
  slot.outerHTML = String(connectPanel(slug, sample));
  wireTabs(ctx.root.querySelector(".connect"), { signal: ctx.signal });
}
