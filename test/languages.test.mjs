// The language that somebody reads locodeck in: chosen at the foot of the pages in front of the app or in the
// account menu, kept in the browser and with the account, and the language of the emails they get. The parts in
// a browser need Playwright (test/browser-dashboard.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { SKIP, newWorld, open, until } from "./browser-dashboard.mjs";
import { githubPerson, serveProviders, standIn } from "./providers-stand-in.mjs";
import { waitForEmails } from "./local-emails.mjs";
import { BASE, RUN, call, newProject, signUp } from "./strings-api.mjs";

async function ask(path, { token, language, method = "POST", body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }), ...(language && { "accept-language": language }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, type: res.headers.get("content-type"), body: text.startsWith("{") ? JSON.parse(text) : text };
}
const languageOf = async (token) => (await ask("/v1/me", { token, method: "GET" })).body.user.language;
const newAccount = async (name, language) => {
  const email = `language-${name}-${RUN}@example.com`;
  const { status, body } = await ask("/v1/auth/signup", { language, body: { email, password: "password123", name } });
  assert.equal(status, 201, JSON.stringify(body));
  return { email, token: body.token };
};

test("an account has the language it was made in, and changes it", async () => {
  assert.equal(await languageOf((await newAccount("vi", "fr;q=0.9, vi-VN, en;q=0.4")).token), "vi");
  const { token } = await newAccount("fr", "fr-FR, fr;q=0.9");
  assert.equal(await languageOf(token), null, "a language that locodeck does not speak is not taken for English");
  assert.equal(await languageOf((await newAccount("fr-en", "fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7")).token), null, "nor for the one that comes after it");
  const { status, body } = await ask("/v1/me", { token, method: "PATCH", body: { language: "vi" } });
  assert.deepEqual([status, body.user.language], [200, "vi"]);
  for (const body of [...["fr", "", null, 5, "constructor", undefined].map((language) => ({ language })), null, [], "vi"]) {
    const { status, body: said } = await ask("/v1/me", { token, method: "PATCH", body });
    assert.deepEqual([status, said.error.code, said.error.details.field], [400, "validation", "language"], JSON.stringify(body));
  }
  assert.equal(await languageOf(token), "vi");
  // a key of a project is nobody, and reads no language
  const owner = await signUp("language-owner");
  const key = await (await newProject(owner, "language-key")).key("read");
  assert.equal((await ask("/v1/me", { token: key, method: "PATCH", body: { language: "vi" } })).status, 401);
  assert.equal((await ask("/v1/me", { method: "PATCH", body: { language: "vi" } })).status, 401);
});

test("somebody who comes in with a code or with GitHub has their language too", async (t) => {
  const email = `language-code-${RUN}@example.com`;
  const { body } = await ask("/v1/auth/code", { language: "vi", body: { email, signup: true, name: "Code" } });
  const [{ subject, text, html }] = await waitForEmails(email, 1);
  const code = /^(\d{6}) là mã locodeck của bạn$/.exec(subject)?.[1];
  assert.ok(code, subject);
  assert.ok(text.startsWith(`Mã để vào locodeck:\n\n${code}\n`), text);
  assert.ok(html.includes('<html lang="vi" dir="ltr">') && html.includes("<h1") && html.includes("Mã của bạn"), html);
  const opened = await ask("/v1/auth/code/verify", { language: "vi", body: { request: body.request, code } });
  assert.equal(await languageOf(opened.body.token), "vi");

  if (SKIP) return;
  const stop = await serveProviders();
  t.after(stop);
  standIn.next = { github: githubPerson(`language-${RUN}`, `language-github-${RUN}@example.com`) };
  const s = await open({ token: "" }, "", "#/login", { language: "vi" });
  await s.page.locator('[data-door="github"]').click();
  await s.page.waitForFunction(() => localStorage.getItem("locodeck_token"));
  assert.equal(await languageOf(await s.page.evaluate(() => localStorage.getItem("locodeck_token"))), "vi");
  await s.close();
});

