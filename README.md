# rak-kit

Shared building blocks for Rak's apps: sign-in, the MCP scaffold, server scripts and shared CI. One repository, one version line: every tag `v0.MINOR.PATCH` covers
every product. Public on purpose; nothing in it is secret, and apps keep their own keys.

| Product | What it is | Platforms |
|---|---|---|
| `RakAuth` | Headless Supabase Auth client: emailed code and link, Sign in with Apple, session store and restore, refresh, sign-out, closed sign-up. `DataClient` calls an app's own data project with the signed-in token. No SDK. | iOS 26, watchOS 26, macOS 26, Linux |
| `RakAuthUI` | Optional native sign-in screen, `RakSignInView`, on iOS 26 system components | iOS 26 |
| `RakAuthTesting` | `ScriptedTransport` (an in-memory Supabase Auth), `FakeAuth` clients, `TestInbox` for end-to-end tests | same |

## How an app adopts it

### 1. Add the package at an exact version

XcodeGen (`project.yml`):

```yaml
packages:
  RakKit:
    url: https://github.com/rakshith48/rak-kit
    exactVersion: 0.1.0
targets:
  MyApp:
    dependencies:
      - package: RakKit
        product: RakAuth
```

A Swift package: `.package(url: "https://github.com/rakshith48/rak-kit", exact: "0.1.0")`, then
`.product(name: "RakAuth", package: "rak-kit")`. Pin exactly: a generated project has no
committed `Package.resolved`, so a range would float on CI. Upgrading is one commit per app that
bumps the pin and runs that app's proofs.

To change the kit and an app together, add a local checkout of rak-kit to the app's workspace:
Xcode uses a local package in place of the remote one with the same name.

### 2. Configure the identity project

Sign-in happens in the **identity project**; the app's tables can live in another **data
project** that trusts the identity project's tokens. Both can be the same project.

```swift
import RakAuth

let config = AuthConfig(
  identityURL: URL(string: "https://<identity-ref>.supabase.co")!,
  publishableKey: "<identity publishable key>",       // public by design; keep it in an xcconfig
  callback: URL(string: "myapp://auth-callback")!)    // allow-listed in the project's redirect URLs
// or AuthConfig.fromBundle() with Info.plist keys RakAuthIdentityURL, RakAuthPublishableKey, RakAuthCallback

let auth = AuthClient(
  config: config,
  store: KeychainSessionStore(service: "com.example.myapp.auth"),
  logger: .system(subsystem: "com.example.myapp"))
// optional, for a data project that has fewer people than the identity project:
// AuthClient(…, admit: { session in /* refuse with an AuthError */ }) checks each new sign-in
// before it's stored; call the data project with session.accessToken there
let data = DataClient(
  dataURL: URL(string: "https://<data-ref>.supabase.co")!, publishableKey: "<data publishable key>", auth: auth)
```

Use `AppGroupFileSessionStore(appGroup:)` when an extension must read the same session, or
`KeychainSessionStore(service:accessGroup:)` with a shared Keychain group.

### 3. Sign in

```swift
try await auth.sendCode(to: email)                 // one email: a code, and a link back to the app
try await auth.verify(code: code, email: email)    // or the link:
.onOpenURL { url in Task { try await auth.handle(callback: url) } }   // false for other URLs

// Sign in with Apple
let nonce = AppleSignInNonce()
SignInWithAppleButton(.signIn) { $0.requestedScopes = [.email]; $0.nonce = nonce.hashed } onCompletion: { result in
  // identity token from the credential
  Task { try await auth.signInWithApple(idToken: token, nonce: nonce.raw) }
}

// an invited account whose Apple ID hides its email: sign in by code, then link Apple once,
// with a fresh Apple credential and nonce from the button in your account screen
try await auth.linkApple(idToken: linkToken, nonce: linkNonce.raw)   // session.providers then holds "apple"

for await state in await auth.state() { … }        // .signedOut / .signedIn(userId:email:)
try await auth.signOut()                           // this device only (scope=local)
```

The client never creates accounts. Close sign-up on the identity project and add each person
there; anyone else gets `AuthError.Kind.notInvited`, from the code request and from Sign in with
Apple alike. Map `AuthError.kind` to your app's own copy; `message` is a neutral default.

