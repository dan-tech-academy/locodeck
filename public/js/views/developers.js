// Developers hub: the CLI, MCP for AI agents, the REST API, personal access tokens and
// OAuth apps connected to the account. Every snippet is built from this instance's origin.
import { api, authFetch, enc } from "../api.js";
import { listProjects, lastProject, getProject } from "../session.js";
import { navigate } from "../router.js";
import { html, nextId, timeAgo, hostOf, initials, fmtDate } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { pageHeader, codeBlock, inlineCopy, emptyState, skeletonLines, badge, tabsMarkup, wireTabs } from "../ui/widgets.js";
import { openDialog, confirmDialog } from "../ui/dialog.js";
import { toast } from "../ui/toast.js";
import { origin, mcpUrl, cliInstall, cliQuickstart, cliCi, restCurl, mcpClients, mcpTokenVariants, mcpStdio } from "../snippets.js";

const TABS = [
  { id: "cli", label: "CLI", icon: "terminal" },
  { id: "mcp", label: "AI agents", icon: "bot" },
  { id: "api", label: "REST API", icon: "code" },
  { id: "tokens", label: "Access tokens", icon: "key" },
  { id: "apps", label: "Connected apps", icon: "plug" },
];

const COMMANDS = [
  ["login --token <pat>", "Sign in with a personal access token, or with --email and --password"],
  ["init --project <slug>", "Link this folder to a project (files go to ./locales unless --dir is set)"],
  ["pull [--lang vi] [--format json]", "Download translations into locale files"],
  ["push [--file f --lang vi]", "Upload locale files; safe to run again"],
  ["translate --lang vi", "Machine translate the missing strings of a language"],
  ["qa --lang vi", "Report placeholder, brace and whitespace issues"],
  ["stats", "Completion per language"],
  ["keys [--q text]", "List or search keys"],
  ["set <key> --lang vi --text \"...\"", "Write one translation"],
  ["review <key> approve|reject --lang vi", "Approve a translation or send it back"],
  ["shot <key> --file image.png", "Attach a screenshot to a key"],
  ["webhooks list|add|delete|test", "Manage project webhooks"],
  ["mcp", "Run the MCP server on stdio for local agents"],
  ["whoami, projects, logout", "Account basics"],
];

const SCOPE_TEXT = {
  read: "View projects, keys and translations",
  write: "Create and edit keys and translations, import files, review",
  translate: "Run machine translation",
};

function doc(title, intro, body, { id = nextId("doc") } = {}) {
  return html`<section class="doc" aria-labelledby="${id}">
    <h2 class="doc__title" id="${id}">${title}</h2>
    ${intro ? html`<p class="doc__intro">${intro}</p>` : ""}
    ${body}
  </section>`;
}

function secretDialog({ title, description, secret, extra = "" }) {
  return openDialog({
    title,
    description,
    hideCancel: true,
    submitLabel: "Done",
    body: html`<div class="stack">
      <div class="callout callout--warning">${icon("lock")}<div class="callout__body"><span class="callout__title">Copy it now</span><span>It is shown only once. Anyone with it can act as you.</span></div></div>
      ${inlineCopy(secret, { label: "Copy token" })}
      ${extra}
    </div>`,
  }).result;
}

// ---------- CLI ----------

