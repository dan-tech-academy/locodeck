// Delivery: the strings of a project at an address of their own, from which apps load them. Each address says
// what stands there, whether that is what the project has, and what stood there before. Below are the sites
// whose texts can be changed on their own pages.
import { api, enc, projectPath } from "../api.js";
import { said } from "../errors.js";
import { listOf, rich, t } from "../i18n.js";
import { may } from "../rights.js";
import { baseLanguage, projectNeeds } from "../session.js";
import { origin } from "../snippets.js";
import { isSince, patch, read } from "../store.js";
import { layered, send as sendBehind } from "../writes.js";
import { el, fmtBytes, fmtDay, fmtNumber, fmtRelative, hostOf, html, nextId, setHtml, setNew, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel, wave } from "../ui/look.js";
import { enter, flip as moving, settle } from "../ui/motion.js";
import { openMenu } from "../ui/menu.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, chip, codeBlock, copyButton, errorBox, fieldError, setBusy, showErrorBox, switchButton } from "../ui/widgets.js";
import { FORMATS, GROUPS, formatOf } from "./formats.js";
import { makerForm, sayBack, sayLost, wireMaker } from "./owned.js";
import { isSameProject, langName, openProject } from "./shared.js";
import { filterChips, openTagFilter, projectTags, readTags, sameTag, writeTags } from "./tags.js";
import { byWhom, messageBack } from "./undo.js";

// languages and versions that show before the rest does
const SHOWN_LANGUAGES = 12;
const SHOWN_VERSIONS = 10;
// where @locodeck/react opens a text, unless its code names another instance
const HOSTED = "https://locodeck.app";

// ---------- in words ----------

/** What an address shows of the project: `level` is the water in its tile, `act` the press that brings it up to date. */
export function stateOf(delivery) {
  // One that is held stays as it is, so what went wrong before it was does not matter any more
  if (delivery.held) return { id: "held", says: t("delivery.state.held", { version: String(delivery.live_version) }), icon: "history", palette: "violet", level: 48, act: t("delivery.follow") };
  if (delivery.error) return { id: "failed", says: t("delivery.state.failed"), icon: "alert-triangle", palette: "coral", level: 18, act: t("do.publish") };
  if (!delivery.pending) return { id: "live", says: t("delivery.state.live"), icon: "check", palette: "mint", level: 100 };
  if (delivery.waits_until) return { id: "waiting", says: Date.parse(delivery.waits_until) - Date.now() < 60_000 ? t("delivery.state.soon") : t("delivery.state.later", { when: fmtRelative(delivery.waits_until) }), more: t("delivery.state.why"), icon: "clock", palette: "amber", level: 48, act: t("delivery.publishNow") };
  if (delivery.automatic) return { id: "going", says: t("delivery.state.going"), palette: "sky", level: 72 };
  return { id: "waiting", says: t("delivery.state.waiting"), icon: "clock", palette: "amber", level: 48, act: t("do.publish") };
}

// What makes other files of an address, unlike its name and whether it goes out by itself.
const IN_FILES = ["format", "languages", "namespaces", "tag", "state"];
/** An address as it is once it has the settings in `body` and before the server has them: other files are not out yet. */
export const changedTo = (delivery, body) => ({
  ...delivery,
  ...body,
  ...(body.format ? { extension: formatOf(body.format).ext } : {}),
  ...(IN_FILES.some((name) => name in body) ? { pending: true, waits_until: null, error: null } : {}),
});

/** Code that loads the texts of an address, for what its format is read by: { id, name, lang, code }, the likeliest first. */
export function snippetsOf(delivery, project) {
  const base = baseLanguage(project)?.tag;
  const tags = delivery.languages ?? project.languages.map((l) => l.tag);
  const language = tags.find((tag) => tag !== base) || tags[0] || base;
  const fallback = language !== base && tags.includes(base) ? base : "";
  // a namespace has a folder of its own, except for the default one
  const namespace = delivery.namespaces && !delivery.namespaces.includes("default") ? delivery.namespaces[0] : "";
  const folder = `${delivery.url}/${namespace ? `${enc(namespace)}/` : ""}`;
  const isJson = delivery.extension === "json";
  const plain = {
    id: "fetch",
    name: "fetch",
    code: `const answer = await fetch(\n  "${folder}${enc(language)}.${delivery.extension}",\n);\nconst texts = await answer.${isJson ? "json" : "text"}();`,
  };
  const react = {
    id: "react",
    name: "React",
    code: `import { Locodeck, useT } from "@locodeck/react";

function Pay() {
  const t = useT(${namespace ? JSON.stringify(namespace) : ""});
  return <button>{t("pay_button")}</button>;
}

<Locodeck
  from="${delivery.url}"
  language="${language}"${fallback ? `\n  fallback="${fallback}"` : ""}${origin() === HOSTED ? "" : `\n  editing="${origin()}"`}
>
  <Pay />
</Locodeck>`,
  };
  const i18next = {
    id: "i18next",
    name: "i18next",
    code: `import i18next from "i18next";
import HttpBackend from "i18next-http-backend";

i18next.use(HttpBackend).init({
  lng: "${language}",${fallback ? `\n  fallbackLng: "${fallback}",` : ""}
  backend: {
    loadPath: "${folder}{{lng}}.json",
  },
});`,
  };
  if (delivery.format === "i18next") return [i18next, plain];
  return isJson ? [react, plain] : [plain];
}

