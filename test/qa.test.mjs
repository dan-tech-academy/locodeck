// The checks of a text (worker/qa.ts): what each one finds and where, what it leaves alone in the ways each
// language writes, and what its fix makes of the text. Runs without a server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SEVERITIES, checkText } from "../worker/qa.ts";

const check = (source, text, language, more = {}) => checkText({ source, text, language, baseLanguage: "en", ...more });
const codes = (findings) => [...new Set(findings.map(({ code }) => code))].sort();
const show = (source, text, language) => `${language}: ${source} | ${text}`;

// Each row: base text, text, language, code, the words that `at` points at (null where there are none to
// point at), and the text put right (null where that is for people to do).
function finds(rows) {
  for (const [source, text, language, code, words, fix] of rows) {
    const what = show(source, text, language);
    const found = check(source, text, language).filter((it) => it.code === code);
    assert.ok(found.length, `${what}: no ${code}, but ${JSON.stringify(check(source, text, language))}`);
    const [first] = found;
    assert.equal(first.severity, DEFAULT_SEVERITIES[code], what);
    assert.equal(first.at ? text.slice(...first.at) : null, words, `${what}: ${JSON.stringify(first)}`);
    assert.equal(first.fix ?? null, fix, what);
  }
}

function isQuiet(rows) {
  for (const [source, text, language] of rows) assert.deepEqual(check(source, text, language), [], show(source, text, language));
}

// ---------- placeholders, plurals and tags ----------

test("placeholders that are missing, too many or broken are errors", () => {
  finds([
    ["Hello {name}", "Xin chào", "vi", "missing_placeholder", null, null],
    ["Hello {name}", "Xin chào {ten}", "vi", "missing_placeholder", null, "Xin chào {name}"],
    ["Hello {name}", "Xin chào {ten}", "vi", "extra_placeholder", "{ten}", "Xin chào {name}"],
    ["Hello", "Xin chào {name}", "vi", "extra_placeholder", "{name}", null],
    ["Hi {{ name }}!", "Salut !", "fr", "missing_placeholder", null, null],
    ["%d files", "Dateien", "de", "missing_placeholder", null, null],
    ["%d files", "%s Dateien", "de", "missing_placeholder", null, "%d Dateien"],
    ["Saved %s", "Gespeichert: % s", "de", "missing_placeholder", null, "Gespeichert: %s"],
    ["%1$s of %2$d", "%1$s von %2d$", "de", "extra_placeholder", "%2d", "%1$s von %2$d"],
    ["{count} new", "{count neu", "de", "missing_placeholder", null, "{count} neu"],
    ["{count} new", "{count neu", "de", "malformed_text", "{", "{count} neu"],
    ["%(user)s left", "Đã rời đi", "vi", "missing_placeholder", null, null],
    ["Hi %{name}", "Chào", "vi", "missing_placeholder", null, null],
    // next to punctuation, and in text that runs from right to left
    ["Delete “{name}”?", "حذف ”{اسم}“؟", "ar", "extra_placeholder", "{اسم}", "حذف ”{name}“؟"],
    ["🎉 {name}, you won!", "🎉 זכית!", "he", "missing_placeholder", null, null],
  ]);
  const swapped = check("%d of %s", "%s trên %d", "vi");
  assert.deepEqual(codes(swapped), ["missing_placeholder"]);
  assert.match(swapped[0].detail, /changed places.*%1\$d and %2\$s/);
  isQuiet([
    ["%d of %s", "%2$s trên %1$d", "vi"],
    ["Hi {name}, {count} left.", "Chào {name}, còn {count}.", "vi"],
    ["{date, date, long} at {name}", "{name}, {date, date, long}", "de"],
    // a Turkish percent sign stands before its number
    ["{rate}% done", "%{rate} tamamlandı", "tr"],
    ["5% off", "%5 indirim", "tr"],
  ]);
});

test("each form of a plural has its own placeholders", () => {
  const source = "{count, plural, one {%d file for {name}} other {%d files for {name}}}";
  const text = "{count, plural, one {%d plik dla {name}} few {pliki dla {name}} many {%d plików} other {%d pliku dla {name}}}";
  const found = check(source, text, "pl");
  assert.deepEqual(
    found.map(({ code, form, detail }) => [code, form, detail]),
    [
      ["missing_placeholder", "few", '%d is missing in the form "few", which stands for 2, 3, 4 and more'],
      ["missing_placeholder", "many", '{name} is missing in the form "many"'],
    ],
  );
  const lost = check("{count, plural, one {# file} other {# files}}", "{count, plural, one {файл} few {# файла} many {# файлов} other {# файла}}", "ru");
  assert.deepEqual(codes(lost), ["missing_placeholder"]);
  assert.match(lost[0].detail, /"one", which stands for 1, 21, 31 and more/);
  // a form for one number alone may say it as a word, or leave it out
  isQuiet([
    ["{count, plural, one {# file} other {# files}}", "{count, plural, one {ein Ordner} other {# Ordner}}", "de"],
    ["{n, plural, one {# seat} other {# seats}}", "{n, plural, =0 {brak miejsc} one {jedno miejsce} few {# miejsca} many {# miejsc} other {# miejsca}}", "pl"],
    ["{count, plural, one {# file} other {# files}}", "{count, plural, other {# 個のファイル}}", "ja"],
    ["{who, select, female {She left} other {They left}} {name}", "{who, select, female {Sie ging} other {Sie gingen}} {name}", "de"],
  ]);
  // what is wrong in all forms is said once
  const all = check("{count, plural, one {# file of {name}} other {# files of {name}}}", "{count, plural, one {# Datei} other {# Dateien}}", "de");
  assert.deepEqual(all.map(({ detail, form }) => [detail, form]), [["{name} is missing", undefined]]);
});

