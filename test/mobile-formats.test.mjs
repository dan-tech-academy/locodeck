// The files of phone apps (worker/mobile): what is read from them, and that writing the project's
// texts back changes nothing else in them. Runs without a server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatIcu, extractVars } from "../worker/icu.ts";
import { readMobileFile, writeMobileFile } from "../worker/mobile/index.ts";
import { qaPair } from "../worker/qa.ts";

const reasonsOf = (list) => Object.fromEntries(list.map((item) => [item.key, item.reason]));

function read(format, data, language = "en") {
  const file = readMobileFile(format, data, language);
  return { ...file, texts: Object.fromEntries(file.entries.map((e) => [e.key, e.text])), reasons: reasonsOf(file.unread) };
}

// Writes a project given as { language: { key: text } } into a file. `source` is the app's file of the
// base language.
function write(format, data, project, languages = ["en"], base = "en", source = null) {
  const strings = new Map();
  for (const [language, texts] of Object.entries(project)) {
    for (const [key, text] of Object.entries(texts)) strings.set(key, { ...strings.get(key), ...(text ? { [language]: text } : {}) });
  }
  const file = writeMobileFile(format, data, strings, languages, base, source);
  return { ...file, reasons: reasonsOf(file.leftOut) };
}

// The lines that differ between two files, as "- old" and "+ new".
function changes(before, after) {
  const [a, b] = [before.split("\n"), after.split("\n")];
  const same = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) same[i][j] = a[i] === b[j] ? same[i + 1][j + 1] + 1 : Math.max(same[i + 1][j], same[i][j + 1]);
  }
  const out = [];
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (i < a.length && j < b.length && a[i] === b[j]) [i, j] = [i + 1, j + 1];
    else if (i < a.length && (j === b.length || same[i + 1][j] >= same[i][j + 1])) out.push(`- ${a[i++].trim()}`);
    else out.push(`+ ${b[j++].trim()}`);
  }
  return out;
}

// ---------- Android ----------

const ANDROID = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE resources [
  <!ENTITY brand "Loco &amp; Deck">
]>
<!-- Texts of the app -->
<resources xmlns:tools="http://schemas.android.com/tools" xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2">

    <string name="app_name" translatable="false">Locodeck</string>
    <string name="title">@string/app_name</string>
    <!-- greets the person -->
    <string name="hello" tools:ignore="X">Hello, <b>%1$s</b>!
        It\\'s   \\"you\\"</string>
    <string name='quoted'>"  keep   this  "</string>
    <string name="brand">&brand; &#169; 2026</string>
    <string name="html">You have &lt;b>%d&lt;/b> new</string>
    <string name="link"><![CDATA[Go to <a href=\\"https://a.b/?x=1&y=2\\">the site</a>]]></string>
    <string name="marked">Hi <xliff:g id="name" example="Bob">%1$s</xliff:g>, bye</string>
    <string name="codes">A\\u00A0B \\@home \\# 5 # \\\\ \\n end</string>
    <string name="empty"/>
    <string name="tablet_tip" product="tablet">Tap the tablet</string>

    <!-- shown under the list -->
    <plurals name="files">
        <!-- one -->
        <item quantity="one">%d file, no. #1</item>
        <item quantity="other">%d files</item>
    </plurals>
    <string-array name="days">
        <item>Mon</item>
        <item>Tue</item>
    </string-array>
    <string-array name="mixed"><item>One</item><item>@string/two</item></string-array>
    <color name="red">#f00</color>
