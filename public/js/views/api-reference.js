// API reference rendered from this instance's OpenAPI 3.1 document. A searchable tag
// navigation, an introduction page and one page per operation (#/api/<operationId>) with
// credentials, parameters, request and response schemas, examples and a curl command.
import { api } from "../api.js";
import { navigate } from "../router.js";
import { html, raw, esc, nextId, debounce } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { codeBlock, copyButton, emptyState, inlineCopy, skeletonLines } from "../ui/widgets.js";

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];
const CREDENTIALS = { user_pat: "Personal access token", project_api_key: "Project API key" };
const PLACE = { path: "Path parameters", query: "Query parameters", header: "Headers", cookie: "Cookies" };

let specPromise = null;
let lastQuery = "";

function loadSpec() {
  if (!specPromise) {
    specPromise = api("/v1/openapi.json").catch((e) => {
      specPromise = null;
      throw e;
    });
  }
  return specPromise;
}

// ---------- spec helpers ----------

function makeDeref(spec) {
  const get = (ref) =>
    ref
      .slice(2)
      .split("/")
      .reduce((o, k) => o?.[k.replace(/~1/g, "/").replace(/~0/g, "~")], spec) || {};
  return function deref(node) {
    let cur = node || {};
    const seen = new Set();
    while (cur && cur.$ref && typeof cur.$ref === "string" && cur.$ref.startsWith("#/")) {
      if (seen.has(cur.$ref)) return { description: cur.description, $circular: true };
      seen.add(cur.$ref);
      const { $ref, ...rest } = cur;
      cur = { ...get($ref), ...rest, $name: $ref.split("/").pop() };
    }
    if (cur.allOf) {
      const merged = { ...cur, properties: { ...(cur.properties || {}) }, required: [...(cur.required || [])] };
      delete merged.allOf;
      for (const part of cur.allOf) {
        const p = deref(part);
        Object.assign(merged.properties, p.properties || {});
        merged.required.push(...(p.required || []));
        if (!merged.type && p.type) merged.type = p.type;
        if (!merged.description && p.description) merged.description = p.description;
      }
      return merged;
    }
    return cur;
  };
}

function collectOps(spec) {
  const ops = [];
  const add = (path, item, kind) => {
    for (const m of METHODS) {
      if (!item?.[m]) continue;
      const op = item[m];
      const id = op.operationId || `${m}-${path}`.replace(/[^\w]+/g, "-");
      ops.push({ id, path, method: m, op, shared: item.parameters || [], kind, tag: op.tags?.[0] || "Other" });
    }
  };
  for (const [path, item] of Object.entries(spec.paths || {})) add(path, item, "path");
  for (const [name, item] of Object.entries(spec.webhooks || {})) add(name, item, "webhook");
  return ops;
}

function groupOps(spec, ops) {
  const order = (spec.tags || []).map((t) => t.name);
  const groups = new Map();
  for (const name of order) groups.set(name, []);
  for (const o of ops) {
    const key = o.kind === "webhook" ? "Webhook events" : o.tag;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }
  return [...groups.entries()].filter(([, list]) => list.length);
}

function nonNull(types) {
  return types.filter((t) => t !== "null");
}

function typeLabel(node, deref, depth = 0) {
  const s = deref(node);
  if (depth > 4) return "object";
  if (s.const !== undefined) return `"${s.const}"`;
  const variants = s.oneOf || s.anyOf;
  if (variants) return [...new Set(variants.map((v) => typeLabel(v, deref, depth + 1)))].join(" or ");
  let types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : s.properties ? ["object"] : [];
  if (!types.length) return s.$name || "any";
  const nullable = types.includes("null") && types.length > 1;
  types = nullable ? nonNull(types) : types;
  const parts = types.map((t) => {
    if (t === "array") return `array of ${typeLabel(s.items || {}, deref, depth + 1)}`;
    if (t === "string" && s.format === "binary") return "binary";
    if (t === "string" && s.format) return `string (${s.format})`;
    return t;
  });
  return `${parts.join(" or ")}${nullable ? " or null" : ""}`;
}

