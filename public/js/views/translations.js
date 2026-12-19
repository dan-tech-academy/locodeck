// Translation editor: a keyboard-first grid with a sticky header (per-language coverage)
// and a sticky key column. Cells edit inline; the server validates ICU syntax and the
// error shows inside the cell. Review, history, QA markers and per-key actions (edit,
// screenshots, delete) live in the grid. Filters and shown languages sync to the URL.
import { api, apiUpload, apiBlobUrl, projectPath, enc } from "../api.js";
import { getProject, invalidateProject } from "../session.js";
import { setQuery } from "../router.js";
import { html, raw, esc, nextId, debounce, fmtNumber, fmtPercent, fmtBytes, fmtRelative, timeAgo, plural, modKey } from "../ui/dom.js";
import { icon, stateGlyph, STATE_LABEL } from "../ui/icons.js";
import { setBusy, emptyState, coverageBar, coverageParts, copyText, announce, inlineCopy, skeletonLines, errorDetail } from "../ui/widgets.js";
import { openDialog, confirmDialog } from "../ui/dialog.js";
import { openMenu, selectMarkup, mountSelect } from "../ui/menu.js";
import { toast, toastError } from "../ui/toast.js";
import { crumbsFor, notFoundProject, machineTranslateDialog, addLanguageDialog, langName, sameAsTag } from "./shared.js";
import { agentSetupDialog } from "./agent-setup.js";

const PAGE_SIZE = 100;
const MAX_COLS = 10;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_SHOT_BYTES = 5 * 1024 * 1024;

const STATE_FILTERS = [
  { value: "", label: "Any state", selectedLabel: "Any" },
  { value: "untranslated", label: "Untranslated", description: "Empty in a shown target language" },
  { value: "translated", label: "Needs review", description: "Translated or machine translated, not reviewed" },
  { value: "reviewed", label: "Reviewed", description: "Approved by a reviewer" },
];

// Projects have one owner, so a person's edit (dashboard, CLI login or personal token) is yours.
const ACTOR = { user: "You", api_key: "Project API key", machine: "Machine translation", oauth_app: "Connected app" };

// ---------- pure helpers ----------

function cellState(tr) {
  if (!tr || !tr.text) return "missing";
  if (tr.state === "reviewed") return "reviewed";
  if (tr.mt) return "machine";
  return "translated";
}

