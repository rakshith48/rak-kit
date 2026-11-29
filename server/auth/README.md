# server/auth

Auth settings as code, run against any Supabase project by its ref. Refs and secrets come from the environment; nothing
private is stored here.

| File                 | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `configure.ts`       | Applies a profile (`profiles/<name>.json` plus its `templates/`) through the Management API: SMTP host, port and login, sender (`--sender-domain`, default `app.rakramprakash.com`), OTP length and expiry, email rate limit, `disable_signup`, Site URL, redirect allowlist, OAuth server, Apple client IDs, email subjects and templates. **Dry run by default** (exit 0 = no changes, 2 = changes); `--apply` writes, then reads back and requires an empty diff; `--capture` writes a project's current settings as a profile. |
| `people.ts`          | The access allowlist. `list` (read-only), `add <email>` (identity project first, then each app with the same user id), `remove <email> --yes`. Sign-up stays closed, so only people added here can sign in.                                                                                                                                                                                                                                                                                                                        |
| `templates/neutral/` | The shared sign-in email for when one identity project serves every app: code first, link second, the app named from `{{ .RedirectTo }}`. Not applied to any project yet.                                                                                                                                                                                                                                                                                                                                                          |

## Running

```sh
# a Supabase personal access token; on a Mac where the Supabase CLI is signed in:
export SUPABASE_ACCESS_TOKEN=$(security find-generic-password -s 'Supabase CLI' -a supabase -w | sed 's/^go-keyring-base64://' | base64 -d)

deno run --allow-net --allow-env --allow-read server/auth/configure.ts --profile tempo --ref <ref>
SMTP_PASS=… deno run --allow-net --allow-env --allow-read server/auth/configure.ts --profile tempo --ref <ref> --apply

export RAK_AUTH_PROJECTS="grak=<ref>,tempo=<ref>"
deno run --allow-net --allow-env server/auth/people.ts list --identity grak
deno run --allow-net --allow-env server/auth/people.ts add someone@example.com --identity grak --apps tempo --dry-run
```

(If the keychain item isn't base64-prefixed, drop the `sed | base64 -d`.)

The API returns `smtp_pass` as a hash, so the script never compares or prints it; pass `SMTP_PASS` only when you mean to
set it. Apple's provider takes the first bundle ID as its client ID and the rest as additional client IDs.

Tests: `cd server && deno task check` (fmt, lint, type check, tests; no network).
