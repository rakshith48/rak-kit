import { assert, assertEquals, assertMatch, assertThrows } from "jsr:@std/assert@1";
import { parseConfig } from "./src/config.ts";
import { clientLabel, HELPERS, joinNames, redirectHost, safeDecisionUrl, SCRIPT, STYLE } from "./src/page.ts";
import { parseHTML } from "npm:linkedom@0.18.12";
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
  for (
    const id of ["account.allow", "account.deny", "account.redirectHost", "account.clientName", "account.returnsTo"]
  ) {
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

Deno.test("accounts to link: linked on the home page, only read on the consent page; nothing else may connect", async () => {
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
  // The consent page asks each backend whether it's linked, to name it among what's granted; it
  // never links or unlinks there.
  const consent = at("/account/oauth/consent?authorization_id=abc");
  assertMatch(
    consent.headers.get("Content-Security-Policy")!,
    /connect-src https:\/\/identity\.example\.com https:\/\/ledger\.example\.com(;|$)/,
  );
  const consentHtml = await consent.text();
  assertMatch(consentHtml, /data-links="\[\{&quot;prefix&quot;:&quot;ledger&quot;/);
  assert(!consentHtml.includes("step-link"));

  const plain = await get("/account").text();
  assert(!plain.includes("account.links") && !plain.includes("step-link"), "no section without LINKS");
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

// The page script itself, run against a DOM with a fake identity project and link backend, so the
// decisions are checked where they're made: in the browser.

/** The little of the DOM the tests touch (Deno type-checks without the DOM library). */
interface El {
  hidden: boolean;
  textContent: string | null;
  checked: boolean;
  value: string;
  dispatchEvent(event: unknown): boolean;
  querySelector(selector: string): El | null;
}
interface Dom {
  document: { getElementById(id: string): El | null };
  window: {
    Event: new (type: string, init?: { cancelable?: boolean }) => unknown;
    HTMLElement: { prototype: { focus: () => void } };
  };
}

const STEP_IDS = ["step-email", "step-code", "step-consent", "step-home", "step-link", "step-done", "step-problem"];
type Call = { url: string; method: string; body: unknown };
type Answer = (url: string, method: string, body: unknown) => Response | undefined;

async function runPage(
  path: string,
  answer: Answer,
  opts: { env?: Record<string, string>; signedIn?: boolean; hash?: string; pending?: boolean; pendingFor?: string } =
    {},
) {
  const html = await handle(new Request("https://apps.example.com" + path), opts.env ?? env).text();
  const { document, window } = parseHTML(html) as unknown as Dom;
  window.HTMLElement.prototype.focus = () => {};
  const store = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, String(v)),
      removeItem: (k: string) => void m.delete(k),
    };
  };
  const sessionStorage = store(), localStorage = store();
  if (opts.signedIn !== false) {
    sessionStorage.setItem(
      "account.session.identity",
      JSON.stringify({
        access_token: "tok",
        expires_at: Date.now() / 1000 + 3600,
        user: { email: "person@example.test" },
      }),
    );
  }
  const url = new URL("https://apps.example.com" + path + (opts.hash ?? ""));
  if (opts.pending) {
    const asked = url.pathname.endsWith("/consent") ? String(url.searchParams.get("authorization_id")) : "";
    localStorage.setItem("account.pending.identity", JSON.stringify({ at: Date.now(), for: opts.pendingFor ?? asked }));
  }
  const calls: Call[] = [];
  const assigned: string[] = [];
  const location = {
    search: url.search,
    hash: url.hash,
    origin: url.origin,
    pathname: url.pathname,
    assign: (u: string) => void assigned.push(u),
  };
  const fakeFetch = (u: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: u, method, body });
    return Promise.resolve(answer(u, method, body) ?? Response.json({ msg: "not here" }, { status: 404 }));
  };
  new Function("document", "window", "location", "history", "sessionStorage", "localStorage", "fetch", SCRIPT)(
    document,
    window,
    location,
    { replaceState: () => {} },
    sessionStorage,
    localStorage,
    fakeFetch,
  );
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 1));
  };
  await settle();
  const $ = (id: string) => document.getElementById(id)!;
  return {
    $,
    calls,
    assigned,
    settle,
    window,
    step: () => STEP_IDS.find((id) => $(id) && !$(id).hidden),
  };
}