// Simple ICU placeholders ({name}) and the heads of plural/select arguments.
const PH_RE = /\{\s*[\w.]+\s*\}|\{\s*[\w.]+\s*,\s*(?:plural|selectordinal|select|number|date|time)\b\s*,?/g;

function richText(text) {
  let out = "";
  let last = 0;
  for (const m of text.matchAll(PH_RE)) {
    out += esc(text.slice(last, m.index));
    out += `<span class="ph">${esc(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return raw(out + esc(text.slice(last)));
}

function placeholdersOf(text) {
  const found = new Set();
  for (const m of String(text || "").matchAll(/\{\s*([\w.]+)\s*\}/g)) found.add(`{${m[1]}}`);
  return [...found];
}

function markMatch(text, q) {
  if (!q) return esc(text);
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  let out = "";
  let i = 0;
  for (;;) {
    const j = lower.indexOf(needle, i);
    if (j < 0) break;
    out += esc(text.slice(i, j)) + `<mark>${esc(text.slice(j, j + needle.length))}</mark>`;
    i = j + needle.length;
  }
  return out + esc(text.slice(i));
}

function qaText(issue) {
  const d = String(issue.detail || "");
  switch (issue.code) {
    case "missing_placeholder":
      return `Missing placeholder ${d}`;
    case "extra_placeholder":
      return `Placeholder ${d} is not in the base text`;
    case "brace_mismatch":
      return "Braces differ from the base text";
    case "trailing_space_mismatch":
      return /missing/i.test(d) ? "Missing the trailing space of the base text" : "Ends with a space the base text does not have";
    case "length_outlier": {
      const m = d.match(/(\d+) chars vs source (\d+)/);
      return m ? `Unusual length: ${m[1]} characters, base text has ${m[2]}` : "Length differs a lot from the base text";
    }
    default:
      return d || issue.code;
  }
}

// Who made a change. An app names itself when it registers, so its name is unverified and is
// never shown on its own: it always carries the connected-app marker.
function actorLabel(h) {
  if (h.actor_type === "oauth_app") {
    const name = String(h.actor_name ?? "").trim();
    return name ? `${name} (connected app)` : ACTOR.oauth_app;
  }
  return ACTOR[h.actor_type] || h.actor_type || "Unknown";
}

function historyItem(h) {
  const kind =
    h.old_text === null || h.old_text === undefined
      ? "Created"
      : h.old_text === h.new_text
        ? "Review status changed"
        : h.new_text === ""
          ? "Cleared"
          : "Edited";
  return html`<li class="hist__item">
    <div class="hist__head"><span class="hist__kind">${kind}</span><span class="muted hist__who">${actorLabel(h)}</span><span class="hist__when">${timeAgo(h.created_at)}</span></div>
    ${kind === "Edited" || kind === "Cleared"
      ? html`<div class="hist__diff"><del dir="auto">${h.old_text}</del>${kind === "Edited" ? html`<ins dir="auto">${h.new_text}</ins>` : ""}</div>`
      : kind === "Created"
        ? html`<div class="hist__diff"><ins dir="auto">${h.new_text}</ins></div>`
        : ""}
  </li>`;
}

// ---------- view ----------

export async function render(ctx) {
  const { slug } = ctx.params;
  ctx.setTitle("Translations");
  ctx.root.classList.add("view--editor");
  ctx.root.innerHTML = String(html`<div class="editor" aria-busy="true">
    <div class="editor__head"><span class="skel skel--title" style="width: 24%"></span></div>
    <div class="editor__loading">${skeletonLines(8)}</div>
  </div>`);

  let project;
  try {
    project = await getProject(slug, { force: true });
  } catch (e) {
    if (e?.status === 404) {
      ctx.root.classList.remove("view--editor");
      ctx.setCrumbs(crumbsFor(null, "Not found"));
      ctx.root.innerHTML = String(notFoundProject(slug));
      return;
    }
    throw e;
  }
  if (ctx.signal.aborted) return;
  ctx.setTitle("Translations", project.name);
  ctx.setCrumbs(crumbsFor(project, "Translations"));

  // ----- languages and state -----
  let langs = [];
  let base = "";
  let byTag = new Map();
  const setLanguages = (list) => {
    const b = list.find((l) => l.is_base) || list[0];
    base = b?.tag || "";
    langs = b ? [b, ...list.filter((l) => l !== b)] : [];
    byTag = new Map(langs.map((l) => [l.tag, { ...l, name: langName(l) }]));
  };
  setLanguages(project.languages || []);
  const nameOf = (tag) => byTag.get(tag)?.name || tag;
  // the name and the tag, or the tag alone when the name would only repeat it
  const tagged = (tag) => (sameAsTag(nameOf(tag), tag) ? html`<span class="mono">${tag}</span>` : html`${nameOf(tag)} <span class="mono">${tag}</span>`);
  const nameAndTag = (tag) => (sameAsTag(nameOf(tag), tag) ? tag : `${nameOf(tag)} (${tag})`);

  const parseCols = (param) => {
    const wanted = new Set(param ? param.split(",").map((s) => s.trim()) : langs.map((l) => l.tag));
    wanted.add(base);
    return langs
      .map((l) => l.tag)
      .filter((t) => wanted.has(t))
      .slice(0, MAX_COLS);
  };

  const S = {
    q: ctx.query.get("q") || "",
    state: STATE_FILTERS.some((s) => s.value === ctx.query.get("state")) ? ctx.query.get("state") : "",
    missing: ctx.query.get("missing") === "1",
    cols: parseCols(ctx.query.get("langs")),
    rows: [],
    byId: new Map(),
    cursor: null,
    loaded: false,
    stats: new Map(),
    totalKeys: Number(project.key_count) || 0,
    qa: new Map(),
    active: { r: 0, c: 0 },
    edit: null,
  };
  const targets = () => S.cols.filter((t) => t !== base);
  const filtersOn = () => Boolean(S.state || S.missing);
  const anyFilter = () => Boolean(S.q || S.state || S.missing);
  // State and missing filters apply to the shown target languages; the base column then
  // comes from base_text, so its review state is unknown until it is edited.
  const reqLangs = () => (filtersOn() && targets().length ? targets() : S.cols);
  const qaKey = (tag, ns, key) => `${tag}\u0000${ns}\u0000${key}`;

  const cellData = (row, tag) => {
    const tr = row.translations?.[tag];
    if (tr !== undefined) return tr;
    if (tag === base) return row.base_text ? { text: row.base_text, state: "translated", mt: 0, unknown: true } : null;
    return null;
  };

  // ----- page skeleton -----
  const ids = { search: nextId("q"), state: nextId("state"), status: nextId("status") };
  ctx.root.innerHTML = String(html`<div class="editor">
    <header class="editor__head">
      <div class="editor__title">
        <h1 class="page-title">Translations</h1>
        <p class="editor__sub" data-sub></p>
      </div>
      <div class="page-actions">
        <button type="button" class="btn" data-action="mt">${icon("languages")}<span>Machine translate</span></button>
        <button type="button" class="btn btn--primary" data-action="add-key">${icon("plus")}<span>Add key</span></button>
      </div>
    </header>
    <div class="editor__bar">
      <div class="input-group input-group--trail editor__search" role="search">
        ${icon("search")}
        <input class="input" type="search" id="${ids.search}" value="${S.q}" placeholder="Search keys" aria-label="Search keys" autocomplete="off" spellcheck="false" autocapitalize="off" />
        <span class="input-group__trail"><span class="spinner spinner--sm" data-spin hidden aria-hidden="true"></span><kbd class="editor__slash" aria-hidden="true">/</kbd></span>
      </div>
      ${selectMarkup({ id: ids.state, label: "Filter by state", prefix: "State" })}
      <button type="button" class="btn toggle" data-action="missing" aria-pressed="${S.missing ? "true" : "false"}">${icon("filter")}<span>Missing only</span></button>
      <button type="button" class="link-button editor__clear" data-action="clear" hidden>Clear filters</button>
      <span class="spacer"></span>
      <button type="button" class="btn" data-action="columns" aria-haspopup="menu" aria-expanded="false">${icon("columns")}<span>Languages</span><span class="badge" data-col-count></span></button>
    </div>
    <div class="callout callout--accent editor__callout" data-only-base hidden>
      ${icon("languages")}
      <div class="callout__body"><span class="callout__title">Add a target language to start translating</span><span>The grid shows the base language only. Add a language, then translate here or fill it with machine translation.</span></div>
      <button type="button" class="btn btn--sm" data-action="add-language">${icon("plus")}<span>Add language</span></button>
    </div>
    <div class="editor__scroll" data-scroll>
      <table class="grid" role="grid" aria-label="Translations of ${project.name}" aria-describedby="${ids.status}">
        <colgroup data-colgroup></colgroup>
        <thead><tr data-head></tr></thead>
        <tbody data-body></tbody>
      </table>
      <div class="editor__empty" data-empty hidden></div>
      <div class="editor__sentinel" data-sentinel aria-hidden="true"></div>
    </div>
    <footer class="editor__foot">
      <div class="editor__status">
        <span id="${ids.status}" role="status" data-status></span>
        <button type="button" class="btn btn--sm" data-action="more" hidden>Load more</button>
      </div>
      <div class="legend" aria-label="Translation states">
        ${["translated", "machine", "reviewed", "missing"].map((s) => html`<span class="legend__item">${stateGlyph(s, { labelled: false })}${STATE_LABEL[s]}</span>`)}
        <span class="legend__item">${icon("alert-triangle", { size: 12, cls: "qa-icon" })}Quality warning</span>
      </div>
      <p class="editor__keys" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> move <kbd>Enter</kbd> edit <kbd>${modKey}</kbd><kbd>Enter</kbd> save <kbd>Esc</kbd> cancel</p>
    </footer>
  </div>`);

  const $ = (sel) => ctx.root.querySelector(sel);
  const scroller = $("[data-scroll]");
  const table = $(".grid");
  const colgroup = $("[data-colgroup]");
  const headRow = $("[data-head]");
  const tbody = $("[data-body]");
  const emptyBox = $("[data-empty]");
  const statusEl = $("[data-status]");
  const moreBtn = $('[data-action="more"]');
  const searchInput = $(`#${ids.search}`);
  const spin = $("[data-spin]");
  const missingBtn = $('[data-action="missing"]');
  const clearBtn = $('[data-action="clear"]');
  const subEl = $("[data-sub]");
  const colCount = $("[data-col-count]");
  const onlyBase = $("[data-only-base]");
  const wide = window.matchMedia("(min-width: 721px)");

  const stateSelect = mountSelect($(`#${ids.state}`), {
    options: STATE_FILTERS,
    value: S.state,
    label: "Filter by state",
    onChange: (v) => {
      S.state = v;
      filtersChanged();
    },
  });

  // ----- markup -----
  function headMarkup() {
    const keyHead = html`<th scope="col" class="gh gh--key"><span class="gh__name">Key</span></th>`;
    return html`${keyHead}${S.cols.map((tag) => {
      const stat = S.stats.get(tag);
      const c = stat ? coverageParts(stat) : null;
      return html`<th scope="col" class="gh" data-tag="${tag}">
        <span class="gh__top">
          ${sameAsTag(nameOf(tag), tag) ? "" : html`<span class="gh__name truncate">${nameOf(tag)}</span>`}
          <span class="gh__tag mono">${tag}</span>
          ${tag === base ? html`<span class="badge badge--accent">Base</span>` : ""}
          <span class="gh__pct num">${c ? fmtPercent(c.pctTranslated) : ""}</span>
        </span>
        ${stat ? coverageBar(stat, { size: "sm" }) : html`<span class="cov cov--sm" aria-hidden="true"></span>`}
      </th>`;
    })}`;
  }

  function toolButton(action, ic, label, tip) {
    return html`<button type="button" class="btn btn--ghost btn--icon btn--xs" data-action="${action}" tabindex="-1" aria-label="${label}" data-tip="${tip}">${icon(ic, { size: 14 })}</button>`;
  }

  function cellInner(row, tag) {
    const tr = cellData(row, tag);
    const text = tr?.text ?? "";
    const st = cellState(tr);
    const isBase = tag === base;
    const issues = isBase ? [] : (S.qa.get(qaKey(tag, row.namespace, row.key)) || []).filter((i) => i.code !== "empty_target");
    const tools = [];
    if (text && !tr?.unknown) {
      tools.push(
        st === "reviewed"
          ? toolButton("unreview", "undo", `Mark ${nameOf(tag)} as not reviewed`, "Unreview")
          : toolButton("approve", "check", `Approve ${nameOf(tag)}`, "Approve"),
      );
    }
    tools.push(toolButton("history", "history", `History of ${nameOf(tag)}`, "History"));
    const when = tr?.updated_at ? `, updated ${fmtRelative(tr.updated_at)}` : "";
    const stateTip = tr?.unknown ? "Base text" : `${STATE_LABEL[st]}${tr?.mt && st === "reviewed" ? ", machine translated" : ""}${when}`;
    const qaLines = issues.map(qaText);
    return html`<div class="gc__body">
      <span class="gc__lang" aria-hidden="true">${tagged(tag)}</span>
      <span class="gc__state" data-tip="${stateTip}">${stateGlyph(st)}</span>
      ${text
        ? html`<div class="gc__text" lang="${tag}" dir="auto">${richText(text)}</div>`
        : html`<div class="gc__text gc__text--empty">${isBase ? "No base text" : "Not translated"}</div>`}
      <span class="gc__side">
        ${qaLines.length ? html`<span class="gc__qa" data-tip="${qaLines.join(". ")}">${icon("alert-triangle", { size: 14 })}<span class="sr-only">Quality warning: ${qaLines.join(". ")}</span></span>` : ""}
        <span class="gc__tools">${tools}</span>
      </span>
    </div>`;
  }

  function cellClass(row, tag) {
    const st = cellState(cellData(row, tag));
    const issues = tag === base ? 0 : (S.qa.get(qaKey(tag, row.namespace, row.key)) || []).filter((i) => i.code !== "empty_target").length;
    return `gc gc--${st}${tag === base ? " gc--base" : ""}${issues ? " gc--qa" : ""}`;
  }

  function keyInner(row) {
    return html`<div class="gk__body">
      <span class="gk__key mono">${raw(markMatch(row.key, S.q))}</span>
      ${row.namespace && row.namespace !== "default" ? html`<span class="badge badge--mono gk__ns" data-tip="Namespace">${row.namespace}</span>` : ""}
      ${row.description ? html`<span class="gk__desc">${row.description}</span>` : ""}
    </div>
    <button type="button" class="btn btn--ghost btn--icon btn--xs gk__menu" data-action="key-menu" tabindex="-1" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for ${row.key}" data-tip="Key actions">${icon("more-horizontal", { size: 14 })}</button>`;
  }

  function rowMarkup(row) {
    return html`<tr data-id="${row.key_id}">
      <th scope="row" class="gk" tabindex="-1">${keyInner(row)}</th>
      ${S.cols.map((tag) => html`<td class="${cellClass(row, tag)}" role="gridcell" tabindex="-1" data-tag="${tag}">${cellInner(row, tag)}</td>`)}
    </tr>`;
  }

  // ----- painting -----
  function paintHead() {
    colgroup.innerHTML = `<col class="grid__keycol" />${S.cols.map(() => "<col />").join("")}`;
    table.style.setProperty("--cols", String(S.cols.length));
    headRow.innerHTML = String(headMarkup());
    colCount.textContent = `${S.cols.length}/${langs.length}`;
    onlyBase.hidden = langs.length > 1;
    measure();
  }

  function measure() {
    const head = table.tHead;
    scroller.style.scrollPaddingTop = `${head ? head.offsetHeight : 0}px`;
    const keyTh = headRow.firstElementChild;
    scroller.style.scrollPaddingLeft = wide.matches && keyTh ? `${keyTh.offsetWidth}px` : "0px";
  }

  function paintSub() {
    const stats = langs
      .filter((l) => l.tag !== base)
      .map((l) => S.stats.get(l.tag))
      .filter(Boolean);
    const total = S.totalKeys;
    let overall = "";
    if (stats.length && total) {
      const done = stats.reduce((a, s) => a + coverageParts(s).translated, 0);
      overall = ` · ${fmtPercent((done / (total * stats.length)) * 100)} translated`;
    }
    subEl.textContent = `${plural(total, "key")} · ${plural(langs.length, "language")}${overall}`;
  }

  function paintStatus() {
    const n = S.rows.length;
    let text;
    if (!S.loaded) text = "Loading keys";
    else if (!anyFilter()) text = n ? `Showing ${fmtNumber(n)} of ${plural(S.totalKeys, "key")}` : "";
    else text = n ? `${plural(n, "matching key")}${S.cursor ? ", more available" : ""}` : "No matching keys";
    statusEl.textContent = text;
    moreBtn.hidden = !S.cursor;
    clearBtn.hidden = !anyFilter();
    missingBtn.setAttribute("aria-pressed", S.missing ? "true" : "false");
  }

  function paintEmpty() {
    const none = S.loaded && S.rows.length === 0;
    table.hidden = none;
    emptyBox.hidden = !none;
    if (!none) {
      emptyBox.innerHTML = "";
      return;
    }
    if (anyFilter()) {
      emptyBox.innerHTML = String(
        emptyState({
          icon: "search",
          title: "No keys match",
          text: S.q ? `Nothing matches "${S.q}" with these filters. Search looks at key names.` : "No key matches these filters in the shown languages.",
          actions: html`<button type="button" class="btn" data-action="clear">Clear filters</button>`,
        }),
      );
    } else {
      emptyBox.innerHTML = String(
        emptyState({
          icon: "file-text",
          title: "No keys yet",
          text: "Add keys one by one, import a file, push from the CLI, or let your AI agent set it all up.",
          actions: html`<button type="button" class="btn btn--primary" data-action="add-key">${icon("plus")}<span>Add key</span></button><a class="btn" href="#/p/${enc(slug)}/io">${icon("upload")}<span>Import a file</span></a><button type="button" class="btn" data-action="agent-setup">${icon("bot")}<span>Set up with an AI agent</span></button>`,
        }),
      );
      emptyBox.insertAdjacentHTML("beforeend", String(html`<div class="editor__cli">${inlineCopy(`locodeck push --project ${slug} --lang ${base}`, { label: "Copy CLI command" })}</div>`));
    }
  }

  function paintBody() {
    tbody.innerHTML = String(html`${S.rows.map(rowMarkup)}`);
    paintEmpty();
    paintStatus();
    syncActive();
  }

  function paintCell(td, row, tag) {
    td.className = cellClass(row, tag);
    td.innerHTML = String(cellInner(row, tag));
    if (td === activeCell()) {
      td.classList.add("is-active");
      toolsTab(td, 0);
    }
  }

  function repaintColumn(tag) {
    const ci = S.cols.indexOf(tag);
    if (ci < 0) return;
    for (const tr of tbody.rows) {
      const td = tr.cells[ci + 1];
      if (!td || td === S.edit?.td) continue;
      const row = S.byId.get(tr.dataset.id);
      if (row) paintCell(td, row, tag);
    }
  }

  function repaintRow(row) {
    const tr = tbody.querySelector(`tr[data-id="${CSS.escape(row.key_id)}"]`);
    if (!tr) return;
    const th = tr.cells[0];
    th.innerHTML = String(keyInner(row));
    if (th === activeCell()) toolsTab(th, 0);
    S.cols.forEach((tag, i) => {
      const td = tr.cells[i + 1];
      if (td && td !== S.edit?.td) paintCell(td, row, tag);
    });
  }

  // ----- active cell and keyboard -----
  function cellAt(r, c) {
    return tbody.rows[r]?.cells[c] || null;
  }

  function activeCell() {
    return cellAt(S.active.r, S.active.c);
  }

  function posOf(cell) {
    return { r: cell.parentElement.sectionRowIndex, c: cell.cellIndex };
  }

  function toolsTab(cell, value) {
    for (const b of cell.querySelectorAll(".gc__tools button, .gk__menu")) b.tabIndex = value;
  }

  function syncActive() {
    for (const c of tbody.querySelectorAll(".is-active")) {
      c.classList.remove("is-active");
      c.tabIndex = -1;
      toolsTab(c, -1);
    }
    if (!tbody.rows.length) return;
    S.active.r = Math.min(Math.max(S.active.r, 0), tbody.rows.length - 1);
    S.active.c = Math.min(Math.max(S.active.c, 0), S.cols.length);
    const cell = activeCell();
    if (!cell) return;
    cell.tabIndex = 0;
    cell.classList.add("is-active");
    toolsTab(cell, 0);
  }

  function setActive(r, c, { focus = true } = {}) {
    if (!tbody.rows.length) return;
    S.active = { r, c };
    syncActive();
    const cell = activeCell();
    if (focus && cell) {
      cell.focus({ preventScroll: true });
      cell.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  const defaultCol = () => (S.cols.length > 1 ? 2 : 1);

  tbody.addEventListener(
    "keydown",
    async (e) => {
      if (S.edit && S.edit.td.contains(e.target)) return;
      const cell = e.target.closest("td, th");
      if (!cell) return;
      if (e.target !== cell) {
        if (e.key === "Escape") cell.focus();
        return;
      }
      const { r, c } = posOf(cell);
      const last = tbody.rows.length - 1;
      let nr = r;
      let nc = c;
      const mod = e.ctrlKey || e.metaKey;
      switch (e.key) {
        case "ArrowDown":
          nr = r + 1;
          break;
        case "ArrowUp":
          nr = r - 1;
          break;
        case "ArrowRight":
          nc = c + 1;
          break;
        case "ArrowLeft":
          nc = c - 1;
          break;
        case "Home":
          nc = 0;
          if (mod) nr = 0;
          break;
        case "End":
          nc = S.cols.length;
          if (mod) nr = last;
          break;
        case "PageDown":
          nr = r + 10;
          break;
        case "PageUp":
          nr = r - 10;
          break;
        case "Enter":
        case "F2":
          e.preventDefault();
          if (c === 0) {
            const btn = cell.querySelector(".gk__menu");
            if (btn) openKeyMenu(btn, S.byId.get(cell.parentElement.dataset.id));
          } else startEdit(cell);
          return;
        default:
          return;
      }
      e.preventDefault();
      if (nr > last && S.cursor && e.key === "ArrowDown") {
        await loadMore();
      }
      setActive(Math.min(Math.max(nr, 0), tbody.rows.length - 1), Math.min(Math.max(nc, 0), S.cols.length));
    },
    { signal: ctx.signal },
  );

  tbody.addEventListener(
    "click",
    (e) => {
      const cell = e.target.closest("td, th");
      if (!cell || !tbody.contains(cell)) return;
      const row = S.byId.get(cell.parentElement.dataset.id);
      if (!row) return;
      if (S.edit && S.edit.td === cell) return;
      const btn = e.target.closest("button");
      if (btn && cell.contains(btn)) {
        const { r, c } = posOf(cell);
        S.active = { r, c };
        syncActive();
        const a = btn.dataset.action;
        if (a === "key-menu") openKeyMenu(btn, row);
        else if (a === "approve" || a === "unreview") review(cell, row, a === "approve" ? "approve" : "reject");
        else if (a === "history") showHistory(row, cell.dataset.tag);
        return;
      }
      const { r, c } = posOf(cell);
      if (c === 0) {
        setActive(r, c);
        return;
      }
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && cell.contains(sel.anchorNode)) return;
      setActive(r, c, { focus: false });
      startEdit(cell);
    },
    { signal: ctx.signal },
  );

  // ----- inline editing -----
  async function startEdit(td) {
    if (S.edit?.td === td) {
      S.edit.input.focus();
      return;
    }
    if (S.edit) {
      const ok = await commitEdit(S.edit, { reason: "switch" });
      if (!ok || !td.isConnected) return;
    }
    const row = S.byId.get(td.parentElement.dataset.id);
    const tag = td.dataset.tag;
    if (!row || !tag) return;
    const tr = cellData(row, tag);
    const original = tr?.text ?? "";
    const errId = nextId("err");
    const hintId = nextId("hint");
    const phs = tag === base ? [] : placeholdersOf(row.base_text || "");
    td.classList.add("is-editing");
    td.innerHTML = String(html`<div class="gc__editor">
      <span class="gc__lang" aria-hidden="true">${tagged(tag)}</span>
      <textarea class="gc__input" rows="1" lang="${tag}" dir="auto" spellcheck="true" aria-label="${nameOf(tag)} text for ${row.key}" aria-describedby="${errId} ${hintId}"></textarea>
      <p class="gc__error" id="${errId}" role="alert" hidden></p>
      <div class="gc__bar">
        ${phs.length ? html`<span class="gc__phs">${phs.map((p) => html`<button type="button" class="ph-chip mono" data-ed="ph" data-ph="${p}" data-tip="Insert ${p}">${p}</button>`)}</span>` : ""}
        <span class="gc__hint" id="${hintId}"><kbd>${modKey}</kbd><kbd>Enter</kbd> save, <kbd>Esc</kbd> cancel</span>
        <span class="spacer"></span>
        <button type="button" class="btn btn--ghost btn--xs" data-ed="cancel">Cancel</button>
        <button type="button" class="btn btn--primary btn--xs" data-ed="save">Save</button>
      </div>
    </div>`);
    const root = td.querySelector(".gc__editor");
    const input = root.querySelector("textarea");
    // assigned as a property: markup would drop a leading newline
    input.value = original;
    const ac = new AbortController();
    const ed = { td, row, tag, original, input, root, ac, saveBtn: root.querySelector('[data-ed="save"]'), errEl: root.querySelector(".gc__error"), pending: null, closed: false };
    S.edit = ed;

    const autosize = () => {
      input.style.height = "auto";
      input.style.height = `${input.scrollHeight + 2}px`;
    };
    autosize();
    input.addEventListener(
      "input",
      () => {
        autosize();
        if (!ed.errEl.hidden) {
          ed.errEl.hidden = true;
          input.removeAttribute("aria-invalid");
        }
      },
      { signal: ac.signal },
    );
    root.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeEditor(ed, { focusCell: true });
          announce("Edit cancelled");
        } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          commitEdit(ed, { reason: "save" });
        }
      },
      { signal: ac.signal },
    );
    // keep focus in the textarea when the bar is used with a pointer
    root.querySelector(".gc__bar").addEventListener(
      "pointerdown",
      (e) => {
        if (e.target.closest("button")) e.preventDefault();
      },
      { signal: ac.signal },
    );
    root.addEventListener(
      "click",
      (e) => {
        const b = e.target.closest("[data-ed]");
        if (!b) return;
        if (b.dataset.ed === "save") commitEdit(ed, { reason: "save" });
        else if (b.dataset.ed === "cancel") closeEditor(ed, { focusCell: true });
        else if (b.dataset.ed === "ph") {
          input.focus();
          input.setRangeText(b.dataset.ph, input.selectionStart, input.selectionEnd, "end");
          input.dispatchEvent(new Event("input"));
        }
      },
      { signal: ac.signal },
    );
    root.addEventListener(
      "focusout",
      (e) => {
        if (ed.closed || ed.pending) return;
        if (e.relatedTarget && root.contains(e.relatedTarget)) return;
        if (!document.hasFocus()) return;
        commitEdit(ed, { reason: "blur" });
      },
      { signal: ac.signal },
    );
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    td.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function closeEditor(ed, { focusCell = false } = {}) {
    if (ed.closed) return;
    ed.closed = true;
    ed.ac.abort();
    if (S.edit === ed) S.edit = null;
    if (!ed.td.isConnected) return;
    paintCell(ed.td, ed.row, ed.tag);
    if (focusCell) ed.td.focus({ preventScroll: true });
  }

  function showEditorError(ed, err) {
    ed.errEl.innerHTML = String(errorDetail(err, { inline: true, fallback: "Could not save" }));
    ed.errEl.hidden = false;
    ed.input.setAttribute("aria-invalid", "true");
  }

  function commitEdit(ed, { reason }) {
    if (ed.closed) return Promise.resolve(true);
    if (ed.pending) return ed.pending;
    const text = ed.input.value;
    if (text === ed.original) {
      closeEditor(ed, { focusCell: reason === "save" });
      return Promise.resolve(true);
    }
    ed.pending = (async () => {
      ed.td.classList.add("is-saving");
      ed.input.readOnly = true;
      setBusy(ed.saveBtn, true);
      try {
        await api(projectPath(slug, "/translations"), {
          method: "PUT",
          body: { namespace: ed.row.namespace, key: ed.row.key, language: ed.tag, text },
        });
        applySaved(ed.row, ed.tag, text);
        ed.td.classList.remove("is-saving");
        closeEditor(ed, { focusCell: reason !== "blur" });
        flash(ed.td);
        announce(`Saved ${nameOf(ed.tag)} for ${ed.row.key}`);
        afterChange(ed.tag, ed.row);
        return true;
      } catch (err) {
        if (!ed.td.isConnected || ed.closed) {
          toastError(err, `Could not save ${ed.row.key}`);
          return false;
        }
        ed.td.classList.remove("is-saving");
        ed.input.readOnly = false;
        setBusy(ed.saveBtn, false);
        showEditorError(ed, err);
        if (reason !== "blur") ed.input.focus();
        return false;
      } finally {
        ed.pending = null;
      }
    })();
    return ed.pending;
  }

  function applySaved(row, tag, text) {
    const prev = cellData(row, tag);
    const now = new Date().toISOString();
    row.translations = row.translations || {};
    row.translations[tag] =
      text === ""
        ? { text: "", state: "untranslated", mt: 0, updated_at: now }
        : { text, state: prev && !prev.unknown && prev.text === text ? prev.state : "translated", mt: 0, updated_at: now };
    if (tag === base) row.base_text = text;
  }

  function flash(el) {
    el.classList.remove("is-saved");
    void el.offsetWidth;
    el.classList.add("is-saved");
    setTimeout(() => el.classList.remove("is-saved"), 1400);
  }

  window.addEventListener(
    "beforeunload",
    (e) => {
      if (S.edit && S.edit.input.value !== S.edit.original) e.preventDefault();
    },
    { signal: ctx.signal },
  );

  // ----- review and history -----
  async function review(td, row, action) {
    const tag = td.dataset.tag;
    const btn = td.querySelector(`[data-action="${action === "approve" ? "approve" : "unreview"}"]`);
    setBusy(btn, true);
    try {
      const res = await api(projectPath(slug, "/translations/review"), {
        method: "POST",
        body: { key: row.key, namespace: row.namespace, language: tag, action },
      });
      const prev = cellData(row, tag) || {};
      row.translations = row.translations || {};
      row.translations[tag] = { ...prev, unknown: false, state: res.state, updated_at: new Date().toISOString() };
      if (!td.isConnected) return;
      paintCell(td, row, tag);
      td.focus({ preventScroll: true });
      announce(action === "approve" ? `Approved ${nameOf(tag)}` : `${nameOf(tag)} is no longer reviewed`);
      afterChange(tag, row, { qa: false });
    } catch (err) {
      setBusy(btn, false);
      toastError(err, action === "approve" ? "Could not approve" : "Could not unreview");
    }
  }

  async function showHistory(row, tag) {
    const d = openDialog({
      title: "History",
      description: html`<span class="mono">${row.key}</span> in ${nameAndTag(tag)}. The 50 most recent changes.`,
      hideCancel: true,
      submitLabel: "Close",
      body: skeletonLines(3),
    });
    try {
      const qs = new URLSearchParams({ language: tag, key: row.key, namespace: row.namespace });
      const res = await api(projectPath(slug, `/translations/history?${qs}`), { signal: d.signal });
      if (d.signal.aborted || !res) return;
      d.body.innerHTML = res.data.length
        ? String(html`<ol class="hist">${res.data.map(historyItem)}</ol>`)
        : String(emptyState({ icon: "history", title: "No changes yet", text: "Edits, imports, machine translation and reviews show up here.", compact: true }));
    } catch (err) {
      if (err?.name !== "AbortError") d.setError(err.message);
    }
  }

  // ----- key actions -----
  function openKeyMenu(btn, row) {
    if (!row) return;
    openMenu(btn, {
      label: `Actions for ${row.key}`,
      focusOnClose: btn.closest("th"),
      items: [
        { type: "header", label: row.key, description: row.namespace === "default" ? "" : `Namespace ${row.namespace}` },
        {
          label: "Copy key",
          icon: "copy",
          onSelect: async () => {
            const ok = await copyText(row.key);
            if (ok) toast("Key copied", { type: "info", detail: row.key });
            else toast("Could not copy", { type: "error", detail: "Select the key and copy it manually." });
          },
        },
        { label: "Edit key", description: "Rename, move or describe", icon: "pencil", onSelect: () => editKey(row) },
        { label: "Screenshots", description: "Context for translators", icon: "image", onSelect: () => screenshots(row) },
        { type: "separator" },
        { label: "Delete key", icon: "trash", danger: true, onSelect: () => deleteKey(row) },
      ],
    });
  }

  function editKey(row) {
    const k = nextId("key");
    const n = nextId("ns");
    const dsc = nextId("desc");
    openDialog({
      title: "Edit key",
      description: "Renaming keeps every translation, screenshot and its history.",
      submitLabel: "Save key",
      submitBusyLabel: "Saving",
      body: html`<div class="field">
          <label class="field__label" for="${k}">Key</label>
          <input class="input input--mono" id="${k}" name="key" value="${row.key}" maxlength="500" autocomplete="off" spellcheck="false" autocapitalize="off" />
        </div>
        <div class="field">
          <label class="field__label" for="${n}">Namespace</label>
          <input class="input input--mono" id="${n}" name="namespace" value="${row.namespace}" maxlength="200" autocomplete="off" spellcheck="false" autocapitalize="off" />
        </div>
        <div class="field">
          <label class="field__label" for="${dsc}">Description <span class="field__optional">Optional</span></label>
          <textarea class="textarea" id="${dsc}" name="description" rows="2" maxlength="1000" placeholder="Where it appears, tone, length limits"></textarea>
        </div>`,
      onOpen: (d) => {
        d.el.querySelector(`#${dsc}`).value = row.description || "";
      },
      onSubmit: async (fd) => {
        const key = String(fd.get("key") || "").trim();
        const namespace = String(fd.get("namespace") || "").trim() || "default";
        const description = String(fd.get("description") || "").trim();
        if (!key) {
          const e = new Error("The key cannot be empty.");
          e.details = { field: "key" };
          throw e;
        }
        const body = {};
        if (key !== row.key) body.key = key;
        if (namespace !== row.namespace) body.namespace = namespace;
        if (description !== (row.description || "")) body.description = description;
        if (!Object.keys(body).length) return true;
        await api(projectPath(slug, `/keys/${enc(row.key)}?namespace=${enc(row.namespace)}`), { method: "PATCH", body });
        const moved = body.key || body.namespace;
        Object.assign(row, { key, namespace, description: description || null });
        repaintRow(row);
        toast(moved ? "Key renamed" : "Key updated", { detail: namespace === "default" ? key : `${namespace} / ${key}` });
        return true;
      },
    });
  }

  async function deleteKey(row) {
    const ok = await confirmDialog({
      title: `Delete ${row.key}?`,
      message: "Its translations in every language, their history and its screenshots are removed. This cannot be undone.",
      confirmLabel: "Delete key",
      busyLabel: "Deleting",
      danger: true,
      onConfirm: () => api(projectPath(slug, `/keys/${enc(row.key)}?namespace=${enc(row.namespace)}`), { method: "DELETE" }),
    });
    if (!ok) return;
    const tr = tbody.querySelector(`tr[data-id="${CSS.escape(row.key_id)}"]`);
    const idx = S.rows.indexOf(row);
    if (idx >= 0) S.rows.splice(idx, 1);
    S.byId.delete(row.key_id);
    tr?.remove();
    S.totalKeys = Math.max(0, S.totalKeys - 1);
    paintEmpty();
    paintStatus();
    paintSub();
    if (tbody.rows.length) setActive(Math.min(S.active.r, tbody.rows.length - 1), S.active.c);
    toast("Key deleted", { detail: row.key });
    refreshStatsSoon();
  }

  function screenshots(row) {
    const fileId = nextId("shot");
    const urls = [];
    const d = openDialog({
      title: "Screenshots",
      description: html`Context images for <span class="mono">${row.key}</span>. They help translators see where a string appears.`,
      size: "lg",
      hideCancel: true,
      submitLabel: "Done",
      body: html`<div class="shots-wrap" data-shots>${skeletonLines(2)}</div>
        <label class="dropzone dropzone--compact" data-shot-drop>
          <input type="file" id="${fileId}" accept="${IMAGE_TYPES.join(",")}" aria-describedby="${fileId}-hint" />
          ${icon("upload")}
          <span class="dropzone__title" data-shot-title>Add a screenshot</span>
          <span class="dropzone__hint" id="${fileId}-hint">PNG, JPEG, WebP or GIF, up to 5 MB. Drop a file or browse.</span>
        </label>`,
    });
    d.signal.addEventListener("abort", () => urls.forEach((u) => URL.revokeObjectURL(u)));
    const list = d.body.querySelector("[data-shots]");
    const drop = d.body.querySelector("[data-shot-drop]");
    const input = d.body.querySelector(`#${fileId}`);
    const title = d.body.querySelector("[data-shot-title]");
    const shotPath = (rest = "") => projectPath(slug, `/keys/${enc(row.key)}/screenshots?namespace=${enc(row.namespace)}${rest}`);

    async function load() {
      try {
        const res = await api(shotPath(), { signal: d.signal });
        if (d.signal.aborted || !res) return;
        if (!res.data.length) {
          list.innerHTML = String(emptyState({ icon: "image", title: "No screenshots yet", text: "Upload one below.", compact: true }));
          return;
        }
        list.innerHTML = String(html`<ul class="shots">${res.data.map(
          (s) => html`<li class="shot" data-id="${s.id}">
            <button type="button" class="shot__thumb" data-view="${s.id}" aria-label="View ${s.filename} full size"><span class="skel"></span></button>
            <span class="shot__meta"><span class="truncate" title="${s.filename}">${s.filename}</span><span class="cell-stack__sub">${fmtBytes(s.size)} · ${timeAgo(s.created_at)}</span></span>
            <button type="button" class="btn btn--ghost btn--icon btn--sm" data-del="${s.id}" aria-label="Delete ${s.filename}" data-tip="Delete">${icon("trash")}</button>
          </li>`,
        )}</ul>`);
        await Promise.all(
          res.data.map(async (s) => {
            const slot = () => list.querySelector(`[data-view="${CSS.escape(s.id)}"]`);
            try {
              const url = await apiBlobUrl(projectPath(slug, `/screenshots/${enc(s.id)}`), { signal: d.signal });
              urls.push(url);
              const el = slot();
              if (el) el.innerHTML = String(html`<img src="${url}" alt="" decoding="async" />`);
            } catch {
              const el = slot();
              if (el) el.innerHTML = String(icon("image"));
            }
          }),
        );
      } catch (err) {
        if (err?.name !== "AbortError") d.setError(err.message);
      }
    }

    list.addEventListener(
      "click",
      async (e) => {
        const view = e.target.closest("[data-view]");
        const del = e.target.closest("[data-del]");
        if (view) {
          const img = view.querySelector("img");
          if (!img) return;
          const name = view.closest(".shot").querySelector(".truncate").textContent;
          openDialog({
            title: name,
            size: "lg",
            hideCancel: true,
            submitLabel: "Close",
            body: html`<img class="shot-full" src="${img.src}" alt="Screenshot ${name} for ${row.key}" />`,
          });
        } else if (del) {
          const name = del.closest(".shot").querySelector(".truncate").textContent;
          const ok = await confirmDialog({
            title: "Delete this screenshot?",
            message: `${name} is removed from ${row.key}.`,
            confirmLabel: "Delete screenshot",
            busyLabel: "Deleting",
            danger: true,
            onConfirm: () => api(projectPath(slug, `/screenshots/${enc(del.dataset.del)}`), { method: "DELETE" }),
          });
          if (ok) {
            toast("Screenshot deleted");
            load();
          }
        }
      },
      { signal: d.signal },
    );

    for (const type of ["dragenter", "dragover"]) drop.addEventListener(type, () => drop.classList.add("is-over"), { signal: d.signal });
    for (const type of ["dragleave", "drop"]) drop.addEventListener(type, () => drop.classList.remove("is-over"), { signal: d.signal });
    input.addEventListener(
      "change",
      async () => {
        const file = input.files?.[0];
        if (!file) return;
        d.setError("");
        if (!IMAGE_TYPES.includes(file.type)) {
          input.value = "";
          d.setError(`${file.name} is not a PNG, JPEG, WebP or GIF image.`);
          return;
        }
        if (file.size > MAX_SHOT_BYTES) {
          input.value = "";
          d.setError(`${file.name} is ${fmtBytes(file.size)}. The limit is 5 MB.`);
          return;
        }
        drop.classList.add("is-busy");
        input.disabled = true;
        title.textContent = `Uploading ${file.name}`;
        try {
          await apiUpload(shotPath(`&filename=${enc(file.name)}`), await file.arrayBuffer(), file.type, { signal: d.signal });
          toast("Screenshot added", { detail: `${file.name} on ${row.key}` });
          await load();
        } catch (err) {
          if (err?.name !== "AbortError") d.setError(err.message);
        } finally {
          input.value = "";
          if (drop.isConnected) {
            drop.classList.remove("is-busy");
            input.disabled = false;
            title.textContent = "Add a screenshot";
          }
        }
      },
      { signal: d.signal },
    );
    load();
  }

  function addKey() {
    const k = nextId("key");
    const n = nextId("ns");
    const t = nextId("text");
    const dsc = nextId("desc");
    let created = null;
    const d = openDialog({
      title: "Add key",
      description: "A new string to translate. Dots group related keys, like checkout.pay.",
      submitLabel: "Add key",
      submitBusyLabel: "Adding",
      body: html`<div class="field">
          <label class="field__label" for="${k}">Key</label>
          <input class="input input--mono" id="${k}" name="key" placeholder="home.title" maxlength="500" autocomplete="off" spellcheck="false" autocapitalize="off" />
        </div>
        <div class="field">
          <label class="field__label" for="${t}">Base text <span class="field__optional">${nameAndTag(base)}</span></label>
          <textarea class="textarea" id="${t}" name="text" rows="3" lang="${base}" dir="auto" placeholder="Welcome back"></textarea>
        </div>
        <div class="field-row">
          <div class="field">
            <label class="field__label" for="${n}">Namespace</label>
            <input class="input input--mono" id="${n}" name="namespace" value="default" maxlength="200" autocomplete="off" spellcheck="false" autocapitalize="off" />
          </div>
          <div class="field">
            <label class="field__label" for="${dsc}">Description <span class="field__optional">Optional</span></label>
            <input class="input" id="${dsc}" name="description" maxlength="1000" placeholder="Where it appears" autocomplete="off" />
          </div>
        </div>`,
      onSubmit: async (fd) => {
        const key = String(fd.get("key") || "").trim();
        const namespace = String(fd.get("namespace") || "").trim() || "default";
        const description = String(fd.get("description") || "").trim();
        const text = String(fd.get("text") || "");
        if (!key) {
          const e = new Error("Enter a key, such as home.title.");
          e.details = { field: "key" };
          throw e;
        }
        if (!created || created.key !== key || created.namespace !== namespace) {
          created = await api(projectPath(slug, "/keys"), { method: "POST", body: { key, namespace, ...(description ? { description } : {}) } });
          created.text = "";
        }
        if (text) {
          try {
            await api(projectPath(slug, "/translations"), { method: "PUT", body: { key, namespace, language: base, text } });
            created.text = text;
          } catch (err) {
            const e = new Error(`The key was added, but the base text was not saved. ${err.message}`);
            // keeps the API's code, so a plan_limit refusal still shows its Upgrade action
            e.code = err?.code;
            e.details = { ...err?.details, field: "text" };
            throw e;
          }
        }
        return created;
      },
    });
    d.result.then((res) => {
      const made = res && res !== true ? res : created;
      if (!made || ctx.signal.aborted) return;
      insertRow(made);
      if (!res) toast("Key added without base text", { type: "info", detail: made.key });
      else toast("Key added", { detail: made.key });
    });
  }

  function insertRow(made) {
    if (S.byId.has(made.id)) return;
    const now = new Date().toISOString();
    const row = {
      key_id: made.id,
      namespace: made.namespace || "default",
      key: made.key,
      description: made.description || null,
      base_text: made.text || null,
      translations: Object.fromEntries(reqLangs().map((tag) => [tag, null])),
    };
    if (made.text) row.translations[base] = { text: made.text, state: "translated", mt: 0, updated_at: now };
    S.rows.unshift(row);
    S.byId.set(row.key_id, row);
    S.totalKeys += 1;
    S.loaded = true;
    tbody.insertAdjacentHTML("afterbegin", String(rowMarkup(row)));
    paintEmpty();
    paintStatus();
    paintSub();
    scroller.scrollTop = 0;
    setActive(0, defaultCol());
    flash(tbody.rows[0]);
    refreshStatsSoon();
    if (made.text && project.auto_mt) setTimeout(() => refreshRow(row), 2500);
  }

  async function refreshRow(row) {
    if (ctx.signal.aborted) return;
    try {
      const qs = new URLSearchParams({ languages: reqLangs().join(","), q: row.key, namespace: row.namespace, limit: "200" });
      const res = await api(projectPath(slug, `/translations/matrix?${qs}`), { signal: ctx.signal });
      const fresh = res?.data?.find((r) => r.key_id === row.key_id);
      if (!fresh) return;
      Object.assign(row, fresh);
      repaintRow(row);
    } catch {
      // the next full load picks the change up
    }
  }

  // ----- data loading -----
  let loadCtl = null;
  let loadingMore = null;

  function matrixQuery(cursor = "") {
    const qs = new URLSearchParams({ languages: reqLangs().join(","), limit: String(PAGE_SIZE) });
    if (S.q) qs.set("q", S.q);
    if (S.missing) qs.set("missing", "1");
    if (S.state) qs.set("state", S.state);
    if (cursor) qs.set("cursor", cursor);
    return projectPath(slug, `/translations/matrix?${qs}`);
  }

  async function load() {
    if (S.edit) {
      const ok = await commitEdit(S.edit, { reason: "switch" });
      if (!ok) {
        toast("Save or cancel your edit first", { type: "info", detail: "The open cell has an error." });
        S.edit?.input.focus();
        return;
      }
    }
    loadCtl?.abort();
    const ctl = new AbortController();
    loadCtl = ctl;
    const stop = () => ctl.abort();
    ctx.signal.addEventListener("abort", stop, { once: true });
    spin.hidden = false;
    table.setAttribute("aria-busy", "true");
    try {
      const res = await api(matrixQuery(), { signal: ctl.signal });
      if (ctl.signal.aborted || !res) return;
      S.rows = res.data;
      S.byId = new Map(S.rows.map((r) => [r.key_id, r]));
      S.cursor = res.next_cursor;
      S.loaded = true;
      S.active = { r: 0, c: Math.min(S.active.c, S.cols.length) || defaultCol() };
      paintBody();
      scroller.scrollTop = 0;
      loadQa();
    } catch (err) {
      if (ctl.signal.aborted || err?.name === "AbortError") return;
      S.loaded = true;
      S.rows = [];
      S.byId = new Map();
      S.cursor = null;
      tbody.innerHTML = "";
      table.hidden = true;
      emptyBox.hidden = false;
      emptyBox.innerHTML = String(
        emptyState({
          icon: "alert-triangle",
          title: "Keys could not load",
          text: err?.message || "Unknown error",
          actions: html`<button type="button" class="btn" data-action="reload">${icon("refresh-cw")}<span>Try again</span></button>`,
        }),
      );
      statusEl.textContent = "";
      moreBtn.hidden = true;
    } finally {
      ctx.signal.removeEventListener("abort", stop);
      if (loadCtl === ctl) {
        loadCtl = null;
        spin.hidden = true;
        table.removeAttribute("aria-busy");
      }
    }
  }

  function loadMore() {
    if (!S.cursor || loadCtl) return Promise.resolve();
    if (loadingMore) return loadingMore;
    loadingMore = (async () => {
      const cursor = S.cursor;
      setBusy(moreBtn, true, "Loading");
      try {
        const res = await api(matrixQuery(cursor), { signal: ctx.signal });
        if (ctx.signal.aborted || !res || S.cursor !== cursor) return;
        const fresh = res.data.filter((r) => !S.byId.has(r.key_id));
        for (const r of fresh) S.byId.set(r.key_id, r);
        S.rows.push(...fresh);
        S.cursor = res.next_cursor;
        tbody.insertAdjacentHTML("beforeend", String(html`${fresh.map(rowMarkup)}`));
        const keepFocus = document.activeElement === moreBtn;
        paintStatus();
        syncActive();
        if (keepFocus && !S.cursor && fresh.length) setActive(tbody.rows.length - fresh.length, S.active.c);
        if (fresh.length) loadQa();
      } catch (err) {
        if (err?.name !== "AbortError") toastError(err, "Could not load more keys");
      } finally {
        setBusy(moreBtn, false);
        moreBtn.hidden = !S.cursor;
        loadingMore = null;
      }
    })();
    return loadingMore;
  }

  async function loadStats() {
    try {
      const res = await api(projectPath(slug, "/stats"), { signal: ctx.signal });
      if (ctx.signal.aborted || !res) return;
      S.stats = new Map(res.languages.map((l) => [l.tag, l]));
      S.totalKeys = Number(res.total_keys) || 0;
      paintHead();
      paintSub();
      paintStatus();
    } catch {
      // coverage stays as it was; the grid still works
    }
  }
  const refreshStatsSoon = debounce(loadStats, 800);

  async function loadQa(only = null) {
    const tags = (only || targets()).filter((t) => t !== base && S.cols.includes(t));
    await Promise.all(
      tags.map(async (tag) => {
        try {
          const res = await api(projectPath(slug, `/qa?language=${enc(tag)}&limit=200`), { signal: ctx.signal });
          if (ctx.signal.aborted || !res) return;
          for (const k of [...S.qa.keys()]) if (k.startsWith(`${tag}\u0000`)) S.qa.delete(k);
          for (const item of res.data) S.qa.set(qaKey(tag, item.namespace, item.key), item.issues || []);
          repaintColumn(tag);
        } catch {
          // QA markers are advisory; skip quietly
        }
      }),
    );
  }
  const qaSoon = new Map();
  function afterChange(tag, row, { qa = true } = {}) {
    refreshStatsSoon();
    if (qa) {
      const tags = tag === base ? targets() : [tag];
      for (const t of tags) {
        if (!qaSoon.has(t)) qaSoon.set(t, debounce(() => loadQa([t]), 700));
        qaSoon.get(t)();
      }
    }
    if (tag === base && project.auto_mt && row) setTimeout(() => refreshRow(row), 2500);
  }

  // ----- filters, columns, toolbar -----
  function syncUrl() {
    const defaults = parseCols("");
    const isDefault = defaults.length === S.cols.length && defaults.every((t, i) => S.cols[i] === t);
    setQuery({ q: S.q, state: S.state, missing: S.missing ? "1" : "", langs: isDefault ? "" : S.cols.join(",") });
  }

  function filtersChanged() {
    syncUrl();
    paintStatus();
    load();
  }

  const onSearch = debounce(() => {
    const v = searchInput.value.trim();
    if (v === S.q) return;
    S.q = v;
    filtersChanged();
  }, 200);
  searchInput.addEventListener("input", onSearch, { signal: ctx.signal });
  searchInput.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && searchInput.value) {
        e.preventDefault();
        searchInput.value = "";
        onSearch();
      } else if (e.key === "ArrowDown" && tbody.rows.length) {
        e.preventDefault();
        setActive(S.active.r, S.active.c);
      }
    },
    { signal: ctx.signal },
  );

  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (t instanceof HTMLElement && t.closest("input, textarea, select, [contenteditable], dialog, .menu")) return;
      if (document.querySelector("dialog[open]")) return;
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    },
    { signal: ctx.signal },
  );

  function openColumns(btn) {
    let next = [...S.cols];
    const items = [
      { type: "header", label: "Languages shown", description: `Up to ${MAX_COLS} at a time. The base language is always shown.` },
      ...langs.map((l) => ({
        type: "checkbox",
        label: nameOf(l.tag),
        description: sameAsTag(nameOf(l.tag), l.tag) ? (l.tag === base ? "Base language" : "") : l.tag === base ? `${l.tag}, base language` : l.tag,
        keywords: l.tag,
        checked: next.includes(l.tag),
        disabled: l.tag === base,
        onSelect: (on) => {
          if (l.tag === base) return false;
          if (on && next.length >= MAX_COLS) {
            toast(`Show at most ${MAX_COLS} languages at once`, { type: "info", detail: "Hide one to show another." });
            return false;
          }
          next = on ? langs.map((x) => x.tag).filter((tg) => tg === l.tag || next.includes(tg)) : next.filter((tg) => tg !== l.tag);
          return true;
        },
      })),
      { type: "separator" },
      { label: "Add a language", icon: "plus", onSelect: () => addLanguage() },
    ];
    openMenu(btn, {
      items,
      align: "end",
      label: "Languages shown",
      search: langs.length > 8,
      searchPlaceholder: "Find a language",
      onClose: () => {
        if (ctx.signal.aborted) return;
        if (next.join(",") !== S.cols.join(",")) {
          S.cols = next;
          S.active.c = Math.min(S.active.c, S.cols.length);
          S.qa.clear();
          syncUrl();
          paintHead();
          load();
        }
      },
    });
  }

  async function addLanguage() {
    const res = await addLanguageDialog(slug);
    if (!res || res === true || ctx.signal.aborted) return;
    project = await getProject(slug, { force: true });
    setLanguages(project.languages || []);
    const added = res.tag && byTag.has(res.tag) ? res.tag : "";
    if (added && !S.cols.includes(added) && S.cols.length < MAX_COLS) S.cols = parseCols([...S.cols, added].join(","));
    syncUrl();
    paintHead();
    paintSub();
    await Promise.all([load(), loadStats()]);
  }

  async function machineTranslate() {
    const result = await machineTranslateDialog(slug, { preselect: targets() });
    if (!result || ctx.signal.aborted) return;
    invalidateProject(slug);
    await Promise.all([load(), loadStats()]);
  }

  ctx.root.addEventListener(
    "click",
    (e) => {
      const t = e.target.closest("[data-action]");
      if (!t || tbody.contains(t)) return;
      const a = t.dataset.action;
      if (a === "add-key") addKey();
      else if (a === "mt") machineTranslate();
      else if (a === "missing") {
        S.missing = !S.missing;
        filtersChanged();
      } else if (a === "clear") {
        S.q = "";
        S.state = "";
        S.missing = false;
        searchInput.value = "";
        stateSelect.value = "";
        filtersChanged();
        searchInput.focus();
      } else if (a === "columns") openColumns(t);
      else if (a === "more") loadMore();
      else if (a === "add-language") addLanguage();
      else if (a === "reload") load();
      else if (a === "agent-setup") {
        agentSetupDialog(slug, {
          onKeys: () => {
            if (!ctx.signal.aborted) ctx.rerender();
          },
        });
      }
    },
    { signal: ctx.signal },
  );

  // infinite scroll; the Load more button stays as the explicit, keyboard-friendly path
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((en) => en.isIntersecting) && S.cursor && S.loaded && !loadCtl) loadMore();
      },
      { root: wide.matches ? scroller : null, rootMargin: "400px" },
    );
    io.observe($("[data-sentinel]"));
    ctx.signal.addEventListener("abort", () => io.disconnect());
  }
  window.addEventListener("resize", debounce(measure, 150), { signal: ctx.signal });

  // ----- start -----
  paintHead();
  paintSub();
  paintStatus();
  tbody.innerHTML = String(
    html`${Array.from({ length: 6 }, () => html`<tr class="grid__skel" aria-hidden="true"><th class="gk"><span class="skel"></span></th>${S.cols.map(() => html`<td class="gc"><span class="skel"></span></td>`)}</tr>`)}`,
  );
  await Promise.all([loadStats(), load()]);
}
