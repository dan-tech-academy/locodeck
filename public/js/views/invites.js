// Invites for the signed-in user: owners who invited this account's email address into their
// projects. Joining adds the user to every project of the invite that the owner still owns.
// #/invites/:id?t=<secret> is the link an owner sends by hand; it opens here, and joining needs both
// its secret and the invited address. Opened without the secret (from the projects page or this
// list), an invite can only be declined, and the page says to open the owner's link to join. When
// the linked invite is not addressed to this account the page says so.
import { api, enc } from "../api.js";
import { navigate } from "../router.js";
import { getMe, invalidateProjects, logout } from "../session.js";
import { answerStage, askMe, askPage, langLine } from "../ui/ask.js";
import { html } from "../ui/dom.js";
import { personShape } from "../ui/look.js";
import { bones, chip, errorBox, setBusy, showErrorBox, sure } from "../ui/widgets.js";
import { toast } from "../ui/toast.js";
import { rightSays } from "../rights.js";
import { personLabel, projectNames, inviteTitle, inviteToken, invitePage } from "../team.js";

// What can be done with an invite. It can be accepted only on the page its link opened (`wanted`,
// with the link's secret `token`); any other invite can be declined, with a line on how to join.
export function inviteChoices(invite, { wanted = "", token = "", size = "xl" } = {}) {
  const owner = personLabel(invite.owner);
  const canJoin = invite.id === wanted && Boolean(token);
  return {
    note: canJoin ? "" : html`<p data-needs-link>To join, open the link ${owner} sent you.</p>`,
    actions: html`${canJoin ? html`<button type="button" class="btn btn--lang btn--${size}" data-action="accept" data-id="${invite.id}">Join</button>` : ""}<button type="button" class="btn btn--text btn--${size}" data-action="decline" data-id="${invite.id}" aria-label="Decline the invite from ${owner}"><span>No thanks</span></button>`,
  };
}

// "Ana shares Trail Guide", or how many projects when there are more.
export function shareTitle(invite) {
  const projects = Array.isArray(invite?.projects) ? invite.projects : [];
  if (!projects.length) return `${personLabel(invite?.owner)} wants you on the team`;
  return `${personLabel(invite?.owner)} shares ${projects.length === 1 ? projectNames(projects) : `${projects.length} projects`}`;
}

// What the invited person will be able to do in each project.
const invitedTo = (projects) => html`<ul class="invited">${projects.map((p) => html`<li><b>${p.name || p.slug}</b><span>${rightSays(p)}</span></li>`)}</ul>`;

// One pending invite of a list, opened without its link.
export function inviteRow(invite, opts = {}) {
  const { note, actions } = inviteChoices(invite, { size: "sm", ...opts });
  return html`<li>${personShape(invite.owner)}<div class="grow"><b>${inviteTitle(invite)}</b>${invite.projects?.length ? invitedTo(invite.projects) : html`<p>${projectNames([])}</p>`}${note}</div>${actions}</li>`;
}

const HELLO = [
  ["en", "Hello, ", "!"],
  ["de", "Hallo ", "!"],
  ["fr", "Bonjour ", " !"],
  ["es", "¡Hola, ", "!"],
];