The email template must include `{{ .Token }}` for the code. The OTP length must sit in
`AuthConfig.otpDigits` (6 to 10 by default).

Or use the ready-made screen (iOS):

```swift
import RakAuthUI

RakSignInView(
  auth: auth, appName: "My App", tagline: "Sign in to sync.", signInWithApple: true,
  describe: { error in myCopy(for: error.kind) },      // optional: your words for each failure
  onSignedIn: { session in dismiss() })               // also runs after the emailed link
```

It's a `Form` with the email or code field, the system Sign in with Apple button and a Liquid
Glass primary button pinned above the keyboard; it takes the app's tint. Embed it in your own
sheet or navigation. UI tests find it by identifier: `auth.signIn` (root), `auth.email`,
`auth.sendCode`, `auth.code`, `auth.verify`, `auth.resend`, `auth.changeEmail`, `auth.apple`, `auth.error`.
`onSignedIn` runs once, on the change from signed out to signed in while the screen shows.

### 4. Call your data

```swift
let rows = try await data.rpc("pull_rows", Pull(since: cursor), as: [Row].self, encoder: myEncoder, decoder: myDecoder)
```

`DataClient` refreshes the token when it's about to expire, retries once on a 401, and throws
`.signedOut` after that. An app on supabase-swift can instead hand the SDK
`{ try await auth.accessToken() }` as its access-token hook.

### 5. Test

```swift
import RakAuthTesting
@_spi(Testing) import RakAuth

let server = ScriptedTransport(people: [.init(email: "person@example.test")])
let auth = try FakeAuth.client(server: server)                     // or signedInAs: "person@example.test"
try await auth.sendCode(to: "person@example.test")
try await auth.verify(code: server.lastCode(for: "person@example.test")!, email: "person@example.test")
```

End-to-end tests read a real emailed code through a `TestInbox`: `FileTestInbox(path:)` (another
process writes the code to a file) or `AgentMailTestInbox(inboxId:apiKey:)` with the key from the
environment. Password sign-in for seeded test accounts is `@_spi(Testing)`.

## Shared CI (GitHub Actions)

Composite actions run as steps inside an app's own jobs, so they add no jobs. One reusable
workflow does the deploy. The repo is public, so a private app repo can call both with nothing to
configure. Pin a full commit, with its tag as a comment, and bump it in one commit per app.

GitHub Actions must cost nothing (2026-12-12): a private repository's jobs run only on a
self-hosted runner (Rak's apps: `runs-on: [self-hosted, rak-mac]`, so the actions here must work
on macOS with its bash 3.2 as well as on Linux; `apt-install` is Linux-only), and anything that must run while that machine is
off runs from the public `rakshith48/rak-ops`, whose standard runners are free. The reusable
deploy is called from there, with `repository` naming the private app and a read-only deploy key:

```yaml
- uses: rakshith48/rak-kit/.github/actions/deno-check@<commit> # v0.7.0
```

