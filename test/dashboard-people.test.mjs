// The people of the dashboard and what each may do (public/js/rights.js): that the pages keep to the same
// rules as the server, how an owner gives a right, what each right leaves on every page, and what becomes
// of an open page when a right changes under it. The last ones run in Chromium through Playwright, which
// is no dependency of this repository: without it they are skipped.
import "./speak.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

globalThis.location ??= { origin: "https://locodeck.test", hash: "" };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const rights = await import("../public/js/rights.js");
const server = await import("../worker/permissions.ts");
const { RIGHTS, may, mayWrite, writable, languagesFor, rightSays, startingRight, refusedDetail, FIRST_RIGHT } = rights;

const BASE = process.env.LOCODECK_TEST_BASE;
const RUN = randomBytes(4).toString("hex");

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
const SKIP = !browser ? "needs Playwright and its Chromium (npm install --no-save playwright && npx playwright install chromium)" : !BASE && "needs the test server (run through npm test)";

// ---------- the rules ----------

test("the pages follow the rules of the server, for every right, language and list of languages", () => {
  assert.deepEqual(RIGHTS.map((r) => r.id), server.PERMISSIONS);
  const languages = [{ tag: "en", is_base: true }, { tag: "vi", is_base: false }, { tag: "pt-BR", is_base: false }];
  for (const permission of server.PERMISSIONS) {
    for (const needed of server.PERMISSIONS) assert.equal(may({ permission }, needed), server.may({ permission, languages: null }, needed), `${permission}, ${needed}`);
    for (const list of server.takesLanguages(permission) ? [null, ["vi"], ["en", "pt-br"], []] : [null]) {
      const access = { permission, languages: list };
      for (const l of languages) {
        for (const needed of ["translate", "review"]) assert.equal(mayWrite(access, l, needed), server.mayWrite(access, l, needed), JSON.stringify({ access, l, needed }));
      }
      assert.deepEqual(writable(access, languages), languages.filter((l) => server.mayWrite(access, l, "translate")));
    }
  }
  // without a project there is nothing to allow
  assert.equal(may(undefined, "view"), false);
  // the base language is offered to whoever edits, and none where languages do not count
  assert.deepEqual(["view", "translate", "review", "edit", "manage"].map((p) => languagesFor(p, languages).length), [0, 2, 2, 3, 0]);
});

test("a right reads as a sentence, and a refusal says what is true now and whom to ask", () => {
  const says = (permission, languages = null) => rightSays({ permission, languages });
  assert.equal(says("view"), "Can view");
  assert.equal(says("translate"), "Can translate");
  assert.equal(says("translate", ["vi"]), "Can translate Vietnamese");
  assert.equal(says("review", ["vi", "ja"]), "Can review Vietnamese and Japanese");
  assert.equal(says("edit", ["en", "de", "fr"]), "Can edit in English, German, and French");
  assert.equal(says("translate", ["vi", "ja", "de", "fr"]), "Can translate in 4 languages");
  // the languages it was held to are gone from the project
  assert.equal(says("translate", []), "Can translate in no language");

  const project = (permission, languages, name = "Ana") => ({ access: { permission, languages }, owner: { name } });
  assert.equal(refusedDetail(project("view", null)), "You can only view here. Ask Ana for more.");
  assert.equal(refusedDetail(project("translate", ["vi"])), "You can translate Vietnamese here. Ask Ana for more.");
  assert.equal(refusedDetail(project("manage", null, "")), "You can manage here.");
  assert.equal(refusedDetail(project("review", null, " ")), "You can review here. Ask the owner for more.");
});

test("someone new can translate, and gets in one more project the least of what they have", () => {
  assert.deepEqual(FIRST_RIGHT, { permission: "translate", languages: null });
  assert.deepEqual(startingRight([]), FIRST_RIGHT);
  assert.deepEqual(startingRight(), FIRST_RIGHT);
  const has = [{ slug: "a", permission: "edit", languages: null }, { slug: "b", permission: "review", languages: ["vi"] }];
  assert.deepEqual(startingRight(has), { permission: "review", languages: ["vi"] });
  assert.equal(has[0].slug, "a", "the list stays in its order");
});

// ---------- in a browser ----------