test("a link for a new password comes in the language that asks for it, else in that of the account", async () => {
  const { email } = await newAccount("reset", "vi");
  await ask("/v1/auth/password/forgot", { language: "en-US", body: { email } });
  assert.equal((await waitForEmails(email, 1))[0].subject, "Choose a new locodeck password");
  const other = await newAccount("reset-2", "vi");
  await ask("/v1/auth/password/forgot", { language: "fr", body: { email: other.email } });
  const [mail] = await waitForEmails(other.email, 1);
  assert.equal(mail.subject, "Đặt mật khẩu locodeck mới");
  assert.ok(mail.html.includes(">Đặt mật khẩu</a>"), mail.html);
});

test("the page that turns emails off speaks the language of the browser", async () => {
  const page = await ask("/v1/notifications/unsubscribe?t=none", { method: "GET", language: "vi" });
  assert.equal(page.type, "text/html; charset=utf-8");
  assert.match(page.body, /^<!doctype html>\n<html lang="vi" dir="ltr">/);
  assert.ok(page.body.includes("<title>Tắt email về bình luận - locodeck</title>") && page.body.includes("<button>Tắt email</button>"), page.body);
  const pressed = await ask("/v1/notifications/unsubscribe?t=none", { language: "vi" });
  assert.deepEqual([pressed.status, pressed.body.includes("<h1>Liên kết này không dùng được</h1>")], [404, true]);
  assert.ok((await ask("/v1/notifications/unsubscribe?t=none", { method: "GET" })).body.includes("<button>Turn them off</button>"));
});

// ---------- in a browser ----------

const kept = (page) => page.evaluate(() => [document.documentElement.lang, localStorage.getItem("locodeck_language")]);
const pick = async (page, name) => {
  await page.locator("[data-languages]").click();
  await page.getByRole("menuitem", { name }).or(page.getByRole("menuitemradio", { name })).click();
};

test("the foot of the log-in page has the languages, and the choice stays", { skip: SKIP }, async () => {
  const s = await open({ token: "" }, "", "#/login", { language: "fr" });
  const { page } = s;
  await page.locator(".auth").waitFor();
  assert.deepEqual(await kept(page), ["en", null], "a browser that asks for none that there is gets English");
  await pick(page, /Tiếng Việt/);
  await page.locator('html[lang="vi"]').waitFor({ state: "attached" });
  assert.deepEqual(await kept(page), ["vi", "vi"]);
  assert.equal(await page.locator("[data-languages]").innerText(), "Tiếng Việt");
  assert.equal(await page.locator("[data-languages]").getAttribute("aria-label"), "Ngôn ngữ: Tiếng Việt");
  await page.reload();
  await page.locator('html[lang="vi"] .auth').waitFor();
  await s.close();
});

test("a link out of a page in another language opens the app in that language", { skip: SKIP }, async () => {
  const s = await open({ token: "" }, "", "#/login", { language: "en" });
  const { page } = s;
  await page.goto(`${BASE}/?language=vi#/signup`);
  await page.locator('html[lang="vi"] .auth').waitFor();
  assert.deepEqual(await kept(page), ["vi", "vi"]);
  assert.equal(new URL(page.url()).search, "", "the address does not keep it");
  // somebody who has chosen a language keeps theirs
  await pick(page, /English/);
  await page.locator('html[lang="en"] .auth').waitFor();
  await page.goto(`${BASE}/?language=vi#/login`);
  await page.locator('html[lang="en"] .auth').waitFor();
  assert.deepEqual(await kept(page), ["en", "en"]);
  await s.close();
});