async function cliTab(ctx, slot) {
  const inst = cliInstall();
  let slug = "my-app";
  let lang = "vi";
  try {
    const projects = await listProjects();
    const pick = projects.find((p) => p.slug === lastProject()) || projects[0];
    if (pick) {
      slug = pick.slug;
      const p = await getProject(pick.slug);
      lang = p.languages.find((l) => !l.is_base)?.tag || lang;
    }
  } catch {
    // generic placeholders are fine
  }
  if (ctx.signal.aborted) return;
  const os = tabsMarkup(
    [
      { id: "unix", label: "macOS and Linux" },
      { id: "windows", label: "Windows" },
      { id: "manual", label: "Manual" },
    ],
    /Win/.test(navigator.platform || "") ? "windows" : "unix",
    { label: "Operating system" },
  );
  slot.innerHTML = String(html`
    ${doc(
      "Install",
      html`One file that needs Node.js 18 or newer. The installer puts <code class="inline">locodeck</code> on your PATH, already pointed at ${hostOf(origin())}.`,
      html`<div class="doc__tabs">${os.list}
        <div ${os.panelAttrs("unix")}>${codeBlock(inst.unix, { label: "Terminal" })}</div>
        <div ${os.panelAttrs("windows")}>${codeBlock(inst.windows, { label: "PowerShell", lang: "powershell" })}</div>
        <div ${os.panelAttrs("manual")}>${codeBlock(inst.manual, { label: "Terminal" })}</div>
      </div>`,
    )}
    ${doc(
      "Sign in",
      html`Create a <a href="#/developers/tokens">personal access token</a>, then save it on this machine. The CLI keeps it in <code class="inline">~/.locodeck/config.json</code>.`,
      codeBlock("locodeck login --token <your-token>\nlocodeck whoami", { label: "Terminal" }),
    )}
    ${doc(
      "Sync a project",
      html`Run these in your app's folder. <code class="inline">pull</code> writes one file per language; <code class="inline">push</code> uploads your edits and is safe to repeat.`,
      codeBlock(cliQuickstart(slug, lang), { label: "Terminal" }),
    )}
    ${doc(
      "In CI",
      html`Use a project API key instead of your own token: read scope for <code class="inline">pull</code>, write scope for <code class="inline">push</code>. Create one in the project's <a href="#/p/${enc(slug)}/settings">settings</a>.`,
      codeBlock(cliCi(slug), { label: "CI step" }),
    )}
    ${doc(
      "Commands",
      html`Add <code class="inline">--json</code> to any command for machine-readable output. <code class="inline">locodeck --help</code> lists every flag.`,
      html`<div class="table-wrap panel"><table class="table table--stack">
        <thead><tr><th scope="col">Command</th><th scope="col">What it does</th></tr></thead>
        <tbody>${COMMANDS.map(([c, d]) => html`<tr><td><code class="mono cmd">locodeck ${c}</code></td><td data-label="What it does">${d}</td></tr>`)}</tbody>
      </table></div>`,
    )}`);
  wireTabs(slot, { signal: ctx.signal });
}

// ---------- MCP ----------

async function fetchTools(signal) {
  const res = await authFetch("/mcp", {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  if (!res.ok) throw new Error(`The MCP endpoint answered HTTP ${res.status}.`);
  const type = res.headers.get("content-type") || "";
  let payload;
  if (type.includes("text/event-stream")) {
    const text = await res.text();
    const line = text
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .find((l) => l.includes('"result"') || l.includes('"error"'));
    payload = line ? JSON.parse(line) : null;
  } else payload = await res.json();
  if (!payload || payload.error) throw new Error(payload?.error?.message || "The MCP endpoint returned no tools.");
  return payload.result?.tools || [];
}

function toolMarkup(t) {
  const a = t.annotations || {};
  const kind = a.readOnlyHint ? badge("Read only", "success") : a.destructiveHint ? badge("Deletes data", "danger") : badge("Changes data", "warning");
  return html`<li class="tool">
    <div class="tool__head"><code class="tool__name">${t.name}</code>${kind}</div>
    ${t.title && t.title !== t.name ? html`<p class="tool__title">${t.title}</p>` : ""}
    ${t.description ? html`<p class="tool__desc">${t.description}</p>` : ""}
  </li>`;
}

async function mcpTab(ctx, slot) {
  const clients = mcpClients();
  const ct = tabsMarkup(
    clients.map((c) => ({ id: c.id, label: c.label })),
    "claude",
    { label: "MCP client" },
  );
  const tok = mcpTokenVariants();
  const toolsId = nextId("tools");
  slot.innerHTML = String(html`
    ${doc(
      "Server URL",
      "Remote MCP over streamable HTTP. Clients sign in with OAuth: you approve access in a locodeck window and can disconnect any time.",
      html`${inlineCopy(mcpUrl(), { label: "Copy server URL" })}
        <p class="doc__note">${icon("shield-check")}<span>Agents act as you within the scopes you approve. Review or remove them under <a href="#/developers/apps">Connected apps</a>.</span></p>`,
    )}
    ${doc(
      "Connect your client",
      "",
      html`<div class="doc__tabs">${ct.list}
        ${clients.map(
          (c) => html`<div ${ct.panelAttrs(c.id)}>
            <ol class="steps-list">${c.steps.map((s) => html`<li>${s}</li>`)}</ol>
            ${c.code ? codeBlock(c.code, { label: c.lang === "json" ? "Config" : "Terminal", lang: c.lang || "shell" }) : inlineCopy(mcpUrl(), { label: "Copy server URL" })}
          </div>`,
        )}
      </div>`,
    )}
    ${doc(
      "Tools",
      "What an agent can do once connected. This list comes live from this instance.",
      html`<div id="${toolsId}" class="tools" aria-live="polite">${skeletonLines(4)}</div>`,
    )}
    ${doc(
      "Use a token instead of OAuth",
      html`For headless agents and clients without OAuth. Send a <a href="#/developers/tokens">personal access token</a> or a project API key as a bearer token.`,
      html`<div class="stack">${codeBlock(tok.claudeCode, { label: "Claude Code" })}${codeBlock(tok.json, { label: "JSON config", lang: "json" })}</div>`,
    )}
    ${doc(
      "Run it locally over stdio",
      html`The <a href="#/developers/cli">CLI</a> includes an MCP bridge for clients that only start local servers. Leave out <code class="inline">LOCODECK_API_KEY</code> to use the account you signed in with <code class="inline">locodeck login</code>.`,
      codeBlock(mcpStdio(), { label: "Config", lang: "json" }),
    )}`);
  wireTabs(slot, { signal: ctx.signal });

  const box = slot.querySelector(`#${toolsId}`);
  try {
    const tools = await fetchTools(ctx.signal);
    if (ctx.signal.aborted) return;
    box.innerHTML = tools.length
      ? String(html`<p class="doc__count">${tools.length} tools</p><ul class="tool-list">${tools.map(toolMarkup)}</ul>`)
      : String(emptyState({ icon: "bot", title: "No tools reported", text: "The MCP endpoint answered without tools.", compact: true }));
  } catch (err) {
    if (err?.name === "AbortError" || ctx.signal.aborted) return;
    box.innerHTML = String(
      html`<div class="callout callout--warning">${icon("alert-triangle")}<div class="callout__body"><span class="callout__title">The tool list could not load</span><span>${err.message} The server URL above still works for clients.</span></div></div>`,
    );
  }
}

