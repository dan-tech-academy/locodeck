// The memory of an account: translations from other tools, which stand beside the strings of every project of
// its owner. They come in as TMX files, are found and deleted here, and everything that the memory has goes out
// as one file. The texts of the projects are in the memory by themselves, and not in this list.
import { api, apiText, enc } from "../api.js";
import { said } from "../errors.js";
import { rich, t } from "../i18n.js";
import { setQuery } from "../router.js";
import { listProjects, takenBack } from "../session.js";
import { isKept, isSince, patch, read } from "../store.js";
import { send as sendBehind } from "../writes.js";
import { ownedProjects } from "../team.js";
import { debounce, downloadText, el, esc, fmtNumber, html, setHtml, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, tagLabel, wave } from "../ui/look.js";
import { flip, leave, settle } from "../ui/motion.js";
import { openMenu } from "../ui/menu.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, emptyState, errorBox, errorState, isAsking, pageBar, setBusy, share, showErrorBox, sure, unask } from "../ui/widgets.js";
import { chooser, chosenBar, paintTopBox, pickBox, topBox } from "./choose.js";
import { textOf } from "./file-in.js";
import { languageName, patiently } from "./shared.js";
import { messageBack } from "./undo.js";

const PAGE = 50;
// what one request lists, and what it deletes
const MOST_LISTED = 200;
const MOST_DELETED = 500;
// what one file may hold: the server takes 10,000 translations and 10 MB
const MOST_IN_FILE = 5000;
const MOST_CHARS = 4_000_000;

const markOf = (tag) => html`<i class="may__in ${langClass(tag)}" data-tip="${tagLabel(tag, languageName(tag))}">${tag}</i>`;
const rowMarkup = (it) => html`<li class="memo" data-id="${it.id}">
  ${pickBox({ on: false, label: it.source, attrs: html`data-pick` })}
  <p class="memo__from">${markOf(it.source_language)}<span lang="${it.source_language}" dir="auto">${it.source}</span></p>
  <p class="memo__text">${markOf(it.language)}<b lang="${it.language}" dir="auto">${it.text}</b></p>
  <p class="memo__file t-label"><span>${it.file}</span><span>${timeAgo(it.updated_at)}</span></p>
</li>`;

// ---------- entries as a file ----------

const seg = (tag, text) => `<tuv xml:lang="${esc(tag)}"><seg>${esc(text).replace(/\r/g, "&#13;")}</seg></tuv>`;

/**
 * Entries as TMX files that POST /v1/memory/import takes, each under the name of the file they came from, so
 * that what was deleted can come back as it was.
 */
export function filesOf(entries) {
  const files = [];
  const open = new Map();
  for (const it of entries) {
    const unit = `<tu srclang="${esc(it.source_language)}" changedate="${it.updated_at.replace(/\.\d+|[-:]/g, "")}">${seg(it.source_language, it.source)}${seg(it.language, it.text)}</tu>`;
    let file = open.get(it.file);
    if (!file || file.units.length === MOST_IN_FILE || file.chars + unit.length > MOST_CHARS) {
      file = { name: it.file, units: [], chars: 0 };
      open.set(it.file, file);
      files.push(file);
    }
    file.units.push(unit);
    file.chars += unit.length;
  }
  return files.map(({ name, units }) => ({
    name,
    count: units.length,
    data: `<?xml version="1.0" encoding="UTF-8"?><tmx version="1.4"><header creationtool="locodeck" creationtoolversion="1" segtype="block" o-tmf="locodeck" adminlang="en" srclang="*all*" datatype="plaintext"/><body>${units.join("")}</body></tmx>`,
  }));
}

const bring = (body, going = () => true) => patiently(() => api("/v1/memory/import", { method: "POST", body }), { going });

