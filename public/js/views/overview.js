// The project's page. Every language is a tube of water that rises as its strings are translated:
// filling, reviewing, naming, adding and removing languages all happen here. A project without
// strings has a field for the first line instead, which is translated in place, and takes a file or
// what an agent brings. What somebody may not do here is not on the page: they see how far it is.
import { api, projectPath, enc } from "../api.js";
import { said } from "../errors.js";
import { listOf, rich, t } from "../i18n.js";
import { baseLanguage, getAuthConfig, projectNeeds, takenBack } from "../session.js";
import { isKept, patch, read } from "../store.js";
import { allSent, send, writing } from "../writes.js";
import { el, fmtNumber, html, nextId, renewHtml, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel, wave } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { openDialog } from "../ui/dialog.js";
import { enter, flip } from "../ui/motion.js";
import { toast, toastError } from "../ui/toast.js";
import { chip, codeBlock, coverageParts, emptyState, errorBox, pageBar, showErrorBox } from "../ui/widgets.js";
import { BILLING_HREF, creditsLeft } from "../plans.js";
import { may, mayWrite, writable } from "../rights.js";
import { isMemberProject, roleLabel, twinId } from "../team.js";
import { fillAllMarkup, fillAllState, langName, languageFiller, languageName, languageOffers, notStored, openFresh, openProject, ownLanguages, stringsHref, swapControl, withHoles } from "./shared.js";
import { bring, wireBring } from "./bring.js";
import { openFindings, severityIcon } from "./findings.js";
import { firstLine, firstLines, wireFirstLine } from "./first-line.js";
import { sayLost } from "./owned.js";

const OFFERS = 4;
// languages that the tile of the checks looks at; the page of the checks looks through all of it
const LOOKED_AT = 8;
const BILLING = "/v1/billing";

const spinner = html`<span class="spinner" aria-hidden="true"></span>`;

// ---------- the title ----------

function title(project) {
  return html`<button type="button" class="bar__switch" data-action="projects" aria-haspopup="menu" aria-expanded="false"><span>${project.name}</span>${icon("chevron-down")}</button>`;
}