function constraints(node, deref) {
  const s = deref(node);
  const out = [];
  const variants = (s.oneOf || s.anyOf || []).map(deref);
  const en = s.enum || variants.find((v) => v.enum)?.enum;
  if (en) out.push(html`One of ${en.map((v, i) => html`${i ? ", " : ""}<code class="inline">${String(v)}</code>`)}`);
  if (s.default !== undefined) out.push(html`Default <code class="inline">${JSON.stringify(s.default)}</code>`);
  if (s.minimum !== undefined && s.maximum !== undefined) out.push(`${s.minimum} to ${s.maximum}`);
  else if (s.minimum !== undefined) out.push(`At least ${s.minimum}`);
  else if (s.maximum !== undefined) out.push(`At most ${s.maximum}`);
  if (s.maxLength !== undefined) out.push(`Up to ${s.maxLength} characters`);
  if (s.minLength > 1) out.push(`At least ${s.minLength} characters`);
  if (s.pattern) out.push(html`Pattern <code class="inline">${s.pattern}</code>`);
  if (s.writeOnly) out.push("Write only");
  return out;
}

function objectSchema(node, deref) {
  const s = deref(node);
  if (s.$circular) return null;
  if (s.properties) return s;
  const types = Array.isArray(s.type) ? s.type : [s.type];
  if (types.includes("array") && s.items) {
    const it = deref(s.items);
    if (it.properties) return it;
  }
  const variants = s.anyOf || s.oneOf;
  if (variants) {
    for (const v of variants) {
      const o = objectSchema(v, deref);
      if (o) return o;
    }
  }
  if (s.additionalProperties && typeof s.additionalProperties === "object") return { additional: s.additionalProperties };
  return null;
}

function fieldRows(node, deref, depth = 0, seen = new Set()) {
  const s = deref(node);
  const rows = [];
  if (depth > 4) return rows;
  const props = s.properties || {};
  const required = new Set(s.required || []);
  for (const [name, p] of Object.entries(props)) {
    const ps = deref(p);
    rows.push({ name, depth, schema: p, required: required.has(name), description: ps.description || "" });
    const inner = objectSchema(p, deref);
    const tag = ps.$name || (ps.items && deref(ps.items).$name);
    if (inner && !(tag && seen.has(tag))) {
      const nextSeen = new Set(seen);
      if (tag) nextSeen.add(tag);
      if (inner.additional) {
        rows.push({ name: "{key}", depth: depth + 1, schema: inner.additional, required: false, description: "Any key, one per entry." });
        const deeper = objectSchema(inner.additional, deref);
        if (deeper?.properties) rows.push(...fieldRows(deeper, deref, depth + 2, nextSeen));
      } else rows.push(...fieldRows(inner, deref, depth + 1, nextSeen));
    }
  }
  if (!Object.keys(props).length && s.additionalProperties && typeof s.additionalProperties === "object") {
    rows.push({ name: "{key}", depth, schema: s.additionalProperties, required: false, description: "Any key, one per entry." });
  }
  return rows;
}

function exampleOf(node, deref, depth = 0) {
  const s = deref(node);
  if (depth > 6 || s.$circular) return null;
  if (s.example !== undefined) return s.example;
  if (Array.isArray(s.examples) && s.examples.length) return s.examples[0];
  if (s.const !== undefined) return s.const;
  if (s.default !== undefined) return s.default;
  if (s.enum) return s.enum[0];
  const variants = s.oneOf || s.anyOf;
  if (variants) {
    const v = variants.map(deref).find((x) => x.type !== "null") || variants[0];
    return exampleOf(v, deref, depth + 1);
  }
  const types = Array.isArray(s.type) ? nonNull(s.type) : s.type ? [s.type] : s.properties ? ["object"] : [];
  const t = types[0];
  if (t === "object") {
    const o = {};
    for (const [k, v] of Object.entries(s.properties || {})) o[k] = exampleOf(v, deref, depth + 1);
    if (!s.properties && s.additionalProperties && typeof s.additionalProperties === "object") o.key = exampleOf(s.additionalProperties, deref, depth + 1);
    return o;
  }
  if (t === "array") return [exampleOf(s.items || {}, deref, depth + 1)];
  if (t === "integer" || t === "number") return s.minimum ?? 0;
  if (t === "boolean") return true;
  if (t === "string") {
    if (s.format === "date-time") return "2026-12-19T06:20:00.000Z";
    if (s.format === "uri") return "https://example.com";
    if (s.format === "email") return "you@example.com";
    return "string";
  }
  return null;
}

