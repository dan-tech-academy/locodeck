// Projects: cards with per-language coverage, create dialog, empty state. Projects shared with the
// user as a member of the owner's team show who owns them, whether access is paused, and Leave.
import { api, projectPath, enc } from "../api.js";
import { listProjects, getMe, forgetProject } from "../session.js";
import { html, fmtNumber, fmtPercent, fmtDate, plural } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { pageHeader, emptyState, coverageBar, coverageParts, badge } from "../ui/widgets.js";
import { confirmDialog } from "../ui/dialog.js";
import { toast } from "../ui/toast.js";
import { isMemberProject, roleLabel, projectNames, inviteTitle } from "../team.js";
import { createProjectDialog } from "./shared.js";

const MAX_LANGS = 4;

function cardSkeleton() {
  return html`<div class="pcard pcard--skeleton" aria-hidden="true">
    <span class="skel skel--title" style="width: 45%"></span>
    <span class="skel" style="width: 30%"></span>
    <div class="stack" style="gap: var(--space-3); margin-top: var(--space-2)">
      <span class="skel" style="width: 90%"></span><span class="skel" style="width: 80%"></span><span class="skel" style="width: 85%"></span>
    </div>
  </div>`;
}

function overall(stats) {
  const targets = stats.languages.filter((l) => !l.is_base);
  const total = stats.total_keys * targets.length;
  const done = targets.reduce((a, l) => a + (l.translated || 0), 0);
  return total ? (done / total) * 100 : null;
}

function langRows(stats) {
  const targets = stats.languages.filter((l) => !l.is_base);
  if (!targets.length) return html`<p class="pcard__hint">Only the base language so far. Add a language to start translating.</p>`;
  const shown = targets.slice(0, MAX_LANGS);
  return html`<ul class="pcard__langs">
    ${shown.map((l) => {
      const c = coverageParts(l);
      return html`<li class="pcard__lang">
        <span class="pcard__tag mono">${l.tag}</span>
        ${coverageBar(l, { size: "sm" })}
        <span class="pcard__pct num">${c.total ? fmtPercent(c.pctTranslated) : "0%"}</span>
      </li>`;
    })}
    ${targets.length > MAX_LANGS ? html`<li class="pcard__more">${plural(targets.length - MAX_LANGS, "more language")}</li>` : ""}
  </ul>`;
}

// The coverage part of a card: its figures, or why there are none.
function cardBody(p, stats) {
  if (p.suspended) return html`<p class="pcard__hint">Your access is paused: the owner's plan has fewer seats than people on the team. Ask the owner to add a seat.</p>`;
  if (!stats) return html`<p class="pcard__hint">Coverage could not load. Open the project to retry.</p>`;
  const base = stats.languages.find((l) => l.is_base);
  return html`<span class="pcard__meta">${plural(stats.total_keys, "key")} · ${plural(stats.languages.length, "language")} · base <span class="mono">${base?.tag || "none"}</span></span>
    ${langRows(stats)}`;
}

function overallBadge(stats) {
  const pct = stats ? overall(stats) : null;
  return pct === null ? "" : html`<span class="pcard__overall num" data-tip="Translated across target languages">${fmtPercent(pct)}</span>`;
}

// An owned project is one link. A shared one also has a Leave button, which cannot sit inside a
// link, so its name is the link and covers the card.
function card(p, stats) {
  const href = `#/p/${encodeURIComponent(p.slug)}`;
  if (!isMemberProject(p)) {
    return html`<a class="pcard" href="${href}">
      <span class="pcard__head"><span class="pcard__name">${p.name}</span>${overallBadge(stats)}</span>
      <span class="pcard__slug mono">${p.slug}</span>
      ${cardBody(p, stats)}
      <span class="pcard__foot">Created ${fmtDate(p.created_at)}</span>
    </a>`;
  }
  return html`<article class="pcard pcard--linked">
    <span class="pcard__head"><a class="pcard__name pcard__link" href="${href}">${p.name}</a>${p.suspended ? "" : overallBadge(stats)}</span>
    <span class="pcard__slug mono">${p.slug}</span>
    <span class="pcard__role">${icon("users")}<span>${roleLabel(p)}</span>${p.suspended ? badge("Suspended", "danger") : ""}</span>
    ${cardBody(p, stats)}
    <span class="pcard__foot pcard__foot--actions">
      <span>Created ${fmtDate(p.created_at)}</span>
      <button type="button" class="btn btn--sm pcard__action" data-action="leave" data-slug="${p.slug}" aria-label="Leave ${p.name}">${icon("log-out")}<span>Leave</span></button>
    </span>
  </article>`;
}

