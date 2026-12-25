// The window that a site opens to edit one of its texts, with a page that plays the site: the messages that
// packages/react/EDITING.md promises, what the person sees and what the site may learn. Needs Chromium.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE } from "./strings-api.mjs";
import { newWorld, open, SKIP, tooSmall, until } from "./browser-dashboard.mjs";

const SITE = "https://shop.example";
const PAGE = `<!doctype html><title>Shop</title><button>Edit</button><script>
  heard = []; press = null;
  addEventListener("message", ({ source, origin, data }) => {
    if (source !== win) return;
    heard.push({ origin, ...data });
    if (data.locodeck === "ready" && press) win.postMessage(press, "*");
  });
  let win;
  document.querySelector("button").onclick = () => (win = window.open(${JSON.stringify(`${BASE}/edit`)}, "_blank", "popup,width=480,height=680"));
  say = (data) => win.postMessage(data, "*");
</script>`;
const press = (address, strings, more = {}) => ({ locodeck: "edit", version: 1, project: address, language: "vi", languages: ["vi", "en"], strings: strings.map((key) => ({ namespace: "default", key, language: "vi", where: "text", seen: true })), ...more });

/** A site with a text pressed, and the window that this opens. */
async function pressOn(user, slug, message, { at = SITE, touch = false } = {}) {
  const dashboard = await open(user, slug, "#/device", { width: touch ? 390 : 480, height: 680, touch });
  const context = dashboard.page.context();
  await context.route(/\.example\//, (route) => route.fulfill({ contentType: "text/html", body: PAGE }));
  const site = await context.newPage();
  await site.goto(`${at}/`);
  await site.evaluate((it) => (press = it), message);
  const errors = [];
  const [win] = await Promise.all([context.waitForEvent("page"), site.click("button")]);
  win.setDefaultTimeout(10_000);
  win.on("pageerror", (err) => errors.push(String(err)));
  const heard = () => site.evaluate(() => heard);
  // the first moment of a window counts for nothing
  const settle = () => win.waitForTimeout(550);
  return {
    win,
    site,
    heard,
    settle,
    area: win.locator("textarea"),
    after: win.locator(".win__after"),
    say: (data) => site.evaluate((it) => say(it), data),
    changes: async () => (await heard()).filter((it) => it.locodeck === "changed"),
    async close() {
      await dashboard.close();
      assert.deepEqual(errors, []);
    },
  };
}

async function newSite(texts, delivery = {}, { listed = true, ...world } = {}) {
  const w = await newWorld(texts, { name: "win", ...world });
  if (listed) await w.project.ok("POST", "/sites", { origin: SITE });
  return { ...w, delivery: await w.project.ok("POST", "/deliveries", delivery) };
}

test("a text is changed in the window, stored, and told to the site that asked", { skip: SKIP }, async () => {
  const w = await newSite({ pay: { en: "Pay {amount}", vi: "Trả {amount}" }, form: { en: "Pay now" } });
  const it = await pressOn(w.owner, w.slug, press(w.delivery.url, ["pay", "form"]));
  await it.area.waitFor();
  assert.equal(await it.win.locator(".win__top b").innerText(), "shop.example");
  assert.equal(await it.area.inputValue(), "Trả {amount}");
  assert.match(await it.win.locator(".win__source").innerText(), /Pay \{amount\}/);
  const save = it.win.getByRole("button", { name: "Save" });
  assert.equal(await save.isDisabled(), true, "nothing was typed");
  await it.settle();
  await it.area.fill("Thanh toán");
  // the placeholder that is missing is one press away
  await it.win.getByRole("button", { name: "Insert {amount}" }).click();
  await save.click();
  await it.after.getByText("On the site within a minute").waitFor();
  assert.deepEqual(await it.heard(), [
    { origin: BASE, locodeck: "ready", version: 1 },
    { origin: BASE, locodeck: "got", version: 1 },
    { origin: BASE, locodeck: "changed", version: 1, namespace: "default", key: "pay", language: "vi", text: "Thanh toán{amount}" },
  ]);
  assert.equal((await w.texts("vi")).pay, "Thanh toán{amount}");
  // the other text of the press has no Vietnamese one yet
  await it.win.locator('[data-at="1"]').click();
  assert.equal(await it.area.inputValue(), "");
  await it.win.locator('[data-tag="en"]').click();
  assert.equal(await it.area.inputValue(), "Pay now");
  await it.area.fill("Pay today");
  await it.area.press("Control+Enter");
  await until(it.changes, (all) => all.length === 2);
  assert.deepEqual((await it.changes())[1], { origin: BASE, locodeck: "changed", version: 1, namespace: "default", key: "form", language: "en", text: "Pay today" });
  await it.close();
});

test("a site that is not on the list is asked about before anything of the project shows", { skip: SKIP }, async () => {
  const w = await newSite({ pay: { en: "Pay", vi: "Trả" } }, {}, { listed: false });
  const it = await pressOn(w.owner, w.slug, press(w.delivery.url, ["pay"]));
  const yes = it.win.getByRole("button", { name: "Yes, edit" });
  await yes.waitFor();
  assert.doesNotMatch(await it.win.locator("#app, body").first().innerText(), new RegExp(`Trả|${w.slug}`));
  // a press that was meant for the site, a moment after the window came
  await yes.click();
  assert.equal(await it.area.count(), 0);
  await it.settle();
  await yes.click();
  await it.area.waitFor();
  assert.deepEqual((await w.project.ok("GET", "/sites")).data.map((site) => site.origin), [SITE]);
  await it.close();

  // whoever may not manage the project lets it in for this time
  const writer = await w.join("writer", "translate", ["vi"]);
  const other = await pressOn(writer, w.slug, press(w.delivery.url, ["pay"]), { at: "https://preview.example" });
  await other.win.getByRole("button", { name: "Yes, edit" }).waitFor();
  assert.equal(await other.win.locator("[data-keep]").count(), 0);
  await other.settle();
  await other.win.getByRole("button", { name: "Yes, edit" }).click();
  await other.area.waitFor();
  // English is not theirs to write
  await other.win.locator('[data-tag="en"]').click();
  assert.equal(await other.area.getAttribute("readonly"), "");
  assert.equal(await other.win.getByRole("button", { name: "Save" }).count(), 0);
  assert.equal((await w.project.ok("GET", "/sites")).data.length, 1);
  await other.close();
});

test("the site hears nothing of a text that is not public yet", { skip: SKIP }, async () => {
  const w = await newSite({ pay: { en: "Pay", vi: "Trả" } }, { state: "reviewed" });
  const writer = await w.join("writer", "translate", ["vi"]);
  const it = await pressOn(writer, w.slug, press(w.delivery.url, ["pay"]));
  await it.area.waitFor();
  await it.settle();
  await it.area.fill("Trả tiền");
  await it.win.getByRole("button", { name: "Save" }).click();
  await it.after.getByText("once it’s approved").waitFor();
  assert.deepEqual(await it.changes(), []);
  await it.close();

  // a reviewer approves it with the same press
  const owner = await pressOn(w.owner, w.slug, press(w.delivery.url, ["pay"]));
  await owner.area.waitFor();
  await owner.settle();
  await owner.area.fill("Trả ngay");
  await owner.win.getByRole("button", { name: "Save and approve" }).click();
  await until(owner.changes, (all) => all.length);
  assert.deepEqual((await owner.changes()).map(({ text }) => text), ["Trả ngay"]);
  await owner.close();
});

test("a text whose approval failed is approved with the next press", { skip: SKIP }, async () => {
  const w = await newSite({ pay: { en: "Pay", vi: "Trả" } }, { state: "reviewed" });
  const it = await pressOn(w.owner, w.slug, press(w.delivery.url, ["pay"]));
  await it.area.waitFor();
  const calls = [];
  it.win.on("request", (request) => calls.push(`${request.method()} ${new URL(request.url()).pathname.split("/").slice(4).join("/")}`));
  await it.win.route("**/translations/review", (route) => route.fulfill({ status: 503, contentType: "application/json", body: '{"error":{"code":"database_unavailable","message":"Try again in a minute"}}' }));
  const save = it.win.getByRole("button", { name: "Save and approve" });
  await it.settle();
  await it.area.fill("Thanh toán");
  await save.click();
  await it.win.locator(".oops").getByText("Try again in a minute").waitFor();
  assert.equal((await w.texts("vi")).pay, "Thanh toán");
  assert.deepEqual([await save.isEnabled(), await it.changes()], [true, []]);
  await it.win.unroute("**/translations/review");
  await save.click();
  await it.after.getByText("On the site within a minute").waitFor();
  assert.deepEqual((await it.changes()).map(({ text }) => text), ["Thanh toán"]);
  assert.equal(await save.isDisabled(), true);
  assert.deepEqual(calls.filter((call) => /^(PUT|POST) translations/.test(call)), ["PUT translations", "POST translations/review", "POST translations/review"]);
  await it.close();
});

test("a stranger, a wrong message and a string that is gone", { skip: SKIP }, async () => {
  const w = await newSite({ pay: { en: "Pay", vi: "Trả" } });
  const stranger = await newWorld(null, { name: "stranger" });
  const it = await pressOn(stranger.owner, stranger.slug, press(w.delivery.url, ["pay"]));
  await it.win.getByText("You can’t edit here").waitFor();
  // for the site this looks like any other press
  assert.deepEqual((await it.heard()).map(({ locodeck }) => locodeck), ["ready", "got"]);
  await it.close();

  const none = await pressOn(w.owner, w.slug, null);
  await until(none.heard, (all) => all.length);
  for (const wrong of ["edit", null, {}, press(w.delivery.url, []), { ...press(w.delivery.url, ["pay"]), version: 2 }, press("x".repeat(501), ["pay"]), press(w.delivery.url, [{}])]) await none.say(wrong);
  await none.win.waitForTimeout(200);
  assert.deepEqual((await none.heard()).map(({ locodeck }) => locodeck), ["ready"]);
  await none.say(press(w.delivery.url, ["gone"]));
  await none.win.getByText("This text is gone").waitFor();
  await none.close();
  // from the address of a site that has no https
  const plain = await pressOn(w.owner, w.slug, press(w.delivery.url, ["pay"]), { at: "http://shop.example" });
  await until(plain.heard, (all) => all.length);
  await plain.win.waitForTimeout(200);
  assert.deepEqual((await plain.heard()).map(({ locodeck }) => locodeck), ["ready"]);
  await plain.close();
});

test("another press asks first when something is typed and not saved", { skip: SKIP }, async () => {
  const w = await newSite({ pay: { en: "Pay", vi: "Trả" }, home: { en: "Home", vi: "Trang chủ" } });
  const it = await pressOn(w.owner, w.slug, press(w.delivery.url, ["pay"]));
  await it.area.waitFor();
  await it.settle();
  await it.area.fill("Trả tiền");
  await it.say(press(w.delivery.url, ["home"]));
  await it.after.getByText("This text isn’t saved").waitFor();
  assert.equal(await it.area.inputValue(), "Trả tiền");
  await it.win.getByRole("button", { name: "Stay" }).click();
  assert.equal(await it.area.inputValue(), "Trả tiền");
  await it.say(press(w.delivery.url, ["home"]));
  await it.win.getByRole("button", { name: "Drop it" }).click();
  await until(() => it.area.inputValue(), (text) => text === "Trang chủ");
  assert.equal(await it.area.inputValue(), "Trang chủ");
  assert.equal((await w.texts("vi")).pay, "Trả");
  await it.close();
});

test("somebody who is not signed in signs in there, and a window without a site says so", { skip: SKIP }, async () => {
  const w = await newSite({ pay: { en: "Pay", vi: "Trả" } });
  const it = await pressOn({ token: "" }, w.slug, press(w.delivery.url, ["pay"]));
  await it.win.getByText("Log in to edit").waitFor();
  assert.equal(await it.win.locator(".win__top b").innerText(), "shop.example");
  await it.settle();
  await it.win.locator('input[type="email"]').fill(w.owner.email);
  await it.win.locator('input[type="password"]').fill("password123");
  await it.win.locator('[data-auth] [type="submit"]').click();
  await it.area.waitFor();
  assert.equal(await it.area.inputValue(), "Trả");
  await it.close();

  const alone = await open(w.owner, w.slug, "#/edit");
  await alone.page.getByText("This site keeps its windows apart").waitFor();
  await alone.close();
});

test("the window fits a phone", { skip: SKIP }, async () => {
  const w = await newSite({ pay: { en: "Pay {amount} to the shop before the end of the month", vi: "Trả {amount}" }, form: { en: "Pay", vi: "Trả" } });
  const it = await pressOn(w.owner, w.slug, press(w.delivery.url, ["pay", "form"]), { touch: true });
  await it.area.waitFor();
  assert.deepEqual(await tooSmall(it.win), []);
  await it.close();
});
