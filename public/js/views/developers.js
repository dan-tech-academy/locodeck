// Connect: four ways in. An agent sets itself up from one prompt, a terminal from three lines, a page
// of your app from one script, anything else from one call. Every line is made from this instance's
// address and the project chosen, so it runs as it stands, and does only what whoever reads it may do
// there. Below them: tokens, and what is signed in.
import { api, authFetch, enc, projectPath } from "../api.js";
import { t } from "../i18n.js";
import { ask, follow, isKept, isSince, keep, patch, read } from "../store.js";
import { navigate, setPath, setQuery } from "../router.js";
import { esc, fmtDay, hostOf, html, raw, setHtml, setNew } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { personLook } from "../ui/look.js";
import { flip, play } from "../ui/motion.js";
import { openMenu } from "../ui/menu.js";
import { toastError } from "../ui/toast.js";
import { announce, bones, chip, codeBlock, copyText, errorBox, fieldError, highlight, pageBar, setBusy, showErrorBox, sure } from "../ui/widgets.js";
import { agentSetupPrompt } from "../agent-prompt.js";
import { cliInstall, cliLines, mcpApps, restCurl, sdkSnippet } from "../snippets.js";
import { watchForStrings } from "./agent-setup.js";
import { ageLine, freshSecret, makerForm, owned, ownedTile, scopeIcons } from "./owned.js";
import { exampleFacts, exampleNeeds, isSameProject, projectAtHand } from "./shared.js";
import { may, writable } from "../rights.js";
import { twinId } from "../team.js";

const WAYS = [
  { id: "agent", path: "", label: () => t("connect.agent"), icon: "bot" },
  { id: "cli", path: "/cli", label: () => t("connect.terminal"), icon: "terminal" },
  { id: "app", path: "/app", label: () => t("connect.inApp"), icon: "cursor" },
  { id: "api", path: "/api", label: () => "API", icon: "code" },
];
// Addresses that the CLI, its installers and older links use: the way they open, and the tile to go to.
const LINKS = { mcp: ["agent"], tokens: ["agent", "tokens"], apps: ["agent", "signed"] };

const SYSTEMS = [
  { id: "unix", label: () => "macOS, Linux" },
  { id: "windows", label: () => "Windows" },
  { id: "file", label: () => t("connect.oneFile") },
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
  if (!res.ok) throw new Error(t("connect.mcpStatus", { status: String(res.status) }));
  let payload;
  if ((res.headers.get("content-type") || "").includes("text/event-stream")) {
    const line = (await res.text())
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .find((l) => l.includes('"result"') || l.includes('"error"'));
    payload = line ? JSON.parse(line) : null;
  } else payload = await res.json();
  if (!payload || payload.error) throw new Error(payload?.error?.message || t("connect.mcpNoTools"));
  return payload.result?.tools || [];
}

