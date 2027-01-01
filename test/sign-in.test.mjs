// Signing in without a password (worker/login-code.ts, worker/identities.ts, worker/providers.ts), end to
// end against the local server: codes read from the emails wrangler dev writes to files, and Google and
// GitHub as test/providers-stand-in.mjs plays them. An instance that has GitHub but sends no email is in
// test/account-billing.test.mjs, and the pages are in test/sign-in-page.test.mjs.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { STATE, d1 } from "./local-d1.mjs";
import { LOG, emailsTo, waitForEmails } from "./local-emails.mjs";
import { CLIENTS, codeFor, githubPerson, googlePerson, newVerifier, serveProviders, standIn } from "./providers-stand-in.mjs";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const SKIP = (!STATE || !LOG) && "needs the local test database and the server's log (run through npm test)";
const RUN = randomBytes(4).toString("hex");
const PASSWORD = "password123";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

let stop;
before(async () => {
  if (!SKIP) stop = await serveProviders();
});
after(() => stop?.());

async function call(method, path, { token, body, ip } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(ip ? { "cf-connecting-ip": ip } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
}
const get = (path, token) => call("GET", path, { token });
const post = (path, body, token) => call("POST", path, { body, token });

function expectStatus(res, status, what = "") {
  assert.equal(res.status, status, `${what} ${JSON.stringify(res.body)}`.trim());
  return res.body;
}
function expectError(res, status, code, what = "") {
  expectStatus(res, status, what);
  assert.equal(res.body.error.code, code, what);
  return res.body.error;
}

const addressOf = (name) => `sign-in-${name}-${RUN}@example.com`;
const SETTINGS = "/v1/notifications/settings";
const wantNews = (token) => call("PATCH", SETTINGS, { token, body: { email: { news: true } } });
const getsNews = async (token) => expectStatus(await get(SETTINGS, token), 200).email.news;
const works = async (token) => (await get("/v1/me", token)).status === 200;

async function passwordUser(name) {
  const email = addressOf(name);
  const { user, token } = expectStatus(await post("/v1/auth/signup", { email, password: PASSWORD, name }), 201, "sign-up");
  return { ...user, token };
}
const logIn = (email, password = PASSWORD) => post("/v1/auth/login", { email, password });

// ---------- codes ----------

// Every request for a code comes from a network of its own, unless a test is about the limits.
let host = 0;
// (a group starts with a letter, since addresses are counted without their leading zeros)
const network = () => `2001:db8:a${RUN.slice(0, 3)}:${(++host).toString(16)}::1`;
const askCode = (email, fields = {}, ip = network()) => call("POST", "/v1/auth/code", { body: { email, ...fields }, ip });
const verify = (request, code, fields = {}) => post("/v1/auth/code/verify", { request, code, ...fields });

// Asks for a code and reads it from the newest email.
async function newCode(email, fields = {}) {
  const before = emailsTo(email).length;
  const { request } = expectStatus(await askCode(email, fields), 200, "code");
  const code = /^(\d{6}) is your locodeck code$/.exec((await waitForEmails(email, before + 1)).at(-1).subject)[1];
  return { request, code };
}
const otherThan = (code) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

test("asking for a code answers the same for every address, and only an account's gets one", { skip: SKIP }, async () => {
  assert.equal(expectStatus(await get("/v1/auth/config"), 200).email_code, true);
  const user = await passwordUser("coded");
  const stranger = addressOf("stranger");
  const nobody = expectStatus(await askCode(stranger), 200);
  // however the address is typed
  const known = expectStatus(await askCode(`  ${user.email.toUpperCase()} `), 200);
  for (const answer of [nobody, known]) {
    assert.deepEqual(Object.keys(answer), ["request", "expires_in"]);
    assert.match(answer.request, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(answer.expires_in, 600);
  }
  const [email, ...more] = await waitForEmails(user.email, 1);
  assert.equal(more.length, 0);
  assert.equal(email.from, '"locodeck" <no-reply@locodeck.example.com>');
  const code = /^(\d{6}) is your locodeck code$/.exec(email.subject)[1];
  assert.ok(email.text.includes(code) && email.html.includes(code));
  // the name is whatever whoever signed up typed, so it stays out of the email
  assert.ok(!`${email.text}${email.html}`.includes("coded"));
  assert.equal(emailsTo(stranger).length, 0);

  // only hashes are stored, and the code's holds the request
  const [row] = d1(`SELECT * FROM login_codes WHERE request_hash = '${sha256(known.request)}'`);
  assert.equal(row.code_hash, sha256(`${known.request}:${code}`));
  assert.equal(Date.parse(row.expires_at) - Date.parse(row.created_at), 600_000);
  assert.ok(row.sent_at);

  // a code that never went out opens nothing, not even when it is guessed, and says no more than that
  d1(`UPDATE login_codes SET code_hash = '${sha256(`${nobody.request}:123456`)}' WHERE request_hash = '${sha256(nobody.request)}'`);
  const guess = expectError(await verify(nobody.request, "123456"), 403, "wrong_code");
  const wrong = expectError(await verify(known.request, otherThan(code)), 403, "wrong_code");
  assert.deepEqual(guess, wrong);

  for (const body of [{}, { email: "" }, { email: "not-an-address" }, { email: 5 }]) {
    assert.equal(expectError(await post("/v1/auth/code", body), 400, "validation").details.field, "email");
  }
  assert.equal(expectError(await post("/v1/auth/code", { email: stranger, signup: "yes" }), 400, "validation").details.field, "signup");
});

test("the first code asks about the other ways in; keeping them keeps the password", { skip: SKIP }, async () => {
  const user = await passwordUser("keeper");
  expectStatus(await wantNews(user.token), 200);
  const { request, code } = await newCode(user.email);
  const question = expectError(await verify(request, code), 409, "confirm_access");
  assert.equal(question.details.password, true);
  assert.deepEqual(question.details.providers, []);
  assert.equal(expectError(await verify(request, code, { other_access: "maybe" }), 400, "validation").details.field, "other_access");
  // asking uses up neither the code nor its tries, however often
  for (let i = 0; i < 6; i++) expectError(await verify(request, code), 409, "confirm_access");

  // typed with a space, as people copy it
  const session = expectStatus(await verify(request, `${code.slice(0, 3)} ${code.slice(3)}`, { other_access: "keep" }), 200);
  assert.deepEqual(session.user, { id: user.id, email: user.email, name: "keeper" });
  assert.equal(session.created, false);
  assert.ok((await works(session.token)) && (await works(user.token)));
  expectStatus(await logIn(user.email), 200, "the password stays");
  assert.equal(await getsNews(session.token), true, "and so does what its person asked for");
  expectError(await verify(request, code, { other_access: "keep" }), 410, "expired", "a code works once");

  // from now on the address is proved
  const next = await newCode(user.email);
  expectStatus(await verify(next.request, next.code), 200);
});

test("someone who waited in an account with another person's address is out once that person comes", { skip: SKIP }, async () => {
  // the attacker knows the address, makes the account first, and connects a GitHub account of their own
  const squatter = await passwordUser("victim");
  const mallory = githubPerson("mallory", addressOf("mallory"));
  const verifier = newVerifier();
  expectStatus(await post("/v1/auth/methods/github", grant("github", mallory, verifier), squatter.token), 200);
  const script = expectStatus(await post("/v1/auth/tokens", { name: "script" }, squatter.token), 201).token;
  expectStatus(await wantNews(squatter.token), 200);

  // the owner of the address comes with Google, which joins nothing
  const google = googlePerson("Victim", squatter.email);
  const refused = expectError(await signIn("google", google), 409, "account_exists");
  assert.deepEqual(refused.details, { provider: "google", email: squatter.email, open: ["github"] });
  assert.equal(d1(`SELECT COUNT(*) AS n FROM identities WHERE subject = '${google.sub}'`)[0].n, 0);

  // and then with a code, says the rest is not theirs, and is alone in the account
  const { request, code } = await newCode(squatter.email);
  const { details } = expectError(await verify(request, code), 409, "confirm_access");
  assert.equal(details.password, true);
  assert.deepEqual(details.providers.map((p) => [p.provider, p.label]), [["github", "mallory"]]);
  const { token } = expectStatus(await verify(request, code, { other_access: "end" }), 200);
  assert.ok(await works(token));
  for (const old of [squatter.token, script]) assert.equal(await works(old), false);
  expectError(await logIn(squatter.email), 401, "unauthorized");
  assert.equal(await getsNews(token), false, "nobody gets news that somebody else asked for");
  assert.equal(expectStatus(await signIn("github", mallory), 200).created, true, "GitHub now makes an account of its own");
  const methods = expectStatus(await get("/v1/auth/methods", token), 200);
  assert.deepEqual(methods, { email: squatter.email, password: false, email_code: true, providers: [], can_connect: true });
  // no password is no password that could be guessed
  for (const password of [" ", "$$$", "pbkdf2$1$$"]) expectError(await logIn(squatter.email, password), 401, "unauthorized");
});

test("a code has five tries, also when they come at once", { skip: SKIP }, async () => {
  const user = await passwordUser("guessed");
  const slow = await newCode(user.email);
  for (let left = 4; left > 0; left--) {
    assert.deepEqual(expectError(await verify(slow.request, otherThan(slow.code)), 403, "wrong_code").details, { field: "code", left });
  }
  expectError(await verify(slow.request, otherThan(slow.code)), 410, "expired");
  expectError(await verify(slow.request, slow.code), 410, "expired", "the right code comes too late");

  const fast = await newCode(user.email);
  const tries = await Promise.all(Array.from({ length: 12 }, () => verify(fast.request, otherThan(fast.code))));
  assert.equal(tries.filter((t) => t.status === 403).length, 4);
  assert.equal(tries.filter((t) => t.status === 410).length, 8);
  expectError(await verify(fast.request, fast.code), 410, "expired");

  for (const code of ["", "12345", "1234567", "abcdef", 123456, undefined]) {
    assert.equal(expectError(await verify(fast.request, code), 400, "validation").details.field, "code");
  }
});

test("a code works only with the request it was sent for, for ten minutes, and once", { skip: SKIP }, async () => {
  const user = await passwordUser("bound");
  const mine = await newCode(user.email);
  // someone else asks for the same address, and reads the code off the owner's screen
  const { request: theirs } = expectStatus(await askCode(user.email), 200);
  expectError(await verify(theirs, mine.code), 403, "wrong_code");
  expectError(await verify("A".repeat(43), mine.code), 410, "expired");
  const both = await Promise.all([1, 2].map(() => verify(mine.request, mine.code, { other_access: "keep" })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 410]);

  const late = await newCode(user.email);
  d1(`UPDATE login_codes SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 seconds') WHERE request_hash = '${sha256(late.request)}'`);
  expectError(await verify(late.request, late.code), 410, "expired");
});

test("signing up with a code makes an account without a password, and one that exists is opened", { skip: SKIP }, async () => {
  const email = addressOf("fresh");
  const { request, code } = await newCode(email, { signup: true, name: "Fresh Person" });
  assert.equal(d1(`SELECT COUNT(*) AS n FROM users WHERE email = '${email}'`)[0].n, 0, "nothing is made before the code");
  const both = await Promise.all([1, 2].map(() => verify(request, code)));
  const made = both.find((r) => r.status === 200);
  assert.equal(both.filter((r) => r.status === 200).length, 1, JSON.stringify(both.map((r) => r.body)));
  assert.equal(made.body.created, true);
  assert.deepEqual({ email: made.body.user.email, name: made.body.user.name }, { email, name: "Fresh Person" });
  assert.ok(await works(made.body.token));
  assert.deepEqual(expectStatus(await get("/v1/auth/methods", made.body.token), 200), { email, password: false, email_code: true, providers: [], can_connect: true });

  // again, as if new: the same account, and no question, since the first code proved the address
  const again = await newCode(email, { signup: true, name: "Someone Else" });
  const session = expectStatus(await verify(again.request, again.code), 200);
  assert.equal(session.created, false);
  assert.deepEqual(session.user, made.body.user);

  // without a name it is taken from the address
  const plain = await newCode(addressOf("plain"), { signup: true });
  assert.equal(expectStatus(await verify(plain.request, plain.code), 200).user.name, `sign-in-plain-${RUN}`);
});

test("an account made with the address meanwhile is not opened without asking", { skip: SKIP }, async () => {
  const { request, code } = await newCode(addressOf("overtaken"), { signup: true });
  await passwordUser("overtaken");
  expectError(await verify(request, code), 409, "confirm_access");
  assert.equal(expectStatus(await verify(request, code, { other_access: "end" }), 200).created, false);
  expectError(await logIn(addressOf("overtaken")), 401, "unauthorized");
});

test("codes are limited per asker, per address, per network and for the instance", { skip: SKIP }, async () => {
  const user = await passwordUser("limited");
  const [here, elsewhere] = [network(), network()];
  expectStatus(await askCode(user.email, {}, here), 200);
  const soon = await askCode(user.email, {}, here);
  const { details } = expectError(soon, 429, "rate_limited");
  assert.ok(details.retry_after > 0 && details.retry_after <= 30);
  assert.equal(soon.headers.get("retry-after"), String(details.retry_after));
  // which keeps nobody else from getting one
  expectStatus(await askCode(user.email, {}, elsewhere), 200);
  // an address without an account answers the same
  const nobody = addressOf("limited-nobody");
  expectStatus(await askCode(nobody, {}, here), 200);
  expectError(await askCode(nobody, {}, here), 429, "rate_limited");

  const hashOf = (ip) => sha256(`network:${ip.replace("::1", "::/64")}`);
  assert.equal(d1(`SELECT COUNT(*) AS n FROM login_codes WHERE network = '${hashOf(here)}'`)[0].n, 2);
  let n = 0;
  const earlier = (count, { email, ip = null, sent = false, signup = false }) =>
    d1(
      `INSERT INTO login_codes (request_hash, email, code_hash, signup_name, network, created_at, expires_at, sent_at) VALUES ${Array.from(
        { length: count },
        () => `('limit-${RUN}-${++n}', '${email}', '', ${signup ? "'New'" : "NULL"}, ${ip ? `'${hashOf(ip)}'` : "NULL"}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 hours'), '', ${sent ? "strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 hours')" : "NULL"})`,
      ).join(", ")}`,
    );
  const refused = async (email, ip, what) => assert.equal(expectError(await askCode(email, {}, ip), 429, "rate_limited", what).details.retry_after, 3600, what);

  const asker = network();
  earlier(9, { email: addressOf("ten"), ip: asker });
  expectStatus(await askCode(addressOf("ten"), {}, asker), 200, "the tenth");
  d1(`UPDATE login_codes SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hours') WHERE email = '${addressOf("ten")}'`);
  await refused(addressOf("ten"), asker, "the eleventh");
  expectStatus(await askCode(addressOf("ten"), {}, network()), 200, "from elsewhere");

  earlier(30, { email: addressOf("mailbox") });
  await refused(addressOf("mailbox"), network(), "a mailbox gets 30");
  const busy = network();
  earlier(20, { email: addressOf("many"), ip: busy });
  await refused(addressOf("one-more"), busy, "a network gets 20");

  // sign-ups leave half of the instance's emails to people who have an account, also when they race
  const already = d1("SELECT COUNT(signup_name) AS n FROM login_codes WHERE sent_at IS NOT NULL")[0].n;
  earlier(99 - already, { email: addressOf("instance"), sent: true, signup: true });
  const racing = [1, 2, 3, 4].map((i) => addressOf(`racing-${i}`));
  await Promise.all(racing.map((email) => askCode(email, { signup: true })));
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(racing.flatMap((email) => emailsTo(email)).length, 1);
  expectError(await askCode(addressOf("newcomer"), { signup: true }), 429, "quota_exceeded");
  expectStatus(await askCode(addressOf("anyone")), 200);
  earlier(100, { email: addressOf("instance"), sent: true });
  const full = expectError(await askCode(addressOf("anyone")), 429, "quota_exceeded");
  assert.match(full.message, /all the codes it may today/);
  d1(`DELETE FROM login_codes WHERE request_hash LIKE 'limit-${RUN}-%'`);
  expectStatus(await askCode(addressOf("anyone")), 200);
});

test("codes older than a day are removed by the hourly cleanup", { skip: SKIP }, async () => {
  const { request } = expectStatus(await askCode(addressOf("old")), 200);
  const { request: recent } = expectStatus(await askCode(addressOf("recent")), 200);
  d1(`UPDATE login_codes SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-25 hours') WHERE request_hash = '${sha256(request)}'`);
  assert.equal((await fetch(`${BASE}/__scheduled`)).status, 200);
  const left = d1(`SELECT request_hash FROM login_codes WHERE request_hash IN ('${sha256(request)}', '${sha256(recent)}')`);
  assert.deepEqual(left.map((r) => r.request_hash), [sha256(recent)]);
});

// ---------- Google and GitHub ----------

const callback = (provider) => `${new URL(BASE).origin}/v1/auth/providers/${provider}/callback`;
// What the page sends once `person` came back from the provider.
const grant = (provider, person, verifier = newVerifier()) => ({
  code: codeFor(provider, person, { verifier, redirectUri: callback(provider) }),
  code_verifier: verifier,
});
const signIn = (provider, person) => post(`/v1/auth/providers/${provider}`, grant(provider, person));

test("the config says where Google and GitHub start, and the callback passes only the answer on", { skip: SKIP }, async () => {
  const { providers } = expectStatus(await get("/v1/auth/config"), 200);
  assert.deepEqual(providers.map((p) => [p.id, p.name]), [["google", "Google"], ["github", "GitHub"]]);
  const [google, github] = providers.map((p) => Object.fromEntries(new URL(p.authorize_url).searchParams));
  assert.deepEqual(google, { client_id: CLIENTS.google.id, redirect_uri: callback("google"), response_type: "code", scope: "openid email profile", prompt: "select_account" });
  assert.deepEqual(github, { client_id: CLIENTS.github.id, redirect_uri: callback("github"), response_type: "code", scope: "user:email", prompt: "select_account" });
  assert.ok(!JSON.stringify(providers).includes("secret"));

  const visit = (query) => fetch(`${callback("google")}?${query}`, { redirect: "manual" });
  const back = await visit("code=a%2Fb%26x&state=s1&scope=openid&authuser=0&next=https://evil.example");
  assert.equal(back.status, 302);
  assert.equal(back.headers.get("location"), "/#/continue?provider=google&code=a%2Fb%26x&state=s1");
  assert.equal(back.headers.get("cache-control"), "no-store");
  assert.equal(back.headers.get("referrer-policy"), "no-referrer");
  assert.equal((await visit("error=access_denied&state=s1")).headers.get("location"), "/#/continue?provider=google&state=s1&error=access_denied");
  assert.equal((await fetch(callback("gitlab"), { redirect: "manual" })).status, 404);
});

test("Google makes an account once, knows the person by their id, and follows a new address", { skip: SKIP }, async () => {
  const person = googlePerson("Gia Google", `Sign-In-Gia-${RUN}@Example.com`);
  const made = expectStatus(await signIn("google", person), 200);
  assert.equal(made.created, true);
  assert.deepEqual({ email: made.user.email, name: made.user.name }, { email: addressOf("gia"), name: "Gia Google" });
  assert.deepEqual(expectStatus(await get("/v1/me", made.token), 200).user.id, made.user.id);

  // the address at Google changed: still the same person, and the account keeps its own address
  const moved = { ...person, email: addressOf("gia-new"), email_verified: false };
  const again = expectStatus(await signIn("google", moved), 200);
  assert.deepEqual({ user: again.user, created: again.created }, { user: made.user, created: false });
  const { providers, password } = expectStatus(await get("/v1/auth/methods", again.token), 200);
  assert.equal(password, false);
  assert.deepEqual(providers.map((p) => [p.provider, p.label]), [["google", addressOf("gia-new")]]);
  // and whoever has the old address at Google now is someone else
  expectError(await signIn("google", googlePerson("Newcomer", addressOf("gia"))), 409, "account_exists");
});

test("GitHub is asked for the primary address, and only a verified one makes an account", { skip: SKIP }, async () => {
  const person = githubPerson("octo", addressOf("octo"));
  standIn.requests.length = 0;
  const made = expectStatus(await signIn("github", person), 200);
  assert.deepEqual({ email: made.user.email, name: made.user.name }, { email: addressOf("octo"), name: "octo" });
  assert.deepEqual(standIn.requests.map((r) => r.path).sort(), ["/github/emails", "/github/token", "/github/user"]);
  // GitHub refuses requests that do not name themselves
  assert.ok(standIn.requests.every((r) => r.agent === "locodeck"));

  for (const [login, fields] of Object.entries({
    unverified: { emails: [{ email: addressOf("unverified"), primary: true, verified: false }] },
    secondary: { emails: [{ email: addressOf("secondary"), primary: false, verified: true }] },
    none: { emails: [] },
    odd: { emails: { message: "not a list" } },
  })) {
    expectError(await signIn("github", githubPerson(login, addressOf(login), fields)), 403, "email_unverified", login);
  }
  expectError(await signIn("google", googlePerson("Unproved", addressOf("unproved"), { email_verified: false })), 403, "email_unverified");
  expectError(await signIn("google", googlePerson("No Address", undefined)), 403, "email_unverified");
  assert.equal(d1(`SELECT COUNT(*) AS n FROM users WHERE email LIKE 'sign-in-un%-${RUN}@example.com'`)[0].n, 0);
  // someone who has an account needs no address to get back in
  assert.equal(expectStatus(await signIn("github", { ...person, emails: [] }), 200).created, false);
});

test("a name from a provider is one readable line", { skip: SKIP }, async () => {
  const made = expectStatus(await signIn("google", googlePerson("Eve\n\u202Egro.live\u0000  ", addressOf("eve"))), 200);
  assert.equal(made.user.name, "Eve gro.live");
});

test("two sign-ins of someone new at once make one account", { skip: SKIP }, async () => {
  const person = googlePerson("Twin", addressOf("twin"));
  const both = await Promise.all([1, 2, 3].map(() => signIn("google", person)));
  const sessions = both.map((r) => expectStatus(r, 200));
  assert.equal(new Set(sessions.map((s) => s.user.id)).size, 1);
  assert.equal(sessions.filter((s) => s.created).length, 1);
});

test("a code from another browser, a used one and one of the other provider are refused", { skip: SKIP }, async () => {
  const person = googlePerson("Careful", addressOf("careful"));
  const stolen = grant("google", person);
  expectError(await post("/v1/auth/providers/google", { ...stolen, code_verifier: newVerifier() }), 410, "expired");
  const used = grant("google", person);
  expectStatus(await post("/v1/auth/providers/google", used), 200);
  expectError(await post("/v1/auth/providers/google", used), 410, "expired");
  expectError(await post("/v1/auth/providers/github", grant("google", person)), 410, "expired");
  for (const [body, field] of [[{}, "code"], [{ code: "x" }, "code_verifier"], [{ code: 5, code_verifier: "x" }, "code"]]) {
    assert.equal(expectError(await post("/v1/auth/providers/google", body), 400, "validation").details.field, field);
  }
  expectError(await post("/v1/auth/providers/gitlab", used), 404, "not_found");
});

test("a provider that turns requests away for a moment is asked again with the same code", { skip: SKIP }, async () => {
  const person = githubPerson("patient", addressOf("patient"));
  standIn.busy.set("/github/token", 2).set("/github/user", 1).set("/github/emails", 1);
  assert.equal(expectStatus(await signIn("github", person), 200).created, true);
  standIn.busy.set("/github/token", 3);
  expectError(await signIn("github", person), 502, "provider_unavailable");
  assert.equal(standIn.busy.get("/github/token"), 0, "it is asked three times at most");
  expectStatus(await signIn("github", person), 200);
});

test("a provider that fails, or vouches for someone at another client, signs nobody in", { skip: SKIP }, async () => {
  const past = Math.floor(Date.now() / 1000) - 10;
  for (const claims of [{ aud: "another-client" }, { iss: "https://accounts.google.example" }, { exp: past }, { exp: "soon" }, { sub: "" }, { sub: 5 }]) {
    expectError(await signIn("google", googlePerson("Forged", addressOf("forged"), claims)), 502, "provider_unavailable", JSON.stringify(claims));
  }
  const failing = async (path, answer, provider, person) => {
    standIn.broken.set(path, answer);
    try {
      return expectError(await signIn(provider, person), 502, "provider_unavailable", `${path} ${JSON.stringify(answer)}`);
    } finally {
      standIn.broken.delete(path);
    }
  };
  const [google, github] = [googlePerson("Down", addressOf("down")), githubPerson("down", addressOf("down"))];
  const secret = `quoted-${RUN}`;
  for (const answer of [
    { status: 500, body: "oops" },
    { status: 200, body: "<html>" },
    { status: 200, body: { access_token: "x" } },
    { status: 200, body: { id_token: `x.${Buffer.from(`{"${secret}"`).toString("base64url")}.x` } },
    { status: 401, body: { error: "invalid_client" } },
  ]) {
    await failing("/google/token", answer, "google", google);
  }
  await failing("/github/token", { status: 200, body: { error: "redirect_uri_mismatch" } }, "github", github);
  await failing("/github/user", { status: 500, body: {} }, "github", github);
  await failing("/github/user", { status: 200, body: { id: "12", login: "down" } }, "github", github);
  await failing("/github/emails", { status: 503, body: {} }, "github", github);
  assert.equal(d1(`SELECT COUNT(*) AS n FROM users WHERE email IN ('${addressOf("down")}', '${addressOf("forged")}')`)[0].n, 0);
  const log = readFileSync(LOG, "utf8");
  assert.ok(log.includes("signing in with Google failed"));
  assert.ok(!log.includes(secret) && !log.includes(CLIENTS.google.secret) && !log.includes(addressOf("down")), "the log holds nothing of the answers");
});

// ---------- the ways into an account ----------

test("someone connects a provider to their account, signs in with it, and disconnects it", { skip: SKIP }, async () => {
  const user = await passwordUser("connector");
  const google = googlePerson("Connector", addressOf("connector"));
  expectError(await signIn("google", google), 409, "account_exists");
  const connect = (token, provider, person) => post(`/v1/auth/methods/${provider}`, grant(provider, person), token);
  const connected = expectStatus(await connect(user.token, "google", google), 200);
  assert.deepEqual(connected.providers.map((p) => [p.provider, p.label]), [["google", user.email]]);
  assert.equal(connected.password, true);
  assert.deepEqual(expectStatus(await connect(user.token, "google", google), 200), connected, "twice is once");
  const session = expectStatus(await signIn("google", google), 200);
  assert.equal(session.user.id, user.id);

  // one of each, and each opens one account
  assert.match(expectError(await connect(user.token, "google", googlePerson("Second", "second@example.com")), 409, "conflict").message, /already connected to Google as sign-in-connector/);
  const other = await passwordUser("connector-other");
  assert.match(expectError(await connect(other.token, "google", google), 409, "conflict").message, /already opens another locodeck account/);

  expectError(await call("DELETE", "/v1/auth/methods/github", { token: user.token }), 404, "not_found");
  const left = expectStatus(await call("DELETE", "/v1/auth/methods/google", { token: user.token }), 200);
  assert.deepEqual(left.providers, []);
  assert.ok(await works(session.token), "who is signed in stays signed in");
  expectError(await signIn("google", google), 409, "account_exists");
});

test("only the person in a session sees or changes the ways in", { skip: SKIP }, async () => {
  const user = await passwordUser("private");
  const slug = `sign-in-private-${RUN}`;
  expectStatus(await post("/v1/projects", { name: slug, slug, base_language: "en" }, user.token), 201);
  const { key } = expectStatus(await post(`/v1/projects/${slug}/api-keys`, { name: "ci", scopes: "write" }, user.token), 201);
  const person = githubPerson("sneaky", addressOf("sneaky"));
  for (const token of [undefined, key]) {
    expectStatus(await get("/v1/auth/methods", token), 401);
    expectStatus(await post("/v1/auth/methods/github", grant("github", person), token), 401);
    expectStatus(await call("DELETE", "/v1/auth/methods/github", { token }), 401);
  }
});

test("a password reset disconnects every provider, and proves the address", { skip: SKIP }, async () => {
  const user = await passwordUser("reset");
  const github = githubPerson("reset-me", addressOf("reset-github"));
  expectStatus(await post("/v1/auth/methods/github", grant("github", github), user.token), 200);
  expectStatus(await wantNews(user.token), 200);
  const linkFor = async () => {
    const before = emailsTo(user.email).length;
    expectStatus(await post("/v1/auth/password/forgot", { email: user.email }), 200);
    return /token=([\w-]+)/.exec((await waitForEmails(user.email, before + 1)).at(-1).text)[1];
  };
  const { token } = expectStatus(await post("/v1/auth/password/reset", { token: await linkFor(), password: "new-password-1" }), 200);
  assert.deepEqual(expectStatus(await get("/v1/auth/methods", token), 200).providers, []);
  assert.equal(await getsNews(token), false, "nobody had shown that the address is theirs");
  assert.equal(expectStatus(await signIn("github", github), 200).created, true);
  const { request, code } = await newCode(user.email);
  expectStatus(await verify(request, code), 200, "no question");
});

test("an account without a password gets one from a reset link", { skip: SKIP }, async () => {
  const { user, token: before } = expectStatus(await signIn("google", googlePerson("Later", addressOf("later"))), 200);
  expectStatus(await wantNews(before), 200);
  expectStatus(await post("/v1/auth/password/forgot", { email: user.email }), 200);
  const token = /token=([\w-]+)/.exec((await waitForEmails(user.email, 1))[0].text)[1];
  expectStatus(await post("/v1/auth/password/reset", { token, password: "first-password" }), 200);
  const session = expectStatus(await logIn(user.email, "first-password"), 200);
  assert.equal(await getsNews(session.token), true, "Google vouched for the address, so its person asked");
});

// ---------- deleting the account ----------

const deleteAccount = (token, body) => call("DELETE", "/v1/me", { token, body });
const exists = (user) => d1(`SELECT COUNT(*) AS n FROM users WHERE id = '${user.id}'`)[0].n === 1;

test("a code sent to the account's address deletes it, and one sent elsewhere does not", { skip: SKIP }, async () => {
  const user = await passwordUser("leaver");
  const other = await passwordUser("leaver-other");
  const foreign = await newCode(other.email);
  assert.equal(expectError(await deleteAccount(user.token, foreign), 403, "forbidden").details.field, "code");
  const mine = await newCode(user.email);
  expectError(await deleteAccount(user.token, { ...mine, code: otherThan(mine.code) }), 403, "wrong_code");
  assert.ok(exists(user));
  const unused = await newCode(user.email, { signup: true, name: "Leaver" });
  expectStatus(await deleteAccount(user.token, mine), 200);
  assert.equal(exists(user), false);
  // no code still out brings it back, and the limits keep counting
  for (const { request, code } of [mine, unused]) expectError(await verify(request, code), 410, "expired");
  const rows = d1(`SELECT signup_name, used_at FROM login_codes WHERE email = '${user.email}'`);
  assert.equal(rows.length, 2);
  // the name is gone, and what was a sign-up still counts as one
  assert.ok(rows.every((r) => !r.signup_name && r.used_at));
  assert.equal(rows.filter((r) => r.signup_name === "").length, 1);
});

test("a provider confirms no deletion where a password or a code can", { skip: SKIP }, async () => {
  const google = googlePerson("Goner", addressOf("goner"));
  const { user, token } = expectStatus(await signIn("google", google), 200);
  const confirm = (person) => ({ provider: "google", ...grant("google", person) });
  assert.equal(expectError(await deleteAccount(token, confirm(google)), 403, "forbidden").details.field, "code");
  expectError(await deleteAccount(token, { password: " " }), 403, "forbidden");
  assert.equal(expectError(await deleteAccount(token, {}), 400, "validation").details.field, "password");
  assert.ok(exists(user));
  expectStatus(await deleteAccount(token, await newCode(user.email)), 200);
  assert.equal(exists(user), false);
  assert.equal(d1(`SELECT COUNT(*) AS n FROM identities WHERE subject = '${google.sub}'`)[0].n, 0);

  const owner = await passwordUser("owner");
  const connected = googlePerson("Owner", addressOf("owner-google"));
  expectStatus(await post("/v1/auth/methods/google", grant("google", connected), owner.token), 200);
  assert.equal(expectError(await deleteAccount(owner.token, confirm(connected)), 403, "forbidden").details.field, "password");
  assert.ok(exists(owner));
});

test("only a sign-in of the last minutes connects a provider, so a stolen token cannot", { skip: SKIP }, async () => {
  const user = await passwordUser("robbed");
  const thief = githubPerson(`thief-${RUN}`, "thief@example.com");
  const connect = (token) => post("/v1/auth/methods/github", grant("github", thief), token);
  const canConnect = async (token) => expectStatus(await call("GET", "/v1/auth/methods", { token }), 200).can_connect;

  // whatever it is called, a token made from another one is no sign-in
  const { token: personal } = expectStatus(await post("/v1/auth/tokens", { name: "login" }, user.token), 201);
  assert.equal(await canConnect(personal), false);
  expectError(await connect(personal), 403, "sign_in_again");
  // nor is one that is 16 minutes old, or was made before sign-ins were noted
  for (const at of ["strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-16 minutes')", "NULL"]) {
    d1(`UPDATE tokens SET signed_in_at = ${at} WHERE token_hash = '${sha256(user.token)}'`);
    assert.equal(await canConnect(user.token), false);
    expectError(await connect(user.token), 403, "sign_in_again");
  }
  assert.equal(d1(`SELECT COUNT(*) AS n FROM identities WHERE user_id = '${user.id}'`)[0].n, 0);

  // each way of signing in counts
  const byPassword = expectStatus(await logIn(user.email), 200).token;
  const { request, code } = await newCode(user.email);
  const byCode = expectStatus(await verify(request, code, { other_access: "keep" }), 200).token;
  for (const token of [byPassword, byCode]) assert.equal(await canConnect(token), true);
  const mine = githubPerson(`robbed-${RUN}`, addressOf("robbed-github"));
  expectStatus(await post("/v1/auth/methods/github", grant("github", mine), byCode), 200);
  assert.equal(await canConnect(expectStatus(await signIn("github", mine), 200).token), true);
});

test("an address that a mail header could read as another one gets no code", { skip: SKIP }, async () => {
  for (const email of ["x<ana@example.com>", "x<ana@example.com", "ana@example.com,b@example.com", '"ana"@example.com', "a\u0000na@example.com"]) {
    assert.equal(expectError(await askCode(email), 400, "validation", email).details.field, "email");
  }
});
