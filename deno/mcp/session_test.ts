import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createSessionCheck } from "./session.ts";
import { type Claims, TokenError } from "./token.ts";

const ISS = "https://identity.example.com/auth/v1";
const claims = (over: Partial<Claims> = {}): Claims => ({
  iss: ISS,
  sub: "u1",
  aud: "authenticated",
  role: "authenticated",
  exp: 2_000_000_000,
  session_id: "s1",
  client_id: "c1",
  ...over,
});

function setup(answer: () => Response | Promise<Response>) {
  let clock = 1_800_000_000;
  const asked: { url: string; headers: Headers }[] = [];
  const check = createSessionCheck({
    issuer: ISS + "/",
    apiKey: "sb_publishable_test",
    now: () => clock,
    fetch: (url: string, init?: RequestInit) => {
      asked.push({ url, headers: new Headers(init?.headers) });
      return Promise.resolve(answer());
    },
  });
  return { check, asked, tick: (s: number) => clock += s };
}

const refused = (p: Promise<unknown>, reason: string, transient = false) =>
  assertRejects(() => p, TokenError, reason).then((e) => assertEquals((e as TokenError).transient, transient));

Deno.test("asks the issuer with the caller's own token and the publishable key, then trusts the answer for a minute", async () => {
  let status = 200;
  const { check, asked, tick } = setup(() =>
    status === 200
      ? new Response("{}", { status })
      : Response.json({ code: status, error_code: "session_not_found" }, { status })
  );
  await check("tok", claims());
  assertEquals(asked.length, 1);
  assertEquals(asked[0].url, ISS + "/user");
  assertEquals(asked[0].headers.get("Authorization"), "Bearer tok");
  assertEquals(asked[0].headers.get("apikey"), "sb_publishable_test");
  await check("tok", claims());
  assertEquals(asked.length, 1, "cached");
  status = 403;
  tick(61);
  await refused(check("tok", claims()), "session has ended");
  assertEquals(asked.length, 2);
  await refused(check("tok", claims()), "session has ended");
  assertEquals(asked.length, 2, "an ended session is cached too");
});

Deno.test("a session ended at the issuer (401 or 403 from Auth) is refused; a failure to ask is transient", async () => {
  const auth = (status: number, error_code: string) => () => Response.json({ code: status, error_code }, { status });
  await refused(setup(auth(403, "session_not_found")).check("t", claims()), "session has ended");
  await refused(setup(auth(401, "bad_jwt")).check("t", claims()), "session has ended");
  await refused(setup(auth(403, "user_not_found")).check("t", claims()), "session has ended");
  await refused(setup(() => new Response("", { status: 401 })).check("t", claims()), "couldn't be checked", true);
  await refused(setup(() => new Response("", { status: 500 })).check("t", claims()), "couldn't be checked", true);
  await refused(setup(() => Promise.reject(new TypeError("down"))).check("t", claims()), "couldn't be checked", true);
});

Deno.test("a wrong or rotated apikey is the gateway's 401, not an ended session: transient and never cached", async () => {
  let calls = 0;
  const { check } = setup(() => {
    calls++;
    return Response.json({ message: "Invalid API key", hint: "Double check your API key." }, { status: 401 });
  });
  await refused(check("t", claims()), "refused the API key", true);
  await refused(check("t", claims()), "refused the API key", true);
  assertEquals(calls, 2);
});

Deno.test("sessions are cached apart, and a token without a session id is asked about every time", async () => {
  const { check, asked } = setup(() => new Response("{}"));
  await check("a", claims());
  await check("b", claims({ session_id: "s2" }));
  await check("c", claims({ sub: "u2" }));
  assertEquals(asked.length, 3);
  await check("d", claims({ session_id: undefined }));
  await check("d", claims({ session_id: undefined }));
  assertEquals(asked.length, 5);
});

Deno.test("only the configured issuer's tokens are checked", async () => {
  const { check, asked } = setup(() => new Response("{}"));
  await refused(check("t", claims({ iss: "https://evil.example.com/auth/v1" })), "issuer isn't trusted");
  assertEquals(asked.length, 0);
});
