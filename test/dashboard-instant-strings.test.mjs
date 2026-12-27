// The Strings page and its trash, where people spend their day: they open as they were left, a change shows with
// the press that makes it, and what the server refuses is said without losing a text. The API is slowed down
// here, since over a fast one nobody would see the difference.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SKIP, newWorld, open, until } from "./browser-dashboard.mjs";
import { call } from "./strings-api.mjs";

const LAG = 400;
const slowly = (page) => page.route(/\/v1\//, (route) => setTimeout(() => route.fallback().catch(() => {}), LAG));
const many = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`key.${String(i).padStart(3, "0")}`, { en: `Text ${i}`, ...(i % 2 ? { vi: `Chữ ${i}` } : {}) }]));
const TRIP = { "a.buy": { en: "Buy a ticket", vi: "Mua vé", ja: "切符を買う" }, "b.pay": { en: "Pay", vi: "Trả tiền" }, "c.late": { en: "Late" }, "d.seat": { en: "Seat" } };

// Goes to an address of the project and writes down each frame until the page has been there for a while.
const visit = (page, hash, ms = 1500) =>
  page.evaluate(
    ([hash, ms]) =>
      new Promise((done) => {
        const old = document.querySelector(".page > .view");
        const start = performance.now();
        const [frames, tasks] = [[], []];
        const watch = new PerformanceObserver((list) => tasks.push(...list.getEntries().map((e) => Math.round(e.duration))));
        watch.observe({ type: "longtask" });
        location.hash = hash;
        const look = () => {
          const view = document.querySelector(".page > .view");
          const at = Math.round(performance.now() - start);
          frames.push({ at, isNew: view !== old, isEmpty: Boolean(view?.querySelector(".bone, .bones, [data-coming]")) || !view?.textContent.trim(), strings: view?.querySelectorAll(".srow[data-id], .gone[data-id]").length });
          if (at > ms) return done({ frames, tasks });
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
    [hash, ms],
  );
const firstNew = ({ frames }) => frames.find((f) => f.isNew);

test("the strings and the trash open again as they were left, and what is new comes in where it stands", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(many(120));
  await world.project.ok("DELETE", "/keys/key.119?namespace=default");
  const s = await open(world.owner, world.slug, "", { motion: true, before: slowly });
  const { page } = s;
  await page.locator('.tube[data-tag="vi"]').waitFor();
  const at = (path) => `#/p/${world.slug}${path}`;
  for (const path of ["/translations", "/trash"]) {
    const first = await visit(page, at(path));
    assert.deepEqual(first.frames.filter((f) => f.isNew && f.isEmpty), [], `${path}: the page before stays until this one is there`);
  }
  await world.write({ "key.002": { vi: "Chữ mới" } });
  s.asked.length = 0;
  const again = await visit(page, at("/translations"));
  assert.ok(firstNew(again).at < 100, `it was open before: ${firstNew(again).at}`);
  assert.equal(firstNew(again).strings, 100);
  assert.deepEqual(again.frames.filter((f) => f.isNew && (f.isEmpty || f.strings < 100)), []);
  const lists = s.asked.filter((a) => a.includes("/translations/matrix"));
  assert.equal(lists.length, 1, `the list is asked for once: ${lists.join(", ")}`);
  await s.row("key.002").getByText("Chữ mới").waitFor();
  assert.equal(await page.locator(".srow.is-coming").count(), 0, "all of it is drawn");

  const trash = await visit(page, at("/trash"));
  assert.ok(firstNew(trash).at < 100, `${firstNew(trash).at}`);
  assert.deepEqual(trash.frames.filter((f) => f.isNew && (f.isEmpty || f.strings !== 1)), []);
  await s.close();
});

test("what comes in behind an open page takes nothing from under a hand", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(many(60));
  const s = await open(world.owner, world.slug, "", { motion: true, before: slowly });
  const { page } = s;
  await page.locator('.tube[data-tag="vi"]').waitFor();
  const strings = `#/p/${world.slug}/translations`;
  await visit(page, strings);
  await visit(page, `#/p/${world.slug}/trash`);
  // above the text that somebody is in a line grows, one comes in and one is gone
  await world.write({ "key.001": { vi: "Một dòng dài hơn nhiều so với lúc trước, ".repeat(6) }, "key.000a": { en: "New here" } });
  await world.project.ok("DELETE", "/keys/key.003?namespace=default");
  await page.evaluate((hash) => (location.hash = hash), strings);
  await s.row("key.030").locator('[data-nav="vi"]').click();
  const area = page.locator(".cell--open textarea");
  await area.fill("Đang viết dở");
  await area.evaluate((node) => {
    node.dataset.mine = "1";
    window.tops = [];
    const look = () => {
      window.tops.push(Math.round(node.getBoundingClientRect().top));
      requestAnimationFrame(look);
    };
    setTimeout(look, 600);
  });
  await s.row("key.000a").waitFor({ state: "attached" });
  await until(() => s.row("key.003").count(), (n) => n === 0);
  await page.waitForTimeout(700);
  assert.equal(await page.locator('.cell--open textarea[data-mine="1"]').inputValue(), "Đang viết dở");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.mine), "1");
  const tops = await page.evaluate(() => window.tops);
  assert.ok(Math.max(...tops) - Math.min(...tops) <= 1, `the text stands still: ${[...new Set(tops)].join(", ")}`);
  await s.close();
});

test("another filter or language leaves the strings there until the new ones are", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...TRIP, "e.flawed": { en: "Pay {sum}", vi: "Trả" } });
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { motion: true, before: slowly });
  const { page } = s;
  // the account is told its language, and after a write nothing that was read before counts as new
  await until(async () => s.asked.includes("PATCH /me"), Boolean);
  await page.waitForTimeout(LAG + 200);
  // presses something, and says for each frame what the page showed
  const press = (sel) =>
    page.evaluate(
      (sel) =>
        new Promise((done) => {
          document.querySelector(sel).click();
          const start = performance.now();
          const seen = [];
          const look = () => {
            const view = document.querySelector(".page > .view");
            const now = { pressed: document.querySelector(sel).getAttribute("aria-pressed"), keys: [...view.querySelectorAll(".srow .src__key")].map((x) => x.textContent.trim()).join(), columns: view.querySelectorAll(".srow:first-child .slot").length, bones: view.querySelectorAll(".bone, .bones").length };
            if (JSON.stringify(seen.at(-1)) !== JSON.stringify(now)) seen.push(now);
            if (performance.now() - start > 1600) return done(seen);
            requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        }),
      sel,
    );
  const all = "a.buy,b.pay,c.late,d.seat,e.flawed";
  const missing = await press('[data-filter="missing"]');
  assert.deepEqual(missing.map((x) => x.keys), [all, "c.late,d.seat"]);
  const fix = await press('[data-filter="fix"]');
  assert.deepEqual(fix.map((x) => x.keys), ["c.late,d.seat", "e.flawed"]);
  await press('[data-filter="all"]');
  const back = await press('[data-filter="missing"]');
  assert.deepEqual(back.map((x) => x.keys), ["c.late,d.seat"], "what was there a moment ago is there at once");
  await press('[data-filter="all"]');
  const added = await press('[data-deck] [data-tag="ja"]');
  assert.deepEqual(added.map((x) => [x.pressed, x.columns]), [["true", 1], ["true", 2]], "a language comes in with its texts");
  assert.deepEqual((await press('[data-deck] [data-tag="vi"]')).map((x) => [x.pressed, x.columns]), [["false", 1]]);
  assert.deepEqual([...missing, ...fix, ...back, ...added].filter((x) => x.bones), []);
  await s.close();
});

// Presses keys and answers with how long it took until another cell stood open with the keyboard in it.
const timeOfNext = async (page, keys) => {
  await page.evaluate(() => {
    window.took = null;
    const last = document.querySelector(".cell--open");
    const pressed = (e) => {
      if (e.key !== "Enter") return;
      removeEventListener("keydown", pressed, true);
      const look = () => {
        const now = document.querySelector(".cell--open");
        if (now && now !== last && now.contains(document.activeElement)) window.took = performance.now() - e.timeStamp;
        else requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    };
    addEventListener("keydown", pressed, true);
  });
  await page.keyboard.press(keys);
  await page.waitForFunction(() => window.took !== null);
  return page.evaluate(() => Math.round(window.took));
};
const cellOf = (s, key, tag = "vi") => s.row(key).locator(tag === "en" ? ".src" : `.slot[data-tag="${tag}"]`);
const OPEN = ".cell--open:not(.ghosts *)";
const typed = (s) => s.page.locator(`${OPEN} .paper textarea`);
const asksToStay = (page) => page.evaluate(() => !dispatchEvent(new Event("beforeunload", { cancelable: true })));
// Lets every text that is stored fail as `answer` says, while there is one, and writes down what was sent.
const refusing = async (page) => {
  const state = { answer: null, sent: [] };
  await page.route(/\/v1\/projects\/[^/]+\/translations(\/review)?$/, async (route) => {
    const request = route.request();
    if (!["PUT", "POST"].includes(request.method())) return route.fallback();
    const { key, language, text, action } = request.postDataJSON();
    state.sent.push(`${key} ${language} ${text ?? action}`);
    const { answer } = state;
    if (!answer) return route.fallback();
    await new Promise((go) => setTimeout(go, LAG));
    return answer === "gone" ? route.abort() : route.fulfill({ status: answer.status, json: { error: { code: answer.code || "internal", message: answer.message } } });
  });
  return state;
};

test("a text is stored behind its cell, and the next one is open at once", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...TRIP, "e.gate": { en: "Gate", vi: "Cổng" }, "f.map": { en: "Map" } });
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { motion: true, before: slowly });
  const { page } = s;
  const counts = () => s.texts('[data-filter="missing"], [data-filter="review"], [data-filter="done"]');
  assert.deepEqual(await counts(), ["Missing 3", "Review 3", "Done 0"]);
  await s.write("c.late", "vi");
  await typed(s).fill("Trễ");
  const saved = page.waitForResponse((r) => r.request().method() === "PUT");
  const took = await timeOfNext(page, "Control+Enter");
  assert.ok(took < 100, `the next one is open after ${took} ms`);
  await page.keyboard.type("Ghế");
  assert.deepEqual(await counts(), ["Missing 2", "Review 4", "Done 0"]);
  assert.match(await cellOf(s, "c.late").innerText(), /Trễ/);
  assert.deepEqual(await world.texts("vi"), { "a.buy": "Mua vé", "b.pay": "Trả tiền", "c.late": "", "d.seat": "", "e.gate": "Cổng", "f.map": "" }, "the server has not answered yet");
  assert.equal((await saved).status(), 200);
  assert.equal(await typed(s).inputValue(), "Ghế", "the answer takes nothing from what is typed meanwhile");

  // an approval of what was just typed is the same press
  await page.keyboard.press("Control+Shift+Enter");
  assert.deepEqual(await counts(), ["Missing 1", "Review 4", "Done 1"]);
  await page.keyboard.press("Escape");
  // and taken back in the cell, which stays open
  const box = await s.write("d.seat", "vi");
  const mark = box.locator('[data-do="approve"]');
  assert.equal(await mark.getAttribute("aria-pressed"), "true");
  await mark.click();
  assert.equal(await mark.getAttribute("aria-pressed"), "false");
  assert.deepEqual(await counts(), ["Missing 1", "Review 5", "Done 0"]);

  // several in a row: the last one counts, and an answer that comes late brings no older text back
  for (const text of ["Một", "Hai", "Ba"]) {
    await s.write("a.buy", "vi");
    await typed(s).fill(text);
    await page.keyboard.press("Control+Enter");
  }
  const seen = await page.evaluate(
    () =>
      new Promise((done) => {
        const seen = new Set();
        const start = performance.now();
        const look = () => {
          seen.add(document.querySelector('.srow [data-tag="vi"] .cell__text').textContent);
          if (performance.now() - start > 2500) done([...seen]);
          else requestAnimationFrame(look);
        };
        look();
      }),
  );
  assert.deepEqual(seen, ["Ba"]);
  const { "a.buy": last, "d.seat": seat } = await world.texts("vi");
  assert.deepEqual([last, seat], ["Ba", "Ghế"]);
  assert.deepEqual(await counts(), ["Missing 1", "Review 5", "Done 0"], "the figures of the server are the same");
  await s.close();
});

test("a text that is not stored stays in its cell, with a way to store it", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...TRIP, "e.gate": { en: "Gate", vi: "Cổng" } });
  let api;
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { motion: true, mayFail: true, before: async (page) => (await slowly(page), (api = await refusing(page))) });
  const { page } = s;
  const counts = () => s.texts('[data-filter="missing"], [data-filter="review"]');
  assert.equal(await asksToStay(page), false);
  api.answer = { status: 500, message: "Something went wrong" };
  await s.write("c.late", "vi");
  await typed(s).fill("Trễ");
  await page.keyboard.press("Control+Enter");
  await typed(s).fill("Đang gõ");
  const lost = cellOf(s, "c.late");
  await lost.locator(".unsaved").waitFor();
  assert.match(await lost.innerText(), /Didn’t save[^]*Trễ[^]*Something went wrong[^]*Try again/);
  assert.deepEqual(await counts(), ["Missing 2", "Review 3"], "nothing is counted that is not stored");
  assert.equal(await typed(s).inputValue(), "Đang gõ", "and the cell that is open is left alone");
  assert.equal(await page.evaluate(() => document.activeElement.tagName), "TEXTAREA");
  assert.equal(await asksToStay(page), true);

  // refused once more, then taken
  const again = lost.getByRole("button", { name: "Try again" });
  api.answer = { status: 422, code: "validation_error", message: "The text is too long" };
  await again.click();
  await until(() => lost.locator(".unsaved").count(), (n) => n === 0);
  await lost.locator(".unsaved").getByText("The text is too long").waitFor();
  assert.equal(await s.focused(), "Try again", "and the keyboard is at the button again");
  api.answer = null;
  api.sent.length = 0;
  await again.click();
  assert.equal(await lost.locator(".unsaved").count(), 0);
  await until(() => world.texts("vi"), (now) => now["c.late"] === "Trễ");
  assert.ok(api.sent.includes("c.late vi Trễ"), api.sent.join(", "));

  // opened again it holds the text and what went wrong, and saving it there sends it as well
  await until(() => asksToStay(page), (is) => !is);
  api.answer = { status: 500, message: "Something went wrong" };
  await s.write("a.buy", "vi");
  await typed(s).fill("Mua vé ngay");
  await cellOf(s, "e.gate").locator(".cell").click();
  await cellOf(s, "a.buy").locator(".unsaved").waitFor();
  api.answer = null;
  await cellOf(s, "a.buy").locator(".cell").click();
  assert.equal(await typed(s).inputValue(), "Mua vé ngay");
  assert.match(await page.locator(`${OPEN} .oops`).innerText(), /Something went wrong/);
  await page.keyboard.press("Control+Enter");
  await until(() => world.texts("vi"), (now) => now["a.buy"] === "Mua vé ngay");

  // closing it with Escape lets go of it
  api.answer = { status: 500, message: "Something went wrong" };
  await s.write("e.gate", "vi");
  await typed(s).fill("Cửa");
  await cellOf(s, "a.buy").locator(".cell").click();
  await cellOf(s, "e.gate").locator(".unsaved").waitFor();
  await cellOf(s, "e.gate").locator(".cell").click();
  await page.keyboard.press("Escape");
  assert.match(await cellOf(s, "e.gate").innerText(), /Cổng/);
  assert.equal(await cellOf(s, "e.gate").locator(".unsaved").count(), 0);
  await s.close();
});

