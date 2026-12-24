// The files read and written anew (worker/formats.ts): nested JSON, PO and XLIFF. What each keeps, what
// it leaves out by name, and that a file written here gives the same texts back. Runs without a server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { flattenJson, parseEntries, serializeEntries, unflattenJson } from "../worker/formats.ts";

const byKey = (list, value) => Object.fromEntries(list.map((item) => [item.key, item[value]]));

// What an import takes from a file: into the base language of the project when `base` is set.
function read(format, data, { base = false } = {}) {
  const file = parseEntries(format, data, base);
  return { ...file, texts: byKey(file.entries, "text"), reasons: byKey(file.unread, "reason") };
}
const write = (format, texts, sources = Object.create(null)) =>
  serializeEntries(format, Object.entries(texts).map(([key, text]) => ({ key, text, source: sources[key], ns: "default" })), "vi", "en").body;

function inTime(what, work) {
  const from = performance.now();
  work();
  const took = Math.round(performance.now() - from);
  assert.ok(took < 3000, `${what} took ${took} ms`);
}

// ---------- nested JSON ----------

test("nested JSON: a key that begins another one keeps its place, and the longer one stands beside it", () => {
  const nested = (keys) => JSON.parse(serializeEntries("json", keys.map((key) => ({ key, text: key.toUpperCase() })), "en").body);
  const cases = [
    [["nav", "nav.map"], { nav: "NAV", "nav.map": "NAV.MAP" }],
    [["a.b", "a.b.c", "a.d"], { a: { b: "A.B", "b.c": "A.B.C", d: "A.D" } }],
    // one that is there three times over, and one whose own beginning is no key
    [["nav", "nav.map", "nav.map.zoom", "nav.top.left"], { nav: "NAV", "nav.map": "NAV.MAP", "nav.map.zoom": "NAV.MAP.ZOOM", "nav.top.left": "NAV.TOP.LEFT" }],
    [["a.b", "a.c"], { a: { b: "A.B", c: "A.C" } }],
    // no key begins another here: the names only look alike
    [["nav", "navy.map"], { nav: "NAV", navy: { map: "NAVY.MAP" } }],
  ];
  for (const [keys, expected] of cases) {
    for (const order of [keys, [...keys].reverse()]) {
      assert.deepEqual(nested(order), expected);
      assert.deepEqual(flattenJson(nested(order)).map((e) => e.key).sort(), [...keys].sort());
    }
  }
});

test("nested JSON: keys with odd dots and names of Object.prototype come back as they are", () => {
  const keys = [".a", "a.", "a..b", "..", ".a.b", "__proto__", "__proto__.x", "constructor.name", "x.__proto__.y", "1.2", "1"];
  for (const order of [keys, [...keys].reverse()]) {
    const file = JSON.stringify(unflattenJson(order.map((key) => ({ key, text: `text of ${key}` }))));
    assert.deepEqual(byKey(flattenJson(JSON.parse(file)), "text"), Object.fromEntries(keys.map((key) => [key, `text of ${key}`])));
  }
  assert.equal({}.x, undefined);
});

test("keys with names of Object.prototype are written and read like any other", () => {
  const texts = JSON.parse('{"__proto__": "P", "constructor": "C", "toString": "S", "hasOwnProperty": "H", "a": "A"}');
  for (const format of ["json", "flat-json", "csv", "po", "xliff"]) {
    const { entries } = parseEntries(format, write(format, texts));
    assert.deepEqual(entries.map((e) => [e.key, e.text]), Object.entries(texts), format);
  }
  assert.deepEqual(Object.keys(Object.prototype), []);
});

// ---------- PO ----------

test("PO: a fuzzy entry is left out and named, and its flag ends with it", () => {
  const { texts, reasons, has } = read(
    "po",
    `# the header is often fuzzy
#, fuzzy
msgid ""
msgstr ""
"Language: vi\\n"

#, fuzzy
msgid "a"
msgstr "A?"

msgid "b"
msgstr "B"
#: src/main.c:1
#, python-format, fuzzy
#| msgid "c before"
msgid "c"
msgstr "C?"
#, c-format
msgid "d"
msgstr "D"
#, fuzzy

msgctxt "menu"
msgid "e"
msgstr "E?"
msgid "f"
msgstr "F"

#, fuzzy
#~ msgid "gone"
#~ msgstr "Gone"

msgid "g"
msgstr "G"
#. not a flag: fuzzy
#, no-fuzzy
msgid "h"
msgstr "H"
`,
  );
  assert.deepEqual(texts, { b: "B", d: "D", f: "F", g: "G", h: "H" });
  assert.deepEqual(reasons, { a: "is marked fuzzy", c: "is marked fuzzy", "menu␄e": "is marked fuzzy" });
  assert.ok(has("a") && has("b") && !has("gone"));
});

