# rak-kit

Shared building blocks for Rak's apps: sign-in first, later the MCP scaffold, server scripts
and reusable workflows. One repository, one version line: every tag `v0.MINOR.PATCH` covers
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
committed `Package.resolved`, so a range would float on CI. Upgrading is one PR per app that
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
.github/workflows/      CI (reusable workflows later)
```

## Development

```sh
swift build && swift test     # Mac or Linux
scripts/lint.sh [--fix]       # swift-format
scripts/check-public.sh       # no secrets or personal data, in files or history
```

See `AGENTS.md` for the rules and `CHANGELOG.md` for what changed.
