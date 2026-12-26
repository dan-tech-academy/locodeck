// What can be done with the strings that are chosen, or with everything that the filter finds: the bar's
// buttons, what each of them has to know first, and doing it, 500 strings a request as one action that
// can be stopped and taken back (worker/routes/bulk.ts).
import { api, projectPath } from "../api.js";
import { t } from "../i18n.js";
import { creditsLeft } from "../plans.js";
import { heardOf, moment, nameOf } from "../strings.js";
import { isMemberProject } from "../team.js";
import { may, writable } from "../rights.js";
import { debounce, downloadText, el, html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, errorBox, showErrorBox, switchButton } from "../ui/widgets.js";
import { chosenBar } from "./choose.js";
import { CHECKS, checkName } from "./findings.js";
import { OUT_STATES, exportData, exportName, formatOf, formatPicker, wireFormatPicker } from "./formats.js";
import { langName, patiently, saysFilled } from "./shared.js";
import { tagField } from "./tags.js";
import { KEPT_DAYS, daysLeft, outcome } from "./undo.js";

// what one request takes
const MOST_NAMED = 500;
const MOST_TEXTS = 5000;
// a fix checks each text first, which takes longer
const MOST_FIXED = 1000;
const MOST_FILLED = 100;
const MOST_EXPORTED = 2000;
const MOST_LISTED = 200;

// `needs` is the right it takes, `texts` says that it writes texts, in languages one may write, and `name` is
// the text of its button
const ACTS = [
  { id: "approve", name: "do.approve", icon: "check-double", needs: "review", texts: true },
  { id: "fill", name: "do.fill", icon: "sparkle", needs: "translate", texts: true },
  { id: "fix", name: "do.fix", icon: "wrench", needs: "translate", texts: true },
  { id: "tag", name: "bulk.tag", icon: "tag", needs: "edit" },
  { id: "move", name: "do.move", icon: "folder-input", needs: "edit" },
  { id: "copy", name: "bulk.copyFrom", icon: "copy", needs: "translate", texts: true },
  { id: "clear", name: "do.clear", icon: "eraser", needs: "translate", texts: true },
  { id: "delete", name: "do.delete", icon: "trash", needs: "edit" },
  { id: "export", name: "do.export", icon: "download", needs: "view" },
];
// buttons that a phone has room for; the others are in a menu there
const ON_PHONE = 4;

// what the buttons that do it say as long as nobody knows how many it is about
const VERBS = { approve: "do.approve", unapprove: "bulk.sendBack", fill: "do.fill", fix: "do.fix", tag: "bulk.tag", untag: "bulk.takeOff", move: "do.move", copy: "do.copy", clear: "do.clear", delete: "do.delete", export: "do.export" };

const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
const sentence = (parts) => parts.filter(Boolean).join(". ");

// The strings that an action passed over, in words.
function leftOut(skipped, namespace) {
  const say = (reason, one, many) => {
    const found = skipped.filter((s) => s.reason === reason);
    return !found.length ? "" : found.length === 1 ? t(one, { key: found[0].key, namespace }) : t(many, { n: found.length, namespace });
  };
  return sentence([
    say("name_taken", "bulk.nameTaken", "bulk.nameTakenMany"),
    say("too_many_tags", "bulk.tooManyTags", "bulk.tooManyTagsMany"),
    say("not_found", "bulk.gone", "bulk.goneMany"),
  ]);
}

const deck = (languages, chosen, label) =>
  html`<div class="deck deck--s" role="group" aria-label="${label}">${languages.map(
    (l) =>
      html`<button type="button" class="lang ${langClass(l.tag)}" data-tag="${l.tag}" aria-pressed="${String(chosen.includes(l.tag))}" aria-label="${tagLabel(l.tag, langName(l))}" data-tip="${langName(l)}">${langShape(l.tag, { own: false })}</button>`,
  )}</div>`;
const pressed = (group) => [...group.querySelectorAll('[aria-pressed="true"]')].map((b) => b.dataset.tag);
const pressOnly = (group, btn) => {
  for (const b of group.querySelectorAll("[aria-pressed]")) b.setAttribute("aria-pressed", String(b === btn));
};