test("texts that found no network are sent when it is back, and wait until then", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...TRIP, "e.gate": { en: "Gate", vi: "Cổng" } });
  let api;
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { motion: true, mayFail: true, before: async (page) => (await slowly(page), (api = await refusing(page))) });
  const { page } = s;
  api.answer = "gone";
  for (const [key, text] of [["a.buy", "Mua"], ["b.pay", "Trả"], ["e.gate", "Cửa"]]) {
    await s.write(key, "vi");
    await typed(s).fill(text);
  }
  await s.write("a.buy", "en");
  await typed(s).fill("Buy a ticket now");
  await cellOf(s, "c.late").locator(".cell").click();
  await page.keyboard.type("Còn đang viết");
  await until(() => page.locator(".unsaved").count(), (n) => n === 4);
  assert.equal(await page.locator(".unsaved").getByRole("button", { name: "Try again" }).count(), 4);
  assert.match(await cellOf(s, "a.buy", "en").innerText(), /Buy a ticket now[^]*Cannot reach the server/);
  assert.equal(await asksToStay(page), true);
  api.answer = null;
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await until(() => page.locator(".unsaved").count(), (n) => n === 0);
  const now = await until(() => world.texts("vi"), (now) => now["e.gate"] === "Cửa");
  assert.deepEqual([now["a.buy"], now["b.pay"], now["c.late"]], ["Mua", "Trả", ""]);
  assert.equal(await typed(s).inputValue(), "Còn đang viết");

  // left with a text that does not get through: it is said, and the message leads back to it
  api.answer = "gone";
  await page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}/trash`);
  assert.match(await s.message("Didn’t save"), /Cannot reach the server.*Open/);
  assert.equal(await asksToStay(page), true);
  api.answer = null;
  await page.locator(".toast:not(.is-leaving) [data-toast-action]").last().click();
  assert.equal(await until(() => typed(s).inputValue(), (text) => text === "Còn đang viết"), "Còn đang viết");
  await page.keyboard.press("Control+Enter");
  await until(() => world.texts("vi"), (now) => now["c.late"] === "Còn đang viết");
  await until(() => asksToStay(page), (is) => !is);
  await s.close();
});

// Lets every request to the API that `isIt(method, path)` says fail while there is an answer for it.
const failing = async (page, isIt) => {
  const state = { answer: null };
  await page.route(/\/v1\//, async (route) => {
    const request = route.request();
    if (!state.answer || !isIt(request.method(), new URL(request.url()).pathname)) return route.fallback();
    await new Promise((go) => setTimeout(go, LAG));
    const { answer } = state;
    return answer === "gone" ? route.abort() : route.fulfill({ status: answer?.status ?? 500, json: { error: { code: answer?.code ?? "internal", message: answer?.message ?? "Something went wrong" } } });
  });
  return state;
};
// what is on the page, without the pictures of what just left it
const really = (s, sel) => s.page.evaluate((sel) => [...document.querySelectorAll(sel)].filter((x) => !x.closest(".ghosts")).map((x) => x.innerText.replace(/\s+/g, " ").trim()), sel);
const keysOf = (s) => really(s, ".srow[data-id] .src__key");
const fromMenu = async (s, key, what) => {
  await s.row(key).locator('[data-action="more"]').click();
  await s.page.getByRole("menuitem", { name: what }).click();
};

test("a string leaves the list with the press that deletes it, and is back with the press on Undo", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  let api;
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { motion: true, mayFail: true, before: async (page) => (await slowly(page), (api = await failing(page, (method, path) => method === "DELETE" || path.endsWith("/undo")))) });
  const { page } = s;
  const counts = () => s.texts('[data-filter="all"], [data-filter="missing"], [data-filter="review"]');
  assert.deepEqual(await counts(), ["All 4", "Missing 2", "Review 2"]);
  await fromMenu(s, "b.pay", "Delete");
  assert.deepEqual(await keysOf(s), ["a.buy", "c.late", "d.seat"]);
  assert.deepEqual(await counts(), ["All 3", "Missing 2", "Review 1"]);
  assert.equal(await s.focused(), "More for c.late", "the keyboard goes on with the next one");
  assert.match(await s.message("In the trash"), /b\.pay Undo/);
  // pressed before the server has answered
  await page.keyboard.press("Control+z");
  assert.deepEqual(await keysOf(s), ["a.buy", "b.pay", "c.late", "d.seat"], "it is at its place again");
  assert.deepEqual(await counts(), ["All 4", "Missing 2", "Review 2"]);
  assert.equal(await s.focused(), "More for b.pay");
  await s.message("1 string back");
  assert.equal((await world.texts("vi"))["b.pay"], "Trả tiền");
  assert.equal((await world.project.ok("GET", "/trash")).total, 0);

  // what is typed in it goes along, and comes back with it
  await s.write("c.late", "vi");
  await typed(s).fill("Muộn");
  await fromMenu(s, "c.late", "Delete");
  assert.deepEqual(await keysOf(s), ["a.buy", "b.pay", "d.seat"]);
  await until(() => world.project.ok("GET", "/trash"), (trash) => trash.total === 1);
  await s.undo("1 string back");
  await until(() => world.texts("vi"), (now) => now["c.late"] === "Muộn");
  assert.match(await cellOf(s, "c.late").innerText(), /Muộn/);

  // a delete that fails, and an undo that does
  api.answer = { status: 500 };
  await fromMenu(s, "a.buy", "Delete");
  assert.deepEqual(await keysOf(s), ["b.pay", "c.late", "d.seat"]);
  assert.match(await s.message("Didn’t delete"), /Something went wrong/);
  assert.deepEqual(await keysOf(s), ["a.buy", "b.pay", "c.late", "d.seat"]);
  assert.equal(await page.locator(".toast:not(.is-leaving)", { hasText: "In the trash" }).count(), 0, "it is not said to be in the trash any more");
  api.answer = null;
  await fromMenu(s, "a.buy", "Delete");
  await until(() => world.project.ok("GET", "/trash"), (trash) => trash.total === 1);
  api.answer = "gone";
  await page.locator(".toast:not(.is-leaving) [data-toast-action]").last().click();
  assert.deepEqual(await keysOf(s), ["a.buy", "b.pay", "c.late", "d.seat"]);
  await s.message("Didn’t undo");
  await until(() => keysOf(s), (keys) => keys.length === 3);
  await s.close();
});

test("a new string, another key, a note and tags are there at once, and what was typed comes back when they are refused", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  let api;
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { motion: true, mayFail: true, before: async (page) => (await slowly(page), (api = await failing(page, (method, path) => /\/keys(\/|$)/.test(path) && method !== "GET"))) });
  const { page } = s;
  const input = (name, form = ".srow__form:not(.ghosts *)") => page.locator(`${form} [name="${name}"]`);
  const news = "[data-new]:not(.ghosts *) .newrow:last-child";
  await page.locator('[data-action="new"]').click();
  await input("text", news).fill("Window seat");
  await page.keyboard.press("Enter");
  assert.deepEqual((await keysOf(s)).slice(0, 2), ["window_seat", "a.buy"]);
  assert.equal(Object.keys(await world.texts("vi")).length, 4, "the server has not answered yet");
  assert.match(await cellOf(s, "window_seat", "en").innerText(), /Window seat/);
  // the next one is typed while the first is on its way, and a press on the first waits for it
  assert.equal(await page.evaluate(() => document.activeElement.name), "text");
  await page.keyboard.type("Aisle seat");
  await page.keyboard.press("Enter");
  await s.row("window_seat").locator('[data-nav="vi"]').click();
  await typed(s).fill("Ghế cạnh cửa sổ");
  await page.keyboard.press("Control+Enter");
  await until(() => world.texts("en"), (now) => now.window_seat === "Window seat" && now.aisle_seat === "Aisle seat");
  await until(() => world.texts("vi"), (now) => now.window_seat === "Ghế cạnh cửa sổ");

  // one that is refused comes back into its form, before what is typed there by now
  api.answer = { status: 409, code: "conflict", message: "There is a string with this key" };
  await input("key", news).fill("a.buy");
  await input("text", news).fill("Buy it");
  await page.keyboard.press("Enter");
  await page.keyboard.type("b.next");
  await page.locator(".newrow .oops:not([hidden])").waitFor();
  assert.deepEqual(await page.locator('[data-new] [name="key"]').evaluateAll((all) => all.map((x) => x.value)), ["a.buy", "b.next"]);
  assert.equal(await page.locator('[data-new] [name="text"]').first().inputValue(), "Buy it");
  assert.equal(await page.evaluate(() => document.activeElement.value), "b.next");
  assert.equal((await keysOf(s)).filter((key) => key === "a.buy").length, 1);
  api.answer = null;
  await input("key", "[data-new] .newrow:first-child").fill("a.again");
  await page.keyboard.press("Enter");
  await until(() => world.texts("en"), (now) => now["a.again"] === "Buy it");
  await page.locator('[data-action="new"]').click();

  // the form of a string
  await fromMenu(s, "b.pay", "Edit");
  await input("key").fill("b.paid");
  await input("description").fill("On the last page");
  await page.locator(".srow__form .tagfield input").fill("ios");
  await input("text").fill("Pay now");
  await input("key").press("Enter");
  assert.equal((await really(s, ".srow__form")).length, 0);
  assert.match(await cellOf(s, "b.paid", "en").innerText(), /b\.paid\s+Pay now\s+On the last page\s+ios/);
  assert.equal(await s.focused(), "More for b.paid");
  // a text that is typed meanwhile finds the string under its new name
  await s.write("b.paid", "vi");
  await typed(s).fill("Trả ngay");
  await page.keyboard.press("Control+Enter");
  await until(() => world.texts("vi"), (now) => now["b.paid"] === "Trả ngay");
  assert.equal((await world.texts("en"))["b.paid"], "Pay now");
  assert.ok(!("b.pay" in (await world.texts("en"))), "nothing was made anew under the old one");
  api.answer = { status: 409, code: "conflict", message: "There is a string with this key" };
  await fromMenu(s, "b.paid", "Edit");
  await input("key").fill("d.seat");
  await input("description").fill("Somewhere else");
  await input("key").press("Enter");
  assert.equal(await s.row("b.paid").count(), 0);
  await page.locator(".srow__form .oops:not([hidden])").waitFor();
  assert.equal(await s.row("b.paid").count(), 1, "it has its name again");
  assert.deepEqual([await input("key").inputValue(), await input("description").inputValue()], ["d.seat", "Somewhere else"]);
  assert.equal(await page.evaluate(() => document.activeElement.name), "key");
  await s.close();
});

test("comments come, change and go at once, and one that is not sent is in its field again", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  let api;
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { motion: true, mayFail: true, before: async (page) => (await slowly(page), (api = await failing(page, (method, path) => /\/comments(\/|$)/.test(path) && method !== "GET"))) });
  const { page } = s;
  const stored = async () => (await world.project.ok("GET", "/comments?key=a.buy")).data;
  const threads = page.locator(`${OPEN} .thread`);
  const lines = () => really(s, ".cell--open .said [data-text], .cell--open .said__text.muted");
  const field = page.locator(`${OPEN} .threads > .say textarea`);
  await s.write("a.buy", "vi");
  await page.locator(`${OPEN} .threads__flip`).click();
  await field.waitFor();
  await field.fill("Is this a button?");
  await page.keyboard.press("Control+Enter");
  assert.deepEqual(await lines(), ["Is this a button?"]);
  assert.equal(await field.inputValue(), "");
  assert.equal((await stored()).length, 0, "the server has not answered yet");
  assert.equal(await page.locator(".threads__flip b").innerText(), "1");
  await until(stored, (all) => all.length === 1);
  await until(() => threads.first().evaluate((node) => node.inert), (is) => !is);

  await threads.locator(".say textarea").fill("Yes");
  await page.keyboard.press("Control+Enter");
  assert.deepEqual(await lines(), ["Is this a button?", "Yes"]);
  await until(stored, (all) => all[0].comments.length === 2);
  await until(() => threads.locator(".said").last().evaluate((node) => node.inert), (is) => !is);
  await threads.locator('[data-talk="edit"]').last().click();
  await threads.locator(".said textarea").fill("Yes, on the first page");
  await page.keyboard.press("Control+Enter");
  assert.deepEqual(await lines(), ["Is this a button?", "Yes, on the first page"]);
  assert.equal(await s.focused(), "Edit");
  await until(stored, (all) => all[0].comments[1].text === "Yes, on the first page");

  await threads.locator('[data-talk="resolve"]').click();
  assert.equal(await page.locator(`${OPEN} [data-open] .thread`).count(), 0);
  assert.equal(await page.locator(".threads__flip b").innerText(), "");
  await until(stored, (all) => Boolean(all[0].resolved_at));
  await page.locator(`${OPEN} [data-talk="settled"]`).click();
  await threads.locator('[data-talk="resolve"]').click();
  assert.equal(await page.locator(`${OPEN} [data-open] .thread`).count(), 1);
  await until(stored, (all) => !all[0].resolved_at);

  // nothing of this gets through now
  api.answer = { status: 500 };
  await threads.locator('[data-talk="resolve"]').click();
  assert.equal(await page.locator(`${OPEN} [data-open] .thread`).count(), 0);
  await threads.locator(".oops:not([hidden])").first().waitFor();
  assert.equal(await page.locator(`${OPEN} [data-open] .thread`).count(), 1);
  await field.fill("One more");
  await page.keyboard.press("Control+Enter");
  assert.equal((await lines()).length, 3);
  await field.pressSequentially("Another");
  await page.locator(`${OPEN} .threads > .say .oops:not([hidden])`).waitFor();
  assert.equal(await field.inputValue(), "Another\n\nOne more");
  assert.equal((await lines()).length, 2);
  await field.fill("");
  await threads.locator('[data-talk="delete"]').last().click();
  await page.waitForTimeout(400);
  await threads.locator('[data-talk="delete"]').last().click();
  assert.deepEqual(await lines(), ["Is this a button?"]);
  await until(lines, (all) => all.length === 2);
  assert.match(await threads.innerText(), /Something went wrong/);
  api.answer = null;
  await threads.locator('[data-talk="delete"]').last().click();
  await page.waitForTimeout(400);
  await threads.locator('[data-talk="delete"]').last().click();
  assert.deepEqual(await lines(), ["Is this a button?"]);
  await until(stored, (all) => all[0].comments.length === 1);
  await s.close();
});

test("what comes back from the trash leaves it at once, and is there again when it did not", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  for (const key of ["a.buy", "b.pay", "c.late"]) await world.project.ok("DELETE", `/keys/${key}?namespace=default`);
  let api;
  const s = await open(world.owner, world.slug, "/trash", { motion: true, mayFail: true, before: async (page) => (await slowly(page), (api = await failing(page, (method, path) => path.endsWith("/trash/restore")))) });
  const { page } = s;
  const keys = () => really(s, ".gone[data-id] .src__key");
  await until(keys, (now) => now.length === 3);
  assert.deepEqual(await keys(), ["c.late", "b.pay", "a.buy"]);
  const back = (key) => page.getByRole("button", { name: `Restore ${key}` }).click();
  await back("b.pay");
  assert.deepEqual(await keys(), ["c.late", "a.buy"]);
  assert.equal(await s.focused(), "Restore a.buy");
  assert.equal(await page.locator(".toast").count(), 0, "nothing is said before the server has done it");
  await s.message("1 string back");
  assert.equal((await world.project.ok("GET", "/trash")).total, 2);
  api.answer = "gone";
  await back("a.buy");
  assert.deepEqual(await keys(), ["c.late"]);
  await until(keys, (now) => now.length === 2);
  assert.deepEqual(await keys(), ["c.late", "a.buy"]);
  assert.equal(await page.locator(".toast--error").count(), 1);
  await s.close();
});

test("a finding that is ignored goes at once, and is there again when that is refused", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld({ "a.sum": { en: "Pay {sum}", vi: "Trả" } });
  let api;
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { motion: true, mayFail: true, before: async (page) => (await slowly(page), (api = await failing(page, (method, path) => method !== "GET" && path.includes("/ignore")))) });
  const { page } = s;
  const flaw = page.locator(`${OPEN} [data-flaw]`);
  await s.write("a.sum", "vi");
  await flaw.first().waitFor();
  api.answer = { status: 500 };
  await flaw.locator('[data-do="ignore"]').click();
  assert.equal(await flaw.count(), 0);
  await flaw.first().waitFor();
  assert.match(await page.locator(`${OPEN} .oops:not([hidden])`).first().innerText(), /Something went wrong/);
  api.answer = null;
  await flaw.locator('[data-do="ignore"]').click();
  assert.equal(await flaw.count(), 0);
  await s.message("Ignored");
  await page.keyboard.press("Escape");
  assert.equal(await cellOf(s, "a.sum").locator(".flawed").count(), 0);
  await s.close();
});

// What plays on what `sel` finds, by name.
const playing = (page, sel) => page.evaluate((sel) => [...document.querySelectorAll(sel)].flatMap((x) => x.getAnimations().map((a) => a.id || a.animationName || "enters")), sel);

test("a cell opens out of its place, a refusal shakes once, and nothing of it has to be waited for", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...TRIP, "e.gate": { en: "Gate", vi: "Cổng" } });
  let api;
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { motion: true, mayFail: true, before: async (page) => (await slowly(page), (api = await refusing(page))) });
  const { page } = s;
  // presses a cell and says in the same frame what is there and what moves
  const press = (key) =>
    page.evaluate(
      (key) =>
        new Promise((done) => {
          document.querySelector(`.srow:has([aria-label="${key}"]) .slot[data-tag="vi"] .cell`).click();
          requestAnimationFrame(() => {
            const cell = document.querySelector(".cell--open");
            done({ isTyped: cell?.contains(document.activeElement), moves: cell?.getAnimations().map((a) => a.id), below: document.querySelector('.srow:has([aria-label="e.gate"])').getAnimations().map((a) => a.id) });
          });
        }),
      key,
    );
  assert.deepEqual(await press("a.buy"), { isTyped: true, moves: ["unfold"], below: ["flip"] });
  await typed(s).fill("Mua ngay");
  await page.keyboard.press("Control+Shift+Enter");
  // with the frame after the press
  const mark = '.srow:first-child .slot[data-tag="vi"] .cell__end > .icon:last-child';
  assert.deepEqual(await until(() => playing(page, mark), (moves) => moves.length > 0), ["pop"]);
  await page.keyboard.press("Escape");
  await until(() => asksToStay(page), (is) => !is);

  api.answer = { status: 500, message: "Something went wrong" };
  await s.write("e.gate", "vi");
  await typed(s).fill("Cửa");
  await page.evaluate(() => {
    window.shakes = 0;
    const play = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if (options.id === "shake") window.shakes += 1;
      return play.call(this, frames, options);
    };
  });
  await cellOf(s, "c.late").locator(".cell").click();
  await cellOf(s, "e.gate").locator(".unsaved").waitFor();
  await page.waitForTimeout(100);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => window.shakes), 1);

  // the bar for what is chosen is gone with the press, and only its picture still goes
  await s.row("b.pay").locator('[data-nav="pick"]').click();
  await page.locator(".dock:not([hidden])").waitFor();
  const left = await page.evaluate(() => {
    document.querySelector(".view [data-over]").click();
    return { isHidden: document.querySelector(".view .dock").hidden, pictures: document.querySelectorAll(".ghosts .dock").length };
  });
  assert.deepEqual(left, { isHidden: true, pictures: 1 });
  await until(() => page.locator(".ghosts .dock").count(), (n) => n === 0);
  await s.close();
});

test("without motion it is all there just as fast, and nothing moves", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { before: slowly });
  const { page } = s;
  await page.evaluate(() => {
    window.played = 0;
    Element.prototype.animate = () => {
      window.played += 1;
    };
  });
  await s.write("c.late", "vi");
  await typed(s).fill("Trễ");
  const took = await timeOfNext(page, "Control+Enter");
  assert.ok(took < 100, `${took}`);
  await page.keyboard.press("Escape");
  await fromMenu(s, "a.buy", "Delete");
  assert.deepEqual(await s.texts(".srow[data-id] .src__key"), ["b.pay", "c.late", "d.seat"]);
  assert.equal(await page.evaluate(() => window.played), 0);
  assert.equal(await page.locator(".ghosts *").count(), 0);
  await s.close();
});

test("a gap shows that the machine is at it, and its text comes in", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { motion: true, before: slowly });
  const { page } = s;
  // no model runs here: writing the text stands in for it
  await page.route("**/translate", async (route) => {
    const { keys } = route.request().postDataJSON();
    const all = keys ?? ["c.late", "d.seat"];
    await new Promise((go) => setTimeout(go, LAG));
    await world.write(Object.fromEntries(all.map((key) => [key, { vi: `Máy: ${key}` }])));
    await route.fulfill({ json: { translated: all.length, failed_keys: [], deferred_keys: [], remaining_missing: 0, credits: { spent: 2, plan_left: 1240, purchased: 0 } } });
  });
  await s.write("c.late", "vi");
  await page.locator(`${OPEN} [data-do="fill"]`).click();
  assert.equal(await page.locator(`${OPEN}.is-filling[aria-busy="true"]`).count(), 1);
  assert.equal(await until(() => typed(s).inputValue(), Boolean), "Máy: c.late");
  assert.equal(await page.locator(".is-filling").count(), 0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Fill 1 missing" }).click();
  await cellOf(s, "d.seat").locator(".wiggle").waitFor();
  await cellOf(s, "d.seat").getByText("Máy: d.seat").waitFor();
  await until(() => page.locator(".strings .wiggle").count(), (n) => n === 0);
  await s.close();
});

test("what is on its way when the page is left is there when it opens again, until the server refuses it", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  let [api, deleting] = [];
  const s = await open(world.owner, world.slug, "/trash", {
    motion: true,
    mayFail: true,
    before: async (page) => (await slowly(page), (api = await refusing(page)), (deleting = await failing(page, (method) => method === "DELETE"))),
  });
  const { page } = s;
  const go = (path) => page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}${path}`);
  // opens the strings and writes down what they show, from the first frame on
  const comeBack = (ms) =>
    page.evaluate(
      ([hash, ms]) =>
        new Promise((done) => {
          const old = document.querySelector(".page > .view");
          const seen = [];
          const start = performance.now();
          window.openedIn = null;
          location.hash = hash;
          const look = () => {
            const view = document.querySelector(".page > .view");
            const line = view !== old && view.querySelector('.srow:has([aria-label="a.buy"])');
            if (line) {
              const now = `${view.querySelectorAll(".srow[data-id]").length} ${line.querySelector('[data-tag="vi"] .cell__text').textContent}${line.querySelector(".unsaved") ? " !" : ""}`;
              if (seen.at(-1) !== now) seen.push(now);
              window.openedIn ??= Math.round(performance.now() - start);
            }
            if (performance.now() - start > ms) done(seen);
            else requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        }),
      [`#/p/${world.slug}/translations?langs=vi`, ms],
    );
  const leave = async (text) => {
    await s.write("a.buy", "vi");
    await typed(s).fill(text);
    await go("/trash");
    await page.waitForFunction(() => !document.querySelector(".view .srow"));
  };
  assert.deepEqual(await comeBack(2500), ["4 Mua vé"]);

  await leave("Vé mới");
  assert.deepEqual(await comeBack(2500), ["4 Vé mới"], "back before it is stored");
  const openedIn = await page.evaluate(() => window.openedIn);
  assert.ok(openedIn < 150, `and it does not wait for that: ${openedIn}`);
  await leave("Vé mới hơn");
  await until(() => world.texts("vi"), (now) => now["a.buy"] === "Vé mới hơn");
  await until(() => asksToStay(page), (is) => !is);
  assert.deepEqual(await comeBack(2000), ["4 Vé mới hơn"], "back after that");

  api.answer = { status: 500, message: "Something went wrong" };
  await leave("Vé khác");
  await s.message("Didn’t save");
  assert.deepEqual(await comeBack(2000), ["4 Vé khác !"], "it is refused, and stands there with the way to store it");
  api.answer = null;
  await cellOf(s, "a.buy").getByRole("button", { name: "Try again" }).click();
  await until(() => world.texts("vi"), (now) => now["a.buy"] === "Vé khác");
  await until(() => asksToStay(page), (is) => !is);

  deleting.answer = { status: 500 };
  await fromMenu(s, "b.pay", "Delete");
  await go("/trash");
  await s.message("Didn’t delete");
  assert.deepEqual(await comeBack(2000), ["4 Vé khác"], "a string that is not deleted is in the list");
  await s.close();
});

