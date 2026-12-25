// Editing on the page: the window that a site opens when somebody presses a text there. The site says which
// string that is (packages/react/EDITING.md) and hears what its text is once it is public. It can open this
// window, send it anything and send it elsewhere, so nothing it says is saved, and it learns nothing else:
// not who is here, not whether they are signed in, not that something was refused.
import { api, enc, getToken, projectPath } from "../api.js";
import { getMe, logout } from "../session.js";
import { askMe } from "../ui/ask.js";
import { fmtNumber, html, modKey, plural, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape } from "../ui/look.js";
import { announce, bones, chip, errorBox, errorState, setBusy, showErrorBox } from "../ui/widgets.js";
import { authForm, modeSwitch } from "./auth.js";
import { findingList, lengthShown, openFindings } from "./findings.js";
import { findMatches, matchList } from "./matches.js";
import { languageName, placeholdersOf } from "./shared.js";

// Set once this window had a page behind it, which a sign-in on another site can cut off
const HAD_PAGE = "locodeck_edit";
// A site can put this window under a press that was meant for it, so the first moment counts for nothing.
const CALM_MS = 500;
const STRINGS = 20;
const LANGUAGES = 10;

const sizeOf = (text) => (text.length > 240 ? "s" : text.length > 70 ? "m" : "");
const asTyped = (text) => String(text ?? "").replace(/\r\n?/g, "\n");
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const isText = (value, most) => typeof value === "string" && value !== "" && value.length <= most;

// The sites that may ask: https, or http on the machine an app is made on. A file or a frame in a sandbox is "null".
export function siteOf(origin) {
  const url = URL.canParse(origin) ? new URL(origin) : null;
  if (!url || url.origin !== origin) return null;
  const isLocal = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return url.protocol === "https:" || isLocal ? url.host : null;
}

// What a press says, with everything left out that no page of ours would send; null when it is none.
export function readPress(data) {
  if (!data || typeof data !== "object" || data.locodeck !== "edit" || data.version !== 1 || !isText(data.project, 500)) return null;
  const list = (value) => (Array.isArray(value) ? value : []);
  const languages = [...new Set([data.language, ...list(data.languages)].filter((it) => isText(it, 100)))].slice(0, LANGUAGES);
  const strings = new Map();
  for (const it of list(data.strings)) {
    if (!it || !isText(it.key, 500) || !isText(it.namespace, 200)) continue;
    const id = JSON.stringify([it.namespace, it.key]);
    if (!strings.has(id) && strings.size < STRINGS) strings.set(id, { namespace: it.namespace, key: it.key });
  }
  return languages.length && strings.size ? { address: data.project, languages, strings: [...strings.values()] } : null;
}

// Whether everybody gets a text of this state from the address, and if not, why.
export function whereItStands({ delivery }, { state, text, delivered }) {
  if (!delivered) return { isPublic: false, say: "This site doesn’t get this text" };
  if (text && !delivery.states.includes(state)) return { isPublic: false, say: "On the site once it’s approved" };
  if (delivery.held) return { isPublic: false, say: "The site stays at an older version for now" };
  if (!delivery.automatic) return { isPublic: false, say: "On the site when somebody publishes" };
  return { isPublic: true, say: "On the site within a minute" };
}

