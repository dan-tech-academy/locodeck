// Team: the people the signed-in user invited into the projects they own, in seat order, and the
// invites still waiting for an answer. Each person holds one seat however many of the projects they
// join, and so does each pending invite. No email is sent: the owner copies an invite's link and
// sends it, and the invited person accepts from that link after signing in with that address. The
// link holds the invite's secret, which accepting needs.
import { api, enc } from "../api.js";
import { listProjects } from "../session.js";
import { html, raw, nextId, plural, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { pageHeader, emptyState, skeletonLines, setBusy, badge, copyButton, copyText, inlineCopy, showErrorBox } from "../ui/widgets.js";
import { openDialog, confirmDialog } from "../ui/dialog.js";
import { openMenu } from "../ui/menu.js";
import { toast, toastError } from "../ui/toast.js";
import { BILLING_HREF, isUnlimited, seatSummary, usagePercent, usageBar } from "../plans.js";
import { ownedProjects, personLabel, projectNames, inviteLink } from "../team.js";
import { createProjectDialog } from "./shared.js";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function section(id, title, desc, body) {
  return html`<section class="section" aria-labelledby="${id}">
    <div class="section__intro"><h2 class="section__title" id="${id}">${title}</h2><p class="section__desc">${desc}</p></div>
    <div class="section__body">${body}</div>
  </section>`;
}

// Checkboxes for the projects the user owns, the selected slugs checked.
function projectChecks(projects, selected) {
  return html`<div class="check-list">${projects.map(
    (p) => html`<label class="check-row"><input type="checkbox" class="checkbox" name="project" value="${p.slug}" ${selected.includes(p.slug) ? raw("checked") : ""} /><span class="check-row__text"><span class="check-row__title">${p.name}</span><span class="check-row__desc mono">${p.slug}</span></span></label>`,
  )}</div>`;
}

function normalTeam(res) {
  return {
    seats: res?.seats && typeof res.seats === "object" ? res.seats : { allowed: null, used: 0 },
    members: Array.isArray(res?.members) ? res.members : [],
    invites: Array.isArray(res?.invites) ? res.invites : [],
  };
}

export async function render(ctx) {
  ctx.setTitle("Team");
  ctx.setCrumbs([{ label: "Team" }]);
  ctx.root.innerHTML = String(html`<div class="page page--narrow"><div class="page-head"><span class="skel skel--title"></span></div>${skeletonLines(6)}</div>`);

  const [teamRes, projects] = await Promise.all([api("/v1/team", { signal: ctx.signal }), listProjects({ force: true })]);
  if (ctx.signal.aborted) return;
  let team = normalTeam(teamRes);
  const owned = ownedProjects(projects);
  const asked = ctx.query.get("project") || "";
  const initial = owned.some((p) => p.slug === asked) ? [asked] : owned.length === 1 ? [owned[0].slug] : [];
  const emailId = nextId("invite-email");

  const inviteBody = owned.length
    ? html`<form class="stack" data-invite novalidate>
        <div class="field">
          <label class="field__label" for="${emailId}">Email</label>
          <input class="input" id="${emailId}" name="email" type="email" inputmode="email" autocomplete="off" spellcheck="false" autocapitalize="off" maxlength="254" placeholder="name@example.com" required />
        </div>
        <fieldset class="fieldset">
          <legend class="field__label">Projects</legend>
          ${projectChecks(owned, initial)}
        </fieldset>
        <div class="callout callout--danger" role="alert" data-error hidden>${icon("alert-circle")}<div class="callout__body"></div></div>
        <div class="section__actions"><button type="submit" class="btn btn--primary" data-submit>${icon("user-plus")}<span>Create invite</span></button></div>
      </form>`
    : html`<div class="panel">${emptyState({
        icon: "folder",
        title: "Create a project first",
        text: "You invite people into projects you own. Projects others shared with you cannot be shared further.",
        actions: html`<button type="button" class="btn btn--primary" data-action="new-project">${icon("plus")}<span>New project</span></button>`,
        compact: true,
      })}</div>`;

  ctx.root.innerHTML = String(html`<div class="page page--narrow">
    ${pageHeader({
      title: "Team",
      description: "People you invite work in the projects you own. Each person holds one seat, however many of your projects they join.",
    })}
    ${section(
      "invite-title",
      "Invite someone",
      "No email is sent: copy the invite link and send it yourself. The link is what lets the person accept, after logging in or signing up with this address.",
      inviteBody,
    )}
    ${section(
      "people-title",
      "People",
      "In seat order. A pending invite holds a seat until it is accepted or cancelled.",
      html`<div class="stack" data-seats></div><div class="panel" data-people aria-live="polite"></div>`,
    )}
  </div>`);

  const seatsSlot = ctx.root.querySelector("[data-seats]");
  const peopleSlot = ctx.root.querySelector("[data-people]");

  const paintSeats = () => {
    const s = team.seats;
    const unlimited = isUnlimited(s.allowed);
    const allowed = Number(s.allowed);
    const summary = seatSummary(s);
    const suspended = team.members.filter((m) => m.suspended).length;
    const note = unlimited
      ? "Your team has no seat limit."
      : html`Each person on the team and each pending invite holds a seat. ${s.enforced === false ? "" : html`<a href="${BILLING_HREF}">Add seats on the Billing page</a>.`}`;
    seatsSlot.innerHTML = String(html`<div class="panel usage">
        <div class="usage__row">
          <div class="usage__head"><span class="usage__label">Seats</span><span class="usage__value">${summary}</span></div>
          ${unlimited || !(allowed > 0) ? "" : usageBar(usagePercent(s.used, allowed), summary)}
          <p class="usage__note">${note}</p>
        </div>
      </div>
      ${suspended
        ? html`<div class="callout callout--warning">${icon("pause-circle")}<div class="callout__body">
            <span class="callout__title">${plural(suspended, "person is", "people are")} suspended</span>
            <span>Your plan has fewer seats than people on the team, so the people added last cannot open your projects until seats return. Add seats on the Billing page, or choose whom to keep from a person's actions. Nothing is deleted.</span>
            <span class="callout__actions"><a class="btn btn--sm" href="${BILLING_HREF}">Open Billing</a></span>
          </div></div>`
        : ""}`);
  };

  const paintPeople = () => {
    const { members, invites } = team;
    if (!members.length && !invites.length) {
      peopleSlot.innerHTML = String(
        emptyState({
          icon: "users",
          title: "No one on your team yet",
          text: owned.length ? "Invite someone above. They work in the projects you choose, and you can change those later." : "Create a project, then invite people into it.",
          compact: true,
        }),
      );
      return;
    }
    peopleSlot.innerHTML = String(html`<div class="table-wrap"><table class="table table--stack">
      <caption class="sr-only">People on your team and pending invites, in seat order</caption>
      <thead><tr><th scope="col">Person</th><th scope="col">Projects</th><th scope="col">Status</th><th scope="col" class="cell-actions"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>
        ${members.map((m) => {
          const name = personLabel(m);
          return html`<tr>
            <td><span class="cell-stack"><span class="strong truncate">${name}</span>${m.email && m.email !== name ? html`<span class="cell-stack__sub truncate">${m.email}</span>` : ""}</span></td>
            <td data-label="Projects">${projectNames(m.projects)}</td>
            <td data-label="Status">${m.suspended ? badge("Suspended", "danger") : badge("Active", "success")}</td>
            <td class="cell-actions"><button type="button" class="btn btn--ghost btn--icon btn--sm" data-action="member-menu" data-id="${m.user_id}" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for ${name}" data-tip="Actions">${icon("more-horizontal")}</button></td>
          </tr>`;
        })}
        ${invites.map(
          (i) => html`<tr>
            <td><span class="cell-stack"><span class="strong truncate">${i.email}</span><span class="cell-stack__sub">Invited ${timeAgo(i.created_at, "")}</span></span></td>
            <td data-label="Projects">${projectNames(i.projects)}</td>
            <td data-label="Status">${badge("Pending", "warning")}</td>
            <td class="cell-actions">${copyButton(inviteLink(i), { label: `Copy invite link for ${i.email}` })}<button type="button" class="btn btn--ghost btn--icon btn--sm" data-action="invite-menu" data-id="${i.id}" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for the invite to ${i.email}" data-tip="Actions">${icon("more-horizontal")}</button></td>
          </tr>`,
        )}
      </tbody></table></div>`);
  };

  const paint = () => {
    paintSeats();
    paintPeople();
  };

  const load = async () => {
    try {
      team = normalTeam(await api("/v1/team", { signal: ctx.signal }));
      if (!ctx.signal.aborted) paint();
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      toastError(err, "Could not refresh the team");
    }
  };

  // Owned projects to pick from, the current ones checked. An invite needs at least one project;
  // a member may have none and still keeps the seat.
  const projectsDialog = ({ title, description, selected, allowNone, save }) =>
    openDialog({
      title,
      description,
      submitLabel: "Save projects",
      submitBusyLabel: "Saving",
      body: html`<fieldset class="fieldset">
        <legend class="field__label">Projects</legend>
        ${owned.length ? projectChecks(owned, selected) : html`<p class="muted">You own no projects.</p>`}
        ${allowNone ? html`<p class="field__help">With no projects, they keep their seat until you remove them from the team.</p>` : ""}
      </fieldset>`,
      onSubmit: async (fd) => {
        const slugs = fd.getAll("project").map(String);
        if (!allowNone && !slugs.length) throw new Error("Choose at least one project.");
        await save(slugs);
        return true;
      },
    }).result;

  const editMember = async (m) => {
    const name = personLabel(m);
    const ok = await projectsDialog({
      title: "Edit projects",
      description: `The projects ${name} works in. This changes no seat.`,
      selected: (m.projects || []).map((p) => p.slug),
      allowNone: true,
      save: (slugs) => api(`/v1/team/members/${enc(m.user_id)}`, { method: "PATCH", body: { projects: slugs } }),
    });
    if (ok !== true || ctx.signal.aborted) return;
    toast("Projects saved", { detail: name });
    load();
  };

  const keepMember = async (m) => {
    const name = personLabel(m);
    const ok = await confirmDialog({
      title: `Keep ${name} instead?`,
      message: `${name} moves to the front of the seat order and can open your projects again. While seats are short, the person added last among the others is suspended instead.`,
      confirmLabel: `Keep ${name}`,
      busyLabel: "Saving",
      onConfirm: () => api(`/v1/team/members/${enc(m.user_id)}`, { method: "PATCH", body: { keep: true } }),
    });
    if (!ok || ctx.signal.aborted) return;
    toast("Seat order changed", { detail: `${name} now comes first.` });
    load();
  };

  const removeMember = async (m) => {
    const name = personLabel(m);
    const ok = await confirmDialog({
      title: `Remove ${name} from your team?`,
      message: `${name} loses access to all your projects at once, and their seat frees up. What they wrote stays in the projects; the API keys they created, and the webhooks they created or last pointed at a new URL, stop working until they have access again.`,
      confirmLabel: "Remove from team",
      busyLabel: "Removing",
      danger: true,
      onConfirm: () => api(`/v1/team/members/${enc(m.user_id)}`, { method: "DELETE" }),
    });
    if (!ok || ctx.signal.aborted) return;
    toast("Removed from your team", { detail: name });
    load();
  };

  const editInvite = async (i) => {
    const ok = await projectsDialog({
      title: "Edit projects",
      description: `The projects ${i.email} joins on accepting the invite.`,
      selected: (i.projects || []).map((p) => p.slug),
      allowNone: false,
      save: (slugs) => api(`/v1/team/invites/${enc(i.id)}`, { method: "PATCH", body: { projects: slugs } }),
    });
    if (ok !== true || ctx.signal.aborted) return;
    toast("Projects saved", { detail: `Invite to ${i.email}` });
    load();
  };

  const cancelInvite = async (i) => {
    const ok = await confirmDialog({
      title: `Cancel the invite to ${i.email}?`,
      message: "The invite link stops working and its seat frees up. You can invite them again later.",
      confirmLabel: "Cancel invite",
      cancelLabel: "Keep invite",
      busyLabel: "Cancelling",
      danger: true,
      onConfirm: () => api(`/v1/team/invites/${enc(i.id)}`, { method: "DELETE" }),
    });
    if (!ok || ctx.signal.aborted) return;
    toast("Invite cancelled", { detail: i.email });
    load();
  };

  // The link of a new invite, to copy and send: it is what lets the person accept.
  const inviteCreated = (invite, email) => {
    const link = inviteLink(invite);
    return openDialog({
      title: "Invite created",
      description: `Send this link to ${email}. No email is sent.`,
      hideCancel: true,
      submitLabel: "Done",
      body: html`<div class="stack">
        ${link ? inlineCopy(link, { label: "Copy invite link" }) : html`<p class="muted">Copy the link from the invite's row below.</p>`}
        <p class="muted">They accept it after logging in or signing up with ${email}. Anyone signed in with that address can see the invite, but only the link lets them accept it, so send it to them alone. You can copy it again from the invite's row.</p>
      </div>`,
    }).result;
  };

  const copyInvite = async (invite) => {
    const link = inviteLink(invite);
    const ok = link ? await copyText(link) : false;
    if (ok) toast("Invite link copied", { detail: `Send it to ${invite.email}.` });
    else toast("Could not copy the invite link", { type: "error", detail: link || "Copy it from the invite's row." });
  };

  ctx.root.addEventListener(
    "click",
    (e) => {
      const t = e.target.closest?.("[data-action]");
      if (!t || !ctx.root.contains(t)) return;
      const a = t.dataset.action;
      if (a === "new-project") createProjectDialog();
      else if (a === "member-menu") {
        const m = team.members.find((x) => String(x.user_id) === t.dataset.id);
        if (!m) return;
        openMenu(t, {
          align: "end",
          label: `Actions for ${personLabel(m)}`,
          items: [
            { label: "Edit projects", icon: "pencil", onSelect: () => editMember(m) },
            ...(m.suspended ? [{ label: "Keep this person instead", icon: "check-circle", onSelect: () => keepMember(m) }] : []),
            { type: "separator" },
            { label: "Remove from team", icon: "trash", danger: true, onSelect: () => removeMember(m) },
          ],
        });
      } else if (a === "invite-menu") {
        const i = team.invites.find((x) => String(x.id) === t.dataset.id);
        if (!i) return;
        openMenu(t, {
          align: "end",
          label: `Actions for the invite to ${i.email}`,
          items: [
            { label: "Copy invite link", icon: "copy", onSelect: () => copyInvite(i) },
            { label: "Edit projects", icon: "pencil", onSelect: () => editInvite(i) },
            { type: "separator" },
            { label: "Cancel invite", icon: "x", danger: true, onSelect: () => cancelInvite(i) },
          ],
        });
      }
    },
    { signal: ctx.signal },
  );

  const form = ctx.root.querySelector("[data-invite]");
  if (form) {
    const emailInput = form.querySelector(`#${emailId}`);
    const errorBox = form.querySelector("[data-error]");
    const submit = form.querySelector("[data-submit]");
    const fail = (err, field) => {
      showErrorBox(errorBox, err);
      if (field) {
        if (field === emailInput) field.setAttribute("aria-invalid", "true");
        field.focus();
      }
    };
    form.addEventListener(
      "submit",
      async (e) => {
        e.preventDefault();
        if (submit.disabled) return;
        showErrorBox(errorBox, null);
        emailInput.removeAttribute("aria-invalid");
        const email = emailInput.value.trim();
        const slugs = [...form.querySelectorAll('input[name="project"]:checked')].map((c) => c.value);
        if (!EMAIL_RE.test(email)) return fail("Enter an email address like name@example.com.", emailInput);
        if (!slugs.length) return fail("Choose at least one project to invite them into.", form.querySelector('input[name="project"]'));
        setBusy(submit, true, "Inviting");
        try {
          const invite = await api("/v1/team/invites", { method: "POST", body: { email, projects: slugs } });
          if (ctx.signal.aborted) return;
          emailInput.value = "";
          await load();
          if (!ctx.signal.aborted) inviteCreated(invite, invite?.email || email);
        } catch (err) {
          if (ctx.signal.aborted || err?.name === "AbortError") return;
          const field = err?.details?.field;
          fail(err, field === "email" ? emailInput : field === "projects" ? form.querySelector('input[name="project"]') : null);
        } finally {
          if (submit.isConnected) setBusy(submit, false);
        }
      },
      { signal: ctx.signal },
    );
  }

  paint();
}