test("nobody waits for a text that does not get through", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true, before: slowly });
  const { page } = s;
  await page.context().setOffline(true);
  await s.write("a.buy", "vi");
  await typed(s).fill("Vé khác");
  await cellOf(s, "c.late").locator(".cell").click();
  await cellOf(s, "a.buy").locator(".unsaved").waitFor();
  await typed(s).fill("Muộn");
  // a page that was never open, with one text refused and one that is only sent now
  const { frames } = await visit(page, `#/p/${world.slug}/delivery`, 3000);
  assert.ok(firstNew({ frames }).at < 2 * LAG + 500, `${firstNew({ frames })?.at}`);
  assert.equal(await asksToStay(page), true);
  await page.context().setOffline(false);
  await until(() => world.texts("vi"), (now) => now["a.buy"] === "Vé khác" && now["c.late"] === "Muộn");
  await until(() => asksToStay(page), (is) => !is);
  await s.close();
});

// Holds back what the server says of the project, from hold() until let() is called.
const holdProject = async (page, slug) => {
  let held = Promise.resolve();
  let go = () => {};
  const waiting = new Set();
  await page.route(new RegExp(`/v1/projects/${slug}$`), async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      waiting.add(request);
      await held;
    }
    await route.fallback().catch(() => {});
  });
  for (const event of ["requestfinished", "requestfailed"]) page.on(event, (request) => waiting.delete(request));
  return {
    // what was asked before that is not held back, and has come
    async hold() {
      while (waiting.size) await page.waitForTimeout(50);
      held = new Promise((done) => (go = done));
    },
    let: () => go(),
  };
};