/** The address of a site as somebody types it. Without a scheme it gets the one that goes with it. */
export function siteOf(typed) {
  const text = typed.trim();
  if (!text) throw fieldError("origin", t("delivery.site.needed"));
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i.test(text);
  const full = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `${local ? "http" : "https"}://${text}`;
  const url = URL.canParse(full) ? new URL(full) : null;
  if (!url?.hostname) throw fieldError("origin", t("delivery.site.wrong"));
  if (url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return url.origin;
  throw fieldError("origin", t("delivery.site.https"));
}

// ---------- the parts of an address ----------

const shell = (delivery, manages) => el(html`<section class="delivery" data-id="${delivery.id}" aria-labelledby="delivery-${delivery.id}">
  <div class="tile tile--lang delivery__at">${wave(stateOf(delivery).level, "xl")}
    <div class="delivery__top"><div class="delivery__name"><h2 class="t-head" id="delivery-${delivery.id}"></h2><p class="t-sub" data-part="when"></p></div>${
      manages
        ? html`<div class="row row--tight"><button type="button" class="btn btn--veil" data-do="change" aria-expanded="false">${icon("pencil")}<span>${t("delivery.change")}</span></button><button type="button" class="btn btn--veil btn--icon" data-do="more" aria-haspopup="menu" aria-expanded="false" aria-label="${t("do.moreFor", { name: delivery.name })}">${icon("more-horizontal")}</button></div>`
        : ""
    }</div>
    <div data-part="address"></div>
    <div data-form data-mine hidden></div>
    <div class="delivery__now"><div class="row"><div role="status" data-part="state"></div><div data-part="act"></div></div><div data-part="size"></div></div>
    <div data-part="oops"></div>
  </div>
  <section class="tile delivery__out" aria-label="${t("delivery.out")}" data-part="out"></section>
  <section class="tile delivery__past" aria-label="${t("delivery.versions")}" data-part="past"></section>
  <section class="tile tile--ink delivery__use" aria-label="${t("delivery.use")}" data-part="use"></section>
</section>`);

const addressPart = ({ url }) => {
  const at = url.lastIndexOf("/") + 1;
  return html`<div class="address"><span class="address__url">${url.slice(0, at)}<b>${url.slice(at)}</b></span>${copyButton(url, { label: t("do.copy"), withLabel: true, variant: "primary", size: "lg" })}</div>`;
};
const statePart = (delivery, state) =>
  html`<span class="chip chip--big">${state.icon ? icon(state.icon) : html`<span class="spinner" aria-hidden="true"></span>`}${state.says}</span>${state.id === "held" && delivery.pending ? html`<span class="t-sub">${t("delivery.newerWait")}</span>` : state.more ? html`<span class="t-sub">${state.more}</span>` : ""}`;
const sizePart = (delivery) =>
  html`<dl class="tally"><div><dt>${t("delivery.texts", { n: delivery.strings })}</dt><dd class="num">${fmtNumber(delivery.strings)}</dd></div><div><dt>${t("delivery.inFiles", { n: delivery.files })}</dt><dd class="num">${fmtBytes(delivery.bytes)}</dd></div></dl>`;

// The texts that the format has no place for: the server names the first of them.
const missingPart = ({ missing_strings: count, missing }) =>
  count
    ? html`<details class="left"><summary class="chip chip--warn">${icon("alert-triangle")}${t("delivery.leftOut", { n: count })}</summary><ul tabindex="0" aria-label="${t("fileIn.leftOut")}">${missing.map(
        (x) => html`<li><b>${x.key}</b><span>${x.language}: ${said(x.reason)}</span></li>`,
      )}${count > missing.length ? html`<li>${t("fileIn.more", { n: count - missing.length })}</li>` : ""}</ul></details>`
    : "";

// what a chip says by its icon, for a screen reader
const heard = (words) => html`<span class="sr-only">${words}</span>`;

function outPart(delivery, languages) {
  const tags = delivery.languages ?? languages.map((l) => l.tag);
  const shown = tags.length > SHOWN_LANGUAGES ? tags.slice(0, SHOWN_LANGUAGES - 1) : tags;
  const nameOf = (tag) => langName(languages.find((l) => l.tag === tag) || { tag });
  return html`<h3 class="t-title">${t("delivery.goesOut")}</h3>
    <div class="row row--tight">${shown.map((tag) => html`<span data-tip="${nameOf(tag)}">${langShape(tag, { size: 52, label: tagLabel(tag, nameOf(tag)) })}</span>`)}${tags.length > shown.length ? chip(t("fileIn.more", { n: tags.length - shown.length })) : ""}</div>
    <div class="chips">${delivery.languages ? "" : chip(t("word.allLanguages"), "", { icon: "languages" })}${chip(formatOf(delivery.format).name, "", { icon: "files" })}${
      delivery.state === "reviewed" ? chip(t("delivery.approvedOnly"), "", { icon: "check-double" }) : delivery.state === "translated" ? chip(t("delivery.notApproved"), "", { icon: "eye" }) : chip(t("delivery.everyText"), "", { icon: "strings" })
    }${delivery.automatic ? chip(t("delivery.byItself"), "", { icon: "refresh-cw" }) : chip(t("delivery.byHand"), "", { icon: "cursor" })}${(delivery.namespaces || []).map((name) => html`<span class="chip">${icon("folder")}${rich("delivery.namespace", { name, s: heard })}</span>`)}${readTags(delivery.tag).map(
      ({ tag, not }) => html`<span class="chip">${icon(not ? "minus" : "tag")}${rich(not ? "delivery.withoutTag" : "delivery.withTag", { tag, s: heard })}</span>`,
    )}</div>
    ${missingPart(delivery)}`;
}

function usePart(delivery, project, chosen) {
  const all = snippetsOf(delivery, project);
  const { id, code } = all.find((s) => s.id === chosen) || all[0];
  return html`<div class="delivery__with"><h3 class="t-title">${t("delivery.inYourApp")}</h3>${
    all.length > 1 ? html`<div class="group group--ink" role="group" aria-label="${t("delivery.with")}">${all.map((s) => html`<button type="button" class="btn" data-do="use:${s.id}" aria-pressed="${String(s.id === id)}">${s.name}</button>`)}</div>` : ""
  }</div>${codeBlock(code, { lang: "html", label: t("delivery.copyCode") })}`;
}

const nameOfVersion = (v) => t(v.live ? "delivery.versionLive" : "delivery.version", { version: String(v.version) });

// The versions side by side, as high as many files changed in them, the newest at the end.
function pastPart({ versions, all, open, failed }, manages) {
  const head = (more = "") => html`<div class="delivery__with"><h3 class="t-title">${t("delivery.versions")}</h3>${more}</div>`;
  if (failed) return html`${head()}${errorBox({ box: true, err: failed })}<p><button type="button" class="btn" data-do="versions">${icon("refresh-cw")}<span>${t("do.tryAgain")}</span></button></p>`;
  if (!versions) return html`${head()}<div class="bones" role="status" aria-label="${t("doing.loading")}"><i></i></div>`;
  const some = !all && versions.length > SHOWN_VERSIONS && versions.findIndex((v) => v.live) < SHOWN_VERSIONS;
  const shown = (some ? versions.slice(0, SHOWN_VERSIONS) : [...versions]).reverse();
  const most = Math.log1p(Math.max(...versions.map((v) => v.changed_files), 1));
  const pressed = versions.find((v) => v.version === open);
  // one of them can be reached with Tab, and the others from there with the arrows
  const stop = shown.find((v) => v === pressed) || shown.find((v) => v.live) || shown.at(-1);
  return html`${head(some ? html`<button type="button" class="btn btn--sm" data-do="older">${icon("history")}<span>${t("delivery.older", { n: versions.length - SHOWN_VERSIONS })}</span></button>` : "")}
    <div class="past" role="group" aria-label="${t("delivery.versionsInOrder")}">${shown.map(
      (v) => html`<button type="button" class="past__one${v.live ? " is-live" : ""}" style="--tall:${Math.round((Math.log1p(v.changed_files) / most) * 100)}" data-do="version:${v.version}" aria-pressed="${String(v === pressed)}" aria-label="${nameOfVersion(v)}" tabindex="${v === stop ? 0 : -1}"><span class="num">${v.version}</span></button>`,
    )}</div>
    ${pressed ? versionPart(pressed, manages) : ""}`;
}

const NAMED = 3;
const filesOf = (v) => listOf(v.changed.slice(0, NAMED), "unit");
const versionPart = (v, manages) => html`<div class="past__say">
  <div class="grow"><b>${nameOfVersion(v)}</b>
    <span>${v.by.type === "delivery" ? rich("delivery.madeByItself", { when: timeAgo(v.created_at) }) : rich("delivery.madeBy", { when: timeAgo(v.created_at), who: byWhom(v.by) })}</span>
    <span>${t("delivery.filesChanged", { n: v.changed_files })}</span>
    ${v.changed.length ? html`<span class="t-label">${v.changed_files > NAMED ? t("delivery.filesAndMore", { files: filesOf(v), n: v.changed_files - NAMED }) : filesOf(v)}</span>` : ""}</div>
  ${manages && !v.live ? html`<button type="button" class="btn btn--primary" data-do="back">${icon("undo")}<span>${t("delivery.bringBack")}</span></button>` : ""}
</div>`;

// ---------- what goes out, to choose ----------

// one language in a file, which is what an address is for
const formatItems = (chosen, onPick) =>
  GROUPS.flatMap((group) => {
    const formats = FORMATS.filter((f) => f.group === group.id && !f.many);
    return formats.length ? [{ type: "header", label: group.name }, ...formats.map((f) => ({ label: f.name, meta: `.${f.ext}`, current: f.id === chosen, onSelect: () => onPick(f.id) }))] : [];
  });

const namesIn = (text) => [...new Set(text.split(",").map((name) => name.trim()).filter(Boolean))];

/**
 * The form of an address in `box`, for a new one, which begins with `name`, or for `delivery`. `send(body)`
 * stores it, and for one that exists `send(body, fields)` gets what is another now. `onDone` has its answer.
 */
function openForm(box, { project, slug, tags, signal, delivery = null, name = "", send, onDone, onCancel }) {
  const { languages } = project;
  const now = { format: delivery?.format ?? "json", all: !delivery?.languages, some: new Set(delivery?.languages ?? languages.map((l) => l.tag)), tagged: readTags(delivery?.tag) };
  const id = nextId("delivery");
  const flip = (label, name, checked) => html`<label class="flip"><span>${label}</span>${switchButton({ checked, label, attrs: `data-flip="${name}"` })}</label>`;
  setHtml(
    box,
    makerForm({
      fields: html`<div class="field"><label for="${id}">${t("word.name")}</label><input id="${id}" name="name" value="${delivery?.name ?? name}" maxlength="100" autocomplete="off" /></div>
        <div class="goes__langs" data-langs></div>
        <div class="row row--tight"><button type="button" class="btn" data-format aria-haspopup="menu" aria-expanded="false"></button>
          <label class="mini-field">${t("delivery.namespaces")}<input name="namespaces" value="${(delivery?.namespaces ?? []).join(", ")}" placeholder="${t("files.allNamespaces")}" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
          <button type="button" class="btn" data-tags aria-haspopup="dialog" aria-expanded="false">${icon("tag")}<span>${t("word.tags")}</span></button><span class="goes__tags" data-tagged></span></div>
        <div class="goes__flips">${flip(t("delivery.approvedOnly"), "approved", delivery?.state === "reviewed")}${flip(t("delivery.automatic"), "automatic", delivery?.automatic ?? true)}</div>`,
      end: delivery ? "" : html`<p class="public">${icon("eye")}<span>${t("delivery.public")}</span></p>`,
      submit: t(delivery ? "do.save" : "delivery.make"),
      cancel: t("do.cancel"),
    }),
  );
  box.hidden = false;
  const form = box.querySelector("form");
  form.classList.add("goes");
  const $ = (sel) => form.querySelector(sel);

  const paintLanguages = () =>
    setHtml(
      $("[data-langs]"),
      html`<button type="button" class="chip chip--tap" data-all aria-pressed="${String(now.all)}">${icon("languages")}<span>${t("word.allLanguages")}</span></button><div class="deck deck--s" role="group" aria-label="${t("word.languages")}">${languages.map(
        (l) => html`<button type="button" class="lang ${langClass(l.tag)}" data-tag="${l.tag}" aria-pressed="${String(now.some.has(l.tag))}" aria-label="${tagLabel(l.tag, langName(l))}" data-tip="${langName(l)}">${langShape(l.tag, { own: false })}</button>`,
      )}</div>`,
    );
  const paintFormat = () => {
    setHtml($("[data-format]"), html`${icon("files")}<span>${formatOf(now.format).name}</span>${icon("chevron-down")}`);
    $("[data-format]").setAttribute("aria-label", t("formats.now", { format: formatOf(now.format).name }));
  };
  const paintTags = () => setHtml($("[data-tagged]"), html`${filterChips(now.tagged)}`);
  paintLanguages();
  paintFormat();
  paintTags();

  const isOn = (name) => $(`[data-flip="${name}"]`).getAttribute("aria-checked") === "true";
  const said = () => {
    const namespaces = namesIn(form.elements.namespaces.value);
    return {
      name: form.elements.name.value.trim(),
      format: now.format,
      languages: now.all ? null : languages.map((l) => l.tag).filter((tag) => now.some.has(tag)),
      namespaces: namespaces.length ? namespaces : null,
      tag: writeTags(now.tagged),
      state: isOn("approved") ? "reviewed" : "translated,reviewed",
      automatic: isOn("automatic"),
    };
  };
  const before = said();

  form.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    if (btn.dataset.flip) btn.setAttribute("aria-checked", String(!isOn(btn.dataset.flip)));
    else if ("cancel" in btn.dataset) onCancel();
    else if ("all" in btn.dataset) {
      now.all = !now.all;
      now.some = new Set(languages.map((l) => l.tag));
      paintLanguages();
      $("[data-all]").focus({ preventScroll: true });
    } else if (btn.dataset.tag) {
      const { tag } = btn.dataset;
      // an address has one language at least
      if (now.some.has(tag) && now.some.size === 1) return;
      if (!now.some.delete(tag)) now.some.add(tag);
      now.all = false;
      paintLanguages();
      $(`[data-tag="${CSS.escape(tag)}"]`).focus({ preventScroll: true });
    } else if ("format" in btn.dataset) {
      openMenu(btn, {
        label: t("formats.label"),
        items: formatItems(now.format, (format) => {
          now.format = format;
          paintFormat();
        }),
      });
    } else if ("tags" in btn.dataset) {
      openTagFilter(btn, {
        slug,
        tags,
        filter: () => now.tagged,
        onFilter: (next) => {
          now.tagged = next;
          paintTags();
        },
        signal,
      });
    } else if (btn.dataset.action === "tag-off") {
      now.tagged = now.tagged.filter((f) => !sameTag(f.tag, btn.dataset.name));
      paintTags();
      $("[data-tags]").focus({ preventScroll: true });
    }
  });
  form.addEventListener("keydown", (e) => e.key === "Escape" && !e.defaultPrevented && onCancel());
  wireMaker(form, {
    signal,
    busy: t(delivery ? "doing.saving" : "doing.making"),
    send: async () => {
      const body = said();
      if (!body.name) throw fieldError("name", t("delivery.needsName"));
      if (!delivery) return send(body);
      return send(body, Object.keys(body).filter((field) => JSON.stringify(body[field]) !== JSON.stringify(before[field])));
    },
    onDone,
  });
  form.elements.name.focus();
}