test("the forms of a plural are those of the language", () => {
  const source = "{count, plural, one {# file} other {# files}}";
  const missing = check(source, "{count, plural, one {# plik} other {# pliku}}", "pl");
  assert.deepEqual(codes(missing), ["missing_plural_form"]);
  assert.match(missing.map(({ detail }) => detail).join(" "), /few.*many/);
  const text = "{count, plural, one {# Datei} outher {# Dateien} other {# Dateien}}";
  const unknown = check(source, text, "de");
  assert.deepEqual(codes(unknown), ["unknown_plural_form"]);
  assert.equal(text.slice(...unknown[0].at), "outher");
  assert.deepEqual(check("{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}", "{n, selectordinal, other {#.}}", "de"), []);
});

test("what no app can read", () => {
  finds([
    ["Hi {name}", "Chào {name}}", "vi", "malformed_text", "}", null],
    ["{count, plural, one {a} other {b}}", "{count, plural, one {a} other {b}", "de", "malformed_text", "{", null],
    ["Hi {name", "Chào {name}", "vi", "brace_mismatch", null, null],
  ]);
});

test("tags", () => {
  finds([
    ['Tap <x id="1"/> now', "Jetzt tippen", "de", "missing_tag", null, null],
    ["<b>Save</b>", "Lưu", "vi", "missing_tag", null, null],
    ["Save", "<b>Lưu</b>", "vi", "extra_tag", "<b>", null],
    ["<b>Save</b> now", "<b>Lưu ngay", "vi", "broken_tag", "<b>", null],
    ["Save <b>now</b>", "Lưu <b>ngay", "vi", "broken_tag", "<b>", "Lưu <b>ngay</b>"],
    ["<b>Save</b> now", "<b>Lưu</ b> ngay", "vi", "broken_tag", "<b>", "<b>Lưu</b> ngay"],
    ["<b>Save</b> now", "<b>Lưu<b> ngay", "vi", "broken_tag", "<b>", "<b>Lưu</b> ngay"],
    ["<b><i>Save</i></b>", "<b><i>احفظ</b></i>", "ar", "broken_tag", "</b>", null],
  ]);
  isQuiet([
    ["Read <b>all</b> of <i>it</i><br>now", "<i>Alles</i> <b>jetzt</b><br/>lesen", "de"],
    ["a < b", "a < b", "de"],
    ['See <a href="/terms">the terms</a>', 'Voir <a href="/fr/terms">les conditions</a>', "fr"],
  ]);
});

// ---------- the end of a text ----------

