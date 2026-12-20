// Project settings: general (name, auto-MT), members, API keys, webhooks, danger zone. Members of
// the owner's team see the same page without renaming, deleting or managing members.
import { api, projectPath, enc } from "../api.js";
import { getProject, getMe, invalidateProject, invalidateProjects, forgetProject } from "../session.js";
import { navigate } from "../router.js";
import { html, raw, nextId, fmtDateTime, timeAgo, plural, hostOf } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { pageHeader, setBusy, switchButton, emptyState, badge, inlineCopy, skeletonLines, errorDetail } from "../ui/widgets.js";
import { openDialog, confirmDialog } from "../ui/dialog.js";
import { openMenu } from "../ui/menu.js";
import { toast, toastError } from "../ui/toast.js";
import { creatorLabel, isMemberProject, pausedReason, personLabel } from "../team.js";
import { crumbsFor, notFoundProject } from "./shared.js";

const SCOPES = [
  { id: "read", label: "Read", desc: "Projects, keys, translations, exports" },
  { id: "write", label: "Write", desc: "Create and edit keys and translations, import, review" },
  { id: "translate", label: "Translate", desc: "Run machine translation" },
];

const EVENTS = [
  { id: "translation.updated", desc: "A translation was created, edited or reviewed" },
  { id: "key.created", desc: "A key was added" },
  { id: "key.updated", desc: "A key was renamed or moved" },
  { id: "key.deleted", desc: "A key was deleted" },
  { id: "import.completed", desc: "A file import finished" },
  { id: "translate.completed", desc: "A machine translation run finished" },
];

// A key's or webhook's first cell: its label, who created it when a member did, and why it is on hold
// when its creator has no access to the project now (`paused` in the API). "On hold", not "Paused":
// a webhook turned off with its Active switch is the one called paused here.
export function createdCell(label, item, what, added = "") {
  const sub = [added, creatorLabel(item)].filter(Boolean).join(" · ");
  return html`<span class="cell-stack"><span>${label}${item.paused ? html` ${badge("On hold", "warning")}` : ""}</span>${sub ? html`<span class="cell-stack__sub">${sub}</span>` : ""}${item.paused ? html`<span class="cell-stack__sub">${pausedReason(item, what)}</span>` : ""}</span>`;
}

// The body the Edit webhook dialog sends: the URL only when the field differs from the one it
// loaded. A PATCH with another URL makes whoever sends it the webhook's creator, so saving only the
// events must not send a URL back, which may differ from the stored one when the list shown is older.
export function webhookPatch(hook, url, events) {
  return url === hook.url.trim() ? { events } : { url, events };
}

function section(id, title, desc, body) {
  return html`<section class="section" aria-labelledby="${id}">
    <div class="section__intro"><h2 class="section__title" id="${id}">${title}</h2><p class="section__desc">${desc}</p></div>
    <div class="section__body">${body}</div>
  </section>`;
}

function secretDialog({ title, description, secret, extra = "" }) {
  return openDialog({
    title,
    description,
    hideCancel: true,
    submitLabel: "Done",
    body: html`<div class="stack">
      <div class="callout callout--warning">${icon("lock")}<div class="callout__body"><span class="callout__title">Copy it now</span><span>It is shown only once. Store it in your secret manager or CI settings.</span></div></div>
      ${inlineCopy(secret, { label: "Copy secret" })}
      ${extra}
    </div>`,
  }).result;
}

