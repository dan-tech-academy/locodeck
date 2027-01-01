// Signing in without a password in a browser (public/js/views/auth.js, email-code.js, continue.js and
// sign-in.js), with the test server behind it and Google and GitHub as test/providers-stand-in.mjs
// plays them: their pages agree at once for `standIn.next`, or cancel. It needs Chromium through
// Playwright, which is no dependency of this repository: without it every test here is skipped.
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { d1 } from "./local-d1.mjs";
import { LOG, waitForEmails } from "./local-emails.mjs";
import { githubPerson, googlePerson, serveProviders, standIn } from "./providers-stand-in.mjs";

const BASE = process.env.LOCODECK_TEST_BASE;
const RUN = randomBytes(4).toString("hex");
const PASSWORD = "password123";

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
const SKIP = !browser ? "needs Playwright and its Chromium (npm install --no-save playwright && npx playwright install chromium)" : !LOG && "needs the test server and its log (run through npm test)";

let stop;
before(async () => {
  if (!SKIP) stop = await serveProviders();
});
after(async () => {
  await browser?.close();
  await stop?.();
});

const addressOf = (name) => `page-${name}-${RUN}@example.com`;

async function call(method, path, { token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
async function signUp(name) {
  const res = await call("POST", "/v1/auth/signup", { body: { email: addressOf(name), password: PASSWORD, name } });
  assert.equal(res.status, 201);
  return res.body;
}
const codeIn = (email) => /^\d{6}/.exec(email.subject)[0];

// A browser of its own at `hash`, signed in with `token` if there is one. `errors` is what went wrong
// in its scripts.
async function open(t, hash, { token, context: options = {} } = {}) {
  const context = await browser.newContext({ reducedMotion: "reduce", serviceWorkers: "block", ...options });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  if (token) {
    await page.goto(`${BASE}/robots.txt`);
    await page.evaluate((value) => localStorage.setItem("locodeck_token", value), token);
  }
  await page.goto(`${BASE}/${hash}`);
  return page;
}
const at = (page, hash) => page.waitForURL((url) => url.hash === hash);
const tokenOf = (page) => page.evaluate(() => localStorage.getItem("locodeck_token"));
const me = async (page) => (await call("GET", "/v1/me", { token: await tokenOf(page) })).body.user;
const typeCode = (page, code) => page.locator('input[name="code"]').pressSequentially(code);
const wrong = (code) => String((Number(code) + 1) % 1e6).padStart(6, "0");

test("someone new comes in with Google, and the address keeps nothing of the way there", { skip: SKIP }, async (t) => {
  const email = addressOf("google");
  standIn.next = { google: googlePerson("Gia", email) };
  const page = await open(t, "#/signup");
  const seen = [];
  page.on("framenavigated", (frame) => seen.push(frame.url()));
  const doors = page.locator("[data-door]");
  await doors.first().waitFor();
  assert.deepEqual(await doors.allInnerTexts(), ["Continue with Google", "Continue with GitHub"]);
  await doors.first().click();
  await at(page, "#/projects/new");
  assert.equal((await me(page)).email, email);
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  // the page with the answer was replaced, so going back does not meet it
  assert.ok(seen.some((url) => url.includes("#/continue?")));
  await page.goBack();
  assert.doesNotMatch(page.url(), /code=/);
});

test("cancelling at the provider leads back to the form", { skip: SKIP }, async (t) => {
  standIn.next = {};
  const page = await open(t, "#/login");
  await page.locator('[data-door="github"]').click();
  await at(page, "#/login");
  await page.locator('[data-door="github"]:enabled').waitFor();
  assert.equal(await tokenOf(page), null);
});

test("a page that asked for a sign-in gets the person back", { skip: SKIP }, async (t) => {
  standIn.next = { github: githubPerson(`dev-${RUN}`, addressOf("device")) };
  const page = await open(t, "#/device?code=BCDF-GHJK");
  await page.locator('[data-door="github"]').click();
  await at(page, "#/device?code=BCDF-GHJK");
  await page.waitForFunction(() => localStorage.getItem("locodeck_token"));
});

test("an answer from a provider that this browser did not ask for is not used", { skip: SKIP }, async (t) => {
  const page = await open(t, "#/login");
  const sent = [];
  page.on("request", (request) => sent.push(new URL(request.url()).pathname));
  await page.goto(`${BASE}/v1/auth/providers/google/callback?code=someone-elses&state=theirs`);
  await page.getByRole("heading", { name: "Start again." }).waitFor();
  assert.equal(new URL(page.url()).hash, "#/continue");
  assert.deepEqual(sent.filter((path) => path === "/v1/auth/providers/google"), []);
  assert.equal(await tokenOf(page), null);
});

test("an address that has an account logs in once, and the provider opens it from then on", { skip: SKIP }, async (t) => {
  const { user } = await signUp("join");
  standIn.next = { google: googlePerson("Join", user.email) };
  const page = await open(t, "#/login?next=%23%2Fteam");
  await page.locator('[data-door="google"]').click();
  await page.getByRole("heading", { name: "You’re here already." }).waitFor();
  assert.equal(await page.locator('input[name="email"]').inputValue(), user.email);
  // no provider opens it yet, and one that is offered would make another account
  await page.waitForLoadState("networkidle");
  assert.equal(await page.locator("[data-door]").count(), 0);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await at(page, "#/team");
  await page.getByText("Google connected").waitFor();

  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/#/login`);
  await page.reload();
  await page.locator('[data-door="google"]').click();
  await at(page, "#/projects");
  assert.equal((await me(page)).id, user.id);
});

test("the code that joins the two asks who made the account first, and goes on to the provider", { skip: SKIP }, async (t) => {
  const { user } = await signUp("join-code");
  standIn.next = { google: googlePerson("Join", user.email) };
  const page = await open(t, "#/login?next=%23%2Fteam");
  await page.locator('[data-door="google"]').click();
  await page.getByRole("heading", { name: "You’re here already." }).waitFor();
  await page.locator("[data-by]").click();
  await page.locator('button[type="submit"]').click();
  await typeCode(page, codeIn((await waitForEmails(user.email, 1))[0]));
  await page.getByRole("button", { name: "Yes, I did" }).click();
  await at(page, "#/team");
  await page.getByText("Google connected").waitFor();
  assert.equal((await me(page)).id, user.id);
});

test("connecting from an old session asks for a sign-in first, which ends the old one", { skip: SKIP }, async (t) => {
  const { user, token } = await signUp("old-session");
  d1(`UPDATE tokens SET signed_in_at = NULL WHERE user_id = '${user.id}'`);
  standIn.next = { github: githubPerson(`old-${RUN}`, addressOf("old-github")) };
  const page = await open(t, "#/sign-in", { token });
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  await page.getByRole("heading", { name: "Is it you?" }).waitFor();
  await page.waitForLoadState("networkidle");
  assert.equal(await page.locator("[data-door]").count(), 0);
  await page.getByRole("link", { name: "Not now" }).click();
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  assert.equal(await page.locator('input[name="email"]').inputValue(), user.email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.getByText(`old-${RUN}, since`).waitFor();
  assert.equal((await me(page)).id, user.id);
  assert.equal((await call("GET", "/v1/me", { token })).status, 401);

  // a session that got old while the page was open ends up there too
  await page.getByRole("button", { name: "Connect Google" }).waitFor();
  d1(`UPDATE tokens SET signed_in_at = NULL WHERE user_id = '${user.id}'`);
  standIn.next.google = googlePerson("Old", addressOf("old-google"));
  await page.getByRole("button", { name: "Connect Google" }).click();
  await page.getByRole("heading", { name: "Is it you?" }).waitFor();
  assert.equal(new URL(page.url()).hash, "#/connect/google");
  // GitHub opens the account by now, so it is offered, and leads back to where Google can be connected
  await page.locator('[data-door="github"]').click();
  await at(page, "#/sign-in");
  await page.getByRole("button", { name: "Connect Google" }).click();
  await page.getByText(/old-google.*, since/).waitFor();
  assert.equal((await me(page)).id, user.id);
});

test("a code that is slow to come still works after asking for another", { skip: SKIP }, async (t) => {
  const { user } = await signUp("slow");
  const page = await open(t, "#/login");
  await page.locator("[data-by]").click();
  await page.locator('input[name="email"]').fill(user.email);
  await page.locator('button[type="submit"]').click();
  await page.getByRole("button", { name: "Didn’t get it?" }).click();
  await page.locator('button[type="submit"]').click();
  // it is too soon for another, and the first one is on its way
  await page.getByText("A code was asked for a moment ago").waitFor();
  await typeCode(page, codeIn((await waitForEmails(user.email, 1))[0]));
  await page.getByRole("button", { name: "Yes, I did" }).click();
  await at(page, "#/projects");
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
});

test("a code by email makes an account, and the shapes fill as it is typed", { skip: SKIP }, async (t) => {
  const email = addressOf("code");
  const page = await open(t, "#/signup");
  await page.locator('input[name="name"]').fill("Cam");
  await page.locator("[data-by]").click();
  assert.equal(await page.locator('input[name="name"]').inputValue(), "Cam");
  assert.equal(await page.locator('input[name="password"]').count(), 0);
  await page.locator('input[name="email"]').fill(email);
  await page.locator('button[type="submit"]').click();
  await page.getByRole("heading", { name: "Check your email." }).waitFor();
  const code = codeIn((await waitForEmails(email, 1))[0]);

  await typeCode(page, code.slice(0, 3));
  assert.equal(await page.locator(".code6 .is-on").count(), 3);
  assert.equal((await page.locator(".code6").innerText()).replace(/\D/g, "").slice(-3), code.slice(0, 3));
  // a phone that dropped the page meanwhile comes back to the same step
  await page.reload();
  await page.getByRole("heading", { name: "Check your email." }).waitFor();
  await typeCode(page, wrong(code));
  await page.getByText("4 tries left").waitFor();
  assert.equal(await page.locator('input[name="code"]').inputValue(), "");
  await typeCode(page, code);
  await at(page, "#/projects/new");
  const user = await me(page);
  assert.deepEqual([user.email, user.name], [email, "Cam"]);
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
});

test("the first code into an account asks who made it, and can lock them out", { skip: SKIP }, async (t) => {
  const { user, token } = await signUp("squatted");
  const page = await open(t, "#/login");
  await page.locator("[data-by]").click();
  await page.locator('input[name="email"]').fill(user.email);
  await page.locator('button[type="submit"]').click();
  await page.getByRole("heading", { name: "Check your email." }).waitFor();
  await typeCode(page, codeIn((await waitForEmails(user.email, 1))[0]));
  await page.getByRole("heading", { name: "Did you make this account?" }).waitFor();
  await page.getByText("Has a password").waitFor();
  await page.getByRole("button", { name: "No, lock them out" }).click();
  await at(page, "#/projects");
  assert.equal((await me(page)).id, user.id);
  assert.equal((await call("GET", "/v1/me", { token })).status, 401);
  assert.equal((await call("POST", "/v1/auth/login", { body: { email: user.email, password: PASSWORD } })).status, 401);
});

test("the sign-in page connects and disconnects, and says who already has the account", { skip: SKIP }, async (t) => {
  const { user, token } = await signUp("ways");
  const taken = githubPerson(`taken-${RUN}`, addressOf("taken"));
  standIn.next = { github: taken };
  const other = await open(t, "#/login");
  await other.locator('[data-door="github"]').click();
  await at(other, "#/projects/new");

  const page = await open(t, "#/projects", { token });
  await page.locator(".rail__me").click();
  await page.getByRole("menuitem", { name: "Sign-in" }).click();
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  await page.getByText("This GitHub account already opens another locodeck account.").waitFor();
  await page.getByRole("link", { name: "Back" }).click();

  standIn.next = { github: githubPerson(`mine-${RUN}`, addressOf("mine")) };
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  await page.getByText(`mine-${RUN}, since`).waitFor();
  const off = page.getByRole("button", { name: /Disconnect GitHub/ });
  await off.click();
  await page.waitForTimeout(400);
  await off.click();
  await page.getByRole("button", { name: "Connect GitHub" }).waitFor();
  assert.deepEqual((await call("GET", "/v1/auth/methods", { token })).body.providers, []);

  await page.getByRole("button", { name: "Change your password" }).click();
  await page.getByText("Check your email").first().waitFor();
  assert.match((await waitForEmails(user.email, 1))[0].text, /#\/reset\?token=/);
});

// presses Delete, and again when it asks
async function pressDelete(page) {
  const button = page.locator('button[form="delete-form"]');
  if (!(await button.evaluate((b) => b.classList.contains("is-armed")))) await button.click();
  await page.waitForTimeout(400);
  await button.click();
  await page.getByText("Your account is gone").waitFor();
}

test("an account without a password is deleted with a code from its email", { skip: SKIP }, async (t) => {
  const email = addressOf("gone");
  standIn.next = { google: googlePerson("Go", email) };
  const page = await open(t, "#/login");
  await page.locator('[data-door="google"]').click();
  await at(page, "#/projects/new");
  const token = await tokenOf(page);
  await page.goto(`${BASE}/#/delete-account`);
  await page.getByRole("button", { name: "Email me a code" }).click();
  const code = codeIn((await waitForEmails(email, 1))[0]);
  assert.equal(await page.locator('input[name="password"]').count(), 0);
  await typeCode(page, code);
  // the sixth digit does nothing by itself, so Enter after it asks, and deletes nothing yet
  await page.waitForTimeout(400);
  assert.equal(await page.locator('button[form="delete-form"].is-armed').count(), 0);
  await page.keyboard.press("Enter");
  await page.locator('button[form="delete-form"].is-armed').waitFor();
  assert.equal((await call("GET", "/v1/me", { token })).status, 200);
  await pressDelete(page);
  assert.equal((await call("GET", "/v1/me", { token })).status, 401);
});

test("where no email goes out, Google confirms the deletion", { skip: SKIP }, async (t) => {
  const email = addressOf("gone-too");
  standIn.next = { google: googlePerson("Go", email) };
  const page = await open(t, "#/login");
  await page.locator('[data-door="google"]').click();
  await at(page, "#/projects/new");
  const token = await tokenOf(page);
  const { body: ways } = await call("GET", "/v1/auth/methods", { token });
  await page.route("**/v1/auth/methods", (route) => route.fulfill({ json: { ...ways, email_code: false } }));
  // this server does send email, so it is played here; test/account-billing.test.mjs has one that does not
  const sent = [];
  await page.route("**/v1/me", (route) => {
    if (route.request().method() !== "DELETE") return route.continue();
    sent.push(route.request().postDataJSON());
    if (sent.length > 1) return route.fulfill({ json: { ok: true } });
    const message = "That Google account is not connected to this one";
    return route.fulfill({ status: 403, json: { error: { code: "forbidden", message, details: { field: "provider" } } } });
  });
  await page.goto(`${BASE}/#/delete-account`);
  await page.getByRole("button", { name: "Confirm with Google" }).waitFor();
  assert.equal(await page.locator('button[form="delete-form"]').isVisible(), false);

  // an answer that confirms nothing is spent
  await page.getByRole("button", { name: "Confirm with Google" }).click();
  await page.getByText("Confirmed with Google").waitFor();
  const button = page.locator('button[form="delete-form"]');
  await button.click();
  await page.waitForTimeout(400);
  await button.click();
  await page.getByText("That Google account is not connected to this one").waitFor();

  await page.getByRole("button", { name: "Confirm with Google" }).click();
  await page.getByText("Confirmed with Google").waitFor();
  await pressDelete(page);
  assert.deepEqual(sent.map((body) => [body.provider, Object.keys(body).sort().join()]), Array(2).fill(["google", "code,code_verifier,provider"]));
  assert.notEqual(sent[0].code, sent[1].code);
});

// ---------- the box for news on the sign-up form ----------

const SETTINGS = "/v1/notifications/settings";
const NEWS = { email: { news: true } };
const newsBox = (page) => page.getByRole("checkbox", { name: "Send me news and offers from locodeck" });
const tick = (page) => page.locator("[data-news]").click();
// what the page asks to change in the notification settings from now on
function settingsSent(page) {
  const sent = [];
  page.on("request", (r) => r.method() === "PATCH" && new URL(r.url()).pathname === SETTINGS && sent.push(r.postDataJSON()));
  return sent;
}
const getsNews = async (token) => (await call("GET", SETTINGS, { token })).body.email.news;
// no page waits until it is stored
async function waitForNews(token) {
  for (let i = 0; i < 50 && !(await getsNews(token)); i++) await new Promise((go) => setTimeout(go, 100));
  return getsNews(token);
}

test("the sign-up form has an empty box for news, for a finger and the keyboard, and the log-in has none", { skip: SKIP }, async (t) => {
  const page = await open(t, "#/signup", { context: { viewport: { width: 360, height: 780 } } });
  await newsBox(page).waitFor();
  assert.equal(await newsBox(page).isChecked(), false);
  assert.equal(await newsBox(page).evaluate((box) => `${box.localName} ${box.type}`), "input checkbox");
  const { height } = await page.locator("[data-news]").boundingBox();
  assert.ok(height >= 44, `${height} px`);
  await page.locator("[data-by]").focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  assert.equal(await newsBox(page).isChecked(), true);

  await page.getByRole("link", { name: "Log in" }).click();
  await page.locator("[data-forgot]").waitFor();
  assert.equal(await page.locator("[data-news]").count(), 0);

  // an instance that writes to nobody who is new does not ask either
  await page.route("**/v1/auth/config", async (route) => {
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...(await response.json()), guide_emails: false } });
  });
  await page.goto(`${BASE}/#/signup`);
  await page.reload();
  await page.locator("[data-by]").waitFor();
  assert.equal(await page.locator("[data-news]").isVisible(), false);
});

// Each way in from the sign-up form, where the box may be ticked by then.
const WAYS_IN = {
  async password(page, email) {
    await page.locator('input[name="email"]').fill(email);
    await page.locator('input[name="password"]').fill(PASSWORD);
    await page.locator('button[type="submit"]').click();
  },
  async code(page, email) {
    await page.locator("[data-by]").click();
    await page.locator('input[name="email"]').fill(email);
    await page.locator('button[type="submit"]').click();
    const [sent] = await waitForEmails(email, 1);
    await page.getByRole("heading", { name: "Check your email." }).waitFor();
    // a phone dropped the page while the email was read
    await page.reload();
    await typeCode(page, codeIn(sent));
  },
  async google(page, email) {
    standIn.next = { google: googlePerson("Nia", email) };
    await page.locator('[data-door="google"]').click();
  },
  async github(page, email) {
    standIn.next = { github: githubPerson(`nia-${randomBytes(3).toString("hex")}`, email) };
    await page.locator('[data-door="github"]').click();
  },
};
for (const [way, goIn] of Object.entries(WAYS_IN)) {
  test(`who signs up with ${way} gets news if they ticked the box, and only then`, { skip: SKIP }, async (t) => {
    for (const ticked of [true, false]) {
      const email = addressOf(`news-${way}-${ticked}`);
      const page = await open(t, "#/signup");
      const sent = settingsSent(page);
      await newsBox(page).waitFor();
      if (ticked) await tick(page);
      await goIn(page, email);
      await at(page, "#/projects/new");
      await page.waitForLoadState("networkidle");
      const token = await tokenOf(page);
      if (ticked) await waitForNews(token);
      assert.deepEqual(sent, ticked ? [NEWS] : []);
      assert.equal(await getsNews(token), ticked);
      assert.equal((await me(page)).email, email);
      assert.equal(await page.evaluate(() => sessionStorage.length), 0);
    }
  });
}

test("the box keeps its tick between password and code and after a sign-up that failed", { skip: SKIP }, async (t) => {
  const { user } = await signUp("news-taken");
  const page = await open(t, "#/signup");
  const sent = settingsSent(page);
  await newsBox(page).waitFor();
  await tick(page);
  for (const other of ["Use a password", "Use a code instead"]) {
    await page.locator("[data-by]").click();
    await page.getByRole("button", { name: other }).waitFor();
    assert.equal(await newsBox(page).isChecked(), true);
  }
  await WAYS_IN.password(page, user.email);
  await page.getByText("This email has an account. Log in instead.").waitFor();
  assert.equal(await newsBox(page).isChecked(), true);

  // the log-in has no such box, so the account that is there already stays as it is
  await page.getByRole("link", { name: "Log in" }).click();
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await at(page, "#/projects");
  await page.waitForLoadState("networkidle");
  assert.deepEqual(sent, []);
  assert.equal(await getsNews(await tokenOf(page)), false);
});

test("a tick that is taken back counts no more, also for a code that was asked for with it", { skip: SKIP }, async (t) => {
  const email = addressOf("news-back");
  const page = await open(t, "#/signup");
  const sent = settingsSent(page);
  await newsBox(page).waitFor();
  await tick(page);
  await page.locator("[data-by]").click();
  await page.locator('input[name="email"]').fill(email);
  await page.locator('button[type="submit"]').click();
  await page.getByRole("button", { name: "Didn’t get it?" }).click();
  await newsBox(page).waitFor();
  assert.equal(await newsBox(page).isChecked(), true);
  await tick(page);
  assert.equal(await newsBox(page).isChecked(), false);
  await page.reload();
  await typeCode(page, codeIn((await waitForEmails(email, 1))[0]));
  await at(page, "#/projects/new");
  await page.waitForLoadState("networkidle");
  assert.deepEqual(sent, []);
});

test("a tick for one address does not count for the code of another", { skip: SKIP }, async (t) => {
  const [ana, ben] = [addressOf("news-ana"), addressOf("news-ben")];
  const page = await open(t, "#/signup");
  const sent = settingsSent(page);
  await newsBox(page).waitFor();
  await page.locator("[data-by]").click();
  await page.locator('input[name="email"]').fill(ana);
  await page.locator('button[type="submit"]').click();
  await page.getByRole("button", { name: "Didn’t get it?" }).click();
  await page.locator('input[name="email"]').fill(ben);
  await tick(page);
  await page.reload();
  // it waits for the code of the first address, and going back shows that one, with an empty box
  await page.getByRole("button", { name: "Didn’t get it?" }).click();
  await newsBox(page).waitFor();
  assert.deepEqual([await page.locator('input[name="email"]').inputValue(), await newsBox(page).isChecked()], [ana, false]);
  // the same address in other letters is the same one
  await page.locator('input[name="email"]').fill(ana.toUpperCase());
  await tick(page);
  await page.reload();
  await page.getByRole("button", { name: "Didn’t get it?" }).click();
  await newsBox(page).waitFor();
  assert.equal(await newsBox(page).isChecked(), true);
  await tick(page);
  await page.reload();
  await typeCode(page, codeIn((await waitForEmails(ana, 1))[0]));
  await at(page, "#/projects/new");
  await page.waitForLoadState("networkidle");
  assert.deepEqual(sent, []);
});

test("an account that is there already gets news when its person asks, and else keeps what it has", { skip: SKIP }, async (t) => {
  // Google joins the account of the address after a log-in, and the page is left right after that
  const { user } = await signUp("news-join");
  standIn.next = { google: googlePerson("Join", user.email) };
  const page = await open(t, "#/signup");
  const sent = settingsSent(page);
  await newsBox(page).waitFor();
  await tick(page);
  await page.locator('[data-door="google"]').click();
  await page.getByRole("heading", { name: "You’re here already." }).waitFor();
  assert.equal(await page.locator("[data-news]").count(), 0);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.getByText("Google connected").waitFor();
  const token = await tokenOf(page);
  assert.equal(await waitForNews(token), true);
  assert.deepEqual(sent, [NEWS]);

  // in again from the sign-up form, with the box left empty
  const again = await open(t, "#/signup");
  const sentAgain = settingsSent(again);
  await newsBox(again).waitFor();
  await again.locator('[data-door="google"]').click();
  await at(again, "#/projects");
  await again.waitForLoadState("networkidle");
  assert.deepEqual(sentAgain, []);
  assert.equal(await getsNews(token), true);
});

test("a tick goes with its address to the log-in, and no further", { skip: SKIP }, async (t) => {
  // from the sign-up form to "You're here already" for the account of `email`
  const joining = async (email) => {
    standIn.next = { google: googlePerson("Go", email) };
    const page = await open(t, "#/signup");
    const sent = settingsSent(page);
    await newsBox(page).waitFor();
    await tick(page);
    await page.locator('[data-door="google"]').click();
    await page.getByRole("heading", { name: "You’re here already." }).waitFor();
    return { page, sent };
  };
  const [{ user }, { user: other }] = [await signUp("news-mine"), await signUp("news-other")];
  d1(`UPDATE users SET email_confirmed_at = created_at WHERE id = '${user.id}'`);

  // whoever logs in to another account there ticked nothing for that one
  const a = await joining(user.email);
  await a.page.locator('input[name="email"]').fill(other.email);
  await a.page.locator('input[name="password"]').fill(PASSWORD);
  await a.page.locator('button[type="submit"]').click();
  await at(a.page, "#/sign-in");
  await a.page.waitForLoadState("networkidle");
  assert.equal((await me(a.page)).email, other.email);
  assert.deepEqual(a.sent, []);

  // with a code, for which a phone may load the page anew
  const b = await joining(user.email);
  await b.page.locator("[data-by]").click();
  await b.page.locator('button[type="submit"]').click();
  const [sent] = await waitForEmails(user.email, 1);
  await b.page.getByRole("heading", { name: "Check your email." }).waitFor();
  await b.page.goto(`${BASE}/#/login`);
  await b.page.reload();
  await typeCode(b.page, codeIn(sent));
  await at(b.page, "#/projects");
  assert.equal(await waitForNews(await tokenOf(b.page)), true);
  assert.deepEqual(b.sent, [NEWS]);

  // the next person at the same form finds the box empty
  const page = await open(t, "#/signup");
  await newsBox(page).waitFor();
  await tick(page);
  await page.getByRole("link", { name: "Log in" }).click();
  await page.locator("[data-forgot]").waitFor();
  await page.getByRole("link", { name: "New here" }).click();
  await newsBox(page).waitFor();
  assert.equal(await newsBox(page).isChecked(), false);
});

test("a sign-up waits for no answer about news, and does not fail with it", { skip: SKIP }, async (t) => {
  const answers = {
    never: [() => {}, 1],
    // tried once more, and then left
    broken: [(route) => route.fulfill({ status: 500, json: { error: { code: "internal", message: "Something broke." } } }), 2],
  };
  for (const [name, [answer, times]] of Object.entries(answers)) {
    const page = await open(t, "#/signup");
    await page.route(`**${SETTINGS}`, (route) => (route.request().method() === "PATCH" ? answer(route) : route.continue()));
    const sent = settingsSent(page);
    await newsBox(page).waitFor();
    await tick(page);
    await WAYS_IN.password(page, addressOf(`news-${name}`));
    await at(page, "#/projects/new");
    await page.getByRole("heading", { level: 1 }).waitFor();
    if (times > 1) await page.waitForLoadState("networkidle");
    assert.deepEqual(sent, Array(times).fill(NEWS), name);
    assert.equal(await page.locator(".toast").count(), 0, name);
  }
});
