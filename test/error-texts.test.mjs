// What the API and the checks say to people (public/locales/errors/): each sentence that the Worker makes is
// there in every language, and the dashboard finds it by its English. The sentences are read from the code of
// the Worker, so one that is new, or that says something else now, fails here with its place.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { parse } from "acorn";
import { textsOf } from "./speak.mjs";
import { BASE, LANGUAGES } from "../public/js/languages.js";
import { COUNTS, inOwnWords, loadSentences, said as inWords, sentenceFinder } from "../public/js/errors.js";
import { messageParts, useTexts } from "../public/js/i18n.js";

const WORKER = new URL("../worker/", import.meta.url);
// No sentence of these gets to the dashboard: what agents read, and pages that have texts of their own.
const NOT_READ = /^(mcp|openapi|cli-dist|pages\/|delivery\/serve)/;

// ---------- names, and what they stand for ----------

const isFunction = (node) => /^(Arrow)?Function/.test(node?.type);
const childrenOf = (node) => Object.entries(node).flatMap(([name, it]) => (name === "inside" ? [] : it)).filter((it) => typeof it?.type === "string");

// In a scope a name has { values } that it can be, { fn, at } where it is a parameter, { from, name } where it is
// imported, and `field` where it is taken out of one of these: ({ paused = "…" }).
const modules = new Map();
const scopeOf = new WeakMap();
const callsOf = new Map();

function bind(pattern, scope, entry) {
  if (pattern.type === "Identifier") scope.names.set(pattern.name, entry);
  else if (pattern.type === "AssignmentPattern") bind(pattern.left, scope, { ...entry, or: pattern.right });
  else if (pattern.type === "ObjectPattern" && !entry.field) for (const it of pattern.properties) bind(it.value ?? it.argument, scope, it.value ? { ...entry, or: null, field: it.key.name } : {});
  else for (const it of pattern.elements ?? pattern.properties ?? [pattern.argument]) if (it) bind(it.value ?? it, scope, {});
}

function look(node, scope, inside) {
  scopeOf.set(node, scope);
  const { module, names } = scope;
  module.nodes.push(node);
  node.inside = inside;
  if (node.type === "ImportDeclaration") {
    const from = new URL(node.source.value, new URL(module.file, WORKER)).href.slice(WORKER.href.length);
    for (const it of node.specifiers) names.set(it.local.name, { from, name: it.imported?.name });
    return;
  }
  if (node.type === "FunctionDeclaration") names.set(node.id.name, { values: [node] });
  if (node.type === "VariableDeclarator") bind(node.id, scope, { values: node.init ? [node.init] : [] });
  const inner = isFunction(node) || /Statement$|^CatchClause$/.test(node.type) ? { up: scope, module, names: new Map() } : scope;
  if (isFunction(node)) node.params.forEach((param, at) => bind(param, inner, { fn: node, at }));
  for (const child of childrenOf(node)) look(child, inner, node);
}

function entryOf(name, scope) {
  for (let at = scope; at; at = at.up) {
    const entry = at.names.get(name);
    if (entry) return !entry.from ? entry : modules.has(entry.from) ? entryOf(entry.name, modules.get(entry.from).scope) : {};
  }
  return {};
}

function functionOf(node) {
  if (isFunction(node)) return node;
  const { values, field } = node.type === "Identifier" ? entryOf(node.name, scopeOf.get(node)) : {};
  return !field && values?.length === 1 && isFunction(values[0]) ? values[0] : null;
}

