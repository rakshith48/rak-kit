# rak-account: the account pages every app shares

Sign-in, OAuth consent and connected AI apps for every app on the identity project, on the apps' one web origin. The
apps' web host sends `/account` and `/account/*` here with an external rewrite, so the pages are same-origin with the
apps; the Worker's own workers.dev URL serves the same pages.

| Path                               | What it is                                                                                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/account`                         | Sign in with an emailed code (or the email's link), then see your apps and the AI apps you've connected, with **Disconnect**                                                          |
| `/account/oauth/consent`           | The identity project's OAuth consent page (set its authorization path to this). One consent covers every app in `APPS`; it never approves on its own                                  |
| `/account/<realm>/oauth/consent`   | An older project's own consent page, signed in against that project, for clients still connected straight to it. Point that project's consent hostname here with a permanent redirect |
| `/account/assets/account.{js,css}` | The one script and stylesheet                                                                                                                                                         |

- **Security.** One HTML shell, one script and one stylesheet, under a CSP with no inline script or style, `connect-src`
  only the realm's Supabase, `frame-ancestors 'none'` and `form-action 'none'`. The script talks only to Supabase Auth's
  REST API with the public anon key and keeps the access token in `sessionStorage` under `account.session.<realm>`. A
  decision's redirect is refused if it uses a browser-internal scheme (`javascript:`, `data:`, …).
- **Who can sign in.** The code request sends `create_user: false`, so only people the project already has get a code. A
  session arriving in the URL fragment (the email's link) is adopted only by a browser that asked for a code on this
  origin within the hour (a `localStorage` marker), so a link someone else sends you can't sign you in as them.
- **Copy names no app**: names come from `BRAND` and `APPS`.

## Configuration

Deploy-time vars, never committed (this repo is public):

| Var                 | Value                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `IDENTITY_URL`      | `https://<identity-ref>.supabase.co`                                                        |
| `IDENTITY_ANON_KEY` | its anon or publishable key                                                                 |
| `BRAND`             | the name at the top of every page                                                           |
| `APPS`              | `[{"prefix":"…","name":"…","home":"/<path>"}, …]` (`home` optional: a path or an https URL) |
| `REALMS`            | optional: `{"<key>":{"url":"https://<ref>.supabase.co","anonKey":"…","name":"…"}}`          |

```sh
deno task check   # fmt, lint, type-check, unit tests
npx wrangler deploy --var IDENTITY_URL:… --var IDENTITY_ANON_KEY:… --var BRAND:… --var APPS:'[…]' [--var REALMS:'{…}']
```

The identity project's redirect allowlist must hold `https://<web origin>/account/**` for the emailed link to come back
to the page; the code works either way.