function shutForm(box) {
  box.hidden = true;
  box.replaceChildren();
}

// ---------- no address yet ----------

const SAMPLE_KEY = "buy_button";
// how long a text is on its way in the picture
const ON_ITS_WAY = 700;

// A text on the left, and an app on the right that has it a moment later. It can be tried.
const firstTile = (manages) => html`<section class="tile tile--lang l-mint begin" aria-labelledby="begin">
  <h2 class="t-display" id="begin">${t("delivery.begin")}</h2>
  <div class="play" data-play>
    <label class="play__text"><span class="t-label">${SAMPLE_KEY}</span><input value="${t("delivery.sample")}" maxlength="24" autocomplete="off" spellcheck="false" aria-label="${t("delivery.tryIt")}" /></label>
    <span class="play__way" aria-hidden="true"><i class="wiggle"></i>${icon("arrow-right")}</span>
    <div class="play__app"><div class="play__trip" aria-hidden="true"><span class="shape shape--strong s-cookie9">${icon("seat")}</span><i></i><i></i></div><output class="play__button" aria-label="${t("delivery.inTheApp")}">${t("delivery.sample")}</output></div>
  </div>
  <div data-form data-mine hidden></div>
  <div class="begin__do" data-begin>${
    manages
      ? html`<p class="public">${icon("eye")}<span>${t("delivery.public")}</span></p>${errorBox({ box: true })}<div class="row row--tight"><button type="button" class="btn btn--lang btn--lg" data-do="make">${t("delivery.make")}</button><button type="button" class="btn btn--text btn--lg" data-do="choose">${t("delivery.choose")}</button></div>`
      : html`<p class="public">${icon("info")}<span>${t("delivery.notYours")}</span></p>`
  }</div>
</section>`;

