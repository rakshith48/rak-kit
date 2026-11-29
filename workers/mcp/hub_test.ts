import { assert, assertEquals } from "jsr:@std/assert@1";
import { parseConfig, readReply, route } from "./src/hub.ts";
import { createHandler, withCors } from "./src/index.ts";

const ISS = "https://identity.example.com/auth/v1";
const OTHER = "https://other.example.com/auth/v1";
const APPS = [
  { prefix: "grak", name: "GRak Reader", url: "https://grak.example.com/functions/v1/mcp" },
  { prefix: "tempo", name: "Tempo", url: "https://tempo.example.com/functions/v1/mcp" },
];
const env = { APPS: JSON.stringify(APPS), IDENTITY_ISSUER: ISS };
const NOW = Math.floor(Date.now() / 1000);

const b64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const enc = (v: unknown) => b64(new TextEncoder().encode(JSON.stringify(v)));
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const jwk = { ...await crypto.subtle.exportKey("jwk", pair.publicKey), kid: "k1", alg: "ES256" };
async function token(claims: Record<string, unknown> = {}) {
  const input = `${enc({ alg: "ES256", kid: "k1", typ: "JWT" })}.${
    enc({
      iss: ISS,
      sub: "u1",
      aud: "authenticated",
      role: "authenticated",
      exp: NOW + 600,
      client_id: "c1",
      ...claims,
    })
  }`;
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(input)),
  );
  return `${input}.${b64(sig)}`;
}

type Upstream = (body: { id: number; method: string; params: Record<string, unknown> }, headers: Headers) => Response;
function hub(upstreams: Record<string, Upstream>) {
  const seen: { url: string; auth: string | null; version: string | null; body: Record<string, unknown> }[] = [];
  const handle = createHandler((url: string, init?: RequestInit) => {
    if (url === `${ISS}/.well-known/jwks.json`) return Promise.resolve(Response.json({ keys: [jwk] }));
    const headers = new Headers(init?.headers);
    const body = JSON.parse(String(init?.body));
    seen.push({ url, auth: headers.get("Authorization"), version: headers.get("MCP-Protocol-Version"), body });
    const app = APPS.find((a) => a.url === url)!;
    return Promise.resolve(upstreams[app.prefix](body, headers));
  });
  const post = async (message: unknown, opts: { auth?: string | null; origin?: string } = {}) => {
    const auth = opts.auth === undefined ? `Bearer ${await token()}` : opts.auth;
    return handle(
      new Request("https://hub.example.com/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "MCP-Protocol-Version": "2025-11-25",
          ...(auth ? { Authorization: auth } : {}),
          ...(opts.origin ? { Origin: opts.origin } : {}),
        },
        body: JSON.stringify(message),
      }),
      env,
    );
  };
  return { handle, post, seen };
}

const tools = (names: string[]) => (b: { id: number }) =>
  Response.json({
    jsonrpc: "2.0",
    id: b.id,
    result: {
      tools: names.map((n) => ({ name: n, title: n.toUpperCase(), description: `does ${n}`, inputSchema: {} })),
    },
  });
const rpc = (id: number, method: string, params: Record<string, unknown> = {}) => ({
  jsonrpc: "2.0",
  id,
  method,
  params,
});

Deno.test("metadata points at the identity project; a missing or bad token gets a 401 that points at it", async () => {
  const { handle, post } = hub({});
  const md = await handle(new Request("https://hub.example.com/.well-known/oauth-protected-resource/mcp"), env);
  assertEquals((await md.json()).authorization_servers, [ISS]);
  const alt = await handle(new Request("https://hub.example.com/mcp/.well-known/oauth-protected-resource"), env);
  assertEquals((await alt.json()).resource, "https://hub.example.com/mcp");
  const none = await post(rpc(1, "initialize"), { auth: null });
  assertEquals(none.status, 401);
  assert(none.headers.get("WWW-Authenticate")!.includes("/.well-known/oauth-protected-resource/mcp"));
  for (
    const bad of [await token({ client_id: undefined }), await token({ iss: OTHER }), await token({ exp: NOW - 600 })]
  ) {
    const res = await post(rpc(1, "initialize"), { auth: `Bearer ${bad}` });
    assertEquals(res.status, 401);
    assert(res.headers.get("WWW-Authenticate")!.includes('error="invalid_token"'));
  }
  assertEquals((await post(rpc(1, "ping"), { origin: "https://evil.example" })).status, 403);
  assertEquals((await handle(new Request("https://hub.example.com/mcp"), env)).status, 405);
});

