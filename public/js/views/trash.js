// The trash of a project: every string that was deleted in the last 30 days, with its translations. The
// water beside it sinks as its days run out. It comes back in full, or goes for good.
import { api, enc, projectPath } from "../api.js";
import { t } from "../i18n.js";
import { setQuery } from "../router.js";
import { may } from "../rights.js";
import { invalidateProject, projectNeeds } from "../session.js";
import { isKept, isWrong, patch, read } from "../store.js";
import { send } from "../writes.js";
import { debounce, el, fmtDay, fmtNumber, html, parseDate, raw, setHtml, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass } from "../ui/look.js";
import { flip } from "../ui/motion.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, emptyState, errorState, isAsking, pageBar, setBusy, sure, unask } from "../ui/widgets.js";
import { chooser, chosenBar, paintTopBox, pickBox, topBox } from "./choose.js";
import { langName, notStored, openProject, patiently } from "./shared.js";
import { KEPT_DAYS, byWhom, daysLeft, saysRenamed } from "./undo.js";

const PAGE = 50;
// what one request takes
const MOST = 500;
const MOST_LISTED = 200;
const DAY = 86_400_000;
// marks of languages that a row has room for
const MARKS = 6;

const daysOf = (item) => Math.max(0, Math.min(KEPT_DAYS, Math.ceil((parseDate(item.deletes_at).getTime() - Date.now()) / DAY)));

function rowMarkup(item, { edits }) {
  const days = daysOf(item);
  const tags = item.languages.length > MARKS ? item.languages.slice(0, MARKS - 1) : item.languages;
  return html`<li class="gone" data-id="${item.id}">
    ${edits ? pickBox({ on: false, label: item.key, attrs: raw("data-pick") }) : ""}
    ${daysLeft(days, t("trash.until", { day: fmtDay(item.deletes_at) }))}
    <div class="gone__say">
      <span class="src__key">${item.namespace === "default" ? "" : html`<span class="src__ns">${item.namespace}</span>`}<span>${item.key}</span></span>
      <b class="gone__text" dir="auto">${item.base_text || html`<span class="muted">${t("trash.noText")}</span>`}</b>
      ${item.tags.length ? html`<span class="tags">${item.tags.map((tag) => html`<span class="tag"><span class="truncate">${tag}</span></span>`)}</span>` : ""}
    </div>
    <p class="gone__who t-label"><span>${byWhom(item.by)}, ${timeAgo(item.deleted_at)}</span>
      <span class="did__in">${tags.map((tag) => html`<i class="may__in ${langClass(tag)}" data-tip="${langName({ tag })}">${tag}</i>`)}${item.languages.length > tags.length ? html`<i class="may__in l-off">+${item.languages.length - tags.length}</i>` : ""}</span></p>
    ${edits ? html`<button type="button" class="btn" data-restore aria-label="${t("trash.restoreIt", { key: item.key })}">${icon("undo")}<span>${t("do.restore")}</span></button>` : ""}
  </li>`;
}

const trashOf = (q, limit, from = "") => `/trash?limit=${limit}${q ? `&search=${enc(q)}` : ""}${from ? `&cursor=${enc(from)}` : ""}`;
const searched = (query) => (query.get("q") || "").trim();

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = ({ params, query }) => projectNeeds(params.slug, trashOf(searched(query), PAGE));