async function call(method, path, body, token) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  assert.ok(res.ok, `${method} ${path} ${res.status} ${JSON.stringify(json)}`);
  return json;
}

let people = 0;
async function newUser(name) {
  const email = `people-${++people}-${RUN}@example.com`;
  const { user, token } = await call("POST", "/v1/auth/signup", { email, password: "password123", name });
  return { id: user.id, name, email, token };
}

// An owner with a project of three languages beside English: Vietnamese lacks one string of three, and
// Japanese waits for review.
let made = 0;
async function newWorld({ strings = true, name = "Trail Guide" } = {}) {
  const owner = await newUser("Ana");
  const slug = `people-${++made}-${RUN}`;
  const project = `/v1/projects/${slug}`;
  await call("POST", "/v1/projects", { name, slug, base_language: "en" }, owner.token);
  for (const tag of ["vi", "ja", "de"]) await call("POST", `${project}/languages`, { tag, name: { vi: "Tiếng Việt", ja: "日本語", de: "Deutsch" }[tag] }, owner.token);
  if (strings) {
    const put = (language, data) => call("POST", `${project}/import`, { language, format: "flat-json", data }, owner.token);
    await put("en", { "home.start": "Start", "home.stop": "Stop", "home.save": "Save" });
    await put("vi", { "home.start": "Bắt đầu", "home.stop": "Dừng" });
    await put("ja", { "home.start": "開始", "home.stop": "停止", "home.save": "保存" });
    await call("PATCH", `${project}/glossary`, { set: [{ term: "stop", translations: { vi: "trạm", ja: "停留所" } }] }, owner.token);
  }
  const give = (user, permission, languages = null) => call("PUT", `${project}/members/${user.id}`, { permission, languages }, owner.token);
  const join = async (who, permission, languages = null) => {
    const user = await newUser(who);
    const invite = await call("POST", "/v1/team/invites", { email: user.email, projects: [{ slug, permission, languages }] }, owner.token);
    await call("POST", `/v1/invites/${invite.id}/accept`, { token: new URLSearchParams(invite.url.split("?")[1]).get("t") }, user.token);
    return user;
  };
  return { owner, slug, name, project, give, join };
}

async function open(user, hash, { width = 1280 } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
  await context.addInitScript((token) => localStorage.setItem("locodeck_token", token), user.token);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  await page.goto(`${BASE}/${hash}`);
  return {
    page,
    errors,
    // what the page is drawn into is new after it was drawn again
    mark: () => page.locator(".view").evaluate((el) => el.setAttribute("data-old", "")),
    drawnAgain: () => page.locator(".view:not([data-old])").waitFor(),
    toasts: () => page.locator(".toast").allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, " ").trim())),
    async close() {
      await context.close();
      assert.deepEqual(errors, []);
    },
  };
}
const count = (page, sel) => page.locator(sel).count();
const words = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
const focused = (page) => page.evaluate(() => document.activeElement.getAttribute("aria-label") || document.activeElement.textContent.trim());

test("an owner invites a translator for one language with the keyboard, in few presses", { skip: SKIP }, async () => {
  const { owner, slug } = await newWorld();
  const { page, close } = await open(owner, `#/team?project=${slug}`);
  await page.locator('[data-right] [data-lang="vi"]').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.name), "email");
  // "Can translate" in every language is what stands there
  assert.equal(await page.locator('[data-right] input[type="radio"]:checked').inputValue(), "translate");
  assert.equal(await page.locator("[data-every]").getAttribute("aria-pressed"), "true");
  await page.keyboard.type(`linh-${RUN}@example.com`);
  await page.locator('[data-right] input[type="radio"]:checked').focus();
  await page.keyboard.press("Tab");
  assert.equal(await focused(page), "All languages");
  for (const lang of ["DE, Deutsch", "JA, 日本語", "VI, Tiếng Việt"]) {
    await page.keyboard.press("Tab");
    assert.equal(await focused(page), lang);
  }
  await page.keyboard.press("Space");
  assert.equal(await page.locator("[data-every]").getAttribute("aria-pressed"), "false");
  assert.equal(await words(page.locator("[data-into] [data-job]")), "Trail Guide Can translate vi");
  await page.keyboard.press("Tab");
  assert.equal(await focused(page), "Make a link");
  await page.keyboard.press("Enter");
  await page.locator("[data-link]").waitFor();
  assert.equal(await focused(page), `Copy invite link for linh-${RUN}@example.com`);
  const [invite] = (await call("GET", "/v1/team", undefined, owner.token)).invites;
  assert.deepEqual(invite.projects, [{ slug, name: "Trail Guide", permission: "translate", languages: ["vi"] }]);
  await close();
});

