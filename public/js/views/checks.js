// The checks of a project: what they find in its texts, by kind with how many texts have it, each leading to
// its strings, and one press that puts right whatever has one right answer. What somebody ignored stands
// apart. Spelling and grammar are read by AI, which says before it begins what it costs.
import { api, enc, projectPath } from "../api.js";
import { said } from "../errors.js";
import { t } from "../i18n.js";
import { creditsLeft } from "../plans.js";
import { setQuery } from "../router.js";
import { may, mayWrite } from "../rights.js";
import { baseLanguage, getAuthConfig, getBilling, projectNeeds } from "../session.js";
import { isKept, isSince, keep, read } from "../store.js";
import { isMemberProject } from "../team.js";
import { send } from "../writes.js";
import { el, fmtNumber, html, setHtml, setNew } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel } from "../ui/look.js";
import { flip } from "../ui/motion.js";
import { openMenu } from "../ui/menu.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, bones, coverageParts, emptyState, errorBox, errorState, pageBar, setBusy, share, showErrorBox } from "../ui/widgets.js";
import { chosenBar } from "./choose.js";
import { checkName, readingOn, setIgnored, severityIcon } from "./findings.js";
import { isSameProject, langName, languageName, mtErrorMessage, openProject, patiently, sameAsTag, stringsHref } from "./shared.js";
import { openSurface } from "./surface.js";
import { outcome } from "./undo.js";

// what GET /qa lists at most, and how many strings it goes over for that
const MOST_LISTED = 200;
const LOOKED_AT = 1000;
// languages that are looked through side by side
const AT_ONCE = 3;
// Pages of findings that are asked for at the most in so long. Somebody may send 100 requests in ten seconds,
// and a project can have more languages than that: the rest is for what they do meanwhile.
const PAGES = 60;
const PAGES_MS = 10_000;
// what one request of a fix names, and of a reading
const MOST_NAMED = 500;
const MOST_READ = 20;
// languages that have a button of their own; more of them are in a menu
const DECK = 8;
// languages of a kind that a row has room for, and those the strings page shows side by side, the source
// among them
const MARKS = 5;
const SIDE_BY_SIDE = 10;
const IGNORED_SHOWN = 100;

const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
const sum = (list, of) => list.reduce((n, it) => n + of(it), 0);