test("the mark at the end follows the language", () => {
  finds([
    ["Saved.", "Đã lưu", "vi", "punctuation_mismatch", null, "Đã lưu."],
    ["Saved.", "保存しました", "ja", "punctuation_mismatch", null, "保存しました。"],
    ["Saved.", "保存しました.", "ja", "punctuation_mismatch", ".", "保存しました。"],
    ["Delete it?", "Supprimer", "fr", "punctuation_mismatch", null, null],
    ["Delete it?", "Supprimer", "fr-CA", "punctuation_mismatch", null, null],
    ["Name:", "Nom", "fr", "punctuation_mismatch", null, "Nom\u00A0:"],
    ["Delete it?", "هل تريد الحذف", "ar", "punctuation_mismatch", null, null],
    ["Delete it?", "Να διαγραφεί.", "el", "punctuation_mismatch", ".", null],
    ["Delete it?", "Να διαγραφεί?", "el", "punctuation_mismatch", "?", "Να διαγραφεί;"],
    ["Delete it?", "هل تريد الحذف?", "ar", "punctuation_mismatch", "?", "هل تريد الحذف؟"],
    ["It is saved.", "यह सहेजा गया", "hi", "punctuation_mismatch", null, "यह सहेजा गया।"],
    ["Save all", "Alles speichern!", "de", "punctuation_mismatch", "!", "Alles speichern"],
    ["Loading…", "Wird geladen", "de", "punctuation_mismatch", null, "Wird geladen…"],
    ["Hello, {name}!", "Hallo, {name}", "de", "punctuation_mismatch", null, "Hallo, {name}!"],
    ["Is it gone?", "Eliminado?", "es", "punctuation_mismatch", "?", "¿Eliminado?"],
    ["Is it done! 🎉", "Alles fertig 🎉", "de", "punctuation_mismatch", null, "Alles fertig! 🎉"],
    // whether a text asks is up to people
    ["What's new?", "Neuigkeiten", "de", "punctuation_mismatch", null, null],
    ["Forgot your password", "パスワードを忘れた場合？", "ja", "punctuation_mismatch", "？", null],
  ]);
  isQuiet([
    ["Saved.", "保存しました。", "ja"],
    ["Saved.", "已保存。", "zh"],
    ["Saved.", "저장했습니다.", "ko"],
    ["Saved.", "บันทึกแล้ว", "th"],
    ["Delete it?", "ลบไหม", "th"],
    ["Are you sure?", "Համոզվա՞ծ եք", "hy"],
    ["Saved.", "सहेजा गया।", "hi"],
    ["Delete {name}?", "¿Eliminar {name}?", "es"],
    ["Hi! Delete {name}?", "¡Hola! ¿Eliminar {name}?", "es"],
    ["Delete it?", "Supprimer ?", "fr"],
    ["Delete it?", "Supprimer\u202F?", "fr"],
    ["Delete it?", "Supprimer\u00A0?", "fr"],
    ["Delete it?", "Να διαγραφεί;", "el"],
    ["Delete it?", "هل تريد الحذف؟", "ar"],
    ["Delete it?", "למחוק?", "he"],
    ["Loading...", "Wird geladen …", "de"],
    ["Loading…", "読み込み中...", "ja"],
    ["It is called “Home.”", "Es heißt „Start“.", "de"],
    ["3 files, 12 MB", "3 Dateien, 12 MB", "de"],
    ["Size (max.)", "Größe (max.)", "de"],
    ["5 min", "5 Min.", "de"],
  ]);
});

// ---------- spaces, capitals and lines ----------

test("spaces", () => {
  finds([
    ["Save", "Lưu ", "vi", "trailing_space_mismatch", " ", "Lưu"],
    ["Name: ", "Tên:", "vi", "trailing_space_mismatch", null, "Tên: "],
    ["Save", " Lưu", "vi", "space_mismatch", " ", "Lưu"],
    ["Save now", "Lưu  ngay", "vi", "space_mismatch", "  ", "Lưu ngay"],
    ["Save 5 files", "Lưu 5  tệp 🎉", "vi", "space_mismatch", "  ", "Lưu 5 tệp 🎉"],
    ["Save now", "احفظ  الآن", "ar", "space_mismatch", "  ", "احفظ الآن"],
  ]);
  const text = "{count, plural, one {# Datei} other {#  Dateien}} löschen";
  const [doubled] = check("Delete {count, plural, one {# file} other {# files}}", text, "de");
  assert.deepEqual([doubled.code, doubled.form, text.slice(...doubled.at)], ["space_mismatch", "other", "  "]);
  assert.equal(doubled.fix, "{count, plural, one {# Datei} other {# Dateien}} löschen");
  isQuiet([
    ["See: ", "Voir : ", "fr"],
    ["10 km", "10\u00A0km", "fr"],
    ["a  b", "a  b", "de"],
  ]);
});

test("the base text is checked with what needs no other text", () => {
  const base = (text, more = {}) => checkText({ source: "", text, language: "en", baseLanguage: "en", ...more });
  assert.deepEqual(codes(base("Save  the the file ")), ["repeated_word", "space_mismatch", "untrimmed"]);
  assert.deepEqual(codes(base("Hi {name")), ["malformed_text"]);
  assert.deepEqual(codes(base("{n, plural, one {# file}}")), ["malformed_text"]);
  assert.deepEqual(codes(base("Tap <b>here (now")), ["broken_tag", "unbalanced_brackets"]);
  assert.deepEqual(codes(base("Too long", { maxLength: 5 })), ["too_long"]);
  assert.deepEqual(codes(base("")), ["empty_target"]);
  assert.deepEqual(base("Save the file."), []);
  // the app may put something behind it, so nobody but its people can say what is right
  assert.equal(base("Name: ")[0].fix, undefined);
});

test("a plural or a select that lost a brace is for people to put right", () => {
  const source = "{who, select, male {He saved {n} files.} other {They saved {n} files.}}";
  for (const text of [
    "{who, select, male {Er hat {n} Dateien gesichert. other {Sie haben {n} Dateien gesichert.}}",
    "{who, select, male {Er hat {{n} Dateien gesichert.} other {Sie haben {n} Dateien gesichert.}}",
    "{who, select, male {Er hat {n} Dateien gesichert.} other {Sie haben {n} Dateien gesichert.}",
  ]) {
    const found = check(source, text, "de");
    assert.ok(codes(found).includes("malformed_text"), text);
    for (const { code, fix } of found) assert.equal(fix, undefined, `${code}: ${text}`);
  }
});

