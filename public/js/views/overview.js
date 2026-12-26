// The project's page. Every language is a tube of water that rises as its strings are translated:
// filling, reviewing, naming, adding and removing languages all happen here. A project without
// strings has a field for the first line instead, which is translated in place, and takes a file or
// what an agent brings. What somebody may not do here is not on the page: they see how far it is.
import { api, projectPath, enc } from "../api.js";
import { said } from "../errors.js";
import { listOf, rich, t } from "../i18n.js";
import { baseLanguage, getAuthConfig, getBilling, invalidateProject, listProjects, projectNeeds } from "../session.js";
import { read } from "../store.js";
import { el, fmtNumber, html, nextId, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel, wave } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { openDialog } from "../ui/dialog.js";
import { toast, toastError } from "../ui/toast.js";
import { chip, codeBlock, coverageParts, emptyState, errorBox, pageBar, setBusy, showErrorBox } from "../ui/widgets.js";
import { BILLING_HREF, creditsLeft } from "../plans.js";
import { may, mayWrite, writable } from "../rights.js";
import { isMemberProject, roleLabel, twinId } from "../team.js";
import { fillAllMarkup, fillAllState, langName, languageFiller, languageName, languageOffers, openFresh, openProject, ownLanguages, stringsHref, swapControl, withHoles } from "./shared.js";
import { bring, wireBring } from "./bring.js";
import { openFindings, severityIcon } from "./findings.js";
import { firstLine, firstLines, wireFirstLine } from "./first-line.js";

const OFFERS = 4;
// languages that the tile of the checks looks at; the page of the checks looks through all of it
const LOOKED_AT = 8;

const spinner = html`<span class="spinner" aria-hidden="true"></span>`;

// ---------- the title ----------

function title(project) {
  return html`<button type="button" class="bar__switch" data-action="projects" aria-haspopup="menu" aria-expanded="false"><span>${project.name}</span>${icon("chevron-down")}</button>`;
}

async function projectsMenu(btn, slug) {
  const projects = await listProjects();
  openMenu(btn, {
    label: t("word.projects"),
    search: projects.length > 7,
    items: [
      ...projects.map((p) => ({
        label: p.name,
        description: [twinId(p, projects), isMemberProject(p) ? roleLabel(p) : ""].filter(Boolean).join(", "),
        keywords: p.slug,
        icon: "deck",
        href: `#/p/${enc(p.slug)}`,
        current: p.slug === slug,
      })),
      { type: "separator" },
      { label: t("projects.new"), icon: "plus", href: "#/projects/new" },
    ],
  });
}

// ---------- tubes ----------

// What is next for a language: fill it, write what cannot be filled, look over what a machine or a
// person wrote, or nothing. `run` is "on" while it is being filled, "wait" while the server wants a
// pause, and "next" before its turn. For someone who may not do it, it only says what is open.
function nextOf(l, run, access) {
  const c = coverageParts(l);
  if (run === "next") return { mode: "next", text: t("overview.queued") };
  if (run) return { mode: "on", text: run === "wait" ? t("overview.waiting") : t("overview.left", { n: c.missing }) };
  if (c.missing && !mayWrite(access, l)) return { mode: "open", text: t("overview.missing", { n: c.missing }) };
  if (c.missing) return l.stuck ? { mode: "write", text: t("overview.write", { n: c.missing }) } : { mode: "fill", text: t("overview.fill", { n: c.missing }) };
  const review = c.translated - c.reviewed;
  if (!review) return { mode: "done", text: t("word.done") };
  return mayWrite(access, l, "review") ? { mode: "review", text: t("overview.review", { n: review }) } : { mode: "open", text: t("overview.toReview", { n: review }) };
}

