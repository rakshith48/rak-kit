# rak-account: the account pages every app shares

Sign-in, OAuth consent and connected AI apps for every app on the identity project, on the apps' one web origin. The
apps' web host sends `/account` and `/account/*` here with an external rewrite, so the pages are same-origin with the
apps; the Worker's own workers.dev URL serves the same pages.

| Path                               | What it is                                                                                                                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/account`                         | Sign in with an emailed code (or the email's link), then see your apps, link the accounts in `LINKS`, and see the AI apps you've connected, with **Disconnect**                                                                      |
| `/account/oauth/consent`           | The identity project's OAuth consent page (set its authorization path to this). One consent covers every app in `APPS`; it never approves on its own, and offers Allow only to an AI app whose return address is on the list (below) |
| `/account/<anything else>`         | 302 to `/account`, so a retired page (such as Tempo's own consent page, until 2026-11-30) lands on the account page; a missing file under `/account/assets/` is a 404                                                                |
| `/account/assets/account.{js,css}` | The one script and stylesheet                                                                                                                                                                                                        |

- **Security.** One HTML shell, one script and one stylesheet, under a CSP with no inline script or style, `connect-src`
  only the identity project's Supabase, `frame-ancestors 'none'` and `form-action 'none'`. The script talks only to
  Supabase Auth's REST API with the public anon key and keeps the access token in `sessionStorage` under
  `account.session.identity`. A decision's redirect is refused if it uses a browser-internal scheme (`javascript:`,
  `data:`, …).
- **Who can sign in.** The code request sends `create_user: false`, so only people the project already has get a code. A
  session arriving in the URL fragment (the email's link) is adopted only by a browser that asked for a code on this
  origin within the hour (a `localStorage` marker), so a link someone else sends you can't sign you in as them.
- **Which AI apps can be connected.** A request is judged by where it returns, never by the app's name: Allow is shown
  only when the return address is https on exactly one of `RETURN_HOSTS`, http on this computer (`localhost`,
  `127.0.0.1`, `[::1]`: desktop apps), or a custom scheme in `RETURN_SCHEMES`. Anything else gets a step saying the app
  isn't one this page connects, and the consent API is never called. The return address is checked again before a
  decision is sent and on the address the decision returns. The consent step's headline is that address, and the app's
  self-chosen name is shown as just that.
- **What a consent grants**, in plain words: reading everything the person can see in the `APPS`, adding and changing
  things there, and, for each `LINKS` account the person has linked, its `data` once they switch it on for that app.
- **A sign-in link nobody asked for** that lands on the consent page drops the connection request with it (the person is
  told to start again from their AI app); on the home page it only asks for a code.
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

| Request                                       | Answer                                                                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `GET /link`                                   | `{"linked": false}` or `{"linked": true, "account": "<what to show>"}`                                                 |
| `POST /link/send` `{"email"}`                 | `{}` once the service is sending a sign-in link to that address                                                        |
| `POST /link` `{"email", "link"}`              | `{"linked": true, "account"}` once the pasted link signed in                                                           |
| `DELETE /link`                                | `{"linked": false}`; the backend forgets the credential and switches it off for every AI app                           |
| `GET /link/clients?among=<ids>`               | `{"clients": [<client_id>, …]}`: the AI apps (OAuth client ids) that may use it; `among` lists the apps the page shows |
| `POST /link/clients` `{"client_id", "among"}` | switches it on for that app; answers the new list                                                                      |
| `DELETE /link/clients?client_id=…&among=…`    | switches it off for that app; answers the new list                                                                     |
| any failure                                   | a non-2xx status with `{"error": "<shown to the person as it is>"}`; the page stays signed in                          |

A backend must key the credential on the verified `(iss, sub)` of the session, never on anything in the body, refuse
OAuth-client tokens (a `client_id` claim) so an AI app can't link, unlink or switch itself on, keep its own allowlist of
outside accounts, and answer CORS for this page's origins only. It serves its tools only to AI apps the person has
switched on: each connected app on the home page has a **Can use …** switch per linked account, a new app starts with it
off, and **Disconnect** switches it off first. The consent page reads `GET /link` to name a linked account among what a
consent grants. Both pages take a backend at its word: one that doesn't implement `/link/clients` shows "couldn't check"
on the switch, and the page can't stop it serving an app. Likewise the home page's "stops the app within a minute" holds
where the token's session is checked (the hub, and any backend using `deno/mcp/session.ts`); a backend that only
verifies the signature serves a disconnected app's token until it expires, up to an hour.

## Configuration

Deploy-time vars, never committed (this repo is public):

| Var                 | Value                                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `IDENTITY_URL`      | `https://<identity-ref>.supabase.co`                                                                                                                                     |
| `IDENTITY_ANON_KEY` | its anon or publishable key                                                                                                                                              |
| `BRAND`             | the name at the top of every page                                                                                                                                        |
| `APPS`              | `[{"prefix":"…","name":"…","home":"/<path>"}, …]` (`home` optional: a path or an https URL)                                                                              |
| `LINKS`             | optional: `[{"prefix":"…","name":"…","url":"https://<backend origin>","data":"…"}, …]` (see above; `data` is optional plain words for what an AI app reaches through it) |
| `RETURN_HOSTS`      | optional, comma-separated exact https hosts an AI app's consent may return to (no subdomains); defaults to `RETURN_HOSTS_DEFAULT` in `src/config.ts`                     |
| `RETURN_SCHEMES`    | optional, comma-separated custom app schemes a consent may return to; none by default                                                                                    |

```sh
deno task check   # fmt, lint, type-check, unit tests
npx wrangler deploy --var IDENTITY_URL:… --var IDENTITY_ANON_KEY:… --var BRAND:… --var APPS:'[…]' [--var LINKS:'[…]'] \
  [--var RETURN_HOSTS:…] [--var RETURN_SCHEMES:…]
```

The identity project's redirect allowlist must hold `https://<web origin>/account/**` for the emailed link to come back
to the page; the code works either way.
