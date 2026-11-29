import { assertEquals } from "jsr:@std/assert@1";
import {
  AI_CLIENT_HOSTS,
  corsHeaders,
  metadataPreflight,
  originAllowed,
  protectedResourceMetadata,
  unauthorized,
} from "./http.ts";

Deno.test("protected-resource metadata names the resource and its authorization servers", async () => {
  const res = protectedResourceMetadata("https://hub.example.com/mcp", ["https://x.supabase.co/auth/v1"]);
  assertEquals(await res.json(), {
    resource: "https://hub.example.com/mcp",
    authorization_servers: ["https://x.supabase.co/auth/v1"],
    bearer_methods_supported: ["header"],
  });
  assertEquals(res.headers.get("Access-Control-Allow-Origin"), "*");
  assertEquals(metadataPreflight().status, 204);
});

Deno.test("a 401 points at the metadata, with the refusal when there was a token", async () => {
  const none = unauthorized("https://hub.example.com/.well-known/oauth-protected-resource/mcp");
  assertEquals(none.status, 401);
  assertEquals(
    none.headers.get("WWW-Authenticate"),
    'Bearer resource_metadata="https://hub.example.com/.well-known/oauth-protected-resource/mcp"',
  );
  const bad = unauthorized("https://m", 'the token has "expired"\n');
  assertEquals(
    bad.headers.get("WWW-Authenticate"),
    'Bearer error="invalid_token", error_description="the token has  expired  ", resource_metadata="https://m"',
  );
  assertEquals((await bad.json()).error, "invalid_token");
});

Deno.test("CORS only for allowed browser origins", () => {
  assertEquals(corsHeaders(null), {});
  assertEquals(corsHeaders("https://evil.example"), {});
  const h = corsHeaders("https://claude.ai");
  assertEquals(h["Access-Control-Allow-Origin"], "https://claude.ai");
  assertEquals(h["Access-Control-Expose-Headers"], "WWW-Authenticate, Mcp-Session-Id");
});

Deno.test("origin check", () => {
  assertEquals(originAllowed(null), true);
  assertEquals(originAllowed("http://localhost:6274"), true);
  assertEquals(originAllowed("https://claude.ai"), true);
  assertEquals(originAllowed("https://www.chatgpt.com"), true);
  assertEquals(originAllowed("http://claude.ai"), false);
  assertEquals(originAllowed("https://claude.ai.evil.com"), false);
  assertEquals(originAllowed("https://evilclaude.ai"), false);
  assertEquals(originAllowed("null"), false);
  assertEquals(originAllowed("https://app.example.com", [...AI_CLIENT_HOSTS, "example.com"]), true);
});