test("the arrow keys go through the five rights, and languages count only for the three in the middle", { skip: SKIP }, async () => {
  const { owner, slug } = await newWorld();
  const { page, close } = await open(owner, `#/team?project=${slug}`, { width: 390 });
  const langs = page.locator("[data-right] [data-langs]");
  await langs.locator('[data-lang="vi"]').click();
  const chosen = () => page.locator('[data-right] input[type="radio"]:checked').inputValue();
  const lit = () => langs.locator('[aria-pressed="true"]').allInnerTexts();
  await page.locator('[data-right] input[type="radio"]:checked').focus();
  await page.keyboard.press("ArrowUp");
  assert.equal(await chosen(), "review");
  assert.deepEqual(await lit(), ["VI"]);
  await page.keyboard.press("ArrowUp");
  assert.equal(await chosen(), "edit");
  // whoever edits can write the source texts too
  assert.deepEqual(await langs.locator("[data-lang]").allInnerTexts(), ["EN", "DE", "JA", "VI"]);
  await page.keyboard.press("ArrowUp");
  assert.equal(await chosen(), "manage");
  assert.equal(await langs.locator('[data-lang="vi"]').isVisible(), false);
  assert.equal(await words(page.locator("[data-into] [data-job]")), "Trail Guide Can manage");
  // back at a right with languages, the one that was picked is still there
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.deepEqual(await lit(), ["VI"]);
  // with none picked there is nothing to give, and the form says so
  await langs.locator('[data-lang="vi"]').click();
  await page.locator('[name="email"]').fill(`none-${RUN}@example.com`);
  await page.locator('[type="submit"]').click();
  await page.getByText("Choose a language, or all of them").waitFor();
  await langs.locator("[data-every]").click();
  await page.locator('[type="submit"]').click();
  await page.locator("[data-link]").waitFor();
  const [invite] = (await call("GET", "/v1/team", undefined, owner.token)).invites;
  assert.deepEqual(invite.projects.map(({ permission, languages }) => ({ permission, languages })), [{ permission: "review", languages: null }]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await close();
});

test("the team page changes what somebody may do in a project, adds one and takes one away", { skip: SKIP }, async () => {
  const world = await newWorld();
  const { owner, slug } = world;
  const linh = await world.join("Linh", "translate", ["vi"]);
  await call("POST", "/v1/projects", { name: "Web shop", slug: `shop-${slug}`, base_language: "en" }, owner.token);
  await call("POST", `/v1/projects/shop-${slug}/languages`, { tag: "vi", name: "Tiếng Việt" }, owner.token);
  const { page, close } = await open(owner, "#/team");
  const rowsNow = async () => (await call("GET", "/v1/team", undefined, owner.token)).members[0].projects.map((p) => [p.slug, p.permission, p.languages]).sort();
  // the page shows a right before the server has it
  const isStored = async (rows) => {
    let now;
    for (let i = 0; i < 40 && JSON.stringify(now) !== JSON.stringify(rows); i++) {
      now = await rowsNow();
      await page.waitForTimeout(50);
    }
    assert.deepEqual(now, rows);
  };

  await page.getByRole("button", { name: "Trail Guide: Can translate Vietnamese" }).click();
  const dialog = page.getByRole("dialog", { name: "Linh" });
  await dialog.locator('[data-lang="ja"]').click();
  await dialog.getByText("Can review").click();
  await dialog.getByRole("button", { name: "Save" }).click();
  // A dialog that is shut has no role any more. The browser says that it closed a moment later, and only
  // then is it taken out and the focus goes back to the project.
  await page.locator("dialog").waitFor({ state: "detached" });
  assert.equal(await focused(page), "Trail Guide: Can review Japanese and Vietnamese");
  await isStored([[slug, "review", ["ja", "vi"]]]);

  // one more project starts with what they have, less the languages it lacks
  await page.locator(`li[data-id="${linh.id}"] [data-more-jobs]`).click();
  await page.getByRole("menuitem", { name: "Web shop" }).click();
  await dialog.locator('[data-lang="vi"][aria-pressed="true"]').waitFor();
  await dialog.getByRole("button", { name: "Add" }).click();
  await page.getByRole("button", { name: "Web shop: Can review Vietnamese" }).waitFor();
  await isStored([[slug, "review", ["ja", "vi"]], [`shop-${slug}`, "review", ["vi"]]]);

  // out takes a second press
  await page.getByRole("button", { name: "Web shop: Can review Vietnamese" }).click();
  await dialog.locator("[data-out]").click();
  await page.waitForTimeout(400);
  await dialog.locator("[data-out]").click();
  await dialog.waitFor({ state: "detached" });
  await isStored([[slug, "review", ["ja", "vi"]]]);
  await close();
});

test("everybody sees what each person of a project may do, and its owner changes it there", { skip: SKIP }, async () => {
  const world = await newWorld();
  const linh = await world.join("Linh", "translate", ["vi"]);
  await world.join("Zoe", "view");
  const path = `#/p/${world.slug}/settings`;

  const hers = await open(linh, path);
  await hers.page.locator(".mate").first().waitFor();
  assert.deepEqual((await hers.page.locator(".mate").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()), ["AN Ana Owner", "LI You Can translate vi", "ZO Zoe Can view"]);
  assert.equal(await count(hers.page, "button.mate"), 0);
  await hers.close();

  const { page, toasts, close } = await open(world.owner, path);
  await page.getByRole("button", { name: "Linh: Can translate Vietnamese" }).click();
  const dialog = page.getByRole("dialog", { name: "Linh" });
  await dialog.getByText("Can view").click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Linh: Can view" }).waitFor();
  await page.getByRole("button", { name: "Linh: Can view" }).click();
  await dialog.locator("[data-out]").click();
  await page.waitForTimeout(400);
  await dialog.locator("[data-out]").click();
  await page.getByRole("button", { name: "Linh: Not in this project" }).waitFor();
  // the face is pale at once, and it is said when the server knows it
  await page.locator(".toast").waitFor();
  assert.deepEqual(await toasts(), ["Linh is out Still has a seat on your team."]);
  await page.getByRole("button", { name: "Linh: Not in this project" }).click();
  await dialog.getByRole("button", { name: "Add" }).click();
  // someone who has nothing starts as somebody new does
  await page.getByRole("button", { name: "Linh: Can translate" }).waitFor();
  await close();
});

test("an invite says what the invited person will be able to do", { skip: SKIP }, async () => {
  const { owner, slug } = await newWorld();
  const user = await newUser("Willem");
  await call("POST", "/v1/projects", { name: "Web shop", slug: `shop-${slug}`, base_language: "en" }, owner.token);
  const invite = await call("POST", "/v1/team/invites", { email: user.email, projects: [{ slug, permission: "translate", languages: ["de", "vi"] }] }, owner.token);
  const { page, close } = await open(user, invite.url.slice(invite.url.indexOf("#")));
  await page.getByText("You can translate German and Vietnamese.").waitFor();
  await call("PATCH", `/v1/team/invites/${invite.id}`, { projects: [slug, { slug: `shop-${slug}`, permission: "view" }] }, owner.token);
  await page.reload();
  await page.locator(".invited").waitFor();
  assert.deepEqual((await page.locator(".invited li").allInnerTexts()).map((t) => t.replace(/\s+/g, " ")).sort(), ["Trail Guide Can translate German and Vietnamese", "Web shop Can view"]);
  await close();
});

// ---------- what a right leaves on the page ----------

// What is on each page for each right; a number is how many.
const PAGES = {
  "": {
    ready: ".tube[data-tag]",
    parts: {
      '[data-action="fill"]': [0, 1, 1, 2, 2],
      '.tube [href*="state=translated"]': [0, 0, 0, 1, 1],
      '[data-action="fill-all"]': [0, 1, 1, 1, 1],
      '[data-action="add"]': [0, 0, 0, 0, 1],
    },
  },
  "/settings": {
    ready: ".mate",
    parts: { "[data-about] textarea": [0, 0, 0, 0, 1], "[data-note] textarea": [0, 0, 0, 0, 3], "[data-auto]": [0, 0, 0, 0, 1], '[data-owned="keys"]': [0, 0, 0, 1, 1], '[data-owned="hooks"]': [0, 0, 0, 0, 1], "[data-name]": [0, 0, 0, 0, 0], "[data-end]": [1, 1, 1, 1, 1] },
  },
  "/glossary": { ready: ".word", parts: { "[data-new]": [0, 0, 0, 1, 1], "[data-edit]": [0, 0, 0, 1, 1], "[data-more]": [0, 0, 0, 1, 1] } },
  "/io": { ready: "[data-save]:not([disabled])", parts: { "[data-in]": [0, 1, 1, 1, 1], "[data-out-langs] [data-tag]": [4, 4, 4, 4, 4] } },
};

test("a page has nothing that a right does not allow", { skip: SKIP }, async () => {
  const world = await newWorld();
  const user = await world.join("Linh", "view");
  // the ones in the middle are held to Vietnamese, but for whoever edits
  const lists = { translate: ["vi"], review: ["vi"] };
  for (const [i, { id }] of RIGHTS.entries()) {
    await world.give(user, id, lists[id] || null);
    for (const [path, { ready, parts }] of Object.entries(PAGES)) {
      const { page, close } = await open(user, `#/p/${world.slug}${path}`);
      await page.locator(ready).first().waitFor();
      for (const [sel, expected] of Object.entries(parts)) assert.equal(await count(page, sel), expected[i], `${id}, ${path || "overview"}: ${sel}`);
      await close();
    }
  }
});

test("a project without strings asks only those for some who can bring them", { skip: SKIP }, async () => {
  const world = await newWorld({ strings: false });
  const user = await world.join("Linh", "translate");
  const look = async () => {
    const { page, close } = await open(user, `#/p/${world.slug}`);
    await page.locator(".state, .bring").first().waitFor();
    const found = { quiet: await count(page, ".state"), line: await count(page, ".first"), bring: await count(page, ".bring"), add: await count(page, '[data-action="add"]') };
    const cells = await page.locator("[data-cell]").evaluateAll((all) => all.map((c) => c.dataset.cell));
    await close();
    return [found, cells];
  };
  assert.deepEqual(await look(), [{ quiet: 1, line: 0, bring: 0, add: 0 }, []]);
  // a line is written in English and then in the languages this person may write
  await world.give(user, "edit", ["en", "de"]);
  assert.deepEqual(await look(), [{ quiet: 0, line: 1, bring: 1, add: 0 }, ["de"]]);
  await world.give(user, "edit", ["de"]);
  assert.deepEqual(await look(), [{ quiet: 0, line: 0, bring: 1, add: 0 }, []]);
  await world.give(user, "manage");
  assert.deepEqual((await look())[0], { quiet: 0, line: 1, bring: 1, add: 1 });
});

test("a translator's file fills the strings that are there and says how many are not", { skip: SKIP }, async () => {
  const world = await newWorld();
  const linh = await world.join("Linh", "translate", ["vi"]);
  const { page, close } = await open(linh, `#/p/${world.slug}/io`);
  const file = (name, data) => ({ name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)) });
  // the name says a language that is not theirs: nothing is chosen for them
  await page.locator("[data-chooser]").setInputFiles(file("ja.json", { home: { save: "保存" } }));
  await page.locator("[data-in-langs]").waitFor();
  assert.deepEqual(await page.locator("[data-in-langs] [data-tag]").evaluateAll((all) => all.map((b) => [b.dataset.tag, b.ariaPressed])), [["vi", "false"]]);
  assert.equal(await page.locator('[data-in] [type="submit"]').isDisabled(), true);
  await page.locator("[data-reset]").click();
  await page.locator("[data-chooser]").setInputFiles(file("vi.json", { home: { save: "Lưu", start: "Bắt đầu" }, trip: { late: "Trễ" } }));
  await page.getByRole("button", { name: "Import as Tiếng Việt" }).click();
  await page.locator(".tally").waitFor();
  assert.equal(await words(page.locator("[data-in] h2")), "2 strings in");
  assert.match(await words(page.locator(".tally")), /1 .*not in the project|not in the project 1/);
  await close();
});