test("a page that has to be drawn again waits for what runs on it, and for what somebody is in the middle of", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld({ ...TRIP, "e.gate": { en: "Gate" } }, { languages: ["vi", "ja"] });
  await world.project.ok("PATCH", "/keys/a.buy?namespace=default", { tags: ["shop"] });
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { motion: true, before: slowly });
  const { page } = s;
  const go = (path) => page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}${path}`);
  await cellOf(s, "a.buy").waitFor();
  const project = await holdProject(page, world.slug);
  // each call writes one text, and takes its time
  let calls = 0;
  await page.route("**/translate", async (route) => {
    const left = Object.entries(await world.texts("vi")).filter(([, text]) => !text).map(([key]) => key);
    calls += 1;
    await new Promise((go) => setTimeout(go, 900));
    if (left.length) await world.write({ [left[0]]: { vi: `Máy: ${left[0]}` } });
    await route.fulfill({ json: { translated: Math.min(1, left.length), failed_keys: [], deferred_keys: [], remaining_missing: Math.max(0, left.length - 1), credits: { spent: 1, plan_left: 1240, purchased: 0 } } }).catch(() => {});
  });
  const comeBack = async (language) => {
    await project.hold();
    await go("/trash");
    await page.waitForFunction(() => !document.querySelector(".view .srow"));
    await world.project.ok("POST", "/languages", { tag: language });
    await go("/translations?langs=vi");
    await cellOf(s, "a.buy").waitFor();
    await page.evaluate(() => (window.drawn = document.querySelector(".page > .view")));
  };
  const isSame = () => page.evaluate(() => window.drawn.isConnected && document.querySelector(".page > .view") === window.drawn);
  // the figures bring the language into the page before it is drawn again
  const isAnother = () => page.waitForFunction(() => !window.drawn.isConnected && document.querySelector(".page > .view"));

  await comeBack("de");
  await page.getByRole("button", { name: "Fill 3 missing" }).click();
  project.let();
  await s.message("3 texts filled");
  assert.deepEqual([calls, Object.values(await world.texts("vi")).filter((text) => !text).length], [3, 0], "all of it was filled");
  await isAnother();
  await page.locator('[data-deck] [data-tag="de"]').waitFor();

  // tags that were only picked are no text that somebody typed
  await comeBack("fr");
  await page.locator('[data-action="new"]').click();
  const field = page.locator("[data-new] .tagfield input");
  await field.click();
  await page.locator("[data-new] .tagfield__offers").getByText("shop").click();
  await page.locator("[data-new] textarea[name=text]").focus();
  await page.evaluate(() => document.activeElement.blur());
  project.let();
  await page.waitForTimeout(1500);
  assert.equal(await isSame(), true);
  assert.deepEqual(await s.texts("[data-new] [data-held] .chip"), ["shop"]);
  await page.locator('[data-action="new"]').click();
  await isAnother();
  await page.locator('[data-deck] [data-tag="fr"]').waitFor();
  await s.close();
});

test("what was drawn before the server refused it goes from the page that was opened again", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("DELETE", "/keys/d.seat?namespace=default");
  const s = await open(world.owner, world.slug, "/trash", { mayFail: true, before: slowly });
  const { page } = s;
  const go = (path) => page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}${path}`);
  // refuses late enough to be back on the page before that
  await page.route(/\/v1\/projects\/[^/]+\/(keys\/[^/]+$|trash\/restore)/, async (route) => {
    if (!["PATCH", "DELETE", "POST"].includes(route.request().method())) return route.fallback();
    await new Promise((go) => setTimeout(go, 1500));
    await route.fulfill({ status: 500, json: { error: { code: "internal", message: "Something went wrong" } } });
  });
  await page.locator(".gone[data-id]").waitFor();
  await go("/translations?langs=vi");
  await cellOf(s, "a.buy").waitFor();
  await fromMenu(s, "a.buy", "Edit");
  await page.locator('.srow__form [name="key"]').fill("a.purchase");
  await page.keyboard.press("Enter");
  await fromMenu(s, "b.pay", "Delete");
  await go("/trash");
  await page.locator(".gone[data-id]").waitFor();
  await go("/translations?langs=vi");
  await s.row("c.late").waitFor();
  assert.deepEqual(await keysOf(s), ["a.purchase", "c.late"], "it opens as it was left");
  assert.deepEqual(await until(() => keysOf(s), (keys) => keys.length === 3), ["a.buy", "b.pay", "c.late"]);

  await go("/trash");
  await page.locator(".gone[data-id] [data-restore]").click();
  assert.equal(await page.locator(".gone[data-id]").count(), 0);
  await go("/translations?langs=vi");
  await s.row("c.late").waitFor();
  await go("/trash");
  await page.waitForFunction(() => !document.querySelector(".view .srow"));
  assert.equal(await page.locator(".gone[data-id]").count(), 0, "nor does it stand in the trash that is opened again");
  await page.locator(".gone[data-id]", { hasText: "d.seat" }).waitFor();
  await s.close();
});

test("a filter that is chosen right after the page opened again stays, whatever comes in behind it", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/trash", { before: slowly });
  const { page } = s;
  await page.getByText("Nothing in the trash").waitFor();
  const go = (path) => page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}${path}`);
  const state = async () => [(await keysOf(s)).join(), await page.locator('[data-filter][aria-pressed="true"]').getAttribute("data-filter"), await page.evaluate(() => /missing=1/.test(location.hash)), await page.locator('[data-deck] [aria-pressed="true"]').evaluateAll((all) => all.map((x) => x.dataset.tag).join())];
  await go("/translations");
  await cellOf(s, "a.buy").waitFor();
  await go("/trash");
  await page.waitForFunction(() => !document.querySelector(".view .srow"));
  await world.write({ "b.pay": { vi: "Trả ngay" }, "f.new": { en: "New" } });
  await go("/translations");
  await cellOf(s, "a.buy").waitFor();
  await page.locator('[data-deck] [data-tag="ja"]').click();
  await page.locator('[data-filter="missing"]').click();
  await until(() => keysOf(s), (keys) => keys.includes("f.new"));
  assert.deepEqual(await state(), ["c.late,d.seat,f.new", "missing", true, "vi"]);
  await page.waitForTimeout(3 * LAG);
  assert.deepEqual(await state(), ["c.late,d.seat,f.new", "missing", true, "vi"]);
  await s.close();
});

test("what is refused while the next page is still on its way is kept, and the message leads back to it", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  let refuse = false;
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  await page.route(/\/v1\//, async (route) => {
    const isWrite = ["PUT", "POST", "PATCH"].includes(route.request().method());
    // the next page takes longer than the refusal
    await new Promise((go) => setTimeout(go, isWrite ? 200 : 700));
    if (isWrite && refuse) return route.fulfill({ status: 500, json: { error: { code: "internal", message: "Something went wrong" } } });
    return route.fallback().catch(() => {});
  });
  // goes to a page that was never open, comes back with the message and answers with what it said
  const leaveAndReturn = async (path, says) => {
    await page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}${path}`);
    await page.waitForFunction(() => !document.querySelector(".view .srow"));
    const said = await s.message(says);
    refuse = false;
    await page.locator(".toast:not(.is-leaving) [data-toast-action]").last().click();
    await page.locator(".view .srow[data-id]").first().waitFor();
    return said;
  };
  await cellOf(s, "a.buy").waitFor();

  refuse = true;
  await s.write("c.late", "vi");
  await typed(s).fill("Trễ");
  assert.match(await leaveAndReturn("/delivery", "Didn’t save"), /Something went wrong.*Open/);
  assert.equal(await until(() => typed(s).inputValue(), Boolean), "Trễ");
  await page.keyboard.press("Control+Enter");
  await until(() => world.texts("vi"), (now) => now["c.late"] === "Trễ");
  await until(() => asksToStay(page), (is) => !is);

  await page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}/translations?langs=vi`);
  await cellOf(s, "d.seat").waitFor();
  const form = page.locator("[data-new] form").first();
  await page.locator('[data-action="new"]').click();
  await form.locator('[name="key"]').fill("z.exit");
  await form.locator('[name="text"]').fill("Exit");
  await form.locator('[name="description"]').fill("On the door");
  refuse = true;
  await page.keyboard.press("Enter");
  await page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}/glossary`);
  await page.waitForFunction(() => !document.querySelector(".view .srow"));
  assert.match(await s.message("Didn’t save"), /z\.exit: Something went wrong.*Open/);
  refuse = false;
  await page.locator(".toast:not(.is-leaving) [data-toast-action]").last().click();
  await until(() => page.locator("[data-new] form").count(), (n) => n === 1);
  assert.deepEqual(await Promise.all(["key", "text", "description"].map((name) => form.locator(`[name="${name}"]`).inputValue())), ["z.exit", "Exit", "On the door"]);
  assert.match(await form.locator(":scope > .oops").innerText(), /Something went wrong/);
  await form.locator('[name="key"]').press("Enter");
  await until(() => world.texts("en"), (now) => now["z.exit"] === "Exit");

  await page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}/translations?langs=vi`);
  await fromMenu(s, "d.seat", "Edit");
  await page.locator('.srow__form [name="description"]').fill("In the bus");
  refuse = true;
  await page.keyboard.press("Enter");
  assert.match(await leaveAndReturn("/checks", "Didn’t save"), /d\.seat: Something went wrong.*Open/);
  assert.equal(await page.locator('.srow__form [name="description"]').inputValue(), "In the bus");
  await page.keyboard.press("Enter");
  await until(() => page.locator(".srow__form").count(), (n) => n === 0);
  // stored, before anything is refused again
  const described = async () => (await world.project.ok("GET", "/translations/matrix?languages=vi&limit=200")).data.find((r) => r.key === "d.seat").description;
  assert.equal(await until(described, Boolean), "In the bus");

  await page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}/translations?langs=vi`);
  await s.write("d.seat", "vi");
  await page.locator(`${OPEN} .threads__flip`).click();
  await page.locator(`${OPEN} .threads > .say textarea`).fill("Which seat?");
  refuse = true;
  await page.keyboard.press("Control+Enter");
  await page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}/settings`);
  await page.waitForFunction(() => !document.querySelector(".view .srow"));
  await s.message("Something went wrong");
  refuse = false;
  await page.locator(".toast:not(.is-leaving) [data-toast-action]").last().click();
  await page.locator(OPEN).waitFor();
  await page.locator(`${OPEN} .threads__flip`).click();
  assert.equal(await page.locator(`${OPEN} .threads > .say textarea`).inputValue(), "Which seat?");
  await s.close();
});

// Loads the tab anew, as somebody does who says yes to leaving it.
const anew = async (s) => {
  const yes = (dialog) => dialog.accept();
  s.page.on("dialog", yes);
  await s.page.reload();
  s.page.off("dialog", yes);
  await s.row("a.buy").waitFor();
};
const lostIn = (s) => really(s, ".slot:has(.unsaved), .src:has(.unsaved)");
const inTab = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("locodeck_unsaved")) ?? []);

test("what could not be stored is there again after the tab was loaded anew, until it is stored or let go of", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  const texts = await refusing(page);
  const others = await failing(page, (method, path) => method !== "GET" && /\/keys/.test(path));
  const broken = { status: 500, message: "Something went wrong" };
  [texts.answer, others.answer] = [broken, broken];
  await s.write("c.late", "vi");
  await typed(s).fill("Trễ");
  await page.keyboard.press("Control+Enter");
  await until(() => lostIn(s), (all) => all.length === 1);
  await page.keyboard.press("Escape");
  await fromMenu(s, "d.seat", "Edit");
  const note = page.locator('.srow__form [name="description"]');
  await note.fill("In the bus");
  await page.locator('.srow__form button[type="submit"]').click();
  await page.locator(".srow__form .oops:not([hidden])", { hasText: "Something went wrong" }).waitFor();

  await anew(s);
  await until(() => lostIn(s), (all) => all.length === 1);
  assert.match((await lostIn(s))[0], /Didn’t save.*Trễ.*Something went wrong.*Try again/);
  await page.locator(".srow__form .oops:not([hidden])", { hasText: "Something went wrong" }).waitFor();
  assert.equal(await note.inputValue(), "In the bus");
  assert.equal(await asksToStay(page), true, "a tab that is closed would still lose it");

  [texts.answer, others.answer] = [null, null];
  await page.locator('[data-action="save-again"]').click();
  await until(() => world.texts("vi"), (now) => now["c.late"] === "Trễ");
  await page.locator('.srow__form button[type="submit"]').click();
  await until(() => inTab(page), (all) => !all.length);
  const noted = async () => (await world.project.ok("GET", "/translations/matrix?languages=vi&limit=200")).data.find((row) => row.key === "d.seat").description;
  assert.equal(await until(noted, (now) => now === "In the bus"), "In the bus");

  // one that somebody gives up does not come back
  texts.answer = broken;
  await s.write("d.seat", "vi");
  await typed(s).fill("Ghế");
  await page.keyboard.press("Control+Enter");
  // nothing comes after it, so its cell opens again
  assert.equal((await until(() => inTab(page), (all) => all.length)).length, 1);
  await page.locator(OPEN).waitFor();
  await page.keyboard.press("Escape");
  await until(() => lostIn(s), (all) => !all.length);
  await anew(s);
  assert.deepEqual([await lostIn(s), await inTab(page)], [[], []]);
  await s.close();
});

test("a text that waits for the network goes out once it is there, also from a tab that was loaded anew", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  const texts = await refusing(page);
  texts.answer = "gone";
  await s.write("c.late", "vi");
  await typed(s).fill("Trễ");
  await page.keyboard.press("Control+Enter");
  await until(() => lostIn(s), (all) => all.length === 1);
  await anew(s);
  await until(() => lostIn(s), (all) => all.length === 1);
  texts.answer = null;
  await page.evaluate(() => dispatchEvent(new Event("online")));
  assert.equal((await until(() => world.texts("vi"), (now) => now["c.late"]))["c.late"], "Trễ");
  assert.deepEqual(await until(() => inTab(page), (all) => !all.length), []);
  assert.deepEqual(await lostIn(s), []);
  await s.close();
});

test("a text that the version before kept is found, and one that somebody else outdid is not sent over it", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  const { page } = s;
  const { data } = await world.project.ok("GET", "/translations/matrix?languages=vi&limit=200");
  const idOf = (key) => data.find((row) => row.key === key).key_id;
  const { user } = await (await page.request.get(`${new URL(page.url()).origin}/v1/me`, { headers: { authorization: `Bearer ${world.owner.token}` } })).json();
  const kept = [["c.late", { text: "Trễ", over: "" }], ["b.pay", { text: "Thanh toán", over: "Trả" }]].map(([key, text]) => [JSON.stringify([user.id, world.slug, idOf(key), "vi"]), text]);
  await page.evaluate((kept) => sessionStorage.setItem("locodeck_unsaved", JSON.stringify(kept)), kept);
  await anew(s);
  await until(() => lostIn(s), (all) => all.length === 1);
  assert.match((await lostIn(s))[0], /Trễ/);
  await page.locator('[data-action="save-again"]').click();
  await until(() => world.texts("vi"), (now) => now["c.late"] === "Trễ");
  await until(() => lostIn(s), (all) => !all.length);

  // it was typed over another text than the one that is there now
  await page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}/trash`);
  await page.getByText("Nothing in the trash").waitFor();
  await page.waitForTimeout(600);
  assert.equal((await world.texts("vi"))["b.pay"], "Trả tiền");
  await page.goBack();
  await s.write("b.pay", "vi");
  await page.locator(OPEN).getByText("Thanh toán").waitFor();
  await s.close();
});