// ---------- REST ----------

function apiTab(ctx, slot) {
  const errExample = JSON.stringify({ error: { code: "validation", message: "Missing required field: name", details: { field: "name" } } }, null, 2);
  slot.innerHTML = String(html`
    ${doc(
      "Base URL",
      "Every endpoint takes and returns JSON under /v1.",
      html`${inlineCopy(`${origin()}/v1`, { label: "Copy base URL" })}
        <div class="cluster doc__actions">
          <a class="btn btn--primary" href="#/api">${icon("book-open")}<span>Browse the API reference</span></a>
          <a class="btn" href="/v1/openapi.json" target="_blank" rel="noopener">${icon("external-link")}<span>OpenAPI 3.1 JSON</span></a>
        </div>`,
    )}
    ${doc(
      "Authentication",
      "Send a bearer token in the Authorization header.",
      html`<dl class="defs">
          <div><dt>Personal access token</dt><dd>Acts as you in every project. For scripts and your own tools. <a href="#/developers/tokens">Create one</a>.</dd></div>
          <div><dt>Project API key <code class="inline">ldk_prj_...</code></dt><dd>One project, limited to the scopes you pick: read, write, translate. For CI, apps and the SDK. Created in project settings.</dd></div>
        </dl>
        ${codeBlock(restCurl("/v1/projects"), { label: "Request" })}`,
    )}
    ${doc(
      "Conventions",
      "",
      html`<dl class="defs">
          <div><dt>Errors</dt><dd>A status code plus a JSON envelope. Validation errors name the field.</dd></div>
          <div><dt>Paging</dt><dd>Long lists return <code class="inline">next_cursor</code>. Pass it back as <code class="inline">?cursor=</code> until it is null.</dd></div>
          <div><dt>Time</dt><dd>Timestamps are UTC.</dd></div>
        </dl>
        ${codeBlock(errExample, { label: "Error response", lang: "json" })}`,
    )}`);
}

