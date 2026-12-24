// Projects: each one is a deck of languages with water as high as what is translated. Projects shared
// with the user as a member of the owner's team name the owner and can be left; one whose owner is
// out of seats is paused.
import { api, projectPath, enc } from "../api.js";
import { listProjects, getMe, forgetProject } from "../session.js";
import { fmtNumber, html, setHtml, plural } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, personShape, wave } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { chip, coverageParts, emptyState, pageBar, share } from "../ui/widgets.js";
import { confirmDialog } from "../ui/dialog.js";
import { toast } from "../ui/toast.js";
import { rightMarkup } from "../rights.js";
import { isMemberProject, twinId } from "../team.js";
import { shareTitle } from "./invites.js";

const MAX_LANGS = 8;

const ownerOf = (p) => String(p.owner?.name ?? "").trim() || "the owner";

// How far the project is over all its target languages, 0 to 100.
function overall(stats) {
  const targets = stats.languages.filter((l) => !l.is_base);
  return share(
    targets.reduce((n, l) => n + (l.translated || 0), 0),
    stats.total_keys * targets.length,
  );
}

function deck(stats) {
  const targets = stats.languages.filter((l) => !l.is_base).map((l) => ({ tag: l.tag, level: coverageParts(l).level }));
  if (!targets.length) return "";
  const shown = targets.length > MAX_LANGS ? targets.slice(0, MAX_LANGS - 1) : targets;
  return html`<div class="deck deck--s" role="img" aria-label="${targets.map((l) => `${l.tag} ${l.level}%`).join(", ")}">${shown.map(
    (l) => html`<span class="lang ${langClass(l.tag)}">${langShape(l.tag, { level: l.level, own: false })}</span>`,
  )}${targets.length > shown.length ? chip(`+${targets.length - shown.length}`) : ""}</div>`;
}

// What the card says in large type: the share, or why there is none.
function figure(p, stats) {
  if (p.suspended) return html`<p class="proj__why t-title">Paused. ${ownerOf(p)} is out of seats.</p>`;
  if (!stats) return html`<p class="proj__why t-title">Didn’t load</p>`;
  if (!stats.total_keys) return html`<p class="proj__why t-title">No strings yet</p>`;
  const targets = stats.languages.length - 1;
  return targets > 0
    ? html`<p class="proj__n num">${overall(stats)}<small>%</small></p>`
    : html`<p class="proj__why t-title">${plural(stats.total_keys, "string")}, one language</p>`;
}

// The name is the link and covers the card, so a shared project can hold a menu of its own. `twin` is
// its ID when another project has the same name.
function card(p, stats, i, twin) {
  const member = isMemberProject(p);
  return html`<article class="tile proj in${p.suspended ? " l-off" : ""}" style="--n: ${i}">
    ${!p.suspended && stats && overall(stats) ? wave(overall(stats), "xl") : ""}
    <div class="proj__top"><h2 class="t-head"><a class="proj__link" href="#/p/${enc(p.slug)}">${p.name}</a></h2>${
      member
        ? html`<button type="button" class="btn btn--text btn--icon proj__more" data-action="more" data-slug="${p.slug}" aria-haspopup="menu" aria-expanded="false" aria-label="More for ${p.name}">${icon("more-horizontal")}</button>`
        : ""
    }</div>
    ${member || twin ? html`<div class="chips">${member ? html`${chip(`${ownerOf(p)}’s`)}${p.suspended ? "" : html`<span class="chip">${rightMarkup(p)}</span>`}` : ""}${twin ? html`<span class="chip mono">${twin}</span>` : ""}</div>` : ""}
    ${figure(p, stats)}
    ${stats && !p.suspended ? deck(stats) : ""}
  </article>`;
}

// Joining needs the link its owner sent, so the banner leads to the invite and not into the project.
function invitesBanner(invites) {
  if (!invites.length) return "";
  const one = invites.length === 1 ? invites[0] : null;
  return html`<section class="tile tile--lang l-amber invite in" aria-label="Invites">
    <span class="faces">${invites.slice(0, 4).map((i) => personShape(i.owner))}</span>
    <h2 class="t-head">${one ? `${shareTitle(one)} with you` : `${invites.length} invites`}</h2>
    <span class="grow"></span>
    <a class="btn btn--lang btn--lg" href="#/invites${one ? `/${enc(one.id)}` : ""}">Open</a>
  </section>`;
}

