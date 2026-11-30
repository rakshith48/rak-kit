import { assert, assertEquals, assertMatch, assertThrows } from "jsr:@std/assert@1";
import { parseConfig } from "./src/config.ts";
import { clientLabel, joinNames, redirectHost, safeDecisionUrl, SCRIPT, STYLE } from "./src/page.ts";
import { createHandler } from "./src/index.ts";

const ID = "https://identity.example.com";
const env = {
  IDENTITY_URL: ID,
  IDENTITY_ANON_KEY: "anon-key-for-tests-0123456789",
  BRAND: "Test Apps",
  APPS: JSON.stringify([{ prefix: "reader", name: "Reader", home: "/reader" }, { prefix: "gym", name: "Gym" }]),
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

Deno.test("a retired page under /account, such as an older project's consent page, lands on the account page", () => {
  for (
    const path of ["/account/tempo/oauth/consent?authorization_id=z", "/account/gym", "/account/nope/oauth/consent"]
  ) {
    const res = get(path);
    assertEquals(res.status, 302, path);
    assertEquals(res.headers.get("Location"), "/account");
    assertEquals(res.headers.get("Cache-Control"), "no-store");
  }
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
  assertEquals(get("/account/nope").status, 302);
  assertEquals(get("/account/assets/missing.js").status, 404);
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
  assertThrows(() => parseConfig({ ...env, IDENTITY_URL: "http://identity.example.com" }));
  assertThrows(() => parseConfig({ ...env, IDENTITY_URL: ID + "/auth/v1" }));
  assertThrows(() => parseConfig({ ...env, IDENTITY_ANON_KEY: "short" }));
  assertThrows(() => parseConfig({ ...env, APPS: "[]" }));
  assertThrows(() => parseConfig({ ...env, APPS: JSON.stringify([{ prefix: "a", name: '<b">' }]) }));
  assertThrows(() => parseConfig({ ...env, APPS: JSON.stringify([{ prefix: "a", name: "A", home: "javascript:x" }]) }));
  assertThrows(() =>
    parseConfig({ ...env, APPS: JSON.stringify([{ prefix: "a", name: "A" }, { prefix: "a", name: "B" }]) })
  );
  assertThrows(() => parseConfig({ ...env, BRAND: "<x>" }));
  assertThrows(() =>
    parseConfig({ ...env, APPS: JSON.stringify([{ prefix: "a", name: "A", home: "//evil.example" }]) })
  );
  const config = parseConfig({ ...env, BRAND: "" });
  assertEquals(config.brand, "Your apps");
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

Deno.test("accounts to link: only on the home page, with each backend's origin and nothing else allowed to connect", async () => {
  const linked = {
    ...env,
    LINKS: JSON.stringify([{ prefix: "ledger", name: "Ledger", url: "https://ledger.example.com" }]),
  };
  const at = (path: string) => handle(new Request("https://apps.example.com" + path), linked);
  const home = at("/account");
  assertMatch(
    home.headers.get("Content-Security-Policy")!,
    /connect-src https:\/\/identity\.example\.com https:\/\/ledger\.example\.com(;|$)/,
  );
  const html = await home.text();
  assertMatch(
    html,
    /data-links="\[\{&quot;prefix&quot;:&quot;ledger&quot;,&quot;name&quot;:&quot;Ledger&quot;,&quot;url&quot;:&quot;https:\/\/ledger\.example\.com&quot;\}\]"/,
  );
  for (
    const id of ["account.links", "account.stepLink", "account.linkEmail", "account.linkPaste", "account.linkFinish"]
  ) {
    assert(html.includes('data-testid="' + id + '"'), id);
  }
  assert(!/password/i.test(html.replace("never asks for a password", "")), "no password field");
  const consent = at("/account/oauth/consent?authorization_id=abc");
  assertMatch(consent.headers.get("Content-Security-Policy")!, /connect-src https:\/\/identity\.example\.com(;|$)/);
  const consentHtml = await consent.text();
  assertMatch(consentHtml, /data-links="\[\]"/);
  assert(!consentHtml.includes("step-link"));

  const plain = await get("/account").text();
  assert(!plain.includes("account.links") && !plain.includes("step-link"), "no section without LINKS");
  assert(SCRIPT.includes('link.url + "/link" + path'), "the page calls only each backend's link API");
});

Deno.test("LINKS is checked like the rest of the configuration", () => {
  assertEquals(parseConfig(env).links, []);
  const ok = parseConfig({
    ...env,
    LINKS: JSON.stringify([{ prefix: "ledger", name: "Ledger", url: "https://ledger.example.com/" }]),
  });
  assertEquals(ok.links, [{ prefix: "ledger", name: "Ledger", url: "https://ledger.example.com" }]);
  for (
    const bad of [
      { prefix: "Ledger", name: "Ledger", url: "https://ledger.example.com" },
      { prefix: "ledger", name: "<b>", url: "https://ledger.example.com" },
      { prefix: "ledger", name: "Ledger", url: "http://ledger.example.com" },
      { prefix: "ledger", name: "Ledger", url: "https://ledger.example.com/link" },
    ]
  ) assertThrows(() => parseConfig({ ...env, LINKS: JSON.stringify([bad]) }), Error, undefined, JSON.stringify(bad));
  assertThrows(() => parseConfig({ ...env, LINKS: "{}" }));
});