const listPath = (q, limit, from = "") => `/v1/memory?limit=${limit}${q ? `&search=${enc(q)}` : ""}${from ? `&cursor=${enc(from)}` : ""}`;
// how many there are in all, which a list that is searched does not say
const COUNT = "/v1/memory?limit=1";
const askedIn = (query) => (query.get("q") || "").trim();

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = ({ query }) => [listPath(askedIn(query), PAGE), ...(askedIn(query) ? [COUNT] : [])];

export async function render(ctx) {
  let q = askedIn(ctx.query);
  ctx.setTitle(t("shell.memory"));
  setHtml(ctx.root, html`${pageBar({ title: t("shell.memory") })}<div class="texts"><ul class="bin" aria-hidden="true">${Array.from({ length: 5 }, () => html`<li class="memo bone"></li>`)}</ul></div>`);
  const listPaths = () => {
    const held = q;
    return (limit, from) => listPath(held, limit, from);
  };
  // the one that the list on the page was read with: the rest of it is read the same way, whatever is typed
  let path = listPaths();
  let first;
  let whole;
  try {
    [first, whole] = await Promise.all(needs(ctx).map((it) => read(it, { signal: ctx.signal })));
  } catch (err) {
    if (!ctx.signal.aborted) setHtml(ctx.root, html`${pageBar({ title: t("shell.memory") })}${errorState(err)}`);
    return;
  }

  let items = [];
  let cursor = null;
  // how many the search finds, and how many there are of how many an account may have
  let total = 0;
  let known = (whole || first).total;
  const { max } = first;
  const lines = new Map();
  // the ones that are being deleted: off the page, and there again when that fails
  const leaving = new Set();
  const here = () => items.filter((it) => !leaving.has(it.id));
  const choice = chooser({ idOf: (it) => it.id, shown: here });

  setHtml(
    ctx.root,
    html`${pageBar({
      title: t("shell.memory"),
      before: html`<span class="chip chip--big" data-full></span>`,
      actions: html`<button type="button" class="btn btn--lg" data-out aria-haspopup="menu" aria-expanded="false" aria-label="${t("memory.saveAs")}">${icon("download")}<span>${t("memory.saveAs")}</span></button><button type="button" class="btn btn--primary btn--lg" data-choose>${icon("upload")}<span>${t("memory.import")}</span></button>`,
    })}
    <input type="file" class="sr-only" tabindex="-1" aria-hidden="true" accept=".tmx,application/x-tmx+xml" multiple data-files />
    <div class="texts" data-page>
      <div data-result></div>
      <div class="tools">${topBox}<label class="search">${icon("search")}<input type="search" name="q" value="${q}" placeholder="${t("menu.search")}" aria-label="${t("memory.search")}" maxlength="500" autocomplete="off" autocapitalize="off" spellcheck="false" /><span class="spinner" data-loading hidden></span><span class="search__hits num" data-hits></span></label></div>
      <ul class="bin" aria-label="${t("memory.list")}"></ul>
      <div data-dock></div>
      <div data-none></div>
      <div data-more hidden><button type="button" class="btn btn--lg btn--wide" data-next>${t("do.more")}</button></div>
    </div>`,
  );
  const $ = (sel) => ctx.root.querySelector(sel);
  const list = $(".bin");
  const search = $(".search input");
  const chooseBtn = $(".bar [data-choose]");

  // ---------- what is on the page ----------

  const paintChoice = () => {
    for (const it of here()) lines.get(it.id).querySelector("[data-pick]").setAttribute("aria-checked", String(choice.has(it)));
    paintTopBox($('[data-action="pick-shown"]'), choice, here().length);
    bar.paint({ size: choice.size, everything: choice.everything, total: cursor && choice.state === "all" ? total - leaving.size : 0 });
  };
  // What is deleted, brought back or read in comes and goes line by line.
  const paint = () => flip(() => list.children, place);
  const place = () => {
    const now = here();
    const all = known - leaving.size;
    const keep = new Set(now.map((it) => it.id));
    for (const [id, line] of lines) {
      if (keep.has(id)) continue;
      line.remove();
      lines.delete(id);
    }
    now.forEach((it, i) => {
      if (!lines.has(it.id)) lines.set(it.id, el(rowMarkup(it)));
      if (list.children[i] !== lines.get(it.id)) list.insertBefore(lines.get(it.id), list.children[i] || null);
    });
    list.hidden = !now.length;
    $(".tools").hidden = !now.length && !q;
    $("[data-hits]").textContent = fmtNumber(total - leaving.size);
    const full = $("[data-full]");
    full.hidden = !all;
    setHtml(full, html`<span class="shape s-cookie12 ${all < max * 0.9 ? "l-mint" : "l-coral"}" aria-hidden="true">${wave(share(all, max), "s")}</span><span>${rich("memory.full", { n: all, max, b: (words) => html`<b class="num">${words}</b>` })}</span>`);
    const more = $("[data-more]");
    more.hidden = !cursor;
    ending.unobserve(more);
    if (cursor) ending.observe(more);
    const none = $("[data-none]");
    if (now.length) setHtml(none, "");
    else if (q) setHtml(none, emptyState({ icon: "search", shape: "cookie12", palette: "violet", title: t("menu.none"), actions: html`<button type="button" class="btn btn--lang btn--lg" data-all>${t("do.showAll")}</button>` }));
    else setHtml(none, emptyState({ icon: "library", shape: "cookie12", palette: "amber", title: t("memory.empty.title"), text: t("memory.empty.text"), actions: html`<button type="button" class="btn btn--lang btn--lg" data-choose>${icon("upload")}<span>${t("memory.choose")}</span></button>` }));
    paintChoice();
  };

  let listing = null;
  ctx.signal.addEventListener("abort", () => listing?.abort(), { once: true });
  const load = async (how = "new") => {
    listing?.abort();
    const request = new AbortController();
    listing = request;
    const want = how === "again" ? Math.max(PAGE, items.length) : PAGE;
    const reads = how === "more" ? path : listPaths();
    const start = reads(PAGE);
    const got = [];
    let next = how === "more" ? cursor : "";
    let count = how === "more" ? total : null;
    // a list that was read before is there while it is read again
    let shown = false;
    $("[data-loading]").hidden = false;
    try {
      if (how === "new" && isKept(start)) {
        const { data, total: n, next_cursor: rest } = await read(start, { signal: request.signal });
        [total, path, shown] = [n, reads, true];
        take(data, rest, how);
      }
      do {
        const at = reads(Math.min(MOST_LISTED, Math.max(PAGE, want - got.length)), next);
        const page = await patiently(() => (at === start ? read(at, { signal: request.signal, fresh: true }) : api(at, { signal: request.signal })), { going: () => !request.signal.aborted });
        if (!page) return;
        got.push(...page.data);
        next = page.next_cursor;
        count ??= page.total;
      } while (next && got.length < want);
    } catch (err) {
      if (request.signal.aborted) return;
      listing = null;
      $("[data-loading]").hidden = true;
      if (how !== "new" || shown) {
        toastError(err, t("oops.load"));
        return;
      }
      [items, cursor, total] = [[], null, 0];
      choice.clear();
      paint();
      setHtml($("[data-none]"), errorState(err));
      return;
    }
    listing = null;
    $("[data-loading]").hidden = true;
    total = count;
    if (!q && how !== "more") known = count;
    path = reads;
    // everything was chosen in the list before this one
    if (how === "new" && choice.everything) choice.clear();
    take(how === "more" ? [...items, ...got] : got, next, how);
    if (how === "new") announce(t("memory.found", { n: total }));
  };
  const take = (now, next, how) => {
    const seen = new Set();
    items = now.filter((it) => !seen.has(it.id) && seen.add(it.id));
    cursor = next;
    choice.keep();
    choice.recount(total);
    // another search is another list, and the rest of a long one only follows
    if (how === "again") paint();
    else place();
  };
  const ending = new IntersectionObserver((seen) => seen.some((x) => x.isIntersecting) && cursor && !listing && load("more"), { rootMargin: "800px" });
  ctx.signal.addEventListener("abort", () => ending.disconnect(), { once: true });
  const reload = async () => {
    if (q) known = (await read(COUNT, { signal: ctx.signal, fresh: !isSince(COUNT, ctx.since) }).catch(() => ({ total: known }))).total;
    if (!ctx.signal.aborted) await load("again");
  };

  // ---------- deleting ----------

  const bar = chosenBar({
    label: t("memory.chosen"),
    signal: ctx.signal,
    acts: html`<button type="button" class="act" data-do="drop">${icon("trash")}<span>${t("do.delete")}</span></button>`,
    onOver: () => {
      choice.clear();
      paintChoice();
      if (document.activeElement === document.body) $('[data-action="pick-shown"]').focus({ preventScroll: true });
    },
    onEverything: () => {
      choice.takeEverything(total);
      announce(t("choose.saidAll", { n: total }));
      paintChoice();
    },
  });
  $("[data-dock]").replaceWith(bar.el);

  // `still` is what to say to somebody who starts something else before this is done
  let still = "";
  const run = ({ still: words, ...how }, job) => {
    still = words;
    return bar.run(how, job);
  };

  // What was deleted goes back in as files, also when the page is left meanwhile.
  const bringBack = async (entries) => {
    let back = 0;
    try {
      const files = filesOf(entries);
      const send = async ({ step }) => {
        let done = 0;
        for (const { name, data, count } of files) {
          const res = await bring({ name, data, conflict: "keep" });
          back += res.added;
          step((done += count));
        }
      };
      await (ctx.signal.aborted || bar.running ? send({ step() {} }) : run({ say: t("memory.takingBack"), still: t("undo.stillRunning"), total: entries.length, stop: false, back: true }, send));
      toast(t("memory.back", { n: back }));
    } finally {
      await takenBack("");
    }
  };

  // The chosen ones are deleted at once and can be taken back. All that a search finds is read first, which
  // makes them the ones whose number was shown.
  const drop = async () => {
    // what is not on the page has to be read first
    if (!(choice.everything && cursor)) return dropShown();
    const { turn } = choice;
    const at = Math.max(0, items.findIndex((it) => choice.has(it)));
    const chosen = [...items];
    const [reads, from, most] = [path, cursor, choice.size];
    const gone = [];
    let error = null;
    let ended = false;
    await run({ say: t("doing.deleting"), still: t("bulk.still.delete"), total: most }, async ({ going, step, wait }) => {
      try {
        for (let next = from; next && chosen.length < most; ) {
          const page = await patiently(() => api(reads(MOST_LISTED, next), { signal: ctx.signal }), { going, onWait: wait });
          if (!page) return;
          chosen.push(...page.data);
          next = page.next_cursor;
        }
        const those = chosen.slice(0, most);
        for (let i = 0; i < those.length; i += MOST_DELETED) {
          const part = those.slice(i, i + MOST_DELETED);
          const res = await patiently(() => api("/v1/memory", { method: "DELETE", body: { ids: part.map((it) => it.id) } }), { going, onWait: wait });
          if (!res) return;
          gone.push(...part);
          step(i + part.length, "", those.length);
        }
        ended = true;
      } catch (err) {
        error = err;
      }
    });
    say(gone, { ended, error });
    if (ended && choice.turn === turn) choice.clear();
    await after(at);
  };
  const say = (gone, { ended, error }) => {
    if (error && !gone.length) toastError(error, t("oops.delete"));
    else if (gone.length) {
      messageBack(t("memory.deleted", { n: gone.length }), {
        detail: ended ? "" : error ? t("memory.thenStopped", { why: error.message }) : t("memory.stopped"),
        failed: t("memory.notAllBack"),
        back: () => bringBack(gone),
      });
    }
  };
  // The ones on the page leave it at once, and those that are still there after all come back to their place.
  const dropShown = async () => {
    const chosen = here().filter((it) => choice.has(it));
    const at = here().indexOf(chosen[0]);
    for (const it of chosen) leaving.add(it.id);
    choice.clear();
    paint();
    focusAt(at);
    const gone = [];
    let error = null;
    await sendBehind("memory", async () => {
      for (let i = 0; i < chosen.length; i += MOST_DELETED) {
        const part = chosen.slice(i, i + MOST_DELETED);
        const res = await patiently(() => api("/v1/memory", { method: "DELETE", body: { ids: part.map((it) => it.id) } }), { going: () => true });
        if (!res) return;
        gone.push(...part);
      }
    }).catch((err) => (error = err));
    const ids = new Set(gone.map((it) => it.id));
    for (const start of new Set([path(PAGE), listPath("", PAGE)])) patch(start, (kept) => ({ ...kept, total: kept.total - ids.size, data: kept.data.filter((it) => !ids.has(it.id)) }), null, ctx);
    for (const it of chosen) leaving.delete(it.id);
    items = items.filter((it) => !ids.has(it.id));
    [total, known] = [total - ids.size, known - ids.size];
    if (!ctx.signal.aborted) paint();
    say(gone, { ended: !error, error });
    if (!ctx.signal.aborted && !leaving.size) await reload();
  };
  const after = async (at) => {
    if (ctx.signal.aborted) return;
    await reload();
    if (!ctx.signal.aborted) focusAt(at);
  };
  const focusAt = (at) => {
    if (document.activeElement !== document.body) return;
    (list.children[Math.min(at, list.children.length - 1)]?.querySelector("[data-pick]") || $("[data-none] button") || chooseBtn).focus({ preventScroll: true });
  };
  // Everything at once cannot be taken back, so it asks. The number is counted for the question and once more
  // on the press: when others came in meanwhile it asks again.
  let asked = 0;
  const dropAll = async (btn) => {
    const yes = isAsking(btn);
    if (yes && !sure(btn)) return;
    setBusy(btn, true);
    let now;
    try {
      now = (await api("/v1/memory?limit=1", { signal: ctx.signal })).total;
    } catch (err) {
      setBusy(btn, false);
      if (!ctx.signal.aborted) toastError(err, t("memory.notCounted"));
      return;
    }
    if (!yes || now !== asked) {
      setBusy(btn, false);
      if (!choice.everything || q) return;
      asked = now;
      sure(btn, t("memory.deleteAll"), t("memory.deleteAsk", { n: now }));
      return;
    }
    try {
      const { deleted } = await api("/v1/memory", { method: "DELETE", body: { all: true } });
      toast(t("memory.deleted", { n: deleted }));
      choice.clear();
    } catch (err) {
      if (!ctx.signal.aborted) toastError(err, t("oops.delete"));
    }
    setBusy(btn, false);
    await after(0);
  };

  // ---------- files in ----------

  let sending = false;
  const figure = (n, name) => html`<div><dt>${name}</dt><dd class="num">${fmtNumber(n)}</dd></div>`;
  // the server says it of one translation
  const MANY = { is: "are", has: "have", names: "name", stands: "stand" };
  const says = (n, reason) => (n === 1 || said(reason) !== reason ? said(reason) : reason.replace(/^\w+/, (verb) => MANY[verb] || verb));
  const paintResult = (sum, files) => {
    const slot = $("[data-result]");
    const names = files.length === 1 ? files[0].name : t("memory.files", { n: files.length });
    setHtml(
      slot,
      html`<section class="tile tile--lang ${sum.error ? "l-coral" : "l-mint"} brought in" aria-label="${t("do.import")}">
        <div class="set__head"><h2 class="t-head" tabindex="-1">${names}</h2><button type="button" class="btn btn--text btn--icon" data-shut aria-label="${t("do.close")}">${icon("x")}</button></div>
        ${sum.files ? html`<dl class="tally">${figure(sum.added, t("files.tally.new"))}${sum.replaced ? figure(sum.replaced, t("files.tally.changed")) : ""}${sum.kept ? figure(sum.kept, t("memory.kept")) : ""}</dl>` : ""}
        ${sum.unread.size || sum.unformatted ? html`<ul class="brought__out">${[...sum.unread].map(([reason, n]) => html`<li><b class="num">${fmtNumber(n)}</b> ${says(n, reason)}</li>`)}${sum.unformatted ? html`<li>${rich("memory.unformatted", { n: sum.unformatted, b: (words) => html`<b class="num">${words}</b>` })}</li>` : ""}</ul>` : ""}
        ${errorBox({ box: true })}
        ${sum.kept && !sum.replaces && !sum.error ? html`<button type="button" class="btn btn--lang btn--lg" data-replace>${t("memory.replace", { n: files.length })}</button>` : ""}
      </section>`,
    );
    if (sum.error) showErrorBox(slot.querySelector(".oops"), sum.error);
    slot.querySelector("[data-replace]")?.addEventListener("click", (e) => send(files, { conflict: "replace", btn: e.currentTarget }));
    slot.querySelector("[data-shut]").addEventListener("click", () => {
      settle(() => list.children, () => leave(slot.firstElementChild, "shrink"));
      chooseBtn.focus({ preventScroll: true });
    });
    slot.querySelector("h2").focus({ preventScroll: true });
    slot.scrollIntoView({ block: "nearest" });
  };
  const send = async (files, { conflict = "keep", btn = chooseBtn } = {}) => {
    if (sending || !files.length) return;
    if (bar.running) return void toast(still, { type: "info" });
    sending = true;
    const sum = { files: 0, added: 0, replaced: 0, kept: 0, unread: new Map(), unformatted: 0, replaces: conflict === "replace", error: null };
    setBusy(btn, true, t("doing.importing"));
    try {
      for (const file of files) {
        if (files.length > 1) setBusy(btn, true, t("memory.importing", { n: files.indexOf(file) + 1, all: files.length }));
        try {
          const res = await bring({ name: file.name.slice(0, 200), data: await textOf(file), conflict }, () => !ctx.signal.aborted);
          if (!res) return;
          sum.files += 1;
          for (const n of ["added", "replaced", "kept", "unformatted"]) sum[n] += res[n];
          for (const { reason, count } of res.unread) sum.unread.set(reason, (sum.unread.get(reason) || 0) + count);
        } catch (err) {
          // the ones before it are in
          sum.error = files.length > 1 && !err.told ? Object.assign(new Error(`${file.name}: ${err.message}`), { status: err.status, code: err.code, details: err.details }) : err;
          break;
        }
      }
    } finally {
      sending = false;
      setBusy(btn, false);
    }
    if (ctx.signal.aborted) return;
    paintResult(sum, files);
    if (sum.added || sum.replaced) await reload();
  };
  const files = $("[data-files]");
  files.addEventListener("change", () => {
    send([...files.files]);
    files.value = "";
  });
  const page = $("[data-page]");
  const over = (on) => (e) => {
    if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
    e.preventDefault();
    page.classList.toggle("is-over", on);
  };
  ctx.root.addEventListener("dragenter", over(true), { signal: ctx.signal });
  ctx.root.addEventListener("dragover", over(true), { signal: ctx.signal });
  ctx.root.addEventListener("dragleave", (e) => ctx.root.contains(e.relatedTarget) || over(false)(e), { signal: ctx.signal });
  ctx.root.addEventListener("drop", (e) => {
    over(false)(e);
    send([...(e.dataTransfer?.files || [])]);
  }, { signal: ctx.signal });

  // ---------- a file out ----------

  const save = async (btn, project = null) => {
    setBusy(btn, true, t("doing.saving"));
    try {
      const text = await apiText(`/v1/memory/export${project ? `?project=${enc(project.slug)}` : ""}`, { signal: ctx.signal });
      const n = text.match(/<tu[\s>]/g)?.length || 0;
      if (!n) return void toast(t("memory.noneApproved"), { type: "info", detail: project ? project.name : "" });
      const name = `${project ? project.slug : "memory"}.tmx`;
      downloadText(text, name, "application/x-tmx+xml");
      toast(name, { detail: t("memory.saved", { n }) });
    } catch (err) {
      if (!ctx.signal.aborted) toastError(err, t("oops.save"));
    } finally {
      setBusy(btn, false);
    }
  };
  const openOut = async (btn) => {
    let projects;
    try {
      projects = ownedProjects(await listProjects());
    } catch (err) {
      if (!ctx.signal.aborted) toastError(err);
      return;
    }
    if (ctx.signal.aborted) return;
    openMenu(btn, {
      align: "end",
      label: t("memory.what"),
      search: projects.length > 8,
      searchPlaceholder: t("word.name"),
      items: [
        { label: t("memory.everything"), icon: "library", onSelect: () => save(btn) },
        ...projects.map((p) => ({ label: p.name, icon: "deck", keywords: p.slug, onSelect: () => save(btn, p) })),
      ],
    });
  };

  // ---------- presses and keys ----------

  const find = (value) => {
    if (value === q) return;
    q = value;
    unask(bar.el.querySelector('[data-do="drop"]'));
    setQuery({ q });
    choice.clear();
    load("new");
  };
  const searchSoon = debounce(() => ctx.signal.aborted || find(search.value.trim()), 200);
  search.addEventListener("input", searchSoon);
  search.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !search.value) return;
    e.preventDefault();
    search.value = "";
    searchSoon();
  });
  const choose = (btn, range) => {
    choice.press(items.find((it) => it.id === btn.closest("[data-id]").dataset.id), range);
    paintChoice();
    if (range) announce(t("choose.said", { n: choice.size }));
  };
  list.addEventListener("mousedown", (e) => e.shiftKey && e.target.closest("[data-pick]") && e.preventDefault());
  list.addEventListener("keydown", (e) => {
    const box = e.target.closest("[data-pick]");
    if (!box) return;
    if (e.key === " " && e.shiftKey) {
      e.preventDefault();
      choose(box, true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const line = box.closest(".memo");
      (e.key === "ArrowDown" ? line.nextElementSibling : line.previousElementSibling)?.querySelector("[data-pick]").focus();
    }
  });
  ctx.root.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest?.("button");
      if (!btn || btn.disabled) return;
      if ("pick" in btn.dataset) choose(btn, e.shiftKey);
      else if (btn.dataset.action === "pick-shown") {
        choice.flipShown();
        paintChoice();
        announce(choice.size ? t("choose.said", { n: choice.size }) : t("choose.saidNone"));
      } else if ("choose" in btn.dataset) files.click();
      else if ("out" in btn.dataset) openOut(btn);
      else if ("next" in btn.dataset) load("more");
      else if ("all" in btn.dataset) {
        search.value = "";
        find("");
        search.focus({ preventScroll: true });
      } else if (btn.dataset.do === "drop" && !bar.running) {
        if (choice.everything && !q) dropAll(btn);
        else drop();
      }
    },
    { signal: ctx.signal },
  );

  ctx.refresh = () => reload();
  ctx.renew = async () => {
    // what is on its way, or being deleted, ends with a list of its own
    if (listing || bar.running) return;
    const [start, whole] = needs(ctx);
    if (start !== path(PAGE) || items.length > PAGE) return reload();
    const now = await read(start, { signal: ctx.signal });
    known = whole ? (await read(whole, { signal: ctx.signal })).total : now.total;
    if (listing || bar.running) return;
    total = now.total;
    take(now.data, now.next_cursor);
  };

  total = first.total;
  take(first.data, first.next_cursor);
}