test("no text at all", () => {
  assert.deepEqual(codes(check("Save", "", "vi")), ["empty_target"]);
  assert.deepEqual(codes(check("Save", " \n", "vi")), ["empty_target"]);
  assert.deepEqual(check("", "", "vi"), []);
  const [form] = check("{n, plural, one {# file} other {# files}}", "{n, plural, one {# Datei} other {}}", "de").filter(({ code }) => code === "empty_target");
  assert.equal(form.form, "other");
});

test("line breaks", () => {
  finds([
    ["One\nTwo", "Một hai", "vi", "line_mismatch", null, null],
    ["One. Two", "Một.\nHai", "vi", "line_mismatch", null, null],
  ]);
  isQuiet([["One\nTwo", "Một\nHai", "vi"], ["One\\nTwo", "Một\\nHai", "vi"]]);
});

test("the first letter, in scripts that have capitals", () => {
  finds([
    ["Save", "lưu", "vi", "case_mismatch", "l", "Lưu"],
    ["Cancel", "iptal", "tr", "case_mismatch", "i", "İptal"],
    ["Ice", "ijs", "nl", "case_mismatch", "ij", "IJs"],
    ["“Save” it", "„сохранить“", "ru", "case_mismatch", "с", "„Сохранить“"],
    ["save", "Lưu", "vi", "case_mismatch", "L", null],
  ]);
  isQuiet([
    ["file", "Datei", "de"],
    ["Save", "保存", "ja"],
    ["Save", "حفظ", "ar"],
    ["Monday", "lundi", "fr"],
    ["Get iPhone", "iPhone holen", "de"],
    ["{name} left", "{name} đã rời", "vi"],
    ["Tomorrow evening", "'s Avonds", "nl"],
  ]);
});

// ---------- numbers, brackets, signs and links ----------

test("numbers, in the digits and with the separators of any language", () => {
  finds([
    ["Up to 25 files", "Tối đa 20 tệp", "vi", "missing_number", null, null],
    ["1,000 files", "100 Dateien", "de", "missing_number", null, null],
    ["Since 2019", "منذ ٢٠١٨", "ar", "missing_number", null, null],
  ]);
  isQuiet([
    ["1,000 files", "1.000 Dateien", "de"],
    ["1,000 files", "1\u202F000 fichiers", "fr"],
    ["1,000 files", "1 000 plików", "pl"],
    ["1,234.5 MB", "1.234,5 MB", "es"],
    ["10,000 files", "1万個のファイル", "ja"],
    ["2019", "٢٠١٩", "ar"],
    ["Page 5", "पृष्ठ ५", "hi"],
    ["1 file", "Ein Ordner", "de"],
    ["The 3rd file", "3. Datei", "de"],
    ["Up to 5% off", "Đến 5%", "vi"],
  ]);
});

test("numbers that a text says in another way", () => {
  isQuiet([
    // the form of a plural prints its number, which can be 21 as well
    ["{n, plural, one {1 file} other {{n} files}}", "{n, plural, one {{n} файл} few {{n} файла} many {{n} файлов} other {{n} файла}}", "ru"],
    ["{n, plural, one {1 file} other {# files}}", "{n, plural, one {# fichier} many {# de fichiers} other {# fichiers}}", "fr"],
    ["{n, plural, one {1 file} other {{n} files}}", "{n, plural, other {{n} 件のファイル}}", "ja"],
    ["{n, plural, =1 {1 file} other {{n} files}}", "{n, plural, one {{n} arquivo} many {{n} de arquivos} other {{n} arquivos}}", "pt-BR"],
    ["Starts at 2:30 PM", "Beginnt um 14:30 Uhr", "de"],
    ["Closes at 12:30 AM", "Schließt um 0:30 Uhr", "de"],
    ["Open 24/7", "Rund um die Uhr geöffnet", "de"],
    ["Up to 100,000 files", "1 लाख तक फ़ाइलें", "hi"],
    ["Over 2 billion users", "Más de 2000 millones de usuarios", "es"],
  ]);
  // the other numbers of a plural are still missed
  assert.deepEqual(codes(check("{n, plural, one {1 file of 5} other {# files of 5}}", "{n, plural, one {# Datei} other {# Dateien}}", "de")), ["missing_number"]);
  assert.equal(checkText({ source: "100万人以上", text: "Over 1 million people", language: "en", baseLanguage: "ja" }).length, 0);
});

test("brackets", () => {
  finds([
    ["Name (optional)", "Tên", "vi", "bracket_mismatch", null, null],
    ["Name", "Tên (không bắt buộc)", "vi", "bracket_mismatch", "(không bắt buộc)", null],
    ["Name (optional)", "Tên (không bắt buộc", "vi", "unbalanced_brackets", "(", "Tên (không bắt buộc)"],
    ["Name (optional)", "الاسم (اختياري", "ar", "unbalanced_brackets", "(", "الاسم (اختياري)"],
    ["The last (open) file", "Die letzte offene) Datei", "de", "unbalanced_brackets", ")", null],
  ]);
  isQuiet([
    ["Name (optional)", "名称（可选）", "zh"],
    ["Files", "Datei(en)", "de"],
    ["1) First", "1) Erstens", "de"],
    ["Hi :)", "Chào :)", "vi"],
    ["Deploy", "Übernahme (deploy)", "de"],
    ["[Save]", "「保存」", "ja"],
  ]);
});