export async function render(ctx) {
  const { slug } = ctx.params;
  let q = searched(ctx.query);
  ctx.setTitle(t("trash.title"));
  // what is kept is there before anybody sees this
  if (!isKept(projectPath(slug, trashOf(q, PAGE)))) setHtml(ctx.root, html`${pageBar({ title: t("trash.title") })}<div class="texts"><ul class="bin" aria-hidden="true">${Array.from({ length: 5 }, () => html`<li class="gone bone"></li>`)}</ul></div>`);
  // what reads the list with the search of now
  const listPaths = () => {
    const held = q;
    return (limit, from) => projectPath(slug, trashOf(held, limit, from));
  };
  // the one that the list on the page was read with: the rest of it is read the same way, whatever is typed
  let path = listPaths();
  const loaded = await openProject(ctx, trashOf(q, PAGE));
  if (!loaded) return;
  const [project, first] = loaded;
  const edits = may(project.access, "edit");
  const manages = may(project.access, "manage");
  ctx.setTitle(t("trash.title"), project.name);

  let items = [];
  // where the rest of the list begins: everything after it was deleted before what is on the page
  let cursor = null;
  // how many there were when the page was read
  let total = 0;
  const lines = new Map();
  const choice = chooser({ idOf: (item) => item.id, shown: () => items });

  setHtml(
    ctx.root,
    html`${pageBar({ title: t("trash.title"), actions: manages ? html`<button type="button" class="btn btn--bad btn--lg" data-empty hidden>${icon("trash")}<span>${t("trash.empty")}</span></button>` : "" })}
    <div class="texts">
      <div class="tools">${edits ? topBox : ""}<label class="search">${icon("search")}<input type="search" name="q" value="${q}" placeholder="${t("menu.search")}" aria-label="${t("trash.search")}" maxlength="500" autocomplete="off" autocapitalize="off" spellcheck="false" /><span class="spinner" data-loading hidden></span><span class="search__hits num" data-hits></span></label></div>
      <ul class="bin" aria-label="${t("trash.list")}"></ul>
      <div data-dock></div>
      <div data-none></div>
      <div data-more hidden><button type="button" class="btn btn--lg btn--wide" data-next>${t("do.more")}</button></div>
    </div>`,
  );
  const $ = (sel) => ctx.root.querySelector(sel);
  const list = $(".bin");
  const search = $(".search input");

  // ---------- what is on the page ----------

  const paintChoice = () => {
    if (!edits) return;
    for (const item of items) lines.get(item.id).querySelector("[data-pick]").setAttribute("aria-checked", String(choice.has(item)));
    paintTopBox($('[data-action="pick-shown"]'), choice, items.length);
    bar.paint({ size: choice.size, everything: choice.everything, total: cursor && choice.state === "all" ? total : 0 });
  };
  const paint = () => {
    const keep = new Set(items.map((item) => item.id));
    for (const [id, line] of lines) {
      if (keep.has(id)) continue;
      line.remove();
      lines.delete(id);
    }
    for (const item of items) {
      if (!lines.has(item.id)) lines.set(item.id, el(rowMarkup(item, { edits })));
      const line = lines.get(item.id);
      if (list.children[items.indexOf(item)] !== line) list.insertBefore(line, list.children[items.indexOf(item)] || null);
    }
    list.hidden = !items.length;
    $(".tools").hidden = !items.length && !q;
    $("[data-hits]").textContent = fmtNumber(total);
    const empty = $("[data-empty]");
    if (empty) empty.hidden = !total || Boolean(q);
    const more = $("[data-more]");
    more.hidden = !cursor;
    ending.unobserve(more);
    if (cursor) ending.observe(more);
    if (items.length) setHtml($("[data-none]"), "");
    else if (q) setHtml($("[data-none]"), emptyState({ icon: "search", shape: "cookie12", palette: "violet", title: t("menu.none"), actions: html`<button type="button" class="btn btn--lang btn--lg" data-all>${t("do.showAll")}</button>` }));
    else setHtml($("[data-none]"), emptyState({ icon: "trash", shape: "cookie12", palette: "mint", title: t("trash.nothing"), actions: html`<a class="btn btn--lang btn--lg" href="#/p/${enc(slug)}/translations">${t("word.strings")}</a>` }));
    paintChoice();
  };

  // The strings that were restored one by one, each with how many lists had been asked for when the server had
  // done that: those can still have it.
  const back = new Map();
  let reads = 0;
  // the lists that this page has read
  const lists = new Set([projectPath(slug, trashOf(q, PAGE))]);
  let listing = null;
  // resolves when the list that was asked for last is on the page
  let loading = Promise.resolve();
  ctx.signal.addEventListener("abort", () => listing?.abort(), { once: true });
  const load = (how = "new", { kept = false } = {}) => (loading = readList(how, kept));
  const readList = async (how, kept) => {
    listing?.abort();
    const request = new AbortController();
    listing = request;
    const want = how === "again" ? Math.max(PAGE, items.length) : PAGE;
    const paths = how === "more" ? path : listPaths();
    const mine = ++reads;
    const got = [];
    let next = how === "more" ? cursor : "";
    let count = how === "more" ? total : null;
    $("[data-loading]").hidden = false;
    try {
      let page;
      do {
        const from = paths(Math.min(MOST_LISTED, Math.max(PAGE, want - got.length)), next);
        lists.add(from);
        page = await patiently(() => read(from, { signal: request.signal, fresh: !kept }), { going: () => !request.signal.aborted });
        if (!page) return;
        got.push(...page.data);
        next = page.next_cursor;
        // what comes in while one reads on stands above the list, and is not in it
        count ??= page.total;
      } while (next && got.length < want);
    } catch (err) {
      if (request.signal.aborted) return;
      listing = null;
      $("[data-loading]").hidden = true;
      if (how !== "new") {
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
    const there = got.filter((item) => !(back.get(item.id) >= mine));
    total = count - (how === "more" ? 0 : got.length - there.length);
    path = paths;
    // everything was chosen in the list before this one
    if (how === "new" && choice.everything) choice.clear();
    take(how === "more" ? [...items, ...there] : there, next);
    if (how === "new") announce(t("strings.count", { n: total }));
  };
  const take = (now, next) => {
    const seen = new Set();
    items = now.filter((item) => !seen.has(item.id) && seen.add(item.id));
    cursor = next;
    choice.keep();
    choice.recount(total);
    // the first ones come in with their page
    if (isBegun) flip(() => list.children, paint);
    else paint();
    isBegun = true;
  };
  let isBegun = false;
  const ending = new IntersectionObserver((seen) => seen.some((x) => x.isIntersecting) && cursor && !listing && load("more"), { rootMargin: "800px" });
  ctx.signal.addEventListener("abort", () => ending.disconnect(), { once: true });

  // ---------- back, or gone for good ----------

  const act = (name, does, ic, cls = "") => html`<button type="button" class="act${cls}" data-do="${does}">${icon(ic)}<span>${name}</span></button>`;
  const bar = chosenBar({
    label: t("strings.chosenOnes"),
    signal: ctx.signal,
    acts: html`${act(t("do.restore"), "restore", "undo")}${manages ? act(t("trash.purge"), "purge", "trash") : ""}`,
    onOver: () => {
      choice.clear();
      paintChoice();
      if (document.activeElement === document.body) $('[data-action="pick-shown"]').focus({ preventScroll: true });
    },
    onEverything: () => {
      choice.takeEverything(total);
      announce(t("strings.chosenAll", { n: total }));
      paintChoice();
    },
  });
  $("[data-dock]").replaceWith(bar.el);

  // The chosen strings by id, or all that are in the list, as it is now. Those that are not on the page yet
  // are for `rest` to read, from where the page ends: what comes into the trash later stands before that, and
  // is not among them. `rest` answers null when it was stopped.
  const idsOf = (everything) => {
    const ids = (everything ? items : choice.items).map((item) => item.id);
    if (!everything || !cursor) return { ids, rest: null };
    const [reads, from] = [path, cursor];
    const rest = async ({ going, wait }) => {
      const more = [];
      for (let next = from; next; ) {
        const page = await patiently(() => api(reads(MOST_LISTED, next), { signal: ctx.signal }), { going, onWait: wait });
        if (!page) return null;
        more.push(...page.data.map((item) => item.id));
        next = page.next_cursor;
      }
      return [...ids, ...more];
    };
    return { ids, rest };
  };
  // The page after some of it left. The keyboard goes to what stands there now.
  const after = async (at) => {
    invalidateProject(slug);
    if (ctx.signal.aborted) return;
    await load("again");
    if (ctx.signal.aborted || document.activeElement !== document.body) return;
    const line = list.children[Math.min(at, items.length - 1)];
    (line?.querySelector("[data-restore]") || $("[data-none] :is(a, button)"))?.focus({ preventScroll: true });
  };
  const saysRestored = ({ restored, missing }) => {
    const renamed = restored.filter((r) => r.renamed_from);
    const detail = [saysRenamed(renamed) || (restored.length === 1 ? restored[0].key : ""), missing.length ? t("trash.gone", { n: missing.length }) : ""].filter(Boolean).join(". ");
    toast(restored.length ? t("trash.restored", { n: restored.length }) : t("trash.restoredNothing"), { type: restored.length ? "success" : "info", detail, duration: renamed.length ? 9000 : undefined });
  };

  // `about` is what idsOf() found. When all of it is done nothing is left of the choice, unless somebody
  // chose anew meanwhile; what is left of an action that broke off stays chosen.
  const many = async ({ say, failed }, { ids, rest }, request, done) => {
    const { turn } = choice;
    const at = Math.max(0, items.findIndex((item) => choice.has(item)));
    let error = null;
    let whole = false;
    await bar.run({ say, total: rest ? choice.size : ids.length }, async ({ going, step, wait }) => {
      try {
        const all = rest ? await rest({ going, wait }) : ids;
        if (!all) return;
        for (let i = 0; i < all.length; i += MOST) {
          const part = all.slice(i, i + MOST);
          const res = await patiently(() => request(part), { going, onWait: wait });
          if (!res) return;
          done(res);
          step(i + part.length, "", all.length);
        }
        whole = true;
      } catch (err) {
        error = err;
      }
    });
    if (error) toastError(error, failed);
    if (whole && choice.turn === turn) choice.clear();
    await after(at);
  };
  const restoreMany = async () => {
    const sum = { restored: [], missing: [] };
    await many({ say: t("trash.restoring"), failed: t("trash.restoreFailed") }, idsOf(choice.everything), (ids) => api(projectPath(slug, "/trash/restore"), { method: "POST", body: { ids } }), (res) => {
      sum.restored.push(...res.restored);
      sum.missing.push(...res.missing);
    });
    if (sum.restored.length || sum.missing.length) saysRestored(sum);
  };
  const purge = async (ids) => {
    let deleted = 0;
    await many({ say: t("trash.purging"), failed: t("bulk.failed.delete") }, { ids, rest: null }, (part) => api(projectPath(slug, "/trash"), { method: "DELETE", body: { ids: part } }), (res) => {
      deleted += res.deleted;
    });
    if (deleted) toast(t("trash.purged", { n: deleted }));
  };
  const askNoMore = () => {
    for (const btn of ctx.root.querySelectorAll('[data-empty], [data-do="purge"]')) unask(btn);
  };
  // What is deleted here is gone, so the question names a number, and the strings that made it are the ones
  // that go: they are read before it is asked, however many they are, and nothing is added after that. Each
  // button keeps its own, and only the one that was pressed last asks.
  const counted = new WeakMap();
  let pressed = null;
  const purgeAfterAsking = async (btn, what, everything) => {
    if (bar.running) return;
    if (isAsking(btn)) {
      if (sure(btn)) purge(counted.get(btn));
      return;
    }
    const mine = {};
    pressed = mine;
    askNoMore();
    let { ids, rest } = idsOf(everything);
    if (rest) {
      const [found, { turn }] = [q, choice];
      setBusy(btn, true);
      try {
        ids = await rest({ going: () => !ctx.signal.aborted && pressed === mine && q === found && choice.turn === turn });
      } catch (err) {
        ids = null;
        if (!ctx.signal.aborted) toastError(err, t("trash.countFailed"));
      }
      setBusy(btn, false);
      if (!ids || bar.running || ctx.signal.aborted || pressed !== mine || q !== found || choice.turn !== turn) return;
    }
    counted.set(btn, ids);
    sure(btn, what, t("trash.ask", { n: ids.length }));
  };
  // One that comes back leaves the list at once, and the others stay as they are, chosen or not.
  const restoreOne = async (item) => {
    const at = items.indexOf(item);
    const [before] = items.slice(at - 1, at);
    back.set(item.id, Infinity);
    items = items.filter((other) => other !== item);
    total = Math.max(0, total - 1);
    if (choice.everything) choice.clear();
    choice.keep();
    flip(() => list.children, paint);
    const line = list.children[Math.min(at, items.length - 1)];
    (line?.querySelector("[data-restore]") || $("[data-none] :is(a, button)"))?.focus({ preventScroll: true });
    const sent = send(["trash", slug], () => api(projectPath(slug, "/trash/restore"), { method: "POST", body: { ids: [item.id] } }));
    // the page opens again without it as well, unless the server refuses
    const without = (list) => (list.data.some((it) => it.id === item.id) ? { ...list, total: list.total - 1, data: list.data.filter((it) => it.id !== item.id) } : list);
    for (const list of lists) patch(list, without, sent);
    try {
      saysRestored(await sent);
      back.set(item.id, reads);
    } catch (err) {
      back.delete(item.id);
      notStored(err, t("trash.restoreFailed"), ctx.signal);
      if (ctx.signal.aborted || items.some((other) => other.id === item.id)) return;
      items.splice(items.includes(before) ? items.indexOf(before) + 1 : Math.min(at, items.length), 0, item);
      total += 1;
      flip(() => list.children, paint);
      return;
    }
    invalidateProject(slug);
    if (!ctx.signal.aborted && !items.length && cursor) load("new");
  };

  // ---------- presses and keys ----------

  const find = (value) => {
    if (value === q) return;
    q = value;
    // both were about another list
    askNoMore();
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
  const itemOf = (node) => items.find((item) => item.id === node.closest("[data-id]")?.dataset.id);
  const choose = (btn, range) => {
    choice.press(itemOf(btn), range);
    paintChoice();
    if (range) announce(t("strings.chosen", { n: choice.size }));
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
      const line = box.closest(".gone");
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
        announce(choice.size ? t("strings.chosen", { n: choice.size }) : t("strings.chosenNone"));
      } else if ("restore" in btn.dataset) restoreOne(itemOf(btn));
      else if ("next" in btn.dataset) load("more");
      else if ("all" in btn.dataset) {
        search.value = "";
        find("");
        search.focus({ preventScroll: true });
      } else if ("empty" in btn.dataset) {
        purgeAfterAsking(btn, t("trash.askAll"), true);
      } else if (btn.dataset.do === "restore") restoreMany();
      else if (btn.dataset.do === "purge") purgeAfterAsking(btn, t("trash.askChosen"), choice.everything);
    },
    { signal: ctx.signal },
  );

  ctx.refresh = () => load("again");
  // app.js has asked again for what the page was drawn from.
  ctx.renew = async () => {
    const now = await read(projectPath(slug), { signal: ctx.signal });
    // What somebody may do here is all over the page, so it is drawn again: not while an action runs, which that would
    // stop, or while something is chosen.
    if (JSON.stringify([now.name, now.access]) !== JSON.stringify([project.name, project.access])) {
      while (!ctx.signal.aborted && (bar.running || choice.size)) await new Promise((go) => setTimeout(go, 250));
      return false;
    }
    await loading;
    const opening = projectPath(slug, trashOf(searched(ctx.query), PAGE));
    // another list was read after that, or an action goes on that reads it when it is over
    if (ctx.signal.aborted || q !== searched(ctx.query) || bar.running) return true;
    await load("again", { kept: !isWrong(opening) && items.length <= PAGE });
    return true;
  };

  total = first.total;
  take(first.data, first.next_cursor);
}
