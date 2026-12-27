// API calls: every call of this instance, read from its own OpenAPI document. The address of a call is
// its form: what can change in it is a field, filled from a project of the person looking. A GET is
// sent from here; any other call is copied as curl. What a call does in full is one press away.
// The document is English, and what comes from it says so (lang) on a page in another language.
import { api, authFetch, projectPath } from "../api.js";
import { listOf, rich, t } from "../i18n.js";
import { parseHash, setPath } from "../router.js";
import { read } from "../store.js";
import { answerExample, callsOf, curlOf, fieldsOf, groupsOf, limitsOf, makeDeref, sectionsOf, slotsOf, typeLabel, urlOf } from "../openapi.js";
import { debounce, esc, fmtBytes, html, raw, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { bones, chip, codeBlock, copyButton, emptyState, highlight, setBusy } from "../ui/widgets.js";
import { exampleFacts, exampleNeeds, projectAtHand } from "./shared.js";

const COLOR = { get: "sky", post: "mint", put: "amber", patch: "violet", delete: "coral" };
// the group that is ours, by the name it has in addresses; the others have the names of the document
const BASICS = "Basics";
const groupName = (group) => (group === BASICS ? t("apiPage.basics") : group);
// open when the address names no call
const FIRST = "exportTranslations";
// a real answer longer than this is cut on screen
const MAX_LINES = 400;

let specPromise = null;
function loadSpec() {
  specPromise ??= api("/v1/openapi.json").catch((e) => {
    specPromise = null;
    throw e;
  });
  return specPromise;
}

// ---------- the document's own prose ----------

function inline(text) {
  return esc(text)
    .replace(/`([^`]+)`/g, '<code class="inline">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a class="link" href="$2" target="_blank" rel="noopener">$1</a>');
}

// Paragraphs, lists, headings and code, which is all the Markdown the document has.
function markdown(text) {
  const out = [];
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  let para = [];
  let list = [];
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    if (list.length) out.push(`<ul>${list.map((li) => `<li>${inline(li)}</li>`).join("")}</ul>`);
    para = [];
    list = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("```")) {
      flush();
      const body = [];
      while (++i < lines.length && !lines[i].startsWith("```")) body.push(lines[i]);
      out.push(String(codeBlock(body.join("\n"), { lang: line.slice(3).trim() || "shell" })));
    } else if (/^#{1,4}\s/.test(line)) {
      flush();
      out.push(`<h3 class="t-title">${inline(line.replace(/^#+\s+/, ""))}</h3>`);
    } else if (/^\s*[-*]\s/.test(line)) {
      if (para.length) flush();
      list.push(line.replace(/^\s*[-*]\s+/, ""));
    } else if (!line.trim()) flush();
    else if (list.length) list[list.length - 1] += ` ${line.trim()}`;
    else para.push(line.trim());
  }
  flush();
  return raw(out.join(""));
}

// The credentials stand beside the address as chips, so the sentence about them is not repeated.
const proseOf = (call) =>
  call.text
    .split(/\n\s*\n/)
    .filter((p) => !/^\s*Credentials:/.test(p))
    .join("\n\n");

const sayField = (text, limits) => [text, limits.join(". ")].filter(Boolean).join(" ");

function fields(title, rows, deref) {
  if (!rows.length) return "";
  return html`<section class="stack"><h3 class="t-title">${title}</h3><ul class="flds">${rows.map((r) => {
    const said = sayField(r.text, limitsOf(r.schema, deref));
    return html`<li style="--depth: ${r.depth || 0}"><p class="flds__head"><code>${r.name}</code><span class="t-label">${r.required ? t("apiPage.required", { type: typeLabel(r.schema, deref) }) : typeLabel(r.schema, deref)}</span></p>${said ? html`<div lang="en">${markdown(said)}</div>` : ""}</li>`;
  })}</ul></section>`;
}

// ---------- one entry of the list: a call, an event or a part of the introduction ----------