async function projectsMenu(btn, slug) {
  const { data: projects } = await read("/v1/projects");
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

const nameMarkup = (slug, l) => html`<a href="${stringsHref(slug, { langs: l.tag })}">${langName(l)}</a>`;

function tube(slug, l, i, run, access) {
  const c = coverageParts(l);
  const name = langName(l);
  const next = nextOf(l, run, access);
  return html`<article class="tube in ${langClass(l.tag)}" style="--n: ${i}" data-id="${l.tag}" data-tag="${l.tag}" data-same="${slug} ${l.tag}">
    ${wave(c.level)}
    <div class="tube__top">${langShape(l.tag, { own: false })}<button type="button" class="btn btn--text btn--icon" data-action="lang" data-tag="${l.tag}" aria-haspopup="menu" aria-expanded="false" aria-label="${t("do.moreFor", { name })}">${icon("more-horizontal")}</button></div>
    <p class="tube__pct num"><span data-pct>${c.level}</span><small>%</small></p>
    <h2 class="t-title" data-name>${nameMarkup(slug, l)}</h2>
    <div data-next="${next.mode}">${nextMarkup(slug, l, next)}</div>
  </article>`;
}

const addTile = () =>
  html`<button type="button" class="tube tube--add" data-id="+" data-action="add"><span class="shape s-cookie12" aria-hidden="true">${icon("plus")}</span><b class="t-title">${t("overview.addLanguage")}</b></button>`;

function pickTile(closable) {
  return html`<section class="tube tube--pick in" data-id="+" data-held aria-label="${t("overview.addOne")}">
    <div class="tube__top"><b class="t-title">${t("do.add")}</b>${closable ? html`<button type="button" class="btn btn--text btn--icon" data-action="add-close" aria-label="${t("do.close")}">${icon("x")}</button>` : ""}</div>
    <label class="search">${icon("search")}<input type="search" placeholder="${t("menu.search")}" aria-label="${t("overview.searchLanguages")}" autocomplete="off" spellcheck="false" data-pick-search /></label>
    <div class="tube__offers" data-offers></div>
    ${errorBox({ box: true })}
  </section>`;
}

const offerMarkup = (o) =>
  html`<button type="button" class="pick ${langClass(o.tag)}" data-action="pick" data-tag="${o.tag}">${langShape(o.tag, { own: false })}<span class="truncate">${o.name}</span></button>`;

// ---------- the tiles below ----------

const qaPath = (slug, tag) => projectPath(slug, `/qa?language=${enc(tag)}&missing=0&limit=200`);
const rowPath = (slug, { lang, item }) => projectPath(slug, `/translations/matrix?languages=${enc(lang.tag)}&namespace=${enc(item.namespace)}&q=${enc(item.key)}&limit=200`);

// The languages with texts that this person can put right, the source among them.
const checkable = (project, stats) => writable(project.access, stats.languages).filter((l) => l.translated);

// What is open in these languages, the worst of it first and with its texts. `more` is whether there is more to
// look through than was looked at here.
async function checksOf(slug, langs, read) {
  const looked = langs.slice(0, LOOKED_AT);
  const pages = await Promise.all(looked.map((l) => read(qaPath(slug, l.tag))));
  const found = looked
    .flatMap((lang, i) => pages[i].data.map((item) => ({ lang, item, issue: openFindings(item.issues)[0] })))
    .sort((a, b) => (b.issue.severity === "error") - (a.issue.severity === "error"));
  if (found.length) found[0].row = (await read(rowPath(slug, found[0]))).data.find((r) => r.key === found[0].item.key);
  return { found, more: looked.length < langs.length || pages.some((page) => page.next_cursor !== null) };
}

// Reads what is here already, and asks for nothing.
const readKept = async (path) => {
  if (!isKept(path)) throw new Error(path);
  return read(path);
};

// What the checks found: how many texts, and the worst of it drawn the way it is. Until that is known the tile
// only leads to them.
function checksTile(slug, base, checks) {
  const href = `#/p/${enc(slug)}/checks`;
  const { found, more } = checks ?? { found: [], more: true };
  if (!found.length) {
    return html`<a class="tile ${checks ? "tile--good " : ""}slip in" data-id="${checks ? "good" : "look"}" href="${href}"><h2 class="t-head">${t(more ? "overview.checks" : "overview.nothingToFix")}</h2><span class="shape s-cookie9" aria-hidden="true">${icon(more ? "shield-check" : "check-double")}</span></a>`;
  }
  const { lang, row, item, issue } = found[0];
  const tags = new Set(found.map((f) => f.lang.tag));
  const n = `${fmtNumber(found.length)}${more ? "+" : ""}`;
  // a source text stands alone
  const source = row?.base_text ?? item.key;
  const own = lang.tag === base.tag;
  return html`<a class="tile tile--warn slip in" data-id="warn" href="${href}">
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
export const needs = async ({ params: { slug } }) => {
  const paths = projectNeeds(slug, "/stats");
  if (!paths.every(isKept)) return paths;
  // what comes in after the page the first time is a part of it from then on
  const later = [];
  const [, project, stats] = await Promise.all(paths.map(readKept));
  if (!isMemberProject(project) && isKept(BILLING)) later.push(BILLING);
  const note = (path) => {
    if (isKept(path)) later.push(path);
    return readKept(path);
  };
  await checksOf(slug, checkable(project, stats), note).catch(() => {});
  return [...paths, ...later];
};

export async function render(ctx) {
  const { slug } = ctx.params;
  const { signal } = ctx;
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
  const atFirst = () => !stats.total_keys || first.on || Boolean(first.text);
  const find = (tag) => stats.languages.find((l) => l.tag === tag);
  ctx.setTitle(project.name);

  // ---------- filling ----------

  let credits = null;
  const $ = (sel) => ctx.root.querySelector(sel);
  const filler = languageFiller({
    slug,
    signal,
    missing: (tag) => (find(tag) ? coverageParts(find(tag)).missing : null),
    onChange: () => sync(),
    onStep: (tag, res) => {
      const l = find(tag);
      l.translated = (l.translated || 0) + res.translated;
      // what came from the memory was approved before, and is not of AI
      l.machine = (l.machine || 0) + res.translated - (res.from_memory || 0);
      const { translated, machine } = l;
      patch(projectPath(slug, "/stats"), ({ languages }) => void Object.assign(languages.find((x) => x.tag === tag) ?? {}, { translated, machine }));
      if (res.credits) credits = creditsLeft(res.credits);
      sync();
    },
    onStuck: (tag) => {
      find(tag).stuck = true;
    },
    onEnd: () => refresh(),
  });
  const { queue } = filler;
  // a language that was added a moment ago has to be stored before it can be filled
  const early = new Set();
  const runOf = (tag) => (queue[0] === tag ? (filler.waiting ? "wait" : "on") : queue.includes(tag) || early.has(tag) ? "next" : "");
  const fill = async (tags) => {
    if (writing()) {
      for (const tag of tags) early.add(tag);
      sync();
      await allSent();
      for (const tag of tags) early.delete(tag);
      if (signal.aborted) return;
    }
    await filler.run(tags.filter(find));
  };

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

  // ---------- bringing the page up to date ----------

  // What is kept now, on the page: what is there moves to it, and `also` changes something else in the same step.
  const show = async (also = () => {}) => {
    const now = signal.aborted ? null : await openProject(ctx, "/stats");
    if (!now) return false;
    const stuck = new Set(targets().filter((l) => l.stuck).map((l) => l.tag));
    const before = JSON.stringify([project, stats.languages.map((l) => l.tag)]);
    [project, stats] = now;
    for (const l of targets()) l.stuck = stuck.has(l.tag) && coverageParts(l).missing > 0;
    // what was typed is in the language that was the base then
    if (baseLanguage(project).tag !== base.tag) first = firstLines();
    base = baseLanguage(project);
    ctx.setTitle(project.name);
    if (atFirst() !== isFirst) paint();
    else if (!isFirst || JSON.stringify([project, stats.languages.map((l) => l.tag)]) !== before) {
      sync();
      const things = () => ctx.root.querySelectorAll(".bar .pip, .tubes > .tube");
      flip(things, () => {
        also();
        if (isFirst) paintFirst({ again: true });
        else renewHtml(ctx.root, page());
        if (!isFirst && manages() && !targets().length && !$(".tube--pick")) openPick(false);
      }, { gone: "shrink" });
    }
    return true;
  };

  // The figures as the server has them now.
  const refresh = async () => {
    try {
      await read(projectPath(slug, "/stats"), { signal, fresh: true });
    } catch (err) {
      if (err?.name === "AbortError") return;
    }
    if (await show()) look(true);
  };
  ctx.refresh = refresh;
  ctx.renew = async () => {
    // Filling counts by itself, and asks when it is over. And what somebody has chosen beside the first line stays.
    if (queue.length || (isFirst && $(".tube--pick, [data-look]"))) return;
    await readCredits();
    if (await show()) await look();
  };

  // ---------- languages ----------

  const baseMenu = (btn) =>
    openMenu(btn, {
      label: langName(base),
      items: [
        { type: "header", label: langName(base), description: t("overview.baseText") },
        { label: t("do.open"), icon: "strings", href: stringsHref(slug, { langs: base.tag }) },
        ...(manages() ? [{ label: t("do.rename"), icon: "pencil", onSelect: () => renameInDialog(base.tag) }] : []),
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
              { label: t("do.rename"), icon: "pencil", onSelect: () => rename(l.tag)?.select() },
              { label: t("overview.makeBase"), icon: "globe", ask: t("overview.makeBaseAsk", { language: langName(l) }), onSelect: () => makeBase(l.tag) },
              { label: t("do.remove"), icon: "trash", danger: true, ask: l.translated ? t("overview.lose", { n: l.translated }) : t("sure.ask"), onSelect: () => remove(l.tag) },
            ]
          : []),
      ],
    });

  // The project and its figures name the languages both. `change` is on the page and in what is kept at once, and is
  // stored behind it; an error is thrown once the page is again as it was. `after` runs when it shows.
  const edit = async (change, path, request, { also, after = () => {} } = {}) => {
    const sent = send(["languages", slug], () => api(projectPath(slug, `/languages${path}`), request));
    for (const at of ["", "/stats"]) patch(projectPath(slug, at), ({ languages }) => void change(languages), sent);
    show(also).then(after);
    try {
      await sent;
    } catch (err) {
      await show();
      throw err;
    }
  };
  // the source text first, as the server sorts them
  const inOrder = (languages) => languages.sort((a, b) => b.is_base - a.is_base || (a.tag < b.tag ? -1 : 1));
  const reload = async () => {
    if ((await openFresh(ctx, "/stats")) && (await show())) look(true);
  };

  const remove = async (tag) => {
    try {
      await edit((languages) => languages.splice(0, languages.length, ...languages.filter((l) => l.tag !== tag)), `/${enc(tag)}`, { method: "DELETE" });
      await reload();
    } catch (err) {
      notStored(err, t("oops.change"), signal);
    }
  };
  const makeBase = async (tag) => {
    const change = (languages) => {
      for (const l of languages) l.is_base = l.tag === tag;
      inOrder(languages);
    };
    try {
      await edit(change, `/${enc(tag)}`, { method: "PATCH", body: { is_base: true } });
      await reload();
    } catch (err) {
      notStored(err, t("oops.change"), signal);
    }
  };

  // `again(name)` has the name typed once more when it was not stored
  const storeName = async (tag, name, again) => {
    const change = (languages) => Object.assign(languages.find((l) => l.tag === tag) ?? {}, { name });
    try {
      await edit(change, `/${enc(tag)}`, { method: "PATCH", body: { name } });
    } catch (err) {
      if (ctx.isLeft) return sayLost(err, t("oops.rename"), { again: () => storeName(tag, name, again).then(() => takenBack(slug)), typed: name });
      if (!find(tag)) return notStored(err, t("oops.rename"), signal);
      again(name, err);
    }
  };
  // whoever does something else by now is not taken away from it
  const isElsewhere = () => Boolean(document.querySelector("dialog[open], .menu") || document.activeElement?.matches("input, textarea"));

  // The name turns into a field where it stands: Enter or leaving it saves, Escape does not.
  const rename = (tag, typed = langName(find(tag))) => {
    const slot = $(`.tube[data-tag="${CSS.escape(tag)}"] [data-name]`);
    if (!slot) return renameInDialog(tag, typed);
    if ("held" in slot.dataset) return slot.querySelector("input");
    slot.dataset.held = "";
    setHtml(slot, html`<form><input class="tube__name" name="name" value="${typed}" maxlength="100" aria-label="${t("overview.nameOf", { language: languageName(tag) })}" autocomplete="off" /></form>`);
    const input = slot.querySelector("input");
    let over = false;
    const end = (save) => {
      if (over) return;
      over = true;
      const name = input.value.trim();
      const l = find(tag);
      delete slot.dataset.held;
      if (!l) return;
      setHtml(slot, nameMarkup(slug, l));
      if (!save || !name || name === langName(l)) return;
      storeName(tag, name, (typed, err) => {
        toastError(err, t("oops.rename"));
        const isFree = !isElsewhere();
        const input = rename(tag, typed);
        if (isFree) input?.select();
      });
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
    return input;
  };
  const renameInDialog = (tag, typed = langName(find(tag)), wrong = null) => {
    const id = nextId("name");
    const dialog = openDialog({
      title: t("do.rename"),
      size: "sm",
      submitLabel: t("do.save"),
      body: html`<div class="field"><label for="${id}">${t("overview.nameOf", { language: languageName(tag) })}</label><input id="${id}" name="name" value="${typed}" maxlength="100" autocomplete="off" /></div>`,
      onSubmit: (fd) => {
        const name = String(fd.get("name") || "").trim();
        if (!name) throw Object.assign(new Error(t("overview.needsName")), { details: { field: "name" } });
        if (find(tag) && name !== langName(find(tag))) {
          storeName(tag, name, (typed, err) => {
            if (!isElsewhere()) return renameInDialog(tag, typed, err);
            toast(t("oops.rename"), { type: "error", detail: err.message, error: err, action: { label: t("do.tryAgain"), onClick: () => storeName(tag, typed, () => toastError(err, t("oops.rename"))) } });
          });
        }
      },
    });
    if (wrong) dialog.setError(wrong);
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
  const dropPick = () => $(".tube--pick")?.replaceWith(el(atFirst() ? html`<div data-add hidden></div>` : addTile()));
  const closePick = () => {
    if (!$('.tube--pick [data-action="add-close"]')) return;
    dropPick();
    $(atFirst() ? '.bar [data-action="add"]' : ".tube--add").focus();
  };
  const add = async (tag) => {
    const { name } = languageOffers(tag, { first: [tag] }).find((o) => o.tag === tag);
    const change = (languages) => {
      if (languages.some((l) => l.tag === tag)) return;
      languages.push({ tag, name, is_base: false, checks: {}, note: "", total_keys: stats.total_keys, translated: 0, reviewed: 0, machine: 0, percent: 0 });
      inOrder(languages);
    };
    try {
      // beside the first line, its field has the keyboard
      const after = () => $(`.tube[data-tag="${CSS.escape(tag)}"] a`)?.focus({ preventScroll: true });
      await edit(change, "", { method: "POST", body: { tag, name } }, { also: dropPick, after });
      await reload();
    } catch (err) {
      if (signal.aborted) return notStored(err, t("oops.change"), signal);
      const box = () => $(".tube--pick .oops") ?? (targets().length ? null : $(".first > .oops"));
      if (!box()) openPick(!isElsewhere());
      showErrorBox(box(), err);
    }
  };

  // ---------- the page ----------

  // what the checks found, null until that is known, and false when it cannot be
  let checks = null;
  const checksSlot = () => (checks === false || !checkable(project, stats).length ? "" : checksTile(slug, base, checks));
  // only the newest look at them is shown
  let looks = 0;
  const look = async (fresh = false) => {
    const mine = ++looks;
    let now = false;
    try {
      now = await checksOf(slug, checkable(project, stats), (path) => read(path, { signal, fresh }));
    } catch (err) {
      if (err?.name === "AbortError") return;
    }
    const slot = $("[data-checks]");
    if (mine !== looks || signal.aborted) return;
    checks = now;
    if (!slot) return;
    slot.hidden = !String(checksSlot());
    flip(() => slot.children, () => renewHtml(slot, checksSlot()), { fresh: "pop", gone: "fade" });
  };

  // What the AI costs comes off the owner's credits, so only the owner sees them here.
  const readCredits = async () => {
    if (isMemberProject(project) || !(await getAuthConfig()).billing) return;
    credits = creditsLeft((await read(BILLING, { signal }).catch(() => null))?.credits);
  };
  const creditsChip = () =>
    credits === null
      ? html`<span data-id="no-credits" hidden></span>`
      : html`<a class="chip chip--big" data-id="credits" href="${BILLING_HREF}"><span class="shape s-cookie12 l-amber" aria-hidden="true">${icon("sparkle")}</span><span>${rich("overview.credits", { n: credits, b: (words) => html`<b class="num" data-credits>${words}</b>` })}</span></a>`;
  const showCredits = () => {
    $('[data-id="no-credits"]')?.replaceWith(el(creditsChip()));
    enter($('[data-id="credits"]'), "pop");
  };

  // for a person of some languages, those come first
  const shown = () => [...writable(project.access, targets()), ...targets().filter((l) => !mayWrite(project.access, l))];
  const basePip = () =>
    html`<button type="button" class="pip" data-id="base" data-action="base" aria-haspopup="menu" aria-expanded="false" aria-label="${t("overview.base", { language: tagLabel(base.tag, langName(base)) })}" data-tip="${t("overview.base", { language: langName(base) })}">${langShape(base.tag, { size: 56 })}</button>`;

  let isFirst = false;
  const paintFirst = ({ again = false } = {}) => {
    const langs = shown();
    // a line is stored in the base language and translated at once, so it takes both
    const mine = writable(project.access, langs);
    const types = mayWrite(project.access, base) && (mine.length > 0 || manages());
    const brings = may(project.access, "edit");
    const field = $(".first textarea");
    const caret = field && [field.selectionStart, field.selectionEnd];
    setHtml(
      ctx.root,
      html`${pageBar({
        title: title(project),
        before: html`${basePip()}${langs.map((l) => html`<button type="button" class="pip in" data-id="${l.tag}" data-action="lang" data-tag="${l.tag}" aria-haspopup="menu" aria-expanded="false" aria-label="${tagLabel(l.tag, langName(l))}" data-tip="${langName(l)}">${langShape(l.tag, { size: 56 })}</button>`)}${manages() ? html`<button type="button" class="pip" data-id="+" data-action="add" data-tip="${t("overview.addLanguage")}" aria-label="${t("overview.addLanguage")}"><span class="shape s-cookie12 pip__add" style="--size: 56px" aria-hidden="true">${icon("plus")}</span></button>` : ""}`,
        actions: creditsChip(),
      })}<div data-add hidden></div>${types ? firstLine(base, mine, offers("")) : ""}${brings ? bring() : emptyState({ icon: "strings", shape: "cookie12", palette: "peri", title: t("projects.empty") })}`,
    );
    if (types) wireFirstLine(ctx.root, {
      slug,
      project,
      base,
      targets: mine,
      signal,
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
      signal,
      onKeys: async (n) => {
        first = firstLines();
        await reload();
        if (n) toast(t("bring.done", { n }));
        $("[data-all] button")?.focus({ preventScroll: true });
      },
    });
    if (!again) return;
    for (const x of ctx.root.querySelectorAll(".in")) x.classList.remove("in");
    if (caret) $(".first textarea")?.setSelectionRange(...caret);
  };

  const page = () => {
    const langs = shown();
    const next = fillAll();
    const tile = checksSlot();
    return html`${pageBar({
      title: title(project),
      before: basePip(),
      actions: html`${creditsChip()}${langs.length ? html`<span data-all data-next="${next.mode}">${fillAllMarkup(next)}</span>` : ""}`,
    })}
      ${langs.length || manages() ? html`<section class="tubes${langs.length > 6 ? " tubes--many" : ""}" aria-label="${t("word.languages")}">${langs.map((l, i) => tube(slug, l, i, runOf(l.tag), project.access))}${manages() ? addTile() : ""}</section>` : ""}
      <section class="two">${writable(project.access, stats.languages).length ? html`<div data-checks ${String(tile) ? "" : "hidden"}>${tile}</div>` : ""}${shipTile(slug)}</section>`;
  };

  // another page can lead here to add a language; that opens the list once
  let adding = ctx.query.has("add");
  const paint = () => {
    const pick = adding && manages();
    adding = false;
    isFirst = atFirst();
    if (isFirst) {
      paintFirst();
      if (pick) openPick();
      return;
    }
    setHtml(ctx.root, page());
    if (pick || (!targets().length && manages())) openPick(pick);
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
          fill(writable(project.access, targets()).filter((x) => !x.stuck && coverageParts(x).missing).map((x) => x.tag));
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
          add(btn.dataset.tag);
          break;
        default:
      }
    },
    { signal },
  );

  // what is here of the parts that come later is on the page from the start
  if (isKept(BILLING)) await readCredits();
  checks = await checksOf(slug, checkable(project, stats), readKept).catch(() => null);
  paint();
  if (!checks && !isFirst) look();
  if (credits === null) readCredits().then(() => !signal.aborted && credits !== null && showCredits());
}