const TOOL_KINDS = [
  { label: () => t("connect.reads"), icon: "eye", has: (a) => a.readOnlyHint === true },
  { label: () => t("connect.changes"), icon: "pencil", has: (a) => a.readOnlyHint !== true && a.destructiveHint !== true },
  { label: () => t("connect.deletes"), icon: "trash", has: (a) => a.readOnlyHint !== true && a.destructiveHint === true },
];
const firstSentence = (text) => String(text || "").split(/(?<=\.)\s/)[0];
const withCode = (text) => raw(esc(text).replace(/`([^`]+)`/g, '<code class="inline">$1</code>'));

// Every tool is a chip under what it is allowed to do; pressed, it says the name an agent calls it by
// and what it does in full.
function toolsMarkup(tools) {
  return html`${TOOL_KINDS.map((k) => {
    const list = tools.filter((t) => k.has(t.annotations || {}));
    if (!list.length) return "";
    return html`<div class="talk__kind"><h3 class="t-label">${icon(k.icon)}${k.label()}</h3><div class="chips">${list.map((t) => html`<button type="button" class="chip chip--tap" aria-pressed="false" data-tool="${t.name}" data-tip="${firstSentence(t.description)}">${t.title || t.name}</button>`)}</div><p class="bubble bubble--it" role="status" data-tool-about hidden></p></div>`;
  })}`;
}

const chat = (writes) => html`${writes ? html`<p class="bubble bubble--me in">${t("connect.talk.fill")}</p>
  <div class="bubble bubble--it in" style="--n:1">${t("connect.talk.filled")}<div class="chips" lang="ja"><span class="chip">通知する</span><span class="chip">停留所一覧</span><span class="chip">空席あり</span><span class="chip">きっぷ</span></div></div>` : ""}
  <p class="bubble bubble--me in" style="--n:2">${t("connect.talk.ask")}</p>
  <div class="bubble bubble--it in" style="--n:3">${t("connect.talk.one")}<div class="chips">${chip(t("connect.talk.missing"), "warn", { icon: "alert-triangle" })}</div></div>`;

// ---------- the four ways ----------

const appCode = (app) => html`${codeBlock(app.code, { lang: app.lang })}${app.also ? codeBlock(app.also, { label: t("connect.copyCommand") }) : ""}<p class="t-sub">${app.then}</p>`;

const agentWay = (s) => {
  const app = mcpApps()[s.app];
  return html`<section class="tile tile--lang l-violet way" aria-labelledby="way-title">
    <div class="way__say">
      <h2 class="t-display" id="way-title">${t(s.can("edit") ? "connect.agentSets" : "connect.agentWorks")}</h2>
      ${s.can("edit") ? html`<div class="stack">
        ${s.project
          ? html`<button type="button" class="btn btn--lang btn--xl btn--wide" data-prompt>${icon(s.asked ? "check" : "copy")}<span>${t(s.asked ? "connect.promptCopied" : "connect.copyPrompt")}</span></button>
            <div data-asked ${s.asked ? "" : html`hidden`}><p class="wait" role="status" data-wait></p><p class="t-sub">${t("connect.sameCode")}</p></div>`
          : html`<a class="btn btn--lang btn--xl btn--wide" href="#/projects/new">${icon("deck")}<span>${t("connect.projectFirst")}</span></a>`}
      </div>` : ""}
      <div class="stack">
        <div class="group group--lang" role="group" aria-label="${t("connect.app")}">${mcpApps().map((a, i) => html`<button type="button" class="btn" aria-pressed="${String(i === s.app)}" data-app="${i}">${a.label}</button>`)}</div>
        <div class="stack" data-code>${appCode(app)}</div>
      </div>
    </div>
    <div class="way__show talk">
      <button type="button" class="chip chip--tap" aria-pressed="${String(s.showTools)}" data-tools>${icon("plug")}<span data-count>${s.tools ? t("connect.countTools", { n: s.tools.length }) : t("connect.tools")}</span></button>
      <div class="talk__say" data-talk></div>
    </div>
  </section>`;
};

const cliLine = (n, code, said) =>
  html`<span class="shape s-cookie12" aria-hidden="true"><span class="num">${n}</span></span><pre class="codebox" tabindex="0"><b>${code}</b><i>${said}</i></pre><button type="button" class="btn btn--icon" data-copy="${code}" aria-label="${t("connect.copyLine", { n })}">${icon("copy")}</button>`;

// the lines of this person, by their name
const linesOf = (s) => {
  const { login, ...rest } = cliLines(s.facts, s.os);
  const token = s.os === "file" ? "node locodeck.mjs login --token ldk_pat_..." : "locodeck login --token ldk_pat_...";
  return {
    login: s.can("edit") ? { code: login, said: t("connect.opensPage", { button: t("device.same") }) } : { code: token, said: t("connect.tokenBelow") },
    ...Object.fromEntries(Object.entries(rest).filter(([id]) => s.can(TAKES[id] || "view"))),
  };
};

const cliWay = (s) => {
  const lines = linesOf(s);
  const line = (n, code, said) => html`<li class="in" style="--n:${n - 1}">${cliLine(n, code, said)}</li>`;
  return html`<section class="tile tile--ink way way--one" aria-labelledby="way-title">
    <div class="way__head"><h2 class="t-display" id="way-title">${t("connect.threeLines")}</h2><div class="group group--ink" role="group" aria-label="${t("connect.system")}">${SYSTEMS.map((o) => html`<button type="button" class="btn" aria-pressed="${String(o.id === s.os)}" data-os="${o.id}">${o.label()}</button>`)}</div></div>
    <ol class="lines">${line(1, cliInstall()[s.os], t("connect.needsNode"))}${line(2, lines.login.code, lines.login.said)}${line(3, lines[s.cmd].code, lines[s.cmd].said)}</ol>
    <div class="chips way__cmds" role="group" aria-label="${t("connect.thirdLine")}">${Object.keys(lines)
      .filter((id) => id !== "login")
      .map((id) => html`<button type="button" class="chip chip--tap mono" aria-pressed="${String(id === s.cmd)}" data-cmd="${id}">${id}</button>`)}</div>
  </section>`;
};

const appWay = (s) => {
  const f = s.facts;
  return html`<section class="tile tile--lang l-coral way" aria-labelledby="way-title">
    <div class="way__say">
      <h2 class="t-display" id="way-title">${t("onPage.title")}</h2>
      <div class="stack">${codeBlock(sdkSnippet(f.slug, f.lang, f.key, f.text, f.namespace), { lang: "html" })}
        ${s.project ? html`<div class="row"><a class="btn btn--block btn--lg" href="#/p/${enc(f.slug)}/settings">${icon("key")}<span>${t("connect.getKey")}</span></a></div>` : ""}</div>
    </div>
    <div class="way__show page2" role="group" aria-label="${t("connect.examplePage")}">
      <p class="page2__keys"><kbd>Alt</kbd>${icon("plus")}<span class="shape s-circle">${icon("cursor", { label: t("connect.click") })}</span></p>
      <div class="mini" lang="vi"><b class="t-title">Chuyến tới</b><button type="button" class="mini__str${s.word ? " is-set" : ""}" data-edit>${s.word || "Remind me"}</button>
        ${s.editing ? html`<form class="mini__edit in" data-demo><div class="field"><label for="demo-text" lang="en">Remind me</label><input id="demo-text" name="text" value="${s.word || "Nhắc tôi"}" autocomplete="off" maxlength="60" /></div><button type="submit" class="btn btn--primary btn--icon btn--lg" aria-label="${t("do.save")}">${icon("check")}</button></form>` : ""}</div>
    </div>
  </section>`;
};

const apiWay = (s) => html`<section class="tile tile--lang l-sky way" aria-labelledby="way-title">
  <div class="way__say">
    <h2 class="t-display" id="way-title">${t("connect.oneCall")}</h2>
    <div class="stack">${codeBlock(restCurl(s.facts.call))}
      <div class="row"><button type="button" class="btn btn--lang btn--lg" data-send>${icon("send")}<span>${t("do.send")}</span></button><a class="btn btn--block btn--lg" href="#/api">${icon("code")}<span>${t("connect.allCalls")}</span></a></div></div>
  </div>
  <pre class="codebox way__show" tabindex="0" aria-label="${t("connect.answer")}" aria-live="polite" data-answer>${s.answer || "{ }"}</pre>
