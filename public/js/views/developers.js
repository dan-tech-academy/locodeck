// Connect: four ways in. An agent sets itself up from one prompt, a terminal from three lines, a page
// of your app from one script, anything else from one call. Every line is made from this instance's
// address and the project chosen, so it runs as it stands, and does only what whoever reads it may do
// there. Below them: tokens, and what is signed in.
import { api, authFetch, enc } from "../api.js";
import { getProject, lastProject, listProjects } from "../session.js";
import { navigate, setPath, setQuery } from "../router.js";
import { esc, fmtDay, hostOf, html, plural, raw, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { personLook } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { toastError } from "../ui/toast.js";
import { announce, bones, chip, codeBlock, copyText, errorBox, fieldError, highlight, pageBar, setBusy, showErrorBox, sure } from "../ui/widgets.js";
import { agentSetupPrompt, cliInstall, cliLines, mcpApps, restCurl, sdkSnippet } from "../snippets.js";
import { watchForStrings } from "./agent-setup.js";
import { ageLine, freshSecret, makerForm, owned, ownedTile, scopeIcons } from "./owned.js";
import { exampleFacts } from "./shared.js";
import { may, writable } from "../rights.js";
import { twinId } from "../team.js";

const WAYS = [
  { id: "agent", path: "", label: "AI agent", icon: "bot" },
  { id: "cli", path: "/cli", label: "Terminal", icon: "terminal" },
  { id: "app", path: "/app", label: "In your app", icon: "cursor" },
  { id: "api", path: "/api", label: "API", icon: "code" },
];
// Addresses that the CLI, its installers and older links use: the way they open, and the tile to go to.
const LINKS = { mcp: ["agent"], tokens: ["agent", "tokens"], apps: ["agent", "signed"] };

const SYSTEMS = [
  { id: "unix", label: "macOS, Linux" },
  { id: "windows", label: "Windows" },
  { id: "file", label: "One file" },
];

// What a way or a third line takes that not everybody may do. A key of the project is made by whoever
// may edit it, and only that lets a page in, or a terminal without a token of one's own.
const TAKES = { app: "edit", push: "edit", set: "translate", translate: "translate", review: "review", languages: "manage", shot: "edit", webhooks: "manage", ci: "edit" };

// rows of the signed-in list before "Show all"
const MAX_SIGNED = 6;
// a response longer than this is cut on screen
const MAX_LINES = 40;

// Log-ins with a password are kept as tokens with these names.
const isSession = (t) => t.name === "login" || t.name === "signup";

// ---------- what an agent can do ----------

async function fetchTools(signal) {
  const res = await authFetch("/mcp", {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  if (!res.ok) throw new Error(`The MCP endpoint answered HTTP ${res.status}.`);
  let payload;
  if ((res.headers.get("content-type") || "").includes("text/event-stream")) {
    const line = (await res.text())
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .find((l) => l.includes('"result"') || l.includes('"error"'));
    payload = line ? JSON.parse(line) : null;
  } else payload = await res.json();
  if (!payload || payload.error) throw new Error(payload?.error?.message || "The MCP endpoint returned no tools.");
  return payload.result?.tools || [];
}

const TOOL_KINDS = [
  { label: "Reads", icon: "eye", has: (a) => a.readOnlyHint === true },
  { label: "Changes", icon: "pencil", has: (a) => a.readOnlyHint !== true && a.destructiveHint !== true },
  { label: "Deletes", icon: "trash", has: (a) => a.readOnlyHint !== true && a.destructiveHint === true },
];
const firstSentence = (text) => String(text || "").split(/(?<=\.)\s/)[0];
const withCode = (text) => raw(esc(text).replace(/`([^`]+)`/g, '<code class="inline">$1</code>'));

// Every tool is a chip under what it is allowed to do; pressed, it says the name an agent calls it by
// and what it does in full.
function toolsMarkup(tools) {
  return html`${TOOL_KINDS.map((k) => {
    const list = tools.filter((t) => k.has(t.annotations || {}));
    if (!list.length) return "";
    return html`<div class="talk__kind"><h3 class="t-label">${icon(k.icon)}${k.label}</h3><div class="chips">${list.map((t) => html`<button type="button" class="chip chip--tap" aria-pressed="false" data-tool="${t.name}" data-tip="${firstSentence(t.description)}">${t.title || t.name}</button>`)}</div><p class="bubble bubble--it" role="status" data-tool-about hidden></p></div>`;
  })}`;
}

const chat = (writes) => html`${writes ? html`<p class="bubble bubble--me in">Fill the gaps in Japanese</p>
  <div class="bubble bubble--it in" style="--n:1">4 strings filled<div class="chips" lang="ja"><span class="chip">通知する</span><span class="chip">停留所一覧</span><span class="chip">空席あり</span><span class="chip">きっぷ</span></div></div>` : ""}
  <p class="bubble bubble--me in" style="--n:2">Any slips?</p>
  <div class="bubble bubble--it in" style="--n:3">1 in Deutsch<div class="chips">${chip("{min} missing", "warn", { icon: "alert-triangle" })}</div></div>`;

// ---------- the four ways ----------

const appCode = (app) => html`${codeBlock(app.code, { lang: app.lang })}${app.also ? codeBlock(app.also, { label: "Copy the command" }) : ""}<p class="t-sub">${app.then}</p>`;

const agentWay = (s) => {
  const app = mcpApps()[s.app];
  return html`<section class="tile tile--lang l-violet way" aria-labelledby="way-title">
    <div class="way__say">
      <h2 class="t-display" id="way-title">${s.can("edit") ? "Your agent sets it up" : "Your agent works here"}</h2>
      ${s.can("edit") ? html`<div class="stack">
        ${s.project
          ? html`<button type="button" class="btn btn--lang btn--xl btn--wide" data-prompt>${icon(s.asked ? "check" : "copy")}<span>${s.asked ? "Copied, paste it" : "Copy setup prompt"}</span></button>
            <div data-asked ${s.asked ? "" : html`hidden`}><p class="wait" role="status" data-wait></p><p class="t-sub">It shows you a code. Approve only when the page shows the same one.</p></div>`
          : html`<a class="btn btn--lang btn--xl btn--wide" href="#/projects/new">${icon("deck")}<span>New project first</span></a>`}
      </div>` : ""}
      <div class="stack">
        <div class="group group--lang" role="group" aria-label="App">${mcpApps().map((a, i) => html`<button type="button" class="btn" aria-pressed="${String(i === s.app)}" data-app="${i}">${a.label}</button>`)}</div>
        <div class="stack" data-code>${appCode(app)}</div>
      </div>
    </div>
    <div class="way__show talk">
      <button type="button" class="chip chip--tap" aria-pressed="${String(s.showTools)}" data-tools>${icon("plug")}<span data-count>${s.tools ? plural(s.tools.length, "tool") : "Tools"}</span></button>
      <div class="talk__say" data-talk></div>
    </div>
  </section>`;
};

const cliLine = (n, code, said) =>
  html`<span class="shape s-cookie12" aria-hidden="true"><span class="num">${n}</span></span><pre class="codebox" tabindex="0"><b>${code}</b><i>${said}</i></pre><button type="button" class="btn btn--icon" data-copy="${code}" aria-label="Copy line ${n}">${icon("copy")}</button>`;

// the lines of this person, by their name
const linesOf = (s) => {
  const { login, ...rest } = cliLines(s.facts, s.os);
  const token = s.os === "file" ? "node locodeck.mjs login --token ldk_pat_..." : "locodeck login --token ldk_pat_...";
  return {
    login: s.can("edit") ? { code: login, said: "opens a page here, you press Same, let it in" } : { code: token, said: "a token from below" },
    ...Object.fromEntries(Object.entries(rest).filter(([id]) => s.can(TAKES[id] || "view"))),
  };
};

const cliWay = (s) => {
  const lines = linesOf(s);
  const line = (n, code, said) => html`<li class="in" style="--n:${n - 1}">${cliLine(n, code, said)}</li>`;
  return html`<section class="tile tile--ink way way--one" aria-labelledby="way-title">
    <div class="way__head"><h2 class="t-display" id="way-title">Three lines</h2><div class="group group--ink" role="group" aria-label="System">${SYSTEMS.map((o) => html`<button type="button" class="btn" aria-pressed="${String(o.id === s.os)}" data-os="${o.id}">${o.label}</button>`)}</div></div>
    <ol class="lines">${line(1, cliInstall()[s.os], "needs Node.js 18")}${line(2, lines.login.code, lines.login.said)}${line(3, lines[s.cmd].code, lines[s.cmd].said)}</ol>
    <div class="chips way__cmds" role="group" aria-label="Third line">${Object.keys(lines)
      .filter((id) => id !== "login")
      .map((id) => html`<button type="button" class="chip chip--tap mono" aria-pressed="${String(id === s.cmd)}" data-cmd="${id}">${id}</button>`)}</div>
  </section>`;
};

const appWay = (s) => {
  const f = s.facts;
  return html`<section class="tile tile--lang l-coral way" aria-labelledby="way-title">
    <div class="way__say">
      <h2 class="t-display" id="way-title">Edit on the page</h2>
      <div class="stack">${codeBlock(sdkSnippet(f.slug, f.lang, f.key, f.text, f.namespace), { lang: "html" })}
        ${s.project ? html`<div class="row"><a class="btn btn--block btn--lg" href="#/p/${enc(f.slug)}/settings">${icon("key")}<span>Get a key</span></a></div>` : ""}</div>
    </div>
    <div class="way__show page2" role="group" aria-label="Example page">
      <p class="page2__keys"><kbd>Alt</kbd>${icon("plus")}<span class="shape s-circle">${icon("cursor", { label: "click" })}</span></p>
      <div class="mini" lang="vi"><b class="t-title">Chuyến tới</b><button type="button" class="mini__str${s.word ? " is-set" : ""}" data-edit>${s.word || "Remind me"}</button>
        ${s.editing ? html`<form class="mini__edit in" data-demo><div class="field"><label for="demo-text" lang="en">Remind me</label><input id="demo-text" name="text" value="${s.word || "Nhắc tôi"}" autocomplete="off" maxlength="60" /></div><button type="submit" class="btn btn--primary btn--icon btn--lg" aria-label="Save">${icon("check")}</button></form>` : ""}</div>
    </div>
  </section>`;
};

const apiWay = (s) => html`<section class="tile tile--lang l-sky way" aria-labelledby="way-title">
  <div class="way__say">
    <h2 class="t-display" id="way-title">One call</h2>
    <div class="stack">${codeBlock(restCurl(s.facts.call))}
      <div class="row"><button type="button" class="btn btn--lang btn--lg" data-send>${icon("send")}<span>Send</span></button><a class="btn btn--block btn--lg" href="#/api">${icon("code")}<span>All calls</span></a></div></div>
  </div>
  <pre class="codebox way__show" tabindex="0" aria-label="Answer" aria-live="polite" data-answer>${s.answer || "{ }"}</pre>
</section>`;

const WAY = { agent: agentWay, cli: cliWay, app: appWay, api: apiWay };

// ---------- the page ----------

export async function render(ctx) {
  const { signal } = ctx;
  const tab = ctx.params.tab || "";
  const link = LINKS[tab];
  const start = link ? link[0] : WAYS.find((w) => w.path === (tab && `/${tab}`))?.id;
  if (!start) {
    navigate("#/developers", { replace: true });
    return;
  }
  ctx.setTitle("Connect");
  setHtml(
    ctx.root,
    html`<div data-bar>${pageBar({ title: "Connect" })}</div>
      <div data-way><section class="tile way bone"></section></div>
      <div class="two">${ownedTile({ id: "tokens", title: "Tokens" })}
        <section class="tile list" data-signed aria-labelledby="signed-title"><div class="list__top"><h2 class="t-head" id="signed-title">Signed in</h2></div><div data-list>${bones(2)}</div></section></div>`,
  );
  const at = (sel) => ctx.root.querySelector(sel);

  const s = {
    way: start,
    project: null,
    // without a project the lines show an example
    can: (needed) => !s.project || may(s.project.access, needed),
    facts: null,
    app: 0,
    asked: null,
    tools: null,
    showTools: false,
    os: /Win/.test(navigator.platform || "") ? "windows" : "unix",
    cmd: "pull",
    word: "",
    editing: true,
    answer: "",
  };

  // ---------- the way in ----------

  const paintTalk = () => {
    const box = at("[data-talk]");
    if (!box) return;
    setHtml(box, !s.showTools ? chat(s.can("translate")) : s.tools ? toolsMarkup(s.tools) : s.toolsError ? html`${errorBox({ box: true })}` : bones(3));
    if (s.showTools && s.toolsError) showErrorBox(box.querySelector(".oops"), s.toolsError);
  };
  const loadTools = () => {
    if (s.tools || s.toolsLoading) return;
    s.toolsLoading = true;
    s.toolsError = null;
    fetchTools(signal)
      .then(
        (tools) => {
          s.tools = tools;
          const count = at("[data-tools] [data-count]");
          if (count) count.textContent = plural(tools.length, "tool");
        },
        (err) => {
          s.toolsError = err;
        },
      )
      .finally(() => {
        s.toolsLoading = false;
        if (!signal.aborted && s.showTools) paintTalk();
      });
  };
  const listen = () => {
    const line = at("[data-wait]");
    if (line && s.asked) watchForStrings(line, { slug: s.project.slug, signal, from: s.asked.from });
  };
  const paintWay = () => {
    setHtml(at("[data-way]"), WAY[s.way](s));
    if (s.way !== "agent") return;
    paintTalk();
    loadTools();
    listen();
  };
  const paintBar = () => {
    setHtml(
      at("[data-bar]"),
      pageBar({
        title: "Connect",
        actions: html`${projects.length > 1 ? html`<button type="button" class="btn btn--block btn--lg connect__project" data-projects aria-haspopup="menu" aria-expanded="false" aria-label="Project: ${s.project.name}"><span class="truncate">${s.project.name}</span>${icon("chevron-down")}</button>` : ""}
          <div class="group connect__ways" role="group" aria-label="Way to connect">${WAYS.filter((w) => s.can(TAKES[w.id] || "view")).map((w) => html`<button type="button" class="btn btn--lg" aria-pressed="${String(w.id === s.way)}" data-go="${w.id}">${icon(w.icon)}<span>${w.label}</span></button>`)}</div>`,
      }),
    );
  };

  // someone whose seat is suspended cannot open the project, so its lines would not work either
  const projects = (await listProjects()).filter((p) => !p.suspended);
  if (signal.aborted) return;
  // The project picked last is the one that shows, however late an earlier one arrives. True once it
  // is on the page.
  let picks = 0;
  const choose = async (slug) => {
    const mine = ++picks;
    try {
      const project = slug ? await getProject(slug, { force: true }) : null;
      const facts = await exampleFacts(project, signal);
      if (signal.aborted || mine !== picks) return false;
      // a line that writes names a language that this person writes in
      const theirs = project ? writable(project.access, project.languages) : [];
      if (theirs.length && !theirs.some((l) => l.tag === facts.lang)) facts.lang = (theirs.find((l) => !l.is_base) || theirs[0]).tag;
      Object.assign(s, { project, facts, asked: null, answer: "" });
      if (!s.can(TAKES[s.way] || "view")) s.way = "agent";
      if (!s.can(TAKES[s.cmd] || "view")) s.cmd = "pull";
    } catch (err) {
      if (mine === picks) throw err;
      return false;
    }
    paintBar();
    paintWay();
    return true;
  };
  const wanted = [ctx.query.get("project"), lastProject(), projects[0]?.slug].find((slug) => projects.some((p) => p.slug === slug));

  ctx.root.addEventListener(
    "click",
    async (e) => {
      const btn = e.target.closest("button");
      if (!btn || btn.disabled) return;
      const d = btn.dataset;
      if (d.go) {
        s.way = d.go;
        setPath(`/developers${WAYS.find((w) => w.id === d.go).path}`);
        for (const b of ctx.root.querySelectorAll("[data-go]")) b.setAttribute("aria-pressed", String(b === btn));
        paintWay();
      } else if (btn.matches("[data-projects]")) {
        openMenu(btn, {
          label: "Project",
          align: "end",
          search: projects.length > 8,
          searchPlaceholder: "Find a project",
          items: projects.map((p) => ({
            label: p.name,
            description: twinId(p, projects),
            keywords: p.slug,
            current: p.slug === s.project.slug,
            onSelect: () => {
              setQuery({ project: p.slug });
              choose(p.slug).then(
                (shown) => shown && at("[data-projects]").focus(),
                (err) => !signal.aborted && toastError(err, "Didn’t open"),
              );
            },
          })),
        });
      } else if (d.app) {
        s.app = Number(d.app);
        for (const b of ctx.root.querySelectorAll("[data-app]")) b.setAttribute("aria-pressed", String(b === btn));
        setHtml(at("[data-code]"), appCode(mcpApps()[s.app]));
      } else if (btn.matches("[data-tools]")) {
        s.showTools = !s.showTools;
        btn.setAttribute("aria-pressed", String(s.showTools));
        if (s.showTools) loadTools();
        paintTalk();
      } else if (d.tool) {
        const on = btn.getAttribute("aria-pressed") !== "true";
        const { name, description } = s.tools.find((t) => t.name === d.tool);
        for (const b of ctx.root.querySelectorAll("[data-tool]")) b.setAttribute("aria-pressed", String(on && b === btn));
        for (const about of ctx.root.querySelectorAll("[data-tool-about]")) {
          const here = on && about.parentElement.contains(btn);
          about.hidden = !here;
          setHtml(about, here ? html`<code class="inline">${name}</code> ${withCode(description)}` : "");
        }
      } else if (btn.matches("[data-prompt]")) {
        if (!(await copyText(agentSetupPrompt({ project: s.project })))) return toastError(new Error("The browser refused. Allow the clipboard for this page."), "Not copied");
        if (s.asked) return announce("Copied, paste it");
        s.asked = { from: s.project.key_count };
        setHtml(btn, html`${icon("check")}<span>Copied, paste it</span>`);
        at("[data-asked]").hidden = false;
        listen();
        announce("Copied, paste it");
      } else if (d.os) {
        s.os = d.os;
        paintWay();
        at(`[data-os="${s.os}"]`).focus({ preventScroll: true });
      } else if (d.cmd) {
        s.cmd = d.cmd;
        for (const b of ctx.root.querySelectorAll("[data-cmd]")) b.setAttribute("aria-pressed", String(b === btn));
        const { code, said } = linesOf(s)[s.cmd];
        setHtml(at(".lines li:last-child"), cliLine(3, code, said));
      } else if (btn.matches("[data-edit]")) {
        s.editing = !s.editing;
        paintWay();
        (at("#demo-text") || at("[data-edit]")).focus();
      } else if (btn.matches("[data-send]")) send(btn);
    },
    { signal },
  );
  ctx.root.addEventListener(
    "submit",
    (e) => {
      if (!e.target.matches("[data-demo]")) return;
      e.preventDefault();
      s.word = e.target.elements.text.value.trim() || "Nhắc tôi";
      s.editing = false;
      paintWay();
      at("[data-edit]").focus();
      announce("Saved on the example page");
    },
    { signal },
  );

  // Runs the call for real, as the person signed in here.
  const send = async (btn) => {
    setBusy(btn, true, "Sending");
    const began = performance.now();
    let text;
    let code = 0;
    try {
      const res = await authFetch(s.facts.call, { signal });
      code = res.status;
      text = await res.text();
      try {
        text = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // shown as it came
      }
    } catch (err) {
      if (signal.aborted) return;
      text = err.message;
    }
    if (signal.aborted) return;
    setBusy(btn, false);
    const lines = text.split("\n");
    const cut = lines.length > MAX_LINES ? `${lines.slice(0, MAX_LINES).join("\n")}\n…` : text;
    s.answer = html`<span class="way__code${code >= 200 && code < 300 ? "" : " is-bad"}">${code || "No answer"}</span> <i>${Math.round(performance.now() - began)} ms</i>\n<code>${raw(highlight(cut, "json"))}</code>`;
    const box = at("[data-answer]");
    if (box) setHtml(box, s.answer);
  };

  // ---------- tokens, and what is signed in ----------

  const signed = { sessions: null, grants: null, all: false };
  const signedList = at("[data-signed] [data-list]");
  const sessionName = (t) => (t.current ? "This browser" : t.name === "signup" ? "Sign-up" : "Log-in");
  // an app names itself, so where it lives stands next to its name
  const siteOf = (g) => (g.client_uri ? hostOf(g.client_uri) : /^https?:/.test(g.client_id) ? hostOf(g.client_id) : "");
  const paintSigned = () => {
    if (!signed.sessions || !signed.grants) return;
    const apps = signed.grants.map((g) => ({
      id: `app:${g.id}`,
      name: g.client_name || siteOf(g) || g.client_id || "Unnamed app",
      look: personLook(g.client_id),
      glyph: "bot",
      line: ageLine(g, g.client_name && g.client_name !== siteOf(g) ? siteOf(g) : ""),
      scopes: g.scopes || [],
      at: g.last_used_at || g.created_at,
      word: "Disconnect",
    }));
    const sessions = signed.sessions.map((t) => ({
      id: `session:${t.id}`,
      name: sessionName(t),
      look: { palette: "peri", shape: "cookie9" },
      glyph: "globe",
      line: t.current ? `Since ${fmtDay(t.created_at)}` : ageLine(t),
      here: t.current,
      at: t.last_used_at || t.created_at,
      word: "Sign out",
    }));
    sessions.sort((a, b) => Number(Boolean(b.here)) - Number(Boolean(a.here)) || String(b.at).localeCompare(String(a.at)));
    const rows = [...apps, ...sessions];
    const shown = signed.all ? rows : rows.slice(0, Math.max(MAX_SIGNED, apps.length + 1));
    setHtml(
      signedList,
      html`<ul>${shown.map(
        (r) => html`<li data-id="${r.id}"><span class="shape s-${r.look.shape} l-${r.look.palette}" aria-hidden="true">${icon(r.glyph)}</span><span class="grow"><b class="truncate">${r.name}</b><span class="t-label">${r.line}</span></span>${r.scopes ? scopeIcons(r.scopes) : ""}${r.here ? chip("This one", "good") : html`<button type="button" class="btn btn--text" data-end aria-label="${r.word} ${r.name}"><span data-word>${r.word}</span></button>`}</li>`,
      )}</ul>${shown.length < rows.length ? html`<button type="button" class="btn" data-all>${`Show all ${rows.length}`}</button>` : ""}`,
    );
  };
  const failSigned = (err) => {
    if (signal.aborted || err?.name === "AbortError") return;
    setHtml(signedList, html`${errorBox({ box: true })}<p><button type="button" class="btn" data-again>${icon("refresh-cw")}<span>Try again</span></button></p>`);
    showErrorBox(signedList.querySelector(".oops"), err);
  };
  const loadSigned = () =>
    Promise.all([
      api("/v1/oauth/grants", { signal }).then((res) => {
        signed.grants = res.data || [];
      }),
      // its error shows in the tile of tokens; here only the log-ins are missing
      signed.sessions || tokens.load().then(() => {
        if (!signed.sessions) throw new Error("The log-ins did not load.");
      }),
    ]).then(() => !signal.aborted && paintSigned(), failSigned);

  const tokens = owned(at('[data-owned="tokens"]'), {
    signal,
    path: "/v1/auth/tokens",
    only: (t) => !isSession(t),
    form: () =>
      makerForm({
        fields: html`<div class="field field--block"><label for="token-name">Name</label><input id="token-name" name="name" placeholder="Laptop" maxlength="100" autocomplete="off" /></div>`,
        submit: "Make token",
      }),
    body: (fd) => {
      const name = String(fd.get("name") || "").trim();
      if (!name) throw fieldError("name", "Name it after where it goes");
      if (isSession({ name })) throw fieldError("name", "That name is taken by log-ins");
      return { name };
    },
    fresh: (made) => html`${freshSecret(made.token, { label: "Copy token", note: "It can do everything you can, in every project." })}${codeBlock(`locodeck login --token ${made.token}`, { label: "Copy the log-in line" })}`,
    row: (t) => html`<li data-id="${t.id}"><span class="shape s-cookie6 l-amber" aria-hidden="true">${icon("key")}</span><span class="grow"><b class="truncate">${t.name}</b><span class="t-label">${ageLine(t)}</span></span><button type="button" class="btn btn--text" data-drop aria-label="Revoke ${t.name}"><span data-word>Revoke</span></button></li>`,
    empty: "For scripts and other tools. A token is you, everywhere.",
    what: (t) => t.name,
    onPaint: (items) => {
      signed.sessions = items.filter(isSession);
      paintSigned();
    },
  });

  signedList.addEventListener(
    "click",
    async (e) => {
      if (e.target.closest("[data-all]")) {
        const next = signedList.querySelectorAll("li").length;
        signed.all = true;
        paintSigned();
        signedList.querySelectorAll("li")[next]?.querySelector("button")?.focus({ preventScroll: true });
        return;
      }
      if (e.target.closest("[data-again]")) {
        setHtml(signedList, bones(2));
        loadSigned();
        return;
      }
      const btn = e.target.closest("[data-end]");
      if (!btn) return;
      const [kind, id] = btn.closest("[data-id]").dataset.id.split(/:(.*)/s);
      const name = btn.closest("li").querySelector("b").textContent;
      if (!sure(btn, `${btn.textContent.trim()} ${name}`)) return;
      setBusy(btn, true);
      try {
        if (kind === "app") {
          await api(`/v1/oauth/grants/${enc(id)}`, { method: "DELETE" });
          signed.grants = signed.grants.filter((g) => g.id !== id);
          if (!signal.aborted) paintSigned();
        } else await tokens.remove(id);
        if (!signal.aborted) announce(`${name} is signed out`);
      } catch (err) {
        if (signal.aborted) return;
        setBusy(btn, false);
        toastError(err, `Still signed in: ${name}`);
      }
    },
    { signal },
  );

  const lists = loadSigned();
  await choose(wanted);
  if (!link?.[1] || signal.aborted) return;
  // from the CLI: straight to the tile it names, once it has its rows
  await lists;
  if (!signal.aborted) at(link[1] === "tokens" ? '[data-owned="tokens"]' : "[data-signed]").scrollIntoView({ block: "start" });
}
