// The checks in the dashboard: what they found under a text and how it is put right there, the filter for
// them, the page that counts them by kind, reading by AI with a stand-in for the model, and their settings.
// What needs no page runs in Node, the rest in Chromium (test/browser-dashboard.mjs).
import "./speak.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { call } from "./strings-api.mjs";
import { SKIP, contrast, newWorld, open, tooSmall, until } from "./browser-dashboard.mjs";

globalThis.location ??= { origin: "https://locodeck.test", hash: "" };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { CHECKS, checkName, lengthShown, openFindings, readingOn } = await import("../public/js/views/findings.js");
const { tally, together } = await import("../public/js/views/checks.js");
const { DEFAULT_SEVERITIES, checkText } = await import("../worker/qa.ts");

test("every check of the server has a name, and one that is newer than this page is named by its code", () => {
  assert.deepEqual(CHECKS.map((it) => it.code).sort(), Object.keys(DEFAULT_SEVERITIES).sort());
  assert.equal(new Set(CHECKS.map((it) => it.name)).size, CHECKS.length);
  assert.equal(checkName("trailing_space_mismatch"), "Space at the end");
  assert.equal(checkName("wrong_tone"), "Wrong tone");
});

test("the characters of a text are counted as the check of its length counts them", () => {
  const texts = [
    "Buy a ticket",
    "Mua vé 🚌",
    "👩‍👩‍👧 family",
    "e\u0301",
    "{count, plural, one {# ticket} other {# tickets are left}}",
    "Hi {name}, {who, select, he {his} other {their very own}} bus",
    "{n, plural, one {{who, select, he {a} other {abc}}} other {ab}}",
    "It''s '{here}'",
    "{open",
  ];
  for (const text of texts) {
    const found = checkText({ source: null, text, language: "en", baseLanguage: "en", maxLength: 1 }).find((it) => it.code === "too_long");
    assert.equal(lengthShown(text), Number(/^[\d,]+/.exec(found.detail)[0].replace(/,/g, "")), text);
  }
  assert.equal(lengthShown(""), 0);
});

test("findings are counted by kind: a text once for each, errors first, and what was ignored apart", () => {
  const issue = (code, severity = "warning", more = {}) => ({ code, severity, detail: `${code} here`, ignored: false, ...more });
  const vi = tally();
  vi.add([
    { namespace: "default", key: "a", issues: [issue("space_mismatch", "warning", { fix: "a" }), issue("space_mismatch"), issue("too_long", "error")] },
    { namespace: "default", key: "b", issues: [issue("space_mismatch"), issue("repeated_word", "warning", { ignored: true })] },
  ]);
  const ja = tally();
  ja.add([{ namespace: "ui", key: "a", issues: [issue("space_mismatch", "warning", { fix: "a" })] }]);
  const kinds = together([["vi", vi], ["ja", ja]]);
  assert.deepEqual(kinds.map((kind) => [kind.code, kind.texts]), [["too_long", 1], ["space_mismatch", 3]]);
  assert.deepEqual(kinds[1].languages, [
    { tag: "vi", texts: 2, fixable: [{ namespace: "default", key: "a" }] },
    { tag: "ja", texts: 1, fixable: [{ namespace: "ui", key: "a" }] },
  ]);
  assert.deepEqual(vi.ignored, [{ namespace: "default", key: "b", code: "repeated_word", detail: "repeated_word here" }]);

  assert.deepEqual(openFindings([issue("a"), issue("b", "error"), issue("c", "error", { ignored: true })]).map((it) => it.code), ["b", "a"]);
  assert.ok(readingOn({ checks: { spelling: "off", grammar: "off" } }, { checks: { grammar: "warning" } }));
  assert.ok(!readingOn({ checks: { spelling: "off", grammar: "off" } }, {}));
});

// ---------- in a browser ----------

const FLAWED = {
  "a.hello": { en: "Hello {name}!", vi: "Chào bạn!" },
  "b.pay": { en: "Pay now", vi: "trả  ngay" },
  "c.stop": { en: "Next stop", vi: "Trạm tới" },
  "d.bus": { en: "The bus", vi: "Xe  buýt", ja: "バス" },
};
const top = (box) => box.locator("textarea").evaluate((node) => Math.round(node.getBoundingClientRect().top));

test("a text says what is wrong with it in words, one press puts it right, and one more brings it back", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(FLAWED);
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  assert.match(await s.row("a.hello").locator(".cell").innerText(), /\{name\} is missing/);
  assert.equal(await s.row("c.stop").locator(".flawed").count(), 0);

  const box = await s.write("b.pay", "vi");
  const at = await top(box);
  assert.deepEqual(await s.texts(".flaw__say"), ["Warning: There are 2 spaces in a row", "Warning: Starts with a small letter, the base text with a capital"]);
  // pressed, it shows its place in the text
  await box.locator('[data-do="show"]').first().click();
  assert.deepEqual(await box.locator("textarea").evaluate((node) => [node.selectionStart, node.selectionEnd]), [3, 5]);

  await box.getByRole("button", { name: "Fix: There are 2 spaces in a row" }).click();
  await s.message("Put right");
  // said before the text is read again
  await until(() => box.locator("textarea").inputValue(), (text) => text === "trả ngay");
  assert.equal(await box.locator("textarea").inputValue(), "trả ngay");
  await box.locator(".flaw").nth(1).waitFor({ state: "detached" });
  assert.equal(await top(box), at, "the field stands where it stood");
  assert.equal((await world.texts("vi"))["b.pay"], "trả ngay");
  await s.undo("1 text back");
  await until(() => box.locator("textarea").inputValue(), (text) => text === "trả  ngay");
  assert.equal(await box.locator("textarea").inputValue(), "trả  ngay");
  assert.equal(await box.locator(".flaw").count(), 2);
  assert.equal(await top(box), at);
  await s.close();
});

test("what is typed stays while its findings wait, and a fix stores it first", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(FLAWED);
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  const box = await s.write("b.pay", "vi");
  const at = await top(box);
  await box.locator("textarea").fill("trả  ngay đi");
  assert.equal(await box.locator(".flaw").count(), 2, "they stand where they stood");
  assert.equal(await top(box), at);
  assert.ok(await box.locator(".flaws.is-old").count());
  await box.getByRole("button", { name: "Fix: Starts with" }).click();
  await until(() => box.locator("textarea").inputValue(), (text) => text.startsWith("Trả"));
  assert.equal(await box.locator("textarea").inputValue(), "Trả  ngay đi");
  assert.equal((await world.texts("vi"))["b.pay"], "Trả  ngay đi");
  await s.close();
});