const pill = (entry) => (entry.prose ? html`<span class="verb l-peri">${icon("book-open")}</span>` : html`<span class="verb l-${COLOR[entry.method] || "peri"}">${entry.method.toUpperCase()}</span>`);
const place = (entry) => (entry.prose ? "" : html`<code>${entry.event ? t("apiPage.yourUrl") : entry.path}</code>`);

const shutEntry = (entry) => html`<a class="call" href="#/api/${entry.id}" data-open aria-expanded="false">${pill(entry)}<b lang="en">${entry.name}</b>${place(entry)}</a>`;

const entryHead = (entry) =>
  html`<div class="call__head">${pill(entry)}<h2 class="t-head" id="call-title" lang="en">${entry.name}</h2>${entry.old ? chip(t("apiPage.deprecated"), "warn", { icon: "alert-triangle" }) : ""}<button type="button" class="btn btn--text btn--icon" data-shut aria-label="${t("do.close")}">${icon("x")}</button></div>`;

const proseEntry = (entry) => html`<section class="tile call--open l-peri in" aria-labelledby="call-title">${entryHead(entry)}<div class="md" lang="en">${markdown(entry.text)}</div></section>`;

function tokenChips(call) {
  if (call.event) return "";
  if (!call.tokens.length) return chip(t("apiPage.noKey"), "lang", { icon: "globe" });
  return html`${call.tokens.includes("user_pat") ? chip(t("apiPage.token"), "lang", { icon: "key" }) : ""}${call.tokens.includes("project_api_key") ? chip(call.scopes.length ? t("apiPage.keyFor", { scopes: listOf(call.scopes) }) : t("apiPage.key"), "lang", { icon: "key" }) : ""}`;
}

const callEntry = (call, more) =>
  html`<section class="tile call--open l-${COLOR[call.method] || "peri"} in" aria-labelledby="call-title">
    ${entryHead(call)}
    <div class="codebox url" data-url></div>
    <div class="row" data-options></div>
    <div data-about hidden></div>
    <div class="call__pair${call.body ? " is-two" : ""}">
      ${call.body
        ? call.body.json
          ? html`<label class="codebox call__body"><span class="sr-only">${t("apiPage.body")}</span><textarea data-body rows="${Math.max(4, call.body.example.split("\n").length)}" spellcheck="false" ${call.event ? html`readonly` : ""}></textarea></label>`
          : html`<div class="codebox call__body"><p>${call.body.text ? raw(inline(call.body.text)) : t("apiPage.file")}</p><p class="chips">${call.body.types.map((t) => chip(t.split("/")[1], "ink"))}</p></div>`
        : ""}
      <div class="codebox call__back" data-answer></div>
    </div>
    <div class="row">
      ${call.method === "get" ? html`<button type="button" class="btn btn--lang btn--lg" data-send>${icon("send")}<span>${t("do.send")}</span></button>` : ""}
      ${call.event ? "" : copyButton("", { label: t("apiPage.copyCurl"), withLabel: true, variant: call.method === "get" ? "block" : "lang", size: "lg" })}
      <button type="button" class="btn btn--text btn--lg" data-more aria-expanded="${String(more)}">${icon("book-open")}<span>${t("apiPage.details")}</span></button>
    </div>
    <div class="call__more" data-details hidden></div>
  </section>`;

// ---------- the page ----------

const PROJECTS = "/v1/projects";
/** What the page is drawn from, which app.js reads before it shows the page and again behind it: the document, once, and the project at hand. */
export const needs = async () => {
  const [{ data }] = await Promise.all([read(PROJECTS), loadSpec()]);
  const at = projectAtHand(data);
  return [PROJECTS, ...(at ? await exampleNeeds(at.slug) : [])];
};