/**
 * The bar of the strings page. `choice` is its chooser, and `list` what it shows: `languages()` with their
 * figures, `shown()` the tags beside the source, `source()`, whether it lists what there is to fix in the source
 * too, `rows()`, `filter()` as the API takes it, `paths()`, which gives a `path(limit, cursor, languages)` that
 * reads what the filter finds now, whatever becomes of the filter, `more()`, whether everything it finds is more
 * than what is shown, and `check()`, the code of the one check that the list is held to, or "". `settle()` stores
 * the text that is open and is false when that has to stay. `onChoice` runs when the choice is another one,
 * `onStep` while texts are being filled, and `onDone(action, sum)` after an action: `sum.turn` is the choice it
 * was about, and `sum.whole` says that it did all of it.
 */
export function bulkBar({ slug, project, signal, choice, list, tags, settle, onChoice, onStep, onDone }) {
  const { access } = project;
  const base = project.languages.find((l) => l.is_base);
  // The source texts are what everything else is made from: a fix writes them too, and nothing else here.
  const targets = (needs, fixes = false) => writable(access, list.languages(), needs).filter((l) => fixes || !l.is_base);
  const has = (act) => may(access, act.needs) && (!act.texts || targets(act.needs, act.id === "fix").length > 0);

  const acts = ACTS.filter(has);
  const late = acts.length > ON_PHONE ? acts.slice(ON_PHONE - 1) : [];
  const act = (a, cls = "") => html`<button type="button" class="act${cls}" data-act="${a.id}" aria-expanded="false">${icon(a.icon)}<span>${t(a.name)}</span></button>`;
  const bar = chosenBar({
    label: t("strings.chosenOnes"),
    signal,
    acts: html`${acts.map((a) => act(a, late.includes(a) ? " act--late" : ""))}${late.length ? html`<button type="button" class="act act--more" data-more-acts aria-haspopup="menu" aria-expanded="false">${icon("more-horizontal")}<span>${t("bulk.more")}</span></button>` : ""}`,
    onOver: () => {
      choice.clear();
      onChoice();
    },
    onEverything: () => {
      choice.takeEverything(found);
      announce(t("strings.chosenAll", { n: found }));
      onChoice();
    },
  });

  // ---------- everything the filter finds ----------

  // how many that are, once somebody has chosen all that are shown and there are more; null until then
  let found = null;
  let asked = null;
  // null when the page was left, or `away` ended, while the server asked for a pause
  const howMany = async (away = signal) => {
    const path = `${list.paths()(1, "")}&count=1`;
    return (await patiently(() => api(path, { signal: away }), { going: () => !away.aborted }))?.total ?? null;
  };
  const count = async () => {
    const mine = {};
    asked = mine;
    try {
      const total = await howMany();
      if (asked !== mine) return;
      found = total;
      paint();
    } catch {
      // the ones that are shown can still be chosen, and the next look asks again
      if (asked === mine) asked = null;
    }
  };
  // which choice the open panel has counted
  let measured = "";
  const paint = () => {
    const offer = choice.size > 0 && !choice.everything && choice.state === "all" && list.more();
    if (offer && !asked) count();
    bar.paint({ size: choice.size, everything: choice.everything, total: offer ? found || 0 : 0 });
    const now = `${choice.everything} ${choice.size}`;
    if (now !== measured && bar.asking) recount();
    measured = now;
  };
  // Others add strings and take some away: the bar says the number that the question is about.
  const correct = (n) => {
    if (!choice.everything || n === choice.size) return;
    choice.recount(n);
    measured = `${choice.everything} ${choice.size}`;
    onChoice();
  };

  // ---------- asking the API ----------

  // `part` is the strings that it is about, which are named as they are called by then, or the filter
  const bulk = (body, { rows, ...part }, how = {}) => api(projectPath(slug, "/bulk"), { method: "POST", body: { ...body, ...part, ...(rows ? { keys: rows.map(nameOf) } : {}) }, ...how });
  // for an action on texts, as many strings at a time as their texts in these languages allow
  const parts = ({ action, languages = [] }) => {
    const size = Math.max(1, Math.min(MOST_NAMED, Math.floor((action === "fix" ? MOST_FIXED : MOST_TEXTS) / Math.max(1, languages.length))));
    return choice.everything ? [{ filter: list.filter() }] : chunks(choice.items, size).map((rows) => ({ rows }));
  };
  // What an action would change, without doing it.
  const measure = async (body, away) => {
    const sum = { changed: 0, skipped: [] };
    const { turn } = choice;
    for (const part of parts(body)) {
      let matched = 0;
      // what a fix would change is worked out a page at a time, all else at once
      for (let cursor = null; ; ) {
        const res = await patiently(() => bulk({ ...body, dry_run: true, ...(cursor ? { cursor } : {}) }, part, { signal: away }), { going: () => !away.aborted });
        if (!res) return null;
        matched += res.matched;
        sum.changed += res.changed;
        sum.skipped.push(...res.skipped);
        cursor = res.next_cursor;
        if (!cursor) break;
      }
      if (part.filter && choice.turn === turn) correct(matched);
    }
    return sum;
  };

  // The strings themselves, for what takes no filter. Those of a filter are read first; `languages` says
  // which texts to bring along, where the filter leaves that open.
  const strings = async ({ going, wait }, languages) => {
    if (!choice.everything) return choice.items;
    const path = list.paths();
    const all = [];
    for (let cursor = ""; cursor !== null; ) {
      const askedAt = moment();
      const page = await patiently(() => api(path(MOST_LISTED, cursor, languages), { signal }), { going, onWait: wait });
      if (!page) return null;
      heardOf(page.data, askedAt);
      all.push(...page.data);
      cursor = page.next_cursor;
    }
    return all;
  };
  // Which of these strings have a text in a language that they were not read with: the page and one request
  // have ten languages at the most, and a filter that looks at texts only those it looks at. The file that
  // the server makes of them knows it. As a set of "namespace key", or null when it was stopped.
  const written = async (rows, language, { going, wait }) => {
    const has = new Set();
    for (const namespace of new Set(rows.map((row) => row.namespace))) {
      for (const keys of chunks(rows.filter((row) => row.namespace === namespace).map(nameOf), MOST_EXPORTED)) {
        const res = await patiently(() => api(projectPath(slug, "/export"), { method: "POST", body: { format: "flat-json", language, keys }, signal }), { going, onWait: wait });
        if (!res) return null;
        for (const [key, text] of Object.entries(JSON.parse(res.data))) if (text) has.add(`${namespace} ${key}`);
      }
    }
    return has;
  };

  // ---------- doing it ----------

  // One action at a time: whoever asks for another one meanwhile hears what it waits for.
  let still = "";
  const busy = () => {
    if (bar.running) toast(still, { type: "info" });
    return Boolean(bar.running);
  };
  const run = (how, job) => {
    still = how.still;
    return bar.run(how, job);
  };
  // A panel that is open asks about something else, and counts again once the texts are back.
  const show = ({ total }, job) =>
    bar.running
      ? job({ step() {} })
      : run({ say: t("undo.running"), still: t("undo.stillRunning"), total, stop: false, back: true, keep: true }, job).finally(() => {
          measured = "";
          paint();
        });
  // Says what came of it, with a way back, and brings the page up to date.
  const over = async (action, sum, { detail = "", failed = "" } = {}) => {
    outcome(sum, { slug, action, detail, failed, show });
    if (!signal.aborted) await onDone(action, sum);
  };

  // `filter` is what it is about, with the number of strings it finds, when that is not what is chosen.
  const change = async (body, { filter = null, total = choice.size, detail = "" } = {}) => {
    if (busy()) return;
    const { action } = body;
    // what is chosen now, whatever is pressed while it runs
    const [queue, everything, turn] = filter ? [[{ filter }], true, null] : [parts(body), choice.everything, choice.turn];
    const sum = { changed: 0, skipped: [], operation: null, stopped: false, error: null, turn, whole: false };
    await run({ say: t(`bulk.doing.${action}`), still: t(`bulk.still.${action}`), total, keep: Boolean(filter) }, async ({ going, step, wait }) => {
      let cursor = null;
      let matched = 0;
      try {
        do {
          const part = everything ? { ...queue[0], ...(cursor ? { cursor } : {}) } : queue.shift();
          const res = await patiently(() => bulk({ ...body, ...(sum.operation ? { operation: sum.operation } : {}) }, part), { going, onWait: wait });
          if (!res) {
            sum.stopped = true;
            return;
          }
          sum.changed += res.changed;
          sum.skipped.push(...res.skipped);
          sum.operation = res.operation || sum.operation;
          matched += everything ? res.matched : part.rows.length;
          cursor = res.next_cursor;
          step(matched);
        } while (everything ? cursor : queue.length);
        sum.whole = true;
      } catch (err) {
        sum.error = err;
      }
    });
    measured = "";
    paint();
    await over(action, sum, { detail: sentence([detail, leftOut(sum.skipped, body.namespace)]), failed: t(`bulk.failed.${action}`) });
  };

  // Fills what is empty, language by language, as many strings at a time as let one see it happen.
  const fill = async (languages) => {
    if (busy()) return;
    const sum = { changed: 0, operation: null, stopped: false, error: null };
    let failed = 0;
    let remembered = 0;
    await run({ say: t("bulk.doing.fill"), still: t("bulk.still.fill"), total: 0 }, async ({ going, step, wait }) => {
      const send = async (language, namespace, names) => {
        const skip = [];
        let down = false;
        for (let left = names; left.length && going(); ) {
          let res;
          try {
            res = await patiently(
              () =>
                api(projectPath(slug, "/translate"), {
                  method: "POST",
                  body: { language, namespace, keys: left, only_missing: true, limit: MOST_FILLED, ...(sum.operation ? { operation: sum.operation } : {}) },
                }),
              { going, onWait: wait },
            );
          } catch (err) {
            // one string can be too much for the model; when it fails at the next one too, it is down
            const key = err?.code === "mt_unavailable" && err.details?.key;
            if (!key || down) throw err;
            down = true;
            skip.push(key);
            left = left.filter((k) => k !== key);
            continue;
          }
          if (!res) break;
          down = false;
          sum.changed += res.translated;
          remembered += res.from_memory || 0;
          sum.operation = res.operation || sum.operation;
          skip.push(...res.failed_keys);
          if (res.credits && !isMemberProject(project)) credits = creditsLeft(res.credits);
          // what no credits or characters were left for: asked for again, the server says which it was
          left = res.deferred_keys || [];
        }
        failed += skip.length;
      };
      let credits = null;
      try {
        const rows = ((await strings({ going, wait }, languages)) || []).filter((row) => row.base_text).map((row) => ({ ...row, ...nameOf(row) }));
        const jobs = [];
        for (const language of languages) {
          const unread = rows.filter((row) => !(language in row.translations));
          const has = unread.length ? await written(unread, language, { going, wait }) : new Set();
          if (!has) break;
          const empty = rows.filter((row) => !row.translations[language]?.text && !has.has(`${row.namespace} ${row.key}`));
          const size = Math.min(MOST_FILLED, Math.max(10, Math.ceil(empty.length / 5)));
          for (const namespace of new Set(empty.map((row) => row.namespace))) {
            jobs.push(...chunks(empty.filter((row) => row.namespace === namespace), size).map((part) => ({ language, part })));
          }
        }
        const total = jobs.reduce((n, job) => n + job.part.length, 0);
        let done = 0;
        step(0, "", total);
        for (const { language, part } of jobs) {
          if (!going()) break;
          const before = sum.changed;
          // as they are called by now
          const names = part.map(nameOf);
          for (const namespace of new Set(names.map((name) => name.namespace))) await send(language, namespace, names.filter((name) => name.namespace === namespace).map((name) => name.key));
          done += part.length;
          step(done, credits === null ? "" : t("checks.creditsLeft", { n: credits }), total);
          if (sum.changed > before) onStep();
        }
        sum.stopped = !going();
      } catch (err) {
        sum.error = err;
      }
    });
    paint();
    await over("translate", sum, { detail: saysFilled(sum.changed, remembered, failed) });
  };

  // `languages` is one, or several where the format has a place for them
  const save = async ({ format, languages, state }) => {
    if (busy()) return;
    const names = [];
    // what is chosen now, whatever is pressed while it runs
    const { size, everything } = choice;
    try {
      const done = await run({ say: t("bulk.doing.export"), still: t("bulk.still.export"), total: size }, async ({ going, step, wait }) => {
        const { namespace, tag, comments, ...others } = everything ? list.filter() : {};
        // the export knows a namespace, tags and open threads; what else the filter holds to has to be named
        const whole = everything && !Object.keys(others).length;
        const files = whole ? [{ namespace, tag, comments }] : chunks(((await strings({ going, wait })) || []).map(nameOf), MOST_EXPORTED).map((keys) => ({ keys }));
        let n = 0;
        for (const [i, part] of files.entries()) {
          const body = { format, language: languages.length === 1 ? languages[0] : languages, ...(state ? { state } : {}), ...part };
          const res = await patiently(() => api(projectPath(slug, "/export"), { method: "POST", body, signal }), { going, onWait: wait });
          if (!res) return false;
          const name = exportName({ format, tag: languages.length === 1 ? languages[0] : "", base: base.tag, namespace, part: files.length > 1 ? i + 1 : 0 });
          downloadText(exportData(res), name);
          names.push(name);
          n += part.keys ? part.keys.length : size;
          step(n);
        }
        return true;
      });
      paint();
      if (names.length) toast(t("bulk.saved"), { detail: names.length === 1 ? names[0] : t("bulk.savedFiles", { name: names[0], n: names.length - 1 }) });
      if (!done && !names.length) toast(t("bulk.savedNothing"), { type: "info" });
    } catch (err) {
      if (signal.aborted) return;
      paint();
      toastError(err, t("bulk.failed.export"));
    }
  };

  // ---------- what an action has to know ----------

  // The panel that is open: { count }, which finds out what the buttons say.
  let panel = null;
  let counting = null;
  const recountSoon = debounce(() => {
    if (!panel || !bar.asking) return;
    counting?.abort();
    const away = new AbortController();
    counting = away;
    const oops = panel.form.querySelector(".oops");
    showErrorBox(oops, null);
    panel.form.setAttribute("aria-busy", "true");
    panel.count(away.signal).then(
      () => !away.signal.aborted && panel.form.removeAttribute("aria-busy"),
      (err) => {
        if (away.signal.aborted) return;
        panel.form.removeAttribute("aria-busy");
        showErrorBox(oops, err);
      },
    );
  }, 180);
  const recount = () => {
    // a number that holds no more is not acted on
    for (const btn of panel.form.querySelectorAll("[data-verb]")) btn.disabled = true;
    recountSoon();
  };
  signal.addEventListener("abort", () => (recountSoon.cancel(), counting?.abort()), { once: true });

  // The button that does it says how many it is about: without a number there is nothing to press.
  const loud = (verb, ic, tone = "primary") => html`<button type="submit" class="btn btn--${tone} btn--lg" data-verb="${verb}" disabled>${icon(ic)}<span data-word>${t(VERBS[verb])}</span></button>`;
  const quiet = (verb, ic) => html`<button type="button" data-how="${verb}" class="btn btn--veil btn--lg" data-verb="${verb}" disabled hidden>${icon(ic)}<span data-word>${t(VERBS[verb])}</span></button>`;
  const tell = (btn, n) => {
    const { verb } = btn.dataset;
    btn.disabled = !n;
    btn.querySelector("[data-word]").textContent = n ? t(`bulk.now.${verb}`, { n }) : n === 0 ? t(`bulk.none.${verb}`) : t(VERBS[verb]);
  };
  const shell = (label, inside, buttons) =>
    el(html`<form class="asks" novalidate aria-label="${label}"><div class="asks__in">${inside}</div><div class="asks__do"><span class="chip chip--warn" data-warn hidden></span>${buttons}</div>${errorBox({ box: true })}</form>`);
  const warn = (form, text) => {
    const slot = form.querySelector("[data-warn]");
    slot.hidden = !text;
    slot.textContent = text;
  };
  // The languages that are shown, of those one may write, and the source where the list has what there is to fix
  // in it. Nobody presses the others by accident: what they would change is not in sight.
  const firstOf = (languages) => languages.filter((l) => (l.is_base ? list.source() : list.shown().includes(l.tag))).map((l) => l.tag);
  // a deck of languages that are switched on and off
  const langDeck = (form, onChange) => {
    const group = form.querySelector("[data-to]");
    group.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-tag]");
      if (!btn) return;
      btn.setAttribute("aria-pressed", String(btn.getAttribute("aria-pressed") !== "true"));
      onChange();
    });
    return () => pressed(group);
  };
  const to = (needs, fixes = false) => {
    const languages = targets(needs, fixes);
    return html`<div data-to>${deck(languages, firstOf(languages), t("word.languages"))}</div>`;
  };

  const PANELS = {
    approve() {
      const form = shell(t("do.approve"), to("review"), html`${quiet("unapprove", "undo")}${loud("approve", "check-double")}`);
      const languages = langDeck(form, recount);
      const [back, yes] = form.querySelectorAll("[data-verb]");
      return {
        form,
        async count(away) {
          const body = { languages: languages() };
          const [up, down] = body.languages.length ? await Promise.all([measure({ action: "approve", ...body }, away), measure({ action: "unapprove", ...body }, away)]) : [null, null];
          if (away.aborted) return;
          tell(yes, up?.changed);
          tell(back, down?.changed);
          back.hidden = !down?.changed;
        },
        go: (how) => change({ action: how === "unapprove" ? "unapprove" : "approve", languages: languages() }),
      };
    },
    fill() {
      const form = shell(t("do.fill"), to("translate"), loud("fill", "sparkle"));
      const languages = langDeck(form, recount);
      const yes = form.querySelector('[type="submit"]');
      return {
        form,
        async count(away) {
          // the empty ones that have a source text are the ones that copying it would fill
          const sum = languages().length ? await measure({ action: "copy", from: base.tag, languages: languages(), only_missing: true }, away) : null;
          if (!away.aborted) tell(yes, sum?.changed);
        },
        go: () => fill(languages()),
      };
    },
    fix() {
      const only = list.check();
      const form = shell(t("do.fix"), html`${to("translate", true)}${only ? html`<span class="chip chip--big">${checkName(only)}</span>` : ""}`, loud("fix", "wrench"));
      const languages = langDeck(form, recount);
      const yes = form.querySelector('[type="submit"]');
      // where the list is held to one check, only what that one found is put right
      const body = () => ({ action: "fix", codes: only ? [only] : CHECKS.map((it) => it.code), languages: languages() });
      return {
        form,
        async count(away) {
          const sum = languages().length ? await measure(body(), away) : null;
          if (!away.aborted) tell(yes, sum?.changed);
        },
        go: () => change(body()),
      };
    },
    tag() {
      const form = shell(t("bulk.tag"), html`<div data-field></div>`, html`${quiet("untag", "minus")}${loud("tag", "tag")}`);
      const field = tagField({ known: tags.get, onChange: () => recount() });
      form.querySelector("[data-field]").replaceWith(field.el);
      const [off, yes] = form.querySelectorAll("[data-verb]");
      return {
        form,
        first: field.input,
        async count(away) {
          const body = { tags: field.tags };
          const [on, less] = body.tags.length ? await Promise.all([measure({ action: "tag", ...body }, away), measure({ action: "untag", ...body }, away)]) : [null, null];
          if (away.aborted) return;
          tell(yes, on?.changed);
          tell(off, less?.changed);
          off.hidden = !less?.changed;
          const full = on?.skipped.filter((s) => s.reason === "too_many_tags").length;
          warn(form, full ? t("bulk.tooManyThere", { n: full }) : "");
        },
        go(how) {
          const read = field.read();
          return read ? change({ action: how === "untag" ? "untag" : "tag", tags: read }) : false;
        },
      };
    },
    move() {
      const spaces = [...new Set(["default", ...list.rows().map((r) => r.namespace)])].sort();
      const from = new Set(choice.everything ? [list.filter().namespace] : choice.items.map((r) => r.namespace));
      const others = spaces.filter((name) => from.size > 1 || !from.has(name));
      const form = shell(
        t("do.move"),
        html`<label class="field field--block"><span class="field__label">${t("word.namespace")}</span><input name="namespace" placeholder="checkout" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>${others.length ? html`<div class="chips">${others.map((name) => html`<button type="button" class="chip chip--tap" data-space="${name}" aria-pressed="false"><span class="truncate">${name}</span></button>`)}</div>` : ""}`,
        loud("move", "folder-input"),
      );
      const { namespace } = form.elements;
      const yes = form.querySelector('[type="submit"]');
      const sync = () => {
        for (const chip of form.querySelectorAll("[data-space]")) chip.setAttribute("aria-pressed", String(chip.dataset.space === namespace.value.trim()));
        recount();
      };
      namespace.addEventListener("input", sync);
      form.addEventListener("click", (e) => {
        const chip = e.target.closest("[data-space]");
        if (!chip) return;
        namespace.value = chip.dataset.space;
        sync();
      });
      return {
        form,
        first: namespace,
        async count(away) {
          const name = namespace.value.trim();
          const sum = name ? await measure({ action: "move", namespace: name }, away) : null;
          if (away.aborted) return;
          tell(yes, sum?.changed);
          const taken = sum?.skipped.filter((s) => s.reason === "name_taken").length;
          warn(form, taken ? t("bulk.takenThere", { n: taken }) : "");
        },
        go: () => change({ action: "move", namespace: namespace.value.trim() }),
      };
    },
    copy() {
      let from = base.tag;
      const form = shell(
        t("bulk.copyFrom"),
        html`<div data-from>${deck(list.languages(), [from], t("bulk.copyFrom"))}</div><span class="asks__to" aria-hidden="true">${icon("arrow-right")}</span>${to("translate")}
          <label class="asks__switch"><span>${t("bulk.emptyOnly")}</span>${switchButton({ checked: true, label: t("bulk.emptyOnly"), attrs: "data-empty" })}</label>`,
        loud("copy", "copy"),
      );
      const chosen = langDeck(form, recount);
      const empty = form.querySelector("[data-empty]");
      const yes = form.querySelector('[type="submit"]');
      const into = () => chosen().filter((tag) => tag !== from);
      // a language cannot be copied into itself
      const sync = () => {
        for (const btn of form.querySelectorAll("[data-to] [data-tag]")) btn.hidden = btn.dataset.tag === from;
      };
      sync();
      form.querySelector("[data-from]").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-tag]");
        if (!btn) return;
        from = btn.dataset.tag;
        pressOnly(btn.parentElement, btn);
        sync();
        recount();
      });
      empty.addEventListener("click", () => {
        empty.setAttribute("aria-checked", String(empty.getAttribute("aria-checked") !== "true"));
        recount();
      });
      const onlyMissing = () => empty.getAttribute("aria-checked") === "true";
      const body = () => ({ action: "copy", from, languages: into(), only_missing: onlyMissing() });
      return {
        form,
        async count(away) {
          const now = body();
          const [sum, fresh] = now.languages.length ? await Promise.all([measure(now, away), now.only_missing ? null : measure({ ...now, only_missing: true }, away)]) : [null, null];
          if (away.aborted) return;
          tell(yes, sum?.changed);
          const replaced = fresh ? sum.changed - fresh.changed : 0;
          warn(form, replaced ? t("bulk.replaced", { n: replaced }) : "");
        },
        go: () => change(body()),
      };
    },
    clear() {
      const form = shell(t("do.clear"), to("translate"), loud("clear", "eraser", "danger"));
      const languages = langDeck(form, recount);
      const yes = form.querySelector('[type="submit"]');
      return {
        form,
        async count(away) {
          const sum = languages().length ? await measure({ action: "clear", languages: languages() }, away) : null;
          if (!away.aborted) tell(yes, sum?.changed);
        },
        go: () => change({ action: "clear", languages: languages() }),
      };
    },
    delete() {
      const form = shell(t("do.delete"), html`<p class="asks__days">${daysLeft(KEPT_DAYS)}<span>${t("bulk.inTrash")}</span></p>`, loud("delete", "trash", "danger"));
      const yes = form.querySelector('[type="submit"]');
      let said = 0;
      const count = async (away) => {
        const sum = await measure({ action: "delete" }, away);
        if (away.aborted) return;
        said = sum?.changed;
        tell(yes, said);
      };
      const go = async () => {
        // Others may have added strings since the button was read: it says the new number before they go.
        if (choice.everything) {
          const [before, { turn }] = [said, choice];
          const byKeyboard = document.activeElement === yes;
          yes.disabled = true;
          try {
            await count(signal);
          } catch (err) {
            if (signal.aborted) return;
            yes.disabled = false;
            showErrorBox(form.querySelector(".oops"), err);
            return;
          } finally {
            // a button that cannot be pressed loses the keyboard to the page
            if (byKeyboard && [yes, document.body].includes(document.activeElement)) yes.focus({ preventScroll: true });
          }
          if (signal.aborted || !form.isConnected || choice.turn !== turn) return;
          if (said !== before) {
            announce(yes.textContent.trim());
            return;
          }
        }
        change({ action: "delete" }, { detail: t("bulk.inTrashFor", { n: KEPT_DAYS }) });
      };
      return { form, count, go };
    },
    export() {
      const languages = list.languages();
      const chosen = { format: "json", state: "" };
      // the languages on the page go together where a file has a place for them
      const one = [list.shown()[0] || base.tag];
      let some = [...new Set([base.tag, ...list.shown()])];
      const many = () => Boolean(formatOf(chosen.format).many);
      const held = () => (many() ? some : one);
      const form = shell(
        t("do.export"),
        html`${formatPicker(chosen.format)}
          <div data-lang>${deck(languages, held(), t("word.language"))}</div>
          <div class="group" role="group" aria-label="${t("bulk.texts")}">${OUT_STATES.map((s) => html`<button type="button" class="btn" data-state="${s.id}" aria-pressed="${String(!s.id)}">${icon(s.icon)}<span>${s.name}</span></button>`)}</div>`,
        loud("export", "download"),
      );
      const yes = form.querySelector('[type="submit"]');
      form.addEventListener("click", (e) => {
        const btn = e.target.closest("button[aria-pressed]");
        if (!btn) return;
        const { tag, state } = btn.dataset;
        if (tag && many()) {
          const left = some.includes(tag) ? some.filter((t) => t !== tag) : languages.map((l) => l.tag).filter((t) => t === tag || some.includes(t));
          // a file has one language at least
          if (left.length) some = left;
          btn.setAttribute("aria-pressed", String(some.includes(tag)));
          return;
        }
        if (tag) one[0] = tag;
        else if (state !== undefined) chosen.state = state;
        else return;
        pressOnly(btn.parentElement, btn);
      });
      wireFormatPicker(form.querySelector("[data-formats]"), (format) => {
        chosen.format = format;
        setHtml(form.querySelector("[data-lang]"), deck(languages, held(), t(many() ? "word.languages" : "word.language")));
      });
      const count = async (away) => {
        const total = choice.everything ? await howMany(away) : choice.size;
        if (away.aborted) return;
        correct(total);
        tell(yes, total);
      };
      return { form, count, go: () => save({ ...chosen, languages: held() }) };
    },
  };

  const openPanel = async (id) => {
    const btn = bar.el.querySelector(`[data-act="${id}"]`);
    if (btn.getAttribute("aria-expanded") === "true") {
      bar.close({ focus: true });
      return;
    }
    if (!(await settle()) || signal.aborted || !choice.size) return;
    panel = PANELS[id]();
    const { form, first } = panel;
    // A text that is typed in a cell meanwhile is stored first: it is about these strings too, and what is
    // taken back later is what was typed last.
    // It is about what is chosen now: with another choice by then, the panel counts anew and asks again.
    const go = async (how) => {
      const { turn } = choice;
      if ((await settle()) && !signal.aborted && form.isConnected && choice.turn === turn) panel.go(how);
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      go();
    });
    // a key that is held down opened it, and does not answer it
    form.addEventListener("keydown", (e) => {
      if (e.repeat && (e.key === "Enter" || (e.key === " " && e.target.closest("button")))) e.preventDefault();
    });
    form.addEventListener("click", (e) => {
      const other = e.target.closest("[data-how]");
      if (other) go(other.dataset.how);
    });
    bar.open(form, btn);
    recount();
    (first || form.querySelector("button:not([disabled]), input"))?.focus({ preventScroll: true });
  };
  bar.el.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-act], [data-more-acts]");
    if (!btn || bar.running) return;
    if (btn.dataset.act) openPanel(btn.dataset.act);
    else openMenu(btn, { align: "end", label: t("bulk.more"), items: late.map((a) => ({ label: t(a.name), icon: a.icon, onSelect: () => openPanel(a.id) })) });
  });

  return {
    el: bar.el,
    paint,
    /** Another filter, or other strings in it: how many it finds is not known any more. */
    forget() {
      found = null;
      asked = null;
    },
    /** After a change to what the filter finds: how many everything is now. */
    async again() {
      const { turn } = choice;
      if (!choice.everything) return;
      const total = await howMany();
      if (total !== null && choice.turn === turn) choice.recount(total);
    },
    /** Shows an action being taken back, as undo() has it. */
    show,
    /** Whether an action runs, which it says then. */
    busy,
    /** Takes a tag off every string that has it, which can be undone too. */
    takeOff: (tag, total) => change({ action: "untag", tags: [tag] }, { filter: { tag }, total }),
  };
}