export async function render(ctx) {
  ctx.setTitle("Projects");
  setHtml(
    ctx.root,
    html`${pageBar({ title: "Projects", actions: html`<a class="btn btn--primary btn--lg" href="#/projects/new" data-new>${icon("plus")}<span>New project</span></a>` })}
      <div data-invites hidden></div>
      <section class="projs" data-list aria-label="Projects" aria-busy="true">${[0, 1, 2].map(() => html`<div class="tile proj bone"></div>`)}</section>`,
  );

  let projects = [];
  const leave = async (p) => {
    const ok = await confirmDialog({
      title: `Leave ${p.name}?`,
      message: "What you wrote stays. Your API keys and webhooks there stop.",
      confirmLabel: "Leave",
      busyLabel: "Leaving",
      danger: true,
      onConfirm: async () => {
        const me = await getMe();
        await api(projectPath(p.slug, `/members/${enc(me.id)}`), { method: "DELETE" });
      },
    });
    if (!ok || ctx.signal.aborted) return;
    forgetProject(p.slug);
    toast(`You left ${p.name}`, { type: "info" });
    ctx.rerender();
  };

  ctx.root.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest?.('[data-action="more"]');
      const p = btn && projects.find((x) => x.slug === btn.dataset.slug);
      if (p) {
        openMenu(btn, { align: "end", label: `More for ${p.name}`, items: [{ label: "Leave", icon: "log-out", danger: "asks", onSelect: () => leave(p) }] });
      }
    },
    { signal: ctx.signal },
  );

  // Pending invites only add a banner; the list shows without them.
  api("/v1/invites", { signal: ctx.signal })
    .then((res) => {
      if (ctx.signal.aborted) return;
      const invites = Array.isArray(res?.data) ? res.data : [];
      const slot = ctx.root.querySelector("[data-invites]");
      if (!slot || !invites.length) return;
      setHtml(slot, invitesBanner(invites));
      slot.hidden = false;
    })
    .catch(() => {});

  const list = ctx.root.querySelector("[data-list]");
  projects = await listProjects({ force: true });
  if (ctx.signal.aborted) return;
  list.removeAttribute("aria-busy");
  if (!projects.length) {
    // the empty page has the way on in the middle of it, once
    ctx.root.querySelector("[data-new]").remove();
    list.outerHTML = String(
      emptyState({
        icon: "deck",
        shape: "cookie12",
        palette: "peri",
        title: "Your first deck",
        actions: html`<a class="btn btn--lang btn--lg" href="#/projects/new">${icon("plus")}<span>New project</span></a>
          <a class="btn btn--veil btn--lg" href="#/developers/mcp">${icon("bot")}<span>Ask your agent</span></a>
          <a class="btn btn--text btn--lg" href="#/developers/cli">${icon("terminal")}<span>Terminal</span></a>`,
      }),
    );
    return;
  }
  const show = async () => {
    // a paused project answers 403, so its card says so instead of asking
    const stats = await Promise.all(
      projects.map((p) =>
        p.suspended ? null : api(projectPath(p.slug, "/stats"), { signal: ctx.signal }).catch((e) => (e?.name === "AbortError" ? Promise.reject(e) : null)),
      ),
    );
    if (ctx.signal.aborted) return;
    setHtml(list, html`${projects.map((p, i) => card(p, stats[i], i, twinId(p, projects)))}`);
  };
  await show();
  if (ctx.signal.aborted) return;
  list.setAttribute("aria-label", `${fmtNumber(projects.length)} ${projects.length === 1 ? "project" : "projects"}`);
  // The figures again, for the cards that are there: nothing comes in anew, and the keyboard stays.
  ctx.refresh = async () => {
    const at = list.contains(document.activeElement) ? document.activeElement.closest(".proj") : null;
    const i = at ? [...list.children].indexOf(at) : -1;
    const cls = document.activeElement.classList.contains("proj__more") ? ".proj__more" : ".proj__link";
    try {
      await show();
    } catch {
      return;
    }
    for (const tile of list.children) tile.classList.remove("in");
    list.children[i]?.querySelector(cls)?.focus({ preventScroll: true });
  };
}
