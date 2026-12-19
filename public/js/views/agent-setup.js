// "Set up with an AI agent", offered while a project has no keys: one prompt that a coding agent
// follows to install the CLI and the MCP server, link the repository to this project and push
// the translations the repository already has. The prompt carries a project API key made for it,
// so it is only built when the user asks for it, and the page then watches for the first keys.
import { api, projectPath } from "../api.js";
import { getProject, invalidateProject } from "../session.js";
import { html, plural } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { setBusy, copyButton } from "../ui/widgets.js";
import { openDialog } from "../ui/dialog.js";
import { toast, toastError } from "../ui/toast.js";
import { agentSetupPrompt } from "../snippets.js";

const KEY_NAME = "AI agent setup";
const POLL_MS = 4000;
const POLL_FOR_MS = 30 * 60 * 1000;

export const AGENT_SETUP_INTRO =
  "Paste one prompt into Claude Code, Cursor, Codex or another coding agent. It installs the locodeck CLI and MCP server, links your repository to this project and pushes the translations you already have.";

function startMarkup() {
  return html`<div class="agent-setup__start">
    <button type="button" class="btn btn--primary" data-action="agent-prompt">${icon("bot")}<span>Create setup prompt</span></button>
    <span class="agent-setup__hint">Adds an API key named “${KEY_NAME}” to this project. You can revoke it in Settings.</span>
  </div>`;
}

function promptMarkup(prompt) {
  return html`<div class="callout callout--warning">${icon("lock")}<div class="callout__body">
      <span class="callout__title">This prompt contains a new API key</span>
      <span>It can read and write this project and is shown only now. Paste the prompt into your agent only, and revoke the key in Settings when you no longer need it.</span>
    </div></div>
    <div class="code agent-setup__prompt">
      <div class="code__head"><span class="code__label">Prompt for your agent</span>${copyButton(prompt, { label: "Copy prompt", withLabel: true, variant: "primary" })}</div>
      <pre tabindex="0"><code>${prompt}</code></pre>
    </div>
    <p class="agent-setup__status" role="status" data-agent-status></p>`;
}

function paintStatus(el, state, keyCount = 0) {
  if (state === "waiting") {
    el.innerHTML = String(html`<span class="spinner spinner--sm" aria-hidden="true"></span><span>Waiting for your agent to push strings. This updates by itself.</span>`);
  } else if (state === "arrived") {
    el.innerHTML = String(html`${icon("check-circle")}<span>Your agent has pushed ${plural(keyCount, "key")} so far.</span>
      <button type="button" class="btn btn--sm" data-action="agent-open-editor">${icon("table")}<span>Open editor</span></button>`);
  } else {
    el.innerHTML = String(html`${icon("clock")}<span>Stopped checking after 30 minutes. Reload the page to see what your agent pushed.</span>`);
  }
  el.dataset.state = state;
}

// Polls the project's key count while the prompt is on screen and the tab is visible.
function watchForKeys(slug, statusEl, signal, onArrived) {
  const started = Date.now();
  let last = 0;
  const tick = async () => {
    if (signal.aborted || !statusEl.isConnected) return;
    if (Date.now() - started > POLL_FOR_MS) {
      if (last === 0) paintStatus(statusEl, "stopped");
      return;
    }
    if (document.visibilityState === "visible") {
      try {
        const p = await api(projectPath(slug), { signal });
        if (p.key_count > 0 && p.key_count !== last) {
          if (last === 0) toast("Your agent is pushing strings", { detail: `${p.name} has its first keys.` });
          last = p.key_count;
          // the agent adds languages too: views opened from here must not reuse the cached project
          invalidateProject(slug);
          paintStatus(statusEl, "arrived", last);
          onArrived?.(last);
        }
      } catch (e) {
        if (e?.name === "AbortError") return;
        // a failed check is retried on the next tick
      }
    }
    setTimeout(tick, POLL_MS);
  };
  setTimeout(tick, POLL_MS);
}

// Runs the flow inside a container that shows the start button: create the key, show the prompt,
// watch for keys. `onOpenEditor` runs from the "Open editor" button once keys have arrived, and
// `onArrived` with the key count each time it grows.
export function mountAgentSetup(container, { slug, signal, onOpenEditor, onArrived }) {
  container.addEventListener(
    "click",
    async (e) => {
      const t = e.target.closest("[data-action]");
      if (!t) return;
      if (t.dataset.action === "agent-open-editor") {
        onOpenEditor();
        return;
      }
      if (t.dataset.action !== "agent-prompt") return;
      setBusy(t, true, "Creating key");
      let prompt;
      try {
        const project = await getProject(slug, { force: true });
        const res = await api(projectPath(slug, "/api-keys"), {
          method: "POST",
          body: { name: KEY_NAME, scopes: "read,write" },
          signal,
        });
        prompt = agentSetupPrompt({ project, key: res.key });
      } catch (err) {
        if (err?.name === "AbortError") return;
        setBusy(t, false);
        toastError(err, "The setup prompt could not be created");
        return;
      }
      if (signal.aborted) return;
      container.innerHTML = String(promptMarkup(prompt));
      const statusEl = container.querySelector("[data-agent-status]");
      paintStatus(statusEl, "waiting");
      container.querySelector(".agent-setup__prompt .copy-btn")?.focus();
      watchForKeys(slug, statusEl, signal, onArrived);
    },
    { signal },
  );
}

// The panel on the overview of a project without keys.
export function agentSetupPanel() {
  return html`<section class="panel agent-setup" aria-labelledby="agent-setup-title">
    <div class="agent-setup__head">
      <span class="agent-setup__icon" aria-hidden="true">${icon("bot")}</span>
      <div class="agent-setup__titles">
        <h2 class="panel__title" id="agent-setup-title">Set up with your AI agent</h2>
        <p class="agent-setup__intro">${AGENT_SETUP_INTRO}</p>
      </div>
    </div>
    <div class="agent-setup__body" data-agent-setup>${startMarkup()}</div>
  </section>`;
}

// The same flow in a dialog, opened from the empty translation editor. However the dialog
// closes, `onKeys` runs if the agent pushed keys meanwhile, so the editor behind it can reload.
export function agentSetupDialog(slug, { onKeys }) {
  const d = openDialog({
    title: "Set up with your AI agent",
    description: AGENT_SETUP_INTRO,
    size: "lg",
    cancelLabel: "Close",
    body: html`<div class="agent-setup__body agent-setup__body--dialog" data-agent-setup>${startMarkup()}</div>`,
    initialFocus: '[data-action="agent-prompt"]',
  });
  let arrived = false;
  mountAgentSetup(d.el.querySelector("[data-agent-setup]"), {
    slug,
    signal: d.signal,
    onOpenEditor: () => d.close(true),
    onArrived: () => {
      arrived = true;
    },
  });
  return d.result.then((value) => {
    if (arrived) onKeys();
    return value;
  });
}