test("signs", () => {
  finds([
    ["Save 5%", "Tiết kiệm 5", "vi", "symbol_mismatch", null, null],
    ["From €5", "Ab 5", "de", "symbol_mismatch", null, null],
    ["🎉 Done", "Xong", "vi", "symbol_mismatch", null, "🎉 Xong"],
    ["Done", "Xong 👨‍👩‍👧", "vi", "symbol_mismatch", "👨‍👩‍👧", null],
    ["© Ana", "Ana", "he", "symbol_mismatch", null, "© Ana"],
  ]);
  isQuiet([
    ["Next →", "التالي ←", "ar"],
    ["$5", "5 $", "fr"],
    ["5%", "٥٪", "ar"],
    ["🎉 Done 🎉", "🎉 Xong 🎉", "vi"],
  ]);
});

test("links and addresses", () => {
  finds([
    ["See https://example.com/a.", "Xem http://example.com/a.", "vi", "link_mismatch", null, "Xem https://example.com/a."],
    // another address may be the right one for the language
    ["See https://example.com/help", "Voir https://example.com/aide", "fr", "link_mismatch", null, null],
    ["See https://example.com/help", "https://example.co.jp/help を見る", "ja", "link_mismatch", null, null],
    ["Write to help@example.com", "Schreib an hilfe@example.com", "de", "link_mismatch", null, null],
    ["Write to help@example.com", "Viết cho chúng tôi", "vi", "link_mismatch", null, null],
    ["Write to us", "Viết cho a@example.com", "vi", "link_mismatch", "a@example.com", null],
  ]);
  isQuiet([
    ["See https://example.com/a.", "请访问https://example.com/a。", "zh"],
    ["See https://example.com/en/help", "Siehe https://example.com/de/help", "de"],
  ]);
});

// ---------- words ----------

test("a word that stands twice", () => {
  finds([
    ["Save the file", "Die Datei Datei speichern", "de", "repeated_word", "Datei Datei", "Die Datei speichern"],
    ["The files of the team", "Các tệp của của nhóm", "vi", "repeated_word", "của của", "Các tệp của nhóm"],
    // which can be a word of its own, so people decide
    ["New files", "Yeni yeni dosyalar", "tr", "repeated_word", "Yeni yeni", null],
    ["Small files", "छोटे छोटे फ़ाइलें", "hi", "repeated_word", "छोटे छोटे", null],
  ]);
  isQuiet([
    ["You sign in", "Vous vous connectez", "fr"],
    ["Files that they need", "Dateien, die die Gruppe braucht", "de"],
    ["One by one", "Tek tek", "tr"],
    ["Always on", "Luôn luôn bật", "vi"],
    ["Shut down to save", "Tắt máy để để dành pin", "vi"],
    ["Knock knock", "Klopf klopf", "de"],
  ]);
});

test("the words of the glossary", () => {
  const terms = [
    { term: "ticket", keep: false, text: "bilet" },
    { term: "Night Pass", keep: true, text: "" },
    { term: "line", keep: false, text: "" },
  ];
  const found = check("Buy a ticket with Night Pass on this line", "Kup przejazd z Nocną Kartą na tej linii", "pl", { terms });
  assert.deepEqual(found.map(({ code, detail }) => [code, detail]), [
    ["glossary_term", '"ticket" is "bilet" in the glossary'],
    ["glossary_term", 'The glossary keeps "Night Pass" as it is'],
  ]);
  // in any of its forms
  assert.deepEqual(check("Buy 5 tickets with Night Pass", "Kup 5 biletów z Night Pass", "pl", { terms }), []);
  // a word that is code or part of an address is none of the text, and does not stand in for one
  assert.deepEqual(check("See `ticket.json` in [Help](/ticket#line)", "Zobacz `ticket.json` w [Pomocy](/ticket#line)", "pl", { terms }), []);
  assert.deepEqual(check("A ticket: `bilet`, [help](/bilet)", "Przejazd: `bilet`, [pomoc](/bilet)", "pl", { terms }).map(({ detail }) => detail), ['"ticket" is "bilet" in the glossary']);
  assert.deepEqual(check("[A ticket](/buy)", "[Bilet](/buy)", "pl", { terms }), []);
  assert.deepEqual(check("Open `https://x.io` and buy a ticket in `settings`", "Otwórz `https://x.io` i kup bilet w `settings`", "pl", { terms }), []);
  // what is never translated stays as it is in code too, where nothing else compares it
  const kept = [{ term: "main", keep: true, text: "" }];
  const lost = ['The glossary keeps "main" as it is'];
  const details = (base, text) => check(base, text, "pl", { terms: kept }).filter(({ code }) => code === "glossary_term").map(({ detail }) => detail);
  assert.deepEqual(details("Push to `main` to publish", "Wypchnij do `główna`, aby opublikować"), lost);
  assert.deepEqual(details("Push to `main` to publish", "Wypchnij do `main`, aby opublikować"), []);
  assert.deepEqual(details("Push to `main`, see [more](/main)", "Wypchnij do `główna`, zobacz [więcej](/main)"), lost);
  assert.deepEqual(details("Send `{ main, other }` with it", "Wyślij z tym `{ main, other }`"), []);
  assert.deepEqual(details("The main.json file", "Plik `main.json`"), []);
  assert.deepEqual(details("The main branch, see [more](/main)", "Gałąź główna, zobacz [więcej](/main)"), lost);
});