for (const file of readdirSync(WORKER, { recursive: true }).map((name) => name.replaceAll("\\", "/"))) {
  if (!file.endsWith(".ts") || NOT_READ.test(file)) continue;
  // Only the types are taken out, and "constructor(public code: string)" is more than that.
  const source = readFileSync(new URL(file, WORKER), "utf8").replace(/\b(?:public|private) (?=\w+\??:)/g, (it) => " ".repeat(it.length));
  const module = { file, nodes: [], source: stripTypeScriptTypes(source) };
  module.scope = { module, names: new Map() };
  modules.set(file, module);
  look(parse(module.source, { ecmaVersion: "latest", sourceType: "module", locations: true }), module.scope, null);
}
for (const { nodes } of modules.values()) {
  for (const node of nodes) {
    if (node.type === "AssignmentExpression" && node.left.type === "Identifier" && /^(\?\?|\|\|)?=$/.test(node.operator)) entryOf(node.left.name, scopeOf.get(node)).values?.push(node.right);
    const fn = node.type === "CallExpression" && functionOf(node.callee);
    if (fn) callsOf.set(fn, [...(callsOf.get(fn) ?? []), node]);
  }
}

// ---------- the sentences of an expression ----------

// What only the types say: the words that an expression can be.
const WORDS = {
  "billing.ts": { interval: ["month", "year"], paid: ["month", "year"] },
  "icu.ts": { "b.kind[0].toUpperCase()": ["Plural", "Select", "Selectordinal"], "b.kind.slice(1)": [""] },
  "qa.ts": { kind: ["form", "case"] },
  // the two that takesLanguages() says no to
  "team.ts": { permission: ["view", "manage"] },
};
// These names say what a caller sent or what somebody typed, whatever a call has in their place.
const THEIRS = new Set(["field", "key", "name", "namespace", "path", "slug", "tag"]);

// A sentence is a list of its words and of holes: { hole: "count" } where a number with separators stands,
// { hole: "sentence" } where another sentence does and { hole: "value" } for the rest.
const hole = (kind = "value") => [[{ hole: kind }]];
const joined = (lists) => lists.reduce((all, list) => all.flatMap((one) => list.map((next) => [...one, ...next])), [[]]);
const isText = (node) => (node.type === "Literal" ? typeof node.value === "string" : node.type === "TemplateLiteral" || (/^(Binary|Conditional|Logical)Expression$/.test(node.type) && childrenOf(node).some(isText)));

function returnsOf(fn) {
  const inside = (node) => (node.type === "ReturnStatement" ? (node.argument ? [node.argument] : []) : isFunction(node) ? [] : childrenOf(node).flatMap(inside));
  return fn.body.type === "BlockStatement" ? inside(fn.body) : [fn.body];
}

// `given` has the call that a function is looked at for, so that its parameters are those of this call.
function say(node, given = new Map(), depth = 0) {
  if (depth > 30) return hole();
  const { module } = scopeOf.get(node);
  const words = WORDS[module.file]?.[module.source.slice(node.start, node.end)];
  const found = words ? words.map((it) => [it]) : expand(node, given, (it, calls = given) => say(it, calls, depth + 1));
  const all = new Map();
  for (const sentence of found) {
    const parts = [];
    for (const part of sentence) {
      if (typeof part === "string" && typeof parts.at(-1) === "string") parts.push(parts.pop() + part);
      else if (part !== "" || sentence.length === 1) parts.push(part);
    }
    all.set(JSON.stringify(parts), parts);
  }
  return [...all.values()];
}

function expand(node, given, again) {
  switch (node.type) {
    case "Literal":
      return node.value === null ? [] : [[String(node.value)]];
    case "TemplateLiteral":
      return joined(node.quasis.flatMap(({ value }, i) => [[[value.cooked]], ...(node.expressions[i] ? [again(node.expressions[i])] : [])]));
    case "BinaryExpression":
      return node.operator === "+" && isText(node) ? joined([again(node.left), again(node.right)]) : hole();
    case "ConditionalExpression":
      return [...again(node.consequent), ...again(node.alternate)];
    case "LogicalExpression": {
      const right = again(node.right);
      return node.operator === "&&" ? right : [...again(node.left), ...right.filter(([only]) => only !== "")];
    }
    case "ChainExpression":
      return again(node.expression);
    case "Identifier":
      return node.name === "undefined" ? [] : THEIRS.has(node.name) ? hole() : named(entryOf(node.name, scopeOf.get(node)), given, again);
    case "MemberExpression":
      return fieldOf(node.object, node.computed ? null : node.property.name, again);
    case "CallExpression":
      return called(node, given, again);
    default:
      return hole();
  }
}