function mediaExample(media, deref) {
  if (!media) return undefined;
  if (media.example !== undefined) return media.example;
  const ex = media.examples && Object.values(media.examples)[0];
  if (ex) return deref(ex).value;
  return media.schema ? exampleOf(media.schema, deref) : undefined;
}

// Minimal Markdown for spec descriptions: headings, lists, code fences, inline code.
function inline(text) {
  return esc(text)
    .replace(/`([^`]+)`/g, '<code class="inline">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}

function markdown(text, { headingLevel = 2 } = {}) {
  if (!text) return "";
  const out = [];
  const lines = String(text).replace(/\r\n/g, "\n").split("\n");
  let para = [];
  let list = null;
  const flushPara = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`<ul>${list.map((li) => `<li>${inline(li)}</li>`).join("")}</ul>`);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^```(\w*)/);
    if (fence) {
      flushPara();
      flushList();
      const body = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) body.push(lines[i++]);
      out.push(String(codeBlock(body.join("\n"), { lang: fence[1] === "json" ? "json" : "shell" })));
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      flushPara();
      flushList();
      const level = Math.min(6, headingLevel + h[1].length - 2);
      out.push(`<h${level} class="md__h">${inline(h[2])}</h${level}>`);
      continue;
    }
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (li) {
      flushPara();
      if (!list) list = [];
      list.push(li[1]);
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    if (list) list[list.length - 1] += ` ${line.trim()}`;
    else para.push(line.trim());
  }
  flushPara();
  flushList();
  return raw(out.join(""));
}

// The credentials sentence is shown as its own line, so drop it from the prose.
function withoutCredentials(op) {
  const text = op.description || "";
  if (!Array.isArray(op["x-credentials"])) return text;
  return text
    .split(/\n\s*\n/)
    .filter((p) => !/^\s*Credentials:/.test(p))
    .join("\n\n");
}

function methodBadge(m) {
  return html`<span class="method method--${m}">${m === "delete" ? "DEL" : m.toUpperCase()}</span>`;
}

function pathMarkup(path) {
  return raw(esc(path).replace(/\{([^}]+)\}/g, '<span class="path__param">{$1}</span>'));
}

