// Measures how long the dashboard keeps somebody waiting, over an API that is slowed down:
//
//   npm run dev                                       (in another terminal, with the migrations applied)
//   node scripts/measure-dashboard.mjs [--lag 200] [--strings 150] [--base http://127.0.0.1:8787] [--json file]
//
// It signs up an account on that server, fills a project, opens every page twice and changes a few things. A page
// counts as ready in the first frame that shows it without a placeholder. It needs Playwright and its Chromium,
// as the browser tests do. Ends with 1 when something takes longer than it may.
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { lag: { type: "string", default: "200" }, strings: { type: "string", default: "150" }, base: { type: "string", default: "http://127.0.0.1:8787" }, json: { type: "string" } } });
const LAG = Number(values.lag);
process.env.LOCODECK_TEST_BASE = values.base;
const { newProject, signUp } = await import("../test/strings-api.mjs");
const { chromium } = createRequire(import.meta.url)("playwright");

// what a page that was open before, a change and a single task may take, in ms
const MAY = { again: 100, change: 50, task: 50 };

const owner = await signUp("measure");
const project = await newProject(owner, "measure", ["vi", "ja", "de"]);
const texts = Array.from({ length: Number(values.strings) }, (_, i) => [
  `default/screen.key_${String(i).padStart(3, "0")}`,
  { en: `Text number ${i} of the app`, ...(i % 3 ? { vi: `Dòng chữ số ${i} của ứng dụng` } : {}), ...(i % 4 ? { ja: `アプリの文 ${i}` } : {}) },
]);
for (let i = 0; i < texts.length; i += 40) await project.write(Object.fromEntries(texts.slice(i, i + 40)));

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: "block" });
await context.addInitScript((token) => {
  localStorage.setItem("locodeck_token", token);
  window.tasks = [];
  new PerformanceObserver((list) => window.tasks.push(...list.getEntries().map((e) => Math.round(e.duration)))).observe({ type: "longtask", buffered: true });
}, owner.token);
const page = await context.newPage();
page.setDefaultTimeout(10_000);
await page.route(/\/v1\//, (route) => setTimeout(() => route.continue().catch(() => {}), LAG));
const at = (path) => `#/p/${project.slug}${path}`;
await page.goto(`${values.base}/#/projects`);
await page.locator(".proj__link").first().waitFor();
await page.waitForTimeout(1500);

// Opens an address and looks at each frame until the page has been whole for a while.
const visit = (hash) =>
  page.evaluate(
    (hash) =>
      new Promise((done) => {
        const old = document.querySelector(".page > .view");
        const start = performance.now();
        let [ready, last, frame, empty] = [null, start, 0, 0];
        window.tasks.length = 0;
        location.hash = hash;
        const look = () => {
          const now = performance.now();
          frame = Math.max(frame, now - last);
          last = now;
          const view = document.querySelector(".page > .view");
          const isNew = view && view !== old;
          const isWhole = isNew && view.textContent.trim() && view.checkVisibility({ opacityProperty: true }) && !view.querySelector(".bone, .bones, [data-coming]");
          if ((isNew || !view) && !isWhole) {
            empty += 1;
            ready = null;
          } else if (isWhole) ready ??= now - start;
          if ((ready !== null && now - start - ready > 500) || now - start > 6000) {
            return done({ ready: ready === null ? null : Math.round(ready), empty, task: Math.max(0, ...window.tasks), frame: Math.round(frame) });
          }
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
    hash,
  );

const pages = { project: at(""), strings: at("/translations"), settings: at("/settings"), glossary: at("/glossary"), checks: at("/checks"), files: at("/io"), delivery: at("/delivery"), trash: at("/trash"), projects: "#/projects", team: "#/team", connect: "#/developers", memory: "#/memory", notifications: "#/notifications" };
const rows = {};
for (const round of ["first", "again"]) {
  for (const [name, hash] of Object.entries(pages)) {
    const { ready, empty, task, frame } = await visit(hash);
    rows[name] = { ...rows[name], [round]: ready, [`${round}: empty frames`]: empty, [`${round}: longest task`]: task, [`${round}: longest frame`]: frame };
  }
}
console.log(`Pages, ms from the press until each is there, with ${LAG} ms added to every call:`);
console.table(rows);

// From a press until the page shows what it does, looked at in each frame.
const change = async (act, isDone, arg) => {
  await page.evaluate(
    ([isDone, arg]) => {
      const is = new Function("arg", `return (${isDone})(arg)`);
      window.took = null;
      const from = (e) => {
        const start = e.timeStamp;
        const look = () => (is(arg) ? (window.took = performance.now() - start) : requestAnimationFrame(look));
        look();
      };
      for (const type of ["keydown", "click"]) addEventListener(type, from, { capture: true, once: true });
    },
    [String(isDone), arg],
  );
  await act();
  await page.waitForFunction(() => window.took !== null);
  return Math.round(await page.evaluate(() => window.took));
};

const changes = {};
await visit(at("/translations"));
const row = (n) => page.locator(".srow[data-id]").nth(n);
await row(0).locator('[data-nav="vi"]').click();
await page.locator(".cell--open textarea").fill("Một dòng mới");
changes["save a text, and write in the next one"] = await change(
  () => page.keyboard.press("Control+Enter"),
  () => document.activeElement?.localName === "textarea" && document.activeElement.value !== "Một dòng mới",
);
await page.locator(".cell--open textarea").fill("Dòng thứ hai");
changes["approve a text"] = await change(
  () => page.keyboard.press("Control+Shift+Enter"),
  () => ![...document.querySelectorAll(".cell--open textarea")].some((area) => area.value === "Dòng thứ hai"),
);
await page.waitForTimeout(LAG * 4);
await visit(at("/settings"));
await page.locator("[data-auto] .switch").waitFor();
changes["switch a setting"] = await change(
  () => page.locator("[data-auto] .switch").click(),
  (was) => document.querySelector("[data-auto] .switch")?.getAttribute("aria-checked") !== was,
  await page.locator("[data-auto] .switch").getAttribute("aria-checked"),
);
console.log("Changes, ms from the press until the page shows them:");
console.table(changes);
await browser.close();

const late = [
  ...Object.entries(rows).flatMap(([name, r]) => [
    r.again === null || r.again > MAY.again ? `${name} takes ${r.again ?? "over 6000"} ms to open again` : "",
    r["again: empty frames"] ? `${name} shows ${r["again: empty frames"]} empty frames when it opens again` : "",
    r["first: empty frames"] ? `${name} shows ${r["first: empty frames"]} empty frames when it opens first` : "",
  ]),
  ...["first", "again"].map((round) => (rows.strings[`${round}: longest task`] > MAY.task ? `strings holds the page up for ${rows.strings[`${round}: longest task`]} ms` : "")),
  ...Object.entries(changes).map(([name, ms]) => (ms > MAY.change ? `${ms} ms to ${name}` : "")),
].filter(Boolean);
if (values.json) writeFileSync(values.json, `${JSON.stringify({ lag: LAG, strings: texts.length, pages: rows, changes, late }, null, 2)}\n`);
console.log(late.length ? `Too slow:\n- ${late.join("\n- ")}` : "Everything is as quick as it should be.");
process.exitCode = late.length ? 1 : 0;
