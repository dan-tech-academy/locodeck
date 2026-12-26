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
