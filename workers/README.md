# workers/

Cloudflare Workers deployed from this repo, both on the free plan with no bindings:

- [`mcp/`](mcp/README.md): rak-mcp, the one MCP server for every app.
- [`account/`](account/README.md): rak-account, the sign-in, OAuth consent, linked-accounts and connected-apps pages every app
  shares.

Both sit behind the apps' one web origin through external rewrites (`/mcp`, `/.well-known/oauth-protected-resource/*` and
`/account/*`) and keep their own workers.dev URLs.
