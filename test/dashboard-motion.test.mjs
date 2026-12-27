// How the dashboard feels: what is pressed answers at once, pages move into each other without a gap, and what
// moves never stands in the way of the next press. The API is slowed down here, since over a fast one nobody
// would see the difference.
import { test } from "node:test";
import assert from "node:assert/strict";
import { call } from "./strings-api.mjs";
import { SKIP, newWorld, open } from "./browser-dashboard.mjs";

const TRIP = { "a.buy": { en: "Buy a ticket", vi: "Mua vé", ja: "切符を買う" }, "b.pay": { en: "Pay", vi: "Trả tiền" }, "c.late": { en: "Late" } };
const LAG = 400;
const slowly = (page) => page.route(/\/v1\//, (route) => setTimeout(() => route.continue().catch(() => {}), LAG));

// Follows a link of the rail and writes down each frame: the title that is on top, and whether anything on the
// page is only a shape of what comes.
const follow = (page, href) =>
  page.evaluate(
    (href) =>
      new Promise((done) => {
        const old = document.querySelector(".page > .view");
        const start = performance.now();
        const frames = [];
        document.querySelector(`.rail a[href="${href}"]`).click();
        const look = () => {
          const now = document.querySelector(".page > .view");
          const at = Math.round(performance.now() - start);
          frames.push({ at, isNew: now !== old, isEmpty: !now || !now.textContent.trim() || !now.checkVisibility({ opacityProperty: true }) || Boolean(now.querySelector(".bone, .bones")), current: document.querySelector(".rail [aria-current]")?.getAttribute("href") });
          if ((now !== old && at > 1200) || at > 4000) return done(frames);
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
    href,
  );
const firstNew = (frames) => frames.find((f) => f.isNew)?.at;

test("a page that is not here yet leaves the one before in its place, and one that was open is there at once", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "", { motion: true, before: slowly });
  const { page } = s;
  await page.locator('.tube[data-tag="vi"]').waitFor();
  await page.waitForFunction(() => !document.querySelector(".page .bone, .page .bones"));
  const home = `#/p/${world.slug}`;

  const away = await follow(page, "#/team");
  assert.ok(firstNew(away) >= LAG, `the team has to be asked for first: ${firstNew(away)}`);
  assert.equal(away[2].current, "#/team", "the rail says at once where it goes");
  assert.deepEqual(away.filter((f) => f.isEmpty), [], "and nobody sees a page without anything on it");

  const back = await follow(page, home);
  assert.ok(firstNew(back) < 100, `it was open before: ${firstNew(back)}`);
  assert.deepEqual(back.filter((f) => f.isEmpty), []);

  // while it was left something changed: it opens as it was, and that comes in where it stands
  await follow(page, "#/team");
  await world.write({ "c.late": { vi: "Muộn" } });
  const percent = page.locator('.view:not([inert]) .tube[data-tag="vi"] [data-pct]');
  const again = await follow(page, home);
  assert.ok(firstNew(again) < 100, `${firstNew(again)}`);
  await page.waitForFunction(() => document.querySelector('.tube[data-tag="vi"] [data-pct]')?.textContent.trim() === "100");
  assert.equal(await percent.count(), 1);
  assert.deepEqual(again.filter((f) => f.isEmpty), []);
  await s.close();
});

// Leaves a page and says what of all that was in sight on it moved when the next one came below it, which lines of a
// list the browser skips though they are seen, or the other way round, and whether the language was set again.
const leave = (page, href) =>
  page.evaluate(
    (href) =>
      new Promise((done) => {
        const old = document.querySelector(".page > .view");
        const all = [...old.querySelectorAll("*")];
        const where = () => all.map((x) => x.getBoundingClientRect()).map(({ left, top, width, height }) => [left, top, width, height]);
        const was = where();
        // one that only touches the edge can be either
        const sees = ([, top, width, height], by) => width && height && top + height > by && top < innerHeight - by;
        const languages = [];
        new MutationObserver((changes) => languages.push(...changes.map((x) => x.attributeName))).observe(document.documentElement, { attributeFilter: ["lang", "dir"] });
        location.hash = href;
        const look = () => {
          if (!old.closest("[inert]")) return requestAnimationFrame(look);
          const now = where();
          const isSkipped = (x) => getComputedStyle(x).contentVisibility === "hidden";
          done({
            moved: all.filter((_, i) => sees(was[i], 1) && was[i].some((n, k) => Math.abs(n - now[i][k]) > 1)).map((x) => `${x.localName}.${x.getAttribute("class")}`),
            wrong: all.filter((x, i) => x.matches(".srow") && (sees(was[i], 1) ? isSkipped(x) : !sees(was[i], -1) && !isSkipped(x))).length,
            languages,
          });
        };
        requestAnimationFrame(look);
      }),
    href,
  );

test("a long page that is left stands still over the next one, and costs no more than what is seen of it", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`key.${String(i).padStart(2, "0")}`, { en: `Text ${i}`, vi: `Chữ ${i}` }])));
  const strings = `#/p/${world.slug}/translations?langs=vi`;
  for (const [size, visits] of [
    [{}, [[strings, 0], [strings, 150], [strings, 1200], ["#/developers", 100], [`#/p/${world.slug}/io`, 240]]],
    [{ width: 390, height: 844, touch: true }, [[strings, 150], [strings, 1200], ["#/developers", 100], ["#/api", 300]]],
  ]) {
    const s = await open(world.owner, world.slug, "/settings", { motion: true, ...size });
    const { page } = s;
    for (const [href, top] of visits) {
      await page.evaluate((href) => (location.hash = href), href);
      if (href === strings) await s.row("key.59").locator(".cell").waitFor();
      await page.waitForFunction(() => !document.querySelector("[inert], .view .bone, .view .bones"));
      await page.waitForTimeout(600);
      await page.evaluate((top) => scrollTo(0, top), top);
      await page.waitForTimeout(300);
      assert.ok((await page.evaluate(() => scrollY)) >= Math.min(top, 90), `${href} is long enough`);
      assert.deepEqual(await leave(page, "#/projects"), { moved: [], wrong: 0, languages: [] }, `${href} from ${top}, ${size.width ?? 1280} px`);
      await page.waitForFunction(() => !document.querySelector("[inert]"));
    }
    await page.evaluate((href) => (location.hash = href), strings);
    await s.row("key.59").locator(".cell").waitFor();
    assert.equal(await page.locator('.view:not([inert]) [style*="content-visibility"]').count(), 0, "the list itself comes back whole");
    await s.close();
  }
});

