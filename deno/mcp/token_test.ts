import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { bearer, createTokenVerifier, TokenError } from "./token.ts";

const A = "https://identity.example.com/auth/v1";
const B = "https://app.example.com/auth/v1";
const NOW = 1_800_000_000;
const SUB = "dca438e6-382a-442d-adca-b4a6d5d953bb";

const b64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const enc = (v: unknown) => b64(new TextEncoder().encode(JSON.stringify(v)));

async function keypair(kid: string, alg: "ES256" | "RS256" | "PS256" = "ES256") {
  const rsa = { modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
  const params = alg === "ES256"
    ? { name: "ECDSA", namedCurve: "P-256" }
    : { name: alg === "RS256" ? "RSASSA-PKCS1-v1_5" : "RSA-PSS", ...rsa };
  const pair = await crypto.subtle.generateKey(params, true, ["sign", "verify"]) as CryptoKeyPair;
  const jwk = { ...await crypto.subtle.exportKey("jwk", pair.publicKey), kid, alg, use: "sig" };
  return { kid, alg, jwk, privateKey: pair.privateKey };
}

type Pair = Awaited<ReturnType<typeof keypair>>;

async function sign(key: Pair, claims: Record<string, unknown>, header: Record<string, unknown> = {}) {
  const input = `${enc({ alg: key.alg, kid: key.kid, typ: "JWT", ...header })}.${enc(claims)}`;
  const algo = key.alg === "ES256"
    ? { name: "ECDSA", hash: "SHA-256" }
    : key.alg === "RS256"
    ? { name: "RSASSA-PKCS1-v1_5" }
    : { name: "RSA-PSS", saltLength: 32 };
  const sig = new Uint8Array(await crypto.subtle.sign(algo, key.privateKey, new TextEncoder().encode(input)));
  return `${input}.${b64(sig)}`;
}

const claims = (over: Record<string, unknown> = {}) => ({
  iss: A,
  sub: SUB,
  aud: "authenticated",
  role: "authenticated",
  exp: NOW + 3600,
  iat: NOW,
  ...over,
});

async function setup(opts: { requireClientId?: boolean } = {}) {
  const a = await keypair("a1");
  const b = await keypair("b1");
  const jwks: Record<string, unknown[]> = { [A]: [a.jwk], [B]: [b.jwk] };
  const fetched: string[] = [];
  let clock = NOW;
  const verify = createTokenVerifier({
    issuers: [{ issuer: A }, { issuer: B + "/" }],
    requireClientId: opts.requireClientId,
    now: () => clock,
    fetch: (url: string) => {
      fetched.push(url);
      const issuer = url.replace("/.well-known/jwks.json", "");
      return Promise.resolve(Response.json({ keys: jwks[issuer] ?? [] }));
    },
  });
  return { a, b, jwks, fetched, verify, tick: (s: number) => clock += s };
}

const refused = (p: Promise<unknown>, reason: string) => assertRejects(() => p, TokenError, reason);

Deno.test("accepts ES256 tokens from each trusted issuer", async () => {
  const { a, b, verify, fetched } = await setup();
  assertEquals((await verify(await sign(a, claims()))).sub, SUB);
  assertEquals((await verify(await sign(b, claims({ iss: B, aud: ["authenticated", "x"] })))).iss, B);
  assertEquals(fetched, [`${A}/.well-known/jwks.json`, `${B}/.well-known/jwks.json`]);
  await verify(await sign(a, claims()));
  assertEquals(fetched.length, 2, "keys are cached");
});

Deno.test("refuses an untrusted issuer without fetching anything", async () => {
  const { a, verify, fetched } = await setup();
  await refused(verify(await sign(a, claims({ iss: "https://evil.example.com/auth/v1" }))), "issuer isn't trusted");
  await refused(verify(await sign(a, claims({ iss: undefined }))), "issuer isn't trusted");
  assertEquals(fetched.length, 0);
});

Deno.test("refuses RS256 and PS256 even when the issuer's JWKS lists the matching RSA key", async () => {
  const { a, jwks, fetched, verify } = await setup();
  const rs = await keypair("r1", "RS256");
  const ps = await keypair("p1", "PS256");
  jwks[A] = [a.jwk, rs.jwk, ps.jwk, { ...rs.jwk, kid: "r-no-alg", alg: undefined }];
  await refused(verify(await sign(rs, claims())), "isn't signed with ES256");
  await refused(verify(await sign(ps, claims())), "isn't signed with ES256");
  assertEquals(fetched.length, 0, "refused before any key is fetched");
  await refused(verify(await sign(a, claims(), { kid: "r-no-alg" })), "no key of the issuer matches");
  assertEquals((await verify(await sign(a, claims()))).sub, SUB, "the EC key in the same JWKS still verifies");
});

Deno.test("refuses a trusted iss and kid signed by another key", async () => {
  const { verify } = await setup();
  const forger = await keypair("a1");
  await refused(verify(await sign(forger, claims())), "signature doesn't verify");
});

Deno.test("refuses one issuer's key used for the other's tokens", async () => {
  const { a, verify } = await setup();
  await refused(verify(await sign(a, claims({ iss: B }))), "kid");
});

Deno.test("refuses edited claims, HS256, no kid, a mismatched alg and malformed tokens", async () => {
  const { a, verify } = await setup();
  const good = await sign(a, claims());
  const [h, , s] = good.split(".");
  await refused(verify(`${h}.${enc(claims({ sub: "someone-else" }))}.${s}`), "signature doesn't verify");
  await refused(verify(`${enc({ alg: "HS256", kid: "a1" })}.${enc(claims())}.${s}`), "isn't signed with ES256");
  await refused(verify(`${enc({ alg: "ES256" })}.${enc(claims())}.${s}`), "no kid");
  await refused(verify(`${enc({ alg: "RS256", kid: "a1" })}.${enc(claims())}.${s}`), "isn't signed with ES256");
  await refused(verify("a.b"), "not a JWT");
  await refused(verify("%%.%%.%%"), "not a JWT");
  await refused(verify(`${h}.${s}.${s}`), "not a JWT");
});

Deno.test("checks expiry, nbf, audience, role and subject", async () => {
  const { a, verify } = await setup();
  await refused(verify(await sign(a, claims({ exp: NOW - 60 }))), "expired");
  await verify(await sign(a, claims({ exp: NOW - 10 })));
  await refused(verify(await sign(a, claims({ exp: undefined }))), "expired");
  await refused(verify(await sign(a, claims({ nbf: NOW + 120 }))), "isn't valid yet");
  await refused(verify(await sign(a, claims({ aud: "other" }))), "another audience");
  await refused(verify(await sign(a, claims({ role: "anon" }))), "role");
  await refused(verify(await sign(a, claims({ role: "service_role" }))), "role");
  await refused(verify(await sign(a, claims({ sub: "" }))), "no subject");
});

Deno.test("requires an OAuth client_id when asked", async () => {
  const { a, verify } = await setup({ requireClientId: true });
  await refused(verify(await sign(a, claims())), "OAuth client");
  assertEquals((await verify(await sign(a, claims({ client_id: "c1" })))).client_id, "c1");
});

Deno.test("concurrent first requests share one key fetch and all verify", async () => {
  const { a, fetched, verify } = await setup();
  const tokens = await Promise.all([1, 2, 3, 4].map((i) => sign(a, claims({ sub: `user-${i}` }))));
  const subs = (await Promise.all(tokens.map((t) => verify(t)))).map((c) => c.sub);
  assertEquals(subs, ["user-1", "user-2", "user-3", "user-4"]);
  assertEquals(fetched.length, 1);
});

Deno.test("concurrent first requests during a failing key fetch all get a transient refusal, from one fetch", async () => {
  const a = await keypair("a1");
  let fetches = 0;
  const verify = createTokenVerifier({
    issuers: [{ issuer: A }],
    now: () => NOW,
    fetch: () => {
      fetches++;
      return Promise.resolve(new Response("down", { status: 503 }));
    },
  });
  const tokens = await Promise.all([1, 2, 3].map((i) => sign(a, claims({ sub: `user-${i}` }))));
  const outcomes = await Promise.allSettled(tokens.map((t) => verify(t)));
  for (const o of outcomes) {
    assertEquals(o.status, "rejected");
    assertEquals((o as PromiseRejectedResult).reason instanceof TokenError, true);
    assertEquals(((o as PromiseRejectedResult).reason as TokenError).transient, true);
  }
  assertEquals(fetches, 1);
});

Deno.test("an unknown kid refetches once, then waits out a cooldown; a rotated key is picked up", async () => {
  const { a, jwks, fetched, verify, tick } = await setup();
  await verify(await sign(a, claims()));
  const rotated = await keypair("a2");
  const token = await sign(rotated, claims());
  tick(60);
  await refused(verify(token), "kid");
  assertEquals(fetched.length, 2, "one refetch for the unknown kid");
  await refused(verify(token), "kid");
  assertEquals(fetched.length, 2, "no refetch inside the cooldown");
  jwks[A] = [a.jwk, rotated.jwk];
  tick(31);
  assertEquals((await verify(token)).sub, SUB);
  assertEquals(fetched.length, 3);
});

Deno.test("an issuer whose keys can't be fetched refuses its tokens", async () => {
  const a = await keypair("a1");
  const verify = createTokenVerifier({
    issuers: [{ issuer: A }],
    now: () => NOW,
    fetch: () => Promise.resolve(new Response("down", { status: 503 })),
  });
  await refused(verify(await sign(a, claims())), "unavailable (503)");
});

Deno.test("a hung or failing JWKS fetch times out, waits out the cooldown and keeps cached keys", async () => {
  const a = await keypair("a1");
  let clock = NOW;
  let mode: "ok" | "hang" | "down" = "ok";
  let calls = 0;
  const verify = createTokenVerifier({
    issuers: [{ issuer: A }],
    now: () => clock,
    jwksTimeoutMs: 50,
    fetch: (_url: string, init?: RequestInit) => {
      calls++;
      if (mode === "ok") return Promise.resolve(Response.json({ keys: [a.jwk] }));
      if (mode === "down") return Promise.reject(new TypeError("network"));
      return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    },
  });
  const token = await sign(a, claims({ exp: NOW + 7200 }));
  await verify(token);
  mode = "hang";
  clock += 601;
  assertEquals((await verify(token)).sub, SUB, "a stale key still verifies when the refetch hangs");
  const other = await sign(await keypair("a9"), claims({ exp: NOW + 7200 }));
  await refused(verify(other), "unavailable");
  mode = "down";
  clock += 31;
  const outage = await verify(other).then(() => null, (e) => e as TokenError);
  assertEquals([outage?.reason, outage?.transient], ["the issuer's keys are unavailable", true]);
  const before = calls;
  for (let i = 0; i < 5; i++) {
    const e = await verify(other).then(() => null, (e) => e as TokenError);
    assertEquals(e?.transient, true, "an unknown kid stays a transient refusal while the keys are down");
  }
  assertEquals(calls, before, "no refetch inside the cooldown after a failure");
});

Deno.test("refuses critical header parameters, a bad nbf, prototype names as alg, and huge tokens", async () => {
  const { a, verify, fetched } = await setup();
  await refused(verify(await sign(a, claims(), { crit: ["exp"] })), "critical header");
  await refused(verify(await sign(a, claims({ nbf: "soon" }))), "isn't valid yet");
  const s = (await sign(a, claims())).split(".")[2];
  for (const alg of ["constructor", "toString", "__proto__"]) {
    await refused(verify(`${enc({ alg, kid: "a1" })}.${enc(claims())}.${s}`), "isn't signed with ES256");
  }
  assertEquals(fetched.length, 1, "only the well-formed token fetched keys");
  await refused(verify("a".repeat(20_000)), "not a JWT");
});

Deno.test("refuses a configuration that isn't a Supabase Auth URL, or a remote one over http", () => {
  createTokenVerifier({ issuers: [{ issuer: "http://127.0.0.1:54321/auth/v1" }] });
  for (const issuer of ["https://example.com", "ftp://x.example.com/auth/v1", "http://x.example.com/auth/v1"]) {
    let threw = false;
    try {
      createTokenVerifier({ issuers: [{ issuer }] });
    } catch {
      threw = true;
    }
    assertEquals(threw, true, issuer);
  }
});

Deno.test("bearer reads the Authorization header", () => {
  const req = (v?: string) => new Request("https://x.test", { headers: v ? { Authorization: v } : {} });
  assertEquals(bearer(req("Bearer abc.def.ghi")), "abc.def.ghi");
  assertEquals(bearer(req("bearer abc")), "abc");
  assertEquals(bearer(req("Basic abc")), null);
  assertEquals(bearer(req()), null);
  assertEquals(bearer(req("Bearer a b")), null);
});
