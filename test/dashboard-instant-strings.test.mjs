// The Strings page and its trash, where people spend their day: they open as they were left, a change shows with
// the press that makes it, and what the server refuses is said without losing a text. The API is slowed down
// here, since over a fast one nobody would see the difference.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SKIP, newWorld, open, until } from "./browser-dashboard.mjs";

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
const typed = (s) => s.page.locator(".cell--open textarea");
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
  assert.match(await page.locator(".cell--open .oops").innerText(), /Something went wrong/);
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
