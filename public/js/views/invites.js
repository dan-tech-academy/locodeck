// Invites for the signed-in user: owners who invited this account's email address into their
// projects. Joining adds the user to every project of the invite that the owner still owns.
// #/invites/:id?t=<secret> is the link an owner sends by hand; it opens here, and joining needs both
// its secret and the invited address. Opened without the secret (from the projects page or this
// list), an invite can only be declined, and the page says to open the owner's link to join. When
// the linked invite is not addressed to this account the page says so.
import { api, enc } from "../api.js";
import { t } from "../i18n.js";
import { navigate } from "../router.js";
import { getMe, listProjects, logout } from "../session.js";
import { patch, read } from "../store.js";
import { answerStage, askMe, askPage, langLine } from "../ui/ask.js";
import { html } from "../ui/dom.js";
import { personShape } from "../ui/look.js";
import { bones, chip, errorBox, setBusy, showErrorBox, sure } from "../ui/widgets.js";
import { toast } from "../ui/toast.js";
import { rightSays, youMay } from "../rights.js";
import { personLabel, projectNames, inviteTitle, inviteToken, invitePage } from "../team.js";

// What can be done with an invite. It can be accepted only on the page its link opened (`wanted`,
// with the link's secret `token`); any other invite can be declined, with a line on how to join.
export function inviteChoices(invite, { wanted = "", token = "", size = "xl" } = {}) {
  const owner = personLabel(invite.owner);
  const canJoin = invite.id === wanted && Boolean(token);
  return {
    note: canJoin ? "" : html`<p data-needs-link>${t("invite.openLink", { owner })}</p>`,
    actions: html`${canJoin ? html`<button type="button" class="btn btn--lang btn--${size}" data-action="accept" data-id="${invite.id}">${t("invite.join")}</button>` : ""}<button type="button" class="btn btn--text btn--${size}" data-action="decline" data-id="${invite.id}" aria-label="${t("invite.decline", { owner })}"><span>${t("invite.noThanks")}</span></button>`,
  };
}

// "Ana shares Trail Guide", or how many projects when there are more.
export function shareTitle(invite) {
  const projects = Array.isArray(invite?.projects) ? invite.projects : [];
  const owner = personLabel(invite?.owner);
  if (!projects.length) return t("invite.wantsYou", { owner });
  return projects.length === 1 ? t("invite.sharesOne", { owner, project: projectNames(projects) }) : t("invite.sharesMany", { owner, n: projects.length });
}

// What the invited person will be able to do in each project.
const invitedTo = (projects) => html`<ul class="invited">${projects.map((p) => html`<li><b>${p.name || p.slug}</b><span>${rightSays(p)}</span></li>`)}</ul>`;

// One pending invite of a list, opened without its link.
export function inviteRow(invite, opts = {}) {
  const { note, actions } = inviteChoices(invite, { size: "sm", ...opts });
  return html`<li>${personShape(invite.owner)}<div class="grow"><b>${inviteTitle(invite)}</b>${invite.projects?.length ? invitedTo(invite.projects) : html`<p>${projectNames([])}</p>`}${note}</div>${actions}</li>`;
}

const INVITES = "/v1/invites";

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = () => [INVITES];

const HELLO = [
  ["en", "Hello, ", "!"],
  ["de", "Hallo ", "!"],
  ["fr", "Bonjour ", " !"],
  ["es", "¡Hola, ", "!"],
];