| Action or workflow | What it does | Inputs (default) |
|---|---|---|
| `.github/actions/changed-paths` | Which areas a PR or push touches, as JSON for a `changes` job's outputs: `fromJSON(steps.<id>.outputs.areas).<name>`. A PR compares the merge commit with the base, a push the pushed range; `workflow_dispatch` or an unreadable range is every area. Needs `fetch-depth: 0`. | `areas` (one `name: regex` per line), `always` (a regex that turns on every area, usually the workflow file) |
| `.github/actions/append-only` | Fails when a change removes or rewrites a line of a shared log file. Adding lines anywhere is fine. Needs `fetch-depth: 0`. | `files`, `marker` (commit-message text that allows a deliberate edit; empty allows none) |
| `.github/actions/deno-check` | Installs Deno, then `deno fmt --check`, `lint`, `check` and `test` in the functions folder, after an optional kit-sync check of the vendored modules | `working-directory` (`supabase/functions`), `check` (`**/*.ts`, bash globs without globstar), `test-args` (empty), `kit-dir` (empty skips), `deno-version` (`v2.x`) |
| `.github/actions/supabase-cli` | The Supabase CLI at a pinned version through a commit-pinned `supabase/setup-cli`, plus `ci-supabase` on PATH: `ci-supabase db start` or `ci-supabase start -x …` pull the local stack from ghcr.io, then ECR, then Docker Hub | `version` (`2.116.0`) |
| `.github/actions/apt-install` | `apt-get install` with retries and the Azure Ubuntu mirror as a fallback; root containers and the runner alike | `packages` |
| `.github/workflows/deploy-supabase.yml` (`workflow_call`) | Deploys from `main`: pending migrations (`db push --include-all`), the functions, `functions list`, then an optional MCP discovery check (unauthenticated `initialize` gets the 401 naming its protected-resource metadata). `dry-run` checks the token and prints every command without changing anything. | `project-ref` (required), `migrations` (true), `functions` (empty: every `supabase/functions/<name>/index.ts` not starting with `_`), `no-verify-jwt` (names; empty when `config.toml` sets `verify_jwt`), `mcp-function` (empty skips), `repository` (empty: the caller), `ref` (`main`), `cli-version` (`2.116.0`), `quiet` (false: true prints result and error lines only, for public logs), `dry-run` (false). Secrets: `SUPABASE_ACCESS_TOKEN` (required), `CHECKOUT_SSH_KEY` (a read-only deploy key of `repository`, when that is private) |

An app's CI, path-gated so a change only pays for the jobs it can affect:

```yaml
jobs:
  changes:
    name: Changed paths
    runs-on: ubuntu-latest
    outputs:
      functions: ${{ fromJSON(steps.paths.outputs.areas).functions }}
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - id: paths
        uses: rakshith48/rak-kit/.github/actions/changed-paths@<commit> # v0.7.0
        with:
          areas: |
            functions: ^supabase/
          always: ^\.github/workflows/ci\.yml$
      - uses: rakshith48/rak-kit/.github/actions/append-only@<commit> # v0.7.0
        with:
          files: docs/decisions.md
          marker: "[decisions-edit]"
  functions:
    needs: changes
    if: needs.changes.outputs.functions == 'true'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: rakshith48/rak-kit/.github/actions/deno-check@<commit> # v0.7.0
```

And its deploy, one job, on a push to `main` that touches the backend and by hand. GitHub starts
no push run when the pushed head commit says `[ci skip]`, so an app that uses the marker
dispatches the workflow itself after such a push:

```yaml
on:
  push:
    branches: [main]
    paths: ["supabase/functions/**", "supabase/migrations/**", "supabase/config.toml", ".github/workflows/deploy-functions.yml"]
  workflow_dispatch:
concurrency:
  group: deploy-backend
  cancel-in-progress: false
permissions:
  contents: read
jobs:
  deploy:
    if: github.repository == 'owner/app'
    uses: rakshith48/rak-kit/.github/workflows/deploy-supabase.yml@<commit> # v0.7.0
    with:
      project-ref: <ref>
      mcp-function: mcp
    secrets:
      SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}
```

Rak-kit's own CI lints these files with actionlint and runs `changed-paths` and `supabase-cli`
from the checkout on every push to `main`.

## What stays in each app

Copy and branding, what happens after sign-in, the sign-out policy (for example clearing local
data after a confirmation), the data layer, the URL scheme, entitlements and Info.plist values,
and every key and project ref.

## Layout

```
Package.swift           products: RakAuth, RakAuthUI, RakAuthTesting
Sources/ Tests/         the Swift products and their tests (Linux and macOS)
Examples/Sample/        a stand-in adopter; CI builds it for iOS and watchOS
server/                 auth config script, email templates, allowlist script (coming)
deno/                   MCP scaffold: token verifier, HTTP helpers (kit-sync vendors it)
workers/mcp/            rak-mcp, the one MCP server in front of every app's MCP function
.github/workflows/      CI, and deploy-supabase.yml (reusable)
.github/actions/        composite actions for apps' CI (Shared CI above)
```

## Development

```sh
swift build && swift test     # Mac or Linux
scripts/lint.sh [--fix]       # swift-format
scripts/check-public.sh       # no secrets or personal data, in files or history
```

See `AGENTS.md` for the rules and `CHANGELOG.md` for what changed.