test("a finding of another text never moves the field that somebody types in", { skip: SKIP, timeout: 90_000 }, async () => {
  const strings = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k.${String(i).padStart(2, "0")}`, { en: `Stop {n} of line ${i}`, vi: `Bến {n} của tuyến ${i}` }]));
  // in a long list the page scrolls along, in one that fits on the screen the finding waits
  for (const [n, scrolls] of [[30, true], [3, false]]) {
    const world = await newWorld(strings(n), { languages: ["vi"] });
    const s = await open(world.owner, world.slug, "/translations", { height: scrolls ? 700 : 1100 });
    if (scrolls) await s.row("k.10").scrollIntoViewIfNeeded();
    const [first, next] = scrolls ? ["k.10", "k.11"] : ["k.00", "k.01"];
    const box = await s.write(first, "vi");
    // of several lines, so that the finding makes its row higher
    await box.locator("textarea").fill("Bến này nằm rất xa trung tâm thành phố, không có xe buýt nào chạy vào buổi tối và cũng không có phòng chờ");
    await s.write(next, "vi");
    await s.page.locator(`.cell--open[aria-label*="${next}"] textarea`).waitFor();
    const high = async () => (await s.row(first).boundingBox()).height;
    const before = await high();
    // where the field stands in every frame of two seconds, while somebody types
    const watch = s.page.evaluate(async () => {
      const field = document.querySelector(".cell--open textarea");
      const at = new Set();
      for (const end = performance.now() + 2000; performance.now() < end; ) {
        await new Promise(requestAnimationFrame);
        at.add(Math.round(field.getBoundingClientRect().top));
      }
      return [...at];
    });
    await s.page.keyboard.type(" và hơn nữa", { delay: 60 });
    const at = await watch;
    assert.equal(at.length, 1, `the field stood at ${at.join(", ")}`);
    assert.equal(await s.row(first).locator(".flawed").count(), scrolls ? 1 : 0);
    await s.page.keyboard.press("Escape");
    await s.row(first).locator(".flawed--error").waitFor();
    assert.ok((await high()) > before, "it takes room of its own");
    await s.close();
  }
});

test("a finding that is no mistake goes out of sight, and comes back from its message or from the checks", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(FLAWED);
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  const box = await s.write("a.hello", "vi");
  await box.getByRole("button", { name: "Ignore: {name} is missing" }).click();
  await s.message("Ignored");
  await box.locator(".flaw").waitFor({ state: "detached" });
  assert.equal(await s.page.evaluate(() => document.activeElement.tagName), "TEXTAREA");
  await s.page.locator(".toast:not(.is-leaving) [data-toast-action]").click();
  await box.locator(".flaw").waitFor();
  await box.getByRole("button", { name: "Ignore: {name} is missing" }).click();
  await box.locator(".flaw").waitFor({ state: "detached" });
  await s.close();

  const page = await open(world.owner, world.slug, "/checks");
  await page.page.getByRole("button", { name: "1 ignored" }).click();
  assert.match(await page.text(".kept"), /a\.hello \{name\} is missing/);
  await page.page.getByRole("button", { name: /^Bring back/ }).click();
  await page.page.locator('.kind--error[data-kind="error:missing_placeholder"]').waitFor();
  assert.equal(await page.page.locator(".kept").count(), 0);
  await page.close();
});

test("a string with a limit counts while one types, and says it when there are too many", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld({ "a.stop": { en: "Stop", vi: "Trạm" }, "b.free": { en: "Go", vi: "Đi" } });
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  // the limit is set where the string is changed
  await s.row("a.stop").getByRole("button", { name: /^More/ }).click();
  await s.page.getByRole("menuitem", { name: "Edit" }).click();
  await s.page.locator('.srow__form [name="max_length"]').fill("6");
  await s.page.locator(".srow__form [type=submit]").click();
  await s.page.locator(".srow__form").waitFor({ state: "detached" });
  const box = await s.write("a.stop", "vi");
  assert.equal(await s.text(".limit"), "4 of 6");
  await box.locator("textarea").fill("Trạm dừng");
  assert.equal(await s.text(".limit.is-over"), "9 of 6");
  await s.page.keyboard.press("Control+Enter");
  await s.row("a.stop").locator(".flawed--error").waitFor();
  assert.match(await s.row("a.stop").locator(".flawed--error").innerText(), /9 characters, and 6 is the limit/);
  await s.write("b.free", "vi");
  assert.equal(await s.page.locator(".limit").count(), 0);
  await s.close();
});

test("the filter for texts to fix shows errors before warnings, and one kind alone", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...FLAWED, "e.hi": { en: "Hi {name}", vi: "Chào" } });
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  await s.page.getByRole("button", { name: "To fix" }).click();
  await until(() => s.page.locator(".srow[data-id]").count(), (n) => n === 4);
  assert.deepEqual(await s.page.locator('.srow[data-id] [data-nav="pick"]').evaluateAll((all) => all.map((b) => b.getAttribute("aria-label"))), ["a.hello", "e.hi", "b.pay", "d.bus"]);
  // the next one opens by itself once a text is right
  const box = await s.write("a.hello", "vi");
  await box.locator("textarea").fill("Chào {name}!");
  await s.page.keyboard.press("Control+Enter");
  await until(() => s.page.locator(".cell--open").getAttribute("aria-label"), (name) => name?.includes("e.hi"));
  assert.match(await s.page.locator(".cell--open").getAttribute("aria-label"), /e\.hi/);
  await s.close();

  const one = await open(world.owner, world.slug, "/translations?langs=vi&fix=space_mismatch");
  await until(() => one.page.locator(".srow[data-id]").count(), (n) => n === 2);
  assert.equal(await one.page.locator(".srow[data-id]").count(), 2);
  await one.page.locator('[data-action="check-off"]').click();
  await until(() => one.page.locator(".srow[data-id]").count(), (n) => n > 2);
  assert.equal(await one.page.locator(".srow[data-id]").count(), 3, "all that is left to fix");
  await one.close();
});

test("the list goes on by itself over pages that hold nothing to fix, and says so only at the end", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...FLAWED, "z.last": { en: "Go home", vi: "Về  nhà" } });
  const asked = [];
  let letGo;
  const gate = new Promise((ok) => (letGo = ok));
  // a server that goes over a few texts for a page: three pages for the errors of which only the last has one
  const slow = async (page) => {
    await page.route("**/translations/matrix?*findings=*", async (route) => {
      const query = new URL(route.request().url()).searchParams;
      asked.push([query.get("findings"), query.get("cursor"), query.get("count")]);
      const at = Number(query.get("cursor") || 0);
      if (query.get("findings") === "error" && at < 2) {
        if (at === 1) await gate;
        return route.fulfill({ json: { base: "en", languages: ["vi"], data: [], next_cursor: String(at + 1) } });
      }
      const url = new URL(route.request().url());
      url.searchParams.delete("cursor");
      const res = await route.fetch({ url: String(url) });
      const body = await res.json();
      const has = (r) => r.issues?.vi?.some((it) => it.severity === query.get("findings"));
      return route.fulfill({ response: res, json: { ...body, data: body.data.filter(has), next_cursor: null } });
    });
  };
  const s = await open(world.owner, world.slug, "/projects", { before: slow });
  await s.page.goto(s.page.url().replace("/projects", "/translations?langs=vi&fix=1"));
  await until(() => asked.length, (n) => n === 2);
  assert.equal(await s.page.locator(".state").count(), 0, "nobody knows yet whether there is something");
  assert.ok(await s.page.locator(".texts .bones").count());
  letGo();
  await until(() => s.page.locator(".srow[data-id]").count(), (n) => n === 4);
  assert.deepEqual(await s.page.locator('.srow[data-id] [data-nav="pick"]').evaluateAll((all) => all.map((b) => b.getAttribute("aria-label"))), ["a.hello", "b.pay", "d.bus", "z.last"]);
  assert.deepEqual(asked, [["error", null, null], ["error", "1", null], ["error", "2", null], ["warning", null, null]]);
  await s.close();

  const clean = await newWorld({ "a.ok": { en: "Stop", vi: "Trạm" } });
  const t = await open(clean.owner, clean.slug, "/translations?langs=vi&fix=1");
  await t.page.locator(".state__title", { hasText: "Nothing to fix" }).waitFor();
  await t.close();
});

test("chosen strings are put right together, and taken back together", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(FLAWED);
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  await s.page.locator('[data-action="pick-shown"]').click();
  await s.page.locator('[data-act="fix"]').click();
  const yes = s.page.locator(".asks [type=submit]");
  await yes.filter({ hasText: "Fix 2 texts" }).waitFor();
  await yes.click();
  await s.message("2 texts put right");
  assert.deepEqual(await world.texts("vi"), { "a.hello": "Chào bạn!", "b.pay": "Trả ngay", "c.stop": "Trạm tới", "d.bus": "Xe buýt" });
  await s.undo("2 texts back");
  assert.equal((await world.texts("vi"))["b.pay"], "trả  ngay");
  await s.close();
});

test("the checks are counted by kind, lead to their strings, and one press puts a kind right in all languages", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...FLAWED, "e.go": { en: "Go home", vi: "Về  nhà", ja: "家へ  帰る" } });
  const s = await open(world.owner, world.slug, "/checks");
  const kind = (id) => s.page.locator(`[data-kind="${id}"]`);
  await kind("warning:space_mismatch").waitFor();
  await until(() => s.text('[data-kind="warning:space_mismatch"] .shape .num'), (n) => n === "4");
  assert.deepEqual(await s.texts(".kinds h2"), ["Errors", "Warnings"]);
  assert.deepEqual(await kind("warning:space_mismatch").locator(".kind__lang").allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, " "))), ["VI 3", "JA 1"]);
  assert.match(await kind("error:missing_placeholder").locator(".kind__name").getAttribute("href"), /translations\?langs=vi&fix=missing_placeholder/);
  assert.equal(await kind("error:missing_placeholder").locator('[data-do="fix"]').count(), 0, "nobody can guess where it goes");

  await kind("warning:space_mismatch").locator('[data-do="fix"]').click();
  assert.match(await s.message("4 texts put right"), /Spaces/);
  await kind("warning:space_mismatch").waitFor({ state: "detached" });
  assert.deepEqual([(await world.texts("vi"))["e.go"], (await world.texts("ja"))["e.go"], (await world.texts("vi"))["b.pay"]], ["Về nhà", "家へ 帰る", "trả ngay"]);
  await s.undo("4 texts back");
  await kind("warning:space_mismatch").waitFor();
  assert.equal((await world.texts("ja"))["e.go"], "家へ  帰る");

  // a language alone
  await s.page.locator('[data-deck] [data-tag="ja"]').click();
  await until(() => s.page.locator(".kind").count(), (n) => n === 1);
  assert.equal(await s.text(".kind .shape .num"), "1");
  await kind("warning:space_mismatch").locator(".kind__name").click();
  await until(() => s.page.locator(".srow[data-id]").count(), (n) => n === 1);
  assert.match(s.page.url(), /langs=ja&fix=space_mismatch/);
  await s.close();
});

// Plays POST /qa/read as the server answers it: `unread` texts by language, a word a credit. `meanwhile` hears
// of each reading and may answer it otherwise.
async function reader(page, unread, { credits = null, meanwhile = () => null } = {}) {
  const sent = [];
  const left = { ...unread };
  await page.route("**/qa/read", async (route) => {
    const body = route.request().postDataJSON();
    sent.push(body);
    const { language, dry_run, limit = 20, keys } = body;
    const cost = (texts) => (credits === null ? null : texts * 3);
    if (dry_run) return route.fulfill({ json: { language, dry_run: true, texts: left[language], credits: cost(left[language]) } });
    const readings = sent.filter((it) => !it.dry_run).length;
    const other = await meanwhile(readings, body);
    if (other?.status) return route.fulfill(other);
    const failed = other?.failed || [];
    const texts = keys ? keys.length - failed.length : Math.min(limit, left[language]) - failed.length;
    left[language] -= texts + (keys ? 0 : failed.length);
    if (credits !== null) credits -= cost(texts);
    return route.fulfill({
      json: { language, read: texts, failed_keys: failed, data: other?.data || [], next_cursor: !keys && left[language] > 0 ? "more" : null, mt_quota: null, credits: credits === null ? null : { plan_left: credits, purchased: 0 }, credits_spent: cost(texts) },
    });
  });
  return sent;
}
const refusal = (code, message, status) => ({ status, json: { error: { code, message } } });
const proofread = async (s) => {
  await s.page.getByRole("button", { name: "Proofread" }).click();
  return s.page.locator(".reads [type=submit]");
};

test("reading says how many texts and credits before it begins, reads no more than that, and says what it found", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(FLAWED);
  let sent;
  const s = await open(world.owner, world.slug, "/checks", {
    before: async (page) => {
      await page.route("**/v1/auth/config", async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, json: { ...(await res.json()), billing: true } });
      });
      await page.route("**/v1/billing", (route) => route.fulfill({ json: { plan: { id: "plus", name: "Plus" }, credits: { plan_left: 100, purchased: 20 } } }));
      sent = await reader(page, { vi: 47, ja: 0, en: 4 }, { credits: 1000, meanwhile: (n) => (n === 1 ? { failed: [{ namespace: "default", key: "a.hello" }] } : n === 2 ? { data: [{ key: "b.pay" }] } : null) });
    },
  });
  const yes = await proofread(s);
  // it begins with the first language, of which nothing is left to read
  await yes.filter({ hasText: "All of it is read" }).waitFor();
  assert.ok(await yes.isDisabled());
  await s.page.locator('.reads [data-tag="ja"]').click();
  await s.page.locator('.reads [data-tag="vi"]').click();
  await yes.filter({ hasText: "Read 47 texts" }).waitFor();
  // 141 credits are more than there are
  assert.equal(await s.text(".reads [data-cost]"), "141 credits, 120 left");
  assert.ok(sent.every((it) => it.dry_run));
  await yes.click();
  const said = await s.message("47 texts read");
  assert.match(said, /Something to fix in 1 text\. 141 credits/);
  const readings = sent.filter((it) => !it.dry_run);
  assert.deepEqual(readings.map((it) => it.limit || it.keys), [20, 20, 7, [{ namespace: "default", key: "a.hello" }]], "what had no answer is asked about once more");
  assert.ok(readings.every((it) => it.language === "vi"));
  await s.close();
});

test("a reading stops when somebody says so or when it cannot go on, and says what it did", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(FLAWED);
  let letGo;
  const gate = new Promise((ok) => (letGo = ok));
  const s = await open(world.owner, world.slug, "/checks?langs=vi", { before: (page) => reader(page, { vi: 60, ja: 1, en: 4 }, { meanwhile: (n) => (n === 2 ? gate.then(() => null) : null) }) });
  const yes = await proofread(s);
  await yes.filter({ hasText: "Read 60 texts" }).waitFor();
  assert.ok(await s.page.locator(".reads [data-cost]").isHidden(), "an instance without plans has no credits");
  await yes.click();
  await s.page.locator(".dock [data-of]").filter({ hasText: "20 of 60" }).waitFor();
  await s.page.locator(".dock [data-stop]").click();
  letGo();
  assert.match(await s.message("40 texts read"), /Stopped before the rest\. Nothing to fix/);
  await s.close();

  const down = await open(world.owner, world.slug, "/checks?langs=vi", { before: (page) => reader(page, { vi: 60, ja: 1, en: 4 }, { meanwhile: (n) => (n > 1 ? refusal("mt_unavailable", "The AI is not answering", 502) : null) }) });
  const again = await proofread(down);
  await again.filter({ hasText: "Read 60 texts" }).waitFor();
  await again.click();
  await down.message("AI is not answering");
  assert.match((await down.texts(".toast:not(.is-leaving)")).join(" | "), /20 texts read Stopped before the rest/);
  await down.close();

  // a reading fills nothing, so its failure does not say so
  const none = await open(world.owner, world.slug, "/checks?langs=vi", { before: (page) => reader(page, { vi: 60, ja: 1, en: 4 }, { meanwhile: () => refusal("internal", "Something went wrong", 500) }) });
  const last = await proofread(none);
  await last.filter({ hasText: "Read 60 texts" }).waitFor();
  await last.click();
  await none.message("Didn’t read");
  await none.close();
});

test("each check is an error, a warning or off, for all languages or for one", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(FLAWED);
  const s = await open(world.owner, world.slug, "/settings?at=checks");
  const rule = (code) => s.page.locator(`.rule[data-code="${code}"]`);
  await rule("space_mismatch").getByText("Off").or(rule("space_mismatch").locator(".rule__is--off")).first().click();
  const checks = async () => (await world.project.ok("GET", "")).checks.space_mismatch;
  assert.equal(await until(checks, (level) => level === "off"), "off");
  // by keyboard it is one stop with the arrows
  await rule("case_mismatch").locator("input:checked").focus();
  await s.page.keyboard.press("ArrowLeft");
  assert.equal(await until(async () => (await world.project.ok("GET", "")).checks.case_mismatch, (level) => level === "error"), "error");

  await s.page.locator("[data-scope]").click();
  await s.page.getByRole("menuitem", { name: /Tiếng Việt/ }).click();
  assert.ok(await rule("space_mismatch").locator('input[value="off"]').isChecked(), "it begins with what counts for all of them");
  await rule("space_mismatch").locator(".rule__is--warning").click();
  const own = async () => (await world.project.ok("GET", "")).languages.find((l) => l.tag === "vi").checks;
  assert.deepEqual(await until(own, (all) => all.space_mismatch), { space_mismatch: "warning" });
  await rule("space_mismatch").getByRole("button", { name: "Spaces as in all languages" }).click();
  assert.deepEqual(await until(own, (all) => !all.space_mismatch), {});
  assert.ok(await rule("space_mismatch").locator('input[value="off"]').isChecked());
  assert.equal(await s.page.evaluate(() => document.activeElement.value), "off", "the keyboard stays in the row");

  // two presses that both fail leave what the server has
  await s.page.route("**/languages/vi", (route) => (route.request().method() === "PATCH" ? route.abort() : route.fallback()));
  const stored = await own();
  await rule("case_mismatch").locator(".rule__is--off").click();
  await rule("case_mismatch").locator(".rule__is--warning").click();
  await s.message("Capital letter didn’t change");
  await until(() => rule("case_mismatch").locator("input:checked").inputValue(), (level) => level === "error");
  assert.equal(await rule("case_mismatch").locator("input:checked").inputValue(), "error");
  assert.deepEqual(await own(), stored);
  await s.close();
});

// The keys of the rows in the list, from top to bottom.
const listed = (s) => s.page.locator('.srow[data-id] [data-nav="pick"]').evaluateAll((all) => all.map((b) => b.getAttribute("aria-label")));
// Waits for a list of these, and says what it has when they do not come.
const lists = async (s, keys) => assert.deepEqual(await until(() => listed(s), (now) => now.join() === keys.join()), keys);
const broken = { status: 500, json: { error: { code: "internal", message: "Something went wrong" } } };

test("what is to fix in the source text counts the same on every page, for whoever may change it", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld({ "a.next": { en: "Next  stop", vi: "Trạm tới", ja: "次の停留所" }, "b.pay": { en: "Pay now", vi: "Trả  ngay" }, "c.go": { en: "Go", vi: "Đi" } });
  const s = await open(world.owner, world.slug, "");
  assert.match(await until(() => s.text("[data-checks]"), (text) => /to fix/.test(text)), /^2 to fix in 2 languages/);
  await s.page.locator("[data-checks] a").click();
  const kind = s.page.locator('[data-kind="warning:space_mismatch"]');
  await until(() => s.text('[data-kind="warning:space_mismatch"] .shape .num'), (n) => n === "2");
  assert.equal(await s.text('[data-kind="warning:space_mismatch"] .shape .num'), "2");
  assert.deepEqual((await s.texts(".kind__lang")).sort(), ["EN 1", "VI 1"]);
  await kind.locator(".kind__name").click();
  await lists(s, ["a.next", "b.pay"]);
  await s.page.reload();
  await lists(s, ["a.next", "b.pay"]);
  // each language leads to as many as it says
  await s.page.goBack();
  await kind.locator('.kind__lang[aria-label*="Vietnamese"]').click();
  await lists(s, ["b.pay"]);
  await s.page.goBack();
  await kind.locator('.kind__lang[aria-label*="English"]').click();
  await lists(s, ["a.next"]);

  // the panel of a list of source texts is about those
  await s.page.locator('[data-action="pick-shown"]').click();
  await s.page.locator('[data-act="fix"]').click();
  const pressed = () => s.page.locator('.asks [aria-pressed="true"]').evaluateAll((all) => all.map((b) => b.dataset.tag));
  await s.page.locator(".asks [type=submit]").filter({ hasText: "Fix 1 text" }).waitFor();
  assert.deepEqual(await pressed(), ["en"]);
  await s.page.locator(".asks [type=submit]").click();
  await s.message("1 text put right");
  assert.deepEqual([(await world.texts("en"))["a.next"], (await world.texts("vi"))["b.pay"]], ["Next stop", "Trả  ngay"]);
  await s.undo("1 text back");
  // no other action writes a source text, so there is nothing to begin with
  await lists(s, ["a.next"]);
  await s.page.locator('[data-action="pick-shown"]').click();
  await s.page.locator('[data-act="approve"]').click();
  await s.page.locator('.asks[aria-label="Approve"]').waitFor();
  assert.deepEqual(await pressed(), []);
  await s.close();

  // in the list of all strings and in one that goes by the state of translations
  const all = await open(world.owner, world.slug, "/translations?langs=vi");
  for (const filter of ["All", "Review", "To fix"]) {
    await all.page.getByRole("button", { name: filter, exact: false }).and(all.page.locator("[data-filter]")).click();
    await all.row("a.next").locator(".src .flawed").waitFor();
  }
  // a limit that the source text breaks is said at once
  await all.page.locator('[data-filter="all"]').click();
  await all.row("c.go").locator('[data-nav="more"]').click();
  await all.page.getByRole("menuitem", { name: "Edit" }).click();
  await all.page.locator('.srow__form [name="max_length"]').fill("1");
  await all.page.locator(".srow__form [type=submit]").click();
  assert.match(await all.row("c.go").locator(".src .flawed--error").innerText(), /2 characters, and 1 is the limit/);
  await all.close();

  // for a translator the source text is nothing to fix
  const tam = await world.join("tam", "translate", ["vi"]);
  const t = await open(tam, world.slug, "");
  assert.match(await until(() => t.text("[data-checks]"), (text) => /to fix/.test(text)), /^2 to fix in Tiếng Việt/);
  await t.page.goto(t.page.url() + "/translations?langs=vi&fix=1");
  await lists(t, ["c.go", "b.pay"]);
  assert.equal(await t.page.locator(".src .flawed").count(), 0);
  await t.page.goto(t.page.url().replace("langs=vi", "langs=en"));
  await t.page.reload();
  await t.page.locator(".state__title", { hasText: "Nothing to fix" }).waitFor();
  await t.close();
});

test("a language that cannot be looked through hides no other, and is asked for again where that is said", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(FLAWED);
  let down = true;
  const s = await open(world.owner, world.slug, "/checks", { before: (page) => page.route("**/qa?language=ja*", (route) => (down ? route.fulfill(broken) : route.fallback())) });
  await s.page.locator('[data-kind="warning:space_mismatch"]').waitFor();
  const missed = s.page.locator(".looking--off");
  assert.match(await missed.innerText(), /Didn’t look through 日本語\s+Something went wrong\s+Try again/);
  assert.equal(await s.page.locator(".looking .spinner").count(), 0, "nothing goes on by itself");
  down = false;
  await missed.getByRole("button", { name: "Try again" }).press("Enter");
  await missed.waitFor({ state: "detached" });
  await until(() => s.page.locator(".looking").count(), (n) => n === 0);
  assert.equal(await s.page.locator('[data-kind="warning:space_mismatch"]').count(), 1);
  assert.ok(await s.page.evaluate(() => document.activeElement !== document.body), "the keyboard keeps a place");
  await s.close();

  // where nothing else was found the page says that it did not load
  down = true;
  const clean = await newWorld({ "a.ok": { en: "Stop", vi: "Trạm", ja: "停留所" } });
  const t = await open(clean.owner, clean.slug, "/checks", { before: (page) => page.route("**/qa?language=ja*", (route) => (down ? route.fulfill(broken) : route.fallback())) });
  await t.page.locator(".state__title", { hasText: "Didn’t load" }).waitFor();
  down = false;
  await t.page.getByRole("button", { name: "Try again" }).click();
  await t.page.locator(".state__title", { hasText: "Nothing to fix" }).waitFor();
  await t.close();
});

test("when the rest of what there is to fix does not come, the list says so and goes on when it is told to", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...FLAWED, "z.last": { en: "Go home", vi: "Về  nhà" } });
  let down = true;
  const warnings = [];
  const s = await open(world.owner, world.slug, "/translations?langs=vi&fix=1", {
    before: (page) =>
      page.route("**/translations/matrix?*findings=warning*", (route) => {
        warnings.push(down);
        return down ? route.fulfill(broken) : route.fallback();
      }),
  });
  const more = s.page.locator('[data-action="more-rows"]');
  await more.filter({ hasText: "Try again" }).waitFor();
  assert.deepEqual([await listed(s), await more.locator(".spinner").count()], [["a.hello"], 0]);
  await s.page.waitForTimeout(500);
  assert.equal(warnings.length, 1, "it does not ask in a loop");
  down = false;
  await more.click();
  await lists(s, ["a.hello", "b.pay", "d.bus", "z.last"]);
  await more.waitFor({ state: "hidden" });
  await s.close();
});

// A project with a hundred languages as the API answers it, each with one finding.
const TAGS = "af am ar az be bg bn bs ca cs cy da de el eo es et eu fa fi fil fr ga gl gu ha he hi hr hu hy id ig is it ja ka kk km kn ko ku ky lb lo lt lv mg mi mk ml mn mr ms mt my nb ne nl ny pa pl ps pt pt-BR ro ru rw sd si sk sl sm sn so sq sr st su sv sw ta te tg th tk tr tt ug uk ur uz vi xh yi yo zh-Hans zh-Hant zu zh fr-CA".split(" ").slice(0, 99);
const hundred = async (page, slug, asked) => {
  const widened = (of) => async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    const base = body.languages.find((l) => l.is_base);
    body.languages = [base, ...TAGS.map((tag) => ({ ...base, ...of, id: `l-${tag}`, tag, name: tag, is_base: 0 }))];
    return route.fulfill({ response: res, json: body });
  };
  await page.route(`**/v1/projects/${slug}`, widened({ checks: {} }));
  await page.route(`**/v1/projects/${slug}/stats*`, widened({ translated: 1, reviewed: 0 }));
  await page.route("**/qa?language=*", (route) => {
    const language = new URL(route.request().url()).searchParams.get("language");
    asked.push(performance.now());
    return route.fulfill({ json: { language, data: [{ key: "a.stop", namespace: "default", tags: [], language, issues: [{ code: "space_mismatch", severity: "warning", detail: "There are 2 spaces in a row", at: [1, 3], fix: "x", ignored: false }] }], next_cursor: null } });
  });
};

test("a hundred languages are looked through without using up what somebody may ask, and all of them are in reach", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld({ "a.stop": { en: "Stop" } });
  const asked = [];
  const s = await open(world.owner, world.slug, "/checks", { width: 320, height: 640, touch: true, before: async (page) => (await hundred(page, world.slug, asked), await reader(page, Object.fromEntries(["en", ...TAGS].map((tag) => [tag, 1])))) });
  await until(() => s.text(".kind .shape .num"), (n) => n === "100", 200);
  assert.equal(await s.text(".kind .shape .num"), "100");
  await until(() => s.page.locator(".looking").count(), (n) => n === 0);
  assert.equal(asked.length, 100);
  for (const [i, at] of asked.entries()) assert.ok(asked.filter((other) => other >= at && other < at + 9_500).length <= 60, `from the ${i + 1}th on more than 60 at once`);

  // the languages that have no room in the row are behind the number that counts them
  await s.page.getByRole("button", { name: "Spaces in 96 more languages" }).click();
  const menu = s.page.getByRole("menu");
  assert.equal(await menu.getByRole("menuitem").count(), 96);
  await menu.getByRole("searchbox").fill("zu");
  assert.match(await menu.locator('.menu__item:not([hidden])').first().getAttribute("href"), /langs=zu&fix=space_mismatch/);
  await s.page.keyboard.press("Escape");
  assert.equal(await s.focused(), "Spaces in 96 more languages");

  // every language and the button of the reading, whatever the screen
  for (const [width, height] of [[320, 640], [390, 844], [768, 1024], [1280, 720]]) {
    await s.page.setViewportSize({ width, height });
    await proofread(s);
    const at = await s.page.locator(".reads").evaluate((panel) => {
      const inSight = (node) => {
        const box = node.getBoundingClientRect();
        return Boolean(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest("button") === node);
      };
      const all = [...panel.querySelectorAll(".lang")];
      const [first, button] = [inSight(all[0]), inSight(panel.querySelector("[type=submit]"))];
      all.at(-1).scrollIntoView({ block: "nearest" });
      return { count: all.length, first, button, last: inSight(all.at(-1)), wide: panel.scrollWidth - panel.clientWidth };
    });
    assert.deepEqual(at, { count: 100, first: true, button: true, last: true, wide: 0 }, `${width} by ${height}`);
    await s.page.keyboard.press("Escape");
  }
  await s.close();
});

test("the page of the checks is never wider than the screen", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(FLAWED);
  const s = await open(world.owner, world.slug, "/checks");
  await s.page.locator(".kind").first().waitFor();
  for (const width of [320, 390, 600, 768, 820, 900, 1024, 1280]) {
    await s.page.setViewportSize({ width, height: 900 });
    assert.equal(await s.page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, `${width} px`);
  }
  await s.close();
});

test("while somebody types, what was found can still be read, and what is ignored goes at once", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ "a.hi": { en: "Hi {name}.", vi: "chào  bạn", ja: "やあ  {名}" } });
  const s = await open(world.owner, world.slug, "/translations?langs=vi,ja");
  for (const tag of ["vi", "ja"]) {
    const box = await s.write("a.hi", tag);
    await box.locator("textarea").pressSequentially(" ơi");
    await box.locator(".flaws.is-old .flaw--error").first().waitFor();
    for (const colorScheme of ["light", "dark"]) {
      await s.page.emulateMedia({ colorScheme });
      const least = await contrast(s.page, ".flaw__say > span:last-child");
      assert.ok(least >= 4.5, `${tag} ${colorScheme}: ${least.toFixed(2)}`);
    }
    await s.page.keyboard.press("Escape");
  }

  const box = await s.write("a.hi", "vi");
  await box.locator("textarea").pressSequentially(" ơi");
  const before = await box.locator(".flaw").count();
  await box.getByRole("button", { name: "Ignore: There are 2 spaces" }).press("Enter");
  await s.message("Ignored");
  await box.getByRole("button", { name: "Ignore: There are 2 spaces" }).waitFor({ state: "detached" });
  assert.deepEqual([await box.locator(".flaw").count(), await box.locator("[data-busy]").count()], [before - 1, 0]);
  assert.equal(await box.locator("textarea").inputValue(), "chào  bạn ơi", "what is typed stays");
  await s.close();
});

test("the keyboard stays at the ignored ones when one of them comes back", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ "a.pay": { en: "Pay", vi: "Trả  tiền" }, "b.go": { en: "Go", vi: "Đi  nào" }, "c.stop": { en: "Stop", vi: "Dừng  lại" } }, { languages: ["vi"] });
  for (const { key, issues } of (await world.project.ok("GET", "/qa?language=vi")).data) for (const { code, detail } of issues) await world.project.ok("PUT", "/qa/ignored", { key, language: "vi", code, detail, ignored: true });
  const s = await open(world.owner, world.slug, "/checks");
  await s.page.getByRole("button", { name: "3 ignored" }).press("Enter");
  await s.page.getByRole("button", { name: /^Bring back .*b\.go$/ }).press("Enter");
  await s.page.getByRole("button", { name: "2 ignored" }).waitFor();
  await s.page.locator('[data-kind="warning:space_mismatch"]').waitFor();
  assert.match(await s.focused(), /^Bring back .*c\.stop$/, "the one that stands there now");
  for (const left of ["1 ignored", ""]) {
    await s.page.keyboard.press("Enter");
    await (left ? s.page.getByRole("button", { name: left }).waitFor() : s.page.locator(".kept").waitFor({ state: "detached" }));
  }
  await until(() => s.text('[data-kind="warning:space_mismatch"] .shape .num'), (n) => n === "3");
  assert.equal(await s.text('[data-kind="warning:space_mismatch"] .shape .num'), "3");
  assert.match(await s.page.evaluate(() => document.activeElement.className), /kind__name/, "with none left it is at what there is to fix");
  await s.close();
});

test("an answer that was under way before a fix does not bring the text of then back", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ "a.pay": { en: "Pay now", vi: "Trả  ngay" } }, { languages: ["vi"] });
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  // what is asked about the string once it is stored gets its answer after the fix
  let letGo;
  const gate = new Promise((ok) => (letGo = ok));
  let held = 0;
  await s.page.route("**/translations/matrix?*q=a.pay*", async (route) => {
    if (held++) return route.fallback();
    const res = await route.fetch();
    await gate;
    return route.fulfill({ response: res });
  });
  await s.page.route("**/bulk", async (route) => {
    await until(() => held, Boolean);
    await s.page.waitForTimeout(200);
    return route.fallback();
  });
  const box = await s.write("a.pay", "vi");
  await box.locator("textarea").pressSequentially(" nhé");
  await box.getByRole("button", { name: "Fix: There are 2 spaces" }).click();
  await until(() => box.locator("textarea").inputValue(), (text) => text === "Trả ngay nhé");
  letGo();
  await s.page.waitForTimeout(500);
  assert.equal(await box.locator("textarea").inputValue(), "Trả ngay nhé");
  assert.equal(await box.locator(".flaw").count(), 0);
  await s.page.keyboard.press("Escape");
  await until(() => s.row("a.pay").locator(".cell__text").count(), Boolean);
  assert.equal(await s.row("a.pay").locator(".cell__text").innerText(), "Trả ngay nhé");
  await s.close();
});

test("a fix that worked is said with its way back, also when the text cannot be read after it", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ "a.pay": { en: "Pay now", vi: "Trả  ngay" } }, { languages: ["vi"] });
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  const box = await s.write("a.pay", "vi");
  await box.getByRole("button", { name: "Fix: There are 2 spaces" }).waitFor();
  await s.page.route("**/translations/matrix?*q=a.pay*", (route) => route.fulfill(broken));
  await box.getByRole("button", { name: "Fix: There are 2 spaces" }).click();
  await s.message("Put right");
  await until(() => box.locator("textarea").inputValue(), (text) => text === "Trả ngay");
  assert.equal(await box.locator("textarea").inputValue(), "Trả ngay");
  assert.equal(await box.locator(".oops:not([hidden])").count(), 0);
  await s.page.unroute("**/translations/matrix?*q=a.pay*");
  await s.undo("1 text back");
  assert.equal((await world.texts("vi"))["a.pay"], "Trả  ngay");
  await s.close();
});

test("a finding that is gone by now cannot be ignored, which is said in plain words", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld({ "a.pay": { en: "Pay now", vi: "Trả  ngay" } }, { languages: ["vi"] });
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  const box = await s.write("a.pay", "vi");
  await box.getByRole("button", { name: "Ignore: There are 2 spaces" }).waitFor();
  await world.write({ "a.pay": { vi: "Trả ngay nhé" } });
  await box.getByRole("button", { name: "Ignore: There are 2 spaces" }).click();
  assert.match(await s.message("Nothing to ignore any more"), /The text has changed/);
  await box.locator(".flaw").waitFor({ state: "detached" });
  assert.equal(await box.locator("textarea").inputValue(), "Trả ngay nhé");
  assert.equal(await box.locator(".oops:not([hidden])").count(), 0);
  await s.close();
});

test("a text that cannot be stored while its page is left is in its string again", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ "a.pay": { en: "Pay now", vi: "Trả ngay" } }, { languages: ["vi"] });
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  let refused = 0;
  await s.page.route("**/translations", (route) => (route.request().method() === "PUT" ? (refused++, route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Busy" } } })) : route.fallback()));
  const box = await s.write("a.pay", "vi");
  await box.locator("textarea").fill("Trả tiền ngay");
  await s.page.evaluate(() => (location.hash = "#/projects"));
  await s.message("Didn’t save");
  await s.page.waitForTimeout(300);
  assert.deepEqual([refused, await s.page.locator(".toast").count()], [1, 1], "asked once and said once");
  await s.page.locator(".toast [data-toast-action]", { hasText: "Open" }).click();
  await s.page.locator(".cell--open textarea").waitFor();
  assert.equal(await s.page.locator(".cell--open textarea").inputValue(), "Trả tiền ngay");
  assert.equal((await world.texts("vi"))["a.pay"], "Trả ngay");
  await s.page.unroute("**/translations");
  await s.page.keyboard.press("Control+Enter");
  await until(() => world.texts("vi"), (texts) => texts["a.pay"] === "Trả tiền ngay");
  assert.equal((await world.texts("vi"))["a.pay"], "Trả tiền ngay");
  // once it is stored nothing waits there any more
  await s.write("a.pay", "vi");
  assert.equal(await s.page.locator(".cell--open [type=submit]").isDisabled(), true);
  await s.close();
});

test("a text that was kept does not take the place of one that was stored meanwhile, and nobody else comes upon it", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ "a.pay": { en: "Pay now", vi: "Trả ngay" }, "b.bus": { en: "Bus", vi: "Xe" } }, { languages: ["vi"] });
  const bea = await world.join("bea", "translate", ["vi"]);
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  const go = async (path) => {
    await s.page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}${path}`);
    // the page before stays until this one is there, and it is that of whoever was signed in then
    await s.page.waitForFunction((isList) => Boolean(document.querySelector(".strings")) === isList, path.startsWith("/translations"));
    if (path.startsWith("/translations")) await s.row("a.pay").locator('[data-nav="vi"]').waitFor();
  };
  // without ending the session of the one before, which the test goes on with
  const signIn = (user) =>
    s.page.evaluate(async (token) => {
      const [{ setToken }, { clearSession }] = await Promise.all([import("/js/api.js"), import("/js/session.js")]);
      setToken(token);
      clearSession();
    }, user.token);
  await s.page.route("**/translations", (route) => (route.request().method() === "PUT" ? route.fulfill(broken) : route.fallback()));
  await (await s.write("a.pay", "vi")).locator("textarea").fill("Trả tiền ng");
  await go("/glossary");
  await s.message("Didn’t save");
  await s.page.unroute("**/translations");

  // the next person who signs in here
  await signIn(bea);
  await go("/translations?langs=vi");
  let box = await s.write("a.pay", "vi");
  assert.equal(await box.locator("textarea").inputValue(), "Trả ngay");
  assert.equal(await box.locator("[data-match]").count(), 0);
  await box.locator("textarea").fill("Thanh toán ngay");
  await s.page.keyboard.press("Control+Enter");
  await until(() => world.texts("vi"), (texts) => texts["a.pay"] === "Thanh toán ngay");

  // back again, the one who typed it finds it beside the text of the other, and only looking changes nothing
  await go("/glossary");
  await signIn(world.owner);
  await go("/translations?langs=vi");
  box = await s.write("a.pay", "vi");
  assert.equal(await box.locator("textarea").inputValue(), "Thanh toán ngay");
  const mine = box.locator("[data-match]", { hasText: "Yours, not saved" });
  assert.match(await mine.innerText(), /^Trả tiền ng/);
  const other = await s.write("b.bus", "vi");
  assert.equal(await other.locator("textarea").inputValue(), "Xe");
  assert.equal((await world.texts("vi"))["a.pay"], "Thanh toán ngay");

  // a press takes it, one more brings the other back, and once a text is stored nothing is offered any more
  box = await s.write("a.pay", "vi");
  await mine.click();
  assert.equal(await box.locator("textarea").inputValue(), "Trả tiền ng");
  await mine.click();
  assert.equal(await box.locator("textarea").inputValue(), "Thanh toán ngay");
  await mine.click();
  await s.page.keyboard.press("Control+Enter");
  await until(() => world.texts("vi"), (texts) => texts["a.pay"] === "Trả tiền ng");
  assert.equal((await world.texts("vi"))["a.pay"], "Trả tiền ng");
  box = await s.write("a.pay", "vi");
  assert.equal(await box.locator("[data-match]", { hasText: "Yours" }).count(), 0);
  await s.close();
});

