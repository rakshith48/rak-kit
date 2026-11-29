// rak-mcp: the one MCP server for every app. Deployed from this folder (wrangler.toml); the app
// registry and the identity issuer are deploy-time vars, never in this repo:
//   APPS             [{"prefix":"grak","name":"GRak Reader","url":"https://<ref>.supabase.co/functions/v1/mcp"}, …]
//   IDENTITY_ISSUER  https://<identity-ref>.supabase.co/auth/v1
//
// Routes: the protected-resource metadata (RFC 9728) at /.well-known/oauth-protected-resource[/mcp]
// and /mcp/.well-known/oauth-protected-resource; POST /mcp for JSON-RPC. Dynamic client
// registration, consent and tokens are the identity project's, so the hub has no OAuth code.

import {
  bearer,
  corsHeaders,
  createTokenVerifier,
  metadataPreflight,
  originAllowed,
  protectedResourceMetadata,
  TokenError,
  unauthorized,
  type VerifyToken,
} from "../../../deno/mcp/mod.ts";
import {
  type App,
  type Config,
  initializeResult,
  type JsonRpcId,
  type JsonRpcRequest,
  ok,
  parseConfig,
  prefixTools,
  readReply,
  route,
  rpcError,
  type Tool,
  toolError,
} from "./hub.ts";

export interface Env {
  APPS?: string;
  IDENTITY_ISSUER?: string;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const METADATA_PATHS = new Set([
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/mcp/.well-known/oauth-protected-resource",
]);
const LIST_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 60_000;
const MAX_BODY_BYTES = 1_000_000;

const log = (stage: string, data: Record<string, unknown>) =>
  console.log(JSON.stringify({ fn: "rak-mcp", stage, ...data }));

export function createHandler(fetcher: Fetch = (input, init) => fetch(input, init)) {
  let cached: { key: string; config: Config; verify: VerifyToken } | undefined;
  const setup = (env: Env) => {
    const key = `${env.APPS}|${env.IDENTITY_ISSUER}`;
    if (cached?.key !== key) {
      const config = parseConfig(env);
      cached = {
        key,
        config,
        verify: createTokenVerifier({
          issuers: [{ issuer: config.identityIssuer }],
          requireClientId: true,
          fetch: fetcher,
        }),
      };
    }
    return cached;
  };

  return async function handle(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const { config, verify } = setup(env);
    const resource = `${url.origin}/mcp`;
    const metadataUrl = `${url.origin}/.well-known/oauth-protected-resource/mcp`;

    if (METADATA_PATHS.has(url.pathname)) {
      if (req.method === "OPTIONS") return metadataPreflight();
      if (req.method === "GET") return protectedResourceMetadata(resource, [config.identityIssuer]);
      return new Response(null, { status: 405, headers: { Allow: "GET, OPTIONS" } });
    }
    if (url.pathname === "/") {
      return Response.json({ mcp: resource, apps: config.apps.map((a) => ({ prefix: a.prefix, name: a.name })) });
    }
    if (url.pathname !== "/mcp") return Response.json({ error: "not found" }, { status: 404 });
    if (req.method !== "POST") {
      return Response.json({ error: "POST JSON-RPC to this endpoint" }, { status: 405, headers: { Allow: "POST" } });
    }
    if (!originAllowed(req.headers.get("Origin"))) {
      return Response.json({ error: "origin not allowed" }, { status: 403 });
    }

    const token = bearer(req);
    if (!token) return unauthorized(metadataUrl);
    try {
      await verify(token);
    } catch (e) {
      if (!(e instanceof TokenError)) throw e;
      if (e.transient) {
        return Response.json({ error: "sign-in is briefly unavailable; try again" }, {
          status: 503,
          headers: { "Retry-After": "30" },
        });
      }
      return unauthorized(metadataUrl, e.reason);
    }

    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) {
      return Response.json(rpcError(null, -32600, "request too large"), { status: 413 });
    }
    let message: JsonRpcRequest;
    try {
      message = JSON.parse(text);
    } catch {
      return Response.json(rpcError(null, -32700, "parse error"), { status: 400 });
    }
    if (Array.isArray(message) || message?.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return Response.json(rpcError(null, -32600, "send one JSON-RPC 2.0 message per request"), { status: 400 });
    }
    if (message.id === undefined || message.id === null) return new Response(null, { status: 202 });
    const id = message.id;
    const version = req.headers.get("MCP-Protocol-Version");
    const upstream = (app: App, method: string, params: unknown, timeout: number) =>
      call(fetcher, app, token, version, method, params, timeout);

    switch (message.method) {
      case "initialize":
        return Response.json(ok(id, initializeResult(config.apps, message.params?.protocolVersion)));
      case "ping":
        return Response.json(ok(id, {}));
      case "tools/list": {
        if (message.params?.cursor) return Response.json(ok(id, { tools: [] }));
        const lists = await Promise.all(config.apps.map(async (app) => {
          const tools: Tool[] = [];
          let cursor: unknown;
          for (let page = 0; page < 5; page++) {
            const reply = await upstream(app, "tools/list", cursor ? { cursor } : {}, LIST_TIMEOUT_MS);
            const result = reply.result as { tools?: Tool[]; nextCursor?: unknown } | undefined;
            if (!result?.tools) {
              log("list_failed", { app: app.prefix, error: reply.error ?? "no tools" });
              return [];
            }
            tools.push(...result.tools);
            if (!(cursor = result.nextCursor)) break;
          }
          return prefixTools(app, tools);
        }));
        return Response.json(ok(id, { tools: lists.flat() }));
      }
      case "tools/call": {
        const target = route(config.apps, message.params?.name);
        if (!target) return Response.json(rpcError(id, -32602, `unknown tool: ${String(message.params?.name)}`));
        const reply = await upstream(
          target.app,
          "tools/call",
          { ...message.params, name: target.tool },
          CALL_TIMEOUT_MS,
        );
        if (reply.result) return Response.json(ok(id, reply.result));
        const error = reply.error as { message?: string } | undefined;
        return Response.json(ok(id, toolError(target.app, error?.message ?? "no answer")));
      }
      default:
        return Response.json(rpcError(id, -32601, `method not found: ${message.method}`));
    }
  };
}