function paramsOf(entry, deref) {
  const map = new Map();
  for (const p of [...entry.shared, ...(entry.op.parameters || [])]) {
    const d = deref(p);
    map.set(`${d.in}:${d.name}`, d);
  }
  return [...map.values()];
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

function curlFor(entry, deref) {
  const params = paramsOf(entry, deref);
  const sample = (p) => {
    const v = p.example ?? exampleOf(p.schema || {}, deref);
    return v === null || v === undefined || v === "string" ? `<${p.name}>` : String(v);
  };
  let path = entry.path.replace(/\{([^}]+)\}/g, (_, name) => {
    const p = params.find((x) => x.in === "path" && x.name === name);
    return p ? encodeURIComponent(sample(p)).replace(/%3C|%3E/g, (c) => (c === "%3C" ? "<" : ">")) : `<${name}>`;
  });
  const query = params.filter((p) => p.in === "query" && p.required).map((p) => `${encodeURIComponent(p.name)}=${encodeURIComponent(sample(p))}`);
  if (query.length) path += `?${query.join("&")}`;
  const lines = [`curl${entry.method === "get" ? "" : ` -X ${entry.method.toUpperCase()}`} "${location.origin}${path}"`];
  const isPublic = Array.isArray(entry.op.security) ? entry.op.security.length === 0 : Array.isArray(entry.op["x-credentials"]) && entry.op["x-credentials"].length === 0;
  if (!isPublic) lines.push('  -H "Authorization: Bearer $LOCODECK_TOKEN"');
  const body = entry.op.requestBody ? deref(entry.op.requestBody) : null;
  if (body?.content) {
    const [type, media] = Object.entries(body.content)[0];
    if (type === "application/json") {
      const ex = mediaExample(media, deref);
      lines.push('  -H "Content-Type: application/json"');
      if (ex !== undefined) lines.push(`  -d ${shellQuote(JSON.stringify(ex, null, 2)).replace(/\n/g, "\n  ")}`);
    } else {
      lines.push(`  -H "Content-Type: ${type}"`);
      lines.push(`  --data-binary @${type.startsWith("image/") ? `screenshot.${type.split("/")[1].replace("jpeg", "jpg")}` : "file"}`);
    }
  }
  return lines.join(" \\\n");
}

// ---------- rendering ----------

function fieldsMarkup(rows, deref) {
  if (!rows.length) return "";
  return html`<ul class="fields">${rows.map((r) => {
    const cons = constraints(r.schema, deref);
    return html`<li class="fld" style="--depth: ${r.depth}">
      <div class="fld__head"><code class="fld__name">${r.name}</code><span class="fld__type">${typeLabel(r.schema, deref)}</span>${r.required ? html`<span class="fld__req">required</span>` : ""}</div>
      ${r.description ? html`<div class="fld__desc">${markdown(r.description)}</div>` : ""}
      ${cons.length ? html`<p class="fld__meta">${cons.map((c, i) => html`${i ? " · " : ""}${c}`)}</p>` : ""}
    </li>`;
  })}</ul>`;
}

function schemaBlock(media, deref, { label = "" } = {}) {
  const schema = media?.schema ? deref(media.schema) : null;
  const rows = schema ? fieldRows(schema, deref) : [];
  const ex = mediaExample(media, deref);
  const isJson = ex !== undefined && ex !== null && typeof ex === "object";
  return html`${rows.length
      ? fieldsMarkup(rows, deref)
      : schema
        ? html`<p class="muted">${typeLabel(schema, deref)}${schema.description ? html`. ${schema.description}` : ""}</p>`
        : ""}
    ${ex !== undefined && ex !== null
      ? codeBlock(isJson ? JSON.stringify(ex, null, 2) : String(ex), { label: label || "Example", lang: isJson ? "json" : "shell" })
      : ""}`;
}

function paramsMarkup(params, deref) {
  if (!params.length) return "";
  const groups = Object.keys(PLACE)
    .map((place) => [place, params.filter((p) => p.in === place)])
    .filter(([, list]) => list.length);
  return html`${groups.map(
    ([place, list]) => html`<section class="ref-sec">
      <h2 class="ref-sec__title">${PLACE[place]}</h2>
      ${fieldsMarkup(
        list.map((p) => ({
          name: p.name,
          depth: 0,
          schema: { ...(p.schema || {}), ...(p.example !== undefined ? { example: p.example } : {}) },
          required: Boolean(p.required),
          description: p.description || "",
        })),
        deref,
      )}
    </section>`,
  )}`;
}