</resources>
`;

test("Android: reads what the app shows", () => {
  const { texts, reasons, has } = read("android-xml", ANDROID);
  assert.deepEqual(texts, {
    hello: "Hello, <b>%1$s</b>! It's \"you\"",
    quoted: "  keep   this  ",
    brand: "Loco & Deck © 2026",
    html: "You have &lt;b>%d&lt;/b> new",
    link: 'Go to &lt;a href="https://a.b/?x=1&y=2">the site&lt;/a>',
    marked: "Hi %1$s, bye",
    codes: "A\u00a0B @home # 5 # \\ \n end",
    empty: "",
    files: "{count, plural, one {%d file, no. '#'1} other {%d files}}",
    "days[0]": "Mon",
    "days[1]": "Tue",
  });
  assert.deepEqual(reasons, { tablet_tip: "differs by product", mixed: "mixes texts with references to other strings" });
  // what the file has in some other form is not missing from it
  assert.ok(["hello", "app_name", "title", "tablet_tip", "days[1]", "mixed[0]"].every(has));
  assert.ok(!["gone", "days[7]", "red"].some(has));
});

test("Android: the file's own texts leave it as it is, and a changed one changes alone", () => {
  const { texts } = read("android-xml", ANDROID);
  const same = write("android-xml", ANDROID, { en: texts });
  assert.equal(same.data, ANDROID);
  assert.deepEqual(same.leftOut, []);

  const { data } = write("android-xml", ANDROID, {
    en: {
      ...texts,
      hello: "Hi <b>%1$s</b>, that's <i>odd & new",
      link: 'See &lt;a href="x">it&lt;/a>',
      files: "You have {count, plural, one {# file} few {# filesy} other {# files}}",
      "days[1]": "@Tuesday",
      "days[2]": "Wed",
      empty: " two  spaces ",
    },
  });
  assert.deepEqual(changes(ANDROID, data), [
    '- <string name="hello" tools:ignore="X">Hello, <b>%1$s</b>!',
    `- It\\'s   \\"you\\"</string>`,
    `+ <string name="hello" tools:ignore="X">Hi <b>%1$s</b>, that\\'s &lt;i&gt;odd &amp; new</string>`,
    `- <string name="link"><![CDATA[Go to <a href=\\"https://a.b/?x=1&y=2\\">the site</a>]]></string>`,
    '+ <string name="link"><![CDATA[See <a href=\\"x\\">it</a>]]></string>',
    '- <string name="empty"/>',
    '+ <string name="empty">\\u0020two\\u0020 spaces\\u0020</string>',
    '- <item quantity="one">%d file, no. #1</item>',
    '- <item quantity="other">%d files</item>',
    '+ <item quantity="one">You have %d file</item>',
    '+ <item quantity="few">You have %d filesy</item>',
    '+ <item quantity="other">You have %d files</item>',
    "- <item>Tue</item>",
    "+ <item>\\@Tuesday</item>",
    "+ <item>Wed</item>",
  ]);
  assert.equal(read("android-xml", data).texts.empty, " two  spaces ");
});

test("Android: a new file reads back as the same texts", () => {
  const { texts } = read("android-xml", ANDROID);
  delete texts.empty;
  const file = write("android-xml", null, { en: texts });
  assert.deepEqual(read("android-xml", file.data).texts, texts);
  assert.equal(file.total, 10);
  assert.ok(file.data.startsWith('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="hello">'));
  assert.equal(write("android-xml", "<resources/>", { en: { a: "x" } }).data, '<resources>\n    <string name="a">x</string>\n</resources>');
});

test("Android: a file of another language gains and loses strings, that of the base language only gains", () => {
  const vi = `<resources>
    <!-- greets -->
    <string name="hello">Chào</string>
    <!-- gone from the code -->
    <string name="old">Cũ</string>

    <!-- both -->
    <string name="old_a">A</string>
    <string name="keep">Giữ</string>
</resources>
`;
  const project = {
    en: { hello: "Hello", keep: "Keep", new_one: "New", count: "{count, plural, one {# day} other {# days}}" },
    vi: { hello: "Chào", keep: "Giữ", new_one: "Mới", count: "{count, plural, other {# ngày}}" },
  };
  const en = '<resources><string name="hello">Hello</string><string name="keep">Keep</string></resources>';
  const { data } = write("android-xml", vi, project, ["vi"], "en", en);
  assert.deepEqual(changes(vi, data), [
    "- <!-- gone from the code -->",
    '- <string name="old">Cũ</string>',
    // the comment above it is about the next one too
    '- <string name="old_a">A</string>',
    '+ <string name="new_one">Mới</string>',
    '+ <plurals name="count">',
    '+ <item quantity="other">%d ngày</item>',
    "+ </plurals>",
  ]);
  const base = write("android-xml", vi, { vi: { hello: "Chào" } }, ["vi"], "vi");
  assert.equal(base.data, vi, "the code needs the strings its own file has");
});

test("Android: names the texts it has no place for and keeps what the file has", () => {
  const file = '<resources>\n    <string name="size">Big</string>\n    <string name="fixed" translatable="false">F</string>\n</resources>\n';
  const { data, reasons, total } = write(
    "android-xml",
    file,
    {
      en: { size: "Big", "home.title": "Home", "bad name": "x", who: "{who, select, he {He} other {They}}", n: "{n, plural, =0 {none} other {#}}", "l[0]": "a", "l[1]": "b" },
      vi: { size: "{n, plural, other {#}}", "home.title": "Nhà", "bad name": "x", who: "{who, select, other {Họ}}", n: "{n, plural, =0 {không} other {#}}", "l[0]": "a", orphan: "Lạ", fixed: "F" },
    },
    ["vi"],
  );
  assert.deepEqual(changes(file, data), ['+ <string name="home.title">Nhà</string>']);
  assert.equal(total, 1);
  assert.deepEqual(reasons, {
    size: "is a plural or a select, and one text in the file",
    "bad name": "is no name that Android takes",
    who: "has a select, which Android has no place for",
    n: "has a case for =0, which Android has no place for",
    l: "has no text for item 1, and a list is written whole",
    orphan: "has no text in en, which Android needs",
    fixed: "is not for translation in the file",
  });
});