function nextMarkup(slug, l, next) {
  const name = langName(l);
  const text = html`<span data-text>${next.text}</span>`;
  const look = "btn btn--veil btn--lg btn--wide";
  switch (next.mode) {
    case "fill":
      return html`<button type="button" class="${look}" data-action="fill" aria-label="${t("overview.fillIn", { n: coverageParts(l).missing, language: name })}">${icon("sparkle")}${text}</button>`;
    case "on":
    case "next":
      return html`<button type="button" class="${look}" aria-disabled="true" aria-busy="true">${spinner}${text}</button>`;
    case "write":
      return html`<a class="${look}" href="${stringsHref(slug, { langs: l.tag, missing: true })}">${icon("pencil")}${text}</a>`;
    case "review":
      return html`<a class="${look}" href="${stringsHref(slug, { langs: l.tag, state: "translated" })}">${text}</a>`;
    case "open":
      return html`<p class="tube__done">${text}</p>`;
    default:
      return html`<p class="tube__done">${icon("check-double")}${text}</p>`;
  }
}

function tube(slug, l, i, run, access) {
  const c = coverageParts(l);
  const name = langName(l);
  const next = nextOf(l, run, access);
  return html`<article class="tube in ${langClass(l.tag)}" style="--n: ${i}" data-tag="${l.tag}">
    ${wave(c.level)}
    <div class="tube__top">${langShape(l.tag, { own: false })}<button type="button" class="btn btn--text btn--icon" data-action="lang" data-tag="${l.tag}" aria-haspopup="menu" aria-expanded="false" aria-label="${t("do.moreFor", { name })}">${icon("more-horizontal")}</button></div>
    <p class="tube__pct num"><span data-pct>${c.level}</span><small>%</small></p>
    <h2 class="t-title" data-name><a href="${stringsHref(slug, { langs: l.tag })}">${name}</a></h2>
    <div data-next="${next.mode}">${nextMarkup(slug, l, next)}</div>
  </article>`;
}

const addTile = () =>
  html`<button type="button" class="tube tube--add" data-action="add"><span class="shape s-cookie12" aria-hidden="true">${icon("plus")}</span><b class="t-title">${t("overview.addLanguage")}</b></button>`;

function pickTile(closable) {
  return html`<section class="tube tube--pick in" aria-label="${t("overview.addOne")}">
    <div class="tube__top"><b class="t-title">${t("do.add")}</b>${closable ? html`<button type="button" class="btn btn--text btn--icon" data-action="add-close" aria-label="${t("do.close")}">${icon("x")}</button>` : ""}</div>
    <label class="search">${icon("search")}<input type="search" placeholder="${t("menu.search")}" aria-label="${t("overview.searchLanguages")}" autocomplete="off" spellcheck="false" data-pick-search /></label>
    <div class="tube__offers" data-offers></div>
    ${errorBox({ box: true })}
  </section>`;
}

const offerMarkup = (o) =>
  html`<button type="button" class="pick ${langClass(o.tag)}" data-action="pick" data-tag="${o.tag}">${langShape(o.tag, { own: false })}<span class="truncate">${o.name}</span></button>`;

// ---------- the tiles below ----------

// What the checks found: how many texts, and the worst of it drawn the way it is. `more` is whether there is
// more to look through than was looked at here.
function checksTile(slug, base, found, more) {
  const href = `#/p/${enc(slug)}/checks`;
  if (!found.length) {
    return html`<a class="tile tile--good slip in" href="${href}"><h2 class="t-head">${t(more ? "overview.checks" : "overview.nothingToFix")}</h2><span class="shape s-cookie9" aria-hidden="true">${icon(more ? "shield-check" : "check-double")}</span></a>`;
  }
  const { lang, row, item, issue } = found[0];
  const tags = new Set(found.map((f) => f.lang.tag));
  const n = `${fmtNumber(found.length)}${more ? "+" : ""}`;
  // a source text stands alone
  const source = row?.base_text ?? item.key;
  const own = lang.tag === base.tag;
  return html`<a class="tile tile--warn slip in" href="${href}">
    <h2 class="t-head">${tags.size === 1 && !more ? t("overview.toFixIn", { n, language: langName(lang) }) : t("overview.toFix", { n, languages: tags.size })}</h2>
    <div class="slip__demo">${own ? "" : html`<p lang="${base.tag}" dir="auto"><span>${withHoles(source)}</span></p>`}<p><span lang="${lang.tag}" dir="auto">${withHoles(own ? source : (row?.translations?.[lang.tag]?.text ?? ""))}</span><span class="chip chip--${issue.severity === "error" ? "bad" : "warn"}">${severityIcon(issue.severity)}<span>${said(issue.detail)}</span></span></p></div>
  </a>`;
}

