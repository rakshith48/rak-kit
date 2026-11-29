# rak-kit: agent instructions

Shared building blocks for Rak's apps. **This repository is public.** Nothing private goes in:
no keys of any kind (not even publishable ones), no project refs, no email addresses outside
the reserved test domains (`example.com`, `*.test`), no personal data, no names beyond the repo
owner's. `scripts/check-public.sh` enforces it in CI over files and history; never weaken it.
Apps own their values and pass them in.

## Rules
1. Every change is a PR into `main`, squash-merged once CI is green and a reviewer has read it.
2. Packages never read `Bundle.main` or keep singletons; config comes in through initialisers
   (`AuthConfig.fromBundle` is a helper the app calls).
3. Everything in `RakAuth` builds and tests on Linux. Apple-only code sits behind
   `#if canImport(...)`. Watch devices are 32-bit `Int`: no literals or arithmetic beyond
   `Int32` in code the watch links.
4. User-facing copy in the kit names no app. Apps map `AuthError.kind` to their own copy.
5. Versioning: tags `v0.MINOR.PATCH` cover every product. Add a `CHANGELOG.md` entry with every
   change; a breaking change bumps MINOR and says how to migrate. Apps pin an exact version.

## Build and test
```sh
swift build && swift test           # Mac host or Linux
scripts/lint.sh [--fix]             # swift-format, same as CI
scripts/check-public.sh             # files and history
cd Examples/Sample && xcodebuild build -scheme RakAuthSample \
  -destination 'generic/platform=watchOS' -configuration Release CODE_SIGNING_ALLOWED=NO
```
