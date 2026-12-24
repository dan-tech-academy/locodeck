// Machine translation (worker/translate.ts): what the model is asked, which of its answers are taken,
// and where the words of a glossary stand in a text (public/js/terms.js). Runs without a server: a
// stand-in plays the model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MODEL, translateTexts } from "../worker/translate.ts";
import { termsIn } from "../public/js/terms.js";

// The model: `answer` gets each entry it is asked about, with how often its text was asked before, and
// gives the translation, nothing for one it leaves out, or an Error to fail the whole call.
function model(answer) {
  const calls = [];
  const asked = new Map();
  return {
    calls,
    entries: () => calls.flatMap((call) => call.entries),
    async run(name, input) {
      const entries = JSON.parse(input.messages[1].content);
      calls.push({ name, input, entries, system: input.messages[0].content });
      const translations = [];
      for (const entry of entries) {
        const before = asked.get(entry.text) ?? 0;
        asked.set(entry.text, before + 1);
        const text = await answer(entry, before);
        if (text instanceof Error) throw text;
        if (text !== undefined) translations.push({ n: entry.n, text });
      }
      return { choices: [{ message: { content: JSON.stringify({ translations }) } }] };
    },
  };
}

const CONTEXT = { source: "en", target: "vi", about: "", terms: [] };
const job = (text, key = "key", about = "") => ({ key, about, text });
async function translate(ai, texts, context = {}) {
  return translateTexts(ai, [texts].flat().map((it) => (typeof it === "string" ? job(it) : it)), { ...CONTEXT, ...context });
}

test("the model gets the key, its description, the app and the words of the glossary that the texts hold", async () => {
  const ai = model(({ text }) => `vi ${text}`);
  const terms = [
    { term: "stop", note: "where a bus halts", keep: false, text: "trạm" },
    { term: "Night Pass", note: "", keep: true, text: "" },
    { term: "seat", note: "", keep: false, text: "chỗ" },
  ];
  const texts = [job("Next stop", "ride.next", "Shown on the\n door"), job("Get the Night Pass", "pass.get")];
  assert.deepEqual(await translate(ai, texts, { about: "A night bus\nfor students", terms, target: "pt-BR" }), ["vi Next stop", "vi Get the Night Pass"]);
  assert.equal(ai.calls.length, 1);
  const [{ name, system, entries, input }] = ai.calls;
  assert.equal(name, MODEL);
  assert.deepEqual(entries, [
    { n: 0, key: "ride.next", about: "Shown on the door", text: "Next stop" },
    { n: 1, key: "pass.get", text: "Get the Night Pass" },
  ]);
  assert.match(system, /from English \(en\) to Brazilian Portuguese \(pt-BR\)/);
  assert.match(system, /^About the app: A night bus for students$/m);
  assert.match(system, /^- "stop" \(where a bus halts\): "trạm"$/m);
  assert.match(system, /^- "Night Pass": never translate it/m);
  assert.doesNotMatch(system, /seat/);
  assert.equal(input.chat_template_kwargs.enable_thinking, false);
});

test("an answer that lost or made up something is asked again with the reason, and then left out", async () => {
  // [text, a wrong answer, what is wrong, a right one]
  const cases = [
    ["Welcome back, {name}!", "Chào bạn!", /it lost \{name\}/, "Chào {name}!"],
    ["Hi {{name}}", "Chào {{ten}}", /it must have \{\{name\}\}/, "Chào {{name}}"],
    ["Page {0} of {1}", "Trang {0}", /it lost \{1\}/, "Trang {0} trên {1}"],
    ["For {user.name}", "Cho {user.ten}", /it lost \{user\.name\}/, "Cho {user.name}"],
    ["%1$s sent %2$d photos", "%1$s gửi ảnh", /%2\$d/, "%1$s gửi %2$d ảnh"],
    ["%(name)s left", "%(ten)s đã đi", /%\(name\)s/, "%(name)s đã đi"],
    ["We wrote to <b>{email}</b>.", "Đã viết cho {email}.", /<\/b>/, "Đã viết cho <b>{email}</b>."],
    ["<b>Now</b> open", "</b>Đang mở<b>", /open and close/, "<b>Đang</b> mở"],
    ['Tap <x id="1"/> to pay', "Chạm để trả", /<x id="1"\/>/, 'Chạm <x id="1"/> để trả'],
    ["Read https://example.com/faq now", "Đọc https://example.com/hoi", /example\.com\/faq/, "Đọc https://example.com/faq"],
    ["Hello", "Xin chào {name}", /\{name\} is not in the text/, "Xin chào"],
    ["Hello", "Xin chào ".repeat(20), /far longer/, "Xin chào"],
    ["Hello", undefined, null, "Xin chào"],
    ["Hello", "  ", null, "Xin chào"],
  ];
  for (const [text, wrong, why, right] of cases) {
    const ai = model((_, before) => (before ? right : wrong));
    assert.deepEqual(await translate(ai, text), [right], text);
    const again = ai.entries()[1];
    if (why) {
      assert.match(again.why, why, text);
      assert.equal(again.wrong, wrong.trim(), text);
    } else assert.equal("why" in again, false, text);
    const never = model(() => wrong);
    assert.deepEqual(await translate(never, text), [""], text);
    assert.equal(never.calls.length, 2, text);
  }
});