function credentialsMarkup(op) {
  const creds = op["x-credentials"];
  const scopes = op["x-required-scope"];
  if (Array.isArray(op.security) && op.security.length === 0 && !creds?.length) {
    return html`<p class="ref-auth">${icon("globe")}<span>Public. No token needed.</span></p>`;
  }
  if (!Array.isArray(creds)) return html`<p class="ref-auth">${icon("lock")}<span>Bearer token</span></p>`;
  if (!creds.length) return html`<p class="ref-auth">${icon("globe")}<span>Public. No token needed.</span></p>`;
  return html`<div class="ref-auth">${icon("lock")}<span>${creds.map((c, i) => html`${i ? " or " : ""}<span class="strong">${CREDENTIALS[c] || c}</span>`)}${creds.includes("project_api_key") && Array.isArray(scopes)
    ? scopes.length
      ? html` with scope ${scopes.map((s, i) => html`${i ? " and " : ""}<code class="inline">${s}</code>`)}`
      : html`, any scope`
    : ""}</span></div>`;
}

function responsesMarkup(op, deref) {
  const entries = Object.entries(op.responses || {});
  if (!entries.length) return "";
  return html`<section class="ref-sec">
    <h2 class="ref-sec__title">Responses</h2>
    <div class="responses">${entries.map(([code, r0]) => {
      const r = deref(r0);
      const ok = /^2/.test(code);
      const kind = /^2/.test(code) ? "ok" : /^3/.test(code) ? "info" : /^4/.test(code) ? "warn" : "err";
      const content = Object.entries(r.content || {});
      const [type, media] = content[0] || [];
      return html`<details class="resp" ${ok ? raw("open") : ""}>
        <summary class="resp__sum"><span class="status status--${kind}">${code}</span><span class="resp__desc">${r.description || ""}</span>${type ? html`<span class="resp__type mono">${content.map(([t]) => t).join(", ")}</span>` : ""}${icon("chevron-down", { cls: "resp__chev" })}</summary>
        ${media ? html`<div class="resp__body">${schemaBlock(media, deref, { label: "Example response" })}</div>` : ""}
      </details>`;
    })}</div>
  </section>`;
}

function operationPage(entry, deref, prev, next) {
  const { op } = entry;
  const body = op.requestBody ? deref(op.requestBody) : null;
  const bodyTypes = body?.content ? Object.keys(body.content) : [];
  const fullUrl = entry.kind === "webhook" ? "" : `${location.origin}${entry.path}`;
  return html`<article class="ref-op" aria-labelledby="op-title">
    <p class="ref-op__eyebrow">${entry.kind === "webhook" ? "Webhook event" : entry.tag}</p>
    <h1 class="page-title" id="op-title">${op.summary || entry.id}</h1>
    <div class="ref-op__line">
      ${methodBadge(entry.method)}
      ${entry.kind === "webhook"
        ? html`<code class="ref-op__path">Your webhook URL</code>`
        : html`<code class="ref-op__path">${pathMarkup(entry.path)}</code>${copyButton(fullUrl, { label: "Copy URL" })}`}
    </div>
    ${op.deprecated ? html`<div class="callout callout--warning">${icon("alert-triangle")}<div class="callout__body">Deprecated. Avoid in new code.</div></div>` : ""}
    <div class="ref-op__desc md">${markdown(withoutCredentials(op), { headingLevel: 3 })}</div>
    ${entry.kind === "webhook" ? "" : credentialsMarkup(op)}
    <div class="ref-op__grid">
      <div class="ref-op__main">
        ${paramsMarkup(paramsOf(entry, deref), deref)}
        ${body
          ? html`<section class="ref-sec">
              <h2 class="ref-sec__title">${entry.kind === "webhook" ? "Payload" : "Request body"} <span class="ref-sec__meta mono">${bodyTypes.join(", ")}</span></h2>
              ${body.description ? html`<div class="md">${markdown(body.description)}</div>` : ""}
              ${schemaBlock(body.content?.[bodyTypes[0]], deref, { label: entry.kind === "webhook" ? "Example payload" : "Example body" })}
            </section>`
          : ""}
        ${responsesMarkup(op, deref)}
      </div>
      ${entry.kind === "webhook"
        ? ""
        : html`<aside class="ref-op__side" aria-label="Example request">
            ${codeBlock(curlFor(entry, deref), { label: "curl" })}
            <p class="ref-op__id">Operation <code class="inline">${entry.id}</code></p>
          </aside>`}
    </div>
    <nav class="ref-pager" aria-label="Previous and next endpoint">
      ${prev ? html`<a class="ref-pager__link" href="#/api/${prev.id}">${icon("arrow-left")}<span><span class="subtle">Previous</span><span>${prev.op.summary || prev.id}</span></span></a>` : html`<span></span>`}
      ${next ? html`<a class="ref-pager__link ref-pager__link--next" href="#/api/${next.id}"><span><span class="subtle">Next</span><span>${next.op.summary || next.id}</span></span>${icon("arrow-right")}</a>` : ""}
    </nav>
  </article>`;
}

