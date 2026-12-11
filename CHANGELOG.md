# Changelog

One version line for every product in the repo. While apps are on 0.x, PATCH never breaks and
MINOR may: every breaking MINOR has a **Breaking** entry with the exact migration.

## Unreleased

Changes are pushed straight to `main`; there are no pull requests (AGENTS.md rule 1).

### Added

- `deploy-supabase.yml`: optional `repository` input and `CHECKOUT_SSH_KEY` secret, so a public repository (where
  standard runners are free) can deploy a private app's backend with a read-only deploy key. Callers that omit them
  deploy their own repository as before; no app needs a new pin. Optional `quiet` input prints only result and error
  lines (no uploaded file lists), for callers whose logs are public.

### Changed

- README "Shared CI": private repositories run their jobs on a self-hosted runner, so the composite actions must work
  on macOS (bash 3.2) as well as Linux; deploys and other always-on work run from a public repository.
- `scripts/push-main.sh` (new) is how a change reaches `main`: it checks the commits are a straight line on
  `origin/main`, carry `Thread:`, `Issue:` and `Tested:` trailers and hold no skip marker, and that main's head has no
  failed check, runs `scripts/check-public.sh` over the files and the history about to be pushed, then pushes without
  force.
- CI: every push to `main` keeps its own run (a newer push no longer cancels an older push's run), and the workflow can
  be run by hand.
- `deploy-supabase.yml` and README "Shared CI": the example caller deploys on a push to `main` instead of a merged pull
  request. The reusable workflow itself is unchanged, so no app needs a new pin.

## 0.10.1 (2026-11-30)

The apps are shown to people as Reader and Fitness (formerly GRak Reader and Tempo).

### Changed

- `server/auth/templates/neutral/magic_link.html`: the shared sign-in email says "Sign in to Reader" or "Sign in to
  Fitness". The sender stays "Rak Apps".
- `server/auth/profiles/tempo.json` and `templates/tempo/`: Fitness in the sender name, subjects and copy.
- `workers/mcp` docs: the `APPS` example names the app "Reader". The deployed hub and account pages take their names
  from `APPS`, so the rename there is a deploy-time change.

## 0.10.0 (2026-11-30)

The account pages connect only known AI apps and say plainly what a connection grants; each linked account is switched
on per AI app; the hub serves a token only while its session lives; the verifier accepts ES256 only.

### Breaking

- `deno/mcp/token.ts` verifies ES256 only. RS256 (and PS256, HS256) tokens are refused with "the token isn't signed
  with ES256", and RSA keys in a JWKS are never loaded. Supabase Auth signs with ES256, so nothing changes for its
  tokens. Apps that vendor `deno/mcp`: sync to 0.10.0.
- `workers/mcp` needs `IDENTITY_ANON_KEY` (the identity project's publishable key). Add `--var IDENTITY_ANON_KEY:…` to
  its deploy.
- The link API (`workers/account` README, "Linked accounts") gains `GET/POST/DELETE /link/clients`: a backend in
  `LINKS` serves its tools only to the AI apps the person switched on, and the home page lists a switch per app.

### Added

- `deno/mcp/session.ts`: `createSessionCheck` asks the issuer whether a verified token's session is still alive,
  caching each answer for 60 s. Only Auth's own 401/403 (with an `error_code`, such as `session_not_found`) ends a
  session; the gateway's 401 for a wrong apikey is a transient failure.
- `workers/mcp`: every token's session must still be alive at the identity project (a disconnected AI app is refused
  within a minute, before any app is called). `/mcp/<prefix>` serves one app alone, with its own protected-resource
  metadata at `/.well-known/oauth-protected-resource/mcp/<prefix>`.
- `workers/account`: optional `RETURN_HOSTS` (exact hosts, no subdomains; defaults to `RETURN_HOSTS_DEFAULT`:
  claude.ai, claude.com, chatgpt.com, capy.ai, agent.meta.ai) and `RETURN_SCHEMES`. Allow is offered only when an AI
  app returns to https on one of those hosts, to this computer over http, or to one of those schemes; any other request gets a step
  saying the app isn't one this page connects, and the consent API isn't called. `LINKS` entries take optional `data`,
  plain words for what an AI app reaches through them.
- Tests that run the page script itself against a DOM (linkedom) with a fake identity project and link backend.

### Changed

- The consent step's headline is the address the AI app returns to; the app's self-chosen name is shown as such. It
  lists what a consent grants in plain words, including a linked account (once switched on for that app).
- A sign-in link the browser didn't ask for, landing on the consent page, drops the connection request with it.
- Home page: "Disconnecting stops the app within a minute." (true wherever the session is checked; see the
  `workers/account` README). Disconnect switches linked accounts off for the app first.
- A sign-in link is adopted only for the connection request it was asked on.
- The code field has no six-dot placeholder; it takes 6 to 10 digits as before.
- `RakAuth`: `FileSessionStore` (and `AppGroupFileSessionStore`) mark their directory as excluded from backups on
  Apple platforms. Tests cover 6-, 8- and 10-digit codes and refuse 11 before any request.

## 0.9.1 (2026-11-30)

The identity project's sign-in code and email limits, tightened.

### Added
- `server/auth`: three optional profile keys, written only when a profile names them: `verifiesPerFiveMinutes`
  (`rate_limit_verify`), `secondsBetweenEmails` (`smtp_max_frequency`) and `passwordChangeNeedsCode`
  (`security_update_password_require_reauthentication`). `--capture` reads them back.

### Changed
- `server/auth/profiles/grak.json`: the emailed code is 8 digits and lasts 10 minutes (was 6 digits, an hour); 15 code
  or link checks per 5 minutes per IP address (was 30); one email per address every 3 minutes (was 1 a minute) under a
  project allowance of 45 an hour (was 30), so one address can't use up the hour; setting a password from a session
  needs an emailed code. Apps whose code field takes 6 digits need 8; the emailed link keeps working meanwhile.

## 0.9.0 (2026-11-30)

An app whose backend acts with each person's own account at an outside service can join the one MCP server: people link
that account once on the account page, and the hub shows the app's tools only to those who have.

### Added
- `workers/account`: optional `LINKS` var. The home page gains **Linked accounts**: per entry, its state from the
  backend's link API (`GET/POST/DELETE <url>/link`, `POST <url>/link/send`, README "Linked accounts") and **Link** /
  **Unlink**. Linking has the service email the person a sign-in link and takes the pasted link back; no password field.
  The home page's CSP `connect-src` allows exactly the identity project and each `LINKS` origin; the consent page's is
  unchanged.
- `workers/mcp/e2e`: `ABSENT_PREFIXES` checks that an app with nothing for the test user lists no tools and answers a
  call with its own tool error.
- `workers/mcp` tests: an app with nothing for a person lists nothing and errors nowhere; each request reaches an app
  with only that caller's token, under concurrency; a token signed by another key, with another person's `sub` under a
  real signature, from another issuer, without `client_id`, expired or for another audience never reaches an app;
  write tools keep their `inputSchema` and `annotations`.

### Changed
- `workers/mcp`: `global_fetch_strictly_public`, so an app's endpoint may be another Worker in the same account (the
  runtime otherwise refuses that fetch with error 1042). The `initialize` instructions say an app lists no tools for a
  person it has nothing for, and `serverInfo.version` is 0.9.0.