function named({ values, fn, at, field, or }, given, again) {
  if (values) return values.length && !values.some(isFunction) ? values.flatMap((it) => (field ? fieldOf(it, field, again) : again(it))) : hole();
  const calls = given.has(fn) ? [given.get(fn)] : (callsOf.get(fn) ?? []).map((call) => ({ args: call.arguments, given: new Map() }));
  if (!calls.length) return hole();
  return calls.flatMap(({ args, given: outer }) => {
    const arg = args[at];
    if (arg && !field) return again(arg, outer);
    if (arg && arg.type !== "ObjectExpression") return fieldOf(arg, field, again);
    const own = arg?.properties.find((it) => it.key?.name === field);
    return own ? again(own.value, outer) : or ? again(or) : [];
  });
}

// Fields that say the same wherever they are read, by the folders of those that write them: who reads a format,
// and what a finding says beside its sentence.
const EVERYWHERE = { platform: /^(formats|mobile)\//, note: /^qa\// };
const writtenAs = (name) => [...modules.values()].filter(({ file }) => EVERYWHERE[name].test(file)).flatMap(({ nodes }) => nodes.filter((it) => it.type === "Property" && it.key.name === name && it.inside.type === "ObjectExpression").map((it) => it.value));

// `name` is null for list[which], which can be any of the list.
function fieldOf(object, name, again) {
  if (Object.hasOwn(EVERYWHERE, name)) return writtenAs(name).flatMap((it) => again(it, new Map()));
  if (name === "detail") return hole("sentence");
  if (name === "message") {
    // the error of a function that makes one
    const fn = object.type === "CallExpression" && functionOf(object.callee);
    const [made] = fn ? returnsOf(fn) : [];
    return made ? again(made.arguments[2], new Map([[fn, { args: object.arguments, given: new Map() }]])) : hole("sentence");
  }
  const list = object.type === "Identifier" ? entryOf(object.name, scopeOf.get(object)).values?.[0] : object;
  const values = list?.type === "ObjectExpression" ? list.properties.filter((it) => it.value && (name === null || it.key.name === name)).map((it) => it.value) : [];
  return values.some(isText) ? values.flatMap((it) => again(it)) : hole();
}

function called({ callee, arguments: args }, given, again) {
  const method = callee.type === "MemberExpression" ? callee.property.name : null;
  if (method === "toLocaleString") return hole("count");
  if (method === "join") {
    // "a and b", and "a and b and c" where nothing else is said for more than two
    const by = args.length ? again(args[0]).filter(([it]) => /\p{L}/u.test(it)) : [];
    const some = (n) => joined(Array.from({ length: 2 * n - 1 }, (_, i) => (i % 2 ? by : hole())));
    if (by.length) return [...(args[0].type === "Literal" ? some(3) : hole()), ...some(2)];
  }
  // what is said of "data", said of the other file
  if (method === "replace" && args[0].regex?.pattern === "^data") return again(args[1]).map((it) => [...it, " ", { hole: "sentence" }]);
  const fn = functionOf(callee);
  return fn ? returnsOf(fn).flatMap((it) => again(it, new Map(given).set(fn, { args, given }))) : hole();
}

// ---------- where the Worker says something ----------

// The functions and classes that take a sentence, and which argument it is
const TAKES = { err: 2, ApiError: 2, PolarStatusError: 1, Unfit: 0, TooLate: 0, NoAnswer: 0 };
// Why a string of a file is left out is written as what the string does: "is a list", "has no text".
const REASON = /^(is|has|lacks|needs|uses|takes|names|counts|differs|mixes|belongs|prints|stands) /;
const IN_FILES = /^(formats|mobile|memory|delivery)\/|^routes\/memory/;

function isWithin(node, name) {
  for (let at = node; at; at = at.inside) if (at.id?.name === name) return true;
  return false;
}

function isSaid(node, file) {
  const { inside } = node;
  if (!inside) return false;
  if (/^(Call|New)Expression$/.test(inside.type) && inside.callee !== node) {
    if (inside.arguments[TAKES[inside.callee.name]] === node || (file === "proofread.ts" && inside.callee.name === "Error")) return true;
  }
  if (inside.type === "Property" && inside.value === node) {
    // the findings of the checks, but not those of qaPair, which decide what AI may store and which nobody reads
    if (inside.key.name === "detail" && /^qa/.test(file)) return !isWithin(node, "qaPair");
    // an answer that no function makes: json({ error: { code, message } })
    if (inside.key.name === "message" && inside.inside.inside.key?.name === "error") return true;
  }
  // why a delivery stands still
  if (file === "delivery/publish.ts" && inside.type === "VariableDeclarator" && inside.id.name === "says") return true;
  const words = node.type === "TemplateLiteral" ? node.quasis[0].value.cooked : node.type === "Literal" ? node.value : null;
  return typeof words === "string" && REASON.test(words) && IN_FILES.test(file);
}

function functionAround(node) {
  for (let at = node.inside; at; at = at.inside) if (isFunction(at)) return at;
  return null;
}

// Sentences that nobody gets, though the code reads as if they could be.
const NEVER = [
  [/unlimited/, "a plan refuses only what it has a limit for"],
  [/can (translate|review) in this project, and this takes the right to translate|can review .* right to review|can edit .* right to (translate|review|edit)|can manage this project/, "nobody is refused what they may do"],
  [/can only view this project, but not in/, "a list of languages goes with a right to write only"],
  [/can edit this project, but not add/, "who can edit can add"],
  [/^(Your account|The account that owns this project) .* (Sign-ups|New sign-in requests) are paused/, "those count for the whole instance"],
  [/has (1|no) line breaks?, the base text \1 /, "the two differ"],
  [/^… and … changed .* written … and … and …$|^… and … and … changed .* written … and …$/, "there are as many before as after"],
];
const shown = (sentence) => sentence.map((part) => (typeof part === "string" ? part : "…")).join("");

// Where the code hands on a sentence that is made, and looked at, somewhere else.
const HANDED_ON = {
  "auth.ts": ["gone"],
  "formats/apple-xliff.ts": ["why", "unit.why"],
  "formats/nested.ts": ['reasons.get(key) ?? "is a group of other strings in the file"'],
  "formats/stringsdict.ts": ['why ?? "is no plural"'],
  "formats/table.ts": ["why"],
  "mobile/android.ts": ['reasons.get(id) ?? "is not for translation in the file"'],
  "qa.ts": ["detail"],
  "qa/markup.ts": ["detail"],
  "qa/syntax.ts": ["fault"],
};

const said = [];
const unread = [];
for (const { file, nodes, source } of modules.values()) {
  for (const node of nodes) {
    if (!isSaid(node, file) || (file === "util.ts" && isWithin(node, "err"))) continue;
    const place = `worker/${file}:${node.loc.start.line}`;
    const written = source.slice(node.start, node.end);
    // a function that makes an error for others is looked at for each of its calls
    const around = functionAround(node);
    const calls = callsOf.get(around) ?? [];
    const all = calls.length ? calls.flatMap((call) => say(node, new Map([[around, { args: call.arguments, given: new Map() }]]))) : say(node);
    for (const sentence of all) {
      if (sentence.some((part) => typeof part === "string")) {
        if (!NEVER.some(([never]) => never.test(shown(sentence)))) said.push({ place, sentence });
      } else if (sentence[0].hole !== "sentence" && !HANDED_ON[file]?.includes(written)) unread.push(`${place} ${written}`);
    }
  }
}

// ---------- the texts ----------

const english = textsOf("errors", BASE);
const others = Object.keys(LANGUAGES).filter((tag) => tag !== BASE);
const find = sentenceFinder(english);
// each hole gets a sign that stands nowhere else, by which it is known again
const HOLE = /[\ue000-\uf8ff]/g;
const signOf = (i) => String.fromCharCode(0xe000 + i);
const marked = (sentence) => sentence.map((part, i) => (typeof part === "string" ? part : signOf(i))).join("");
// What stands in a place of a text though the Worker writes it: names, and the words of a file or a request.
// {field} and {format} take one such word, whichever it is, and {list} some of them.
const isCode = (name, value) => name === "list" || (/^(field|format)$/.test(name) && !/\s/.test(value));
const AS_WRITTEN = /\b(?:i18next|Rails|Android|Compose|Flutter|gettext|iOS|Xcode|default|TRUE|FALSE|msgstr|utf-(?:8|16le|16be)|[A-Z]+(?:_[A-Z]+)+)\b|\b(?:nplurals|plural)=/g;

// What is wrong with the text that `words` finds, where `sentence` says what stands in its holes.
function faultOf(words, sentence) {
  const found = find(words);
  if (!found) return `no text of public/locales/errors/en.json is made like "${words.replace(HOLE, "…")}"`;
  used.add(found.key);
  for (const [name, value] of Object.entries(found.values)) {
    const holes = (value.match(HOLE) ?? []).map((sign) => sentence[sign.charCodeAt(0) - 0xe000].hole);
    const place = `{${name}} of ${found.key}`;
    if (name === "why" || name === "rest") {
      const fault = /^[\ue000-\uf8ff]$/.test(value) ? null : faultOf(name === "rest" ? `data ${value}` : value, sentence);
      if (fault) return fault;
    } else if (holes.includes("sentence")) return `${place} takes a sentence, which only {why} and {rest} do`;
    else if (holes.includes("count") && !(COUNTS.has(name) && value.length === 1)) return `${place} takes a number, and COUNTS of public/js/errors.js does not have it`;
    else if (!isCode(name, value) && /\p{L}/u.test(value.replace(AS_WRITTEN, "").replace(HOLE, ""))) return `${place} takes "${value.replace(HOLE, "…")}", which stays English`;
  }
  return null;
}
const used = new Set();

test("the Worker says nothing that this test cannot read", () => {
  assert.deepEqual(unread, [], "Make the sentence a plain text, or say in HANDED_ON where it comes from");
});

test("every sentence of the Worker has a text of its own", () => {
  const wrong = said.flatMap(({ place, sentence }) => {
    const fault = faultOf(marked(sentence), sentence);
    return fault ? [`${place} "${shown(sentence)}": ${fault}`] : [];
  });
  assert.deepEqual([...new Set(wrong)], []);
});

test("a text of public/locales/errors/ is one that the Worker still says", () => {
  assert.deepEqual(Object.keys(english).filter((key) => !used.has(key)), []);
});

test("what somebody typed does not lead to another text", () => {
  // names with what texts and patterns are made of, and numbers as the server writes them
  const NAMES = ["it's {here} <b>100%</b>", '$& "(a+)" \\ [b]:', "Text is missing"];
  const wrong = said.flatMap(({ place, sentence }) => {
    const { key } = find(marked(sentence)) ?? {};
    const others = NAMES.map((name) => sentence.map((part, i) => (typeof part === "string" ? part : part.hole === "count" ? "12,345" : part.hole === "sentence" ? signOf(i) : name)).join("")).filter((words) => find(words)?.key !== key);
    return others.map((words) => `${place} "${words}": ${find(words)?.key}, not ${key}`);
  });
  assert.deepEqual([...new Set(wrong)], []);
});

test("the numbers of a sentence, and what is said of a file, read well in every language", () => {
  for (const tag of others) {
    const own = textsOf("errors", tag);
    // {rest} takes the first word off again
    for (const [key, text] of Object.entries(english)) if (text.startsWith("data ")) assert.match(own[key], /^data /, `${key} in ${tag}`);
  }
  const names = new Set(Object.values(english).flatMap((text) => messageParts(text).map((part) => part.name)));
  assert.deepEqual([...COUNTS].filter((name) => !names.has(name)), [], "COUNTS of public/js/errors.js has names that no text has");
});

// The page in `language`, with the files of public/locales/errors/ behind fetch().
async function onPage(it, language) {
  it.mock.method(globalThis, "fetch", async (path) => Response.json(textsOf(...path.match(/^\/locales\/(\w+)\/([\w-]+)\.json$/).slice(1))));
  useTexts(language, {});
}

const IN_VIETNAMESE = {
  "Project not found": "Không tìm thấy project",
  // the longer one of two that begin alike
  "Invalid field: ignored (true or false)": "Trường không hợp lệ: ignored (true hoặc false)",
  "Machine translation is paused until 00:00 UTC: this instance's daily limit of 400,000 characters is used up.": "Dịch bằng AI tạm dừng đến 00:00 UTC: bản locodeck này đã dùng hết 400.000 ký tự của hôm nay.",
  "This change would add 1 word, but the account that owns this project stores 20,000 of the 20,000 words its Free plan allows. Upgrade the plan, or delete or shorten translations to make room; reading, exporting and deleting still work.":
    "Thay đổi này thêm 1 từ, nhưng tài khoản sở hữu project này đang lưu 20.000 trong 20.000 từ mà gói Free cho phép. Hãy nâng cấp gói, hoặc xóa hay rút ngắn bớt bản dịch. Vẫn xem, xuất và xóa được.",
  // what somebody typed stays as it is, also where it looks like a place, a tag or a number
  "Key '{count} <b>items</b>' already exists in namespace '1,000'": "Đã có key '{count} <b>items</b>' trong namespace '1,000'",
  "checks must be an object such as { \"missing_number\": \"off\" }": "checks phải là một object, ví dụ { \"missing_number\": \"off\" }",
  // a sentence in a sentence
  "items[3]: Text of 'cart.total': Plural block for 'n' must include an 'other' case": "items[3]: Nội dung của 'cart.total': Khối plural của 'n' phải có dạng 'other'",
  "source, the file of the base language, is not valid JSON (line 12)": "source, file của ngôn ngữ gốc, không phải là JSON hợp lệ (dòng 12)",
  "Ends with \"?\", which this language writes \"؟\" in the form \"few\"": "Kết thúc bằng \"?\", ngôn ngữ này viết là \"؟\" ở dạng \"few\"",
  "{count} is missing in the form \"one\", which stands for 1, 21, 31 and more": "Thiếu {count} ở dạng \"one\", dạng này dùng cho 1, 21, 31 và các số khác",
  "has {{name}}, which i18next has no place for": "có {{name}}, i18next không hỗ trợ",
  "Something that nobody has translated": "Something that nobody has translated",
};

// First, as a file that came is not asked for again.
test("a page that cannot load them says them in English, and asks again for the next one", async (it) => {
  const fresh = await import("../public/js/errors.js?without-its-texts");
  it.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }));
  useTexts("vi", {});
  assert.equal(await fresh.inOwnWords("Project not found"), "Project not found");
  await onPage(it, "vi");
  assert.equal(await fresh.inOwnWords("Project not found"), "Không tìm thấy project");
});

test("a page in Vietnamese says them in Vietnamese", async (it) => {
  await onPage(it, "vi");
  assert.equal(inWords("Project not found"), "Project not found", "nothing is loaded yet");
  for (const [sentence, own] of Object.entries(IN_VIETNAMESE)) assert.equal(await inOwnWords(sentence), own);
  // a view loads them once and says a list of them
  await loadSentences();
  assert.deepEqual(["is a list", "has no text"].map(inWords), ["là một danh sách", "không có nội dung"]);
  assert.equal(inWords(undefined), undefined);
});

test("a page in English says them as they came", async (it) => {
  await onPage(it, BASE);
  for (const sentence of Object.keys(IN_VIETNAMESE)) assert.equal(await inOwnWords(sentence), sentence);
  assert.equal(fetch.mock.callCount(), 0);
});