test("a language chosen at the log-in page counts, also the one that it is in, and what is typed there stays", { skip: SKIP }, async () => {
  // an account in Vietnamese, in an English browser
  const { email, token } = await newAccount("chosen", "vi");
  const s = await open({ token: "" }, "", "#/signup", { language: "en" });
  const { page } = s;
  await page.locator('[name="name"]').fill("Ann");
  await page.locator('[name="email"]').fill(email);
  await page.locator('[name="password"]').fill("password123");
  await page.locator("[data-news]").click();
  await pick(page, /Tiếng Việt/);
  await page.locator('html[lang="vi"] .auth').waitFor();
  const typed = () => page.locator(".auth [name]").evaluateAll((fields) => fields.map((field) => field.value));
  assert.deepEqual(await until(typed, (values) => values.every(Boolean)), ["Ann", email, "password123"]);
  assert.equal(await page.locator("[data-left]").innerText(), "Đủ dài");
  assert.equal(await page.getByRole("checkbox", { name: "Gửi cho tôi tin mới và ưu đãi của locodeck" }).isChecked(), true);
  await pick(page, /English/);
  await page.locator('html[lang="en"] .auth').waitFor();

  // a page of another program, where somebody only signs in
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/#/device`);
  await page.reload();
  await page.locator('[name="email"]').waitFor();
  await pick(page, /English/);
  assert.deepEqual(await kept(page), ["en", "en"]);
  // a password for a new account is not typed into the form to log in, which the page begins with
  await page.locator('[data-mode="signup"]').click();
  await page.locator('[autocomplete="new-password"]').fill("a-new-password");
  await pick(page, /Tiếng Việt/);
  await page.locator('html[lang="vi"] [autocomplete="current-password"]').waitFor();
  assert.equal(await page.locator('[name="password"]').inputValue(), "");
  await pick(page, /English/);
  await page.locator('html[lang="en"] .auth').waitFor();
  await page.locator('[name="email"]').fill(email);
  await page.locator('[name="password"]').fill("password123");
  await page.locator('[name="password"]').press("Enter");
  assert.equal(await until(() => languageOf(token), (language) => language === "en"), "en");
  assert.equal(new URL(page.url()).hash, "#/device");
  await s.close();
});

test("the last language that is chosen counts, also while another one is on its way", { skip: SKIP }, async () => {
  const { owner, slug } = await newWorld(null, { name: "language-twice" });
  const s = await open(owner, slug, "", { language: "en" });
  const { page } = s;
  const held = [];
  await page.route("**/locales/**/vi.json", (route) => new Promise((go) => held.push(go)).then(() => route.continue()));
  const choose = async (name) => {
    await page.getByRole("button", { name: /^Account / }).click();
    await page.getByRole("menuitem", { name: /^Language/ }).click();
    await page.getByRole("menuitem", { name }).or(page.getByRole("menuitemradio", { name })).click();
  };
  await choose(/Tiếng Việt/);
  while (!held.length) await page.waitForTimeout(20);
  await choose(/English/);
  for (const go of held) go();
  assert.equal(await until(() => languageOf(owner.token), (language) => language !== null), "en");
  await page.waitForLoadState("networkidle");
  assert.deepEqual(await kept(page), ["en", "en"]);
  assert.equal(await languageOf(owner.token), "en");
  assert.equal(await page.locator(".rail").getByText("Settings", { exact: true }).count(), 1);
  await s.close();
});

test("somebody whose language is not there is not taken for a reader of English", { skip: SKIP }, async () => {
  // as Chrome and Firefox ask in French, with English behind it
  const ask = (page) => page.addInitScript(() => Object.defineProperty(navigator, "languages", { get: () => ["fr-FR", "fr", "en-US", "en"] }));
  const s = await open({ token: "" }, "", "#/signup", { language: "fr", before: ask });
  const { page } = s;
  await page.locator('[name="name"]').fill("Fr");
  await page.locator('[name="email"]').fill(`language-signup-${RUN}@example.com`);
  await page.locator('[name="password"]').fill("password123");
  await page.locator('[name="password"]').press("Enter");
  await page.waitForFunction(() => localStorage.getItem("locodeck_token"));
  await page.goto(`${BASE}/#/projects`);
  await page.locator(".rail").waitFor();
  await page.waitForLoadState("networkidle");
  assert.deepEqual(await kept(page), ["en", null]);
  assert.equal(await languageOf(await page.evaluate(() => localStorage.getItem("locodeck_token"))), null);
  await s.close();
});