const AUTHZ = ID + "/auth/v1/oauth/authorizations/abc";
const request = (redirect: string) => ({
  authorization_id: "abc",
  client: { id: "c9", name: "Claude" },
  redirect_uri: redirect,
  scope: "email",
});
const consentFor = (redirect: string, extra: Answer = () => undefined): Answer => (u, method, body) => {
  if (u === AUTHZ && method === "GET") return Response.json(request(redirect));
  if (u === AUTHZ + "/consent" && method === "POST") {
    return Response.json({ redirect_url: redirect + "?code=xyz&state=" + (body as { action: string }).action });
  }
  return extra(u, method, body);
};

Deno.test("consent: an AI client's own address gets Allow, with that address as the headline", async () => {
  const page = await runPage(
    "/account/oauth/consent?authorization_id=abc",
    consentFor("https://claude.ai/api/mcp/auth_callback"),
  );
  assertEquals(page.step(), "step-consent");
  assertEquals(page.$("title").textContent, "claude.ai");
  assertEquals(page.$("client-name").textContent, "Claude");
  assert(!page.$("allow").hidden);
  page.$("allow").dispatchEvent(new page.window.Event("click"));
  await page.settle();
  assertEquals(page.calls.filter((c) => c.url.endsWith("/consent")).map((c) => c.body), [{ action: "approve" }]);
  assertEquals(page.assigned, ["https://claude.ai/api/mcp/auth_callback?code=xyz&state=approve"]);
});