test("Android: a text with several unnumbered placeholders is marked, or the app does not build", () => {
  const { data } = write("android-xml", '<resources>\n    <string name="a">x</string>\n</resources>\n', {
    en: { a: "%s of %s", b: "%1$s of %2$s", c: "%d%% of %s", d: "%d%%" },
  });
  const line = (name) => data.split("\n").find((l) => l.includes(`name="${name}"`)).trim();
  assert.equal(line("a"), '<string formatted="false" name="a">%s of %s</string>');
  assert.equal(line("b"), '<string name="b">%1$s of %2$s</string>');
  assert.equal(line("c"), '<string name="c" formatted="false">%d%% of %s</string>');
  assert.equal(line("d"), '<string name="d">%d%%</string>');
});

test("Android: a broken file is refused with the line", () => {
  assert.throws(() => read("android-xml", "<resources>\n<string name='a'>x</strin>\n</resources>"), /not valid XML \(line 2\)/);
  assert.throws(() => read("android-xml", "<resources>\n<string name='a'>x"), /not valid XML/);
  assert.throws(() => read("android-xml", "<html></html>"), /no <resources>/);
  assert.throws(() => read("android-xml", ""), /no <resources>/);
});

// ---------- iOS ----------

const IOS = `/* Title of the first screen */
"title" = "Say \\"hi\\"";

// two lines
'n/a' = "line\\none \\U00e9 \\101";
plain.key = word; // said twice
"%@ items" = "%1$@ of %2$ld";
"short";
"nested" = ( a, "b;", { c = d; } );

/* the last one */
"done" = "Done" ;`;

test("iOS strings: reads every form the system reads", () => {
  const { texts, reasons, has } = read("ios-strings", IOS);
  assert.deepEqual(texts, {
    title: 'Say "hi"',
    "n/a": "line\none é A",
    "plain.key": "word",
    "%@ items": "%1$@ of %2$ld",
    short: "short",
    done: "Done",
  });
  assert.deepEqual(reasons, { nested: "is not plain text" });
  assert.ok(has("nested") && has("title") && !has("other"));
  assert.throws(() => read("ios-strings", '"a" = "b"\n"c" = "d";'), /valid \.strings file \(line 2\)/);
  assert.throws(() => read("ios-strings", '<?xml version="1.0"?><plist/>'), /property list/);
});

test("iOS strings: only what differs changes", () => {
  const { texts } = read("ios-strings", IOS);
  assert.equal(write("ios-strings", IOS, { en: texts }).data, IOS);

  const { data, reasons } = write("ios-strings", IOS, {
    en: { ...texts, title: 'A \\ "b"\n\u0001', short: "Long", more: "More", n: "{n, plural, other {#}}" },
  });
  assert.equal(
    data,
    IOS.replace('"Say \\"hi\\""', '"A \\\\ \\"b\\"\\n\\U0001"').replace('"short";', '"short" = "Long";') + '\n"more" = "More";\n',
  );
  assert.equal(read("ios-strings", data).texts.title, 'A \\ "b"\n\u0001');
  assert.deepEqual(reasons, { n: "is a plural or a select, which a .strings file has no place for" });

  // a comment goes with its string, unless more strings follow under it
  const vi = write("ios-strings", IOS, { vi: { title: "Chào" } }, ["vi"], "en", '"title" = "Hi";');
  assert.equal(vi.data, '/* Title of the first screen */\n"title" = "Chào";\n\n// two lines\n"nested" = ( a, "b;", { c = d; } );\n\n');
  assert.equal(write("ios-strings", null, { en: { "a b": "x" } }).data, '"a b" = "x";\n');
});

const unit = (value, state = "translated") => ({ stringUnit: { state, value } });

// JSON as Xcode writes it: a space on both sides of the colon, an empty line in an empty object.
function xcode(value, indent = "") {
  if (typeof value !== "object") return JSON.stringify(value);
  const inner = `${indent}  `;
  const members = Object.entries(value).map(([key, v]) => `${inner}${JSON.stringify(key)} : ${xcode(v, inner)}`);
  return `{\n${members.join(",\n")}\n${indent}}`;
}