function play(box, signal) {
  const input = box.querySelector("input");
  const app = box.querySelector("output");
  const sample = t("delivery.sample");
  let timer = 0;
  const arrive = () => {
    clearTimeout(timer);
    box.classList.add("is-going");
    timer = setTimeout(() => {
      box.classList.remove("is-going");
      // an app without the text shows its key
      app.textContent = input.value.trim() || SAMPLE_KEY;
      app.classList.remove("is-new");
      // a new layout in between, so that it moves again
      void app.offsetWidth;
      app.classList.add("is-new");
    }, ON_ITS_WAY);
  };
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  input.addEventListener("input", arrive);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  // it is typed once by itself, unless somebody types there
  const [first] = sample.split(" ");
  input.value = app.textContent = first;
  let letters = first.length;
  const type = () => {
    if (input.value !== sample.slice(0, letters)) return;
    if (letters === sample.length || document.activeElement === input) return arrive();
    input.value = sample.slice(0, ++letters);
    timer = setTimeout(type, 110);
  };
  timer = setTimeout(type, 900);
}

// ---------- the sites ----------

const sitesTile = (manages) => html`<section class="tile list sites" aria-labelledby="sites">
  <div class="list__top"><h2 class="t-head" id="sites">${t("delivery.sites")}</h2>${manages ? html`<button type="button" class="btn btn--lg" data-site-new aria-expanded="false" aria-describedby="sites">${icon("plus")}<span>${t("do.add")}</span></button>` : ""}</div>
  <p class="t-sub">${rich("delivery.sitesText", { code: (words) => html`<code class="inline">${words}</code>` })}</p>
  <div data-make data-mine hidden></div>
  <div data-list></div>
</section>`;

