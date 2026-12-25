// Which strings stand near one another (worker/near.ts), judged by their keys. Runs without a server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { compareKeys, nearStrings } from "../worker/near.ts";

const named = (keys) => keys.map((key) => ({ key, text: `Text of ${key}` }));
const near = (keys, key, most) => nearStrings(named(keys), [key], most).get(key)?.map((it) => it.key);
// strings of other screens, so that the namespace is more than one screen
const OTHERS = Array.from({ length: 30 }, (_, i) => `x${i}.title`);

test("the strings whose keys share the longest beginning are near, in the order of the keys", () => {
  const keys = [...OTHERS, "cart.pay.title", "cart.pay.button", "cart.pay.hint", "cart.title", "cart.empty", "profile.pay.title", "cartoon.title"];
  assert.deepEqual(near(keys, "cart.pay.button"), ["cart.empty", "cart.pay.hint", "cart.pay.title", "cart.title"]);
  assert.deepEqual(near(keys, "cart.pay.button", 2), ["cart.pay.hint", "cart.pay.title"]);
  assert.deepEqual(near(keys, "cart.title", 1), ["cart.pay.title"]);
  assert.deepEqual(near(keys, "profile.pay.title"), []);
});

test("of many that share the same beginning the closest on both sides are near, and numbers count", () => {
  const keys = [...OTHERS, ...Array.from({ length: 40 }, (_, i) => `t_${i}`)];
  assert.deepEqual(near(keys, "t_10"), ["t_6", "t_7", "t_8", "t_9", "t_11", "t_12", "t_13", "t_14"]);
  assert.deepEqual(near(keys, "t_0"), ["t_1", "t_2", "t_3", "t_4", "t_5", "t_6", "t_7", "t_8"]);
  assert.deepEqual(near(keys, "t_39", 3), ["t_36", "t_37", "t_38"]);
});

test("keys of every style have parts", () => {
  for (const [key, close, far] of [
    ["checkoutPayTitle", "checkoutPayHint", "checkoutTitle"],
    ["checkout_pay_title", "checkout_pay_hint", "checkout_title"],
    ["checkout-pay-title", "checkout-pay-hint", "checkout-title"],
    ["Checkout / Pay / title", "Checkout / Pay / hint", "Checkout / title"],
    ["CHECKOUT_PAY_TITLE", "CHECKOUT_PAY_HINT", "CHECKOUT_TITLE"],
    ["thanh_toán.tiêu_đề", "thanh_toán.tiêu_chí", "thanh_khoản"],
    ["checkout[0].label", "checkout[0].hint", "checkout[1].label"],
  ])
    assert.deepEqual(near([...OTHERS, key, close, far], key, 1), [close], key);
});

test("a small namespace is one screen, and a large one with keys that share nothing says nothing", () => {
  assert.deepEqual(near(["title", "pay", "total"], "pay"), ["title", "total"]);
  assert.deepEqual(near([...OTHERS, "title", "pay", "total"], "pay"), []);
});

test("strings without a text are not near, and what a string has comes along", () => {
  const strings = [
    { key: "a.one", text: "One", translation: "Một" },
    { key: "a.two", text: " " },
    { key: "a.three", text: "Three" },
  ];
  const found = nearStrings(strings, ["a.three", "a.one", "a.gone"]);
  assert.deepEqual([...found], [["a.three", [strings[0]]], ["a.one", [strings[2]]]]);
});

test("the strings near a page of a large namespace are found in no time", () => {
  const keys = Array.from({ length: 50_000 }, (_, i) => `screen${i % 500}.block${i % 7}.text${i}`);
  const start = performance.now();
  const found = nearStrings(named(keys), keys.slice(0, 100));
  assert.ok(found.get(keys[0]).every(({ key }) => key.startsWith("screen0.")));
  // a key of nothing but parts that all others share
  nearStrings(named(Array.from({ length: 200 }, (_, i) => "a.".repeat(200) + i)), ["a.".repeat(200) + 1]);
  assert.ok(performance.now() - start < 3000, `${performance.now() - start} ms`);
});

test("the keys that stand side by side here are in the same order everywhere", () => {
  const keys = ["t_10", "t_9", "cart.pay", "cartTitle", "b", "B", "cart", "t"];
  const sorted = [...keys].sort(compareKeys);
  assert.deepEqual(sorted.filter((key) => key.startsWith("t")), ["t", "t_9", "t_10"]);
  assert.deepEqual([...keys].reverse().sort(compareKeys), sorted);
  assert.equal(compareKeys("a.b", "a.b"), 0);
});