</section>`;

const WAY = { agent: agentWay, cli: cliWay, app: appWay, api: apiWay };

// ---------- the page ----------

const [PROJECTS, TOKENS, GRANTS] = ["/v1/projects", "/v1/auth/tokens", "/v1/oauth/grants"];
// what an agent can do, which takes a POST to read
const TOOLS = "/mcp#tools";

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = async ({ query }) => {
  // these do not have to wait for the project
  Promise.allSettled([TOKENS, GRANTS].map((path) => isKept(path) || ask(path)));
  const at = projectAtHand((await read(PROJECTS)).data, query.get("project"));
  return [PROJECTS, ...(at ? await exampleNeeds(at.slug) : []), TOKENS, GRANTS];
};

export async function render(ctx) {
  const { signal } = ctx;
  const tab = ctx.params.tab || "";
  const link = LINKS[tab];
  const start = link ? link[0] : WAYS.find((w) => w.path === (tab && `/${tab}`))?.id;
  if (!start) {
    navigate("#/developers", { replace: true });
    return;
  }
  ctx.setTitle(t("shell.connect"));
  setHtml(
    ctx.root,
    html`<div data-bar>${pageBar({ title: t("shell.connect") })}</div>
      <div data-way><section class="tile way bone"></section></div>
      <div class="two">${ownedTile({ id: "tokens", title: t("connect.tokens") })}
        <section class="tile list" data-signed aria-labelledby="signed-title"><div class="list__top"><h2 class="t-head" id="signed-title">${t("shell.signedIn")}</h2></div><div data-list>${bones(2)}</div></section></div>`,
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
    tools: isKept(TOOLS) ? await read(TOOLS) : null,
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
    if (s.toolsLoading || isSince(TOOLS, ctx.since)) return;
    s.toolsLoading = true;
    s.toolsError = null;
    fetchTools(signal)
      .then(
        (tools) => {
          keep(TOOLS, tools);
          if (JSON.stringify(tools) === JSON.stringify(s.tools)) return;
          s.tools = tools;
          if (s.showTools) paintTalk();
          const count = at("[data-tools] [data-count]");
          if (count) count.textContent = t("connect.countTools", { n: tools.length });
        },
        (err) => {
          // what is on show still tells what it told
          if (signal.aborted || s.tools) return;
          s.toolsError = err;
          if (s.showTools) paintTalk();
        },
      )
      .finally(() => {
        s.toolsLoading = false;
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
  // The same way with something else in it: what is in it does not come in once more.
  const paintInPlace = () => {
    paintWay();
    for (const a of at("[data-way]").getAnimations({ subtree: true })) if (a.effect.getComputedTiming().endTime !== Infinity) a.finish();
  };
  const paintBar = () => {
    setNew(
      at("[data-bar]"),
      pageBar({
        title: t("shell.connect"),
        actions: html`${projects.length > 1 ? html`<button type="button" class="btn btn--block btn--lg connect__project" data-projects aria-haspopup="menu" aria-expanded="false" aria-label="${t("connect.projectIs", { name: s.project.name })}"><span class="truncate">${s.project.name}</span>${icon("chevron-down")}</button>` : ""}
          <div class="group connect__ways" role="group" aria-label="${t("connect.way")}">${WAYS.filter((w) => s.can(TAKES[w.id] || "view")).map((w) => html`<button type="button" class="btn btn--lg" aria-pressed="${String(w.id === s.way)}" data-go="${w.id}">${icon(w.icon)}<span>${w.label()}</span></button>`)}</div>`,
      }),
    );
  };

  // someone whose seat is suspended cannot open the project, so its lines would not work either
  const readProjects = async () => (await read(PROJECTS, { signal })).data.filter((p) => !p.suspended);
  let projects = await readProjects();
  // the project `slug` as it is kept, or else from the server, and what the lines are filled with
  const readFacts = async (slug) => {
    const project = slug ? await read(projectPath(slug), { signal }) : null;
    const facts = await exampleFacts(project, signal);
    // a line that writes names a language that this person writes in
    const theirs = project ? writable(project.access, project.languages) : [];
    if (theirs.length && !theirs.some((l) => l.tag === facts.lang)) facts.lang = (theirs.find((l) => !l.is_base) || theirs[0]).tag;
    return { project, facts };
  };
  const take = (next) => {
    Object.assign(s, next);
    if (!s.can(TAKES[s.way] || "view")) s.way = "agent";
    if (!s.can(TAKES[s.cmd] || "view")) s.cmd = "pull";
    paintBar();
  };
  // The project picked last is the one that shows, however late an earlier one arrives. True once it
  // is on the page.
  let picks = 0;
  const choose = async (slug) => {
    const mine = ++picks;
    let next;
    try {
      next = await readFacts(slug);
    } catch (err) {
      if (mine === picks) throw err;
      return false;
    }
    if (signal.aborted || mine !== picks) return false;
    const isFirst = !s.facts;
    take({ ...next, asked: null, answer: "" });
    if (isFirst) paintWay();
    else paintInPlace();
    return true;
  };
  // The project on the page as it is known by now. What somebody is at in its way in stays as it is.
  const refill = async () => {
    const mine = picks;
    const next = await readFacts(s.project?.slug);
    if (signal.aborted || mine !== picks) return;
    const same = JSON.stringify(next.facts) === JSON.stringify(s.facts) && (next.project === s.project || isSameProject(next.project, s.project));
    take(next);
    const box = at("[data-way]");
    if (same || box.contains(document.activeElement)) return;
    paintInPlace();
  };
  // Asks again for a project that was picked here, which was on show as it was kept.
  const askAgain = async (slug) => {
    const old = (await exampleNeeds(slug)).filter((path) => !isSince(path, ctx.since));
    const news = await Promise.all(old.map((path) => ask(path).catch(() => false)));
    if (news.some(Boolean) && !signal.aborted && s.project.slug === slug) await refill();
  };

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
        play(at("[data-way]").firstElementChild, [{ transform: "translateY(16px)" }, { transform: "none" }], { time: "page" });
      } else if (btn.matches("[data-projects]")) {
        openMenu(btn, {
          label: t("word.project"),
          align: "end",
          search: projects.length > 8,
          searchPlaceholder: t("do.findProject"),
          items: projects.map((p) => ({
            label: p.name,
            description: twinId(p, projects),
            keywords: p.slug,
            current: p.slug === s.project.slug,
            onSelect: () => {
              setQuery({ project: p.slug });
              choose(p.slug)
                .then((shown) => {
                  if (!shown) return;
                  at("[data-projects]").focus();
                  return askAgain(p.slug);
                })
                .catch((err) => !signal.aborted && toastError(err, t("oops.open")));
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
        if (!(await copyText(agentSetupPrompt({ project: s.project })))) return toastError(new Error(t("connect.noClipboard")), t("copy.not"));
        if (s.asked) return announce(t("connect.promptCopied"));
        s.asked = { from: s.project.key_count };
        setHtml(btn, html`${icon("check")}<span>${t("connect.promptCopied")}</span>`);
        at("[data-asked]").hidden = false;
        listen();
        announce(t("connect.promptCopied"));
      } else if (d.os) {
        s.os = d.os;
        paintInPlace();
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
      announce(t("connect.savedExample"));
    },
    { signal },
  );

  // Runs the call for real, as the person signed in here.
  const send = async (btn) => {
    setBusy(btn, true, t("doing.sending"));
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
    s.answer = html`<span class="way__code${code >= 200 && code < 300 ? "" : " is-bad"}">${code || t("connect.noAnswer")}</span> <i>${Math.round(performance.now() - began)} ms</i>\n<code>${raw(highlight(cut, "json"))}</code>`;
    const box = at("[data-answer]");
    if (box) setHtml(box, s.answer);
  };

  // ---------- tokens, and what is signed in ----------

  const signed = { sessions: null, grants: null, all: false };
  const signedList = at("[data-signed] [data-list]");
  const sessionName = (session) => t(session.current ? "connect.thisBrowser" : session.name === "signup" ? "connect.signUp" : "connect.logIn");
  // an app names itself, so where it lives stands next to its name
  const siteOf = (g) => (g.client_uri ? hostOf(g.client_uri) : /^https?:/.test(g.client_id) ? hostOf(g.client_id) : "");
  const paintSigned = () => {
    if (!signed.sessions || !signed.grants) return;
    const appName = (g) => g.client_name || siteOf(g) || g.client_id || t("connect.unnamedApp");
    const apps = signed.grants.map((g) => ({
      id: `app:${g.id}`,
      name: appName(g),
      look: personLook(g.client_id),
      glyph: "bot",
      line: ageLine(g, g.client_name && g.client_name !== siteOf(g) ? siteOf(g) : ""),
      scopes: g.scopes || [],
      at: g.last_used_at || g.created_at,
      word: t("do.disconnect"),
      says: t("ways.disconnectFrom", { name: appName(g) }),
    }));
    const sessions = signed.sessions.map((session) => ({
      id: `session:${session.id}`,
      name: sessionName(session),
      look: { palette: "peri", shape: "cookie9" },
      glyph: "globe",
      line: session.current ? t("time.since", { day: fmtDay(session.created_at) }) : ageLine(session),
      here: session.current,
      at: session.last_used_at || session.created_at,
      word: t("connect.signOut"),
      says: t("connect.signOutOf", { name: sessionName(session) }),
    }));
    sessions.sort((a, b) => Number(Boolean(b.here)) - Number(Boolean(a.here)) || String(b.at).localeCompare(String(a.at)));
    const rows = [...apps, ...sessions];
    const shown = signed.all ? rows : rows.slice(0, Math.max(MAX_SIGNED, apps.length + 1));
    const lines = () => signedList.querySelectorAll("li");
    const markup = html`<ul>${shown.map(
      (r) => html`<li data-id="${r.id}"><span class="shape s-${r.look.shape} l-${r.look.palette}" aria-hidden="true">${icon(r.glyph)}</span><span class="grow"><b class="truncate">${r.name}</b><span class="t-label">${r.line}</span></span>${r.scopes ? scopeIcons(r.scopes) : ""}${r.here ? chip(t("connect.thisOne"), "good") : html`<button type="button" class="btn btn--text" data-end aria-label="${r.says}"><span data-word>${r.word}</span></button>`}</li>`,
    )}</ul>${shown.length < rows.length ? html`<button type="button" class="btn" data-all>${t("connect.showAll", { n: rows.length })}</button>` : ""}`;
    // one that signs out leaves, and the others close the gap
    if (lines().length) flip(lines, () => setNew(signedList, markup), { inside: signedList });
    else setNew(signedList, markup);
  };
  const failSigned = (err) => {
    if (signal.aborted || err?.name === "AbortError") return;
    setHtml(signedList, html`${errorBox({ box: true })}<p><button type="button" class="btn" data-again>${icon("refresh-cw")}<span>${t("do.tryAgain")}</span></button></p>`);
    showErrorBox(signedList.querySelector(".oops"), err);
  };
  const loadSigned = () =>
    Promise.all([
      follow(
        GRANTS,
        (res) => {
          signed.grants = res.data || [];
          paintSigned();
        },
        { signal, since: ctx.since },
      ),
      // its error shows in the tile of tokens; here only the log-ins are missing
      signed.sessions || tokens.load().then(() => {
        if (!signed.sessions) throw new Error(t("connect.noLogIns"));
      }),
    ]).then(() => !signal.aborted && paintSigned(), failSigned);

  const tokens = owned(at('[data-owned="tokens"]'), {
    signal,
    since: ctx.since,
    path: TOKENS,
    only: (t) => !isSession(t),
    form: () =>
      makerForm({
        fields: html`<div class="field field--block"><label for="token-name">${t("word.name")}</label><input id="token-name" name="name" placeholder="${t("connect.tokenExample")}" maxlength="100" autocomplete="off" /></div>`,
        submit: t("connect.makeToken"),
      }),
    body: (fd) => {
      const name = String(fd.get("name") || "").trim();
      if (!name) throw fieldError("name", t("connect.nameIt"));
      if (isSession({ name })) throw fieldError("name", t("connect.nameTaken"));
      return { name };
    },
    fresh: (made) => html`${freshSecret(made.token, { label: t("connect.copyToken"), note: t("connect.tokenNote") })}${codeBlock(`locodeck login --token ${made.token}`, { label: t("connect.copyLogIn") })}`,
    row: (token) => html`<li data-id="${token.id}"><span class="shape s-cookie6 l-amber" aria-hidden="true">${icon("key")}</span><span class="grow"><b class="truncate">${token.name}</b><span class="t-label">${ageLine(token)}</span></span><button type="button" class="btn btn--text" data-drop aria-label="${t("connect.revoke", { name: token.name })}"><span data-word>${t("do.revoke")}</span></button></li>`,
    empty: t("connect.noTokens"),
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
      if (!sure(btn)) return;
      setBusy(btn, true);
      try {
        if (kind === "app") {
          await api(`${GRANTS}/${enc(id)}`, { method: "DELETE" });
          patch(GRANTS, (kept) => ({ ...kept, data: kept.data.filter((g) => g.id !== id) }));
          signed.grants = signed.grants.filter((g) => g.id !== id);
          if (!signal.aborted) paintSigned();
        } else await tokens.remove(id);
        if (!signal.aborted) announce(t("connect.signedOut", { name }));
      } catch (err) {
        if (signal.aborted) return;
        setBusy(btn, false);
        toastError(err, t("connect.stillSignedIn", { name }));
      }
    },
    { signal },
  );

  ctx.renew = async () => {
    projects = await readProjects();
    // another project is the one at hand now
    if (s.project ? !projects.some((p) => p.slug === s.project.slug) : projects.length) return false;
    await Promise.all([refill(), tokens.load(), loadSigned()]);
    return true;
  };

  const lists = loadSigned();
  await choose(projectAtHand(projects, ctx.query.get("project"))?.slug);
  if (!link?.[1] || signal.aborted) return;
  // from the CLI: straight to the tile it names, once it has its rows
  await lists;
  if (!signal.aborted) at(link[1] === "tokens" ? '[data-owned="tokens"]' : "[data-signed]").scrollIntoView({ block: "start" });
}
