// Project settings: general (name, auto-MT), API keys, webhooks, danger zone.
import { api, projectPath, enc } from "../api.js";
import { getProject, invalidateProject, invalidateProjects, forgetProject } from "../session.js";
import { navigate } from "../router.js";
import { html, raw, nextId, fmtDateTime, timeAgo, plural, hostOf } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { pageHeader, setBusy, switchButton, emptyState, badge, inlineCopy, skeletonLines } from "../ui/widgets.js";
import { openDialog, confirmDialog } from "../ui/dialog.js";
import { openMenu } from "../ui/menu.js";
import { toast, toastError } from "../ui/toast.js";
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

  ctx.root.innerHTML = String(html`<div class="page page--narrow">
    ${pageHeader({ title: "Settings", description: html`Configuration for <span class="mono">${project.slug}</span>.` })}
    ${section(
      "general-title",
      "General",
      "How the project is named and whether new base text is translated automatically.",
      html`<form class="stack" data-general novalidate>
        <div class="field">
          <label class="field__label" for="${ids.name}">Project name</label>
          <div class="inline-form">
            <input class="input" id="${ids.name}" name="name" value="${project.name}" maxlength="200" autocomplete="off" />
            <button type="submit" class="btn" data-save-name disabled>Save</button>
          </div>
        </div>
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
    ${section(
      "danger-title",
      "Danger zone",
      "Permanent actions. There is no undo.",
      html`<div class="danger-box">
        <div class="cell-stack"><span class="danger-box__title">Delete this project</span><span class="muted">Removes every key, translation, screenshot, API key and webhook of ${project.name}.</span></div>
        <button type="button" class="btn btn--danger-outline" data-action="delete-project">${icon("trash")}<span>Delete project</span></button>
      </div>`,
    )}
  </div>`);

  // ---------- general ----------
  const general = ctx.root.querySelector("[data-general]");
  const nameInput = general.querySelector(`#${ids.name}`);
  const saveName = general.querySelector("[data-save-name]");
  const mtSwitch = general.querySelector(`#${ids.mt}`);
  let savedName = project.name;
  nameInput.addEventListener("input", () => {
    saveName.disabled = !nameInput.value.trim() || nameInput.value.trim() === savedName;
  }, { signal: ctx.signal });
  general.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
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
              <td><span class="strong">${k.name}</span></td>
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
              <td><span class="cell-stack"><span class="mono truncate hook-url" data-tip="${w.url}">${w.url}</span><span class="cell-stack__sub">Added ${fmtDateTime(w.created_at)}</span></span></td>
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
          await api(projectPath(slug, `/webhooks/${enc(hook.id)}`), { method: "PATCH", body: { url, events } });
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
      if (a === "new-key") newKey();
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

  await Promise.all([loadKeys(), loadHooks()]);
}

