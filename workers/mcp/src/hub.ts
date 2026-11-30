// The one MCP server for all of Rak's apps (plan §3.2, option B). It holds no tokens and no state:
// an AI client signs in once through the identity project's OAuth server, and the hub forwards
// that same bearer to each app's own MCP function, which keeps its own rules, write caps and
// database. Tools are listed with the app's prefix (grak_list_items) and calls are routed back by
// it. Pure logic here; index.ts does the HTTP.

export interface App {
  /** Lowercase letters and digits; tool names become `<prefix>_<tool>`. */
  prefix: string;
  /** Shown in tool titles and descriptions, and in errors. */
  name: string;
  /** The app's MCP endpoint (Streamable HTTP). */
  url: string;
}

export interface Config {
  apps: App[];
  /** The identity project's Auth URL: the authorization server, and the only issuer trusted. */
  identityIssuer: string;
  /** Origins that proxy to the hub (an external rewrite on the apps' web origin), from PUBLIC_ORIGINS. */
  publicOrigins: string[];
  /** The identity project's publishable key: the hub asks it whether a token's session is still alive. */
  identityAnonKey: string;
}

/** Reads the deploy-time configuration (Worker vars APPS, IDENTITY_ISSUER, IDENTITY_ANON_KEY); throws on anything off. */
export function parseConfig(
  env: { APPS?: string; IDENTITY_ISSUER?: string; IDENTITY_ANON_KEY?: string; PUBLIC_ORIGINS?: string },
): Config {
  const apps = JSON.parse(env.APPS ?? "[]") as App[];
  if (!Array.isArray(apps) || !apps.length) throw new Error("APPS must list at least one app");
  const seen = new Set<string>();
  for (const app of apps) {
    if (!/^[a-z][a-z0-9]{0,15}$/.test(app?.prefix ?? "")) throw new Error(`bad app prefix: ${app?.prefix}`);
    if (seen.has(app.prefix)) throw new Error(`duplicate app prefix: ${app.prefix}`);
    seen.add(app.prefix);
    if (typeof app.name !== "string" || !app.name || app.name.length > 60) {
      throw new Error(`bad app name: ${app.prefix}`);
    }
    if (!/^https:\/\/[^/]+\/\S*$/.test(app.url ?? "")) throw new Error(`app url must be https: ${app.prefix}`);
  }
  const identityIssuer = (env.IDENTITY_ISSUER ?? "").replace(/\/+$/, "");
  if (!/^https:\/\/[^/]+\/auth\/v1$/.test(identityIssuer)) throw new Error("IDENTITY_ISSUER must be an https Auth URL");
  const publicOrigins = (env.PUBLIC_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const origin of publicOrigins) {
    if (!/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(origin)) {
      throw new Error(`PUBLIC_ORIGINS must be https origins: ${origin}`);
    }
  }
  const identityAnonKey = env.IDENTITY_ANON_KEY ?? "";
  if (!/^[A-Za-z0-9._-]{20,}$/.test(identityAnonKey)) {
    throw new Error("IDENTITY_ANON_KEY must be the identity project's publishable key");
  }
  return { apps, identityIssuer, publicOrigins, identityAnonKey };
}

/**
 * The apps an endpoint serves: /mcp serves every app; /mcp/<prefix> serves that app alone, so an AI
 * client can connect one app as its own connector (a bank's tools only where they're wanted).
 */
export function appsFor(apps: App[], path: string): App[] | null {
  if (path === "/mcp") return apps;
  const match = /^\/mcp\/([a-z][a-z0-9]{0,15})$/.exec(path);
  const app = match && apps.find((a) => a.prefix === match[1]);
  return app ? [app] : null;
}

/**
 * The origin a client reached the hub on. A proxy on one of PUBLIC_ORIGINS (Vercel's external
 * rewrite on the apps' web origin) sends the hub its own host in Host and the client's in
 * X-Forwarded-Host; the protected-resource metadata must name the URL the client connected to, or
 * MCP clients refuse it. Any other forwarded host is ignored, so the hub's own URL keeps naming
 * itself.
 */