const siteRow = (site, manages) => html`<li data-site="${site.origin}">
  <span class="shape s-cookie6 l-sky" aria-hidden="true">${icon("globe")}</span>
  <span class="grow"><b>${site.origin}</b><span class="t-label">${t("delivery.site.since", { day: fmtDay(site.created_at) })}</span></span>
  ${manages ? html`<button type="button" class="btn btn--text" data-site-off aria-label="${t("delivery.site.remove", { site: hostOf(site.origin) })}">${t("do.remove")}</button>` : ""}
</li>`;

function wireSites(tile, { ctx, path, manages, sites }) {
  const { signal } = ctx;
  const make = tile.querySelector("[data-make]");
  const list = tile.querySelector("[data-list]");
  const opener = tile.querySelector("[data-site-new]");
  const paint = () => {
    setNew(list, sites.length ? html`<ul>${sites.map((site) => siteRow(site, manages))}</ul>` : html`<p class="muted list__none">${t("delivery.site.none")}</p>`);
  };
  const all = layered([...sites], () => {
    // the same list as the page has, which goes by it whether the sites are shown
    sites.splice(0, sites.length, ...all.now);
    patch(path, (kept) => ({ ...kept, data: all.now }), null, ctx);
    if (!signal.aborted) moving(rows, paint, { key: (li) => li.dataset.site, inside: list });
  });
  const rows = () => list.querySelectorAll("li");
  const withOne = (site) => (before) => [...before.filter((it) => it.origin !== site.origin), before.find((it) => it.origin === site.origin) ?? site].sort((a, b) => (a.origin < b.origin ? -1 : 1));
  const without = (origin) => (before) => before.filter((it) => it.origin !== origin);
  // one after the other, so that one taken off and brought back is there in the end
  const change = (of, work) => all.change(of, () => sendBehind(path, work).then(() => undefined));
  const add = (origin) => change(withOne({ origin, created_at: new Date().toISOString() }), () => api(path, { method: "POST", body: { origin } }));
  paint();
  if (!manages) return all.take;

  const shut = () => {
    settle(rows, () => shutForm(make));
    opener.setAttribute("aria-expanded", "false");
    setHtml(opener, html`${icon("plus")}<span>${t("do.add")}</span>`);
    opener.focus({ preventScroll: true });
  };
  const addBehind = async (origin) => {
    try {
      await add(origin);
      if (!signal.aborted) announce(t("delivery.site.added", { site: hostOf(origin) }));
    } catch (err) {
      // back to where it was typed, unless the next one is being typed there
      if (!ctx.isLeft && make.hidden) openMake();
      const form = make.querySelector("form");
      const field = form?.elements.origin;
      if (ctx.isLeft || (field.value.trim() && field.value !== origin)) return sayLost(err, t("delivery.notSaved", { name: hostOf(origin) }), { again: () => addBehind(origin), typed: origin });
      field.value = origin;
      sayBack(form, err, t("delivery.notSaved", { name: hostOf(origin) }));
    }
  };
  const openMake = () => {
    const id = nextId("site");
    setHtml(
      make,
      makerForm({
        fields: html`<div class="field field--block"><label for="${id}">${t("delivery.site.address")}</label><input id="${id}" name="origin" inputmode="url" placeholder="https://example.com" maxlength="300" autocomplete="off" autocapitalize="off" spellcheck="false" /></div>`,
        submit: t("do.add"),
      }),
    );
    make.hidden = false;
    opener.setAttribute("aria-expanded", "true");
    setHtml(opener, html`${icon("x")}<span>${t("do.close")}</span>`);
    const form = make.querySelector("form");
    wireMaker(form, {
      signal,
      busy: t("doing.adding"),
      send: async (fd) => siteOf(String(fd.get("origin") || "")),
      onDone: (origin) => {
        shut();
        addBehind(origin);
      },
    });
  };
  opener.addEventListener("click", () => {
    if (!make.hidden) return shut();
    settle(rows, openMake);
    enter(make.firstElementChild, "drop");
    make.querySelector("input").focus();
  });
  make.addEventListener("keydown", (e) => e.key === "Escape" && shut());

  list.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-site-off]");
    if (!btn) return;
    const { site: origin } = btn.closest("[data-site]").dataset;
    const at = sites.findIndex((it) => it.origin === origin);
    const done = change(without(origin), () =>
      api(`${path}?origin=${enc(origin)}`, { method: "DELETE" }).catch((err) => {
        // somebody else was faster
        if (err.status !== 404) throw err;
      }),
    );
    (list.querySelectorAll("[data-site-off]")[Math.min(at, sites.length - 1)] || opener).focus({ preventScroll: true });
    try {
      await done;
    } catch (err) {
      return toastError(err, t("delivery.stillThere", { name: hostOf(origin) }));
    }
    messageBack(t("delivery.site.off", { site: hostOf(origin) }), { failed: t("delivery.site.notBack", { site: hostOf(origin) }), back: () => add(origin) });
  });
  return all.take;
}

