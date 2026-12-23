// Google and GitHub, as this Worker talks to them when someone signs in there: which of them the
// instance has, where the browser goes, and who came back.
//
// It is the OAuth authorization code flow with PKCE. The browser makes `state` and the PKCE verifier,
// keeps both and leaves for the provider. It comes back with a code, compares `state`, and sends the
// code and the verifier to the Worker (worker/identities.ts), which trades them here for the person.
// The provider checks that the verifier belongs to the code, so a code from someone else's browser is
// refused, and nothing has to be stored before the person is known.
// https://developers.google.com/identity/openid-connect/openid-connect
// https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps

import type { Bindings } from "./types.ts";
import { ApiError, EMAIL_RE, MAX_EMAIL, cleanName, err } from "./util.ts";

export type ProviderId = "google" | "github";

// subject: the id that never changes, which is what an account is known by. email: an address the
// provider has verified, or null. label: what the person knows the account by.
export type Person = { subject: string; email: string | null; name: string; label: string };

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
type Tokens = { access_token?: unknown; id_token?: unknown };

type Provider = {
  name: string;
  client: (env: Bindings) => [id: unknown, secret: unknown];
  scope: string;
  // `at` holds the addresses below, on the provider's own hosts or on the stand-in of the tests
  at: { authorize: string; token: string; user?: string; emails?: string };
  person: (tokens: Tokens, clientId: string, at: Provider["at"], fetcher: Fetcher) => Promise<Person>;
};