function introPage(spec, groups) {
  const info = spec.info || {};
  return html`<article class="ref-op" aria-labelledby="op-title">
    <p class="ref-op__eyebrow">Reference</p>
    <h1 class="page-title" id="op-title">${info.title || "API reference"} <span class="badge badge--mono">v${info.version || ""}</span></h1>
    ${info.summary ? html`<p class="page-desc">${info.summary}</p>` : ""}
    <div class="ref-intro__base">
      ${inlineCopy(`${location.origin}/v1`, { label: "Copy base URL" })}
      <a class="btn" href="/v1/openapi.json" target="_blank" rel="noopener">${icon("external-link")}<span>OpenAPI JSON</span></a>
    </div>
    <div class="md ref-intro__md">${markdown(info.description || "")}</div>
    <h2 class="md__h">Endpoints</h2>
    <div class="ref-index">${groups.map(([name, list]) => {
      const tag = (spec.tags || []).find((t) => t.name === name);
      return html`<section class="ref-index__group">
        <h3 class="ref-index__title">${name}</h3>
        ${tag?.description ? html`<p class="ref-index__desc">${tag.description}</p>` : ""}
        <ul>${list.map((o) => html`<li><a href="#/api/${o.id}">${methodBadge(o.method)}<span class="ref-index__path mono">${o.kind === "webhook" ? o.path : o.path.replace(/^\/v1/, "")}</span><span class="ref-index__sum">${o.op.summary || o.id}</span></a></li>`)}</ul>
      </section>`;
    })}</div>
  </article>`;
}

function navMarkup(groups, currentId) {
  return html`${groups.map(
    ([name, list]) => html`<div class="apinav__group" data-group>
      <p class="apinav__label">${name}</p>
      <ul>${list.map(
        (o) => html`<li data-item data-hay="${`${o.method} ${o.path} ${o.op.summary || ""} ${o.id} ${name}`.toLowerCase()}"><a class="apinav__item" href="#/api/${o.id}" ${o.id === currentId ? html`aria-current="page"` : ""}>${methodBadge(o.method)}<span class="apinav__text">${o.op.summary || o.id}</span></a></li>`,
      )}</ul>
    </div>`,
  )}`;
}