export function publicOrigin(requestOrigin: string, forwardedHost: string | null, publicOrigins: string[]): string {
  const host = forwardedHost?.split(",")[0].trim().toLowerCase();
  const claimed = host ? `https://${host}` : null;
  return claimed && publicOrigins.includes(claimed) ? claimed : requestOrigin;
}

export type JsonRpcId = string | number;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: JsonRpcId | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface Tool {
  name: string;
  title?: string;
  description?: string;
  [field: string]: unknown;
}

/** MCP tool names: 1 to 128 of [A-Za-z0-9_.-]. */
export const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

/** An app's tools as the hub lists them: prefixed names, the app named in title and description. */
export function prefixTools(app: App, tools: Tool[]): Tool[] {
  return tools.flatMap((tool) => {
    if (typeof tool?.name !== "string") return [];
    const name = `${app.prefix}_${tool.name}`;
    if (!TOOL_NAME.test(name)) return [];
    return [{
      ...tool,
      name,
      title: `${app.name}: ${tool.title ?? tool.name}`,
      description: `[${app.name}] ${tool.description ?? ""}`.trimEnd(),
    }];
  });
}

/** Which app a prefixed tool name belongs to, and the app's own name for it. */
export function route(apps: App[], name: unknown): { app: App; tool: string } | null {
  if (typeof name !== "string") return null;
  const at = name.indexOf("_");
  if (at < 1) return null;
  const app = apps.find((a) => a.prefix === name.slice(0, at));
  const tool = name.slice(at + 1);
  return app && tool ? { app, tool } : null;
}

/** Protocol versions the hub speaks; it answers in the client's version when it knows it. */
export const PROTOCOL_VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18"];

/** The version the hub speaks to every app, whatever the client chose: only tools/list and tools/call cross. */
export const UPSTREAM_PROTOCOL_VERSION = "2025-11-25";

export function initializeResult(apps: App[], requested: unknown) {
  return {
    protocolVersion: PROTOCOL_VERSIONS.includes(String(requested)) ? String(requested) : PROTOCOL_VERSIONS[0],
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: "rak", title: "Rak's apps", version: "0.10.0" },
    instructions: "Tools from each of Rak's apps, named <app>_<tool>: " +
      apps.map((a) => `${a.prefix}_ for ${a.name}`).join(", ") +
      ". An app lists no tools for a person it has nothing for. Each app keeps its own limits; an error names the app" +
      " it came from.",
  };
}

export const ok = (id: JsonRpcId, result: unknown) => ({ jsonrpc: "2.0" as const, id, result });
export const rpcError = (id: JsonRpcId | null, code: number, message: string) => ({
  jsonrpc: "2.0" as const,
  id,
  error: { code, message },
});
/** A tool result that failed, naming the app, so the AI client reads it as the tool's answer. */
export const toolError = (app: App, message: string) => ({
  content: [{ type: "text", text: `${app.name}: ${message}` }],
  isError: true,
});

/**
 * The JSON-RPC response for `id` in an upstream reply, which a Streamable HTTP server sends as
 * plain JSON or as a server-sent event stream.
 */
export function readReply(contentType: string, body: string, id: JsonRpcId): Record<string, unknown> | null {
  const messages: unknown[] = [];
  if (contentType.includes("text/event-stream")) {
    for (const event of body.split(/\r?\n\r?\n/)) {
      const data = event.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join(
        "\n",
      );
      if (!data) continue;
      try {
        messages.push(JSON.parse(data));
      } catch {
        // not JSON: skip
      }
    }
  } else {
    try {
      const parsed = JSON.parse(body);
      messages.push(...(Array.isArray(parsed) ? parsed : [parsed]));
    } catch {
      return null;
    }
  }
  const reply = messages.find((m) =>
    (m as { id?: unknown })?.id === id && ("result" in (m as object) || "error" in (m as object))
  );
  return (reply as Record<string, unknown>) ?? null;
}
