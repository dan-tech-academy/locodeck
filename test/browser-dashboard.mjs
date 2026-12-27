// What the browser suites of the dashboard share: Chromium through Playwright, which is no dependency of this
// repository and without which they are skipped, people with projects, and a page that says what it asked for
// and what went wrong in it.
import { after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { BASE, call, newProject, signUp } from "./strings-api.mjs";

async function launch() {
  let playwright;
  try {
    playwright = createRequire(import.meta.url)("playwright");
  } catch {
    return null;
  }
  return playwright.chromium.launch();
}
const browser = await launch();
after(() => browser?.close());
export const SKIP = !browser
  ? "needs Playwright and its Chromium (npm install --no-save playwright && npx playwright install chromium)"
  : !process.env.LOCODECK_TEST_BASE && "needs the test server (run through npm test)";

let made = 0;
/** An owner with a project in English and `languages`. `texts` are by key, for each language. */
export async function newWorld(texts, { name = "trip", languages = ["vi", "ja"] } = {}) {
  const n = ++made;
  const owner = await signUp(`${name}-${n}`);
  const project = await newProject(owner, `${name}-${n}`, languages);
  const write = (of) => project.write(Object.fromEntries(Object.entries(of).map(([key, by]) => [key.includes("/") ? key : `default/${key}`, by])));
  if (texts) await write(texts);
  const join = async (who, permission, held = null) => {
    const user = await signUp(`${who}-${name}-${n}`);
    const invite = await call(owner.token, "POST", "/v1/team/invites", { email: user.email, projects: [{ slug: project.slug, permission, languages: held }] });
    assert.equal(invite.status, 201, JSON.stringify(invite.body));
    const { status } = await call(user.token, "POST", `/v1/invites/${invite.body.id}/accept`, { token: new URLSearchParams(invite.body.url.split("?")[1]).get("t") });
    assert.ok(status < 300);
    return user;
  };
  // what is stored in a language, by key
  const texts_ = async (language) => {
    const { data } = await project.ok("GET", `/translations/matrix?languages=${language}&limit=200`);
    return Object.fromEntries(data.map((r) => [r.key, language === "en" ? r.base_text : r.translations[language]?.text || ""]));
  };
  return { owner, project, slug: project.slug, write, join, texts: texts_ };
}

/**
 * A page of the dashboard, at `path` of the project or, when that begins with "#", at that address. `language`
 * is what the browser asks for. `mayFail` is for a test that breaks something the page then complains about;
 * a text that is not there or lacks a value (public/js/i18n.js) is wrong in any of them. Nothing moves, unless
 * the test is about `motion`.
 */
export async function open(user, slug, path, { width = 1280, height = 900, touch = false, language = "en-US", mayFail = false, motion = false, before = () => {} } = {}) {
  const context = await browser.newContext({ locale: language, viewport: { width, height }, reducedMotion: motion ? "no-preference" : "reduce", serviceWorkers: "block", hasTouch: touch, isMobile: touch, acceptDownloads: true });
  await context.addInitScript((token) => token && localStorage.setItem("locodeck_token", token), user.token);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  const asked = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  // a refusal that a test is about is an error of the network, and none of the page
  page.on("console", (m) => m.type() === "error" && (!mayFail || m.text().startsWith("i18n: ")) && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on("request", (r) => r.url().includes("/v1/") && asked.push(`${r.method()} ${r.url().split(/\/v1/)[1]}`));
  await before(page);
  await page.goto(`${BASE}/${path.startsWith("#") ? path : `#/p/${slug}${path}`}`);
  if (path.startsWith("/translations")) await page.locator(".srow[data-id] :is(.cell, .src__text), .state").first().waitFor();
  const plain = (text) => text.replace(/\s+/g, " ").trim();
  // the pictures of what just left the page (ui/motion.js) are no part of it
  const row = (key) => page.locator(`.srow[data-id]:not(.ghosts *):has([role="checkbox"][aria-label="${key}"])`);
  const self = {
    page,
    asked,
    row,
    text: async (sel) => plain(await page.locator(sel).last().innerText()),
    texts: async (sel) => (await page.locator(sel).allInnerTexts()).map(plain),
    // the text of a string in a language, open to be written
    write: async (key, tag) => {
      await row(key).locator(`[data-nav="${tag === "en" ? "text" : tag}"]`).click();
      const box = page.locator(".cell--open:not(.ghosts *)");
      await box.locator("textarea").waitFor();
      return box;
    },
    // the newest message, once it says this; the picture of one that makes room is none
    message: async (says) => {
      const toast = page.locator("body > .toasts .toast:not(.is-leaving)").filter({ hasText: says }).last();
      await toast.waitFor();
      return plain(await toast.innerText());
    },
    undo: async (back) => {
      await page.locator(".toast:not(.is-leaving) [data-toast-action]").last().click();
      return self.message(back);
    },
    focused: () => page.evaluate(() => document.activeElement.getAttribute("aria-label") || document.activeElement.textContent.trim()),
    async close() {
      // a request that a test answers itself may still be under way
      await Promise.all(context.pages().map((page) => page.unrouteAll({ behavior: "ignoreErrors" })));
      await context.close();
      assert.deepEqual(errors, []);
    },
  };
  return self;
}

/** What a page sends to `path` of a project from now on, as a list that grows. */
export function sentTo(page, path) {
  const sent = [];
  page.on("request", (r) => r.method() === "POST" && new RegExp(`/v1/projects/[^/]+/${path}$`).test(r.url()) && sent.push(r.postDataJSON()));
  return sent;
}

/** Waits until `is` holds of what `read` answers with, for what the server does after it has answered. */
export async function until(read, is, tries = 40) {
  for (let i = 0; ; i++) {
    const now = await read();
    if (is(now) || i === tries) return now;
    await new Promise((ok) => setTimeout(ok, 100));
  }
}

/** What stands wrong on a page for a finger: wider than the screen, or a target smaller than 44 px. */
export const tooSmall = (page) =>
  page.evaluate(async () => {
    // what still opens has not its size yet
    await Promise.all(document.getAnimations().filter((a) => a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {})));
    // and the last of it shows with the next frame
    await new Promise((shown) => requestAnimationFrame(() => requestAnimationFrame(shown)));
    const wrong = [];
    if (document.documentElement.scrollWidth > innerWidth) wrong.push(`the page is ${document.documentElement.scrollWidth} px wide`);
    for (const node of document.querySelectorAll(".page :is(button, a[href], label:has(input[type=radio])), .surface button")) {
      const box = node.getBoundingClientRect();
      if (!box.width || !box.height || node.closest("[hidden]")) continue;
      // some reach further than they look, by what stands before or after them
      const reach = ["::before", "::after"].reduce(
        (most, part) => {
          const style = getComputedStyle(node, part);
          if (style.content === "none" || style.position !== "absolute") return most;
          return [Math.max(most[0], parseFloat(style.width) || 0), Math.max(most[1], parseFloat(style.height) || 0)];
        },
        [box.width, box.height],
      );
      if (reach[0] < 43.5 || reach[1] < 43.5) wrong.push(`${node.getAttribute("aria-label") || node.textContent.trim().slice(0, 40)}: ${Math.round(reach[0])} by ${Math.round(reach[1])}`);
      if (box.right > innerWidth + 1 || box.left < -1) wrong.push(`${node.textContent.trim().slice(0, 40)} stands outside`);
    }
    return wrong;
  });

/** The contrast of each text in these places with what is behind it, the least of them. */
export const contrast = (page, sel, pseudo = null) =>
  page.evaluate(
    ([sel, pseudo]) => {
      const pen = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
      const rgba = (color) => {
        pen.clearRect(0, 0, 1, 1);
        pen.fillStyle = color;
        pen.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
        return [r, g, b, a / 255];
      };
      const over = ([r, g, b, a], under) => [r, g, b].map((v, i) => v * a + under[i] * (1 - a));
      const light = (color) => {
        const [r, g, b] = color.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return Math.min(
        ...[...document.querySelectorAll(sel)].map((node) => {
          const line = [];
          for (let at = node; at; at = at.parentElement) line.unshift(getComputedStyle(at));
          const behind = line.reduce((under, style) => over(rgba(style.backgroundColor), under), [255, 255, 255]);
          const own = getComputedStyle(node, pseudo);
          const shown = [...line, ...(pseudo ? [own] : [])].reduce((all, style) => all * Number(style.opacity), 1);
          const [r, g, b, a] = rgba(own.color);
          const [high, low] = [light(over([r, g, b, a * shown], behind)), light(behind)].sort((x, y) => y - x);
          return (high + 0.05) / (low + 0.05);
        }),
      );
    },
    [sel, pseudo],
  );
