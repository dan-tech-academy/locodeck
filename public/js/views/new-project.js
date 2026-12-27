// A new project: its name, the language it is written in and the ones it should learn. The deck at
// the side is dealt while they are picked. Making it leads to the project's page, which asks for the
// first strings.
import { api, projectPath, enc } from "../api.js";
import { listOf, t } from "../i18n.js";
import { navigate } from "../router.js";
import { invalidateProjects } from "../session.js";
import { el, html, setHtml, slugify } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { toast } from "../ui/toast.js";
import { errorBox, setBusy, showErrorBox } from "../ui/widgets.js";
import { brand } from "../site.js";
import { languageMenu, languageOffers, nativeName, ownLanguages } from "./shared.js";

const OFFERED = 8;
const OWN_PICKED = 2;

export async function render(ctx) {
  ctx.setTitle(t("projects.new"));
  const own = ownLanguages();
  let base = "en";
  // the languages of whoever is here are the likeliest ones to translate into; a press takes one out
  const picked = own.filter((t) => t !== base).slice(0, OWN_PICKED);
  // the languages on show as buttons; any other one joins them once it is picked from the menu
  const bases = [...new Set(["en", ...own, "vi", "ja"])].slice(0, 3);
  const langs = languageOffers("", { exclude: ["en"], first: own, limit: OFFERED }).map((o) => o.tag);

  setHtml(
    ctx.root,
    html`<header class="top top--page">${brand({ href: "#/projects" })}<nav class="top__nav"><a class="btn btn--block btn--icon" href="#/projects" aria-label="${t("do.close")}">${icon("x")}</a></nav></header>
      <form class="make" novalidate>
        <h1 class="sr-only">${t("projects.new")}</h1>
        <div class="make__say">
          <div class="make__name">
            <input class="t-hero" name="name" aria-label="${t("newProject.name")}" placeholder="${t("newProject.nameIt")}" maxlength="200" autocomplete="off" spellcheck="false" />
            <label class="mini-field make__id" hidden data-tip="${t("newProject.idTip")}">${t("newProject.id")}<input name="slug" maxlength="64" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="project" /></label>
            ${errorBox()}
          </div>
          <fieldset><legend class="t-title">${t("newProject.base")}</legend><div class="group" data-bases></div></fieldset>
          <fieldset><legend class="t-title">${t("newProject.into")}</legend><div class="deck make__langs" data-langs></div></fieldset>
        </div>
        <div class="make__side">
          <div class="make__deck" data-deck aria-hidden="true"></div>
          <button type="submit" class="btn btn--primary btn--xl btn--wide"><span>${t("newProject.make")}</span>${icon("arrow-right")}</button>
        </div>
      </form>`,
  );

  const form = ctx.root.querySelector("form");
  const { name, slug } = form.elements;
  const oops = form.querySelector(".oops");
  const $ = (sel) => form.querySelector(sel);

  const paintBases = () =>
    setHtml(
      $("[data-bases]"),
      html`${bases.map((t) => html`<button type="button" class="btn" data-base="${t}" aria-pressed="${String(t === base)}" lang="${t}">${nativeName(t)}</button>`)}<button type="button" class="btn btn--icon" data-more="base" aria-haspopup="menu" aria-expanded="false" aria-label="${t("newProject.otherBase")}">${icon("plus")}</button>`,
    );
  const langButton = (t) =>
    html`<button type="button" class="lang ${langClass(t)}" data-lang="${t}" aria-pressed="${String(picked.includes(t))}">${langShape(t, { own: false })}<span lang="${t}">${nativeName(t)}</span></button>`;
  const paintLangs = () =>
    setHtml(
      $("[data-langs]"),
      html`${langs.filter((t) => t !== base).map(langButton)}<button type="button" class="lang" data-more="lang" aria-haspopup="menu" aria-expanded="false"><span class="shape s-cookie12" aria-hidden="true">${icon("plus")}</span><span>${t("newProject.more")}</span></button>`,
    );
  // The deck keeps the cards it holds and only deals or takes away the ones that changed.
  const paintDeck = () => {
    const deck = $("[data-deck]");
    const want = [base, ...picked];
    for (const card of [...deck.children]) if (!want.includes(card.dataset.tag)) card.remove();
    want.forEach((t, i) => {
      const card = [...deck.children].find((c) => c.dataset.tag === t) || deck.appendChild(el(html`<div data-tag="${t}"><b></b>${langShape(t, { own: false })}</div>`));
      card.className = `make__card ${i ? langClass(t) : "make__card--base"}`;
      card.style.setProperty("--k", i);
      card.style.zIndex = i;
      card.querySelector("b").textContent = (i ? "" : name.value.trim()) || nativeName(t);
    });
    deck.style.setProperty("--of", want.length);
  };

  const setBase = (tag) => {
    if (!langs.includes(base)) langs.unshift(base);
    base = tag;
    if (picked.includes(tag)) picked.splice(picked.indexOf(tag), 1);
    if (!bases.includes(tag)) bases.splice(-1, 1, tag);
    paintBases();
    paintLangs();
    paintDeck();
    form.querySelector(`[data-base="${CSS.escape(tag)}"]`)?.focus();
  };
  const flip = (tag) => {
    if (picked.includes(tag)) picked.splice(picked.indexOf(tag), 1);
    else picked.push(tag);
    if (!langs.includes(tag)) {
      langs.push(tag);
      $('[data-more="lang"]').before(el(langButton(tag)));
    }
    form.querySelector(`[data-lang="${CSS.escape(tag)}"]`).setAttribute("aria-pressed", String(picked.includes(tag)));
    paintDeck();
  };

  paintBases();
  paintLangs();
  paintDeck();

  form.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest("button");
      if (btn?.dataset.base) setBase(btn.dataset.base);
      else if (btn?.dataset.lang) flip(btn.dataset.lang);
      else if (btn?.dataset.more === "base") {
        openMenu(btn, { label: t("newProject.base"), ...languageMenu({ first: own, onPick: (o) => setBase(o.tag) }) });
      } else if (btn?.dataset.more === "lang") {
        openMenu(btn, { label: t("newProject.into"), ...languageMenu({ exclude: [base], first: own, picked, onPick: (o) => flip(o.tag) }) });
      }
    },
    { signal: ctx.signal },
  );

  name.addEventListener("input", () => {
    name.style.setProperty("--len", name.value.length);
    if (!slug.dataset.touched) slug.value = slugify(name.value);
    $(".make__id").hidden = !name.value.trim();
    name.removeAttribute("aria-invalid");
    showErrorBox(oops, null);
    paintDeck();
  });
  slug.addEventListener("input", () => {
    slug.dataset.touched = slug.value ? "1" : "";
    slug.removeAttribute("aria-invalid");
    showErrorBox(oops, null);
  });

  const refuse = (input, err) => {
    showErrorBox(oops, err);
    $(".make__id").hidden = !name.value.trim() && input !== slug;
    input.setAttribute("aria-invalid", "true");
    input.focus();
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $('button[type="submit"]');
    if (btn.disabled) return;
    const title = name.value.trim();
    if (!title) return refuse(name, t("newProject.needsName"));
    // an ID nobody wrote is left to the server, which gives it a number when another project has it
    const id = slug.dataset.touched ? slug.value.trim() : "";
    showErrorBox(oops, null);
    setBusy(btn, true, t("newProject.making"));
    let made;
    try {
      made = await api("/v1/projects", { method: "POST", body: { name: title, ...(id ? { slug: id } : {}), base_language: base }, signal: ctx.signal });
    } catch (err) {
      if (err?.name === "AbortError") return;
      setBusy(btn, false);
      if (err?.status === 409 && id) return refuse(slug, t("newProject.idTaken", { id }));
      return refuse(err?.details?.field === "slug" ? slug : name, err);
    }
    // the project exists from here on: a language that fails is said, and can be added on its page
    const missed = [];
    for (const tag of picked) {
      try {
        await api(projectPath(made.slug, "/languages"), { method: "POST", body: { tag, name: nativeName(tag) } });
      } catch (err) {
        missed.push({ tag, err });
      }
    }
    invalidateProjects();
    if (ctx.signal.aborted) return;
    // the cards become the languages of its page
    for (const card of $("[data-deck]").children) card.dataset.same = `${made.slug} ${card.dataset.tag}`;
    if (missed.length) {
      toast(t("newProject.missed", { languages: listOf(missed.map((m) => nativeName(m.tag)), "unit") }), { type: "error", detail: missed[0].err.message, error: missed[0].err });
    }
    navigate(`#/p/${enc(made.slug)}`);
  });

  name.focus({ preventScroll: true });
}