### Fixed
- `deno/mcp/token.ts`: only the request that started a key fetch waited for it. Requests arriving while it ran were
  refused with "no key of the issuer matches the token's kid", because the refetch cooldown counts from the fetch's
  start, so a cold hub isolate taking several requests at once answered all but one with a 401. Every request now waits
  for a fetch in flight. Apps that vendor `deno/mcp` should sync to 0.9.0.
- `deno/mcp/token.ts` type-checks against `@cloudflare/workers-types` as well as Deno's DOM types (WebCrypto
  parameter types are taken from `crypto.subtle`'s own signatures).

Nothing in the Swift products changed: an app on 0.8.1 needs no bump.

## 0.8.1 (2026-11-30)

### Fixed
- `server/auth/configure.ts --apply`: the read-back retries every 10 seconds, up to 7 reads, before it reports keys that
  still differ. The Management API can take about half a minute to show a PATCH, and the single immediate read reported
  a false failure.

Nothing in the Swift products changed.

## 0.8.0 (2026-11-30)

Tempo's own sign-in is retired at once rather than after an overlap, and Sign in with Apple is off for Rak's apps,
which only invited people use.

### Breaking
- `workers/account`: the `REALMS` var and the `/account/<realm>/oauth/consent` pages are gone; the identity project is
  the only realm. Any other path under `/account` now answers 302 to `/account` instead of 404, except a missing
  file under `/account/assets/`, which stays a 404. Migration: deploy
  without `REALMS` (a deployed Worker that still has it ignores it).

### Changed
- `server/auth/configure.ts`: a profile may set `emailSignIn: false` (default true) to turn the email provider off,
  and `--capture` reads it. Apple off with no client IDs now clears `external_apple_client_id` and
  `external_apple_additional_client_ids` instead of leaving them as they were.
- `tempo` profile: a data project. Email sign-in, Sign in with Apple and the OAuth server (with dynamic registration)
  are off; sign-up stays closed.
