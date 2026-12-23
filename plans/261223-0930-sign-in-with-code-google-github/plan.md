# Sign in with an email code, Google or GitHub

Status: live since 2026-12-23 as version 0.4.0 (main `aae70fa`, Worker version `b248e880`). Google and GitHub take the instance's ids, secrets and callback addresses; nobody has gone through a whole sign-in there yet.

## Outcome

People get into locodeck without a password: with a 6-digit code sent to their address, with Google or with GitHub. The same three make an account for someone new. A password keeps working for everyone who has one.

Every way is off until its settings are stored, so an instance people host for themselves shows only what it can do.

| Way | On when |
|---|---|
| Email code | the instance can send email (`EMAIL` and `EMAIL_FROM`) and `CODE_EMAIL_DAILY_LIMIT` is not 0 |
| Google | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set |
| GitHub | `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` are set |

## Rules

Sign-up never proved that an address belongs to the person who typed it, so someone can wait in an account made with another person's address. Three rules follow.

1. An address alone never joins two things. When Google or GitHub vouches for an address that already has an account, the person logs in to that account once, the way they already can, and then it is connected. What a provider says about an address can be years old, and the address can have changed hands since.
2. The first time a code opens an account whose mailbox nobody has proved yet, the person is asked whether the other ways in (a password, a connected account) are theirs. "No" removes them and ends every sign-in, token and connected app, as a password reset does. `users.email_confirmed_at` remembers the answer.
3. A password reset also removes connected Google and GitHub accounts: whoever knew the old password may have connected their own.

## Email code

- `POST /v1/auth/code` with `{email}` answers `{request, expires_in}` for every address, in the same time. An email goes out only when an account has the address. With `signup: true` (and `name`, and the browser check where it is on) it goes to a new address too.
- The code belongs to the request that asked for it. `request` is a secret the browser keeps, so a code read over someone's shoulder opens nothing by itself, and nobody can use up the tries on another person's code.
- `POST /v1/auth/code/verify` with `{request, code}`: 5 tries, 10 minutes, once. The database holds `sha256(request:code)` and `sha256(request)` only.
- Limits: one code every 30 seconds and 10 in 24 hours for an address from one network, 30 in 24 hours for an address from everywhere and 20 for one network, whether an account has the address or not; 200 emails in 24 hours for the instance (`CODE_EMAIL_DAILY_LIMIT`), of which sign-ups may take half; 5 requests and 10 tries a minute for a client address. So at most 1,000 guesses a day reach the whole instance, for a chance of 1 in 1,000.

## Google and GitHub

- Authorization code flow with PKCE. The browser makes `state` and the PKCE verifier and keeps them in `sessionStorage`, so there is no cookie and nothing is stored on the server before someone is known.
- `GET /v1/auth/providers/:provider/callback` only passes `code` and `state` on to the page `#/continue`. That page compares `state`, then sends the code and the verifier to `POST /v1/auth/providers/:provider`. The provider checks the verifier, so a code from another browser is refused.
- The Worker trades the code for the person's id there, name and address, and forgets the provider's token. Google: the claims of the ID token, which comes straight from Google over TLS. GitHub: `/user` and the primary, verified address of `/user/emails`.
- People are known by the provider's id, never by the address. `identities(provider, subject)` leads to one account, and an account has at most one of each provider.

## An account without a password

- `users.password_hash` is `''`, which no password matches. "Forgot password?" sets one.
- `GET /v1/auth/methods` tells the signed-in person which ways lead in. `POST` and `DELETE /v1/auth/methods/:provider` connect and disconnect. The last way in cannot be disconnected. Connecting takes a token that is itself a sign-in from the last 15 minutes (`tokens.signed_in_at`), since whoever connects an account can come back with it after a stolen token is gone.
- Deleting the account asks for the password, or for an email code. Google or GitHub once more counts only for an account without a password on an instance that sends no email.
- `locodeck login --email <address>` sends a code and `locodeck login --code <code>` finishes, as the CLI never prompts.

## Done when

1. Each way signs in, signs up and asks again on every refusal, in the API and in a browser, against a stand-in for Google and GitHub.
2. The three rules hold in tests that play the attacker: an account made beforehand with a victim's address, a provider account with a stale address, a code or a callback from another browser, a stolen `request`.
3. Two uses of one code at the same moment give one sign-in.
4. An instance without any of the settings looks and works as before.
5. An independent security review has no open finding, and the full suite passes.

## Needs the owner

An OAuth client at Google and an OAuth app at GitHub for the hosted instance, with these callback addresses:

- `https://locodeck.dantech.app/v1/auth/providers/google/callback`
- `https://locodeck.dantech.app/v1/auth/providers/github/callback`