export async function render(ctx) {
  const opId = ctx.params.operationId || "";
  ctx.setTitle("API reference");
  ctx.setCrumbs([{ label: "Developers", href: "#/developers" }, { label: "API reference", href: "#/api" }]);
  ctx.root.innerHTML = String(html`<div class="page">${skeletonLines(6)}</div>`);
  const spec = await loadSpec();
  if (ctx.signal.aborted) return;
  const deref = makeDeref(spec);
  const ops = collectOps(spec);
  const groups = groupOps(spec, ops);
  const flat = groups.flatMap(([, list]) => list);
  const idx = flat.findIndex((o) => o.id === opId);
  const entry = idx >= 0 ? flat[idx] : null;

  if (opId && !entry) {
    ctx.setCrumbs([{ label: "Developers", href: "#/developers" }, { label: "API reference", href: "#/api" }, { label: "Not found" }]);
  } else if (entry) {
    ctx.setTitle(entry.op.summary || entry.id, "API reference");
    ctx.setCrumbs([{ label: "Developers", href: "#/developers" }, { label: "API reference", href: "#/api" }, { label: entry.op.summary || entry.id }]);
  }

  const searchId = nextId("apisearch");
  const navId = nextId("apinav");
  ctx.root.innerHTML = String(html`<div class="apiref">
    <aside class="apinav" aria-label="API endpoints">
      <div class="apinav__top">
        <a class="apinav__intro" href="#/api" ${!opId ? html`aria-current="page"` : ""}>${icon("book-open")}<span>Introduction</span></a>
        <button type="button" class="btn btn--sm apinav__toggle" aria-expanded="false" aria-controls="${navId}">${icon("menu")}<span>All endpoints</span></button>
      </div>
      <div class="apinav__panel" id="${navId}">
        <div class="input-group apinav__search">
          ${icon("search")}
          <input class="input" type="search" id="${searchId}" placeholder="Filter endpoints" aria-label="Filter endpoints" value="${lastQuery}" autocomplete="off" spellcheck="false" />
        </div>
        <nav class="apinav__list" aria-label="Endpoints">${navMarkup(groups, entry?.id || "")}</nav>
        <p class="apinav__empty" hidden>No endpoints match.</p>
      </div>
    </aside>
    <div class="apiref__main">
      ${opId && !entry
        ? emptyState({
            icon: "alert-circle",
            title: "Endpoint not found",
            text: html`There is no operation <code class="inline">${opId}</code> in this API. It may have been renamed.`,
            actions: html`<a class="btn btn--primary" href="#/api">API reference</a>`,
          })
        : entry
          ? operationPage(entry, deref, flat[idx - 1], flat[idx + 1])
          : introPage(spec, groups)}
    </div>
  </div>`);

  // nav: filter, keyboard, mobile toggle
  const search = ctx.root.querySelector(`#${searchId}`);
  const list = ctx.root.querySelector(".apinav__list");
  const emptyNote = ctx.root.querySelector(".apinav__empty");
  const panel = ctx.root.querySelector(".apinav__panel");
  const toggle = ctx.root.querySelector(".apinav__toggle");
  const filter = () => {
    const q = search.value.trim().toLowerCase();
    lastQuery = search.value;
    let shown = 0;
    for (const g of list.querySelectorAll("[data-group]")) {
      let inGroup = 0;
      for (const li of g.querySelectorAll("[data-item]")) {
        const hit = !q || q.split(/\s+/).every((w) => li.dataset.hay.includes(w));
        li.hidden = !hit;
        if (hit) inGroup++;
      }
      g.hidden = inGroup === 0;
      shown += inGroup;
    }
    emptyNote.hidden = shown > 0;
  };
  filter();
  search.addEventListener("input", debounce(filter, 80), { signal: ctx.signal });
  search.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter") {
        const first = list.querySelector("[data-item]:not([hidden]) a");
        if (first) {
          e.preventDefault();
          navigate(first.getAttribute("href"));
        }
      } else if (e.key === "Escape" && search.value) {
        e.preventDefault();
        search.value = "";
        filter();
      }
    },
    { signal: ctx.signal },
  );
  toggle.addEventListener(
    "click",
    () => {
      const open = toggle.getAttribute("aria-expanded") !== "true";
      toggle.setAttribute("aria-expanded", String(open));
      panel.classList.toggle("is-open", open);
      if (open) search.focus();
    },
    { signal: ctx.signal },
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (t instanceof HTMLElement && t.closest("input, textarea, select, [contenteditable], dialog, .menu")) return;
      if (document.querySelector("dialog[open]")) return;
      e.preventDefault();
      if (toggle.offsetParent && toggle.getAttribute("aria-expanded") !== "true") toggle.click();
      search.focus();
      search.select();
    },
    { signal: ctx.signal },
  );
  const current = list.querySelector('[aria-current="page"]');
  if (current) {
    const top = current.offsetTop - list.clientHeight / 2;
    list.scrollTop = Math.max(0, top);
  }
}
