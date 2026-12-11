# rak-kit: agent instructions

Shared building blocks for Rak's apps. **This repository is public.** Nothing private goes in:
no keys of any kind (not even publishable ones), no project refs, no email addresses outside
the reserved test domains (`example.com`, `*.test`), no personal data, no names beyond the repo
owner's. `scripts/check-public.sh` enforces it in CI over files and history; never weaken it.
Apps own their values and pass them in.

## Rules
1. Every change is pushed straight to `main`: no pull requests (since 2026-12-02). Before the
   push: small commits; `git pull --rebase origin main` (never a merge, never a force-push); run
   the checks under "Build and test" that cover your change; a Sonnet 5.5 subagent
   (`anthropic/claude-sonnet-5-5`) that did not write the change reviews
   `git diff origin/main...HEAD`, and no High finding is left open; every commit carries the
   trailers `Thread: <Capy thread code>`, `Issue: <issue code>` and `Tested: <one line: what ran
   and its result>`. Push with `scripts/push-main.sh`, never a bare `git push`: it refuses a push
   that isn't `origin/main` plus your commits in a straight line, a commit without the trailers,
   a skip marker (`[ci skip]` and the like would suppress CI), anything `scripts/check-public.sh`
   catches (it runs before the push, because CI's copy runs only once the commit is public) and
   a push onto a red `main`. CI
   runs on the push. Watch your commit's runs (`gh run list --commit <sha>`; in a Capy thread,
   `tools.capy.subscribe` to `workflow_run` on `main`); a red run is yours to fix forward or
   `git revert` at once, pushed with `scripts/push-main.sh --onto-red`. Nobody else pushes onto
   a red `main`.
2. GitHub Actions costs nothing: this public repo runs only on GitHub's standard runners, which are free
   for public repositories. Never attach a self-hosted runner to it (anyone can open a pull request on a
   public repo), and never add a larger or paid runner label.
3. Packages never read `Bundle.main` or keep singletons; config comes in through initialisers
   (`AuthConfig.fromBundle` is a helper the app calls).
4. Everything in `RakAuth` builds and tests on Linux. Apple-only code sits behind
   `#if canImport(...)`. Watch devices are 32-bit `Int`: no literals or arithmetic beyond
   `Int32` in code the watch links.
5. User-facing copy in the kit names no app. Apps map `AuthError.kind` to their own copy.
6. Versioning: tags `v0.MINOR.PATCH` cover every product. Add a `CHANGELOG.md` entry with every
   change; a breaking change bumps MINOR and says how to migrate. Apps pin an exact version.

## Build and test
```sh
swift build && swift test           # Mac host or Linux
scripts/lint.sh [--fix]             # swift-format, same as CI
scripts/check-public.sh             # files and history
cd Examples/Sample && xcodebuild build -scheme RakAuthSample \
  -destination 'generic/platform=watchOS' -configuration Release CODE_SIGNING_ALLOWED=NO
```