export async function render(ctx) {
  const { slug } = ctx.params;
  ctx.setTitle("Settings");
  ctx.root.innerHTML = String(html`<div class="page page--narrow"><div class="page-head"><span class="skel skel--title"></span></div>${skeletonLines(6)}</div>`);
  let project;
  try {
    project = await getProject(slug, { force: true });
  } catch (e) {
    if (e?.status === 404) {
      ctx.setCrumbs(crumbsFor(null, "Not found"));
      ctx.root.innerHTML = String(notFoundProject(slug));
      return;
    }
    throw e;
  }
  if (ctx.signal.aborted) return;
  ctx.setTitle("Settings", project.name);
  ctx.setCrumbs(crumbsFor(project, "Settings"));
  const ids = { name: nextId("pname"), mt: nextId("automt") };
  // only the owner renames, deletes and manages members; a project without a role is the user's own
  const isOwner = !isMemberProject(project);
  const ownerName = String(project.owner?.name ?? "").trim();

  ctx.root.innerHTML = String(html`<div class="page page--narrow">
    ${pageHeader({ title: "Settings", description: html`Configuration for <span class="mono">${project.slug}</span>.` })}
    ${section(
      "general-title",
      "General",
      isOwner
        ? "How the project is named and whether new base text is translated automatically."
        : `Whether new base text is translated automatically. Only ${ownerName || "the owner"} can rename or delete this project.`,
      html`<form class="stack" data-general novalidate>
        ${isOwner
          ? html`<div class="field">
              <label class="field__label" for="${ids.name}">Project name</label>
              <div class="inline-form">
                <input class="input" id="${ids.name}" name="name" value="${project.name}" maxlength="200" autocomplete="off" />
                <button type="submit" class="btn" data-save-name disabled>Save</button>
              </div>
            </div>`
          : ""}
        <div class="switch-row">
          <div class="cell-stack">
            <span class="field__label" id="${ids.mt}-label">Auto machine translation</span>
            <span class="field__help" id="${ids.mt}-help">When base text changes, fill missing translations in every language with Workers AI. Results are marked as machine translated.</span>
          </div>
          ${switchButton({ checked: project.auto_mt, label: "Auto machine translation", id: ids.mt, describedBy: `${ids.mt}-help` })}
        </div>
      </form>`,
    )}
    ${section(
      "members-title",
      "Members",
      isOwner
        ? "People from your team who work in this project. Adding someone already on your team takes no new seat."
        : `People who work in this project, which ${ownerName || "its owner"} owns. What you write here counts against the owner's plan.`,
      html`<div class="panel"><div data-members>${skeletonLines(2)}</div></div>
        <div class="section__actions">
          ${isOwner
            ? html`<button type="button" class="btn" data-action="add-member" aria-haspopup="menu" aria-expanded="false">${icon("user-plus")}<span>Add from your team</span></button>
                <a class="btn btn--ghost" href="#/team?project=${enc(project.slug)}">Invite someone new</a>`
            : html`<button type="button" class="btn btn--danger-outline" data-action="leave-project">${icon("log-out")}<span>Leave project</span></button>`}
        </div>`,
    )}
    ${section(
      "keys-title",
      "API keys",
      "Project keys for CI, the CLI and the in-context SDK. Each key is shown once, when you create it.",
      html`<div class="panel"><div data-keys>${skeletonLines(2)}</div></div>
        <div class="section__actions"><button type="button" class="btn" data-action="new-key">${icon("plus")}<span>Create API key</span></button></div>`,
    )}
    ${section(
      "hooks-title",
      "Webhooks",
      html`Signed JSON POSTs when strings change. Verify the <code class="inline">x-locodeck-signature</code> header with the secret shown at creation.`,
      html`<div class="panel"><div data-hooks>${skeletonLines(2)}</div></div>
        <div class="section__actions"><button type="button" class="btn" data-action="new-hook">${icon("plus")}<span>Add webhook</span></button></div>`,
    )}
    ${isOwner
      ? section(
          "danger-title",
          "Danger zone",
          "Permanent actions. There is no undo.",
          html`<div class="danger-box">
            <div class="cell-stack"><span class="danger-box__title">Delete this project</span><span class="muted">Removes every key, translation, screenshot, API key and webhook of ${project.name}.</span></div>
            <button type="button" class="btn btn--danger-outline" data-action="delete-project">${icon("trash")}<span>Delete project</span></button>
          </div>`,
        )
      : ""}
  </div>`);

  // ---------- general ----------
  const general = ctx.root.querySelector("[data-general]");
  const nameInput = general.querySelector(`#${ids.name}`);
  const saveName = general.querySelector("[data-save-name]");
  const mtSwitch = general.querySelector(`#${ids.mt}`);
  let savedName = project.name;
  nameInput?.addEventListener("input", () => {
    saveName.disabled = !nameInput.value.trim() || nameInput.value.trim() === savedName;
  }, { signal: ctx.signal });
  general.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
      if (!nameInput) return;
      const name = nameInput.value.trim();
      if (!name || name === savedName) return;
      setBusy(saveName, true, "Saving");
      try {
        await api(projectPath(slug), { method: "PATCH", body: { name } });
        savedName = name;
        invalidateProject(slug);
        invalidateProjects();
        ctx.setCrumbs(crumbsFor({ ...project, name }, "Settings"));
        toast("Project renamed", { detail: `Now called ${name}.` });
      } catch (err) {
        toastError(err, "Could not rename the project");
      } finally {
        setBusy(saveName, false);
        saveName.disabled = nameInput.value.trim() === savedName;
      }
    },
    { signal: ctx.signal },
  );
  mtSwitch.addEventListener(
    "click",
    async () => {
      const next = mtSwitch.getAttribute("aria-checked") !== "true";
      mtSwitch.setAttribute("aria-checked", String(next));
      mtSwitch.disabled = true;
      try {
        await api(projectPath(slug), { method: "PATCH", body: { auto_mt: next } });
        invalidateProject(slug);
        toast(next ? "Auto machine translation is on" : "Auto machine translation is off", { type: "info" });
      } catch (err) {
        mtSwitch.setAttribute("aria-checked", String(!next));
        toastError(err, "Could not change auto machine translation");
      } finally {
        mtSwitch.disabled = false;
      }
    },
    { signal: ctx.signal },
  );

  // ---------- API keys ----------
  const keysSlot = ctx.root.querySelector("[data-keys]");
  let keys = [];
  const paintKeys = () => {
    keysSlot.innerHTML = keys.length
      ? String(html`<div class="table-wrap"><table class="table table--stack">
          <thead><tr><th scope="col">Name</th><th scope="col">Scopes</th><th scope="col">Created</th><th scope="col">Last used</th><th scope="col" class="cell-actions"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>${keys.map(
            (k) => html`<tr>
              <td>${createdCell(html`<span class="strong">${k.name}</span>`, k, "key")}</td>
              <td><span class="cluster">${(k.scopes || []).map((s) => badge(s, "", { mono: true }))}</span></td>
              <td data-label="Created">${timeAgo(k.created_at)}</td>
              <td data-label="Last used">${timeAgo(k.last_used_at, "Never")}</td>
              <td class="cell-actions"><button type="button" class="btn btn--ghost btn--sm" data-action="revoke-key" data-id="${k.id}">Revoke</button></td>
            </tr>`,
          )}</tbody></table></div>`)
      : String(emptyState({ icon: "key", title: "No API keys", text: "Create one for CI or the in-context SDK.", compact: true }));
  };
  const loadKeys = async () => {
    keys = (await api(projectPath(slug, "/api-keys"), { signal: ctx.signal })).data;
    if (!ctx.signal.aborted) paintKeys();
  };

  const newKey = () => {
    const id = nextId("kname");
    openDialog({
      title: "Create API key",
      description: `A key for ${project.name} only. Give it the fewest scopes it needs.`,
      submitLabel: "Create key",
      submitBusyLabel: "Creating",
      body: html`<div class="field"><label class="field__label" for="${id}">Name</label><input class="input" id="${id}" name="name" placeholder="github-actions" maxlength="100" autocomplete="off" /><p class="field__help">Something that tells you where the key is used.</p></div>
        <fieldset class="fieldset" style="margin-top: var(--space-4)"><legend class="field__label">Scopes</legend><div class="check-list">
          ${SCOPES.map(
            (s) => html`<label class="check-row"><input type="checkbox" class="checkbox" name="scope" value="${s.id}" ${s.id !== "translate" ? raw("checked") : ""} /><span class="check-row__text"><span class="check-row__title mono">${s.id}</span><span class="check-row__desc">${s.desc}</span></span></label>`,
          )}
        </div></fieldset>`,
      onSubmit: async (fd) => {
        const scopes = fd.getAll("scope").map(String);
        if (!scopes.length) throw new Error("Choose at least one scope.");
        const res = await api(projectPath(slug, "/api-keys"), { method: "POST", body: { name: String(fd.get("name") || "").trim() || "key", scopes: scopes.join(",") } });
        return res;
      },
    }).result.then(async (res) => {
      if (!res || res === true) return;
      await loadKeys().catch(() => {});
      await secretDialog({
        title: "API key created",
        description: `${res.name} · ${res.scopes.join(", ")}`,
        secret: res.key,
        extra: html`<p class="muted">Use it as <code class="inline">LOCODECK_API_KEY</code> for the CLI, or as the SDK <code class="inline">apiKey</code>.</p>`,
      });
    });
  };

  // ---------- webhooks ----------
  const hooksSlot = ctx.root.querySelector("[data-hooks]");
  let hooks = [];
  const paintHooks = () => {
    hooksSlot.innerHTML = hooks.length
      ? String(html`<div class="table-wrap"><table class="table table--stack">
          <thead><tr><th scope="col">Endpoint</th><th scope="col">Events</th><th scope="col">Active</th><th scope="col" class="cell-actions"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>${hooks.map((w) => {
            const evs = w.events || [];
            return html`<tr>
              <td>${createdCell(html`<span class="mono truncate hook-url" data-tip="${w.url}">${w.url}</span>`, w, "webhook", `Added ${fmtDateTime(w.created_at)}`)}</td>
              <td data-label="Events"><span class="badge" data-tip="${evs.join(", ")}">${plural(evs.length, "event")}</span></td>
              <td data-label="Active">${switchButton({ checked: !!w.active, label: `Deliver events to ${hostOf(w.url)}`, id: `hook-${w.id}` })}</td>
              <td class="cell-actions"><button type="button" class="btn btn--ghost btn--icon btn--sm" data-action="hook-menu" data-id="${w.id}" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for ${hostOf(w.url)}" data-tip="Actions">${icon("more-horizontal")}</button></td>
            </tr>`;
          })}</tbody></table></div>`)
      : String(emptyState({ icon: "webhook", title: "No webhooks", text: "Get a POST when translations change, for example to trigger a deploy.", compact: true }));
  };
  const loadHooks = async () => {
    hooks = (await api(projectPath(slug, "/webhooks"), { signal: ctx.signal })).data;
    if (!ctx.signal.aborted) paintHooks();
  };

  const hookDialog = (hook = null) => {
    const id = nextId("hurl");
    const selected = hook ? hook.events || [] : EVENTS.map((e) => e.id);
    return openDialog({
      title: hook ? "Edit webhook" : "Add webhook",
      description: hook ? "" : "locodeck POSTs JSON to this URL, signed with a secret you get next.",
      submitLabel: hook ? "Save webhook" : "Add webhook",
      submitBusyLabel: "Saving",
      body: html`<div class="field"><label class="field__label" for="${id}">Endpoint URL</label><input class="input input--mono" id="${id}" name="url" type="url" placeholder="https://example.com/hooks/locodeck" value="${hook?.url || ""}" autocomplete="off" spellcheck="false" autocapitalize="off" /></div>
        <fieldset class="fieldset" style="margin-top: var(--space-4)"><legend class="field__label">Events</legend><div class="check-list">
          ${EVENTS.map(
            (ev) => html`<label class="check-row"><input type="checkbox" class="checkbox" name="event" value="${ev.id}" ${selected.includes(ev.id) ? raw("checked") : ""} /><span class="check-row__text"><span class="check-row__title mono">${ev.id}</span><span class="check-row__desc">${ev.desc}</span></span></label>`,
          )}
        </div></fieldset>`,
      onSubmit: async (fd) => {
        const url = String(fd.get("url") || "").trim();
        const events = fd.getAll("event").map(String);
        if (!/^https?:\/\//i.test(url)) {
          const e = new Error("Enter a full URL that starts with https://.");
          e.details = { field: "url" };
          throw e;
        }
        if (!events.length) throw new Error("Choose at least one event.");
        if (hook) {
          await api(projectPath(slug, `/webhooks/${enc(hook.id)}`), { method: "PATCH", body: webhookPatch(hook, url, events) });
          toast("Webhook saved");
          return { updated: true };
        }
        return api(projectPath(slug, "/webhooks"), { method: "POST", body: { url, events } });
      },
    }).result.then(async (res) => {
      if (!res || res === true) return;
      await loadHooks().catch(() => {});
      if (res.secret) {
        await secretDialog({
          title: "Webhook added",
          description: hostOf(res.url),
          secret: res.secret,
          extra: html`<p class="muted">Check each delivery: <code class="inline">x-locodeck-signature: sha256=&lt;hmac&gt;</code> is the HMAC-SHA256 of the raw body with this secret.</p>`,
        });
      }
    });
  };

  const deliveries = async (hook) => {
    const d = openDialog({
      title: "Recent deliveries",
      description: hook.url,
      size: "lg",
      hideCancel: true,
      submitLabel: "Close",
      body: skeletonLines(3),
    });
    try {
      const res = await api(projectPath(slug, `/webhooks/${enc(hook.id)}/deliveries`), { signal: d.signal });
      d.body.innerHTML = res.data.length
        ? String(html`<div class="table-wrap"><table class="table">
            <thead><tr><th scope="col">Event</th><th scope="col">Result</th><th scope="col">Detail</th><th scope="col">When</th></tr></thead>
            <tbody>${res.data.map((x) => {
              const ok = x.status >= 200 && x.status < 300 && !x.error;
              return html`<tr>
                <td class="mono">${x.event}</td>
                <td>${ok ? badge(`HTTP ${x.status}`, "success") : badge(x.status ? `HTTP ${x.status}` : "Failed", "danger")}</td>
                <td class="muted">${x.error || ""}</td>
                <td>${timeAgo(x.created_at)}</td>
              </tr>`;
            })}</tbody></table></div>`)
        : String(emptyState({ icon: "send", title: "No deliveries yet", text: "Send a test, or change a translation to trigger one.", compact: true }));
    } catch (err) {
      if (err?.name !== "AbortError") d.body.innerHTML = String(html`<div class="callout callout--danger">${icon("alert-circle")}<div class="callout__body">${err.message}</div></div>`);
    }
  };

  // ---------- members ----------
  const membersSlot = ctx.root.querySelector("[data-members]");
  let members = [];
  let meId = "";
  const paintMembers = () => {
    if (!members.length) {
      membersSlot.innerHTML = String(emptyState({ icon: "users", title: "No members", text: "Only the owner works in this project.", compact: true }));
      return;
    }
    const others = members.some((m) => m.role !== "owner");
    membersSlot.innerHTML = String(html`<div class="table-wrap"><table class="table table--stack">
      <caption class="sr-only">Members of ${project.name}</caption>
      <thead><tr><th scope="col">Person</th><th scope="col">Role</th><th scope="col">Added</th>${isOwner && others ? html`<th scope="col" class="cell-actions"><span class="sr-only">Actions</span></th>` : ""}</tr></thead>
      <tbody>${members.map((m) => {
        const name = personLabel(m);
        const you = meId && String(m.user_id) === String(meId);
        return html`<tr>
          <td><span class="cell-stack"><span class="strong truncate">${name}${you ? html` <span class="muted">(you)</span>` : ""}</span>${m.email && m.email !== name ? html`<span class="cell-stack__sub truncate">${m.email}</span>` : ""}</span></td>
          <td data-label="Role">${m.role === "owner" ? badge("Owner", "accent") : badge("Member")}${m.suspended ? html` ${badge("Suspended", "danger")}` : ""}</td>
          <td data-label="Added">${timeAgo(m.added_at, m.role === "owner" ? "From the start" : "Unknown")}</td>
          ${isOwner && others
            ? html`<td class="cell-actions">${m.role === "owner" ? "" : html`<button type="button" class="btn btn--ghost btn--sm" data-action="remove-member" data-id="${m.user_id}" aria-label="Remove ${name} from this project">Remove</button>`}</td>`
            : ""}
        </tr>`;
      })}</tbody></table></div>`);
  };
  // The list explains itself on failure instead of hiding the keys and webhooks below it.
  const loadMembers = async () => {
    try {
      const [res, me] = await Promise.all([api(projectPath(slug, "/members"), { signal: ctx.signal }), getMe().catch(() => null)]);
      if (ctx.signal.aborted) return;
      members = Array.isArray(res?.data) ? res.data : [];
      meId = me?.id || "";
      paintMembers();
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      membersSlot.innerHTML = String(html`<div class="panel__body"><div class="callout callout--danger">${icon("alert-circle")}<div class="callout__body">${errorDetail(err)}</div></div></div>`);
    }
  };

  // Team members not in this project yet, from GET /v1/team; adding one takes no new seat.
  const addMemberMenu = async (btn) => {
    let team = [];
    setBusy(btn, true, "Loading team");
    try {
      const res = await api("/v1/team", { signal: ctx.signal });
      team = Array.isArray(res?.members) ? res.members : [];
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      toastError(err, "Could not load your team");
      return;
    } finally {
      if (btn.isConnected) setBusy(btn, false);
    }
    if (ctx.signal.aborted || !btn.isConnected) return;
    const inProject = new Set(members.map((m) => String(m.user_id)));
    const candidates = team.filter((m) => !inProject.has(String(m.user_id)));
    openMenu(btn, {
      label: "Add from your team",
      search: candidates.length > 7,
      searchPlaceholder: "Find a person",
      items: [
        { type: "label", label: candidates.length ? "Your team" : team.length ? "Everyone on your team is in this project" : "No one on your team yet" },
        ...candidates.map((m) => ({
          label: personLabel(m),
          description: [m.email !== personLabel(m) ? m.email : "", m.suspended ? "Suspended" : ""].filter(Boolean).join(" · "),
          keywords: m.email || "",
          icon: "user",
          onSelect: () => addMember(m),
        })),
        { type: "separator" },
        { label: "Invite someone new", icon: "user-plus", href: `#/team?project=${enc(project.slug)}` },
      ],
    });
  };

  const addMember = async (m) => {
    const name = personLabel(m);
    try {
      await api(projectPath(slug, `/members/${enc(m.user_id)}`), { method: "PUT" });
      if (ctx.signal.aborted) return;
      toast(`${name} added`, { detail: `They can now work in ${project.name}.` });
      loadMembers();
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      toastError(err, `Could not add ${name}`);
    }
  };

  const removeMember = async (m) => {
    const name = personLabel(m);
    const ok = await confirmDialog({
      title: `Remove ${name} from ${project.name}?`,
      message: `${name} loses access to this project at once; what they wrote stays. The API keys they created here, and the webhooks they created or last pointed at a new URL, stop working until they have access again. If it was their last project of yours, they also leave your team and free their seat.`,
      confirmLabel: "Remove from project",
      busyLabel: "Removing",
      danger: true,
      onConfirm: () => api(projectPath(slug, `/members/${enc(m.user_id)}`), { method: "DELETE" }),
    });
    if (!ok || ctx.signal.aborted) return;
    toast("Removed from the project", { detail: name });
    loadMembers();
  };

  const leaveProject = async () => {
    const ok = await confirmDialog({
      title: `Leave ${project.name}?`,
      message: `You lose access to ${project.name} at once; what you wrote stays. The API keys you created here, and the webhooks you created or last pointed at a new URL, stop working until ${ownerName || "the owner"} adds you again. If it was your last project of theirs, you also leave their team.`,
      confirmLabel: "Leave project",
      busyLabel: "Leaving",
      danger: true,
      onConfirm: async () => {
        const me = await getMe();
        await api(projectPath(slug, `/members/${enc(me.id)}`), { method: "DELETE" });
      },
    });
    if (!ok) return;
    forgetProject(slug);
    toast("You left the project", { detail: project.name });
    navigate("#/projects");
  };

  const testHook = async (hook) => {
    try {
      const r = await api(projectPath(slug, `/webhooks/${enc(hook.id)}/test`), { method: "POST" });
      if (r.ok) toast("Test delivered", { detail: `${hostOf(hook.url)} answered HTTP ${r.status}.` });
      else toast("Test delivery failed", { type: "error", detail: r.error || `HTTP ${r.status}` });
    } catch (err) {
      toastError(err, "Test delivery failed");
    }
  };

  ctx.root.addEventListener(
    "click",
    async (e) => {
      const t = e.target.closest("[data-action], .switch[id^='hook-']");
      if (!t) return;
      if (t.matches(".switch[id^='hook-']")) {
        const hook = hooks.find((h) => `hook-${h.id}` === t.id);
        const next = t.getAttribute("aria-checked") !== "true";
        t.setAttribute("aria-checked", String(next));
        try {
          await api(projectPath(slug, `/webhooks/${enc(hook.id)}`), { method: "PATCH", body: { active: next } });
          hook.active = next;
          toast(next ? "Webhook active" : "Webhook paused", { type: "info", detail: hostOf(hook.url) });
        } catch (err) {
          t.setAttribute("aria-checked", String(!next));
          toastError(err, "Could not change the webhook");
        }
        return;
      }
      const a = t.dataset.action;
      if (a === "add-member") addMemberMenu(t);
      else if (a === "remove-member") {
        const m = members.find((x) => String(x.user_id) === t.dataset.id);
        if (m) removeMember(m);
      } else if (a === "leave-project") leaveProject();
      else if (a === "new-key") newKey();
      else if (a === "revoke-key") {
        const k = keys.find((x) => x.id === t.dataset.id);
        const ok = await confirmDialog({
          title: `Revoke ${k.name}?`,
          message: "Anything using this key stops working immediately. This cannot be undone.",
          confirmLabel: "Revoke key",
          busyLabel: "Revoking",
          danger: true,
          onConfirm: () => api(projectPath(slug, `/api-keys/${enc(k.id)}`), { method: "DELETE" }),
        });
        if (ok) {
          toast("API key revoked", { detail: k.name });
          loadKeys().catch(() => {});
        }
      } else if (a === "new-hook") hookDialog();
      else if (a === "hook-menu") {
        const hook = hooks.find((h) => h.id === t.dataset.id);
        openMenu(t, {
          align: "end",
          label: "Webhook actions",
          items: [
            { label: "Send test", icon: "send", onSelect: () => testHook(hook) },
            { label: "Recent deliveries", icon: "history", onSelect: () => deliveries(hook) },
            { label: "Edit", icon: "pencil", onSelect: () => hookDialog(hook) },
            { type: "separator" },
            {
              label: "Delete webhook",
              icon: "trash",
              danger: true,
              onSelect: async () => {
                const ok = await confirmDialog({
                  title: "Delete this webhook?",
                  message: `${hook.url} stops receiving events, and its delivery log is removed.`,
                  confirmLabel: "Delete webhook",
                  busyLabel: "Deleting",
                  danger: true,
                  onConfirm: () => api(projectPath(slug, `/webhooks/${enc(hook.id)}`), { method: "DELETE" }),
                });
                if (ok) {
                  toast("Webhook deleted");
                  loadHooks().catch(() => {});
                }
              },
            },
          ],
        });
      } else if (a === "delete-project") {
        const ok = await confirmDialog({
          title: `Delete ${project.name}?`,
          message: "Every key, translation, screenshot, API key and webhook of this project is removed for good.",
          confirmLabel: "Delete project",
          busyLabel: "Deleting",
          danger: true,
          typeToConfirm: project.slug,
          onConfirm: () => api(projectPath(slug), { method: "DELETE" }),
        });
        if (ok) {
          forgetProject(slug);
          toast("Project deleted", { detail: project.name });
          navigate("#/projects");
        }
      }
    },
    { signal: ctx.signal },
  );

  await Promise.all([loadMembers(), loadKeys(), loadHooks()]);
}

