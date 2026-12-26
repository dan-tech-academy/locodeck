// Reads the pages in site/ (site/README.md says what they may hold) into blocks the templates lay out.
// It knows only the Markdown those pages use and throws on anything else, so a page can never show
// markup nobody meant. It needs neither a browser nor the Worker, and the tests run it over every page.

export type Block =
  | { type: "heading"; level: 2 | 3; id: string; inline: string }
  | { type: "text"; inline: string }
  | { type: "note"; inline: string }
  | { type: "list"; ordered: boolean; start: number; items: string[] }
  | { type: "code"; lang: string; code: string }
  | { type: "table"; head: string[]; rows: string[][] };

export type Section = { id: string; title: string; blocks: Block[] };

export type Source = {
  meta: Record<string, string>;
  // the Markdown below the front matter, as it was written
  body: string;
  // the first paragraph, which answers the page's question
  lead: string;
  // what stands between the lead and the first `##`
  intro: Block[];
  sections: Section[];
};

export type Question = { question: string; answer: Block[] };

const FENCE = /^```(\S*)$/;
const HEADING = /^(#{1,6}) +(.+?) *$/;
const ITEM = /^(?:-|(\d{1,3})\.) +(.+)$/;
const DIVIDER = /^\|(?: *:?-+:? *\|)+$/;

// "Pull every language" is #pull-every-language
export const slugOf = (title: string): string =>
  plain(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// The front matter and the Markdown below it: all that menus and lists need of a page.
export function parseFront(source: string): Pick<Source, "meta" | "body"> {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(source);
  if (!front) throw new Error("The page has no front matter");
  const meta: Record<string, string> = {};
  for (const line of front[1].split("\n")) {
    const at = line.indexOf(": ");
    if (at < 1) throw new Error(`Front matter line without a value: ${line}`);
    meta[line.slice(0, at)] = line.slice(at + 2).trim();
  }
  return { meta, body: source.slice(front[0].length).trim() };
}

/** `places` are the ids of the headings, for a page in another language than the one its links are written in. */
export function parseText(body: string, places?: string[]): Omit<Source, "meta" | "body"> {
  const [first, ...rest] = parseBlocks(body, places);
  if (first?.type !== "text") throw new Error("The page has to start with its lead paragraph");

  const intro: Block[] = [];
  const sections: Section[] = [];
  for (const block of rest) {
    if (block.type === "heading" && block.level === 2) sections.push({ id: block.id, title: block.inline, blocks: [] });
    else (sections.at(-1)?.blocks ?? intro).push(block);
  }
  return { lead: first.inline, intro, sections };
}

export function parsePage(source: string): Source {
  const { meta, body } = parseFront(source);
  return { meta, body, ...parseText(body) };
}

export function parseBlocks(markdown: string, places?: string[]): Block[] {
  const lines = markdown.split("\n");
  const blocks: Block[] = [];
  const ids = new Set<string>();
  let headings = 0;
  const idOf = (title: string) => {
    const place = places?.[headings++];
    if (place) return place;
    const slug = slugOf(title) || "section";
    let id = slug;
    for (let n = 2; ids.has(id); n++) id = `${slug}-${n}`;
    ids.add(id);
    return id;
  };

  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const end = lines.indexOf("```", i + 1);
      if (end === -1) throw new Error(`Code block never ends: ${lines[i + 1] ?? ""}`);
      if (!fence[1]) throw new Error(`Code block without a language: ${lines[i + 1] ?? ""}`);
      blocks.push({ type: "code", lang: fence[1], code: lines.slice(i + 1, end).join("\n") });
      i = end + 1;
      continue;
    }
    if (/^\s/.test(line)) throw new Error(`Indented line: ${line}`);
    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1].length;
      if (level !== 2 && level !== 3) throw new Error(`Only ## and ### headings are allowed: ${line}`);
      blocks.push({ type: "heading", level, id: idOf(heading[2]), inline: checked(heading[2]) });
      i++;
      continue;
    }
    if (line.startsWith("|")) {
      const rows: string[] = [];
      while (lines[i]?.startsWith("|")) rows.push(lines[i++]);
      if (rows.length < 3 || !DIVIDER.test(rows[1])) throw new Error(`Table without a head and rows: ${line}`);
      const [head, , ...cells] = rows.map(cellsOf);
      if (cells.some((row) => row.length !== head.length)) throw new Error(`Table row with another number of cells: ${line}`);
      blocks.push({ type: "table", head, rows: cells });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const ordered = item[1] !== undefined;
      const items: string[] = [];
      while (i < lines.length) {
        const next = ITEM.exec(lines[i]);
        if (next && (next[1] !== undefined) === ordered) items.push(next[2]);
        // a long item may go on in the next line, indented
        else if (/^ {2,}\S/.test(lines[i]) && !ITEM.test(lines[i].trim()) && !lines[i].includes("```")) items.push(`${items.pop()} ${lines[i].trim()}`);
        else break;
        i++;
      }
      blocks.push({ type: "list", ordered, start: Number(item[1] ?? 1), items: items.map(checked) });
      continue;
    }
    const quoted = line.startsWith(">");
    const text: string[] = [];
    while (i < lines.length && lines[i].trim() && lines[i].startsWith(">") === quoted && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !ITEM.test(lines[i]) && !lines[i].startsWith("|")) {
      text.push(lines[i++].replace(/^> ?/, "").trim());
    }
    blocks.push({ type: quoted ? "note" : "text", inline: checked(text.join(" ")) });
  }
  return blocks;
}