const CATALOG = {
  sourceLanguage: "en",
  strings: {
    "": {},
    "%lld items": {
      comment: "How many",
      localizations: {
        en: { variations: { plural: { one: unit("%lld item #1"), other: unit("%lld items") } } },
        vi: unit("%lld mục", "needs_review"),
      },
    },
    "home.title": { extractionState: "manual", localizations: { en: unit("Home"), vi: unit("Home", "new"), "zh-Hans": unit("首页") } },
    "Not now / later": {},
    Locodeck: { shouldTranslate: false },
    tap: { localizations: { en: { variations: { device: { iphone: unit("Tap"), other: unit("Click") } } } } },
  },
  version: "1.0",
};

test("string catalogs: reads one language at a time", () => {
  const file = xcode(CATALOG);
  const en = read("xcstrings", file, "en");
  assert.deepEqual(en.texts, {
    "%lld items": "{count, plural, one {%lld item '#'1} other {%lld items}}",
    "home.title": "Home",
    "Not now / later": "Not now / later",
  });
  assert.deepEqual(en.reasons, { tap: "differs by device" });
  assert.ok(en.has("Locodeck") && en.has("tap") && !en.has("other"));
  // what Xcode marks as new is no translation yet
  assert.deepEqual(read("xcstrings", file, "vi").texts, { "%lld items": "%lld mục" });
  assert.deepEqual(read("xcstrings", file, "ZH_hans").texts, { "home.title": "首页" });
  assert.throws(() => read("xcstrings", "{}"), /no sourceLanguage/);
  assert.throws(() => read("xcstrings", '{\n"a": }'), /not valid JSON \(line 2\)/);
});

test("string catalogs: only what differs changes, in every language", () => {
  const file = xcode(CATALOG);
  const languages = ["en", "vi", "zh-Hans"];
  const texts = Object.fromEntries(languages.map((language) => [language, read("xcstrings", file, language).texts]));
  assert.equal(write("xcstrings", file, texts, languages).data, file);

  const changed = structuredClone(texts);
  changed.en["%lld items"] = "{count, plural, one {# thing} few {# few} other {# things}}";
  changed.en["about.title"] = "About";
  changed.vi = { "Not now / later": "Để sau", "home.title": "Nhà", "about.title": "Giới thiệu" };
  delete changed["zh-Hans"]["home.title"];
  const { data, leftOut } = write("xcstrings", file, changed, languages);

  const { "": empty, "%lld items": items, ...rest } = structuredClone(CATALOG.strings);
  items.localizations = { en: { variations: { plural: { few: unit("%lld few"), one: unit("%lld thing"), other: unit("%lld things") } } } };
  rest["home.title"].localizations = { en: unit("Home"), vi: unit("Nhà") };
  rest["Not now / later"] = { localizations: { vi: unit("Để sau") } };
  const about = { extractionState: "manual", localizations: { en: unit("About"), vi: unit("Giới thiệu") } };
  assert.equal(data, xcode({ ...CATALOG, strings: { "": empty, "%lld items": items, "about.title": about, ...rest } }));
  assert.deepEqual(leftOut, []);
});

test("string catalogs: a new one is laid out as Xcode does it", () => {
  const { data, reasons, total } = write(
    "xcstrings",
    null,
    { en: { b: "B", Hello: "Hello", a: "{n, plural, one {#} other {#}}", who: "{who, select, other {They}}" }, vi: { b: "Bê", who: "Họ" } },
    ["en", "vi"],
  );
  const strings = {
    a: { extractionState: "manual", localizations: { en: { variations: { plural: { one: unit("%lld"), other: unit("%lld") } } } } },
    b: { extractionState: "manual", localizations: { en: unit("B"), vi: unit("Bê") } },
    Hello: { extractionState: "manual" },
  };
  assert.equal(data, xcode({ sourceLanguage: "en", strings, version: "1.0" }));
  assert.equal(total, 4);
  assert.deepEqual(reasons, { who: "has a select, which iOS has no place for" });
  assert.equal(write("xcstrings", null, {}).data, xcode({ sourceLanguage: "en", strings: {}, version: "1.0" }));
});

// ---------- Flutter ----------

const ARB = `{
    "@@locale": "en",
    "hello": "Hello {name}",
    "@hello": {"description": "Greets", "placeholders": {"name": {}}},
    "10": "ten", "count": "{n, plural, =0{none} one{1 #} other{{n} #s}} #",
    "@count": {
        "placeholders": { "n": { "type": "int" } }
    },
    "who": "{who, select, he{He} other{They}}",
    "limit": 5
}
`;