test("the language that somebody else left in a browser is not taken for the choice of an account", { skip: SKIP }, async () => {
  const { token } = await newAccount("after", "fr");
  const s = await open({ token }, "", "#/projects", { language: "fr", before: (page) => page.addInitScript(() => localStorage.setItem("locodeck_language", "vi")) });
  await s.page.locator('html[lang="vi"] .rail').waitFor();
  await s.page.waitForLoadState("networkidle");
  assert.equal(await languageOf(token), null);
  await s.close();
});

test("a choice before signing in goes to the account, and the account brings it to another browser", { skip: SKIP }, async () => {
  const { owner, slug } = await newWorld(null, { name: "language" });
  assert.equal(await languageOf(owner.token), null);
  // chosen in this browser while nobody was signed in
  const here = await open(owner, slug, "", { language: "en", before: (page) => page.addInitScript(() => {
    if (sessionStorage.getItem("began")) return;
    sessionStorage.setItem("began", "1");
    localStorage.setItem("locodeck_language", "vi");
    localStorage.setItem("locodeck_language_untold", "1");
  }) });
  await here.page.locator('html[lang="vi"] .rail').waitFor();
  assert.equal(await until(() => languageOf(owner.token), (language) => language === "vi"), "vi");
  assert.ok(await until(() => here.page.evaluate(() => localStorage.getItem("locodeck_language_untold")), (untold) => untold === null) === null);

  // an English browser takes the language of the account
  const there = await open(owner, slug, "", { language: "en" });
  await there.page.locator('html[lang="vi"] .rail').waitFor();
  await until(() => kept(there.page), ([, language]) => language === "vi");
  assert.deepEqual(await kept(there.page), ["vi", "vi"]);
  assert.equal(await there.page.locator(".rail").getByText("Cài đặt", { exact: true }).count(), 1);

  // and changes it in the account menu, on the page as it is
  await there.page.getByRole("button", { name: /^Tài khoản / }).click();
  await there.page.getByRole("menuitem", { name: /^Ngôn ngữ/ }).click();
  await there.page.getByRole("menuitem", { name: /English/ }).or(there.page.getByRole("menuitemradio", { name: /English/ })).click();
  await there.page.locator('html[lang="en"] .rail').waitFor();
  assert.equal(await there.page.locator(".rail").getByText("Settings", { exact: true }).count(), 1);
  assert.equal(await until(() => languageOf(owner.token), (language) => language === "en"), "en");
  await here.close();
  await there.close();
});

test("a text that is being written is kept when the language changes", { skip: SKIP }, async () => {
  const { owner, slug, texts } = await newWorld({ hi: { en: "Hello" } }, { name: "language-text" });
  const s = await open(owner, slug, "/translations?langs=vi", { language: "en" });
  const box = await s.write("hi", "vi");
  await box.locator("textarea").fill("Xin chào");
  await s.page.getByRole("button", { name: /^Account / }).click();
  await s.page.getByRole("menuitem", { name: /^Language/ }).click();
  await s.page.getByRole("menuitem", { name: /Tiếng Việt/ }).or(s.page.getByRole("menuitemradio", { name: /Tiếng Việt/ })).click();
  await s.page.locator('html[lang="vi"] .rail').waitFor();
  assert.equal((await until(() => texts("vi"), ({ hi }) => hi === "Xin chào")).hi, "Xin chào");
  await s.close();
});

test("without its texts the app says so, and nothing else breaks", { skip: SKIP }, async () => {
  const s = await open({ token: "" }, "", "#/login", { language: "vi", before: (page) => page.route("**/locales/**", (route) => route.abort()), mayFail: true });
  await s.page.getByText("locodeck did not load.").waitFor();
  await s.page.unrouteAll();
  await s.page.getByRole("link", { name: "Load it again" }).click();
  await s.page.locator('html[lang="vi"] .auth').waitFor();
  await s.close();

  // a language that cannot be read is English
  const t = await open({ token: "" }, "", "#/login", { language: "vi", before: (page) => page.route("**/locales/**/vi.json", (route) => route.abort()), mayFail: true });
  await t.page.locator(".auth").waitFor();
  assert.equal(await t.page.getByRole("button", { name: "Log in" }).count() > 0, true);
  await t.close();
});
