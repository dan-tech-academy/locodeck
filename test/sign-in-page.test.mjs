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
