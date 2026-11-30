// End-to-end proof for the hub with the official MCP SDK client (plan §8 row 5): discovery,
// dynamic client registration, one consent, token, tools/list with every app's prefix, a read and
// a write per app, and (with CAPS=1) each app's own write cap still tripping through the hub. With
// DIRECT_URLS, each app's own endpoint must also take the token the hub's client got.
//
//   HUB_URL=https://rak-mcp.<sub>.workers.dev/mcp \
//   IDENTITY_URL=https://<ref>.supabase.co IDENTITY_ANON_KEY=… USER_TOKEN=<a test user's session> \
//   [CAPS=1] [DIRECT_URLS=<app mcp url>,…] [ABSENT_PREFIXES=<prefix>,…] node e2e.mjs
//
// ABSENT_PREFIXES names apps that have nothing for this person (an app that needs an account linked
// first, and the test user has none): their tools must be missing from the list, and calling one
// must be a tool error from that app itself, not the hub's "unreachable" or "refused". Put the
// app's endpoint in DIRECT_URLS too, so an app that is down can't pass for one with nothing.
//
// USER_TOKEN stands in for the person on the consent page: the script approves the authorization
// through the identity project's consent API, as the page does. Only ever a test user's.
// Prints a JSON summary of names and counts, never tokens or row contents.
import { Client, StreamableHTTPClientTransport, UnauthorizedError } from "@modelcontextprotocol/client";

const { HUB_URL, IDENTITY_URL, IDENTITY_ANON_KEY, USER_TOKEN, CAPS, DIRECT_URLS, ABSENT_PREFIXES } = process.env;
for (const [k, v] of Object.entries({ HUB_URL, IDENTITY_URL, IDENTITY_ANON_KEY, USER_TOKEN })) {
  if (!v) throw new Error(`set ${k}`);
}
const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? "  — " + detail : ""}`);
};

class MemoryProvider {
  store = {};
  get redirectUrl() {
    return "http://localhost:33418/callback";
  }
  get clientMetadata() {
    return {
      client_name: "Hub E2E",
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }
  state() {
    return "st-" + crypto.randomUUID();
  }
  clientInformation() {
    return this.store.client;
  }
  saveClientInformation(c) {
    this.store.client = c;
  }
  tokens() {
    return this.store.tokens;
  }
  saveTokens(t) {
    this.store.tokens = t;
  }
  redirectToAuthorization(url) {
    this.store.authUrl = url;
  }
  saveCodeVerifier(v) {
    this.store.verifier = v;
  }
  codeVerifier() {
    return this.store.verifier;
  }
}

const provider = new MemoryProvider();
let client = new Client({ name: "hub-e2e", version: "1.0.0" });
const first = new StreamableHTTPClientTransport(new URL(HUB_URL), { authProvider: provider });
try {
  await client.connect(first);
  check("unauthenticated connect is refused", false, "connected without a token");
} catch (e) {
  check("discovery: 401 → protected-resource metadata → identity project", e instanceof UnauthorizedError);
}
const authUrl = provider.store.authUrl;
check("dynamic client registration", !!provider.store.client?.client_id);
check(
  "PKCE S256 and the hub as resource",
  authUrl?.searchParams.get("code_challenge_method") === "S256",
  `resource=${authUrl?.searchParams.get("resource")}`,
);
const r1 = await fetch(authUrl, { redirect: "manual" });
const consentUrl = new URL(r1.headers.get("location"));
const authorizationId = consentUrl.searchParams.get("authorization_id");
check(
  "authorize redirects to the consent page",
  r1.status === 302 && !!authorizationId,
  consentUrl.pathname,
);
const h = { apikey: IDENTITY_ANON_KEY, Authorization: "Bearer " + USER_TOKEN, "Content-Type": "application/json" };
const details = await (await fetch(`${IDENTITY_URL}/auth/v1/oauth/authorizations/${authorizationId}`, { headers: h }))
  .json();
check("consent shows the client", details.client?.name === "Hub E2E");
const decision = await (await fetch(`${IDENTITY_URL}/auth/v1/oauth/authorizations/${authorizationId}/consent`, {
  method: "POST",
  headers: h,
  body: JSON.stringify({ action: "approve" }),
})).json();
const cb = new URL(decision.redirect_url);
check("one consent approves", cb.searchParams.get("state") === authUrl.searchParams.get("state"));
await first.finishAuth(cb.searchParams);
const claims = JSON.parse(Buffer.from(provider.store.tokens.access_token.split(".")[1], "base64url"));
check(
  "token exchanged, from the identity issuer, for an OAuth client",
  claims.iss === `${IDENTITY_URL}/auth/v1` && !!claims.client_id,
);
client = new Client({ name: "hub-e2e", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL(HUB_URL), { authProvider: provider }));
check("connected through the hub", true, JSON.stringify(client.getServerVersion()));

const { tools } = await client.listTools();
const names = tools.map((t) => t.name);
const prefixes = [...new Set(names.map((n) => n.split("_")[0]))];
check(
  "tools/list shows every app's prefix",
  prefixes.includes("grak") && prefixes.includes("tempo"),
  `${names.length} tools: ${
    prefixes.map((p) => `${p} ${names.filter((n) => n.startsWith(p + "_")).length}`).join(", ")
  }`,
);

for (const prefix of (ABSENT_PREFIXES ?? "").split(",").filter(Boolean)) {
  check(
    `${prefix}: no tools for a person it has nothing for`,
    !names.some((n) => n.startsWith(prefix + "_")),
    `${names.filter((n) => n.startsWith(prefix + "_")).length} listed`,
  );
}

const call = async (name, args = {}) => {
  const res = await client.callTool({ name, arguments: args });
  return {
    isError: !!res.isError,
    text: res.content?.map((c) => c.text).join("\n") ?? "",
    data: res.structuredContent,
  };
};
const grakRead = await call("grak_list_items", { section: "all", limit: 5 });
const item = grakRead.data?.items?.[0];
check("grak read: grak_list_items", !grakRead.isError && !!item, `${grakRead.data?.items?.length ?? 0} items`);
const tempoRead = await call("tempo_get_profile");
const why = (res) => (res.isError ? res.text.slice(0, 120) : "");
check("tempo read: tempo_get_profile", !tempoRead.isError, why(tempoRead));
const stamp = new Date().toISOString();
const grakWrite = await call("grak_add_comment", { item_id: item.id, body: `hub e2e ${stamp}` });
check("grak write: grak_add_comment", !grakWrite.isError, why(grakWrite));
const tempoWrite = await call("tempo_log_body_measurement", { weight_kg: 70.5, idempotency_key: `hub-e2e-${stamp}` });
check("tempo write: tempo_log_body_measurement", !tempoWrite.isError, why(tempoWrite));
const unknown = await client.callTool({ name: "nope_tool", arguments: {} }).then(() => null, (e) => e);
check("an unknown prefix is a protocol error", !!unknown);
for (const prefix of (ABSENT_PREFIXES ?? "").split(",").filter(Boolean)) {
  const res = await client.callTool({ name: `${prefix}_probe`, arguments: {} }).then((r) => r, (e) => e);
  const text = res?.content?.map((c) => c.text).join(" ") ?? "";
  // The hub's own failures (app down, timed out, refused the token) are tool errors too; this must be
  // the app's answer
  const hubFailure = /^[^:]+: (is unreachable|didn't answer|answered|refused)/.test(text);
  check(
    `${prefix}: a call by a person it has nothing for is that app's own tool error`,
    res?.isError === true && !hubFailure,
    res instanceof Error ? res.message.slice(0, 80) : text.slice(0, 80),
  );
}

