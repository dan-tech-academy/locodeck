// Reads an OpenAPI 3.1 document for the page of API calls: the calls with what each of them takes and
// answers, an example for every part, and the address and the curl line that make a call.

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];

// ---------- the document ----------

// Follows $ref and merges allOf. A node that came from a $ref keeps its name as $name.
export function makeDeref(spec) {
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

// The introduction, cut at its headings: [{ title, text }]. What stands before the first one is the
// overview.
export function sectionsOf(markdown) {
  const [first, ...rest] = String(markdown || "").split(/^## +/m);
  const parts = rest.map((part) => {
    const end = part.indexOf("\n");
    return end < 0 ? { title: part.trim(), text: "" } : { title: part.slice(0, end).trim(), text: part.slice(end).trim() };
  });
  return first.trim() ? [{ title: "Overview", text: first.trim() }, ...parts] : parts;
}

const nonNull = (types) => types.filter((t) => t !== "null");

const choicesOf = (schema, deref) => (schema.enum || (schema.oneOf || schema.anyOf || []).map(deref).find((v) => v.enum)?.enum || []).filter((v) => v !== null).map(String);

// The values a call starts from: `value` is what its field holds when it is shown, `shown` whether it
// stands in the address from the beginning.
function paramOf(param, deref) {
  const p = deref(param);
  const schema = deref(p.schema);
  const choices = choicesOf(schema, deref);
  const start = p.example ?? schema.example ?? schema.default ?? choices[0] ?? "";
  return {
    name: p.name,
    in: p.in,
    required: Boolean(p.required),
    text: p.description || schema.description || "",
    schema: p.schema || {},
    choices: choices.length > 1 ? choices : [],
    value: String(start),
    shown: Boolean(p.required) || (schema.default !== undefined && choices.length > 1),
  };
}

function bodyOf(op, deref) {
  if (!op.requestBody) return null;
  const body = deref(op.requestBody);
  const types = Object.keys(body.content || {});
  if (!types.length) return null;
  const media = body.content[types[0]];
  const json = types[0] === "application/json";
  const example = json ? mediaExample(media, deref) : undefined;
  return { text: body.description || "", types, json, schema: media.schema || null, example: example === undefined ? "" : JSON.stringify(example, null, 2) };
}

// Every call, and the events an instance sends (`event`), in the order of the document.
export function callsOf(spec, deref = makeDeref(spec)) {
  const calls = [];
  const add = (path, item, event) => {
    for (const method of METHODS) {
      const op = item?.[method];
      if (!op) continue;
      const params = new Map();
      for (const p of [...(item.parameters || []), ...(op.parameters || [])]) {
        const d = paramOf(p, deref);
        params.set(`${d.in}:${d.name}`, d);
      }
      const id = op.operationId || `${method}-${path}`.replace(/[^\w]+/g, "-");
      calls.push({
        id,
        method,
        path,
        event,
        name: op.summary || id,
        group: op.tags?.[0] || "Other",
        text: op.description || "",
        old: Boolean(op.deprecated),
        // which kinds of tokens may call it; none when anyone may
        tokens: op["x-credentials"] || (op.security?.length === 0 ? [] : ["user_pat"]),
        scopes: op["x-required-scope"] || [],
        params: [...params.values()],
        body: bodyOf(op, deref),
        answers: Object.entries(op.responses || {}).map(([code, answer]) => {
          const a = deref(answer);
          return { code, text: a.description || "", content: Object.entries(a.content || {}).map(([type, media]) => ({ type, media })) };
        }),
      });
    }
  };
  for (const [path, item] of Object.entries(spec.paths || {})) add(path, item, false);
  for (const [name, item] of Object.entries(spec.webhooks || {})) add(name, item, true);
  return calls;
}

// [[name, calls]], in the order the document lists its tags.
export function groupsOf(spec, calls) {
  const groups = new Map((spec.tags || []).map((t) => [t.name, []]));
  for (const c of calls) {
    if (!groups.has(c.group)) groups.set(c.group, []);
    groups.get(c.group).push(c);
  }
  return [...groups].filter(([, list]) => list.length);
}

// ---------- schemas, in words ----------

export function typeLabel(node, deref, depth = 0) {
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

// The limits of a value, each a few words with its codes in `backticks`.
export function limitsOf(node, deref) {
  const s = deref(node);
  const out = [];
  const choices = choicesOf(s, deref);
  if (choices.length) out.push(`${choices.length > 1 ? "One of" : "Only"} ${choices.map((v) => `\`${v}\``).join(", ")}`);
  if (s.default !== undefined) out.push(`Default \`${JSON.stringify(s.default)}\``);
  if (s.minimum !== undefined && s.maximum !== undefined) out.push(`${s.minimum} to ${s.maximum}`);
  else if (s.minimum !== undefined) out.push(`At least ${s.minimum}`);
  else if (s.maximum !== undefined) out.push(`At most ${s.maximum}`);
  if (s.minLength > 1) out.push(`At least ${s.minLength} characters`);
  if (s.maxLength !== undefined) out.push(`Up to ${s.maxLength} characters`);
  if (s.pattern) out.push(`Pattern \`${s.pattern}\``);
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

const anyKey = (schema, depth) => ({ name: "{key}", depth, schema, required: false, text: "Any key, one per entry." });

// The fields of an object, those of the objects in it after their parent with a greater depth.
export function fieldsOf(node, deref, depth = 0, seen = new Set()) {
  const s = deref(node);
  const rows = [];
  if (depth > 4) return rows;
  const props = s.properties || {};
  const required = new Set(s.required || []);
  for (const [name, p] of Object.entries(props)) {
    const ps = deref(p);
    rows.push({ name, depth, schema: p, required: required.has(name), text: ps.description || "" });
    const inner = objectSchema(p, deref);
    const tag = ps.$name || (ps.items && deref(ps.items).$name);
    if (!inner || (tag && seen.has(tag))) continue;
    const nextSeen = new Set(seen);
    if (tag) nextSeen.add(tag);
    if (inner.additional) {
      rows.push(anyKey(inner.additional, depth + 1));
      const deeper = objectSchema(inner.additional, deref);
      if (deeper?.properties) rows.push(...fieldsOf(deeper, deref, depth + 2, nextSeen));
    } else rows.push(...fieldsOf(inner, deref, depth + 1, nextSeen));
  }
  if (!Object.keys(props).length && s.additionalProperties && typeof s.additionalProperties === "object") rows.push(anyKey(s.additionalProperties, depth));
  return rows;
}

// ---------- examples ----------

export function exampleOf(node, deref, depth = 0) {
  const s = deref(node);
  if (depth > 6 || s.$circular) return null;
  if (s.example !== undefined) return s.example;
  if (Array.isArray(s.examples) && s.examples.length) return s.examples[0];
  if (s.const !== undefined) return s.const;
  if (s.default !== undefined) return s.default;
  if (s.enum) return s.enum[0];
  const variants = s.oneOf || s.anyOf;
  if (variants) return exampleOf(variants.map(deref).find((x) => x.type !== "null") || variants[0], deref, depth + 1);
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

export function mediaExample(media, deref, picked = "") {
  if (!media) return undefined;
  if (media.example !== undefined) return media.example;
  const examples = Object.values(media.examples || {}).map(deref);
  if (examples.length) return (examples.find((e) => e.summary === picked) || examples[0]).value;
  return media.schema ? exampleOf(media.schema, deref) : undefined;
}

// The example of an answer as text, for the values in the address: an export as csv answers csv.
export function answerExample(call, answer, values, deref) {
  const picks = call.params.filter((p) => p.choices.length && values[p.name]).map((p) => [p.name, values[p.name]]);
  for (const [name, value] of picks) {
    const picked = `${name}=${value}`;
    const hit =
      answer.content.find(({ media }) => Object.values(media.examples || {}).some((e) => deref(e).summary === picked)) ||
      answer.content.find(({ type }) => type.split("/")[1].split("+")[0] === value) ||
      answer.content.find(({ media }) => deref(media.schema).description?.includes(`(${picked})`));
    if (hit) return textOf(mediaExample(hit.media, deref, picked));
  }
  const first = answer.content[0];
  return first ? textOf(mediaExample(first.media, deref)) : "";
}

const textOf = (example) => (example === undefined || example === null ? "" : typeof example === "string" ? example : JSON.stringify(example, null, 2));

// ---------- the call itself ----------

const encode = (v) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// The parameters in the address: those in the path, then those of the query that are `shown`.
export const slotsOf = (call, shown) => [...call.params.filter((p) => p.in === "path"), ...call.params.filter((p) => p.in === "query" && shown.has(p.name))];

// The address with its values. One left out that must be there stays as {name}.
export function urlOf(call, shown, values) {
  const path = call.path.replace(/\{([^}]+)\}/g, (hole, name) => (values[name] ? encode(values[name]) : hole));
  const query = slotsOf(call, shown)
    .filter((p) => p.in === "query" && (values[p.name] || p.required))
    .map((p) => `${encode(p.name)}=${values[p.name] ? encode(values[p.name]) : `{${p.name}}`}`);
  return query.length ? `${path}?${query.join("&")}` : path;
}

const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

export function curlOf(call, { origin, url, body }) {
  const lines = [`curl${call.method === "get" ? "" : ` -X ${call.method.toUpperCase()}`} "${origin}${url}"`];
  if (call.tokens.length) lines.push('  -H "Authorization: Bearer $LOCODECK_TOKEN"');
  for (const p of call.params) if (p.in === "header" && p.required) lines.push(`  -H ${quote(`${p.name}: ${p.value}`)}`);
  if (call.body) {
    lines.push(`  -H "Content-Type: ${call.body.types[0]}"`);
    lines.push(call.body.json ? `  -d ${quote(body)}` : `  --data-binary @${call.body.types[0].startsWith("image/") ? "screenshot.png" : "file"}`);
  }
  return lines.join(" \\\n");
}