export async function render(ctx) {
  const { root, signal } = ctx;
  ctx.setTitle("Edit on the page");
  // public/_headers keeps this page out of frames, and so does this
  if (window.top !== window.self) return;
  const page = window.opener;

  // ---------- presses that count ----------

  let calmUntil = 0;
  const calm = () => (calmUntil = performance.now() + CALM_MS);
  calm();
  window.addEventListener("focus", calm, { signal });
  for (const type of ["click", "submit"]) {
    root.addEventListener(
      type,
      (e) => {
        if (performance.now() >= calmUntil) return;
        e.preventDefault();
        e.stopImmediatePropagation();
      },
      { signal, capture: true },
    );
  }

  // ---------- what the window shows ----------

  // the press that is shown, with the site it came from: { origin, host, address, languages, strings }
  let asked = null;
  // sites that somebody let in here, for as long as this window is open
  const letIn = new Set();
  let turn = 0;
  let work = null;
  // the open text, when something was typed into it
  let editor = null;
  const hasDraft = () => Boolean(editor?.changed());
  window.addEventListener("beforeunload", (e) => hasDraft() && e.preventDefault(), { signal });

  const paint = (body, { palette = "peri", focus = "" } = {}) => {
    editor = null;
    root.innerHTML = String(html`<div class="win l-${palette}">
      ${asked ? html`<header class="win__top"><div class="win__site"><span class="shape s-cookie9">${icon("globe")}</span><p><span class="t-label">Asked by</span><b>${asked.host}</b></p></div></header>` : ""}
      <div class="win__body">${body}</div>
    </div>`);
    if (focus) root.querySelector(focus)?.focus({ preventScroll: true });
  };
  const say = (title, { text = "", actions = "", foot = "" } = {}, look) =>
    paint(
      html`<section class="win__say"><h1 class="t-title" id="win-title" tabindex="-1">${title}</h1>${text ? html`<p>${text}</p>` : ""}${actions ? html`<div class="row">${actions}</div>` : ""}</section>${foot}`,
      { focus: "#win-title", ...look },
    );

  const signIn = (mode = "login") => {
    paint(html`<h1 class="t-title" id="win-title" tabindex="-1">Log in to edit</h1><div data-auth></div><div class="row">${modeSwitch(mode)}</div>`, { palette: "mint" });
    authForm(root.querySelector("[data-auth]"), { mode, signal, onSuccess: () => (asked ? load() : alone()) });
  };

  // Nobody can answer: the page behind this window is gone, or never was there.
  const alone = () => {
    if (!getToken()) return signIn();
    if (sessionStorage.getItem(HAD_PAGE)) return say("You’re logged in", { text: "Go back to the site and press the text again.", actions: closeButton("lang") }, { palette: "mint" });
    return say(
      "This site keeps its windows apart",
      { text: "Editing needs them to talk to each other.", actions: html`<a class="btn btn--lang btn--lg" href="/docs/in-context-editing">${icon("book-open")}<span>How to</span></a>` },
      { palette: "amber" },
    );
  };
  const closeButton = (tone = "text") => html`<button type="button" class="btn btn--${tone} btn--lg" data-do="close">Close</button>`;

  // ---------- a press ----------

  async function load() {
    const mine = ++turn;
    work?.abort();
    work = new AbortController();
    signal.addEventListener("abort", () => work.abort(), { once: true });
    const { origin, address, languages, strings } = asked;
    paint(bones(3));
    let found;
    try {
      found = await api("/v1/edit", { method: "POST", body: { origin, address, languages, strings }, signal: work.signal });
    } catch (err) {
      if (mine !== turn || err?.name === "AbortError") return undefined;
      if (err.status === 401) return signIn();
      if (err.status === 404) return notYours();
      return paint(errorState(err, { retry: false }));
    }
    if (mine !== turn) return undefined;
    return found.site.listed || letIn.has(origin) ? open(found) : askFor(found);
  }

  async function notYours() {
    const me = await getMe().catch(() => null);
    say("You can’t edit here", { text: "None of your projects has the texts of this site.", foot: askMe(me) }, { palette: "amber" });
  }

  // The project is not named yet: a site that nobody listed may only want to look like one that is.
  function askFor(found) {
    calm();
    say(
      "Is this the site you’re on?",
      {
        text: "It’s new here. Check its address above.",
        actions: html`<button type="button" class="btn btn--lang btn--lg" data-do="let-in">Yes, edit</button>${closeButton()}`,
        foot: found.may_manage ? html`<div class="row"><label class="chip chip--tap"><input class="sr-only" type="checkbox" checked data-keep />${icon("check")}<span>Don’t ask again</span></label></div>` : "",
      },
      { palette: "amber" },
    );
    root.querySelector('[data-do="let-in"]').addEventListener("click", async (e) => {
      const { origin } = asked;
      const mine = turn;
      if (root.querySelector("[data-keep]")?.checked) {
        setBusy(e.currentTarget, true);
        // without it the question comes again, which is no reason to stop here
        await api(projectPath(found.project.slug, "/sites"), { method: "POST", body: { origin } }).catch(() => {});
        if (mine !== turn) return;
      }
      letIn.add(origin);
      open(found);
    });
  }

  // ---------- the text ----------

  const words = (string, languages) => string.texts.find((it) => it.text && languages.some((tag) => same(tag, it.language)))?.text || "";

  function open(found, at = 0, tag = null) {
    const { slug, name } = found.project;
    if (!found.strings.length) return say("This text is gone", { text: "It isn’t in the project any more.", actions: closeButton("lang") });
    const string = found.strings[at];
    const { languages } = asked;
    const base = string.texts.find((it) => it.is_base);
    // those of the page, and the base language where the page has none that the project knows
    const tongues = string.texts.filter((it) => languages.some((language) => same(language, it.language)));
    const text = tongues.find((it) => it.language === tag) || tongues[0] || base;
    const holes = text.is_base ? [] : placeholdersOf(base.text);
    const most = string.max_length || 0;
    // where only approved texts go out, saving alone brings nothing to the site
    const approves = text.may_review && !found.delivery.states.includes("translated");

    paint(
      html`
        ${tongues.length > 1 ? html`<div class="group" role="group" aria-label="Language">${tongues.map((it) => html`<button type="button" class="btn" data-tag="${it.language}" aria-pressed="${String(it === text)}">${languageName(it.language)}</button>`)}</div>` : ""}
        <div class="win__source"><p class="t-label truncate">${name} · ${string.namespace === "default" ? "" : `${string.namespace} · `}${string.key}</p>
          ${text.is_base ? "" : html`<p class="hi ${langClass(base.language)}">${langShape(base.language, { own: false })}<span lang="${base.language}" dir="auto">${base.text || string.key}</span></p>`}
          ${string.description ? html`<p>${string.description}</p>` : ""}</div>
        <form class="cell cell--open ${langClass(text.language)}" novalidate>
          <label class="paper"><span class="sr-only">${languageName(text.language)}</span><textarea rows="1" lang="${text.language}" dir="auto" maxlength="100000" spellcheck="true" ${text.may_write ? "" : "readonly"}></textarea></label>
          ${errorBox({ box: true })}
          <ul class="flaws" data-flaws aria-label="What the checks found"></ul>
          <div class="cell__acts">
            <div class="chips" data-holes></div>
            ${most ? html`<span class="win__limit num" data-limit></span>` : ""}
            <span class="grow"></span>
            ${text.may_write ? html`<button type="submit" class="btn btn--lang btn--lg" disabled data-tip="${modKey} Enter">${approves ? "Save and approve" : "Save"}</button>` : ""}
          </div>
          <div class="win__after" role="status"></div>
          <div class="matches" data-matches role="group" aria-label="From the memory" hidden></div>
        </form>
        ${found.strings.length > 1 ? html`<div class="win__which" role="group" aria-labelledby="win-which"><h2 class="t-label" id="win-which">Not this one?</h2>${found.strings.map((it, i) => (i === at ? "" : html`<button type="button" class="btn btn--block" data-at="${i}"><b class="truncate" dir="auto">${words(it, languages) || it.key}</b><small class="truncate">${it.key}</small></button>`))}</div>` : ""}`,
      { palette: "peri" },
    );
    const form = root.querySelector("form");
    const area = form.querySelector("textarea");
    const oops = form.querySelector(".oops");
    const button = form.querySelector('[type="submit"]');
    const after = root.querySelector(".win__after");
    let busy = false;
    let matches = [];
    // the text is saved, and its approval failed: the next press approves
    let unapproved = false;

    const changed = () => text.may_write && area.value !== asTyped(text.text);
    const sync = () => {
      const typed = area.value;
      area.dataset.size = sizeOf(typed || area.placeholder);
      if (!CSS.supports("field-sizing", "content")) {
        area.style.height = "auto";
        area.style.height = `${area.scrollHeight}px`;
      }
      if (text.may_write) {
        setHtml(
          form.querySelector("[data-holes]"),
          html`${holes.map((hole) =>
            typed.includes(hole)
              ? chip(hole, "good", { icon: "check" })
              : html`<button type="button" class="btn btn--warn btn--sm" data-put="${hole}" aria-label="Insert ${hole}">${icon("plus")}<span>${hole}</span></button>`,
          )}`,
        );
        button.disabled = busy || !(changed() || unapproved);
      }
      if (most) {
        const slot = form.querySelector("[data-limit]");
        slot.textContent = `${fmtNumber(lengthShown(typed))} of ${fmtNumber(most)}`;
        slot.classList.toggle("is-over", lengthShown(typed) > most);
      }
      form.querySelector("[data-flaws]").classList.toggle("is-old", changed());
      for (const it of form.querySelectorAll("[data-match]")) it.setAttribute("aria-pressed", String(asTyped(matches[it.dataset.match].text) === typed));
    };
    const fail = (err) => {
      showErrorBox(oops, err);
      if (err) area.setAttribute("aria-invalid", "true");
      else area.removeAttribute("aria-invalid");
    };
    const put = (words, from = area.selectionStart, to = area.selectionEnd) => {
      area.focus({ preventScroll: true });
      area.setSelectionRange(from, to);
      // the old command is the only one that the field can undo
      if (document.execCommand(words ? "insertText" : "delete", false, words)) return;
      area.setRangeText(words, from, to, "end");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const mine = { changed };
    editor = mine;
    // what is on the screen may be another text by the time an answer comes
    const isHere = () => editor === mine && !signal.aborted;

    const look = async () => {
      const path = `/translations/matrix?languages=${enc(text.language)}&checks=1&namespace=${enc(string.namespace)}&q=${enc(string.key)}&limit=200`;
      const { data } = await api(projectPath(slug, path), { signal: work.signal });
      const row = data.find((it) => it.key === string.key && it.namespace === string.namespace);
      if (row && isHere()) setHtml(form.querySelector("[data-flaws]"), findingList(openFindings(row.issues?.[text.language]), { writes: false }));
    };

    async function save() {
      const isOther = changed();
      if (busy || !(isOther || unapproved)) return;
      fail(null);
      setHtml(after, "");
      busy = true;
      area.readOnly = true;
      setBusy(button, true);
      const { origin } = asked;
      const typed = area.value;
      const name = { namespace: string.namespace, key: string.key, language: text.language };
      try {
        if (isOther) {
          await api(projectPath(slug, "/translations"), { method: "PUT", body: { ...name, text: typed } });
          Object.assign(text, { text: typed, state: typed ? "translated" : "untranslated" });
          unapproved = approves && !!typed;
        }
        if (unapproved) text.state = (await api(projectPath(slug, "/translations/review"), { method: "POST", body: { ...name, action: "approve" } })).state;
        unapproved = false;
      } catch (err) {
        if (isHere()) fail(err);
        return;
      } finally {
        busy = false;
        if (isHere()) {
          area.readOnly = false;
          setBusy(button, false);
          sync();
        }
      }
      const { isPublic, say: where } = whereItStands(found, text);
      // The site that asked, with the names it gave, and only what everybody gets from its address anyway.
      const as = languages.find((language) => same(language, text.language));
      if (isPublic && as) page.postMessage({ locodeck: "changed", version: 1, namespace: name.namespace, key: name.key, language: as, text: typed }, origin);
      if (!isHere()) return;
      setHtml(after, html`<p>${icon("check")}<span><b>Saved.</b> ${where}</span></p>${closeButton("block")}`);
      after.scrollIntoView({ block: "nearest" });
      look().catch(() => {});
    }

    area.value = asTyped(text.text);
    area.defaultValue = area.value;
    if (!text.is_base && base.text) area.placeholder = base.text;
    if (!text.may_write) setHtml(after, html`<p>${icon("eye")}<span>You can read this text, not change it</span></p>`);
    area.addEventListener("input", () => {
      fail(null);
      setHtml(after, "");
      sync();
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      save();
    });
    form.addEventListener("keydown", (e) => {
      if (e.isComposing || e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (performance.now() >= calmUntil) save();
    });
    form.addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (busy || !btn || !text.may_write) return;
      if (btn.dataset.put) put(btn.dataset.put);
      if (btn.dataset.match) put(asTyped(matches[btn.dataset.match].text), 0, area.value.length);
    });
    for (const btn of root.querySelectorAll("[data-at], [data-tag]")) {
      btn.addEventListener("click", () => {
        if (busy || btn.getAttribute("aria-pressed") === "true") return;
        const go = () => (btn.dataset.at ? open(found, Number(btn.dataset.at), text.language) : open(found, at, btn.dataset.tag));
        if (changed()) unsaved(go);
        else go();
      });
    }
    sync();
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
    look().catch(() => {});
    if (text.may_write && !text.is_base && base.text) {
      findMatches(slug, string, text.language, work.signal).then(
        (all) => {
          if (!isHere() || !all.length) return;
          matches = all;
          const slot = form.querySelector("[data-matches]");
          setHtml(slot, matchList(matches, { slug, row: { ...string, base_text: base.text }, tag: text.language, base: base.language }));
          slot.hidden = false;
          sync();
        },
        // without the memory a text can still be written
        () => {},
      );
    }
    return undefined;
  }

  // Something was typed and not saved, and somebody wants to go on to another text.
  function unsaved(go) {
    const after = root.querySelector(".win__after");
    setHtml(after, html`<p class="is-open">${icon("pencil")}<span>This text isn’t saved</span></p><button type="button" class="btn btn--text btn--lg" data-do="stay">Stay</button><button type="button" class="btn btn--block btn--lg" data-do="drop">Drop it</button>`);
    announce("This text isn’t saved");
    after.querySelector('[data-do="stay"]').addEventListener("click", () => {
      setHtml(after, "");
      root.querySelector("textarea")?.focus({ preventScroll: true });
    });
    after.querySelector('[data-do="drop"]').addEventListener("click", go);
    after.querySelector('[data-do="stay"]').focus();
  }

  root.addEventListener(
    "click",
    async (e) => {
      const btn = e.target.closest("[data-do], [data-action]");
      if (btn?.dataset.do === "close") window.close();
      if (btn?.dataset.action === "switch") {
        await logout();
        if (!signal.aborted) signIn();
      }
    },
    { signal },
  );

  // ---------- the site ----------

  if (!page) return alone();
  sessionStorage.setItem(HAD_PAGE, "1");
  window.addEventListener(
    "message",
    ({ source, origin, data }) => {
      if (source !== page) return;
      const press = readPress(data);
      const host = siteOf(origin);
      if (!press || !host) return;
      page.postMessage({ locodeck: "got", version: 1 }, origin);
      const next = { origin, host, ...press };
      // it says the last press again whenever this page was loaded anew
      if (asked && JSON.stringify(next) === JSON.stringify(asked)) return;
      const take = () => {
        // whoever is logging in goes on with that
        const waits = asked?.origin === origin && root.querySelector("[data-auth]");
        asked = next;
        calm();
        if (getToken()) load();
        else if (!waits) signIn();
      };
      // another site starts over, whatever stands here
      if (asked?.origin === origin && hasDraft()) unsaved(take);
      else take();
    },
    { signal },
  );
  // It says nothing but that somebody listens here, so whoever opened this window may hear it.
  page.postMessage({ locodeck: "ready", version: 1 }, "*");
  if (!getToken()) signIn();
  else paint(bones(3));
  return undefined;
}