// Holds what `isIt(method, path)` says back until `go()`, so the server hears of it no sooner.
const holding = async (page, isIt) => {
  const state = { held: 0 };
  const free = new Promise((go) => (state.go = go));
  await page.route(/\/v1\//, async (route) => {
    const request = route.request();
    if (!isIt(request.method(), new URL(request.url()).pathname)) return route.fallback();
    state.held += 1;
    await free;
    return route.fallback().catch(() => {});
  });
  return state;
};
const goTo = async (s, slug, path) => {
  await s.page.evaluate((hash) => (location.hash = hash), `#/p/${slug}${path}`);
  if (path.startsWith("/translations")) await s.page.locator(".view .srow[data-id]").first().waitFor();
  else await s.page.waitForFunction(() => !document.querySelector(".view .srow"));
};
const online = (page) => page.evaluate(() => dispatchEvent(new Event("online")));
const newest = (s) => s.page.locator(".toast:not(.is-leaving) [data-toast-action]").last();
const broken = { status: 500, message: "Something went wrong" };

test("a string that does not get another key keeps what is written to it, also from the page that was opened again", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...TRIP, "e.gate": { en: "Gate", vi: "Cổng" } });
  const s = await open(world.owner, world.slug, "/trash", { mayFail: true });
  const { page } = s;
  await page.getByText("Nothing in the trash").waitFor();
  await goTo(s, world.slug, "/translations?langs=vi");
  // both keys are taken, and it takes a while until the server says so
  const renames = await holding(page, (method) => method === "PATCH");
  for (const [key, taken] of [["a.buy", "b.pay"], ["c.late", "e.gate"]]) {
    await fromMenu(s, key, "Edit");
    await page.locator('.srow__form [name="key"]').fill(taken);
    await page.locator('.srow__form [name="key"]').press("Enter");
  }
  await until(() => renames.held, (n) => n === 2);
  await goTo(s, world.slug, "/trash");
  await goTo(s, world.slug, "/translations?langs=vi");
  const line = (text) => page.locator(".srow[data-id]:not(.ghosts *)", { has: page.locator(".src__text", { hasText: text }) });
  assert.match(await line("Buy a ticket").innerText(), /b\.pay/, "the new key shows at once");
  await line("Buy a ticket").locator('[data-nav="vi"]').click();
  await page.locator(`${OPEN} .threads__flip`).click();
  await page.locator(`${OPEN} .threads > .say textarea`).fill("On the first page?");
  await page.keyboard.press("Control+Enter");
  await typed(s).fill("Mua vé tàu");
  await page.keyboard.press("Control+Shift+Enter");
  await line("Buy a ticket").locator('[data-action="more"]').click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await page.locator('.srow__form [name="description"]').fill("At the counter");
  await page.locator('.srow__form [name="description"]').press("Enter");
  await line("Late").locator('[data-action="more"]').click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  renames.go();
  const stored = async () => Object.fromEntries((await world.project.ok("GET", "/translations/matrix?languages=vi&limit=200")).data.map((r) => [r.key, [r.translations.vi?.text, r.translations.vi?.state, r.description].filter(Boolean).join()]));
  await until(() => world.project.ok("GET", "/trash"), (trash) => trash.total === 1);
  await until(stored, (now) => /At the counter/.test(Object.values(now).join()));
  assert.deepEqual(await stored(), { "a.buy": "Mua vé tàu,reviewed,At the counter", "b.pay": "Trả tiền,translated", "d.seat": "", "e.gate": "Cổng,translated" });
  assert.deepEqual((await world.project.ok("GET", "/trash")).data.map((r) => r.key), ["c.late"]);
  assert.deepEqual((await until(async () => (await world.project.ok("GET", "/comments")).data, (all) => all.length)).map((thread) => thread.key), ["a.buy"]);
  await s.close();
});

test("what is sent without a press goes over nothing that somebody else stored, and is offered instead", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld({ ...TRIP, "e.gate": { en: "Gate", vi: "Cổng" } });
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  const texts = await refusing(page);
  const offered = async (key, text) => {
    await s.write(key, "vi");
    await page.locator(OPEN).getByText(text).waitFor();
    await page.keyboard.press("Escape");
  };
  // the network is back, for a text, for an approval and in a tab that was loaded anew
  texts.answer = "gone";
  await s.write("a.buy", "vi");
  await typed(s).fill("Vé của Ana");
  await s.write("b.pay", "vi");
  await page.keyboard.press("Control+Shift+Enter");
  await until(() => lostIn(s), (all) => all.length === 2);
  await world.write({ "a.buy": { vi: "Vé của Bo" }, "b.pay": { vi: "Bo trả" } });
  texts.answer = null;
  await online(page);
  assert.match(await s.message("Didn’t save"), /a\.buy: The text has changed/);
  assert.match(await s.message("Didn’t approve"), /b\.pay: The text has changed/);
  texts.answer = "gone";
  await s.write("c.late", "vi");
  await typed(s).fill("Trễ của Ana");
  await page.locator(".search input").click();
  await until(() => lostIn(s), (all) => all.length === 1);
  await anew(s);
  await world.write({ "c.late": { vi: "Trễ của Bo" } });
  texts.answer = null;
  await online(page);
  await s.message("The text has changed");
  const { data } = await world.project.ok("GET", "/translations/matrix?languages=vi&limit=200");
  const of = (key) => Object.values(data.find((r) => r.key === key).translations.vi).slice(0, 2).join();
  assert.deepEqual(["a.buy", "b.pay", "c.late"].map(of), ["Vé của Bo,translated", "Bo trả,translated", "Trễ của Bo,translated"]);
  await offered("a.buy", "Vé của Ana");
  assert.match(await cellOf(s, "a.buy").innerText(), /Vé của Bo/);

  // the page is left, with one that was refused and with one that is still typed in
  texts.answer = broken;
  await s.write("d.seat", "vi");
  await typed(s).fill("Ghế của Ana");
  await s.write("e.gate", "vi");
  await until(() => lostIn(s), (all) => all.length === 1);
  await typed(s).fill("Cổng của Ana");
  await world.write({ "d.seat": { vi: "Ghế của Bo" }, "e.gate": { vi: "Cổng của Bo" } });
  texts.answer = null;
  await goTo(s, world.slug, "/trash");
  await s.message("The text has changed");
  await until(() => inTab(page), (all) => all.length >= 2);
  await page.waitForTimeout(600);
  const now = await world.texts("vi");
  assert.deepEqual([now["d.seat"], now["e.gate"]], ["Ghế của Bo", "Cổng của Bo"]);
  await goTo(s, world.slug, "/translations?langs=vi");
  await until(() => really(s, '.slot[data-tag="vi"]'), (all) => all.join().includes("Cổng của Bo"));
  await offered("d.seat", "Ghế của Ana");
  await offered("e.gate", "Cổng của Ana");
  await s.close();
});

// Ana's text did not get through, somebody else stored another one meanwhile, and the network is back with her cell open.
const outdid = async (s, world, texts, { typed: text = "Vé của Ana" } = {}) => {
  const { page } = s;
  await world.write({ "a.buy": { vi: "Mua vé" } });
  await goTo(s, world.slug, "/trash");
  await goTo(s, world.slug, "/translations?langs=vi");
  await until(() => really(s, '.srow[data-id] .slot[data-tag="vi"]'), (all) => all[0]?.includes("Mua vé"));
  await page.waitForTimeout(300);
  texts.answer = "gone";
  await s.write("a.buy", "vi");
  if (text) await typed(s).fill(text);
  await page.keyboard.press(text ? "Control+Enter" : "Control+Shift+Enter");
  await page.locator(OPEN).getByText("Cannot reach the server").waitFor();
  await world.write({ "a.buy": { vi: "Vé của Bo" } });
  texts.answer = null;
  await online(page);
  await page.locator(OPEN).getByText("The text has changed").waitFor();
  texts.sent.length = 0;
};

test("however a cell is left whose text somebody else outdid, what they stored stays, and hers is offered", { skip: SKIP, timeout: 180_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/trash", { mayFail: true });
  const { page } = s;
  await page.getByText("Nothing in the trash").waitFor();
  const texts = await refusing(page);
  const now = async () => (await world.project.ok("GET", "/translations/matrix?languages=vi&limit=200")).data.find((r) => r.key === "a.buy").translations.vi;
  const ways = {
    "a press elsewhere": () => page.locator(".search input").click(),
    "another cell": () => s.write("b.pay", "vi"),
    "the next page": () => goTo(s, world.slug, "/trash"),
    Save: () => page.keyboard.press("Control+Enter"),
    Approve: () => page.keyboard.press("Control+Shift+Enter"),
  };
  for (const [way, leave] of Object.entries(ways)) {
    await outdid(s, world, texts);
    assert.equal(await typed(s).inputValue(), "Vé của Ana", `${way}: what she typed is still in the field`);
    await leave();
    await page.waitForTimeout(3 * LAG);
    assert.deepEqual([(await now()).text, texts.sent], ["Vé của Bo", []], way);
    await goTo(s, world.slug, "/translations?langs=vi");
    await page.keyboard.press("Escape");
    await s.write("a.buy", "vi");
    assert.equal(await typed(s).inputValue(), "Vé của Bo", way);
    await page.locator(`${OPEN} [data-match]`).getByText("Vé của Ana").waitFor();
    await page.keyboard.press("Escape");
  }

  // once she has seen it, hers goes over it with a press
  await outdid(s, world, texts);
  await page.locator(".search input").click();
  await s.message("The text has changed");
  await s.write("a.buy", "vi");
  await page.locator(`${OPEN} [data-match]`).getByText("Vé của Ana").click();
  await page.keyboard.press("Control+Enter");
  assert.equal(await until(async () => (await now()).text, (text) => text === "Vé của Ana"), "Vé của Ana");

  // who only approved sees the other text in its place, and it is that one which is approved then
  // (no other string waits for it, or that one would open)
  await world.project.ok("POST", "/translations/review", { namespace: "default", key: "b.pay", language: "vi", action: "approve" });
  for (const way of ["a press elsewhere", "the next page"]) {
    await outdid(s, world, texts, { typed: "" });
    await until(() => typed(s).inputValue(), (text) => text === "Vé của Bo");
    await ways[way]();
    await page.waitForTimeout(3 * LAG);
    assert.deepEqual([(await now()).text, texts.sent], ["Vé của Bo", []], way);
  }
  await outdid(s, world, texts, { typed: "" });
  assert.equal(await until(() => typed(s).inputValue(), (text) => text === "Vé của Bo"), "Vé của Bo");
  await ways.Approve();
  const approved = await until(now, ({ state }) => state === "reviewed");
  assert.deepEqual([approved.text, approved.state], ["Vé của Bo", "reviewed"]);
  assert.match(await cellOf(s, "a.buy").innerText(), /Vé của Bo/);
  await s.close();
});

test("a text that was refused goes over no other one when its cell is only left, and gets through when there is none", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  const texts = await refusing(page);
  const refused = async (key, text) => {
    texts.answer = broken;
    await s.write(key, "vi");
    await typed(s).fill(text);
    await page.keyboard.press("Control+Enter");
    await page.locator(OPEN).getByText(broken.message).waitFor();
    texts.answer = null;
  };
  await refused("a.buy", "Vé của Ana");
  await page.locator(".search input").click();
  assert.equal((await until(() => world.texts("vi"), (now) => now["a.buy"] === "Vé của Ana"))["a.buy"], "Vé của Ana");

  await refused("b.pay", "Ana trả");
  await world.write({ "b.pay": { vi: "Bo trả" } });
  await page.locator(".search input").click();
  await s.message("The text has changed");
  assert.equal((await world.texts("vi"))["b.pay"], "Bo trả");

  // the page opens again as it was left, before the server says what stands there now
  await goTo(s, world.slug, "/trash");
  await page.route(/\/translations\/matrix/, (route) => setTimeout(() => route.fallback().catch(() => {}), 2 * LAG));
  await goTo(s, world.slug, "/translations?langs=vi");
  const again = cellOf(s, "b.pay").locator('[data-action="save-again"]');
  if (await again.count()) await again.click();
  await page.waitForTimeout(6 * LAG);
  assert.equal((await world.texts("vi"))["b.pay"], "Bo trả");
  await s.close();
});

test("a look at what stands there that fails lets nothing go over it", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/trash", { mayFail: true });
  const { page } = s;
  await page.getByText("Nothing in the trash").waitFor();
  const texts = await refusing(page);
  const looks = await failing(page, (method, path) => path.endsWith("/translations/matrix"));
  for (const answer of [broken, "gone"]) {
    await outdid(s, world, texts);
    looks.answer = answer;
    await page.keyboard.press("Control+Enter");
    await page.locator(OPEN).getByText(answer === "gone" ? "Cannot reach the server" : broken.message).waitFor();
    looks.answer = null;
    await page.keyboard.press("Control+Enter");
    await s.message("The text has changed");
    assert.deepEqual([(await world.texts("vi"))["a.buy"], texts.sent], ["Vé của Bo", []]);
    await page.keyboard.press("Escape");
  }
  await s.close();
});