test("length", () => {
  const long = check("Save", "Lưu tất cả", "vi", { maxLength: 5 });
  assert.deepEqual(long.map(({ code, severity }) => [code, severity]), [["too_long", "error"]]);
  assert.match(long[0].detail, /10.*5/);
  // people count characters, not what they are made of, and see one form of a plural at a time
  assert.deepEqual(check("Party", "🎉🎉🎉🎉🎉", "vi", { maxLength: 5 }), check("Party", "🎉🎉🎉🎉🎉", "vi"));
  assert.deepEqual(check("{n, plural, one {day} other {days}}", "{n, plural, one {Tag} other {Tage}}", "de", { maxLength: 4 }), []);
  assert.deepEqual(codes(check("OK", "Wort und ".repeat(20).trim(), "de")), ["length_outlier"]);
});

// ---------- what AI found ----------

test("spelling and grammar that AI found become findings", () => {
  const text = "Deine Addresse sind hier.";
  const read = [
    { code: "spelling", wrong: "Addresse", right: "Adresse", why: "one d", at: [6, 14] },
    { code: "grammar", wrong: "sind", right: "ist", why: "", at: [15, 19] },
  ];
  assert.deepEqual(check("Your address is here.", text, "de", { read }), [
    { code: "spelling", severity: "warning", detail: '"Addresse" should be "Adresse": one d', at: [6, 14], fix: "Deine Adresse sind hier." },
    { code: "grammar", severity: "warning", detail: '"sind" should be "ist"', at: [15, 19], fix: "Deine Addresse ist hier." },
  ]);
  // of another text it says nothing
  assert.deepEqual(check("Your address is here.", "Deine Adresse ist hier.", "de", { read }), []);
  // a word that is right with more after it
  const longer = check("Files were deleted", "Dateien wurde gelöscht", "de", { read: [{ code: "grammar", wrong: "wurde", right: "wurden", why: "", at: [8, 13] }] });
  assert.equal(longer[0].fix, "Dateien wurden gelöscht");
  // no fix where the words are right in the other forms
  const shared = "{n, plural, one {# Datei} other {# Dateien}} wurde gelöscht";
  const [open] = check("{n, plural, one {# file was} other {# files were}} deleted", shared, "de", { read: [{ code: "grammar", wrong: "wurde", right: "wurden", why: "", at: [45, 50], form: "other", open: true }] });
  assert.deepEqual([open.form, open.fix, open.detail], ["other", undefined, '"wurde" should be "wurden" where "other" is shown']);
});

// ---------- severities ----------

test("a project chooses how much a code counts", () => {
  const found = check("Save {name}.", "lưu", "vi", { severities: { missing_placeholder: "warning", case_mismatch: "error", punctuation_mismatch: "off" } });
  assert.deepEqual(found.map(({ code, severity }) => [code, severity]), [
    ["missing_placeholder", "warning"],
    ["case_mismatch", "error"],
  ]);
});

// ---------- good translations ----------