test("a glossary word with a text in a language of somebody else cannot be turned into one that is never translated", { skip: SKIP }, async () => {
  const world = await newWorld();
  const marta = await world.join("Marta", "edit", ["vi"]);
  const { page, close } = await open(marta, `#/p/${world.slug}/glossary`);
  await page.locator("[data-edit]").click();
  const form = page.locator(".word form");
  assert.deepEqual(await form.locator("input").evaluateAll((all) => all.map((f) => f.name)), ["term", "note", "in:vi"]);
  assert.equal(await form.locator("[data-keep]").count(), 0);
  await form.locator('[name="in:vi"]').fill("trạm dừng");
  await form.locator('[type="submit"]').click();
  await form.waitFor({ state: "detached" });
  const { data } = await call("GET", `${world.project}/glossary`, undefined, marta.token);
  assert.deepEqual(data[0].translations, { vi: "trạm dừng", ja: "停留所" });
  await page.locator("[data-new]").click();
  assert.equal(await page.locator("[data-make] [data-keep]").count(), 1, "a new word has no text of anybody");
  await close();
});

test("a sign-in from a terminal is let in only by somebody who can edit the project", { skip: SKIP }, async () => {
  const world = await newWorld();
  const linh = await world.join("Linh", "translate", ["vi"]);
  const { user_code: code } = await call("POST", "/v1/auth/device", { project: world.slug, client_name: "locodeck CLI" });
  const { page, close } = await open(linh, `#/device?code=${code}`);
  await page.locator('[data-action="deny"]').waitFor();
  assert.equal(await count(page, '[data-action="approve"]'), 0);
  assert.match(await words(page.locator(".ask__q")), /You can translate Vietnamese in Trail Guide\./);
  await world.give(linh, "edit");
  await page.reload();
  const approve = page.locator('[data-action="approve"]');
  await approve.waitFor();
  // the right goes while the question is on the page
  await world.give(linh, "view");
  await approve.click();
  await page.getByText("You can view Trail Guide.").waitFor();
  assert.equal(await count(page, '[data-action="approve"]'), 0);
  await close();
});