test("a text that came to the page while somebody typed is not replaced before it was shown", { skip: SKIP, timeout: 180_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  await s.row("a.buy").waitFor();
  const texts = await refusing(page);
  const ways = {
    Save: () => page.keyboard.press("Control+Enter"),
    Approve: () => page.keyboard.press("Control+Shift+Enter"),
    "a press elsewhere": () => page.locator(".search input").click(),
  };
  // the page opens as it was left, and its news come while she types
  await page.route(/\/translations\/matrix/, (route) => setTimeout(() => route.fallback().catch(() => {}), 2 * LAG));
  for (const [way, leave] of Object.entries(ways)) {
    await goTo(s, world.slug, "/trash");
    await world.write({ "a.buy": { vi: `Bo: ${way}` } });
    const news = page.waitForResponse((res) => res.url().includes("/translations/matrix"));
    await goTo(s, world.slug, "/translations?langs=vi");
    await s.write("a.buy", "vi");
    await typed(s).fill("Vé của Ana");
    await news;
    await page.waitForTimeout(LAG);
    assert.equal(await typed(s).inputValue(), "Vé của Ana", way);
    await leave();
    await cellOf(s, "a.buy").getByText(`Bo: ${way}`).waitFor();
    await s.message("The text has changed");
    assert.deepEqual([(await world.texts("vi"))["a.buy"], texts.sent], [`Bo: ${way}`, []], way);
    await page.keyboard.press("Escape");
    await s.write("a.buy", "vi");
    assert.equal(await typed(s).inputValue(), `Bo: ${way}`, way);
    await page.locator(`${OPEN} [data-match]`).getByText("Vé của Ana").waitFor();
    await page.keyboard.press("Escape");
  }

  // the source text: opening its cell asks for it
  const base = async () => (await world.project.ok("GET", "/translations/matrix?languages=en&limit=200")).data.find((r) => r.key === "b.pay").translations.en;
  for (const [way, leave] of Object.entries(ways)) {
    const theirs = `Pay, ${way}`;
    await goTo(s, world.slug, "/trash");
    await goTo(s, world.slug, "/translations?langs=vi");
    await page.waitForTimeout(3 * LAG);
    await world.write({ "b.pay": { en: theirs } });
    await s.write("b.pay", "en");
    await page.waitForTimeout(4 * LAG);
    if (way !== "Approve") await typed(s).fill("Pay, Ana");
    await leave();
    await cellOf(s, "b.pay", "en").getByText(theirs).waitFor();
    await page.waitForTimeout(3 * LAG);
    const now = await base();
    assert.deepEqual([now.text, now.state, texts.sent], [theirs, "translated", []], way);
    await page.keyboard.press("Escape");
  }
  await s.close();
});

const news = (s, world) => s.page.evaluate(async (slug) => void (await import("/js/session.js")).takenBack(slug), world.slug);

test("the second of two texts goes over no other one when the first did not arrive", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  await s.row("a.buy").waitFor();
  // no other string waits for an approval, or that one would open
  await world.project.ok("POST", "/translations/review", { namespace: "default", key: "b.pay", language: "vi", action: "approve" });
  for (const press of ["Control+Enter", "Control+Shift+Enter"]) {
    await world.write({ "a.buy": { vi: "Mua vé" } });
    await news(s, world);
    await cellOf(s, "a.buy").getByText("Mua vé").waitFor();
    let first;
    const gone = new Promise((go) => (first = go));
    let sent = 0;
    const isText = (url) => /\/translations$/.test(url.pathname);
    const once = async (route) => {
      if (route.request().method() !== "PUT" || sent++) return route.fallback();
      await gone;
      return route.abort();
    };
    await page.route(isText, once);
    await s.write("a.buy", "vi");
    await typed(s).fill("Ana một");
    await page.keyboard.press("Control+Enter");
    await world.write({ "a.buy": { vi: "Vé của Bo" } });
    const read = page.waitForResponse((res) => res.url().includes("/translations/matrix"));
    await news(s, world);
    await read;
    await page.waitForTimeout(LAG);
    await s.write("a.buy", "vi");
    await typed(s).fill("Ana hai");
    await page.keyboard.press(press);
    first();
    await cellOf(s, "a.buy").getByText("Vé của Bo").waitFor();
    assert.equal((await world.texts("vi"))["a.buy"], "Vé của Bo", press);
    await page.unroute(isText, once);
    await page.keyboard.press("Escape");
    await s.write("a.buy", "vi");
    await page.locator(`${OPEN} [data-match]`).getByText("Ana hai").waitFor();
    await page.keyboard.press("Escape");
  }
  await s.close();
});

test("a text goes over no other one that is here and that the page did not take in yet", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  await s.row("a.buy").waitFor();
  await page.waitForLoadState("networkidle");
  // the page opens as it was left and takes all its news in at once, and the figures among them are late
  await goTo(s, world.slug, "/trash");
  await world.write({ "a.buy": { vi: "Vé của Bo" } });
  await page.route(/\/stats$/, (route) => setTimeout(() => route.fallback().catch(() => {}), 6 * LAG));
  const read = page.waitForResponse((res) => res.url().includes("/translations/matrix"));
  await goTo(s, world.slug, "/translations?langs=vi");
  // a text that is stored elsewhere meanwhile makes the whole list out of date
  await s.write("c.late", "vi");
  await typed(s).fill("Muộn");
  await (await read).finished();
  await page.waitForTimeout(100);
  await page.keyboard.press("Control+Enter");
  await s.write("a.buy", "vi");
  await typed(s).fill("Vé của Ana");
  await page.keyboard.press("Control+Enter");
  await cellOf(s, "a.buy").getByText("Vé của Bo").waitFor();
  const texts = await world.texts("vi");
  assert.deepEqual([texts["a.buy"], texts["c.late"]], ["Vé của Bo", "Muộn"]);
  await s.close();
});

test("one's own text whose answer was lost is not somebody else's, and waits no longer once the page has it", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  await s.row("a.buy").waitFor();
  let isLost = false;
  await page.route(/\/translations$/, async (route) => {
    if (!isLost || route.request().method() !== "PUT") return route.fallback();
    isLost = false;
    await route.fetch();
    return route.abort();
  });
  const lost = async (key, text) => {
    isLost = true;
    await s.write(key, "vi");
    await typed(s).fill(text);
    await page.locator(".search input").click();
    await cellOf(s, key).locator(".unsaved").waitFor();
    assert.equal((await world.texts("vi"))[key], text);
  };
  for (const leave of [() => page.keyboard.press("Control+Enter"), () => page.locator(".search input").click()]) {
    await lost("a.buy", "Ana một");
    await s.write("a.buy", "vi");
    await typed(s).fill("Ana hai");
    await leave();
    assert.equal((await until(() => world.texts("vi"), (now) => now["a.buy"] === "Ana hai"))["a.buy"], "Ana hai");
    await until(() => page.locator(OPEN).count(), (n) => n === 0);
    assert.equal(await cellOf(s, "a.buy").locator(".unsaved").count(), 0);
  }

  // after Escape the page shows which of the two the server has
  await lost("a.buy", "Ana ba");
  await s.write("a.buy", "vi");
  await page.keyboard.press("Escape");
  await cellOf(s, "a.buy").getByText("Ana ba").waitFor();
  assert.deepEqual([await cellOf(s, "a.buy").locator(".unsaved").count(), await inTab(page)], [0, []]);

  // the same for an approval
  const state = async () => (await world.project.ok("GET", "/translations/matrix?languages=vi&limit=200")).data.find((r) => r.key === "b.pay").translations.vi.state;
  let isApproved = false;
  const once = async (route) => {
    if (isApproved) return route.fallback();
    isApproved = true;
    await route.fetch();
    return route.abort();
  };
  await page.route(/\/translations\/review$/, once);
  await s.write("b.pay", "vi");
  await page.keyboard.press("Control+Shift+Enter");
  await page.locator(OPEN).getByText("Cannot reach the server").waitFor();
  assert.equal(await state(), "reviewed");
  await page.keyboard.press("Control+Shift+Enter");
  await cellOf(s, "b.pay").getByText("Vietnamese, approved:").waitFor({ state: "attached" });
  await page.waitForTimeout(2 * LAG);
  assert.deepEqual([await state(), await cellOf(s, "b.pay").locator(".unsaved").count()], ["reviewed", 0]);
  await page.keyboard.press("Escape");

  await lost("b.pay", "Ana trả");
  assert.equal(await asksToStay(page), true);
  await news(s, world);
  await until(() => lostIn(s), (all) => all.length === 0);
  assert.deepEqual([await lostIn(s), await inTab(page), await asksToStay(page)], [[], [], false]);
  // the same in its open cell
  await lost("b.pay", "Ana trả tiền");
  await s.write("b.pay", "vi");
  await page.locator(OPEN).getByText("Cannot reach the server").waitFor();
  await news(s, world);
  await page.locator(OPEN).getByText("Cannot reach the server").waitFor({ state: "hidden" });
  assert.deepEqual([await typed(s).inputValue(), await inTab(page)], ["Ana trả tiền", []]);
  await s.close();
});

test("the form of a string stores no source text over one that the page heard of meanwhile", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  await s.row("a.buy").waitFor();
  const base = async (key) => (await world.project.ok("GET", "/translations/matrix?languages=en&limit=200")).data.find((r) => r.key === key)?.base_text;
  const form = page.locator(".view:not([inert]) .srow form.newrow");
  const field = (name) => form.locator(`[name="${name}"]`);
  const save = () => form.locator('[type="submit"]').click();
  const heard = async () => {
    const read = page.waitForResponse((res) => res.url().includes("/translations/matrix"));
    await news(s, world);
    await read;
    await page.waitForTimeout(LAG);
  };
  // while it is open
  await fromMenu(s, "a.buy", "Edit");
  await world.write({ "a.buy": { en: "Buy, says Bo" } });
  await heard();
  await field("text").fill("Buy, says Ana");
  await save();
  await cellOf(s, "a.buy", "en").getByText("Buy, says Bo").waitFor();
  await s.message("The text has changed");
  assert.equal(await base("a.buy"), "Buy, says Bo");

  // The new text is stored and the new key is taken: the form comes back with what the string says by then.
  await fromMenu(s, "b.pay", "Edit");
  await field("text").fill("Pay, Ana");
  await field("key").fill("c.late");
  await save();
  await form.getByText("already exists").waitFor();
  assert.equal(await until(() => base("b.pay"), (text) => text === "Pay, Ana"), "Pay, Ana");
  await goTo(s, world.slug, "/trash");
  await world.write({ "b.pay": { en: "Pay, Bo" } });
  await goTo(s, world.slug, "/translations?langs=vi&q=b.pay");
  await form.waitFor();
  assert.deepEqual([await field("key").inputValue(), await field("text").inputValue()], ["c.late", "Pay, Bo"]);
  // what is typed into it after that is not lost, and goes over no other text either
  await field("text").fill("Pay, Ana again");
  await goTo(s, world.slug, "/trash");
  await world.write({ "b.pay": { en: "Pay, Bo again" } });
  await goTo(s, world.slug, "/translations?langs=vi");
  await form.waitFor();
  assert.equal(await field("text").inputValue(), "Pay, Ana again");
  await field("key").fill("b.paid");
  await save();
  await cellOf(s, "b.paid", "en").getByText("Pay, Bo again").waitFor();
  await page.waitForTimeout(2 * LAG);
  assert.equal(await base("b.paid"), "Pay, Bo again");
  await s.close();
});

test("the text that somebody types in stays where it is when a string above it is sent once more", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  await s.row("a.buy").waitFor();
  const texts = await refusing(page);
  texts.answer = "gone";
  await s.write("a.buy", "vi");
  await typed(s).fill("Vé");
  await page.locator(".search input").click();
  await cellOf(s, "a.buy").locator(".unsaved").waitFor();
  await s.write("b.pay", "vi");
  await typed(s).fill("Trả");
  await page.waitForTimeout(2 * LAG);
  const top = () => typed(s).evaluate((x) => Math.round(x.getBoundingClientRect().top));
  const was = await top();
  // refused once more, and then stored
  await online(page);
  await page.waitForTimeout(4 * LAG);
  assert.equal(await cellOf(s, "a.buy").locator(".unsaved").count(), 1);
  assert.equal(await top(), was);
  texts.answer = null;
  await online(page);
  await until(() => cellOf(s, "a.buy").locator(".unsaved").count(), (n) => n === 0);
  await page.waitForTimeout(LAG);
  assert.deepEqual([await top(), await typed(s).inputValue(), await page.evaluate(() => scrollY)], [was, "Trả", 0]);
  // the string has its own height again once that text is closed
  const height = () => s.row("a.buy").evaluate((x) => x.offsetHeight);
  const propped = await height();
  await page.keyboard.press("Escape");
  await until(height, (now) => now < propped);
  assert.ok((await height()) < propped);
  await s.close();
});

test("the source text of a form that could not be stored is corrected in the form, and stored", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  await s.row("a.buy").waitFor();
  const base = async () => (await world.project.ok("GET", "/translations/matrix?languages=en&limit=200")).data.find((r) => r.key === "a.buy").base_text;
  const form = page.locator(".view:not([inert]) .srow form.newrow");
  const fill = async (text, note) => {
    await form.locator('[name="text"]').fill(text);
    await form.locator('[name="description"]').fill(note);
    await form.locator('[type="submit"]').click();
  };
  const breaks = (route) => (route.request().method() === "GET" ? route.fallback() : route.fulfill({ status: 500, json: { error: { code: "internal", message: "Something broke." } } }));
  await page.route(/\/(translations|keys\/a\.buy.*)$/, breaks);
  await fromMenu(s, "a.buy", "Edit");
  await fill("Buy one", "on the first page");
  await form.getByText("Something broke").waitFor();
  assert.equal(await base(), "Buy a ticket");
  await page.unroute(/\/(translations|keys\/a\.buy.*)$/, breaks);
  await fill("Buy two", "on the first page");
  assert.equal(await until(base, (text) => text === "Buy two"), "Buy two");
  await form.waitFor({ state: "detached" });
  await cellOf(s, "a.buy", "en").getByText("Buy two").waitFor();
  assert.deepEqual(await inTab(page), []);
  await s.close();
});