function invitesBanner(invites) {
  if (!invites.length) return "";
  const one = invites.length === 1 ? invites[0] : null;
  return html`<div class="callout callout--accent invites-banner">${icon("mail")}<div class="callout__body">
    <span class="callout__title">${one ? inviteTitle(one) : `You have ${fmtNumber(invites.length)} pending invites`}</span>
    <span>${one ? projectNames(one.projects) : "To accept one, open the invite link its owner sent you."}</span>
    <span class="callout__actions"><a class="btn btn--primary btn--sm" href="#/invites${one ? `/${enc(one.id)}` : ""}">Review ${one ? "invite" : "invites"}</a></span>
  </div></div>`;
}

export async function render(ctx) {
  ctx.setTitle("Projects");
  ctx.setCrumbs([{ label: "Projects" }]);
  ctx.root.innerHTML = String(html`<div class="page">
    ${pageHeader({
      title: "Projects",
      description: "Each project holds the keys and translations of one app or site.",
      actions: html`<button type="button" class="btn btn--primary" data-action="new-project">${icon("plus")}<span>New project</span></button>`,
    })}
    <div data-invites></div>
    <div class="pgrid" data-list aria-busy="true">${[0, 1, 2].map(cardSkeleton)}</div>
  </div>`);

  let projects = [];
  const leave = async (p) => {
    const owner = String(p.owner?.name ?? "").trim() || "the owner";
    const ok = await confirmDialog({
      title: `Leave ${p.name}?`,
      message: `You lose access to ${p.name} at once; what you wrote stays. The API keys and webhooks you created there stop working until ${owner} adds you again. If it was your last project of theirs, you also leave their team.`,
      confirmLabel: "Leave project",
      busyLabel: "Leaving",
      danger: true,
      onConfirm: async () => {
        const me = await getMe();
        await api(projectPath(p.slug, `/members/${enc(me.id)}`), { method: "DELETE" });
      },
    });
    if (!ok || ctx.signal.aborted) return;
    forgetProject(p.slug);
    toast("You left the project", { detail: p.name });
    ctx.rerender();
  };

  ctx.root.addEventListener(
    "click",
    (e) => {
      const t = e.target.closest?.("[data-action]");
      if (!t || !ctx.root.contains(t)) return;
      if (t.dataset.action === "new-project") createProjectDialog();
      else if (t.dataset.action === "leave") {
        const p = projects.find((x) => x.slug === t.dataset.slug);
        if (p) leave(p);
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
      if (slot) slot.innerHTML = String(invitesBanner(invites));
    })
    .catch(() => {});

  const list = ctx.root.querySelector("[data-list]");
  projects = await listProjects({ force: true });
  if (ctx.signal.aborted) return;
  list.removeAttribute("aria-busy");
  if (!projects.length) {
    list.outerHTML = String(
      html`<div class="panel">${emptyState({
        icon: "folder",
        title: "Create your first project",
        text: "A project holds the keys and translations of one app. You can also create and sync projects from the CLI, or let an AI agent do it over MCP.",
        actions: html`<button type="button" class="btn btn--primary" data-action="new-project">${icon("plus")}<span>New project</span></button>
          <a class="btn" href="#/developers/cli">${icon("terminal")}<span>Set up the CLI</span></a>
          <a class="btn" href="#/developers/mcp">${icon("bot")}<span>Connect an agent</span></a>`,
      })}</div>`,
    );
    return;
  }
  // a paused project answers 403, so its card explains the pause instead of asking
  const stats = await Promise.all(
    projects.map((p) =>
      p.suspended ? null : api(projectPath(p.slug, "/stats"), { signal: ctx.signal }).catch((e) => (e?.name === "AbortError" ? Promise.reject(e) : null)),
    ),
  );
  if (ctx.signal.aborted) return;
  list.innerHTML = String(html`${projects.map((p, i) => card(p, stats[i]))}`);
  list.setAttribute("aria-label", `${fmtNumber(projects.length)} projects`);
}