- `grak` profile (the identity project): Sign in with Apple off and its client IDs cleared. The emailed code and link
  are unchanged.

Nothing in the Swift products changed: an app on 0.7.0 needs no bump.

## 0.7.0 (2026-11-30)

### Added
- Shared CI for the apps' GitHub Actions (README, "Shared CI"). Composite actions, which run as steps in an app's own
  jobs and so add no billed jobs: `changed-paths` (which areas a PR or push touches, as JSON for a job's outputs),
  `append-only` (a shared log file may gain lines but never lose or rewrite one, unless a commit says a marker),
  `deno-check` (edge functions: fmt, lint, check, test, and the kit-sync check of vendored modules),
  `supabase-cli` (the CLI pinned to 2.116.0 through a commit-pinned setup-cli, and `ci-supabase`, which pulls the
  local stack from ghcr.io, then ECR, then Docker Hub) and `apt-install` (retries, then the Azure Ubuntu mirror). One
  reusable workflow, `deploy-supabase.yml`: migrations (optional), functions, an optional MCP discovery check, and a
  dry run that changes nothing. Taken from Tempo's and GRak Reader's own workflows; adopting them changes no app's
  behaviour beyond the optional checks it turns on (for GRak Reader: the MCP discovery check and the append-only logs).
- CI lints the workflows and actions with actionlint and smoke-runs `changed-paths` and `supabase-cli`.

Nothing in the Swift products changed: an app on 0.6.5 needs no bump.

## 0.6.5 (2026-11-29)

### Fixed
- `server/auth/configure.ts`: Apple's client IDs are written as one comma-separated `external_apple_client_id`,
  with `external_apple_additional_client_ids` empty. That is how the Management API stores them: 0.6.4's apply, which sent
  the primary and additional IDs, read back as `com.rakshith.tempo,com.rakshith.grakreader` in the client ID. So every
  dry run of the `grak` profile showed a change that was already live. `--capture` reads both fields. The identity
  project now dry-runs with 0 changes.

## 0.6.4 (2026-11-29)

### Fixed
- `server/auth/configure.ts`: a change to Apple's client IDs now sends `external_apple_client_id` and
  `external_apple_additional_client_ids` together. Sent alone, the additional IDs replaced the primary one: applying
  0.6.3's `grak` profile left the identity project with GRak Reader's bundle ID only, dropping Tempo's, for about two
  minutes until it was put back by hand.

## 0.6.3 (2026-11-29)

### Changed
- `grak` auth profile (the identity project): Sign in with Apple also accepts GRak Reader's bundle ID,
  `com.rakshith.grakreader`, as an additional Apple client ID, for GRak's native sign-in through RakAuth. Tempo's stays
  the primary one. Nothing else changes; an Apple ID still signs in only to an account that already exists.

## 0.6.2 (2026-11-29)

### Fixed
- `server/auth/configure.ts`: a change to the OAuth consent path now sends `oauth_server_enabled` with it. The
  Management API refuses either key alone ("Both OAUTH_SERVER_ENABLED and OAUTH_SERVER_AUTHORIZATION_PATH must be
  provided together"), so applying 0.6.1's profiles failed with a 400 and changed nothing.

## 0.6.1 (2026-11-29)

### Changed
- `grak` auth profile (the identity project): Site URL `https://app.rakramprakash.com`, OAuth authorization path
  `/account/oauth/consent` (rak-account). Supabase only accepts consent calls from the Site URL's origin, so the consent
  page and the Site URL move together.
- `tempo` auth profile: Site URL `https://app.rakramprakash.com` and authorization path
  `/account/tempo/oauth/consent` (rak-account's older-project page) for clients still connected straight to Tempo; the
  allowlist adds `https://app.rakramprakash.com/account/**`. `tempo.rakramprakash.com` redirects there.

## 0.6.0 (2026-11-29)

### Added
- `workers/account`: rak-account, the account pages every app shares, served at `/account` on the apps' web origin:
  sign-in by emailed code or link, the identity project's OAuth consent page (`/account/oauth/consent`) where one consent
  covers every app, the AI apps a person has connected with Disconnect, and an older project's own consent page at
  `/account/<realm>/oauth/consent` while it still runs OAuth. Strict CSP, no inline script, configuration in
  deploy-time vars.
- `workers/mcp`: optional `PUBLIC_ORIGINS`. Behind an external rewrite from one of those origins, the
  protected-resource metadata and the 401 name the URL the client connected to (`X-Forwarded-Host`). The hub's own URL
  answers as before.

### Changed
- `grak` auth profile: the redirect allowlist adds `https://app.rakramprakash.com/grak/**` and
  `https://app.rakramprakash.com/account/**`, for GRak's web client and the account pages on the one web origin. Nothing
  is removed.

## 0.5.0 (2026-11-29)

### Added
- `AuthClient(…, admit:)`: an app's check on every new sign-in (code, link, Apple, password)
  before the session is stored or published. Throwing refuses it: nothing is stored, no watcher
  sees it, the session is revoked on the server (best effort) and the error is rethrown. For an
  app whose data project admits fewer people than the identity project. Refreshes and
  `linkApple` don't run it. A sign-in that a sign-out or a newer sign-in overtakes while the
  check runs is revoked too, and the revoke survives a cancelled sign-in. Not breaking: `admit`
  defaults to nil, and it comes before `now`, so a trailing closure is the check.

## 0.4.1 (2026-11-29)

### Changed
- `grak` auth profile (the identity project for every app): the sign-in email is app-neutral.
  It comes from "Rak Apps" at `sign-in@<sender domain>` with the subject "Your sign-in code",
  and uses `templates/neutral/magic_link.html`: the code first, then the link, with the app
  named from the request's redirect.
- `workers/mcp/e2e`: auth finishes on the transport that discovered the server, so the harness
  also runs against an app's own endpoint. Optional `DIRECT_URLS` checks each app's endpoint with
  the hub client's token.

## 0.4.0 (2026-11-29)

### Added
- `workers/mcp`: rak-mcp, one MCP server for every app. It checks identity-issuer OAuth tokens,
  lists each app's tools with the app's prefix, and passes the caller's own token to the app's
  MCP function. It stores no tokens, and each app keeps its own checks and write caps. It ships
  with an end-to-end proof that uses the MCP SDK client.
- `deno/mcp`: `corsHeaders(origin)` for browser MCP clients on allowed origins.
  `TokenError.transient` is true when the issuer's keys couldn't be fetched, so a server can
  answer 503 instead of a 401 that makes clients drop a good credential.

## 0.3.0 (2026-11-29)

### Added
- `deno/mcp`: the MCP scaffold. `createTokenVerifier` checks Supabase Auth tokens from several
  trusted projects against each one's JWKS (WebCrypto only, no dependencies; Deno, Workers,
  Node); `protectedResourceMetadata`, `unauthorized`, `metadataPreflight`, `originAllowed`.
- `scripts/kit-sync.sh`: vendors `deno/` modules into an app at a tag, pinned to its commit, and
  checks the copy in CI.

### Changed
- `grak` auth profile (the identity project for every app): sign-up closed (`disableSignup`), so
  only people `people.ts` adds can sign in; `tempo://auth-callback` on the redirect allowlist;
  Sign in with Apple on, with Tempo's bundle ID as its client ID, for Tempo's native sign-in.

## 0.2.0 (2026-11-29)

### Breaking
- `AuthError.Kind` has two new cases. An exhaustive `switch` over `kind` (an app's copy for each
  kind) needs `.identityLinkedElsewhere` and `.identityAlreadyLinked` added, or a `default`.

### Added
- `AuthClient.linkApple(idToken:nonce:)`: adds Sign in with Apple to the signed-in account, so a
  Hide My Email Apple ID signs in to an invited account from then on. The new session replaces
  the stored one; a sign-out during the request wins; an Apple ID already on the account succeeds.
- `AuthSession.providers` (`email`, `apple`) from the token response; nil in older stored sessions.
- `AuthError.Kind.identityLinkedElsewhere` and `.identityAlreadyLinked`.
- `ScriptedTransport` links identities and reports providers.

## 0.1.0 (2026-11-29)

### Added
- `RakAuthUI` (iOS): `RakSignInView`, a native sign-in screen (email, code or link, Sign in with
  Apple) on system components with a Liquid Glass primary button, the app's tint and copy, and
  stable accessibility identifiers.
- `RakAuth`: `AuthClient` (emailed code and PKCE link, Sign in with Apple, password for test
  accounts behind `@_spi(Testing)`, single-flight refresh, sign-out that a late refresh can't
  undo, never creates accounts), `AuthConfig` (identity project separate from data project),
  `DataClient` (PostgREST RPC on a data project with the identity token), `AuthError` kinds,
  session stores (Keychain, file, App Group file, in-memory), `AuthLogger`, `AppleSignInNonce`,
  `PKCE` (S256, with a plain-Swift SHA-256 where CryptoKit is missing, so links work on Linux too).
- `RakAuthTesting`: `ScriptedTransport` (in-memory Supabase Auth with closed sign-up),
  `FakeAuth`, `TestInbox` (file and AgentMail).
