// Invites for the signed-in user: owners who invited this account's email address into their
// projects. Accepting adds the user to every project of the invite that the owner still owns.
// #/invites/:id?t=<secret> is the link an owner sends by hand; it opens here, and accepting needs
// both its secret and the invited address. Opened without the secret (from the banner or this list),
// an invite can only be declined, and the page says to open the owner's link to accept it. When the
// linked invite is not addressed to this account the page says so.
import { api, enc } from "../api.js";
import { navigate } from "../router.js";
import { getMe, invalidateProjects, logout } from "../session.js";
import { html, initials, timeAgo, plural } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { pageHeader, emptyState, skeletonLines, setBusy } from "../ui/widgets.js";
import { confirmDialog } from "../ui/dialog.js";
import { toast, toastError } from "../ui/toast.js";
import { personLabel, projectNames, inviteTitle, inviteToken, invitePage } from "../team.js";

// One pending invite. It can be accepted only on the page its link opened (`wanted`, with the link's
// secret `token`); any other invite can be declined, with a line on how to accept it.
export function inviteRow(invite, { wanted = "", token = "" } = {}) {
  const owner = personLabel(invite.owner);
  const projects = Array.isArray(invite.projects) ? invite.projects : [];
  const linked = invite.id === wanted;
  const canAccept = linked && Boolean(token);
  return html`<li class="app-row invite-row" ${linked ? html`aria-current="true"` : ""}>
      <span class="app-avatar" aria-hidden="true">${initials(owner)}</span>
      <div class="app-row__main">
        <div class="app-row__title"><span class="strong">${inviteTitle(invite)}</span></div>
        ${projects.length ? html`<p>${projectNames(projects)}</p>` : ""}
        <p class="app-row__meta">${invite.owner?.email && invite.owner.email !== owner ? html`${invite.owner.email} · ` : ""}Invited ${timeAgo(invite.created_at, "")}</p>
        ${canAccept ? "" : html`<p class="app-row__meta" data-needs-link>To accept, open the invite link ${owner} sent you.</p>`}
      </div>
      <div class="invite-row__actions">
        ${canAccept ? html`<button type="button" class="btn btn--primary btn--sm" data-action="accept" data-id="${invite.id}" aria-label="Accept the invite from ${owner}">Accept</button>` : ""}
        <button type="button" class="btn btn--sm" data-action="decline" data-id="${invite.id}" aria-label="Decline the invite from ${owner}">Decline</button>
      </div>
    </li>`;
}

export async function render(ctx) {
  const wanted = ctx.params.id || "";
  const token = inviteToken(ctx.query);
  ctx.setTitle("Invites");
  ctx.setCrumbs([{ label: "Projects", href: "#/projects" }, { label: "Invites" }]);
  ctx.root.innerHTML = String(html`<div class="page page--narrow"><div class="page-head"><span class="skel skel--title"></span></div>${skeletonLines(4)}</div>`);

  const [res, me] = await Promise.all([api("/v1/invites", { signal: ctx.signal }), getMe().catch(() => null)]);
  if (ctx.signal.aborted) return;
  let invites = Array.isArray(res?.data) ? res.data : [];
  // the invite the link names comes first
  invites.sort((a, b) => (b.id === wanted) - (a.id === wanted));
  const missing = Boolean(wanted) && !invites.some((i) => i.id === wanted);

  const notForYou = () =>
    html`<div class="callout callout--warning" role="status">${icon("alert-triangle")}<div class="callout__body">
      <span class="callout__title">This invite is not for the account you are signed in with</span>
      <span>${me?.email ? html`You are signed in as <span class="strong">${me.email}</span>. ` : ""}The invite may be addressed to another email, or it was cancelled or already answered. Only the invited address can accept it.</span>
      <span class="callout__actions"><button type="button" class="btn btn--sm" data-action="switch-account">${icon("user")}<span>Use another account</span></button></span>
    </div></div>`;

  const paint = () => {
    ctx.root.innerHTML = String(html`<div class="page page--narrow">
      ${pageHeader({
        title: "Invites",
        description: "Invites to work in other people's projects. What you write there counts against their plan, and you can leave a project at any time.",
      })}
      <div class="stack">
        ${missing ? notForYou() : ""}
        ${invites.length
          ? html`<ul class="app-list" aria-label="Pending invites">${invites.map((i) => inviteRow(i, { wanted, token }))}</ul>`
          : html`<div class="panel">${emptyState({
              icon: "mail",
              title: "No pending invites",
              text: "When someone invites your email address into their projects, the invite shows here.",
              actions: html`<a class="btn" href="#/projects">Go to projects</a>`,
              compact: true,
            })}</div>`}
      </div>
    </div>`);
  };

  const reload = async () => {
    try {
      const next = await api("/v1/invites", { signal: ctx.signal });
      if (ctx.signal.aborted) return;
      invites = Array.isArray(next?.data) ? next.data : [];
      paint();
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      toastError(err, "Could not refresh the invites");
    }
  };

  const accept = async (btn, invite) => {
    const owner = personLabel(invite.owner);
    setBusy(btn, true, "Accepting");
    try {
      const done = await api(`/v1/invites/${enc(invite.id)}/accept`, { method: "POST", body: { token } });
      if (ctx.signal.aborted) return;
      const joined = Array.isArray(done?.projects) ? done.projects : [];
      invalidateProjects();
      if (joined.length) {
        toast("Invite accepted", { detail: `You now work in ${projectNames(joined)}, owned by ${owner}.` });
        navigate(joined.length === 1 ? `#/p/${encodeURIComponent(joined[0].slug)}` : "#/projects");
      } else {
        toast("Invite accepted", { type: "info", detail: `You are on ${owner}'s team. They no longer own the projects in the invite, so none were shared.` });
        navigate("#/projects");
      }
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      toastError(err, "Could not accept the invite");
      if (btn.isConnected) setBusy(btn, false);
      if (err?.status === 404) reload();
    }
  };

  const decline = async (invite) => {
    const owner = personLabel(invite.owner);
    const count = Array.isArray(invite.projects) ? invite.projects.length : 0;
    const ok = await confirmDialog({
      title: `Decline the invite from ${owner}?`,
      message: `You do not join ${count ? plural(count, "project") : "their team"}, and the invite goes away. ${owner} can invite you again.`,
      confirmLabel: "Decline invite",
      busyLabel: "Declining",
      onConfirm: () => api(`/v1/invites/${enc(invite.id)}/decline`, { method: "POST" }),
    });
    if (!ok || ctx.signal.aborted) return;
    toast("Invite declined", { type: "info", detail: owner });
    reload();
  };

  ctx.root.addEventListener(
    "click",
    async (e) => {
      const t = e.target.closest?.("[data-action]");
      if (!t || !ctx.root.contains(t) || t.disabled) return;
      const a = t.dataset.action;
      if (a === "switch-account") {
        // sign out here and come back to the same link, its secret included, after signing in with
        // the invited address
        const back = invitePage(wanted, token);
        await logout();
        navigate(`#/login?next=${encodeURIComponent(back)}`, { replace: true });
        return;
      }
      const invite = invites.find((i) => String(i.id) === t.dataset.id);
      if (!invite) return;
      if (a === "accept") accept(t, invite);
      else if (a === "decline") decline(invite);
    },
    { signal: ctx.signal },
  );

  paint();
}
