import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { AuthAdmin, type Fetch, Management } from "./api.ts";

const ref = "abcdefghijklmnopqrst";

function recorder(reply: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher: Fetch = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(reply(url, init));
  };
  return { calls, fetcher };
}

Deno.test("users are read page by page until an empty page", async () => {
  const pages = [[{ id: "1" }, { id: "2" }], [{ id: "3" }], []];
  const { calls, fetcher } = recorder((url) => {
    const page = Number(new URL(url).searchParams.get("page"));
    return Response.json({ users: pages[page - 1] });
  });
  const users = await new AuthAdmin(ref, "service-key", fetcher).users();
  assertEquals(users.map((u) => u.id), ["1", "2", "3"]);
  assertEquals(calls.length, 3);
});

Deno.test("a person is created confirmed, with the identity id when given, and deleted by id", async () => {
  const { calls, fetcher } = recorder(() => Response.json({ id: "1", email: "a@example.test" }));
  const admin = new AuthAdmin(ref, "service-key", fetcher);
  await admin.create("a@example.test", "1");
  await admin.create("b@example.test");
  await admin.delete("1");
  assertEquals(JSON.parse(String(calls[0].init?.body)), { email: "a@example.test", email_confirm: true, id: "1" });
  assertEquals(JSON.parse(String(calls[1].init?.body)), { email: "b@example.test", email_confirm: true });
  assertEquals([calls[2].init?.method, new URL(calls[2].url).pathname], ["DELETE", "/auth/v1/admin/users/1"]);
});

Deno.test("an error names the call and status but never the token, key or ref", async () => {
  const { fetcher } = recorder(() => new Response("nope", { status: 401 }));
  const error = await assertRejects(() => new Management("secret-token", fetcher).authConfig(ref));
  const message = (error as Error).message;
  assertEquals(message, "GET /projects/<ref>/config/auth: 401 nope");
  const adminError = await assertRejects(() => new AuthAdmin(ref, "service-key", fetcher).users());
  assertEquals((adminError as Error).message.includes("service-key"), false);
});