test("Flutter: reads and writes the messages, and keeps what is said about them", () => {
  const { texts, reasons } = read("arb", ARB);
  assert.deepEqual(texts, {
    hello: "Hello {name}",
    10: "ten",
    count: "{n, plural, =0{none} one{1 '#'} other{{n} '#'s}} #",
    who: "{who, select, he{He} other{They}}",
  });
  assert.deepEqual(reasons, { limit: "is not a text" });
  assert.equal(write("arb", ARB, { en: texts }).data, ARB);

  const more = { ...texts, hello: "Hi {name}", total: "{x, plural, other {# or '#'}}", "home.title": "x", class: "x" };
  const file = write("arb", ARB, { en: more });
  assert.equal(file.data, ARB.replace("Hello {name}", "Hi {name}").replace('"limit": 5', '"limit": 5,\n    "total": "{x, plural, other {{x} or #}}"'));
  assert.deepEqual(file.reasons, { "home.title": "is no name that Flutter takes", class: "is no name that Flutter takes" });
});

test("Flutter: a string the project no longer has goes with its data", () => {
  const vi = write("arb", ARB, { en: { hello: "Hello" }, vi: { hello: "Chào {name}", 10: "mười" } }, ["vi"], "en", '{"hello": "Hello"}');
  assert.equal(
    vi.data,
    `{
    "@@locale": "en",
    "hello": "Chào {name}",
    "@hello": {"description": "Greets", "placeholders": {"name": {}}},
    "10": "mười",
    "limit": 5
}
`,
  );
  assert.equal(write("arb", null, { "pt-BR": { a: "Olá" } }, ["pt-BR"]).data, '{\n  "@@locale": "pt_BR",\n  "a": "Olá"\n}\n');
  assert.equal(write("arb", '{"a": "x"}', { vi: { b: "y" } }, ["vi"], "en", "{}").data, '{"b": "y"}');
});

// ---------- all of them ----------

test("a translation goes only when its string is gone, not when the project could not take it", () => {
  const xml = (...strings) => `<resources>\n${strings.map((s) => `    ${s}\n`).join("")}</resources>\n`;
  const string = (name, text, more = "") => `<string name="${name}"${more}>${text}</string>`;
  // the source has "tip" by product and a brace in "open", so the project has neither
  const en = xml(string("hi", "Hi"), string("tip", "Tap", ' product="tablet"'), string("open", "Type { to open"), '<string-array name="days"><item>@null</item><item>B</item></string-array>');
  const vi = xml(string("hi", "Chào"), string("tip", "Chạm"), string("open", "Mở"), '<string-array name="days"><item>A</item></string-array>', string("gone", "Cũ"));
  const project = { en: { hi: "Hi" }, vi: { hi: "Chào" } };
  assert.deepEqual(changes(vi, write("android-xml", vi, project, ["vi"], "en", en).data), ['- <string name="gone">Cũ</string>']);
  assert.equal(write("android-xml", vi, project, ["vi"]).data, vi, "without the source file nobody knows");
  assert.equal(write("android-xml", vi, project, ["vi"], "en", "\n").data, vi, "nor with a blank one");
  assert.deepEqual(changes(vi, write("android-xml", vi, { en: { hi: "Hi", tip: "Tap" }, vi: { hi: "Chào", tip: "" } }, ["vi"]).data), ['- <string name="tip">Chạm</string>']);
  assert.throws(() => write("android-xml", vi, project, ["vi"], "en", "<resources>\n<a"), /source, the file of the base language, is not valid XML \(line 2\)/);

  // translations that the project refuses stay, though it has their keys
  const arb = '{"hi": "Chào", "brace": "Dùng { để mở", "days": "{n, plural, one{ngày}}", "empty": "x"}';
  const keys = { hi: "Hi", brace: "Open", days: "Days", empty: "Empty" };
  assert.equal(write("arb", arb, { en: keys, vi: { hi: "Chào" } }, ["vi"], "en", "{}").data, arb.replace(', "empty": "x"', ""));
  const strings = '"hi" = "Chào";\n"brace" = "Mở {";\n';
  assert.equal(write("ios-strings", strings, { en: keys, vi: { hi: "Chào" } }, ["vi"], "en", "").data, strings);

  // a catalog has the source text beside the translation
  const catalog = xcode({
    sourceLanguage: "en",
    strings: {
      Open: { localizations: { vi: unit("Mở {") } },
      tap: { localizations: { en: { variations: { device: { other: unit("Tap") } } }, vi: unit("Chạm") } },
      hi: { localizations: { vi: unit("Chào") } },
    },
    version: "1.0",
  });
  const cleared = JSON.parse(write("xcstrings", catalog, { en: { Open: "Open", hi: "hi" } }, ["en", "vi"]).data).strings;
  assert.deepEqual([cleared.Open, cleared.tap.localizations.vi, cleared.hi], [{ localizations: { vi: unit("Mở {") } }, unit("Chạm"), {}]);
});