test("the strings of a filter are there also when the findings of their source texts are not", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(FLAWED);
  const s = await open(world.owner, world.slug, "/glossary");
  await s.page.route("**/qa?language=en&*", (route) => route.fulfill(broken));
  await s.page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}/translations?langs=vi&state=translated`);
  await s.row("a.hello").locator(".cell .flawed, .cell").first().waitFor();
  assert.match(await s.row("a.hello").locator(".cell").innerText(), /\{name\} is missing/);
  assert.equal(await s.page.getByText("Didn’t load").count(), 0);
  await s.close();
});

test("whoever may not change a text sees what is wrong with it and no more", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(FLAWED);
  const [reads, writes] = [await world.join("rea", "view"), await world.join("tam", "translate", ["ja"])];
  const s = await open(reads, world.slug, "/translations?langs=vi");
  await s.row("b.pay").locator('[data-nav="vi"]').click();
  await s.page.locator(".cell--read .flaw").first().waitFor();
  assert.equal(await s.page.locator('.cell--read :is([data-do="fix"], [data-do="ignore"], [data-match])').count(), 0);
  await s.page.goto(s.page.url().replace(/translations.*/, "checks"));
  await s.page.locator('[data-kind="warning:space_mismatch"]').waitFor();
  assert.equal(await s.page.locator('[data-do="fix"], [data-do="read"], .bar__ways a').count(), 0);
  await s.close();

  // of a kind only the texts of the languages that somebody writes are for them to fix
  await world.write({ "f.x": { en: "Go home", ja: "家へ  帰る" } });
  const t = await open(writes, world.slug, "/checks?langs=ja,vi");
  await until(() => t.text('[data-kind="warning:space_mismatch"] .num'), (n) => n === "3");
  assert.equal(await t.text('[data-kind="warning:space_mismatch"] [data-do="fix"]'), "Fix 1");
  await t.page.locator('[data-kind="warning:space_mismatch"] [data-do="fix"]').click();
  await t.message("1 text put right");
  assert.equal((await world.texts("vi"))["b.pay"], "trả  ngay");
  const yes = await proofread(t);
  await yes.waitFor();
  assert.deepEqual(await t.page.locator(".reads [data-tag]").evaluateAll((all) => all.map((b) => b.dataset.tag)), ["ja"]);
  await t.close();
});

test("the page of a project shows the worst of what there is to fix, and that there is nothing", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld({ "a.pay": { en: "Pay now", vi: "trả ngay" } }, { languages: ["vi"] });
  const s = await open(world.owner, world.slug, "", { width: 320, height: 640, touch: true });
  const tile = s.page.locator("[data-checks] a");
  // the tile leads to the checks before it knows what they found
  await until(() => s.text("[data-checks]"), (text) => /to fix/.test(text));
  assert.match(await tile.innerText(), /1 to fix in Tiếng Việt[\s\S]*Pay now[\s\S]*trả ngay[\s\S]*Starts with a small letter/);
  assert.equal(await tile.evaluate((node) => node.scrollWidth - node.clientWidth), 0, "a long finding stays in its tile");
  await world.write({ "b.hi": { en: "Hi {name}", vi: "Chào" } });
  await s.page.reload();
  await until(() => s.text("[data-checks]"), (text) => /2 to fix/.test(text));
  assert.match(await tile.innerText(), /\{name\} is missing/, "an error before a warning");
  await world.write({ "a.pay": { vi: "Trả ngay" }, "b.hi": { vi: "Chào {name}" } });
  await s.page.reload();
  await until(() => s.text("[data-checks]"), (text) => text === "Nothing to fix.");
  await tile.click();
  await s.page.locator(".state__title", { hasText: "Nothing to fix" }).waitFor();
  assert.match(s.page.url(), /\/checks$/);
  await s.close();
});

test("on a small phone the checks fit and every target takes a finger", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ ...FLAWED, "e.long": { en: "Donaudampfschifffahrtsgesellschaftskapitän {first_name} {last_name}!", vi: "Thuyền trưởng" } });
  const s = await open(world.owner, world.slug, "/checks", { width: 320, height: 640, touch: true });
  await s.page.locator('[data-kind="warning:space_mismatch"]').waitFor();
  assert.deepEqual(await tooSmall(s.page), []);
  await s.page.goto(s.page.url().replace(/checks.*/, "settings?at=checks"));
  await s.page.locator(".rule").first().waitFor();
  assert.equal(await s.page.locator(".rule:visible").count(), 6);
  await s.page.getByRole("button", { name: `All ${CHECKS.length} checks` }).click();
  assert.equal(await s.page.locator(".rule:visible").count(), CHECKS.length);
  assert.deepEqual((await tooSmall(s.page)).filter((it) => !/Copy/.test(it)), []);
  await s.page.goto(s.page.url().replace(/settings.*/, "translations?langs=vi"));
  await s.write("e.long", "vi");
  assert.deepEqual((await tooSmall(s.page)).filter((it) => !/^(k|a|b|c|d|e)\./.test(it)), []);
  await s.close();
});
