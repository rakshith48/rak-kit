import { assert, assertEquals, assertMatch, assertThrows } from "jsr:@std/assert@1";
import { parseConfig } from "./src/config.ts";
import { clientLabel, joinNames, redirectHost, safeDecisionUrl, SCRIPT, STYLE } from "./src/page.ts";
import { createHandler } from "./src/index.ts";

const ID = "https://identity.example.com";
const OLD = "https://older.example.com";
const env = {
  IDENTITY_URL: ID,
  IDENTITY_ANON_KEY: "anon-key-for-tests-0123456789",
  BRAND: "Test Apps",
  APPS: JSON.stringify([{ prefix: "reader", name: "Reader", home: "/reader" }, { prefix: "gym", name: "Gym" }]),
  REALMS: JSON.stringify({ gym: { url: OLD, anonKey: "older-anon-key-0123456789", name: "Gym" } }),
};
const handle = createHandler();
const get = (path: string, method = "GET") => handle(new Request("https://apps.example.com" + path, { method }), env);

Deno.test("the home page signs in and lists the identity project's apps under a strict CSP", async () => {
  const res = get("/account");
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("Cache-Control"), "no-store");
  const csp = res.headers.get("Content-Security-Policy")!;
  assertMatch(csp, /script-src 'self'/);
  assertMatch(csp, /connect-src https:\/\/identity\.example\.com(;|$)/);
  assertMatch(csp, /frame-ancestors 'none'/);
  assert(!/unsafe-inline/.test(csp));
  const html = await res.text();
  assertMatch(html, /data-mode="home"/);
  assertMatch(html, /data-realm="identity"/);
  assertMatch(html, /data-supabase-url="https:\/\/identity\.example\.com"/);
  assertMatch(html, /data-apps="\[\{&quot;prefix&quot;:&quot;reader&quot;/);
  assertMatch(html, /Reader and Gym/);
  assertMatch(html, /<script src="\/account\/assets\/account\.js\?v=[a-z0-9]+" defer><\/script>/);
  assert(!/<script>/.test(html) && !/<style>/.test(html), "no inline script or style");
  assert(html.includes('data-testid="account.stepHome"') && !html.includes('id="step-consent"'));
  assertEquals(get("/account/").status, 200);
});

Deno.test("the consent page names every app one consent covers", async () => {
  const res = get("/account/oauth/consent?authorization_id=abc");
  assertEquals(res.status, 200);
  const html = await res.text();
  assertMatch(html, /data-mode="consent"/);
  assertMatch(html, /in Reader and Gym\./);
  for (const id of ["account.allow", "account.deny", "account.redirectHost", "account.clientName"]) {
    assert(html.includes('data-testid="' + id + '"'), id);
  }
});

Deno.test("an older project's consent page signs in against that project only", async () => {
  const res = get("/account/gym/oauth/consent");
  assertEquals(res.status, 200);
  assertMatch(res.headers.get("Content-Security-Policy")!, /connect-src https:\/\/older\.example\.com(;|$)/);
  const html = await res.text();
  assertMatch(html, /data-realm="gym"/);
  assertMatch(html, /data-supabase-url="https:\/\/older\.example\.com"/);
  assertMatch(html, /in Gym\./);
  const other = get("/account/gym/anything");
  assertEquals(other.status, 302);
  assertEquals(other.headers.get("Location"), "/account");
});

Deno.test("assets, redirects, methods and unknown paths", async () => {
  const js = get("/account/assets/account.js");
  assertMatch(js.headers.get("Content-Type")!, /^text\/javascript/);
  assertEquals(await js.text(), SCRIPT);
  assertEquals(await get("/account/assets/account.css").text(), STYLE);
  const root = get("/");
  assertEquals(root.status, 302);
  assertEquals(root.headers.get("Location"), "/account");
  assertEquals(get("/account", "POST").status, 405);
  assertEquals(get("/elsewhere").status, 404);
  assertEquals(get("/accounts").status, 404);
  assertEquals(get("/account/nope").status, 404);
  assertEquals(get("/account/nope/oauth/consent").status, 404);
  const head = get("/account", "HEAD");
  assertEquals(head.status, 200);
  assertEquals(head.body, null);
});

Deno.test("the page script is valid JavaScript and keeps its backslashes", () => {
  new Function(SCRIPT);
  assert(SCRIPT.includes("/\\s+/g"));
  assert(SCRIPT.includes("create_user: false"), "sign-in never creates people");
  assert(SCRIPT.includes("if (!linkExpected())"), "a link session is adopted only by the browser that asked for it");
});

Deno.test("configuration is checked before anything is served", () => {
  const key = env.IDENTITY_ANON_KEY;
  assertThrows(() => parseConfig({ ...env, IDENTITY_URL: "http://identity.example.com" }));
  assertThrows(() => parseConfig({ ...env, IDENTITY_URL: ID + "/auth/v1" }));
  assertThrows(() => parseConfig({ ...env, IDENTITY_ANON_KEY: "short" }));
  assertThrows(() => parseConfig({ ...env, APPS: "[]" }));
  assertThrows(() => parseConfig({ ...env, APPS: JSON.stringify([{ prefix: "a", name: '<b">' }]) }));
  assertThrows(() => parseConfig({ ...env, APPS: JSON.stringify([{ prefix: "a", name: "A", home: "javascript:x" }]) }));
  assertThrows(() =>
    parseConfig({ ...env, APPS: JSON.stringify([{ prefix: "a", name: "A" }, { prefix: "a", name: "B" }]) })
  );
  assertThrows(() =>
    parseConfig({ ...env, REALMS: JSON.stringify({ assets: { url: OLD, anonKey: key, name: "X" } }) })
  );
  assertThrows(() => parseConfig({ ...env, BRAND: "<x>" }));
  assertThrows(() =>
    parseConfig({ ...env, APPS: JSON.stringify([{ prefix: "a", name: "A", home: "//evil.example" }]) })
  );
  const config = parseConfig({ ...env, BRAND: "", REALMS: undefined });
  assertEquals(config.brand, "Your apps");
  assertEquals(config.realms.size, 0);
  assertEquals(config.identity.apps[1], { prefix: "gym", name: "Gym" });
});

Deno.test("decision URLs, hosts and labels", () => {
  const claude = "https://claude.ai/api/mcp/auth_callback?code=1";
  assertEquals(safeDecisionUrl(claude), claude);
  assertEquals(
    safeDecisionUrl("cursor://anysphere.cursor-mcp/oauth?code=1"),
    "cursor://anysphere.cursor-mcp/oauth?code=1",
  );
  assertEquals(safeDecisionUrl("javascript:alert(1)"), null);
  assertEquals(safeDecisionUrl("data:text/html,x"), null);
  assertEquals(safeDecisionUrl("not a url"), null);
  assertEquals(redirectHost("https://claude.ai/cb"), "claude.ai");
  assertEquals(redirectHost("cursor://anysphere.cursor-mcp/oauth"), "cursor://anysphere.cursor-mcp");
  assertEquals(clientLabel("  Claude \n Code "), "Claude Code");
  assertEquals(clientLabel(""), "An unnamed app");
  assertEquals(clientLabel("Clau\u202Ede\u200B"), "Claude");
  assertEquals(clientLabel("x".repeat(80)).length, 60);
  assertEquals(joinNames(["A"]), "A");
  assertEquals(joinNames(["A", "B", "C"]), "A, B and C");
});