test("a term that is never translated has to stand in the answer", async () => {
  const terms = [{ term: "Night Pass", note: "", keep: true, text: "" }];
  const ai = model((_, before) => (before ? "Mua Night Pass" : "Mua vé đêm"));
  assert.deepEqual(await translate(ai, "Get the Night Pass", { terms }), ["Mua Night Pass"]);
  assert.match(ai.entries()[1].why, /"Night Pass"/);
  // as the text writes it is fine too
  assert.deepEqual(await translate(model(() => "MUA NIGHT PASS"), "GET THE NIGHT PASS", { terms }), ["MUA NIGHT PASS"]);
});

test("a plural goes out as one sentence for each form of the target language, with a number of that form", async () => {
  const polish = { 1: "Masz jeden bilet", 3: "Masz 3 bilety", 5: "Masz 5 biletów", 1.5: "Masz 1,5 biletu" };
  const ai = model(({ text }) => polish[/[\d.]+/.exec(text)?.[0] ?? 1]);
  const [text] = await translate(ai, "You have {count, plural, one {one ticket} other {# tickets}}", { target: "pl" });
  assert.equal(text, "{count, plural, one {Masz jeden bilet} few {Masz # bilety} many {Masz # biletów} other {Masz # biletu}}");
  assert.deepEqual(
    ai.entries().map(({ text, when }) => [text, when]),
    [
      ["You have one ticket", "the number is 1"],
      ["You have 3 tickets", undefined],
      ["You have 5 tickets", undefined],
      ["You have 1.5 tickets", undefined],
    ],
  );
});