test("PO: a fuzzy plural is left out like any fuzzy entry, others are refused", () => {
  const plural = 'msgid "n file"\nmsgid_plural "n files"\nmsgstr[0] "x"\nmsgstr[1] "y"\n';
  assert.deepEqual(read("po", `#, fuzzy, c-format\n${plural}\nmsgid "a"\nmsgstr "A"\n`).reasons, { "n file": "is marked fuzzy" });
  assert.throws(() => read("po", `msgctxt "menu"\n${plural}`), /plural entries are not supported \(1: "menu␄n file"\)/);
});

test("PO: the context is part of the key and is written back", () => {
  const file = `msgid ""
msgstr ""
"Content-Type: text/plain; charset=UTF-8\\n"
"Language: vi\\n"

msgid "Open"
msgstr "Mở"

msgctxt "door \\"A\\""
msgid "Open"
msgstr "Đang mở"

msgctxt ""
msgid "Open"
msgstr "Trống"

msgctxt "only a context"
msgid ""
msgstr "Không có msgid"
`;
  const { texts, reasons, has } = read("po", file);
  // a project of an earlier version has the entry of a context under its msgid alone
  const menu = read("po", 'msgctxt "menu"\nmsgid "Close"\nmsgstr "Đóng"\n#, fuzzy\nmsgctxt "menu"\nmsgid "Quit"\nmsgstr "Thoát?"\n');
  assert.deepEqual(["menu␄Close", "Close", "Quit", "Open"].map(menu.has), [true, true, true, false]);
  assert.ok(has("Open") && !has("door"));
  assert.deepEqual(texts, { Open: "Mở", 'door "A"␄Open': "Đang mở", "␄Open": "Trống", "only a context␄": "Không có msgid" });
  assert.deepEqual(reasons, {});
  assert.equal(write("po", texts), file);
});

test("PO: a context over several lines, tabs between the words, and lines without a blank one between", () => {
  const { texts } = read("po", 'msgctxt ""\n"tool"\n"bar"\nmsgid ""\n"Sa"\n"ve"\nmsgstr "Lư"\n"u"\nmsgctxt\t"x"\nmsgid\t"Save"\nmsgstr\t"L"\r\nmsgid "z"\r\nmsgstr "Z"');
  assert.deepEqual(texts, { "toolbar␄Save": "Lưu", "x␄Save": "L", z: "Z" });
});

// ---------- XLIFF ----------

const xliff = (units) => `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">
  <file source-language="en" target-language="vi" datatype="plaintext" original="app">
    <body>
${units}
    </body>
  </file>
</xliff>
`;
const target = (content) => xliff(`<trans-unit id="a"><source>x</source><target>${content}</target></trans-unit>`);
const textOf = (content) => read("xliff", target(content)).texts.a;
// what stands in the <target> of the file written for a text
const targetOf = (text) => /<target>([\s\S]*)<\/target>/.exec(write("xliff", { a: text }))[1];

test("XLIFF: CDATA and characters named by number are read as their text, once", () => {
  assert.equal(textOf("<![CDATA[x < y & z]]>"), "x < y & z");
  assert.equal(textOf("a <![CDATA[<b>&lt;&amp;&#233;</b>]]> &amp; c"), "a <b>&lt;&amp;&#233;</b> & c");
  assert.equal(textOf("<![CDATA[a]]]]><![CDATA[>b</target>]]>"), "a]]>b</target>");
  assert.equal(textOf("caf&#233; caf&#xE9; &#x1F68C;"), "café café 🚌");
  assert.equal(textOf("&amp;lt; &#38;lt; &amp;#233; &lt;&gt;&quot;&apos;"), "&lt; &lt; &#233; <>\"'");
  // no character of XML, and an entity that nothing defines
  assert.equal(textOf("&#0; &#xD800; &#x110000; &nbsp; R&D"), "&#0; &#xD800; &#x110000; &nbsp; R&D");
  assert.equal(textOf("a<!-- <x id='1'/> -->b<?pi?>"), "ab");
});