// ---------- tokens ----------

async function tokensTab(ctx, slot) {
  slot.innerHTML = String(html`${doc(
    "Personal access tokens",
    "Tokens act as you in every project: for the CLI, scripts and MCP clients without OAuth. Password sign-ins in a browser or the CLI also appear here as sessions.",
    html`<div class="doc__actions"><button type="button" class="btn btn--primary" data-action="new-token">${icon("plus")}<span>Create token</span></button></div>
      <div class="panel"><div data-tokens>${skeletonLines(3)}</div></div>`,
  )}`);
  const list = slot.querySelector("[data-tokens]");
  let tokens = [];
  const isSession = (t) => t.name === "login" || t.name === "signup";
  const paint = () => {
    list.innerHTML = tokens.length
      ? String(html`<div class="table-wrap"><table class="table table--stack">
          <thead><tr><th scope="col">Name</th><th scope="col">Created</th><th scope="col">Last used</th><th scope="col" class="cell-actions"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>${tokens.map(
            (t) => html`<tr>
              <td><span class="cluster">${isSession(t) ? html`<span>${t.name === "login" ? "Password sign-in" : "Sign-up session"}</span>${badge("Session")}` : html`<span class="strong">${t.name}</span>`}</span></td>
              <td data-label="Created">${timeAgo(t.created_at)}</td>
              <td data-label="Last used">${timeAgo(t.last_used_at, "Never")}</td>
              <td class="cell-actions"><button type="button" class="btn btn--ghost btn--sm" data-action="revoke-token" data-id="${t.id}">Revoke</button></td>
            </tr>`,
          )}</tbody></table></div>`)
      : String(emptyState({ icon: "key", title: "No tokens", text: "Create one for the CLI or a script.", compact: true }));
  };
  const load = async () => {
    const res = await api("/v1/auth/tokens", { signal: ctx.signal });
    if (ctx.signal.aborted || !res) return;
    tokens = res.data;
    paint();
  };
  slot.addEventListener(
    "click",
    async (e) => {
      const t = e.target.closest("[data-action]");
      if (!t) return;
      if (t.dataset.action === "new-token") {
        const id = nextId("tname");
        const res = await openDialog({
          title: "Create personal access token",
          description: "It can do anything you can do, in every project.",
          submitLabel: "Create token",
          submitBusyLabel: "Creating",
          body: html`<div class="field"><label class="field__label" for="${id}">Name</label><input class="input" id="${id}" name="name" placeholder="laptop-cli" maxlength="100" autocomplete="off" /><p class="field__help">Where you will use it, so you can recognise it later.</p></div>`,
          onSubmit: async (fd) => {
            const name = String(fd.get("name") || "").trim();
            if (!name) {
              const err = new Error("Give the token a name.");
              err.details = { field: "name" };
              throw err;
            }
            return api("/v1/auth/tokens", { method: "POST", body: { name } });
          },
        }).result;
        if (!res || res === true) return;
        await load().catch(() => {});
        await secretDialog({
          title: "Token created",
          description: "Use it with the CLI, the API or an MCP client.",
          secret: res.token,
          extra: codeBlock(`locodeck login --token ${res.token}`, { label: "CLI" }),
        });
      } else if (t.dataset.action === "revoke-token") {
        const tok = tokens.find((x) => x.id === t.dataset.id);
        if (!tok) return;
        const ok = await confirmDialog({
          title: isSession(tok) ? "Revoke this session?" : `Revoke ${tok.name}?`,
          message: isSession(tok)
            ? "The browser or CLI that uses it is signed out. If it is this browser, you will need to log in again."
            : "Anything using this token stops working immediately.",
          confirmLabel: "Revoke",
          busyLabel: "Revoking",
          danger: true,
          onConfirm: () => api(`/v1/auth/tokens/${enc(tok.id)}`, { method: "DELETE" }),
        });
        if (ok) {
          toast("Token revoked");
          load().catch(() => {});
        }
      }
    },
    { signal: ctx.signal },
  );
  await load();
}