test("the parts of a plural come back as they were: exact cases, an offset, the name of the number, # as a sign", async () => {
  const same = model(({ text }) => text);
  const back = async (text, target = "vi") => (await translate(same, text, { target }))[0];
  assert.equal(await back("{n, plural, =0 {No bus} one {# bus} other {# buses}} on line #5"), "{n, plural, =0 {No bus on line '#'5} other {# buses on line '#'5}}");
  assert.equal(await back("{count} {count, plural, one {item} other {items}} left", "de"), "{count, plural, one {{count} item left} other {{count} items left}}");
  assert.equal(
    await back("{n, plural, offset:1 =0 {Nobody} =1 {{name}} one {{name} and one more} other {{name} and # more}}", "de"),
    "{n, plural, offset:1 =0 {Nobody} =1 {{name}} one {{name} and one more} other {{name} and # more}}",
  );
  // the 3 of the text is no number of the plural, so another one stands for it
  assert.equal(await back("3 of {n, plural, one {# step} other {# steps}}"), "{n, plural, other {3 of # steps}}");
  assert.equal(await back("{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}} place", "de"), "{n, selectordinal, other {#rd place}}");
  assert.equal(await back("{who, select, she {She left} other {They left}} at {time}"), "{who, select, she {She left at {time}} other {They left at {time}}}");
  assert.equal(await back("{n, plural, =0 {} one {# new} other {# new}}"), "{n, plural, =0 {} other {# new}}");
  // Arabic digits are digits too
  const arabic = model(({ text }) => text.replace(/\d+/g, (n) => Number(n).toLocaleString("ar-EG", { useGrouping: false })));
  assert.match((await translate(arabic, "{n, plural, one {# day} other {# days}}", { target: "ar" }))[0], /few \{# days\} many \{# days\}/);
});

test("a number that the answer writes as a word is asked for again, unless the form has only that one", async () => {
  const words = model(({ text }, before) => (before ? text : text.replace("1 seat", "un asiento").replace("3 seats", "tres asientos")));
  assert.deepEqual(await translate(words, "{n, plural, one {# seat} other {# seats}}", { target: "es" }), ["{n, plural, one {un asiento} other {# seats}}"]);
  assert.match(words.entries().at(-1).why, /the number 3 in digits/);
  // the Russian "one" is for 21 too
  const russian = model(({ text }) => (text.startsWith("21") ? "одно место" : text));
  assert.deepEqual(await translate(russian, "{n, plural, one {# seat} other {# seats}}", { target: "ru" }), [""]);
});

test("a message with several plurals goes out whole, and is taken only with every form", async () => {
  const text = "{a, plural, one {# bus} other {# buses}} at {b, plural, one {# stop} other {# stops}}";
  const ai = model(({ text }) => text);
  assert.deepEqual(await translate(ai, text, { target: "pl" }), [""]);
  assert.match(ai.entries()[0].when, /ICU message.*one, few, many, other/);
  assert.match(ai.entries()[1].why, /missing plural form: few/);
  assert.deepEqual(await translate(ai, text, { target: "de" }), [text]);
});

test("spaces around a text stay, and what holds no words is never sent", async () => {
  const ai = model(() => "Từ");
  assert.deepEqual(await translate(ai, ["From ", "\n From", "{a} / {b}", "", "%d%%", "https://example.com"]), ["Từ ", "\n Từ", "{a} / {b}", "", "%d%%", "https://example.com"]);
  assert.deepEqual(ai.entries().map(({ text }) => text), ["From", "From"]);
});

test("a sentence that comes back as it was is asked for once more, and taken if it stays", async () => {
  const ai = model(({ text }) => text);
  assert.deepEqual(await translate(ai, ["Visa, Mastercard, PayPal, Apple Pay", "Visa"]), ["Visa, Mastercard, PayPal, Apple Pay", "Visa"]);
  assert.deepEqual(ai.entries().map(({ why }) => why), [undefined, undefined, "it was not translated"]);
  const british = model(({ text }) => text);
  await translate(british, "This one is the same there", { target: "en-GB" });
  assert.equal(british.calls.length, 1);
});

test("many texts go out in several calls side by side, and each answer finds its text", async () => {
  let running = 0;
  let most = 0;
  const ai = model(({ text }) => `vi ${text}`);
  const run = ai.run;
  ai.run = async (...args) => {
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    return run(...args);
  };
  const texts = Array.from({ length: 100 }, (_, i) => `Text number ${i}`);
  assert.deepEqual(await translate(ai, texts), texts.map((text) => `vi ${text}`));
  assert.ok(ai.calls.length > 5 && ai.calls.every(({ entries }) => entries.length <= 12));
  assert.ok(most > 1 && most <= 6, `${most} at once`);
});

test("one failed call costs nothing but a second try, and only when all of them fail it throws", async () => {
  const once = model((_, before) => (before ? "Lưu" : new Error("no backend")));
  assert.deepEqual(await translate(once, "Save"), ["Lưu"]);
  await assert.rejects(translate(model(() => new Error("no backend")), ["Save", "Back"]), /no backend/);
  const half = model(({ text }) => (text.startsWith("bad") ? new Error("no backend") : "tốt"));
  const long = (word) => `${word} ${"x".repeat(3999)}`;
  assert.deepEqual(await translate(half, [long("bad"), "good"]), ["", "tốt"]);
  // a call that never comes back counts as failed
  await assert.rejects(translateTexts({ run: () => new Promise(() => {}) }, [job("Save")], CONTEXT, 0.01), /took too long/);
  // an answer that is no JSON is no answer
  assert.deepEqual(await translateTexts({ run: async () => ({ choices: [{ message: { content: "Sure! Here" } }] }) }, [job("Save")], CONTEXT), [""]);
  assert.deepEqual(await translateTexts({ run: async () => ({ response: { translations: [{ n: 0, text: "Lưu" }, { n: 7, text: "x" }, null] } }) }, [job("Save")], CONTEXT), ["Lưu"]);
});

test("the words of a glossary are found as people write them, the longer one first, and never in code", () => {
  const terms = ["stop", "pass", "Night Pass", "C++", "停留所", "vé"].map((term) => ({ term }));
  const found = (text) => termsIn(text, terms).map(({ entry, start, end }) => [entry.term, text.slice(start, end)]);
  assert.deepEqual(found("Stops near you: 3 stops"), [["stop", "Stops"], ["stop", "stops"]]);
  assert.deepEqual(found("Your Night Pass, or a pass"), [["Night Pass", "Night Pass"], ["pass", "pass"]]);
  assert.deepEqual(found("nonstop stopper passport"), []);
  assert.deepEqual(found("the stop's name"), [["stop", "stop's"]]);
  assert.deepEqual(found("{stop} <stop> {{stop}} %(stop)s {stop, plural, other {x}}"), []);
  assert.deepEqual(found("次の停留所です"), [["停留所", "停留所"]]);
  assert.deepEqual(found("Mua vé, vét"), [["vé", "vé"]]);
  assert.deepEqual(found("Learn C++ now"), [["C++", "C++"]]);
  assert.deepEqual(termsIn("", terms), []);
  assert.deepEqual(termsIn("text", [{ term: " " }]), []);
});
