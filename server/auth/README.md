# server/auth

Auth settings as code, run against any Supabase project by its ref. Refs and secrets come from the environment; nothing
private is stored here.

| File                 | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `configure.ts`       | Applies a profile (`profiles/<name>.json` plus its `templates/`) through the Management API: SMTP host, port and login, sender (`--sender-domain`, default `app.rakramprakash.com`), OTP length and expiry, email rate limit, verify rate, email spacing, password change needs a code, `disable_signup`, email sign-in on or off (`emailSignIn`), Site URL, redirect allowlist, OAuth server, Apple client IDs, email subjects and templates. **Dry run by default** (exit 0 = no changes, 2 = changes); `--apply --confirm <ref>` writes only the keys that change, then reads back and requires an empty diff; `--capture` writes a project's current settings as a profile. |
| `people.ts`          | The access allowlist. `list` (read-only), `add <email>` (identity project first, then each app with the same user id), `remove <email> --yes` (from every project in `RAK_AUTH_PROJECTS`). Where a profile closes sign-up, only people added here can sign in; both profiles close it.                                                                                                                                                                                                                                                                                                                                                                                          |
| `templates/neutral/` | The shared sign-in email the identity project (`grak` profile) sends for every app: code first, link second, the app named from `{{ .RedirectTo }}` (Fitness, Reader, else "your account"), from "Rak Apps".                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## Running

```sh
# a Supabase personal access token, read inline so it stays out of the shell's environment; on a
# Mac where the Supabase CLI is signed in:
token() {
  local t; t=$(security find-generic-password -s 'Supabase CLI' -a supabase -w)
  case $t in go-keyring-base64:*) printf %s "${t#go-keyring-base64:}" | base64 -d ;; *) printf %s "$t" ;; esac
}

read=(--allow-net=api.supabase.com --allow-env=SUPABASE_ACCESS_TOKEN,SMTP_PASS --allow-read=server/auth)
SUPABASE_ACCESS_TOKEN=$(token) deno run "${read[@]}" server/auth/configure.ts --profile tempo --ref <ref>
SUPABASE_ACCESS_TOKEN=$(token) SMTP_PASS=… deno run "${read[@]}" server/auth/configure.ts --profile tempo --ref <ref> \
  --apply --confirm <ref>
SUPABASE_ACCESS_TOKEN=$(token) deno run "${read[@]}" --allow-write=server/auth server/auth/configure.ts --profile tempo \
  --ref <ref> --capture   # overwrites profiles/tempo.json and templates/tempo/: review the diff

people=('--allow-net=api.supabase.com,*.supabase.co' --allow-env=SUPABASE_ACCESS_TOKEN,RAK_AUTH_PROJECTS)
export RAK_AUTH_PROJECTS="grak=<ref>,tempo=<ref>"
SUPABASE_ACCESS_TOKEN=$(token) deno run "${people[@]}" server/auth/people.ts list --identity grak
SUPABASE_ACCESS_TOKEN=$(token) deno run "${people[@]}" server/auth/people.ts add someone@example.com --identity grak \
  --apps tempo --dry-run
```

The API returns `smtp_pass` as a hash, so the script never compares or prints it; pass `SMTP_PASS` only when you mean to
set it. A change to the SMTP host, port or login needs it, so a new login never goes out with the old password. Apple's
bundle IDs are written comma-separated into the provider's client ID, with the additional client IDs empty: that is how
the Management API stores the list, and a change sends both keys in one patch. Apple off with no client IDs clears both.

`emailSignIn: false` (default true) turns the email provider off: the `tempo` profile uses it, with Apple and the OAuth
server off too, so Tempo's project keeps its people (every foreign key points at them) and signs nobody in. The identity
project (`grak` profile) signs everyone in, by emailed code or link only since 2026-11-30.

Tests: `cd server && deno task check` (fmt, lint, type check, tests; no network).
