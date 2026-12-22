// "Ask your agent": one prompt that a coding agent follows to install the CLI and the MCP server,
// link the repository to a project and push the translations the repository already has. The prompt
// holds no secret: the agent asks for access with `locodeck login --project`, and the user approves
// it on the #/device page. While the prompt is on screen the page watches for the first strings.
import { api, projectPath, enc } from "../api.js";
import { getProject, invalidateProject } from "../session.js";
import { html, plural, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { bones, chip, copyButton, errorBox, showErrorBox } from "../ui/widgets.js";
import { openDialog } from "../ui/dialog.js";
import { agentSetupPrompt } from "../snippets.js";

const POLL_MS = 4000;
const POLL_FOR_MS = 30 * 60 * 1000;

// What to know before pasting it. The key the agent gets reads and writes this project only.
export const agentFacts = () =>
  html`<p class="t-sub">Your agent shows you a code. Approve only when the page shows the same one.</p>
    <p class="chips">${chip("No key inside", "", { icon: "shield-check" })}${chip("This project only", "", { icon: "lock" })}${chip("Revoke it in Settings", "", { icon: "key" })}</p>`;

const waitingLine = html`<span class="wiggle" aria-hidden="true"></span><span>Listening for your agent</span>`;

const arrivedLine = (slug, count) =>
  html`<span class="shape s-cookie9 l-mint" style="--size: 48px" aria-hidden="true">${icon("check")}</span><span class="grow">${plural(count, "string")} in</span><a class="btn btn--lang btn--lg" href="#/p/${enc(slug)}/translations">See them</a>`;

// Watches a project for its agent's strings while `line` is on the page and the tab is visible, and
// writes there what it sees. `from` is how many there were before the prompt was handed out.
export function watchForStrings(line, { slug, signal, from = 0, onArrived }) {
  const started = Date.now();
  let last = from;
  setHtml(line, waitingLine);
  const tick = async () => {
    if (signal.aborted || !line.isConnected) return;
    if (Date.now() - started > POLL_FOR_MS) {
      if (last === from) line.textContent = "Stopped listening. Reload to look again.";
      return;
    }
    if (document.visibilityState === "visible") {
      try {
        const p = await api(projectPath(slug), { signal });
        if (p.key_count > from && p.key_count !== last) {
          last = p.key_count;
          // the agent adds languages too: views opened from here must not reuse the cached project
          invalidateProject(slug);
          setHtml(line, arrivedLine(slug, last - from));
          onArrived?.(last);
        }
      } catch (e) {
        if (e?.name === "AbortError") return;
        // a failed look is repeated at the next tick
      }
    }
    setTimeout(tick, POLL_MS);
  };
  setTimeout(tick, POLL_MS);
}

// The prompt for a project in a dialog, opened where a project has no strings yet. However it
// closes, `onKeys` runs if the agent pushed strings meanwhile, so the page behind it can reload.
export function agentSetupDialog(slug, { onKeys }) {
  let arrived = false;
  const d = openDialog({
    title: "Ask your agent",
    description: "Paste this into Claude Code, Cursor, Codex or another coding agent.",
    size: "lg",
    hideCancel: true,
    body: html`<div class="agent l-violet" data-agent>${bones(4)}</div>`,
  });
  const box = d.el.querySelector("[data-agent]");
  // fresh languages: the prompt lists the ones the project already has
  getProject(slug, { force: true }).then(
    (project) => {
      if (d.signal.aborted) return;
      const prompt = agentSetupPrompt({ project });
      setHtml(
        box,
        html`<pre class="codebox agent__prompt" tabindex="0" aria-label="Prompt"><code>${prompt}</code></pre>
          ${copyButton(prompt, { label: "Copy prompt", withLabel: true, variant: "lang", size: "xl" })}
          ${agentFacts()}
          <p class="wait" role="status" data-wait></p>`,
      );
      box.querySelector(".copy-btn").focus();
      const line = box.querySelector("[data-wait]");
      line.addEventListener("click", (e) => e.target.closest("a") && d.close(true));
      watchForStrings(line, {
        slug,
        signal: d.signal,
        from: project.key_count,
        onArrived: () => {
          arrived = true;
        },
      });
    },
    (err) => {
      if (d.signal.aborted) return;
      setHtml(box, errorBox({ box: true }));
      showErrorBox(box.querySelector(".oops"), err);
    },
  );
  return d.result.then((followed) => {
    // a link in the dialog is already on its way to another page
    if (arrived && !followed) onKeys();
  });
}