test("a page is made ready while the pointer rests on its link, once", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "", { motion: true, before: slowly });
  const { page } = s;
  await page.locator('.tube[data-tag="vi"]').waitFor();
  await page.waitForTimeout(LAG + 100);
  s.asked.length = 0;
  const link = page.locator('.rail a[href="#/team"]');
  await link.hover();
  await page.waitForTimeout(LAG * 3);
  const early = [...s.asked];
  assert.ok(early.some((a) => a.startsWith("GET /team")), early.join(", "));
  const frames = await follow(page, "#/team");
  assert.ok(firstNew(frames) < 100, `${firstNew(frames)}`);
  assert.deepEqual(s.asked.filter((a) => a === "GET /team"), ["GET /team"], "what was read for this visit is not read again behind it");

  // a pointer that only passes by asks for nothing
  s.asked.length = 0;
  for (const a of await page.locator(".rail a[href]").all()) await a.dispatchEvent("pointerover", { pointerType: "mouse", bubbles: true });
  await page.mouse.move(700, 500);
  await page.waitForTimeout(300);
  assert.deepEqual(s.asked, []);
  await s.close();
});

test("what closes shows itself going, and the next press reaches what is under it", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "", { motion: true });
  const { page } = s;
  const me = page.locator(".rail__me");
  await me.click();
  await page.getByRole("menu").waitFor();
  // where the menu stands, a press goes to the page as soon as the menu is closed
  const seen = await page.evaluate(() => {
    const menu = document.querySelector(".menu");
    const r = menu.getBoundingClientRect();
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    const under = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { going: document.querySelectorAll(".ghosts .menu").length, inMenu: Boolean(under?.closest(".menu")), focused: document.activeElement.className, expanded: document.querySelector(".rail__me").getAttribute("aria-expanded") };
  });
  assert.deepEqual(seen, { going: 1, inMenu: false, focused: "rail__me", expanded: "false" });
  await page.waitForFunction(() => !document.querySelector(".ghosts > *"));
  assert.equal(await page.locator('.ghosts:not([inert]), .ghosts:not([aria-hidden="true"])').count(), 0);
  await s.close();
});