Deno.test("initialize and ping are answered by the hub; notifications get 202", async () => {
  const { post, seen } = hub({});
  const init = await (await post(rpc(1, "initialize", { protocolVersion: "2025-06-18" }))).json();
  assertEquals(init.result.protocolVersion, "2025-06-18");
  assertEquals(init.result.capabilities, { tools: { listChanged: false } });
  assertEquals((await (await post(rpc(2, "ping"))).json()).result, {});
  assertEquals((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  assertEquals(seen.length, 0);
});

Deno.test("tools/list merges every app's tools under its prefix and leaves out an app that is down", async () => {
  const { post, seen } = hub({ grak: tools(["list_items", "save_url"]), tempo: tools(["get_stats"]) });
  const list = await (await post(rpc(7, "tools/list"))).json();
  assertEquals(list.id, 7);
  assertEquals(list.result.tools.map((t: { name: string }) => t.name), [
    "grak_list_items",
    "grak_save_url",
    "tempo_get_stats",
  ]);
  assertEquals(list.result.tools[2].title, "Tempo: GET_STATS");
  assertEquals(list.result.tools[2].description, "[Tempo] does get_stats");
  const token1 = seen[0].auth;
  assert(
    seen.every((s) => s.auth === token1 && s.version === "2025-11-25"),
    "the caller's bearer and the hub's fixed version go through",
  );

  const down = hub({ grak: () => new Response("boom", { status: 502 }), tempo: tools(["get_stats"]) });
  const partial = await (await down.post(rpc(8, "tools/list"))).json();
  assertEquals(partial.result.tools.map((t: { name: string }) => t.name), ["tempo_get_stats"]);
});

Deno.test("tools/call goes to the prefix's app with its own tool name; errors come back as that app's tool errors", async () => {
  const { post, seen } = hub({
    grak: (b) => Response.json({ jsonrpc: "2.0", id: b.id, result: { content: [{ type: "text", text: "3 items" }] } }),
    tempo: (b) =>
      new Response(
        `event: message\ndata: ${
          JSON.stringify({ jsonrpc: "2.0", id: b.id, error: { code: -32602, message: "bad args" } })
        }\n\n`,
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  });
  const res = await (await post(rpc(3, "tools/call", { name: "grak_list_items", arguments: { limit: 3 } }))).json();
  assertEquals(res, { jsonrpc: "2.0", id: 3, result: { content: [{ type: "text", text: "3 items" }] } });
  assertEquals(seen[0].url, APPS[0].url);
  assertEquals(seen[0].body.params, { name: "list_items", arguments: { limit: 3 } });
  const failed = await (await post(rpc(4, "tools/call", { name: "tempo_log_workout", arguments: {} }))).json();
  assertEquals(failed.result, { content: [{ type: "text", text: "Tempo: bad args" }], isError: true });
  const unknown = await (await post(rpc(5, "tools/call", { name: "nope_x" }))).json();
  assertEquals(unknown.error.code, -32602);
  assertEquals((await (await post(rpc(6, "resources/list"))).json()).error.code, -32601);
});

Deno.test("an app that refuses the token or doesn't answer is a tool error naming it", async () => {
  const { post } = hub({ grak: () => new Response("no", { status: 401 }), tempo: () => Response.json({ hello: 1 }) });
  const refused = await (await post(rpc(1, "tools/call", { name: "grak_get_item" }))).json();
  assertEquals(refused.result.isError, true);
  assert(refused.result.content[0].text.startsWith("GRak Reader: refused the sign-in (401)"));
  const empty = await (await post(rpc(2, "tools/call", { name: "tempo_get_stats" }))).json();
  assertEquals(empty.result.content[0].text, "Tempo: answered 200 without a result");
});

Deno.test("browser clients on allowed origins get CORS, 401s included; others don't", async () => {
  const { handle } = hub({});
  const cors = withCors(handle);
  const req = (method: string, origin: string) =>
    new Request("https://hub.example.com/mcp", {
      method,
      headers: { Origin: origin },
      body: method === "POST" ? "{}" : null,
    });
  const pre = await cors(req("OPTIONS", "https://claude.ai"), env);
  assertEquals(pre.status, 204);
  assertEquals(pre.headers.get("Access-Control-Allow-Origin"), "https://claude.ai");
  const denied = await cors(req("POST", "https://claude.ai"), env);
  assertEquals(denied.status, 401);
  assertEquals(denied.headers.get("Access-Control-Expose-Headers"), "WWW-Authenticate, Mcp-Session-Id");
  assertEquals(
    (await cors(req("OPTIONS", "https://evil.example"), env)).headers.get("Access-Control-Allow-Origin"),
    null,
  );
});

Deno.test("one app's malformed tool list doesn't take the others' tools down", async () => {
  const { post } = hub({
    grak: (b) => Response.json({ jsonrpc: "2.0", id: b.id, result: { tools: { not: "an array" } } }),
    tempo: (b) => Response.json({ jsonrpc: "2.0", id: b.id, result: { tools: [null, 7, { name: "get_profile" }] } }),
  });
  const res = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  assertEquals(res.status, 200);
  assertEquals((await res.json()).result.tools.map((t: { name: string }) => t.name), ["tempo_get_profile"]);
});

Deno.test("a JSON-RPC response from the client is accepted with 202", async () => {
  const { post } = hub({});
  assertEquals((await post({ jsonrpc: "2.0", id: 9, result: {} })).status, 202);
});

Deno.test("an identity outage is a 503, not a dead credential", async () => {
  const handle = createHandler(() => Promise.reject(new TypeError("network")));
  const res = await handle(
    new Request("https://hub.example.com/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${await token()}` },
      body: "{}",
    }),
    env,
  );
  assertEquals([res.status, res.headers.get("Retry-After")], [503, "30"]);
});

Deno.test("behind the apps' web origin, metadata and 401s name the URL the client connected to", async () => {
  const { handle } = hub({});
  const proxied = { ...env, PUBLIC_ORIGINS: "https://apps.example.com" };
  const via = (path: string, host: string | null, init: RequestInit = {}) =>
    handle(
      new Request("https://hub.example.com" + path, {
        ...init,
        headers: { ...(host ? { "X-Forwarded-Host": host } : {}), ...(init.headers ?? {}) },
      }),
      proxied,
    );
  const md = await (await via("/.well-known/oauth-protected-resource/mcp", "apps.example.com")).json();
  assertEquals(md.resource, "https://apps.example.com/mcp");
  const challenge = await via("/mcp", "apps.example.com", { method: "POST", body: JSON.stringify(rpc(1, "ping")) });
  assertEquals(challenge.status, 401);
  assert(
    challenge.headers.get("WWW-Authenticate")!.includes(
      'resource_metadata="https://apps.example.com/.well-known/oauth-protected-resource/mcp"',
    ),
  );
  for (const host of [null, "evil.example.com", "apps.example.com.evil.example"]) {
    const own = await (await via("/mcp/.well-known/oauth-protected-resource", host)).json();
    assertEquals(own.resource, "https://hub.example.com/mcp", String(host));
  }
  const plain = await handle(
    new Request("https://hub.example.com/.well-known/oauth-protected-resource", {
      headers: { "X-Forwarded-Host": "apps.example.com" },
    }),
    env,
  );
  assertEquals((await plain.json()).resource, "https://hub.example.com/mcp");
});

Deno.test("configuration and routing", () => {
  assertEquals(parseConfig(env).apps.length, 2);
  for (
    const bad of [
      { ...env, APPS: "[]" },
      { ...env, APPS: JSON.stringify([{ ...APPS[0], prefix: "Grak" }]) },
      { ...env, APPS: JSON.stringify([APPS[0], APPS[0]]) },
      { ...env, APPS: JSON.stringify([{ ...APPS[0], url: "http://x.example.com/mcp" }]) },
      { ...env, IDENTITY_ISSUER: "https://identity.example.com" },
      { ...env, PUBLIC_ORIGINS: "http://apps.example.com" },
      { ...env, PUBLIC_ORIGINS: "https://apps.example.com/mcp" },
    ]
  ) {
    let threw = false;
    try {
      parseConfig(bad);
    } catch {
      threw = true;
    }
    assert(threw, JSON.stringify(bad));
  }
  assertEquals(route(APPS, "grak_list_items")?.tool, "list_items");
  assertEquals(route(APPS, "tempo_get_stats")?.app.name, "Tempo");
  assertEquals(route(APPS, "grak_"), null);
  assertEquals(route(APPS, "_x"), null);
  assertEquals(route(APPS, 5), null);
  assertEquals(readReply("text/event-stream", 'data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n', 1), {
    jsonrpc: "2.0",
    id: 1,
    result: {},
  });
  assertEquals(readReply("application/json", "not json", 1), null);
});