export async function render(ctx) {
  const wanted = ctx.params.id || "";
  const token = inviteToken(ctx.query);
  ctx.setTitle("Invite");
  let me = null;

  const paint = (parts) => {
    const name = me?.name || me?.email?.split("@")[0] || "";
    ctx.root.innerHTML = String(
      askPage({
        palette: "amber",
        stage: HELLO.map(([tag, before, after]) => langLine(tag, html`${before}<span class="is-real">${name}</span>${after}`)),
        stageClass: "is-deck",
        foot: me ? askMe(me) : "",
        ...parts,
      }),
    );
    ctx.root.querySelector("#ask-title").focus({ preventScroll: true });
  };
  const projects = (label = "Projects") => html`<a class="btn btn--lang btn--xl" href="#/projects">${label}</a>`;

  ctx.root.innerHTML = String(askPage({ palette: "amber", title: html`<span class="sr-only">Loading</span>`, body: bones(3), stageClass: "is-deck" }));
  const load = async () => {
    const res = await api("/v1/invites", { signal: ctx.signal });
    return Array.isArray(res?.data) ? res.data : [];
  };
  let invites;
  [invites, me] = await Promise.all([load(), getMe().catch(() => null)]);
  if (ctx.signal.aborted) return;

  const show = () => {
    const linked = invites.find((i) => i.id === wanted) || (!wanted && invites.length === 1 ? invites[0] : null);
    if (linked) {
      const { note, actions } = inviteChoices(linked, { wanted, token });
      const { projects: shared = [] } = linked;
      return paint({
        title: shareTitle(linked),
        body: html`${linked.owner?.email ? html`<div class="chips">${chip(linked.owner.email)}</div>` : ""}${shared.length > 1 ? invitedTo(shared) : shared.length ? html`<p class="t-title">${rightSays(shared[0]).replace(/^Can/, "You can")}.</p>` : ""}${note}${errorBox()}`,
        actions,
      });
    }
    if (wanted) {
      paint({
        title: "Not for this account.",
        body: html`<p>It went to another email, or it is over.</p>`,
        actions: html`<button type="button" class="btn btn--lang btn--xl" data-action="switch">Use another account</button><a class="btn btn--text btn--xl" href="#/projects">Projects</a>`,
        foot: me ? askMe(me, { switchable: false }) : "",
      });
      return answerStage(ctx.root, "no");
    }
    if (!invites.length) return paint({ title: "No invites.", actions: projects() });
    paint({ title: `${invites.length} invites`, body: html`<div class="list"><ul>${invites.map((i) => inviteRow(i))}</ul></div>${errorBox()}`, actions: projects() });
  };

  const accept = async (btn, invite) => {
    setBusy(btn, true, "Joining");
    showErrorBox(ctx.root.querySelector(".oops"), null);
    try {
      const done = await api(`/v1/invites/${enc(invite.id)}/accept`, { method: "POST", body: { token } });
      if (ctx.signal.aborted) return;
      const joined = Array.isArray(done?.projects) ? done.projects : [];
      invalidateProjects();
      paint({
        title: "You’re in.",
        body: html`<p>${joined.length ? `${projectNames(joined)} ${joined.length === 1 ? "is" : "are"} in your projects.` : `You are on ${personLabel(invite.owner)}’s team. The projects of this invite are gone.`}</p>`,
        actions: joined.length === 1 ? html`<a class="btn btn--lang btn--xl" href="#/p/${enc(joined[0].slug)}">Open ${joined[0].name || joined[0].slug}</a>` : projects(),
      });
      answerStage(ctx.root, "yes");
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      if (btn.isConnected) setBusy(btn, false);
      if (err?.status === 404) {
        invites = invites.filter((i) => i !== invite);
        return show();
      }
      showErrorBox(ctx.root.querySelector(".oops"), err);
    }
  };

  const decline = async (btn, invite) => {
    if (!sure(btn, `Decline the invite from ${personLabel(invite.owner)}`)) return;
    setBusy(btn, true, "Closing");
    try {
      await api(`/v1/invites/${enc(invite.id)}/decline`, { method: "POST" });
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      if (err?.status !== 404) {
        if (btn.isConnected) setBusy(btn, false);
        return showErrorBox(ctx.root.querySelector(".oops"), err);
      }
    }
    if (ctx.signal.aborted) return;
    invites = invites.filter((i) => i !== invite);
    if (invites.length && !wanted) {
      toast("Invite declined", { type: "info" });
      return show();
    }
    paint({ title: "No problem.", body: html`<p>${personLabel(invite.owner)} can invite you again.</p>`, actions: projects() });
    answerStage(ctx.root, "no");
  };

  ctx.root.addEventListener(
    "click",
    async (e) => {
      const btn = e.target.closest?.("[data-action]");
      if (!btn || btn.disabled) return;
      const { action, id } = btn.dataset;
      if (action === "switch") {
        // sign out here and come back to the same link, its secret included, after signing in with
        // the invited address
        const back = invitePage(wanted, token);
        await logout();
        navigate(`#/login?next=${encodeURIComponent(wanted ? back : "#/invites")}`, { replace: true });
        return;
      }
      const invite = invites.find((i) => String(i.id) === id);
      if (!invite) return;
      if (action === "accept") accept(btn, invite);
      else if (action === "decline") decline(btn, invite);
    },
    { signal: ctx.signal },
  );

  show();
}