// when each of the last pages was asked for, on this visit of the page or on one before
const asked = [];
// Waits until one more page may be asked for. False once `going` says that nobody waits for it any more.
async function roomForOne(going) {
  while (going()) {
    const now = performance.now();
    while (asked.length && now - asked[0] >= PAGES_MS) asked.shift();
    if (asked.length < PAGES) return Boolean(asked.push(now));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

/**
 * What the checks find in one language, by kind: `add` takes a page of GET /qa. A text counts once for each
 * kind, however often that is found in it. `fixable` are the strings whose text has one right answer.
 */
export function tally() {
  const kinds = new Map();
  const ignored = [];
  return {
    kinds,
    ignored,
    add(rows) {
      for (const { namespace, key, issues } of rows) {
        const seen = new Map();
        for (const it of issues) {
          if (it.ignored) {
            ignored.push({ namespace, key, code: it.code, detail: it.detail });
            continue;
          }
          const id = `${it.severity}:${it.code}`;
          if (!kinds.has(id)) kinds.set(id, { severity: it.severity, code: it.code, texts: 0, fixable: [] });
          const kind = kinds.get(id);
          if (!seen.has(id)) kind.texts += 1;
          if (it.fix !== undefined && !seen.get(id)) kind.fixable.push({ namespace, key });
          seen.set(id, seen.get(id) || it.fix !== undefined);
        }
      }
    },
  };
}

/** The kinds of several languages together, errors first and then the most frequent: [tag, tally] each. */
export function together(reports) {
  const all = new Map();
  for (const [tag, { kinds }] of reports) {
    for (const [id, { severity, code, texts, fixable }] of kinds) {
      if (!all.has(id)) all.set(id, { id, severity, code, texts: 0, languages: [] });
      const kind = all.get(id);
      kind.texts += texts;
      kind.languages.push({ tag, texts, fixable });
    }
  }
  for (const kind of all.values()) kind.languages.sort((a, b) => b.texts - a.texts);
  return [...all.values()].sort((a, b) => (a.severity === b.severity ? b.texts - a.texts || (a.code < b.code ? -1 : 1) : a.severity === "error" ? -1 : 1));
}

// The languages with something to look through. The base text has checks of its own, which are for whoever may
// change it.
const languagesOf = (project, stats) =>
  stats.languages.filter((l) => l.translated && (!l.is_base || mayWrite(project.access, baseLanguage(project)))).sort((a, b) => a.is_base - b.is_base);
// The tags that are held to when the page opens; none of them means every one. Whoever writes some languages
// begins with those.
const heldAtFirst = (languages, access, query) => {
  const named = (query.get("langs") || "").split(",").filter((tag) => languages.some((l) => l.tag === tag));
  const own = languages.filter((l) => mayWrite(access, l)).map((l) => l.tag);
  return new Set(named.length ? named : own.length < languages.length ? own : []);
};
const pageOf = (slug, tag, cursor = "") => projectPath(slug, `/qa?language=${enc(tag)}&missing=0&ignored=1&limit=${MOST_LISTED}${cursor ? `&cursor=${enc(cursor)}` : ""}`);
// What was found in each language that was looked through to the end: tag → { kinds, ignored }.
const foundIn = (slug) => projectPath(slug, "#findings");

/**
 * What the page is drawn from, which app.js reads before it shows the page and again behind it. The first page
 * of findings of a language is only needed while nothing is known of it: this page itself looks through again.
 */
export const needs = async ({ params: { slug }, query }) => {
  const paths = projectNeeds(slug, "/stats");
  const [project, stats] = await Promise.all(paths.slice(1).map((path) => read(path)));
  const known = isKept(foundIn(slug)) ? await read(foundIn(slug)) : {};
  const languages = languagesOf(project, stats);
  const only = heldAtFirst(languages, project.access, query);
  const first = languages.filter((l) => !only.size || only.has(l.tag)).slice(0, DECK);
  return [...paths, ...first.filter((l) => !known[l.tag]).map((l) => pageOf(slug, l.tag))];
};

export async function render(ctx) {
  const { slug } = ctx.params;
  ctx.setTitle(t("checks.title"));
  setHtml(ctx.root, html`${pageBar({ title: t("checks.title") })}<div class="texts">${bones(4)}</div>`);
  const loaded = await openProject(ctx, "/stats");
  if (!loaded) return;
  const [project, stats] = loaded;
  const { access } = project;
  const base = baseLanguage(project);
  ctx.setTitle(t("checks.title"), project.name);

  let languages = languagesOf(project, stats);
  const find = (tag) => languages.find((l) => l.tag === tag);
  const settings = (l) => project.languages.find((other) => other.tag === l.tag) || l;
  // what AI may read for this person: not a language where nobody wants to hear of it
  const readable = () => languages.filter((l) => mayWrite(access, l) && readingOn(project, settings(l)));

  let only = heldAtFirst(languages, access, ctx.query);
  const held = () => languages.filter((l) => !only.size || only.has(l.tag));

  // language → what was found in it, and how far it is looked through, 0 to 100
  const reports = new Map();
  const seen = new Map();
  // language → what went wrong when it was looked through; the others go on
  const failed = new Map();
  let showsIgnored = false;
  // the reports of the languages that were looked through to the end, also on a visit before
  const whole = new Map(isKept(foundIn(slug)) ? Object.entries(await read(foundIn(slug))) : []);
  for (const [tag, { kinds, ignored }] of whole) {
    if (!find(tag)) continue;
    reports.set(tag, { kinds: new Map(kinds), ignored });
    seen.set(tag, 100);
  }
  const keepReport = (tag) => {
    const { kinds, ignored } = reports.get(tag);
    whole.set(tag, { kinds: [...kinds], ignored });
    keep(foundIn(slug), Object.fromEntries(whole));
  };

  setHtml(
    ctx.root,
    html`${pageBar({
      title: t("checks.title"),
      before: html`<div class="bar__ways">${may(access, "manage") ? html`<a class="btn btn--text btn--icon" href="#/p/${enc(slug)}/settings?at=checks" aria-label="${t("checks.settings")}" data-tip="${t("shell.settings")}">${icon("settings")}</a>` : ""}</div>`,
      actions: html`<div class="deck deck--s" data-deck role="group" aria-label="${t("word.languages")}"></div>${readable().length ? html`<button type="button" class="btn btn--primary btn--lg" data-do="read" aria-haspopup="dialog" aria-expanded="false">${icon("spell-check")}<span>${t("checks.proofread")}</span></button>` : ""}`,
    })}
    <div class="texts">
      <div data-kinds></div>
      <div data-out></div>
      <div data-dock></div>
    </div>`,
  );
  const $ = (sel) => ctx.root.querySelector(sel);
  const bar = chosenBar({ acts: "", label: t("checks.progress"), signal: ctx.signal, onOver() {} });
  $("[data-dock]").replaceWith(bar.el);
  // what to tell somebody who asks for more while the bar runs
  let still = "";
  const busy = () => {
    if (bar.running) toast(still, { type: "info" });
    return Boolean(bar.running);
  };
  const run = (how, job) => {
    still = how.still;
    return bar.run(how, job).finally(() => bar.paint({ size: 0, everything: false }));
  };

  // ---------- the languages ----------

  const paintDeck = () => {
    const slot = $("[data-deck]");
    slot.hidden = languages.length < 2;
    const tags = languages.length > DECK ? [...only].slice(0, DECK) : languages.map((l) => l.tag);
    if (slot.dataset.tags !== tags.join()) {
      slot.dataset.tags = tags.join();
      const focused = document.activeElement?.closest?.("[data-deck] .lang")?.dataset.tag;
      setHtml(
        slot,
        html`${tags.map((tag) => html`<button type="button" class="lang ${langClass(tag)}" data-tag="${tag}" data-tip="${langName(find(tag))}">${langShape(tag, { level: 0, own: false })}</button>`)}${languages.length > DECK ? html`<button type="button" class="lang lang--more" data-do="languages" aria-haspopup="menu" aria-expanded="false" aria-label="${t("word.languages")}" data-tip="${t("word.languages")}"><span class="shape s-cookie12" aria-hidden="true">${icon("chevrons-up-down")}</span></button>` : ""}`,
      );
      if (focused) slot.querySelector(`[data-tag="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
    // the water in each says how far it is looked through
    for (const btn of slot.querySelectorAll("[data-tag]")) {
      const { tag } = btn.dataset;
      btn.setAttribute("aria-pressed", String(!only.size || only.has(tag)));
      btn.setAttribute("aria-label", tagLabel(tag, langName(find(tag))));
      btn.querySelector(".wave").style.setProperty("--level", seen.get(tag) ?? 0);
    }
  };
  const hold = (tag) => {
    // with every one of them shown a press leaves only that one
    if (!only.size) only = new Set([tag]);
    else if (!only.delete(tag)) only.add(tag);
    if (only.size === languages.length) only = new Set();
    setQuery({ langs: [...only].join(",") });
    paint();
    look();
  };
  const languageMenuOf = (btn) =>
    openMenu(btn, {
      align: "end",
      label: t("word.languages"),
      search: true,
      searchPlaceholder: t("languages.find"),
      items: languages.map((l) => {
        const english = languageName(l.tag);
        return { type: "checkbox", label: langName(l), description: sameAsTag(english, langName(l)) ? "" : english, keywords: l.tag, lead: langShape(l.tag), checked: only.has(l.tag), onSelect: () => (hold(l.tag), true) };
      }),
    });

  // ---------- the kinds ----------

  const reading = () => held().some((l) => seen.get(l.tag) !== 100 && !failed.has(l.tag));
  // The strings page lists what there is to fix in the source text too, for whoever may change it: the link of
  // other languages says that it is not among them, so the list has what is counted here.
  const linkTo = (code, tags) => {
    const source = tags.filter((tag) => tag === base.tag);
    const langs = [...tags.filter((tag) => tag !== base.tag).slice(0, find(base.tag) ? SIDE_BY_SIDE - 1 : SIDE_BY_SIDE), ...source];
    return stringsHref(slug, { langs: langs.join(","), fix: code, source: find(base.tag) && !source.length ? "0" : "" });
  };
  // the texts of a kind that this person may put right
  const fixesOf = (kind) => kind.languages.filter(({ tag, fixable }) => fixable.length && mayWrite(access, find(tag)));
  const kindRow = (kind) => {
    const n = sum(fixesOf(kind), (it) => it.fixable.length);
    const shown = kind.languages.length > MARKS ? kind.languages.slice(0, MARKS - 1) : kind.languages;
    return html`<li class="kind kind--${kind.severity}" data-kind="${kind.id}">
      <span class="shape ${kind.severity === "error" ? "s-burst" : "s-cookie12"}"><b class="num" data-size="${kind.texts > 999 ? "s" : ""}">${fmtNumber(kind.texts)}</b></span>
      <a class="kind__name" href="${linkTo(kind.code, kind.languages.map((it) => it.tag))}">${checkName(kind.code)}<span class="sr-only">, ${t("checks.texts", { n: kind.texts })}</span></a>
      ${languages.length > 1 ? html`<span class="kind__in">${shown.map(({ tag, texts }) => html`<a class="kind__lang ${langClass(tag)}" href="${linkTo(kind.code, [tag])}" aria-label="${t("checks.kindIn", { check: checkName(kind.code), language: languageName(tag), n: texts })}"><b>${tag.toUpperCase()}</b> <span class="num">${fmtNumber(texts)}</span></a>`)}${kind.languages.length > shown.length ? html`<button type="button" class="kind__lang l-off" data-do="others" aria-haspopup="menu" aria-expanded="false" aria-label="${t("checks.kindInMore", { check: checkName(kind.code), n: kind.languages.length - shown.length })}">+${kind.languages.length - shown.length}</button>` : ""}</span>` : ""}
      ${n ? html`<button type="button" class="btn" data-do="fix" aria-label="${t("checks.fixKind", { n, check: checkName(kind.code) })}">${icon("wrench")}<span>${t("checks.fix", { n })}</span></button>` : ""}
      <span class="kind__go" aria-hidden="true">${icon("arrow-right")}</span>
    </li>`;
  };
  // The languages of a kind that its row has no room for, each with its number and its link.
  const othersOf = (btn, kind) =>
    openMenu(btn, {
      align: "end",
      label: checkName(kind.code),
      search: kind.languages.length > DECK,
      searchPlaceholder: t("languages.find"),
      items: kind.languages.slice(MARKS - 1).map(({ tag, texts }) => {
        const [name, english] = [langName(find(tag)), languageName(tag)];
        return { label: name, description: sameAsTag(english, name) ? "" : english, keywords: tag, lead: langShape(tag), meta: html`<span class="num">${fmtNumber(texts)}</span>`, href: linkTo(kind.code, [tag]) };
      }),
      // the row can be another one by then: more of it came in while the menu was open
      onClose: () => btn.isConnected || document.activeElement !== document.body || $(`[data-kind="${CSS.escape(kind.id)}"] [data-do="others"]`)?.focus({ preventScroll: true }),
    });
  const kindsOf = (title, severity, kinds) =>
    kinds.length ? html`<section class="kinds" aria-label="${title}"><h2 class="t-head">${severityIcon(severity)}${title}</h2><ul>${kinds.map(kindRow)}</ul></section>` : "";
  let kinds = [];
  let ignored = [];
  // the ones that are on their way back
  const goingBack = [];
  // the ones that are drawn, so the keyboard can stay where it is when others come or go
  let ignoredShown = [];
  const sameFinding = (a, b) => ["tag", "namespace", "key", "code", "detail"].every((what) => a[what] === b[what]);
  const ignoredRow = (it, i) => html`<li class="kept" data-i="${i}" data-id="${[it.tag, it.namespace, it.key, it.code, it.detail].join("\n")}"><i class="may__in ${langClass(it.tag)}" data-tip="${langName(find(it.tag))}">${it.tag}</i>
    <a class="kept__say" href="${stringsHref(slug, { langs: it.tag, q: it.key, open: it.namespace })}"><span class="src__key">${it.namespace === "default" ? "" : html`<span class="src__ns">${it.namespace}</span>`}${it.key}</span><b dir="auto">${said(it.detail)}</b></a>
    ${mayWrite(access, find(it.tag)) ? html`<button type="button" class="btn" data-do="back" aria-label="${t("checks.bringBackIt", { detail: said(it.detail), key: it.key })}">${icon("undo")}<span>${t("checks.bringBack")}</span></button>` : ""}
  </li>`;
  // the row at this place, or the one that is last by now
  const focusIgnored = (at, does = "") => {
    const line = $(`.kept[data-i="${Math.min(at, ignoredShown.length - 1)}"]`);
    (line?.querySelector(does ? `[data-do="${does}"]` : "a") || line?.querySelector("a") || $('[data-do="ignored"]') || $(".kind a, .state a, .state button"))?.focus({ preventScroll: true });
  };
  const paintIgnored = () => {
    const slot = $("[data-out]");
    const focused = slot.contains(document.activeElement) ? { was: ignoredShown[document.activeElement.closest(".kept")?.dataset.i], does: document.activeElement.dataset.do } : null;
    const old = ignoredShown;
    ignoredShown = ignored.slice(0, IGNORED_SHOWN);
    const isNew = setNew(
      slot,
      ignored.length
        ? html`<section class="kinds" aria-label="${t("findings.ignored")}"><button type="button" class="btn btn--block btn--lg" data-do="ignored" aria-expanded="${String(showsIgnored)}">${icon("eye-off")}<span>${t("checks.ignored", { n: ignored.length })}</span>${icon("chevron-down")}</button>
        ${showsIgnored ? html`<ul>${ignoredShown.map(ignoredRow)}</ul>${ignored.length > ignoredShown.length ? html`<p class="t-sub kinds__more">${t("checks.first", { n: ignoredShown.length })}</p>` : ""}` : ""}</section>`
        : "",
    );
    if (!focused || !isNew) return;
    const { was, does } = focused;
    const now = was ? ignoredShown.findIndex((it) => sameFinding(it, was)) : -1;
    if (was) focusIgnored(now < 0 ? old.indexOf(was) : now, does);
    else ($('[data-do="ignored"]') || $(".kind a, .state a, .state button"))?.focus({ preventScroll: true });
  };
  const missedOf = (missed) => (missed.length === 1 ? t("checks.missed", { language: langName(missed[0]) }) : t("checks.missedMany", { n: missed.length }));
  const missedRow = (missed) =>
    html`<div class="looking looking--off">${icon("alert-triangle")}<p><b>${missedOf(missed)}</b><span>${failed.get(missed[0].tag).message}</span></p><button type="button" class="btn" data-do="again">${icon("refresh-cw")}<span>${t("do.tryAgain")}</span></button></div>`;
  // A kind comes in, goes, or changes places with another when its number does, and the same with what is
  // ignored. What the page opens with stands there.
  let isDrawn = false;
  const moving = (change) => {
    if (!isDrawn) return change();
    flip(() => ctx.root.querySelectorAll('.kind, .kept, [data-do="ignored"]'), change, { key: (el) => el.dataset.kind || el.dataset.id || el.dataset.do, inside: ctx.root });
  };
  const paint = () => {
    moving(place);
    isDrawn = true;
  };
  const place = () => {
    paintDeck();
    const mine = held().flatMap((l) => (reports.has(l.tag) ? [[l.tag, reports.get(l.tag)]] : []));
    kinds = together(mine);
    ignored = mine.flatMap(([tag, report]) => report.ignored.map((it) => ({ ...it, tag }))).filter((it) => !goingBack.some((other) => sameFinding(it, other)));
    const slot = $("[data-kinds]");
    const focused = slot.contains(document.activeElement) ? { kind: document.activeElement.closest("[data-kind]")?.dataset.kind, does: document.activeElement.dataset.do } : null;
    const [errors, warnings] = ["error", "warning"].map((severity) => kinds.filter((kind) => kind.severity === severity));
    const missed = held().filter((l) => failed.has(l.tag));
    const markup = () => {
      if (!languages.length) return emptyState({ icon: "strings", shape: "cookie12", palette: "peri", title: t("checks.empty"), actions: html`<a class="btn btn--lang btn--lg" href="${stringsHref(slug)}">${t("word.strings")}</a>` });
      const looking = reading() ? html`<p class="looking" tabindex="-1"><span class="spinner" aria-hidden="true"></span>${t("checks.looking")}</p>` : "";
      if (kinds.length) return html`${kindsOf(t("checks.errors"), "error", errors)}${kindsOf(t("checks.warnings"), "warning", warnings)}${missed.length ? missedRow(missed) : ""}${looking}`;
      if (looking) return mine.length ? looking : bones(4);
      if (missed.length) return errorState(failed.get(missed[0].tag));
      return emptyState({ icon: "check-double", shape: "cookie12", palette: "mint", title: t("checks.nothing"), actions: html`<a class="btn btn--lang btn--lg" href="${stringsHref(slug)}">${t("word.strings")}</a>` });
    };
    if (setNew(slot, markup()) && focused) {
      const line = focused.kind && slot.querySelector(`[data-kind="${CSS.escape(focused.kind)}"]`);
      const again = !focused.kind && (slot.querySelector('[data-do="again"]') || slot.querySelector(".looking[tabindex]"));
      (line?.querySelector(focused.does ? `[data-do="${focused.does}"]` : "a") || line?.querySelector("a") || again || slot.querySelector(".kind a, .state a, .state button"))?.focus({ preventScroll: true });
    }
    paintIgnored();
  };

  // ---------- looking through the texts ----------

  // language → its newest look: what an older one finds is not shown
  const looks = new Map();
  let turns = 0;
  const isWhole = (tag) => seen.get(tag) === 100;
  // those whose first page `needs` may name, which is asked for once
  const opening = new Set(held().slice(0, DECK).map((l) => l.tag));
  // `quietly` is for a language whose report is on show and probably still true: only another one is seen.
  const lookThrough = async (tag, quietly) => {
    const mine = (turns += 1);
    looks.set(tag, mine);
    failed.delete(tag);
    const report = tally();
    // the first look shows what it finds as it goes, a later one replaces the one before once it is done
    const first = !reports.has(tag);
    const hidden = quietly && isWhole(tag);
    if (!hidden) seen.set(tag, 0);
    const { translated } = find(tag);
    const going = () => !ctx.signal.aborted && looks.get(tag) === mine;
    const ask = async (cursor) => {
      const path = pageOf(slug, tag, cursor);
      // read for this visit already (`needs`)
      if (isSince(path, ctx.since)) {
        asked.push(performance.now());
        return read(path);
      }
      if (!(await roomForOne(going))) return null;
      return !cursor && opening.has(tag) ? read(path, { signal: ctx.signal, fresh: true }) : api(path, { signal: ctx.signal });
    };
    try {
      for (let cursor = "", pages = 0; cursor !== null; ) {
        const from = cursor;
        const page = await patiently(() => ask(from), { going });
        if (!page || !going()) return;
        report.add(page.data);
        cursor = page.next_cursor;
        if (hidden && cursor !== null) continue;
        seen.set(tag, cursor === null ? 100 : Math.min(95, share((pages += 1) * LOOKED_AT, translated)));
        if (first || cursor === null) reports.set(tag, report);
        if (cursor === null) keepReport(tag);
        paint();
      }
    } catch (err) {
      if (!going() || hidden) return;
      failed.set(tag, err);
      paint();
    }
  };
  // Looks through the languages that are held to, and were not yet or not to the end; those of `anew` again.
  const look = async (anew = null, { quietly = !anew } = {}) => {
    const queue = held().map((l) => l.tag).filter((tag) => (anew ? anew.includes(tag) : !looks.has(tag) || failed.has(tag)));
    if (!queue.length) return;
    // those of which nothing is known come first
    queue.sort((a, b) => isWhole(a) - isWhole(b));
    const before = JSON.stringify(kinds);
    const isNew = !quietly || !isWhole(queue[0]);
    const known = new Map(looks);
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        while (queue.length && !ctx.signal.aborted) {
          const tag = queue.shift();
          // another round can have begun with it while it waited here
          if (looks.get(tag) === known.get(tag)) await lookThrough(tag, quietly);
        }
      }),
    );
    if (ctx.signal.aborted || reading() || (!isNew && before === JSON.stringify(kinds))) return;
    const missed = held().filter((l) => failed.has(l.tag));
    announce(missed.length ? missedOf(missed) : kinds.length ? t("checks.kinds", { n: kinds.length }) : t("checks.nothing"));
  };
  // Of languages that are not held to now what is known is old: they are looked through once they are.
  const lookAgain = (tags, how) => {
    for (const l of languages) {
      if (!tags.includes(l.tag) || held().includes(l)) continue;
      for (const kept of [reports, seen, looks, failed]) kept.delete(l.tag);
    }
    return look(tags, how);
  };

  // ---------- putting it right ----------

  // The strings that were found are named, so nothing else is changed: not more than the button says.
  const fixAll = async (kind) => {
    if (busy()) return;
    const jobs = fixesOf(kind).flatMap(({ tag, fixable }) => chunks(fixable, MOST_NAMED).map((keys) => ({ tag, keys })));
    const done = { changed: 0, operation: null, stopped: false, error: null };
    const tags = [...new Set(jobs.map((job) => job.tag))];
    await run({ say: t("bulk.doing.fix"), still: t("bulk.still.fix"), total: sum(jobs, (job) => job.keys.length) }, async ({ going, step, wait }) => {
      let n = 0;
      try {
        for (const { tag, keys } of jobs) {
          const res = await patiently(
            () => api(projectPath(slug, "/bulk"), { method: "POST", body: { action: "fix", codes: [kind.code], languages: [tag], keys, ...(done.operation ? { operation: done.operation } : {}) } }),
            { going, onWait: wait },
          );
          if (!res) {
            done.stopped = true;
            return;
          }
          done.changed += res.changed;
          done.operation = res.operation || done.operation;
          step((n += keys.length));
        }
      } catch (err) {
        done.error = err;
      }
    });
    outcome(done, {
      slug,
      action: "fix",
      detail: checkName(kind.code),
      failed: t("bulk.failed.fix"),
      show: ({ total }, job) => (bar.running ? job({ step() {} }) : run({ say: t("undo.running"), still: t("undo.stillRunning"), total, stop: false, back: true }, job)),
    });
    if (!ctx.signal.aborted) await lookAgain(tags);
  };

  // It leaves the ignored ones at once. What it counts for is known once its language is looked through again,
  // when no other one of it is on its way: until then a look would still find that as ignored.
  const bringBack = async (btn) => {
    const at = Number(btn.closest(".kept").dataset.i);
    const it = ignoredShown[at];
    const { tag } = it;
    goingBack.push(it);
    // a look that is under way does not know of it
    looks.set(tag, (turns += 1));
    paint();
    focusIgnored(at, "back");
    try {
      await send(["ignored", slug], () => setIgnored(slug, it, tag, it, false));
      const { ignored: all } = reports.get(tag);
      all.splice(all.findIndex((other) => sameFinding({ ...other, tag }, it)), 1);
    } catch (err) {
      toastError(err, t("findings.stillIgnored"));
    }
    goingBack.splice(goingBack.indexOf(it), 1);
    if (ctx.signal.aborted) return;
    paint();
    if (goingBack.some((other) => other.tag === tag)) return;
    keepReport(tag);
    await lookAgain([tag], { quietly: true });
    // what it stood on can be gone while the texts are looked through
    if (!ctx.signal.aborted && document.activeElement === document.body) focusIgnored(at, "back");
  };

  // ---------- spelling and grammar ----------

  // Reads the languages one after the other, `texts` of each and not more: that is the number whose cost was
  // said. A text that the model gave no answer for is asked about once more, and costs nothing until then.
  const readAll = async (jobs) => {
    const read = { texts: 0, flawed: 0, credits: 0, silent: 0, stopped: false, error: null };
    await run({ say: t("checks.reading"), still: t("checks.stillReading"), total: sum(jobs, (job) => job.texts) }, async ({ going, step, wait }) => {
      let n = 0;
      let left = null;
      const ask = async (body) => {
        const send = () => patiently(() => api(projectPath(slug, "/qa/read"), { method: "POST", body }), { going, onWait: wait });
        let res;
        try {
          res = await send();
        } catch (err) {
          // the model can fail at one page and have an answer when it is asked again
          if (err?.code !== "mt_unavailable" || err.status !== 502 || !going()) throw err;
          res = await send();
        }
        if (!res) return null;
        read.texts += res.read;
        read.flawed += res.data.length;
        read.credits += res.credits_spent || 0;
        if (res.credits && !isMemberProject(project)) left = creditsLeft(res.credits);
        return res;
      };
      const moved = (by) => step((n += by), left === null ? "" : t("checks.creditsLeft", { n: left }));
      try {
        for (const { tag, texts } of jobs) {
          const again = [];
          let rest = texts;
          for (let cursor = null; ; ) {
            const res = await ask({ language: tag, limit: Math.min(MOST_READ, rest), ...(cursor ? { cursor } : {}) });
            if (!res) return void (read.stopped = true);
            again.push(...res.failed_keys);
            rest -= res.read + res.failed_keys.length;
            moved(res.read);
            cursor = res.next_cursor;
            if (!cursor || rest <= 0) break;
          }
          for (const keys of chunks(again, MOST_READ)) {
            const res = await ask({ language: tag, keys });
            if (!res) return void (read.stopped = true);
            read.silent += res.failed_keys.length;
            moved(keys.length);
          }
        }
      } catch (err) {
        read.error = err;
      }
    });
    const early = read.stopped || (read.error && read.texts > 0);
    const says = [
      early ? t("undo.stopped") : "",
      read.texts ? (read.flawed ? t("checks.flawed", { n: read.flawed }) : t("checks.nothing")) : "",
      read.silent ? t("checks.silent", { n: read.silent }) : "",
      read.credits ? t("checks.credits", { n: read.credits }) : "",
    ];
    if (read.texts || !read.error) toast(read.texts ? t("checks.read", { n: read.texts }) : t("checks.readNothing"), { type: read.texts ? "success" : "info", detail: says.filter(Boolean).join(". "), duration: 9000 });
    if (read.error) {
      const m = mtErrorMessage(read.error, t("checks.readFailed"));
      toast(m.title, { type: "error", detail: read.texts ? m.detail.replace(t("ai.unchanged"), t("checks.restNotRead")) : m.detail, error: read.error });
    }
    if (!ctx.signal.aborted && read.texts) await lookAgain(jobs.map((job) => job.tag));
  };

  const openReading = (btn) => {
    if (busy()) return;
    const all = readable();
    const first = all.find((l) => held().includes(l)) || all[0];
    const form = el(html`<form class="asks asks--read" novalidate>
      <h2 class="t-head">${t("checks.spelling")}</h2>
      <div class="asks__in"><div class="deck deck--s" role="group" aria-label="${t("word.languages")}">${all.map((l) => html`<button type="button" class="lang ${langClass(l.tag)}" data-tag="${l.tag}" aria-pressed="${String(l === first)}" aria-label="${tagLabel(l.tag, langName(l))}" data-tip="${langName(l)}">${langShape(l.tag, { own: false })}</button>`)}</div></div>
      <div class="asks__do"><span class="chip chip--big" data-cost aria-live="polite" hidden></span><button type="submit" class="btn btn--primary btn--lg" disabled>${icon("spell-check")}<span data-word>${t("checks.doRead")}</span></button></div>
      ${errorBox({ box: true })}
    </form>`);
    const surface = openSurface(btn, { label: t("checks.spelling"), cls: "reads", signal: ctx.signal, body: form });
    const [yes, cost, oops] = ["[type=submit]", "[data-cost]", ".oops"].map((sel) => form.querySelector(sel));
    // language → { texts, credits } of what nobody has read yet
    const prices = new Map();
    let jobs = [];
    let left = null;
    let turn = 0;
    const count = async () => {
      const mine = ++turn;
      const tags = [...form.querySelectorAll('.lang[aria-pressed="true"]')].map((b) => b.dataset.tag);
      jobs = [];
      yes.disabled = true;
      showErrorBox(oops, null);
      form.setAttribute("aria-busy", "true");
      try {
        for (const tag of tags) {
          if (prices.has(tag)) continue;
          const res = await patiently(() => api(projectPath(slug, "/qa/read"), { method: "POST", body: { language: tag, dry_run: true }, signal: surface.signal }), { going: () => !surface.signal.aborted });
          if (!res) return;
          prices.set(tag, { texts: res.texts, credits: res.credits });
        }
      } catch (err) {
        if (mine !== turn || surface.signal.aborted) return;
        form.removeAttribute("aria-busy");
        const m = mtErrorMessage(err);
        showErrorBox(oops, err.status === 502 || err.status === 503 ? m.title : err);
        return;
      }
      if (mine !== turn || surface.signal.aborted) return;
      form.removeAttribute("aria-busy");
      jobs = tags.map((tag) => ({ tag, ...prices.get(tag) })).filter((job) => job.texts);
      const texts = sum(jobs, (job) => job.texts);
      const credits = jobs.some((job) => job.credits !== null) ? sum(jobs, (job) => job.credits || 0) : null;
      yes.disabled = !texts;
      yes.querySelector("[data-word]").textContent = texts ? t("checks.doReadTexts", { n: texts }) : tags.length ? t("checks.allRead") : t("checks.doRead");
      cost.hidden = !texts || credits === null;
      const short = left !== null && credits !== null && credits > left;
      cost.classList.toggle("chip--warn", short);
      cost.textContent = credits === null ? "" : short ? t("checks.creditsShort", { n: credits, left }) : t("checks.credits", { n: credits });
      surface.place();
    };
    form.addEventListener("click", (e) => {
      const lang = e.target.closest(".lang");
      if (!lang) return;
      lang.setAttribute("aria-pressed", String(lang.getAttribute("aria-pressed") !== "true"));
      count();
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (yes.disabled || !jobs.length) return;
      const now = jobs;
      surface.close();
      readAll(now);
    });
    form.querySelector(".lang").focus({ preventScroll: true });
    // whether there are enough of them is for the owner to know, whose credits they are
    Promise.resolve(isMemberProject(project) ? null : getAuthConfig())
      .then((config) => (config?.billing ? getBilling({ force: true }) : null))
      .then((billing) => billing && (left = creditsLeft(billing.credits)))
      .catch(() => {})
      .then(count);
  };

  // ---------- presses ----------

  ctx.root.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest?.("button");
      if (!btn || btn.disabled) return;
      if (btn.dataset.tag && btn.closest("[data-deck]")) return hold(btn.dataset.tag);
      switch (btn.dataset.do) {
        case "languages":
          return languageMenuOf(btn);
        case "read":
          return openReading(btn);
        case "fix":
          return fixAll(kinds.find((kind) => kind.id === btn.closest("[data-kind]").dataset.kind));
        case "others":
          return othersOf(btn, kinds.find((kind) => kind.id === btn.closest("[data-kind]").dataset.kind));
        case "again":
          look();
          return paint();
        case "ignored":
          showsIgnored = !showsIgnored;
          moving(paintIgnored);
          return $('[data-do="ignored"]').focus({ preventScroll: true });
        case "back":
          return bringBack(btn);
        default:
      }
    },
    { signal: ctx.signal },
  );
  ctx.refresh = () => lookAgain(languages.map((l) => l.tag));

  ctx.renew = async () => {
    const now = await openProject(ctx, "/stats");
    // what runs here ends with a look at what is true then
    if (!now || bar.running) return true;
    const next = languagesOf(...now);
    if (!isSameProject(project, now[0]) || next.map((l) => l.tag).join() !== languages.map((l) => l.tag).join()) return false;
    languages = next;
    return true;
  };

  // The first look belongs to drawing the page: what app.js does after that would ask for some of it again. With
  // something on show it goes on behind the page.
  const isKnown = held().some((l) => isWhole(l.tag));
  paint();
  const looking = look();
  if (!isKnown) await looking;
}
