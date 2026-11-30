# rak-mcp: one MCP server for every app

One URL to add to an AI client (Claude, ChatGPT, Cursor, any MCP client) for all of Rak's apps. The hub signs nobody in
and stores nothing. A client connects with an OAuth token from the identity project, and the hub checks it and passes
the same token to each app's own MCP function. Each app checks the token again, applies its own row-level security, and
keeps its own write caps.

```
AI client ──OAuth (DCR, consent, token)──▶ identity project (Supabase Auth OAuth server)
    │
    └─POST /mcp (Bearer) ──▶ rak-mcp ──same Bearer──▶ <app>/functions/v1/mcp   (one per app)
```

- **Tools** are every app's tools with the app's prefix: `grak_list_items`, `tempo_get_profile`. `tools/call` strips the
  prefix and sends the call to that app.
- **Discovery** follows RFC 9728. A request without a token gets a 401 whose `WWW-Authenticate` names
  `/.well-known/oauth-protected-resource/mcp`, and that names the identity project as the authorization server. Client
  registration, consent and tokens are the identity project's.
- **Tokens** must come from the identity issuer, be signed by its JWKS (ES256 only), and carry a `client_id` (an OAuth
  client's token, not an app's own session). Their session must also still be alive at the identity project
  (`deno/mcp/session.ts`, asked at most once a minute per session), so an AI app the person disconnects on the account
  page is refused within a minute, before any app is called. A refused token is a 401 the client answers by signing in
  again. A JWKS or session-check outage is a 503 with `Retry-After`, so clients don't throw a good credential away.
- **One app on its own**: `/mcp/<prefix>` serves that app's tools alone (same prefixed names), with its own
  protected-resource metadata at `/.well-known/oauth-protected-resource/mcp/<prefix>`. Add it to an AI client as a
  separate connector to keep an app's tools (a bank's, say) out of conversations that don't need them; `/mcp` keeps
  serving every app.
- **Nothing for a person** is an empty list, not an error. An app whose backend needs a person's own account with an
  outside service (linked once on the account page, `workers/account` "Linked accounts") should answer `tools/list` with
  no tools for anyone who hasn't linked it; that is the backend's rule, and the hub passes the empty list through, so
  those tools simply aren't in that person's list.
- **Write tools** reach the client exactly as the app describes them: name prefixed, title and description naming the
  app, and `inputSchema`, `annotations` (`readOnlyHint`, `destructiveHint`, …) and everything else unchanged. The
  client's own confirmation for writes is what guards them, as it is for clients connected to the app directly; the hub
  adds and removes none.
- **Failures** of one app don't break the others. If an app is down or refuses the token, its tools are missing from
  `tools/list` and its calls return a tool error that names it.
- **CORS** is sent only to the AI-client origins in `deno/mcp/http.ts`.

## Why the token passes through

The MCP spec warns against passing a client's token on to other services. The hub does pass it on, because Rak runs
every service involved: the identity project, the hub, and every app in `APPS`. The hub never adds an app at runtime,
and it sends the token only to the URLs in `APPS` and never follows a redirect, so an app can't bounce the bearer
elsewhere. Any OAuth client of the identity project that a person approved can call any listed app as that person. So
each app must still enforce its own rules: row-level security, its own write caps, and refusing people it doesn't know.

## Configuration

The registry and the issuer are deploy-time vars. They are never committed here, because this repo is public:

| Var                 | Value                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| `APPS`              | `[{"prefix":"grak","name":"GRak Reader","url":"https://<ref>.supabase.co/functions/v1/mcp"}, …]` |
| `IDENTITY_ISSUER`   | `https://<identity-ref>.supabase.co/auth/v1`                                                     |
| `IDENTITY_ANON_KEY` | the identity project's publishable key: the session check sends it as `apikey`                   |
| `PUBLIC_ORIGINS`    | optional: comma-separated https origins that proxy to the hub, for example the apps' web origin  |

Behind a proxy (an external rewrite of `/mcp` and `/.well-known/oauth-protected-resource/*` on the apps' web origin),
the hub sees its own host in `Host` and the client's in `X-Forwarded-Host`. When that forwarded host is one of
`PUBLIC_ORIGINS`, the protected-resource metadata and the 401's `resource_metadata` name that origin, because MCP
clients refuse metadata for a URL other than the one they connected to. Any other forwarded host is ignored, so the
hub's own URL keeps working as before.

```sh
deno task check                       # fmt, lint, type-check, unit tests
npx wrangler deploy --var APPS:'[…]' --var IDENTITY_ISSUER:https://<ref>.supabase.co/auth/v1 --var IDENTITY_ANON_KEY:… \
  [--var PUBLIC_ORIGINS:https://<web origin>]
```

The Worker runs on the free plan and makes no paid bindings. An app joins by adding an entry to `APPS`. Its MCP function
must accept identity-issuer tokens (the kit's `createTokenVerifier` in `deno/mcp`). An app's endpoint may be another
Worker in this account: the hub's `global_fetch_strictly_public` flag (wrangler.toml) sends that fetch over the public
internet, without which the runtime refuses it with error 1042.

## End-to-end proof

`e2e/e2e.mjs` drives the deployed hub with the official MCP SDK client. It runs discovery, client registration, one
consent (approved through the identity project's consent API, as the consent page does), the token exchange,
`tools/list` with every prefix, and a read and a write per app. With `CAPS=1` it also checks that each app's write cap
still trips through the hub. With `DIRECT_URLS` it checks that each app's own endpoint takes the same token, so clients
connected straight to an app keep working. `ABSENT_PREFIXES` names apps that have nothing for the test user (one that
needs a linked account): their tools must be absent and a call to one must come back as that app's tool error. Use a
test user's session only:

```sh
cd e2e && npm ci
HUB_URL=… IDENTITY_URL=https://<ref>.supabase.co IDENTITY_ANON_KEY=… USER_TOKEN=… [CAPS=1] [DIRECT_URLS=<app mcp url>,…] \
  [ABSENT_PREFIXES=<prefix>,…] node e2e.mjs
```