function shipTile(slug) {
  return html`<section class="tile tile--ink ship"><h2 class="t-head">${t("overview.ship")}</h2>${codeBlock("locodeck pull", { label: t("overview.copyCommand") })}
    <div class="row row--tight"><a class="btn btn--ink btn--lg" href="#/p/${enc(slug)}/io">${icon("download")}<span>${t("shell.files")}</span></a><a class="btn btn--ink btn--lg" href="#/p/${enc(slug)}/delivery">${icon("send")}<span>${t("delivery.title")}</span></a><a class="btn btn--text btn--lg" href="#/developers">${icon("plug")}<span>${t("shell.connect")}</span></a></div>
  </section>`;
}

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = ({ params }) => projectNeeds(params.slug, "/stats");

export async function render(ctx) {
  const { slug } = ctx.params;
  ctx.setTitle(t("word.project"));
  setHtml(ctx.root, html`<header class="bar" aria-busy="true"><span class="bone bone--title"></span></header><section class="tubes">${[0, 1, 2, 3, 4].map(() => html`<div class="tube bone"></div>`)}</section>`);

  const loaded = await openProject(ctx, "/stats");
  if (!loaded) return;
  let [project, stats] = loaded;
  let base = baseLanguage(project);
  const targets = () => stats.languages.filter((l) => !l.is_base);
  const manages = () => may(project.access, "manage");
  // The page begins with a field for the first line, and stays so while lines are typed.
  let first = firstLines();
  const atFirst = () => !stats.total_keys || first.on;
  const find = (tag) => stats.languages.find((l) => l.tag === tag);
  ctx.setTitle(project.name);

  // ---------- filling ----------

  let credits = null;
  const $ = (sel) => ctx.root.querySelector(sel);
  const filler = languageFiller({
    slug,
    signal: ctx.signal,
    missing: (tag) => (find(tag) ? coverageParts(find(tag)).missing : null),
    onChange: () => sync(),
    onStep: (tag, res) => {
      const l = find(tag);
      l.translated = (l.translated || 0) + res.translated;
      // what came from the memory was approved before, and is not of AI
      l.machine = (l.machine || 0) + res.translated - (res.from_memory || 0);
      if (res.credits) credits = creditsLeft(res.credits);
      sync();
    },
    onStuck: (tag) => {
      find(tag).stuck = true;
    },
    onEnd: () => refresh(),
  });
  const { queue } = filler;
  const runOf = (tag) => (queue[0] === tag ? (filler.waiting ? "wait" : "on") : queue.includes(tag) ? "next" : "");

  // The button for all the gaps that this person may fill. That nothing is missing is said of all languages.
  const fillAll = () => {
    const mine = writable(project.access, targets());
    const next = fillAllState(mine, filler.mode);
    return next.mode === "done" && (!mine.length || targets().some((l) => coverageParts(l).missing)) ? { mode: "none", text: "" } : next;
  };

  // Brings the figures of what is on the page up to date in place, so the water moves and the
  // keyboard stays where it is.
  const sync = () => {
    for (const l of targets()) {
      const box = $(`.tube[data-tag="${CSS.escape(l.tag)}"]`);
      if (!box) continue;
      const { level } = coverageParts(l);
      box.querySelector(".wave").style.setProperty("--level", level);
      box.querySelector("[data-pct]").textContent = level;
      swapControl(box.querySelector("[data-next]"), nextOf(l, runOf(l.tag), project.access), (next) => nextMarkup(slug, l, next));
    }
    const slot = $("[data-all]");
    if (slot) swapControl(slot, fillAll(), fillAllMarkup);
    const left = $("[data-credits]");
    if (left && credits !== null) left.textContent = fmtNumber(credits);
  };

  // The figures as the server has them now; what is on the page only moves to them.
  const refresh = async () => {
    const stuck = new Set(targets().filter((l) => l.stuck).map((l) => l.tag));
    try {
      const now = await read(projectPath(slug, "/stats"), { signal: ctx.signal, fresh: true });
      if (ctx.signal.aborted) return;
      stats = now;
      for (const l of targets()) l.stuck = stuck.has(l.tag) && coverageParts(l).missing > 0;
    } catch (err) {
      if (err?.name === "AbortError") return;
    }
    sync();
    paintChecks();
  };

  // A project that has no strings begins with another page, which stays while somebody types in it.
  ctx.refresh = async () => {
    const empty = !stats.total_keys;
    await refresh();
    if (empty && stats.total_keys && !first.on && !first.text) ctx.rerender();
  };

  // ---------- languages ----------

  const baseMenu = (btn) =>
    openMenu(btn, {
      label: langName(base),
      items: [
        { type: "header", label: langName(base), description: t("overview.baseText") },
        { label: t("do.open"), icon: "strings", href: stringsHref(slug, { langs: base.tag }) },
        ...(manages() ? [{ label: t("do.rename"), icon: "pencil", onSelect: () => renameBase() }] : []),
      ],
    });
  // "40 of 62 strings, 12 by AI, 30 approved"
  const figures = (l) => {
    const c = coverageParts(l);
    return listOf([t("overview.translated", { n: c.translated, all: c.total }), c.machine ? t("overview.byAi", { n: c.machine }) : "", c.reviewed ? t("overview.approved", { n: c.reviewed }) : ""].filter(Boolean), "unit");
  };
  const langMenu = (btn, l) =>
    openMenu(btn, {
      align: "end",
      label: t("do.moreFor", { name: langName(l) }),
      items: [
        { type: "header", label: langName(l), description: figures(l) },
        { label: t("do.open"), icon: "strings", href: stringsHref(slug, { langs: l.tag }) },
        ...(manages()
          ? [
              { label: t("do.rename"), icon: "pencil", onSelect: () => rename(l) },
              { label: t("overview.makeBase"), icon: "globe", ask: t("overview.makeBaseAsk", { language: langName(l) }), onSelect: () => change(l, { method: "PATCH", body: { is_base: true } }) },
              { label: t("do.remove"), icon: "trash", danger: true, ask: l.translated ? t("overview.lose", { n: l.translated }) : t("sure.ask"), onSelect: () => change(l, { method: "DELETE" }) },
            ]
          : []),
      ],
    });
  // A change to a language, and the page as it is after it.
  const change = async (l, request) => {
    try {
      await api(projectPath(slug, `/languages/${enc(l.tag)}`), request);
      await reload();
    } catch (err) {
      if (!ctx.signal.aborted) toastError(err, t("oops.change"));
    }
  };
  const reload = async () => {
    invalidateProject(slug);
    const now = await openFresh(ctx, "/stats");
    if (!now) return;
    [project, stats] = now;
    // what was typed is in the language that was the base then
    if (baseLanguage(project).tag !== base.tag) first = firstLines();
    base = baseLanguage(project);
    paint();
  };

  // The name turns into a field where it stands: Enter or leaving it saves, Escape does not.
  const rename = (l) => {
    const slot = $(`.tube[data-tag="${CSS.escape(l.tag)}"] [data-name]`);
    if (!slot) return renameBase(l);
    const before = slot.innerHTML;
    setHtml(slot, html`<form><input class="tube__name" name="name" value="${langName(l)}" maxlength="100" aria-label="${t("overview.nameOf", { language: languageName(l.tag) })}" autocomplete="off" /></form>`);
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
          if (!ctx.signal.aborted) toastError(err, t("oops.rename"));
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
      title: t("do.rename"),
      size: "sm",
      submitLabel: t("do.save"),
      body: html`<div class="field"><label for="${id}">${t("overview.nameOf", { language: languageName(l.tag) })}</label><input id="${id}" name="name" value="${langName(l)}" maxlength="100" autocomplete="off" /></div>`,
      onSubmit: async (fd) => {
        const name = String(fd.get("name") || "").trim();
        if (!name) throw Object.assign(new Error(t("overview.needsName")), { details: { field: "name" } });
        await api(projectPath(slug, `/languages/${enc(l.tag)}`), { method: "PATCH", body: { name } });
        await reload();
      },
    });
  };

  // ---------- adding a language ----------

  const offers = (q) => languageOffers(q, { exclude: stats.languages.map((l) => l.tag), first: ownLanguages(), limit: atFirst() ? 2 * OFFERS : OFFERS });
  const paintOffers = (q = "") => {
    const list = offers(q);
    setHtml($("[data-offers]"), list.length ? html`${list.map(offerMarkup)}` : html`<p class="t-sub">${t("menu.none")}</p>`);
  };
  const openPick = (focus = true) => {
    const tile = el(pickTile(targets().length > 0 || atFirst()));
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
    if (atFirst()) {
      pick.replaceWith(el(html`<div data-add hidden></div>`));
      $('.bar [data-action="add"]').focus();
    } else {
      pick.replaceWith(el(addTile()));
      $(".tube--add").focus();
    }
  };
  const add = async (btn) => {
    const { tag } = btn.dataset;
    const { name } = languageOffers(tag, { first: [tag] }).find((o) => o.tag === tag);
    const oops = btn.closest(".tube--pick, .first").querySelector(".oops");
    showErrorBox(oops, null);
    setBusy(btn, true, name);
    try {
      await api(projectPath(slug, "/languages"), { method: "POST", body: { tag, name } });
      await reload();
      // beside the first line, its field has the keyboard
      $(`.tube[data-tag="${CSS.escape(tag)}"] a`)?.focus({ preventScroll: true });
    } catch (err) {
      if (ctx.signal.aborted) return;
      setBusy(btn, false);
      showErrorBox(oops, err);
    }
  };

  // ---------- the page ----------

  // only the newest look at them is shown
  let looks = 0;
  const paintChecks = async () => {
    const slot = $("[data-checks]");
    if (!slot) return;
    const mine = ++looks;
    // the ones this person can put right, the source among them
    const langs = writable(project.access, stats.languages).filter((l) => l.translated);
    slot.hidden = !langs.length;
    if (!langs.length) return;
    try {
      const looked = langs.slice(0, LOOKED_AT);
      const pages = await Promise.all(looked.map((l) => api(projectPath(slug, `/qa?language=${enc(l.tag)}&missing=0&limit=200`), { signal: ctx.signal })));
      const more = looked.length < langs.length || pages.some((page) => page.next_cursor !== null);
      const found = looked
        .flatMap((lang, i) => pages[i].data.map((item) => ({ lang, item, issue: openFindings(item.issues)[0] })))
        .sort((a, b) => (b.issue.severity === "error") - (a.issue.severity === "error"));
      if (found.length) {
        const { lang, item } = found[0];
        const page = await api(projectPath(slug, `/translations/matrix?languages=${enc(lang.tag)}&namespace=${enc(item.namespace)}&q=${enc(item.key)}&limit=200`), { signal: ctx.signal });
        found[0].row = page.data.find((r) => r.key === item.key);
      }
      if (mine === looks) setHtml(slot, checksTile(slug, base, found, more));
    } catch (err) {
      if (err?.name !== "AbortError" && mine === looks) slot.hidden = true;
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
      slot.outerHTML = String(html`<a class="chip chip--big" href="${BILLING_HREF}"><span class="shape s-cookie12 l-amber" aria-hidden="true">${icon("sparkle")}</span><span>${rich("overview.credits", { n: credits, b: (words) => html`<b class="num" data-credits>${words}</b>` })}</span></a>`);
    }
  };

  const paintFirst = (langs, written) => {
    // a line is stored in the base language and translated at once, so it takes both
    const mine = writable(project.access, langs);
    const types = mayWrite(project.access, base) && (mine.length > 0 || manages());
    const brings = may(project.access, "edit");
    setHtml(
      ctx.root,
      html`${pageBar({
        title: title(project),
        before: html`${written}${langs.map((l) => html`<button type="button" class="pip in" data-action="lang" data-tag="${l.tag}" aria-haspopup="menu" aria-expanded="false" aria-label="${tagLabel(l.tag, langName(l))}" data-tip="${langName(l)}">${langShape(l.tag, { size: 56 })}</button>`)}${manages() ? html`<button type="button" class="pip" data-action="add" data-tip="${t("overview.addLanguage")}" aria-label="${t("overview.addLanguage")}"><span class="shape s-cookie12 pip__add" style="--size: 56px" aria-hidden="true">${icon("plus")}</span></button>` : ""}`,
        actions: html`<span data-credits-slot hidden></span>`,
      })}<div data-add hidden></div>${types ? firstLine(base, mine, offers("")) : ""}${brings ? bring() : emptyState({ icon: "strings", shape: "cookie12", palette: "peri", title: t("projects.empty") })}`,
    );
    if (types) wireFirstLine(ctx.root, {
      slug,
      project,
      base,
      targets: mine,
      signal: ctx.signal,
      typed: first,
      onCredits: (now) => {
        credits = creditsLeft(now);
        sync();
      },
    });
    if (brings) wireBring(ctx.root, slug, {
      languages: writable(project.access, stats.languages),
      others: stats.languages.filter((l) => !mayWrite(project.access, l)),
      mayAdd: manages(),
      signal: ctx.signal,
      onKeys: async (n) => {
        first = firstLines();
        await reload();
        if (n) toast(t("bring.done", { n }));
        $("[data-all] button")?.focus({ preventScroll: true });
      },
    });
    paintCredits();
  };

  // another page can lead here to add a language; that opens the list once
  let adding = ctx.query.has("add");
  const paint = () => {
    // for a person of some languages, those come first
    const langs = [...writable(project.access, targets()), ...targets().filter((l) => !mayWrite(project.access, l))];
    const pick = adding && manages();
    adding = false;
    const written = html`<button type="button" class="pip" data-action="base" aria-haspopup="menu" aria-expanded="false" aria-label="${t("overview.base", { language: tagLabel(base.tag, langName(base)) })}" data-tip="${t("overview.base", { language: langName(base) })}">${langShape(base.tag, { size: 56 })}</button>`;
    if (atFirst()) {
      paintFirst(langs, written);
      if (pick) openPick();
      return;
    }
    const next = fillAll();
    setHtml(
      ctx.root,
      html`${pageBar({
        title: title(project),
        before: written,
        actions: html`<span data-credits-slot hidden></span>${langs.length ? html`<span data-all data-next="${next.mode}">${fillAllMarkup(next)}</span>` : ""}`,
      })}
      ${langs.length || manages() ? html`<section class="tubes${langs.length > 6 ? " tubes--many" : ""}" aria-label="${t("word.languages")}">${langs.map((l, i) => tube(slug, l, i, runOf(l.tag), project.access))}${manages() ? addTile() : ""}</section>` : ""}
      <section class="two">${writable(project.access, stats.languages).length ? html`<div data-checks><div class="tile bone slip"></div></div>` : ""}${shipTile(slug)}</section>`,
    );
    if (pick || (!langs.length && manages())) openPick(pick);
    paintChecks();
    paintCredits();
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
          filler.run([l.tag]);
          break;
        case "fill-all":
          filler.run(writable(project.access, targets()).filter((x) => !x.stuck && coverageParts(x).missing).map((x) => x.tag));
          break;
        case "stop":
          filler.stop();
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
        default:
      }
    },
    { signal: ctx.signal },
  );

  paint();
}