test("whoever asks for less motion gets none, and the same answers at once", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "", { before: slowly });
  const { page } = s;
  await page.locator('.tube[data-tag="vi"]').waitFor();
  await follow(page, "#/team");
  const back = await follow(page, `#/p/${world.slug}`);
  assert.ok(firstNew(back) < 100, `${firstNew(back)}`);
  await page.locator(".rail__me").click();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".ghosts, .view[inert]").count(), 0);
  // a dialog and the shade behind it too
  await page.locator('.tube[data-tag="vi"] [data-action="lang"]').click();
  await page.getByRole("menuitem", { name: "Open" }).waitFor();
  await page.keyboard.press("Escape");
  await page.evaluate(async () => (await import("/js/ui/dialog.js")).openDialog({ title: "Ask", body: "" }));
  const moving = await page.evaluate(() =>
    document.getAnimations().map((a) => a.effect.getComputedTiming()).filter(({ duration }) => duration > 1).length,
  );
  assert.equal(moving, 0);
  await s.close();
});

test("on a phone the mark of the rail moves only between items that are there", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "", { motion: true, width: 390, height: 844, touch: true });
  const { page } = s;
  await page.locator('.tube[data-tag="vi"]').waitFor();
  await page.evaluate(() => {
    const { animate } = Element.prototype;
    window.marks = [];
    Element.prototype.animate = function (frames, how) {
      if (how.pseudoElement) window.marks.push(frames[0].transform);
      return animate.call(this, frames, how);
    };
  });
  const moves = async (hash) => {
    await page.evaluate((hash) => (location.hash = hash), hash);
    await page.locator(`.rail [aria-current][href="${hash}"]`).waitFor({ state: "attached" });
    await page.waitForTimeout(500);
    return page.evaluate(() => window.marks.splice(0));
  };
  const home = `#/p/${world.slug}`;
  const glides = /^translate\(-?[\d.]+px, 0px\) scaleX\([\d.]+\)$/;
  assert.match((await moves(`${home}/translations`)).join(), glides);
  // connecting has no place in the bar of a phone, so the mark goes with it and comes where it is needed next
  assert.deepEqual(await moves("#/developers"), []);
  assert.deepEqual(await moves(`${home}/translations`), ["translateX(15%) scale(0.7)"]);
  assert.match((await moves(home)).join(), glides);
  await s.close();
});

test("what goes leaves nothing behind, in a dialog and outside of it in turn", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "", { motion: true });
  const { page } = s;
  await page.locator('.tube[data-tag="vi"]').waitFor();
  const layers = await page.evaluate(async () => {
    const { partWith } = await import("/js/ui/motion.js");
    const dialog = document.body.appendChild(Object.assign(document.createElement("dialog"), { innerHTML: "<p>In it</p>" }));
    dialog.showModal();
    for (let i = 0; i < 4; i++) {
      partWith(dialog.firstElementChild, "sink", { over: true });
      partWith(document.querySelector(".bar"), "sink", { over: true });
    }
    return [dialog, document.body].map((host) => host.querySelectorAll(":scope > .ghosts--over").length);
  });
  assert.deepEqual(layers, [1, 1]);
  await s.close();
});

test("nothing of one account is on the page of the next one", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const other = await newWorld({ "x.other": { en: "Other" } }, { name: "other" });
  const s = await open(world.owner, world.slug, "");
  const { page } = s;
  await page.locator('.tube[data-tag="vi"]').waitFor();
  await page.evaluate(() => (location.hash = "#/projects"));
  await page.locator(".proj__link").first().waitFor();
  // another tab of this browser signs in as somebody else
  await page.evaluate((token) => localStorage.setItem("locodeck_token", token), other.owner.token);
  const names = await page.evaluate(
    (slug) =>
      new Promise((done) => {
        location.hash = "#/team";
        setTimeout(() => {
          location.hash = "#/projects";
          const seen = new Set();
          const start = performance.now();
          const look = () => {
            for (const a of document.querySelectorAll(".view:not([inert]) .proj__link")) if (a.hash.endsWith(slug)) seen.add(a.hash);
            if (performance.now() - start > 1200) return done([...seen]);
            requestAnimationFrame(look);
          };
          setTimeout(look, 60);
        }, 500);
      }),
    world.slug,
  );
  assert.deepEqual(names, []);
  assert.equal((await call(other.owner.token, "GET", "/v1/projects")).body.data.length, 1);
  await s.close();
});