test("good translations have no finding", () => {
  const good = {
    "Your changes were saved. You can close this page.": {
      de: "Deine Änderungen wurden gespeichert. Du kannst diese Seite schließen.",
      fr: "Vos modifications ont été enregistrées. Vous pouvez fermer cette page.",
      es: "Tus cambios se han guardado. Puedes cerrar esta página.",
      vi: "Đã lưu thay đổi của bạn. Bạn có thể đóng trang này.",
      ja: "変更を保存しました。このページを閉じてもかまいません。",
      zh: "您的更改已保存。您可以关闭此页面。",
      ko: "변경 사항이 저장되었습니다. 이 페이지를 닫아도 됩니다.",
      ar: "تم حفظ التغييرات. يمكنك إغلاق هذه الصفحة.",
      he: "השינויים נשמרו. אפשר לסגור את הדף הזה.",
      ru: "Изменения сохранены. Можно закрыть эту страницу.",
      pl: "Zmiany zostały zapisane. Możesz zamknąć tę stronę.",
      tr: "Değişiklikleriniz kaydedildi. Bu sayfayı kapatabilirsiniz.",
      th: "บันทึกการเปลี่ยนแปลงแล้ว คุณปิดหน้านี้ได้",
      hi: "आपके बदलाव सहेज लिए गए। आप यह पेज बंद कर सकते हैं।",
      el: "Οι αλλαγές σας αποθηκεύτηκαν. Μπορείτε να κλείσετε αυτήν τη σελίδα.",
    },
    'Delete "{name}" (1,200 files)?': {
      de: "„{name}“ löschen (1.200 Dateien)?",
      fr: "Supprimer « {name} » (1\u202F200 fichiers)\u202F?",
      es: "¿Eliminar «{name}» (1200 archivos)?",
      vi: "Xóa “{name}” (1.200 tệp)?",
      ja: "「{name}」（1,200ファイル）を削除しますか？",
      zh: "删除“{name}”（1,200 个文件）？",
      ko: "'{name}'(파일 1,200개)을(를) 삭제하시겠습니까?",
      ar: "هل تريد حذف \"{name}\" (١٬٢٠٠ ملف)؟",
      he: 'למחוק את "{name}" (1,200 קבצים)?',
      ru: "Удалить «{name}» (1200 файлов)?",
      pl: "Usunąć „{name}” (1200 plików)?",
      tr: "“{name}” silinsin mi (1.200 dosya)?",
      th: 'ลบ "{name}" (1,200 ไฟล์) ไหม',
      hi: '"{name}" (1,200 फ़ाइलें) हटाएं?',
      el: "Διαγραφή «{name}» (1.200 αρχεία);",
    },
  };
  for (const [source, texts] of Object.entries(good)) isQuiet(Object.entries(texts).map(([language, text]) => [source, text, language]));
});

// ---------- fixes and places, over many texts ----------

// Pairs that have no finding, and ways to break them.
const PAIRS = [
  ["Your changes were saved.", "Deine Änderungen wurden gespeichert.", "de"],
  ["Delete {name}?", "¿Eliminar {name}?", "es"],
  ["Delete {name} (3 files)?", "Supprimer {name} (3 fichiers)\u202F?", "fr"],
  ["Hello, <b>{name}</b>!", "Xin chào, <b>{name}</b>!", "vi"],
  ["Saved %s to %s.", "%s を %s に保存しました。", "ja"],
  ["See https://example.com/a for {count} more.", "请访问 https://example.com/a 查看另外 {count} 个。", "zh"],
  ["Delete {name}?", "هل تريد حذف {name}؟", "ar"],
  ["🎉 You won {count} points!", "🎉 זכית ב-{count} נקודות!", "he"],
  ["{count, plural, one {# file was deleted.} other {# files were deleted.}}", "{count, plural, one {Usunięto # plik.} few {Usunięto # pliki.} many {Usunięto # plików.} other {Usunięto # pliku.}}", "pl"],
  ["Buy {count, plural, one {# ticket} other {# tickets}} for {price}.", "Купить {count, plural, one {# билет} few {# билета} many {# билетов} other {# билета}} за {price}.", "ru"],
  ["{who, select, female {She joined} other {They joined}} <i>{team}</i>", "{who, select, female {Sie ist dabei} other {Sie sind dabei}} <i>{team}</i>", "de"],
  ["Name (optional):", "Όνομα (προαιρετικό):", "el"],
  ["Try again.", "फिर से कोशिश करें।", "hi"],
  ["Loading… {percent}%", "Yükleniyor… %{percent}", "tr"],
];
const BREAKS = [
  (text) => ` ${text}`,
  (text) => `${text} `,
  (text) => `  ${text}\n`,
  (text) => text.replace(/ /g, "  "),
  (text) => text.replace(/ (?=[^ ]*$)/, "  "),
  (text) => text.replace(/[.?!:。？।؟](?=\}|$)/g, ""),
  (text) => text.replace(/[.?!:。？।؟](?=\}|$)/g, "!"),
  (text) => text.replace(/[.?!:。？।؟](?=\}|$)/, ""),
  (text) => text.replace(/\p{Lu}/u, (letter) => letter.toLowerCase()),
  (text) => text.replace(/(?<=^|\s)(\p{L}{3,})(?=\s)/u, "$1 $1"),
  (text) => text.replace(/[)）]/, ""),
  (text) => text.replace(/\{(\w+)\}/, "{$1x}"),
  (text) => text.replace(/\{(\w+)\}/, "{$1"),
  (text) => text.replace(/%s/, "% s"),
  (text) => text.replace(/<\/(\w)>/, "</ $1>"),
  (text) => text.replace(/<\/\w>/, ""),
  (text) => text.replace("example.com/a", "example.com/b"),
  (text) => text.replace("🎉", ""),
  (text) => text.replace("¿", ""),
  (text) => `${text.replace(/ /, "  ")} `.replace(/\p{Lu}/u, (letter) => letter.toLowerCase()),
];