test("XLIFF: inline elements stay as they are written, and are written back as elements", () => {
  const contents = [
    'Hi <x id="1"/> there <g id="2">b</g>',
    '<x id="INTERPOLATION" equiv-text="{{ a &lt; b &amp;&amp; c }}"/> &lt;b&gt;bold&lt;/b&gt;',
    "<bx id='1' ctype=\"x > y\"/>caf&#233;<ex id='1'/>",
    '<bpt id="1">&lt;b&gt;</bpt>fat<ept id="1">&lt;/b&gt;</ept>',
    '<ph id="1">&lt;img alt="<sub>A bus</sub>"&gt;</ph><it id="2" pos="open">{0}</it>',
    '<g id="1">a<g id="2"><x\n  id="3" /></g></g>',
    // a tag as text beside the same one as an element
    '&lt;g id="1"&gt; <g id="1">b</g> &lt;x <x id="1"/>',
  ];
  for (const content of contents) {
    const text = textOf(content);
    assert.equal(textOf(targetOf(text)), text);
    // the file is the same but for the ways to write one character
    const plain = (s) => s.replace(/&#233;/g, "é").replace(/&quot;/g, '"');
    assert.equal(plain(targetOf(text)), plain(content));
  }
  assert.equal(textOf(contents[0]), contents[0]);
  // the marks of a translation tool are no part of the text, but what they stand around is
  assert.equal(textOf('<mrk mtype="seg" mid="1">Hi <x id="1"/>.</mrk> <mrk mtype="protected">Two</mrk >'), 'Hi <x id="1"/>. Two');
  assert.equal(textOf(contents[3]), '<bpt id="1"><b></bpt>fat<ept id="1"></b></ept>');
  // plain characters that read like a whole element become one in the file, and the text stays the same
  assert.equal(textOf('&lt;x id="1"/&gt;'), '<x id="1"/>');
  assert.equal(targetOf('<x id="1"/>'), '<x id="1"/>');
});

test("XLIFF: a tag of a text that is no inline element is written as text", () => {
  const plain = [
    "<b>bold</b>",
    "a < b",
    'an <x id="1"> alone',
    "<g>no id</g>",
    "H<sub>2</sub>O",
    '<mrk mtype="seg" mid="1">One.</mrk>',
    '</g><g id="1">',
    '<x id="1" id="2"/>',
    '<x id="1" title="a & b"/>',
    '<x id="1" title="a < b"/>',
    "<x id=1/>",
    // a prefix or a namespace that the new file does not declare
    '<x id="1" okp:kind="y"/>',
    '<x id="1" xmlns="urn:y"/>',
    '<xs id="1"/>',
  ];
  for (const text of plain) {
    assert.doesNotMatch(targetOf(text), /</, text);
    assert.equal(textOf(targetOf(text)), text);
  }
  // each closed in its turn: what crosses is text
  assert.equal(targetOf('<g id="1">a<it id="2">b</g>c</it>'), '<g id="1">a&lt;it id=&quot;2&quot;&gt;b</g>c&lt;/it&gt;');
  assert.equal(targetOf('<g id="1"><g>a</g></g>'), '<g id="1">&lt;g&gt;a&lt;/g&gt;</g>');
  assert.equal(targetOf('<ph id="1"><sub>a</sub>'), "&lt;ph id=&quot;1&quot;&gt;&lt;sub&gt;a&lt;/sub&gt;");
});

test("XLIFF: a unit without a target is left out and named, except in the base language", () => {
  const file = xliff(`
      <trans-unit id="done"><source>Done</source><target>Xong</target></trans-unit>
      <trans-unit id="open"><source>Open <x id="1"/></source><note>a <b>note</b></note></trans-unit>
      <trans-unit id="hint"><source>Hint</source><alt-trans><target>Gợi ý?</target></alt-trans></trans-unit>
      <trans-unit id="empty"><source>Empty</source><target></target></trans-unit>
      <trans-unit id="closed"><source>Closed</source><target state="new" /></trans-unit>
      <group><trans-unit id="alone"/></group>`);
  const vi = read("xliff", file);
  assert.deepEqual(vi.texts, { done: "Xong", empty: "", closed: "" });
  assert.deepEqual(vi.reasons, { open: "has no <target>", hint: "has no <target>", alone: "has no <target>" });
  assert.ok(vi.has("open") && vi.has("done") && !vi.has("other"));

  const en = read("xliff", file, { base: true });
  assert.deepEqual(en.texts, { done: "Xong", open: 'Open <x id="1"/>', hint: "Hint", empty: "", closed: "" });
  assert.deepEqual(en.reasons, { alone: "has no <target>" });
});

test("XLIFF: another version is refused by its name, whatever the file holds", () => {
  const two = (attributes, name = "xliff") => `<?xml version="1.0"?>\n<!-- made by a tool --><${name} ${attributes}><file id="f"><unit id="a"><segment><source>x</source></segment></unit></file></${name}>`;
  for (const [attributes, version, name] of [
    ['version="2.0" xmlns="urn:oasis:names:tc:xliff:document:2.0" srcLang="en"', "2.0"],
    ["srcLang='en' version='2.1'", "2.1"],
    ['xmlns="urn:oasis:names:tc:xliff:document:2.2"', "2.2"],
    ['xmlns:x="urn:oasis:names:tc:xliff:document:2.0" version="2.0"', "2.0", "x:xliff"],
  ]) {
    assert.throws(
      () => read("xliff", two(attributes, name)),
      (e) => e.status === 400 && e.code === "validation" && e.message.includes(`XLIFF ${version}`) && /only (XLIFF )?1\.2 is read/.test(e.message),
      attributes,
    );
  }
  // an older one and a file without units are read
  assert.deepEqual(read("xliff", '<xliff version="1.1"><trans-unit id="a"><target>x</target></trans-unit></xliff>').texts, { a: "x" });
  assert.deepEqual(read("xliff", xliff("")).texts, {});
});

test("XLIFF: a file that is no XML names its line", () => {
  assert.throws(() => read("xliff", "not xml at all"), /not valid XLIFF/);
  assert.throws(() => read("xliff", xliff('<trans-unit id="a"><target>cut').replace(/<\/[\s\S]*$/, "")), /not valid XML \(line \d+\)/);
  assert.throws(() => read("xliff", target('<g id="1">open')), /not valid XML \(line \d+\)/);
});

test("PO: a line that is broken is refused, and not taken for an empty text, which clears a translation", () => {
  const file = (line) => `msgid "a"\nmsgstr "x"\n\nmsgid "b"\n${line}\n`;
  for (const line of ['msgstr "He said "hi""', 'msgstr "cut off', "msgstr", 'msgstr "x" y', "nothing of the kind"]) {
    assert.throws(() => read("po", file(line)), (e) => e.status === 400 && /line 5/.test(e.message), line);
  }
  assert.deepEqual(read("po", file('msgstr ""')).texts, { a: "x", b: "" });
});

test("large and hostile files are read and written in a moment", () => {
  const texts = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`key.${i}`, `Text ${i} <g id="1">with</g> <x id="2"/> & <b>more</b> ${" ".repeat(60)}`]));
  inTime("XLIFF", () => assert.deepEqual(read("xliff", write("xliff", texts)).texts, texts));
  inTime("PO", () => assert.deepEqual(read("po", write("po", texts)).texts, texts));
  inTime("JSON", () => assert.deepEqual(byKey(flattenJson(JSON.parse(write("json", texts))), "text"), texts));

  // long runs that a careless pattern looks at again and again
  const long = 200_000;
  const refused = (data) => assert.throws(() => read("xliff", data), { status: 400 });
  inTime("open comments", () => refused(target("<!--".repeat(long))));
  inTime("an open tag", () => refused(`<xliff><${"a".repeat(long)}`));
  inTime("open tags", () => refused(`<xliff>${"<a ".repeat(long)}`));
  inTime("open quotes", () => refused(`<xliff>${'<a b="'.repeat(long)}`));
  inTime("attributes", () => refused(`<xliff ${"a".repeat(long)}></xliff>`));
  inTime("ampersands", () => read("xliff", target("&amp;".repeat(long) + "&".repeat(long))));
  inTime("elements in elements", () => read("xliff", `<xliff>${"<a>".repeat(long)}${"</a>".repeat(long)}</xliff>`));
  for (const [what, text] of Object.entries({
    "open elements": '<g id="1">'.repeat(long / 4),
    "closed elements": "</g>".repeat(long),
    "elements in turn": '<g id="1">'.repeat(long / 4) + "</g>".repeat(long / 4),
    spaces: `<x ${" ".repeat(long)}`,
    names: `<x ${"a".repeat(long)}`,
  })) {
    inTime(what, () => assert.equal(textOf(targetOf(text)), text));
  }
  inTime("groups in groups", () => {
    const deep = `${'{"a":'.repeat(long)}"x"${"}".repeat(long)}`;
    for (const format of ["json", "flat-json"]) assert.throws(() => parseEntries(format, deep), { status: 400 });
    // as the import gets it when the file is not in quotes
    assert.throws(() => flattenJson(JSON.parse(deep)), { status: 400 });
  });
  inTime("fuzzy flags", () => read("po", "#, fuzzy\n".repeat(long)));
});