test("a string that goes takes nothing else on its line along", () => {
  const project = { en: { a: "x", b: "x" }, vi: { b: "2" } };
  assert.equal(write("ios-strings", '"a" = "1"; /* A */ "b" = "2"; /* B */', project, ["vi"]).data, ' /* A */ "b" = "2"; /* B */');
  assert.equal(
    write("android-xml", '<resources>\n  <string name="a">1</string> <!-- A --> <string name="b">2</string> <!-- B -->\n</resources>', project, ["vi"]).data,
    '<resources>\n   <!-- A --> <string name="b">2</string> <!-- B -->\n</resources>',
  );
  assert.equal(write("ios-strings", '"a" = "1"; /* A */ // x\n"b" = "2";', project, ["vi"]).data, ' /* A */ // x\n"b" = "2";');
  assert.equal(write("ios-strings", '"a" = "1"; /* A */\n"b" = "2";', project, ["vi"]).data, '"b" = "2";');
});

test("an Android list and a string can share a name", () => {
  const file = '<resources>\n    <string name="days">Days</string>\n    <string-array name="days">\n        <item>Mon</item>\n        <item>Tue</item>\n    </string-array>\n</resources>\n';
  const { texts, unread, has } = read("android-xml", file);
  assert.deepEqual([texts, unread], [{ days: "Days", "days[0]": "Mon", "days[1]": "Tue" }, []]);
  assert.ok(has("days") && has("days[1]") && !has("days[2]"));
  assert.deepEqual(changes(file, write("android-xml", file, { en: { ...texts, "days[1]": "Tues" } }).data), ["- <item>Tue</item>", "+ <item>Tues</item>"]);
  // a list that could not be read is in the file all the same
  assert.ok(read("android-xml", '<resources><string-array name="l"><item>a</item><item>@null</item></string-array></resources>').has("l[0]"));
});

test("a plural that prints its count twice numbers it, since the app gives it once", () => {
  const text = "{n, plural, one {# file} other {# of # files}}";
  assert.match(write("android-xml", null, { en: { a: text } }).data, />%d file<[\s\S]*>%1\$d of %1\$d files</);
  assert.match(write("xcstrings", null, { en: { a: text } }).data, /"%lld file"[\s\S]*"%1\$lld of %1\$lld files"/);
  assert.match(write("android-xml", null, { en: { a: "{n, plural, other {# in %2$s}}" } }).data, />%1\$d in %2\$s</);
});

test("a language keeps the spelling of the catalog, and a blank file its byte order mark", () => {
  const catalog = xcode({ sourceLanguage: "en", strings: { A: { localizations: { "pt-BR": unit("a") } }, B: {} }, version: "1.0" });
  const { strings } = JSON.parse(write("xcstrings", catalog, { en: { A: "A", B: "B", C: "C" }, "pt-br": { A: "a", B: "b", C: "c" } }, ["en", "pt-br"]).data);
  assert.deepEqual(["A", "B", "C"].map((key) => Object.keys(strings[key].localizations)), [["pt-BR"], ["pt-BR"], ["pt-BR"]]);
  assert.equal(write("ios-strings", "\uFEFF\n", { en: { a: "1" } }).data, '\uFEFF\n"a" = "1";\n');
  assert.ok(write("arb", "\uFEFF", { en: { a: "1" } }).data.startsWith("\uFEFF{\n"));
});

test("keys with names of Object.prototype are written like any other, or left out by name", () => {
  const keys = ["__proto__", "a", "constructor", "hasOwnProperty", "toString"];
  const strings = new Map(keys.map((key) => [key, { en: `T ${key}` }]));
  for (const format of ["android-xml", "ios-strings", "xcstrings", "arb"]) {
    const { data, leftOut } = writeMobileFile(format, null, strings, ["en"], "en");
    // Dart takes no name that starts with _
    const missing = format === "arb" ? ["__proto__"] : [];
    assert.deepEqual(leftOut.map((l) => l.key), missing, format);
    const { entries } = readMobileFile(format, data, "en");
    assert.deepEqual(entries.map((e) => [e.key, e.text]), keys.filter((key) => !missing.includes(key)).map((key) => [key, `T ${key}`]), format);
  }
});

