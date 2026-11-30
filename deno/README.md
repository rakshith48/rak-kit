# deno/

Deno modules that apps vendor into their Supabase Edge Functions, and that the Workers in
[workers/](../workers/README.md) import directly. No dependencies: WebCrypto and `fetch` only, so they run on Supabase
Edge Functions, Cloudflare Workers and Node alike.

## mcp/

The MCP scaffold: the parts of an MCP server that aren't its tools.

| File         | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `token.ts`   | `createTokenVerifier({ issuers })` verifies Supabase Auth access tokens from one or more trusted projects against each one's JWKS: ES256 only (P-256 keys; RS256, PS256 and HS256 are refused, and RSA keys in a JWKS are never loaded) with a `kid`, exact `iss`, `exp`/`nbf`, `aud`, `role`, `sub`, and optionally an OAuth `client_id`. Keys are cached for 10 minutes and refetched once for an unknown `kid` (30 s cooldown). `bearer(req)` reads the token. |
| `http.ts`    | `protectedResourceMetadata` (RFC 9728), `unauthorized` (the 401 with `WWW-Authenticate: Bearer resource_metadata=…`), `metadataPreflight`, and `originAllowed` with `AI_CLIENT_HOSTS`.                                                                                                                                                                                                                                                                            |
| `session.ts` | `createSessionCheck({ issuer, apiKey })` asks the issuer whether a verified token's session is still alive (`GET <issuer>/user` with the token and the publishable key), caching each session's answer for 60 s: a disconnected AI app or a signed-out session is refused within a minute instead of when its token expires. A failure to ask is a transient `TokenError` (answer 503).                                                                           |

An app's function trusting the identity project as well as its own:

```ts
import { bearer, createTokenVerifier, TokenError } from "../_kit/mcp/mod.ts";

const verify = createTokenVerifier({
  issuers: [{ issuer: `${Deno.env.get("SUPABASE_URL")}/auth/v1` }, { issuer: IDENTITY_ISSUER }],
  requireClientId: true,
});
const claims = await verify(bearer(req) ?? ""); // throws TokenError with a reason safe to show
```

## Vendoring

Apps copy a tagged version with [`scripts/kit-sync.sh`](../scripts/kit-sync.sh) into `supabase/functions/_kit/` (the
`.ts` files without tests, plus a `VERSION` file naming the tag and its commit), and check the copy in CI with
`kit-sync.sh --check`; fetch the script by commit, not by tag. Supabase's bundler then needs nothing new, and a broken
kit can't reach a deploy by itself.

A verified token says which project and which user, nothing more: every Supabase project puts the same `aud` and `role`
on its tokens, so authorise the `(iss, sub)` pair yourself (an app's database does, with the same user id in each
project).

Tests: `cd deno && deno task check` (fmt, lint, type check, tests; no network).
