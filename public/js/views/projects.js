// Projects: each one is a deck of languages with water as high as what is translated. Projects shared
// with the user as a member of the owner's team name the owner and can be left; one whose owner is
// out of seats is paused.
import { api, projectPath, enc } from "../api.js";
import { t } from "../i18n.js";
import { getMe, forgetProject } from "../session.js";
import { read } from "../store.js";
import { html, renewHtml, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, personShape, wave } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { flip } from "../ui/motion.js";
import { chip, coverageParts, emptyState, pageBar, share } from "../ui/widgets.js";
import { confirmDialog } from "../ui/dialog.js";
import { toast } from "../ui/toast.js";
import { rightMarkup } from "../rights.js";
import { inviteTitle, isMemberProject, personLabel, projectNames, twinId } from "../team.js";

const MAX_LANGS = 8;

const ownerOf = (p) => String(p.owner?.name ?? "").trim() || t("projects.theOwner");

// How far the project is over all its target languages, 0 to 100.
function overall(stats) {
  const targets = stats.languages.filter((l) => !l.is_base);
  return share(
    targets.reduce((n, l) => n + (l.translated || 0), 0),
    stats.total_keys * targets.length,
  );
}

// Each language is a mark in the card, and opens into its tube on the page of the project.
function deck(slug, stats) {
  const targets = stats.languages.filter((l) => !l.is_base).map((l) => ({ tag: l.tag, level: coverageParts(l).level }));
  if (!targets.length) return "";
  const shown = targets.length > MAX_LANGS ? targets.slice(0, MAX_LANGS - 1) : targets;
  return html`<div class="deck deck--s" role="img" aria-label="${targets.map((l) => `${l.tag} ${l.level}%`).join(", ")}">${shown.map(
    (l) => html`<span class="lang ${langClass(l.tag)}" data-same="${slug} ${l.tag}">${langShape(l.tag, { level: l.level, own: false })}</span>`,
  )}${targets.length > shown.length ? chip(`+${targets.length - shown.length}`) : ""}</div>`;
}

// What the card says in large type: the share, or why there is none.
function figure(p, stats) {
  if (p.suspended) return html`<p class="proj__why t-title">${t("projects.paused", { owner: ownerOf(p) })}</p>`;
  if (!stats) return html`<p class="proj__why t-title">${t("oops.load")}</p>`;
  if (!stats.total_keys) return html`<p class="proj__why t-title">${t("projects.empty")}</p>`;
  const targets = stats.languages.length - 1;
  return targets > 0
    ? html`<p class="proj__n num">${overall(stats)}<small>%</small></p>`
    : html`<p class="proj__why t-title">${t("projects.oneLanguage", { n: stats.total_keys })}</p>`;
}

// The name is the link and covers the card, so a shared project can hold a menu of its own. `twin` is
// its ID when another project has the same name.
function card(p, stats, i, twin) {
  const member = isMemberProject(p);
  return html`<article class="tile proj in${p.suspended ? " l-off" : ""}" style="--n: ${i}" data-id="${p.slug}">
    ${!p.suspended && stats && overall(stats) ? wave(overall(stats), "xl") : ""}
    <div class="proj__top"><h2 class="t-head"><a class="proj__link" href="#/p/${enc(p.slug)}">${p.name}</a></h2>${
      member
        ? html`<button type="button" class="btn btn--text btn--icon proj__more" data-action="more" data-slug="${p.slug}" aria-haspopup="menu" aria-expanded="false" aria-label="${t("do.moreFor", { name: p.name })}">${icon("more-horizontal")}</button>`
        : ""
    }</div>
    ${member || twin ? html`<div class="chips">${member ? html`${chip(t("projects.of", { owner: ownerOf(p) }))}${p.suspended ? "" : html`<span class="chip">${rightMarkup(p)}</span>`}` : ""}${twin ? html`<span class="chip mono">${twin}</span>` : ""}</div>` : ""}
    ${figure(p, stats)}
    ${stats && !p.suspended ? deck(p.slug, stats) : ""}
  </article>`;
}

// "Ana shares Trail Guide with you", or how many projects when there are more.
function sharedWithYou(invite) {
  const projects = Array.isArray(invite.projects) ? invite.projects : [];
  const who = personLabel(invite.owner);
  if (!projects.length) return inviteTitle(invite);
  return projects.length === 1 ? t("projects.shares", { who, project: projectNames(projects) }) : t("projects.sharesMany", { who, n: projects.length });
}

