// The tags in a text that stand as elements in a file of XML: Android's styling and the inline elements
// of XLIFF.

// The tags of a text that can be elements in XML, each start tag with the end tag that closes it in its
// turn, and one that is empty (<x/>) with itself. The rest are plain characters. `tags` are matches of a
// pattern whose groups are the slash of an end tag, the name, the attributes and the slash of an empty one.
export function pairTags(tags: RegExpExecArray[]): Map<RegExpExecArray, RegExpExecArray> {
  const pairs = new Map<RegExpExecArray, RegExpExecArray>();
  const open: RegExpExecArray[] = [];
  const waiting = new Map<string, number>();
  const count = (name: string, by: number) => waiting.set(name, (waiting.get(name) ?? 0) + by);
  for (const tag of tags) {
    const [, closing, name, attrs, alone] = tag;
    if (!closing) {
      if (alone) pairs.set(tag, tag);
      else {
        open.push(tag);
        count(name, 1);
      }
    } else if (!attrs && !alone && waiting.get(name)) {
      for (;;) {
        const last = open.pop()!;
        count(last[2], -1);
        if (last[2] !== name) continue;
        pairs.set(last, tag);
        break;
      }
    }
  }
  return pairs;
}

export const attributeNames = (attrs: string): string[] => [...attrs.matchAll(/([\w.:-]+)\s*=\s*(?:"[^"]*"|'[^']*')/g)].map((m) => m[1]);

// Whether no attribute of a tag is there twice, which XML does not take
export function attributesDiffer(attrs: string): boolean {
  const names = attributeNames(attrs);
  return new Set(names).size === names.length;
}

// ---------- XLIFF ----------

// The inline elements of XLIFF 1.2 stand in a text as they are written: Hi <x id="1"/>. <mrk> is not among
// them: translation tools put it around a sentence or a term, and it is no part of the app's text. This
// finds what looks like one and can stand in a file as it is: no prefix and no namespace, which the new
// file would not declare, and no & or < in a value.
export const INLINE = new Set(["g", "x", "bx", "ex", "bpt", "ept", "ph", "it", "sub"]);
const VALUE = ['"', "'"].map((quote) => `${quote}(?:[^${quote}<&]|&(?:amp|lt|gt|quot|apos|#\\d+|#x[\\da-fA-F]+);)*${quote}`).join("|");
const INLINE_TAG = new RegExp(`<(/?)(${[...INLINE].join("|")})((?:\\s+(?!xmlns\\b)(?:xml:)?[A-Za-z_][\\w.-]*\\s*=\\s*(?:${VALUE}))*)\\s*(/?)>`, "g");
// what tells an inline element from a tag of HTML
const hasId = (attrs: string) => attributeNames(attrs).includes("id");
// those that hold code of the app, where <sub>, which has no id in XLIFF, marks a text to translate
const CODE = new Set(["bpt", "ept", "ph", "it"]);

// The tags of a text that are inline elements, each closed in its turn. Others are plain characters.
export function inlineTags(text: string): RegExpExecArray[] {
  const found = ([...text.matchAll(INLINE_TAG)] as RegExpExecArray[]).filter((tag) => attributesDiffer(tag[3]));
  const pairs = pairTags(found);
  const elements = new Set<RegExpExecArray>();
  // the elements around a tag, the innermost last
  const around: { name: string; end: number }[] = [];
  for (const tag of found) {
    const end = pairs.get(tag);
    if (!end) continue;
    while (around.length && around[around.length - 1].end < tag.index) around.pop();
    const [, , name, attrs] = tag;
    const inCode = name === "sub" && CODE.has(around[around.length - 1]?.name);
    if (!inCode && !hasId(attrs)) continue;
    elements.add(tag).add(end);
    if (end !== tag) around.push({ name, end: end.index });
  }
  return found.filter((tag) => elements.has(tag));
}

// A text without those tags, for what looks at its words and its message syntax: in
// <x id="1" equiv-text="{{ name }}"/> the attributes are no words, and their braces no placeholders.
export function withoutInlineTags(text: string): string {
  if (!text.includes("<")) return text;
  let out = "";
  let at = 0;
  for (const tag of inlineTags(text)) {
    out += text.slice(at, tag.index);
    at = tag.index + tag[0].length;
  }
  return out + text.slice(at);
}
