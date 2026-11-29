// The HTTP edges an MCP server needs around its tools: OAuth protected-resource metadata (RFC 9728)
// so a client can find the authorization server, the 401 that points at it, and the Origin check
// the MCP spec asks for against DNS rebinding. No dependencies.

/** Hosts of the AI clients that call MCP servers from a browser. Apps add their own. */
export const AI_CLIENT_HOSTS: readonly string[] = [
  "claude.ai",
  "claude.com",
  "anthropic.com",
  "chatgpt.com",
  "openai.com",
  "capy.ai",
];

const METADATA_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, mcp-protocol-version",
  "Access-Control-Max-Age": "86400",
};

/** The protected-resource metadata document for `resource`, readable cross-origin. */
export function protectedResourceMetadata(resource: string, authorizationServers: string[]): Response {
  return Response.json({
    resource,
    authorization_servers: authorizationServers,
    bearer_methods_supported: ["header"],
  }, { headers: { ...METADATA_CORS, "Cache-Control": "public, max-age=300" } });
}

/** The answer to a CORS preflight on the metadata document. */
export function metadataPreflight(): Response {
  return new Response(null, { status: 204, headers: METADATA_CORS });
}

/**
 * A 401 that tells an MCP client where to start the OAuth flow. With `description`, the token
 * was present and refused (error="invalid_token"); without it, there was no token.
 */
export function unauthorized(resourceMetadataUrl: string, description?: string): Response {
  const quoted = (s: string) => s.replace(/["\\\r\n]/g, " ");
  const challenge = description
    ? `Bearer error="invalid_token", error_description="${
      quoted(description)
    }", resource_metadata="${resourceMetadataUrl}"`
    : `Bearer resource_metadata="${resourceMetadataUrl}"`;
  return Response.json(
    description ? { error: "invalid_token", error_description: description } : { error: "unauthorized" },
    { status: 401, headers: { "WWW-Authenticate": challenge } },
  );
}

/**
 * CORS for a browser MCP client on an allowed origin, for its preflight and every response (401s
 * included, with WWW-Authenticate readable). Empty for any other origin and for server-side calls.
 */
export function corsHeaders(origin: string | null, hosts: readonly string[] = AI_CLIENT_HOSTS): Record<string, string> {
  if (origin === null || !originAllowed(origin, hosts)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id",
    "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

/**
 * Whether a request's Origin may call the server: none (a server-side client), localhost, or
 * https on one of `hosts` or a subdomain of one.
 */
export function originAllowed(origin: string | null, hosts: readonly string[] = AI_CLIENT_HOSTS): boolean {
  if (origin === null) return true;
  try {
    const u = new URL(origin);
    if (u.hostname === "localhost" || u.hostname === "127.0.0.1") return true;
    return u.protocol === "https:" && hosts.some((h) => u.hostname === h || u.hostname.endsWith("." + h));
  } catch {
    return false;
  }
}