// Joining needs the link its owner sent, so the banner leads to the invite and not into the project.
function invitesBanner(invites) {
  if (!invites.length) return "";
  const one = invites.length === 1 ? invites[0] : null;
  return html`<section class="tile tile--lang l-amber invite in" aria-label="${t("projects.invites")}">
    <span class="faces">${invites.slice(0, 4).map((i) => personShape(i.owner))}</span>
    <h2 class="t-head">${one ? sharedWithYou(one) : t("projects.invited", { n: invites.length })}</h2>
    <span class="grow"></span>
    <a class="btn btn--lang btn--lg" href="#/invites${one ? `/${enc(one.id)}` : ""}">${t("do.open")}</a>
  </section>`;
}

const LIST = "/v1/projects";
const INVITES = "/v1/invites";
// a paused project answers 403, so its card says so instead of asking
const statsOf = (projects) => projects.map((p) => (p.suspended ? null : projectPath(p.slug, "/stats")));

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = async () => [LIST, INVITES, ...statsOf((await read(LIST)).data).filter(Boolean)];

const emptyList = () =>
  emptyState({
    icon: "deck",
    shape: "cookie12",
    palette: "peri",
    title: t("projects.first"),
    actions: html`<a class="btn btn--lang btn--lg" href="#/projects/new">${icon("plus")}<span>${t("projects.new")}</span></a>
      <a class="btn btn--veil btn--lg" href="#/developers/mcp">${icon("bot")}<span>${t("bring.agent")}</span></a>
      <a class="btn btn--text btn--lg" href="#/developers/cli">${icon("terminal")}<span>${t("projects.terminal")}</span></a>`,
  });

export async function render(ctx) {
  const { signal } = ctx;
  ctx.setTitle(t("word.projects"));
  setHtml(ctx.root, html`${pageBar({ title: t("word.projects") })}<section class="projs" aria-label="${t("word.projects")}" aria-busy="true">${[0, 1, 2].map(() => html`<div class="tile proj bone"></div>`)}</section>`);

  let projects = [];
  const leave = async (p) => {
    const ok = await confirmDialog({
      title: t("projects.leaveAsk", { name: p.name }),
      message: t("projects.leaveText"),
      confirmLabel: t("do.leave"),
      busyLabel: t("doing.leaving"),
      danger: true,
      onConfirm: async () => {
        const me = await getMe();
        await api(projectPath(p.slug, `/members/${enc(me.id)}`), { method: "DELETE" });
      },
    });
    if (!ok) return;
    forgetProject(p.slug);
    toast(t("projects.left", { name: p.name }), { type: "info" });
    if (!signal.aborted) await show();
  };

  ctx.root.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest?.('[data-action="more"]');
      const p = btn && projects.find((x) => x.slug === btn.dataset.slug);
      if (p) {
        openMenu(btn, { align: "end", label: t("do.moreFor", { name: p.name }), items: [{ label: t("do.leave"), icon: "log-out", danger: "asks", onSelect: () => leave(p) }] });
      }
    },
    { signal },
  );

  const cards = () => ctx.root.querySelectorAll(".invite, .proj");
  // Draws what is kept, in place: the water rises, a new card comes in, and one that is gone leaves.
  const show = async () => {
    const [{ data }, invites] = await Promise.all([
      read(LIST, { signal }),
      // pending invites only add a banner; the list shows without them
      read(INVITES, { signal }).then((res) => res.data, () => []),
    ]);
    const stats = await Promise.all(statsOf(data).map((path) => path && read(path, { signal }).catch(() => null)));
    if (signal.aborted) return;
    projects = data;
    const isFirst = Boolean(ctx.root.querySelector(".bone"));
    const page = html`${pageBar({
      title: t("word.projects"),
      // the empty page has the way on in the middle of it, once
      actions: projects.length ? html`<a class="btn btn--primary btn--lg" href="#/projects/new" data-new>${icon("plus")}<span>${t("projects.new")}</span></a>` : "",
    })}${invitesBanner(invites)}${
      projects.length ? html`<section class="projs" data-list aria-label="${t("projects.count", { n: projects.length })}">${projects.map((p, i) => card(p, stats[i], i, twinId(p, projects)))}</section>` : emptyList()
    }`;
    if (isFirst) setHtml(ctx.root, page);
    else flip(cards, () => renewHtml(ctx.root, page), { gone: "shrink" });
  };
  await show();
  if (signal.aborted) return;
  ctx.renew = show;
  // the figures again, after something was taken back
  ctx.refresh = async () => {
    await Promise.allSettled(statsOf(projects).map((path) => path && read(path, { signal, fresh: true })));
    if (!signal.aborted) await show();
  };
}