/** One JSON-RPC request to an app's MCP function with the caller's own bearer token. */
async function call(
  fetcher: Fetch,
  app: App,
  token: string,
  version: string | null,
  method: string,
  params: unknown,
  timeout: number,
): Promise<{ result?: unknown; error?: unknown }> {
  const started = Date.now();
  const id = 1;
  try {
    const response = await fetcher(app.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(version ? { "MCP-Protocol-Version": version } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: AbortSignal.timeout(timeout),
    });
    const body = await response.text();
    log("upstream", { app: app.prefix, method, status: response.status, ms: Date.now() - started });
    if (response.status === 401 || response.status === 403) {
      return { error: { message: `refused the sign-in (${response.status}); reconnect this server` } };
    }
    const reply = readReply(response.headers.get("Content-Type") ?? "", body, id as JsonRpcId);
    if (!reply) return { error: { message: `answered ${response.status} without a result` } };
    return reply;
  } catch (e) {
    const timedOut = e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError");
    log("upstream_failed", { app: app.prefix, method, error: e instanceof Error ? e.name : "unknown" });
    return { error: { message: timedOut ? "didn't answer in time" : "is unreachable right now" } };
  }
}

/** The handler with CORS for browser MCP clients on allowed origins: preflights and every answer. */
export function withCors(handle: (req: Request, env: Env) => Promise<Response>) {
  return async (req: Request, env: Env): Promise<Response> => {
    const cors = corsHeaders(req.headers.get("Origin"));
    if (!cors["Access-Control-Allow-Origin"]) return await handle(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const res = await handle(req, env);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  };
}

const handle = withCors(createHandler());
export default { fetch: (req: Request, env: Env) => handle(req, env) };