// The cells of a table line. A bar inside `code` or behind a backslash belongs to its cell.
function cellsOf(line: string): string[] {
  const cells = [""];
  let code = false;
  const inner = line.trim().replace(/^\||\|$/g, "");
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "`") code = !code;
    if (inner[i] === "\\" && inner[i + 1] === "|") cells[cells.length - 1] += inner[++i];
    else if (inner[i] === "|" && !code) cells.push("");
    else cells[cells.length - 1] += inner[i];
  }
  return cells.map((cell) => checked(cell.trim()));
}

// ---------- the text of a line: words, `code` and links ----------

export type Piece = { type: "text"; text: string } | { type: "code"; text: string } | { type: "link"; href: string; label: Piece[] };

const PIECE = /(`+)(.+?)\1(?!`)|\[((?:`[^`]*`|[^\]`])+)\]\(([^()\s]+)\)/g;

export function pieces(inline: string): Piece[] {
  const out: Piece[] = [];
  let from = 0;
  for (const m of inline.matchAll(PIECE)) {
    if (m.index > from) out.push({ type: "text", text: inline.slice(from, m.index) });
    // `` `code` `` shows a backtick itself, with a space on both sides
    if (m[1]) out.push({ type: "code", text: m[1].length > 1 ? m[2].trim() : m[2] });
    else out.push({ type: "link", href: m[4], label: pieces(m[3]) });
    from = m.index + m[0].length;
  }
  if (from < inline.length) out.push({ type: "text", text: inline.slice(from) });
  return out;
}

const FORBIDDEN: [RegExp, string][] = [
  [/<[a-z/!]/i, "HTML"],
  [/\*\*|__/, "Bold"],
  [/(^|[\s(])[*_](?=\S)[^*_]*[*_](?=[\s).,:;?]|$)/, "Italics"],
  [/`/, "A backtick without its pair"],
  [/\]\(/, "A broken link"],
];

// The same text, once nothing in it is markup that site/README.md leaves out.
function checked(inline: string): string {
  const check = (parts: Piece[]) => {
    for (const [i, piece] of parts.entries()) {
      if (piece.type === "link") check(piece.label);
      if (piece.type !== "text") continue;
      if (piece.text.endsWith("!") && parts[i + 1]?.type === "link") throw new Error(`An image is not allowed: ${inline}`);
      for (const [found, what] of FORBIDDEN) if (found.test(piece.text)) throw new Error(`${what} is not allowed: ${inline}`);
    }
  };
  check(pieces(inline));
  return inline;
}

// The words alone, for titles, structured data and search results.
export const plain = (inline: string): string => pieces(inline).map((p) => (p.type === "link" ? p.label.map((l) => (l.type === "link" ? "" : l.text)).join("") : p.text)).join("");

// ---------- what a template asks of a page ----------

// The section of questions, read as pairs, and the sections without it.
export function questionsOf(sections: Section[]): { questions: Question[]; rest: Section[] } {
  const asked = sections.find((s) => s.id === "questions");
  const questions: Question[] = [];
  for (const block of asked?.blocks ?? []) {
    if (block.type === "heading") questions.push({ question: block.inline, answer: [] });
    else if (questions.length) questions.at(-1)?.answer.push(block);
    else throw new Error("## Questions has to start with a ### question");
  }
  return { questions, rest: sections.filter((s) => s !== asked) };
}

/** Blocks as the Markdown they were read from. */
export function toMarkdown(blocks: Block[]): string {
  // a bar inside `code` belongs to its cell as it is
  const cell = (inline: string) => inline.split(/(`+[^`]*`+)/).map((part, i) => (i % 2 ? part : part.replace(/\|/g, "\\|"))).join("");
  const line = (cells: string[]) => `|${cells.map((inline) => (inline ? ` ${cell(inline)} |` : " |")).join("")}`;
  return blocks
    .map((block) => {
      switch (block.type) {
        case "heading":
          return `${"#".repeat(block.level)} ${block.inline}`;
        case "text":
          return block.inline;
        case "note":
          return `> ${block.inline}`;
        case "list":
          return block.items.map((item, i) => `${block.ordered ? `${block.start + i}.` : "-"} ${item}`).join("\n");
        case "code":
          return `\`\`\`${block.lang}\n${block.code}\n\`\`\``;
        case "table":
          return [line(block.head), `|${block.head.map(() => "---|").join("")}`, ...block.rows.map(line)].join("\n");
      }
    })
    .join("\n\n");
}

// A block as the plain text a structured answer holds.
export function textOf(block: Block): string {
  switch (block.type) {
    case "code":
      return block.code;
    case "list":
      return block.items.map(plain).join("; ");
    case "table":
      return block.rows.map((row) => row.map(plain).join(": ")).join("; ");
    default:
      return plain(block.inline);
  }
}

// How long the page takes to read, in whole minutes. Code is read slower than words, line by line.
export function minutesOf(source: Omit<Source, "meta" | "body">): number {
  let words = plain(source.lead).split(/\s+/).length;
  let lines = 0;
  for (const block of [...source.intro, ...source.sections.flatMap((s) => s.blocks)]) {
    if (block.type === "code") lines += block.code.split("\n").length;
    else words += textOf(block).split(/\s+/).length;
  }
  return Math.max(1, Math.round(words / 220 + lines / 40));
}

// The page's Markdown with every link written as `linkTo` has it: to a page here, or to a place of this one.
export function withLinks(body: string, linkTo: (href: string) => string): string {
  let fenced = false;
  return body
    .split("\n")
    .map((line) => {
      if (line.startsWith("```")) fenced = !fenced;
      return fenced ? line : line.replace(PIECE, (all, ticks, _code, label, href) => (ticks || !/^[/#]/.test(href) ? all : `[${label}](${linkTo(href)})`));
    })
    .join("\n");
}
