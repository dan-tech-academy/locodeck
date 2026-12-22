// The project's page. Every language is a tube of water that rises as its strings are translated:
// filling, reviewing, naming, adding and removing languages all happen here. A project without
// strings asks for the first ones instead: from a file, from an agent, or typed.
import { api, projectPath, enc } from "../api.js";
import { navigate } from "../router.js";
import { baseLanguage, getAuthConfig, getBilling, invalidateProject, listProjects } from "../session.js";
import { el, fmtNumber, html, nextId, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, wave } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { openDialog } from "../ui/dialog.js";
import { toast, toastError } from "../ui/toast.js";
import { chip, codeBlock, coverageParts, errorBox, pageBar, setBusy, showErrorBox } from "../ui/widgets.js";
import { BILLING_HREF, creditsLeft } from "../plans.js";
import { isMemberProject, roleLabel } from "../team.js";
import { fillLanguage, langName, languageName, languageOffers, mtErrorMessage, openProject, ownLanguages, sameAsTag, slipText, slipsOf, stringsHref, withHoles } from "./shared.js";
import { agentSetupDialog } from "./agent-setup.js";
import { handOver } from "./io.js";

const OFFERS = 4;

const spinner = html`<span class="spinner" aria-hidden="true"></span>`;

// ---------- the title ----------

function title(project) {
  return html`<button type="button" class="bar__switch" data-action="projects" aria-haspopup="menu" aria-expanded="false"><span>${project.name}</span>${icon("chevron-down")}</button>`;
}

async function projectsMenu(btn, slug) {
  const projects = await listProjects();
  openMenu(btn, {
    label: "Projects",
    search: projects.length > 7,
    items: [
      ...projects.map((p) => ({
        label: p.name,
        description: isMemberProject(p) ? roleLabel(p) : "",
        icon: "deck",
        href: `#/p/${enc(p.slug)}`,
        current: p.slug === slug,
      })),
      { type: "separator" },
      { label: "New project", icon: "plus", href: "#/projects/new" },
    ],
  });
}

// ---------- tubes ----------

// What is next for a language: fill it, write what cannot be filled, look over what a machine or a
// person wrote, or nothing. `run` is "on" while it is being filled and "next" while it waits.
function nextOf(l, run) {
  const c = coverageParts(l);
  if (run) return { mode: run, text: run === "on" ? `${fmtNumber(c.missing)} left` : "Next" };
  if (c.missing) return l.stuck ? { mode: "write", text: `Write ${fmtNumber(c.missing)}` } : { mode: "fill", text: `Fill ${fmtNumber(c.missing)}` };
  const review = c.translated - c.reviewed;
  return review ? { mode: "review", text: `Review ${fmtNumber(review)}` } : { mode: "done", text: "Done" };
}

function nextMarkup(slug, l, next) {
  const name = langName(l);
  const text = html`<span data-text>${next.text}</span>`;
  const look = "btn btn--veil btn--lg btn--wide";
  switch (next.mode) {
    case "fill":
      return html`<button type="button" class="${look}" data-action="fill" aria-label="${next.text} in ${name}">${icon("sparkle")}${text}</button>`;
    case "on":
    case "next":
      return html`<button type="button" class="${look}" aria-disabled="true" aria-busy="true">${spinner}${text}</button>`;
    case "write":
      return html`<a class="${look}" href="${stringsHref(slug, { langs: l.tag, missing: true })}">${icon("pencil")}${text}</a>`;
    case "review":
      return html`<a class="${look}" href="${stringsHref(slug, { langs: l.tag, state: "translated" })}">${text}</a>`;
    default:
      return html`<p class="tube__done">${icon("check-double")}${text}</p>`;
  }
}