export async function render(ctx) {
  const { signal, root } = ctx;
  ctx.setTitle(t("apiPage.title"));
  setHtml(root, html`<header class="bar"><h1 class="t-display">${t("apiPage.title")}</h1></header><div class="calls"><div class="bones"></div><div class="tile">${bones(5)}</div></div>`);

  const factsNow = async () => {
    const at = projectAtHand((await read(PROJECTS, { signal })).data);
    return at ? { ...(await exampleFacts(await read(projectPath(at.slug), { signal }), signal)), real: true } : null;
  };
  const [spec, known] = await Promise.all([loadSpec(), factsNow().catch(() => null)]);
  let facts = known;
  if (signal.aborted) return;

  const deref = makeDeref(spec);
  const calls = callsOf(spec, deref);
  const prose = sectionsOf(spec.info?.description).map((part) => ({ id: `about-${part.title.toLowerCase().replace(/\W+/g, "-")}`, name: part.title, text: part.text, group: BASICS, prose: true }));
  const groups = [...(prose.length ? [[BASICS, prose]] : []), ...groupsOf(spec, calls)];
  const aboutGroup = new Map((spec.tags || []).map((t) => [t.name, t.description || ""]));
  const entries = groups.flatMap(([, list]) => list);
  const hay = new Map(entries.map((e) => [e, `${e.method || ""} ${e.path || ""} ${e.name} ${e.id} ${groupName(e.group)}`.toLowerCase()]));
  const asked = ctx.params.operationId || "";
  const wanted = ctx.query.get("group");

  const s = { q: "", group: "", open: null, more: false, forms: new Map(), form: null };
  s.open = entries.find((e) => e.id === asked) || (asked || wanted ? null : entries.find((e) => e.id === FIRST) || null);
  s.group = s.open?.group || groups.find(([name]) => name === wanted)?.[0] || groups[0][0];

  // What a field starts with. A call that only reads is about the project at hand; one that changes
  // something keeps the document's example, so that a line copied from here does no harm.
  const start = (call, p) => {
    // a key is found in its namespace; without a key, every namespace is meant
    const namespace = call.params.some((q) => q.name === "key") ? facts?.namespace : "";
    const mine = facts && call.method === "get" && { slug: facts.slug, language: facts.lang, tag: facts.lang, languages: facts.lang, key: facts.key, namespace }[p.name];
    return mine || p.value;
  };
  const filled = ({ values, shown, body, sent }) => JSON.stringify([values, [...shown], body, sent]);
  const formOf = (call) => {
    if (!s.forms.has(call.id)) {
      const form = {
        values: Object.fromEntries(call.params.map((p) => [p.name, start(call, p)])),
        shown: new Set(call.params.filter((p) => p.in === "query" && (p.shown || start(call, p) !== p.value)).map((p) => p.name)),
        look: call.params.find((p) => p.choices.length && p.shown)?.name || "",
        body: call.body?.example || "",
        code: call.answers[0]?.code || "",
        live: null,
        sent: 0,
      };
      s.forms.set(call.id, Object.assign(form, { blank: filled(form) }));
    }
    return s.forms.get(call.id);
  };

  setHtml(
    root,
    html`<header class="bar">
        <a class="btn btn--block btn--lg btn--icon" href="#/developers/api" aria-label="${t("apiPage.back")}" data-tip="${t("apiPage.back")}">${icon("arrow-left")}</a>
        <h1 class="t-display">${rich("apiPage.count", { n: calls.filter((c) => !c.event).length, b: (words) => html`<span class="num">${words}</span>` })}</h1>
        <span class="grow"></span>
        <label class="search calls__find">${icon("search")}<span class="sr-only">${t("apiPage.search")}</span><input type="search" placeholder="${t("menu.search")}" autocomplete="off" spellcheck="false" data-search /></label>
        <a class="btn btn--block btn--lg" href="/v1/openapi.json" target="_blank" rel="noopener">${icon("download")}<span>OpenAPI</span></a>
      </header>
      <div class="calls">
        <div class="calls__tags" role="group" aria-label="${t("apiPage.groups")}">${groups.map(([name, list]) => html`<button type="button" class="btn" data-group="${name}"${name === BASICS ? "" : raw(' lang="en"')}>${groupName(name)}<span class="count num">${list.length}</span></button>`)}</div>
        <div><p class="sr-only" role="status" data-found></p><p class="calls__about" lang="en" data-group-about hidden></p><ul class="calls__list" data-list></ul></div>
      </div>`,
  );
  const at = (sel) => root.querySelector(sel);
  const list = at("[data-list]");
  const search = at("[data-search]");

  // ---------- an open call ----------

  const sync = () => {
    const copy = at(".call--open .copy-btn[data-copy]");
    const call = s.open;
    if (copy && call.params) copy.dataset.copy = curlOf(call, { origin: location.origin, url: urlOf(call, s.form.shown, s.form.values), body: s.form.body });
  };
  const paintUrl = () => {
    const call = s.open;
    const { values, shown } = s.form;
    if (call.event) return setHtml(at("[data-url]"), html`<span>${t("apiPage.yourUrl")}</span>`);
    const slot = (p) =>
      html`<input class="url__slot" type="text" data-slot="${p.name}" aria-label="${p.name}" placeholder="${p.name}" value="${values[p.name]}" size="${Math.max(2, (values[p.name] || p.name).length)}" autocomplete="off" autocapitalize="off" spellcheck="false" />`;
    const path = call.path.split(/(\{[^}]+\})/).filter(Boolean);
    const inPath = path.map((part) => {
      const p = part.startsWith("{") && call.params.find((x) => x.in === "path" && x.name === part.slice(1, -1));
      return p ? slot(p) : html`<span>${part}</span>`;
    });
    const query = slotsOf(call, shown).filter((p) => p.in === "query");
    setHtml(at("[data-url]"), html`<span>${location.origin}</span>${inPath}${query.map((p, i) => html`<span>${i ? "&" : "?"}${p.name}=</span>${slot(p)}`)}`);
  };
  const paintOptions = () => {
    const rest = s.open.params.filter((p) => p.in === "query" && !s.form.shown.has(p.name));
    setHtml(at("[data-options]"), html`${rest.map((p) => html`<button type="button" class="btn btn--block" data-add="${p.name}">${icon("plus")}<span lang="en">${p.name}</span></button>`)}${tokenChips(s.open)}`);
  };
  const paintAbout = () => {
    const box = at("[data-about]");
    const p = s.open.params.find((x) => x.name === s.form.look);
    box.hidden = !p;
    if (!p) return setHtml(box, "");
    // its values are the buttons below
    const said = sayField(p.text, limitsOf(p.schema, deref).filter((t) => !t.startsWith("One of")));
    setHtml(
      box,
      html`<p class="call__about"><b lang="en">${p.name}</b><span lang="en">${raw(inline(said))}</span>${p.required || p.in !== "query" ? "" : html`<button type="button" class="btn btn--sm btn--text" data-remove="${p.name}">${t("do.remove")}</button>`}</p>
        ${p.choices.length ? html`<div class="group group--lang" role="group" lang="en" aria-label="${p.name}">${p.choices.map((v) => html`<button type="button" class="btn" aria-pressed="${String(s.form.values[p.name] === v)}" data-choice="${v}">${v}</button>`)}</div>` : ""}`,
    );
  };
  const paintAnswer = () => {
    const call = s.open;
    const { live, code } = s.form;
    const tab = (id, label, good) => html`<button type="button" class="btn num${good ? " is-ok" : ""}" aria-pressed="${String(code === id)}" data-code="${id}">${label}</button>`;
    const answer = call.answers.find((a) => a.code === code);
    const real = live && code === "live";
    const text = real ? live.text : answer ? answerExample(call, answer, s.form.values, deref) : "";
    setHtml(
      at("[data-answer]"),
      html`<div class="codes" role="group" aria-label="${t("apiPage.answers")}">${live ? tab("live", html`${icon("send")}${live.code || t("connect.noAnswer")}`, live.code >= 200 && live.code < 300) : ""}${call.answers.map((a) => tab(a.code, a.code, /^2/.test(a.code)))}</div>
        <p class="call__said">${raw(inline(real ? live.said : answer?.text || ""))}</p>
        ${real && live.image ? html`<img src="${live.image}" alt="" />` : text ? html`<pre tabindex="0"><code>${raw(/^\s*[[{]/.test(text) ? highlight(text, "json") : esc(text))}</code></pre>` : ""}`,
    );
  };
  const paintDetails = () => {
    const box = at("[data-details]");
    box.hidden = !s.more;
    if (!s.more) return setHtml(box, "");
    const call = s.open;
    const answer = call.answers.find((a) => a.code === (s.form.code === "live" ? String(s.form.live.code) : s.form.code)) || call.answers[0];
    const schema = answer?.content[0]?.media.schema;
    setHtml(
      box,
      html`<div class="md"><div class="md" lang="en">${markdown(proseOf(call))}</div><p>${rich(call.event ? "apiPage.event" : "apiPage.operation", { id: call.id, b: (words) => html`<code class="inline">${words}</code>` })}</p></div>
        ${fields(t("apiPage.address"), call.params.filter((p) => p.in === "path" || p.in === "query"), deref)}
        ${fields(t("apiPage.headers"), call.params.filter((p) => p.in === "header"), deref)}
        ${call.body?.schema ? fields(t("apiPage.body"), fieldsOf(call.body.schema, deref), deref) : ""}
        ${schema ? fields(t("apiPage.answer", { code: answer.code }), fieldsOf(schema, deref), deref) : ""}`,
    );
  };
  const paintCall = () => {
    s.form = formOf(s.open);
    const body = at("[data-body]");
    if (body) body.value = s.form.body;
    paintUrl();
    paintOptions();
    paintAbout();
    paintAnswer();
    paintDetails();
    sync();
  };

  // ---------- the list ----------

  const found = () => {
    const words = s.q.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = entries.filter((e) => words.every((w) => hay.get(e).includes(w)));
    // a name with a word that starts like the search stands before one that only contains it
    const rank = (e) => (words.every((w) => ` ${e.name.toLowerCase()}`.includes(` ${w}`)) ? 0 : 1);
    return hits.sort((a, b) => rank(a) - rank(b));
  };
  const entryMarkup = (e) => (e !== s.open ? shutEntry(e) : e.prose ? proseEntry(e) : callEntry(e, s.more));
  const paintList = () => {
    const rows = s.q ? found() : groups.find(([name]) => name === s.group)[1];
    for (const b of root.querySelectorAll("[data-group]")) b.setAttribute("aria-pressed", String(!s.q && b.dataset.group === s.group));
    at("[data-found]").textContent = s.q ? t("apiPage.found", { n: rows.length }) : "";
    const about = s.q ? "" : aboutGroup.get(s.group) || "";
    at("[data-group-about]").hidden = !about;
    setHtml(at("[data-group-about]"), raw(inline(about)));
    if (!rows.length) setHtml(list, html`<li>${emptyState({ icon: "search", shape: "cookie12", palette: "sky", title: t("menu.none"), compact: true })}</li>`);
    else setHtml(list, html`${rows.map((e) => html`<li data-id="${e.id}">${entryMarkup(e)}</li>`)}`);
    if (s.open?.params && rows.includes(s.open)) paintCall();
  };
  const rowOf = (entry) => [...list.children].find((li) => li.dataset.id === entry.id);

  // Opens one and shuts the one before it. What was pressed stays where it is on the screen.
  const open = (entry, { from = rowOf(entry)?.getBoundingClientRect().top } = {}) => {
    const before = s.open;
    s.open = entry;
    for (const e of [before, entry]) {
      const li = e && rowOf(e);
      if (li) setHtml(li, entryMarkup(e));
    }
    if (entry?.params) paintCall();
    const row = rowOf(entry || before);
    if (row && from !== undefined) window.scrollBy(0, row.getBoundingClientRect().top - from);
    ctx.setTitle(entry?.name || "", t("apiPage.title"));
  };
  const shut = () => {
    const entry = s.open;
    const li = rowOf(entry);
    s.open = null;
    setHtml(li, entryMarkup(entry));
    setPath("/api", { query: { group: entry.group } });
    ctx.setTitle(t("apiPage.title"));
    li.querySelector("a").focus();
  };

  const revoke = (form) => form?.live?.image && URL.revokeObjectURL(form.live.image);
  signal.addEventListener("abort", () => s.forms.forEach(revoke));

  const send = async () => {
    const call = s.open;
    const form = s.form;
    const hole = slotsOf(call, form.shown).find((p) => p.required && !form.values[p.name]);
    if (hole) return at(`[data-slot="${hole.name}"]`).focus();
    const btn = at("[data-send]");
    // sent again before it was answered: the newest answer is the one to show
    const mine = ++form.sent;
    setBusy(btn, true, t("doing.sending"));
    const began = performance.now();
    const live = { code: 0, said: "", text: "", image: "" };
    try {
      const res = await authFetch(urlOf(call, form.shown, form.values), { signal });
      const type = (res.headers.get("content-type") || "").split(";")[0];
      live.code = res.status;
      if (type.startsWith("image/")) {
        const blob = await res.blob();
        live.image = URL.createObjectURL(blob);
        live.said = `${fmtBytes(blob.size)}, `;
      } else {
        live.text = await res.text();
        if (type.endsWith("json")) live.text = JSON.stringify(JSON.parse(live.text), null, 2);
        const lines = live.text.split("\n");
        if (lines.length > MAX_LINES) live.text = `${lines.slice(0, MAX_LINES).join("\n")}\n… ${t("apiPage.moreLines", { n: lines.length - MAX_LINES })}`;
      }
      live.said += `${Math.round(performance.now() - began)} ms`;
    } catch (err) {
      if (signal.aborted) return;
      live.said = err.message;
    }
    if (signal.aborted || mine !== form.sent) return revoke({ live });
    revoke(form);
    form.live = live;
    form.code = "live";
    if (s.open !== call) return;
    setBusy(btn, false);
    paintAnswer();
    if (s.more) paintDetails();
  };

  // ---------- what is pressed and typed ----------

  root.addEventListener(
    "click",
    (e) => {
      const link = e.target.closest("[data-open]");
      if (link) {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        const entry = entries.find((x) => x.id === link.closest("li").dataset.id);
        setPath(`/api/${entry.id}`, { query: {}, push: true });
        open(entry);
        at("#call-title").closest(".call__head").querySelector("[data-shut]").focus({ preventScroll: true });
        return;
      }
      const btn = e.target.closest("button");
      if (!btn) return;
      const d = btn.dataset;
      if (d.group) {
        Object.assign(s, { group: d.group, q: "", open: null });
        search.value = "";
        setPath("/api", { query: { group: d.group } });
        ctx.setTitle(groupName(d.group), t("apiPage.title"));
        paintList();
      } else if (btn.matches("[data-shut]")) shut();
      else if (d.add) {
        s.form.shown.add(d.add);
        s.form.look = d.add;
        if (!s.form.values[d.add]) s.form.values[d.add] = start(s.open, s.open.params.find((p) => p.name === d.add));
        paintUrl();
        paintOptions();
        paintAbout();
        sync();
        at(`[data-slot="${d.add}"]`).focus();
      } else if (d.remove) {
        drop(d.remove);
        at(`[data-add="${d.remove}"]`).focus();
      } else if (d.choice) {
        s.form.values[s.form.look] = d.choice;
        if (s.form.code !== "live") s.form.code = s.open.answers[0].code;
        for (const b of root.querySelectorAll("[data-choice]")) b.setAttribute("aria-pressed", String(b === btn));
        paintUrl();
        paintAnswer();
        sync();
      } else if (d.code) {
        s.form.code = d.code;
        paintAnswer();
        if (s.more) paintDetails();
        at(`[data-code="${d.code}"]`).focus({ preventScroll: true });
      } else if (btn.matches("[data-more]")) {
        s.more = !s.more;
        btn.setAttribute("aria-expanded", String(s.more));
        paintDetails();
      } else if (btn.matches("[data-send]")) send();
    },
    { signal },
  );
  const drop = (name) => {
    s.form.shown.delete(name);
    s.form.look = s.open.params.find((p) => p.choices.length && s.form.shown.has(p.name))?.name || "";
    paintUrl();
    paintOptions();
    paintAbout();
    sync();
  };
  root.addEventListener(
    "input",
    (e) => {
      const { slot } = e.target.dataset;
      if (slot) {
        s.form.values[slot] = e.target.value.trim();
        e.target.size = Math.max(2, (e.target.value || slot).length);
        for (const b of root.querySelectorAll("[data-choice]")) b.setAttribute("aria-pressed", String(s.form.look === slot ? b.dataset.choice === s.form.values[slot] : b.getAttribute("aria-pressed") === "true"));
        sync();
      } else if (e.target.matches("[data-body]")) {
        s.form.body = e.target.value;
        sync();
      }
    },
    { signal },
  );
  root.addEventListener(
    "focusin",
    (e) => {
      const { slot } = e.target.dataset;
      if (!slot || s.form.look === slot) return;
      s.form.look = slot;
      paintAbout();
    },
    { signal },
  );
  root.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter" && e.target.dataset?.slot && s.open.method === "get") {
        e.preventDefault();
        if (!e.repeat) send();
      }
    },
    { signal },
  );

  search.addEventListener(
    "input",
    debounce(() => {
      if (signal.aborted) return;
      const q = search.value.trim();
      if (q === s.q) return;
      if (q && !s.q && s.open) {
        s.open = null;
        setPath("/api", { query: { group: s.group } });
      }
      s.q = q;
      paintList();
    }, 80),
    { signal },
  );
  search.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const q = search.value.trim();
        if (q !== s.q) {
          s.q = q;
          paintList();
        }
        list.querySelector("[data-open]")?.click();
      } else if (e.key === "Escape" && search.value) {
        e.preventDefault();
        search.value = "";
        s.q = "";
        paintList();
      }
    },
    { signal },
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target.closest?.("input, textarea, select, [contenteditable], dialog, .menu") || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      search.focus();
      search.select();
    },
    { signal },
  );

  // Another project, or another string in it, fills the calls that nobody has changed or sent yet.
  ctx.renew = async () => {
    const now = await factsNow().catch(() => facts);
    if (JSON.stringify(now) === JSON.stringify(facts)) return;
    facts = now;
    const isHeld = at(".call--open")?.contains(document.activeElement);
    for (const [id, form] of s.forms) if (filled(form) === form.blank && !(isHeld && form === s.form)) s.forms.delete(id);
    if (s.open?.params && !s.forms.has(s.open.id) && rowOf(s.open)) paintCall();
  };

  if (asked && !s.open) {
    ctx.setTitle(t("apiPage.noSuch"), t("apiPage.title"));
    setHtml(list, html`<li>${emptyState({ icon: "search", shape: "cookie12", palette: "sky", title: t("apiPage.noSuch"), text: asked, compact: true })}</li>`);
    return;
  }
  paintList();
  if (s.open) ctx.setTitle(s.open.name, t("apiPage.title"));
  // came by the address of one call: bring it into view
  if (asked && parseHash().path === `/api/${asked}`) rowOf(s.open).scrollIntoView({ block: "nearest" });
}