test("Connect shows the ways and lines that a right allows", { skip: SKIP }, async () => {
  const world = await newWorld();
  const user = await world.join("Linh", "translate", ["ja"]);
  const seen = async (way) => {
    const { page, close } = await open(user, `#/developers/${way}?project=${world.slug}`);
    await page.locator("#way-title").waitFor();
    const all = {
      ways: await page.locator("[data-go]").evaluateAll((list) => list.map((b) => b.dataset.go)),
      lines: await page.locator("[data-cmd]").evaluateAll((list) => list.map((b) => b.dataset.cmd)),
      second: await page.locator(".lines li:nth-child(2) b").allInnerTexts(),
    };
    if (all.lines.includes("set")) {
      await page.locator('[data-cmd="set"]').click();
      assert.match(await page.locator(".lines li:last-child b").innerText(), / --lang ja /, "an example in a language of theirs");
    }
    await close();
    return all;
  };
  const hers = await seen("cli");
  assert.deepEqual(hers, { ways: ["agent", "cli", "api"], lines: ["pull", "set", "translate", "qa", "stats", "keys", "init", "help"], second: ["locodeck login --token ldk_pat_..."] });
  // a way that is not theirs leads to the first one
  assert.deepEqual((await seen("app")).lines, []);
  await world.give(user, "edit", ["ja"]);
  const more = await seen("cli");
  assert.deepEqual(more.ways, ["agent", "cli", "app", "api"]);
  assert.equal(more.second[0], `locodeck login --project ${world.slug} --wait`);
  assert.ok(more.lines.includes("push") && !more.lines.includes("languages"), more.lines.join());
});

