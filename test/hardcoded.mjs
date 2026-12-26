// Finds texts that stand in the code of the dashboard instead of in public/locales/, and what is asked of
// the texts there. By hand: node test/hardcoded.mjs public/js/views/team.js
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse } from "acorn";

// Tags whose words are code, and attributes that somebody reads or hears.
const CODE = /<(code|pre|kbd|style|script)\b[^>]*>[\s\S]*?<\/\1>/g;
const SAID = /\s(aria-label|aria-description|aria-roledescription|placeholder|data-tip|title|alt|label)="([^"]*)"/g;
// Names that are the same in every language, and keys of the keyboard.
const NAMES = new Set(
  ("locodeck GitHub Google Polar Cloudflare Markdown OpenAPI ICU MCP API CLI REST SDK JSON YAML XML CSV TMX XLIFF ARB PO Android Flutter React Laravel Rails Xcode Excel Java Compose Windows macOS Linux " +
    "Escape Enter Tab Home End Backspace Delete Control Meta Shift Alt Bearer KB MB npm npx curl Claude Codex Cursor").split(" "),
);
const HOLE = "\u0000";
const words = (text) => text.replace(/&\w+;/g, " ").match(/\p{L}[\p{L}’'-]*/gu)?.filter((word) => word.length > 1 && !NAMES.has(word)) ?? [];
// a sentence or a label, and not a class, an address, a query or a name in code
const prose = (text) => /^\p{Lu}\p{Ll}+(?:[’'-]?\p{Ll}+)*(?:$|[\s.,:?!…])/u.test(text) || (/\p{Ll} \p{Ll}+ \p{Ll}/u.test(text) && !/[<{}=#;/]|--|\b(px|var)\b/.test(text));

const TEXTS = new Set(["t", "rich", "hasText"]);
const MARKUP = new Set(["html", "markup"]);

/** Reads a file of the dashboard: `found` are the texts in its code, { line, text }, and `asked` its calls of t() and rich(), { line, key, values }. */
export function readCode(source) {
  const found = [];
  const asked = [];
  const lineOf = (node) => node.loc.start.line;
  const markup = (node) => {
    const whole = node.quasi.quasis.map((part) => part.value.cooked).join(HOLE);
    if (/^\s*(?:hidden|checked|disabled|readonly|data-[\w-]+)\s*$/.test(whole)) return;
    const say = (text, index) => {
      if (words(text).length) found.push({ line: lineOf(node) + whole.slice(0, index).split("\n").length - 1, text: text.replaceAll(HOLE, "…").replace(/\s+/g, " ").trim() });
    };
    // what is set beside a tag, such as aria-current="page" on its own, is no text either
    const open = whole.replace(CODE, (code) => " ".repeat(code.length)).replace(/^[^<>]*$/, (part) => part.replace(/[\w-]+="[^"]*"/g, (set) => (/^(aria-label|data-tip|placeholder|title)=/.test(set) ? ` ${set}` : " ".repeat(set.length))));
    for (const m of open.matchAll(SAID)) say(m[2], m.index);
    for (const m of open.replace(SAID, (set) => " ".repeat(set.length)).replace(/<[^>]*>/g, (tag) => "\u0001".repeat(tag.length)).matchAll(/[^\u0001]+/g)) say(m[0], m.index);
  };
  const walk = (node, parent = null, by = "") => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach((child) => walk(child, parent, by));
    if (!node.type) return;
    if (/^(Import|ExportAll)/.test(node.type)) return;
    if (node.type === "CallExpression" && ["console", "complain", "fail"].includes(node.callee.object?.name ?? node.callee.name)) return;
    if (node.type === "TaggedTemplateExpression" && MARKUP.has(node.tag.name)) {
      markup(node);
      return walk(node.quasi.expressions, node);
    }
    if (node.type === "CallExpression" && TEXTS.has(node.callee.name)) {
      const [first, second] = node.arguments;
      const keys = first?.type === "ConditionalExpression" ? [first.consequent, first.alternate] : [first];
      const plain = second?.type === "ObjectExpression" && second.properties.every((p) => p.type === "Property" && !p.computed);
      const values = second ? (plain ? second.properties.map((p) => p.key.name ?? p.key.value) : null) : [];
      for (const key of keys) if (key?.type === "Literal") asked.push({ line: lineOf(node), key: key.value, values, rich: node.callee.name === "rich" });
      if (first?.type === "ConditionalExpression") walk(first.test, first);
      return walk(second, node);
    }
    const compared = parent?.type === "BinaryExpression" || parent?.type === "SwitchCase" || (by === "key" && parent?.type === "Property") || (by === "property" && parent?.type === "MemberExpression");
    const text = node.type === "Literal" && typeof node.value === "string" ? node.value : node.type === "TemplateLiteral" ? node.quasis.map((part) => part.value.cooked).join(HOLE) : null;
    if (text !== null && !compared && prose(text) && words(text).length) found.push({ line: lineOf(node), text: text.replaceAll(HOLE, "…") });
    for (const [name, child] of Object.entries(node)) if (name !== "loc") walk(child, node, name);
  };
  walk(parse(source, { ecmaVersion: "latest", sourceType: "module", locations: true }));
  return { found, asked };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  for (const file of process.argv.slice(2)) for (const { line, text } of readCode(readFileSync(file, "utf8")).found) console.log(`${file}:${line}: ${text}`);
}
