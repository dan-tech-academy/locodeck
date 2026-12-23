// A stand-in for Google and GitHub, as far as signing in goes: the page people agree on, the exchange of
// its code, and who the person is. test/run.mjs points the server at LOCODECK_TEST_PROVIDERS_PORT
// (PROVIDERS_URL) and gives it these client ids and secrets; the suites that sign in with a provider run
// one after the other, each serving this while it runs.
//
// It is as strict as the real ones: a code works once, for the client, the redirect address and the PKCE
// verifier it was made for.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const PORT = Number(process.env.LOCODECK_TEST_PROVIDERS_PORT || 8791);

export const CLIENTS = {
  google: { id: "test-google-client", secret: "test-google-secret" },
  github: { id: "test-github-client", secret: "test-github-secret" },
};

export const challengeOf = (verifier) => createHash("sha256").update(verifier).digest("base64url");
export const newVerifier = () => randomBytes(32).toString("base64url");

const codes = new Map();
const accessTokens = new Map();

export const standIn = {
  // who agrees next on each provider's page in a browser; without anyone, they press cancel there
  next: {},
  // what the browser was sent to the page with, newest last
  visits: [],
  // the requests the Worker made: { path, authorization, body }
  requests: [],
  // answers this instead of the real thing, per path: { status, body }
  broken: new Map(),
  // how many requests to a path are turned away with 429 before one is looked at
  busy: new Map(),
};

// People as these tests describe them. Google: { sub, email, email_verified, name } and any claim to
// override. GitHub: { id, login, name, emails: [{ email, primary, verified }] }.
export function googlePerson(name, email, claims = {}) {
  return { sub: `google-${randomBytes(6).toString("hex")}`, email, email_verified: true, name, ...claims };
}
let lastId = Math.floor(Math.random() * 1e9);
export function githubPerson(login, email, fields = {}) {
  return {
    id: ++lastId,
    login,
    name: null,
    emails: [
      { email: `other-${email}`, primary: false, verified: true },
      { email, primary: true, verified: true },
    ],
    ...fields,
  };
}

// The code the provider hands the browser once `person` agreed.
export function codeFor(provider, person, { verifier, redirectUri }) {
  const code = randomBytes(16).toString("hex");
  codes.set(code, { provider, person, challenge: challengeOf(verifier), redirectUri });
  return code;
}

const idToken = (claims) => ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "not-checked"].join(".");

function exchange(provider, form) {
  const refused = (error) => ({ status: provider === "google" ? 400 : 200, body: { error, error_description: error } });
  const client = CLIENTS[provider];
  if (form.get("client_id") !== client.id || form.get("client_secret") !== client.secret) {
    return refused(provider === "google" ? "invalid_client" : "incorrect_client_credentials");
  }
  const held = codes.get(form.get("code"));
  codes.delete(form.get("code"));
  const matches =
    held?.provider === provider && held.redirectUri === form.get("redirect_uri") && held.challenge === challengeOf(form.get("code_verifier") ?? "");
  if (form.get("grant_type") !== "authorization_code" || !matches) return refused(provider === "google" ? "invalid_grant" : "bad_verification_code");
  const access_token = randomBytes(16).toString("hex");
  accessTokens.set(access_token, held.person);
  if (provider === "github") return { status: 200, body: { access_token, token_type: "bearer", scope: "user:email" } };
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: "https://accounts.google.com", aud: client.id, azp: client.id, iat: now, exp: now + 3600, ...held.person };
  return { status: 200, body: { access_token, token_type: "Bearer", expires_in: 3599, scope: "openid", id_token: idToken(claims) } };
}

async function answer(req) {
  const url = new URL(req.url, "http://stand-in");
  const [, provider, what] = url.pathname.split("/");
  if (!CLIENTS[provider]) return { status: 404, body: {} };
  if (what === "authorize") {
    const sent = Object.fromEntries(url.searchParams);
    standIn.visits.push({ provider, ...sent });
    const back = new URL(sent.redirect_uri);
    back.searchParams.set("state", sent.state);
    const person = standIn.next[provider];
    if (!person) back.searchParams.set("error", "access_denied");
    else {
      assert.equal(sent.code_challenge_method, "S256");
      const code = randomBytes(16).toString("hex");
      codes.set(code, { provider, person, challenge: sent.code_challenge, redirectUri: sent.redirect_uri });
      back.searchParams.set("code", code);
    }
    return { status: 302, location: back.href };
  }
  let body = "";
  for await (const chunk of req) body += chunk;
  const path = url.pathname;
  standIn.requests.push({ path, authorization: req.headers.authorization, agent: req.headers["user-agent"], body });
  if (standIn.broken.has(path)) return standIn.broken.get(path);
  const busy = standIn.busy.get(path) ?? 0;
  if (busy > 0) {
    standIn.busy.set(path, busy - 1);
    return { status: 429, body: "Too many requests" };
  }
  if (what === "token" && req.method === "POST") return exchange(provider, new URLSearchParams(body));
  const person = accessTokens.get(/^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1]);
  if (provider !== "github" || !person) return { status: 401, body: { message: "Bad credentials" } };
  if (what === "user") return { status: 200, body: { id: person.id, login: person.login, name: person.name, email: null } };
  if (what === "emails") return { status: 200, body: person.emails };
  return { status: 404, body: {} };
}

// Serves the stand-in; returns what stops it.
export async function serveProviders() {
  const server = createServer(async (req, res) => {
    const { status, body, location } = await answer(req).catch((e) => ({ status: 500, body: { error: String(e) } }));
    res.writeHead(status, { "content-type": "application/json", ...(location ? { location } : {}) });
    res.end(typeof body === "string" ? body : JSON.stringify(body ?? {}));
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(PORT, "127.0.0.1", resolve));
  return () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
}