test("a text that is put back over one whose answer was lost waits until the server has it, and goes over nobody else's", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...TRIP, "e.gate": { en: "Gate" }, "f.sell": { en: "Sell", vi: "Bán vé" } });
  const s = await open(world.owner, world.slug, "/translations?langs=vi,ja", { mayFail: true });
  const { page } = s;
  await s.row("a.buy").waitFor();
  let how = "";
  // what the page reads waits for this
  let reads = null;
  await page.route(/\/translations(\/matrix.*)?$/, async (route) => {
    const isWrite = route.request().method() === "PUT";
    if (how === "lost" && isWrite) return route.fetch().then(() => route.abort());
    if (!isWrite) await reads;
    if (how === "broken") return route.fulfill({ status: 500, json: { error: { code: "internal", message: "Something broke." } } });
    return route.fallback();
  });
  // the first text arrives and its answer does not, and then the one before it is put back while nothing works
  const putBack = async (key, text, before) => {
    how = "lost";
    await s.write(key, "vi");
    await typed(s).fill(text);
    await page.locator(".search input").click();
    await cellOf(s, key).locator(".unsaved").waitFor();
    how = "broken";
    await s.write(key, "vi");
    await typed(s).fill(before);
    await page.locator(".search input").click();
    await cellOf(s, key).getByText("Something broke").waitFor();
    how = "";
    assert.equal((await world.texts("vi"))[key], text);
  };
  await putBack("a.buy", "Vé sai", "Mua vé");
  assert.match((await cellOf(s, "a.buy").innerText()).replace(/\s+/g, " "), /Didn’t save/);
  // what the server says of another language of the string is no word about this text
  await s.write("a.buy", "ja");
  await typed(s).fill("切符");
  await page.keyboard.press("Control+Enter");
  await until(() => world.texts("ja"), (now) => now["a.buy"] === "切符");
  await page.waitForTimeout(3 * LAG);
  assert.equal(await cellOf(s, "a.buy").locator(".unsaved").count(), 1);
  await cellOf(s, "a.buy").locator('[data-action="save-again"]').click();
  assert.equal((await until(() => world.texts("vi"), (now) => now["a.buy"] === "Mua vé"))["a.buy"], "Mua vé");
  await until(() => cellOf(s, "a.buy").locator(".unsaved").count(), (n) => n === 0);

  // somebody else has written there since: nothing has to be put back any more
  await putBack("e.gate", "Cổng sai", "");
  await world.write({ "e.gate": { vi: "Cổng của Bo" } });
  await cellOf(s, "e.gate").locator('[data-action="save-again"]').click();
  await cellOf(s, "e.gate").getByText("Cổng của Bo").waitFor();
  await page.waitForTimeout(2 * LAG);
  assert.equal((await world.texts("vi"))["e.gate"], "Cổng của Bo");
  assert.deepEqual([await cellOf(s, "e.gate").locator(".unsaved").count(), await inTab(page), await page.locator("body > .toasts .toast").count()], [0, [], 0]);

  // The page hears what is there while the cell is open. One's own text that was given up does not come back into it.
  const heard = async () => {
    const read = page.waitForResponse((res) => res.url().includes("/translations/matrix"));
    await news(s, world);
    await read;
    await page.waitForTimeout(LAG);
  };
  await putBack("b.pay", "Trả sai", "Trả tiền");
  await s.write("b.pay", "vi");
  await heard();
  assert.equal(await typed(s).inputValue(), "Trả tiền");
  await page.locator(".search input").click();
  assert.equal((await until(() => world.texts("vi"), (now) => now["b.pay"] === "Trả tiền"))["b.pay"], "Trả tiền");
  // somebody else's does, and what is typed meanwhile does not go over it
  await until(() => cellOf(s, "b.pay").locator(".unsaved").count(), (n) => n === 0);
  await putBack("b.pay", "Trả sai", "Trả tiền");
  // the page reads a string once more after it was stored: the cell would show the new text before anything is typed over it
  let go;
  reads = new Promise((ok) => (go = ok));
  await world.write({ "b.pay": { vi: "Trả của Bo" } });
  await s.write("b.pay", "vi");
  await typed(s).fill("Trả của Ana");
  go();
  await heard();
  await page.locator(".search input").click();
  await s.message("The text has changed");
  await cellOf(s, "b.pay").getByText("Trả của Bo").waitFor();
  assert.equal((await world.texts("vi"))["b.pay"], "Trả của Bo");

  // what was given up is what somebody wants after all, once the page knows that it is there
  await putBack("f.sell", "Bán sai", "Bán vé");
  page.on("dialog", (dialog) => dialog.accept().catch(() => {}));
  await page.reload();
  await cellOf(s, "f.sell").locator(".unsaved").waitFor();
  await s.write("f.sell", "vi");
  assert.equal(await typed(s).inputValue(), "Bán vé");
  await typed(s).fill("Bán sai");
  await page.keyboard.press("Control+Enter");
  await until(() => cellOf(s, "f.sell").locator(".unsaved").count(), (n) => n === 0);
  await page.waitForTimeout(3 * LAG);
  assert.deepEqual([await cellOf(s, "f.sell").getByText("Bán sai").count(), (await world.texts("vi"))["f.sell"]], [1, "Bán sai"]);
  await s.close();
});

test("a text that could not be stored is kept when its cell is opened and closed by whoever may only read there by then", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const bo = await world.join("bo", "translate");
  const right = async (permission) => assert.equal((await call(world.owner.token, "PUT", `/v1/projects/${world.slug}/members/${bo.id}`, { permission })).status, 200);
  const s = await open(bo, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  await s.row("a.buy").waitFor();
  page.on("dialog", (dialog) => dialog.accept().catch(() => {}));
  await page.route(/\/translations$/, (route) => (route.request().method() === "PUT" ? route.abort() : route.fallback()));
  await s.write("a.buy", "vi");
  await typed(s).fill("Vé của Bo");
  await page.locator(".search input").click();
  await cellOf(s, "a.buy").locator(".unsaved").waitFor();
  await right("view");
  await page.reload();
  await cellOf(s, "a.buy").locator(".unsaved").waitFor();
  const read = (key) => s.row(key).locator(".cell--read");
  // with Escape, and by opening another one
  for (const close of [() => page.keyboard.press("Escape"), () => cellOf(s, "b.pay").locator('[data-nav="vi"]').click()]) {
    await cellOf(s, "a.buy").locator('[data-nav="vi"]').click();
    await read("a.buy").waitFor();
    await close();
    await read("a.buy").waitFor({ state: "detached" });
    await page.waitForTimeout(2 * LAG);
    assert.deepEqual([await cellOf(s, "a.buy").locator(".unsaved").count(), (await inTab(page)).map(([, { text }]) => text)], [1, ["Vé của Bo"]]);
  }
  await s.close();
});

test("what the memory writes into a gap does not hold back who typed there meanwhile", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("PATCH", "", { memory_fill: true });
  await world.project.ok("POST", "/translations/review", { namespace: "default", key: "b.pay", language: "vi", action: "approve" });
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  await s.row("c.late").waitFor();
  await s.write("c.late", "vi");
  await typed(s).fill("Ana trả");
  // the source text is one now that somebody approved a translation of
  await world.write({ "c.late": { en: "Pay" } });
  assert.equal((await until(() => world.texts("vi"), (now) => now["c.late"]))["c.late"], "Trả tiền");
  await news(s, world);
  await page.waitForTimeout(3 * LAG);
  await page.keyboard.press("Control+Enter");
  assert.equal((await until(() => world.texts("vi"), (now) => now["c.late"] === "Ana trả"))["c.late"], "Ana trả");
  await s.close();
});

test("what the machine writes into a gap does not hold back who typed there meanwhile", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  await s.row("c.late").waitFor();
  // no model runs here: a text that is written stands in for one of the machine
  await page.route(/\/translations\/matrix/, async (route) => {
    const response = await route.fetch();
    const list = await response.json();
    for (const row of list.data ?? []) if (row.translations?.vi?.text === "Máy: muộn") row.translations.vi.mt = 1;
    await route.fulfill({ response, json: list });
  });
  await s.write("c.late", "vi");
  await typed(s).fill("Muộn");
  await world.write({ "c.late": { vi: "Máy: muộn" } });
  await news(s, world);
  await page.waitForTimeout(3 * LAG);
  await page.keyboard.press("Control+Enter");
  assert.equal((await until(() => world.texts("vi"), (now) => now["c.late"] === "Muộn"))["c.late"], "Muộn");
  await s.close();
});

test("taking back the approval of a source text is sent once more when it was refused", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  await s.row("a.buy").waitFor();
  const texts = await refusing(page);
  const state = async () => (await world.project.ok("GET", "/translations/matrix?languages=en&limit=200")).data.find((r) => r.key === "a.buy").translations.en.state;
  const ways = { "Try again": () => cellOf(s, "a.buy", "en").locator('[data-action="save-again"]').click(), "the next page": () => goTo(s, world.slug, "/trash") };
  for (const [way, goOn] of Object.entries(ways)) {
    await world.project.ok("POST", "/translations/review", { namespace: "default", key: "a.buy", language: "en", action: "approve" });
    await s.write("a.buy", "en");
    await page.locator(`${OPEN} [data-do="approve"][aria-pressed="true"]`).waitFor();
    texts.answer = broken;
    await page.locator(`${OPEN} [data-do="approve"]`).click();
    await page.locator(".search input").click();
    await cellOf(s, "a.buy", "en").locator(".unsaved").waitFor();
    texts.answer = null;
    assert.equal(await state(), "reviewed");
    await goOn();
    assert.equal(await until(state, (is) => is === "translated"), "translated", way);
  }
  await s.close();
});

test("a text that somebody typed over one that they saw is stored, whatever the network does meanwhile", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await s.row("a.buy").waitFor();
  const texts = await refusing(page);
  const refused = async (key, text) => {
    texts.answer = "gone";
    await s.write(key, "vi");
    await typed(s).fill(text);
    await page.locator(".search input").click();
    await cellOf(s, key).locator(".unsaved").waitFor();
    texts.answer = null;
  };
  await refused("a.buy", "Vé của Ana");
  await world.write({ "a.buy": { vi: "Vé của Bo" } });
  await news(s, world);
  await cellOf(s, "a.buy").getByText("Vé của Bo").waitFor();
  await s.write("a.buy", "vi");
  assert.equal(await typed(s).inputValue(), "Vé của Bo");
  await typed(s).fill("Vé của Ana, sau Bo");
  texts.sent.length = 0;
  await online(page);
  await page.waitForTimeout(3 * LAG);
  assert.deepEqual([await typed(s).inputValue(), await page.locator(OPEN).getByText("The text has changed").count(), texts.sent], ["Vé của Ana, sau Bo", 0, []]);
  await page.keyboard.press("Control+Enter");
  assert.equal((await until(() => world.texts("vi"), (now) => now["a.buy"] === "Vé của Ana, sau Bo"))["a.buy"], "Vé của Ana, sau Bo");
  await page.keyboard.press("Escape");

  // a string above the open cell says no longer that it is not stored once it is
  await refused("a.buy", "Vé");
  await s.write("d.seat", "vi");
  await typed(s).fill("Ghế");
  await online(page);
  assert.equal((await until(() => world.texts("vi"), (now) => now["a.buy"] === "Vé"))["a.buy"], "Vé");
  await until(() => cellOf(s, "a.buy").locator(".unsaved").count(), (n) => n === 0);
  assert.deepEqual([await cellOf(s, "a.buy").locator(".unsaved").count(), await typed(s).inputValue(), errors], [0, "Ghế", []]);
  await s.close();
});

test("a deleted string stays away with the text that was refused in it, and holds nothing else back", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  const texts = await refusing(page);
  const deleted = async (key) => {
    texts.answer = broken;
    await s.write(key, "vi");
    await typed(s).fill("Của Ana");
    await page.locator(".search input").click();
    await until(() => lostIn(s), (all) => all.length === 1);
    texts.answer = null;
    await fromMenu(s, key, "Delete");
    await until(() => keysOf(s), (all) => !all.includes(key));
  };
  // a list from before, by another address, still has it
  await goTo(s, world.slug, "/trash");
  await goTo(s, world.slug, "/translations?langs=vi&q=a.buy");
  await deleted("a.buy");
  await page.waitForTimeout(2 * LAG);
  await goTo(s, world.slug, "/trash");
  // news of the project come in all the same
  await world.project.ok("POST", "/languages", { tag: "fr" });
  await goTo(s, world.slug, "/translations?langs=vi");
  await page.waitForTimeout(4 * LAG);
  assert.deepEqual([(await keysOf(s)).includes("a.buy"), await lostIn(s)], [false, []]);
  await page.locator('.view:not([inert]) [data-deck] [data-tag="fr"]').waitFor();

  // an Undo that is refused leaves it in the trash
  await deleted("b.pay");
  const undone = await failing(page, (method, path) => method !== "GET" && /\/undo|\/restore/.test(path));
  undone.answer = broken;
  await newest(s).click();
  await s.message(broken.message);
  await until(() => keysOf(s), (all) => !all.includes("b.pay"));
  await page.waitForTimeout(3 * LAG);
  assert.deepEqual([(await keysOf(s)).includes("b.pay"), await lostIn(s)], [false, []]);
  await s.close();
});

test("a string that is back from the trash shows its refused text in a list from before, which hears nothing new", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  await s.row("a.buy").waitFor();
  const texts = await refusing(page);
  await goTo(s, world.slug, "/trash");
  await goTo(s, world.slug, "/translations?langs=vi&q=a.buy");
  await until(() => keysOf(s), (all) => all.length === 1);
  await page.waitForTimeout(2 * LAG);
  texts.answer = broken;
  await s.write("a.buy", "vi");
  await typed(s).fill("Của Ana");
  await page.locator(".search input").click();
  await until(() => lostIn(s), (all) => all.length === 1);
  texts.answer = null;
  await fromMenu(s, "a.buy", "Delete");
  await until(async () => !(await world.texts("vi"))["a.buy"], Boolean);
  await goTo(s, world.slug, "/trash");
  await page.locator(".view:not([inert])").getByRole("button", { name: /^Restore/ }).first().click();
  await until(async () => (await world.texts("vi"))["a.buy"], Boolean);
  await goTo(s, world.slug, "/translations?langs=vi");
  assert.deepEqual((await until(() => lostIn(s), (all) => all.length === 1)).map((says) => says.includes("Của Ana")), [true]);
  await cellOf(s, "a.buy").locator('[data-action="save-again"]').click();
  assert.equal((await until(() => world.texts("vi"), (now) => now["a.buy"] === "Của Ana"))["a.buy"], "Của Ana");
  assert.deepEqual(await until(() => lostIn(s), (all) => all.length === 0), []);
  await s.close();
});

test("the cell of a language that is gone from the project closes, and its text can be copied", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi,ja", { mayFail: true });
  const { page } = s;
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await s.write("a.buy", "ja");
  await typed(s).fill("切符");
  await world.project.ok("DELETE", "/languages/ja");
  await news(s, world);
  await page.getByRole("button", { name: "Copy text" }).waitFor();
  assert.deepEqual([await page.locator(OPEN).count(), await page.locator(".srow.is-open").count(), errors], [0, 0, []]);
  await s.close();
});