// ---------- a right that changes while a page is open ----------

test("a write that is refused draws the page again with what is true now, and says so once", { skip: SKIP }, async () => {
  const world = await newWorld();
  const tom = await world.join("Tom", "manage");
  const { page, mark, drawnAgain, toasts, close } = await open(tom, `#/p/${world.slug}/settings`);
  await page.locator(".mate").first().waitFor();
  await world.give(tom, "translate", ["vi"]);
  await mark();
  await page.locator("[data-auto] .switch").click();
  await drawnAgain();
  await page.locator(".mate").first().waitFor();
  assert.equal(await count(page, "[data-auto]"), 0);
  assert.deepEqual(await toasts(), ["You can’t do that now You can translate Vietnamese here. Ask Ana for more."]);

  // a dialog without a text of its own closes with the page behind it
  await world.give(tom, "edit");
  await page.goto(`${BASE}/#/p/${world.slug}/glossary`);
  await page.locator("[data-more]").click();
  await world.give(tom, "view");
  await mark();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.waitForTimeout(400);
  await page.getByRole("menuitem", { name: "Sure?" }).click();
  await drawnAgain();
  await page.locator(".word").waitFor();
  assert.equal(await count(page, "[data-more]"), 0);
  assert.equal((await toasts()).at(-1), "You can’t do that now You can only view here. Ask Ana for more.");
  await close();
});