Deno.test("consent: a return address off the list never shows Allow and never reaches the consent API", async () => {
  for (
    const redirect of [
      "https://claude-ai.example/api/mcp/auth_callback",
      "https://claude.ai.evil.example/cb",
      "https://claude.ai@evil.example/cb",
      "ftp://evil.example.com/cb",
      "cursor://anysphere.cursor-mcp/oauth",
      "http://evil.example.com/cb",
    ]
  ) {
    const page = await runPage("/account/oauth/consent?authorization_id=abc", consentFor(redirect));
    assertEquals(page.step(), "step-problem", redirect);
    assertMatch(page.$("problem-text").textContent!, /isn't one of the AI apps this page connects/);
    assertEquals(page.calls.filter((c) => c.url.endsWith("/consent")), [], redirect);
    assertEquals(page.assigned, [], redirect);
  }
});

Deno.test("consent: an already-decided request is followed only back to an allowed address", async () => {
  const decided = (redirect: string): Answer => (u) =>
    u === AUTHZ ? Response.json({ redirect_url: redirect + "?code=1" }) : undefined;
  const good = await runPage("/account/oauth/consent?authorization_id=abc", decided("http://localhost:33418/callback"));
  assertEquals(good.assigned, ["http://localhost:33418/callback?code=1"]);
  const bad = await runPage("/account/oauth/consent?authorization_id=abc", decided("https://evil.example/cb"));
  assertEquals([bad.step(), bad.assigned], ["step-problem", []]);
});

Deno.test("consent: deploy-time RETURN_HOSTS and RETURN_SCHEMES decide the list", async () => {
  const custom = { ...env, RETURN_HOSTS: "agent.example.com", RETURN_SCHEMES: "cursor" };
  for (
    const [redirect, step] of [
      ["https://agent.example.com/cb", "step-consent"],
      ["https://other.agent.example.com/cb", "step-problem"],
      ["cursor://anysphere.cursor-mcp/oauth", "step-consent"],
      ["https://claude.ai/cb", "step-problem"],
    ]
  ) {
    const page = await runPage("/account/oauth/consent?authorization_id=abc", consentFor(redirect), { env: custom });
    assertEquals(page.step(), step, redirect);
  }
});

Deno.test("consent: a sign-in link this browser didn't ask for drops the request instead of offering sign-in", async () => {
  const page = await runPage(
    "/account/oauth/consent?authorization_id=abc",
    consentFor("https://claude.ai/cb"),
    { signedIn: false, hash: "#access_token=planted&expires_in=3600" },
  );
  assertEquals(page.step(), "step-problem");
  assertMatch(page.$("problem-text").textContent!, /dropped/);
  assertEquals(page.calls, [], "neither the session nor the request is used");
  const home = await runPage("/account", () => undefined, { signedIn: false, hash: "#access_token=planted" });
  assertEquals(home.step(), "step-email", "the home page still just asks for a code");
});

Deno.test("consent: a sign-in link is adopted only for the request it was asked on", async () => {
  const other = await runPage(
    "/account/oauth/consent?authorization_id=abc",
    consentFor("https://claude.ai/cb"),
    { signedIn: false, hash: "#access_token=planted&expires_in=3600", pending: true, pendingFor: "another" },
  );
  assertEquals(other.step(), "step-problem");
  assertEquals(other.calls, [], "a link asked for elsewhere on this origin doesn't carry a request through");
  const same = await runPage(
    "/account/oauth/consent?authorization_id=abc",
    consentFor("https://claude.ai/cb"),
    { signedIn: false, hash: "#access_token=tok&expires_in=3600", pending: true },
  );
  assertEquals(same.step(), "step-consent");
});

const LEDGER = "https://ledger.example.com";
const ledgerEnv = {
  ...env,
  LINKS: JSON.stringify([{
    prefix: "ledger",
    name: "Ledger",
    url: LEDGER,
    data: "your bank transactions and balances",
  }]),
};

Deno.test("consent: a linked outside account is named in plain words, and said to start off", async () => {
  const linked = (yes: boolean): Answer => (u) => u === LEDGER + "/link" ? Response.json({ linked: yes }) : undefined;
  const page = await runPage(
    "/account/oauth/consent?authorization_id=abc",
    consentFor("https://claude.ai/cb", linked(true)),
    { env: ledgerEnv },
  );
  assertEquals(page.step(), "step-consent");
  const item = page.$("linked-data").textContent!;
  assertMatch(item, /Use your Ledger account: your bank transactions and balances/);
  assertMatch(item, /It starts off for an app you connect now\./);
  const none = await runPage(
    "/account/oauth/consent?authorization_id=abc",
    consentFor("https://claude.ai/cb", linked(false)),
    { env: ledgerEnv },
  );
  assertEquals(none.$("linked-data").textContent, "");
});

Deno.test("home: each connected app has a Can use switch per linked account, and Disconnect turns it off first", async () => {
  const grants = [{ client: { id: "c1", name: "Old app" } }, { client: { id: "c2", name: "New app" } }];
  const page = await runPage("/account", (u, method) => {
    if (u === ID + "/auth/v1/user/oauth/grants" && method === "GET") return Response.json(grants);
    if (u.startsWith(ID + "/auth/v1/user/oauth/grants?client_id=") && method === "DELETE") return new Response(null);
    if (u === LEDGER + "/link") return Response.json({ linked: true, account: "person@example.test" });
    if (u === LEDGER + "/link/clients?among=c1%2Cc2" && method === "GET") return Response.json({ clients: ["c1"] });
    if (u.startsWith(LEDGER + "/link/clients")) return Response.json({});
    return undefined;
  }, { env: ledgerEnv });
  assertEquals(page.step(), "step-home");
  const c1 = page.$("grants").querySelector('[data-testid="account.access.ledger.c1"]')!;
  const c2 = page.$("grants").querySelector('[data-testid="account.access.ledger.c2"]')!;
  assertEquals([c1.checked, c2.checked], [true, false]);
  assertMatch(page.$("access-note").textContent!, /only once you switch it on/);
  c2.checked = true;
  c2.dispatchEvent(new page.window.Event("change"));
  await page.settle();
  assertEquals(page.calls.find((c) => c.method === "POST")?.body, { client_id: "c2", among: ["c1", "c2"] });
  const disconnect = page.$("grants").querySelector('[data-testid="account.revoke.c1"]')!;
  disconnect.dispatchEvent(new page.window.Event("click"));
  await page.settle();
  const order = page.calls.filter((c) => c.method === "DELETE").map((c) => c.url);
  assertEquals(order.slice(0, 2), [
    LEDGER + "/link/clients?client_id=c1&among=c1%2Cc2",
    ID + "/auth/v1/user/oauth/grants?client_id=c1",
  ]);
});

Deno.test("sign-in: the code field takes 6 to 10 digits and sends an 8-digit code as typed", async () => {
  const html = await get("/account").text();
  assertMatch(html, /id="code"[^>]*maxlength="10"/);
  assert(!/id="code"[^>]*placeholder/.test(html), "no six-dot placeholder");
  const page = await runPage(
    "/account",
    (u) =>
      u === ID + "/auth/v1/verify"
        ? Response.json({ access_token: "t", expires_at: Date.now() / 1000 + 3600, user: { email: "p@example.test" } })
        : u.endsWith("/user/oauth/grants")
        ? Response.json([])
        : undefined,
    { signedIn: false },
  );
  page.$("sent-to").textContent = "p@example.test";
  page.$("code").value = "12345678";
  page.$("code-form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
  await page.settle();
  assertEquals(page.calls.find((c) => c.url.endsWith("/verify"))?.body, {
    type: "email",
    email: "p@example.test",
    token: "12345678",
  });
  assertEquals(page.step(), "step-home");
});

Deno.test("return addresses: the page's own rules", () => {
  const { returnAllowed, returnLabel } = new Function(HELPERS + "\nreturn { returnAllowed, returnLabel };")();
  const hosts = ["claude.ai", "capy.ai"];
  for (
    const ok of ["https://claude.ai/cb", "https://capy.ai/x", "http://localhost:3000/cb", "http://127.0.0.1/cb"]
  ) {
    assert(returnAllowed(ok, hosts, []), ok);
  }
  for (
    const bad of [
      "https://claude.ai.example/cb",
      "https://evilclaude.ai/cb",
      "https://app.capy.ai/x",
      "https://claude.ai./cb",
      "https://user" + "\u0040claude.ai/cb",
      "http://claude.ai/cb",
      "javascript:alert(1)",
      "cursor://x/cb",
      "not a url",
    ]
  ) assert(!returnAllowed(bad, hosts, []), bad);
  assert(returnAllowed("cursor://x/cb", hosts, ["cursor"]));
  assertEquals(returnLabel("https://claude.ai/cb"), "claude.ai");
  assertEquals(returnLabel("http://localhost:33418/callback"), "an app on this computer (localhost:33418)");
  assertEquals(returnLabel("cursor://x/cb"), "the cursor app on this device");
});

Deno.test("RETURN_HOSTS defaults to the known AI clients; both lists are checked", () => {
  assert(parseConfig(env).returns.hosts.includes("claude.ai"));
  assert(parseConfig(env).returns.hosts.includes("agent.meta.ai"));
  assertEquals(parseConfig(env).returns.schemes, []);
  assertEquals(parseConfig({ ...env, RETURN_HOSTS: " Meta.AI , claude.ai" }).returns.hosts, ["meta.ai", "claude.ai"]);
  for (
    const bad of [{ RETURN_HOSTS: "https://claude.ai" }, { RETURN_SCHEMES: "https" }, { RETURN_SCHEMES: "javascript" }]
  ) {
    assertThrows(() => parseConfig({ ...env, ...bad }), Error, undefined, JSON.stringify(bad));
  }
});