// ---------- connected apps ----------

async function appsTab(ctx, slot) {
  slot.innerHTML = String(html`${doc(
    "Connected apps",
    "AI agents and tools you approved with OAuth. They act as you, limited to the scopes listed.",
    html`<div data-apps>${skeletonLines(3)}</div>`,
  )}`);
  const box = slot.querySelector("[data-apps]");
  let grants = [];
  const paint = () => {
    box.innerHTML = grants.length
      ? String(html`<ul class="app-list">${grants.map((g) => {
          const site = g.client_uri ? hostOf(g.client_uri) : /^https?:/.test(g.client_id) ? hostOf(g.client_id) : "";
          return html`<li class="app-row">
            <span class="app-avatar" aria-hidden="true">${initials(g.client_name || site || "App")}</span>
            <div class="app-row__main">
              <div class="app-row__title"><span class="strong">${g.client_name || site || "Unnamed app"}</span>${site ? html`<span class="mono muted">${site}</span>` : ""}</div>
              <div class="cluster">${(g.scopes || []).map((s) => html`<span class="badge badge--mono" data-tip="${SCOPE_TEXT[s] || s}">${s}</span>`)}</div>
              <p class="app-row__meta">Connected ${fmtDate(g.created_at)} · last used ${timeAgo(g.last_used_at, "never")}</p>
            </div>
            <button type="button" class="btn btn--danger-outline btn--sm" data-action="disconnect" data-id="${g.id}">Disconnect</button>
          </li>`;
        })}</ul>`)
      : String(
          emptyState({
            icon: "plug",
            title: "No connected apps",
            text: "Connect Claude, ChatGPT, Cursor or another MCP client to work with your translations.",
            actions: html`<a class="btn btn--primary" href="#/developers/mcp">${icon("bot")}<span>Connect an agent</span></a>`,
          }),
        );
  };
  const load = async () => {
    const res = await api("/v1/oauth/grants", { signal: ctx.signal });
    if (ctx.signal.aborted || !res) return;
    grants = res.data || [];
    paint();
  };
  box.addEventListener(
    "click",
    async (e) => {
      const t = e.target.closest('[data-action="disconnect"]');
      if (!t) return;
      const g = grants.find((x) => x.id === t.dataset.id);
      if (!g) return;
      const ok = await confirmDialog({
        title: `Disconnect ${g.client_name || "this app"}?`,
        message: "Its access ends now. To use it again, connect it and approve access once more.",
        confirmLabel: "Disconnect",
        busyLabel: "Disconnecting",
        danger: true,
        onConfirm: () => api(`/v1/oauth/grants/${enc(g.id)}`, { method: "DELETE" }),
      });
      if (ok) {
        toast("App disconnected", { detail: g.client_name || "" });
        load().catch(() => {});
      }
    },
    { signal: ctx.signal },
  );
  await load();
}

// ---------- view ----------

export async function render(ctx) {
  const tab = ctx.params.tab || "cli";
  const current = TABS.find((t) => t.id === tab);
  if (!current) {
    navigate("#/developers", { replace: true });
    return;
  }
  ctx.setTitle(current.label, "Developers");
  ctx.setCrumbs([{ label: "Developers", href: "#/developers" }, { label: current.label }]);
  ctx.root.innerHTML = String(html`<div class="page page--narrow">
    ${pageHeader({ title: "Developers", description: "Connect locodeck to your terminal, CI, AI agents and scripts." })}
    <nav class="tabs page-tabs" aria-label="Developer tools">${TABS.map(
      (t) => html`<a class="tab" href="#/developers/${t.id}" ${t.id === tab ? html`aria-current="page"` : ""}>${icon(t.icon)}<span>${t.label}</span></a>`,
    )}</nav>
    <div class="docs" data-slot></div>
  </div>`);
  const slot = ctx.root.querySelector("[data-slot]");
  if (tab === "cli") await cliTab(ctx, slot);
  else if (tab === "mcp") await mcpTab(ctx, slot);
  else if (tab === "api") apiTab(ctx, slot);
  else if (tab === "tokens") await tokensTab(ctx, slot);
  else if (tab === "apps") await appsTab(ctx, slot);
}