test("a text that was typed is still there after a refusal, and the page is drawn again once it is dropped", { skip: SKIP }, async () => {
  const world = await newWorld();
  const tom = await world.join("Tom", "manage");
  const { page, mark, drawnAgain, toasts, close } = await open(tom, `#/p/${world.slug}/settings`);
  await page.locator(".mate").first().waitFor();
  const about = page.locator("[data-about] textarea");
  await about.fill("Bus tickets for commuters.");
  await world.give(tom, "view");
  await mark();
  await page.locator("[data-about] button").click();
  await page.locator(".toast").waitFor();
  assert.match((await toasts())[0], /^Didn’t save You can only view this project/);
  // pressing around does not lose it
  await page.locator("h1").click();
  await page.waitForTimeout(150);
  assert.equal(await about.inputValue(), "Bus tickets for commuters.");
  assert.equal(await count(page, ".view[data-old]"), 1);
  await about.press("Escape");
  await drawnAgain();
  await page.locator(".mate").first().waitFor();
  assert.equal(await count(page, "[data-about]"), 0);
  await close();

  // the same for an open string
  await world.give(tom, "translate");
  const strings = await open(tom, `#/p/${world.slug}/translations?langs=vi&q=home.save&open=default`);
  const text = strings.page.locator(".paper textarea");
  await text.fill("Lưu chuyến đi");
  await world.give(tom, "view");
  await strings.mark();
  await text.press("Control+Enter");
  await strings.page.locator(".oops:not([hidden])").first().waitFor();
  assert.equal(await text.inputValue(), "Lưu chuyến đi");
  assert.equal(await count(strings.page, ".view[data-old]"), 1);
  await text.press("Escape");
  await strings.drawnAgain();
  await strings.close();
});

test("a text that is saved by leaving the page says what became of it when that is refused", { skip: SKIP }, async () => {
  const world = await newWorld();
  const tom = await world.join("Tom", "manage");
  const { page, toasts, close } = await open(tom, `#/p/${world.slug}/settings`);
  await page.locator(".mate").first().waitFor();
  await page.locator("[data-about] textarea").fill("Bus tickets for commuters.");
  await world.give(tom, "view");
  await page.locator('.rail a[href$="/glossary"], .rail a[href$="/io"]').first().click();
  await page.locator(".toast").waitFor();
  assert.match((await toasts())[0], /^Didn’t save You can only view this project/);
  assert.equal((await toasts()).length, 1);
  await close();
});

test("a refusal that is not about a right stays with the button that was pressed", { skip: SKIP }, async () => {
  const world = await newWorld();
  const tom = await world.join("Tom", "manage");
  for (const error of [
    { code: "seat_suspended", message: "Ana has fewer seats than people on the team.", details: { owner: "Ana" } },
    { code: "forbidden", message: "This key belongs to another project." },
  ]) {
    const { page, mark, toasts, close } = await open(tom, `#/p/${world.slug}/settings`);
    await page.locator(".mate").first().waitFor();
    await page.route(`**${world.project}`, (route) => (route.request().method() === "PATCH" ? route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error }) }) : route.fallback()));
    await mark();
    await page.locator("[data-auto] .switch").click();
    await page.locator(".toast").waitFor();
    assert.deepEqual(await toasts(), [`Didn’t change ${error.message}`]);
    await page.waitForTimeout(300);
    assert.equal(await count(page, ".view[data-old]"), 1);
    assert.equal(await page.locator("[data-auto] .switch").getAttribute("aria-checked"), "false");
    await close();
  }
});