// ---------- the page ----------

const bar = (slug, end = "") => html`<header class="bar">
  <a class="btn btn--block btn--lg btn--icon" href="#/p/${enc(slug)}/io" aria-label="${t("delivery.back")}" data-tip="${t("delivery.back")}">${icon("arrow-left")}</a>
  <h1 class="t-display">${t("delivery.title")}</h1><span class="grow"></span>${end}
</header>`;

// While changes are on their way the page asks again, soon at first and then ever more rarely.
const FIRST_LOOK = 1500;
const LOOKS_GROW = 1.6;
const LAST_LOOK = 60_000;

const versionsOf = (slug, id) => projectPath(slug, `/deliveries/${enc(id)}/versions`);
/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = async ({ params: { slug } }) => {
  const paths = projectNeeds(slug, "/sites", "/deliveries");
  const { data } = (await Promise.all(paths.map((path) => read(path)))).at(-1);
  return [...paths, ...data.map(({ id }) => versionsOf(slug, id))];
};

export async function render(ctx) {
  const { slug } = ctx.params;
  const { signal } = ctx;
  ctx.setTitle(t("delivery.title"));
  setHtml(ctx.root, html`${bar(slug)}<div class="tile bone delivery__bone"></div>`);
  const loaded = await openProject(ctx, "/deliveries", "/sites");
  if (!loaded) return;
  const [project, { data: found }, { data: sites }] = loaded;
  ctx.setTitle(t("delivery.title"), project.name);
  const manages = may(project.access, "manage");
  const path = projectPath(slug, "/deliveries");
  const tags = projectTags(slug, signal);

  setHtml(
    ctx.root,
    html`${bar(slug, manages ? html`<button type="button" class="btn btn--primary btn--lg" data-new aria-expanded="false" hidden>${icon("plus")}<span>${t("do.new")}</span></button>` : "")}
      <div class="deliveries"><section class="tile" aria-label="${t("delivery.newAddress")}" data-another data-mine hidden></section><div data-first></div><div class="deliveries" data-all></div>${sitesTile(manages)}</div>`,
  );
  const $ = (sel) => ctx.root.querySelector(sel);
  const opener = $("[data-new]");
  const another = $("[data-another]");

  const all = layered([], () => show(all.now));
  let deliveries = [];
  // what is open in each: its element, its versions, the one that was pressed, the code that was chosen, and of
  // its settings those that came back with an error, and how often they were saved
  const views = new Map();
  const drawn = new WeakMap();

  // Draws a part anew only when it says something else, so that what is read, open or focused stays.
  const draw = (view, name, markup) => {
    const part = view.root.querySelector(`[data-part="${name}"]`);
    const text = String(markup);
    if (drawn.get(part) === text) return;
    drawn.set(part, text);
    const held = part.contains(document.activeElement) ? document.activeElement : null;
    setHtml(part, markup);
    if (held) ((held.dataset.do && part.querySelector(`[data-do="${CSS.escape(held.dataset.do)}"]`)) || part.querySelector('[aria-pressed="true"]') || view.root.querySelector("[data-copy]")).focus({ preventScroll: true });
  };
  // a version that is new comes in at the end, and the others make room
  const paintPast = (view) => {
    const bars = () => view.root.querySelectorAll(".past__one");
    const place = () => draw(view, "past", pastPart(view, manages));
    if (bars().length) moving(bars, place, { gone: "fade", key: (bar) => bar.dataset.do, inside: view.root });
    else place();
  };
  const paint = (view) => {
    const { delivery, root } = view;
    const state = stateOf(delivery);
    root.className = `delivery l-${state.palette}`;
    root.dataset.state = state.id;
    root.querySelector(".wave").style.setProperty("--level", state.level);
    root.querySelector("h2").textContent = delivery.name;
    root.querySelector('[data-do="more"]')?.setAttribute("aria-label", t("do.moreFor", { name: delivery.name }));
    draw(view, "when", rich("delivery.published", { when: timeAgo(delivery.published_at) }));
    draw(view, "address", addressPart(delivery));
    draw(view, "state", statePart(delivery, state));
    draw(view, "act", manages && state.act ? html`<button type="button" class="btn btn--lang btn--lg" data-do="publish">${state.act}</button>` : "");
    draw(view, "size", sizePart(delivery));
    draw(view, "oops", state.id === "failed" ? errorBox({ box: true, err: said(delivery.error) }) : "");
    draw(view, "out", outPart(delivery, project.languages));
    draw(view, "use", usePart(delivery, project, view.use));
    paintPast(view);
  };

  const loadVersions = async (view, { again = false } = {}) => {
    const { id, version, live_version: live } = view.delivery;
    const from = versionsOf(slug, id);
    view.of = `${version} ${live}`;
    // the first ones are drawn from what is kept, which app.js asks for again
    const fresh = again || (view.asked > 0 && !isSince(from, view.asked));
    view.asked = Date.now();
    try {
      const { data } = await read(from, { signal, fresh });
      if (signal.aborted || view.of !== `${version} ${live}`) return;
      Object.assign(view, { versions: data, failed: null });
    } catch (err) {
      if (signal.aborted) return;
      // the ones that are there still tell what they told, and are asked for again with the next look
      if (view.versions) view.of = "";
      else view.failed = err;
    }
    paintPast(view);
  };

  // Draws the addresses as they are now.
  const show = (next) => {
    const isFirst = !views.size && !$("[data-first]").firstElementChild;
    deliveries = next;
    patch(path, (kept) => ({ ...kept, data: next }), null, ctx);
    if (signal.aborted) return;
    if (isFirst) place(next);
    else moving(blocks, () => place(next), { gone: "fade" });
  };
  const blocks = () => ctx.root.querySelectorAll(".delivery, .begin, .sites");
  const place = (next) => {
    const list = $("[data-all]");
    let lost = false;
    for (const [id, view] of views) {
      if (next.some((d) => d.id === id)) continue;
      lost ||= view.root.contains(document.activeElement);
      view.root.remove();
      views.delete(id);
    }
    for (const delivery of next) {
      let view = views.get(delivery.id);
      if (!view) {
        view = { root: shell(delivery, manages), versions: null, all: false, open: null, use: "", failed: null, of: "", asked: 0, unsure: new Set(), saves: 0 };
        views.set(delivery.id, view);
        list.append(view.root);
      }
      view.delivery = delivery;
      paint(view);
      if (view.of !== `${delivery.version} ${delivery.live_version}`) loadVersions(view);
    }
    list.hidden = !next.length;
    if (opener) opener.hidden = !next.length;
    // what the sites are for begins with an address
    $(".sites").hidden = !next.length && !sites.length;
    const first = $("[data-first]");
    if (next.length) first.replaceChildren();
    else if (!first.firstElementChild) {
      setHtml(first, firstTile(manages));
      play(first.querySelector("[data-play]"), signal);
    }
    // the keyboard goes on where the next one is made
    if (lost) ((next.length ? opener : $('[data-do="make"]')) || $(".bar a")).focus({ preventScroll: true });
    watch();
  };
  const withOne = (delivery) => (before) => (before.some((d) => d.id === delivery.id) ? before.map((d) => (d.id === delivery.id ? delivery : d)) : [...before, delivery]);
  const put = (delivery) => all.take(withOne(delivery));

  // ---------- keeping up ----------

  // counts what is done here: an answer that was asked for before it says what was
  let turn = 0;
  let wait = FIRST_LOOK;
  let timer = 0;
  const reload = async () => {
    const mine = turn;
    // without an answer the page stays as it is
    const res = await read(path, { signal, fresh: true }).catch(() => null);
    if (res && mine === turn) all.take(res.data);
  };
  function watch() {
    clearTimeout(timer);
    if (signal.aborted || document.hidden || !deliveries.some((d) => d.pending)) return;
    timer = setTimeout(async () => {
      wait = Math.min(wait * LOOKS_GROW, LAST_LOOK);
      await reload();
      watch();
    }, wait);
  }
  const watchClosely = () => {
    wait = FIRST_LOOK;
    watch();
  };
  document.addEventListener("visibilitychange", watchClosely, { signal });
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  ctx.refresh = reload;

  // ---------- what is pressed ----------

  /** Asks the server for something that changes an address, and shows what it is then. `btn` waits for it. */
  const act = async (btn, { failed, busy = "", work, after = () => {} }) => {
    turn++;
    setBusy(btn, true, busy);
    let done = null;
    try {
      done = await work();
    } catch (err) {
      if (signal.aborted) return;
      toastError(err, failed);
    } finally {
      turn++;
    }
    if (signal.aborted) return;
    // the button has the focus again before another one can take its place
    setBusy(btn, false);
    if (done) {
      if (done.id) put(done);
      after(done);
    } else reload();
    watchClosely();
  };
  const post = (delivery, end) => api(`${path}/${enc(delivery.id)}${end}`, { method: "POST" });

  const drop = (view, btn) =>
    act(btn, {
      failed: t("delivery.stillThere", { name: view.delivery.name }),
      work: () => api(`${path}/${enc(view.delivery.id)}`, { method: "DELETE" }),
      after: () => {
        toast(t("delivery.deleted", { name: view.delivery.name }));
        all.take((before) => before.filter((d) => d.id !== view.delivery.id));
      },
    });
  const openMore = (view, btn) =>
    openMenu(btn, {
      align: "end",
      label: t("do.moreFor", { name: view.delivery.name }),
      items: [
        {
          label: t("delivery.replace"),
          description: t("delivery.replaceText"),
          icon: "link",
          ask: t("delivery.replaceAsk"),
          onSelect: () =>
            act(btn, {
              failed: t("delivery.notReplaced"),
              work: () => api(`${path}/${enc(view.delivery.id)}`, { method: "PATCH", body: { new_address: true } }),
              after: () => toast(t("delivery.replaced"), { detail: t("delivery.replacedText") }),
            }),
        },
        { label: t("do.delete"), description: t("delivery.deleteText"), icon: "trash", danger: true, ask: t("delivery.deleteAsk"), onSelect: () => drop(view, btn) },
      ],
    });

  const openChange = (view, btn) => {
    const box = view.root.querySelector("[data-form]");
    const shut = () => {
      settle(blocks, () => shutForm(box));
      btn.setAttribute("aria-expanded", "false");
      btn.focus({ preventScroll: true });
    };
    if (!box.hidden) return shut();
    btn.setAttribute("aria-expanded", "true");
    view.unsure.clear();
    openForm(box, {
      project,
      slug,
      tags,
      signal,
      delivery: view.delivery,
      send: (body, fields) => ({ form: box.querySelector("form"), body, fields }),
      onCancel: shut,
      onDone: ({ form, body, fields }) => {
        shut();
        change(view, body, fields, (err) => {
          // the same form again, with all that was chosen, unless another one is open by now
          if (box.hidden) {
            box.replaceChildren(form);
            box.hidden = false;
            btn.setAttribute("aria-expanded", "true");
          }
          sayBack(box.querySelector("form"), err, t("delivery.notSaved", { name: body.name }));
        });
      },
    });
  };
  // The address has its new settings at once, and they are sent behind it: the `fields` of `body` that are
  // another now, and with them those that came back with an error, which may be stored all the same.
  const change = async (view, body, fields, back) => {
    const { id } = view.delivery;
    const other = () => Object.fromEntries([...new Set([...fields, ...view.unsure])].map((field) => [field, body[field]]));
    if (!Object.keys(other()).length) return;
    const mine = ++view.saves;
    turn++;
    try {
      await all.change(
        (before) => before.map((d) => (d.id === id ? changedTo(d, other()) : d)),
        () =>
          sendBehind(["delivery", id], async () => {
            const sent = other();
            try {
              const done = await api(`${path}/${enc(id)}`, { method: "PATCH", body: sent });
              for (const field of Object.keys(sent)) view.unsure.delete(field);
              turn++;
              return withOne(done);
            } catch (err) {
              for (const field of Object.keys(sent)) view.unsure.add(field);
              // the settings are kept also when nothing could be published with them
              turn++;
              await reload();
              throw err;
            }
          }),
      );
    } catch (err) {
      // the next one, which waited for this, takes along what it did not store
      if (mine !== view.saves) return;
      if (!ctx.isLeft && views.has(id)) back(err);
      else sayLost(err, t("delivery.notSaved", { name: body.name }), { again: () => change(view, body, fields, back) });
      return;
    }
    if (signal.aborted) return;
    announce(t("word.saved"));
    watchClosely();
  };

  // the form of a new address in `box`, and `shut` for when it is done
  const openNew = (box, shut) =>
    openForm(box, {
      project,
      slug,
      tags,
      signal,
      // two of one name could not be told apart
      name: deliveries.some((d) => d.name === t("delivery.firstName")) ? "" : t("delivery.firstName"),
      send: (body) => api(path, { method: "POST", body }),
      onCancel: shut,
      onDone: (made) => {
        shut();
        arrived(made);
      },
    });
  const arrived = (made) => {
    turn++;
    put(made);
    const { root } = views.get(made.id);
    root.scrollIntoView({ block: "nearest" });
    root.querySelector("[data-copy]").focus({ preventScroll: true });
    announce(t("delivery.live"));
  };

  opener?.addEventListener("click", () => {
    const shut = () => {
      shutForm(another);
      opener.setAttribute("aria-expanded", "false");
      opener.focus({ preventScroll: true });
    };
    if (!another.hidden) return shut();
    opener.setAttribute("aria-expanded", "true");
    openNew(another, shut);
  });
  $("[data-first]").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-do]");
    const box = $("[data-first] [data-form]");
    const begin = $("[data-begin]");
    if (btn?.dataset.do === "choose") {
      begin.hidden = true;
      openNew(box, () => {
        shutForm(box);
        begin.hidden = false;
        btn.focus({ preventScroll: true });
      });
    } else if (btn?.dataset.do === "make") {
      const oops = begin.querySelector(".oops");
      showErrorBox(oops, null);
      setBusy(btn, true, t("doing.making"));
      try {
        const made = await api(path, { method: "POST", body: {} });
        if (!signal.aborted) arrived(made);
      } catch (err) {
        if (signal.aborted) return;
        setBusy(btn, false);
        showErrorBox(oops, err);
      }
    }
  });

  $("[data-all]").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-do]");
    const view = btn && views.get(btn.closest("[data-id]").dataset.id);
    if (!view) return;
    const [what, which] = btn.dataset.do.split(":");
    const { delivery } = view;
    if (what === "change") openChange(view, btn);
    else if (what === "more") openMore(view, btn);
    else if (what === "publish") act(btn, { failed: t("delivery.state.failed"), busy: t("delivery.state.going"), work: () => post(delivery, "/publish") });
    else if (what === "back") act(btn, { failed: t("delivery.notBroughtBack"), work: () => post(delivery, `/versions/${view.open}/live`), after: () => announce(t("delivery.nowLive", { version: String(view.open) })) });
    else if (what === "use") {
      view.use = which;
      draw(view, "use", usePart(delivery, project, which));
    } else if (what === "version" || what === "older") {
      if (what === "older") view.all = true;
      else view.open = view.open === Number(which) ? null : Number(which);
      paintPast(view);
      if (what === "version") enter(view.root.querySelector(".past__say"));
      const says = view.root.querySelectorAll(".past__say .grow > *");
      if (what === "version" && says.length) announce([...says].map((x) => x.textContent).join(", "));
    } else if (what === "versions") {
      view.failed = null;
      paintPast(view);
      loadVersions(view, { again: true });
    }
  });
  $("[data-all]").addEventListener("keydown", (e) => {
    const one = e.target.closest(".past__one");
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity }[e.key];
    if (!one || !step) return;
    e.preventDefault();
    const all = [...one.parentElement.children];
    const next = all[Math.max(0, Math.min(all.length - 1, all.indexOf(one) + step))];
    one.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  });

  const takeSites = wireSites($(".sites"), { ctx, path: projectPath(slug, "/sites"), manages, sites });
  ctx.renew = async () => {
    const mine = turn;
    const now = await openProject(ctx, "/deliveries", "/sites");
    if (!now) return true;
    takeSites(now[2].data);
    // what was done here meanwhile is newer
    if (mine === turn) all.take(now[1].data);
    for (const view of views.values()) if (!view.asked || isSince(versionsOf(slug, view.delivery.id), view.asked)) loadVersions(view);
    return isSameProject(project, now[0]);
  };
  all.take(found);
}
