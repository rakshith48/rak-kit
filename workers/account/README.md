# rak-account: the account pages every app shares

Sign-in, OAuth consent and connected AI apps for every app on the identity project, on the apps' one web origin. The
apps' web host sends `/account` and `/account/*` here with an external rewrite, so the pages are same-origin with the
apps; the Worker's own workers.dev URL serves the same pages.

| Path                               | What it is                                                                                                                                                            |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/account`                         | Sign in with an emailed code (or the email's link), then see your apps, link the accounts in `LINKS`, and see the AI apps you've connected, with **Disconnect**       |
| `/account/oauth/consent`           | The identity project's OAuth consent page (set its authorization path to this). One consent covers every app in `APPS`; it never approves on its own                  |
| `/account/<anything else>`         | 302 to `/account`, so a retired page (such as Tempo's own consent page, until 2026-11-30) lands on the account page; a missing file under `/account/assets/` is a 404 |
| `/account/assets/account.{js,css}` | The one script and stylesheet                                                                                                                                         |

- **Security.** One HTML shell, one script and one stylesheet, under a CSP with no inline script or style, `connect-src`
  only the identity project's Supabase, `frame-ancestors 'none'` and `form-action 'none'`. The script talks only to
  Supabase Auth's REST API with the public anon key and keeps the access token in `sessionStorage` under
  `account.session.identity`. A decision's redirect is refused if it uses a browser-internal scheme (`javascript:`,
  `data:`, …).
- **Who can sign in.** The code request sends `create_user: false`, so only people the project already has get a code. A
  session arriving in the URL fragment (the email's link) is adopted only by a browser that asked for a code on this
  origin within the hour (a `localStorage` marker), so a link someone else sends you can't sign you in as them.
- **Copy names no app**: names come from `BRAND`, `APPS` and `LINKS`.

## Linked accounts

Some apps' backends act for a person with an account that person holds elsewhere (a third-party service with its own
sign-in), so an AI app connected through the hub can only use that app once the person has linked their account there.
Each entry in `LINKS` adds a row under **Linked accounts** on the home page: _Not linked_ with **Link**, or _Linked as
…_ with **Unlink**. Linking asks the backend to have the service email the person a sign-in link, and the person pastes
that link back on the page; the page never asks for a password and never sees the credential the backend keeps.

The page calls the backend's link API at `<url>/link` with the person's identity session (`Authorization: Bearer`), and
nothing else. That is the person's whole session, good for the identity project's own APIs until it expires, so list
only first-party backends you run in `LINKS`. CSP `connect-src` on the home page allows exactly the identity project and
each `LINKS` origin. The backend:

| Request                          | Answer                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------- |
| `GET /link`                      | `{"linked": false}` or `{"linked": true, "account": "<what to show>"}`                        |
| `POST /link/send` `{"email"}`    | `{}` once the service is sending a sign-in link to that address                               |
| `POST /link` `{"email", "link"}` | `{"linked": true, "account"}` once the pasted link signed in                                  |
| `DELETE /link`                   | `{"linked": false}`; the backend forgets the credential                                       |
| any failure                      | a non-2xx status with `{"error": "<shown to the person as it is>"}`; the page stays signed in |

A backend must key the credential on the verified `(iss, sub)` of the session, never on anything in the body, refuse
OAuth-client tokens (a `client_id` claim) so an AI app can't link or unlink for a person, keep its own allowlist of
outside accounts, and answer CORS for this page's origins only.

## Configuration

Deploy-time vars, never committed (this repo is public):

| Var                 | Value                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `IDENTITY_URL`      | `https://<identity-ref>.supabase.co`                                                        |
| `IDENTITY_ANON_KEY` | its anon or publishable key                                                                 |
| `BRAND`             | the name at the top of every page                                                           |
| `APPS`              | `[{"prefix":"…","name":"…","home":"/<path>"}, …]` (`home` optional: a path or an https URL) |
| `LINKS`             | optional: `[{"prefix":"…","name":"…","url":"https://<backend origin>"}, …]` (see above)     |

```sh
deno task check   # fmt, lint, type-check, unit tests
npx wrangler deploy --var IDENTITY_URL:… --var IDENTITY_ANON_KEY:… --var BRAND:… --var APPS:'[…]' [--var LINKS:'[…]']
```

The identity project's redirect allowlist must hold `https://<web origin>/account/**` for the emailed link to come back
to the page; the code works either way.