const PROVIDERS: Record<ProviderId, Provider> = {
  google: {
    name: "Google",
    client: (env) => [env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET],
    scope: "openid email profile",
    at: { authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token" },
    person: googlePerson,
  },
  github: {
    name: "GitHub",
    client: (env) => [env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET],
    scope: "user:email",
    at: {
      authorize: "https://github.com/login/oauth/authorize",
      token: "https://github.com/login/oauth/access_token",
      user: "https://api.github.com/user",
      emails: "https://api.github.com/user/emails?per_page=100",
    },
    person: githubPerson,
  },
};
const IDS = Object.keys(PROVIDERS) as ProviderId[];

const TIMEOUT_MS = 10_000;
const text = (value: unknown) => String(value ?? "").trim();

type Configured = { id: ProviderId; name: string; clientId: string; clientSecret: string; provider: Provider; at: Provider["at"] };

function configured(env: Bindings, id: ProviderId): Configured | null {
  const provider = PROVIDERS[id];
  const [clientId, clientSecret] = provider.client(env).map(text);
  if (!clientId || !clientSecret) return null;
  const standIn = text(env.PROVIDERS_URL).replace(/\/+$/, "");
  const at = standIn
    ? { authorize: `${standIn}/${id}/authorize`, token: `${standIn}/${id}/token`, user: `${standIn}/${id}/user`, emails: `${standIn}/${id}/emails` }
    : provider.at;
  return { id, name: provider.name, clientId, clientSecret, provider, at };
}

export const enabledProviders = (env: Bindings): ProviderId[] => IDS.filter((id) => configured(env, id));
export const providerName = (id: string): string => PROVIDERS[id as ProviderId]?.name ?? id;

// The provider a path names, or 404 when there is none or the instance has not set it up.
export function requireProvider(env: Bindings, id: string): ProviderId {
  const found = enabledProviders(env).find((p) => p === id);
  if (!found) throw err(404, "not_found", "This instance has no such sign-in provider");
  return found;
}

// Where the provider sends the browser back to; it has to be registered there exactly like this.
const callbackUrl = (origin: string, id: ProviderId) => `${origin}/v1/auth/providers/${id}/callback`;

export type ProviderLink = { id: ProviderId; name: string; authorize_url: string };

// What the sign-in page needs of each provider. The page adds `state` and the PKCE challenge.
export function providerLinks(env: Bindings, origin: string): ProviderLink[] {
  return IDS.flatMap((id) => {
    const p = configured(env, id);
    if (!p) return [];
    const url = new URL(p.at.authorize);
    url.search = new URLSearchParams({
      client_id: p.clientId,
      redirect_uri: callbackUrl(origin, id),
      response_type: "code",
      scope: p.provider.scope,
      // on a shared computer nobody gets in with the account someone left signed in there
      prompt: "select_account",
    }).toString();
    return [{ id, name: p.name, authorize_url: url.href }];
  });
}

const signInGone = (name: string) => new ApiError(410, "expired", `The sign-in at ${name} ran out or was already used. Start it again.`);
const unavailable = (name: string) => err(502, "provider_unavailable", `${name} did not answer as expected. Try again in a minute.`);
export const noVerifiedEmail = (name: string): ApiError =>
  err(403, "email_unverified", `Your ${name} account has no verified email address. Verify it there, then try again.`);

// What a provider answers when this instance is set up wrong, which only its operator can mend.
const SETUP_ERRORS = new Set(["invalid_client", "unauthorized_client", "incorrect_client_credentials", "redirect_uri_mismatch", "application_suspended"]);

// GitHub now and then answers 429 to a Worker, which shares its address with others at Cloudflare. It
// has not looked at the request then, so the same code can be sent again.
const RETRY_AFTER_MS = [300, 1200];

const patiently =
  (fetcher: Fetcher): Fetcher =>
  async (url, init) => {
    for (const wait of RETRY_AFTER_MS) {
      const res = await fetcher(url, init);
      if (res.status !== 429) return res;
      await res.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    return fetcher(url, init);
  };

// Trades the code a person came back with for who they are at the provider. The provider's tokens are
// used here and forgotten.
export async function personFrom(
  env: Bindings,
  id: ProviderId,
  { code, verifier, origin }: { code: string; verifier: string; origin: string },
  fetcher: Fetcher = patiently((url, init) => fetch(url, init)),
): Promise<Person> {
  const p = configured(env, id);
  if (!p) throw err(404, "not_found", "This instance has no such sign-in provider");
  try {
    const res = await fetcher(p.at.token, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "user-agent": "locodeck" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: p.clientId,
        client_secret: p.clientSecret,
        redirect_uri: callbackUrl(origin, id),
        code,
        code_verifier: verifier,
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // GitHub answers 200 also when it refuses
    const tokens = (await res.json().catch(() => null)) as (Tokens & { error?: unknown }) | null;
    if (typeof tokens?.error === "string") {
      if (tokens.error === "unverified_user_email") throw noVerifiedEmail(p.name);
      if (!SETUP_ERRORS.has(tokens.error) && res.status < 500) throw signInGone(p.name);
      throw new Error(`token request refused: ${tokens.error.slice(0, 60)}`);
    }
    if (!res.ok || !tokens) throw new Error(`token request answered ${res.status}`);
    return await p.provider.person(tokens, p.clientId, p.at, fetcher);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    // never the code, the tokens or the person, which a JSON error would quote
    const reason = e instanceof SyntaxError ? "an answer that is not JSON" : e instanceof Error ? e.message : "unknown";
    console.error(JSON.stringify({ level: "error", message: `signing in with ${p.name} failed`, error: reason }));
    throw unavailable(p.name);
  }
}

// An address as accounts keep it, or null when it is none.
function address(raw: unknown): string | null {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return email.length <= MAX_EMAIL && EMAIL_RE.test(email) ? email : null;
}

// The claims of the ID token. Its signature needs no check, since it comes straight from Google over
// TLS in answer to the client secret (Google's guide, "Obtain user information from the ID token").
async function googlePerson(tokens: Tokens, clientId: string): Promise<Person> {
  const part = typeof tokens.id_token === "string" ? tokens.id_token.split(".")[1] : undefined;
  if (!part) throw new Error("no ID token");
  const bytes = Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
  const claims = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  const fromGoogle = claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
  if (!fromGoogle || claims.aud !== clientId || !(Number(claims.exp) * 1000 > Date.now())) throw new Error("ID token for someone else, or an old one");
  if (typeof claims.sub !== "string" || !claims.sub) throw new Error("ID token without a subject");
  const given = address(claims.email);
  const email = claims.email_verified === true || claims.email_verified === "true" ? given : null;
  return { subject: claims.sub, email, name: cleanName(claims.name, given?.split("@")[0] ?? "Google user"), label: given ?? "Google" };
}

async function githubPerson(tokens: Tokens, _clientId: string, at: Provider["at"], fetcher: Fetcher): Promise<Person> {
  if (typeof tokens.access_token !== "string" || !tokens.access_token) throw new Error("no access token");
  const ask = (url: string) =>
    fetcher(url, {
      headers: { authorization: `Bearer ${tokens.access_token}`, accept: "application/vnd.github+json", "user-agent": "locodeck" },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  const [userRes, emailsRes] = await Promise.all([ask(at.user!), ask(at.emails!)]);
  if (!userRes.ok) throw new Error(`user request answered ${userRes.status}`);
  const user = (await userRes.json()) as { id?: unknown; login?: unknown; name?: unknown };
  if (typeof user.id !== "number" || !Number.isSafeInteger(user.id) || user.id < 1) throw new Error("no user id");
  if (emailsRes.status >= 500 || emailsRes.status === 429) throw new Error(`emails request answered ${emailsRes.status}`);
  const emails: unknown = emailsRes.ok ? await emailsRes.json() : [];
  const primary = (Array.isArray(emails) ? emails : []).find((e) => e?.primary === true && e?.verified === true);
  const login = cleanName(user.login, "GitHub");
  return { subject: String(user.id), email: address(primary?.email), name: cleanName(user.name, login), label: login };
}