export async function render(ctx) {
  const wanted = ctx.params.id || "";
  const token = inviteToken(ctx.query);
  ctx.setTitle(t("invite.title"));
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
  const projects = (label = t("word.projects")) => html`<a class="btn btn--lang btn--xl" href="#/projects">${label}</a>`;

  ctx.root.innerHTML = String(askPage({ palette: "amber", title: html`<span class="sr-only">${t("doing.loading")}</span>`, body: bones(3), stageClass: "is-deck" }));
  const load = async () => {
    const res = await read(INVITES, { signal: ctx.signal });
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
        body: html`${linked.owner?.email ? html`<div class="chips">${chip(linked.owner.email)}</div>` : ""}${shared.length > 1 ? invitedTo(shared) : shared.length ? html`<p class="t-title">${shared[0].permission === "view" ? t("invite.youView") : t("invite.youMay", { may: youMay(shared[0]) })}</p>` : ""}${note}${errorBox()}`,
        actions,
      });
    }
    if (wanted) {
      paint({
        title: t("invite.notYours.title"),
        body: html`<p>${t("invite.notYours.text")}</p>`,
        actions: html`<button type="button" class="btn btn--lang btn--xl" data-action="switch">${t("me.other")}</button><a class="btn btn--text btn--xl" href="#/projects">${t("word.projects")}</a>`,
        foot: me ? askMe(me, { switchable: false }) : "",
      });
      return answerStage(ctx.root, "no");
    }
    if (!invites.length) return paint({ title: t("invite.none"), actions: projects() });
    paint({ title: t("invite.many", { n: invites.length }), body: html`<div class="list"><ul>${invites.map((i) => inviteRow(i))}</ul></div>${errorBox()}`, actions: projects() });
  };

  // An invite that was answered is on no page any more, and what the answer says stays on this one.
  let isAnswered = false;
  const drop = (invite) => {
    invites = invites.filter((i) => i.id !== invite.id);
    patch(INVITES, (res) => void (res.data = res.data.filter((i) => i.id !== invite.id)));
  };
  ctx.renew = async () => {
    const now = await load();
    if (isAnswered || ctx.root.querySelector(".is-armed, [data-busy]")) return;
    invites = now;
    show();
  };

  const accept = async (btn, invite) => {
    setBusy(btn, true, t("doing.joining"));
    showErrorBox(ctx.root.querySelector(".oops"), null);
    try {
      const done = await api(`/v1/invites/${enc(invite.id)}/accept`, { method: "POST", body: { token } });
      drop(invite);
      // the pages that this leads to are drawn from it
      listProjects({ force: true }).catch(() => {});
      if (ctx.signal.aborted) return;
      isAnswered = true;
      const joined = Array.isArray(done?.projects) ? done.projects : [];
      paint({
        title: t("invite.in.title"),
        body: html`<p>${joined.length ? t("invite.in.projects", { projects: projectNames(joined), n: joined.length }) : t("invite.in.noProjects", { owner: personLabel(invite.owner) })}</p>`,
        actions: joined.length === 1 ? html`<a class="btn btn--lang btn--xl" href="#/p/${enc(joined[0].slug)}">${t("do.openNamed", { name: joined[0].name || joined[0].slug })}</a>` : projects(),
      });
      answerStage(ctx.root, "yes");
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      if (btn.isConnected) setBusy(btn, false);
      if (err?.status === 404) {
        drop(invite);
        return show();
      }
      showErrorBox(ctx.root.querySelector(".oops"), err);
    }
  };

  const decline = async (btn, invite) => {
    if (!sure(btn, t("invite.decline", { owner: personLabel(invite.owner) }))) return;
    setBusy(btn, true, t("doing.closing"));
    try {
      await api(`/v1/invites/${enc(invite.id)}/decline`, { method: "POST" });
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      if (err?.status !== 404) {
        if (btn.isConnected) setBusy(btn, false);
        return showErrorBox(ctx.root.querySelector(".oops"), err);
      }
    }
    drop(invite);
    if (ctx.signal.aborted) return;
    if (invites.length && !wanted) {
      toast(t("invite.declined"), { type: "info" });
      return show();
    }
    isAnswered = true;
    paint({ title: t("invite.fine.title"), body: html`<p>${t("invite.fine.text", { owner: personLabel(invite.owner) })}</p>`, actions: projects() });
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