if (CAPS) {
  const trip = async (label, max, write) => {
    for (let i = 1; i <= max; i++) {
      const res = await write(i);
      if (res.isError) {
        return check(
          `${label} cap trips through the hub`,
          /limit|hour/i.test(res.text),
          `after ${i - 1} more: ${res.text.slice(0, 110)}`,
        );
      }
    }
    check(`${label} cap trips through the hub`, false, `no refusal in ${max} writes`);
  };
  await trip(
    "grak (30/h)",
    40,
    (i) => call("grak_add_comment", { item_id: item.id, body: `hub e2e cap ${i} ${stamp}` }),
  );
  await trip(
    "tempo (60/h)",
    70,
    (i) => call("tempo_log_body_measurement", { weight_kg: 70 + i / 10, idempotency_key: `hub-e2e-cap-${i}-${stamp}` }),
  );
}

for (const url of (DIRECT_URLS ?? "").split(",").filter(Boolean)) {
  const label = `the app's own endpoint takes the hub's token: ${new URL(url).pathname}`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${provider.store.tokens.access_token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-11-25",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const body = await res.text();
    const json = (res.headers.get("content-type") ?? "").includes("text/event-stream")
      ? body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).at(-1)
      : body;
    let reply;
    try {
      reply = JSON.parse(json ?? "");
    } catch {
      reply = null;
    }
    check(label, res.status === 200 && Array.isArray(reply?.result?.tools), `status ${res.status}`);
  } catch (e) {
    check(label, false, e instanceof Error ? e.message : "fetch failed");
  }
}

await client.close();
const failed = results.filter((r) => !r.pass).length;
console.log(JSON.stringify({ stamp, passed: results.length - failed, failed, item_id: item?.id }));
process.exit(failed ? 1 : 0);