function tube(slug, l, i) {
  const c = coverageParts(l);
  const name = langName(l);
  const next = nextOf(l, "");
  return html`<article class="tube in ${langClass(l.tag)}" style="--n: ${i}" data-tag="${l.tag}">
    ${wave(c.level)}
    <div class="tube__top">${langShape(l.tag, { own: false })}<button type="button" class="btn btn--text btn--icon" data-action="lang" data-tag="${l.tag}" aria-haspopup="menu" aria-expanded="false" aria-label="More for ${name}">${icon("more-horizontal")}</button></div>
    <p class="tube__pct num"><span data-pct>${c.level}</span><small>%</small></p>
    <h2 class="t-title" data-name><a href="${stringsHref(slug, { langs: l.tag })}">${name}</a></h2>
    <div data-next="${next.mode}">${nextMarkup(slug, l, next)}</div>
  </article>`;
}

const addTile = () =>
  html`<button type="button" class="tube tube--add" data-action="add"><span class="shape s-cookie12" aria-hidden="true">${icon("plus")}</span><b class="t-title">Add language</b></button>`;

function pickTile(closable) {
  return html`<section class="tube tube--pick in" aria-label="Add a language">
    <div class="tube__top"><b class="t-title">Add</b>${closable ? html`<button type="button" class="btn btn--text btn--icon" data-action="add-close" aria-label="Close">${icon("x")}</button>` : ""}</div>
    <label class="search">${icon("search")}<input type="search" placeholder="Search" aria-label="Search languages" autocomplete="off" spellcheck="false" data-pick-search /></label>
    <div class="tube__offers" data-offers></div>
    ${errorBox({ box: true })}
  </section>`;
}

const offerMarkup = (o) =>
  html`<button type="button" class="pick ${langClass(o.tag)}" data-action="pick" data-tag="${o.tag}">${langShape(o.tag, { own: false })}<span class="truncate">${o.name}</span></button>`;

// ---------- the tiles below ----------

// The first slip the checks found, drawn the way it is, or that there is none.
function slipTile(slug, base, found) {
  if (!found.length) {
    return html`<section class="tile tile--good slip in"><h2 class="t-head">No slips.</h2><span class="shape s-cookie9" aria-hidden="true">${icon("check-double")}</span></section>`;
  }
  const { lang, row, item } = found[0];
  const tags = new Set(found.map((f) => f.lang.tag));
  const where = tags.size === 1 ? langName(lang) : `${tags.size} languages`;
  return html`<a class="tile tile--warn slip in" href="${stringsHref(slug, { langs: lang.tag, q: item.key })}">
    <h2 class="t-head">${found.length === 1 ? "1 slip" : `${fmtNumber(found.length)} slips`} in ${where}</h2>
    <div class="slip__demo"><p lang="${base.tag}"><span>${withHoles(row?.base_text ?? item.key)}</span></p><p lang="${lang.tag}"><span>${withHoles(row?.translations?.[lang.tag]?.text ?? "")}</span>${chip(slipText(item.issues[0]), "warn", { icon: "alert-triangle" })}</p></div>
  </a>`;
}

function shipTile(slug) {
  return html`<section class="tile tile--ink ship"><h2 class="t-head">Ship it.</h2>${codeBlock("locodeck pull", { label: "Copy the command" })}
    <div class="row row--tight"><a class="btn btn--ink btn--lg" href="#/p/${enc(slug)}/io">${icon("download")}<span>Files</span></a><a class="btn btn--text btn--lg" href="#/developers">${icon("plug")}<span>Connect</span></a></div>
  </section>`;
}

// ---------- a project without strings ----------

function bring(slug) {
  return html`<section class="bring" aria-label="Bring your words">
    <a class="tile tile--lang l-peri in" style="--n: 0" href="#/p/${enc(slug)}/io" data-drop><span class="shape shape--strong s-arch" aria-hidden="true">${icon("upload")}</span><h2 class="t-head">Drop a file</h2><p class="chips">${["JSON", "CSV", "PO", "XLIFF"].map((f) => chip(f))}</p></a>
    <button type="button" class="tile tile--lang l-violet in" style="--n: 1" data-action="agent"><span class="shape shape--strong s-cookie12" aria-hidden="true">${icon("bot")}</span><h2 class="t-head">Ask your agent</h2><p class="bubble bubble--me">Put my app in locodeck.</p></button>
    <a class="tile tile--lang l-lime in" style="--n: 2" href="${stringsHref(slug, { new: true })}"><span class="shape shape--strong s-clover" aria-hidden="true">${icon("pencil")}</span><h2 class="t-head">Type one</h2><p class="bring__type">Good morning<i></i></p></a>
  </section>`;
}