test("a text waits for whoever typed it, and is not sent for somebody else who signs in", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const bo = await world.join("bo", "translate");
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  // whoever signs in ends the session that the browser had
  const signedIn = async ({ email }) => (await call(null, "POST", "/v1/auth/login", { email, password: "password123" })).body.token;
  const [reads, again, boElsewhere] = [await signedIn(world.owner), await signedIn(world.owner), await signedIn(bo)];
  const stored = async () => (await world.project.ok("GET", "/translations/matrix?languages=vi&limit=200", undefined, reads)).data.find((r) => r.key === "a.buy").translations.vi.text;
  const signIn = (token) =>
    page.evaluate(async (token) => {
      const { getMe, startSession } = await import("/js/session.js");
      startSession(token);
      await getMe();
    }, token);
  const texts = await refusing(page);
  texts.answer = "gone";
  await s.write("a.buy", "vi");
  await typed(s).fill("Lời riêng của Ana");
  await page.locator(".search input").click();
  await until(() => lostIn(s), (all) => all.length === 1);
  await goTo(s, world.slug, "/trash");
  await s.message("Didn’t save");
  texts.answer = null;
  texts.sent.length = 0;
  await signIn(bo.token);
  await online(page);
  await page.waitForTimeout(800);
  assert.deepEqual(texts.sent, []);
  assert.equal(await stored(), "Mua vé");
  await goTo(s, world.slug, "/translations?langs=vi");
  await cellOf(s, "a.buy").waitFor();
  assert.deepEqual(await lostIn(s), [], "nobody else sees it");

  // she is back, on a page without texts since leaving one with them would send it, and another tab signs in as somebody else
  await goTo(s, world.slug, "/trash");
  await signIn(again);
  await goTo(s, world.slug, "/translations?langs=vi");
  await until(() => lostIn(s), (all) => all.length === 1);
  const inOtherTab = (token) => page.evaluate((token) => localStorage.setItem("locodeck_token", token), token);
  await inOtherTab(boElsewhere);
  await page.locator('[data-action="save-again"]').click();
  await page.waitForTimeout(800);
  assert.deepEqual([texts.sent, (await lostIn(s)).length], [[], 1]);
  await inOtherTab(again);
  await page.locator('[data-action="save-again"]').click();
  assert.equal(await until(stored, (text) => text !== "Mua vé"), "Lời riêng của Ana");
  await s.close();
});

test("what waits in a project is let go of when whoever typed it leaves the project, and stays for anybody else", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const [bo, linh] = [await world.join("bo", "translate"), await world.join("linh", "translate")];
  const s = await open(bo, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  // whoever signs in ends the session that the browser had
  const signedIn = async ({ email }) => (await call(null, "POST", "/v1/auth/login", { email, password: "password123" })).body.token;
  const [reads, first, again] = [await signedIn(world.owner), await signedIn(world.owner), await signedIn(world.owner)];
  const stored = async () => (await world.project.ok("GET", "/translations/matrix?languages=vi&limit=200", undefined, reads)).data.find((r) => r.key === "a.buy").translations.vi.text;
  const signIn = (token) =>
    page.evaluate(async (token) => {
      const { getMe, startSession } = await import("/js/session.js");
      startSession(token);
      await getMe();
    }, token);
  const texts = await refusing(page);
  const type = async (text) => {
    texts.answer = "gone";
    await s.write("a.buy", "vi");
    await typed(s).fill(text);
    await page.locator(".search input").click();
    await until(() => lostIn(s), (all) => all.length === 1);
  };
  const leave = async () => {
    await page.evaluate(() => (location.hash = "#/projects"));
    await page.locator(`.view:not([inert]) [data-action="more"][data-slug="${world.slug}"]`).click();
    await page.getByRole("menuitem", { name: "Leave" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Leave" }).click();
    await until(() => page.locator(`.view:not([inert]) [data-slug="${world.slug}"]`).count(), (n) => n === 0);
  };

  await type("Lời riêng của Bo");
  assert.equal(await asksToStay(page), true);
  await leave();
  // it was sent once more as its page was left, and nothing is lost with the tab once that is over
  assert.equal(await until(() => asksToStay(page), (is) => !is), false);
  texts.answer = null;
  texts.sent.length = 0;
  await online(page);
  await page.waitForTimeout(800);
  assert.deepEqual(texts.sent, []);

  // what the owner typed in the same tab is still there after somebody else left the project from it
  await signIn(first);
  await goTo(s, world.slug, "/translations?langs=vi");
  await cellOf(s, "a.buy").waitFor();
  await type("Lời riêng của Ana");
  await goTo(s, world.slug, "/trash");
  await s.message("Didn’t save");
  await signIn(linh.token);
  await leave();
  texts.answer = null;
  await signIn(again);
  await goTo(s, world.slug, "/translations?langs=vi");
  assert.equal((await until(() => lostIn(s), (all) => all.length === 1)).length, 1);
  await page.locator('[data-action="save-again"]').click();
  assert.equal(await until(stored, (text) => text !== "Mua vé"), "Lời riêng của Ana");
  await s.close();
});

test("a text that is stored to be put right stays when that fails, also behind the next page, and is said once", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ "a.sum": { en: "Total:", vi: "Tổng cộng: " }, "b.pay": { en: "Pay" } });
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  const texts = await refusing(page);
  const fix = page.locator(`${OPEN} [data-do="fix"]`).first();
  const putRight = async (text) => {
    await s.write("a.sum", "vi");
    await fix.waitFor();
    await typed(s).fill(text);
    texts.answer = broken;
    await fix.click();
  };
  const store = async (text) => {
    texts.answer = null;
    await page.keyboard.press("Control+Enter");
    assert.equal((await until(() => world.texts("vi"), (now) => now["a.sum"] === text))["a.sum"], text);
    await until(() => asksToStay(page), (is) => !is);
  };
  await putRight("Tổng tiền: ");
  await page.locator(`${OPEN} .oops:not([hidden])`, { hasText: "Something went wrong" }).waitFor();
  assert.equal(await typed(s).inputValue(), "Tổng tiền: ");
  assert.equal(await page.locator(`${OPEN} [type="submit"]`).isEnabled(), true);
  await store("Tổng tiền: ");
  // the next page waits for what is on its way at first, and is there at once when it was open before
  for (const text of ["Tổng số tiền: ", "Tổng số: "]) {
    await putRight(text);
    await goTo(s, world.slug, "/trash");
    await s.message("Didn’t save");
    await page.waitForTimeout(600);
    assert.equal(await page.locator(".toast:not(.is-leaving)").count(), 1);
    assert.equal(await asksToStay(page), true);
    texts.answer = null;
    await newest(s).click();
    assert.equal(await until(() => typed(s).inputValue(), Boolean), text);
    await store(text);
  }
  await s.close();
});

test("a text that was refused is there again with its string after Delete and Undo", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  const texts = await refusing(page);
  texts.answer = broken;
  await s.write("a.buy", "vi");
  await typed(s).fill("Vé mới viết");
  await page.locator(".search input").click();
  await until(() => lostIn(s), (all) => all.length === 1);
  await fromMenu(s, "a.buy", "Delete");
  await until(() => world.project.ok("GET", "/trash"), (trash) => trash.total === 1);
  await until(() => asksToStay(page), (is) => !is);
  assert.equal(await asksToStay(page), false, "nobody waits for a text of a string in the trash");
  await s.undo("1 string back");
  await until(() => lostIn(s), (all) => all.length === 1);
  assert.match((await lostIn(s)).join(), /Vé mới viết/);
  assert.equal(await asksToStay(page), true);
  texts.answer = null;
  await page.locator('[data-action="save-again"]').click();
  assert.equal((await until(() => world.texts("vi"), (now) => now["a.buy"] === "Vé mới viết"))["a.buy"], "Vé mới viết");
  await s.close();
});

test("Open leads to the text that was not stored, wherever it is by now", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi,ja", { mayFail: true });
  const { page } = s;
  const texts = await refusing(page);
  const others = await failing(page, (method) => method === "PATCH");
  texts.answer = broken;
  const leadsTo = async (text) => {
    await s.message("Didn’t save");
    await newest(s).click();
    assert.equal(await until(() => typed(s).inputValue(), Boolean), text);
    assert.ok(await typed(s).isVisible());
    assert.equal(await page.evaluate(() => document.activeElement.value), text);
    await page.keyboard.press("Escape");
    await until(() => page.locator(OPEN).count(), (n) => !n);
  };
  // its language is not shown any more
  await s.write("b.pay", "ja");
  await typed(s).fill("払う");
  await page.locator('[data-deck] [data-tag="ja"]').click();
  await until(() => cellOf(s, "b.pay", "ja").count(), (n) => !n);
  await leadsTo("払う");
  // the list has other strings by now
  await s.write("c.late", "vi");
  await typed(s).fill("Trễ");
  const slow = await holding(page, (method) => method === "PUT");
  await page.locator(".search input").fill("ticket");
  await until(() => keysOf(s), (keys) => keys.join() === "a.buy");
  assert.deepEqual(await keysOf(s), ["a.buy"]);
  slow.go();
  await leadsTo("Trễ");
  await page.locator(".search input").fill("");
  await until(() => keysOf(s), (keys) => keys.length === 4);
  // the form of its string is open over it
  others.answer = { status: 409, code: "conflict", message: "There is a string with this key" };
  await fromMenu(s, "d.seat", "Edit");
  await page.locator('.srow__form [name="key"]').fill("a.buy");
  await page.locator('.srow__form [name="text"]').fill("Window seat");
  await page.locator('.srow__form button[type="submit"]').click();
  await page.locator(".srow__form .oops:not([hidden])").waitFor();
  await leadsTo("Window seat");
  assert.equal(await page.locator('.srow__form [name="key"]').inputValue(), "a.buy", "the form is still there");
  assert.equal(await page.evaluate(() => document.activeElement.name), "key");
  await s.close();
});

test("a comment that is not resolved or deleted after all says so once its cell is closed", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  for (const text of ["Is this right?", "And this?"]) await world.project.ok("POST", "/comments", { namespace: "default", key: "a.buy", language: "vi", text, mentions: [] });
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  const comments = await failing(page, (method, path) => ["PATCH", "DELETE"].includes(method) && /\/comments\//.test(path));
  comments.answer = { status: 500 };
  for (const [what, says] of [["resolve", "Didn’t change"], ["delete", "Didn’t delete"]]) {
    await cellOf(s, "a.buy").locator(".cell").click();
    const button = page.locator(`${OPEN} .thread`).first().locator(`[data-talk="${what}"]`).first();
    await button.click();
    if (what === "delete") {
      await page.waitForTimeout(400);
      await button.click();
    }
    await page.locator(".search input").click();
    await until(() => page.locator(OPEN).count(), (n) => !n);
    assert.match(await s.message(says), /Something went wrong/);
  }
  await s.close();
});

test("Delete, Undo and what is typed after them reach the server in the order of the presses", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  let deletes = await holding(page, (method) => method === "DELETE");
  await fromMenu(s, "a.buy", "Delete");
  await newest(s).click();
  await s.write("a.buy", "vi");
  await typed(s).fill("Mua vé mới");
  await page.keyboard.press("Control+Enter");
  deletes.go();
  assert.equal((await until(() => world.texts("vi"), (now) => now["a.buy"] === "Mua vé mới"))["a.buy"], "Mua vé mới");
  assert.deepEqual(await lostIn(s), []);
  await until(() => asksToStay(page), (is) => !is);

  deletes = await holding(page, (method) => method === "DELETE");
  await fromMenu(s, "b.pay", "Delete");
  await newest(s).click();
  await fromMenu(s, "b.pay", "Delete");
  deletes.go();
  await until(() => asksToStay(page), (is) => !is);
  await page.waitForTimeout(800);
  assert.deepEqual((await world.project.ok("GET", "/trash")).data.map((r) => r.key), ["b.pay"]);
  assert.deepEqual(await keysOf(s), ["a.buy", "c.late", "d.seat"]);
  await s.undo("1 string back");
  await until(() => world.texts("vi"), (now) => now["b.pay"] === "Trả tiền");
  assert.deepEqual(await keysOf(s), ["a.buy", "b.pay", "c.late", "d.seat"]);
  await s.close();
});

test("a text that somebody else outdid is let go of with Escape", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  const texts = await refusing(page);
  texts.answer = broken;
  await s.write("a.buy", "vi");
  await typed(s).fill("Vé của Ana");
  await page.locator(".search input").click();
  await until(() => lostIn(s), (all) => all.length === 1);
  await world.write({ "a.buy": { vi: "Vé của Bo" } });
  await page.locator('[data-filter="review"]').click();
  await until(() => really(s, '.slot[data-tag="vi"]'), (all) => all.join().includes("Vé của Bo"));
  assert.equal(await asksToStay(page), true);
  // going on to another cell says nothing about it
  await s.write("a.buy", "vi");
  await page.locator(OPEN).getByText("Vé của Ana").waitFor();
  await page.locator(".search input").click();
  await until(() => page.locator(OPEN).count(), (n) => !n);
  assert.equal(await asksToStay(page), true);
  await s.write("a.buy", "vi");
  await page.locator(OPEN).getByText("Vé của Ana").waitFor();
  await page.keyboard.press("Escape");
  await until(() => page.locator(OPEN).count(), (n) => !n);
  assert.equal(await asksToStay(page), false);
  assert.deepEqual(await inTab(page), []);
  await s.close();
});

test("a delete whose answer is lost shows what became of it, and can be taken back", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi", { mayFail: true });
  const { page } = s;
  let isHeard = true;
  await page.route(/\/v1\/projects\/[^/]+\/keys\//, async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    if (isHeard) await route.fetch();
    return route.abort();
  });
  await fromMenu(s, "a.buy", "Delete");
  await until(() => asksToStay(page), (is) => !is);
  await page.waitForTimeout(500);
  assert.deepEqual(await keysOf(s), ["b.pay", "c.late", "d.seat"], "it is in the trash");
  assert.deepEqual((await world.project.ok("GET", "/trash")).data.map((r) => r.key), ["a.buy"]);
  await s.undo("1 string back");
  assert.equal((await world.texts("vi"))["a.buy"], "Mua vé");
  await until(() => asksToStay(page), (is) => !is);
  await page.waitForTimeout(500);
  assert.deepEqual(await keysOf(s), ["a.buy", "b.pay", "c.late", "d.seat"]);

  isHeard = false;
  await fromMenu(s, "b.pay", "Delete");
  assert.match(await s.message("Didn’t delete"), /Cannot reach the server/);
  assert.deepEqual(await keysOf(s), ["a.buy", "b.pay", "c.late", "d.seat"]);
  assert.equal((await world.project.ok("GET", "/trash")).total, 0);
  await s.close();
});