test("files with Windows line ends and a byte order mark keep them", () => {
  for (const [format, data] of [["android-xml", ANDROID], ["ios-strings", IOS], ["xcstrings", xcode(CATALOG)], ["arb", ARB]]) {
    const file = `\uFEFF${data.replace(/\n/g, "\r\n")}`;
    const { texts } = read(format, file);
    assert.deepEqual(texts, read(format, data).texts, format);
    assert.equal(write(format, file, { en: texts }).data, file, format);
    const longer = write(format, file, { en: { ...texts, zz: "last" } }).data;
    assert.ok(!/[^\r]\n/.test(longer) && longer.includes("zz"), format);
  }
});

test("a text with braces that do not match is left out, and the rest is read", () => {
  const file =
    '<resources><string name="a">{</string><plurals name="b"><item quantity="other">a } b {</item></plurals><string name="c">ok</string></resources>';
  const { texts, reasons } = read("android-xml", file);
  assert.deepEqual(texts, { c: "ok" });
  assert.deepEqual(Object.keys(reasons), ["a", "b"]);
});

test("a large file is read and written in a moment", () => {
  const spaces = " ".repeat(60);
  const many = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`key_${i}`, `Text ${i} with <b>%1$s</b>, it's "quoted"${spaces}end`]));
  const inTime = (what, work) => {
    const from = performance.now();
    work();
    const took = Math.round(performance.now() - from);
    assert.ok(took < 3000, `${what} took ${took} ms`);
  };
  for (const format of ["android-xml", "ios-strings", "xcstrings", "arb"]) {
    inTime(format, () => {
      const { data } = write(format, null, { en: many });
      assert.deepEqual(read(format, data).texts, many);
      assert.equal(write(format, data, { en: many }).data, data);
    });
  }
  // long runs that a careless pattern looks at again and again
  const long = 200_000;
  inTime("spaces", () => read("android-xml", `<resources><string name="a">x${" ".repeat(long)}y</string></resources>`));
  inTime("open tags", () => read("android-xml", `<resources><string name="a">${"&lt;a ".repeat(long / 4)}</string></resources>`));
  inTime("ampersands", () => read("android-xml", `<resources><string name="a">${"&amp;".repeat(long)}</string></resources>`));
  inTime("an open comment", () => assert.throws(() => read("ios-strings", `/*${"/*".repeat(long)}`)));
  inTime("brackets", () => assert.throws(() => read("arb", "[".repeat(long))));
  inTime("attributes", () => assert.throws(() => read("android-xml", `<resources><string ${"a".repeat(long)}>x</string></resources>`)));
  inTime("doctypes", () => read("android-xml", `<resources><string name="a">${"&lt;!DOCTYPE[".repeat(long / 10)}</string><!--${"<!DOCTYPE[".repeat(long / 10)}--></resources>`));
  inTime("cases", () => {
    const plurals = "{n, plural, other {#}}".repeat(long / 20);
    assert.equal(write("arb", JSON.stringify({ a: plurals }), { en: read("arb", JSON.stringify({ a: plurals })).texts }).data, JSON.stringify({ a: plurals }));
  });
  inTime("one line", () => {
    const line = Array.from({ length: 20_000 }, (_, i) => `"k${i}" = "x"; /* c */ `).join("");
    assert.equal(write("ios-strings", line, {}, ["vi"], "en", "").data, " /* c */ ".repeat(20_000));
  });
  // entities that stand for more text than there is memory
  const bomb = Array.from({ length: 20 }, (_, i) => `<!ENTITY e${i + 1} "${`&e${i};`.repeat(10)}">`).join("");
  inTime("entities", () => {
    const { texts, reasons } = read("android-xml", `<!DOCTYPE resources [<!ENTITY e0 "0123456789">${bomb}]><resources><string name="a">${"&e4;".repeat(1000)}</string><string name="b">ok</string></resources>`);
    assert.equal(texts.b, "ok");
    assert.match(reasons.a, /stand for too much text|does not define/);
  });
});