export async function render(ctx) {
  const { slug } = ctx.params;
  ctx.setTitle("Project");
  setHtml(ctx.root, html`<header class="bar" aria-busy="true"><span class="bone bone--title"></span></header><section class="tubes">${[0, 1, 2, 3, 4].map(() => html`<div class="tube bone"></div>`)}</section>`);

  const loaded = await openProject(ctx, "/stats");
  if (!loaded) return;
  let [project, stats] = loaded;
  let base = baseLanguage(project);
  const targets = () => stats.languages.filter((l) => !l.is_base);
  const find = (tag) => stats.languages.find((l) => l.tag === tag);
  ctx.setTitle(project.name);

  // ---------- filling ----------

  // languages waiting to be filled, the first of them on it now
  const queue = [];
  let stopped = false;
  let credits = null;
  const $ = (sel) => ctx.root.querySelector(sel);
  const toFill = () => targets().filter((l) => !l.stuck && coverageParts(l).missing);

  // Brings the figures of what is on the page up to date in place, so the water moves and the
  // keyboard stays where it is.
  const sync = () => {
    for (const l of targets()) {
      const box = $(`.tube[data-tag="${CSS.escape(l.tag)}"]`);
      if (!box) continue;
      const { level } = coverageParts(l);
      box.querySelector(".wave").style.setProperty("--level", level);
      box.querySelector("[data-pct]").textContent = level;
      swap(box.querySelector("[data-next]"), nextOf(l, queue[0] === l.tag ? "on" : queue.includes(l.tag) ? "next" : ""), (next) => nextMarkup(slug, l, next));
    }
    const slot = $("[data-all]");
    if (slot) swap(slot, allNext(), allMarkup);
    const left = $("[data-credits]");
    if (left && credits !== null) left.textContent = fmtNumber(credits);
  };
  // A step that only counts down changes its text; another step replaces the control, and takes the
  // focus along when the old one had it.
  const swap = (slot, next, markup) => {
    if (slot.dataset.next === next.mode) {
      const text = slot.querySelector("[data-text]");
      if (text.textContent !== next.text) text.textContent = next.text;
      return;
    }
    const focused = slot.contains(document.activeElement);
    slot.dataset.next = next.mode;
    setHtml(slot, markup(next));
    if (focused) slot.querySelector("a, button")?.focus({ preventScroll: true });
  };
  const allNext = () => {
    if (queue.length) return { mode: "run", text: "Stop" };
    const missing = toFill().reduce((n, l) => n + coverageParts(l).missing, 0);
    if (missing) return { mode: "fill", text: `Fill ${fmtNumber(missing)} missing` };
    return targets().some((l) => coverageParts(l).missing) ? { mode: "none", text: "" } : { mode: "done", text: "Nothing missing" };
  };
  const allMarkup = (next) => {
    const text = html`<span data-text>${next.text}</span>`;
    if (next.mode === "fill") return html`<button type="button" class="btn btn--primary btn--lg" data-action="fill-all">${icon("sparkle")}${text}</button>`;
    if (next.mode === "run") return html`<button type="button" class="btn btn--lg" data-action="stop">${spinner}${text}</button>`;
    return next.mode === "done" ? html`<p class="chip chip--big chip--good">${icon("check")}${text}</p>` : text;
  };

  const fill = async (tags) => {
    const running = queue.length > 0;
    queue.push(...tags.filter((t) => !queue.includes(t)));
    sync();
    if (running) return;
    stopped = false;
    let failed = 0;
    while (queue.length && !stopped && !ctx.signal.aborted) {
      const l = find(queue[0]);
      try {
        const done = await fillLanguage(slug, l.tag, {
          missing: coverageParts(l).missing,
          signal: ctx.signal,
          keepGoing: () => !stopped,
          onStep: (res) => {
            l.translated = (l.translated || 0) + res.translated;
            l.machine = (l.machine || 0) + res.translated;
            if (res.credits) credits = creditsLeft(res.credits);
            sync();
          },
        });
        failed += done.failed;
        // what still misses has no text in the base language, or none the model can do
        if (!stopped && coverageParts(l).missing) l.stuck = true;
      } catch (err) {
        if (ctx.signal.aborted || err?.name === "AbortError") return;
        const m = mtErrorMessage(err);
        toast(m.title, { type: "error", detail: m.detail, error: err });
        stopped = true;
      }
      queue.shift();
    }
    queue.length = 0;
    if (ctx.signal.aborted) return;
    if (failed) toast(`${fmtNumber(failed)} ${failed === 1 ? "string stays" : "strings stay"} missing`, { type: "info", detail: "The AI had no answer for them." });
    invalidateProject(slug);
    await refresh();
  };

  // The figures as the server has them now; what is on the page only moves to them.
  const refresh = async () => {
    const stuck = new Set(targets().filter((l) => l.stuck).map((l) => l.tag));
    try {
      const now = await api(projectPath(slug, "/stats"), { signal: ctx.signal });
      if (ctx.signal.aborted) return;
      stats = now;
      for (const l of targets()) l.stuck = stuck.has(l.tag) && coverageParts(l).missing > 0;
    } catch (err) {
      if (err?.name === "AbortError") return;
    }
    sync();
    paintSlips();
  };

  // ---------- languages ----------

  const baseMenu = (btn) =>
    openMenu(btn, {
      label: langName(base),
      items: [
        { type: "header", label: langName(base), description: "Everything is translated from it" },
        { label: "Open", icon: "strings", href: stringsHref(slug, { langs: base.tag }) },
        { label: "Rename", icon: "pencil", onSelect: () => renameBase() },
      ],
    });
  const langMenu = (btn, l) =>
    openMenu(btn, {
      align: "end",
      label: `More for ${langName(l)}`,
      items: [
        { label: "Open", icon: "strings", href: stringsHref(slug, { langs: l.tag }) },
        { label: "Rename", icon: "pencil", onSelect: () => rename(l) },
        { label: "Make base", icon: "globe", ask: `Translate from ${langName(l)}?`, onSelect: () => change(l, { method: "PATCH", body: { is_base: true } }) },
        { label: "Remove", icon: "trash", danger: true, ask: l.translated ? `Lose ${fmtNumber(l.translated)} ${l.translated === 1 ? "string" : "strings"}?` : "Sure?", onSelect: () => change(l, { method: "DELETE" }) },
      ],
    });
  // A change to a language, and the page as it is after it.
  const change = async (l, request) => {
    try {
      await api(projectPath(slug, `/languages/${enc(l.tag)}`), request);
      await reload();
    } catch (err) {
      if (!ctx.signal.aborted) toastError(err, "Didn’t change");
    }
  };
  const reload = async () => {
    invalidateProject(slug);
    const now = await openProject(ctx, "/stats");
    if (!now) return;
    [project, stats] = now;
    base = baseLanguage(project);
    paint();
  };

  // The name turns into a field where it stands: Enter or leaving it saves, Escape does not.
  const rename = (l) => {
    const slot = $(`.tube[data-tag="${CSS.escape(l.tag)}"] [data-name]`);
    if (!slot) return renameBase(l);
    const before = slot.innerHTML;
    setHtml(slot, html`<form><input class="tube__name" name="name" value="${langName(l)}" maxlength="100" aria-label="Name of ${languageName(l.tag)}" autocomplete="off" /></form>`);
    const input = slot.querySelector("input");
    input.select();
    let over = false;
    const end = async (save) => {
      if (over) return;
      over = true;
      const name = input.value.trim();
      if (save && name && name !== langName(l)) {
        try {
          await api(projectPath(slug, `/languages/${enc(l.tag)}`), { method: "PATCH", body: { name } });
          l.name = name;
          invalidateProject(slug);
        } catch (err) {
          if (!ctx.signal.aborted) toastError(err, "Didn’t rename");
        }
      }
      if (ctx.signal.aborted) return;
      setHtml(slot, before);
      slot.querySelector("a").textContent = langName(l);
    };
    slot.querySelector("form").addEventListener("submit", (e) => {
      e.preventDefault();
      end(true);
    });
    input.addEventListener("blur", () => end(true));
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      end(false);
    });
  };
  const renameBase = (l = base) => {
    const id = nextId("name");
    openDialog({
      title: "Rename",
      size: "sm",
      submitLabel: "Save",
      body: html`<div class="field"><label for="${id}">Name of ${languageName(l.tag)}</label><input id="${id}" name="name" value="${langName(l)}" maxlength="100" autocomplete="off" /></div>`,
      onSubmit: async (fd) => {
        const name = String(fd.get("name") || "").trim();
        if (!name) throw Object.assign(new Error("Enter a name."), { details: { field: "name" } });
        await api(projectPath(slug, `/languages/${enc(l.tag)}`), { method: "PATCH", body: { name } });
        await reload();
      },
    });
  };

  // ---------- adding a language ----------

  const offers = (q) => languageOffers(q, { exclude: stats.languages.map((l) => l.tag), first: ownLanguages(), limit: OFFERS });
  const paintOffers = (q = "") => {
    const list = offers(q);
    setHtml($("[data-offers]"), list.length ? html`${list.map(offerMarkup)}` : html`<p class="t-sub">No match</p>`);
  };
  const openPick = (focus = true) => {
    const tile = el(pickTile(targets().length > 0 || !stats.total_keys));
    ($(".tube--add") || $(".tube--pick") || $("[data-add]")).replaceWith(tile);
    const search = tile.querySelector("[data-pick-search]");
    paintOffers();
    search.addEventListener("input", () => paintOffers(search.value));
    search.addEventListener("keydown", (e) => {
      if (e.key === "Enter") tile.querySelector(".pick")?.click();
      if (e.key === "Escape" && !search.value) closePick();
    });
    if (focus) search.focus();
  };
  const closePick = () => {
    const pick = $(".tube--pick");
    if (!pick || !pick.querySelector('[data-action="add-close"]')) return;
    if (stats.total_keys) {
      pick.replaceWith(el(addTile()));
      $(".tube--add").focus();
    } else paint();
  };
  const add = async (btn) => {
    const { tag } = btn.dataset;
    const { name } = languageOffers(tag, { first: [tag] }).find((o) => o.tag === tag);
    const oops = $(".tube--pick .oops");
    showErrorBox(oops, null);
    setBusy(btn, true, name);
    try {
      await api(projectPath(slug, "/languages"), { method: "POST", body: { tag, name } });
      await reload();
      $(`.tube[data-tag="${CSS.escape(tag)}"] a`)?.focus({ preventScroll: true });
    } catch (err) {
      if (ctx.signal.aborted) return;
      setBusy(btn, false);
      showErrorBox(oops, err);
    }
  };

  // ---------- the page ----------

  const paintSlips = async () => {
    const slot = $("[data-slips]");
    if (!slot) return;
    const langs = targets().filter((l) => l.translated);
    slot.hidden = !langs.length;
    if (!langs.length) return;
    try {
      const reports = await Promise.all(langs.slice(0, 12).map((l) => api(projectPath(slug, `/qa?language=${enc(l.tag)}&limit=200`), { signal: ctx.signal }).then((r) => r.data.map((item) => ({ lang: l, item: { ...item, issues: slipsOf(item.issues) } })))));
      const found = reports.flat().filter((f) => f.item.issues.length);
      if (found.length) {
        const { lang, item } = found[0];
        const page = await api(projectPath(slug, `/translations/matrix?languages=${enc(lang.tag)}&namespace=${enc(item.namespace)}&q=${enc(item.key)}&limit=200`), { signal: ctx.signal });
        found[0].row = page.data.find((r) => r.key === item.key);
      }
      if (slot.isConnected) setHtml(slot, slipTile(slug, base, found));
    } catch (err) {
      if (err?.name !== "AbortError") slot.hidden = true;
    }
  };
  const paintCredits = async () => {
    // what the AI costs comes off the owner's credits, so only the owner sees them here
    if (isMemberProject(project) || !(await getAuthConfig()).billing) return;
    try {
      const billing = await getBilling({ force: true });
      credits = creditsLeft(billing.credits);
    } catch {
      return;
    }
    const slot = $("[data-credits-slot]");
    if (slot && credits !== null) {
      slot.outerHTML = String(html`<a class="chip chip--big" href="${BILLING_HREF}"><span class="shape s-cookie12 l-amber" aria-hidden="true">${icon("sparkle")}</span><span><b class="num" data-credits>${fmtNumber(credits)}</b> credits</span></a>`);
    }
  };

  const paint = () => {
    const langs = targets();
    const written = html`<button type="button" class="pip" data-action="base" aria-haspopup="menu" aria-expanded="false" aria-label="Written in ${langName(base)}" data-tip="Written in ${langName(base)}">${langShape(base.tag, { size: 56 })}</button>`;
    if (!stats.total_keys) {
      setHtml(
        ctx.root,
        html`${pageBar({
          title: title(project),
          before: html`${written}${langs.map((l) => html`<button type="button" class="pip in" data-action="lang" data-tag="${l.tag}" aria-haspopup="menu" aria-expanded="false" aria-label="${langName(l)}" data-tip="${langName(l)}">${langShape(l.tag, { size: 56 })}</button>`)}<button type="button" class="pip" data-action="add" data-tip="Add language" aria-label="Add language"><span class="shape s-cookie12 pip__add" style="--size: 56px" aria-hidden="true">${icon("plus")}</span></button>`,
        })}<div data-add hidden></div>${bring(slug)}`,
      );
      wireDrop();
      return;
    }
    const next = allNext();
    setHtml(
      ctx.root,
      html`${pageBar({
        title: title(project),
        before: written,
        actions: html`<span data-credits-slot hidden></span>${langs.length ? html`<span data-all data-next="${next.mode}">${allMarkup(next)}</span>` : ""}`,
      })}
      <section class="tubes${langs.length > 6 ? " tubes--many" : ""}" aria-label="Languages">${langs.map((l, i) => tube(slug, l, i))}${addTile()}</section>
      <section class="two">${langs.length ? html`<div data-slips><div class="tile bone slip"></div></div>` : ""}${shipTile(slug)}</section>`,
    );
    if (!langs.length || ctx.query.get("add")) openPick(Boolean(ctx.query.get("add")));
    paintSlips();
    paintCredits();
  };

  // A file dropped on the tile goes straight to the files page.
  const wireDrop = () => {
    const tile = $("[data-drop]");
    const over = (on) => (e) => {
      e.preventDefault();
      tile.classList.toggle("is-over", on);
    };
    tile.addEventListener("dragenter", over(true));
    tile.addEventListener("dragover", over(true));
    tile.addEventListener("dragleave", over(false));
    tile.addEventListener("drop", (e) => {
      over(false)(e);
      const [file] = e.dataTransfer?.files || [];
      if (!file) return;
      handOver(file);
      navigate(tile.getAttribute("href"));
    });
  };

  ctx.root.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest?.("[data-action]");
      if (!btn || btn.getAttribute("aria-disabled") === "true") return;
      const l = find(btn.dataset.tag || btn.closest(".tube")?.dataset.tag);
      switch (btn.dataset.action) {
        case "projects":
          projectsMenu(btn, slug);
          break;
        case "base":
          baseMenu(btn);
          break;
        case "lang":
          langMenu(btn, l);
          break;
        case "fill":
          fill([l.tag]);
          break;
        case "fill-all":
          fill(toFill().map((x) => x.tag));
          break;
        case "stop":
          stopped = true;
          setBusy(btn, true, "Stopping");
          break;
        case "add":
          openPick();
          break;
        case "add-close":
          closePick();
          break;
        case "pick":
          add(btn);
          break;
        case "agent":
          agentSetupDialog(slug, { onKeys: () => ctx.rerender() });
          break;
        default:
      }
    },
    { signal: ctx.signal },
  );

  paint();
}