test("a fix leaves nothing of its code, and no more of any other", () => {
  const times = (findings, code) => findings.filter((it) => it.code === code).length;
  let fixed = 0;
  for (const [source, right, language] of PAIRS) {
    assert.deepEqual(check(source, right, language), [], show(source, right, language));
    const texts = new Set(BREAKS.flatMap((first) => [first(right), ...BREAKS.map((then) => then(first(right)))]));
    for (const text of texts) {
      const found = check(source, text, language);
      for (const { code, at, fix } of found) {
        if (at) assert.ok(at[0] >= 0 && at[0] <= at[1] && at[1] <= text.length, `${code} ${at} in ${text}`);
        if (fix === undefined) continue;
        fixed++;
        assert.notEqual(fix, text);
        const after = check(source, fix, language);
        assert.equal(times(after, code), 0, `${code} is left in ${JSON.stringify(fix)}, from ${JSON.stringify(text)}`);
        for (const other of codes(after)) assert.ok(times(after, other) <= times(found, other), `${code} adds ${other} to ${JSON.stringify(fix)}, from ${JSON.stringify(text)}`);
      }
    }
  }
  assert.ok(fixed > 2500, `only ${fixed} fixes`);
});

test("one break and its fix give the text back", () => {
  const back = [
    [0, "space_mismatch"],
    [1, "trailing_space_mismatch"],
    [3, "space_mismatch"],
    [8, "case_mismatch"],
    [13, "missing_placeholder"],
    [14, "broken_tag"],
  ];
  for (const [i, code] of back) {
    let seen = 0;
    for (const [source, right, language] of PAIRS) {
      const text = BREAKS[i](right);
      // some of these spaces are no part of what people see
      if (i === 3 && /plural|select/.test(right)) continue;
      const found = text === right ? null : check(source, text, language).find((it) => it.code === code);
      if (!found) continue;
      seen++;
      assert.equal(found.fix, right, `${code}: ${text}`);
    }
    assert.ok(seen, code);
  }
});

test("ignored findings do not take the place of others", () => {
  const names = Array.from({ length: 30 }, (_, i) => `{n${i}}`);
  const ignored = new Set(names.slice(0, 20).map((name) => `${name} is missing`));
  const found = check(names.join(" "), "Nichts", "de", { isIgnored: ({ detail }) => ignored.has(detail) }).filter(({ code }) => code === "missing_placeholder");
  assert.deepEqual(found.map(({ detail }) => detail).filter((detail) => !ignored.has(detail)), names.slice(20).map((name) => `${name} is missing`));
  assert.equal(check(names.join(" "), "Nichts", "de").filter(({ code }) => code === "missing_placeholder").length, 20);
});

// ---------- speed ----------

// GitHub runs the tests on several kinds of machines (CI is set there): the same code took 36 ms on one of them and 98 ms
// on another that was busy. The limit there still finds checks that became several times slower.
const LIMIT = process.env.CI ? 150 : 50;

test(`1,000 texts take less than ${LIMIT} ms`, () => {
  const terms = Array.from({ length: 200 }, (_, i) => ({ term: `word${i}`, keep: i % 2 === 0, text: `từ${i}` }));
  const round = () => {
    const start = process.cpuUsage();
    for (let i = 0; i < 1000; i++) {
      const [source, text, language] = PAIRS[i % PAIRS.length];
      check(source, text, language, { terms, maxLength: 200 });
    }
    return process.cpuUsage(start).user / 1000;
  };
  // Other processes slow a round down, also in the time that is its own, so it is tried again for a while.
  let best = Infinity;
  for (let i = 0; i < 25 || (best >= LIMIT && i < 300); i++) best = Math.min(best, round());
  assert.ok(best < LIMIT, `${best.toFixed(1)} ms`);
});

test("no text of 100,000 characters takes long", () => {
  const units = ["a", " ", ".", "!", "?", "(", "()", "a (b) ", "<", "<a ", '<a b="', "<!--", "{", "}", "{a}", "{{", "%", "%s", "s%", "% s", "%(a", "1", "1,", "1 ", "\u00A0", "\n", "\\n", "&", "http://a", "http://b ", "a@b.c ", "{b} ", "1 file ", "a@", "@", "a@b.", "-", "$t(", "€", "🎉", "e\u0301", "\u0301", "語", "가", "a a ", "…", "'{", "{a, plural, ", "{a, plural, one {a} other {b}} ", "<b>", "<b>a</b>", '<x id="1"/>'];
  const languages = ["fr", "de", "es", "ja", "ar", "tr"];
  const terms = [{ term: "a", keep: false, text: "b" }];
  for (const [i, unit] of units.entries()) {
    const long = unit.repeat(Math.ceil(100_000 / unit.length));
    for (const [source, text] of [[long, long], ["Save {name} <b>1</b> (now) %s.", long], [long, "Lưu {name}."], [`x${long}x`, `y${long}y.`]]) {
      const start = performance.now();
      checkText({ source, text, language: languages[i % languages.length], baseLanguage: "en", maxLength: 100, terms });
      const ms = performance.now() - start;
      assert.ok(ms < 5000, `${JSON.stringify(unit)} takes ${ms.toFixed(0)} ms`);
    }
  }
});