test("a plural with an offset is left out of every format, which would print the wrong number", () => {
  const text = "{n, plural, offset:1 =0 {no one} one {you} other {you and # more}}";
  const plain = "{n, plural, offset:1 other {you}}";
  const reason = (platform) => `has a plural with an offset, which ${platform} has no place for`;
  const left = (platform) => ({ a: reason(platform), b: reason(platform) });

  const android = write("android-xml", null, { en: { a: text, b: plain, c: "Hi" } });
  assert.deepEqual(android.reasons, left("Android"));
  assert.ok(!android.data.includes("you") && android.data.includes("Hi"));
  const plurals = '<resources>\n    <plurals name="a">\n        <item quantity="other">%d people</item>\n    </plurals>\n</resources>\n';
  const kept = write("android-xml", plurals, { en: { a: text } });
  assert.deepEqual([kept.data, kept.reasons], [plurals, { a: reason("Android") }]);

  const catalog = write("xcstrings", null, { en: { a: text, b: plain, c: "Hi" } });
  assert.deepEqual(catalog.reasons, left("iOS"));
  assert.ok(!catalog.data.includes("you") && catalog.data.includes("Hi"));

  const strings = write("ios-strings", "", { en: { a: text, c: "Hi" } });
  assert.deepEqual([strings.data, strings.reasons], ['"c" = "Hi";\n', { a: "is a plural or a select, which a .strings file has no place for" }]);
});

test("a plural with an offset is left out of a Flutter file, which has no offsets", () => {
  const file = '{\n  "a": "{n, plural, other{{n} people}}",\n  "c": "Hi"\n}\n';
  const reason = "has a plural with an offset, which Flutter has no place for";
  const { data, reasons } = write("arb", file, { en: { a: "{n, plural, offset:1 =0 {no one} other {you and # more}}", b: "{n, plural, offset:1 other {you}}", c: "Hello" } });
  assert.deepEqual(reasons, { a: reason, b: reason });
  assert.deepEqual(changes(file, data), ['- "c": "Hi"', '+ "c": "Hello"']);
});

test("a quoted brace comes from a phone app's file and goes back as it is", () => {
  const file = `<resources>\n    <plurals name="a">\n        <item quantity="one">\\'{\\' %d</item>\n        <item quantity="other">%d</item>\n    </plurals>\n</resources>\n`;
  const { texts } = read("android-xml", file);
  assert.equal(texts.a, "{count, plural, one {'{' %d} other {%d}}");
  const next = write("android-xml", file, { en: { a: "{count, plural, one {'{' %d} other {# '}'}}" } });
  assert.deepEqual(changes(file, next.data), ['- <item quantity="other">%d</item>', `+ <item quantity="other">%d \\'}\\'</item>`]);
  // forms that would be read as others, once they are one message
  const mixed = `<resources><plurals name="a"><item quantity="one">\\'{\\'</item><item quantity="few">\\'}\\'</item><item quantity="other">x</item></plurals></resources>`;
  assert.deepEqual(read("android-xml", mixed).reasons, { a: "has quoted braces that cannot be told from those of a plural" });
});

test("'#' in a plural case is a plain # and # the count", () => {
  assert.equal(formatIcu("{n, plural, one {'#'1} other {# files, '#'{n}}}", { n: 3 }, "en"), "3 files, #3");
});

test("checks compare the placeholders of phone apps by place and kind", () => {
  const found = (source, target) => qaPair(source, target, "vi").map((issue) => `${issue.code === "missing_placeholder" ? "-" : "+"}${issue.detail}`);
  assert.deepEqual(found("%s has %d", "%2$d của %1$s"), []);
  assert.deepEqual(found("%s has %d", "%s có"), ["-%d"]);
  assert.deepEqual(found("%1$s", "%1$d"), ["-%1$s", "+%1$d"]);
  assert.deepEqual(found("%@ of %lld", "%@ trên %@"), ["-%lld", "+%@"]);
  assert.deepEqual(found("Save 20% discount", "Giảm 20% cho bạn"), []);
  assert.deepEqual(found("50%off, 100%%", "giảm 50%"), []);
  assert.deepEqual(found("%(count)d files in %(folder)s", "Trong %(folder)s có %(count)d tệp"), []);
  // a plural is checked by the case that every language has, whichever way it prints the count
  assert.deepEqual(found("{count, plural, one {A file} other {%d files}}", "{count, plural, other {# tệp}}"), []);
  assert.deepEqual(found("{count, plural, one {%d file} other {%d files}}", "{count, plural, other {tệp}}"), ["-%d"]);
  assert.deepEqual(found("{n, plural, one {# item} other {# items}}", "{n, plural, other {vài mục}}"), []);
});

test("the words of a select are no placeholders, and a placeholder between them is one", () => {
  assert.deepEqual(extractVars("{name}: {who, select, he {He} other {{x} They}} {n, plural, one {file} other {#}}"), ["n", "name", "who", "x"]);
  assert.deepEqual(qaPair("{who, select, he {He} other {They}}", "{who, select, he {Anh} other {Họ}}", "vi"), []);
});
